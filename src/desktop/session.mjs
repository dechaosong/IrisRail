import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { access } from "node:fs/promises";
import { buildCommand } from "../adapters/native-actions.mjs";
import { createProviderQuotas } from "./provider-quotas.mjs";
import { httpReader, shellData, threadData } from "../adapters/snapshots.mjs";
import { applyConfig, createRpc } from "../adapters/rpc.mjs";

const execute = promisify(execFile);
export const scopes = ["orchestration:read", "orchestration:operate", "diagnostics:read"];
const service = "io.github.dechaosong.irisrail.environment";
const account = "local-t3";

export function keychainStore() {
  async function get() {
    let stdout;
    try { ({ stdout } = await execute("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"])); }
    catch (error) { if (error.code === 44) return null; throw new Error("无法读取 IrisRail 钥匙串项目"); }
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

async function officialPair() {
  const args = ["pair", ...scopes.flatMap(scope => ["--scope", scope]), "--label", "IrisRail"];
  const executable = (await Promise.all([join(homedir(), ".local/bin/t3"), "/opt/homebrew/bin/t3", "/usr/local/bin/t3"]
    .map(async path => await access(path).then(() => path, () => null)))).find(Boolean) ?? "t3";
  try { return (await execute(executable, args, { timeout: 20000, maxBuffer: 256 * 1024 })).stdout; }
  catch { throw new Error("官方 t3 pair 未完成，请检查本机 T3 服务"); }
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

export function createSession({ store = keychainStore(), runPair = officialPair, fetcher = fetch, Socket = WebSocket,
  now = Date.now, changed = () => {}, codexProbe, antigravityProbe, settingsReader, stateDir, toolsDir } = {}) {
  let record, reader, rpc, config, quotas, pairing, timer, reconnect, routingReady = false, generation = 0, state = "disconnected";
  const views = new Map();
  function reset(nextState) {
    generation++;
    clearTimeout(timer); clearTimeout(reconnect);
    rpc?.close();
    quotas?.close();
    record = reader = rpc = config = quotas = null;
    routingReady = false;
    views.clear();
    state = nextState;
    changed();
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
    quotas = createProviderQuotas({ environmentId: value.environmentId, now, changed, codexProbe, antigravityProbe, settingsReader, stateDir, toolsDir });
    const stream = () => {
      if (generation !== epoch) return;
      rpc.request("subscribeServerConfig", { usageLimitSources: true }, event => {
        if (generation !== epoch) return;
        if (quotas.update(event)) routingReady = false;
        const next = applyConfig(config, event);
        if (next !== config || state !== "connected") { config = next; state = "connected"; changed(); }
      }).then(() => retry(), retry);
    };
    function retry(error) {
      if (generation !== epoch) return;
      if ([401, 403].includes(error?.status)) { reset("reconnect"); return; }
      state = "connecting";
      changed();
      reconnect = setTimeout(stream, 2500);
      reconnect.unref?.();
    }
    function expire() {
      if (generation !== epoch) return;
      const remaining = value.expiresAt - now();
      if (remaining <= 0) { reset("reconnect"); return; }
      timer = setTimeout(expire, Math.min(remaining, 2147483647));
      timer.unref?.();
    }
    expire(); stream();
  }
  async function descriptor(origin, expected) {
    const result = await httpReader(origin, fetcher, { credentials: "omit" }).descriptor(AbortSignal.timeout(5000));
    if (result.orchestrationProtocolVersion !== 2 || !result.environmentId || (expected && expected !== result.environmentId)) {
      throw new Error("本机环境身份或协议不匹配");
    }
    return result.environmentId;
  }
  async function restore() {
    const saved = await store.get();
    if (!saved) return;
    if (!(saved.expiresAt > now())) { reset("reconnect"); return; }
    await descriptor(saved.origin, saved.environmentId);
    start(saved);
  }
  async function issue(expected) {
    const { origin, code } = parseLocalPair(await runPair());
    const environmentId = await descriptor(origin, expected);
    const response = await fetcher(new URL("/oauth/token", origin), {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        subject_token: code, scope: scopes.join(" "), client_label: "IrisRail" })
    });
    if (!response.ok) throw new Error(`配对交换失败（HTTP ${response.status}）`);
    const grant = await response.json(), granted = new Set(grant.scope?.split(/\s+/));
    if (grant.token_type !== "Bearer" || typeof grant.access_token !== "string" || !grant.access_token ||
        !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 || granted.size !== scopes.length ||
        !scopes.every(scope => granted.has(scope))) throw new Error("配对凭据、权限或有效期无效");
    const value = { origin, environmentId, token: grant.access_token, expiresAt: now() + grant.expires_in * 1000 };
    const upstream = transport(value);
    try { await upstream.ready(); await store.set(value); }
    catch (error) { upstream.close(); throw error; }
    start(value, upstream);
    return environmentId;
  }
  function ensure(id) {
    if (!record || record.expiresAt <= now() || !id || id !== record.environmentId) throw new Error("请连接此会话所属的本机环境");
  }
  async function snapshot(ref) {
    const cached = views.get(ref.threadId);
    if (cached && now() - cached.at < 4500) return cached.promise;
    const signal = AbortSignal.timeout(5000);
    const promise = Promise.all([reader.shell(new URLSearchParams(), signal).then(shellData),
      ref.threadId ? reader.detail(ref.threadId, signal).then(value => threadData(value, ref.threadId)) : null])
      .then(([shell, detail]) => ({ shell, detail }));
    views.clear();
    views.set(ref.threadId, { at: now(), promise });
    return promise;
  }
  return {
    restore, close: () => reset("disconnected"),
    status: () => ({ connection: state, environmentId: record?.environmentId ?? null }),
    async pair(expected) {
      if (record && record.expiresAt > now()) { ensure(expected ?? record.environmentId); return record.environmentId; }
      if (!pairing) pairing = issue(expected).finally(() => { pairing = null; });
      const id = await pairing;
      if (expected && expected !== id) throw new Error("本机环境身份不匹配");
      return id;
    },
    async view(ref, custom = []) {
      ensure(ref.environmentId);
      const epoch = generation;
      const reading = quotas.view(), conversation = snapshot(ref);
      const [{ shell, detail }, result] = await Promise.all([conversation, routingReady ? reading : Promise.race([reading, conversation.then(() => null)])]);
      if (generation !== epoch) throw new Error("环境连接已更换");
      if (result) routingReady = true;
      else void reading.then(() => { if (generation === epoch && !routingReady) { routingReady = true; changed(); } });
      const accounts = result ?? {};
      const eligible = id => accounts[id] && !["proxy", "unverified", "unauthenticated", "externalUsage"].includes(accounts[id].status);
      const sources = list => list.map(source => ({ ...source, quotaAccounts: source.quotaAccounts.filter(account => eligible(account.providerInstanceId)) }));
      const publicConfig = config && { ...config, providers: config.providers.map(({ usageLimits, ...provider }) => provider),
        usageLimitSources: sources(config.usageLimitSources) };
      return { shell, detail, config: publicConfig, custom: sources(custom), quotas: accounts };
    },
    async refreshQuota({ environmentId, instanceId }) {
      ensure(environmentId);
      return quotas.refresh(instanceId);
    },
    async command({ environmentId, command }) {
      ensure(environmentId);
      const value = buildCommand(command.type, command.threadId, command.orderKey, command.commandId);
      await rpc.request("orchestration.dispatchCommand", value);
      views.clear();
      return { ok: true };
    }
  };
}
