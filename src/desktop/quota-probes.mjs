import { setTimeout as delay } from "node:timers/promises";
import { version } from "../version.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export const t3StateDir = process.env.T3CODE_STATE_DIR || join(process.env.T3CODE_HOME || join(homedir(), ".t3"), "userdata");
export const t3ToolsDir = join(dirname(t3StateDir), "tools");
const jsonFile = async path => JSON.parse(await readFile(path, "utf8"));
const expand = value => value?.startsWith("~/") ? join(homedir(), value.slice(2)) : value;
const executable = name => process.platform === "win32" ? `${name}.exe` : name;

export function accountKey(email) {
  return typeof email === "string" && email.trim() ? createHash("sha256").update(email.trim().toLowerCase()).digest("hex") : null;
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
  const official = direct && ["https://api.openai.com", "https://chatgpt.com"].includes(url.origin);
  const proxy = !(loopbackBridge || official || ((base == null || base === "" || (typeof base === "string" && !target)) && provider === "openai"));
  const home = environmentValue(variables, "CODEX_HOME");
  return { proxy, loopbackBridge, binary: expand(config.binaryPath?.trim()), shadowHome: expand(config.shadowHomePath?.trim()),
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

function probeProcess(binary, args, { env, signal, timeout, interactive, receive }) {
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
      stdout = inspect(stdout, part);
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
    const profile = join(stateDir, "providers", "antigravity", createHash("sha256").update(instanceId).digest("hex"), "antigravity-acp");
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
    const fileToken = await lstat(join(profile, "antigravity-oauth-token")).then(stat => stat.isFile(), () => false);
    let geminiDir = profile;
    if (fileToken) {
      const bridge = join(blockers, "gemini-home");
      await mkdtemp(bridge + "-").then(async dir => {
        if (!windows) await chmod(dir, 0o700);
        await symlink(profile, join(dir, "antigravity-cli"), windows ? "junction" : "dir");
        geminiDir = dir;
      });
      env.SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";
      env.AGY_ACP_FORCE_FILE_STORAGE = "1";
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
