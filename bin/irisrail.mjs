#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import metadata from "../package.json" with { type: "json" };
import { desktopReleaseTracker, startManagedDaemon } from "../src/desktop/plugin-updates.mjs";
import { localRequest } from "../src/desktop/daemon.mjs";
import { stateDir, launchAgent, renderPlist, processIdentity, launch } from "../src/desktop/macos.mjs";
import { discovery, inspectWindow } from "../src/desktop/cdp.mjs";
import { listenQuota } from "../src/quota/server.mjs";

const help = `IrisRail ${metadata.version}
  irisrail enable                         启用 macOS 登录项并连接本机 T3
  irisrail resume                         重新启用已安装的桌面插件
  irisrail disable                        停止并移除登录项
  irisrail status                         查看守护与本机 T3 状态
  irisrail check-update                   检查 GitHub 上的 IrisRail 正式版
  irisrail daemon [--port PORT]           前台运行守护，默认端口 47331
  irisrail daemon render-plist [--output FILE]  打印登录项配置或写入新文件
  irisrail launch                         用调试端口启动已退出的 T3
  irisrail attach                         向已开启调试的桌面主窗口加载当前文档界面
  irisrail quota-server [--port PORT] [--config FILE] [--management-key KEY]
                                          独立提供 HTTP 配额，默认端口 47331
  irisrail --version                      查看版本
  irisrail --help | -h                    查看命令`;
const [command, ...args] = process.argv.slice(2);
const flags = (args, names) => parseArgs({ args, options: Object.fromEntries(names.map(name => [name, { type: "string" }])) }).values;
const print = value => console.log(JSON.stringify(value, null, 2));
function portOf(value = "47331") {
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error("无效端口");
  return Number(value);
}
function onExit(close) {
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => void close());
}
async function main() {
  switch (command) {
    case "enable": {
      flags(args, []);
      await launchAgent("enable");
      for (let attempt = 0; ; attempt++) {
        try { await localRequest(stateDir, "status"); break; }
        catch (error) { if (!["ENOENT", "ECONNREFUSED"].includes(error.code) || attempt >= 49) throw new Error("守护未就绪，请检查 47331 端口占用和登录项状态"); }
        await delay(200);
      }
      const activation = await localRequest(stateDir, "resume");
      if (!activation.cancelled) print(await localRequest(stateDir, "pair"));
      break;
    }
    case "resume": flags(args, []); print(await localRequest(stateDir, "resume")); break;
    case "disable": flags(args, []); await launchAgent("disable"); console.log("已停用 IrisRail 登录项"); break;
    case "status": {
      flags(args, []);
      try { print(await localRequest(stateDir, "status")); }
      catch (error) { if (!["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error; print({ daemon: "offline", running: !!await processIdentity() }); }
      break;
    }
    case "check-update": {
      flags(args, []);
      let result;
      try { result = await localRequest(stateDir, "check-update"); }
      catch (error) {
        if (!["ENOENT", "ECONNREFUSED"].includes(error.code) && error.message !== "未知本机操作") throw error;
        const tracker = await desktopReleaseTracker(stateDir);
        result = await tracker.act({ action: "check" });
      }
      print(result);
      if (result.error) process.exitCode = 1;
      break;
    }
    case "daemon": {
      if (args[0] === "render-plist") {
        const { output } = flags(args.slice(1), ["output"]), plist = await renderPlist();
        if (output) await writeFile(output, plist, { flag: "wx" }); else process.stdout.write(plist);
        break;
      }
      const options = flags(args, ["port"]);
      const daemon = await startManagedDaemon({ port: portOf(options.port), managementKey: process.env.IRISRAIL_MANAGEMENT_KEY });
      onExit(daemon.close); break;
    }
    case "launch":
      flags(args, []);
      if (await processIdentity()) throw new Error("T3 已运行，请在 IrisRail 启用提示中选择重新打开");
      await launch(); break;
    case "attach": {
      flags(args, []);
      const { port, targets } = await discovery();
      const runtime = await readFile(new URL("../dist/ui-runtime.js", import.meta.url), "utf8");
      const stages = await Promise.all(targets.map(target => inspectWindow(target, port, runtime)));
      if (!stages.includes("hud-ready")) throw new Error("当前没有就绪的 T3 主窗口");
      console.log("hud-ready"); break;
    }
    case "quota-server": {
      const options = flags(args, ["port", "config", "management-key"]);
      const server = await listenQuota({ port: portOf(options.port), config: options.config,
        managementKey: options["management-key"] ?? process.env.IRISRAIL_MANAGEMENT_KEY });
      console.log(`http://127.0.0.1:${server.address().port}/quota.json`);
      onExit(() => server.close()); break;
    }
    case "--version": console.log(metadata.version); break;
    case "--help": case "-h": case undefined: console.log(help); break;
    default: throw new Error(help);
  }
}
main().catch(error => { console.error(error.code === "EADDRINUSE" ? "IrisRail 端口或本机控制地址已被占用" : error.message); process.exitCode = 1; });
