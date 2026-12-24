#!/usr/bin/env node
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { localRequest } from "../src/desktop/daemon.mjs";
import { stateDir } from "../src/desktop/macos.mjs";
import { widgetSync } from "../src/desktop/widget-sync.mjs";
import { chooseFolder } from "../src/desktop/widget-files.mjs";

const help = [
  "仅在自己的 Mac 上配置 Scriptable。list 只列出编号和授权状态。",
  "node scripts/scriptable.mjs list",
  "node scripts/scriptable.mjs setup [--accounts codex:1,codex:2,antigravity:1] [--account-usage] [--usage codex,antigravity]",
  "    [--folder 已有的Scriptable目录] [--include-disabled] [--compare] [--auto]",
  "    --account-usage 仅为所选 Codex 导出官方日报。仅 --usage 读取本机日志。重新 setup 请写全选项。",
  "node scripts/scriptable.mjs status   查看配置和脚本版本",
  "node scripts/scriptable.mjs upgrade 备份并更新未修改的组件脚本",
  "node scripts/scriptable.mjs sync     手动更新一次",
  "node scripts/scriptable.mjs stop     停止定时更新，清空已发布的读数并解除绑定"
].join("\n");

async function request(operation) {
  const info = await lstat(join(stateDir, "control.sock"));
  if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077)) throw Error("不可信的本地连接");
  return localRequest(stateDir, operation);
}
async function main() {
  const { positionals, values:opt } = parseArgs({ allowPositionals:true, options:{
    folder:{ type:"string" }, accounts:{ type:"string" }, usage:{ type:"string" }, "account-usage":{ type:"boolean" },
    "include-disabled":{ type:"boolean" }, compare:{ type:"boolean" }, auto:{ type:"boolean" }, help:{ type:"boolean" }
  } });
  const action = positionals[0];
  if (opt.help || !action) { console.log(help); return; }
  if (positionals.length !== 1 || (action !== "setup" && Object.keys(opt).length)) throw Error(help);
  if (action === "list") {
    const catalog = await request("widgets");
    for (const a of catalog.accounts) console.log(a.provider + ":" + a.ordinal, a.eligible ? "可选" : a.reason);
    console.log("可用的本机历史", catalog.history.join(",") || "无");
    if (catalog.historyWithDisabled?.some(p=>!catalog.history.includes(p))) {
      console.log("包含已停用实例时可用的本机历史", catalog.historyWithDisabled.join(","));
    }
    return;
  }
  if (!["setup","sync","stop","upgrade","status"].includes(action)) throw Error(help);
  const body = { action };
  if (action === "setup") {
    const folder = await realpath(opt.folder || await chooseFolder(false));
    Object.assign(body,{ folder,accounts:opt.accounts,usage:opt.usage,auto:opt.auto,compare:opt.compare,
      accountUsage:opt["account-usage"],includeDisabled:opt["include-disabled"] });
  }
  const result = await request("widget-sync " + JSON.stringify(body)).catch(async error => {
    // Preserve the offline escape hatch even if the desktop login item was
    // removed first. Never start a timer or fetch usage in this process.
    if (action !== "stop" || !["ENOENT","ECONNREFUSED"].includes(error.code)) throw error;
    const offline = widgetSync({dir:stateDir,active:()=>false});
    await offline.restore();
    return offline.act(body,{cli:true});
  });
  if (action === "status") {
    const { configured,auto,lastAt,script,selected,issue,summary } = result;
    console.log({configured,auto,lastAt,script,selected,issue,summary});
  } else if (action === "stop") {
    console.log(result.issue ? "已停止。请手动检查并清除 iCloud 中的旧摘要。" : "已停止。可从手机移除组件。");
  } else if (action === "upgrade") console.log("组件脚本已更新");
  else console.log(action === "sync" ? "摘要已更新" : opt.auto ? "已启用每五分钟更新" : "摘要已生成",result);
}

main().catch(error => {
  console.error(error.code ? "Scriptable 同步未完成，请检查桌面服务和文件夹权限。错误码 " + error.code : error.message);
  process.exitCode = 1;
});
