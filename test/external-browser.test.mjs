import assert from "node:assert/strict";
import test from "node:test";
import { bindLocalHtmlClient } from "../src/adapters/local-html-client.mjs";
import { externalBrowserMenus, htmlAssetUrl } from "../src/adapters/external-browser.mjs";
import { settingsStore } from "../src/runtime/settings.js";
import { withChat } from "./browser-fixture.mjs";

const ref = { environmentId: "demo", threadId: "side-chat" };
const menuItems = ids => ids.split(" ").map(id => ({ id, label: id }));
const tabs = menuItems("duplicate toggle-mute close close-others close-to-right close-all");
const files = menuItems("copy-path close close-others close-to-right close-all");
const chipItems = menuItems("open open-in-browser reveal download copy-relative copy-full");
function target(selector, props) {
  const root = { stateNode: {} };
  root.stateNode.current = root;
  let fiber = root;
  for (const memoizedProps of props) fiber = fiber.child = { return: fiber, memoizedProps };
  return { __reactFiber$fixture: fiber, closest: match => match.split(", ").includes(selector) ? { __reactFiber$fixture: fiber } : null };
}
const tab = (surface, previewUrl) => target("[data-right-panel-tab-list] [data-active-tab]", [
  { surfaces: [surface], children: { props: { threadRef: ref, files: { workspaceRoot: "/project" } } } },
  { surface, previewUrl, environmentId: ref.environmentId, active: false }, {}
]);
const chip = (path, resolveDragPath) => target(".chat-markdown-file-link", [
  { cwd: "/project" }, { threadRef: ref, iconPath: path, resolveDragPath }, {}
]);
function fixture() {
  const settings = { externalBrowserLabel: "Open in external browser" }, opened = [], assets = [], errors = [];
  let capture;
  const page = { document: { querySelector: () => ({ dataset: settings }), addEventListener: (_, listener) => { capture = listener; },
    dispatchEvent: event => errors.push(event.type) }, desktopBridge: { openExternal: async url => { opened.push(url); return true; } }, Event, setTimeout };
  const lifetime = new AbortController();
  const extend = externalBrowserMenus(page, lifetime.signal, "https://host/assets/toast-test.js", async t => {
    assets.push({ ...t, path: t.resolvePath ? await t.resolvePath() : t.path });
    return "https://host/api/assets/demo/guide.html";
  });
  return { settings, opened, assets, errors, page, lifetime, extend, show(node, items, trusted = true) {
    capture({ isTrusted: trusted, target: node }); return extend(items);
  } };
}

test("HTML chip and background file tab use their own file and thread, only on selection", async () => {
  const f = fixture();
  const chipMenu = f.show(chip("guide.HTML", async () => "/project/guide.HTML"), chipItems);
  assert.deepEqual(chipMenu.items.filter(i => i.id !== chipMenu.id), chipItems);
  assert.equal(f.assets.length, 0);
  await chipMenu.open();
  const fileMenu = f.show(tab({ kind: "file", relativePath: "sub/second.htm" }, null), files);
  assert.deepEqual(fileMenu.items.filter(i => i.id !== fileMenu.id), files);
  await fileMenu.open();
  assert.deepEqual(f.assets.map(a => [a.ref, a.cwd, a.path]), [[ref, "/project", "/project/guide.HTML"], [ref, "/project", "sub/second.htm"]]);
  assert.equal(f.opened.length, 2);
  assert.equal(f.show(chip("readme.md", async () => "README.md"), chipItems), null);
  assert.equal(f.show(tab({ kind: "terminal" }, "https://example.org"), files), null);
});

