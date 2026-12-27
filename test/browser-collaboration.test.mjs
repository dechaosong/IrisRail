import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";
import { replyRow } from "./reply-usage-fixture.mjs";

const scope = "collaboration";
const update = () => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));

test("the direct discussion control only appends an editable, bounded instruction", t => withChat(t, async (page, f) => {
  await page.evaluate(() => {
    window.sent = 0;
    document.querySelector("#send").onclick = () => sent++;
  });
  await page.click(".ir-team-trigger", scope);
  const setting = '.ir-team-discussion select';
  assert.equal(await page.evaluate(() => ui("collaboration", ".ir-team-discussion select").value), "2");
  await page.evaluate(selector => {
    const control = ui("collaboration", selector);
    control.value = "1";
    control.dispatchEvent(new Event("change"));
  }, setting);
  await page.click(".ir-team-primary", scope);
  const prompt = await page.evaluate(() => document.querySelector("main textarea").value);
  assert.match(prompt, /t3_thread_send.*全组最多 1 轮.*独立会话只读验证/);
  assert.match(prompt, /质疑和回应沿用原事项及被评版本/);
  assert.equal(await page.evaluate(() => sent), 0);
  assert.deepEqual(f.commands, []);
}, { paired: true, preferences: { lang: "zh", collaboration: true } }));

test("collaboration starts off, mounts on demand and relinquishes its controls when disabled", t => withChat(t, async (page, f) => {
  const mounted = () => page.evaluate(() => !!ui("collaboration", ".ir-team-trigger"));
  const change = async expected => {
    await page.click(".ir-hud", "hud");
    await page.click('[aria-label="打开设置"]', "hud");
    assert.equal(await page.evaluate(() => ui("modal", "[data-setting=collaboration]").ariaChecked), String(!expected));
    await page.click("[data-setting=collaboration]", "modal");
    await page.press("Escape");
    await page.waitFor("preference applied", () => !!ui("collaboration", ".ir-team-trigger") ===
      JSON.parse(localStorage.getItem("irisrail.settings.v1")).collaboration);
    assert.equal(await mounted(), expected);
  };
  assert.equal(await mounted(), false);
  assert.ok(f.views.some(view => view.detailOnly));
  assert.ok(f.views.every(view => !Object.hasOwn(view, "includeCollaboration")));
  await change(true);
  await page.click(".ir-team-trigger", scope);
  await page.click('[aria-label="关闭"]', scope);
  await change(false);
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-irisrail-host^=collaboration]").length), 0);
  assert.equal(f.historyReads.length, 0);
}, { paired: true }));

