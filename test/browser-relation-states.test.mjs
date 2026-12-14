import assert from "node:assert/strict";
import test from "node:test";
import { bounded } from "./fixtures.mjs";
import { withChat } from "./browser-fixture.mjs";

const update = () => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
const latest = id => ({ role: "assistant", id, text: "A sample reply", updatedAt: "2026-12-01T02:00:00Z" });

test("a fork totals only its own execution children and reads each receipt in the child's environment", t => withChat(t, async (page, fixture) => {
  const branch = fixture.data.threads[0], root = { ...branch, id: "root" };
  branch.lineage = { rootThreadId: root.id, parentThreadId: root.id, relationshipToParent: "fork" };
  const child = (id, owner, kind) => ({ ...root, id, creationSource: "mcp",
    lineage: { rootThreadId: root.id, parentThreadId: owner, relationshipToParent: kind } });
  fixture.data.threads.push(root, child("shared-id", branch.id, "subagent"), child("sibling", root.id, "subagent"),
    child("notes", branch.id, "side_chat"), child("another-fork", branch.id, "fork"));
  const linked = { ...root, id: "shared-id", creationSource: "mcp", delegatedFrom: { environmentId: "a", threadId: branch.id } };
  fixture.control.view = ref => {
    if (ref.detailOnly && ref.threadId === "shared-id") {
      const [input, cached, output] = ref.environmentId === "a" ? [1000, 500, 200] : [3000, 2500, 300];
      return { detail: { sequence: 10, breakdown: { input, cached, output, total: input + output } } };
    }
    if (ref.environmentId === "b" && !ref.detailOnly) return { shell: { sequence: 9, threads: [linked], projects: [] } };
  };
  await page.evaluate(() => { document.querySelector("#remote").dataset.threadItem = "b:mirror"; });
  fixture.data.snapshotSequence++;
  await page.evaluate(update);
  await page.waitFor("当前分支关联两个环境的子任务", () => ui("relation-links", '[data-related="jobs"]')?.textContent === "子任务 2");
  assert.ok(!fixture.views.some(view => view.detailOnly && view.threadId === "shared-id"));
  await page.click(".ir-hud", "hud");
  await page.waitFor("用量按发起分支归属并按输入量加权", () =>
    ui("hud", ".ir-child-usage")?.textContent === "关联子任务（2）4.5k tokens · 缓存 75%");
  assert.deepEqual(fixture.views.filter(view => view.detailOnly && view.threadId === "shared-id").map(view => view.environmentId).sort(), ["a", "b"]);
  assert.ok(!fixture.views.some(view => view.detailOnly && ["sibling", "notes", "another-fork"].includes(view.threadId)));
}, { paired: true }));

test("a running side chat shows progress before the final reply even when its shell timestamp stays unchanged", t => withChat(t, async (page, fixture) => {
  const thread = fixture.data.threads.find(row => row.id === "side"), detail = bounded(thread.id);
  detail.projection.thread = thread;
  detail.projection.messages = [{ ...latest("seen"), threadId: thread.id }];
  fixture.details.set(thread.id, detail);
  const row = '[data-focus="a:side"]';
  const reads = () => fixture.views.filter(view => view.detailOnly && view.threadId === thread.id).length;
  assert.equal(reads(), 0);
  await page.click("[data-related=chats]", "relation-links");
  await page.waitFor("从侧聊自己的历史恢复已读回复", () => JSON.parse(localStorage.getItem("irisrail.sideChatRead.v1:a:side"))?.id === "seen");
  assert.equal(await page.evaluate(row => !!ui("relation-links", row).querySelector(".ir-reply-dot"), row), false);
  detail.projection.visibleTurnItems = [{ sourceThreadId: thread.id, item: {
    type: "assistant_message", phase: "commentary", messageId: "progress", text: "Checking the map.", updatedAt: "2026-12-01T03:00:00Z"
  } }];
  detail.snapshotSequence++;
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 5100; });
  await page.waitFor("在父列表中看到未读进度", row => {
    const button = ui("relation-links", row);
    return button.hasAttribute("data-unread-reply") && getComputedStyle(button.querySelector(".ir-rel-title")).fontWeight === "600" &&
      button.querySelector(".ir-reply-dot").getBoundingClientRect().right < button.getBoundingClientRect().right;
  }, row);
}, { paired: true, threads: base => [{ ...base, id: "side", parentThreadId: base.id, relationshipToParent: "side_chat",
  status: "running", activeRunId: "side-run", lastVisitedAt: "2026-12-01T02:30:00Z", latestVisibleMessage: latest("inherited") }] }));

