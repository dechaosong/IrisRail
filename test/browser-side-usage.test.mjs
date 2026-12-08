import assert from "node:assert/strict";
import test from "node:test";
import { withChat } from "./browser-fixture.mjs";
import { bounded } from "./fixtures.mjs";

const toggle = '[role="switch"][aria-label="在侧聊与子任务中显示用量明细"]';
const overview = ".ir-hud:not(.ir-probe)";
const children = base => [
  ["notes", "side_chat", "demo_secondary", "gemini-fast"],
  ["worker", "subagent", "antigravity", "gemini-test"],
  ["branch", "fork", "demo-primary", "m1"]
].map(([id, kind, instanceId, model]) => ({ ...base, id, title: id, parentThreadId: base.id, rootThreadId: base.id,
  creationSource: "mcp", relationshipToParent: kind, providerInstanceId: instanceId, modelSelection: { instanceId, model } }));

function childSnapshot(thread, context, cached) {
  const snapshot = bounded(thread.id);
  snapshot.projection.thread = thread;
  snapshot.projection.providerThreads = [{ id: thread.activeProviderThreadId, contextUsage: { usedTokens: context,
    maxTokens: 100, inputTokens: 100, cachedInputTokens: cached, outputTokens: 5 } }];
  return snapshot;
}

test("native side chat and subtask usage stays scoped through tab changes, refresh, resizing and settings", { timeout: 30000 }, t => withChat(t, async (page, fixture) => {
  const [, notes, worker] = fixture.data.threads;
  const noteDetail = childSnapshot(notes, 63, 21);
  fixture.details.set(notes.id, noteDetail);
  fixture.details.set(worker.id, childSnapshot(worker, 82, 46));
  const read = id => fixture.views.filter(request => request.detailOnly && request.threadId === id).length;
  const openPanel = id => page.evaluate(id => fixturePanel.getState().openThread({ environmentId: "a", threadId: "thread:1" }, id), id);
  const matches = (context, quota, cache) => page.waitFor("右栏显示所选子会话的三项数据", (context, quota, cache) => {
    const strip = ui("side-hud", ".ir-hud");
    return strip?.querySelector("[data-part=context]")?.textContent === context &&
      strip.querySelector("[data-part=week]")?.textContent === quota && strip.querySelector("[data-part=cache]")?.textContent === cache;
  }, context, quota, cache);
  const iconLayout = id => page.evaluate(id => {
    const mark = ui("relation-links", `[data-focus="a:${id}"] .ir-rel-mark`);
    const glyph = mark.dataset.brand ? getComputedStyle(mark, "::before") : getComputedStyle(mark.querySelector("svg"));
    const slot = mark.getBoundingClientRect(), title = mark.nextElementSibling.getBoundingClientRect();
    return [glyph.width, glyph.height, slot.width, title.left - slot.right];
  }, id);

  await page.click('[data-related="chats"]', "relation-links");
  for (const id of ["notes", "branch"]) {
    assert.deepEqual(await iconLayout(id), ["14px", "14px", 20, 6]);
  }
  await page.click('[data-focus="a:notes"]', "relation-links");
  await matches("63%", "周43%", "缓存21%");
  assert.ok(await page.evaluate(() => {
    const host = document.querySelector('[data-irisrail-host="side-hud"]');
    return host.previousElementSibling.contains(document.querySelector('[data-side-chat-pane] [data-chat-provider-model-picker]')) &&
      host.nextElementSibling.matches("[data-voice]") && host.parentElement.matches('[data-chat-composer-actions="right"]');
  }));
  assert.ok(await page.evaluate(() => ui("hud", ".ir-hud").textContent.includes("周89%") &&
    ui("hud", ".ir-hud").textContent.includes("缓存84.4%") && !ui("side-hud", "[data-part=tps]")));
  await page.click(overview, "side-hud");
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.ok(await page.evaluate(() => ui("side-hud", ".ir-detail").matches(":popover-open") &&
    !ui("side-hud", ".ir-spark-card") && !ui("side-hud", ".ir-update-chip") &&
    ui("side-hud", ".ir-kv-list").textContent.includes("Gemini") && ui("side-hud", ".ir-context-totals").innerText.includes("63 / 100")));
  const before = read(notes.id);
  noteDetail.projection.providerThreads[0].contextUsage.usedTokens = 65;
  noteDetail.snapshotSequence++;
  await page.click('[aria-label="刷新用量"]', "side-hud");
  await matches("65%", "周43%", "缓存21%");
  assert.ok(read(notes.id) > before);
  assert.deepEqual(fixture.refreshes.filter(request => !request.ifStale), [{ environmentId: "a", instanceId: "demo_secondary" }]);
  await page.press("Escape");

  for (const [width, parts] of [[380, ["week", "context"]], [285, ["context"]], [215, ["context"]], [480, ["week", "cache", "context"]]]) {
    await page.evaluate(width => { document.querySelector("[data-side-chat-pane]").style.width = `${width}px`; }, width);
    await page.waitFor("收窄右栏时依次保留上下文和额度", parts => {
      const strip = ui("side-hud", ".ir-hud");
      return !strip.hidden && [...strip.querySelectorAll("[data-part]")].map(node => node.dataset.part).join() === parts.join();
    }, parts);
  }
  const started = Promise.withResolvers(), release = Promise.withResolvers(), delivered = Promise.withResolvers();
  t.after(release.resolve);
  fixture.control.view = async (request, response) => {
    if (request.detailOnly && request.threadId === worker.id) {
      response.once("finish", delivered.resolve);
      started.resolve(); await release.promise;
    }
  };
  await page.click('[data-related="jobs"]', "relation-links");
  assert.deepEqual(await iconLayout("worker"), ["12px", "12px", 20, 6]);
  await page.click('[data-focus="a:worker"]', "relation-links");
  await started.promise;
  await page.waitFor("读取子任务时不借用上一个侧聊的数据", () => ui("side-hud", ".ir-hud [data-part=context]")?.textContent === "—");
  await openPanel(notes.id);
  await matches("65%", "周43%", "缓存21%");
  release.resolve();
  await delivered.promise;
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await matches("65%", "周43%", "缓存21%");
  await openPanel(worker.id);
  await matches("82%", "周75%", "缓存46%");
  await openPanel(notes.id);
  await matches("65%", "周43%", "缓存21%");
  await page.click(overview, "side-hud");
  await page.click('[aria-label="打开设置"]', "side-hud");
  assert.ok(await page.evaluate(toggle => ui("modal", toggle).matches(":focus") && ui("modal", toggle).checkVisibility(), toggle));
  assert.equal(await page.evaluate(toggle => ui("modal", toggle).ariaChecked, toggle), "true");
  await page.click(toggle, "modal");
  await page.waitFor("关闭右栏用量", () => !document.querySelector("[data-irisrail-host=side-hud]"));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).sideUsage), false);
  const beforeReload = await page.evaluate(() => performance.timeOrigin);
  Object.assign(fixture.quotas["demo-primary"].pools.default.windows[0], { usedPercent: 12, remainingPercent: 88 });
  await page.send("Page.reload");
  await page.waitFor("新文档重新加载插件", before => performance.timeOrigin !== before && window.ui?.("hud", ".ir-hud")?.checkVisibility(), beforeReload);
  await openPanel(notes.id);
  await page.waitFor("恢复已保存的关闭选项", () => document.querySelector("[data-side-chat-pane=notes]")?.checkVisibility() &&
    !document.querySelector("[data-irisrail-host=side-hud]"));
  await page.waitFor("主输入框载入重载后的余额", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周88%" &&
    ui("hud", '.ir-hud [data-part=cache]')?.textContent === "缓存84.4%");
  await page.click(overview, "hud");
  await page.waitFor("重载后的主会话明细显示缓存命中和新的周额度", () => {
    const quota = ui("hud", ".ir-quota-window");
    return quota?.checkVisibility() && quota.innerText.includes("剩余 88%") &&
      ui("hud", ".ir-kv-list").innerText.includes("84.4%");
  });
  await page.click('[aria-label="打开设置"]', "hud");
  assert.ok(await page.evaluate(() => ui("modal", "dialog").matches(":modal")));
  await page.click('[role="tab"][aria-label="输入框"]', "modal");
  assert.ok(await page.evaluate(toggle => ui("modal", toggle).checkVisibility() &&
    ui("modal", toggle).closest("[role=tabpanel]").id === "ir-modal-panel-0", toggle));
  assert.equal(await page.evaluate(toggle => ui("modal", toggle).ariaChecked, toggle), "false");
  await page.click(toggle, "modal"); await page.press("Escape"); await page.press("Escape");
  await matches("65%", "周43%", "缓存21%");
  await page.evaluate(() => fixturePanel.tab("a:thread:1", "diff"));
  await page.waitFor("切到文件差异收起右栏用量", () => !ui("side-hud", ".ir-hud"));
}, { paired: true, rightPanel: true, threads: children }));