test("the composer preserves the draft, stages an editable instruction and never dispatches", t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => {
    const input = document.querySelector("main textarea");
    input.value = "原本的中文草稿";
    window.sent = 0;
    document.querySelector("#send").onclick = () => sent++;
  });
  await page.click(".ir-team-trigger", scope);
  await page.click(".ir-team-trigger", scope);
  assert.ok(await page.evaluate(() => !ui("collaboration", ".ir-team-picker").matches(":popover-open")));
  await page.click(".ir-team-trigger", scope);
  await page.click('[aria-label="指定成员"]', scope);
  await page.click('[aria-label="代码实现"]', scope);
  assert.equal(await page.evaluate(() => ui("collaboration", "input[type=text]").value), "代码实现");
  await page.evaluate(() => {
    const input = ui("collaboration", "input[type=text]");
    input.value = "修复布局"; input.dispatchEvent(new Event("input"));
    const choose = (label, value) => {
      if (label.endsWith("模型")) {
        ui("collaboration", '.ir-team-select[aria-label="' + label + '"]').click();
        const options = ui("collaboration", ".ir-team-results").querySelectorAll(".ir-team-option");
        [...options].find(item => item.value === value).click();
        ui("collaboration", ".ir-model-apply").click();
        return;
      }
      const field = ui("collaboration", 'select[aria-label="' + label + '"]');
      field.value = value; field.dispatchEvent(new Event("change"));
    };
    choose("成员模型", JSON.stringify(["demo-primary", "m1"]));
    choose("验证模型", JSON.stringify(["demo_secondary", "gemini-fast"]));
    ui("collaboration", 'button[aria-label="已有会话"]').click();
    choose("已有会话", "prior");
    const options = ui("collaboration", 'select[aria-label="如何使用"]');
    if (options.value !== "read" || options.options[1].disabled) throw Error("expected reference by default");
    choose("如何使用", "send");
    const role = ui("collaboration", ".ir-team-picker").querySelectorAll("input[type=text]")[1];
    role.value = "复现"; role.dispatchEvent(new Event("input"));
  });
  await page.click('[aria-label="保存项目方案"]', scope);
  const plan = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith("irisrail.collaboration.v1:"));
    return [key, localStorage.getItem(key)];
  });
  assert.match(plan[0], /"a","project"/);
  assert.match(plan[1], /修复布局/);
  assert.doesNotMatch(plan[1], /prior|复现|原本的中文草稿/);
  await page.click(".ir-team-primary", scope);
  const draft = await page.evaluate(() => document.querySelector("main textarea").value);
  assert.match(draft, /^原本的中文草稿 【Iris 协作】/);
  assert.match(draft, /修复布局交给m1（demo-primary）/);
  assert.match(draft, /gemini-fast/);
  assert.match(draft, /原会话继续 t3-thread:\/\/v2\/a\/prior/);
  await page.click(".ir-team-trigger", scope);
  await page.click('[aria-label="指定成员"]', scope);
  await page.click('[aria-label="载入项目方案"]', scope);
  assert.equal(await page.evaluate(() => ui("collaboration", "input[type=text]").value), "修复布局");
  await page.click(".ir-team-primary", scope);
  assert.equal(await page.evaluate(() => document.querySelector("main textarea").value), draft);
  await page.press("Escape");
  assert.equal(await page.evaluate(() => sent), 0);
  assert.deepEqual(fixture.commands, []);
}, { paired: true, preferences: { collaboration: true }, threads: parent => {
  parent.runtimeMode = "auto";
  return [{ ...parent, id: "prior", title: "额度排查" }];
} }));

test("an existing rich editor chip and image survive visible insertion and native undo", t => withChat(t, async page => {
  await page.evaluate(() => {
    const textarea = document.querySelector("main textarea");
    const div = document.createElement("div");
    div.contentEditable = "true";
    div.innerHTML = '原文 <span contenteditable="false">已有引用</span><img alt="附件">';
    textarea.replaceWith(div);
    window.chip = div.firstElementChild;
  });
  await page.click(".ir-team-trigger", scope);
  await page.click(".ir-team-primary", scope);
  const read = () => page.evaluate(() => {
    const editor = document.querySelector("main [contenteditable=true]");
    return [editor.textContent, window.chip === editor.firstElementChild, !!editor.querySelector("img")];
  });
  const [text, same, attachment] = await read();
  assert.match(text, /^原文 已有引用.*Iris 协作/);
  assert.ok(same && attachment);
  await page.evaluate(() => document.execCommand("undo"));
  assert.deepEqual(await read(), ["原文 已有引用", true, true]);
}, { paired: true, preferences: { collaboration: true } }));