test("browser tab uses its own current HTTP(S) URL and preserves native actions and disabled state", async () => {
  const f = fixture();
  const items = tabs.map((item, i) => i === 1 ? { ...item, disabled: true } : item);
  const url = "https://example.org/inactive?q=1#two";
  const menu = f.show(tab({ kind: "preview" }, url), items);
  assert.deepEqual(menu.items.filter(i => i.id !== menu.id), items);
  await menu.open(); assert.deepEqual(f.opened, [url]); assert.equal(f.assets.length, 0);
  for (const invalid of [null, "about:blank", "file:///tmp/test.html", "javascript:void(0)", "data:text/html,abc", "mailto:me@example.org", "t3code://app/", "/relative"]) {
    assert.equal(f.show(tab({ kind: "preview" }, invalid), items), null);
  }
  const node = tab({ kind: "preview" }, url);
  assert.equal(f.show(node, files), null);
  assert.equal(f.show(node, items, false), null);
  assert.equal(f.show(node, [...items, { id: "open-external", label: "Open in system browser", disabled: true }]), null);
  const pending = f.show(node, items); f.settings.externalBrowserLabel = "";
  await pending.open(); assert.equal(f.show(node, items), null); assert.equal(f.opened.length, 1);
  f.settings.externalBrowserLabel = "On";
  f.page.desktopBridge.openExternal = async () => false;
  await f.show(node, items).open(); assert.deepEqual(f.errors, ["irisrail:external-browser-failed:v1"]);
  const disposed = f.show(node, items); f.lifetime.abort(); await disposed.open(); assert.equal(f.errors.length, 1);
});

test("T3 creates the signed URL for the selected environment and file; invalid replies fail closed", async () => {
  const calls = [], base = "http://127.0.0.1:3773", registry = {};
  let reply = { _tag: "Success", value: { relativeUrl: "/api/assets/signed/guide%20page.html" } };
  const modules = {
    "session-D7Do7xzi.js": { s: id => id === ref.environmentId && { httpBaseUrl: base } },
    "mediaReference-DyPqma_R.js": { t: (path, cwd) => ({ relativePath: path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : undefined }) },
    "themePalette-DTJWzGRC.js": { Y: { createUrl: input => input } },
    "utils-BRWZdN09.js": { Lu: registry, Ff: async (r, input) => { assert.equal(r, registry); calls.push(input); return reply; } }
  };
  const run = path => htmlAssetUrl({ ref, cwd: "/project", path }, `${base}/assets/toast-CuwWVZD5.js`, url => modules[new URL(url).pathname.split("/").at(-1)]);
  for (const path of ["sub/guide.htm", "/project/guide page.html", "/tmp/report.html"]) assert.equal(await run(path), `${base}/api/assets/signed/guide%20page.html`);
  assert.deepEqual(calls.map(c => [c.environmentId, c.input.resource._tag, c.input.resource.threadId, c.input.resource.path]), [
    ["demo", "workspace-file", "side-chat", "sub/guide.htm"], ["demo", "workspace-file", "side-chat", "/project/guide page.html"],
    ["demo", "media-file", "side-chat", "/tmp/report.html"]
  ]);
  for (const path of ["data:example.html", "javascript:report.html", "report.html.sh"]) await assert.rejects(run(path));
  for (const relativeUrl of ["https://other.test/guide.html", `${base}/api/assets/signed/guide.html`, "file:///tmp/guide.html", "/api/assets/../../admin", undefined]) {
    reply.value.relativeUrl = relativeUrl; await assert.rejects(run("guide.html"));
  }
  reply = { _tag: "Failure" }; await assert.rejects(run("guide.html"));
});

