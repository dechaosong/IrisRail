import assert from "node:assert/strict";
import test from "node:test";
import { withChat } from "./browser-fixture.mjs";

test("upgrading removes per-task alerts from settings and row actions without reading the task directory", t => withChat(t, async (page, fixture) => {
  fixture.control.schedules = [{ environmentId: "a", taskId: "daily", label: "Daily review", threadId: "thread:1" }];
  await page.click('#live [data-sidebar-row]');
  await page.waitFor("主会话已挂载仪表栏", () => ui("hud", ".ir-hud")?.checkVisibility());
  await page.click('.ir-hud', 'hud');
  await page.click('[aria-label="打开设置"]', 'hud');
  await page.click('[role="tab"][aria-label="会话栏"]', 'modal');
  assert.ok(await page.evaluate(() => ui("modal", '[role="switch"][aria-label="后台待处理与完成提醒"]').checkVisibility()));
  assert.equal(await page.evaluate(() => ui("modal", '[aria-label="自动任务"], [data-pick="mute"]')), null);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")));
  assert.equal(Object.hasOwn(saved, "mutedSchedules"), false);
  assert.deepEqual(saved.menuActions, ["export"]);
  assert.deepEqual(saved.rowIcons, ["archive"]);
  assert.ok(!saved.menuLayout.includes("mute"));

  await page.press('Escape'); await page.press('Escape');
  await page.hover('#live [data-sidebar-row]');
  await page.click('[data-action="more"]', 'row');
  assert.ok(await page.evaluate(() => ui("row", '[data-command="export"]').checkVisibility()));
  assert.equal(await page.evaluate(() => ui("row", '[data-command="mute"], [data-action="mute"]')), null);
  assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").filter(entry =>
    new URL(entry.name).pathname === "/fixture/schedules").length), 0);
}, { paired: true, preferences: { menuActions: ["mute", "export"], rowIcons: ["mute", "archive"], menuLayout: ["mute", "export", "archive"],
  mutedSchedules: [{ environmentId: "a", taskId: "daily" }] } }));