test("active parent and child requests stay visible together, then the native footer exposes distinct receipts on demand", t => withChat(t, async (page, f) => {
  const parent = f.data.threads[0];
  Object.assign(parent, { status: "running", activeRunId: "current", latestRunId: "current",
    pendingRuntimeRequest: { id: "ask", kind: "user_input" } });
  f.data.threads.push({ ...parent, parentThreadId: parent.id, relationshipToParent: "subagent", creationSource: "mcp",
    id: "child", activeRunId: "instance", pendingRuntimeRequest: { id: "permit", kind: "command" } });
  const task = { threadId: parent.id, childThreadId: "child", providerInstanceId: "demo-primary", model: "m1", status: "completed" };
  const projection = f.detail.projection;
  projection.runs = [{ id: "current", threadId: parent.id, status: "running" }];
  projection.messages = [{ role: "user", runId: "current", text: "【Iris 协作】请分工" }];
  projection.subagents = [
    { ...task, id: "old", title: "上轮", runId: "other" },
    { ...task, id: "A", title: "初验", runId: "current", result: "A 未通过" },
    { ...task, id: "B", title: "复验", runId: "current", status: "waiting" }];
  f.detail.snapshotSequence++; f.data.snapshotSequence++;
  await page.evaluate(update);
  await page.waitFor("两个真实请求", () => ui("collaboration-progress", "button[data-request=permit]") && !!ui("collaboration-progress", "button[data-request=ask]"));
  await page.click(".ir-team-toggle", "collaboration-progress");
  const summary = await page.evaluate(() => ui("collaboration-progress", ".ir-team-toggle").getRootNode().textContent);
  assert.match(summary, /复验/); assert.doesNotMatch(summary, /上轮|验收通过/);
  Object.assign(parent, { status: "completed", activeRunId: null, pendingRuntimeRequest: null });
  Object.assign(projection.runs[0], { status: "completed", completedAt: "2026-12-23T00:00:00Z" });
  projection.messages = [{ id: "final", runId: "current", role: "assistant", threadId: parent.id }];
  Object.assign(projection.subagents[2], { status: "completed", result: "B 复验结束" });
  f.control.history = f.detail;
  f.detail.snapshotSequence++; f.data.snapshotSequence++;
  await page.evaluate(html => document.querySelector("main").insertAdjacentHTML("afterbegin", html), replyRow("assistant-meta", "thread:1", "final"));
  await page.evaluate(update);
  await page.waitFor("完成后显示来源", () => !ui("collaboration-progress", "button") && !!ui("collaboration-record", "button"));
  assert.equal(f.historyReads.length, 0);
  await page.click(".ir-team-link", "collaboration-record");
  await page.waitFor("回执展开", () => !!ui("collaboration-record", ".ir-team-task"));
  await page.click(".ir-team-task", "collaboration-record");
  await page.waitFor("只看首次原答", () => ui("collaboration-record", ".ir-team-answer p")?.textContent === "A 未通过");
  await page.evaluate(() => ui("collaboration-record", ".ir-team-record").querySelectorAll(".ir-team-task")[1].click());
  assert.equal(await page.evaluate(() => ui("collaboration-record", ".ir-team-answer p").textContent), "B 复验结束");
  assert.equal(f.historyReads.length, 1);
}, { paired: true, preferences: { collaboration: true } }));

test("large projects can filter models and threads without sending or inheriting history", t => withChat(t, async (page, f) => {
  const models = f.config.providers[0].models;
  for (let i = 0; i < 50; i++) models.push({ slug: "test-" + i, name: "Verifier " + i });
  await page.evaluate(update);
  await page.waitFor("新增的模型", () => {
    const entry = ui("collaboration", ".ir-team-trigger");
    if (entry.getAttribute("aria-expanded") !== "true") entry.click();
    ui("collaboration", ".ir-team-select").click();
    const ready = ui("collaboration", ".ir-team-results").textContent.includes("Verifier 27");
    ui("collaboration", ".ir-model-back").click();
    if (ready) return true;
    ui("collaboration", 'button[aria-label="关闭"]').click();
    return false;
  });
  const filter = value => page.evaluate(value => {
    const search = ui("collaboration", ".ir-team-search");
    search.value = value;
    search.dispatchEvent(new Event("input"));
    return ui("collaboration", ".ir-team-results").childElementCount;
  }, value);
  await page.click(".ir-team-select", scope);
  assert.equal(await filter("verifier 47"), 1);
  await page.press("Enter");
  await page.click(".ir-team-select", scope);
  assert.deepEqual(await page.evaluate(() => {
    const row = ui("collaboration", '.ir-team-option[aria-pressed="true"]');
    return [JSON.parse(row.value), row.querySelector(".ir-team-grow").textContent];
  }), [["demo-primary", "test-47"], "Verifier 47"]);
  assert.equal(await filter("verifier 27"), 1);
  await page.press("Enter");
  await page.click('[aria-label="已有会话"]', scope);
  await page.click('.ir-team-select[aria-label="已有会话"]', scope);
  assert.equal(await filter("布局 28"), 1);
  await page.click(".ir-team-option", scope);
  await page.click(".ir-team-primary", scope);
  const draft = await page.evaluate(() => document.querySelector("main textarea").value);
  assert.match(draft, /test-27/);
  assert.match(draft, /仅供参考.*prior-28/);
  assert.doesNotMatch(draft, /原会话继续/);
  assert.equal(f.commands.length, 0);
}, { paired: true, preferences: { collaboration: true }, threads: parent => Array.from({ length: 30 }, (_, i) => ({ ...parent, id: "prior-" + i, title: "布局排查 " + i })) }));

