import { version } from "../version.mjs";
import net from "node:net";
import { chmod, mkdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { discovery, followWindow, watchTargets } from "./cdp.mjs";
import { stateDir, dockIdentity, freshLaunch, foregroundLaunch, promptDock, relaunch, launch, writeResumeLauncher } from "./macos.mjs";
import { createHostPrivacy, fileState, atomicJson } from "./host-privacy.mjs";
import { t3StateDir } from "./quota-probes.mjs";
import { createSession } from "./session.mjs";
import { controlApi, revisions, windowCredentials } from "./control.mjs";
import { menuBarService } from "./menu-bar.mjs";
import { widgetSync } from "./widget-sync.mjs";
import { quotaSource } from "./source.mjs";
import { listenQuota } from "../quota/server.mjs";

const ipcFile = dir => join(dir, "control.sock");
export function localRequest(dir, operation) {
  return new Promise((resolve, reject) => {
    const peer = net.connect(ipcFile(dir));
    if (operation !== "resume") peer.setTimeout(30000, () => peer.destroy(new Error("Iris 守护响应超时")));
    peer.once("error", reject);
    peer.on("connect", () => peer.write(operation + "\n"));
    let text = "";
    peer.setEncoding("utf8");
    peer.on("data", part => { text += part; });
    peer.on("end", () => {
      try { const result = JSON.parse(text); if (result.error) throw new Error(result.error); resolve(result); }
      catch (error) { reject(error); }
    });
  });
}

async function openIpc(dir, handle) {
  const ipc = net.createServer(peer => {
    let input = "";
    peer.setEncoding("utf8");
    peer.setTimeout(30000, () => peer.destroy());
    const receive = part => {
      input += part;
      if (input.length > (input.startsWith("widgets-read ") || input.startsWith("widget-sync ") ? 4096 : 64)) { peer.destroy(); return; }
      if (!input.includes("\n")) return;
      peer.off("data", receive);
      if (input.trim() === "resume") peer.setTimeout(0);
      handle(input.trim()).then(result => peer.end(JSON.stringify(result)), error => peer.end(JSON.stringify({ error: error.message })));
    };
    peer.on("data", receive);
    peer.on("error", () => peer.destroy());
  });
  const listen = () => new Promise((resolve, reject) => {
    ipc.once("error", reject);
    ipc.listen(ipcFile(dir), () => { ipc.off("error", reject); resolve(); });
  });
  try { await listen(); } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    try { await localRequest(dir, "status"); } catch (probe) {
      if (probe.code !== "ECONNREFUSED") throw error;
      await unlink(ipcFile(dir)); await listen(); await chmod(ipcFile(dir), 0o600); return ipc;
    }
    throw new Error("Iris 守护已在运行");
  }
  await chmod(ipcFile(dir), 0o600);
  return ipc;
}

