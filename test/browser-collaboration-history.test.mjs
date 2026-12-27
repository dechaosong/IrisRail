import assert from "node:assert/strict";
import test from "node:test";
import { withChat } from "./browser-fixture.mjs";
import { collaborationFixture } from "./collaboration-history-fixture.mjs";

const log = "collaboration-history";
const prefs = { paired: true, preferences: { collaboration: true, lang: "zh" } };

async function open(page) {
  await page.click(".ir-team-trigger", "collaboration");
  await page.click(".ir-team-history", "collaboration");
  await page.waitFor("history opened", () => !!ui("collaboration-history", ".ir-log-row"));
}

test("history recovers a cropped collaboration, separates revisions from receipts and fetches each child once", t => withChat(t, async (page, f) => {
  const { histories } = collaborationFixture("thread:1");
  f.control.readHistory = ({ threadId }) => histories.get(threadId);
  assert.equal(f.historyReads.length, 0);
  await open(page);
  assert.deepEqual(f.historyReads.map(r => r.threadId), ["thread:1"]);
  assert.match(await page.evaluate(() => ui("collaboration-history", ".ir-log-counts").textContent), /3 名成员 · 11 次执行/);
  assert.deepEqual(await page.evaluate(() => [...ui("collaboration-history", ".ir-log-issue").querySelectorAll(".ir-team-status")]
    .map(e => e.textContent)), ["提交", "修订", "退回", "修订", "质疑", "修订", "复验通过", "验收通过"]);
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-outcome").textContent), "负责人已验收");
  await page.click(".ir-log-issue summary", log);
  await page.click('[data-kind="revision"]', log);
  assert.match(await page.evaluate(() => ui("collaboration-history", ".ir-team-answer p").textContent), /v1｜提交/);
  await page.click("#ir-log-tab-1", log);
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-body").querySelectorAll(".ir-log-group").length), 3);
  assert.equal(f.historyReads.length, 1);
  await page.click(".ir-log-group .ir-team-source", log);
  await page.waitFor("filtered exchange", () => ui("collaboration-history", ".ir-log-body").querySelectorAll(".ir-log-line").length === 4);
  assert.deepEqual(f.historyReads.map(r => r.threadId).sort(), [...histories.keys()].sort());
  await page.evaluate(() => {
    const input = ui("collaboration-history", ".ir-log-sender");
    input.value = ""; input.dispatchEvent(new Event("change"));
  });
  assert.deepEqual(await page.evaluate(() => {
    const body = ui("collaboration-history", ".ir-log-body");
    return ["request", "supplement", "answer"].map(type => body.querySelectorAll('[data-kind="' + type + '"]').length);
  }), [11, 4, 11]);
  const find = term => page.evaluate(term => {
    const input = ui("collaboration-history", ".ir-log-search");
    input.value = term; input.dispatchEvent(new Event("input"));
    return ui("collaboration-history", ".ir-log-body").querySelectorAll(".ir-log-line").length;
  }, term);
  assert.equal(await find("撤回占比"), 1);
  assert.equal(await find("补充要求"), 4);
  assert.equal(await find(""), 26);
  await page.click('[data-kind="supplement"]', log);
  assert.match(await page.evaluate(() => ui("collaboration-history", ".ir-team-answer p").textContent), /补充要求/);
  await page.click("#ir-log-tab-0", log);
  await page.click("#ir-log-tab-2", log);
  assert.equal(f.historyReads.length, 4);
  await page.resize(360);
  await page.waitFor("log fits the narrow viewport", () => {
    const panel = ui("collaboration-history", ".ir-team-record"), rect = panel.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight &&
      [panel, ...panel.querySelectorAll(".ir-log-body, .ir-log-meta, .ir-tabs")].every(node => node.scrollWidth <= node.clientWidth + 1);
  });
  await page.press("Escape");
  await page.waitFor("history released", () => !document.querySelector('[data-irisrail-host="collaboration-history"]'));
  assert.deepEqual(f.commands, []);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /时段差异|补充要求/);
}, prefs));

