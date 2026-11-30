import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";
import { bounded } from "./fixtures.mjs";
import { setTimeout as delay } from "node:timers/promises";

const timeout = 30000;
const hud = 'button[aria-haspopup="dialog"]', gear = '[aria-label="打开设置"]';
const moreAction = '[data-action="more"]';
async function openRowActions(page, id = "live") {
  await page.hover(`#${id} [data-sidebar-row]`);
  const center = await page.evaluate((id, selector) => {
    const node = document.querySelector(`#${id} [data-irisrail-host=row]`).shadowRoot.querySelector(selector);
    const box = node.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  }, id, moreAction);
  await page.mouse("mouseMoved", ...center);
  await page.waitFor("快捷操作条完全展开", id => {
    const strip = document.querySelector(`#${id} [data-irisrail-host=row]`).shadowRoot.querySelector(".ir-action-strip");
    return getComputedStyle(strip).visibility === "visible" && parseFloat(getComputedStyle(strip).maxWidth) >= 79;
  }, id);
}
async function clickRowAction(page, selector) {
  await openRowActions(page);
  await page.click(selector, "row");
}
const switchFor = name => `[role="switch"][aria-label="${name}"]`;

test("Edge defaults to one quota window and fits five inline metrics at 28px and yields to the model, voice and send controls in order", { timeout }, t => withChat(t, async page => {
  assert.equal(await page.evaluate(() => document.querySelector("#irisrail-root").dataset.version), "0.8.0");
  assert.deepEqual(await page.evaluate(() => [...ui("hud", ".ir-hud").querySelectorAll("[data-part]")].map(node => node.dataset.part)), ["week", "cache", "tps", "context"]);
  await page.click(hud, "hud"); await page.click(gear, "hud");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-version").textContent), "v0.8.0");
  await page.click('[role="tab"][aria-label="套餐配额"]', "modal");
  await page.click('[aria-label="5h + 周"]', "modal"); await page.press("Escape"); await page.press("Escape");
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
  assert.match(detail.text, /剩余 67%重置于/);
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

test("Edge shows floating glass row icon actions only on real rows without an inbox bar", { timeout }, t => withChat(t, async page => {
  const initial = await page.evaluate(() => {
    const row = document.querySelector("#live"), inbox = document.querySelector('[data-irisrail-host="inbox"]');
    const stripe = getComputedStyle(row.querySelector("[data-sidebar-row]"), "::before");
    return { noInbox: inbox === null, stripe: [stripe.width, stripe.backgroundColor],
      resting: !row.hasAttribute("data-irisrail-duration") && !ui("row", ".ir-elapsed") && !ui("row", '[role="toolbar"]').offsetWidth,
      clonesClean: [...document.querySelectorAll("[inert] li, li[inert]")].every(clone => !clone.hasAttribute("data-irisrail-state") &&
        !clone.hasAttribute("data-irisrail-duration") && !clone.querySelector("[data-irisrail-host]") && getComputedStyle(clone.querySelector("[data-sidebar-row]"), "::before").content === "none") };
  });
  assert.ok(initial.noInbox && initial.resting && initial.clonesClean);
  assert.deepEqual(initial.stripe, ["3px", "rgb(16, 185, 129)"]);
  assert.deepEqual(await page.evaluate(() => {
    const row = document.querySelector("#live"), clone = row.cloneNode(true);
    clone.removeAttribute("id"); clone.inert = true; row.after(clone);
    const styles = [getComputedStyle(clone.querySelector("[data-sidebar-row]"), "::before").content, getComputedStyle(clone.firstElementChild).backgroundImage,
      getComputedStyle(clone.querySelector('[data-irisrail-host="row"]')).display];
    clone.remove();
    return styles;
  }), ["none", "none", "none"]);
  await page.hover("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => {
    const bar = ui("row", '[role="toolbar"]'), barStyle = getComputedStyle(bar);
    const unreadSvg = bar.querySelector('[data-action="unread"] svg');
    const collapsed = bar.querySelector(".ir-action-strip");
    return bar.offsetWidth === 20 && bar.offsetHeight === 20 && barStyle.position === "absolute" &&
      barStyle.backdropFilter === "blur(12px)" && getComputedStyle(collapsed).visibility === "hidden" &&
      Boolean(unreadSvg?.querySelector("path")) && Boolean(unreadSvg?.querySelector("circle")) && !ui("row", ".ir-elapsed");
  }));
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
  await clickRowAction(page, '[role="toolbar"] [aria-label="归档会话"]');
  await page.waitFor("原生归档命令", () => document.body.dataset.archive === "confirmed");
}));

test("Edge gates sidebar actions, drag handles and native menu additions with the parent and child switches", { timeout }, t => withChat(t, async (page, fixture) => {
  fixture.data.threads[0].lastVisitedAt = "2026-11-29T22:00:00Z";
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("已读会话可标为未读", () => document.querySelector("#live").dataset.irisrailState === "idle");
  await page.evaluate(addSidebarRows, [
    ["actions-a", "folder", "folder:action-fixture"], ["actions-b", "folder", "folder:action-fixture"],
    ["single-action", "folder", "folder:one-thread"]
  ]);
  await page.evaluate(() => {
    window.rowActions = id => document.getElementById(id).querySelector("[data-irisrail-host=row]");
    for (const id of ["actions-a", "live"]) document.getElementById(id).firstElementChild.addEventListener("contextmenu", event => {
      event.preventDefault();
      document.querySelector('[role="menu"]')?.remove();
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      menu.style.cssText = "position:fixed;left:30px;top:136px;background:white;z-index:5000";
      menu.innerHTML = '<button role="menuitem">Native item</button>';
      document.body.append(menu);
    });
  });
  const parent = switchFor("更多会话操作 (⋯)"), tab = '[role="tab"][aria-label="会话侧栏"]';
  const names = ["拖动调整顺序", "归档会话", "标为未读", "导出 Markdown"];
  async function settings() {
    await page.click(hud, "hud");
    await page.click(gear, "hud");
    await page.click(tab, "modal");
  }
  async function close() { await page.press("Escape"); await page.press("Escape"); }
  const state = () => page.evaluate(() => {
    const host = rowActions("actions-a"), bar = host.shadowRoot.querySelector(".ir-row-actions");
    return [host.dataset.actions, bar.checkVisibility(), ...["grip", "archive", "unread", "export"].map(name =>
      !bar.querySelector(`[data-action=${name}]`).hidden)];
  });
  await page.hover("#actions-a [data-sidebar-row]");
  assert.deepEqual(await state(), ["true", true, true, true, true, false]);
  await page.contextmenu("#live [data-sidebar-row]");
  await page.waitFor("默认原生菜单仅添加标为未读", () => document.querySelector("[data-irisrail-menu]")?.textContent === "标为未读");
  await page.evaluate(() => document.querySelector('[role="menu"]').remove());
  await settings();
  assert.deepEqual(await page.evaluate(() => [...ui("modal", ".ir-sub-settings").querySelectorAll("[role=switch]")]
    .map(button => button.getAttribute("aria-checked"))), ["true", "true", "true", "false"]);
  await page.click(switchFor(names[3]), "modal");
  await page.click(parent, "modal");
  assert.ok(await page.evaluate(() => [...ui("modal", ".ir-sub-settings").querySelectorAll("[role=switch]")]
    .every(button => button.disabled && button.getAttribute("aria-checked") === "true")));
  await close();
  await page.hover("#actions-a [data-sidebar-row]");
  await page.evaluate(() => document.querySelector("#actions-a [data-sidebar-row]").focus());
  await page.press("ArrowDown", 1);
  assert.ok(await page.evaluate(() => !rowActions("actions-a") && !document.querySelector(".ir-row-drop") &&
    rowActions("live").dataset.actions === "false" && !rowActions("live").shadowRoot.querySelector(".ir-row-actions").checkVisibility()));
  await page.contextmenu("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => !document.querySelector("[data-irisrail-menu]")));
  await page.evaluate(() => document.querySelector('[role="menu"]').remove());

  await settings();
  await page.click(parent, "modal");
  for (const name of names.slice(0, 3)) await page.click(switchFor(name), "modal");
  await close();
  await page.hover("#actions-a [data-sidebar-row]");
  assert.deepEqual(await state(), ["true", true, false, false, false, true]);
  await page.contextmenu("#live [data-sidebar-row]");
  await page.waitFor("原生菜单仅添加导出", () => document.querySelector("[data-irisrail-menu]")?.textContent === "导出 Markdown");
  await page.evaluate(() => document.querySelector('[role="menu"]').remove());

  await settings();
  await page.click(switchFor(names[3]), "modal");
  await close();
  await page.hover("#actions-a [data-sidebar-row]");
  assert.deepEqual(await state(), ["false", false, false, false, false, false]);
  await settings();
  await page.click(switchFor(names[0]), "modal");
  await close();
  await page.hover("#actions-a [data-sidebar-row]");
  assert.deepEqual(await state(), ["true", true, true, false, false, false]);
  await page.hover("#single-action [data-sidebar-row]");
  assert.equal(await page.evaluate(() => rowActions("single-action").dataset.actions), "false");
}, { paired: true, threads: base => [formalChild(base, "actions-child", base.id)] }));

async function installHostMenu(page, desktop) {
  await page.evaluate(async desktop => {
    const menu = (await import("/assets/toast-fixture.js")).S().contextMenu;
    const original = menu.show;
    window.menuBound = () => menu.show !== original;
    window.hostItems = [{ id: "rename", label: "Rename" }, { id: "mark-unread", label: "Mark unread" },
      { id: "archive", label: "Archive" }, { id: "delete", label: "Delete" }];
    const show = (items, position, source) => {
      window.lastMenu = { items, position, source };
      return new Promise(resolve => { window.chooseItem = resolve; });
    };
    if (desktop) window.desktopBridge = Object.freeze({ showContextMenu: show });
    else window.fixtureWebMenu = show;
    document.querySelector("[data-slot=sidebar-inner]").addEventListener("contextmenu", event => {
      event.preventDefault();
      void menu.show(hostItems, { x: event.clientX, y: event.clientY }, "mouse").then(id => { window.hostResult = id; });
    });
  }, desktop);
  await page.waitFor("T3 菜单已接入", () => menuBound());
}

test("desktop branches the right-clicked running thread in the main area and reports a missing checkpoint", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(addSidebarRows, [["branch-source", "folder", "folder:work"]]);
  await installHostMenu(page, true);
  const row = "#branch-source [data-sidebar-row]";
  await page.contextmenu(row);
  assert.deepEqual(await page.evaluate(() => [lastMenu.items.map(item => item.id), lastMenu.items[0].label,
    lastMenu.position.x > 0, lastMenu.source, document.querySelector("[data-irisrail-menu]")]),
  [["irisrail-branch", "rename", "mark-unread", "archive", "delete"], "创建聊天分支", true, "mouse", null]);
  fixture.control.command = () => "fork_no_checkpoint";
  await page.evaluate(() => chooseItem("irisrail-branch"));
  await page.waitFor("显示首个检查点提示", () => ui("notices", ".ir-notice").textContent.includes("还没有可分支的检查点"));
  assert.equal(await page.evaluate(() => location.pathname), "/a/thread%3A1");
  fixture.control.command = () => true;
  await page.contextmenu(row);
  await page.evaluate(() => {
    document.querySelector("#branch-source").remove();
    chooseItem("irisrail-branch");
  });
  await page.waitFor("普通分支在主区打开", () => fixtureRoutes.calls.length === 1 && location.pathname === `/a/${fixtureRoutes.calls[0]}`);
  const branch = fixture.commands.at(-1);
  assert.deepEqual(fixture.commands.map(command => command.type), ["thread.fork", "thread.fork"]);
  assert.deepEqual(branch, { type: "thread.fork", sourceThreadId: "branch-source", targetThreadId: branch.targetThreadId,
    commandId: branch.commandId, createdBy: "user", creationSource: "web", sourcePoint: { type: "latest_stable" } });
  assert.deepEqual(await page.evaluate(() => [fixtureRoutes.calls[0], fixturePanel.calls.length, hostResult]), [branch.targetThreadId, 0, null]);
}, { paired: true, rightPanel: true, threads: base => [{ ...base, id: "branch-source", status: "running", activeRunId: "ongoing" }] }));

test("the MV3 bridge preserves native menu choices and excludes multi-select, cancelled and disabled actions", { timeout }, t => withChat(t, async page => {
  await installHostMenu(page, false);
  const row = "#live [data-sidebar-row]";
  await page.contextmenu(row);
  assert.equal(await page.evaluate(() => lastMenu.items.filter(item => item.id === "irisrail-branch").length), 1);
  await page.evaluate(() => chooseItem("rename"));
  await page.waitFor("返回 T3 原生操作", () => hostResult === "rename");
  await page.evaluate(() => { window.singleItems = hostItems; window.hostItems = [{ id: "mark-unread" }, { id: "delete" }]; });
  await page.contextmenu(row);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.map(item => item.id)), ["mark-unread", "delete"]);
  await page.evaluate(() => { chooseItem(null); window.hostItems = singleItems; });
  await page.click(hud, "hud"); await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  await page.click(switchFor("更多会话操作 (⋯)"), "modal");
  await page.press("Escape"); await page.press("Escape");
  await page.contextmenu(row);
  assert.deepEqual(await page.evaluate(() => lastMenu.items), await page.evaluate(() => hostItems));
  assert.equal(await page.evaluate(() => fixtureRoutes.calls.length), 0);
}, { mv3: true }));

test("paired open card archives once, offers undo before draft navigation and restores the original route", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => {
    window.events = [];
    document.addEventListener("contextmenu", () => events.push("contextmenu"), true);
    window.confirm = () => { events.push("confirm"); return false; };
    document.addEventListener("irisrail:open-draft:v1", () => events.push(ui("notices", ".ir-notice").textContent));
  });
  await page.hover("#live [data-sidebar-row]");
  await clickRowAction(page, '[role="toolbar"] [aria-label="归档会话"]');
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
  assert.equal(normal.quotas[0][0], "周75%");
  assert.deepEqual(normal.selection, { environmentId: "a", threadId: "thread:1", instanceId: "antigravity", model: "gemini-pro" });
  assert.equal((await choose("demo_secondary", "orchestrator")).quotas[0][0], "周43%");
  const thirdParty = await choose("demo_secondary", "Claude-opus");
  assert.deepEqual(thirdParty.quotas, [["周5%", "rgb(239, 68, 68)"]]);
  assert.match(thirdParty.detail, /Claude \/ GPT 模型.*告急.*5h 窗口剩余 20%.*周额度剩余 5%/);
  await page.click('[role="tab"][aria-label="Claude/GPT"]', "hud");
  await page.press("ArrowLeft");
  assert.ok(await page.evaluate(() => {
    const tab = ui("hud", '[role="tab"][aria-label="Gemini"]'), pool = ui("hud", '[role="tabpanel"]');
    window.fixturePoolTab = tab;
    return tab.matches(':focus[aria-selected="true"]') && /5h 窗口剩余 63%.*周额度剩余 43%/.test(pool.textContent);
  }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitFor("页签重绘后仍可聚焦", () => ui("hud", '[role="tab"][aria-label="Gemini"]') === fixturePoolTab && fixturePoolTab.matches(":focus"));
  await page.press("End");
  assert.ok(await page.evaluate(() => ui("hud", '[role="tab"][aria-label="Claude/GPT"]').matches(':focus[aria-selected="true"]')));
  await page.press("Home");
  assert.ok(await page.evaluate(() => fixturePoolTab.matches(':focus[aria-selected="true"]')));
  await page.click(gear, "hud"); await page.click('[aria-label="套餐配额"]', "modal");
  await page.click('[aria-label="已用百分比"]', "modal"); await page.click('[aria-label="仅周限额"]', "modal");
  assert.deepEqual(await page.evaluate(() => {
    const summary = ui("hud", ".ir-hud"), week = summary.querySelector('[data-part="week"]');
    return [week.textContent, getComputedStyle(week.querySelector("b")).color, !!summary.querySelector('[data-part="five"]'), ui("modal", ".ir-accounts").textContent.includes("自定义网关")];
  }), ["周95%", "rgb(239, 68, 68)", false, true]);
  await page.click('[aria-label="剩余百分比"]', "modal"); await page.click('[aria-label="5h + 周"]', "modal"); await page.press("Escape");
  assert.equal((await choose("sample-proxy", "gpt")).quotas[0][0], "周79%");
  const gateway = await choose("remote-gateway", "gpt");
  assert.deepEqual(gateway.quotas, []);
  assert.match(gateway.detail, /自定义网关.*通过代理网关接入，不计入官方订阅限额/);
  await page.press("Escape");
  await page.click("#new-thread");
  await page.waitFor("草稿页绑定本项目环境与默认实例", () => location.pathname === "/draft/new" &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%" && ui("hud", '.ir-hud [data-part="context"]')?.textContent === "0%");
  assert.ok(fixture.views.some(view => view.environmentId === "a" && view.threadId === null && view.instanceId === "demo_secondary"));
  assert.equal((await choose("demo_secondary", "GPT-other")).quotas[1][0], "周5%");
  assert.equal((await choose("sample-proxy", "gpt")).quotas[0][0], "周79%");
  assert.deepEqual((await choose("remote-gateway", "gpt")).quotas, []);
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
  assert.match(observed[0], /周5%/); assert.deepEqual(observed[1], { environmentId: "a", threadId: "thread:1", instanceId: "demo_secondary", model: "claude-small" });
  assert.match(observed[2], /周89%/);
}, { paired: true, liveStore: false }));

test("disconnected desktop archive points to pairing without opening a menu or dispatching a command", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => {
    window.fixtureConnected = false; window.menuEvents = [];
    document.addEventListener("contextmenu", () => menuEvents.push("contextmenu"), true);
    window.addEventListener("keydown", event => { if (event.key === "k") menuEvents.push("palette"); });
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  for (const action of ["archive", "unread"]) {
    await page.evaluate(action => {
      document.querySelector("#live [data-sidebar-row]").focus();
      ui("row", '[data-action="more"]').focus();
      ui("row", `[role="toolbar"] [data-action="${action}"]`).focus();
    }, action);
    await page.press(" ");
    await page.waitFor("提示先连接本机 T3", () => ui("notices", ".ir-notice").textContent.includes("请先在 IrisRail 设置中连接本机 T3"));
    await page.evaluate(() => ui("notices", '[aria-label="关闭提示"]').click());
  }
  assert.deepEqual(await page.evaluate(() => menuEvents), []); assert.deepEqual(fixture.commands, []);
}, { paired: true }));

