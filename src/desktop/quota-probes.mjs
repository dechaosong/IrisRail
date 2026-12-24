import { setTimeout as delay } from "node:timers/promises";
import { version } from "../version.mjs";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, realpath, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export const t3StateDir = process.env.T3CODE_STATE_DIR || join(process.env.T3CODE_HOME || join(homedir(), ".t3"), "userdata");
export const t3ToolsDir = join(dirname(t3StateDir), "tools");
export function antigravityProfile(instanceId, stateDir = t3StateDir) {
  return join(stateDir, "providers", "antigravity", createHash("sha256").update(instanceId).digest("hex"), "antigravity-acp");
}
const jsonFile = async path => JSON.parse(await readFile(path, "utf8"));
const expand = value => value?.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
const executable = name => process.platform === "win32" ? `${name}.exe` : name;

export function accountKey(email) {
  return typeof email === "string" && email.trim() ? createHash("sha256").update(email.trim().toLowerCase()).digest("hex") : null;
}

// Keep the login and the instance separate. One login can back several T3 instances.
export function quotaAccountKeys(environment, provider, instanceId, auth) {
  const login = auth?.email?.trim().toLowerCase() || auth?.profileId;
  const scope = [environment, provider, login, auth?.workspaceId];
  const digest = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return { identity: login && digest(scope), key: digest([...scope, instanceId]) };
}

function environmentValue(variables, name) {
  return Array.isArray(variables) ? variables.find(item => item.name === name)?.value : variables?.[name];
}

