import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import vm from "node:vm";
import { appUrl, mainTarget, portRecord, localSocket } from "../src/desktop/window-policy.mjs";
import { discovery, inspectWindow } from "../src/desktop/cdp.mjs";
import { temporary } from "./fixtures.mjs";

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

test("three bundles contain the identical runtime and valid scoped packaging", async () => {
  const [runtime, edge, user, manifest, theme, bridge, options] = await Promise.all([
    "dist/ui-runtime.js", "dist/edge-mv3/ui-runtime.js", "dist/irisrail.user.js", "dist/edge-mv3/manifest.json",
    "dist/irisrail.json", "dist/edge-mv3/navigation-bridge.js", "dist/edge-mv3/options.js"
  ].map(path => readFile(join(root, path), "utf8")));
  assert.equal(edge, runtime);
  assert.equal(user.split("// ==/UserScript==\n")[1], runtime);
  for (const script of [runtime, edge, user, bridge, options]) assert.doesNotThrow(() => new vm.Script(script));
  const extension = JSON.parse(manifest);
  assert.equal(extension.manifest_version, 3);
  assert.equal(extension.version, "0.1.0");
  assert.deepEqual(extension.content_scripts.map(item => item.world), ["MAIN", "ISOLATED"]);
  assert.ok(extension.content_scripts.every(item => !item.all_frames && !item.matches.includes("<all_urls>")));
  for (const item of extension.content_scripts) for (const file of item.js) assert.ok((await stat(join(root, "dist/edge-mv3", file))).isFile());
  assert.ok((await stat(join(root, "dist/edge-mv3", extension.options_page))).isFile());
  const palette = JSON.parse(theme);
  assert.equal(palette.name, "IrisRail");
  assert.ok(palette.css.length > 0 && palette.css.length < 100000);
  assert.doesNotMatch(bridge, /WebSocket|Authorization|fetch\(|eval\(/);
  assert.doesNotMatch(runtime, /WebSocket\.prototype|document\.cookie|\.desktopBridge|__IRISRAIL_CSS__/);
});

test("CLI guide, atomic theme install/remove and opt-in plist destination use only the fixture directory", async t => {
  const dir = await temporary(t);
  const invoke = (...args) => run(process.execPath, [cli, ...args]);
  assert.match((await invoke("pair-guide")).stdout, /t3 pair --scope orchestration:read --scope orchestration:operate --label "IrisRail"/);
  assert.match((await invoke("theme", "print", "--dir", dir)).stdout, /t3 theme set irisrail/);
  await invoke("theme", "install", "--dir", dir);
  await assert.rejects(invoke("theme", "install", "--dir", dir), /目标已存在/);
  assert.equal(JSON.parse(await readFile(join(dir, "irisrail.json"))).name, "IrisRail");
  await invoke("theme", "uninstall", "--dir", dir);
  await assert.rejects(stat(join(dir, "irisrail.json")), { code: "ENOENT" });
  const file = join(dir, "Agent.plist");
  const plist = (await invoke("daemon", "render-plist")).stdout;
  assert.match(plist, /<string>attach<\/string>/);
  assert.doesNotMatch(plist, /\{\{|killall|launchctl/);
  await invoke("daemon", "render-plist", "--output", file);
  assert.equal(await readFile(file, "utf8"), plist);
  await assert.rejects(invoke("not-a-command"));
});