test("0.1.15 signs against the selected environment and accepts only its asset URLs", async () => {
  const host = "https://app.example", environment = "https://workspace.example:8443";
  const relative = "/api/assets/signed/guide.html", registry = {};
  let grant = environment + relative;
  const runtime = {
    Li: id => id === ref.environmentId && { httpBaseUrl: environment },
    AC: registry,
    Xr: { createUrl: input => ({ input }) },
    sT: (received, atom) => {
      assert.equal(received, registry);
      assert.deepEqual(atom.input, { environmentId: ref.environmentId,
        input: { resource: { _tag: "workspace-file", threadId: ref.threadId, path: "/project/guide.html" } } });
      return { _tag: "Success", value: { relativeUrl: grant } };
    }
  };
  const files = { "diffRendering-DymrpUg7.js": runtime,
    "collapsible-DDFZ63O2.js": { b_: (path, cwd) => ({ relativePath: path.slice(cwd.length + 1) }) } };
  const run = (thread = ref) => htmlAssetUrl({ ref: thread, cwd: "/project", path: "/project/guide.html" },
    `${host}/assets/diffRendering-DymrpUg7.js`, url => files[new URL(url).pathname.split("/").at(-1)]);
  assert.equal(await run(), environment + relative);
  grant = relative;
  assert.equal(await run(), environment + relative);
  await assert.rejects(run({ ...ref, environmentId: "missing" }), /Environment is unavailable/);
  for (grant of [host + relative, environment + "/account", "/api/assets/../../account", "https://user@workspace.example:8443" + relative, null]) {
    await assert.rejects(run(), /Invalid asset URL/);
  }
  grant = environment + relative;
  const runtime16 = {
    Ii: id => id === ref.environmentId && { httpBaseUrl: environment },
    bw: registry,
    Yr: { createUrl: input => ({ input }) },
    vE: (received, atom) => {
      assert.equal(received, registry);
      assert.deepEqual(atom.input, { environmentId: ref.environmentId,
        input: { resource: { _tag: "workspace-file", threadId: ref.threadId, path: "/project/guide.html" } } });
      return { _tag: "Success", value: { relativeUrl: grant } };
    }
  };
  const files16 = { "diffRendering-C4CKImKg.js": runtime16,
    "collapsible-W_gtMjcM.js": { $_: (path, cwd) => ({ relativePath: path.slice(cwd.length + 1) }) } };
  assert.equal(await htmlAssetUrl({ ref, cwd: "/project", path: "/project/guide.html" },
    `${host}/assets/diffRendering-C4CKImKg.js`, url => files16[new URL(url).pathname.split("/").at(-1)]), environment + relative);
});

test("setting defaults on for existing preferences and persists independently across presets", () => {
  let saved = JSON.stringify({ preset: "专注极简" });
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  const store = settingsStore(storage);
  assert.equal(store.get().externalBrowser, true);
  store.set({ externalBrowser: false }); store.preset("完整增强");
  assert.equal(settingsStore(storage).get().externalBrowser, false);
});

test("right-clicking nested text in a labeled HTML link offers external open after integrated open", { timeout: 30000 }, t => withChat(t, async page => {
  await page.evaluate(async items => {
    const menu = (await import("/assets/toast-fixture.js")).S().contextMenu;
    const md = document.body.appendChild(document.createElement("div"));
    md.className = "chat-markdown";
    md.style = "position:fixed;top:16px;left:400px;z-index:99999;background:white";
    md.innerHTML = '<a class="select-text" href="/project/guide.html" data-markdown-copy="[Read guide](/project/guide.html)"><strong>Read guide</strong></a>';
    const link = md.querySelector("a");
    const root = { stateNode: {} };
    root.stateNode.current = root;
    const file = { threadRef: { environmentId: "a", threadId: "thread:1" },
      iconPath: link.pathname, resolveDragPath: async () => link.pathname };
    link.__reactFiber$fixture = root.child = { return: root, memoizedProps: file };
    window.desktopBridge = { openExternal: async () => true, showContextMenu: async choices => {
      window.fileChoices = choices.map(item => item.id);
      return null;
    } };
    link.oncontextmenu = event => { event.preventDefault(); void menu.show(items); };
  }, chipItems);
  await page.contextmenu(".chat-markdown a strong");
  assert.deepEqual(await page.evaluate(() => window.fileChoices),
    ["open", "open-in-browser", "irisrail-open-external", "reveal", "download", "copy-relative", "copy-full"]);
}, { paired: true, hostMode: "desktop" }));

