import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { telemetryEnvironment } from "./host-privacy.mjs";
import { appPath, discovery } from "./cdp.mjs";

const execute = promisify(execFile);
const label = "io.github.dechaosong.irisrail";
export const stateDir = join(homedir(), "Library/Application Support/IrisRail");
const plistTemplate = new URL("../../packaging/macos/LaunchAgent.plist.in", import.meta.url);
const launcherTemplate = new URL("../../packaging/macos/launcher/", import.meta.url);
const cli = fileURLToPath(new URL("../../bin/irisrail.mjs", import.meta.url));
const appBinary = `${appPath}/Contents/MacOS/T3 Code (Beta)`;
const appContents = `${appPath}/Contents/`;
const psLine = /^\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;
const helperOrNodeArg = /(?:^|\s)(?:--type=|--require\b|--import\b|--eval\b|--print\b|--check\b|--bootstrap-fd\b|acp-mcp-bridge\b)/;
const debuggingArg = /(?:^|\s)--remote-debugging-port=\d+(?:\s|$)/;
const strippedEnv = /^(?:ELECTRON_|NODE_OPTIONS$|NODE_EXTRA_CA_CERTS$|NODE_REPL_EXTERNAL_MODULE$|T3_ACP_)/;

export function guiEnv(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined && !strippedEnv.test(key)));
}

export function parseAppProcesses(psOutput) {
  const entries = [];
  for (const line of psOutput.split("\n")) {
    const match = psLine.exec(line);
    if (!match) continue;
    const [, pidText, ppidText, start, rawCommand] = match;
    const command = rawCommand.trim();
    if (command !== appBinary && !command.startsWith(appContents) && !command.startsWith(appBinary + " ")) continue;
    entries.push({ pid: Number(pidText), ppid: Number(ppidText), start: start.trim(), command });
  }
  const bundlePids = new Set(entries.map(item => item.pid));
  let main = null;
  const related = [];
  for (const item of entries) {
    const isBinary = item.command === appBinary || item.command.startsWith(appBinary + " ");
    const args = isBinary ? item.command.slice(appBinary.length).trim() : "";
    const isMain = isBinary && !bundlePids.has(item.ppid) && !args.includes(appContents) && !helperOrNodeArg.test(args);
    const entry = { ...item, identity: `${item.pid}|${item.start}`, debugging: isMain && debuggingArg.test(args) };
    if (isMain && !main) main = entry;
    else related.push(entry);
  }
  return { main, related };
}

export async function inspectAppProcesses({ exec = execute, platform = process.platform, env = process.env } = {}) {
  if (platform !== "darwin") return { main: null, related: [] };
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid=,lstart=,command="], { env: { ...guiEnv(env), LC_ALL: "C" }, maxBuffer: 2 * 1024 * 1024 });
  return parseAppProcesses(stdout);
}

export async function processIdentity(options) {
  return (await inspectAppProcesses(options)).main?.identity ?? null;
}

export async function dockIdentity(options) {
  const { main } = await inspectAppProcesses(options);
  return main && !main.debugging ? main.identity : null;
}

// Allow two daemon scans (2.5 s each) plus the one-second precision of ps.
// Never silently quit a long-running T3 when the daemon starts or wakes up.
export function freshLaunch(identity, now = Date.now()) {
  const age = now - Date.parse(identity.split("|")[1]);
  return age >= 0 && age < 6000;
}

