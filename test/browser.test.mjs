import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";

const timeout = 30000;
const hud = 'button[aria-haspopup="dialog"]', gear = '[aria-label="打开设置"]';
const switchFor = name => `[role="switch"][aria-label="${name}"]`;

test("Edge fits five inline metrics at 28px and yields to the model, voice and send controls in order", { timeout }, t => withChat(t, async page => {
  const initial = await page.evaluate(() => {
    const controls = document.querySelector('[data-chat-composer-footer] [data-chat-composer-actions="right"] > [data-chat-composer-footer-controls]');
    const host = document.querySelector('[data-irisrail-host="hud"]'), summary = ui("hud", ".ir-hud");
    const children = [...summary.children], rects = children.map(node => node.getBoundingClientRect());
    return { installed: document.querySelectorAll("body > #irisrail-root").length, mounted: controls.nextElementSibling === host && host.nextElementSibling.id === "voice",
      text: children.map(node => node.textContent), gaps: rects.slice(1).map((rect, index) => rect.left - rects[index].right),
      centered: rects.every(rect => Math.abs(rect.top + rect.height / 2 - (rects[0].top + rects[0].height / 2)) < 1),
      height: summary.getBoundingClientRect().height,
      insideGroup: controls.getBoundingClientRect().right <= host.getBoundingClientRect().left &&
        host.getBoundingClientRect().right <= host.nextElementSibling.getBoundingClientRect().left };
  });
  assert.deepEqual(initial, { installed: 1, mounted: true, text: ["5h67%", "·", "周59%", "·", "缓存84.4%", "·", "58 tok/s", "·", "35%"],
    gaps: Array(8).fill(8), centered: true, height: 28, insideGroup: true });
  const steps = new Set();
  for (const width of [1000, 840, 800, 760, 720, 680, 650, 620, 590, 560, 530, 510, 470]) {
    await page.resize(width);
    steps.add(await page.evaluate(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const summary = ui("hud", ".ir-hud");
      return summary.hidden ? "" : [...summary.querySelectorAll("[data-part]")].map(node => node.dataset.part).join(",");
    }));
    assert.deepEqual(await page.evaluate(() => ["model", "voice", "send"].map(id => {
      const rect = document.getElementById(id).getBoundingClientRect();
      return rect.right <= innerWidth && rect.left >= 0 && rect.width;
    })), [112, 32, 32]);
  }
  assert.deepEqual([...steps], ["five,week,cache,tps,context", "five,week,cache,context", "five,week,context", "week,context", "context", ""]);
  await page.resize(1000);
  await page.waitFor("恢复宽屏仪表", () => !ui("hud", ".ir-hud").hidden && ui("hud", '.ir-hud:not(.ir-probe) [data-part="tps"]')?.offsetWidth > 0);
  await page.click(hud, "hud");
  const detail = await page.evaluate(() => {
    const panel = ui("hud", '[role="dialog"]'), head = panel.querySelector("header"), gear = head.querySelector('[aria-label="打开设置"]');
    const rect = head.getBoundingClientRect(), button = gear.getBoundingClientRect();
    return { open: panel.matches(":popover-open"), glass: getComputedStyle(panel).backdropFilter,
      topRight: Math.abs(rect.right - button.right) < 1 && Math.abs(rect.top - button.top) < 2,
      text: panel.textContent };
  });
  assert.ok(detail.open && detail.topRight);
  assert.match(detail.glass, /blur\([1-9]/);
  assert.match(detail.text, /35 \/ 100 tokens/);
  assert.match(detail.text, /剩余 59%/);
  assert.match(detail.text, /分后重置/);
  for (const label of ["未缓存输入", "缓存读取", "缓存写入", "输出"]) assert.ok(detail.text.includes(label));
  await page.press("Escape");
  assert.ok(await page.evaluate(() => !ui("hud", '[role="dialog"]').matches(":popover-open") &&
    ui("hud", ".ir-hud").matches(":focus")));
  await page.click(hud, "hud");
  await page.click("textarea", null, { x: 10, y: 10 });
  assert.ok(await page.evaluate(() => !ui("hud", '[role="dialog"]').matches(":popover-open") && document.activeElement.matches("textarea")));
}));

