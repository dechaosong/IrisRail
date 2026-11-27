import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { servePage, withEdge } from "./edge.mjs";

function mockExtension(manifest) {
  const state = { allow: false, requested: [], removed: [], scripts: [], batches: 0, unregistered: [] };
  window.extensionState = state;
  window.fixtureChrome = {
    runtime: { getManifest: () => manifest },
    permissions: {
      request: async ({ origins }) => { state.requested.push(...origins); return state.allow; },
      remove: async ({ origins }) => { state.removed.push(...origins); return true; }
    },
    scripting: {
      getRegisteredContentScripts: async () => structuredClone(state.scripts),
      registerContentScripts: async scripts => { state.batches++; state.scripts.push(...scripts); },
      unregisterContentScripts: async ({ ids }) => {
        state.unregistered.push(...ids); state.scripts = state.scripts.filter(script => !ids.includes(script.id));
      }
    }
  };
}

test("built Edge options validate sites and register or remove both scripts with the selected host permission", { timeout: 30000 }, async t => {
  const [html, script, manifest] = await Promise.all(["options.html", "options.js", "manifest.json"].map(file =>
    readFile(new URL(`../dist/edge-mv3/${file}`, import.meta.url), "utf8")));
  const origin = await servePage(t, (request, response) => {
    if (request.url === "/options.html") return response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(html.replace('<script src="options.js"', `<script>(${mockExtension})(${manifest})</script><script src="options.js"`));
    if (request.url === "/options.js") return response.writeHead(200, { "content-type": "text/javascript" })
      .end(`const chrome = window.fixtureChrome;\n${script}`);
    response.writeHead(404).end();
  });
  await withEdge(t, origin + "/options.html", async page => {
    assert.match(await page.evaluate(() => document.body.innerText), /Settings → Appearance/);
    async function submit(url, message) {
      await page.evaluate(url => {
        document.querySelector("#origin").value = url;
        document.querySelector("#status").textContent = "";
        document.querySelector("#site-form").requestSubmit();
      }, url);
      await page.waitFor(message, message => document.querySelector("#status").textContent.includes(message), message);
    }
    for (const url of ["file:///fixture", "https://example.test/path", "https://user@example.test/", "https://example.test/?id=1", "https://example.test/#site"]) {
      await submit(url, "仅含协议");
    }
    for (const url of ["https://app.t3.codes", "http://localhost:1234", "http://127.0.0.1:2345"]) await submit(url, "已内置");
    assert.deepEqual(await page.evaluate(() => extensionState.requested), []);
    const url = "https://self.example:1234", pattern = "https://self.example/*";
    await submit(url, "尚未授权");
    assert.deepEqual(await page.evaluate(() => extensionState.scripts), []);
    await page.evaluate(() => { extensionState.allow = true; });
    await submit(url, "已添加");
    await submit("https://self.example:2345", "已添加");
    const state = await page.evaluate(() => extensionState);
    assert.equal(state.batches, 1);
    assert.deepEqual(state.requested, [pattern, pattern, pattern]);
    assert.deepEqual(state.scripts.map(({ world, js, matches, allFrames, runAt, persistAcrossSessions }) =>
      [world, js, matches, allFrames, runAt, persistAcrossSessions]), [
      ["MAIN", ["navigation-bridge.js"], [pattern], false, "document_idle", true],
      ["ISOLATED", ["ui-runtime.js"], [pattern], false, "document_idle", true]
    ]);
    assert.equal(await page.evaluate(() => document.querySelectorAll("#sites li").length), 1);
    await page.click("#sites button");
    await page.waitFor("移除自托管站点", () => document.querySelector("#status").textContent.includes("已移除") && !document.querySelector("#sites li"));
    const after = await page.evaluate(() => extensionState);
    assert.deepEqual(after.removed, [pattern]);
    assert.deepEqual(after.unregistered.sort(), state.scripts.map(item => item.id).sort());
    assert.deepEqual(after.scripts, []);
  });
});
