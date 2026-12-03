import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostDatabase } from "./host-database.mjs";

const execute = promisify(execFile);
export const telemetryEnvironment = Object.freeze({
  DO_NOT_TRACK: "1", T3CODE_TELEMETRY_ENABLED: "false", T3CODE_OTEL_SDK_DISABLED: "true"
});

export async function fileState(path) {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile()) throw new Error("host_file_unavailable");
    const value = JSON.parse(await readFile(path, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("host_file_unavailable");
    return { value, info };
  } catch (error) {
    if (error.code === "ENOENT") return { value: {}, info: null };
    throw error;
  }
}

export async function atomicJson(path, value, mode, previous) {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await chmod(temp, mode);
    if (previous !== undefined) {
      const current = await lstat(path, { bigint: true }).catch(error => { if (error.code === "ENOENT") return null; throw error; });
      if (current?.ino !== previous?.ino || current?.mtimeNs !== previous?.mtimeNs ||
          current?.ctimeNs !== previous?.ctimeNs) throw new Error("host_settings_changed");
    }
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

const loopback = address => ["127.0.0.1", "localhost", "[::1]", "::1"].includes(address);

async function listeningOnLoopback(origin, exec) {
  if (!origin) return null;
  const url = new URL(origin), port = url.port || (url.protocol === "https:" ? "443" : "80");
  try {
    const { stdout } = await exec("/usr/sbin/lsof", ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fn"], { timeout: 4000 });
    const listeners = stdout.split("\n").filter(line => line.startsWith("n"));
    return listeners.length ? listeners.every(line => loopback(line.slice(1, line.lastIndexOf(":")))) : null;
  } catch (error) {
    if (error.code === 1 && !error.stdout && !error.stderr) return null;
    throw error;
  }
}

export async function createHostPrivacy({ dir, stateDir, origin, telemetry, changed, exec = execute, bind = listeningOnLoopback }) {
  const path = join(dir, "host-privacy.json"), settingsPath = join(stateDir, "settings.json");
  const db = hostDatabase({ dir, stateDir, exec });
  let { value } = await fileState(path), tail = Promise.resolve(), desired = value.blockTelemetry === true;
  const launchctl = args => exec("/bin/launchctl", args, { timeout: 5000 });
  async function getEnv(key) {
    const { stdout } = await launchctl(["getenv", key]);
    return stdout ? stdout.replace(/\r?\n$/, "") : null;
  }
  const setEnv = (key, setting) => launchctl(setting === null ? ["unsetenv", key] : ["setenv", key, setting]);
  async function apply(enabled) {
    if (enabled === (value.blockTelemetry === true)) return;
    const current = Object.fromEntries(await Promise.all(Object.keys(telemetryEnvironment).map(async key => [key, await getEnv(key)])));
    const next = enabled ? { blockTelemetry: true, previous: current } : { blockTelemetry: false };
    const modified = [];
    desired = enabled;
    try {
      for (const [key, target] of Object.entries(telemetryEnvironment)) {
        const original = enabled ? target : value.previous?.[key];
        if (original === undefined || (!enabled && current[key] !== target) || original === current[key]) continue;
        await setEnv(key, original);
        modified.push(key);
      }
      await telemetry(enabled);
      await atomicJson(path, next, 0o600);
      value = next;
    } catch (error) {
      desired = !enabled;
      const rolledBack = await Promise.allSettled([telemetry(!enabled), ...modified.map(key => setEnv(key, current[key]))]);
      if (rolledBack.some(result => result.status === "rejected")) throw new Error("telemetry_rollback_failed", { cause: error });
      throw error;
    }
  }
  async function status() {
    const { value: settings } = await fileState(settingsPath);
    const [database, loopbackOnly] = await Promise.all([db.inspect().catch(() => ({ databaseBytes: null, deletedThreads: null, externalPairs: null })),
      bind(origin(), exec).catch(() => null)]);
    return { blockTelemetry: value.blockTelemetry === true, disableProviderUpdateChecks: settings.enableProviderUpdateChecks === false,
      loopbackOnly, linkedEnvironmentsEnabled: settings.linkedEnvironmentsEnabled === true, ...database };
  }
  return {
    telemetry: () => desired,
    network: async () => ({ loopbackOnly: await bind(origin(), exec) }),
    status,
    update(body, valid) {
      if (Object.keys(body).length !== 1 || !(typeof body.blockTelemetry === "boolean" ||
          typeof body.disableProviderUpdateChecks === "boolean" || body.clean === true)) throw new Error("invalid_privacy_action");
      const work = tail.then(async () => {
        if (!valid()) throw new Error("window");
        if (body.clean) {
          const result = await db.clean();
          changed();
          return { ...await status(), cleanup: result };
        }
        if (typeof body.blockTelemetry === "boolean") await apply(body.blockTelemetry);
        else {
          const { value: settings, info } = await fileState(settingsPath);
          const enableProviderUpdateChecks = !body.disableProviderUpdateChecks;
          if ((settings.enableProviderUpdateChecks !== false) !== enableProviderUpdateChecks) {
            await atomicJson(settingsPath, { ...settings, enableProviderUpdateChecks }, info ? Number(info.mode & 0o7777n) : 0o600, info);
          }
        }
        changed();
        return status();
      });
      tail = work.then(() => {}, () => {});
      return work;
    }
  };
}