test("side chat dots follow the exact reply entering the visible conversation and survive reopening", t => withChat(t, async (page, fixture) => {
  const side = fixture.data.threads.find(thread => thread.id === "side");
  for (const thread of fixture.data.threads.filter(thread => thread.relationshipToParent === "side_chat")) {
    const snapshot = bounded(thread.id);
    snapshot.projection.thread = thread;
    snapshot.projection.messages = [{ ...latest("one"), threadId: thread.id, role: thread.id === "question" ? "user" : "assistant" }];
    fixture.details.set(thread.id, snapshot);
  }
  function reply(id, updatedAt) {
    const detail = fixture.details.get(side.id);
    detail.projection.messages.push({ ...latest(id), threadId: side.id, updatedAt });
    side.updatedAt = updatedAt;
    detail.snapshotSequence++;
  }
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId === side.id).length, 0);
  const dot = '[data-focus="a:side"][data-unread-reply]';
  await page.click("[data-related=chats]", "relation-links");
  await page.waitFor("只有两个侧聊有未读点", () => ui("relation-links", ".ir-rel-list").querySelectorAll("[data-unread-reply]").length === 2);
  assert.equal(await page.evaluate(() => ui("relation-links", "[data-related=chats]").textContent), "关联聊天 5");
  await page.click("[data-related=chats]", "relation-links");
  await page.click("[data-related=chats]", "relation-links");
  await page.click('[data-focus="a:side"]', "relation-links");
  await page.waitFor("侧聊右栏已打开", () => !!document.querySelector('[data-side-chat-pane="side"]'));
  side.lastVisitedAt = "2026-12-01T03:00:00Z";
  fixture.data.snapshotSequence++;
  await page.evaluate(update);
  await page.evaluate(() => {
    const timeline = document.createElement("section");
    timeline.dataset.timelineRoot = "true"; timeline.id = "side-timeline";
    timeline.style.cssText = "height:64px;overflow:auto";
    timeline.innerHTML = '<p data-message-id="old" data-message-role="assistant">Earlier reply</p><div style="height:350px"></div>' +
      '<p data-message-id="one" data-message-role="assistant">A sample reply</p>';
    document.querySelector('[data-side-chat-pane="side"]').prepend(timeline);
    const other = document.createElement("p");
    other.dataset.assistantCitationThread = "side"; other.dataset.assistantCitationEnvironment = "other";
    other.dataset.assistantCitationSource = "one"; other.textContent = "Another environment";
    document.querySelector("#timeline-sentinel").append(other);
  });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.ok(await page.evaluate(dot => !!ui("relation-links", dot), dot), "native visit and an offscreen reply keep the dot");
  await page.evaluate(() => { document.querySelector("#side-timeline").scrollTop = 1000; });
  await page.waitFor("滚动到指定回复才清除这一条", dot => !ui("relation-links", dot) &&
    !!ui("relation-links", '[data-focus="a:second"][data-unread-reply]'), dot);
  assert.ok(await page.evaluate(() => !ui("relation-links", '[data-focus="a:branch"][data-unread-reply]') &&
    !ui("relation-links", '[data-focus="a:previously-read"][data-unread-reply]') &&
    !ui("relation-links", '[data-focus="a:question"][data-unread-reply]')));
  await page.evaluate(() => fixturePanel.tab("a:thread:1", "diff"));
  reply("two", "2026-12-01T04:00:00Z");
  fixture.data.snapshotSequence++;
  await page.evaluate(update);
  await page.waitFor("后续回复重新点亮", dot => !!ui("relation-links", dot), dot);
  await page.evaluate(() => __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "side" } }));
  await page.waitFor("在主视图打开侧聊", () => location.pathname === "/a/side");
  await page.evaluate(() => {
    const message = document.createElement("p");
    message.dataset.assistantCitationThread = "side"; message.dataset.assistantCitationEnvironment = "other";
    message.dataset.assistantCitationSource = "two"; message.textContent = "A sample reply";
    document.querySelector("#timeline-sentinel").append(message); message.scrollIntoView();
  });
  assert.ok(await page.evaluate(dot => !!ui("relation-links", dot), dot));
  await page.evaluate(() => {
    const message = document.querySelector("[data-assistant-citation-source=two]");
    const current = message.cloneNode(true);
    current.dataset.assistantCitationEnvironment = "a"; message.replaceWith(current); current.scrollIntoView();
  });
  await page.waitFor("主视图同环境同消息清除", dot => !ui("relation-links", dot) &&
    JSON.parse(localStorage.getItem("irisrail.sideChatRead.v1:a:side"))?.id === "two", dot);
  await page.click("#go-chat");
  await page.waitFor("回到父会话", () => location.pathname === "/a/thread%3A1");
  const start = await page.evaluate(() => performance.timeOrigin);
  await page.send("Page.reload");
  await page.waitFor("恢复本地读取记录", start => performance.timeOrigin !== start && window.ui?.("relation-links", "[data-related=chats]"), start);
  await page.click("[data-related=chats]", "relation-links");
  const otherDot = '[data-focus="a:second"][data-unread-reply]';
  await page.waitFor("重载后按两条侧聊各自的阅读回执恢复圆点", (dot, otherDot) => !ui("relation-links", dot) && !!ui("relation-links", otherDot) &&
    JSON.parse(localStorage.getItem("irisrail.sideChatRead.v1:a:side"))?.id === "two", dot, otherDot);
  async function openSidebarSettings() {
    await page.click(".ir-hud", "hud"); await page.click('[aria-label="打开设置"]', "hud");
    await page.click('[role=tab][aria-label="会话栏"]', "modal");
  }
  await openSidebarSettings();
  await page.click("[data-setting=sideChatUnread]", "modal");
  await page.waitFor("关闭圆点后仍可打开两个侧聊和分支", () =>
    !ui("relation-links", "[data-unread-reply]") && ["side", "second", "branch"].every(id => ui("relation-links", `[data-focus="a:${id}"]`)));
  await page.press("Escape");
  await page.click('[data-focus="a:second"]', "relation-links");
  await page.waitFor("在隐藏圆点期间打开另一条侧聊", () => !!document.querySelector('[data-side-chat-pane="second"]'));
  await page.evaluate(() => {
    const timeline = document.createElement("section");
    timeline.dataset.timelineRoot = "true";
    timeline.innerHTML = '<p data-message-id="one" data-message-role="assistant">A sample reply</p>';
    document.querySelector('[data-side-chat-pane="second"]').prepend(timeline);
  });
  await page.waitFor("隐藏圆点期间读到的回复记作已读", () => JSON.parse(localStorage.getItem("irisrail.sideChatRead.v1:a:second"))?.id === "one");
  reply("three", "2026-12-01T05:00:00Z");
  fixture.data.snapshotSequence++;
  await page.evaluate(update);
  await openSidebarSettings();
  await page.click("[data-setting=sideChatUnread]", "modal");
  await page.waitFor("重新开启只提示尚未读到的回复", (dot, otherDot) =>
    !!ui("relation-links", dot) && !ui("relation-links", otherDot), dot, otherDot);
}, { paired: true, rightPanel: true, threads: base => ["side", "second", "branch", "previously-read", "question"].map(id => ({
  ...base, id, title: "Shared sample title", parentThreadId: base.id, relationshipToParent: id === "branch" ? "fork" : "side_chat",
  lastVisitedAt: id === "previously-read" ? "2026-12-01T03:00:00Z" : null,
  latestVisibleMessage: null
})) }));

