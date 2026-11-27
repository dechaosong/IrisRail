import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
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
  const variables = instance.environment ?? config.environment;
  const base = environmentValue(variables, "OPENAI_BASE_URL");
  const proxy = /\bbase_url\s*=/i.test(args) || [...args.matchAll(/\bmodel_provider\s*=\s*["']?([\w-]+)/gi)].some(match => match[1] !== "openai") ||
    (base != null && !/^https:\/\/api\.openai\.com(?:\/v1)?\/?$/i.test(String(base)));
  const home = environmentValue(variables, "CODEX_HOME");
  return { proxy, binary: expand(config.binaryPath?.trim()), shadowHome: expand(config.shadowHomePath?.trim()),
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

function probeProcess(binary, args, { env, signal, timeout, interactive, receive }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const detached = process.platform !== "win32";
    const child = spawn(binary, args, { env, cwd: tmpdir(), detached, windowsHide: true, stdio: [interactive ? "pipe" : "ignore", "pipe", "pipe"] });
    let buffered = "", bytes = 0, authRequired = false, done = false;
    const abort = () => finish(null);
    const timer = setTimeout(abort, timeout);
    function finish(value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.stdin?.end();
      if (child.pid) {
        try { if (detached) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch (error) { if (error.code !== "ESRCH") child.kill(); }
      }
      if (value != null) resolve(value);
      else if (authRequired) resolve({ unauthenticated: true });
      else reject(new Error("订阅额度暂时无法读取"));
    }
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", abort);
    child.stdin?.on("error", abort);
    child.stderr.setEncoding("utf8").on("data", part => { if (/authentication required|not logged in/i.test(part)) authRequired = true; });
    const write = packet => child.stdin.write(JSON.stringify(packet) + "\n");
    function message(line) {
      try { receive(JSON.parse(line), write, finish); } catch { finish(null); }
    }
    child.stdout.setEncoding("utf8").on("data", part => {
      if (done) return;
      bytes += Buffer.byteLength(part);
      if (bytes > 1024 * 1024) { finish(null); return; }
      buffered += part;
      if (!interactive) { if (/Authentication required/i.test(part)) authRequired = true; return; }
      const lines = buffered.split("\n");
      buffered = lines.pop();
      for (const line of lines) if (!done && line.trim()) message(line);
    });
    child.once("close", code => {
      if (!done && !code && buffered.trim()) message(buffered);
      if (!done) finish(null);
    });
    if (interactive) child.once("spawn", () => write({ id: 1, method: "initialize",
      params: { clientInfo: { name: "irisrail", version: "0.3.0" }, capabilities: { experimentalApi: true } } }));
  });
}

async function available(path) {
  return access(path, constants.X_OK).then(() => true, () => false);
}

async function codexBinary(preferred, toolsDir) {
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
  return probeProcess(await codexBinary(binary, toolsDir), ["app-server"], { env, signal, timeout: 6000, interactive: true,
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

export async function antigravityProbe({ instanceId, stateDir = t3StateDir, toolsDir = join(dirname(stateDir), "tools"), signal }) {
  const install = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`);
  const { releaseId } = await jsonFile(join(install, "active.json"));
  if (typeof releaseId !== "string" || !/^[A-Za-z0-9][\w.-]*$/.test(releaseId)) throw new Error("Antigravity 安装版本无效");
  const profile = join(stateDir, "providers", "antigravity", createHash("sha256").update(instanceId).digest("hex"), "antigravity-acp");
  const env = { ...probeEnvironment(), AGY_CLI_DISABLE_AUTO_UPDATE: "true", BROWSER: "/usr/bin/false" };
  return probeProcess(join(install, "versions", releaseId, executable("antigravity")),
    [`--gemini_dir=${profile}`, "-p", "/usage", "--output-format", "json"], { env, signal, timeout: 8000,
      receive(packet, write, finish) { finish(packet.is_error ? null : packet); } });
}
