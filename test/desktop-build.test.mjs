import { version as pluginVersion } from "../src/version.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import vm from "node:vm";
import { appUrl, mainTarget, portRecord, localSocket } from "../src/desktop/window-policy.mjs";
import { discovery, followWindow, inspectWindow } from "../src/desktop/cdp.mjs";
import { windowCredentials } from "../src/desktop/control.mjs";
import { next, temporary } from "./fixtures.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = fileURLToPath(new URL("../bin/irisrail.mjs", import.meta.url));
const run = promisify(execFile);
const target = { id: "id-1", type: "page", url: "t3code://app/index.html#/host/thread", webSocketDebuggerUrl: "ws://localhost:9222/devtools/page/id-1" };

test("strict window allowlist rejects child, auxiliary and non-app targets", () => {
  assert.ok(mainTarget(target));
  for (const patch of [{ type: "iframe" }, { type: "webview" }, { type: "other" }, { subtype: "prerender" },
    { openerId: "parent" }, { parentFrameId: "frame" }, { title: "Picture-in-Picture" }]) assert.equal(mainTarget({ ...target, ...patch }), false);
  for (const url of ["https://app.t3.codes/", "t3code://app.example/", "t3code://app:42/", "t3code://user@app/", "t3code://pair/",
    "t3code://app/#/oauth/callback", "t3code://app/index.html?mode=pip", "t3code://app/%70review/windows", "t3code://app/preview.html",
    "t3code://app/#/picture-in-picture", "about:blank", "devtools://devtools", "blob:https://test.example/x", "t3code://app/%ff"]) assert.equal(appUrl(url), false, url);
});

test("DevToolsActivePort and loopback sockets must point to the same running browser and page", async t => {
  const file = join(await temporary(t), "DevToolsActivePort");
  await writeFile(file, "9222\n/devtools/browser/private-id\n");
  assert.deepEqual(portRecord(await readFile(file, "utf8")), { port: 9222, browser: "/devtools/browser/private-id" });
  for (const text of ["9222", "0\n/devtools/browser/ok", "65536\n/devtools/browser/ok", "9222\nws://remote/"]) assert.throws(() => portRecord(text));
  for (const value of ["ws://evil.invalid:9222/devtools/page/id-1", "ws://user@localhost:9222/devtools/page/id-1", "ws://localhost:9/devtools/page/id-1",
    "ws://localhost:9222/devtools/page/wrong", "ws://localhost:9222/devtools/page/id-1?token=x"]) assert.ok(!localSocket(value, 9222, "/devtools/page/id-1"));
  const fetcher = async (url, init) => {
    assert.ok(url.startsWith("http://127.0.0.1:9222/"));
    assert.equal(init.redirect, "error");
    return Response.json(url.endsWith("/version") ? { webSocketDebuggerUrl: "ws://localhost:9222/devtools/browser/private-id" } :
      [target, { ...target, type: "iframe" }, { ...target, webSocketDebuggerUrl: "ws://evil.invalid/devtools/page/id-1" }]);
  };
  assert.deepEqual((await discovery({ portFile: file, fetcher })).targets, [target]);
  await assert.rejects(discovery({ portFile: file, fetcher: () => Response.json({ webSocketDebuggerUrl: "ws://localhost:9222/devtools/browser/stale" }) }), /不匹配/);
});

test("discovery distinguishes a missing or refused port from malformed records and timeouts", async t => {
  const portFile = join(await temporary(t), "DevToolsActivePort");
  const unavailable = { code: "ENOENT", message: "当前无活跃调试端口" };
  await assert.rejects(discovery({ portFile }), unavailable);
  await writeFile(portFile, "9222\n/devtools/browser/fixture\n");
  for (const error of [Object.assign(new Error("fixture-secret"), { code: "ECONNREFUSED" }),
    new TypeError("request failed", { cause: { code: "ECONNREFUSED" } })]) {
    await assert.rejects(discovery({ portFile, fetcher: () => { throw error; } }), unavailable);
  }
  await assert.rejects(discovery({ portFile, fetcher: () => { throw new DOMException("fixture-secret", "TimeoutError"); } }),
    error => error.code !== "ENOENT" && error.message === "调试端点不可用");
  await writeFile(portFile, "fixture-secret");
  await assert.rejects(discovery({ portFile }), { message: "DevToolsActivePort 内容无效" });
});

