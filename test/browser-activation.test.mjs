import test from "node:test";
import assert from "node:assert/strict";
import { openSettingsForLoadedChat, selectLanguage, withChat } from "./browser-fixture.mjs";

test("the desktop startup switch uses the daemon preference and keeps recovery instructions visible", t => withChat(t, async page => {
  await page.evaluate(() => {
    const { status, request } = fixtureDesktop;
    window.autoActivate = false;
    window.writes = [];
    fixtureDesktop.status = () => ({ ...status(), enabled: true, autoActivate });
    fixtureDesktop.request = async (path, body, signal) => {
      if (path !== "activation") return request(path, body, signal);
      if ("autoActivate" in body) {
        writes.push(body);
        if (window.rejectSave) throw Error("fixture");
        window.autoActivate = body.autoActivate;
      }
      return fixtureDesktop.status();
    };
  });
  await openSettingsForLoadedChat(page);
  await page.click('[aria-label="本机连接"]', "modal");
  const selector = ".ir-activation [role=switch]";
  const checked = () => page.evaluate(() => ui("modal", ".ir-activation [role=switch]").getAttribute("aria-checked"));
  await page.evaluate(() => ui("modal", ".ir-activation").scrollIntoView({ block: "center" }));
  assert.ok(await page.evaluate(() => ui("modal", '.ir-activation [aria-label="停用 Iris"]')?.checkVisibility()));
  assert.equal(await checked(), "false");
  assert.match(await page.evaluate(() => ui("modal", ".ir-recovery").innerText), /⌘ 空格.*Iris.*重新打开 T3/);
  await page.click(selector, "modal");
  assert.equal(await checked(), "true");
  assert.deepEqual(await page.evaluate(() => writes.map(v => [v.autoActivate, "enabled" in v])), [[true, false]]);
  await page.evaluate(() => { window.rejectSave = true; });
  await page.click(selector, "modal");
  assert.equal(await checked(), "true");
  assert.match(await page.evaluate(() => ui("modal", ".ir-activation .ir-feedback").innerText), /重试/);
  await page.evaluate(() => { window.rejectSave = false; });
  await page.click(selector, "modal");
  assert.equal(await checked(), "false");
  await selectLanguage(page, "modal", "en");
  await page.waitFor("English recovery instructions", () => ui("modal", ".ir-recovery").innerText.includes("Reopen T3"));
  assert.match(await page.evaluate(() => ui("modal", ".ir-activation [role=switch]").getAttribute("aria-label")), /Activate Iris automatically/);
}, { paired: true }));
