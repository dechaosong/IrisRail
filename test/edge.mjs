import { spawn } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { temporary } from "./fixtures.mjs";

export const testEdgeExecutable = process.platform === "darwin"
  ? fileURLToPath(new URL("./edge-macos.sh", import.meta.url))
  : process.env.IRISRAIL_TEST_EDGE;

export async function servePage(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export async function withEdge(t, url, run, { extension } = {}) {
  const dir = await temporary(t);
  const edge = process.env.IRISRAIL_TEST_EDGE ?? "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
  await access(edge, constants.X_OK).catch(() => { throw new Error("需要 Microsoft Edge 可执行文件，可用 IRISRAIL_TEST_EDGE 指定路径"); });
  const extensions = extension ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : ["--disable-extensions"];
  // macOS rejects a second sandbox initialization in Chromium helpers. The outer
  // test launcher already sandboxes the whole process tree, as for the Playwright suite.
  const sandboxArgs = process.platform === "darwin" ? ["--no-sandbox"] : [];
  const env = process.platform === "darwin" ? { ...process.env, HOME: dir, CFFIXED_USER_HOME: dir } : process.env;
  const child = spawn(testEdgeExecutable ?? edge, ["--headless=new", "--remote-debugging-pipe", "--disable-gpu", "--disable-background-networking",
    "--host-resolver-rules=MAP api.github.com ~NOTFOUND, MAP github.com ~NOTFOUND",
    "--disable-sync", ...extensions, "--disable-component-update", "--no-first-run", "--no-default-browser-check",
    "--disable-breakpad", "--use-mock-keychain", ...sandboxArgs, `--user-data-dir=${join(dir, "profile")}`, "about:blank"],
  { env, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const pending = new Map(), downloadNames = new Map(), completedDownloads = new Set();
  let sequence = 0, buffer = "", failure;
  function fail(error) {
    failure = error;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }
  const closed = new Promise(resolve => child.once("close", (code, signal) => {
    fail(new Error(`测试 Edge 已退出 (${signal ?? code})`)); resolve();
  }));
  child.once("error", fail);
  const input = child.stdio[3], output = child.stdio[4];
  input.on("error", fail);
  output.setEncoding("utf8");
  output.on("data", chunk => {
    const messages = (buffer + chunk).split("\0");
    buffer = messages.pop();
    for (const text of messages) {
      const message = JSON.parse(text), request = pending.get(message.id);
      if (message.method === "Browser.downloadWillBegin") downloadNames.set(message.params.guid, message.params.suggestedFilename);
      if (message.method === "Browser.downloadProgress" && message.params.state === "completed") {
        completedDownloads.add(downloadNames.get(message.params.guid));
      }
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });
  function call(method, params = {}, sessionId) {
    if (failure) return Promise.reject(failure);
    const id = ++sequence, request = Promise.withResolvers();
    pending.set(id, request);
    input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    return request.promise;
  }
  const stop = () => child.kill("SIGTERM");
  t.signal.addEventListener("abort", stop, { once: true });
  try {
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => call(method, params, sessionId);
    async function evaluate(fn, ...args) {
      const reply = await send("Runtime.evaluate", {
        expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true
      });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      return reply.result.value;
    }
    async function waitFor(label, fn, ...args) {
      const until = Date.now() + 5000;
      do {
        if (await evaluate(fn, ...args)) return;
        await delay(20);
      } while (Date.now() < until);
      throw new Error(`等待 ${label} 超时`);
    }
    async function pointer(selector, host, click, offset) {
      const point = await evaluate((selector, host, offset) => {
        const scope = host ? document.querySelector(`[data-irisrail-host="${host}"]`)?.shadowRoot : document;
        const node = scope?.querySelector(selector) ?? (host && window.ui?.(host, selector));
        node?.scrollIntoView({ block: "nearest", inline: "nearest" });
        const rect = node?.getBoundingClientRect();
        if (!rect?.width || !rect.height) throw new Error(`目标不可见 ${host ?? "document"} ${selector}`);
        return { x: rect.left + (offset?.x ?? rect.width / 2), y: rect.top + (offset?.y ?? rect.height / 2) };
      }, selector, host, offset);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
      if (click) {
        for (const type of ["mousePressed", "mouseReleased"]) {
          await send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point });
        }
      }
    }
    const resize = width => send("Emulation.setDeviceMetricsOverride", { width, height: 720, deviceScaleFactor: 1, mobile: false });
    await resize(1000);
    const navigation = await send("Page.navigate", { url });
    if (navigation.errorText) throw new Error(navigation.errorText);
    await waitFor("合成页面加载", url => location.href === url && document.readyState === "complete", url);
    const downloads = join(dir, "downloads");
    let leftDown = false;
    await run({ evaluate, waitFor, resize, send,
      async enableDownloads() {
        await mkdir(downloads);
        await call("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
      },
      async downloaded(name) {
        const until = Date.now() + 5000;
        do {
          if (completedDownloads.has(name)) return readFile(join(downloads, name), "utf8");
          await delay(20);
        } while (Date.now() < until);
        throw new Error(`Waiting for the download ${name}`);
      },
      async contextmenu(selector, host) {
        const [x, y] = await evaluate((selector, host) => {
          const node = host ? ui(host, selector) : document.querySelector(selector);
          node.scrollIntoView({ block: "nearest", inline: "nearest" });
          const box = node.getBoundingClientRect();
          return [box.left + box.width / 2, box.top + box.height / 2];
        }, selector, host);
        for (const type of ["mousePressed", "mouseReleased"]) {
          await send("Input.dispatchMouseEvent", { type, x, y, button: "right", clickCount: 1 });
        }
      },
      mouse(type, x, y) {
        if (type !== "mouseMoved") leftDown = type === "mousePressed";
        return send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !leftDown ? "none" : "left",
          buttons: Number(leftDown), ...(type !== "mouseMoved" && { clickCount: 1 }) });
      },
      hover: (selector, host, offset) => pointer(selector, host, false, offset),
      click: (selector, host, offset) => pointer(selector, host, true, offset),
      async press(key, modifiers = 0) {
        const codes = { " ": 32, Enter: 13, Escape: 27, ArrowRight: 39, ArrowLeft: 37, ArrowUp: 38, ArrowDown: 40, Home: 36, End: 35, Tab: 9 };
        for (const type of [key === "Enter" ? "keyDown" : "rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", {
          type, key, modifiers, code: key === " " ? "Space" : key, windowsVirtualKeyCode: codes[key],
          ...(key === "Enter" && type === "keyDown" && { text: "\r" })
        });
      } });
  } finally {
    t.signal.removeEventListener("abort", stop);
    stop();
    await closed;
  }
}