test("CDP rechecks target identity and location at evaluation time before executing the fixed runtime", async () => {
  let liveHref = target.url, opener = null, topLevel = true, popup = false;
  const state = { installed: false };
  const document = { querySelector: selector => selector.startsWith("body >") ? state.installed : true };
  const window = { desktopBridge: {} };
  class Socket extends EventTarget {
    constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    send(text) {
      const { id, method, params } = JSON.parse(text);
      let result;
      if (method === "Target.getTargetInfo") result = { targetInfo: { ...target, targetId: target.id, openerId: popup ? "other" : undefined } };
      else {
        window.top = topLevel ? window : {};
        window.opener = opener;
        const value = vm.runInNewContext(params.expression, { window, document, location: { href: liveHref }, URL, state });
        result = { result: { value } };
      }
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) })));
    }
    close() { this.dispatchEvent(new Event("close")); }
  }
  assert.equal(await inspectWindow(target, 9222, undefined, Socket), "window-found");
  const runtime = "state.installed = true;";
  for (const change of [() => { liveHref = "https://example.com/"; }, () => { liveHref = target.url; opener = {}; },
    () => { opener = null; topLevel = false; }, () => { topLevel = true; popup = true; },
    () => { popup = false; window.desktopBridge = null; }, () => { window.desktopBridge = {}; window.matchMedia = () => ({ matches: true }); }]) {
    change();
    assert.equal(await inspectWindow(target, 9222, runtime, Socket), "detected");
    assert.equal(state.installed, false);
  }
  window.matchMedia = () => ({ matches: false });
  assert.equal(await inspectWindow(target, 9222, runtime, Socket), "hud-ready");
});