export async function startDaemon({ dir = stateDir, port = 47331, discover = discovery, identity = dockIdentity, foreground = foregroundLaunch,
  prompt = promptDock, reopen = relaunch, openApp = launch, follow = followWindow, observeTargets = watchTargets, sessionOptions, privacyOptions, fetchSource, pollMs = 2500, managementKey, updates, widgetOptions } = {}) {
  const revision = revisions(), keys = windowCredentials(), windows = new Map(), lifetime = new AbortController();
  const usageFile = join(dir,"usage-options.json");
  let usageState;
  const usageKeys = ["localUsage","accountUsage","history","daily"];
  const session = createSession({ quotaCacheFile: join(dir, "quota-cache.json"), wakeupFile: join(dir, "quota-wakeup.sqlite"),
    historyFile: join(dir, "quota-history.sqlite"),
    ...sessionOptions, changed: revision.change });
  let sources, controller, ipc, interval, browser, browserAddress, stopped = false, scanning, resuming, desktop = "waiting";
  let activation = { enabled: true, autoActivate: false, language: "auto", appearance: "system" }, writing = Promise.resolve(), dialog;
  const menuBar = process.platform === "darwin" && menuBarService({ active: () => activation.enabled && !stopped, changed: revision.change });
  const widgets = widgetSync({ dir, request: op => session.widgetRequest(op), changed:revision.change,
    active:() => activation.enabled && !stopped, ...widgetOptions });
  const status = () => ({ ...(menuBar && { menuBar: true, menuBarRevision: menuBar.revision() }),
    widgetRevision:widgets.revision(), service: "irisrail", version, daemon: "ready", enabled: activation.enabled,
    autoActivate: activation.autoActivate === true, desktop, windows: windows.size,
    ...session.status(), ...(updates && { pluginUpdates: updates.status() }), source: sources.status(), revision: revision.value() });
  const http = await listenQuota({ port, managementKey, source: () => activation.enabled ? sources.read() : { version: 1, accounts: [] },
    controller: (...args) => controller(...args) });
  const unsubscribeUpdates = updates?.listen(revision.change);
  const endpoint = `http://127.0.0.1:${http.address().port}`;
  async function clearWindows() {
    keys.clear();
    browser?.close(); browser = null; browserAddress = null;
    const active = [...windows.values()];
    windows.clear();
    if (active.length) revision.change();
    await Promise.allSettled(active.map(window => window.close()));
  }
  async function close() {
    if (stopped) return;
    stopped = true; lifetime.abort(); clearInterval(interval); unsubscribeUpdates?.();
    revision.change();
    await Promise.allSettled([scanning, writing, dialog?.result]);
    if (menuBar) await menuBar.close();
    await session.close();
    await widgets.close();
    await clearWindows();
    http.closeAllConnections();
    await Promise.all([http, ipc].filter(Boolean).map(server => new Promise(resolve => server.close(resolve))));
  }
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = await stat(dir);
    if (info.uid !== process.getuid()) throw new Error("Iris 目录所有者不匹配");
    if ((info.mode & 0o077) !== 0) await chmod(dir, 0o700);
    usageState = await fileState(usageFile).catch(() => ({value:{},info:null}));
    const usageOptions = Object.fromEntries(usageKeys.map(key => [key,usageState.value[key] === true]));
    if (!usageOptions.accountUsage) usageOptions.daily = usageOptions.history = false;
    session.configureUsage(usageOptions);
    const activationFile = join(dir, "activation.json");
    Object.assign(activation, (await fileState(activationFile)).value);
    const promptFile = join(dir, "startup-prompt.json");
    const startup = (await fileState(promptFile)).value;
    async function rememberLaunch(target, automatic = false) {
      // Record before showing the dialog or quitting. A daemon restart must
      // respect Later and must not retry an unsuccessful automatic relaunch.
      startup.identity = target;
      if (automatic) startup.autoAttempt = Date.now();
      await atomicJson(promptFile, startup, 0o600);
    }
    sources = await quotaSource(dir, http.address().port, revision.change, fetchSource);
    const privacy = await createHostPrivacy({ dir, stateDir: sessionOptions?.stateDir ?? t3StateDir, ...privacyOptions,
      origin: session.origin, telemetry: async blocked => {
        await scanning;
        await Promise.all([...windows.values()].map(window => window.setTelemetry(blocked)));
      }, changed: revision.change });
    function setActivation({ enabled: requested, autoActivate: automatic, language, appearance }) {
      const change = writing.then(async () => {
        const previous = activation.enabled;
        const enabled = requested ?? previous;
        const autoActivate = automatic ?? (activation.autoActivate === true);
        const startupChanged = autoActivate !== activation.autoActivate;
        if (!startupChanged && enabled === previous && language === activation.language && appearance === activation.appearance) return status();
        const next = { enabled, autoActivate, language, appearance };
        await atomicJson(activationFile, next, 0o600);
        activation = next;
        if (startupChanged || enabled !== previous) revision.change();
        if (enabled !== previous) {
          if (!enabled) dialog?.controller.abort();
          if (!enabled && menuBar) menuBar.stop();
          widgets.schedule();
          if (enabled) await session.resume();
          else await session.close();
          if (privacy.telemetry()) {
            await scanning;
            await Promise.all([...windows.values()].map(window => window.setTelemetry(enabled)));
          }
        }
        return status();
      });
      writing = change.catch(() => {});
      return change;
    }
    function setUsage({ environmentId, revision:scope, feature, enabled }, valid) {
      const change = writing.then(async () => {
        const state = session.status();
        if (!valid() || !activation.enabled || !scope || scope !== state.localUsageRevision ||
            environmentId !== state.environmentId || !usageKeys.includes(feature) || typeof enabled !== "boolean" ||
            (["history","daily"].includes(feature) && !state.usageOptions.accountUsage)) throw Error("usage_scope_changed");
        const options = { ...state.usageOptions, [feature]:enabled };
        if (!options.accountUsage) options.daily = options.history = false;
        await atomicJson(usageFile, options, 0o600, usageState.info);
        usageState = await fileState(usageFile);
        session.configureUsage(options);
        return session.status();
      });
      writing = change.catch(() => {});
      return change;
    }
    controller = controlApi({ keys, revision, status, session, sources, privacy, updates, setActivation, setUsage, widgets, menuBar });
    const [runtime, navigationBridge] = await Promise.all(["ui-runtime.js", "edge-mv3/navigation-bridge.js"]
      .map(name => readFile(new URL("../../dist/" + name, import.meta.url), "utf8")));
    const restored = activation.enabled && session.restore();
    async function confirmReopen(target, atStartup = false) {
      if (dialog?.target === target) {
        const choice = await dialog.result;
        // Opening Spotlight can move focus before the automatic alert appears.
        // Only an explicit launcher request may proceed after that missed prompt.
        if (choice !== null || atStartup || stopped || await identity() !== target) return choice === true;
      }
      const previous = dialog;
      previous?.controller.abort();
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      const current = { target, controller };
      dialog = current;
      current.result = (async () => {
        if (previous) await Promise.allSettled([previous.result]);
        if (signal.aborted) return false;
        if (startup.identity !== target) await rememberLaunch(target);
        const foregroundPid = atStartup ? target.split("|")[0] : undefined;
        if (signal.aborted) return false;
        const choice = await prompt({ ...activation, foregroundPid, signal });
        if (choice !== true) return choice;
        if (await identity() !== target || signal.aborted) return false;
        if (!await reopen(target, { blockTelemetry: privacy.telemetry() })) throw new Error("T3 未能重新打开");
        return true;
      })().catch(error => { if (signal.aborted && error.name === "AbortError") return false; throw error; })
        .finally(() => { if (dialog === current) dialog = null; });
      return current.result;
    }
    async function resume() {
      await tick(false);
      if (["dock", "waiting", "disabled"].includes(desktop)) {
        const target = await identity();
        if (target) {
          if (!await confirmReopen(target)) return { ...status(), cancelled: true };
        } else await openApp({ blockTelemetry: privacy.telemetry() });
      }
      if (!activation.enabled) await setActivation({ ...activation, enabled: true });
      await tick();
      return status();
    }
    await widgets.restore();
    ipc = await openIpc(dir, async operation => {
      if (operation === "status") return status();
      if (operation === "resume") return resuming ??= resume().finally(() => { resuming = null; });
      if (operation.startsWith("widget-sync ")) {
        const input = JSON.parse(operation.slice("widget-sync ".length));
        return widgets.act(input,{ cli:true });
      }
      if (!activation.enabled) throw new Error("Iris 已停用");
      if (operation === "widgets" || operation.startsWith("widgets-read ")) return session.widgetRequest(operation);
      if (operation === "check-update" && updates) return updates.act({ action: "check" });
      if (operation === "pair") { await session.pair(); return status(); }
      throw new Error("未知本机操作");
    });
    const setDesktop = value => { if (desktop !== value) { desktop = value; revision.change(); } };
    async function scan() {
      let found;
      try { found = await discover(); }
      catch (error) {
        if (error.code !== "ENOENT") { setDesktop("unavailable"); return; }
        await clearWindows();
        if (!activation.enabled) { setDesktop("disabled"); return; }
        const target = await identity();
        setDesktop(target ? "dock" : "waiting");
        if (dialog && dialog.target !== target) dialog.controller.abort();
        if (target && target !== startup.identity && !resuming && !stopped) {
          // A replacement process that also lacks a port must not start a quit loop.
          if (activation.autoActivate === true && freshLaunch(target) &&
              (!startup.autoAttempt || Date.now() - startup.autoAttempt >= 60000)) {
            await rememberLaunch(target, true);
            if (await identity() !== target || stopped || !activation.enabled || !activation.autoActivate || !freshLaunch(target)) return;
            // Keep this scan in flight until relaunch finishes, including the gap with no T3 process.
            if (!await reopen(target, { blockTelemetry: privacy.telemetry() })) throw new Error("T3 未能重新打开");
            return;
          }
          try {
            if (await foreground(target) && activation.enabled && !resuming && !stopped) {
              void confirmReopen(target, true).catch(error => console.error("Iris startup prompt:", error.message));
            }
          } catch (error) { console.error("Iris foreground check:", error.message); }
        }
        return;
      }
      dialog?.controller.abort();
      if (found.browserSocket && browserAddress !== found.browserSocket) {
        browser?.close(); browser = null; browserAddress = found.browserSocket;
        try { browser = await observeTargets(found, tick); }
        catch { browserAddress = null; }
      }
      const active = new Set(found.targets.map(target => `${found.port}/${target.id}`));
      for (const [key, window] of windows) if (!active.has(key)) { windows.delete(key); await window.close(); }
      for (const target of found.targets) {
        const key = `${found.port}/${target.id}`;
        if (windows.has(key) || stopped) continue;
        try {
          const window = await follow({ target, port: found.port, runtime, navigationBridge, keys, endpoint, status, telemetry: activation.enabled && privacy.telemetry(),
            closed: () => { if (windows.delete(key)) revision.change(); } });
          windows.set(key, window); revision.change();
        } catch { keys.revoke(target.id); }
      }
      if (windows.size && startup.autoAttempt) {
        delete startup.autoAttempt;
        await atomicJson(promptFile, startup, 0o600);
      }
      setDesktop(windows.size ? "connected" : "waiting-window");
    }
    function tick(restore = true) {
      if (!scanning && !stopped) {
        if (restore && activation.enabled) void session.restore();
        scanning = scan().catch(() => setDesktop("unavailable")).finally(() => { scanning = null; });
      }
      return scanning;
    }
    await writeResumeLauncher(dir);
    await restored;
    await tick(false);
    interval = setInterval(tick, pollMs);
    return { close, status, tick, port: http.address().port, windowVersion(id) {
      return [...windows.values()].find(window => window.id === id)?.loadedVersion();
    } };
  } catch (error) { await close(); throw error; }
}