test("independent subtask appearances, group order and bilingual settings follow the host theme", t => withChat(t, async page => {
  await page.click("[data-related=jobs]", "relation-links");
  const ordering = await page.evaluate(() => {
    const list = ui("relation-links", ".ir-rel-list");
    return [list.previousElementSibling.dataset.related, list.nextElementSibling.dataset.related,
      [...list.querySelectorAll(".ir-rel-entry")].map(row => [row.firstChild.dataset.focus, row.hasAttribute("data-history")])];
  });
  assert.deepEqual(ordering, ["jobs", "chats", [
    ["a:review", false], ["a:running", false], ["a:new", false], ["a:failed", false], ["a:blocked", false], ["a:inactive", true], ["a:read", true]
  ]]);
  const inspect = () => [...ui("relation-links", ".ir-rel-list").querySelectorAll(".ir-rel-item")].map(n => {
    const s = getComputedStyle(n, "::before");
    return [n.dataset.status ?? null, s.content !== "none", getComputedStyle(n).backgroundImage,
      n.querySelector(".ir-rel-title").getBoundingClientRect().left, s.backgroundColor,
      getComputedStyle(n.querySelector(".ir-rel-title")).fontWeight, n.querySelector(".ir-rel-status").title];
  });
  await page.click(".ir-hud", "hud"); await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[role=tab][aria-label="会话栏"]', "modal");
  assert.deepEqual(await page.evaluate(() => [...ui("modal", ".ir-related-settings").querySelectorAll("[role=switch]")].map(n =>
    [n.dataset.setting, n.ariaChecked])), [["subagents", "true"], ["subtaskStripe", "true"], ["subtaskTint", "true"],
    ["sideChatColors", "false"], ["sideChatUnread", "true"]]);
  for (const lang of ["en", "zh"]) {
    await page.click(`[data-lang=${lang}]`, "modal");
    const text = await page.evaluate(() => ui("modal", ".ir-related-settings").innerText);
    assert.ok(lang === "en" ? !/[\u3400-\u9fff]/.test(text) && text.includes("Gradient background") : text.includes("状态渐变底色"));
    for (const [theme, system] of [["light", "dark"], ["dark", "light"], ["auto", "light"], ["auto", "dark"]]) {
      await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: system }] });
      await page.evaluate(theme => { document.documentElement.style.colorScheme = theme === "auto" ? "light dark" : theme; }, theme);
      const light = (theme === "auto" ? system : theme) === "light";
      for (const [flip, stripe, tint] of [[null, true, true], ["subtaskStripe", false, true], ["subtaskTint", false, false],
        ["subtaskStripe", true, false], ["subtaskTint", true, true]]) {
        if (flip) await page.click(`[data-setting=${flip}]`, "modal");
        const rows = await page.evaluate(inspect);
        assert.deepEqual(rows.map(row => row[0]), ["waiting-approval", "running", "completed", "failed", null, "idle", null]);
        assert.ok(rows.every(([tone, line, gradient]) => line === (!!tone && stripe) && gradient.includes("linear-gradient") === (!!tone && tint)));
        assert.equal(new Set(rows.map(row => row[3])).size, 1);
        if (tint) {
          const alphas = rows.filter(row => row[0]).map(row => Number(row[2].match(/\/ ([\d.]+)\)/)?.[1]));
          assert.deepEqual(alphas, light ? [.086, .095, .088, .090, .085] : [.066, .100, .072, .078, .055]);
        }
        if (stripe) {
          const alphas = rows.filter(row => row[0]).map(row => Number(row[4].match(/\/ ([\d.]+)\)$/)?.[1]));
          assert.deepEqual(alphas, light ? [.745, .875, .74, .76, .65] : [.49, .75, .48, .52, .30]);
        }
        assert.deepEqual(rows.map(row => row[5] === "600"), [false, false, true, true, false, false, false]);
        assert.deepEqual(rows.map(row => row[6]), lang === "zh" ? ["", "", "未读", "未读", "", "", "已读"] :
          ["", "", "Unread", "Unread", "", "", "Read"]);
      }
    }
  }
}, { paired: true, rightPanel: true, initialRowState: "waiting-approval", threads: base => {
  const task = (id, extra = {}) => ({ ...base, id, parentThreadId: base.id, relationshipToParent: "subagent", creationSource: "mcp", ...extra });
  return [task("review", { pendingRuntimeRequest: { kind: "permission" } }), task("running", { activeRunId: "busy" }),
    task("new"), task("failed", { status: "failed" }), task("blocked", { status: "waiting" }),
    task("inactive", { status: "idle", latestRunId: null, latestRunCompletedAt: null }), task("read", { lastVisitedAt: base.latestRunCompletedAt }),
    { ...base, id: "branch", parentThreadId: base.id, relationshipToParent: "fork" }];
} }));

