import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { access } from "node:fs/promises";
import { buildCommand, isRunning } from "../adapters/native-actions.mjs";
import { hasPendingRequest, RECOVERY_MAX_BATCH, RECOVERY_MAX_PROMPT } from "../adapters/recovery.mjs";
import { readThreadUsage } from "../adapters/usage-analysis.mjs";
import { replyUsage } from "../adapters/reply-usage.mjs";
import { sessionOutput } from "../adapters/metrics.mjs";
import { createProviderQuotas } from "./provider-quotas.mjs";
import { usageClient } from "./local-usage/client.mjs";
import { createWidgetSource } from "./widget-source.mjs";
import { launchQuotaThread } from "./quota-wakeup.mjs";
import { codexReceiptRecovery } from "./codex-receipt-recovery.mjs";
import { requestInputSources } from "./request-input.mjs";
import { applyShellEvent, httpReader, shellData, threadData } from "../adapters/snapshots.mjs";
import { applyConfig, createRpc } from "../adapters/rpc.mjs";

const execute = promisify(execFile);
export const scopes = ["orchestration:read", "orchestration:operate", "diagnostics:read"];
const service = "io.github.dechaosong.irisrail.environment";
const account = "local-t3";

export function keychainStore() {
  async function get() {
    let stdout;
    try { ({ stdout } = await execute("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"])); }
    catch (error) { if (error.code === 44) return null; throw new Error("无法读取 Iris 钥匙串项目"); }
    return JSON.parse(Buffer.from(stdout.trim(), "base64").toString());
  }
  return { get, async set(value) {
    const encoded = Buffer.from(JSON.stringify(value)).toString("base64");
    await new Promise((resolve, reject) => {
      const child = spawn("/usr/bin/security", ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
      child.once("error", () => reject(new Error("无法打开钥匙串")));
      child.once("exit", code => code === 0 ? resolve() : reject(new Error("无法保存配对授权")));
      child.stdin.on("error", reject);
      child.stdin.end(`add-generic-password -U -s ${service} -a ${account} -w ${encoded}\n`);
    });
    if ((await get())?.token !== value.token) throw new Error("钥匙串未保存配对授权");
  } };
}

async function officialPair(signal) {
  const args = ["pair", ...scopes.flatMap(scope => ["--scope", scope]), "--label", "Iris"];
  const executable = (await Promise.all([join(homedir(), ".local/bin/t3"), "/opt/homebrew/bin/t3", "/usr/local/bin/t3"]
    .map(async path => await access(path).then(() => path, () => null)))).find(Boolean) ?? "t3";
  try { return (await execute(executable, args, { timeout: 20000, maxBuffer: 256 * 1024, signal })).stdout; }
  catch { signal.throwIfAborted(); throw new Error("官方 t3 pair 未完成，请检查本机 T3 服务"); }
}

const loopbackHosts = ["127.0.0.1", "[::1]", "localhost"];
export function parseLocalPair(text) {
  const match = /^Pairing URL:\s*(\S+)\s*$/m.exec(text);
  let url;
  try { url = new URL(match?.[1]); } catch { throw new Error("未取得本机配对地址"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/pair" || url.search) {
    throw new Error("配对目标必须是本机回环地址");
  }
  let origin = url.origin;
  if (!loopbackHosts.includes(url.hostname)) {
    const header = /^Pairing with .+ \((https?:\/\/[^)\s]+)\)\.\s*$/m.exec(text);
    let local;
    try { local = new URL(header?.[1]); } catch { throw new Error("配对目标必须是本机回环地址"); }
    if (local.protocol !== url.protocol || !loopbackHosts.includes(local.hostname) || local.port !== url.port ||
        local.username || local.password || local.pathname !== "/" || local.search || local.hash) {
      throw new Error("配对目标必须是本机回环地址");
    }
    origin = local.origin;
  }
  const code = new URLSearchParams(url.hash.slice(1)).get("token");
  if (!code) throw new Error("未取得一次性配对码");
  return { origin, code };
}