test("Edge keeps modal and Appearance settings in sync and returns keyboard focus", { timeout }, t => withChat(t, async page => {
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  assert.ok(await page.evaluate(() => {
    const dialog = ui("modal", "dialog"), rect = dialog.getBoundingClientRect();
    return dialog.matches(":modal") && dialog.querySelector('[aria-label="关闭设置"]').matches(":focus") &&
      Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 1 && Math.abs(rect.top + rect.height / 2 - innerHeight / 2) < 1;
  }));
  await page.click('[role="radio"][aria-label="完整增强"]', "modal");
  await page.press("ArrowRight");
  assert.ok(await page.evaluate(() => {
    const group = ui("modal", '[role="radiogroup"][aria-label="场景预设"]'), selected = group.querySelector('[aria-checked="true"]');
    return selected.textContent === "专注极简" && selected.matches(":focus") && selected.tabIndex === 0 &&
      [...group.querySelectorAll('[aria-checked="false"]')].every(node => node.tabIndex === -1) &&
      parseFloat(getComputedStyle(selected).borderRadius) >= selected.offsetHeight / 2;
  }));
  await page.click('[role="tab"][aria-label="输入框底部"]', "modal");
  await page.press("ArrowRight");
  await page.press("Tab");
  const status = switchFor("会话状态色条");
  assert.ok(await page.evaluate(status => ui("modal", status).matches(":focus"), status));
  await page.press(" ");
  assert.ok(await page.evaluate(status => ui("modal", status).getAttribute("aria-checked") === "false" &&
    !document.querySelector("#live").hasAttribute("data-irisrail-state"), status));
  await page.press("Escape");
  await page.waitFor("设置焦点归还齿轮", gear => !ui("modal", "dialog").open && ui("hud", gear).matches(":focus"), gear);
  await page.press("Escape");
  assert.ok(await page.evaluate(() => ui("hud", ".ir-hud").matches(":focus")));

  await page.click("#go-settings");
  await page.waitFor("外观页末尾设置卡", () => location.pathname === "/settings/appearance" &&
    document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement.lastElementChild.dataset.irisrailHost === "settings");
  await page.click('[role="tab"][aria-label="会话侧栏"]', "settings");
  assert.equal(await page.evaluate(status => ui("settings", status).getAttribute("aria-checked"), status), "false");
  await page.click(status, "settings");
  assert.ok(await page.evaluate(status => ["settings", "modal"].every(kind => ui(kind, status).getAttribute("aria-checked") === "true") &&
    document.querySelector("#live").dataset.irisrailState === "completed-unread", status));
  await page.click('[role="tab"][aria-label="套餐配额"]', "settings");
  await page.click('[role="radio"][aria-label="剩余百分比"]', "settings");
  await page.press("End");
  assert.ok(await page.evaluate(() => ui("settings", '[aria-label="已用百分比"]').matches(':focus[aria-checked="true"]') &&
    ui("modal", '[aria-label="已用百分比"]').getAttribute("aria-checked") === "true"));
  await page.click("#go-chat");
  await page.waitFor("返回会话后的已用周额度", () => ui("hud", ".ir-hud")?.textContent.includes("周41%") &&
    !document.querySelector('[data-irisrail-host="settings"]'));
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  assert.ok(await page.evaluate(status => ui("modal", "dialog").matches(":modal") &&
    ui("modal", status).getAttribute("aria-checked") === "true" && ui("modal", '[aria-label="已用百分比"]').getAttribute("aria-checked") === "true", status));
}));

