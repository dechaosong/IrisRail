import { version } from "../version.mjs";
import { setPageTelemetryBlocked, telemetryUrls } from "../adapters/telemetry.mjs";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { appUrl, mainTarget, portRecord, localSocket } from "./window-policy.mjs";

export const appPath = "/Applications/T3 Code (Beta).app";
export const defaultPortFile = join(homedir(), "Library/Application Support/t3code-v2/DevToolsActivePort");

export async function discovery({ portFile = defaultPortFile, fetcher = fetch } = {}) {
  const inactive = () => Object.assign(new Error("当前无活跃调试端口"), { code: "ENOENT" });
  const record = await readFile(portFile, "utf8").catch(error => {
    if (error.code === "ENOENT") throw inactive();
    throw new Error("无法读取调试端口文件");
  });
  const { port, browser } = portRecord(record);
  const origin = `http://127.0.0.1:${port}`;
  const read = async path => {
    try {
      const result = await fetcher(origin + path, { redirect: "error", signal: AbortSignal.timeout(1800) });
      if (result.ok) return await result.json();
    } catch (error) {
      if (error?.code === "ECONNREFUSED" || error?.cause?.code === "ECONNREFUSED") throw inactive();
    }
    throw new Error("调试端点不可用");
  };
  const version = await read("/json/version");
  if (!localSocket(version.webSocketDebuggerUrl, port, browser)) throw new Error("DevToolsActivePort 与运行实例不匹配");
  const list = await read("/json/list");
  const targets = list.filter(item => mainTarget(item) && /^[\w-]+$/.test(item.id) &&
    localSocket(item.webSocketDebuggerUrl, port, `/devtools/page/${item.id}`));
  return { port, targets, browserSocket: `ws://127.0.0.1:${port}${browser}` };
}

async function openPage(url, Socket, onEvent = () => {}, onClose = () => {}) {
  const socket = new Socket(url);
  let next = 0;
  const pending = new Map();
  function failed() {
    for (const waiter of pending.values()) waiter.reject(new Error("主窗口调试连接已关闭"));
    pending.clear();
    onClose();
  }
  socket.addEventListener("close", failed);
  socket.addEventListener("message", message => {
    const reply = JSON.parse(message.data);
    if (reply.method) { onEvent(reply.method, reply.params ?? {}); return; }
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id);
    if (reply.error) waiter.reject(new Error("主窗口拒绝调试请求"));
    else waiter.resolve(reply.result);
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error("主窗口连接超时")); socket.close(); }, 5000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    const lost = () => reject(new Error("主窗口调试连接不可用"));
    socket.addEventListener("error", lost, { once: true });
    socket.addEventListener("close", lost, { once: true });
  });
  return {
    call(method, params = {}) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`主窗口 ${method} 超时`)); }, 5000);
        pending.set(id, { resolve(value) { clearTimeout(timer); resolve(value); }, reject(error) { clearTimeout(timer); reject(error); } });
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
      return document.querySelector('body > #irisrail-root[data-version="${version}"]') ? "hud-ready" : "window-found";
    })()`;
    const result = await client.call("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error("IrisRail 运行时初始化失败");
    return result.result.value;
  } finally { client.close(); }
}

const world = "IrisRail.v3";
const pageGuard = `window === window.top && !window.opener && !window.matchMedia?.("(display-mode: picture-in-picture)").matches && (${appUrl})(location.href)`;

export async function followWindow({ target, port, runtime, navigationBridge, keys, endpoint, status, telemetry = false, Socket = WebSocket, closed = () => {} }) {
  const id = target.id;
  if (!mainTarget(target) || !localSocket(target.webSocketDebuggerUrl, port, `/devtools/page/${id}`)) throw new Error("窗口不符合主窗口策略");
  let client, stopped = false, mainFrame, context = null, preloaded = false, pendingCredential, epoch = 0, rotation, retry, scheduled;
  const scripts = [];
  let telemetryScript, networkEnabled = false;
  async function setTelemetry(blocked) {
    if (stopped || (blocked && !await verify())) return;
    if (blocked && !networkEnabled) {
      await client.call("Network.enable");
      networkEnabled = true;
    }
    if (!networkEnabled) return;
    await client.call("Network.setBlockedURLs", { urls: blocked ? telemetryUrls : [] });
    const source = guarded(`(${setPageTelemetryBlocked})(${blocked});`);
    if (blocked && !telemetryScript) {
      const { identifier } = await client.call("Page.addScriptToEvaluateOnNewDocument", { source });
      telemetryScript = identifier;
    } else if (!blocked && telemetryScript) {
      await client.call("Page.removeScriptToEvaluateOnNewDocument", { identifier: telemetryScript });
      telemetryScript = null;
    }
    const reply = await client.call("Runtime.evaluate", { expression: source });
    if (reply.exceptionDetails) throw new Error("telemetry_interception_failed");
  }
  const guarded = code => `(() => { if (!(${pageGuard})) return; ${code}\n})()`;
  const bundleKey = `irisrail.bundle.${createHash("sha256").update(runtime).digest("hex").slice(0, 12)}`;
  const bootstrap = guarded(`const active = Symbol.for("irisrail.active-bundle.v1"), bundle = ${JSON.stringify(bundleKey)};
