import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";

const timeout = 30000;
const hud = 'button[aria-haspopup="dialog"]', gear = '[aria-label="打开设置"]';
const switchFor = name => `[role="switch"][aria-label="${name}"]`;

test("Edge lays out three inline metrics, sheds them in order and opens the glass detail", { timeout }, t => withChat(t, async page => {
  const initial = await page.evaluate(() => {
    const controls = document.querySelector('[data-chat-composer-footer] [data-chat-composer-actions="right"] > [data-chat-composer-footer-controls]');
    const host = document.querySelector('[data-irisrail-host="hud"]'), summary = ui("hud", ".ir-hud");
    const children = [...summary.children], rects = children.map(node => node.getBoundingClientRect());
    return { installed: document.querySelectorAll("body > #irisrail-root").length, mounted: controls.nextElementSibling === host && host.nextElementSibling.id === "voice",
      text: children.map(node => node.textContent), gaps: rects.slice(1).map((rect, index) => rect.left - rects[index].right),
      centered: rects.every(rect => Math.abs(rect.top + rect.height / 2 - (rects[0].top + rects[0].height / 2)) < 1),
      innerGaps: children.filter(node => node.dataset.part).map(node => node.lastElementChild.getBoundingClientRect().left - node.firstElementChild.getBoundingClientRect().right),
      insideGroup: controls.getBoundingClientRect().right <= host.getBoundingClientRect().left &&
        host.getBoundingClientRect().right <= host.nextElementSibling.getBoundingClientRect().left };
  });
  assert.deepEqual(initial, { installed: 1, mounted: true, text: ["周59%", "·", "缓存84.4%", "·", "35%"],
    gaps: [8, 8, 8, 8], centered: true, innerGaps: [3, 3, 4], insideGroup: true });
  for (const [width, expected] of [[620, ["quota", "context"]], [556, ["context"]], [510, []], [470, []], [1000, ["quota", "cache", "context"]]]) {
    await page.resize(width);
    await page.waitFor(`${width}px 宽度下的仪表`, (width, expected) => {
      const summary = ui("hud", ".ir-hud"), parts = [...summary.querySelectorAll("[data-part]")].map(node => node.dataset.part);
      return innerWidth === width && summary.hidden === !expected.length && JSON.stringify(parts) === JSON.stringify(expected);
    }, width, expected);
    assert.deepEqual(await page.evaluate(() => ["model", "voice", "send"].map(id => {
      const rect = document.getElementById(id).getBoundingClientRect();
      return rect.right <= innerWidth && rect.left >= 0 && rect.width;
    })), [112, 32, 32]);
  }
  await page.click(hud, "hud");
  const detail = await page.evaluate(() => {
    const panel = ui("hud", '[role="dialog"]'), head = panel.querySelector("header"), gear = head.querySelector("button");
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
  await page.click('[role="tab"][aria-label="底栏仪表"]', "modal");
  await page.press("ArrowRight");
  await page.press("Tab");
  const status = switchFor("侧栏状态色");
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
  await page.click('[role="tab"][aria-label="侧栏与排序"]', "settings");
  assert.equal(await page.evaluate(status => ui("settings", status).getAttribute("aria-checked"), status), "false");
  await page.click(status, "settings");
  assert.ok(await page.evaluate(status => ["settings", "modal"].every(kind => ui(kind, status).getAttribute("aria-checked") === "true") &&
    document.querySelector("#live").dataset.irisrailState === "completed-unread", status));
  await page.click('[role="tab"][aria-label="额度与预算"]', "settings");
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