test("Edge keeps the starred rail in sidebar flow and shows icon actions only on real rows", { timeout }, t => withChat(t, async page => {
  const initial = await page.evaluate(() => {
    const row = document.querySelector("#live"), rail = document.querySelector('[data-irisrail-host="rail"]');
    const area = document.querySelector('[data-slot="scroll-area"]'), stripe = getComputedStyle(row, "::before");
    return { empty: rail.hidden && rail.offsetHeight === 0, mounted: rail.nextElementSibling === area,
      areaTop: area.getBoundingClientRect().top, stripe: [stripe.width, stripe.backgroundColor],
      time: ui("row", ".ir-elapsed").innerText, resting: ui("row", ".ir-elapsed").offsetWidth > 0 && !ui("row", '[role="toolbar"]').offsetWidth,
      clonesClean: [...document.querySelectorAll("[inert] li, li[inert]")].every(clone => !clone.hasAttribute("data-irisrail-state") &&
        !clone.hasAttribute("data-irisrail-duration") && !clone.querySelector("[data-irisrail-host]") && getComputedStyle(clone, "::before").content === "none") };
  });
  assert.ok(initial.empty && initial.mounted && initial.resting && initial.clonesClean);
  assert.deepEqual(initial.stripe, ["2.5px", "rgb(0, 166, 83)"]);
  assert.equal(initial.time, "2m 00s");
  assert.deepEqual(await page.evaluate(() => {
    const row = document.querySelector("#live"), clone = row.cloneNode(true);
    clone.removeAttribute("id"); clone.inert = true; row.after(clone);
    const styles = [getComputedStyle(clone, "::before").content, getComputedStyle(clone.firstElementChild).backgroundImage,
      getComputedStyle(clone.querySelector('[data-irisrail-host="row"]')).display];
    clone.remove();
    return styles;
  }), ["none", "none", "none"]);
  await page.hover("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => {
    const bar = ui("row", '[role="toolbar"]');
    const visible = [...bar.querySelectorAll("button")].filter(button => button.offsetWidth);
    return bar.offsetWidth > 0 && !ui("row", ".ir-elapsed").offsetWidth && visible.length >= 2 &&
      visible.every(button => !button.textContent.trim() && button.getAttribute("aria-label") && button.querySelector('svg[aria-hidden="true"]'));
  }));
  await page.click('[role="toolbar"] [aria-label="收藏到导轨"]', "row");
  assert.ok(await page.evaluate(top => {
    const rail = document.querySelector('[data-irisrail-host="rail"]'), area = rail.nextElementSibling;
    return JSON.parse(localStorage.getItem("irisrail.starred.v1"))[0].key === "a:thread:1" &&
      rail.offsetHeight > 0 && getComputedStyle(rail).position === "static" && area.getBoundingClientRect().top > top &&
      rail.getBoundingClientRect().bottom <= area.getBoundingClientRect().top;
  }, initial.areaTop));
  await page.click('[aria-label="展开或折叠收藏导轨"]', "rail");
  await page.evaluate(() => {
    for (const row of document.querySelectorAll("[data-sidebar-row]")) row.addEventListener("click", () => { row.dataset.clicked = "yes"; });
  });
  await page.click("[data-star] button", "rail");
  assert.ok(await page.evaluate(() => document.querySelectorAll('[data-clicked="yes"]').length === 1 &&
    document.querySelector("#live [data-sidebar-row]").dataset.clicked === "yes" && ui("rail", ".ir-time").textContent === "2m 00s"));
  await page.evaluate(() => {
    window.addEventListener("keydown", event => {
      if (event.key !== "k" || !(event.metaKey || event.ctrlKey)) return;
      const menu = document.createElement("div"); menu.dataset.commandPalette = "true";
      menu.innerHTML = '<button data-slot="command-item">Archive thread</button><button data-slot="command-item"><svg class="lucide-archive"></svg>Archive thread</button>';
      menu.addEventListener("click", event => {
        document.body.dataset.archive = event.target.querySelector("svg") ? "confirmed" : "wrong";
        menu.remove();
      });
      document.body.append(menu);
    });
  });
  await page.hover("#live [data-sidebar-row]");
  await page.click('[role="toolbar"] [aria-label="归档会话"]', "row");
  await page.waitFor("原生归档命令", () => document.body.dataset.archive === "confirmed");
}));

test("paired open card archives once, offers undo before draft navigation and restores the original route", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => {
    window.events = [];
    document.addEventListener("contextmenu", () => events.push("contextmenu"), true);
    window.confirm = () => { events.push("confirm"); return false; };
    document.addEventListener("irisrail:open-draft:v1", () => events.push(ui("notices", ".ir-notice").textContent));
  });
  await page.hover("#live [data-sidebar-row]");
  await page.click('[role="toolbar"] [aria-label="归档会话"]', "row");
  await page.waitFor("归档后打开同项目草稿并显示撤销", () => location.pathname === "/draft/new" && !ui("notices", ".ir-notice").hidden);
  assert.deepEqual(await page.evaluate(() => events), ["已归档会话撤销×"]);
  assert.deepEqual(fixture.commands.map(command => [command.type, command.threadId]), [["thread.archive", "thread:1"]]);
  await page.click('[aria-label="撤销归档"]', "notices");
  await page.waitFor("撤销恢复原会话", () => location.pathname === "/a/thread%3A1" && ui("notices", ".ir-notice").textContent.includes("已恢复会话"));
  assert.deepEqual(fixture.commands.map(command => command.type), ["thread.archive", "thread.unarchive"]);
}, { paired: true }));

