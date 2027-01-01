import assert from "node:assert/strict";
import test from "node:test";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { temporary } from "./fixtures.mjs";
import { withChat, selectLanguage } from "./browser-fixture.mjs";
import { servePage } from "./edge.mjs";
import { releaseApi } from "../src/adapters/plugin-releases.mjs";

test("one usage reminder opens the update section with keyboard focus; skipping, manual updates and retries are scoped there", { timeout: 30000 }, t => withChat(t, async page => {
  await page.evaluate(api => {
    const request = window.fetch;
    window.releaseCalls = 0;
    window.fetch = (url, options) => {
      if (url !== api) return request(url, options);
      window.releaseCalls++;
      if (window.releaseUnavailable) return Promise.resolve(new Response(null, { status: 503 }));
      return Promise.resolve(Response.json({ tag_name: "v25.10.0", draft: false, prerelease: false, body: "Fixture release notes" }));
    };
  }, releaseApi);
  await page.click(".ir-hud", "hud");
  assert.ok(await page.evaluate(() => !ui("hud", ".ir-update-chip")));
  await page.click('[aria-label="打开设置"]', "hud");
  await selectLanguage(page, "modal", "en");
  await page.click('[role="tab"][aria-label="Privacy & maintenance"]', "modal");
  await page.click(".ir-update-check button", "modal");
  await page.waitFor("release found", () => ui("modal", ".ir-update-title").textContent.includes("v25.10.0"));
  await page.click(".ir-update-apply", "modal");
  assert.ok(await page.evaluate(() => !ui("modal", ".ir-update-guide").hidden && ui("modal", ".ir-update-guide").textContent.includes("userscript manager")));
  await page.click(".ir-update-links button", "modal");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-update-notes p").textContent), "Fixture release notes");
  // Wait for the renderer to register the listener before dispatching keyboard input.
  await page.evaluate(() => {
    window.fixtureUpdateClosed = new Promise(resolve => {
      ui("modal", "dialog").addEventListener("close", () => resolve(true), { once: true });
    });
  });
  await page.press("Escape");
  assert.equal(await page.evaluate(() => window.fixtureUpdateClosed), true);
  assert.ok(await page.evaluate(() => ui("hud", ".ir-hud").matches(":focus") && !ui("hud", ".ir-detail").matches(":popover-open")));
  await page.press("Enter");
  await page.waitFor("usage reminder visible", () => ui("hud", ".ir-update-chip")?.checkVisibility());
  await page.evaluate(() => ui("hud", ".ir-update-chip").focus()); await page.press("Enter");
  assert.ok(await page.evaluate(() => ui("modal", ".ir-updates h3").matches(":focus")));
  assert.equal(await page.evaluate(() => ui("modal", '[role=tab][aria-selected=true]').textContent), "Privacy & maintenance");
  await page.click(".ir-update-links button:last-child", "modal");
  await page.waitFor("skipped", () => ui("modal", ".ir-update-title").textContent.includes("Skipped"));
  await page.press("Escape");
  await page.waitFor("closed settings returns focus to the HUD", () => ui("hud", ".ir-hud").matches(":focus") && !ui("hud", ".ir-detail").matches(":popover-open"));
  await page.press("Enter");
  assert.ok(await page.evaluate(() => !ui("hud", ".ir-update-chip")));
  await page.click('[aria-label="Open settings"]', "hud");
  await page.click(".ir-update-links button:last-child", "modal");
  await page.waitFor("reminder restored and daily control ready", () => ui("modal", ".ir-update-title").textContent.includes("is available") && !ui("modal", ".ir-updates [role=switch]").disabled);
  await page.click(".ir-updates [role=switch]", "modal");
  await page.waitFor("daily preference persisted", () => JSON.parse(localStorage.getItem("irisrail.pluginUpdates.v1")).daily === true && !ui("modal", ".ir-update-check button").disabled);
  await page.evaluate(() => { window.releaseUnavailable = true; });
  await page.click(".ir-update-check button", "modal");
  await page.waitFor("HTTP failure visible", () => ui("modal", ".ir-update-summary").textContent.includes("HTTP 503"));
  assert.ok(await page.evaluate(() => ui("modal", ".ir-update-apply").hidden));
  await page.evaluate(() => { window.releaseUnavailable = false; });
  await page.click(".ir-update-check button", "modal");
  await page.waitFor("retry", () => ui("modal", ".ir-update-title").textContent.includes("v25.10.0"));
  assert.equal(await page.evaluate(() => window.releaseCalls), 3);
}));