test("native standalone drafts and unsent pencils share the warm stripe while live task states take precedence", t => withChat(t, async (page, fixture) => {
  const thread = fixture.data.threads[0];
  thread.lastVisitedAt = thread.latestRunCompletedAt;
  fixture.data.snapshotSequence++;
  await page.evaluate(update);
  await page.evaluate(() => {
    const row = document.querySelector("#live [data-sidebar-row]");
    row.insertAdjacentHTML("afterbegin", '<span data-testid="sidebar-draft-indicator-thread:1" role="img" aria-label="Unsent draft">✎</span>');
    document.querySelector("#live").insertAdjacentHTML("afterend", '<li id="draft-sample"><div data-testid="sidebar-draft-row" data-sidebar-row="draft">Draft</div></li>');
  });
  await page.waitFor("草稿亮条、渐变和原生标未读可用", () =>
    ["live", "draft-sample"].every(id => {
      const row = document.getElementById(id), header = row.querySelector("[data-sidebar-row]");
      return row.dataset.irisrailState === "draft" && parseFloat(getComputedStyle(header, "::before").height) > 0 &&
        getComputedStyle(header).backgroundImage.includes("linear-gradient");
    }) && !ui("row", "[data-action=unread]").disabled);
  for (const [status, expected] of [["running", "running"], ["approval", "waiting-approval"], ["failed", "failed"]]) {
    thread.status = status === "approval" ? "running" : status;
    thread.pendingRuntimeRequest = status === "approval" ? { kind: "permission" } : null;
    fixture.data.snapshotSequence++;
    await page.evaluate(update);
    await page.waitFor("任务颜色优先且保留铅笔", expected => document.querySelector("#live").dataset.irisrailState === expected &&
      !!document.querySelector('#live [data-testid^="sidebar-draft-indicator-"]'), expected);
    if (status === "running") assert.ok(await page.evaluate(() => ui("row", "[data-action=archive]").disabled && ui("row", "[data-action=unread]").disabled));
  }
}, { paired: true }));

