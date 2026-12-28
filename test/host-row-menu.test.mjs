import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeRowShortcut } from "../src/adapters/native-menu.mjs";
import { servePage, withEdge } from "./edge.mjs";

const releases = [
  ["0.1.13", "toast-CuwWVZD5.js", "S"],
  ["0.1.14", "presentation-q1oCasyZ.js", "L"],
  ["0.1.15", "diffRendering-DymrpUg7.js", "BC"],
  ["0.1.16", "diffRendering-C4CKImKg.js", "Cw"],
  ["0.1.17", "ownerWindow-C16ireSR.js", "wD"],
  ["0.1.18", "ownerWindow-yERPV0Qm.js", "Pj"]
];

test("a t3code window skips DOM menu replay before a host environment has been published", async () => {
  const document = Object.assign(new EventTarget(), { documentElement: { dataset: {} } });
  const page = { document, location: new URL("t3code://app/"), crypto, CustomEvent };
  const row = new EventTarget();
  row.addEventListener("contextmenu", () => assert.fail("unexpected second menu"));
  assert.equal(await nativeRowShortcut(page, row, "pin", null, () => true), false);
});

for (const [version, asset, getter] of releases) {
  // Point this at the release client/assets to run against the shipped API.
  const assets = process.env[`IRISRAIL_TEST_T3_${version.replaceAll(".", "")}_ASSETS`];
  test(`T3 ${version} ${assets ? "release assets" : "fixture"} presents one shortcut menu for the originating row`, async t => {
    const origin = await servePage(t, async (req, res) => {
      const path = new URL(req.url, "http://localhost").pathname;
      if (path === "/") return res.end('<!doctype html><html lang="en"><ul></ul><input id="outside">');
      try {
        let content;
        if (/^\/src\/(runtime|adapters)\/[\w-]+\.m?js$/.test(path)) content = await readFile(new URL(`..${path}`, import.meta.url));
        // 0.1.13 imports Vite's preload helper from the entry that also boots the
        // entire app. Load its dynamic dependencies without mounting a second UI.
        else if (assets && version === "0.1.13" && path === "/assets/index-BJLHJTeB.js") {
          content = "export const t = load => load(), n = { reloadScheduled: false }, r = () => false;";
        } else if (assets && /^\/assets\/[\w.-]+\.(?:js|css)$/.test(path)) content = await readFile(join(assets, path.slice(8)));
        else if (path === `/assets/${asset}`) content = `const api = {contextMenu:{show:(...args)=>window.desktopBridge.showContextMenu(...args)}}; export const ${getter} = () => api;`;
        if (content) return res.writeHead(200, { "content-type": path.endsWith(".css") ? "text/css" : "text/javascript" }).end(content);
      } catch (error) {
        if (error.code !== "ENOENT") return res.writeHead(500).end(error.message);
      }
      res.writeHead(404).end();
    });
    await withEdge(t, origin + "/", async page => {
      await page.evaluate(async (asset, getter, splitCopy) => {
        const { bindHostRowMenu } = await import("/src/adapters/host-menu.mjs");
        const { nativeRowAction, archiveLabel, nativeRowShortcut } = await import("/src/adapters/native-menu.mjs");
        const { rowTools } = await import("/src/runtime/rows.js");
        const api = (await import("/assets/" + asset))[getter]();
        window.presentations = [];
        // T3 0.1.18 uses an in-page menu on macOS. Exercise the desktop popup API here.
        window.desktopBridge = Object.freeze({ getClientPlatform: () => "win32", showContextMenu(items, position, source) {
          presentations.push({ ids: items.map(i => i.id), source, items });
          return new Promise(resolve => { window.choose = resolve; });
        } });
        const original = api.contextMenu.show;
        window.bound = () => api.contextMenu.show !== original;
        window.lifetime = new AbortController();
        bindHostRowMenu(window, lifetime.signal);
        const list = document.querySelector("ul");
        for (const id of ["parent", "child"]) {
          const row = list.appendChild(document.createElement("li"));
          row.id = id; row.dataset.threadItem = `local:${id}`;
          row.innerHTML = `<div data-sidebar-row role="button" tabindex="0" data-testid="sidebar-row-slim"><span>${id}</span></div>`;
        }
        const link = { id: "copy-thread", label: splitCopy ? "Copy link" : "Thread link" };
        const copy = { id: "copy", label: splitCopy ? "Copy other" : "Copy", children: [{ id: "copy-thread-id", label: "Thread ID" }] };
        if (!splitCopy) copy.children.push(link);
        window.items = [{ id: "rename", label: "Rename" }, { id: "archive", label: "Archive" },
          { id: "pin", label: "Pin" }, ...(splitCopy ? [link, copy] : [copy]),
          { id: "snooze", label: "Snooze", children: [{ id: "snooze:custom", label: "Custom…" }] },
          { id: "delete", label: "Delete", destructive: true }];
        window.results = []; window.contextRequests = 0;
        list.addEventListener("contextmenu", async event => {
          window.contextRequests++; event.preventDefault();
          const row = event.target.closest("li");
          const result = await api.contextMenu.show(items, { x: event.clientX, y: event.clientY }, "mouse");
          results.push([row.id, result]);
        });
        window.archiveChild = () => nativeRowAction(window, document.querySelector("#child [data-sidebar-row]"), archiveLabel, () => true);
        window.actionButton = (row, id) => document.querySelector(`#${row} [data-irisrail-host]`).shadowRoot.querySelector(`[data-action=${id}]`);
        const tools = rowTools(document, (id, row, key, anchor) => nativeRowShortcut(window, row.firstElementChild, id, anchor, () => row.dataset.threadItem === key));
        window.layout = (rowIcons, shortcuts) => tools.render(list.children, { actions: true, rowIcons }, () => ({
          shortcuts, applicable: () => true, labels: {}, disabled: {}, tips: {}
        }));
        layout(["pin", "copy", "snooze"], ["rename", "delete"]);
      }, asset, getter, ["0.1.17", "0.1.18"].includes(version));
      await page.waitFor("released menu binding", () => bound());
      const click = (row, id) => page.evaluate((row, id) => actionButton(row, id).click(), row, id);
      const result = () => page.evaluate(() => results.at(-1));
      const shown = () => page.evaluate(() => presentations.map(menu => menu.ids));
      assert.ok(await page.evaluate(() => archiveChild()));
      assert.deepEqual(await result(), ["child", "archive"]);
      await click("child", "pin");
      assert.deepEqual(await shown(), []);
      assert.deepEqual(await result(), ["child", "pin"]);
      for (const [parent, leaf] of [["copy", "copy-thread-id"], ["snooze", "snooze:custom"]]) {
        const count = (await shown()).length;
        await click("child", parent);
        await page.waitFor("native submenu presentation", count => presentations.length > count, count);
        assert.deepEqual((await shown()).at(-1), [leaf]);
        await page.evaluate(leaf => choose(leaf), leaf);
        assert.deepEqual(await result(), ["child", leaf]);
      }
      await page.evaluate(() => actionButton("parent", "more").focus());
      await page.press("Enter");
      assert.deepEqual(await page.evaluate(() => [presentations.at(-1).ids, presentations.at(-1).source,
        presentations.at(-1).items.find(i => i.id === "delete").destructive]), [["rename", "delete", "irisrail-customize"], "keyboard", true]);
      await page.evaluate(() => choose(null));
      assert.deepEqual(await result(), ["parent", null]);
      assert.deepEqual(await page.evaluate(() => [actionButton("parent", "more").matches(":focus"), actionButton("parent", "more").ariaExpanded]), [true, "false"]);
      await click("parent", "more");
      await page.evaluate(() => choose("rename"));
      assert.deepEqual(await result(), ["parent", "rename"]);
      await click("child", "more");
      await page.evaluate(() => { document.getElementById("child").dataset.threadItem = "local:replacement"; choose("delete"); });
      assert.deepEqual(await result(), ["child", null]);
      await page.contextmenu("#parent span");
      assert.deepEqual((await shown()).at(-1), await page.evaluate(() => items.map(i => i.id)));
      await page.evaluate(() => choose(null));
      assert.equal((await shown()).length, 6);
      await page.evaluate(() => layout(["copy-thread"], ["copy"]));
      await click("child", "copy-thread");
      assert.deepEqual(await result(), ["child", "copy-thread"]);
      assert.equal((await shown()).length, 6);
      await page.evaluate(() => layout(["pin"], ["copy-thread", "copy"]));
      await click("child", "more");
      assert.deepEqual((await shown()).at(-1), ["copy-thread", "copy", "irisrail-customize"]);
      assert.deepEqual(await page.evaluate(() => presentations.at(-1).items[1].children.map(child => child.id)), ["copy-thread-id"]);
      await page.evaluate(() => choose("copy-thread"));
      assert.deepEqual(await result(), ["child", "copy-thread"]);
      await page.evaluate(() => layout(["pin", "copy", "snooze"], ["rename", "delete"]));
      if (assets && version === "0.1.15") {
        await page.evaluate(async () => {
          delete window.desktopBridge;
          const css = document.createElement("link");
          css.rel = "stylesheet"; css.href = "/assets/diffRendering-iPGVJzTB.css";
          const loaded = new Promise((ok, fail) => { css.onload = ok; css.onerror = fail; });
          document.head.append(css); await loaded;
          actionButton("parent", "more").focus();
        });
        await page.press("Enter");
        await page.waitFor("release Web menu", () => document.querySelector('[data-context-menu][role=menu]'));
        assert.equal(await page.evaluate(() => document.activeElement.textContent), "Rename");
        const colors = () => page.evaluate(() => [false, true].map(dark => {
          document.documentElement.classList.toggle("dark", dark);
          const menu = document.querySelector('[data-context-menu].dropdown-glass');
          return getComputedStyle(menu).backgroundColor;
        }));
        const shortcuts = await colors();
        assert.notEqual(shortcuts[0], shortcuts[1]);
        await page.press("Escape");
        assert.ok(await page.evaluate(() => actionButton("parent", "more").matches(":focus") && !document.querySelector("[data-context-menu]")));
        await page.contextmenu("#parent span");
        assert.deepEqual(await colors(), shortcuts);
        await page.press("Escape");
        for (const [id, label, leaf] of [["copy", "Thread ID", "copy-thread-id"], ["snooze", "Custom…", "snooze:custom"]]) {
          await page.evaluate(id => actionButton("parent", id).focus(), id);
          await page.press("Enter");
          assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-context-menu] [role=menuitem]')].map(b => b.textContent)), [label]);
          await page.press("Enter");
          assert.deepEqual(await result(), ["parent", leaf]);
        }
      }
      await page.evaluate(() => layout(["pin"], ["copy", "snooze"]));
      for (const [index, leaf] of ["copy-thread-id", "snooze:custom"].entries()) {
        await click("parent", "more");
        if (assets && version === "0.1.15") {
          if (index) await page.press("ArrowDown");
          await page.press("ArrowRight");
          await page.press("Enter");
        } else await page.evaluate(leaf => choose(leaf), leaf);
        assert.deepEqual(await result(), ["parent", leaf]);
      }
      await page.evaluate(() => { lifetime.abort(); });
      if (assets && version === "0.1.15") {
        const count = await page.evaluate(() => results.length);
        await click("parent", "pin");
        await page.waitFor("Web DOM fallback selected Pin", count => results.length === count + 1, count);
        assert.deepEqual(await result(), ["parent", "pin"]);
      }
      const before = await page.evaluate(() => {
        delete window.desktopBridge;
        document.documentElement.dataset.irisrailHostEnv = "local";
        return [contextRequests, results.length, presentations.length];
      });
      await click("parent", "pin");
      await click("parent", "more");
      await page.evaluate(() => {
        const menu = actionButton("parent", "more").getRootNode().querySelector('[role="menu"]:popover-open');
        menu.querySelector('[data-command="copy"]').click();
      });
      assert.equal(await page.evaluate(() => actionButton("parent", "more").ariaExpanded), "false");
      assert.deepEqual(await page.evaluate(() => [contextRequests, results.length, presentations.length]), before);
    });
  });
}