test("missing children, overlapping reads and a changed round cannot mix source text", t => withChat(t, async (page, f) => {
  const { detail, histories } = collaborationFixture("thread:1");
  const p = detail.projection;
  p.subagents.push({ ...p.subagents[0], id: "earlier", runId: "old", startedAt: 50, completedAt: 60, result: "A previous report" });
  const gate = Promise.withResolvers();
  f.control.readHistory = ({ threadId }) => threadId === "member-0" ? gate.promise :
    threadId === "member-1" ? { projection: { thread: { id: "different" } } } : histories.get(threadId);
  await open(page);
  await page.click("#ir-log-tab-2", log);
  await page.waitFor("reading child histories", () => ui("collaboration-history", ".ir-log-actions")?.textContent.includes("Loading"));
  const choose = index => page.evaluate(index => {
    const select = ui("collaboration-history", ".ir-log-round");
    select.value = String(index);
    select.dispatchEvent(new Event("change"));
  }, index);
  await choose(0);
  gate.resolve(histories.get("member-0"));
  await page.waitFor("previous round only", () => ui("collaboration-history", ".ir-log-body")?.textContent.includes("A previous report"));
  const old = await page.evaluate(() => ui("collaboration-history", ".ir-log-body").textContent);
  assert.doesNotMatch(old, /补充要求|时段差异|验收通过/);
  assert.match(old, /No explicit sign-off/);
  await choose(1);
  await page.click("#ir-log-tab-2", log);
  await page.waitFor("partial disclosure", () => ui("collaboration-history", ".ir-log-body").textContent.includes("Some exchanges are unavailable"));
  const shown = await page.evaluate(() => ui("collaboration-history", ".ir-log-body").textContent);
  assert.match(shown, /核查差异/);
  assert.doesNotMatch(shown, /核查汇总口径|A previous report/);
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-body").querySelectorAll('[data-kind="answer"]').length), 11);
  assert.equal(await page.evaluate(() => ui("collaboration-history", "#ir-log-tab-0").textContent), "Findings & revisions");
}, { paired: true, preferences: { collaboration: true, lang: "en" } }));

test("a revision opens its own assignment, follow-up and answer and restores the exact comparison", t => withChat(t, async (page, f) => {
  const { histories } = collaborationFixture("thread:1");
  f.control.readHistory = ({ threadId }) => histories.get(threadId);
  await open(page);
  const shown = selector => page.evaluate(selector => ui("collaboration-history", selector)?.textContent, selector);
  const version = () => shown('.ir-log-step[aria-pressed="true"] b');
  assert.equal(await version(), "v4");
  assert.match(await shown(".ir-log-verdict"), /v4负责人已验收/);
  await page.click(".ir-log-step:nth-child(2)", log);
  assert.equal(await version(), "v2");
  assert.match(await shown('[data-part="review"]'), /独立复验v2退回/);
  assert.doesNotMatch(await shown(".ir-log-detail"), /验收通过|质疑/);
  await page.press("ArrowRight");
  assert.equal(await version(), "v3");
  assert.match(await shown('[data-part="before"]'), /核查差异v2/);
  assert.match(await shown('[data-part="reason"]'), /独立复验v2退回/);
  assert.match(await shown('[data-part="current"]'), /核查差异v3修订撤回占比/);
  assert.match(await shown('[data-part="review"]'), /独立复验v3质疑/);
  assert.equal(f.historyReads.length, 1);
  await page.click('[data-part="current"]', log);
  await page.waitFor("run exchange loaded", () => ui("collaboration-history", ".ir-log-dialogue")?.childElementCount === 3);
  assert.match(await shown(".ir-log-dialogue"), /核对分母.*补充要求 13.*撤回占比/);
  assert.doesNotMatch(await shown(".ir-log-dialogue"), /早间|独立复验|补充要求 17/);
  await page.click(".ir-log-back", log);
  assert.equal(await version(), "v3");
  await page.click('[data-part="review"]', log);
  assert.match(await shown(".ir-log-dialogue"), /请对照原始数据.*补充要求 17.*样本不足/);
  await page.click(".ir-log-back", log);
  await page.click(".ir-log-step:nth-child(4)", log);
  await page.click('[data-action="验收通过"].ir-log-statement', log);
  assert.match(await shown(".ir-log-lead .ir-team-answer p"), /v4｜验收通过/);
  assert.equal(f.historyReads.length, 4);
  assert.deepEqual(f.commands, []);
}, prefs));