test("compact token counts preserve exact titles and /compact only fills an empty visible composer", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.click(hud, "hud");
  const counts = await page.evaluate(() => {
    const panel = ui("hud", ".ir-detail"), primary = panel.querySelector(".ir-metric-value"), read = [...panel.querySelectorAll(".ir-token-grid dd")];
    return [primary.textContent, primary.title, read.map(node => [node.textContent, node.title]), !panel.querySelector('[aria-label="填入 /compact"]').hidden];
  });
  assert.deepEqual(counts, ["488k / 1,049k tokens", "487,623 / 1,048,576 tokens", [["139k", "139,000"], ["29.7M", "29,700,000"], ["7.2k", "7,200"], ["58", "58"]], false]);
  fixture.detail.projection.providerThreads[0].contextUsage.usedTokens = 800000;
  await page.evaluate(() => { window.sent = 0; document.querySelector("#send").onclick = () => sent++; window.dispatchEvent(new Event("focus")); });
  const fill = '[aria-label="填入 /compact"]';
  await page.waitFor("高占用快捷操作", selector => !ui("hud", selector).hidden, fill);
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
    return [getComputedStyle(icon).display, getComputedStyle(name).display, name.textContent, badge.offsetLeft, diff.offsetLeft];
  }));
  const before = await machine(); assert.deepEqual(before[0].slice(0, 3), ["none", "none", "MacBook Pro"]);
  assert.notEqual(before[1][1], "none"); assert.equal(before[1][2], "Remote Linux");
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  await page.click(switchFor("隐藏本机设备名"), "modal");
  const after = await machine(); assert.notEqual(after[0][1], "none"); assert.deepEqual(after[0].slice(3), before[0].slice(3)); assert.deepEqual(after[1], before[1]);
  await page.press("Escape"); await page.press("Escape");
  const thread = fixture.data.threads[0]; thread.status = "running"; thread.activityRunStartedAt = Date.now() - 465000;
  await page.evaluate(() => {
    document.querySelector('#live [class~="group/sidebar-status-slot"]').innerHTML = '运行中 <span aria-hidden="true"><b class="tabular-nums">33 分钟</b></span>';
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitFor("原生运行计时独立显示", () => document.querySelector("#live").dataset.irisrailState === "running" &&
    !document.querySelector("#live").hasAttribute("data-irisrail-duration") && !ui("row", ".ir-elapsed") &&
    document.querySelector("#live .tabular-nums").checkVisibility());
  await page.evaluate(() => { document.querySelector('#live [class~="group/sidebar-status-slot"]').textContent = "运行中"; });
  assert.ok(await page.evaluate(() => document.querySelector('#live [class~="group/sidebar-status-slot"]').textContent === "运行中" &&
    !document.querySelector("#live").hasAttribute("data-irisrail-duration") && !ui("row", ".ir-elapsed")));
  thread.status = "completed"; thread.latestRunStartedAt = 10000; thread.latestRunCompletedAt = 650000;
  thread.lastVisitedAt = thread.latestRunCompletedAt - 1;
  await page.evaluate(() => {
    document.querySelector('#live [class~="group/sidebar-status-slot"]').innerHTML = '<span>✓ 完成</span>';
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitFor("标为未读后显示绿色", () => {
    const row = document.querySelector("#live");
    return row.dataset.irisrailState === "completed-unread" && !row.hasAttribute("data-irisrail-duration") &&
      getComputedStyle(row.querySelector("[data-sidebar-row]"), "::before").backgroundColor === "rgb(16, 185, 129)";
  });
  thread.lastVisitedAt = thread.latestRunCompletedAt + 1;
  await page.evaluate(() => {
    document.querySelector('#live [class~="group/sidebar-status-slot"] > span').textContent = "刚刚";
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitFor("再次访问恢复已读并替换相对时间", () => document.querySelector("#live").dataset.irisrailState === "idle" &&
    document.querySelector("#live").dataset.irisrailDuration === "10m 40s");
}, { paired: true }));

test("Edge uses the unpaired host identity only for real card and folder conversation rows", { timeout }, t => withChat(t, async page => {
  await page.waitFor("宿主环境 ID", () => document.documentElement.dataset.irisrailHostEnv === "host");
  const rows = await page.evaluate(() => ["live", "host-card", "host-folder", "folder-header", "host-drag", "remote"].map(id => {
    const row = document.getElementById(id);
    const [icon, name] = row.querySelector(".mt-0\\.5").children;
    return [row.hasAttribute("data-irisrail-hide-machine"), getComputedStyle(icon).display === "none", getComputedStyle(name).display === "none"];
  }));
  assert.deepEqual(rows, [[false, false, false], [true, true, true], [true, true, true],
    [false, false, false], [false, false, false], [false, false, false]]);
  await page.evaluate(() => choose("unavailable", "m1"));
  await page.click(hud, "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-quota-card").innerText), /当前来源未提供额度/);
}, { hostMode: "async" }));

test("Edge tracks active instance demand and updates static context segments in place", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.click(hud, "hud");
  const panel = await page.evaluate(() => {
    const window = ui("hud", ".ir-context-bar"), legend = ui("hud", ".ir-context-legend");
    globalThis.contextFill = window.querySelector('[data-tone="tools"]');
    return { total: [...window.querySelectorAll("i")].reduce((sum, node) => sum + parseFloat(node.style.width), 0),
      percent: ui("hud", ".ir-context-percent").textContent, legend: legend.textContent, tip: ui("hud", "#ir-context-hint-system").textContent,
      threshold: window.querySelector(".ir-threshold[data-kind=auto]").getAttribute("aria-label"), compact: !ui("hud", '[aria-label="填入 /compact"]').hidden,
      model: ui("hud", ".ir-kv-list").textContent, spark: ui("hud", ".ir-spark-card").textContent,
      motion: [getComputedStyle(contextFill).animationName, getComputedStyle(contextFill).transitionDuration, getComputedStyle(window, "::after").animationName] };
  });
  assert.ok(Math.abs(panel.total - 487623 * 100 / 1048576) < 0.0001);
  assert.equal(panel.percent, "46.5% 已用");
  assert.match(panel.legend, /系统与规则 ≈.*对话 ≈.*工具输出 ≈.*推理 ≈/);
  assert.match(panel.tip, /系统与规则 ≈32,768 tokens \(3\.1%\) · 按可见会话结构估算/);
  assert.equal(panel.threshold, "自动压缩阈值 45%");
  assert.ok(panel.compact); assert.deepEqual(panel.motion, ["none", "0s", "none"]);
  assert.match(panel.model, /GPT-6.2 Sol \(Extra High\).*缓存命中/);
  assert.match(panel.spark, /吞吐速率.*峰值 58 tok\/s.*58 tok\/s/);
  const systemLegend = '.ir-legend-item[data-tone=system]';
  const gridTop = await page.evaluate(() => ui("hud", ".ir-token-grid").getBoundingClientRect().top);
  await page.hover(systemLegend, "hud");
  await page.waitFor("说明位于图例和 Token 卡片之间，用量条和百分比完整可见", (selector, gridTop) => {
    const item = ui("hud", selector), hint = ui("hud", ".ir-context-hints [data-active]");
    const fill = ui("hud", ".ir-context-bar [data-tone=system]"), tools = ui("hud", ".ir-context-bar [data-tone=tools]");
    const box = hint?.getBoundingClientRect();
    return hint?.checkVisibility({ visibilityProperty: true }) && hint.textContent.includes("系统与规则 ≈32,768 tokens") &&
      item.getAttribute("aria-describedby") === hint.id && !ui("hud", ".ir-tooltip:popover-open") &&
      [".ir-context-percent", ".ir-context-bar", ".ir-context-legend"].every(selector => ui("hud", selector).getBoundingClientRect().bottom <= box.top) &&
      box.bottom <= gridTop && gridTop === ui("hud", ".ir-token-grid").getBoundingClientRect().top &&
      !item.hasAttribute("title") && getComputedStyle(item).backgroundColor !== "rgba(0, 0, 0, 0)" &&
      getComputedStyle(fill).filter === "brightness(1.2) saturate(1.15)" && getComputedStyle(tools).opacity === "0.15" &&
      getComputedStyle(tools).filter === "saturate(0.2)" && getComputedStyle(ui("hud", ".ir-legend-item[data-tone=tools]")).opacity === "0.35";
  }, systemLegend, gridTop);
  await page.hover(".ir-context-bar [data-tone=system]", "hud");
  await page.waitFor("分段反向高亮对应图例并显示同一行明细", () =>
    ui("hud", ".ir-legend-item[data-tone=system]").dataset.focused === "true" &&
    ui("hud", ".ir-context-hints [data-active]")?.id === "ir-context-hint-system" &&
    !ui("hud", ".ir-context-bar [data-tone=system]").hasAttribute("title"));
  const reasoning = ".ir-context-bar [data-tone=reasoning]";
  assert.ok(await page.evaluate(selector => ui("hud", selector).getBoundingClientRect().width < 3, reasoning));
  await page.hover(".ir-legend-item[data-tone=reasoning]", "hud");
  assert.ok(await page.evaluate(selector => ui("hud", selector).getBoundingClientRect().width >= 3, reasoning));
  for (const [kind, label, style] of [["guide", "压缩参考 65%", "dashed"], ["auto", "自动压缩阈值 45%", "solid"]]) {
    const tick = `.ir-threshold[data-kind=${kind}]`;
    await page.hover(tick, "hud", { x: 1 });
    await page.waitFor(label, label => ui("hud", ".ir-context-hints [data-active]")?.textContent === label, label);
    const line = await page.evaluate((selector, reasoning) => {
      const node = ui("hud", selector), mark = getComputedStyle(node, "::before");
      return [mark.borderInlineStartStyle, mark.borderInlineStartColor,
        getComputedStyle(ui("hud", reasoning)).backgroundColor, node.offsetWidth, node.hasAttribute("title")];
    }, tick, reasoning);
    assert.equal(line[0], style);
    assert.notEqual(line[1], line[2]);
    assert.equal(line[3], 7);
    assert.equal(line[4], false);
    if (kind === "auto") assert.equal(line[1], "rgb(244, 63, 94)");
  }
  assert.ok(!fixture.views.some(view => view.instanceId === "cold"));
  fixture.detail.projection.providerThreads[0].contextUsage.usedTokens = 488000;
  fixture.detail.projection.providerTurns[0].status = "running";
  await page.evaluate(() => choose("cold", "gemini-carbon", false, [{ id: "thought_level", value: "high" }, { id: "token", value: "fixture-secret" }]));
  await page.waitFor("切换后读取目标实例", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周75%");
  assert.ok(fixture.views.some(view => view.threadId === "thread:1" && view.instanceId === "cold"));
  const after = await page.evaluate(() => [ui("hud", '.ir-context-bar [data-tone="tools"]') === contextFill,
    ui("hud", ".ir-kv-list").textContent, document.documentElement.dataset.irisrailSelection,
    getComputedStyle(ui("hud", ".ir-context-bar"), "::after").animationName]);
  assert.ok(after[0]); assert.match(after[1], /Gemini 4 Carbon \(High\)/);
  assert.doesNotMatch(after[2], /fixture-secret|options/);
  assert.equal(after[3], "none");
}, { paired: true, large: true, composition: true }));

const triggerRevision = () => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
const weekText = () => ui("hud", '.ir-hud [data-part="week"]')?.textContent;
const grip = '[aria-label="拖动调整顺序"]';