test("tabs keep manual assignments and exclude them and resumed threads from the automatic draft", t => withChat(t, async page => {
  await page.click(".ir-team-trigger", scope);
  await page.click('[role=tab][aria-label="自动分工"]', scope);
  await page.press("ArrowRight");
  assert.equal(await page.evaluate(() => ui("collaboration", "[role=tab][aria-selected=true]").textContent), "指定成员");
  await page.click('[aria-label="资料调研"]', scope);
  await page.click('[aria-label="代码评审"]', scope);
  await page.click('[aria-label="＋ 自定义职责"]', scope);
  await page.evaluate(() => {
    const last = ui("collaboration", ".ir-team-members").querySelectorAll("input")[2];
    last.value = "定制成员"; last.dispatchEvent(new Event("input"));
    ui("collaboration", 'button[aria-label="已有会话"]').click();
    for (const [label, value] of [["已有会话", "prior"], ["如何使用", "send"]]) {
      const input = ui("collaboration", 'select[aria-label="' + label + '"]');
      input.value = value; input.dispatchEvent(new Event("change"));
    }
  });
  await page.click('[aria-label="自动分工"]', scope);
  assert.equal(await page.evaluate(() => !!ui("collaboration", 'input[type="text"]')), false);
  await page.click('[aria-label="指定成员"]', scope);
  assert.deepEqual(await page.evaluate(() => [...ui("collaboration", ".ir-team-members").querySelectorAll("input")].map(node => node.value)),
    ["资料调研", "代码评审", "定制成员"]);
  assert.equal(await page.evaluate(() => ui("collaboration", 'select[aria-label="如何使用"]').value), "send");
  await page.click('[aria-label="自动分工"]', scope);
  await page.click(".ir-team-primary", scope);
  const draft = await page.evaluate(() => document.querySelector("main textarea").value);
  assert.match(draft, /独立会话只读验证/);
  assert.doesNotMatch(draft, /资料调研|代码评审|定制成员|prior/);
}, { paired: true, preferences: { collaboration: true }, threads: parent => {
  parent.runtimeMode = "auto"; return [{ ...parent, id: "prior", title: "历史" }];
} }));

test("thread search pages results, searches the entire list and releases the closed popover", t => withChat(t, async page => {
  await page.click(".ir-team-trigger", scope);
  await page.click('button[aria-label="已有会话"]', scope);
  await page.click('.ir-team-select[aria-label="已有会话"]', scope);
  const count = () => page.evaluate(() => ui("collaboration", ".ir-team-results").querySelectorAll(".ir-team-option").length);
  assert.equal(await count(), 32);
  await page.click(".ir-team-more", scope);
  assert.equal(await count(), 64);
  await page.evaluate(() => {
    const input = ui("collaboration", ".ir-team-search");
    input.value = "prior-84"; input.dispatchEvent(new Event("input"));
  });
  assert.equal(await count(), 1);
  await page.click(".ir-team-option", scope);
  await page.click(".ir-team-primary", scope);
  await page.waitFor("面板释放", () => !ui("collaboration", ".ir-team-picker").childElementCount);
  assert.match(await page.evaluate(() => document.querySelector("main textarea").value), /prior-84/);
}, { paired: true, preferences: { collaboration: true }, threads: parent => Array.from({ length: 85 }, (_, i) => ({ ...parent, id: "prior-" + i, title: "主题 " + i })) }));