test("drafts and unsent model switches change instance quotas and warning colors in the same render", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.click(hud, "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-detail").textContent), /Codex · Pro 套餐.*可用点数19,632/);
  await page.click('[aria-label="刷新配额"]', "hud");
  await page.waitFor("刷新按钮恢复", () => !ui("hud", '[aria-label="刷新配额"]').disabled);
  assert.deepEqual(fixture.refreshes, [{ environmentId: "a", instanceId: "demo-primary" }]);
  const choose = (id, model) => page.evaluate((id, model) => {
    choose(id, model, false);
    const summary = ui("hud", ".ir-hud");
    return { quotas: [...summary.querySelectorAll('[data-part="week"],[data-part="five"]')].map(node => [node.textContent, getComputedStyle(node.querySelector("b")).color]),
      detail: ui("hud", ".ir-detail").textContent, selection: JSON.parse(document.documentElement.dataset.irisrailSelection) };
  }, id, model);
  const normal = await choose("antigravity", "gemini-pro");
  assert.equal(normal.quotas[1][0], "周75%");
  assert.deepEqual(normal.selection, { environmentId: "a", instanceId: "antigravity", model: "gemini-pro" });
  assert.equal((await choose("demo_secondary", "orchestrator")).quotas[1][0], "周43%");
  const thirdParty = await choose("demo_secondary", "Claude-opus");
  assert.deepEqual(thirdParty.quotas, [["5h20%", "rgb(245, 158, 11)"], ["周5%", "rgb(239, 68, 68)"]]);
  assert.match(thirdParty.detail, /Claude \/ GPT 模型.*每周限额剩余 5%.*同账号 · Gemini 模型.*周 剩余 43%/);
  await page.click(gear, "hud"); await page.click('[aria-label="套餐配额"]', "modal");
  await page.click('[aria-label="已用百分比"]', "modal"); await page.click('[aria-label="仅主窗口"]', "modal");
  assert.deepEqual(await page.evaluate(() => {
    const summary = ui("hud", ".ir-hud"), week = summary.querySelector('[data-part="week"]');
    return [week.textContent, getComputedStyle(week.querySelector("b")).color, !!summary.querySelector('[data-part="five"]'), ui("modal", ".ir-accounts").textContent.includes("代理账号")];
  }), ["周95%", "rgb(239, 68, 68)", false, true]);
  await page.click('[aria-label="剩余百分比"]', "modal"); await page.click('[aria-label="5h + 周双显"]', "modal"); await page.press("Escape");
  assert.deepEqual((await choose("sample-proxy", "gpt")).quotas, []);
  await page.press("Escape");
  await page.click("#new-thread");
  await page.waitFor("草稿页绑定本项目环境与默认实例", () => location.pathname === "/draft/new" &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%" && !ui("hud", '.ir-hud [data-part="context"]'));
  assert.ok(fixture.views.some(view => view.environmentId === "a" && view.threadId === null));
  assert.equal((await choose("demo_secondary", "GPT-other")).quotas[1][0], "周5%");
  assert.deepEqual((await choose("sample-proxy", "gpt")).quotas, []);
}, { paired: true }));

test("same-window persisted composer writes project only identifiers when the live store is unavailable", { timeout }, t => withChat(t, async page => {
  const observed = await page.evaluate(() => {
    const key = "t3code:composer-drafts:v1", state = JSON.parse(localStorage.getItem(key)).state;
    state.draftsByThreadKey["a:thread:1"] = { prompt: "synthetic private draft", activeProvider: "demo_secondary", modelSelectionExplicit: true,
      modelSelectionByProvider: { demo_secondary: { instanceId: "demo_secondary", model: "claude-small" } } };
    localStorage.setItem(key, JSON.stringify({ version: 9, state }));
    const result = [ui("hud", ".ir-hud").textContent, JSON.parse(document.documentElement.dataset.irisrailSelection)];
    localStorage.removeItem(key); result.push(ui("hud", ".ir-hud").textContent); return result;
  });
  assert.match(observed[0], /周5%/); assert.deepEqual(observed[1], { environmentId: "a", instanceId: "demo_secondary", model: "claude-small" });
  assert.match(observed[2], /周89%/);
}, { paired: true, liveStore: false }));

test("disconnected desktop archive points to pairing without opening a menu or dispatching a command", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => {
    window.fixtureConnected = false; window.menuEvents = [];
    document.addEventListener("contextmenu", () => menuEvents.push("contextmenu"), true);
    window.addEventListener("keydown", event => { if (event.key === "k") menuEvents.push("palette"); });
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.hover("#live [data-sidebar-row]"); await page.click('[role="toolbar"] [aria-label="归档会话"]', "row");
  assert.match(await page.evaluate(() => ui("notices", ".ir-notice").textContent), /请先在 IrisRail 设置中连接本机 T3/);
  assert.deepEqual(await page.evaluate(() => menuEvents), []); assert.deepEqual(fixture.commands, []);
}, { paired: true }));