test("Edge displays one quota state while the first desktop view loads, resolves empty, fails or needs pairing", { timeout }, async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  t.after(() => gate.resolve());
  const initialView = () => { started.resolve(); return gate.promise; };
  await withChat(t, async (page, fixture) => {
    await started.promise;
    const quotaTab = '[role="tab"][aria-label="套餐配额"]';
    const states = () => [
      ui("hud", '.ir-hud [data-part="quota-status"]')?.textContent,
      ui("hud", ".ir-quota-card .ir-note")?.textContent,
      ui("modal", ".ir-accounts")?.textContent
    ];
    const expect = async label => {
      await page.waitFor(label, label => ui("hud", '.ir-hud [data-part="quota-status"]')?.textContent === label &&
        ui("hud", ".ir-quota-card .ir-note")?.textContent === label && ui("modal", ".ir-accounts")?.textContent === label, label);
      assert.deepEqual(await page.evaluate(states), [label, label, label]);
    };
    await page.click(hud, "hud"); await page.click(gear, "hud");
    await page.click(quotaTab, "modal");
    await expect("正在读取");
    for (const id of Object.keys(fixture.quotas)) delete fixture.quotas[id];
    gate.resolve();
    await expect("当前来源未提供额度");
    fixture.control.view = () => 503;
    await page.evaluate(() => {
      fixtureGeneration = "fixture-second";
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await expect("读取失败");
    fixture.control.view = undefined;
    await page.evaluate(() => {
      fixtureShellRevision++;
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await expect("当前来源未提供额度");
    await page.evaluate(() => {
      fixtureReconnect = true;
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await expect("需重新连接");
  }, { paired: true, initialView });
});

test("Edge keeps the flat HUD and ready quotas through preload, through reconnect and clears them on authoritative removal", { timeout }, t => withChat(t, async (page, fixture) => {
  const style = await page.evaluate(() => {
    const { padding, borderRadius, backgroundColor, boxShadow } = getComputedStyle(ui("hud", '.ir-hud [data-part="week"]'));
    return [padding, borderRadius, backgroundColor, boxShadow];
  });
  assert.deepEqual(style, ["0px", "0px", "rgba(0, 0, 0, 0)", "none"]);
  await page.waitFor("初始模型读取", () => ui("hud", ".ir-hud").textContent.includes("58 tok/s"));
  const reads = fixture.views.length;
  await page.click(hud, "hud"); await page.press("Escape"); await page.click(hud, "hud");
  assert.equal(fixture.views.length, reads);
  assert.equal(fixture.refreshes.length, 0);
  await page.press("Escape");
  const source = fixture.quotas["demo-primary"], gate = Promise.withResolvers(), began = Promise.withResolvers();
  fixture.quotas["demo-primary"] = { ...source, stale: true };
  await page.evaluate(triggerRevision);
  await page.click(hud, "hud");
  await page.waitFor("同一配对内保留断流前的额度", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周89%" &&
    ui("hud", ".ir-quota-card").textContent.includes("上次读数"));
  fixture.quotas["demo-primary"] = source;
  await page.evaluate(triggerRevision);
  await page.waitFor("配置流恢复后更新为当前读数", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周89%" &&
    !ui("hud", ".ir-quota-card").textContent.includes("上次读数"));
  await page.press("Escape");
  t.after(() => gate.resolve());
  fixture.control.view = () => { began.resolve(); return gate.promise; };
  await page.evaluate(triggerRevision);
  await began.promise;
  assert.equal(await page.evaluate(weekText), "周89%");
  delete fixture.quotas["demo-primary"];
  gate.resolve();
  await page.waitFor("权威表移除额度", () => !ui("hud", '.ir-hud [data-part="week"]'));
  fixture.quotas["demo-primary"] = source;
  await page.evaluate(triggerRevision);
  await page.waitFor("额度恢复", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周89%");
  const reconnect = Promise.withResolvers();
  t.after(() => reconnect.resolve());
  fixture.control.view = () => reconnect.promise;
  await page.evaluate(() => {
    fixtureGeneration = "fixture-second";
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  assert.equal(await page.evaluate(weekText), "周89%");
  fixture.quotas["demo-primary"] = { status: "interactionRequired", instanceId: "demo-primary", label: "Codex" };
  reconnect.resolve();
  await page.click(hud, "hud");
  await page.waitFor("新连接仅显示终态", () => ui("hud", ".ir-quota-card").textContent.includes("需登录验证") &&
    !ui("hud", '.ir-hud [data-part="week"]'));
}, { paired: true }));

test("Edge separates pool tabs onto a fixed second row and resets manual pool choice across environments", { timeout }, t => withChat(t, async (page, fixture) => {
  const label = "Antigravity Pro ".repeat(10).trim();
  fixture.quotas.demo_secondary.label = label;
  fixture.detail.projection.thread.modelSelection = { instanceId: "demo_secondary", model: "Claude-opus" };
  await page.evaluate(() => { choose("demo_secondary", "Claude-opus"); window.dispatchEvent(new Event("focus")); });
  await page.click(hud, "hud");
  await page.waitFor("长标题", label => ui("hud", ".ir-quota-card strong").title.startsWith(label), label);
  const layout = await page.evaluate(() => {
    const title = ui("hud", ".ir-quota-card .ir-metric-title"), name = title.querySelector("strong"), badge = title.querySelector("small");
    const tabs = ui("hud", ".ir-quota-card .ir-pool-tabs");
    return { title: name.title, rows: tabs.getBoundingClientRect().top > title.getBoundingClientRect().bottom &&
      Math.abs(tabs.getBoundingClientRect().left - title.getBoundingClientRect().left) < 1,
      titleWrap: getComputedStyle(title).flexWrap, ellipsis: getComputedStyle(name).textOverflow,
      clipped: name.scrollWidth > name.clientWidth, badge: badge.getBoundingClientRect().left >= name.getBoundingClientRect().right };
  });
  assert.deepEqual(layout, { title: label + " · Claude / GPT 模型", rows: true, titleWrap: "nowrap", ellipsis: "ellipsis", clipped: true, badge: true });
  await page.click('[role="tab"][aria-label="Gemini"]', "hud");
  assert.ok(await page.evaluate(() => ui("hud", '[role="tab"][aria-label="Gemini"]').matches('[aria-selected="true"]')));
  await page.evaluate(() => window.__TSR_ROUTER__.navigate({ params: { environmentId: "b", threadId: "thread:1" } }));
  await page.waitFor("新环境的同名模型按默认池", () => JSON.parse(document.documentElement.dataset.irisrailSelection).environmentId === "b" &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周5%");
  if (!(await page.evaluate(() => ui("hud", ".ir-detail").matches(":popover-open")))) await page.click(hud, "hud");
  await page.waitFor("新环境默认 Claude 池", () => ui("hud", '[role="tab"][aria-label="Claude/GPT"]').matches('[aria-selected="true"]'));
}, { paired: true }));

test("Edge shows missing live TPS and cache data without mistaking zero or drafts for placeholders", { timeout }, t => withChat(t, async (page, fixture) => {
  const projection = fixture.detail.projection;
  projection.providerTurns = [];
  projection.providerThreads[0].contextUsage = { usedTokens: 35, maxTokens: 100 };
  fixture.data.threads[0].status = "running";
  await page.evaluate(triggerRevision);
  await page.waitFor("会话占位", () => ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "— tok/s" &&
    ui("hud", '.ir-hud [data-part="cache"]')?.textContent === "缓存—");
  assert.match(await page.evaluate(() => ui("hud", ".ir-hud").getAttribute("aria-label")), /输出速度暂无数据.*缓存命中暂无数据/);
  await page.click(hud, "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-kv-list").textContent), /缓存命中—/);
  assert.match(await page.evaluate(() => ui("hud", ".ir-spark-card").textContent), /吞吐速率—/);
  await page.press("Escape");
  for (const width of [720, 620, 520, 470]) {
    await page.resize(width);
    assert.ok(await page.evaluate(() => ["model", "voice", "send"].every(id => document.getElementById(id).getBoundingClientRect().right <= innerWidth)));
  }
  await page.resize(1000);
  Object.assign(projection.providerThreads[0].contextUsage, { uncachedInputTokens: 100, cachedInputTokens: 0, cacheCreationTokens: 0 });
  await page.evaluate(triggerRevision);
  await page.waitFor("真实零命中", () => ui("hud", '.ir-hud [data-part="cache"]')?.textContent === "缓存0%");
  await page.click("#new-thread");
  await page.waitFor("草稿页不展示占位", () => location.pathname === "/draft/new" &&
    !ui("hud", '.ir-hud [data-part="cache"]') && !ui("hud", '.ir-hud [data-part="tps"]') &&
    ui("hud", '.ir-hud [data-part="context"]')?.textContent === "0%");
  await page.click(hud, "hud");
  assert.ok(await page.evaluate(() => ui("hud", ".ir-spark-card").hidden && !ui("hud", ".ir-kv-list").textContent.includes("缓存命中")));
}, { paired: true }));

function addSidebarRows(rows) {
  const list = document.createElement("ul");
  list.id = "test-thread-list";
  const header = '<span class="group/sidebar-status-slot"><span class="native-stamp">刚刚</span><button class="native-action">收尾</button></span>';
  const slimStatus = header.replace("group/sidebar-status-slot", "ml-auto shrink-0");
  const footer = '<div class="mt-0.5"><svg class="text-icon-muted" width="12" height="12"></svg><span class="flex-1 truncate">Fixture</span><span class="ml-auto">代理 [MC]</span></div>';
  const title = '<span class="truncate">这个合成会话标题用于确认窄卡片不会遮盖右侧图标而且会省略超长标题文字</span>';
  list.innerHTML = rows.map(([id, kind, parent, extra]) => `<li id="${id}" data-thread-item="a:${id}">
    <div role="button" tabindex="0" data-sidebar-row="a:${id}" data-testid="sidebar-row-${kind}" data-sidebar-parent="${parent}">
    ${kind === "card" ? `<div><div>Top ${header}</div><div>${title}</div>${footer.replace("</div>", (extra ?? "") + "</div>")}</div>` :
      extra === "footer" ? `<div class="flex">${title}${slimStatus}</div>${footer}` :
      extra === "contents" ? `<div class="contents">${title}${slimStatus}</div>` : `${title}${slimStatus}`}
    </div></li>`).join("");
  const css = document.createElement("style");
  css.textContent = `
    :where(#test-thread-list) [data-testid="sidebar-row-card"] { height:auto; }
    :where(#test-thread-list) [data-testid="sidebar-row-card"] > div { width:100%;height:60px; }
    :where(#test-thread-list) [data-testid="sidebar-row-card"] > div > div:first-child {display:flex;justify-content:space-between;}
    :where(#test-thread-list) [class~="mt-0.5"] {display:flex;gap:4px;font-size:10px;}
    :where(#test-thread-list) [data-testid="sidebar-row-folder"] {padding-block:8px;}
    :where(#test-thread-list) .contents {display:contents;}
    :where(#test-thread-list) .flex {display:flex;align-items:center;min-width:0;width:100%;}
    :where(#test-thread-list) .truncate {flex:1;min-width:0;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    :where(#test-thread-list) .native-stamp {display:inline-block;}
    :where(#test-thread-list) .native-action {width:26px;padding:0;white-space:nowrap;}
    :where(#test-thread-list) [class~="group/sidebar-status-slot"], :where(#test-thread-list) .shrink-0 {min-width:28px;}
    :where(#test-thread-list) [data-sidebar-row]:not(:hover, :focus-within) .native-action {display:none;}
  `;
  document.head.append(css);
  document.querySelector("[data-slot=sidebar-content]").append(list);
}

test("Edge replaces only idle native timestamps with the completed prompt and child execution span", { timeout }, t => withChat(t, async (page, fixture) => {
  const parent = { ...fixture.data.threads[0], id: "cycle", latestUserAuthoredMessageAt: "2026-11-28T17:13:53.305Z",
    latestRunRequestedAt: "2026-11-28T17:34:21Z", latestRunStartedAt: "2026-11-28T17:34:22Z",
    latestRunCompletedAt: "2026-11-28T17:53:50.231Z", lastVisitedAt: "2026-11-28T18:00:00Z" };
  const mcp = formalChild(parent, "cycle-mcp", parent.id, { createdAt: "2026-11-28T17:14:00Z",
    latestRunStartedAt: "2026-11-28T17:14:01Z", latestRunCompletedAt: "2026-11-28T17:29:00Z" });
  const provider = formalChild(parent, "cycle-provider", parent.id, { creationSource: "provider", rootThreadId: null, parentThreadId: mcp.id,
    createdAt: "2026-11-28T17:42:00Z", latestRunStartedAt: "2026-11-28T17:42:01Z", latestRunCompletedAt: "2026-11-28T17:51:00Z" });
  const imported = { ...parent, id: "imported", latestRunCompletedAt: null };
  fixture.data.threads.push(parent, mcp, provider, imported);
  await page.evaluate(addSidebarRows, [["cycle", "card", ""], ["imported", "slim", ""]]);
  await page.evaluate(() => {
    window.cycleStamp = document.querySelector("#cycle .native-stamp");
    document.querySelector("#imported .native-stamp").textContent = "9 小时";
  });
  const refresh = async () => { fixture.data.snapshotSequence++; await page.evaluate(triggerRevision); };
  const spanIs = span => {
    const row = document.querySelector("#cycle"), slot = cycleStamp.parentElement;
    return (row.dataset.irisrailDuration ?? null) === span &&
      getComputedStyle(slot, "::before").content === (span === null ? "none" : JSON.stringify(span));
  };
  await refresh();
  await page.waitFor("从用户指令到最后回合完成共 39m 56s", spanIs, "39m 56s");
  assert.ok(await page.evaluate(() => {
    const slot = cycleStamp.parentElement, pseudo = getComputedStyle(slot, "::before");
    const imported = document.querySelector("#imported .native-stamp");
    return cycleStamp === document.querySelector("#cycle .native-stamp") && cycleStamp.textContent === "刚刚" &&
      !cycleStamp.checkVisibility() && pseudo.display !== "none" && pseudo.fontVariantNumeric === "tabular-nums" &&
      imported.checkVisibility() && imported.textContent === "9 小时" && !document.querySelector("#imported").hasAttribute("data-irisrail-duration");
  }));
  const leavesRoomForActions = () => {
    const row = document.querySelector("#cycle"), action = row.querySelector(".native-action");
    const toolbar = row.querySelector("[data-irisrail-host=row]").shadowRoot.querySelector(".ir-row-actions");
    return getComputedStyle(cycleStamp.parentElement, "::before").visibility === "hidden" &&
      toolbar.checkVisibility() && action.checkVisibility() && toolbar.getBoundingClientRect().right <= action.getBoundingClientRect().left;
  };
  await page.hover("#cycle [data-sidebar-row]");
  assert.ok(await page.evaluate(leavesRoomForActions));
  await page.evaluate(() => document.querySelector("#cycle [data-irisrail-host=row]").shadowRoot.querySelector(".ir-subagent-pill").click());
  await page.hover(".ir-subagent", "subagents");
  assert.ok(await page.evaluate(() => getComputedStyle(cycleStamp.parentElement, "::before").visibility !== "hidden"));
  await page.hover("textarea");
  await page.evaluate(() => document.querySelector("#cycle [data-sidebar-row]").focus());
  await page.press("Tab");
  assert.ok(await page.evaluate(leavesRoomForActions));
  await page.evaluate(() => {
    document.querySelector("textarea").focus();
    const row = document.querySelector("#cycle"), clone = row.cloneNode(true);
    clone.id = "cycle-clone"; clone.inert = true; row.after(clone);
  });
  await page.waitFor("动态拖动副本清除替换属性和伪元素", () => {
    const clone = document.querySelector("#cycle-clone"), stamp = clone.querySelector(".native-stamp"), slot = stamp.parentElement;
    return !clone.hasAttribute("data-irisrail-duration") && !slot.hasAttribute("data-irisrail-timestamp-slot") &&
      !slot.hasAttribute("data-irisrail-run-time") && getComputedStyle(slot, "::before").content === "none" && stamp.checkVisibility();
  });

  provider.status = "running";
  await refresh();
  await page.waitFor("provider 子任务运行中不显示静态耗时", spanIs, null);
  assert.ok(await page.evaluate(() => cycleStamp.checkVisibility()));
  Object.assign(provider, { status: "completed", latestRunCompletedAt: "2026-11-28T18:00:00Z" });
  await refresh();
  await page.waitFor("provider 子任务晚于主会话完成时计入跨度", spanIs, "46m 06s");

  await page.evaluate(() => {
    localStorage.setItem("irisrail.settings.v1", JSON.stringify({ hud: false, actions: false, order: false, subagents: false, exportMarkdown: false, idleTime: "duration" }));
    dispatchEvent(new StorageEvent("storage", { key: "irisrail.settings.v1" }));
  });
  assert.ok(await page.evaluate(() => ["cycle", "imported"].every(id => !document.querySelector(`#${id} [data-irisrail-host=row]`)) &&
    document.querySelector("#cycle").dataset.irisrailDuration === "46m 06s" &&
    document.querySelector("#imported").dataset.irisrailHideTimestamp === undefined && document.querySelector("#imported .native-stamp").checkVisibility()));
  await page.evaluate(() => {
    window.rowTicks = 0;
    const set = window.setInterval.bind(window);
    window.setInterval = (callback, ms) => { if (ms === 1000) window.rowTicks++; return set(callback, ms); };
  });
  parent.status = "running";
  await refresh();
  await page.waitFor("新回合运行时即使仍有原生相对时间也不替换", spanIs, null);
  assert.ok(await page.evaluate(() => rowTicks === 0 && cycleStamp.checkVisibility()));

  parent.status = "completed";
  await refresh();
  await page.waitFor("复原先前完成回合", spanIs, "46m 06s");
  await page.evaluate(() => {
    localStorage.setItem("irisrail.settings.v1", JSON.stringify({ duration: false }));
    dispatchEvent(new StorageEvent("storage", { key: "irisrail.settings.v1" }));
  });
  await page.waitFor("关闭开关恢复原生相对时间", spanIs, null);
  assert.ok(await page.evaluate(() => cycleStamp.checkVisibility() && cycleStamp.textContent === "刚刚"));
}, { paired: true }));

test("Edge compacts only clean pinned cards, and hides only matching native timestamps", { timeout }, t => withChat(t, async (page, fixture) => {
  const base = fixture.data.threads[0];
  fixture.data.threads.push({ ...base, id: "compact", pinnedAt: 1 }, { ...base, id: "badges", pinnedAt: 1 },
    ...["ordinary", "folder-time", "single", "slim-time"].map(id => ({ ...base, id })));
  await page.evaluate(addSidebarRows, [
    ["compact", "card", "pinned"], ["badges", "card", "pinned", "<span>PR +2 −1</span>"], ["ordinary", "card", ""],
    ["folder-time", "folder", "folder:test", "footer"], ["single", "folder", "folder:test"], ["slim-time", "slim", ""]
  ]);
  await page.evaluate(triggerRevision);
  await page.waitFor("符合结构的置顶卡片", () => document.querySelector("#compact").dataset.irisrailCompactCard === "true");
  assert.ok(await page.evaluate(() => ["compact", "ordinary", "folder-time", "single", "slim-time"].every(id => {
    const row = document.getElementById(id), stamp = row.querySelector(".native-stamp");
    const pseudo = getComputedStyle(stamp.parentElement, "::before");
    return row.dataset.irisrailDuration === "2m 00s" && pseudo.content === '"2m 00s"' &&
      getComputedStyle(stamp).display === "none" && pseudo.display !== "none";
  })));
  assert.deepEqual(await page.evaluate(() => {
    const compact = document.querySelector("#compact"), grid = compact.querySelector("[data-testid] > div");
    const [top, title, bottom] = grid.children;
    const footer = document.querySelector("#folder-time [class~='mt-0.5']");
    return [getComputedStyle(grid).display, getComputedStyle(top).gridColumn, title.getBoundingClientRect().right <= bottom.getBoundingClientRect().left,
      getComputedStyle(title.firstElementChild).textOverflow, getComputedStyle(compact).containIntrinsicSize,
      document.querySelector("#badges").hasAttribute("data-irisrail-compact-card"), document.querySelector("#ordinary").hasAttribute("data-irisrail-compact-card"),
      getComputedStyle(footer).marginTop, getComputedStyle(document.querySelector("#single [data-sidebar-row]")).paddingTop];
  }), ["grid", "1 / -1", true, "ellipsis", "auto 56px", false, false, "1px", "8px"]);
  await page.evaluate(() => {
    document.querySelector("#badges .native-stamp").textContent = "Pending";
    document.querySelector("#ordinary .native-stamp").innerHTML = '<span class="inline-flex">2m</span>';
    for (const id of ["folder-time", "single", "slim-time"]) {
      const stamp = document.querySelector(`#${id} .native-stamp`);
      stamp.classList.add("inline-flex"); stamp.textContent = "now";
    }
  });
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  const toggle = '[role="radiogroup"][aria-label="静息会话时间"] [role="radio"][aria-label="隐藏"]';
  assert.equal(await page.evaluate(toggle => ui("modal", toggle).getAttribute("aria-checked"), toggle), "false");
  await page.click(toggle, "modal"); await page.press("Escape"); await page.press("Escape");
  assert.deepEqual(await page.evaluate(() => ["compact", "badges", "ordinary", "folder-time", "single", "slim-time"].map(id => {
    const row = document.getElementById(id), stamp = row.querySelector(".native-stamp");
    return [row.hasAttribute("data-irisrail-hide-timestamp"), getComputedStyle(stamp).display === "none", getComputedStyle(stamp.parentElement).minWidth];
  })), [[true, true, "0px"], [false, false, "28px"], [false, false, "28px"], [true, true, "0px"], [true, true, "0px"], [true, true, "0px"]]);
  assert.deepEqual(await page.evaluate(async () => {
    for (const [id, text] of [["compact", "✓ 完成"], ["single", "运行中 1m"], ["slim-time", "Woke"]]) {
      document.querySelector(`#${id} .native-stamp`).textContent = text;
    }
    document.querySelector("#folder-time .shrink-0").parentElement.remove();
    const icon = document.querySelector("#folder-time .ml-auto");
    icon.classList.add("shrink-0");
    icon.innerHTML = '<span>now</span><svg width="10" height="10"></svg>';
    await Promise.resolve();
    await new Promise(requestAnimationFrame);
    return ["compact", "single", "slim-time", "folder-time"].map(id => {
      const row = document.getElementById(id);
      return [row.hasAttribute("data-irisrail-hide-timestamp"), (row.querySelector(".native-stamp") ?? icon).checkVisibility()];
    });
  }), [[false, true], [false, true], [false, true], [false, true]]);
  await page.evaluate(() => { document.querySelector("#compact .native-stamp").textContent = "now"; });
  await page.waitFor("卡片恢复隐藏时间", () => document.querySelector("#compact").dataset.irisrailHideTimestamp === "true");
  await page.hover("#compact [data-sidebar-row]");
  assert.deepEqual(await page.evaluate(() => {
    const row = document.querySelector("#compact"), action = row.querySelector(".native-action");
    return [getComputedStyle(action).display, getComputedStyle(action.parentElement).minWidth];
  }), ["inline-block", "28px"]);
  await page.hover("textarea");
  await page.evaluate(() => document.querySelector("#compact [data-sidebar-row]").focus());
  await page.press("Tab");
  assert.ok(await page.evaluate(() => document.querySelector("#compact").matches(":focus-within") &&
    document.querySelector("#compact .native-action").checkVisibility()));
}, { paired: true }));

test("Edge updates sidebar state during a blocked detail and coalesces high-frequency revisions without aborting it", { timeout }, t => withChat(t, async (page, fixture) => {
  const readAt = "2026-11-02T00:00:00Z";
  await page.evaluate(addSidebarRows, [["slim-unread", "slim", ""]]);
  fixture.data.threads.push({ ...fixture.data.threads[0], id: "slim-unread" });
  fixture.data.threads[0].lastVisitedAt = readAt;
  fixture.data.snapshotSequence++;
  const release = Promise.withResolvers(), started = Promise.withResolvers(), followed = Promise.withResolvers();
  t.after(() => release.resolve());
  let full = 0, aborted = 0;
  fixture.control.view = (ref, response) => {
    if (!ref.detailOnly) return;
    if (++full === 1) {
      response.on("close", () => { if (!response.writableEnded) aborted++; });
      started.resolve();
      return release.promise;
    }
    followed.resolve();
  };
  await page.evaluate(() => {
    fixtureShellRevision++;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await started.promise;
  await page.waitFor("详情阻塞时侧栏先同步已读", () => document.querySelector("#live").dataset.irisrailState === "idle" &&
    document.querySelector("#slim-unread").dataset.irisrailState === "completed-unread");
  assert.deepEqual(await page.evaluate(async () => {
    const status = document.querySelector('#live [class~="group/sidebar-status-slot"]');
    async function paint(html) {
      status.innerHTML = html;
      await Promise.resolve();
      await new Promise(requestAnimationFrame);
      return document.querySelector("#live").dataset.irisrailState;
    }
    return [
      await paint('<span class="text-success-foreground"><svg width="10" height="10"></svg>Done</span>'),
      await paint('<span>now</span>'),
      document.querySelector("#slim-unread").dataset.irisrailState,
      await paint('<span class="text-success-foreground"><svg width="10" height="10"></svg>Done</span>')
    ];
  }), ["completed-unread", "idle", "completed-unread", "completed-unread"]);
  fixture.data.snapshotSequence++;
  fixture.data.threads[1].lastVisitedAt = readAt;
  await page.evaluate(() => {
    window.shellEvents = 0;
    window.shellTimer = setInterval(() => {
      shellEvents++; fixtureShellRevision++;
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    }, 50);
  });
  await page.waitFor("其他会话的刷新保留原生 Done", () => shellEvents >= 5 && document.querySelector("#slim-unread").dataset.irisrailState === "idle");
  assert.equal(await page.evaluate(() => document.querySelector("#live").dataset.irisrailState), "completed-unread");
  fixture.data.threads[0].lastVisitedAt = "2026-11-03T00:00:00Z";
  fixture.data.snapshotSequence++;
  await page.waitFor("自身权威状态覆盖原生 Done，详情仍挂起", () => document.querySelector("#live").dataset.irisrailState === "idle");
  assert.equal(full, 1);
  assert.equal(aborted, 0);
  fixture.detail.projection.providerThreads[0].contextUsage.usedTokens = 82;
  release.resolve();
  await followed.promise;
  await page.waitFor("高频更新期间详情落定", () => ui("hud", '.ir-hud [data-part="context"]')?.textContent === "82%");
  await page.evaluate(() => clearInterval(shellTimer));
  assert.equal(aborted, 0);
}, { paired: true }));

async function startRowDrag(page, id) {
  await openRowActions(page, id);
  const point = await page.evaluate((id, grip) => {
    const handle = document.getElementById(id).querySelector("[data-irisrail-host=row]").shadowRoot.querySelector(grip);
    const box = handle.getBoundingClientRect();
    if (!box.width || handle.disabled) throw new Error("sortable handle unavailable");
    return [box.left + box.width / 2, box.top + box.height / 2];
  }, id, grip);
  await page.mouse("mouseMoved", ...point);
  await page.mouse("mousePressed", ...point);
  const pressed = await page.evaluate((id, point) => {
    const row = document.getElementById(id);
    if (row.dataset.irisrailDragging) return true;
    const hit = document.elementFromPoint(...point);
    return [hit?.outerHTML.slice(0, 180), row.querySelector("[data-irisrail-host=row]")?.shadowRoot.elementFromPoint(...point)?.outerHTML.slice(0, 180)];
  }, id, point);
  assert.equal(pressed, true, id + " drag hit " + JSON.stringify(pressed));
  return point;
}

async function rowDropPoint(page, id, after = true) {
  return page.evaluate((id, after) => {
    const box = document.getElementById(id).getBoundingClientRect();
    return [box.left + 16, after ? box.bottom - 4 : box.top + 4];
  }, id, after);
}

const orderedRows = () => [...document.getElementById("test-thread-list").children].filter(row => row.checkVisibility())
  .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(row => row.id);

test("Edge orders visible folder conversations by CSS, shares keyboard and drag order, and preserves hidden threads", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(addSidebarRows, [
    ["f1", "folder", "folder:one"], ["f2", "folder", "folder:one"], ["f3", "folder", "folder:one"],
    ["g1", "folder", "folder:two"], ["g2", "folder", "folder:two"]
  ]);
  await page.waitFor("文件夹拖柄", grip => {
    const button = document.querySelector("#f1 [data-irisrail-host=row]")?.shadowRoot.querySelector(grip);
    return button && !button.hidden && !button.disabled;
  }, grip);
  await page.evaluate(() => {
    window.fixturePointerDown = 0;
    document.querySelector("#f1 [data-sidebar-row]").addEventListener("pointerdown", () => fixturePointerDown++);
  });
  await startRowDrag(page, "f1");
  let target = await rowDropPoint(page, "f3");
  await page.mouse("mouseMoved", ...target);
  await page.waitFor("拖拽显示分区落点", () => !!document.querySelector(".ir-row-drop") && fixturePointerDown === 0);
  await page.mouse("mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f3", "f1", "g1", "g2"]);
  assert.deepEqual(await page.evaluate(() => [...document.querySelector("#test-thread-list").children].map(row => row.id)),
    ["f1", "f2", "f3", "g1", "g2"]);
  assert.equal(fixture.commands.length, 0);

  await page.evaluate(grip => {
    document.querySelector("#f1 [data-sidebar-row]").focus();
    document.querySelector("#f1 [data-irisrail-host=row]").shadowRoot.querySelector('[data-action="more"]').focus();
    document.querySelector("#f1 [data-irisrail-host=row]").shadowRoot.querySelector(grip).focus();
  }, grip);
  await page.press("ArrowUp", 1);
  assert.ok(await page.evaluate(grip => document.querySelector("#f1 [data-irisrail-host=row]").shadowRoot.activeElement.matches(grip), grip));
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);
  await page.press("ArrowDown", 1);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f3", "f1", "g1", "g2"]);
  await page.press("ArrowUp", 1);
  await page.evaluate(() => document.querySelector("textarea").focus());
  await page.press("ArrowUp", 1);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);

  await startRowDrag(page, "f2");
  target = await rowDropPoint(page, "g2");
  await page.mouse("mouseMoved", ...target); await page.mouse("mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);
  await startRowDrag(page, "f2");
  target = await rowDropPoint(page, "f3");
  await page.mouse("mouseMoved", ...target); await page.press("Escape"); await page.mouse("mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);
  await startRowDrag(page, "f2");
  await page.mouse("mouseMoved", 600, target[1]);
  assert.equal(await page.evaluate(() => !!document.querySelector(".ir-row-drop")), false);
  await page.mouse("mouseMoved", ...target);
  await page.waitFor("指针返回恢复落点", () => !!document.querySelector(".ir-row-drop"));
  await page.press("Escape"); await page.mouse("mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);

  await page.evaluate(grip => {
    const button = document.querySelector("#f2 [data-irisrail-host=row]").shadowRoot.querySelector(grip);
    button.addEventListener("pointerdown", event => { window.fixturePointerId = event.pointerId; }, { once: true });
  }, grip);
  await startRowDrag(page, "f2");
  await page.mouse("mouseMoved", ...target);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: fixturePointerId })));
  await page.mouse("mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);

  await startRowDrag(page, "f2");
  await page.mouse("mouseMoved", ...target);
  await page.evaluate(() => { document.querySelector("#f1").hidden = true; });
  await page.waitFor("分区变化取消落点", () => !document.querySelector(".ir-row-drop"));
  await page.mouse("mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.folderOrder.v1"))["folder:one"]), ["a:f2", "a:f1", "a:f3"]);
  await page.evaluate(() => {
    const row = document.querySelector("#f1");
    row.hidden = false;
    const fresh = row.cloneNode(true);
    fresh.querySelector("[data-irisrail-host=row]")?.remove();
    fresh.style.removeProperty("order");
    fresh.id = "fresh"; fresh.dataset.threadItem = "a:fresh";
    row.parentElement.insertBefore(fresh, row.parentElement.children[3]);
  });
  await page.waitFor("新增会话排文件夹顶部", () => document.querySelector("#fresh").getBoundingClientRect().top <
    document.querySelector("#f2").getBoundingClientRect().top);
  await page.click("#go-settings");
  await page.waitFor("切换视图清除顺序", () => [...document.querySelector("#test-thread-list").children].every(row => !row.style.order));
  await page.click("#go-chat");
  await page.waitFor("返回时恢复顺序", () => !!document.querySelector("#f1").style.order);
  const enableOrdering = enabled => {
    const key = "irisrail.settings.v1";
    localStorage.setItem(key, JSON.stringify({ order: enabled }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  await page.evaluate(enableOrdering, false);
  assert.ok(await page.evaluate(() => [...document.querySelector("#test-thread-list").children].every(row => !row.style.order)));
  await page.evaluate(enableOrdering, true);
  assert.ok(await page.evaluate(() => !!document.querySelector("#f1").style.order));
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:dispose")));
  assert.ok(await page.evaluate(() => [...document.querySelector("#test-thread-list").children].every(row => !row.style.order)));
}, { paired: true }));

test("Edge sends native pinned and active reorder commands and keeps the pending visual order until snapshots catch up", { timeout }, t => withChat(t, async (page, fixture) => {
  const original = fixture.data.threads[0];
  for (const [id, pinned, key] of [["p1", true, "b"], ["p2", true, "d"], ["p3", true, "n"], ["a1", false, "b"], ["a2", false, "b"], ["a3", false, "b"], ["a4", false, "n"]]) {
    fixture.data.threads.push({ ...original, id, ...(pinned ? { pinnedAt: 2, pinOrderKey: key } : { activeOrderKey: key }) });
  }
  await page.evaluate(() => {
    localStorage.setItem("t3code:client-settings:v1", JSON.stringify({ sidebarWorkingShelfEnabled: false }));
    window.dispatchEvent(new StorageEvent("storage", { key: "t3code:client-settings:v1" }));
  });
  await page.evaluate(addSidebarRows, [
    ["p1", "card", "pinned"], ["p2", "card", "pinned"], ["p3", "card", "pinned"], ["a1", "slim", ""], ["a2", "slim", ""], ["a3", "slim", ""], ["a4", "slim", ""]
  ]);
  await page.evaluate(triggerRevision);
  await page.waitFor("原生分区可排序", grip => {
    const handle = document.querySelector("#p1 [data-irisrail-host=row]")?.shadowRoot.querySelector(grip);
    return handle && !handle.disabled && !handle.hidden;
  }, grip);
  const gate = Promise.withResolvers(), began = Promise.withResolvers();
  t.after(() => gate.resolve(true));
  fixture.control.command = () => { began.resolve(); return gate.promise; };
  await startRowDrag(page, "p1");
  const point = await rowDropPoint(page, "p3");
  await page.mouse("mouseMoved", ...point);
  await page.waitFor("置顶分区落点", () => document.querySelector(".ir-row-drop") && document.querySelector("#p1").dataset.irisrailDragging);
  await page.mouse("mouseReleased", ...point);
  await Promise.race([began.promise, delay(2000).then(() => assert.fail("no pinned reorder: " + JSON.stringify(fixture.commands)))]);
  assert.equal(fixture.commands.length, 1);
  const [pin] = fixture.commands;
  assert.equal(pin.type, "thread.pin.reorder"); assert.equal(pin.threadId, "p1");
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p3", "p1", "a1", "a2", "a3", "a4"]);
  gate.resolve(true);
  await page.evaluate(triggerRevision);
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p3", "p1", "a1", "a2", "a3", "a4"]);
  fixture.data.threads.find(thread => thread.id === "p1").pinOrderKey = pin.orderKey;
  await page.evaluate(() => document.querySelector("#p3").after(document.querySelector("#p1")));
  await page.evaluate(triggerRevision);
  await page.waitFor("快照确认后清除乐观排序", () => !document.querySelector("#p1").style.order);
  const firstWrite = Promise.withResolvers(), allowFirst = Promise.withResolvers();
  t.after(() => allowFirst.resolve(true));
  fixture.control.command = async body => {
    if (body.threadId !== "a3") return false;
    firstWrite.resolve(body);
    return allowFirst.promise;
  };
  await startRowDrag(page, "a3");
  const active = await rowDropPoint(page, "a1", false);
  await page.mouse("mouseMoved", ...active);
  await page.waitFor("活动分区落点", () => document.querySelector(".ir-row-drop") && document.querySelector("#a3").dataset.irisrailDragging);
  await page.mouse("mouseReleased", ...active);
  const accepted = await Promise.race([firstWrite.promise, delay(2000).then(() => assert.fail("no active reorder: " + JSON.stringify(fixture.commands)))]);
  assert.equal(fixture.commands.length, 2);
  fixture.data.threads.find(thread => thread.id === "a3").activeOrderKey = accepted.orderKey;
  await page.evaluate(() => document.querySelector("#a1").before(document.querySelector("#a3")));
  allowFirst.resolve(true);
  await page.waitFor("部分失败按快照恢复", () => ui("notices", ".ir-notice").textContent.includes("fixture command rejected") &&
    !document.querySelector("#a3").style.order);
  assert.equal(fixture.commands.length, 3);
  assert.deepEqual(fixture.commands.map(({ type, threadId }) => [type, threadId]), [["thread.pin.reorder", "p1"],
    ["thread.active.reorder", "a3"], ["thread.active.reorder", "a1"]]);
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p3", "p1", "a3", "a1", "a2", "a4"]);
  const moved = Promise.withResolvers();
  fixture.control.command = body => { moved.resolve(body); return true; };
  await page.evaluate(grip => {
    document.querySelector("#p1 [data-sidebar-row]").focus();
    document.querySelector("#p1 [data-irisrail-host=row]").shadowRoot.querySelector('[data-action="more"]').focus();
    document.querySelector("#p1 [data-irisrail-host=row]").shadowRoot.querySelector(grip).focus();
  }, grip);
  await page.press("ArrowUp", 1);
  const keyboard = await Promise.race([moved.promise, delay(2000).then(() => assert.fail("keyboard reorder did not dispatch"))]);
  assert.deepEqual([keyboard.type, keyboard.threadId], ["thread.pin.reorder", "p1"]);
  fixture.data.threads.find(thread => thread.id === "p1").pinOrderKey = keyboard.orderKey;
  fixture.data.snapshotSequence++;
  await page.evaluate(() => document.querySelector("#p3").before(document.querySelector("#p1")));
  await page.evaluate(triggerRevision);
  await page.waitFor("原生排序确认后恢复手柄焦点", grip => {
    const active = document.querySelector("#p1 [data-irisrail-host=row]").shadowRoot.activeElement;
    return active?.matches(grip) && !active.disabled && active.tabIndex === 0;
  }, grip);
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p1", "p3", "a3", "a1", "a2", "a4"]);
}, { paired: true }));

test("Edge shows overview quotas and cached context while detail hangs and after it times out", { timeout }, async t => {
  const release = Promise.withResolvers(), started = Promise.withResolvers();
  t.after(() => release.resolve(503));
  const initialView = ref => {
    if (!ref.detailOnly) return;
    started.resolve();
    return release.promise;
  };
  await withChat(t, async (page, fixture) => {
    await started.promise;
    await page.waitFor("详情挂起时显示周配额", () => ui("hud", '[data-part="week"]')?.textContent === "周89%");
    await page.click(hud, "hud");
    assert.match(await page.evaluate(() => ui("hud", ".ir-detail").textContent), /缓存快照.*剩余 89%/);
    fixture.quotas["demo-primary"].pools.default.windows[0].remainingPercent = 88;
    await page.evaluate(triggerRevision);
    await page.waitFor("详情挂起时额度仍能更新", () => ui("hud", '[data-part="week"]')?.textContent === "周88%" &&
      ui("hud", ".ir-quota-card").textContent.includes("剩余 88%"));
    release.resolve(503);
    await page.waitFor("详情请求结束后仍有缓存快照", () => ui("hud", ".ir-detail").textContent.includes("缓存快照") &&
      ui("hud", ".ir-quota-card").textContent.includes("剩余 88%") && !ui("hud", ".ir-detail").textContent.includes("读取失败"));
    assert.ok(fixture.views.some(ref => ref.detailOnly) && fixture.views.some(ref => ref.includeDetail === false));
  }, { paired: true, initialView, cacheDetail: true });
});

test("Edge reattaches the live store bridge and checks the full selected route", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.waitFor("主世界 Store 已订阅", async () => (await import("/assets/utils-BRWZdN09.js")).F.count === 1);
  assert.deepEqual(await page.evaluate(async () => {
    const key = Symbol.for("irisrail.navigation.dispose"), previous = window[key];
    const script = document.createElement("script"); script.src = "/bridge.js";
    await new Promise(resolve => { script.onload = resolve; document.head.append(script); });
    const store = (await import("/assets/utils-BRWZdN09.js")).F;
    await new Promise(requestAnimationFrame);
    const changed = window[key] !== previous;
    choose("demo_secondary", "GPT-model", false);
    return [changed, store.count, JSON.parse(document.documentElement.dataset.irisrailSelection)];
  }), [true, 1, { environmentId: "a", threadId: "thread:1", instanceId: "demo_secondary", model: "GPT-model" }]);

  fixture.data.threads.push({ ...fixture.data.threads[0], id: "second" });
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("视图刷新用于同环境切换", () => ui("hud", '[data-part="week"]')?.textContent === "周5%");
  await page.evaluate(() => {
    window[Symbol.for("irisrail.navigation.dispose")]();
    __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "second" } });
  });
  await page.waitFor("旧桥接的模型不会应用到另一线程", () => ui("hud", '[data-part="week"]')?.textContent === "周89%" &&
    JSON.parse(document.documentElement.dataset.irisrailSelection).threadId === "thread:1");
  assert.equal(await page.evaluate(async () => (await import("/assets/utils-BRWZdN09.js")).F.count), 0);

  await page.evaluate(() => {
    __TSR_ROUTER__.navigate({ params: { draftId: "new" } });
    document.documentElement.dataset.irisrailSelection = JSON.stringify({ draftId: "other", environmentId: "a", instanceId: "sample-proxy", model: "GPT-model" });
    document.dispatchEvent(new Event("irisrail:selection:v1"));
  });
  await page.waitFor("旧草稿身份不影响新草稿", () => ui("hud", '[data-part="week"]')?.textContent === "周43%");
}, { paired: true }));