test("the main detail reads cropped history on demand once per finished-run revision", t => withChat(t, async (page, fixture) => {
  const { detail, control, historyReads } = fixture;
  const threadId = detail.projection.thread.id;
  const run = (id, ordinal, start) => ({ id, ordinal, threadId, status: "completed", startedAt: start, completedAt: start + 2000 });
  const turn = (runId, outputTokens) => ({ id: `turn-${runId}`, runId, providerThreadId: "provider-thread", status: "completed",
    completedAt: 4000, turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens } });
  const old = run("old", 1, 1000), latest = run("latest", 2, 99000), receipt = turn(latest.id, 60);
  Object.assign(detail.projection, { runs: [latest], providerTurns: [receipt] });
  detail.hasMoreHistory = true; detail.snapshotSequence++;
  control.history = { projection: { thread: { id: threadId }, runs: [old, latest], providerTurns: [turn(old.id, 100), receipt] } };
  await page.evaluate(update);
  assert.equal(historyReads.length, 0);
  await page.click(".ir-hud", "hud");
  await page.waitFor("跨历史窗口的两轮均值只在主明细展示", () => ui("hud", ".ir-session-rate dd")?.textContent === "40" &&
    !ui("hud", ".ir-hud").textContent.includes("40 tok/s") && ui("hud", ".ir-hud [data-part=tps]").textContent === "0 tok/s");
  await page.click("[aria-controls=ir-throughput-help]", "hud");
  assert.equal(await page.evaluate(() => ui("hud", ".ir-rate-help .ir-rate-formula").innerText), "160 tokens ÷ 4 s = 40 tok/s");
  for (let i = 0; i < 2; i++) { detail.snapshotSequence++; await page.evaluate(update); }
  assert.equal(historyReads.length, 1);
  receipt.turnTokenUsage.usageStatus = "partial";
  detail.snapshotSequence++;
  await page.evaluate(update);
  await page.waitFor("部分回执缺失时只计入完整轮次", () => ui("hud", ".ir-session-rate dd > span")?.textContent === "50" &&
    ui("hud", ".ir-rate-coverage")?.textContent === "1/2 轮" && ui("hud", ".ir-rate-formula")?.textContent === "100 tokens ÷ 2 s = 50 tok/s");
  control.history.projection.providerTurns[0].turnTokenUsage.usageStatus = "partial";
  receipt.turnTokenUsage.usageStatus = "unavailable";
  detail.snapshotSequence++;
  await page.evaluate(update);
  await page.waitFor("所有轮次均无完整回执时显示缺数", () => ui("hud", ".ir-session-rate dd[data-missing]")?.textContent === "—");
}, { paired: true }));