if (globalThis[active] !== bundle) {
  delete globalThis[Symbol.for("irisrail.boot.v3")];
  globalThis[active] = bundle;
  globalThis[Symbol.for("irisrail.isolated.v2")] = true;
  ${runtime}
}`);
  function invalidate() { epoch++; context = null; preloaded = false; pendingCredential = null; keys.revoke(id); }
  function renew() {
    clearTimeout(retry);
    retry = null;
    void authorize().catch(() => {
      if (!stopped && !retry) {
        retry = setTimeout(renew, 1500);
        retry.unref?.();
      }
    });
  }
  function schedule() {
    if (stopped || !client || scheduled) return;
    scheduled = setTimeout(() => { scheduled = null; renew(); }, 0);
  }
  function event(method, params) {
    if (method === "Runtime.bindingCalled" && params.name === "irisrailRenewWindow" && params.executionContextId === context) {
      schedule();
    } else if (method === "Page.frameNavigated" && !params.frame.parentId) {
      mainFrame = params.frame.id;
      invalidate(); schedule();
    } else if (method === "Runtime.executionContextsCleared" ||
        (method === "Runtime.executionContextDestroyed" && params.executionContextId === context)) { invalidate(); schedule(); }
    if (method === "Runtime.executionContextCreated" && mainFrame && params.context?.auxData?.frameId === mainFrame) {
      if (params.context.name === world && !params.context.auxData.isDefault) {
        context = params.context.id;
        preloaded = true;
      } else if (!params.context.auxData.isDefault) return;
      schedule();
    }
    if (method === "Page.domContentEventFired") schedule();
  }
  async function verify(readFrame = false) {
    const { targetInfo } = await client.call("Target.getTargetInfo");
    if (!mainTarget(targetInfo) || targetInfo.targetId !== id) return false;
    const result = await client.call("Runtime.evaluate", { expression: `!!(${pageGuard} && window.desktopBridge)`, returnByValue: true });
    if (result.exceptionDetails || typeof result.result?.value !== "boolean") throw new Error("无法验证桌面主窗口");
    if (!result.result.value || !readFrame) return result.result.value;
    const { frameTree: { frame } } = await client.call("Page.getFrameTree");
    return !frame.parentId && appUrl(frame.url) ? frame : false;
  }
  let authorizing;
  async function authorize() {
    if (authorizing) return authorizing;
    const version = epoch;
    const run = async () => {
      const frame = await verify(true);
      if (version !== epoch || stopped) return;
      if (!frame) { pendingCredential = null; keys.revoke(id); return; }
      mainFrame = frame.id;
      const needsBootstrap = context === null || preloaded;
      if (context === null) {
        const { executionContextId } = await client.call("Page.createIsolatedWorld", { frameId: frame.id, worldName: world });
        if (version !== epoch || stopped) return;
        context = executionContextId;
      } else if (preloaded) {
        preloaded = false;
      }
      const evaluate = expression => client.call("Runtime.evaluate", { expression, contextId: context, returnByValue: true });
      if (needsBootstrap) await evaluate(bootstrap);
      if (version !== epoch || stopped) return;
      // A timed-out CDP call may still have reached the document. Resend the
      // same valid credential until it acknowledges, or until it expires.
      const credential = keys.valid(pendingCredential) ? pendingCredential : keys.issue(id);
      pendingCredential = credential;
      const delivered = await evaluate(guarded(`return globalThis[Symbol.for("irisrail.desktop.v2")]?.(${JSON.stringify(endpoint)},${JSON.stringify(credential)},${JSON.stringify(status?.())}) === true;`));
      if (version !== epoch || stopped) return;
      if (delivered.result?.value !== true || !keys.confirm(credential)) {
        context = null;
        throw new Error("窗口授权未送达");
      }
      pendingCredential = null;
    };
    authorizing = run().finally(() => { authorizing = null; if (version !== epoch) schedule(); });
    return authorizing;
  }
  function end() {
    if (stopped) return;
    stopped = true; invalidate(); clearInterval(rotation); clearTimeout(retry); clearTimeout(scheduled); closed();
  }
  client = await openPage(`ws://127.0.0.1:${port}/devtools/page/${id}`, Socket, event, end);
  try {
    if (!await verify()) throw new Error("未找到已验证的桌面主窗口");
    await client.call("Page.enable");
    if (telemetry) await setTelemetry(true);
    for (const params of [{ source: bootstrap, worldName: world }, ...(navigationBridge ? [{ source: guarded(navigationBridge) }] : [])]) {
      const { identifier } = await client.call("Page.addScriptToEvaluateOnNewDocument", params);
      scripts.push(identifier);
    }
    if (navigationBridge) await client.call("Runtime.evaluate", { expression: guarded(navigationBridge) });
    await client.call("Runtime.addBinding", { name: "irisrailRenewWindow", executionContextName: world });
    await client.call("Runtime.enable");
    await authorize();
    rotation = setInterval(renew, 40000);
    rotation.unref?.();
    return { id, setTelemetry, async loadedVersion() {
      if (stopped || context === null || !await verify()) return null;
      const result = await client.call("Runtime.evaluate", { contextId: context, returnByValue: true,
        expression: guarded('return document.querySelector("body > #irisrail-root[data-channel=daemon]")?.dataset.version;') });
      return result.result?.value ?? null;
    }, async close() {
      end();
      await Promise.allSettled([...scripts, telemetryScript].filter(Boolean).map(identifier => client.call("Page.removeScriptToEvaluateOnNewDocument", { identifier })));
      client.close();
    } };
  } catch (error) { end(); client.close(); throw error; }
}

export async function watchTargets(found, changed, Socket = WebSocket) {
  const address = new URL(found.browserSocket);
  if (!/^\/devtools\/browser\/[\w-]+$/.test(address.pathname) || !localSocket(address.href, found.port, address.pathname)) {
    throw new Error("浏览器发现地址不匹配");
  }
  const client = await openPage(address.href, Socket, (method, event) => {
    if (method === "Target.targetDestroyed" || (["Target.targetCreated", "Target.targetInfoChanged"].includes(method) && mainTarget(event.targetInfo))) changed();
  }, changed);
  try { await client.call("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }] }); }
  catch (error) { client.close(); throw error; }
  return client;
}