test("Edge shows pending colors and progress across card, folder and slotless slim rows", { timeout }, t => withChat(t, async (page, fixture) => {
  const base = fixture.data.threads[0];
  fixture.data.threads.push(
    { ...base, id: "approval", status: "running", pendingRuntimeRequest: { kind: "auth_refresh", id: "auth" } },
    { ...base, id: "input", status: "running", pendingRuntimeRequest: { kind: "user_input", id: "question", blocking: false } },
    { ...base, id: "plan", latestRunId: "ready", interactionMode: "plan", hasActionableProposedPlan: true },
    { ...base, id: "sibling" }, { ...base, id: "pinned-sibling", pinnedAt: 1 });
  fixture.data.threads.find(thread => thread.id === "approval").pinnedAt = 1;
  fixture.data.snapshotSequence++;
  await page.evaluate(addSidebarRows, [
    ["approval", "card", "pinned"], ["pinned-sibling", "card", "pinned"],
    ["input", "folder", "folder:one", "footer"], ["sibling", "folder", "folder:one"], ["plan", "slim", ""]
  ]);
  await page.evaluate(() => document.querySelector("#plan .shrink-0").remove());
  await page.evaluate(triggerRevision);
  await page.waitFor("三种行完成识别", () => document.querySelector("#plan").dataset.irisrailState === "waiting-input");
  assert.deepEqual(await page.evaluate(() => ["approval", "input", "plan"].map(id => {
    const row = document.getElementById(id), style = getComputedStyle(row.querySelector("[data-sidebar-row]"), "::before");
    const host = row.querySelector("[data-irisrail-host=row]"), toolbar = host.shadowRoot.querySelector('[role="toolbar"]');
    return [row.dataset.irisrailState, style.backgroundColor, style.width, Boolean(host.shadowRoot.querySelector(".ir-elapsed")),
      [...toolbar.querySelectorAll("[data-action]")].map(button => button.dataset.action), host.nextElementSibling?.classList.contains("shrink-0") ?? null];
  })), [
    ["waiting-approval", "rgb(245, 158, 11)", "3px", false, ["more", "grip", "archive", "unread", "export"], false],
    ["waiting-input", "rgb(168, 85, 247)", "3px", false, ["more", "grip", "archive", "unread", "export"], true],
    ["waiting-input", "rgb(168, 85, 247)", "3px", false, ["more", "grip", "archive", "unread", "export"], null]
  ]);
  await openRowActions(page, "plan");
  assert.ok(await page.evaluate(() => {
    const shadow = document.querySelector("#plan [data-irisrail-host=row]").shadowRoot;
    return shadow.querySelector('[data-action="archive"]').checkVisibility() &&
      shadow.querySelector('[data-action="unread"]').disabled && shadow.querySelector('[data-action="grip"]').hidden;
  }));
  await page.hover("textarea");
  await page.evaluate(() => { document.querySelector("#test-thread-list").style.width = "132px"; });
  await page.hover("#plan [data-sidebar-row]");
  const overflow = '[aria-label="更多会话操作"]';
  assert.ok(await page.evaluate(overflow => {
    const row = document.querySelector("#plan [data-irisrail-host=row]").shadowRoot;
    return row.querySelector(overflow).checkVisibility() && !row.querySelector('.ir-row-actions [data-action="archive"]').checkVisibility({ visibilityProperty: true });
  }, overflow));
  await page.evaluate(overflow => {
    document.querySelector("#plan [data-irisrail-host=row]").shadowRoot.querySelector(overflow).click();
  }, overflow);
  assert.deepEqual(await page.evaluate(() => Array.from(document.querySelector("#plan [data-irisrail-host=row]").shadowRoot
    .querySelectorAll(".ir-row-actions[data-open=true] .ir-action-strip button:not([hidden])"), button => button.dataset.action)), ["archive", "unread"]);
  await page.press("Escape");
}, { paired: true }));