test("web side-panel refresh rereads child detail and site quota, and background panels defer reads", t => withChat(t, async (page, fixture) => {
  const worker = fixture.data.threads.find(thread => thread.id === "worker");
  worker.providerInstanceId = worker.modelSelection.instanceId = "demo-primary";
  const snapshot = childSnapshot(worker, 24, 33);
  fixture.details.set(worker.id, snapshot);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    fixturePanel.getState().openThread({ environmentId: "a", threadId: "thread:1" }, "worker");
  });
  assert.equal(await page.evaluate(() => !!ui("side-hud", ".ir-hud")), false);
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitFor("恢复前台后显示网页子会话", () => ui("side-hud", ".ir-hud [data-part=context]")?.textContent === "24%" &&
    ui("side-hud", ".ir-hud [data-part=week]")?.textContent === "周59%");
  snapshot.projection.providerThreads[0].contextUsage.usedTokens = 39;
  snapshot.snapshotSequence++;
  await page.evaluate(async () => {
    const db = await new Promise(resolve => { const req = indexedDB.open("t3code:connection-runtime", 5); req.onsuccess = () => resolve(req.result); });
    const tx = db.transaction("server-config", "readwrite"), store = tx.objectStore("server-config"), req = store.get("a");
    req.onsuccess = () => {
      const record = JSON.parse(req.result);
      record.config.providers[0].usageLimits.windows.find(item => item.kind === "weekly").usedPercent = 18;
      store.put(JSON.stringify(record), "a");
    };
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; }); db.close();
  });
  await page.click(overview, "side-hud"); await page.click('[aria-label="刷新用量"]', "side-hud");
  await page.waitFor("网页刷新同时更新子会话和账号", () => ui("side-hud", ".ir-hud [data-part=context]")?.textContent === "39%" &&
    ui("side-hud", ".ir-hud [data-part=week]")?.textContent === "周82%" && ui("hud", ".ir-hud [data-part=week]")?.textContent === "周82%");
}, { rightPanel: true, threads: children }));