// A restored background app can reach the foreground hours later. Only consider
// the launch itself, including when the login item starts just after T3.
export async function foregroundLaunch(identity, { now = Date.now(), exec = execute } = {}) {
  const [pid, started] = identity.split("|");
  const age = now - Date.parse(started);
  if (!(age >= 0 && age < 30000)) return false;
  const script = 'ObjC.import("AppKit"); var app = $.NSWorkspace.sharedWorkspace.frontmostApplication; app.finishedLaunching ? app.processIdentifier : 0';
  const { stdout } = await exec("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { env: guiEnv(), timeout: 3000 });
  return stdout.trim() === pid;
}

export async function promptDock({ language = "auto", appearance = "system", foregroundPid, exec = execute, env = process.env, signal } = {}) {
  const resources = fileURLToPath(new URL("Contents/Resources/", launcherTemplate));
  const args = ["-l", "JavaScript", join(resources, "dialog.js"), language, appearance, join(resources, "IrisRail.icns")];
  if (foregroundPid) args.push(foregroundPid);
  const result = await exec("/usr/bin/osascript", args, { env: guiEnv(env), signal });
  const choice = result.stdout.trim();
  return choice === "background" ? null : choice === "reopen";
}

export async function writeResumeLauncher(dir, applications = dir === stateDir && process.platform === "darwin" ? join(homedir(), "Applications") : null) {
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const path = join(dir, "Enable IrisRail.command");
  await writeFile(path + ".next", `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} resume\n`, { mode: 0o700 });
  await rename(path + ".next", path);
  if (!applications) return;
  // The app opens the stable .command above, including after a hot update or rollback.
  // Leave an existing app of the same name alone.
  const name = "IrisRail.app", destination = join(applications, name);
  try {
    try { await lstat(destination); return; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    await mkdir(applications, { recursive: true });
    const staging = await mkdtemp(join(applications, ".irisrail-"));
    try {
      await cp(launcherTemplate, join(staging, name), { recursive: true });
      await symlink(path, join(staging, name, "Contents/MacOS/resume"));
      await rename(join(staging, name), destination);
    } finally { await rm(staging, { recursive: true, force: true }); }
  } catch (error) { console.error("Iris could not install its Spotlight launcher:", error.message); }
}

export async function relaunch(identity, { exec = execute, wait = delay, discover = discovery, env = process.env, platform = process.platform, blockTelemetry = false } = {}) {
  const cleanEnv = guiEnv(env);
  const inspect = () => inspectAppProcesses({ exec, platform, env: cleanEnv });
  if ((await inspect()).main?.identity !== identity) return false;
  await exec("/usr/bin/osascript", ["-e", 'tell application "T3 Code (Beta)" to quit'], { timeout: 30000, env: cleanEnv });
  let exited = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = await inspect();
    if (!state.main) { exited = true; break; }
    if (state.main.identity !== identity) return false;
    await wait(200);
  }
  if (!exited) return false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const state = await inspect();
    if (state.main && state.main.identity !== identity) return false;
    const activeChildren = state.related.some(item => !item.command.includes("acp-mcp-bridge"));
    if (!activeChildren) break;
    await wait(200);
  }
  await wait(250);
  if ((await inspect()).main) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    await launch({ exec, env: cleanEnv, blockTelemetry });
    for (let check = 0; check < 20; check++) {
      await wait(250);
      try { await discover(); return true; } catch {}
      const state = await inspect();
      if (!state.main && check >= 5) break;
    }
    if ((await inspect()).main) return true;
  }
  return false;
}

export const launch = ({ exec = execute, env = process.env, blockTelemetry = false } = {}) =>
  exec("/usr/bin/open", ["-a", appPath,
    ...Object.entries(blockTelemetry ? telemetryEnvironment : {}).flatMap(([key, value]) => ["--env", key + "=" + value]),
    "--args", "--remote-debugging-port=0"], { env: guiEnv(env) });

export async function renderPlist() {
  const xml = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return (await readFile(plistTemplate, "utf8")).replace("{{NODE}}", () => xml(process.execPath)).replace("{{CLI}}", () => xml(cli));
}

export async function launchAgent(action, { dir = join(homedir(), "Library/LaunchAgents"), exec = execute, wait = delay, uid = process.getuid(), env = process.env } = {}) {
  const path = join(dir, label + ".plist"), domain = `gui/${uid}`, service = `${domain}/${label}`;
  const cleanEnv = guiEnv(env);
  const ctl = (...args) => exec("/bin/launchctl", args, { env: cleanEnv });
  const isLoaded = async () => {
    try { await ctl("print", service); return true; }
    catch (error) { if ([3, 113].includes(error.code)) return false; throw error; }
  };
  let loaded = await isLoaded();
  if (action === "disable") {
    if (loaded) await ctl("bootout", service);
    await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    return;
  }
  const plist = await renderPlist();
  const previous = await readFile(path, "utf8").catch(error => { if (error.code !== "ENOENT") throw error; return ""; });
  if (previous !== plist) {
    await mkdir(dir, { recursive: true });
    await writeFile(path + ".next", plist, { mode: 0o600 });
    await rename(path + ".next", path);
    if (loaded) {
      await ctl("bootout", service);
      for (let attempt = 0; attempt < 30 && await isLoaded(); attempt++) await wait(200);
      loaded = false;
    }
  }
  if (!loaded) {
    for (let attempt = 0; ; attempt++) {
      try { await ctl("bootstrap", domain, path); break; }
      catch (error) { if (error.code !== 5 || attempt >= 10) throw error; await wait(200); }
    }
  }
}