test("paired mark unread departs an open thread before dispatch, syncs modulepreload uiStateStore and recovers from reconnect or rotation", { timeout }, t => withChat(t, async (page, fixture) => {
  const unread = '[role="toolbar"] [data-action="unread"]';
  assert.deepEqual(await page.evaluate(selector => [ui("row", selector).disabled, ui("row", selector).dataset.irTip], unread),
    [true, "当前已是未读状态"]);
  const thread = fixture.data.threads[0];
  const change = async patch => {
    Object.assign(thread, patch);
    fixture.data.snapshotSequence++;
    await page.evaluate(triggerRevision);
  };
  await change({ status: "running", lastVisitedAt: "2026-11-02T00:00:00Z" });
  await page.waitFor("运行中的会话禁用标为未读并提示原因", selector => document.querySelector("#live").dataset.irisrailState === "running" &&
    ui("row", selector).disabled && ui("row", selector).dataset.irTip === "会话运行中，完成后可标为未读", unread);
  await page.evaluate(() => {
    window.fixtureConnected = false;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  assert.equal(await page.evaluate(selector => ui("row", selector).disabled, unread), true);
  await page.evaluate(() => {
    window.fixtureConnected = true;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await change({ status: "idle", latestRunCompletedAt: null });
  await page.waitFor("未完成会话禁用标为未读", selector => document.querySelector("#live").dataset.irisrailState === "idle" &&
    ui("row", selector).disabled && ui("row", selector).dataset.irTip === "当前会话暂无可标未读的完成回合", unread);
  await change({ status: "interrupted", latestRunCompletedAt: "2026-11-01T00:02:00Z" });
  await page.waitFor("已中断会话禁用标为未读", selector => document.querySelector("#live").dataset.irisrailState === "idle" &&
    ui("row", selector).disabled, unread);
  await change({ status: "completed", latestRunCompletedAt: "2026-11-01T00:02:00Z" });
  await page.waitFor("已读且有完成回合时可标未读", selector => !ui("row", selector).disabled && ui("row", selector).dataset.irTip === "标为未读", unread);
  await page.evaluate(() => {
    performance.getEntriesByType = () => [];
    localStorage.setItem("t3code:ui-state:v1", JSON.stringify({ threadLastVisitedAtById: { "a:thread:1": "2026-11-02T00:00:00.000Z" } }));
    window.fixtureConnecting = true;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    setTimeout(() => {
      window.fixtureConnecting = false;
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    }, 60);
  });
  const releaseView = Promise.withResolvers();
  t.after(() => releaseView.resolve());
  fixture.control.view = () => releaseView.promise;
  let attempts = 0;
  fixture.control.command = async command => {
    if (command.type !== "thread.mark-unread") return false;
    attempts++;
    if (attempts === 1) {
      await page.evaluate(() => setTimeout(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")), 20));
      return 401;
    }
    const routePath = await page.evaluate(() => location.pathname);
    // Simulate T3 ThreadRouteView thread-visit-tracker: if still on /a/thread%3A1, immediately re-visit!
    thread.lastVisitedAt = routePath === "/a/thread%3A1" ? "2026-11-03T00:00:00.000Z" : "2026-11-01T00:01:59.999Z";
    fixture.data.snapshotSequence++;
    return true;
  };
  await page.hover("#live [data-sidebar-row]"); await clickRowAction(page, unread);
  await page.waitFor("先离开当前会话并完成标未读与内存 uiStateStore 同步", async selector => {
    const uiMod = await import("/assets/uiStateStore-fixture.js");
    return location.pathname === "/draft/new" &&
      document.querySelector("#live").dataset.irisrailState === "completed-unread" &&
      ui("notices", ".ir-notice").hidden &&
      ui("row", selector).disabled && ui("row", selector).dataset.irTip === "当前已是未读状态" &&
      uiMod.r.getState().threadLastVisitedAtById["a:thread:1"] === "2026-11-01T00:01:59.999Z" &&
      JSON.parse(localStorage.getItem("t3code:ui-state:v1")).threadLastVisitedAtById["a:thread:1"] === "2026-11-01T00:01:59.999Z";
  }, unread);
  fixture.control.view = undefined;
  releaseView.resolve();
  assert.equal(attempts, 2);
  assert.equal(fixture.commands[0].commandId, fixture.commands[1].commandId);
  assert.equal(thread.lastVisitedAt, "2026-11-01T00:01:59.999Z");
}, { paired: true }));

test("Edge Web uses the newly opened native context menu for mark unread", { timeout }, t => withChat(t, async page => {
  await page.evaluate(() => {
    const old = document.createElement("div");
    old.innerHTML = '<div data-context-menu="true" role="menu"><button role="menuitem">Mark unread</button></div>';
    old.addEventListener("click", () => { document.body.dataset.markResult = "wrong"; });
    document.body.append(old);
    document.querySelector("#live [data-sidebar-row]").addEventListener("contextmenu", () => {
      setTimeout(() => {
        const fresh = document.createElement("div"); document.body.append(fresh);
        setTimeout(() => {
          fresh.innerHTML = '<div data-context-menu="true" role="menu"><button role="menuitem" aria-disabled="true">Mark unread</button>' +
            '<button role="menuitem">Marquer comme non lu</button></div>';
          fresh.addEventListener("click", event => { document.body.dataset.markResult = event.target.textContent; fresh.remove(); });
        }, 60);
      }, 60);
    });
  });
  await page.hover("#live [data-sidebar-row]");
  await clickRowAction(page, '[role="toolbar"] [data-action="unread"]');
  await page.waitFor("Web 标未读选中新出现的法语菜单项", () => document.body.dataset.markResult === "Marquer comme non lu");
}));

test("Edge bubbles child approval and question colors onto parent sidebar rows without rendering an inbox bar", { timeout }, t => withChat(t, async (page, fixture) => {
  const base = fixture.data.threads[0];
  base.lastVisitedAt = "2026-11-02T00:00:00Z";
  fixture.data.threads.push(
    { ...base, id: "approval-parent", title: "待刷新会话", status: "running" },
    { ...base, id: "child-auth", status: "running", lineage: { parentThreadId: "approval-parent", relationshipToParent: "subagent" },
      pendingRuntimeRequest: { kind: "auth_refresh", id: "auth", createdAt: 300 } },
    { ...base, id: "input-parent", title: "待回答会话", status: "running" },
    { ...base, id: "child-ask", status: "running", lineage: { parentThreadId: "input-parent", relationshipToParent: "subagent" },
      pendingRuntimeRequest: { kind: "user_input", id: "input", blocking: false, createdAt: 400 } });
  await page.evaluate(addSidebarRows, [["approval-parent", "card", "pinned"], ["input-parent", "folder", "folder:one"]]);
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("父会话颜色上卷", () => document.querySelector("#approval-parent").dataset.irisrailState === "waiting-approval" &&
    document.querySelector("#input-parent").dataset.irisrailState === "waiting-input");
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('[data-irisrail-host="inbox"]'),
    getComputedStyle(document.querySelector("#approval-parent [data-sidebar-row]"), "::before").backgroundColor,
    getComputedStyle(document.querySelector("#input-parent [data-sidebar-row]"), "::before").backgroundColor
  ]), [null, "rgb(245, 158, 11)", "rgb(168, 85, 247)"]);
}, { paired: true }));

test("Edge main-world reminders use a silent baseline, receive hidden shell revisions and avoid duplicate native notifications", { timeout }, t => withChat(t, async (page, fixture) => {
  const enabled = switchFor("后台待处理与完成提醒");
  await page.evaluate(() => {
    window.fixtureNotices = [];
    window.fixturePermissionRequests = 0;
    window.fixtureReveals = 0;
    window.desktopBridge = { revealWindow() { fixtureReveals++; } };
    window.Notification = class extends EventTarget {
      static permission = "default";
      static requestPermission() { fixturePermissionRequests++; this.permission = "granted"; return Promise.resolve("granted"); }
      constructor(title, options) { super(); this.title = title; this.options = options; fixtureNotices.push(this); }
      close() { this.closed = true; }
    };
  });
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[aria-label="会话侧栏"]', "modal");
  assert.equal(await page.evaluate(enabled => ui("modal", enabled).getAttribute("aria-checked"), enabled), "false");
  await page.click(enabled, "modal");
  assert.equal(await page.evaluate(() => fixturePermissionRequests), 1);
  await page.press("Escape"); await page.press("Escape");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.hasFocus = () => false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const refreshHidden = () => page.evaluate(() => {
    fixtureShellRevision++;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  const base = fixture.data.threads[0];
  base.lastVisitedAt = "2026-11-02T00:00:00Z";
  fixture.data.snapshotSequence++;
  await refreshHidden();
  await page.waitFor("后台已读状态已同步", () => document.querySelector("#live").dataset.irisrailState === "idle");
  assert.equal(await page.evaluate(() => fixtureNotices.length), 0);
  base.lastVisitedAt = null;
  fixture.data.snapshotSequence++;
  await refreshHidden();
  await page.waitFor("后台手动未读状态已同步", () => document.querySelector("#live").dataset.irisrailState === "completed-unread");
  assert.equal(await page.evaluate(() => fixtureNotices.length), 0);
  base.latestRunCompletedAt = "2026-11-03T00:00:00Z";
  fixture.data.snapshotSequence++;
  await refreshHidden();
  await page.waitFor("新完成回合发送系统提醒", () => fixtureNotices.length === 1);
  await page.evaluate(() => localStorage.setItem("t3code:client-settings:v1", JSON.stringify({ notificationMode: "notifications" })));
  Object.assign(base, { status: "running", pendingRuntimeRequest: { id: "question", kind: "user_input", blocking: false } });
  fixture.data.snapshotSequence++;
  await refreshHidden();
  await page.waitFor("异步提问已更新，宿主有对应通知", () => document.querySelector("#live").dataset.irisrailState === "waiting-input");
  assert.equal(await page.evaluate(() => fixtureNotices.length), 1);
  fixture.data.threads.push({ ...base, id: "closed", pendingRuntimeRequest: { id: "auth", kind: "auth_refresh" } });
  fixture.data.snapshotSequence++;
  await refreshHidden();
  await page.waitFor("鉴权刷新触发 IrisRail 通知", () => fixtureNotices.length === 2);
  assert.deepEqual(await page.evaluate(() => fixtureNotices.map(({ title, options }) => [title, options.silent])),
    [["会话已完成", false], ["需刷新鉴权", false]]);
  await page.evaluate(() => fixtureNotices[1].dispatchEvent(new Event("click")));
  await page.waitFor("点击通知唤醒桌面并跳转", () => fixtureReveals === 1 && fixtureNotices[1].closed && location.pathname === "/a/closed");
}, { paired: true }));

test("Edge switches the quota fill and time marker together without duplicating the reset timestamp", { timeout }, t => withChat(t, async (page, fixture) => {
  const week = fixture.quotas["demo-primary"].pools.default.windows[0];
  const now = Date.now();
  Object.assign(week, { resetsAt: new Date(now + 0.6 * 7 * 86400000).toISOString() });
  await page.evaluate(triggerRevision);
  await page.click(hud, "hud");
  const tick = () => {
    const line = ui("hud", ".ir-quota-line"), track = ui("hud", ".ir-quota-card .ir-bar");
    return [line.textContent, track.getAttribute("aria-label"), Number.parseFloat(track.querySelector(".ir-time-tick").style.left),
      track.querySelector(".ir-time-tick").title, ui("hud", ".ir-quota-pace").textContent];
  };
  await page.waitFor("配额时间参考刻度", () => !!ui("hud", ".ir-time-tick"));
  const remaining = await page.evaluate(tick);
  assert.equal(remaining[0], "周额度剩余 89%");
  assert.match(remaining[1], /本周期时间剩余 60%/);
  assert.equal(remaining[3], "本周期时间剩余 60%");
  assert.match(remaining[4], /^重置于 \d+月\d+日 \d{2}:\d{2} · 按此速度，重置前预计余 73%$/);
  await page.click(gear, "hud"); await page.click('[aria-label="套餐配额"]', "modal");
  await page.click('[aria-label="已用百分比"]', "modal"); await page.press("Escape");
  const used = await page.evaluate(tick);
  assert.equal(used[0], "周额度已用 11%");
  assert.match(used[1], /本周期时间已过 40%/);
  assert.ok(Math.abs(100 - (remaining[2] + used[2])) < 0.01);
}, { paired: true }));

test("Edge hot-replaces the fallback storage wrapper and removes it when the bridge is disposed", { timeout }, t => withChat(t, async page => {
  assert.deepEqual(await page.evaluate(async () => {
    const symbol = Symbol.for("irisrail.navigation.dispose"), first = Storage.prototype.setItem;
    const script = document.createElement("script"); script.src = "/bridge.js";
    await new Promise(resolve => { script.onload = resolve; document.head.append(script); });
    let publications = 0;
    document.addEventListener("irisrail:selection:v1", () => publications++);
    choose("demo-primary", "another-model", true);
    const second = Storage.prototype.setItem;
    window[symbol]();
    choose("demo-primary", "other-model", true);
    return [first !== second, second !== Storage.prototype.setItem, first !== Storage.prototype.setItem, publications,
      JSON.parse(document.documentElement.dataset.irisrailSelection).model];
  }), [true, true, true, 1, "another-model"]);
}, { liveStore: false }));

test("Edge Web without the bridge requests permission and delivers background reminders directly", { timeout }, t => withChat(t, async (page, fixture) => {
  const enabled = switchFor("后台待处理与完成提醒");
  await page.evaluate(() => {
    window[Symbol.for("irisrail.navigation.dispose")]();
    window.fixtureNotices = [];
    window.fixturePermissionRequests = 0;
    window.Notification = class extends EventTarget {
      static permission = "default";
      static requestPermission() { fixturePermissionRequests++; this.permission = "denied"; return Promise.resolve("denied"); }
      constructor(title, options) { super(); fixtureNotices.push({ title, options }); }
    };
  });
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[aria-label="会话侧栏"]', "modal");
  await page.click(enabled, "modal");
  await page.waitFor("Web 直调通知权限并提示已关闭", () => fixturePermissionRequests === 1 &&
    ui("notices", ".ir-notice").textContent.includes("系统通知权限已关闭"));
  await page.press("Escape"); await page.press("Escape");
  await page.evaluate(() => {
    Notification.permission = "granted";
    document.hasFocus = () => false;
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
  });
  const thread = fixture.data.threads[0];
  Object.assign(thread, { status: "running", pendingRuntimeRequest: { id: "web-question", kind: "user_input", blocking: false } });
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("无桥接时收到 Web 提醒", () => fixtureNotices.length === 1);
  assert.deepEqual(await page.evaluate(() => fixtureNotices[0]), {
    title: "等待输入", options: { tag: "irisrail:a:thread:1", body: "会话 thread:1", silent: false }
  });
}));

test("Edge only compacts an explicitly pinned, local card without a shell snapshot", { timeout }, t => withChat(t, async page => {
  await page.waitFor("本机宿主身份", () => document.documentElement.dataset.irisrailHostEnv === "host");
  await page.evaluate(addSidebarRows, [
    ["cached-pinned", "card", "pinned"], ["pinned-icon", "card", ""],
    ["ordinary-pending", "card", ""], ["pinned-extra", "card", "pinned", "<span>+13</span>"]
  ]);
  await page.evaluate(() => {
    for (const id of ["cached-pinned", "pinned-icon", "ordinary-pending", "pinned-extra"]) {
      const row = document.getElementById(id);
      row.dataset.threadItem = `host:${id}`;
      row.querySelector('[class~="mt-0.5"] .ml-auto').remove();
    }
    document.querySelector("#pinned-icon [data-sidebar-row] > div > :first-child").insertAdjacentHTML("afterbegin",
      '<svg class="lucide-pin" width="12" height="12"></svg>');
  });
  await page.waitFor("显式置顶才压缩", () => ["cached-pinned", "pinned-icon"].every(id =>
    document.getElementById(id).dataset.irisrailCompactCard === "true"));
  assert.deepEqual(await page.evaluate(() => ["ordinary-pending", "pinned-extra"].map(id => {
    const row = document.getElementById(id);
    return [row.dataset.irisrailHideMachine, row.hasAttribute("data-irisrail-compact-card")];
  })), [["true", false], ["true", false]]);
}, { hostMode: "sync" }));

function childFixtureQueries() {
  const root = (id, kind) => document.querySelector(`#${id} [data-irisrail-host="${kind}"]`)?.shadowRoot;
  window.childUI = {
    pill: (id = "live") => root(id, "row")?.querySelector(".ir-subagent-pill"),
    toolbar: (id = "live") => root(id, "row")?.querySelector(".ir-row-actions"),
    drawer: (id = "live") => root(id, "subagents"),
    buttons: (id = "live") => [...(root(id, "subagents")?.querySelectorAll(".ir-subagent") ?? [])],
    more: (id = "live") => root(id, "subagents")?.querySelector(".ir-subagent-more"),
    stripe: (id = "live") => getComputedStyle(document.querySelector(`#${id} [data-sidebar-row]`), "::before").height
  };
}

function formalChild(base, id, parentThreadId, extra = {}) {
  return { ...base, id, title: id, parentThreadId, rootThreadId: parentThreadId, creationSource: "mcp",
    relationshipToParent: "subagent", ...extra };
}

test("Edge lays out child drawers in card, compact card, folder and slotless slim rows with stable focus and paging", { timeout }, t => withChat(t, async page => {
  await page.evaluate(() => {
    const key = "irisrail.settings.v1";
    localStorage.setItem(key, JSON.stringify({ subagentExpand: "manual" }));
    dispatchEvent(new StorageEvent("storage", { key }));
  });
  await page.evaluate(addSidebarRows, [
    ["children-card", "card", "pinned"], ["children-folder", "folder", "folder:children"], ["children-slim", "slim", ""]
  ]);
  await page.evaluate(() => document.querySelector("#children-slim .shrink-0").remove());
  await page.evaluate(childFixtureQueries);
  await page.waitFor("子任务胶囊", () => ["live", "children-card", "children-folder", "children-slim"].every(id => childUI.pill(id)));
  assert.deepEqual(await page.evaluate(() => ["live", "children-card", "children-folder", "children-slim"].map(id => [
    childUI.pill(id).textContent, childUI.pill(id).getAttribute("aria-expanded"), !!childUI.drawer(id),
    childUI.pill(id).nextElementSibling.className
  ])), [
    ["18", "false", false, "ir-row-actions"], ["1", "false", false, "ir-row-actions"],
    ["1", "false", false, "ir-row-actions"], ["1", "false", false, "ir-row-actions"]
  ]);
  assert.ok(await page.evaluate(() => document.querySelector("#children-card").dataset.irisrailCompactCard === "true" &&
    getComputedStyle(document.querySelector("#children-card [data-sidebar-row] > div")).display === "grid" &&
    childUI.pill().dataset.running === "true" && childUI.pill("children-card").dataset.running === "true"));
  const stripe = await page.evaluate(() => childUI.stripe());
  await page.hover("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => childUI.pill().checkVisibility() && childUI.toolbar().checkVisibility()));
  await page.evaluate(() => childUI.pill().focus());
  await page.press("Enter");
  assert.deepEqual(await page.evaluate(() => [childUI.pill().textContent, childUI.buttons().length, childUI.more().textContent, childUI.stripe()]),
    ["18", 6, "展开更早 12 条", stripe]);
  await page.evaluate(() => childUI.pill().blur());
  await page.hover('#live > [data-irisrail-host="subagents"]');
  assert.ok(await page.evaluate(() => childUI.pill().checkVisibility() && !childUI.toolbar().checkVisibility()));
  assert.deepEqual(await page.evaluate(() => {
    const button = childUI.buttons()[0];
    return [button.dataset.status, button.querySelector(".ir-subagent-status").title,
      button.querySelector(".ir-subagent-badge").textContent, button.querySelector(".ir-subagent-badge").title,
      childUI.drawer().querySelectorAll("[data-thread-item], [data-sidebar-row]").length];
  }), ["running", "运行中", "MC", "sample-proxy", 0]);
  await page.evaluate(() => {
    localStorage.setItem("irisrail.settings.v1", JSON.stringify({ preset: "专注极简", hud: false, subagentExpand: "manual" }));
    dispatchEvent(new StorageEvent("storage", { key: "irisrail.settings.v1" }));
    const child = childUI.buttons()[0];
    child.focus();
    window.focusedChild = child;
    window.initialChildDuration = child.querySelector(".ir-elapsed").textContent;
  });
  await page.waitFor("极简模式仍刷新运行中的子任务耗时", () => childUI.buttons()[0].querySelector(".ir-elapsed").textContent !== initialChildDuration);
  assert.ok(await page.evaluate(() => childUI.pill().checkVisibility() && childUI.buttons()[0] === focusedChild &&
    childUI.drawer().activeElement === focusedChild && !childUI.toolbar().checkVisibility()));
  await page.evaluate(() => childUI.more().click());
  assert.deepEqual(await page.evaluate(() => [childUI.buttons().length, childUI.more().textContent]), [18, "收起较早项"]);
  await page.evaluate(() => childUI.more().click());
  assert.equal(await page.evaluate(() => childUI.buttons().length), 6);
  await page.evaluate(() => {
    fixturePanel.getState().openThread({ environmentId: "a", threadId: "thread:1" }, "task-10");
    childUI.pill().click();
  });
  await page.waitFor("收起时标记激活子会话", () => childUI.pill().dataset.active === "true");
  assert.equal(await page.evaluate(() => childUI.drawer()), undefined);
  await page.evaluate(() => childUI.pill().focus());
  await page.press(" ");
  await page.waitFor("展开时定位较早的激活项", () => childUI.buttons().length === 18 &&
    childUI.drawer().querySelector('[aria-current="true"] .ir-subagent-title').textContent === "task-10");
  await page.evaluate(() => {
    const row = document.querySelector("#children-slim"), before = childUI.pill(row.id).getBoundingClientRect().width;
    document.querySelector("#test-thread-list").style.width = "132px";
    window.widePill = before;
  });
  await page.waitFor("窄容器胶囊收紧", () => {
    const pill = childUI.pill("children-slim");
    return pill.checkVisibility() && pill.getBoundingClientRect().width < widePill && pill.dataset.irTip === pill.getAttribute("aria-label");
  });
  await page.evaluate(() => childUI.buttons()[0].click());
  await page.waitFor("同世界运行时直接打开原生右栏", () => fixturePanel.calls.at(-1)?.threadId === "task-1" &&
    childUI.buttons()[0].getAttribute("aria-current") === "true");
  await page.evaluate(() => {
    childUI.pill("children-card").click();
    if (!childUI.drawer("children-card")) throw new Error("fixture requires an open drawer before inert cleanup");
    const parent = document.querySelector("#live"), copy = document.createElement("li");
    copy.inert = true;
    copy.append(document.createElement("div"));
    copy.firstElementChild.dataset.irisrailHost = "subagents";
    parent.after(copy);
    window.inertDrawer = copy.firstElementChild;
    document.querySelector("#children-card").setAttribute("inert", "");
  });
  await page.waitFor("inert 副本隐藏且原父行组件移除", () => getComputedStyle(inertDrawer).display === "none" &&
    !childUI.pill("children-card") && !childUI.drawer("children-card"));
  await page.evaluate(() => {
    localStorage.setItem("irisrail.settings.v1", JSON.stringify({ subagents: false }));
    dispatchEvent(new StorageEvent("storage", { key: "irisrail.settings.v1" }));
  });
  assert.ok(await page.evaluate(() => !childUI.pill() && !childUI.drawer() &&
    !document.documentElement.dataset.irisrailRightThread && fixturePanel.count === 1));
}, { paired: true, rightPanel: true, threads: base => [
  ...Array.from({ length: 18 }, (_, index) => formalChild(base, `task-${index + 1}`, base.id, {
    createdAt: 180 - index, ...(index === 0 ? { status: "running", latestRunStartedAt: Date.now() - 13000, providerInstanceId: "sample-proxy",
      modelSelection: undefined } : {})
  })),
  ...["children-card", "children-folder", "children-slim"].flatMap((id, index) => [
    { ...base, id, pinnedAt: index === 0 ? 1 : null },
    formalChild(base, `${id}-task`, id, index === 0 ? { pendingRuntimeRequest: { kind: "auth_refresh" } } : {})
  ])
] }));

test("Edge expanded drawers preserve the row-head drag midpoint and the last outer-row drop boundary", { timeout }, t => withChat(t, async page => {
  await page.evaluate(addSidebarRows, [
    ["drag-a", "folder", "folder:drawer"], ["drag-b", "folder", "folder:drawer"], ["drag-c", "folder", "folder:drawer"]
  ]);
  await page.evaluate(childFixtureQueries);
  await page.waitFor("有抽屉的文件夹行", () => childUI.pill("drag-b") && childUI.pill("drag-c"));
  await page.evaluate(() => { childUI.pill("drag-b").click(); childUI.pill("drag-c").click(); });
  await startRowDrag(page, "drag-a");
  let target = await page.evaluate(() => {
    const row = document.querySelector("#drag-b"), head = row.firstElementChild.getBoundingClientRect(), outer = row.getBoundingClientRect();
    if (head.bottom + 2 >= (outer.top + outer.bottom) / 2) throw new Error("fixture drawer must extend past the outer midpoint");
    return [head.left + 15, head.bottom + 2];
  });
  await page.mouse("mouseMoved", ...target);
  await page.waitFor("按行头中线计算落点", () => document.querySelector(".ir-row-drop"));
  await page.mouse("mouseReleased", ...target);
  await page.waitFor("抽屉打开时仍按行头排序", () => document.querySelector("#drag-b").getBoundingClientRect().top <
    document.querySelector("#drag-a").getBoundingClientRect().top);
  await startRowDrag(page, "drag-a");
  const bottom = await page.evaluate(() => {
    const row = document.querySelector("#drag-c").getBoundingClientRect();
    return [row.left + 15, row.bottom];
  });
  target = [bottom[0], bottom[1] - 2];
  await page.mouse("mouseMoved", ...target);
  await page.waitFor("抽屉底部指示线", edge => Math.abs(document.querySelector(".ir-row-drop")?.getBoundingClientRect().top - edge) < 1, bottom[1]);
  await page.mouse("mouseReleased", ...target);
  await page.waitFor("末尾落点排序完成", () => document.querySelector("#drag-c").getBoundingClientRect().top <
    document.querySelector("#drag-a").getBoundingClientRect().top);
  assert.deepEqual(await page.evaluate(orderedRows), ["drag-b", "drag-c", "drag-a"]);
}, { paired: true, threads: base => ["drag-a", "drag-b", "drag-c"].flatMap(id => [
  { ...base, id }, ...Array.from({ length: 5 }, (_, index) => formalChild(base, `${id}-${index}`, id, { createdAt: index }))
]) }));

test("Edge MV3 bridges native right-panel navigation and activation without changing the main composer or timeline", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(childFixtureQueries);
  await page.waitFor("跨世界 store 订阅与子任务读数", () => childUI.pill() && fixturePanel.count === 2);
  await page.evaluate(() => {
    window.openResults = [];
    document.addEventListener("irisrail:open-right-thread-result:v1", event => openResults.push(JSON.parse(event.detail)));
    window.timeline = document.getElementById("timeline-sentinel");
    window.timelineHTML = timeline.outerHTML;
    childUI.pill().click();
    childUI.buttons()[0].click();
  });
  await page.waitFor("主点击经桥打开原生分栏", () => document.querySelector("[data-side-chat-pane]").dataset.childThread === "native-child" &&
    childUI.buttons()[0].getAttribute("aria-current") === "true" && openResults.at(-1)?.status === "opened");
  assert.ok(await page.evaluate(() => {
    const footers = document.querySelectorAll("[data-chat-composer-footer]");
    const hud = document.querySelector("[data-irisrail-host=hud]");
    return footers.length === 2 && footers[0].closest("[data-side-chat-pane]") && footers[1].contains(hud) &&
      hud.previousElementSibling.matches("[data-chat-composer-footer-controls]") && hud.nextElementSibling.id === "voice" &&
      document.getElementById("timeline-sentinel") === timeline && timeline.outerHTML === timelineHTML &&
      document.querySelectorAll("[data-irisrail-host=hud]").length === 1;
  }));
  const callsBeforeTabChanges = fixture.requests.length;
  await page.evaluate(() => fixturePanel.tab("a:thread:1", "diff"));
  await page.waitFor("切 Diff 清理高亮", () => !document.documentElement.dataset.irisrailRightThread && !childUI.buttons()[0].hasAttribute("aria-current"));
  await page.evaluate(() => fixturePanel.tab("a:thread:1", "thread:native-child", "thread"));
  await page.waitFor("切回子会话恢复高亮", () => childUI.buttons()[0].getAttribute("aria-current") === "true");
  await page.evaluate(() => fixturePanel.close("a:thread:1"));
  await page.waitFor("右栏关闭清理高亮", () => !document.documentElement.dataset.irisrailRightThread && !childUI.buttons()[0].hasAttribute("aria-current"));
  assert.equal(fixture.requests.length, callsBeforeTabChanges);

  await page.evaluate(async () => {
    await __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "other" } });
    window.releaseParent = fixtureRoutes.hold("thread:1");
    childUI.buttons()[0].click();
  });
  await page.waitFor("先发起父路由跳转", () => fixtureRoutes.calls.at(-1) === "thread:1");
  assert.ok(await page.evaluate(() => location.pathname === "/a/other" && fixturePanel.calls.length === 1));
  await page.evaluate(() => releaseParent());
  await page.waitFor("父路由到达后才打开右栏", () => fixturePanel.calls.at(-1).path === "/a/thread%3A1" &&
    fixturePanel.calls.length === 2 && openResults.at(-1)?.status === "opened" && openResults[1].requestId > openResults[0].requestId);
  await page.evaluate(() => childUI.buttons()[0].dispatchEvent(new MouseEvent("click", {
    bubbles: true, composed: true, cancelable: true, [navigator.platform.includes("Mac") ? "metaKey" : "ctrlKey"]: true
  })));
  await page.waitFor("组合点击在主区域打开并保持高亮", () => location.pathname === "/a/native-child" &&
    childUI.buttons()[0].getAttribute("aria-current") === "true" && !document.documentElement.dataset.irisrailRightThread && openResults.at(-1)?.status === "main");
  await page.evaluate(() => childUI.buttons()[1].dispatchEvent(new MouseEvent("auxclick", { bubbles: true, composed: true, cancelable: true, button: 1 })));
  await page.waitFor("中键在主区域打开", () => location.pathname === "/a/native-child-older" &&
    childUI.buttons()[1].getAttribute("aria-current") === "true" && openResults.at(-1)?.status === "main");
  assert.equal(await page.evaluate(() => fixturePanel.calls.length), 2);

  await page.evaluate(() => {
    childUI.pill().click();
  });
  assert.ok(await page.evaluate(() => childUI.pill().dataset.active === "true" && !childUI.drawer()));
  await page.evaluate(() => { childUI.pill().click(); document.querySelector("#go-chat").click(); });
  await page.waitFor("返回父会话的主输入框", () => location.pathname === "/a/thread%3A1" && ui("hud", ".ir-hud")?.checkVisibility());
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  await page.click(switchFor("显示关联子任务"), "modal");
  await page.waitFor("真实扩展设置开关卸载抽屉和 store 监听", () => !childUI.pill() && !childUI.drawer() && fixturePanel.count === 1);
}, { mv3: true, rightPanel: true, threads: base => [
  formalChild(base, "native-child", base.id, { createdAt: 2 }), formalChild(base, "native-child-older", base.id, { createdAt: 1 })
] }));

test("Edge avoids cropped IndexedDB subagent flicker on cold start, route switches and daemon reconnects", { timeout }, async t => {
  const coldGate = Promise.withResolvers(), coldStarted = Promise.withResolvers();
  t.after(() => coldGate.resolve());
  const baseRow = {
    id: "garden-journal", projectId: "project", title: "Design a garden journal", providerInstanceId: "sample-proxy",
    status: "completed", latestRunId: "run:garden-journal", latestRunStartedAt: "2026-11-01T00:00:00Z",
    latestRunCompletedAt: "2026-11-01T00:02:00Z", lastVisitedAt: "2026-11-01T00:03:00Z"
  };
  const failedSub = formalChild(baseRow, "garden-journal-sub-1", "garden-journal", { createdAt: 6, status: "failed" });
  const idleSubs = Array.from({ length: 5 }, (_, index) =>
    formalChild(baseRow, `garden-journal-sub-${index + 2}`, "garden-journal", { createdAt: 5 - index, status: "completed" }));
  const settledParent = { ...baseRow, id: "settled-parent", title: "Sketch the planting calendar" };
  const settledSubs = [1, 2].map(index => formalChild(baseRow, `settled-sub-${index}`, "settled-parent", { createdAt: index, status: "completed" }));
  const cachedShell = {
    origin: { serverVersion: "0.1.13", databaseMigration: 119, omitIdleSubagents: true, omitOlderSettled: true, snapshotAt: Date.now() },
    snapshot: { schemaVersion: 2, snapshotSequence: 999, projects: [{ id: "project", workspaceRoot: "/work" }],
      threads: [{ ...baseRow, id: "thread:1" }, baseRow, settledParent, failedSub] }
  };
  await withChat(t, async (page, fixture) => {
    await coldStarted.promise;
    await page.evaluate(addSidebarRows, [["garden-journal", "card", "pinned"], ["settled-parent", "card", "pinned"], ["other", "card", ""]]);
    await page.evaluate(childFixtureQueries);
    await page.waitFor("裁剪缓存先显示主行状态和原生相对时间", () => {
      const row = document.querySelector("#garden-journal");
      return row.dataset.irisrailState === "idle" && !childUI.pill("garden-journal") && !childUI.pill("settled-parent") &&
        !row.hasAttribute("data-irisrail-duration") && row.querySelector(".native-stamp").checkVisibility();
    });
    coldGate.resolve();
    await page.waitFor("完整快照到达后显示子任务数和完成耗时", () =>
      childUI.pill("garden-journal")?.textContent === "6" && childUI.pill("settled-parent")?.textContent === "2" &&
      document.querySelector("#garden-journal").dataset.irisrailDuration === "2m 00s");
    await page.evaluate(() => {
      childUI.pill("settled-parent").click();
      window.pillHistory = [];
      const record = () => window.pillHistory.push([
        childUI.pill("garden-journal")?.textContent ?? null,
        childUI.pill("settled-parent")?.textContent ?? null,
        childUI.buttons("settled-parent").length
      ]);
      record();
      new MutationObserver(record).observe(document.querySelector("[data-slot=sidebar-content]"), {
        subtree: true, childList: true, characterData: true, attributes: true
      });
    });

    const holdView = () => {
      const gate = Promise.withResolvers(), started = Promise.withResolvers();
      t.after(() => gate.resolve());
      fixture.control.view = ref => {
        if (ref.detailOnly) return;
        started.resolve();
        return gate.promise;
      };
      return { gate, started };
    };

    let hold = holdView();
    await page.evaluate(() => __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "other" } }));
    await hold.started.promise;
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)));
    assert.deepEqual(await page.evaluate(() => [childUI.pill("garden-journal")?.textContent, childUI.pill("settled-parent")?.textContent,
      childUI.buttons("settled-parent").length]), ["6", "2", 2]);
    hold.gate.resolve();
    fixture.control.view = undefined;

    await page.click("#new-thread");
    await page.waitFor("切草稿页保持完整子任务数", () => location.pathname === "/draft/new");

    await page.evaluate(() => {
      fixtureConnected = false;
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)));

    hold = holdView();
    await page.evaluate(() => {
      fixtureConnected = true;
      fixtureGeneration = "fixture-reconnected";
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await hold.started.promise;
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)));
    hold.gate.resolve();
    fixture.control.view = undefined;

    const history = await page.evaluate(() => window.pillHistory);
    assert.ok(history.length >= 1);
    assert.ok(history.every(([garden-journal, settled, buttons]) => garden-journal === "6" && settled === "2" && buttons === 2),
      `unexpected subagent flicker: ${JSON.stringify(history)}`);
  }, {
    paired: true,
    cachedShell,
    initialView: ref => {
      if (ref.detailOnly) return;
      coldStarted.resolve();
      return coldGate.promise;
    },
    threads: base => [
      { ...base, id: "other" }, baseRow, settledParent, failedSub, ...idleSubs, ...settledSubs
    ]
  });
});