test("resizing across the narrow footer keeps the picker, editable roles and focused field", t => withChat(t, async page => {
  await page.resize(1030, 650);
  await page.click(".ir-team-trigger", scope);
  await page.evaluate(() => {
    const panel = ui("collaboration", ".ir-team-picker");
    panel.querySelectorAll("[role=tab]")[1].click();
    for (let i = 0; i < 5; i++) panel.querySelectorAll(".ir-team-presets button")[i].click();
    window.role = panel.querySelector(".ir-team-member input");
    role.focus();
  });
  for (const width of [320, 540, 1030, 320]) {
    await page.resize(width, 650);
    const state = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const panel = ui("collaboration", ".ir-team-picker"), rect = panel.getBoundingClientRect();
      return { open: panel.matches(":popover-open"), focused: panel.getRootNode().activeElement === window.role,
        count: panel.querySelectorAll(".ir-team-member").length,
        fits: rect.width > 0 && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        overflow: panel.scrollWidth - panel.clientWidth };
    });
    assert.deepEqual(state, { open: true, focused: true, count: 5, fits: true, overflow: 0 });
  }
  await page.press("Escape");
  await page.waitFor("trigger moves outside the compact footer after closing", () => {
    const entry = ui("collaboration", ".ir-team-trigger").getRootNode().host;
    return entry.nextElementSibling?.matches("[data-chat-composer-footer]") && entry.offsetWidth > 0;
  });
}, { paired: true, preferences: { collaboration: true, lang: "en" } }));

test("model picker respects provider favorites and per-assignment reasoning without changing host settings", t => withChat(t, async (page, f) => {
  const first = f.config.providers[0];
  Object.assign(first, { driver: "codex", displayName: "My Codex" });
  first.models[0].options = [
    { id: "reasoningEffort", values: ["medium", "high", "xhigh"], preferred: "medium" },
    { id: "serviceTier", values: ["default", "priority"], preferred: "default" }
  ];
  f.config.modelPreferences = { favorites: [JSON.stringify([first.instanceId, "m1"])] };
  await page.evaluate(update);
  await page.waitFor("favorite provider settings available", () => {
    const entry = ui("collaboration", ".ir-team-trigger");
    if (entry.getAttribute("aria-expanded") !== "true") entry.click();
    ui("collaboration", ".ir-team-review .ir-team-select").click();
    if (ui("collaboration", ".ir-model-setting")) return true;
    ui("collaboration", ".ir-model-back").click();
    ui("collaboration", 'button[aria-label="关闭"]').click();
    return false;
  });
  assert.equal(await page.evaluate(() => ui("collaboration", ".ir-team-results").childElementCount), 1);
  await page.click('.ir-model-tab[aria-label="全部模型"]', scope);
  assert.equal(await page.evaluate(() => ui("collaboration", ".ir-team-results").childElementCount), 4);
  await page.click('.ir-model-setting[value="xhigh"]', scope);
  await page.click('.ir-model-setting[value="priority"]', scope);
  for (const width of [320, 510, 920]) {
    await page.resize(width);
    assert.ok(await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const panel = ui("collaboration", ".ir-team-picker"), rect = panel.getBoundingClientRect();
      return panel.matches(":popover-open") && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
        panel.scrollWidth === panel.clientWidth && panel.querySelector('.ir-model-setting[value="priority"]').getAttribute("aria-pressed") === "true";
    }));
  }
  await page.click(".ir-model-apply", scope);
  assert.match(await page.evaluate(() => ui("collaboration", ".ir-team-review .ir-team-select").textContent), /Extra High.*Fast/);
  await page.click(".ir-team-review .ir-team-select", scope);
  await page.click('.ir-model-setting[value="medium"]', scope);
  await page.press("Escape");
  assert.equal(await page.evaluate(() => document.querySelector("main textarea").value), "");
  await page.click(".ir-team-primary", scope);
  assert.match(await page.evaluate(() => document.querySelector("main textarea").value), /m1（demo-primary，reasoningEffort=xhigh，serviceTier=priority）/);
  assert.deepEqual(f.commands, []);
}, { paired: true, preferences: { collaboration: true } }));