test("a stopped conversation retains its recent throughput peak until the entire three-minute window expires", t => withChat(t, async (page, fixture) => {
  const end = Math.floor(Date.now() / 5000) * 5000 - 10000;
  const turn = fixture.detail.projection.providerTurns[0];
  Object.assign(turn, { startedAt: end - 5000, completedAt: end });
  turn.turnTokenUsage.outputTokens = 100;
  turn.runAttemptId = "attempt";
  fixture.detail.projection.runs = [{ id: "run", threadId: fixture.data.threads[0].id, ordinal: 1, status: "completed",
    providerThreadId: turn.providerThreadId, startedAt: turn.startedAt, completedAt: end }];
  fixture.detail.projection.attempts = [{ id: "attempt", runId: "run", providerThreadId: turn.providerThreadId, providerTurnId: turn.id }];
  fixture.detail.snapshotSequence++;
  await page.evaluate(update);
  await page.click(".ir-hud", "hud");
  await page.waitFor("停下后保留峰值和均值虚线", () => ui("hud", ".ir-spark-card").dataset.idle === "false" &&
    ui("hud", ".ir-current-rate dd").textContent === "0" && Number(ui("hud", ".ir-mean-rate dd").textContent) > 0 &&
    ui("hud", ".ir-spark-line").getBBox().height > 0 && ui("hud", ".ir-spark-mean").checkVisibility() &&
    ui("hud", ".ir-spark-axis").firstChild.textContent === "20");
  await page.evaluate(() => ui("hud", ".ir-spark-plot").focus());
  await page.press("Home");
  await page.waitFor("键盘可读第一个五秒区间", () => ui("hud", ".ir-spark-plot").ariaValueNow === "1" &&
    ui("hud", ".ir-spark-caption").textContent.includes("180–175 秒前"));
  await page.press("End");
  await page.waitFor("键盘可读最后一个五秒区间", () => ui("hud", ".ir-spark-plot").ariaValueNow === "36");
  await page.hover('[data-spark-point="35"]', "hud");
  await page.waitFor("悬停显示五秒区间速度", () => ui("hud", ".ir-spark-caption").textContent === "5–0 秒前 · 0 tok/s");
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 185000;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("整窗空闲时曲线归零，保留时间轴和会话均值", () => {
    const line = ui("hud", ".ir-spark-line"), box = line.getBBox();
    return ui("hud", ".ir-spark-empty").checkVisibility() && ui("hud", ".ir-spark-foot").checkVisibility() &&
      ui("hud", ".ir-spark-time").checkVisibility() && line.checkVisibility() && box.width > 0 && box.height === 0 &&
      box.y === Number(ui("hud", ".ir-spark-mean").getAttribute("y1")) &&
      ui("hud", ".ir-mean-rate dd").textContent === "0" && ui("hud", ".ir-session-rate dd").textContent === "20";
  });
}, { paired: true }));