test("Edge actively reconnects mark-unread after departing and exits after a confirmed unpaired probe", { timeout }, t => withChat(t, async (page, fixture) => {
  const thread = fixture.data.threads[0], unread = '.ir-row-actions [data-action="unread"]';
  thread.lastVisitedAt = "2026-11-28T18:00:00Z";
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("当前会话可标未读", unread => !ui("row", unread).disabled, unread);
  await page.evaluate(() => {
    const navigate = __TSR_ROUTER__.navigate.bind(__TSR_ROUTER__);
    __TSR_ROUTER__.navigate = function(request) {
      if (request.params.draftId) {
        fixtureOffline = true;
        document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
      }
      return navigate(request);
    };
    window.fixtureWake = async () => {
      if (fixtureOffline) {
        await new Promise(resolve => setTimeout(resolve, 30));
        fixtureOffline = false;
        document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
      }
      return fixtureDesktop.status();
    };
  });
  fixture.control.command = command => {
    if (command.type !== "thread.mark-unread") return false;
    thread.lastVisitedAt = "2026-11-01T00:01:59.999Z";
    fixture.data.snapshotSequence++;
    return true;
  };
  await page.hover("#live [data-sidebar-row]");
  await clickRowAction(page, unread);
  await page.waitFor("离开后成功标未读", () => location.pathname === "/draft/new" &&
    document.querySelector("#live").dataset.irisrailState === "completed-unread");
  assert.equal(fixture.commands.length, 1);
  assert.ok(await page.evaluate(() => fixtureWakeCalls === 1));
  const unpairedAt = Date.now();
  await page.evaluate(() => {
    fixtureConnected = false; fixtureStatusEnvironment = null;
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
    ui("row", '.ir-row-actions [data-action="archive"]').click();
  });
  await page.waitFor("探测确认未配对后立即解除忙碌", () => !ui("notices", ".ir-notice").hidden &&
    ui("notices", ".ir-notice").textContent.includes("请先在 IrisRail 设置中连接"));
  assert.ok(Date.now() - unpairedAt < 1000);
  assert.equal(fixture.commands.length, 1);
}, { paired: true }));

