import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { scriptName, summaryName } from "./scriptable.mjs";
import { atomicJson, fileState } from "./host-privacy.mjs";

const exec = promisify(execFile);
const source = new URL("../../packaging/scriptable/IrisRail.js",import.meta.url);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
// Never infer ownership from a version comment. Recognize only unmodified
// earlier scripts when the installation receipt is missing.
const priorScripts = new Set([
  "df549a3de192799afee9ef9c5ab53e65962a567436142ee6f6f5539c13dd72ff",
  "5988f006f6b82dec523fe78d0fd12cbfc47ec3d6f5ddacd2743f6083cf0de4e8",
  "cd04f24ef3b7cce56926850f32cd252f1c7695a0deecc314a10ff440c5d32d74",
  "d031b652a7bee76dccf2c077d2a07ae66e4e50ab693549b40f5a8e11561a1c8e",
  "46b9b8b73b8a2a5a7d8033f608810f19dc19aa5648fe76110e6135675f733432"
]);
export function widgetError(widgetCode, message) {
  return Object.assign(Error(message),{ widgetCode });
}

export async function chooseFolder(english,signal) {
  const message = english ? "Choose Scriptable’s own folder in your personal iCloud Drive. IrisRail will save the script and selected usage summary here." :
    "选择个人 iCloud Drive 中 Scriptable 自己的文件夹。IrisRail 会在此写入组件脚本和已选的用量摘要。";
  try {
    const { stdout } = await exec("/usr/bin/osascript", ["-e",
      'POSIX path of (choose folder with prompt "' + message + '")'], { signal,timeout:120000 });
    return stdout.trimEnd();
  } catch (error) {
    if (error.stderr?.includes("(-128)")) throw widgetError("cancelled","已取消选择");
    throw widgetError("folder","未能选择文件夹，请检查文件权限");
  }
}

export async function checkFolder(folder) {
  if (!folder || !isAbsolute(folder) || !(await lstat(folder)).isDirectory()) throw widgetError("folder","请选择已有的 Scriptable 文件夹");
}

export async function scriptInfo(folder,installedHash) {
  const file = join(folder,scriptName), bytes = await readFile(source);
  const current = hash(bytes);
  const versionOf = data => Number(/IrisRail personal widget v(\d+)/.exec(data.toString("utf8",0,250))?.[1]) || null;
  const info = await lstat(file).catch(error => { if (error.code !== "ENOENT") throw error; });
  const previous = info?.isFile() && info.size < 2_000_000 ? await readFile(file) : null;
  const prior = previous && hash(previous);
  const state = !info ? "missing" : current === prior ? "current" :
    prior && (prior === installedHash || priorScripts.has(prior)) ? "update" : "modified";
  const summary = { state, available:versionOf(bytes), installed:previous && versionOf(previous) };
  return { summary, current, async install(upgrade) {
    if (state === "current") return;
    if (state === "missing") return writeFile(file,bytes,{ flag:"wx",mode:0o600 });
    if (state !== "update" || !upgrade) throw widgetError(state,"已有其他版本或改过的 IrisRail.js，请先升级或将原脚本更名后重试");
    // Keep the user's previous bytes next to the script, without creating a
    // second executable script in Scriptable or overwriting an earlier backup.
    const backup = file + "." + prior.slice(0,12) + ".bak";
    await writeFile(backup,previous,{ flag:"wx",mode:0o600 }).catch(async error => {
      if (error.code !== "EEXIST" || !(await lstat(backup)).isFile() || !(await readFile(backup)).equals(previous)) throw error;
    });
    const temp = file + "." + randomUUID();
    try {
      await writeFile(temp,bytes,{ flag:"wx",mode:0o600 });
      if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(previous)) throw widgetError("modified","脚本已更改，请重新检查");
      await rename(temp,file);
    } finally { await rm(temp,{force:true}); }
  } };
}

// Only touch the preview's old login item after an explicit migration or stop.
export async function retireTimer() {
  const label = "io.github.dechaosong.irisrail.scriptable";
  const file = join(homedir(),"Library/LaunchAgents",label+".plist");
  const info = await lstat(file).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (!info) return;
  if (!info.isFile() || info.uid !== process.getuid()) throw widgetError("legacy","请检查旧版小组件定时任务");
  try { await exec("/bin/launchctl",["bootout","gui/"+process.getuid()+"/"+label]); }
  catch (error) { if (![3,113].includes(error.code)) throw error; }
  await rm(file);
}

export async function clearPublished(folder) {
  await checkFolder(folder);
  const path = join(folder,summaryName);
  const saved = await fileState(path);
  if (!saved.info) return;
  if (saved.value.schema !== "irisrail/1") throw widgetError("conflict","发现其他同名文件");
  await atomicJson(path,{ schema:"irisrail/1",writtenAt:Date.now()/1000,accounts:[],usageState:"revoked" },0o600,saved.info);
}