test("an untagged round offers run playback, search and peer-only filtering without inventing a decision", t => withChat(t, async (page, f) => {
  const { histories, detail } = collaborationFixture("thread:1");
  detail.projection.messages = [];
  for (const task of detail.projection.subagents) task.result = task.result.replace(/^【.*?】/, "");
  const inbox = histories.get("member-2").projection.messages;
  inbox.push({ ...inbox.find(msg => msg.id === "extra-27"), id: "peer", senderThreadId: "member-1", text: "附件更新" });
  f.control.readHistory = ({ threadId }) => histories.get(threadId);
  await open(page);
  const shown = selector => page.evaluate(selector => ui("collaboration-history", selector)?.textContent, selector);
  assert.equal(await shown(".ir-log-outcome"), undefined);
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-schedule").dataset.timed), "true");
  await page.click('.ir-log-track[data-tone="2"] .ir-log-block:nth-child(3)', log);
  assert.match(await shown(".ir-log-peek"), /独立复验 · 第3次/);
  assert.equal(f.historyReads.length, 1);
  await page.click(".ir-log-inspect", log);
  await page.waitFor("only selected run", () => ui("collaboration-history", ".ir-log-dialogue")?.childElementCount === 5);
  assert.match(await shown(".ir-log-dialogue"), /复验修订版本.*补充要求 25.*补充要求 27.*附件更新.*复算/);
  await page.click('[data-filter="peer"]', log);
  assert.match(await shown(".ir-log-dialogue"), /核查差异 → 独立复验.*附件更新/);
  assert.doesNotMatch(await shown(".ir-log-dialogue"), /负责人/);
  await page.click(".ir-log-back", log);
  assert.match(await shown(".ir-log-peek"), /独立复验 · 第3次/);
  await page.click(".ir-log-navigate button:last-child", log);
  assert.match(await shown(".ir-log-peek"), /独立复验 · 第4次/);
  await page.click("#ir-log-tab-2", log);
  await page.click('[data-filter="supplement"]', log);
  await page.evaluate(() => {
    const search = ui("collaboration-history", ".ir-log-search");
    search.value = "要求 25"; search.dispatchEvent(new Event("input"));
  });
  assert.equal(await shown(".ir-log-excerpt mark"), "要求 25");
  await page.click('[data-kind="supplement"]', log);
  await page.click(".ir-team-answer .ir-team-source", log);
  assert.match(await shown(".ir-log-dialogue"), /复验修订版本.*补充要求 27/);
  await page.click(".ir-log-back", log);
  assert.match(await shown(".ir-team-answer p"), /要求 25/);
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-search").value), "要求 25");
  assert.equal(f.historyReads.length, 4);
}, prefs));

test("narrow English view keeps long labels in bounds and incomplete records do not assert acceptance or zero peers", t => withChat(t, async (page, f) => {
  const { histories, detail } = collaborationFixture("thread:1");
  const version = "some-long-version-".repeat(4);
  detail.truncated = true;
  detail.projection.messages[0].text = detail.projection.messages[0].text.replace("v4", version);
  for (const task of detail.projection.subagents) {
    task.title += " VeryLongTitle".repeat(14);
    task.result = task.result.replace("v4", version);
  }
  delete detail.projection.subagents[0].completedAt;
  f.control.readHistory = ({ threadId }) => histories.get(threadId);
  await page.resize(360);
  await page.waitFor("narrow composer layout", () => {
    const host = ui("collaboration", ".ir-team-trigger").getRootNode().host;
    return host.hasAttribute("data-narrow") || host.nextElementSibling?.matches("[data-chat-composer-footer]");
  });
  await open(page);
  const fits = () => page.evaluate(() => {
    const body = ui("collaboration-history", ".ir-log-body");
    return body.scrollWidth <= body.clientWidth + 1;
  });
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-outcome").dataset.confirmed), "false");
  assert.match(await page.evaluate(() => ui("collaboration-history", '.ir-log-step[aria-pressed="true"]').textContent), /Unconfirmed/);
  assert.equal(await fits(), true);
  await page.click("#ir-log-tab-1", log);
  assert.equal(await page.evaluate(() => ui("collaboration-history", ".ir-log-schedule").dataset.timed), "false");
  assert.equal(await fits(), true);
  await page.click("#ir-log-tab-2", log);
  await page.waitFor("no false zero", () => ui("collaboration-history", '[data-filter="peer"] b')?.textContent === "—");
  assert.equal(await fits(), true);
}, { paired: true, preferences: { collaboration: true, lang: "en" } }));