export function instanceRoute(instance = {}) {
  const config = instance.config ?? {};
  const args = (Array.isArray(config.launchArgs) ? config.launchArgs.join(" ") : String(config.launchArgs ?? "")).replaceAll('\\"', '"');
  const assignments = new Map();
  for (const [, key, double, single, bare] of args.matchAll(/(?:^|[\s"'])([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g)) {
    assignments.set(key, double ?? single ?? bare);
  }
  const variables = instance.environment ?? config.environment;
  const provider = assignments.get("model_provider") || "openai";
  const base = assignments.get(`model_providers.${provider}.base_url`) ??
    (provider === "openai" ? assignments.get("openai_base_url") ?? environmentValue(variables, "OPENAI_BASE_URL") : undefined);
  const target = typeof base === "string" ? base.trim() : "";
  const url = URL.parse(target);
  const authority = /^https?:\/\/(\[[^\]]+\]|[^:/?#]+)(?::\d+)?(?:[/?#]|$)/i.exec(target)?.[1].toLowerCase();
  const direct = url && url.hostname === authority && !url.username && !url.password;
  const loopbackBridge = Boolean(direct && ["127.0.0.1", "localhost", "[::1]"].includes(authority));
  const bridgeNoAuth = Boolean(loopbackBridge && assignments.get(`model_providers.${provider}.requires_openai_auth`)?.toLowerCase() === "false");
  const official = direct && ["https://api.openai.com", "https://chatgpt.com"].includes(url.origin);
  const proxy = !(loopbackBridge || official || ((base == null || base === "" || (typeof base === "string" && !target)) && provider === "openai"));
  const home = environmentValue(variables, "CODEX_HOME");
  return { proxy, loopbackBridge, ...(bridgeNoAuth && { bridgeNoAuth: true }), binary: expand(config.binaryPath?.trim()), shadowHome: expand(config.shadowHomePath?.trim()),
    home: expand(config.homePath?.trim() || (typeof home === "string" && home.trim()) || undefined) };
}

export async function readRoutes(instanceIds, stateDir = t3StateDir) {
  let settings;
  try { settings = await jsonFile(join(stateDir, "settings.json")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return Object.fromEntries(instanceIds.map(id => [id, instanceRoute(settings?.providerInstances?.[id])]));
}

function probeEnvironment() {
  const env = Object.fromEntries(["HOME", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SystemRoot",
    "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR",
    "XDG_CONFIG_HOME", "XDG_DATA_HOME", "DBUS_SESSION_BUS_ADDRESS"].filter(name => process.env[name]).map(name => [name, process.env[name]]));
  const paths = [dirname(process.execPath), ...(env.PATH ?? "").split(delimiter),
    ...(process.platform === "win32" ? [] : [join(homedir(), ".local/bin"), join(homedir(), ".npm-global/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])];
  env.PATH = [...new Set(paths.filter(Boolean))].join(delimiter);
  return env;
}

const browserBlocked = "IRISRAIL_BROWSER_BLOCKED";
const authPrompt = /authentication required|not logged in|verify your google account|please sign in/i;

function probeProcess(binary, args, { env, signal, timeout, interactive, inspectStdout = true, receive }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const detached = process.platform !== "win32";
    const unavailable = () => new Error("订阅额度暂时无法读取");
    let child;
    try {
      child = spawn(binary, args, { env, cwd: tmpdir(), detached, windowsHide: true, stdio: [interactive ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch { reject(unavailable()); return; }
    let buffered = "", bytes = 0, value, done = false, closed = false;
    const abort = () => finish(null);
    const timer = setTimeout(abort, timeout);
    function finish(result) {
      if (done) return;
      done = true;
      value = result;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.stdin?.end();
      if (child.pid && (detached || !closed)) {
        try { if (detached) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { child.kill(); }
      }
    }
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", abort);
    child.stdin?.on("error", abort);
    function inspect(recent, part) {
      const text = recent + part;
      if (authPrompt.test(text)) finish({ unauthenticated: true });
      else if (text.includes(browserBlocked)) finish({ interactionRequired: true });
      return text.slice(-128);
    }
    let stderr = "", stdout = "";
    child.stderr.setEncoding("utf8").on("data", part => { if (!done) stderr = inspect(stderr, part); });
    const write = packet => child.stdin.write(JSON.stringify(packet) + "\n");
    function message(line) {
      try { receive(JSON.parse(line), write, finish); } catch { finish(null); }
    }
    child.stdout.setEncoding("utf8").on("data", part => {
      if (done) return;
      if (inspectStdout) stdout = inspect(stdout, part);
      if (done) return;
      bytes += Buffer.byteLength(part);
      if (bytes > 1024 * 1024) { finish(null); return; }
      buffered += part;
      if (!interactive) {
        const text = buffered.trim();
        if (!text.endsWith("}")) return;
        for (const candidate of new Set([text, text.slice(text.lastIndexOf("\n") + 1).trim()])) {
          if (!candidate.startsWith("{")) continue;
          let packet;
          try { packet = JSON.parse(candidate); } catch (error) {
            if (error instanceof SyntaxError) continue;
            throw error;
          }
          receive(packet, write, finish);
          break;
        }
        return;
      }
      const lines = buffered.split("\n");
      buffered = lines.pop();
      for (const line of lines) if (!done && line.trim()) message(line);
    });
    child.once("close", code => {
      closed = true;
      if (!done && !code && buffered.trim()) message(buffered);
      if (!done) finish(null);
      if (value != null) resolve(value);
      else reject(unavailable());
    });
    if (interactive) child.once("spawn", () => {
      if (!done) write({ id: 1, method: "initialize",
        params: { clientInfo: { name: "irisrail", version }, capabilities: { experimentalApi: true } } });
    });
  });
}

async function available(path) {
  return access(path, constants.X_OK).then(() => true, () => false);
}

export async function codexBinary(preferred, toolsDir) {
  if (preferred) {
    const candidates = /[\\/]/.test(preferred) ? [preferred] : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(dir => join(dir, preferred));
    for (const file of candidates) if (await available(file)) return file;
  }
  const root = join(toolsDir, "codex"), name = executable("codex");
  const active = await jsonFile(join(root, "active.json")).catch(() => null);
  const managed = typeof active?.version === "string" && /^[\w.-]+$/.test(active.version) && !active.version.startsWith(".")
    ? join(root, active.version, "bin", name) : null;
  for (const file of [managed, join(homedir(), ".local/bin", name), join(homedir(), ".npm-global/bin", name), join("/opt/homebrew/bin", name), join("/usr/local/bin", name)].filter(Boolean)) {
    if (await available(file)) return file;
  }
  return name;
}

export async function codexProbe({ binary, home, toolsDir = t3ToolsDir, signal }) {
  const env = probeEnvironment();
  if (home) env.CODEX_HOME = home;
  let account, limits;
  return probeProcess(await codexBinary(binary, toolsDir), ["app-server"], { env, signal, timeout: 12000, interactive: true,
    receive(packet, write, finish) {
      if (packet.id == null) return;
      if (packet.error) { finish(null); return; }
      if (packet.id === 1) {
        write({ method: "initialized" });
        write({ id: 2, method: "account/read", params: { refreshToken: false } });
        write({ id: 3, method: "account/rateLimits/read", params: {} });
      }
      if (packet.id === 2) {
        const identity = packet.result?.account;
        if (identity?.type !== "chatgpt") { finish({ unauthenticated: true }); return; }
        account = { key: accountKey(identity.email), planType: identity.planType };
      }
      if (packet.id === 3) limits = packet.result;
      if (account && limits) finish({ account, limits });
    } });
}

function codexActivityDays(buckets) {
  if (!Array.isArray(buckets)) return { status: "unavailable" };
  const daily = new Map();
  let latest = -Infinity;
  for (const bucket of buckets) {
    const day = bucket?.startDate, tokens = bucket?.tokens;
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(tokens) || tokens < 0) continue;
    const time = Date.parse(day);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== day) continue;
    if (daily.has(time) && daily.get(time).tokens !== tokens) return { status: "unavailable" };
    daily.set(time, { day, tokens });
    latest = Math.max(latest, time);
  }
  if (!daily.size) return { status: "unavailable" };
  // Keep the server's calendar dates, including gaps, independent of the local time zone.
  const days = [...daily.keys()].filter(time => time >= latest - 89 * 86400000)
    .sort((a, b) => a - b).map(time => daily.get(time));
  return { status: "ready", days };
}

export async function codexActivityProbe({ binary, home, toolsDir = t3ToolsDir, signal, expectedAccount, workspaceId }) {
  if (!expectedAccount || (workspaceId != null && typeof workspaceId !== "string")) return { status: "mismatch" };
  const env = probeEnvironment();
  if (home) env.CODEX_HOME = home;
  let pending = 1;
  try {
    const result = await probeProcess(await codexBinary(binary, toolsDir), ["app-server"], {
      env, signal, timeout: 12000, interactive: true,
      // A thread title in the usage response can itself contain a sign-in prompt.
      inspectStdout: false,
      receive(packet, write, finish) {
        if (packet.method === "account/updated" && pending > 2) return finish({ status: "mismatch" });
        if (packet.method || packet.id !== pending) return;
        if (packet.error) {
          const unsupported = packet.error.code === -32601 ||
            (pending === 4 && /unknown (variant|method)|method not found|unsupported method/i.test(packet.error.message));
          return finish({ status: unsupported ? "unsupported" : "unavailable" });
        }
        const data = packet.result;
        if (!data || typeof data !== "object") return finish({ status: "unavailable" });
        if (pending === 1) {
          write({ method: "initialized" });
          pending = 2;
          return write({ id: pending, method: "account/read", params: { refreshToken: false } });
        }
        if (workspaceId && data.accountId != null && data.accountId !== workspaceId) return finish({ status: "mismatch" });
        if (pending === 2) {
          const account = data.account;
          if (account?.type !== "chatgpt" || accountKey(account.email) !== expectedAccount) return finish({ status: "mismatch" });
          if (workspaceId && account.accountId != null && account.accountId !== workspaceId) return finish({ status: "mismatch" });
          if (workspaceId && !account.accountId && !data.accountId) {
            pending = 3;
            return write({ id: pending, method: "account/rateLimits/read", params: {} });
          }
        } else if (pending === 3) {
          if (data.accountId !== workspaceId) return finish({ status: "mismatch" });
        } else {
          return finish(codexActivityDays(data.dailyUsageBuckets));
        }
        pending = 4;
        write({ id: pending, method: "account/usage/read" });
      }
    });
    return result.status ? result : { status: "unavailable" };
  } catch { return { status: "unavailable" }; }
}

let antigravityTail = Promise.resolve();

export function antigravityProbe(options, run = runAntigravityProbe, wait = delay) {
  const { signal, validate = value => value } = options;
  const task = antigravityTail.then(async () => {
    signal?.throwIfAborted();
    try {
      const result = await run(options);
      if (result && !result.is_error) return validate(result);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.status === 401 || error.status === 403) throw error;
    }
    await wait(2500, undefined, { signal });
    return validate(await run(options));
  });
  antigravityTail = task.then(() => {}, () => {});
  return task;
}

async function runAntigravityProbe({ instanceId, stateDir = t3StateDir, toolsDir = join(dirname(stateDir), "tools"), signal }) {
  const install = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`);
  let blockers;
  try {
    const { releaseId } = await jsonFile(join(install, "active.json"));
    if (typeof releaseId !== "string" || !/^[A-Za-z0-9][\w.-]*$/.test(releaseId)) throw new Error();
    const profile = antigravityProfile(instanceId, stateDir);
    blockers = await mkdtemp(join(tmpdir(), "irisrail-browser-"));
    const windows = process.platform === "win32";
    if (!windows) {
      await chmod(blockers, 0o700);
      const info = await lstat(blockers);
      if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) throw new Error();
    }
    const script = windows ? `@echo off\r\necho ${browserBlocked} 1>&2\r\nexit /b 1\r\n` :
      `#!/bin/sh\nprintf '%s\\n' '${browserBlocked}' >&2\nexit 1\n`;
    const blocker = name => join(blockers, windows ? `${name}.cmd` : name);
    await Promise.all(["open", "xdg-open", "osascript", "gio", "sensible-browser"]
      .map(async name => {
        const path = blocker(name);
        await writeFile(path, script, { flag: "wx", mode: 0o700 });
        if (!windows) await chmod(path, 0o700);
      }));
    const env = probeEnvironment();
    env.PATH = blockers + delimiter + env.PATH;
    env.BROWSER = blocker("open");
    env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    env.AGY_CLI_NONINTERACTIVE_HEADLESS = "true";
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
    const fileToken = await lstat(join(profile, "antigravity-oauth-token")).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    let geminiDir = profile;
    if (fileToken?.isFile()) {
      geminiDir = join(blockers, "gemini-home");
      await mkdir(geminiDir, { mode: 0o700 });
      await symlink(profile, join(geminiDir, "antigravity-cli"), windows ? "junction" : "dir");
    }
    return await probeProcess(join(install, "versions", releaseId, executable("antigravity")),
      [`--gemini_dir=${geminiDir}`, "-p", "/usage", "--output-format", "json"], { env, signal, timeout: 45000,
        receive(packet, write, finish) {
          if (packet.unauthenticated) finish({ unauthenticated: true });
          else if (packet.interactionRequired) finish({ interactionRequired: true });
          else finish(packet.is_error ? null : packet);
        } });
  } catch { throw new Error("Antigravity 订阅额度暂时无法读取"); }
  finally { if (blockers) await rm(blockers, { recursive: true, force: true }).catch(() => {}); }
}

const execute = promisify(execFile);
const wakeupUnavailable = () => new Error("无法验证 Antigravity 账号、模型或任务回执");
const agentName = "irisrail-quota";

// A disposable ACP session verifies the model and account. Only T3 sends a model prompt.
function wakeupSession(binary, args, { cwd, env, signal }) {
  signal.throwIfAborted();
  const detached = process.platform !== "win32";
  const child = spawn(binary, args, { cwd, env, detached, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  const stopped = new Promise(resolve => child.once("close", resolve));
  let request, seq = 0, ended = false, bytes = 0;
  function close() {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", close);
    request?.reject(wakeupUnavailable());
    if (child.pid) {
      try { if (detached) process.kill(-child.pid, "SIGKILL"); else child.kill(); } catch { child.kill(); }
    }
  }
  child.on("error", close); child.on("close", close); child.stdin.on("error", close);
  signal.addEventListener("abort", close, { once: true });
  child.stdout.on("data", chunk => { bytes += chunk.length; if (bytes > 2 * 1024 * 1024) close(); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", line => {
    if (ended || !line.trim()) return;
    try {
      const packet = JSON.parse(line);
      if (packet.method && packet.id != null) { close(); return; } // No client tools, permission grants or elicitation.
      if (packet.method === "session/update") {
        const update = packet.params?.update;
        if (["tool_call", "tool_call_update"].includes(update?.sessionUpdate)) { close(); return; }
      } else if (request && packet.id === seq) {
        if (packet.error || !packet.result) close();
        else request.resolve(packet.result);
      }
    } catch { close(); }
  });
  async function call(method, params) {
    if (ended || request) throw wakeupUnavailable();
    request = Promise.withResolvers();
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }) + "\n");
      return await request.promise;
    } finally { request = null; }
  }
  return { call, close, stopped };
}

function wakeupModels(groups, options, poolModelIds) {
  const models = {};
  for (const [pool, prefix, family] of [["gemini", "gemini", /^gemini-/], ["claude-gpt", "3p", /^(?:claude|gpt)-/]]) {
    const matches = groups.filter(group => group.buckets?.some(bucket => !bucket.disabled &&
      [prefix + "-weekly", prefix + "-5h"].includes(bucket.id)));
    if (matches.length !== 1) continue;
    const group = matches[0];
    const other = pool === "gemini" ? "claude-gpt" : "gemini";
    const supported = poolModelIds?.[pool], elsewhere = poolModelIds?.[other];
    const candidates = options.filter(({ value, name }) => {
      if (typeof value !== "string" || !/^[a-z0-9][a-z0-9.-]{1,100}$/.test(value) || !family.test(value)) return false;
      if (elsewhere !== undefined && (!Array.isArray(elsewhere) || elsewhere.includes(value))) return false;
      if (supported !== undefined) return Array.isArray(supported) && supported.includes(value);
      if (typeof name !== "string" || name.length < 3 || name.length > 100) return false;
      const label = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const mentions = new RegExp(`(?<![\\w.-])${label}(?![\\w.-])`, "i");
      return mentions.test(group.description ?? "") &&
        !groups.some(otherGroup => otherGroup !== group && mentions.test(otherGroup.description ?? ""));
    });
    const preferred = candidates.find(({value}) => /flash|haiku|sonnet/.test(value)) ?? candidates[0];
    if (preferred) models[pool] = preferred.value;
  }
  return models;
}

function sameCredential(a, b) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeNs === b.ctimeNs;
}

async function sessionAccount(logPath) {
  if ((await lstat(logPath)).size > 1024 * 1024) return null;
  const log = await readFile(logPath, "utf8");
  if (log.includes("Failed to load CLI settings, using defaults")) return null;
  let account;
  for (const line of log.split("\n")) {
    if (!line.includes("applyAuthResult:")) continue;
    const match = /server_oauth\.go:\d+\]\s+applyAuthResult: email=([^@,\s]+@[^@,\s]+), authMethod=consumer,/.exec(line);
    if (!match) return null;
    const key = accountKey(match[1]);
    if (account && account !== key) return null;
    account = key;
  }
  return account;
}

export async function withAntigravityWakeup({ instanceId, expectedAccount, poolModelIds, launchTask, stateDir = t3StateDir, toolsDir = join(dirname(stateDir), "tools"), signal }, visit) {
  const limit = AbortSignal.timeout(90000);
  const lifetime = signal ? AbortSignal.any([signal, limit]) : limit;
  lifetime.throwIfAborted();
  const install = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`);
  const profile = antigravityProfile(instanceId, stateDir), token = join(profile, "antigravity-oauth-token");
  let root, acp;
  try {
    const { releaseId } = await jsonFile(join(install, "active.json"));
    if (typeof releaseId !== "string" || !/^[a-zA-Z0-9][\w.-]+$/.test(releaseId)) return;
    const binary = join(install, "versions", releaseId, executable("antigravity"));
    await access(binary, constants.X_OK);
    const expectedProfile = antigravityProfile(instanceId, await realpath(stateDir));
    if (await realpath(token) !== join(expectedProfile, "antigravity-oauth-token")) return;
    const authFile = await lstat(token, { bigint: true });
    if (!authFile.isFile() || (process.platform !== "win32" && (authFile.uid !== BigInt(process.getuid()) || (authFile.mode & 0o077n)))) return;
    root = await mkdtemp(join(tmpdir(), "irisrail-wakeup-"));
    const home = await realpath(root), gemini = join(home, ".gemini"), data = join(gemini, "antigravity-cli"), cwd = join(home, "work");
    const agents = join(gemini, "config", "agents"), authLog = join(home, "auth.log");
    await Promise.all([data, agents, cwd].map(dir => mkdir(dir, { recursive: true, mode: 0o700 })));
    // Only the official CLI opens the profile credential. All other files belong to this invocation.
    const source = join(expectedProfile, "antigravity-oauth-token");
    const linked = join(data, "antigravity-oauth-token");
    await symlink(source, linked, "file");
    const unchanged = async () => await realpath(linked) === source &&
      sameCredential(authFile, await lstat(source, { bigint: true }));
    if (!await unchanged()) return;
    const deny = ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*/*)"];
    await writeFile(join(data, "settings.json"), JSON.stringify({ useG1Credits: false, includeDefaultCustomizations: false, allowNonWorkspaceAccess: false,
      enableTerminalSandbox: true, toolPermission: "request-review", permissions: { deny } }), { mode: 0o600 });
    await writeFile(join(agents, agentName + ".md"), `---\nname: ${agentName}\ndescription: Answer with OK.\nmainAgent: true\nsubagent: false\ntools: []\n---\nReply with exactly OK. Never use tools.\n`, { mode: 0o600 });
    const env = { ...probeEnvironment(), HOME: home, USERPROFILE: home, GEMINI_HOME: gemini, XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"), BROWSER: process.platform === "win32" ? "exit" : "/usr/bin/false",
      AGY_CLI_NONINTERACTIVE_HEADLESS: "true", AGY_CLI_DISABLE_AUTO_UPDATE: "true", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", AGY_ACP_FORCE_FILE_STORAGE: "1",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", AGY_CLI_MODEL_API_MAX_RETRIES: "0" };
    lifetime.throwIfAborted();
    const usage = await execute(binary, ["usage", "--json"], { cwd, env, signal: lifetime, timeout: 30000, maxBuffer: 262144, windowsHide: true });
    const packet = JSON.parse(usage.stdout), groups = packet.command?.data?.groups;
    if (packet.status !== "SUCCESS" || packet.command?.name !== "usage" || !Array.isArray(groups)) return;
    if (!await unchanged()) return;
    acp = wakeupSession(binary, ["acp", "--gemini-dir", gemini, "--app-data-dir", "antigravity-cli", "--agent", agentName,
      "--include-default-customizations=false", "--ide-mcp-port", "0", "--sandbox", "--disable-telemetry", "--log-file", authLog], { cwd, env, signal: lifetime });
    await acp.call("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "irisrail", version } });
    const session = await acp.call("session/new", { cwd, mcpServers: [], _meta: { disableBuiltInTools: true } });
    const { sessionId } = session;
    if (typeof sessionId !== "string" || !sessionId || !session.modes?.availableModes?.some(mode => mode.id === "default")) return;
    await acp.call("session/set_mode", { sessionId, modeId: "default" });
    const modelOption = options => options?.find(item => item.id === "model" && item.type === "select");
    const candidates = wakeupModels(groups, modelOption(session.configOptions)?.options ?? [], poolModelIds);
    async function select(model) {
      const result = await acp.call("session/set_config_option", { sessionId, configId: "model", value: model });
      if (modelOption(result.configOptions)?.currentValue !== model) throw wakeupUnavailable();
      return result.configOptions;
    }
    const models = {};
    for (const [pool, model] of Object.entries(candidates)) {
      await select(model);
      models[pool] = model;
    }
    const account = await sessionAccount(authLog);
    if (!account || (expectedAccount != null && expectedAccount !== account) || !await unchanged()) return;
    let used = false;
    await visit({ account, packet, models, async send(pool, windows, previousThreadId) {
      if (used || !Object.hasOwn(models, pool)) throw wakeupUnavailable();
      used = true;
      const options = await select(models[pool]);
      const effort = options.find(option => (option.category === "thought_level" || option.id === "thought_level") &&
        option.options?.some(choice => choice.value === "low"));
      const verifyLogin = async () => {
        lifetime.throwIfAborted();
        if (await sessionAccount(authLog) !== account || !await unchanged()) throw wakeupUnavailable();
      };
      await verifyLogin();
      return launchTask({ instanceId, model: models[pool], effortId: effort?.id, pool, windows, previousThreadId }, lifetime, verifyLogin);
    } });
  } catch { throw wakeupUnavailable(); }
  finally {
    if (acp) { acp.close(); await acp.stopped; }
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
