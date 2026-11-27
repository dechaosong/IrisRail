import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { appUrl, mainTarget, portRecord, localSocket } from "./window-policy.mjs";

export const appPath = "/Applications/T3 Code (Beta).app";
export const defaultPortFile = join(homedir(), "Library/Application Support/t3code-v2/DevToolsActivePort");

export async function discovery({ portFile = defaultPortFile, fetcher = fetch } = {}) {
  const { port, browser } = portRecord(await readFile(portFile, "utf8"));
  const origin = `http://127.0.0.1:${port}`;
  const read = async path => {
    const result = await fetcher(origin + path, { redirect: "error", signal: AbortSignal.timeout(1800) });
    if (!result.ok) throw new Error("调试端点未就绪");
    return result.json();
  };
  const version = await read("/json/version");
  if (!localSocket(version.webSocketDebuggerUrl, port, browser)) throw new Error("DevToolsActivePort 与运行实例不匹配");
  const list = await read("/json/list");
  const targets = list.filter(item => mainTarget(item) && /^[\w-]+$/.test(item.id) &&
    localSocket(item.webSocketDebuggerUrl, port, `/devtools/page/${item.id}`));
  return { port, targets };
}

async function openPage(url, Socket) {
  const socket = new Socket(url);
  let next = 0;
  const pending = new Map();
  const timeout = AbortSignal.timeout(5000);
  function failed() {
    for (const waiter of pending.values()) waiter.reject(new Error("主窗口调试连接已关闭"));
    pending.clear();
  }
  timeout.addEventListener("abort", () => { failed(); socket.close(); }, { once: true });
  socket.addEventListener("close", failed);
  socket.addEventListener("message", message => {
    const reply = JSON.parse(message.data);
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    if (reply.error) waiter.reject(new Error("主窗口拒绝调试请求"));
    else waiter.resolve(reply.result);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    const lost = () => reject(new Error("主窗口调试连接不可用"));
    socket.addEventListener("error", lost, { once: true });
    socket.addEventListener("close", lost, { once: true });
  });
  return {
    call(method, params = {}) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close: () => socket.close()
  };
}

export async function inspectWindow(target, port, runtime, Socket = WebSocket) {
  if (!mainTarget(target) || !localSocket(target.webSocketDebuggerUrl, port, `/devtools/page/${target.id}`)) return "detected";
  const client = await openPage(`ws://127.0.0.1:${port}/devtools/page/${target.id}`, Socket);
  try {
    const { targetInfo } = await client.call("Target.getTargetInfo");
    if (!mainTarget(targetInfo) || targetInfo.targetId !== target.id) return "detected";
    const guard = `window === window.top && !window.opener && !!window.desktopBridge &&
      !window.matchMedia?.("(display-mode: picture-in-picture)").matches && (${appUrl})(location.href)`;
    const host = `document.querySelector('#root') && document.querySelector('[data-slot="sidebar-inner"], [data-slot="composer-host"], [data-chat-header]')`;
    const expression = `(() => {
      if (!(${guard}) || !(${host})) return "detected";
      ${runtime ?? ""}
      return document.querySelector('body > #irisrail-root[data-version="0.1.0"] .ir-hud') ? "hud-ready" : "window-found";
    })()`;
    const result = await client.call("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error("IrisRail 运行时初始化失败");
    return result.result.value;
  } finally { client.close(); }
}
