import assert from "node:assert/strict";
import test from "node:test";
import { withChat } from "./browser-fixture.mjs";

test("Edge selects a never-run schedule, scopes muting to its environment and restores it from the row menu", { timeout: 30000 }, t => withChat(t, async (page, fixture) => {
  fixture.control.schedules = [
    { environmentId: "a", taskId: "daily", label: "Daily review", threadId: "thread:1" },
    { environmentId: "a", taskId: "weekly", label: "Weekly report", threadId: null }
  ];
  const muted = () => JSON.parse(localStorage.getItem("irisrail.settings.v1")).mutedSchedules;
  await page.click('#live [data-sidebar-row]');
  await page.waitFor("主会话已挂载仪表栏", () => ui("hud", ".ir-hud")?.checkVisibility());
  await page.click('.ir-hud', "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  await page.waitFor("从未运行的任务出现在目录中", () => ui("modal", '[aria-label="自动任务"]').options.length === 2);
  await page.evaluate(() => {
    const list = ui("modal", '[aria-label="自动任务"]');
    list.selectedIndex = 1; list.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.click(".ir-schedule-controls input", "modal");
  assert.deepEqual(await page.evaluate(muted), [{ environmentId: "a", taskId: "weekly" }]);
  await page.press("Escape"); await page.press("Escape");
  await page.hover("#live [data-sidebar-row]");
  await page.click('[data-action="more"]', "row");
  assert.equal(await page.evaluate(() => ui("row", '[data-command="mute"]').textContent), "静音完成提醒");
  await page.click('[data-command="mute"]', "row");
  assert.deepEqual(await page.evaluate(muted), [{ environmentId: "a", taskId: "weekly" }, { environmentId: "a", taskId: "daily" }]);
  await page.click('[data-action="more"]', "row");
  assert.equal(await page.evaluate(() => ui("row", '[data-command="mute"]').textContent), "恢复完成提醒");
  await page.click('[data-command="mute"]', "row");
  assert.deepEqual(await page.evaluate(muted), [{ environmentId: "a", taskId: "weekly" }]);
  fixture.control.schedules.push({ environmentId: "a", taskId: "new", label: "New schedule", threadId: "thread:1" });
  await page.click('[data-action="more"]', "row");
  await page.waitFor("重新打开菜单时识别新绑定的第二项任务", () => ui("row", '[data-command="mute"]')?.textContent === "自动任务的完成提醒…");
  await page.click('[data-command="mute"]', "row");
  await page.waitFor("只列出当前行绑定的两项任务", () => ui("modal", "dialog").open &&
    [...ui("modal", '[aria-label="自动任务"]').options].map(option => option.textContent).join(",") === "Daily review,New schedule");
}, { paired: true, preferences: { menuActions: ["mute"] } }));