test("compact token counts preserve exact titles and /compact only fills an empty visible composer", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.click(hud, "hud");
  const counts = await page.evaluate(() => {
    const panel = ui("hud", ".ir-detail"), primary = panel.querySelector(".ir-metric-value"), read = [...panel.querySelectorAll("dd")];
    return [primary.textContent, primary.title, read.map(node => [node.textContent, node.title]), !!panel.querySelector('[aria-label="填入 /compact"]')];
  });
  assert.deepEqual(counts, ["488k / 1,049k tokens", "487,623 / 1,048,576 tokens", [["139k", "139,000"], ["29.7M", "29,700,000"], ["7.2k", "7,200"], ["58", "58"]], false]);
  fixture.detail.projection.providerThreads[0].contextUsage.usedTokens = 800000;
  await page.evaluate(() => { window.sent = 0; document.querySelector("#send").onclick = () => sent++; window.dispatchEvent(new Event("focus")); });
  const fill = '[aria-label="填入 /compact"]';
  await page.waitFor("高占用快捷操作", selector => !!ui("hud", selector), fill);
  await page.evaluate(() => { document.querySelector("textarea").value = "保留这段草稿"; });
  await page.click(fill, "hud");
  assert.deepEqual(await page.evaluate(() => [document.querySelector("textarea").value, ui("notices", ".ir-notice").textContent, sent]),
    ["保留这段草稿", "输入框已有草稿，请先清空或发送×", 0]);
  await page.evaluate(() => { const input = document.querySelector("textarea"); input.value = ""; window.edited = []; input.oninput = () => edited.push(input.value); });
  await page.click(fill, "hud");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.value, edited, sent]), ["/compact", ["/compact"], 0]);
  await page.evaluate(() => {
    const editor = document.createElement("div"); editor.contentEditable = "true"; editor.setAttribute("role", "textbox");
    editor.style.minHeight = "30px"; editor.innerHTML = "<p><br></p>"; document.querySelector("textarea").replaceWith(editor);
    editor.oninput = () => edited.push(editor.textContent);
  });
  await page.click(hud, "hud"); await page.click(fill, "hud");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.textContent, edited, sent]), ["/compact", ["/compact", "/compact"], 0]);
  assert.deepEqual(fixture.commands, []);
}, { paired: true, large: true }));

test("sidebar gives native running timers room and hides only the local machine without shifting badges", { timeout }, t => withChat(t, async (page, fixture) => {
  const machine = () => page.evaluate(() => [...document.querySelectorAll("#live, #remote")].map(row => {
    const [icon, name, badge, diff] = row.querySelector(".mt-0\\.5").children;
    return [getComputedStyle(icon).display, getComputedStyle(name).visibility, name.textContent, badge.offsetLeft, diff.offsetLeft];
  }));
  const before = await machine(); assert.deepEqual(before[0].slice(0, 3), ["none", "hidden", "MacBook Pro"]);
  assert.equal(before[1][1], "visible"); assert.equal(before[1][2], "Remote Linux");
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  await page.click(switchFor("隐藏本机设备名"), "modal");
  const after = await machine(); assert.equal(after[0][1], "visible"); assert.deepEqual(after[0].slice(3), before[0].slice(3)); assert.deepEqual(after[1], before[1]);
  await page.press("Escape"); await page.press("Escape");
  const thread = fixture.data.threads[0]; thread.status = "running"; thread.activityRunStartedAt = Date.now() - 465000;
  await page.evaluate(() => {
    document.querySelector('#live [class~="group/sidebar-status-slot"]').innerHTML = '运行中 <span aria-hidden="true"><b class="tabular-nums">33 分钟</b></span>';
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitFor("原生计时清空增强耗时", () => document.querySelector("#live").dataset.irisrailState === "running" &&
    !document.querySelector("#live").hasAttribute("data-irisrail-duration") && ui("row", ".ir-elapsed").textContent === "");
  await page.evaluate(() => { document.querySelector('#live [class~="group/sidebar-status-slot"]').textContent = "运行中"; });
  await page.waitFor("只有运行标签时补充秒数", () => /^7m 4\ds$/.test(ui("row", ".ir-elapsed").textContent));
  thread.status = "completed"; thread.latestRunStartedAt = 10000; thread.latestRunCompletedAt = 650000;
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
  await page.waitFor("完成后显示总耗时", () => ui("row", ".ir-elapsed").textContent === "10m 40s");
}, { paired: true }));