test("daemon grants only the isolated main document a window credential and revokes it on navigation", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const keys = windowCredentials(), delivered = [], scripts = new Map(), network = [];
  const endpoint = "http://127.0.0.1:12345";
  let peer, documentId = 0, main, isolated, frameOverride, missVerification, missDeliveryReply;
  const status = () => ({ daemon: "ready", connection: "connected", revision: 7 });
  function documentAt(href) {
    documentId++;
    const window = { desktopBridge: {}, opener: null }; window.top = window;
    const bindings = { window, location: { href }, URL, fetch: async () => true, navigator: { sendBeacon: () => true } };
    main = vm.createContext({ ...bindings });
    isolated = vm.createContext({ ...bindings, record(address, key, initialStatus) {
      assert.equal(address, endpoint);
      assert.equal(JSON.stringify(initialStatus), JSON.stringify(status()));
      delivered.push(key); return true;
    } });
  }
  function navigate(href) {
    documentAt(href);
    peer.message({ method: "Page.frameNavigated", params: { frame: { id: "main", url: href } } });
  }
  class Socket extends EventTarget {
    constructor() { super(); peer = this; queueMicrotask(() => this.dispatchEvent(new Event("open"))); }
    message(value) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) })); }
    send(text) {
      const { id, method, params } = JSON.parse(text);
      const url = main.location.href;
      let result = {};
      if (missVerification && method === "Target.getTargetInfo") {
        missVerification = false;
        return;
      }
      switch (method) {
        case "Target.getTargetInfo": result = { targetInfo: { ...target, targetId: target.id, url } }; break;
        case "Page.getFrameTree":
          result = { frameTree: { frame: { id: "main", url, ...frameOverride } } };
          break;
        case "Page.createIsolatedWorld": assert.equal(params.frameId, "main"); result = { executionContextId: documentId }; break;
        case "Page.addScriptToEvaluateOnNewDocument": scripts.set(String(id), params); result = { identifier: String(id) }; break;
        case "Page.removeScriptToEvaluateOnNewDocument": scripts.delete(params.identifier); break;
        case "Runtime.evaluate": {
          if (params.contextId !== undefined) assert.equal(params.contextId, documentId);
          const before = delivered.length;
          result = { result: { value: vm.runInContext(params.expression, params.contextId ? isolated : main) } };
          if (missDeliveryReply && delivered.length !== before) { missDeliveryReply = false; return; }
          break;
        }
        case "Network.enable": network.push("enabled"); break;
        case "Network.setBlockedURLs": network.push(params.urls); break;
        case "Runtime.addBinding": assert.deepEqual(params, { name: "irisrailRenewWindow", executionContextName: "IrisRail.v3" }); break;
        case "Page.enable": case "Runtime.enable": break;
        default: assert.fail(method);
      }
      queueMicrotask(() => this.message({ id, result }));
    }
    close() { this.dispatchEvent(new Event("close")); }
  }
  documentAt(target.url);
  const refreshes = [];
  main.StorageEvent = class { constructor(type, { key }) { this.type = type; this.key = key; } };
  main.window.dispatchEvent = event => refreshes.push([event.type, event.key]);
  const legacy = Symbol.for("irisrail.telemetry.v1");
  const originalFetch = main.fetch;
  main.fetch = () => { throw Error("legacy guard"); };
  main[legacy] = () => { main.fetch = originalFetch; delete main[legacy]; };
  const runtime = 'globalThis[Symbol.for("irisrail.desktop.v2")] = record;';
  const follower = await followWindow({ target, port: 9222, keys, endpoint, status, runtime, navigationBridge: "void 0;", Socket });
  try {
    assert.deepEqual([...scripts.values()].map(script => script.worldName), ["IrisRail.v3", undefined]);
    assert.equal(main[Symbol.for("irisrail.desktop.v2")], undefined);
    assert.deepEqual(network, []);
    assert.equal(main[legacy], undefined);
    assert.equal(main.fetch, originalFetch);
    assert.deepEqual(refreshes, [["storage", "t3code:client-settings:v1"]]);
    assert.equal(delivered.length, 1);
    assert.ok(keys.valid(delivered[0]));
    peer.message({ method: "Runtime.executionContextCreated", params: { context: { name: "IrisRail.v3", id: 77,
      auxData: { frameId: "child", isDefault: false } } } });
    peer.message({ method: "Runtime.bindingCalled", params: { name: "irisrailRenewWindow", executionContextId: 77 } });
    t.mock.timers.tick(1);
    await next();
    assert.equal(delivered.length, 1, "child frame activity cannot rotate the main window credential");
    missVerification = missDeliveryReply = true;
    t.mock.timers.tick(40000);
    await next();
    t.mock.timers.tick(5000);
    await next();
    assert.equal(delivered.length, 1);
    assert.ok(keys.valid(delivered[0]));
    t.mock.timers.tick(1500);
    await next();
    assert.equal(delivered.length, 2, "the window accepted the credential before its reply was lost");
    t.mock.timers.tick(5000);
    await next();
    t.mock.timers.tick(1500);
    await next();
    assert.equal(delivered.length, 3, "rotation recovers from two consecutive timeouts");
    assert.ok(delivered[2] === delivered[1], "a missing acknowledgement retries the same credential");
    assert.ok(keys.valid(delivered[0]) && keys.valid(delivered[1]));
    navigate("https://ordinary.example/");
    assert.equal(keys.valid(delivered[0]), false);
    assert.equal(keys.valid(delivered[1]), false);
    t.mock.timers.tick(1);
    await next();
    assert.equal(delivered.length, 3);
    navigate(target.url);
    t.mock.timers.tick(1);
    await next();
    assert.equal(delivered.length, 4, "a valid new document receives a credential");
    assert.ok(keys.valid(delivered[3]) && !keys.valid(delivered[0]));
    peer.message({ method: "Runtime.bindingCalled", params: { name: "irisrailRenewWindow", executionContextId: documentId } });
    t.mock.timers.tick(1);
    await next();
    assert.equal(delivered.length, 5, "the main document can wake the renewal timer");
    frameOverride = { parentId: "auxiliary" };
    peer.message({ method: "Page.domContentEventFired" });
    t.mock.timers.tick(1);
    await next();
    assert.equal(keys.valid(delivered.at(-1)), false);
    assert.equal(delivered.length, 5);
  } finally { await follower.close(); }
  assert.equal(keys.valid(delivered.at(-1)), false);
  assert.equal(scripts.size, 0);
});