async function verifyExpandedUsage(page, fixture, dual) {
  const account = fixture.quotas.demo_secondary;
  const pool = account.pools["claude-gpt"], weekly = pool.windows.find(item => item.id === "week");
  if (!dual) pool.windows = [weekly];
  for (const bucket of pool.windows) bucket.resetsAt = new Date(Date.now() + 3600000).toISOString();
  Object.assign(weekly, { remainingPercent: 0, usedPercent: 100 });
  account.checkedAt = new Date().toISOString();
  const end = Math.floor(Date.now() / 5000) * 5000 - 10000;
  const projection = fixture.detail.projection, turn = projection.providerTurns[0];
  Object.assign(turn, { startedAt: end - 5000, completedAt: end, runAttemptId: "attempt" });
  projection.runs = [{ id: "run", threadId: fixture.data.threads[0].id, ordinal: 1, status: "completed", providerThreadId: turn.providerThreadId,
    startedAt: turn.startedAt, completedAt: end }];
  projection.attempts = [{ id: "attempt", runId: "run", providerThreadId: turn.providerThreadId, providerTurnId: turn.id }];
  fixture.detail.snapshotSequence++;
  await page.evaluate(() => choose("demo_secondary", "Claude-opus"));
  await page.evaluate(update);
  await page.waitFor("周额度告急", () => ui("hud", '.ir-hud [data-part="week"][data-warning="critical"] b')?.textContent === "0%");
  // Leave the composer the full viewport width for the compact desktop layout.
  if (dual) await page.evaluate(() => {
    document.querySelector("aside").style.display = "none";
    document.querySelector("#root").style.gridTemplateColumns = "minmax(0,1fr)";
    // Reserve a classic scrollbar even on Macs configured to use overlay scrollbars.
    const style = document.createElement("style");
    style.textContent = ".ir-usage-detail { scrollbar-gutter: stable; } .ir-usage-detail::-webkit-scrollbar { width: 16px; }";
    ui("hud", ".ir-usage-detail").getRootNode().append(style);
  });
  await page.click(".ir-hud", "hud");
  const sizes = [[1280, 800], [1000, 781], [1000, 720], [1000, 650], [900, 600], [700, 500], [560, 600]];
  if (dual) sizes.push([800, 681], [480, 600]);
  for (const active of [true, false]) {
    if (!active) await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 185000;
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await page.waitFor("有输出和空闲时均可查看走势", active => ui("hud", ".ir-spark-grid").checkVisibility() &&
      (ui("hud", ".ir-spark-line").getBBox().height > 0) === active &&
      ui("hud", ".ir-spark-empty").checkVisibility() !== active, active);
    for (const [width, height] of sizes) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      const layout = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const panel = ui("hud", ".ir-detail"), box = panel.getBoundingClientRect(), button = panel.querySelector('[data-usage-entry="all"]');
        const rect = button.getBoundingClientRect(), root = panel.getRootNode();
        return { width: innerWidth, height: innerHeight, scroll: panel.scrollHeight - panel.clientHeight,
          horizontal: panel.scrollWidth - panel.clientWidth, top: box.top, bottom: box.bottom,
          footer: button.contains(root.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
          quotaWindows: panel.querySelectorAll(".ir-quota-window").length,
          expanded: [...panel.querySelectorAll(".ir-fold-toggle")].map(toggle => toggle.getAttribute("aria-expanded")),
          warning: panel.querySelector('.ir-quota-line[data-warning="critical"]')?.checkVisibility() };
      });
      assert.ok(layout.scroll <= 1 && layout.horizontal <= 1 && layout.top >= 7 && layout.bottom <= height - 7 &&
        layout.footer && layout.warning, JSON.stringify(layout));
      assert.deepEqual(layout.expanded, ["true", "true", "true"]);
      assert.equal(layout.quotaWindows, dual ? 2 : 1);
    }
  }
  await page.click('[data-usage-entry="all"]', "hud");
  await page.waitFor("底部入口可打开用量统计", () => ui("modal", ".ir-stats")?.checkVisibility());
}

