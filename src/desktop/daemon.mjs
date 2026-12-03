import { version } from "../version.mjs";
import net from "node:net";
import { chmod, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { discovery, followWindow, watchTargets } from "./cdp.mjs";
import { stateDir, dockIdentity, promptDock, relaunch } from "./macos.mjs";
import { createHostPrivacy } from "./host-privacy.mjs";
import { t3StateDir } from "./quota-probes.mjs";
import { createSession } from "./session.mjs";
import { controlApi, revisions, windowCredentials } from "./control.mjs";
import { quotaSource } from "./source.mjs";
import { listenQuota } from "../quota/server.mjs";

const ipcFile = dir => join(dir, "control.sock");
export function localRequest(dir, operation) {
  return new Promise((resolve, reject) => {
    const peer = net.connect(ipcFile(dir));
    peer.setTimeout(30000, () => peer.destroy(new Error("IrisRail 守护响应超时")));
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
      if (input.length > 64) { peer.destroy(); return; }
      if (!input.includes("\n")) return;
      peer.off("data", receive);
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
    throw new Error("IrisRail 守护已在运行");
  }
  await chmod(ipcFile(dir), 0o600);
  return ipc;
}

export async function startDaemon({ dir = stateDir, port = 47331, discover = discovery, identity = dockIdentity,
  prompt = promptDock, reopen = relaunch, follow = followWindow, observeTargets = watchTargets, sessionOptions, privacyOptions, fetchSource, pollMs = 2500, managementKey, updates } = {}) {
  const revision = revisions(), keys = windowCredentials(), windows = new Map();
  const session = createSession({ quotaCacheFile: join(dir, "quota-cache.json"), ...sessionOptions, changed: revision.change });
  let sources, controller, ipc, interval, browser, browserAddress, stopped = false, scanning, prompting, lastPrompt, desktop = "waiting";
  const status = () => ({ service: "irisrail", version, daemon: "ready", desktop, windows: windows.size,
    ...session.status(), ...(updates && { pluginUpdates: updates.status() }), source: sources.status(), revision: revision.value() });
  const http = await listenQuota({ port, managementKey, source: () => sources.read(),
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
    stopped = true; clearInterval(interval); unsubscribeUpdates?.();
    revision.change();
    await scanning?.catch(() => {});
    await session.close();
    await clearWindows();
    http.closeAllConnections();
    await Promise.all([http, ipc].filter(Boolean).map(server => new Promise(resolve => server.close(resolve))));
  }
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = await stat(dir);
    if (info.uid !== process.getuid()) throw new Error("IrisRail 目录所有者不匹配");
    if ((info.mode & 0o077) !== 0) await chmod(dir, 0o700);
    sources = await quotaSource(dir, http.address().port, revision.change, fetchSource);
    const privacy = await createHostPrivacy({ dir, stateDir: sessionOptions?.stateDir ?? t3StateDir, ...privacyOptions,
      origin: session.origin, telemetry: async blocked => {
        await scanning;
        await Promise.all([...windows.values()].map(window => window.setTelemetry(blocked)));
      }, changed: revision.change });
    controller = controlApi({ keys, revision, status, session, sources, privacy, updates });
    const promptFile = join(dir, "prompted-process");
    lastPrompt = await readFile(promptFile, "utf8").catch(error => { if (error.code !== "ENOENT") throw error; return null; });
    const [runtime, navigationBridge] = await Promise.all(["ui-runtime.js", "edge-mv3/navigation-bridge.js"]
      .map(name => readFile(new URL("../../dist/" + name, import.meta.url), "utf8")));
    const restored = session.restore();
    ipc = await openIpc(dir, async operation => {
      if (operation === "status") return status();
      if (operation === "check-update" && updates) return updates.act({ action: "check" });
      if (operation === "pair") { await restored; await session.pair(); return status(); }
      throw new Error("未知本机操作");
    });
    const setDesktop = value => { if (desktop !== value) { desktop = value; revision.change(); } };
    async function scan() {
      let found;
      try { found = await discover(); }
      catch (error) {
        if (error.code !== "ENOENT") { setDesktop("unavailable"); return; }
        await clearWindows();
        const process = await identity();
        setDesktop(process ? "dock" : "waiting");
        if (process && process !== lastPrompt && !prompting && !stopped) {
          lastPrompt = process;
          await writeFile(promptFile, process, { mode: 0o600 });
          prompting = Promise.resolve().then(() => prompt()).then(async yes => {
            if (yes && !stopped) { await reopen(process, { blockTelemetry: privacy.telemetry() }); if (!stopped) void tick(); }
          }).catch(() => setDesktop("prompt-failed")).finally(() => { prompting = null; });
        }
        return;
      }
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
          const window = await follow({ target, port: found.port, runtime, navigationBridge, keys, endpoint, status, telemetry: privacy.telemetry(),
            closed: () => { if (windows.delete(key)) revision.change(); } });
          windows.set(key, window); revision.change();
        } catch { keys.revoke(target.id); }
      }
      setDesktop(windows.size ? "connected" : "waiting-window");
    }
    function tick(restore = true) {
      if (!scanning && !stopped) {
        if (restore) void session.restore();
        scanning = scan().catch(() => setDesktop("unavailable")).finally(() => { scanning = null; });
      }
      return scanning;
    }
    await restored;
    await tick(false);
    interval = setInterval(tick, pollMs);
    return { close, status, tick, port: http.address().port, windowVersion(id) {
      return [...windows.values()].find(window => window.id === id)?.loadedVersion();
    } };
  } catch (error) { await close(); throw error; }
}