test("three bundles contain the identical runtime and valid scoped packaging", async () => {
  const [runtime, edge, user, manifest, bridge, options] = await Promise.all([
    "dist/ui-runtime.js", "dist/edge-mv3/ui-runtime.js", "dist/irisrail.user.js", "dist/edge-mv3/manifest.json",
    "dist/edge-mv3/navigation-bridge.js", "dist/edge-mv3/options.js"
  ].map(path => readFile(join(root, path), "utf8")));
  assert.equal(edge, runtime);
  assert.equal(user.split("// ==/UserScript==\n")[1], runtime);
  for (const script of [runtime, edge, user, bridge, options]) assert.doesNotThrow(() => new vm.Script(script));
  const extension = JSON.parse(manifest);
  assert.equal(extension.manifest_version, 3);
  assert.equal(extension.name, "Iris");
  assert.match(user, /^\/\/ @name\s+Iris$/m);
  assert.match(user, /^\/\/ @namespace\s+io\.github\.dechaosong\.irisrail$/m);
  assert.equal(extension.version, pluginVersion);
  assert.equal((await import("../src/version.mjs")).version, extension.version);
  assert.ok(runtime.includes(`const version = "${pluginVersion}"`));
  assert.equal(/^\/\/ @version\s+(\S+)/m.exec(user)?.[1], pluginVersion);
  for (const script of [runtime, bridge]) {
    assert.match(script, /src\/adapters\/right-panel\.mjs/);
    assert.match(script, /irisrail:open-right-thread-result:v1/);
  }
  assert.deepEqual(extension.content_scripts.map(item => item.world), ["MAIN", "ISOLATED"]);
  assert.ok(extension.content_scripts.every(item => !item.all_frames && !item.matches.includes("<all_urls>")));
  for (const item of extension.content_scripts) for (const file of item.js) assert.ok((await stat(join(root, "dist/edge-mv3", file))).isFile());
  assert.ok((await stat(join(root, "dist/edge-mv3", extension.options_page))).isFile());
  await assert.rejects(stat(join(root, "dist/irisrail.json")), { code: "ENOENT" });
  assert.doesNotMatch(bridge, /WebSocket|Authorization|fetch\(|eval\(/);
  assert.doesNotMatch(runtime, /WebSocket\.prototype|document\.cookie|\.desktopBridge|__IRISRAIL_\w+__|\/oauth\/token/);
});

test("CLI version, commands and daemon plist use only the fixture directory", async t => {
  const dir = await temporary(t);
  const invoke = (...args) => run(process.execPath, [cli, ...args]);
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.equal((await invoke("--version")).stdout.trim(), version);
  const help = (await invoke("--help")).stdout;
  assert.equal((await invoke("-h")).stdout, help);
  for (const name of ["enable", "disable", "status", "daemon", "render-plist", "launch", "attach", "quota-server", "--version"]) assert.ok(help.includes(name), name);
  const file = join(dir, "Agent.plist");
  const plist = (await invoke("daemon", "render-plist")).stdout;
  assert.match(plist, /<string>daemon<\/string>/);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
  assert.doesNotMatch(plist, /ELECTRON_RUN_AS_NODE|\{\{|killall|launchctl/);
  await invoke("daemon", "render-plist", "--output", file);
  assert.equal(await readFile(file, "utf8"), plist);
  await assert.rejects(invoke("daemon", "render-plist", "--output", file), /EEXIST/);
  await assert.rejects(invoke("daemon", "--port", "65536"), /无效端口/);
  await assert.rejects(invoke("quota-server", "--port", "-1"));
  await assert.rejects(invoke("not-a-command"));
});