test("Edge quota reads unavailable and stale accounts in drafts, with gateway status preserved offline", { timeout }, t => withChat(t, async (page, fixture) => {
  const ago = new Date(Date.now() - 60000).toISOString();
  fixture.quotas.demo_secondary = { ...fixture.quotas.demo_secondary, checkedAt: ago, stale: true };
  await page.click("#new-thread");
  await page.waitFor("草稿显示上次周额度和零上下文", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%" &&
    ui("hud", '.ir-hud [data-part="context"]')?.textContent === "0%");
  await page.click(hud, "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-quota-card").innerText), /上次读数/);
  assert.match(await page.evaluate(() => ui("hud", ".ir-context-totals").innerText), /0 \/ 1,049k tokens/);
  await page.press("Escape");
  fixture.quotas.demo_secondary = { instanceId: "demo_secondary", label: "Antigravity", status: "unavailable" };
  await page.evaluate(triggerRevision);
  await page.waitFor("探针超时仍保留额度和上下文", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%" &&
    ui("hud", '.ir-hud [data-part="context"]')?.textContent === "0%" && ui("hud", ".ir-stale-dot"));
  await page.evaluate(() => {
    choose("remote-gateway", "gateway");
    fixtureOffline = true;
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("离线仍识别自定义网关", () => ui("hud", '.ir-hud [data-part="quota-status"]')?.textContent === "自定义网关");
}, { paired: true }));

test("Edge streams bounded detail and fallback TPS, plots official history and fetches child usage only on demand", { timeout }, t => withChat(t, async (page, fixture) => {
  const thread = fixture.data.threads[0], now = Date.now();
  const report = (ordinal, outputTokens, cachedInputTokens = 100, inputTokens = 200) => ({
    id: "turn-" + ordinal, ordinal, providerThreadId: "provider-thread", status: "completed", startedAt: ordinal * 2000,
    completedAt: ordinal * 2000 + 1000, turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens, cachedInputTokens, inputTokens }
  });
  const projection = fixture.detail.projection;
  const running = { id: "running", ordinal: 3, providerThreadId: "provider-thread", status: "running", startedAt: now };
  projection.providerTurns = [report(1, 20), report(2, 40), running];
  const child = formalChild(thread, "exec", thread.id, { lastVisitedAt: "2026-11-28T18:00:00Z" });
  const side = { ...formalChild(thread, "quote", thread.id), relationshipToParent: "side_chat" };
  fixture.data.threads.push(child, side);
  const childDetail = bounded("exec");
  childDetail.projection.providerTurns = [report(1, 200, 940, 1000)];
  fixture.details.set("exec", childDetail);
  Object.assign(thread, { status: "running", latestRunStartedAt: now });
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("开始运行中采样", () => document.querySelector("#live").dataset.irisrailState === "running");
  assert.ok(!fixture.views.some(view => view.threadId === "exec"));
  await page.click(hud, "hud");
  await page.waitFor("有界子任务用量", () => /关联子任务（1）.*1.2k tokens.*缓存 94%/.test(ui("hud", ".ir-child-usage")?.textContent));
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId === "exec").length, 1);
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId === "quote").length, 0);
  assert.match(await page.evaluate(() => ui("hud", ".ir-spark-card").textContent), /峰值 40 tok\/s · 均值 30 tok\/s/);
  await page.hover('[data-spark-point="1"]', "hud");
  await page.waitFor("悬停显示回合速度与输出量", () => /第 2 轮 · 40 tok\/s · 40 输出 tokens/.test(ui("hud", ".ir-spark-caption").textContent));
  const overviewCount = fixture.views.filter(view => !view.detailOnly).length;
  projection.providerThreads[0].contextUsage.usedTokens = 62;
  fixture.detail.snapshotSequence++;
  await page.evaluate(async () => {
    await new Promise(resolve => setTimeout(resolve, 350));
    document.querySelector("#timeline-sentinel p").append(" 流式输出".repeat(30));
  });
  await page.waitFor("主时间线文本产生估算点", () => ui("hud", '.ir-hud [data-part="tps"]')?.textContent.startsWith("≈") &&
    ui("hud", ".ir-spark").querySelectorAll("[data-spark-point]").length === 3);
  await page.waitFor("轻量轮询刷新上下文", () => ui("hud", '.ir-hud [data-part="context"]')?.textContent === "62%");
  assert.equal(fixture.views.filter(view => !view.detailOnly).length, overviewCount);
  Object.assign(running, report(3, 60), { startedAt: now, completedAt: now + 1000 });
  thread.status = "completed";
  fixture.detail.snapshotSequence++; fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("完结立即恢复精确吞吐", () => ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "60 tok/s");
  await page.press("Escape");
  await page.click(hud, "hud");
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId === "exec").length, 1);
}, { paired: true, rightPanel: true }));

test("Edge keeps row widths steady in every row layout and shows an immediate clamped tooltip", { timeout }, t => withChat(t, async (page, fixture) => {
  const base = fixture.data.threads[0], ids = ["layout-card", "layout-double", "layout-single", "layout-flat"];
  for (const id of ids) {
    const thread = { ...base, id, lastVisitedAt: "2026-11-28T18:00:00Z" };
    fixture.data.threads.push(thread, formalChild(thread, id + "-child", id));
  }
  fixture.data.snapshotSequence++;
  await page.evaluate(addSidebarRows, [[ids[0], "card", "pinned"], [ids[1], "folder", "folder:test", "footer"],
    [ids[2], "folder", "folder:test", "contents"], [ids[3], "slim", ""]]);
  await page.evaluate(triggerRevision);
  await page.waitFor("四种行都有子任务入口", ids => ids.every(id => document.querySelector("#" + id + ' [data-irisrail-host="row"]')
    ?.shadowRoot.querySelector(".ir-subagent-pill")), ids);
  for (const id of ids) {
    await page.hover("textarea");
    const measure = id => {
      const row = document.getElementById(id), host = row.querySelector('[data-irisrail-host="row"]'), root = host.shadowRoot;
      const toolbar = root.querySelector(".ir-row-actions"), pill = root.querySelector(".ir-subagent-pill");
      const action = row.querySelector(".native-action");
      return { widths: [...row.querySelectorAll(".truncate")].map(node => node.getBoundingClientRect().width),
        glass: toolbar.checkVisibility(), pill: pill.checkVisibility(), fits: toolbar.getBoundingClientRect().right <= pill.getBoundingClientRect().left &&
          pill.getBoundingClientRect().right <= action.getBoundingClientRect().left };
    };
    const before = await page.evaluate(measure, id);
    assert.equal(before.glass, false); assert.equal(before.pill, true);
    await page.hover("#" + id + " [data-sidebar-row]");
    const after = await page.evaluate(measure, id);
    assert.deepEqual(after.widths, before.widths, id);
    assert.ok(after.glass && after.pill && after.fits, id);
  }
  await openRowActions(page, ids.at(-1));
  const button = ".ir-row-actions [data-action=archive]";
  const point = await page.evaluate((id, button) => {
    const target = document.getElementById(id).querySelector('[data-irisrail-host="row"]').shadowRoot.querySelector(button);
    const box = target.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, ids.at(-1), button);
  await page.mouse("mouseMoved", point.x, point.y);
  await page.waitFor("即时黑底提示与无障碍标签", (id, selector) => {
    const scope = document.querySelector("#" + id + ' [data-irisrail-host="row"]').shadowRoot;
    const button = scope.querySelector(selector), tip = scope.querySelector(".ir-tooltip:popover-open"), box = tip?.getBoundingClientRect();
    return button.getAttribute("aria-label") === "归档会话" && !button.title &&
      tip?.textContent === "归档会话" && box.left >= 0 && box.right <= innerWidth && getComputedStyle(tip).pointerEvents === "none";
  }, ids.at(-1), button);
  await page.hover("textarea");
  assert.ok(await page.evaluate(id => !document.getElementById(id).querySelector('[data-irisrail-host="row"]')
    .shadowRoot.querySelector(".ir-tooltip:popover-open"), ids.at(-1)));
}, { paired: true }));

test("selection actions appear once after a drag or keyboard selection finishes", { timeout }, t => withChat(t, async page => {
  const points = await page.evaluate(() => {
    const paragraph = document.querySelector("#timeline-sentinel p"), host = document.querySelector('[data-irisrail-host="followup"]');
    paragraph.textContent = "Select part of this conversation for a separate question";
    paragraph.dataset.assistantCitationSource = "main-message";
    window.appearances = 0;
    new MutationObserver(records => {
      if (!host.hidden) appearances += records.filter(record => record.oldValue !== null).length;
    }).observe(host, { attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
    window.settled = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))));
    window.actionState = () => [!host.hidden, appearances];
    return [0, 6, 12, 20, 28].map(offset => {
      const range = document.createRange(); range.setStart(paragraph.firstChild, offset); range.collapse(true);
      const box = range.getBoundingClientRect();
      return [box.x, box.y + box.height / 2];
    });
  });
  await page.mouse("mousePressed", ...points[0]);
  for (const point of points.slice(1)) {
    await page.mouse("mouseMoved", ...point);
    await page.evaluate(() => settled());
    assert.deepEqual(await page.evaluate(() => actionState()), [false, 0]);
  }
  await page.mouse("mouseReleased", ...points.at(-1));
  await page.evaluate(() => settled());
  assert.equal((await page.evaluate(() => getSelection().toString())).length, 28);
  assert.deepEqual(await page.evaluate(() => actionState()), [false, 0]);
  await page.evaluate(() => {
    const cite = document.createElement("button");
    cite.id = "native-cite"; cite.setAttribute("aria-label", "Cite selection in composer"); cite.textContent = "Cite";
    cite.style.cssText = "position:fixed;left:430px;top:280px";
    document.body.append(cite);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await page.waitFor("松手后伴随引用仅显示一次", () => actionState()[0] && appearances === 1);
  await page.evaluate(() => { document.querySelector("#native-cite").remove(); });
  await page.waitFor("原生引用关闭时侧聊操作收起", () => !actionState()[0]);
  await page.evaluate(() => {
    const paragraph = document.querySelector("#timeline-sentinel p");
    delete paragraph.dataset.assistantCitationSource;
    paragraph.setAttribute("role", "button");
    getSelection().collapse(paragraph.firstChild, 0);
  });
  await page.mouse("mousePressed", ...points[1]);
  await page.mouse("mouseMoved", ...points[3]);
  await page.evaluate(() => settled());
  assert.deepEqual(await page.evaluate(() => actionState()), [false, 1]);
  await page.mouse("mouseReleased", ...points[3]);
  await page.waitFor("第二次拖选完成后显示一次", () => actionState()[0] && appearances === 2);
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Shift", code: "ShiftLeft", modifiers: 8, windowsVirtualKeyCode: 16 });
  for (let step = 0; step < 3; step++) {
    await page.press("ArrowRight", 8);
    await page.evaluate(() => settled());
    assert.deepEqual(await page.evaluate(() => actionState()), [false, 2]);
  }
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 });
  await page.waitFor("释放 Shift 后显示最后的选区", () => actionState()[0] && appearances === 3);
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.waitFor("清空选区关闭操作", () => !actionState()[0] && appearances === 3);
}, { paired: true, rightPanel: true }));

test("Edge quote creates a native Side Chat, fills its composer and groups it separately", { timeout }, t => withChat(t, async (page, fixture) => {
  const main = fixture.data.threads[0];
  fixture.control.command = command => {
    if (command.type !== "thread.fork") return false;
    fixture.data.threads.push({ ...main, id: command.targetThreadId, title: command.title, creationSource: "web",
      lineage: { parentThreadId: main.id, rootThreadId: main.id, sideChat: true, relationshipToParent: "fork" } });
    fixture.data.snapshotSequence++;
    return true;
  };
  const select = async (selector, text) => {
    const [start, end] = await page.evaluate((selector, text) => {
      const node = document.querySelector(selector);
      node.innerText = text;
      node.scrollIntoView({ block: "nearest" });
      const range = document.createRange();
      range.selectNodeContents(node);
      const boxes = [...range.getClientRects()];
      const first = boxes[0], last = boxes.at(-1);
      return [[first.left + 0.25, first.top + first.height / 2], [last.right - 0.25, last.top + last.height / 2]];
    }, selector, text);
    await page.mouse("mousePressed", ...start);
    await page.mouse("mouseMoved", ...end);
    await page.mouse("mouseReleased", ...end);
  };
  await select("#live [data-sidebar-row] > span:first-child", "侧栏文字");
  assert.ok(await page.evaluate(() => document.querySelector('[data-irisrail-host="followup"]').hidden));
  await page.evaluate(() => {
    const cite = document.createElement("button");
    cite.id = "native-cite"; cite.className = "fixed"; cite.setAttribute("aria-label", "Cite");
    cite.innerHTML = '<svg class="lucide-quote" width="12" height="12"></svg> 引用';
    cite.style.cssText = "position:fixed;left:420px;top:280px;height:31px;border-radius:12px;z-index:1234;background:#fff9;backdrop-filter:blur(14px)";
    document.body.append(cite);
  });
  await select("#timeline-sentinel p", "第一段引文\nSecond selected line");
  const docked = (side, top) => {
    const native = document.querySelector("#native-cite"), follow = ui("followup", ".ir-followup");
    const a = native.getBoundingClientRect(), b = follow.getBoundingClientRect(), css = getComputedStyle(follow);
    return follow.checkVisibility() && follow.textContent === "在侧边聊天中提问" && b.top === top && b.height === a.height &&
      css.borderRadius === "12px" && css.zIndex === "1234" && css.backdropFilter === "blur(14px)" &&
      Math.abs(side === "right" ? b.left - a.right - 4 : a.left - b.right - 4) < 1;
  };
  await page.waitFor("与原生引用并排", docked, "right", 280);
  await page.evaluate(() => Object.assign(document.querySelector("#native-cite").style, { left: "916px", top: "330px" }));
  await page.waitFor("原生引用移动后自动反向停靠", docked, "left", 330);
  await page.click(".ir-followup", "followup");
  await page.waitFor("原生右栏打开", () => fixturePanel.calls.length > 0);
  assert.equal(await page.evaluate(() => document.querySelector("[data-side-chat-pane]").dataset.sideChatPane), fixture.commands[0]?.targetThreadId);
  await page.waitFor("右栏输入框已填写", () => document.querySelector("[data-side-chat-pane] textarea")?.value.length);
  const inputState = await page.evaluate(() => {
    const input = document.querySelector('[data-side-chat-pane] textarea');
    return { value: input?.value, active: document.activeElement === input, selection: getSelection().toString(),
      cursor: [input?.selectionStart, input?.selectionEnd], path: location.pathname };
  });
  const quoteText = "> 第一段引文\n> Second selected line\n\n";
  assert.deepEqual(inputState, { value: quoteText, active: true, selection: "", cursor: [quoteText.length, quoteText.length], path: "/a/thread%3A1" });
  const [command] = fixture.commands;
  assert.deepEqual(command, { type: "thread.fork", commandId: command.commandId, createdBy: "user", creationSource: "web",
    sourceThreadId: main.id, targetThreadId: command.targetThreadId, sourcePoint: { type: "latest_stable" },
    sideChat: true, title: "第一段引文 Second selected line" });
  assert.match(command.targetThreadId, /^[0-9a-f-]{36}$/);
  await page.waitFor("追问纳入抽屉", () => ui("row", ".ir-subagent-pill")?.textContent === "1");
  await select("#timeline-sentinel p", "追加引文");
  await page.waitFor("新选区可追加到侧聊", () => ui("followup", ".ir-followup").checkVisibility());
  await page.click(".ir-followup", "followup");
  await page.waitFor("复用已打开侧聊并追加到草稿末尾", () => {
    const input = document.querySelector("[data-side-chat-pane] textarea");
    return input.value === "> 第一段引文\n> Second selected line\n\n> 追加引文\n\n" &&
      input === document.activeElement && input.selectionEnd === input.value.length;
  });
  assert.equal(fixture.commands.length, 1);
  await page.hover("#live [data-sidebar-row]");
  await page.click(".ir-subagent-pill", "row");
  await page.waitFor("追问标记与激活态", () => ui("subagents", '[aria-current="true"] .ir-subagent-badge')?.textContent === "侧聊");
  await page.click(hud, "hud");
  assert.ok(await page.evaluate(() => !ui("hud", ".ir-child-usage")));
}, { paired: true, rightPanel: true }));

test("Edge top toasts restart, pause on hover and replace an old undo action", { timeout }, t => withChat(t, async (page, fixture) => {
  const error = () => document.dispatchEvent(new Event("irisrail:notification-error:v1"));
  await page.evaluate(error);
  const first = await page.evaluate(() => ui("notices", ".ir-notice").dataset.pulse);
  assert.equal(await page.evaluate(() => getComputedStyle(ui("notices", ".ir-notice")).top), "52px");
  await page.evaluate(error);
  assert.notEqual(await page.evaluate(() => ui("notices", ".ir-notice").dataset.pulse), first);
  await page.hover(".ir-notice", "notices");
  await delay(4100);
  assert.ok(await page.evaluate(() => !ui("notices", ".ir-notice").hidden));
  await page.hover("textarea");
  await page.waitFor("移出后恢复普通提示计时", () => ui("notices", ".ir-notice").hidden);
  await page.hover("#live [data-sidebar-row]");
  await clickRowAction(page, '.ir-row-actions [data-action="archive"]');
  await page.waitFor("归档提示带撤销", () => ui("notices", '[aria-label="撤销归档"]')?.checkVisibility());
  assert.equal(fixture.commands.length, 1);
  await page.evaluate(error);
  assert.ok(await page.evaluate(() => !ui("notices", ".ir-notice").hidden && !ui("notices", '[aria-label="撤销归档"]')));
}, { paired: true }));

