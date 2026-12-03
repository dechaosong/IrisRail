import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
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

export async function promptDock({ language = "auto", appearance = "system", exec = execute, env = process.env, signal } = {}) {
  const script = fileURLToPath(new URL("../../packaging/macos/enable-dialog.js", import.meta.url));
  const result = await exec("/usr/bin/osascript", ["-l", "JavaScript", script, language, appearance], { env: guiEnv(env), signal });
  return result.stdout.trim() === "reopen";
}

export async function writeResumeLauncher(dir) {
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const path = join(dir, "Enable IrisRail.command");
  await writeFile(path + ".next", `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} resume\n`, { mode: 0o700 });
  await rename(path + ".next", path);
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