export function createSession({ store = keychainStore(), runPair = officialPair, fetcher = fetch, Socket = WebSocket, widgetsOnly = false,
  historyFile, activityProbe, usageOptions = {},
  now = Date.now, changed = () => {}, codexProbe, antigravityProbe, settingsReader, stateDir, toolsDir, quotaCacheFile, wakeupFile, wakeupProbe, codexRecovery, recoveryStaggerMs = 400 } = {}) {
  let record, reader, rpc, config, quotas, pairing, timer, connectionGeneration, generation = 0, state = "disconnected";
  let configLive, liveShell, shellLive, fallback, widgets, shellRevision = 0;
  let restoring, restoringEnvironment, restorePending = true;
  let lifetime = new AbortController();
  const retries = new Set(), details = new Map(), recoveredRuns = new Set(), recoveringThreads = new Set();
  const shellVersions = new WeakMap();
  const inputs = requestInputSources({ stateDir, settingsReader, now });
  const recovery = codexRecovery ?? codexReceiptRecovery({ stateDir, settingsReader });
  function waitSignal(ms, signal) {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason ?? new Error("aborted")); return; }
      const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error("aborted")); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  function rememberRecovered(key) {
    if (recoveredRuns.has(key)) return;
    if (recoveredRuns.size >= 500) recoveredRuns.delete(recoveredRuns.values().next().value);
    recoveredRuns.add(key);
  }
  function reset(nextState) {
    generation++;
    clearTimeout(timer);
    for (const retry of retries) clearTimeout(retry);
    retries.clear();
    rpc?.close();
    quotas?.close();
    widgets?.close();
    widgets = null;
    record = reader = rpc = config = quotas = null;
    restoringEnvironment = null;
    connectionGeneration = null;
    configLive = shellLive = false;
    liveShell = fallback = null;
    details.clear();
    recoveredRuns.clear();
    recoveringThreads.clear();
    inputs.clear();
    recovery.clear?.();
    state = nextState;
    changed();
  }
  const rejected = error => error?.code === "ENVIRONMENT_MISMATCH" || [401, 403].includes(error?.status);
  async function authorized(operation) {
    const epoch = generation;
    try { return await operation; }
    catch (error) {
      if (generation === epoch && rejected(error)) reset("reconnect");
      throw error;
    }
  }
  function transport(value) {
    return createRpc({ origin: value.origin, headers: { Authorization: `Bearer ${value.token}` }, fetcher, Socket });
  }
  function start(value, upstream = transport(value)) {
    reset("connecting");
    const epoch = generation;
    record = value;
    const headers = { Authorization: `Bearer ${value.token}` };
    reader = httpReader(value.origin, fetcher, { headers, credentials: "omit" });
    rpc = upstream;
    connectionGeneration = randomUUID();
    widgets = createWidgetSource({ recordHistory: usageOptions.history === true, environment: value.environmentId, now, local:usageClient(), stateDir, toolsDir, historyFile, activityProbe,
      request: (tag, payload, signal) => authorized(upstream.request(tag, payload, null, false, signal)) });
    const launchWakeupTask = (task, signal, verifyLogin) => launchQuotaThread((tag, payload) => {
      signal.throwIfAborted();
      ensure(value.environmentId);
      const provider = config?.providers.find(item => item.instanceId === task.instanceId);
      if (generation !== epoch || !configLive || provider?.driver !== "antigravity" || provider.enabled === false ||
          !provider.models?.some(item => item.slug === task.model)) throw new Error("额度激活账号或模型已变更");
      return authorized(upstream.request(tag, payload, null, false, signal));
    }, task, signal, verifyLogin);
    if (!widgetsOnly) quotas = createProviderQuotas({ environmentId: value.environmentId, now, changed, codexProbe, antigravityProbe,
      settingsReader, stateDir, toolsDir, quotaCacheFile, wakeupFile, wakeupProbe, launchWakeupTask });
    let validation;
    function follow(tag, payload, receive, lost) {
      let streamId = 0;
      async function stream(reconnecting = false) {
        if (generation !== epoch) return;
        const id = ++streamId;
        try {
          if (reconnecting) {
            validation ??= descriptor(value.origin, value.environmentId).finally(() => { validation = null; });
            await validation;
          }
          if (generation !== epoch) return;
          await upstream.request(tag, payload, event => {
            if (generation === epoch && streamId === id) receive(event);
          });
        } catch (error) {
          if (generation !== epoch) return;
          if (rejected(error)) { reset("reconnect"); return; }
        }
        if (generation !== epoch) return;
        streamId++;
        lost();
        const retry = setTimeout(() => { retries.delete(retry); void stream(true); }, 2500);
        retries.add(retry);
        retry.unref?.();
      }
      void stream();
    }
    function expire() {
      if (generation !== epoch) return;
      const remaining = value.expiresAt - now();
      if (remaining <= 0) { reset("reconnect"); return; }
      timer = setTimeout(expire, Math.min(remaining, 2147483647));
      timer.unref?.();
    }
    expire();
    follow("subscribeServerConfig", { usageLimitSources: true }, event => {
      const previousUsageRevision = widgets.revision();
      widgets.update(event);
      if (widgetsOnly) {
        if (event.type === "snapshot") { configLive = true; state = "connected"; changed(); }
        return;
      }
      if (quotas.update(event)) void quotas.readRouting();
      const next = applyConfig(config, event), wasLive = configLive;
      if (event.type === "snapshot") { configLive = true; quotas.setWakeupLive(true); }
      if (next !== config || wasLive !== configLive || previousUsageRevision !== widgets.revision()) {
        config = next;
        state = "connected";
        changed();
      }
    }, () => {
      if (configLive) { configLive = false; widgets.invalidate(); quotas?.setWakeupLive(false); changed(); }
    });
    if (widgetsOnly) return;
    let shellNotice = false, afterSequence;
    function shellChanged() {
      fallback = null;
      if (shellNotice) return;
      shellNotice = true;
      queueMicrotask(() => {
        shellNotice = false;
        if (generation === epoch) { shellRevision++; changed(); }
      });
    }
    function loseShell() {
      const wasLive = shellLive;
      shellLive = false;
      liveShell = null;
      afterSequence = undefined;
      if (wasLive) shellChanged();
    }
    follow("orchestration.subscribeShell", { requestCompletionMarker: true }, event => {
      if (event.kind === "snapshot-required") { loseShell(); return; }
      if (event.kind === "synchronized") {
        if (liveShell && !shellLive) { shellLive = true; shellChanged(); }
        return;
      }
      const next = applyShellEvent(liveShell, event, afterSequence);
      if (next === liveShell) return;
      liveShell = next;
      if (event.kind === "snapshot" && event.resolvedRepositoryIdentityRoots === undefined) afterSequence = next.sequence;
      if (Number.isSafeInteger(event.sequence)) afterSequence = event.sequence;
      if (shellLive) shellChanged();
    }, loseShell);
  }
  async function descriptor(origin, expected, signal = lifetime.signal) {
    const result = await httpReader(origin, fetcher, { credentials: "omit" }).descriptor(AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    if (result?.orchestrationProtocolVersion !== 2 || typeof result.environmentId !== "string" || !result.environmentId || (expected && expected !== result.environmentId)) {
      throw Object.assign(new Error("本机环境身份或协议不匹配"), { code: "ENVIRONMENT_MISMATCH" });
    }
    return result.environmentId;
  }
  function restore() {
    if (restoring) return restoring;
    if (!restorePending || record || pairing) return Promise.resolve();
    const epoch = generation;
    restoring = (async () => {
      const saved = await store.get();
      if (generation !== epoch) return;
      if (!saved) { restorePending = false; if (restoringEnvironment) reset("disconnected"); return; }
      const origin = URL.parse(saved.origin);
      if (!Number.isFinite(saved.expiresAt) || saved.expiresAt <= now() || !saved.environmentId || !saved.token ||
          origin?.origin !== saved.origin || !["http:", "https:"].includes(origin?.protocol) || !loopbackHosts.includes(origin.hostname)) {
        restorePending = false;
        reset("reconnect");
        return;
      }
      if (restoringEnvironment !== saved.environmentId) { restoringEnvironment = saved.environmentId; changed(); }
      await descriptor(saved.origin, saved.environmentId);
      if (generation !== epoch) return;
      restorePending = false;
      if (saved.expiresAt <= now()) reset("reconnect");
      else start(saved);
    })().catch(error => {
      if (generation === epoch && rejected(error)) {
        restorePending = false;
        reset("reconnect");
      }
    }).finally(() => { restoring = null; });
    return restoring;
  }
  async function issue(expected, signal) {
    const epoch = generation;
    const output = await runPair(signal);
    signal.throwIfAborted();
    const { origin, code } = parseLocalPair(output);
    const environmentId = await descriptor(origin, expected, signal);
    const response = await fetcher(new URL("/oauth/token", origin), {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        subject_token: code, scope: scopes.join(" "), client_label: "Iris" })
    });
    if (!response.ok) throw new Error(`配对交换失败（HTTP ${response.status}）`);
    const grant = await response.json(), granted = new Set(grant.scope?.split(/\s+/));
    if (grant.token_type !== "Bearer" || typeof grant.access_token !== "string" || !grant.access_token ||
        !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 || granted.size !== scopes.length ||
        !scopes.every(scope => granted.has(scope))) throw new Error("配对凭据、权限或有效期无效");
    const value = { origin, environmentId, token: grant.access_token, expiresAt: now() + grant.expires_in * 1000 };
    const upstream = transport(value);
    try {
      await upstream.ready();
      if (epoch !== generation) throw new Error("环境连接已更换");
      await store.set(value);
      if (epoch !== generation) throw new Error("环境连接已更换");
    }
    catch (error) { upstream.close(); throw error; }
    restorePending = false;
    start(value, upstream);
    return environmentId;
  }
  function ensure(id) {
    if (!record || record.expiresAt <= now() || !id || id !== record.environmentId) throw new Error("请连接此会话所属的本机环境");
  }
  function readShell() {
    if (shellLive) return liveShell;
    if (fallback && now() - fallback.at < 4500) return fallback.promise;
    const promise = authorized(reader.shell(new URLSearchParams(), AbortSignal.timeout(5000))).then(snapshot => {
      const shell = shellData(snapshot);
      if (!shell) throw new Error("不兼容的 shell 快照");
      return shell;
    }).catch(error => {
      if (fallback?.promise === promise) fallback = null;
      throw error;
    });
    fallback = { at: now(), promise };
    return promise;
  }
  function readDetail(id) {
    if (!id) return null;
    if (!details.has(id)) {
      const pending = authorized(reader.detail(id, AbortSignal.timeout(8000))).finally(() => {
        if (details.get(id) === pending) details.delete(id);
      });
      details.set(id, pending);
    }
    return details.get(id);
  }
  return {
    restore, resume() {
      if (lifetime.signal.aborted) lifetime = new AbortController();
      restorePending = true;
      return restore();
    }, close() {
      const saved = quotas?.flushCache();
      lifetime.abort(new Error("Iris 已停用"));
      restorePending = false; reset("disconnected");
      return saved;
    },
    origin: () => record?.origin,
    configureUsage(options) {
      usageOptions = options;
      widgets?.configure(options.history);
      changed();
    },
    async widgetRequest(operation) {
      if (!configLive || !widgets) throw new Error("请先连接 T3 并完成 Iris 配对");
      if (operation === "widgets") return widgets.catalog();
      if (operation === "widgets-config") return widgets.catalog(true);
      try { return await widgets.collect(JSON.parse(operation.slice("widgets-read ".length)), !widgetsOnly); }
      catch { throw new Error("额度或授权发生变化，请重新读取"); }
    },
    status: () => ({ connection: restoringEnvironment ? "connecting" : state, environmentId: record?.environmentId ?? restoringEnvironment ?? null,
      ...(connectionGeneration && { connectionGeneration, shellRevision }),
      ...(configLive && widgets && { usageOptions, localUsageRevision:widgets.revision(), accountAliasRevision:widgets.aliasRevision() }) }),
    setAccountAlias(input) {
      ensure(input.environmentId);
      if (!usageOptions.accountUsage || !configLive || !widgets) throw Error("usage_scope_changed");
      const result = widgets.setAlias(input);
      changed();
      return result;
    },
    async pair(expected) {
      const { signal } = lifetime;
      if (restoring) await restoring;
      if (pairing?.signal.aborted) await Promise.allSettled([pairing.promise]);
      signal.throwIfAborted();
      if (record && record.expiresAt > now()) { ensure(expected ?? record.environmentId); return record.environmentId; }
      if (!pairing) pairing = { signal, promise: issue(expected, signal).finally(() => { pairing = null; }) };
      const id = await pairing.promise;
      if (expected && expected !== id) throw new Error("本机环境身份不匹配");
      return id;
    },
    async view(ref, custom = [], requestSignal) {
      ensure(ref.environmentId);
      const epoch = connectionGeneration;
      if (ref.detailOnly === true && (ref.localUsage === true || ref.accountUsage === true)) {
        if (!configLive || !widgets || ref.revision !== widgets.revision()) throw Error("usage_scope_changed");
        const account = ref.accountUsage === true;
        if (!(account ? usageOptions.accountUsage : usageOptions.localUsage)) throw Error("usage_disabled");
        const read = account ? widgets.accountReport : widgets.localReport;
        const report = await read(ref.usageOptions ?? {}, requestSignal ?? lifetime.signal, !!usageOptions.daily);
        if (epoch !== connectionGeneration || !configLive || report.revision !== widgets?.revision()) throw Error("usage_scope_changed");
        return ref.accountUsage === true ? { accountUsage:report } : { localUsage:report };
      }
      if (ref.detailOnly === true && ref.usageAnalysis === true) {
        if (typeof ref.threadId !== "string" || !ref.threadId) throw new Error("invalid_thread");
        const options = ref.usageOptions && typeof ref.usageOptions === "object" && !Array.isArray(ref.usageOptions) ? ref.usageOptions : {};
        const history = options.history === true;
        const signal = AbortSignal.any([requestSignal, lifetime.signal, AbortSignal.timeout(history || options.compositionFor ? 30000 : 8000)].filter(Boolean));
        if (!options.statistics && typeof options.compositionFor === "string") {
          const details = await inputs.readDetails(ref, options.compositionFor, options.localInputKey, signal);
          signal.throwIfAborted();
          if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
          return { usageAnalysis:{ environmentId:ref.environmentId, threadId:ref.threadId, compositionFor:options.compositionFor,
            ...(details ?? { composition:null }) } };
        }
        const authorizedReader = {
          detail: (id, s) => authorized(reader.detail(id, s)),
          history: (id, s) => authorized(reader.history(id, s)),
          historyResponse: (id, s) => authorized(reader.historyResponse(id, s)),
          rememberInputs: inputs.remember,
          recoverReceipts: recovery.recover
        };
        const usageAnalysis = await readThreadUsage(authorizedReader, ref, { ...options, history },
          (threadId, itemId, s) => authorized(rpc.request("orchestration.getTurnItem", { threadId, itemId }, null, false, s)), signal);
        signal.throwIfAborted();
        if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
        return { usageAnalysis };
      }
      if (ref.archivedOnly === true) {
        const signal = AbortSignal.any([requestSignal, lifetime.signal, AbortSignal.timeout(10000)].filter(Boolean));
        const snapshot = await authorized(rpc.request("orchestration.getArchivedShellSnapshot", {}, null, false, signal));
        signal.throwIfAborted();
        if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
        const archivedShell = shellData(snapshot);
        if (!archivedShell) throw new Error("不兼容的归档快照");
        return { archivedShell };
      }
      if (ref.detailOnly === true) {
        const snapshot = await readDetail(ref.threadId);
        if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
        return { detail: snapshot && threadData(snapshot, ref.threadId, ref.includeCollaboration === true) };
      }
      if (ref.shellOnly !== true) void quotas.readRouting();
      let initialShell, shellError = false;
      try { initialShell = await readShell(); }
      catch (error) {
        if (ref.shellOnly === true || rejected(error)) throw error;
        shellError = true;
      }
      if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
      if (ref.shellOnly === true) return { shell: shellLive ? liveShell : initialShell };
      await quotas.cacheReady();
      if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
      const shell = shellLive ? liveShell : initialShell;
      const activeInstance = ref.instanceId ?? shell?.threads?.find(item => item.id === ref.threadId)?.providerInstanceId;
      const accounts = quotas.snapshot(activeInstance, !configLive);
      const eligible = id => accounts[id] && !["proxy", "unverified", "unauthenticated", "interactionRequired", "externalUsage"].includes(accounts[id].status);
      const sources = list => list.map(source => ({ ...source, quotaAccounts: source.quotaAccounts.filter(account => eligible(account.providerInstanceId)) }));
      const publicConfig = config && { ...config, providers: config.providers.map(({ usageLimits, ...provider }) => provider),
        usageLimitSources: sources(config.usageLimitSources) };
      // Project supplements and local unread changes can replace a shell without
      // advancing its sequence. Associate the version with the immutable object.
      let shellVersion;
      if (shellLive && shell && ref.includeDetail === false) {
        if (!shellVersions.has(shell)) shellVersions.set(shell, randomUUID());
        shellVersion = shellVersions.get(shell);
      }
      return { ...(shellVersion && { shellVersion }), ...(!shellVersion || ref.shellVersion !== shellVersion ? { shell } : {}),
        ...(shellError && !shell && { shellError }), config: publicConfig, custom: sources(custom), quotas: accounts };
    },
    async history({ environmentId, threadId, summary, collaboration }) {
      ensure(environmentId);
      if (typeof threadId !== "string" || !threadId) throw new Error("invalid_thread");
      const epoch = connectionGeneration;
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(12000)]);
      const snapshot = await authorized(["reply-usage", "throughput", "collaboration", "collaboration-record", "collaboration-inbox"].includes(summary)
        ? reader.summary({ environmentId, threadId, collaboration }, summary, signal) : reader.history(threadId, signal));
      if (connectionGeneration !== epoch) throw new Error("环境连接已更换");
      if (summary === "reply-usage") return replyUsage(snapshot, { environmentId, threadId });
      if (summary === "throughput") {
        return snapshot?.projection?.thread?.id === threadId && !snapshot.hasMoreHistory ? sessionOutput(snapshot.projection) : null;
      }
      return snapshot;
    },
    async refreshQuota({ environmentId, instanceId, ifStale }) {
      ensure(environmentId);
      return quotas.refresh(instanceId, ifStale === true);
    },
    async configureWakeup({ environmentId, generation, ...options }) {
      ensure(environmentId);
      if (!configLive || generation !== connectionGeneration) throw new Error("quota_scope_changed");
      const result = await quotas.configureWakeup(options);
      if (!configLive || generation !== connectionGeneration) throw new Error("quota_scope_changed");
      return result;
    },
    async command({ environmentId, command }) {
      ensure(environmentId);
      const fork = command.type === "thread.fork";
      const threadId = fork ? command.sourceThreadId : command.threadId;
      const value = buildCommand(command.type, threadId, fork ? command : command.orderKey, command.commandId);
      await authorized(rpc.request("orchestration.dispatchCommand", value));
      if (command.type === "thread.mark-unread" && liveShell) {
        liveShell = { ...liveShell, threads: liveShell.threads.map(thread => {
          if (thread.id !== command.threadId) return thread;
          const completed = Date.parse(thread.latestRunCompletedAt ?? "");
          return { ...thread, lastVisitedAt: Number.isFinite(completed) ? new Date(completed - 1).toISOString() :
            typeof thread.latestRunCompletedAt === "number" ? thread.latestRunCompletedAt - 1 : null };
        }) };
      }
      fallback = null;
      details.delete(threadId);
      return { ok: true };
    },
    async recoverBatch({ environmentId, items, text }, requestSignal) {
      ensure(environmentId);
      const trimmed = typeof text === "string" ? text.trim() : "";
      if (!Array.isArray(items) || items.length === 0 || items.length > RECOVERY_MAX_BATCH ||
          !trimmed || trimmed.length > RECOVERY_MAX_PROMPT ||
          !items.every(item => item && typeof item === "object" && !Array.isArray(item) &&
            typeof item.threadId === "string" && item.threadId.length > 0 &&
            typeof item.expectedRunId === "string" && item.expectedRunId.length > 0)) {
        throw Object.assign(new Error("invalid_recovery_batch"), { code: "invalid_recovery_batch" });
      }
      const epoch = connectionGeneration;
      const terminal = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
      const signal = requestSignal ? AbortSignal.any([requestSignal, lifetime.signal]) : lifetime.signal;
      const results = [];
      let stagger = false;
      for (const { threadId, expectedRunId } of items) {
        if (signal.aborted || connectionGeneration !== epoch) break;
        const runKey = `${environmentId}:${threadId}:${expectedRunId}`;
        const threadKey = `${environmentId}:${threadId}`;
        if (recoveredRuns.has(runKey) || recoveringThreads.has(threadKey)) {
          results.push({ threadId, expectedRunId, outcome: "skipped_duplicate" });
          continue;
        }
        recoveringThreads.add(threadKey);
        try {
          // Read the current provider tasks after the delay, just before dispatch.
          if (stagger) {
            await waitSignal(recoveryStaggerMs, signal);
            if (signal.aborted || connectionGeneration !== epoch) break;
            stagger = false;
          }
          const itemSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
          const snapshot = await authorized(reader.detail(threadId, itemSignal));
          if (signal.aborted || connectionGeneration !== epoch) break;
          const projection = snapshot?.projection, thread = projection?.thread;
          if (!projection || thread?.id !== threadId || thread.archivedAt || thread.deletedAt || thread.settledAt) {
            results.push({ threadId, expectedRunId, outcome: "skipped_changed" });
            continue;
          }
          const runs = Array.isArray(projection.runs) ? projection.runs.filter(run => run && (!run.threadId || run.threadId === threadId)) : [];
          if (isRunning(thread) || runs.some(run => !terminal.has(run.status))) {
            results.push({ threadId, expectedRunId, outcome: "skipped_running" });
            continue;
          }
          const current = shellLive && liveShell.sequence >= snapshot.snapshotSequence &&
            liveShell.threads.find(row => row.id === threadId);
          if (current?.needsUserAction || hasPendingRequest(projection)) {
            results.push({ threadId, expectedRunId, outcome: "skipped_blocked" });
            continue;
          }
          const latestRun = runs.length ? runs.reduce((best, item) => ((item.ordinal ?? 0) >= (best.ordinal ?? 0) ? item : best), runs[0]) : null;
          const latestId = latestRun?.id ?? thread.latestRunId;
          const latestStatus = latestRun?.status ?? thread.status;
          if ((thread.latestRunId && thread.latestRunId !== expectedRunId) || latestId !== expectedRunId || latestStatus !== "failed") {
            results.push({ threadId, expectedRunId, outcome: "skipped_changed" });
            continue;
          }
          const modelSelection = thread.modelSelection ?? latestRun?.modelSelection;
          if (!modelSelection || typeof modelSelection.instanceId !== "string" || !modelSelection.instanceId ||
              typeof modelSelection.model !== "string" || !modelSelection.model) {
            results.push({ threadId, expectedRunId, outcome: "skipped_blocked" });
            continue;
          }
          await authorized(rpc.request("orchestration.dispatchCommand", {
            type: "message.dispatch",
            commandId: randomUUID(),
            createdBy: "user",
            creationSource: "web",
            threadId,
            messageId: randomUUID(),
            text: trimmed,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "start_immediately" }
          }, null, false, itemSignal));
          rememberRecovered(runKey);
          stagger = recoveryStaggerMs > 0;
          details.delete(threadId);
          fallback = null;
          results.push({ threadId, expectedRunId, outcome: "dispatched" });
        } catch (error) {
          if (rejected(error)) throw error;
          if (signal.aborted || connectionGeneration !== epoch) break;
          results.push({ threadId, expectedRunId, outcome: "failed", error: error?.message || "dispatch_failed" });
        } finally {
          recoveringThreads.delete(threadKey);
        }
      }
      return { results };
    }
  };
}
