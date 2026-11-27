#!/usr/bin/env node
import { execFile } from "node:child_process";
import { promisify, parseArgs } from "node:util";
import { access, readFile, writeFile, mkdir, unlink, link } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appPath, discovery, inspectWindow } from "../src/desktop/cdp.mjs";
import { listenQuota } from "../src/quota/server.mjs";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const usage = `IrisRail 0.1.0
  irisrail status [--port 47331]
  irisrail launch
  irisrail attach
  irisrail quota-server [--port 47331] [--config FILE] [--management-key KEY]
  irisrail theme install|uninstall|print [--dir DIR]
  irisrail pair-guide
  irisrail daemon render-plist [--output FILE]`;

const guide = `在目标环境运行
t3 pair --scope orchestration:read --scope orchestration:operate --label "IrisRail"
在该环境任一会话打开 IrisRail 设置 → 环境配对。填写 T3 服务源地址与本次生成的配对码。
如果拿到 /pair#token=… 链接，请使用其服务源地址和解码后的 token 值。
配对只在当前窗口内存中有效。可在 T3 的 Settings → Access 撤销该客户端。`;

function options(args, names) {
  return parseArgs({ args, options: Object.fromEntries(names.map(key => [key, { type: "string" }])) }).values;
}

function portNumber(value) {
  if (value === undefined) return 47331;
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error("端口需为 0–65535 的整数");
  return Number(value);
}

async function installed() {
  try { await access(appPath); return true; } catch { return false; }
}

async function running() {
  if (process.platform !== "darwin") return false;
  try {
    await execute("/usr/bin/pgrep", ["-f", "^/Applications/T3 Code \\(Beta\\)\\.app/Contents/MacOS/T3 Code \\(Beta\\)( |$)"]);
    return true;
  } catch (error) { if (error.code === 1) return false; throw error; }
}

async function probeQuota(port) {
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/healthz`, { redirect: "error", signal: AbortSignal.timeout(1200) });
    if (reply.status === 401 && reply.headers.get("x-irisrail-quota") === "1") return "protected";
    return reply.ok && (await reply.json()).service === "irisrail" ? "ready" : "unknown-service";
  } catch { return "offline"; }
}

async function desktop(attach) {
  const found = await discovery();
  const runtime = attach ? await readFile(join(root, "dist/ui-runtime.js"), "utf8") : undefined;
  const results = await Promise.allSettled(found.targets.map(target => inspectWindow(target, found.port, runtime)));
  const stages = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  const stage = ["hud-ready", "window-found", "detected"].find(value => stages.includes(value)) ?? "detected";
  return { cdp: true, port: found.port, stage, windows: stages.filter(value => value !== "detected").length, failedWindows: results.length - stages.length };
}

async function main([command, ...args]) {
  switch (command) {
    case "status": {
      const flags = options(args, ["port"]);
      const [appInstalled, appRunning, quota, probe] = await Promise.all([
        installed(), running(), probeQuota(portNumber(flags.port)),
        desktop(false).catch(() => ({ cdp: false, stage: "detected", windows: 0 }))
      ]);
      console.log(JSON.stringify({ app: appPath, installed: appInstalled, running: appRunning, ...probe,
        stage: appInstalled || appRunning || probe.cdp ? probe.stage : "missing", quota }, null, 2));
      break;
    }
    case "launch": {
      options(args, []);
      if (process.platform !== "darwin" || !await installed()) throw new Error(`未找到 macOS 应用 ${appPath}`);
      if (await running()) {
        try { await discovery(); console.log("T3 已开启调试端口，运行 irisrail attach。"); }
        catch { throw new Error("T3 已运行，未发现可用调试端口。保存工作后自行按 ⌘Q 正常退出，再运行 irisrail launch。"); }
      } else {
        await execute("/usr/bin/open", ["-a", appPath, "--args", "--remote-debugging-port=0"]);
        console.log("已请求启动 T3。主窗口就绪后运行 irisrail attach。");
      }
      break;
    }
    case "attach": {
      options(args, []);
      const result = await desktop(true).catch(error => {
        if (error.code === "ENOENT") throw new Error("未找到调试端口或构建产物，请先构建并运行 irisrail launch");
        throw error;
      });
      if (result.stage !== "hud-ready") throw new Error("尚未找到已就绪的 T3 主窗口，请打开侧栏或会话后重试");
      console.log(`hud-ready · ${result.windows} 个主窗口${result.failedWindows ? `，${result.failedWindows} 个窗口未能检查` : ""}`);
      break;
    }
    case "quota-server": {
      const flags = options(args, ["port", "config", "management-key"]);
      const server = await listenQuota({ port: portNumber(flags.port), config: flags.config,
        managementKey: flags["management-key"] ?? process.env.IRISRAIL_MANAGEMENT_KEY });
      console.log(`http://127.0.0.1:${server.address().port}/quota.json`);
      for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
      break;
    }
    case "theme": {
      const [action, ...rest] = args;
      const flags = options(rest, ["dir"]);
      const dir = resolve(flags.dir ?? join(homedir(), ".t3/userdata/themes"));
      const path = join(dir, "irisrail.json");
      if (action === "print") { console.log(`主题文件 ${path}\n启用：t3 theme set irisrail\n切回：t3 theme set t3-chat`); break; }
      if (action === "uninstall") { await unlink(path); console.log(`已移除 ${path}`); break; }
      if (action !== "install") throw new Error(usage);
      const data = await readFile(join(root, "dist/irisrail.json"));
      await mkdir(dir, { recursive: true });
      const temporary = join(dir, `.irisrail-${randomUUID()}.tmp`);
      await writeFile(temporary, data, { flag: "wx" });
      try { await link(temporary, path); }
      catch (error) { if (error.code === "EEXIST") throw new Error(`目标已存在，请先检查 ${path}`); throw error; }
      finally { await unlink(temporary); }
      console.log(`已安装 ${path}\nt3 theme set irisrail`);
      break;
    }
    case "pair-guide": options(args, []); console.log(guide); break;
    case "daemon": {
      const [action, ...rest] = args;
      if (action !== "render-plist") throw new Error(usage);
      const { output } = options(rest, ["output"]);
      const xml = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const template = await readFile(join(root, "packaging/macos/LaunchAgent.plist.in"), "utf8");
      const plist = template.replace("{{NODE}}", () => xml(process.execPath)).replace("{{CLI}}", () => xml(fileURLToPath(import.meta.url)));
      if (output) await writeFile(output, plist, { flag: "wx" });
      else process.stdout.write(plist);
      break;
    }
    case "--version": console.log("0.1.0"); break;
    case undefined: case "-h": case "--help": console.log(usage); break;
    default: throw new Error(usage);
  }
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