for (const [lang, dual] of [["zh", false], ["en", true]]) {
  test(`expanded usage details keep the weekly warning and footer on screen with and without a recent curve (${lang}, ${dual ? "two windows" : "weekly only"})`,
    t => withChat(t, (page, fixture) => verifyExpandedUsage(page, fixture, dual), { paired: true, large: true, composition: true, preferences: { lang } }));
}

test("opening Usage details positions the toolbar using the translated quota notes", t => withChat(t, async page => {
  const bounds = await page.evaluate(async () => {
    const trigger = ui("hud", "button.ir-hud"), panel = ui("hud", ".ir-detail");
    trigger.click();
    const initial = panel.getBoundingClientRect();
    await Promise.resolve(); // The translation observer has delivered queued text changes.
    const localized = panel.getBoundingClientRect();
    return { initialHeight: initial.height, localizedHeight: localized.height, gap: trigger.getBoundingClientRect().top - localized.bottom };
  });
  assert.ok(bounds.initialHeight > 0);
  assert.equal(bounds.initialHeight, bounds.localizedHeight);
  assert.ok(Math.abs(bounds.gap - 6) <= 1, `gap above the composer ${bounds.gap}px`);
}, { preferences: { lang: "en" } }));

test("floating overlays and toolbar buttons opt out of desktop window drag regions", t => withChat(t, async page => {
  await page.click(".ir-hud", "hud");
  const regions = await page.evaluate(() => {
    const read = node => {
      const style = getComputedStyle(node);
      return style.appRegion || style.webkitAppRegion;
    };
    const panel = ui("hud", ".ir-detail");
    const buttons = [...panel.querySelectorAll(".ir-detail-head button")];
    const modal = ui("modal", ".ir-modal");
    const notice = ui("notices", ".ir-notice");
    return {
      panel: read(panel),
      buttons: buttons.map(read),
      modal: read(modal),
      notice: read(notice)
    };
  });
  assert.equal(regions.panel, "no-drag");
  assert.ok(regions.buttons.length >= 2 && regions.buttons.every(value => value === "no-drag"));
  assert.equal(regions.modal, "no-drag");
  assert.equal(regions.notice, "no-drag");
  await page.click(".ir-detail-head button:last-of-type", "hud");
  await page.waitFor("header gear opens settings modal", () => ui("modal", ".ir-modal")?.open === true);
}, { paired: true }));