test("an empty stable release check fits inside its settings card in both languages", t => withChat(t, async page => {
  await page.evaluate(api => {
    const original = window.fetch;
    window.fetch = (url, options) => url === api ? Promise.resolve(new Response(null, { status: 404 })) :
      url === api.replace("/latest", "?per_page=1") ? Promise.resolve(Response.json([])) : original(url, options);
  }, releaseApi);
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[role="tab"][aria-label="隐私与维护"]', "modal");
  await page.click(".ir-update-check button", "modal");
  await page.waitFor("no stable release", () => ui("modal", ".ir-update-title").textContent === "尚无正式发布版本");
  for (const language of ["zh", "en"]) {
    await selectLanguage(page, "modal", language);
    for (const width of [640, 320]) {
      await page.resize(width);
      assert.ok(await page.evaluate(() => {
        const section = ui("modal", ".ir-updates"), box = section.querySelector(".ir-setting-section").getBoundingClientRect();
        const row = section.querySelector(".ir-update-check"), time = row.querySelector("small"), check = row.querySelector("button");
        const inside = element => {
          const r = element.getBoundingClientRect();
          return r.width > 0 && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom;
        };
        const a = time.getBoundingClientRect(), b = check.getBoundingClientRect();
        const status = getComputedStyle(section.querySelector(".ir-update-title")), label = getComputedStyle(section.querySelector(".ir-setting-row .ir-setting-label"));
        return time.textContent.length > 0 && inside(time) && inside(check) && (a.right <= b.left || a.bottom <= b.top) &&
          status.fontSize === label.fontSize && status.fontWeight === label.fontWeight;
      }), `${language} at ${width}px`);
    }
  }
}));

test("an unpacked Edge extension checks through its worker and shows its manual reload steps", { timeout: 30000 }, async t => {
  const requested = Promise.withResolvers();
  const stored = Promise.withResolvers();
  const localOrigin = await servePage(t, (request, response) => {
    if (request.url === "/stored") {
      stored.resolve();
      return response.writeHead(204).end();
    }
    if (request.url !== "/latest") return response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      tag_name: "v25.10.0", draft: false, prerelease: false, body: "Fixture notes"
    }));
    requested.resolve();
  });
  const extension = join(await temporary(t), "extension");
  await cp(new URL("../dist/edge-mv3", import.meta.url), extension, { recursive: true });
  const path = join(extension, "update-worker.js"), worker = await readFile(path, "utf8");
  await writeFile(path, `const fixtureFetch = globalThis.fetch.bind(globalThis);
  chrome.storage.local.onChanged.addListener(changes => {
    if (changes["irisrail.pluginUpdates.v1"]) void fixtureFetch(${JSON.stringify(`${localOrigin}/stored`)});
  });
  globalThis.fetch = (url, options) => {
    if (url !== ${JSON.stringify(releaseApi)}) throw new Error("Unexpected fixture request");
    return fixtureFetch(${JSON.stringify(`${localOrigin}/latest`)}, options);
  };\n` + worker);
  await withChat(t, async page => {
    await page.evaluate(() => ui("hud", ".ir-hud").focus()); await page.press("Enter");
    await page.waitFor("usage details open", () => ui("hud", ".ir-detail").matches(":popover-open"));
    // The HTTP fixture can finish before the worker has saved the release.
    await Promise.all([requested.promise, stored.promise]);
    await page.waitFor("extension release available", () => ui("hud", ".ir-update-chip")?.checkVisibility());
    await page.click(".ir-update-chip", "hud");
    await page.click(".ir-update-apply", "modal");
    await page.waitFor("Edge-specific steps", () => !ui("modal", ".ir-update-guide").hidden && ui("modal", ".ir-update-guide").textContent.includes("edge://extensions"));
    await page.evaluate(() => ui("modal", ".ir-update-links button:last-child").focus()); await page.press("Enter");
    await page.waitFor("skip delivered through storage", () => ui("modal", ".ir-update-title").textContent.includes("已跳过"));
    await page.press("Escape");
    await page.click("button.ir-hud", "hud");
    assert.ok(await page.evaluate(() => !ui("hud", ".ir-update-chip")));
  }, { mv3: extension });
});