test("Edge reveals only the 20px trigger, preserves native row clicks and keeps the expanded controls reachable", { timeout }, t => withChat(t, async page => {
  await page.evaluate(() => {
    window.nativeRowClicks = 0;
    document.querySelector("#live [data-sidebar-row]").addEventListener("click", () => nativeRowClicks++, true);
  });
  await page.hover("#live [data-sidebar-row]");
  assert.deepEqual(await page.evaluate(() => {
    const bar = ui("row", ".ir-row-actions"), { width, height } = bar.getBoundingClientRect();
    return [width, height, getComputedStyle(bar.querySelector(".ir-action-strip")).visibility];
  }), [20, 20, "hidden"]);
  await page.click("#live [data-sidebar-row]", null, { x: 45, y: 15 });
  assert.equal(await page.evaluate(() => nativeRowClicks), 1);
  await openRowActions(page);
  const [archive, unread, onRow] = await page.evaluate(() => {
    const point = node => { const rect = node.getBoundingClientRect(); return [rect.left + rect.width / 2, rect.top + rect.height / 2]; };
    return [point(ui("row", '[data-action="archive"]')), point(ui("row", '[data-action="unread"]')), point(document.querySelector("#live [data-sidebar-row]"))];
  });
  await page.mouse("mouseMoved", ...archive); await page.mouse("mouseMoved", ...onRow); await page.mouse("mouseMoved", ...unread);
  await page.waitFor("横向移入胶囊动作不收起", () => ui("row", ".ir-row-actions").dataset.open === "true");
  await page.hover("textarea");
  await page.waitFor("移出会话行立即折叠", () => ui("row", ".ir-action-strip").getBoundingClientRect().width === 0);
  await page.hover("#live [data-sidebar-row]");
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Alt", code: "AltLeft", modifiers: 1, windowsVirtualKeyCode: 18 });
  await page.waitFor("Option 展开当前行", () => ui("row", ".ir-action-strip").checkVisibility({ visibilityProperty: true }));
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 });
  await page.waitFor("释放 Option 收起", () => !ui("row", ".ir-action-strip").checkVisibility({ visibilityProperty: true }));
  assert.equal(await page.evaluate(() => nativeRowClicks), 1);
}));

test("Edge clamps captured drags beyond the first and last rows and scrolls near the sidebar edge", { timeout }, t => withChat(t, async page => {
  const ids = ["clamp-a", "clamp-b", "clamp-c"];
  await page.evaluate(addSidebarRows, ids.map(id => [id, "folder", "folder:clamp"]));
  await page.waitFor("可拖文件夹行", () => document.querySelector("#clamp-c [data-irisrail-host=row]")?.shadowRoot);
  const bounds = (id, atTop, offset) => {
    const side = document.querySelector("[data-slot=sidebar-inner]").getBoundingClientRect();
    const rect = document.getElementById(id).getBoundingClientRect();
    const edge = atTop ? rect.top : rect.bottom;
    return [side.right + 3, edge + offset, edge];
  };
  await startRowDrag(page, "clamp-c");
  const [x, y, edge] = await page.evaluate(bounds, "clamp-a", true, -10);
  await page.mouse("mouseMoved", x, y);
  await page.waitFor("首行上方夹紧", edge => document.querySelector(".ir-row-drop")?.getBoundingClientRect().top === edge, edge);
  await page.mouse("mouseReleased", x, y);
  assert.deepEqual(await page.evaluate(orderedRows), ["clamp-c", "clamp-a", "clamp-b"]);
  await startRowDrag(page, "clamp-c");
  const [lastX, lastY, lastEdge] = await page.evaluate(bounds, "clamp-b", false, 11);
  await page.mouse("mouseMoved", lastX, lastY);
  await page.waitFor("末行下方夹紧", edge => document.querySelector(".ir-row-drop")?.getBoundingClientRect().top === edge, lastEdge);
  await page.mouse("mouseReleased", lastX, lastY);
  assert.deepEqual(await page.evaluate(orderedRows), ["clamp-a", "clamp-b", "clamp-c"]);
  assert.equal(await page.evaluate(() => !!document.querySelector("[data-irisrail-dragging]")), false);
  await page.evaluate(addSidebarRows, Array.from({ length: 24 }, (_, index) => [`scroll-${index}`, "folder", "folder:clamp"]));
  await startRowDrag(page, "clamp-a");
  const endpoint = await page.evaluate(() => {
    const box = document.querySelector("[data-slot=scroll-area-viewport]").getBoundingClientRect();
    return [box.left + 16, box.bottom - 6];
  });
  await page.mouse("mouseMoved", ...endpoint);
  await page.waitFor("到下边缘时滚动", () => document.querySelector("[data-slot=scroll-area-viewport]").scrollTop > 10);
  await page.press("Escape"); await page.mouse("mouseReleased", ...endpoint);
}, { paired: true }));

test("Edge keeps Antigravity quota during refresh, failure, reconnect and reload and fits usage cards in one view", { timeout }, t => withChat(t, async (page, fixture) => {
  const now = Date.now(), checkedAt = new Date(now - 60000).toISOString();
  const source = fixture.quotas.demo_secondary;
  source.checkedAt = checkedAt;
  const ends = source.pools.gemini.windows;
  for (const item of ends) item.resetsAt = new Date(now + (item.kind === "week" ? 4 * 86400000 : 4 * 3600000)).toISOString();
  fixture.detail.projection.providerTurns.push({ ...fixture.detail.projection.providerTurns[0], id: "turn-two", ordinal: 2, startedAt: 2500, completedAt: 3500 });
  await page.evaluate(() => { choose("demo_secondary", "gemini-fast"); fixtureShellRevision++; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")); });
  await page.waitFor("AGY 有效读数", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%");
  await page.click(hud, "hud");
  const measured = await page.evaluate(() => {
    const detail = ui("hud", ".ir-detail");
    const cards = [...detail.querySelectorAll(".ir-quota-window")].map(node => node.getBoundingClientRect());
    return { width: detail.offsetWidth, height: detail.offsetHeight, noOverflow: detail.scrollHeight <= detail.clientHeight + 1,
      heights: cards.map(box => box.top), widths: cards.map(box => box.width),
      spark: detail.querySelector(".ir-spark")?.getBoundingClientRect().height, stats: detail.querySelectorAll(".ir-token-grid > div").length, sections: [...detail.querySelectorAll(".ir-metric-section")].map(node => node.offsetHeight) };
  });
  assert.equal(measured.width, 440);
  assert.ok(measured.noOverflow && measured.height <= 545, JSON.stringify(measured));
  assert.deepEqual(measured.heights, [measured.heights[0], measured.heights[0]]);
  assert.deepEqual(measured.widths, [measured.widths[0], measured.widths[0]]);
  assert.equal(measured.spark, 40);
  assert.equal(measured.stats, 4);
  const refreshing = Promise.withResolvers();
  t.after(refreshing.resolve);
  fixture.control.refreshQuota = async () => {
    await refreshing.promise;
    fixture.quotas.demo_secondary = { instanceId: "demo_secondary", status: "unavailable" };
  };
  await page.click('[aria-label="刷新配额"]', "hud");
  await page.waitFor("后台刷新保留原百分比", () => ui("hud", ".ir-quota-banner").innerText.includes("正在同步最新额度") && ui("hud", '.ir-hud [data-part=week]').textContent === "周43%");
  refreshing.resolve();
  await page.waitFor("刷新失败仍显示百分比和重试", () => ui("hud", ".ir-quota-banner").innerText.includes("已失效") &&
    ui("hud", ".ir-quota-banner button").innerText === "重试" && ui("hud", ".ir-hud .ir-stale-dot") && ui("hud", '.ir-hud [data-part=week]').textContent === "周43%");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.quotas.cache.v1")).a.demo_secondary.checkedAt), checkedAt);
  await page.evaluate(() => {
    fixtureOffline = true; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("守护离线仍显示沿用读数", () => ui("hud", ".ir-quota-banner").innerText.includes("已失效") &&
    ui("hud", '.ir-hud [data-part=week]').textContent === "周43%");
  await page.evaluate(async () => {
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:dispose"));
    const script = document.createElement("script");
    script.src = "/runtime.js";
    await new Promise(resolve => { script.onload = resolve; document.head.append(script); });
  });
  await page.waitFor("脚本重装从 localStorage 恢复", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%" &&
    ui("hud", ".ir-hud .ir-stale-dot"));
}, { paired: true }));

test("Edge summarizes 23 children with four requests at a time, caches empty details and previews only the latest active child", { timeout }, t => withChat(t, async (page, fixture) => {
  const parent = fixture.data.threads[0], children = fixture.data.threads.slice(1);
  const now = Date.now(), account = fixture.quotas.demo_secondary;
  account.checkedAt = new Date(now - 60000).toISOString();
  for (const window of account.pools.gemini.windows) window.resetsAt = new Date(now + (window.kind === "week" ? 4 * 86400000 : 4 * 3600000)).toISOString();
  const turn = fixture.detail.projection.providerTurns[0];
  fixture.detail.projection.providerTurns.push({ ...turn, id: "turn-two", ordinal: 2, startedAt: 2500, completedAt: 3500 });
  let live = 0, peak = 0;
  fixture.control.view = async ({ detailOnly, threadId }) => {
    if (!detailOnly || threadId === parent.id) return;
    peak = Math.max(peak, ++live);
    await delay(45);
    live--;
  };
  for (const child of children) fixture.details.set(child.id, bounded(child.id));
  const billed = fixture.details.get("usage-0").projection;
  billed.providerTurns = [{ id: "child-turn", providerThreadId: "provider-thread", status: "completed", startedAt: 1000, completedAt: 2000,
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens: 97_000_000, inputTokens: 32_700_000, cachedInputTokens: 31_784_400 } }];
  children[22].status = "running";
  children[22].latestRunStartedAt = Date.now() - 3000;
  children[21].pendingRuntimeRequest = { kind: "user_input" };
  fixture.data.snapshotSequence++;
  await page.evaluate(childFixtureQueries);
  await page.evaluate(() => choose("demo_secondary", "gemini-fast"));
  await page.evaluate(triggerRevision);
  await page.waitFor("有效的 Antigravity 配额双窗口", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%");
  await page.waitFor("最新活跃项自动预览", () => childUI.pill()?.querySelector("svg")?.getBoundingClientRect().width === 11 &&
    childUI.buttons().length === 1 && childUI.buttons()[0].dataset.childThread === "usage-22");
  await page.click(hud, "hud");
  await page.waitFor("同步中副标", () => ui("hud", ".ir-child-usage").innerText.includes("正在汇总…"));
  await page.waitFor("23 条汇总并显示账单覆盖 tooltip", () => {
    const usage = ui("hud", ".ir-child-usage");
    return usage.innerText.includes("关联子任务（23）") && usage.innerText.includes("129.7M tokens · 缓存 97.2%") &&
      !/\d+\/\d+|正在汇总/.test(usage.innerText) && usage.title === "其中 1 个已产生用量";
  });
  const layout = await page.evaluate(() => {
    const panel = ui("hud", ".ir-detail"), rows = [...panel.querySelectorAll(".ir-kv-list > .ir-kv-row")];
    const sections = [...panel.querySelectorAll(".ir-metric-section > .ir-metric-title strong")];
    const values = rows.map(row => row.querySelector(".ir-kv-value"));
    values.push(panel.querySelector(".ir-spark-card .ir-kv-value"));
    return { labels: rows.map(row => row.querySelector(".ir-kv-label").textContent),
      top: rows.map(row => row.getBoundingClientRect().top),
      right: values.map(value => value.getBoundingClientRect().right),
      sizes: [...sections, ...values].map(node => [getComputedStyle(node).fontSize, getComputedStyle(node).fontWeight]),
      actions: [...panel.querySelectorAll(".ir-detail-head button")].map(button => button.getAttribute("aria-label")),
      quotaCards: panel.querySelectorAll(".ir-quota-window").length, spark: panel.querySelector(".ir-spark")?.getBoundingClientRect().height,
      noOverflow: panel.scrollHeight <= panel.clientHeight + 1, height: panel.offsetHeight };
  });
  assert.deepEqual(layout.labels, ["当前模型", "缓存命中", "关联子任务（23）"]);
  assert.ok(layout.top[0] < layout.top[1] && layout.top[1] < layout.top[2]);
  assert.ok(layout.right.every(right => Math.abs(right - layout.right[0]) < 1), JSON.stringify(layout));
  assert.ok(layout.sizes.every(([size, weight]) => size === "12.5px" && weight === "600"));
  assert.deepEqual(layout.actions, ["刷新配额", "打开设置"]);
  assert.equal(layout.quotaCards, 2);
  assert.equal(layout.spark, 40);
  assert.ok(layout.noOverflow && layout.height >= 540 && layout.height <= 565, JSON.stringify(layout));
  assert.equal(peak, 4);
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId.startsWith("usage-")).length, 23);
  await page.press("Escape"); await page.click(hud, "hud");
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId.startsWith("usage-")).length, 23);
  Object.assign(children[22], { status: "completed" });
  delete children[21].pendingRuntimeRequest;
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("全部完成自动收起", () => childUI.pill()?.textContent === "23" && !childUI.drawer());
}, { paired: true, threads: base => Array.from({ length: 23 }, (_, index) => formalChild(base, `usage-${index}`, base.id, { createdAt: 100 + index })) }));

test("Edge hot-switches language and HUD quota period and exports clean Markdown from a native row menu", { timeout }, t => withChat(t, async (page, fixture) => {
  fixture.control.history = { projection: { thread: { id: "thread:1", title: "Fixture history" },
    messages: [{ role: "user", createdAt: "2026-11-30T09:00:00Z", content: "Question" },
      { role: "assistant", content: "```js\nconsole.log('history')\n```" }] } };
  await page.enableDownloads();
  await page.evaluate(() => {
    document.querySelector("#live [data-sidebar-row]").addEventListener("contextmenu", event => {
      event.preventDefault();
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu"); menu.style.cssText = "position:fixed;left:30px;top:136px;background:white;z-index:5000";
      menu.addEventListener("keydown", key => { if (key.key === "Escape") menu.remove(); });
      menu.innerHTML = '<button role="menuitem">Native item</button>';
      document.body.append(menu);
    });
  });
  await page.click(hud, "hud"); await page.click(gear, "hud");
  await page.click('[aria-label="EN"]', "modal");
  await page.waitFor("英文选项和 HUD 热更新", () => ui("modal", '[aria-label="Privacy & Host"]') &&
    ui("hud", '.ir-detail[aria-label="Usage details"]') && ui("hud", ".ir-hud").textContent.includes("Week"));
  assert.deepEqual(await page.evaluate(() => {
    const panel = ui("hud", ".ir-detail");
    return [panel.querySelector(".ir-kv-list").previousElementSibling.innerText,
      ...[...panel.querySelectorAll(".ir-kv-label")].map(node => node.textContent),
      ...[...panel.querySelectorAll(".ir-threshold")].map(node => node.getAttribute("aria-label"))];
  }), ["Conversation overview", "Current model", "Cache hit rate", "Compaction guide 65%", "Auto-compaction threshold 80%"]);
  await page.click('[aria-label="Subscription quota"]', "modal");
  await page.click('[aria-label="Auto Alert"]', "modal");
  assert.ok(await page.evaluate(() => ui("hud", ".ir-hud [data-part=week]") && !ui("hud", ".ir-hud [data-part=five]")));
  await page.click('[aria-label="Privacy & Host"]', "modal");
  assert.match(await page.evaluate(() => ui("modal", '[role=tabpanel]:not([hidden])').innerText), /Connect the IrisRail local daemon/);
  await page.click('[aria-label="Sidebar"]', "modal");
  for (const label of ["More conversation actions (⋯)", "Drag to reorder", "Archive conversation", "Mark unread", "Export Markdown"]) {
    assert.ok(await page.evaluate(label => ui("modal", `[role="switch"][aria-label="${label}"]`), label));
  }
  await page.click(switchFor("Export Markdown"), "modal");
  await page.click('[aria-label="Privacy & Host"]', "modal");
  await page.press("Escape"); await page.press("Escape");
  await page.contextmenu("#live [data-sidebar-row]");
  await page.waitFor("原生菜单末尾追加英文导出", () => [...document.querySelectorAll("[data-irisrail-menu] button")].some(button => button.textContent === "Export Markdown"));
  await page.click("[data-irisrail-menu] button:last-child");
  await page.waitFor("关闭原生菜单", () => !document.querySelector('[role="menu"]'));
  const markdown = await page.downloaded("Fixture history.md");
  assert.match(markdown, /## User · 2026-11-30T09:00:00.000Z/);
  assert.ok(markdown.includes("```js\nconsole.log('history')\n```"));
  await page.click("#go-settings");
  await page.waitFor("外观页显示英文设置", () => ui("settings", '[aria-label="Privacy & Host"]'));
  await page.click('[aria-label="中文"]', "settings");
  await page.waitFor("切回中文时即时更新两个设置入口", () => ui("settings", '[aria-label="隐私与宿主"]') &&
    ui("modal", '[aria-label="隐私与宿主"][aria-selected=true]'));
  await page.click("#go-chat");
  await page.waitFor("返回会话后 HUD 保持中文", () => ui("hud", '.ir-detail[aria-label="用量明细"]') && ui("hud", ".ir-hud").textContent.includes("周"));
}, { mv3: true }));

test("Edge exports visible unpaired messages with fenced code when full history is unavailable", { timeout }, t => withChat(t, async page => {
  await page.enableDownloads();
  await page.evaluate(() => {
    document.querySelector("#timeline-sentinel").innerHTML = '<article data-message-id="first" data-message-role="assistant" data-created-at="2026-11-30T09:00:00Z">' +
      '<p>Visible answer</p><pre><code class="language-js">console.log(42);</code><button>Copy code</button></pre></article>';
  });
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="会话侧栏"]', "modal");
  await page.click(switchFor("导出 Markdown"), "modal");
  await page.press("Escape"); await page.press("Escape");
  await page.hover("#live [data-sidebar-row]");
  await clickRowAction(page, '[role="toolbar"] [aria-label="导出 Markdown"]');
  const markdown = await page.downloaded("会话 thread-1.md");
  assert.match(markdown, /## Assistant · 2026-11-30T09:00:00.000Z\n\nVisible answer/);
  assert.ok(markdown.includes("```js\nconsole.log(42);\n```"));
  assert.doesNotMatch(markdown, /Copy code/);
}, { rightPanel: true }));