test("message links retain T3's own menu, handler and cancellation with the plugin enabled or disabled", { timeout: 30000 }, t => withChat(t, async page => {
  await page.evaluate(async () => {
    const menu = (await import("/assets/toast-fixture.js")).S().contextMenu;
    window.opens = []; window.calls = [];
    window.desktopBridge = { openExternal: async url => { opens.push(url); return true; },
      showContextMenu: async (...args) => { calls.push(args); return window.selection; } };
    const md = document.body.appendChild(document.createElement("div")); md.className = "chat-markdown";
    md.style = "position:fixed;top:16px;left:400px;z-index:99999;background:white";
    md.innerHTML = '<a id="test-external" href="https://example.org/guide?q=1#section"><span>Guide</span></a>';
    md.oncontextmenu = async e => { e.preventDefault(); window.result = await menu.show([
      { id: "open-in-preview", label: "Integrated" }, { id: "open-external", label: "System" }, { id: "copy-link", label: "Copy" }
    ], { x: e.clientX, y: e.clientY }, "mouse");
      if (window.result === "open-external") await window.desktopBridge.openExternal(e.target.closest("a").href);
    };
    window.selection = "open-external";
  });
  await page.contextmenu("#test-external span");
  await page.waitFor("system open", () => opens.length === 1);
  const [items, position, source] = await page.evaluate(() => calls[0]);
  assert.deepEqual(items.map(i => i.id), ["open-in-preview", "open-external", "copy-link"]);
  assert.equal(items[1].label, "System"); assert.equal(source, "mouse"); assert.ok(position.x > 0);
  assert.deepEqual(await page.evaluate(() => [opens, result]), [["https://example.org/guide?q=1#section"], "open-external"]);
  await page.evaluate(() => { window.selection = "copy-link"; }); await page.contextmenu("#test-external");
  await page.waitFor("native copy action", () => result === "copy-link");
  await page.evaluate(() => { window.selection = null; }); await page.contextmenu("#test-external");
  await page.waitFor("dismissal", () => result === null); assert.equal(await page.evaluate(() => opens.length), 1);
  await page.click("#go-settings");
  await page.waitFor("desktop setting", () => ui("settings", '[data-setting="externalBrowser"]')?.getBoundingClientRect().width > 0);
  await page.click('[data-setting="externalBrowser"]', "settings");
  await page.contextmenu("#test-external");
  assert.equal(await page.evaluate(() => calls.at(-1)[0][1].label), "System");
}, { paired: true, hostMode: "desktop", preferences: { lang: "zh" } }));

test("the isolated local HTML bridge accepts one request from the clicked element while paired and enabled", async () => {
  const listeners = {}, calls = [], replies = [];
  const page = { CustomEvent, document: {
    addEventListener: (type, fn) => { listeners[type] = fn; }, dispatchEvent: event => replies.push(JSON.parse(event.detail))
  } };
  let enabled = true;
  bindLocalHtmlClient(page, { connection: id => id === ref.environmentId,
    request: async (route, body) => { calls.push([route, body]); return { handled: true }; } },
  () => enabled, new AbortController().signal);
  const node = { closest: () => node }, url = "http://127.0.0.1:1234/api/assets/test/guide.html";
  const click = (trusted = true) => listeners.contextmenu({ isTrusted: trusted, target: node });
  function request(element, environmentId = ref.environmentId, targetUrl = url) {
    let claimed = false;
    listeners["irisrail:local-html:v1"]({ target: element, detail: JSON.stringify({ id: "choice", environmentId, url: targetUrl }),
      preventDefault: () => { claimed = true; } });
    return claimed;
  }
  click(false); assert.equal(request(node), false);
  click(); assert.equal(request({}), false); assert.equal(request(node, "remote"), false);
  click(); assert.equal(request(node, ref.environmentId, "file:///tmp/guide.html"), false);
  click(); enabled = false; assert.equal(request(node), false);
  enabled = true; click(); assert.equal(request(node), true); assert.equal(request(node), false);
  await Promise.resolve();
  assert.deepEqual(calls, [["open-local-html", { url, environmentId: ref.environmentId }]]);
  assert.deepEqual(replies, [{ id: "choice", status: "opened" }]);
});