test("a peer question and a response starting another run stay together without borrowing another pair or topic", t => withChat(t, async (page, f) => {
  const { histories, detail } = collaborationFixture("thread:1");
  const first = histories.get("member-1").projection, second = histories.get("member-2").projection;
  first.messages.find(m => m.text === "核对分母").text = "【负责人转交】复验人要求核对分母";
  const asked = first.messages.find(m => m.id === "extra-13");
  Object.assign(asked, { senderThreadId: second.thread.id, text: "【协作｜时段差异｜v2｜质疑】分母能否直接比较？" });
  const reply = second.messages.find(m => m.id === second.runs[1].userMessageId);
  Object.assign(reply, { senderThreadId: first.thread.id, text: "接受你对分母的意见。\n【协作｜其他问题｜v1｜质疑】覆盖量是否足够？" });
  const unrelated = second.messages.find(m => m.id === "extra-17");
  Object.assign(unrelated, { senderThreadId: "member-0", text: "【协作｜时段差异｜v99｜质疑】另一组讨论" });
  detail.projection.subagents.find(job => job.id === "member-0-0").result = "> 复验意见仍需补充条件。";
  const original = detail.projection.subagents.find(job => job.id === "member-1-1");
  original.result += "很长的解释。".repeat(40) + "保留条件在末尾。";
  f.control.readHistory = ({ threadId }) => histories.get(threadId);
  await open(page);
  const shown = selector => page.evaluate(selector => ui("collaboration-history", selector)?.textContent, selector);
  const count = selector => page.evaluate(selector => ui("collaboration-history", ".ir-log-body").querySelectorAll(selector).length, selector);
  assert.equal(await count(".ir-log-story .ir-log-statement"), 8);
  assert.equal(await count(".ir-log-group .ir-log-row"), 4);
  assert.match(await shown(".ir-log-group"), /引述线索.*复验意见仍需补充条件/);
  assert.match(await shown(".ir-log-story"), /v2退回.*v2 → v3修订.*v3质疑.*v3 → v4修订.*复验通过.*验收通过/);
  assert.doesNotMatch(await shown(".ir-log-story"), /保留条件在末尾/);
  await page.click(".ir-log-more", log);
  assert.match(await shown(".ir-log-story"), /保留条件在末尾/);
  assert.equal(f.historyReads.length, 1);
  await page.click(".ir-log-peers", log);
  await page.waitFor("all direct messages", () => ui("collaboration-history", ".ir-log-direct")?.childElementCount === 3);
  await page.click(".ir-log-pair", log);
  assert.equal(await count(".ir-log-direct [data-kind=peer]"), 2);
  assert.match(await shown(".ir-log-direct"), /独立复验 → 核查差异质疑.*核查差异 → 独立复验回应并质疑/);
  assert.doesNotMatch(await shown(".ir-log-direct"), /另一组讨论|派工|补充|负责人/);
  assert.match(await shown(".ir-log-related"), /时段差异.*v4/);
  assert.doesNotMatch(await shown(".ir-log-related"), /其他问题/);
  await page.click(".ir-log-related summary", log);
  await page.click(".ir-log-related .ir-log-line", log);
  assert.match(await shown(".ir-log-related .ir-team-answer"), /v1｜提交/);
  await page.click(".ir-log-direct .ir-log-row:first-child .ir-log-line", log);
  await page.click(".ir-log-direct .ir-log-row:last-child .ir-log-line", log);
  assert.equal(await count(".ir-log-direct .ir-team-answer"), 2);
  await page.click(".ir-log-back", log);
  assert.equal(await count(".ir-log-direct .ir-log-line"), 3);
  await page.click(".ir-log-back", log);
  assert.match(await shown(".ir-log-story"), /保留条件在末尾/);
  assert.match(await shown(".ir-log-routing"), /负责人发出 12 · 成员互发 3/);
  await page.click(".ir-log-step:nth-child(3)", log);
  await page.click("[data-part=current]", log);
  await page.click(".ir-log-pair", log);
  assert.match(await shown(".ir-log-direct"), /分母能否直接比较.*接受你对分母的意见/);
  await page.click(".ir-log-back", log);
  assert.match(await shown(".ir-log-dialogue"), /核对分母.*分母能否直接比较/);
  assert.equal(await shown('.ir-log-dialogue [data-kind="request"] .ir-team-status'), "派工 · 转交");
  await page.click(".ir-log-back", log);
  assert.match(await shown("[data-part=current]"), /撤回占比/);
  await page.click(".ir-log-mode", log);
  assert.equal(await count(".ir-log-story .ir-log-statement"), 8);
  assert.equal(f.historyReads.length, 4);
  assert.deepEqual(f.commands, []);
}, prefs));

test("a late recheck retains the previous return and the verdict explains unresolved signatures", t => withChat(t, async (page, f) => {
  const { detail, histories } = collaborationFixture("thread:1");
  const jobs = detail.projection.subagents;
  jobs.at(-1).result = "【协作｜时段差异｜v2｜复验通过】只核过旧版的计算。\n【协作｜时段差异｜v4｜修订】重复提交";
  f.control.readHistory = ({ threadId }) => histories.get(threadId);
  await page.resize(360);
  await page.waitFor("narrow composer before opening picker", () => {
    const host = ui("collaboration", ".ir-team-trigger").getRootNode().host;
    return host.hasAttribute("data-narrow") || host.nextElementSibling?.matches("[data-chat-composer-footer]");
  });
  await open(page);
  const shown = selector => page.evaluate(selector => ui("collaboration-history", selector)?.textContent, selector);
  assert.equal(await shown(".ir-log-outcome"), "待确认");
  assert.match(await shown(".ir-log-issue"), /同一版本有多份提交/);
  assert.match(await shown(".ir-log-step:nth-child(2)"), /退回.*后续复验/);
  assert.match(await shown(".ir-log-story"), /只核过旧版的计算/);
  await page.click(".ir-log-peers", log);
  await page.waitFor("no direct statements", () => ui("collaboration-history", ".ir-log-body").textContent.includes("未发现可核对"));
  assert.ok(await page.evaluate(() => {
    const body = ui("collaboration-history", ".ir-log-body");
    return body.scrollWidth <= body.clientWidth + 1;
  }));
}, prefs));
