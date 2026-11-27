import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { appPath } from "./cdp.mjs";

const execute = promisify(execFile);
const label = "io.github.dechaosong.irisrail";
export const stateDir = join(homedir(), "Library/Application Support/IrisRail");
const plistTemplate = new URL("../../packaging/macos/LaunchAgent.plist.in", import.meta.url);
const cli = fileURLToPath(new URL("../../bin/irisrail.mjs", import.meta.url));

export async function processIdentity() {
  if (process.platform !== "darwin") return null;
  let pid;
  try { pid = (await execute("/usr/bin/pgrep", ["-f", "^/Applications/T3 Code \\(Beta\\)\\.app/Contents/MacOS/T3 Code \\(Beta\\)( |$)"])).stdout.trim().split(/\s+/)[0]; }
  catch (error) { if (error.code === 1) return null; throw error; }
  try {
    const start = (await execute("/bin/ps", ["-p", pid, "-o", "lstart="])).stdout.trim();
    return start ? `${pid}|${start}` : null;
  } catch (error) { if (error.code === 1) return null; throw error; }
}

export async function promptDock() {
  const script = 'display dialog "IrisRail 需要用调试端口重新打开 T3 Code。请先保存当前工作。" with title "启用 IrisRail" buttons {"暂不", "一键启用"} default button "暂不" cancel button "暂不"';
  try { return (await execute("/usr/bin/osascript", ["-e", script])).stdout.includes("一键启用"); }
  catch (error) { if (error.stderr?.includes("-128")) return false; throw new Error("无法显示 IrisRail 启用提示"); }
}

export async function relaunch(identity) {
  if (await processIdentity() !== identity) return;
  await execute("/usr/bin/osascript", ["-e", 'tell application "T3 Code (Beta)" to quit'], { timeout: 30000 });
  for (let attempt = 0; attempt < 100; attempt++) {
    const current = await processIdentity();
    if (!current) { await launch(); return; }
    if (current !== identity) return;
    await delay(200);
  }
}

export const launch = () => execute("/usr/bin/open", ["-a", appPath, "--args", "--remote-debugging-port=0"]);

export async function renderPlist() {
  const xml = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return (await readFile(plistTemplate, "utf8")).replace("{{NODE}}", () => xml(process.execPath)).replace("{{CLI}}", () => xml(cli));
}

export async function launchAgent(action, { dir = join(homedir(), "Library/LaunchAgents"), exec = execute, uid = process.getuid() } = {}) {
  const path = join(dir, label + ".plist"), domain = `gui/${uid}`;
  const ctl = (...args) => exec("/bin/launchctl", args);
  let loaded = true;
  try { await ctl("print", `${domain}/${label}`); }
  catch (error) { if (![3, 113].includes(error.code)) throw error; loaded = false; }
  if (action === "disable") {
    if (loaded) await ctl("bootout", `${domain}/${label}`);
    await unlink(path).catch(error => { if (error.code !== "ENOENT") throw error; });
    return;
  }
  const plist = await renderPlist();
  const previous = await readFile(path, "utf8").catch(error => { if (error.code !== "ENOENT") throw error; return ""; });
  if (previous !== plist) {
    await mkdir(dir, { recursive: true });
    await writeFile(path + ".next", plist, { mode: 0o600 });
    await rename(path + ".next", path);
    if (loaded) { await ctl("bootout", `${domain}/${label}`); loaded = false; }
  }
  if (!loaded) await ctl("bootstrap", domain, path);
}
