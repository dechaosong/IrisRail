import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { appPath } from "./cdp.mjs";
import { newerVersion, releaseVersion } from "../adapters/plugin-releases.mjs";
import { hostDatabase } from "./host-database.mjs";

const execute = promisify(execFile);
const legacyEnvironment = Object.freeze({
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

// Only the old desktop switch wrote host-privacy.json. Save both local choices
// before releasing any launch overrides. A failed upgrade can safely retry.
async function migrateTelemetry(dir, stateDir, exec) {
  const path = join(dir, "host-privacy.json");
  const { value, info } = await fileState(path);
  if (value.blockTelemetry !== true) return false;
  const { stdout } = await exec("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw",
    join(appPath, "Contents/Info.plist")], { timeout: 5000 });
  const version = releaseVersion(stdout.trim());
  if (!version || newerVersion("0.1.18", version)) throw new Error("Update T3 Code to 0.1.18 or later before migrating telemetry");

  async function readSettings(name) {
    const file = join(stateDir, name);
    const { value, info } = await fileState(file);
    // T3 also accepts older desktop documents wrapped in a settings object.
    const settings = name === "client-settings.json" && Object.hasOwn(value, "settings") ? value.settings : value;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("host_file_unavailable");
    return { name, file, value, info, settings };
  }
  const files = await Promise.all(["settings.json", "client-settings.json"].map(readSettings));
  for (const { file, value, settings, info: original } of files) {
    if (settings.telemetryTier === "off") continue;
    // T3 propagates timestamped choices to other machines. This opt-out is local.
    settings.telemetryTier = "off";
    delete settings.telemetryTierUpdatedAt;
    await atomicJson(file, value, original ? Number(original.mode & 0o777n) : 0o600, original);
  }
  for (const { name } of files) {
    if ((await readSettings(name)).settings.telemetryTier !== "off") throw new Error("host_settings_changed");
  }
  const launchctl = args => exec("/bin/launchctl", args, { timeout: 5000 });
  for (const [key, target] of Object.entries(legacyEnvironment)) {
    const previous = value.previous?.[key];
    if (previous === undefined || previous === target) continue;
    const { stdout } = await launchctl(["getenv", key]);
    if (stdout.replace(/\n$/, "") !== target) continue;
    await launchctl(previous === null ? ["unsetenv", key] : ["setenv", key, previous]);
  }
  await atomicJson(path, { blockTelemetry: false }, 0o600, info);
  return true;
}

export async function createHostPrivacy({ dir, stateDir, origin, exec = execute, bind = listeningOnLoopback }) {
  const migrated = await migrateTelemetry(dir, stateDir, exec);
  const settingsPath = join(stateDir, "settings.json");
  const db = hostDatabase({ stateDir, exec });
  async function status() {
    const { value: settings } = await fileState(settingsPath);
    const [database, loopbackOnly] = await Promise.all([db.inspect().catch(() => ({ externalPairs: null })),
      bind(origin(), exec).catch(() => null)]);
    return { loopbackOnly, linkedEnvironmentsEnabled: settings.linkedEnvironmentsEnabled === true, ...database };
  }
  return {
    migrated,
    network: async () => ({ loopbackOnly: await bind(origin(), exec) }),
    status
  };
}
