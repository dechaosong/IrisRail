import { version as pluginVersion } from "../src/version.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { installHostMenu, openSettingsForLoadedChat, selectLanguage, withChat } from "./browser-fixture.mjs";
import { bounded } from "./fixtures.mjs";
import { setTimeout as delay } from "node:timers/promises";

const timeout = 30000;
const hud = 'button[aria-haspopup="dialog"]', gear = '[aria-label="打开设置"]';
const moreAction = '[role="toolbar"] [data-action="more"]';
// Let Edge serialize the reference color without pinning a browser's OKLCH rounding.
function referenceStripe(page, color, alpha) {
  return page.evaluate((color, alpha) => {
    const swatch = document.createElement("span");
    swatch.style.color = `oklch(from ${color} l c h / ${alpha})`;
    document.head.append(swatch);
    const result = getComputedStyle(swatch).color;
    swatch.remove();
    return result;
  }, color, alpha);
}
async function clickRowControl(page, selector, id = "live") {
  const point = await page.evaluate((id, selector) => {
    const root = document.querySelector(`#${id} [data-irisrail-host=row]`).shadowRoot;
    const node = root.querySelector(selector);
    node.scrollIntoView({ block: "nearest" });
    const box = node.getBoundingClientRect();
    const point = [box.left + box.width / 2, box.top + box.height / 2];
    if (!node.contains(root.elementFromPoint(...point))) throw new Error(`无法点击 ${id} ${selector}`);
    return point;
  }, id, selector);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await page.mouse(type, ...point);
}
async function clickRowAction(page, selector, id = "live") {
  await page.hover(`#${id} [data-sidebar-row]`);
  await clickRowControl(page, selector, id);
}
async function sidebarSettings(page) {
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="会话栏"]', "modal");
}
async function closeSettings(page) {
  await page.press("Escape");
  await page.press("Escape");
}
function visibleRowActions(id = "live") {
  const root = document.querySelector(`#${id} [data-irisrail-host=row]`)?.shadowRoot;
  return [...root?.querySelectorAll('[role="toolbar"] [data-action]') ?? []]
    .filter(node => node.checkVisibility({ visibilityProperty: true })).map(node => node.dataset.action);
}
const switchFor = name => `[role="switch"][aria-label="${name}"]`;

test("project folder highlights follow the theme and disclosure without changing native icons or other headings", { timeout }, t => withChat(t, async page => {
  await page.click("#go-settings");
  await page.waitFor("embedded sidebar settings", () => ui("settings", '[role="tab"][aria-label="会话栏"]'));
  await page.click('[role="tab"][aria-label="会话栏"]', "settings");
  const toggle = "[data-setting=projectHeaderHighlight]";
  assert.equal(await page.evaluate(key => ui("settings", key).getAttribute("aria-checked"), toggle), "false");
  await page.evaluate(() => {
    const shelf = document.createElement("ul");
    shelf.id = "sample-folders";
    shelf.innerHTML = `<li data-testid="sidebar-project-folder"><button data-sidebar-row="folder:atlas" aria-expanded="true">
      <span aria-hidden="true">🌱</span><span class="truncate">Atlas</span><span>2</span></button></li>
      <li><button data-sidebar-row="shelf:working" aria-expanded="true"><span class="truncate">Working</span></button></li>`;
    document.querySelector("[data-slot=sidebar-inner]").append(shelf);
  });
  function appearance() {
    const [folder, working] = document.querySelectorAll("#sample-folders button");
    return {
      fill: getComputedStyle(folder).backgroundColor,
      weight: getComputedStyle(folder.querySelector(".truncate")).fontWeight,
      siblings: [...folder.children].filter(child => !child.matches(".truncate")).map(child => [child.outerHTML, getComputedStyle(child).fontWeight]),
      working: [getComputedStyle(working).backgroundColor, getComputedStyle(working.firstElementChild).fontWeight]
    };
  }
  const native = await page.evaluate(appearance);
  await page.click(toggle, "settings");
  for (const [theme, open, closed] of [
    ["dark", "rgb(36, 33, 31)", "rgb(26, 24, 23)"], ["light", "rgb(236, 233, 230)", "rgb(243, 241, 239)"]
  ]) {
    for (const [expanded, fill] of [[true, open], [false, closed]]) {
      await page.evaluate((theme, expanded) => {
        document.documentElement.style.colorScheme = theme;
        document.querySelector("#sample-folders button").setAttribute("aria-expanded", String(expanded));
      }, theme, expanded);
      const result = await page.evaluate(appearance);
      assert.equal(result.fill, fill);
      assert.equal(result.weight, "600");
      assert.deepEqual(result.siblings, native.siblings);
      assert.notEqual(result.working[0], fill);
      assert.equal(result.working[1], native.working[1]);
    }
  }
  await page.evaluate(() => { document.documentElement.style.removeProperty("color-scheme"); });
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).projectHeaderHighlight), true);
  await page.click(toggle, "settings");
  assert.deepEqual(await page.evaluate(appearance), native);
}));

test("Edge defaults to one quota window and fits five inline metrics at 28px and yields to the model, voice and send controls in order", { timeout }, t => withChat(t, async page => {
  assert.equal(await page.evaluate(() => document.querySelector("#irisrail-root").dataset.version), pluginVersion);
  assert.deepEqual(await page.evaluate(() => [...ui("hud", ".ir-hud").querySelectorAll("[data-part]")].map(node => node.dataset.part)), ["week", "cache", "tps"]);
  await page.waitFor("主会话用量已载入", () => ui("hud", '.ir-hud [data-part="cache"]')?.textContent === "缓存84.4%");
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  await page.click(switchFor("显示上下文占用"), "modal");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-version").textContent), `v${pluginVersion}`);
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
  assert.deepEqual(initial, { installed: 1, mounted: true, text: ["5h67%", "·", "周59%", "·", "缓存84.4%", "·", "0 tok/s", "·", "35%"],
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
    return { open: panel.matches(":popover-open"), surface: getComputedStyle(panel).backgroundColor,
      themeSurface: getComputedStyle(document.documentElement).getPropertyValue("--popover").trim(),
      blur: getComputedStyle(panel).backdropFilter, shadow: getComputedStyle(panel).boxShadow,
      topRight: Math.abs(rect.right - button.right) < 1 && Math.abs(rect.top - button.top) < 2,
      text: panel.textContent };
  });
  assert.ok(detail.open && detail.topRight);
  assert.equal(detail.blur, "none");
  assert.match(detail.shadow, /rgba\(0, 0, 0, /);
  assert.ok(detail.themeSurface && detail.surface !== "rgba(0, 0, 0, 0)");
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
  await openSettingsForLoadedChat(page);
  assert.ok(await page.evaluate(() => {
    const dialog = ui("modal", "dialog"), rect = dialog.getBoundingClientRect();
    return dialog.matches(":modal") && dialog.querySelector('[aria-label="关闭设置"]').matches(":focus") &&
      Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 1 && Math.abs(rect.top + rect.height / 2 - innerHeight / 2) < 1;
  }));
  await page.evaluate(() => {
    const select = ui("modal", ".ir-preset select");
    select.focus(); select.value = "专注极简";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.ok(await page.evaluate(() => {
    const select = ui("modal", ".ir-preset select");
    return select.value === "专注极简" && select.matches(":focus") && select.selectedOptions[0].text.includes("保留额度") &&
      ui("modal", ".ir-preset-field > span").textContent === select.value;
  }));
  await page.click('[role="tab"][aria-label="输入框"]', "modal");
  await page.press("ArrowRight");
  await page.press("Tab");
  assert.ok(await page.evaluate(() => ui("modal", "[data-setting=rowStripe]").matches(":focus")));
  await page.press("Tab");
  assert.ok(await page.evaluate(() => ui("modal", "[data-strength=rowStripeStrength]").matches(":focus")));
  await page.press("Tab");
  const status = switchFor("会话状态底色");
  assert.ok(await page.evaluate(status => ui("modal", status).matches(":focus"), status));
  await page.press(" ");
  assert.ok(await page.evaluate(status => ui("modal", status).getAttribute("aria-checked") === "false" &&
    !document.querySelector("#live").hasAttribute("data-irisrail-tint") && document.querySelector("#live").hasAttribute("data-irisrail-stripe"), status));
  await page.press("Escape");
  await page.waitFor("设置关闭后焦点归还底栏", () => !ui("modal", "dialog").open &&
    !ui("hud", ".ir-detail").matches(":popover-open") && ui("hud", ".ir-hud").matches(":focus"));

  await page.click("#go-settings");
  await page.waitFor("外观页末尾设置卡", () => location.pathname === "/settings/appearance" &&
    document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement.lastElementChild.dataset.irisrailHost === "settings");
  await page.click('[role="tab"][aria-label="会话栏"]', "settings");
  assert.equal(await page.evaluate(status => ui("settings", status).getAttribute("aria-checked"), status), "false");
  await page.click(status, "settings");
  assert.ok(await page.evaluate(status => ["settings", "modal"].every(kind => ui(kind, status).getAttribute("aria-checked") === "true") &&
    document.querySelector("#live").dataset.irisrailState === "completed-unread", status));
  assert.deepEqual(await page.evaluate(() => ["settings", "modal"].map(kind => ui(kind, ".ir-preset select").value)), ["专注极简", "专注极简"]);
  await page.click('[role="tab"][aria-label="套餐配额"]', "settings");
  await page.click('[role="radio"][aria-label="剩余百分比"]', "settings");
  await page.press("End");
  assert.ok(await page.evaluate(() => ui("settings", '[aria-label="已用百分比"]').matches(':focus[aria-checked="true"]') &&
    ui("modal", '[aria-label="已用百分比"]').getAttribute("aria-checked") === "true"));
  await page.click("#go-chat");
  await page.waitFor("返回会话后的已用周额度", () => ui("hud", ".ir-hud")?.textContent.includes("周41%") &&
    !document.querySelector('[data-irisrail-host="settings"]'));
  await openSettingsForLoadedChat(page);
  assert.ok(await page.evaluate(status => ui("modal", "dialog").matches(":modal") &&
    ui("modal", status).getAttribute("aria-checked") === "true" && ui("modal", '[aria-label="已用百分比"]').getAttribute("aria-checked") === "true", status));
}));

test("Edge limits named row actions to real conversations and invokes the native archive command", { timeout }, t => withChat(t, async page => {
  const initial = await page.evaluate(() => {
    const row = document.querySelector("#live"), inbox = document.querySelector('[data-irisrail-host="inbox"]');
    const stripe = getComputedStyle(row.querySelector("[data-sidebar-row]"), "::before");
    return { noInbox: inbox === null, stripe: [stripe.width, stripe.backgroundColor],
      resting: !row.hasAttribute("data-irisrail-duration") && !ui("row", ".ir-elapsed"),
      clonesClean: [...document.querySelectorAll("[inert] li, li[inert]")].every(clone => !clone.hasAttribute("data-irisrail-state") &&
        !clone.hasAttribute("data-irisrail-duration") && !clone.querySelector("[data-irisrail-host]") && getComputedStyle(clone.querySelector("[data-sidebar-row]"), "::before").content === "none") };
  });
  assert.ok(initial.noInbox && initial.resting && initial.clonesClean);
  assert.deepEqual(initial.stripe, ["3px", await referenceStripe(page, "#10b981", .665)]);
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
    const bar = ui("row", '[role="toolbar"]');
    return [...bar.querySelectorAll("[data-action]")].every(button => button.getAttribute("aria-label")?.trim()) &&
      bar.querySelector('[data-action="unread"] svg') && !ui("row", ".ir-elapsed");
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

test("Edge keeps zero to three ordered icons and merges overflow and native picks exactly once", { timeout }, t => withChat(t, async page => {
  const selected = () => [...ui("modal", ".ir-quick-picks").querySelectorAll('[data-pick][aria-pressed="true"]')].map(node => node.dataset.pick);
  await sidebarSettings(page);
  assert.equal(await page.evaluate(() => ui("modal", ".ir-settings-head").matches("button, [aria-expanded]")), false);
  for (const [width, columns] of [[500, 4], [420, 3], [300, 2], [210, 1]]) {
    const layout = await page.evaluate(width => {
      const container = ui("modal", ".ir-sub-settings"), grid = ui("modal", ".ir-quick-picks");
      container.style.width = width + "px";
      const items = [...grid.querySelectorAll("button:not([hidden])")];
      return [getComputedStyle(grid).gridTemplateColumns.split(" ").length, items.every(item =>
        getComputedStyle(item.querySelector("span")).whiteSpace === "nowrap" && item.offsetWidth === items[0].offsetWidth)];
    }, width);
    assert.deepEqual(layout, [columns, true]);
  }
  await page.evaluate(() => ui("modal", ".ir-sub-settings").style.removeProperty("width"));
  assert.deepEqual(await page.evaluate(selected), ["archive", "unread", "branch"]);
  assert.ok(await page.evaluate(() => ui("modal", '[data-pick="pin"]').disabled));
  for (const id of ["branch", "unread", "archive"]) await page.click(`[data-pick="${id}"]`, "modal");
  assert.deepEqual(await page.evaluate(selected), []);
  await closeSettings(page);
  await page.hover("#live [data-sidebar-row]");
  assert.deepEqual(await page.evaluate(visibleRowActions), ["more"]);
  const toolbar = ["archive", "rename", "pin"];
  for (const [index, id] of toolbar.toReversed().entries()) {
    await sidebarSettings(page);
    await page.click(`[data-pick="${id}"]`, "modal");
    assert.equal((await page.evaluate(selected)).length, index + 1);
    await closeSettings(page);
    await page.hover("#live [data-sidebar-row]");
    assert.deepEqual(await page.evaluate(visibleRowActions), [...toolbar.slice(-index - 1), "more"]);
  }
  await sidebarSettings(page);
  await page.click('[role="radio"][aria-label="⋯ 菜单"]', "modal");
  await page.click('[data-pick="copy"]', "modal");
  assert.ok(await page.evaluate(() => ui("modal", '[data-pick="rename"]').matches(':disabled:not([hidden])[aria-pressed=false]') &&
    ui("modal", '[data-pick="copy"]').getAttribute("aria-pressed") === "true"));
  await page.click('[data-pick="copy-thread"]', "modal");
  assert.ok(await page.evaluate(() => !ui("modal", '[data-pick="filter-by-project"], [data-pick="project-settings"]')));
  await closeSettings(page);
  const commands = () => [...ui("row", '[role="menu"]').querySelectorAll("[data-command]")].map(node => node.dataset.command);
  await clickRowAction(page, moreAction);
  const wide = await page.evaluate(commands);
  for (const id of ["pin", "rename", "archive"]) assert.ok(!wide.includes(id), id);
  assert.ok(wide.includes("copy") && wide.includes("copy-thread"));
  assert.deepEqual(await page.evaluate(() => ["copy-thread", "copy"].map(id => {
    const item = ui("row", '[data-command="' + id + '"]');
    return [item.textContent, item.getAttribute("aria-haspopup")];
  })), [["复制链接", null], ["复制其他", "menu"]]);
  await page.press("Escape");
  for (const [width, count] of [[260, 3], [208, 2], [185, 1], [160, 0], [120, 0]]) {
    await page.evaluate(width => { document.querySelector("#live").style.width = `${width}px`; }, width);
    await page.hover("#live [data-sidebar-row]");
    assert.deepEqual(await page.evaluate(visibleRowActions), [...toolbar.slice(0, count), "more"], `${width}px`);
  }
  await clickRowAction(page, moreAction);
  const narrow = await page.evaluate(commands);
  assert.deepEqual(narrow.slice(0, 3), toolbar);
  assert.equal(new Set(narrow).size, narrow.length);
  const menuBox = () => { const { x, y } = ui("row", '[role="menu"]').getBoundingClientRect(); return [x, y]; };
  const anchor = await page.evaluate(menuBox);
  await page.hover("textarea");
  await page.evaluate(() => { document.querySelector("#live").style.width = "280px"; });
  assert.deepEqual(await page.evaluate(menuBox), anchor);
  await page.press("Escape");
  assert.ok(await page.evaluate(() => !ui("row", '[role="menu"]')?.checkVisibility() && ui("row", '[data-action="more"]').matches(":focus")));
}, { paired: true }));

test("menu settings keep every action in its cell when a shortcut claims or releases it", { timeout }, t => withChat(t, async page => {
  await sidebarSettings(page);
  const menuTab = '[role=radio][aria-label="⋯ 菜单"]', iconTab = '[role=radio][aria-label="快捷图标"]';
  await page.click(menuTab, "modal");
  const cells = () => {
    const grid = ui("modal", ".ir-quick-picks"), origin = grid.getBoundingClientRect();
    return [...grid.querySelectorAll("[data-pick]")].map(button => {
      const box = button.getBoundingClientRect();
      return [button.dataset.pick, box.left - origin.left, box.top - origin.top, box.width, box.height];
    });
  };
  for (const width of [500, 420, 305, 210]) {
    await page.evaluate(width => { ui("modal", ".ir-sub-settings").style.width = `${width}px`; }, width);
    const positions = await page.evaluate(cells);
    assert.equal(new Set(positions.map(([id]) => id)).size, 18);
    assert.ok(positions.every(cell => cell[3] > 0 && cell[4] > 0));
    const count = await page.evaluate(() => Number(ui("modal", ".ir-pick-bar output").value));
    await page.click(iconTab, "modal");
    assert.deepEqual(await page.evaluate(cells), positions);
    await page.click("[data-pick=branch]", "modal");
    assert.deepEqual(await page.evaluate(cells), positions);
    await page.click(menuTab, "modal");
    assert.deepEqual(await page.evaluate(cells), positions);
    assert.deepEqual(await page.evaluate(() => {
      const button = ui("modal", "[data-pick=branch]"), before = localStorage.getItem("irisrail.settings.v1");
      button.click();
      return [button.disabled, button.ariaPressed, button.hasAttribute("aria-keyshortcuts"), button.title,
        Number(ui("modal", ".ir-pick-bar output").value), before === localStorage.getItem("irisrail.settings.v1")];
    }), [true, "false", false, "已设为快捷图标", count - 1, true]);
    for (const id of ["delete", "delete"]) {
      await page.click(`[data-pick=${id}]`, "modal");
      assert.deepEqual(await page.evaluate(cells), positions);
    }
    await page.click(iconTab, "modal");
    await page.click("[data-pick=branch]", "modal");
    await page.click(menuTab, "modal");
    assert.ok(await page.evaluate(() => ui("modal", "[data-pick=branch]").matches(':enabled[aria-pressed=true]')));
    assert.deepEqual(await page.evaluate(cells), positions);
  }
}, { preferences: { rowIcons: ["archive", "unread"], menuActions: ["branch", "rename", "delete"] }, paired: true }));

test("the settings grid carries the label and icon across a disabled cell and a gap, with reversible previews", { timeout }, t => withChat(t, async page => {
  await sidebarSettings(page);
  await page.evaluate(() => {
    ui("modal", ".ir-sub-settings").style.width = "420px";
    ui("modal", ".ir-quick-picks").scrollIntoView({ block: "center" });
    window.addEventListener("pointerdown", event => { window.pickPointer = event.pointerId; }, { capture: true });
  });
  const geometry = () => {
    const button = ui("modal", "[data-pick=archive]"), grid = ui("modal", ".ir-quick-picks");
    const rect = node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { label: rect(button.querySelector("span")), icon: rect(button.querySelector("svg")), grip: rect(button.lastChild),
      cells: [...grid.querySelectorAll("button")].map(item => ({ id: item.dataset.pick, disabled: item.disabled, ...rect(item.parentElement) }))
        .sort((left, right) => left.y - right.y || left.x - right.x),
      saved: localStorage.getItem("irisrail.settings.v1"), dragging: button.hasAttribute("data-dragging") };
  };
  const initial = await page.evaluate(geometry), target = initial.cells[4];
  assert.ok(target.disabled && target.y > initial.cells[0].y);
  const gap = [target.x - 1, target.y + target.height / 2];
  assert.ok(await page.evaluate(point => ui("modal", ".ir-quick-picks").getRootNode().elementFromPoint(...point)
    .matches(".ir-quick-picks"), gap));
  const expected = initial.cells.map(item => item.id);
  expected.splice(4, 0, expected.shift());
  for (const method of ["Escape", "pointercancel", "drop"]) {
    const handle = method === "drop" ? initial.grip : initial.label;
    assert.ok(handle.width > 0);
    const start = [handle.x + handle.width / 2, handle.y + handle.height / 2];
    await page.mouse("mousePressed", ...start);
    for (const point of [[start[0] + 7, start[1] + 2], [start[0] + 12, start[1] + 5], gap]) {
      await page.mouse("mouseMoved", ...point);
      const preview = await page.evaluate(geometry);
      assert.ok(preview.dragging);
      for (const part of ["label", "icon"]) {
        assert.ok(Math.abs(preview[part].x - initial[part].x - point[0] + start[0]) < 1);
        assert.ok(Math.abs(preview[part].y - initial[part].y - point[1] + start[1]) < 1);
      }
      assert.equal(initial.saved, preview.saved);
    }
    const preview = await page.evaluate(geometry);
    assert.deepEqual(preview.cells.map(item => item.id), expected);
    if (method === "Escape") await page.press("Escape");
    if (method === "pointercancel") await page.evaluate(() => ui("modal", "[data-pick=archive]")
      .dispatchEvent(new PointerEvent("pointercancel", { pointerId: pickPointer, bubbles: true })));
    await page.mouse("mouseReleased", ...gap);
    const after = await page.evaluate(geometry);
    assert.ok(!after.dragging && await page.evaluate(() => ui("modal", "dialog").open));
    if (method === "drop") {
      assert.deepEqual(after.cells, preview.cells);
      const { rowIcons, menuLayout } = JSON.parse(after.saved);
      assert.deepEqual(rowIcons, ["unread", "branch", "archive"]);
      assert.deepEqual(menuLayout, expected);
    } else {
      assert.deepEqual(after.cells, initial.cells);
      assert.equal(after.saved, initial.saved);
    }
  }
  await page.click('[aria-label="⋯ 菜单"][role=radio]', "modal");
  assert.deepEqual((await page.evaluate(geometry)).cells.map(item => item.id), expected);
}, { paired: true }));

test("a one-column settings grid scrolls while a selected action stays under a stationary pointer", { timeout }, t => withChat(t, async page => {
  await sidebarSettings(page);
  const { start, end, before } = await page.evaluate(() => {
    const dialog = ui("modal", "dialog"), grid = ui("modal", ".ir-quick-picks"), panel = grid.closest('[role="tabpanel"]');
    ui("modal", ".ir-sub-settings").style.width = "210px";
    dialog.style.maxHeight = "330px";
    grid.scrollIntoView({ block: "start" });
    const label = ui("modal", "[data-pick=archive] span").getBoundingClientRect();
    const x = label.x + 2;
    return { start: [x, label.y + 3], end: [x, panel.getBoundingClientRect().bottom - 6], before: panel.scrollTop };
  });
  await page.mouse("mousePressed", ...start);
  await page.mouse("mouseMoved", ...end);
  await page.waitFor("一列时自动滚动并保持抓取位置", (before, end) => {
    const label = ui("modal", "[data-pick=archive] span").getBoundingClientRect();
    return ui("modal", '[role="tabpanel"]:not([hidden])').scrollTop > before + 50 && Math.abs(label.y + 3 - end[1]) < 1;
  }, before, end);
  await page.waitFor("滚动停在网格末尾", end => {
    const grid = ui("modal", ".ir-quick-picks"), gap = grid.getBoundingClientRect().bottom - end[1];
    return gap >= 0 && gap < 2 && Number(ui("modal", "[data-pick=archive]").parentElement.style.order) === grid.children.length - 1;
  }, end);
  const atEnd = await page.evaluate(() => ui("modal", '[role="tabpanel"]:not([hidden])').scrollTop);
  await page.mouse("mouseReleased", ...end);
  assert.deepEqual(await page.evaluate(() => [JSON.parse(localStorage.getItem("irisrail.settings.v1")).menuLayout.at(-1),
    ui("modal", '[role="tabpanel"]:not([hidden])').scrollTop]), ["archive", atEnd]);
}, { paired: true }));

test("the shortcut menu gives native snooze and settle buttons priority and filters commands independently of right-click", { timeout }, t => withChat(t, async page => {
  await installHostMenu(page, true);
  await page.evaluate(() => {
    const key = "irisrail.settings.v1";
    localStorage.setItem(key, JSON.stringify({ rowIcons: ["snooze", "settle", "archive"], menuActions: ["snooze", "settle", "copy-thread"] }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
    const slot = document.querySelector('#live [class~="group/sidebar-status-slot"]');
    slot.innerHTML = '<button aria-label="暂缓会话"><svg width="12" height="12" class="lucide-clock"></svg></button><button aria-label="收尾会话"><svg width="12" height="12" class="lucide-check"></svg>收尾</button>';
    window.nativeClicks = 0; slot.addEventListener("click", event => { event.stopPropagation(); nativeClicks++; });
    slot.style.display = "inline-flex";
  });
  await page.hover("#live [data-sidebar-row]");
  assert.deepEqual(await page.evaluate(visibleRowActions), ["archive", "more"]);
  const nativeButtons = '#live [class~="group/sidebar-status-slot"] > button';
  await page.click(nativeButtons + ":first-child"); await page.click(nativeButtons + ":last-child");
  assert.equal(await page.evaluate(() => nativeClicks), 2);
  await clickRowAction(page, moreAction);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.map(item => item.id)), ["copy-thread", "irisrail-customize"]);
  await page.evaluate(() => chooseItem("copy-thread"));
  await page.waitFor("复制链接交回 T3 处理", () => hostResult === "copy-thread");
  await page.contextmenu("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => hostItems.every(item => lastMenu.items.some(choice => choice.id === item.id)) &&
    lastMenu.items.some(item => item.id === "irisrail-branch")));
  await page.evaluate(() => chooseItem(null));
  await clickRowAction(page, moreAction);
  await page.evaluate(() => chooseItem("irisrail-customize"));
  await page.waitFor("从宿主菜单打开自定义设置", () => ui("modal", "dialog").open && ui("modal", '[aria-label="会话栏"]').ariaSelected === "true");
}, { paired: true }));

test("dragging settings orders both surfaces and offers the host delete only in the customizable menu", { timeout }, t => withChat(t, async page => {
  await installHostMenu(page, true);
  await sidebarSettings(page);
  const picks = () => [...ui("modal", ".ir-quick-picks").querySelectorAll('[aria-pressed=true]:not([hidden])')].map(node => node.dataset.pick);
  async function dragPick(from, to) {
    const points = await page.evaluate((from, to) => [from, to].map(id => {
      const button = ui("modal", `[data-pick="${id}"]`);
      button.scrollIntoView({ block: "nearest" });
      const box = button.getBoundingClientRect();
      return [box.left + box.width / 2, box.top + box.height / 2];
    }), from, to);
    await page.mouse("mousePressed", ...points[0]);
    await page.mouse("mouseMoved", ...points[1]);
    await page.mouse("mouseReleased", ...points[1]);
  }
  assert.deepEqual(await page.evaluate(() => {
    const item = ui("modal", "[data-pick=delete]");
    return [item.checkVisibility(), item.disabled, item.title];
  }), [true, true, "仅可加入 ⋯ 菜单"]);
  await dragPick("unread", "archive");
  assert.deepEqual(await page.evaluate(picks), ["unread", "archive"]);
  await page.click('[aria-label="⋯ 菜单"][role=radio]', "modal");
  assert.equal(await page.evaluate(() => ui("modal", "[data-pick=delete]").ariaPressed), "false");
  await page.click("[data-pick=delete]", "modal");
  await dragPick("export", "branch");
  await page.evaluate(() => ui("modal", "[data-pick=delete]").focus());
  await page.press("ArrowLeft", 1);
  const order = await page.evaluate(picks);
  assert.equal(order[0], "export");
  assert.deepEqual(order.slice(-2), ["delete", "copy"]);
  await closeSettings(page);
  const beforeReload = await page.evaluate(() => performance.timeOrigin);
  await page.send("Page.reload");
  await page.waitFor("刷新后快捷顺序已载入", before => performance.timeOrigin !== before &&
    window.ui?.("row", '[data-action=unread]')?.parentElement.firstElementChild.dataset.action === "unread", beforeReload);
  await installHostMenu(page, true);
  await clickRowAction(page, moreAction);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.filter(item => ["irisrail-export", "delete", "copy"].includes(item.id)).map(item => item.id)),
    ["irisrail-export", "delete", "copy"]);
  await page.evaluate(() => chooseItem("delete"));
  await page.waitFor("宿主收到删除命令后显示确认", () => hostResult === "delete" && document.querySelector("#fixture-delete:modal"));
  await page.click('#fixture-delete [value="cancel"]');
  assert.ok(await page.evaluate(() => document.querySelector("#live") && !document.querySelector("#fixture-delete:modal")));
  await page.evaluate(() => { hostItems.find(item => item.id === "delete").disabled = true; });
  await clickRowAction(page, moreAction);
  assert.ok(await page.evaluate(() => lastMenu.items.find(item => item.id === "delete").disabled));
  await page.evaluate(() => chooseItem(null));
  await page.contextmenu("#live [data-sidebar-row]");
  assert.equal(await page.evaluate(() => lastMenu.items.filter(item => item.id === "delete").length), 1);
  await page.evaluate(() => { chooseItem(null); hostItems.find(item => item.id === "delete").disabled = false; });
  await clickRowAction(page, moreAction);
  await page.evaluate(() => chooseItem("delete"));
  await page.waitFor("再次显示宿主确认", () => document.querySelector("#fixture-delete:modal"));
  await page.click('#fixture-delete [value="delete"]');
  await page.waitFor("确认后移除虚构会话", () => !document.querySelector("#live"));
}, { preferences: { rowIcons: ["archive", "unread"], menuActions: ["branch", "export", "copy"], menuLayout: ["archive", "unread", "branch", "export", "copy", "delete"] }, paired: true }));

test("a read pinned card keeps clickable shortcuts through repeated native hover and keyboard transitions", { timeout }, t => withChat(t, async page => {
  await page.evaluate(addSidebarRows, [["pinned-tools", "card", "pinned"]]);
  await page.evaluate(() => {
    document.querySelector("#root").style.gridTemplateColumns = "320px minmax(0, 1fr)";
    const target = document.querySelector("#pinned-tools [data-sidebar-row]");
    const slot = target.querySelector('[class~="group/sidebar-status-slot"]'), head = slot.parentElement;
    target.style.paddingInline = "10px";
    head.style.gap = "6px";
    head.firstChild.remove();
    head.insertAdjacentHTML("afterbegin", '<span style="width:16px"></span><button style="width:12px;padding:0" aria-label="取消置顶"><svg class="lucide-pin" width="12" height="12"></svg></button><span class="truncate">这个项目的名称比较长</span>');
    slot.style.cssText = "display:inline-flex;position:relative;justify-content:flex-end;align-items:stretch;flex:none;min-width:32px;height:20px";
    slot.innerHTML = '<span class="native-stamp">刚刚</span><span class="items-stretch fixture-native"><button style="width:24px;padding:0" aria-label="暂缓"><svg class="lucide-clock" width="12" height="12"></svg></button><button style="width:50px;padding:0" aria-label="收尾"><svg class="lucide-check" width="12" height="12"></svg>收尾</button></span>';
    const css = document.createElement("style");
    css.textContent = ".fixture-native {display:flex;position:absolute;inset:0 0 0 auto;opacity:0;pointer-events:none} " +
      "[data-sidebar-row]:is(:hover,:focus-within) .fixture-native {position:static;opacity:1;pointer-events:auto}";
    document.head.append(css);
  });
  await page.waitFor("置顶已读行显示耗时", () => document.querySelector("#pinned-tools").dataset.irisrailDuration);
  for (const [width, actions] of [[292, ["archive", "unread", "branch", "more"]], [261, ["archive", "unread", "branch", "more"]],
    [248, ["archive", "unread", "more"]], [210, ["more"]]]) {
    await page.hover("textarea");
    await page.evaluate(width => { document.querySelector("#pinned-tools").style.width = `${width}px`; }, width);
    for (let cycle = 0; cycle < 2; cycle++) {
      await page.hover("#pinned-tools [data-sidebar-row]");
      assert.deepEqual(await page.evaluate(visibleRowActions, "pinned-tools"), actions, `${width}px, hover ${cycle}`);
      const points = await page.evaluate(() => {
      const host = document.querySelector('#pinned-tools [data-irisrail-host="row"]');
      const buttons = [...host.shadowRoot.querySelectorAll('[data-action]:not([hidden])'), ...host.nextElementSibling.querySelectorAll("button")];
      return buttons.map((button, index) => {
        const box = button.getBoundingClientRect(), hit = button.getRootNode().elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!button.contains(hit) || (index && buttons[index - 1].getBoundingClientRect().right > box.left + 1)) throw Error("Overlapping row actions");
        return [box.left + box.width / 2, box.top + box.height / 2];
      });
      });
      for (const point of points) {
        await page.mouse("mouseMoved", ...point);
        assert.deepEqual(await page.evaluate(visibleRowActions, "pinned-tools"), actions);
      }
      await page.hover("textarea");
    }
    await page.evaluate(() => document.querySelector("#pinned-tools [data-sidebar-row]").focus());
    await page.press("Tab");
    assert.deepEqual(await page.evaluate(visibleRowActions, "pinned-tools"), actions, `${width}px, keyboard`);
    await clickRowControl(page, moreAction, "pinned-tools");
    assert.deepEqual(await page.evaluate(() => {
      const root = document.querySelector('#pinned-tools [data-irisrail-host="row"]').shadowRoot;
      return [root.querySelectorAll('[role=menu] [data-command="branch"]').length,
        root.querySelector('[role=menu] [data-command="pin"]')?.textContent ?? null];
    }), [Number(!actions.includes("branch")), "取消置顶"]);
    await page.press("Escape");
    await page.evaluate(() => document.querySelector("textarea").focus());
  }
  await installHostMenu(page, true);
  await page.evaluate(() => { hostItems.splice(1, 0, { id: "unpin", label: "取消置顶" }); });
  await clickRowControl(page, moreAction, "pinned-tools");
  assert.ok(await page.evaluate(() => lastMenu.items.some(item => item.id === "unpin" && item.label === "取消置顶")));
  await page.evaluate(() => chooseItem("unpin"));
  await page.waitFor("置顶行更多菜单执行原生取消置顶", () => hostResult === "unpin");
}, { paired: true, preferences: { menuActions: ["pin"] }, threads: base => [{ ...base, id: "pinned-tools", pinnedAt: 2, lastVisitedAt: "2026-11-02T00:00:00Z",
  latestRunStartedAt: "2026-11-01T00:00:00Z", latestRunCompletedAt: "2026-11-01T02:00:00Z" }] }));

test("folder and slim rows keep all three shortcuts beside native timers and move the branch into overflow once", { timeout }, t => withChat(t, async page => {
  const rows = [["timer", "folder", "folder:test", "contents"], ["short", "folder", "folder:test", "footer"], ["slim", "slim", "shelf:active"]];
  await page.evaluate(addSidebarRows, rows);
  await page.evaluate(() => {
    document.querySelector("#root").style.gridTemplateColumns = "320px minmax(0, 1fr)";
    for (const row of document.querySelectorAll("#test-thread-list > li")) {
      const target = row.querySelector("[data-sidebar-row]"), slot = target.querySelector(".shrink-0");
      target.style.cssText = "padding-inline:36px 10px;gap:10px";
      if (slot.parentElement.matches(".flex")) slot.parentElement.style.gap = "10px";
      if (row.id === "short") target.querySelector(".truncate").textContent = "短标题";
      const timed = row.id !== "short";
      slot.style.cssText = `position:relative;display:flex;align-items:center;flex:none;width:${timed ? 52 : 32}px;height:22px`;
      slot.innerHTML = `<span class="tabular-nums" aria-hidden="true">${timed ? "12m 34s" : ""}</span><button aria-label="收尾" style="position:absolute;inset:0 0 0 auto;width:28px"><svg class="lucide-check" width="12" height="12"></svg></button>`;
    }
  });
  for (const [id] of rows) {
    for (const width of [292, 182, 292]) {
      await page.evaluate((id, width) => { document.getElementById(id).style.width = `${width}px`; }, id, width);
      await page.hover(`#${id} [data-sidebar-row]`);
      const actions = await page.evaluate(visibleRowActions, id);
      if (width === 292) {
        assert.deepEqual(actions, ["archive", "unread", "branch", "more"], id);
        assert.ok(await page.evaluate(id => {
          const row = document.getElementById(id), host = row.querySelector("[data-irisrail-host=row]");
          const buttons = [...host.shadowRoot.querySelectorAll("[data-action]"), host.nextElementSibling.querySelector("button")];
          const title = row.querySelector(".truncate").getBoundingClientRect();
          return title.width > 0 && title.right <= host.getBoundingClientRect().left + .5 && buttons.every(button => {
            const box = button.getBoundingClientRect();
            return button.contains(button.getRootNode().elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
          });
        }, id), id);
      } else {
        assert.ok(actions.includes("more") && !actions.includes("branch"), id);
      }
      await clickRowControl(page, moreAction, id);
      assert.equal(await page.evaluate(id => document.getElementById(id).querySelector("[data-irisrail-host=row]")
        .shadowRoot.querySelectorAll('[role=menu] [data-command="branch"]').length, id), Number(width === 182));
      await page.press("Escape");
    }
  }
}, { paired: true, threads: base => ["timer", "short", "slim"].map(id => ({ ...base, id, status: id === "short" ? "completed" : "running" })) }));

test("Edge hides the row toolbar independently of ordering and native context-menu extensions", { timeout }, t => withChat(t, async page => {
  await installHostMenu(page, true);
  await page.evaluate(addSidebarRows, [["actions-a", "folder", "folder:actions"], ["actions-b", "folder", "folder:actions"],
    ["single-action", "folder", "folder:alone"]]);
  await sidebarSettings(page);
  const mode = '[role="radiogroup"][aria-label="行尾入口"] [role="radio"]';
  assert.equal(await page.evaluate(mode => ui("modal", mode + '[aria-checked="true"]').getAttribute("aria-label"), mode), "图标＋⋯");
  await page.click(mode + '[aria-label="隐藏"]', "modal");
  assert.ok(await page.evaluate(() => !ui("modal", '[role=switch][aria-label="导出 Markdown"]') && !ui("modal", '[aria-label="关联清单位置"]')));
  await closeSettings(page);
  await page.hover("#actions-a [data-sidebar-row]");
  assert.deepEqual(await page.evaluate(visibleRowActions, "actions-a"), []);
  assert.ok(await page.evaluate(() => document.querySelector("#actions-a").hasAttribute("data-irisrail-sortable") &&
    !document.querySelector("#single-action").hasAttribute("data-irisrail-sortable") && !document.querySelector("#single-action [data-sidebar-row]").ariaKeyShortcuts));
  await startRowDrag(page, "actions-a");
  const point = await rowDropPoint(page, "actions-b");
  await dragMouse(page, "mouseMoved", ...point); await dragMouse(page, "mouseReleased", ...point);
  assert.deepEqual(await page.evaluate(orderedRows), ["actions-b", "actions-a", "single-action"]);
  await page.contextmenu("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => lastMenu.items.some(item => item.id === "irisrail-export")));
  await page.evaluate(() => chooseItem(null));
  await sidebarSettings(page);
  await page.click(switchFor("追加 Iris 操作"), "modal");
  await page.click(switchFor("拖动调整顺序"), "modal");
  await page.click(mode + '[aria-label="图标＋⋯"]', "modal");
  await closeSettings(page);
  assert.ok(await page.evaluate(() => !document.querySelector("#actions-a").hasAttribute("data-irisrail-sortable") &&
    !document.querySelector("#actions-a [data-sidebar-row]").ariaKeyShortcuts));
  await page.contextmenu("#live [data-sidebar-row]");
  assert.deepEqual(await page.evaluate(() => lastMenu.items), await page.evaluate(() => hostItems));
  await page.evaluate(() => chooseItem(null));
  await clickRowAction(page, moreAction);
  assert.ok(await page.evaluate(() => lastMenu.items.some(item => item.id === "irisrail-export") &&
    !ui("row", '[role="menu"]').matches(":popover-open")));
  await page.evaluate(() => chooseItem(null));
  await page.evaluate(() => document.querySelector("#actions-a [data-sidebar-row]").focus());
  const before = await page.evaluate(orderedRows);
  await page.press("ArrowDown", 1);
  assert.deepEqual(await page.evaluate(orderedRows), before);
}, { preferences: { menuActions: ["export"] }, paired: true }));

test("desktop branches the right-clicked running thread in the main area and reports a missing checkpoint", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(addSidebarRows, [["branch-source", "folder", "folder:work"]]);
  await installHostMenu(page, true);
  const row = "#branch-source [data-sidebar-row]";
  await page.contextmenu(row);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.slice(0, hostItems.length)), await page.evaluate(() => hostItems));
  assert.deepEqual(await page.evaluate(() => [lastMenu.items.slice(hostItems.length).filter(item => item.id === "irisrail-branch").map(item => item.label),
    lastMenu.position.x > 0, lastMenu.source, document.querySelector("[data-irisrail-menu]")]), [["创建聊天分支"], true, "mouse", null]);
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
  assert.notEqual(branch.targetThreadId, fixture.commands[0].targetThreadId);
  assert.notEqual(branch.commandId, fixture.commands[0].commandId);
  assert.deepEqual(branch, { type: "thread.fork", sourceThreadId: "branch-source", targetThreadId: branch.targetThreadId,
    commandId: branch.commandId, createdBy: "user", creationSource: "web", sourcePoint: { type: "latest_stable" } });
  assert.deepEqual(await page.evaluate(() => [fixtureRoutes.calls[0], fixturePanel.calls.length, hostResult]), [branch.targetThreadId, 0, null]);
}, { paired: true, rightPanel: true, threads: base => [{ ...base, id: "branch-source", status: "running", activeRunId: "ongoing" }] }));

test("late fork success offers the original branch without taking over a draft", { timeout }, t => withChat(t, async (page, fixture) => {
  const sent = Promise.withResolvers(), reply = Promise.withResolvers();
  fixture.control.command = command => { sent.resolve(command); return reply.promise; };
  await clickRowAction(page, '[data-action="branch"]');
  const branch = await sent.promise;
  try { await page.click("#new-thread"); } finally { reply.resolve(true); }
  await page.waitFor("分支成功提示", () => ui("notices", ".ir-branch-result button")?.checkVisibility());
  assert.deepEqual(await page.evaluate(() => [location.pathname, fixtureRoutes.calls, ui("notices", ".ir-branch-title").textContent]),
    ["/draft/new", ["new"], "已从「会话 thread:1」创建聊天分支"]);
  await page.click(".ir-branch-result button", "notices");
  await page.waitFor("仅在点击后打开分支", id => location.pathname === "/a/" + id, branch.targetThreadId);
  assert.deepEqual(fixture.commands, [branch]);
}, { paired: true }));

test("retrying a lost fork response from the menu replays the same command, then permits a new fork", { timeout }, t => withChat(t, async (page, fixture) => {
  await installHostMenu(page, true);
  const targets = new Map();
  fixture.control.command = command => {
    targets.set(command.commandId, command.targetThreadId);
    return fixture.commands.length === 1 ? "drop-reply" : true;
  };
  await clickRowAction(page, '[data-action="branch"]');
  await page.waitFor("回执丢失提示", () => ui("notices", ".ir-notice")?.textContent.includes("重试同一请求"));
  assert.deepEqual(await page.evaluate(() => fixtureRoutes.calls), []);
  const first = fixture.commands[0];
  await page.contextmenu("#live [data-sidebar-row]");
  await page.evaluate(() => chooseItem("irisrail-branch"));
  await page.waitFor("确认原分支", id => location.pathname === "/a/" + id, first.targetThreadId);
  assert.deepEqual(fixture.commands, [first, first]);
  assert.equal(targets.size, 1);
  await clickRowAction(page, '[data-action="branch"]');
  await page.waitFor("确认后可再次创建", () => fixtureRoutes.calls.length === 2);
  assert.notEqual(fixture.commands[2].targetThreadId, first.targetThreadId);
  assert.equal(targets.size, 2);
}, { paired: true }));

test("a matching sidebar update resolves an unacknowledged fork without sending again", { timeout }, t => withChat(t, async (page, fixture) => {
  fixture.control.command = () => "drop-reply";
  await clickRowAction(page, '[data-action="branch"]');
  await page.waitFor("等待缺失回执", () => ui("notices", ".ir-notice")?.checkVisibility());
  const branch = fixture.commands[0];
  fixture.data.threads.push({ ...fixture.data.threads[0], id: branch.targetThreadId,
    lineage: { parentThreadId: branch.sourceThreadId, relationshipToParent: "fork", rootThreadId: branch.sourceThreadId } });
  fixture.data.snapshotSequence++;
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("侧栏确认分支", () => ui("relation-links", '[data-related="chats"]')?.textContent === "关联聊天 1");
  await clickRowAction(page, '[data-action="branch"]');
  await page.waitFor("打开已创建的分支", id => location.pathname === "/a/" + id, branch.targetThreadId);
  assert.deepEqual(fixture.commands, [branch]);
}, { paired: true }));

test("the MV3 bridge preserves native menu choices and excludes multi-select, cancelled and disabled actions", { timeout }, t => withChat(t, async page => {
  await installHostMenu(page, false);
  const row = "#live [data-sidebar-row]";
  await page.contextmenu(row);
  assert.equal(await page.evaluate(() => lastMenu.items.filter(item => item.id === "irisrail-branch").length), 1);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.slice(0, hostItems.length)), await page.evaluate(() => hostItems));
  assert.ok(await page.evaluate(() => !lastMenu.items.some(item => item.id === "irisrail-unread")));
  await page.evaluate(() => chooseItem(lastMenu.items.find(item => item.id === "copy").children[0].id));
  await page.waitFor("返回 T3 原生子菜单操作", () => hostResult === "copy-thread-id");
  await sidebarSettings(page);
  await page.click('[role="radio"][aria-label="⋯ 菜单"]', "modal");
  for (const id of ["copy", "delete", "settle", "regenerate-title", "copy-thread"]) await page.click(`[data-pick="${id}"]`, "modal");
  await closeSettings(page);
  await clickRowAction(page, moreAction);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.find(item => item.id === "copy")?.children), [{ id: "copy-thread-id", label: "Copy thread ID" }]);
  assert.ok(await page.evaluate(() => lastMenu.items.find(item => item.id === "regenerate-title")?.disabled &&
    lastMenu.items.some(item => item.id === "settle") && lastMenu.items.some(item => item.id === "copy-thread") &&
    !lastMenu.items.some(item => item.id === "delete") && lastMenu.items.at(-1).id === "irisrail-customize"));
  await page.evaluate(() => chooseItem("copy-thread-id"));
  await page.waitFor("原生快捷菜单返回嵌套命令", () => hostResult === "copy-thread-id" && ui("row", '[data-action=more]').ariaExpanded === "false");
  await page.evaluate(() => {
    window.hostItems = hostItems.map(item => item.id === "delete" ? { ...item, disabled: true } : item);
  });
  await page.contextmenu(row);
  assert.equal(await page.evaluate(() => lastMenu.items.find(item => item.id === "irisrail-branch").disabled), true);
  await page.evaluate(() => chooseItem(null));
  await page.evaluate(() => { window.singleItems = hostItems; window.hostItems = [{ id: "mark-unread" }, { id: "delete" }]; });
  await page.contextmenu(row);
  assert.deepEqual(await page.evaluate(() => lastMenu.items.map(item => item.id)), ["mark-unread", "delete"]);
  await page.evaluate(() => { chooseItem(null); window.hostItems = singleItems; });
  await page.click(hud, "hud"); await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="会话栏"]', "modal");
  await page.click(switchFor("追加 Iris 操作"), "modal");
  await page.press("Escape"); await page.press("Escape");
  await page.contextmenu(row);
  assert.deepEqual(await page.evaluate(() => lastMenu.items), await page.evaluate(() => hostItems));
  assert.equal(await page.evaluate(() => fixtureRoutes.calls.length), 0);
}, { mv3: true, preferences: { menuActions: ["delete"] } }));

test("paired open card archives once, offers undo before draft navigation and restores the original route", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => {
    document.querySelector("#live").style.width = "170px";
    window.events = [];
    document.addEventListener("contextmenu", () => events.push("contextmenu"), true);
    window.confirm = () => { events.push("confirm"); return false; };
    document.addEventListener("irisrail:open-draft:v1", () => events.push(ui("notices", ".ir-notice").textContent));
  });
  await clickRowAction(page, moreAction);
  await clickRowControl(page, '[role="menu"] [data-command="archive"]');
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
    return [week.textContent, getComputedStyle(week.querySelector("b")).color, !!summary.querySelector('[data-part="five"]'), ui("modal", ".ir-other-list").textContent.includes("自定义网关")];
  }), ["周95%", "rgb(239, 68, 68)", false, true]);
  await page.click('[aria-label="剩余百分比"]', "modal"); await page.click('[aria-label="5h + 周"]', "modal"); await page.press("Escape");
  await page.click(hud, "hud");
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
}, { preferences: { context: true }, paired: true }));

test("switching Antigravity accounts rechecks the destination for the same model and keeps late readings with their account", { timeout }, t => withChat(t, async (page, fixture) => {
  const ultra = fixture.quotas.antigravity, pro = fixture.quotas.demo_secondary;
  function reading(account, weekly, five) {
    for (const window of account.pools["claude-gpt"].windows) {
      const remaining = window.id === "week" ? weekly : five;
      Object.assign(window, { remainingPercent: remaining, usedPercent: 100 - remaining });
    }
    account.checkedAt = new Date().toISOString();
  }
  reading(ultra, 42.6, 0);
  reading(pro, 18, 4);
  const select = id => page.evaluate(id => choose(id, "Claude-opus", false), id);
  const shows = (id, weekly) => page.waitFor("当前账号与周额度一致", (id, weekly) =>
    ui("hud", ".ir-quota-card .ir-metric-title strong")?.textContent.startsWith(id + " ·") &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === weekly, id, weekly);
  await select(ultra.instanceId);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.click(hud, "hud");
  await shows(ultra.instanceId, "周42.6%");

  const refreshReceived = Promise.withResolvers();
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  let weekly = 67.38;
  fixture.control.refreshQuota = async ({ instanceId }) => {
    refreshReceived.resolve();
    if (instanceId !== pro.instanceId) return;
    await gate.promise;
    reading(pro, weekly, 34.75);
  };
  await select(pro.instanceId);
  await shows(pro.instanceId, "周18%");
  await page.waitFor("重新读取 Pro 时标记 Pro 自己的上次读数", () => ui("hud", ".ir-quota-banner").innerText.includes("正在同步") &&
    ui("hud", ".ir-quota-stamp").textContent.startsWith("上次读数"));
  await refreshReceived.promise;
  assert.deepEqual(fixture.refreshes, [{ environmentId: "a", instanceId: pro.instanceId }]);
  await select(ultra.instanceId);
  await shows(ultra.instanceId, "周42.6%");
  gate.resolve();
  await page.waitFor("迟到的 Pro 结果归入 Pro", () => JSON.parse(localStorage.getItem("irisrail.quotas.cache.v1")).a.demo_secondary
    .pools["claude-gpt"].windows.find(item => item.id === "week").remainingPercent === 67.38);
  await shows(ultra.instanceId, "周42.6%");

  await select(pro.instanceId);
  await shows(pro.instanceId, "周67.4%");
  await page.waitFor("自动刷新已结束", () => !ui("hud", '[aria-label="刷新配额"]').disabled);
  await select(pro.instanceId);
  weekly = 66.5;
  await page.click('[aria-label="刷新配额"]', "hud");
  await shows(pro.instanceId, "周66.5%");
  assert.deepEqual(fixture.refreshes.map(item => item.instanceId), [pro.instanceId, ultra.instanceId, pro.instanceId, pro.instanceId]);
}, { paired: true }));

test("switching back to an Antigravity account retries its recent failed reading", { timeout }, t => withChat(t, async (page, fixture) => {
  const id = "demo_secondary", saved = fixture.quotas[id];
  await page.evaluate(() => choose("antigravity", "Claude-opus", false));
  fixture.quotas[id] = { instanceId: id, driver: saved.driver, label: saved.label, quotaScope: saved.quotaScope, status: "unavailable" };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[aria-label="套餐配额"]', "modal");
  await page.waitFor("Pro 的上次读取失败已到达", () => [...ui("modal", ".ir-accounts").querySelectorAll(".ir-account")]
    .some(row => row.dataset.account === "demo_secondary" && row.querySelector(".ir-account-status").textContent === "刷新失败" &&
      row.querySelector(".ir-account-stamp").textContent.includes("上次读数")));
  await page.press("Escape"); await page.press("Escape");
  fixture.control.refreshQuota = ({ instanceId }) => {
    if (instanceId !== id) return;
    const week = saved.pools["claude-gpt"].windows.find(item => item.id === "week");
    Object.assign(week, { remainingPercent: 61, usedPercent: 39 });
    fixture.quotas[id] = { ...saved, checkedAt: new Date().toISOString() };
  };
  await page.evaluate(() => choose("demo_secondary", "Claude-opus", false));
  await page.waitFor("重新选中即恢复 Pro 的新读数", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周61%" &&
    !ui("hud", ".ir-stale-dot"));
  assert.deepEqual(fixture.refreshes.filter(call => !call.ifStale), [{ environmentId: "a", instanceId: id }]);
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

test("linked desktop rows use T3 v4 status colors independently of a same-ID local row", { timeout }, t => withChat(t, async page => {
  await page.evaluate(async () => {
    window.saveRemote = async (snapshotSequence, fields, environmentId = "remote") => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("t3code:connection-runtime", 5);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const tx = db.transaction("shell", "readwrite");
      tx.objectStore("shell").put(JSON.stringify({
        schemaVersion: 4, environmentId, origin: { omitIdleSubagents: true, omitOlderSettled: true },
        snapshot: { snapshotSequence, threads: [{ id: "thread:1", projectId: "other", ...fields }] }
      }), environmentId);
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
      db.close();
      if (environmentId === "remote" && snapshotSequence > 1) window.dispatchEvent(new Event("focus"));
    };
    // T3 paints the sidebar before its first persisted snapshot. No navigation,
    // focus event or desktop revision should be needed for this first read.
    await saveRemote(1, { status: "running", activeRunId: "active" });
  });
  await page.waitFor("linked row has a running wash and stripe", () => {
    const row = document.querySelector("#remote"), button = row.querySelector("[data-sidebar-row]");
    return row.dataset.irisrailState === "running" && getComputedStyle(button).backgroundImage.includes("linear-gradient") &&
      getComputedStyle(button, "::before").content !== "none";
  });
  await page.evaluate(() => saveRemote(2, { status: "failed" }));
  await page.waitFor("linked failure replaces running", () => document.querySelector("#remote").dataset.irisrailState === "failed");
  await page.evaluate(() => {
    document.querySelector('#remote [class~="group/sidebar-status-slot"]').innerHTML = '<span class="native-stamp">2h</span>';
    return saveRemote(3, { status: "completed", latestRunStartedAt: 1000, latestRunCompletedAt: 5000, lastVisitedAt: 6000 });
  });
  await page.waitFor("read remote result keeps its native timestamp when children are omitted", () =>
    document.querySelector("#remote").dataset.irisrailState === "idle" && document.querySelector("#remote .native-stamp").checkVisibility() &&
    !document.querySelector("#remote").hasAttribute("data-irisrail-duration"));
  await page.evaluate(async () => {
    await saveRemote(1, { status: "waiting" }, "second-machine");
    document.querySelector("#remote").dataset.threadItem = "second-machine:thread:1";
  });
  await page.waitFor("newly visible machine loads without navigating or refocusing", () =>
    document.querySelector("#remote").dataset.irisrailState === "blocked");
  assert.equal(await page.evaluate(() => document.querySelector("#live").dataset.irisrailState), "completed-unread");
}, { paired: true }));

test("linked desktop working indicator covers a missing snapshot without overriding a live row", { timeout }, t => withChat(t, async page => {
  await page.evaluate(() => {
    for (const slot of document.querySelectorAll('#remote [class~="group/sidebar-status-slot"], #live [class~="group/sidebar-status-slot"]')) {
      slot.innerHTML = '<span class="text-info-foreground"><svg class="lucide-circle-dashed"></svg>Working</span>';
    }
  });
  await page.waitFor("linked row follows native working indicator", () => document.querySelector("#remote").dataset.irisrailState === "running");
  assert.equal(await page.evaluate(() => document.querySelector("#live").dataset.irisrailState), "completed-unread");
  await page.evaluate(() => {
    document.querySelector('#remote [class~="group/sidebar-status-slot"]').innerHTML =
      '<span class="text-success-foreground"><svg></svg>Done</span>';
  });
  await page.waitFor("native completion clears running", () => document.querySelector("#remote").dataset.irisrailState === "completed-unread");
}, { paired: true }));

test("linked desktop forks on the selected machine and a late response never takes over a new route", { timeout }, t => withChat(t, async (page, fixture) => {
  const branch = '[role="toolbar"] [data-action="branch"]';
  await clickRowAction(page, branch, "remote");
  await page.waitFor("unsupported hosts do not ask to pair or fall back to a local fork", () =>
    ui("notices", ".ir-notice").textContent.includes("暂不支持远程聊天分支"));
  await page.evaluate(() => {
    const root = document.getElementById("irisrail-root");
    window.forks = [];
    root.addEventListener("irisrail:fork-linked:v1", event => {
      event.preventDefault();
      forks.push(JSON.parse(event.detail));
    });
    window.finishFork = targetThreadId => root.dispatchEvent(new CustomEvent("irisrail:fork-linked-result:v1", {
      detail: JSON.stringify({ targetThreadId, ok: true })
    }));
  });
  await clickRowAction(page, branch, "remote");
  assert.deepEqual(await page.evaluate(() => forks.map(f => f.key)), ["remote:thread:1"]);
  await page.evaluate(() => {
    finishFork(crypto.randomUUID());
    __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "another" } });
  });
  await page.waitFor("new route is active", () => location.pathname === "/a/another");
  await page.evaluate(() => finishFork(forks[0].targetThreadId));
  await page.waitFor("branch control is available again", () =>
    !document.querySelector("#remote [data-irisrail-host=row]").shadowRoot.querySelector("[data-action=branch]").disabled);
  assert.deepEqual(await page.evaluate(() => [location.pathname, fixtureRoutes.calls]), ["/a/another", ["another"]]);
  assert.ok(await page.evaluate(() => ui("notices", ".ir-branch-result button")?.checkVisibility()));
  await clickRowAction(page, branch, "remote");
  await page.evaluate(() => finishFork(forks[1].targetThreadId));
  await page.waitFor("only the second branch opens on the original environment", () => location.pathname === "/remote/" + forks[1].targetThreadId);
  assert.deepEqual(fixture.commands, []);
}, { paired: true, preferences: { rowIcons: ["branch"] } }));

test("linked desktop mark unread uses the native action on the remote row only", { timeout }, t => withChat(t, async (page, fixture) => {
  await installHostMenu(page, true);
  await page.evaluate(() => {
    window.unreadTargets = [];
    document.addEventListener("contextmenu", event => unreadTargets.push(event.target.closest("li").dataset.threadItem), true);
  });
  const unread = '[role="toolbar"] [data-action="unread"]';
  await clickRowAction(page, unread, "remote");
  assert.deepEqual(await page.evaluate(() => [unreadTargets, window.hostResult, !!window.lastMenu, location.pathname]),
    [["remote:thread:1"], "mark-unread", false, "/a/thread%3A1"]);
  await page.evaluate(() => window.__TSR_ROUTER__.navigate({ params: { environmentId: "remote", threadId: "thread:1" } }));
  await page.waitFor("remote thread open", () => location.pathname === "/remote/thread%3A1");
  await clickRowAction(page, unread, "remote");
  assert.deepEqual(await page.evaluate(() => [unreadTargets, hostResult, ui("notices", ".ir-notice").hidden]),
    [["remote:thread:1", "remote:thread:1"], "mark-unread", true]);
  await page.evaluate(() => { hostItems.find(item => item.id === "mark-unread").disabled = true; });
  await clickRowAction(page, unread, "remote");
  assert.equal(await page.evaluate(() => hostResult), null);
  assert.deepEqual(fixture.commands, []);
}, { paired: true }));

test("desktop archive shortcut uses the remote row's native action even with the same local thread ID", { timeout }, t => withChat(t, async (page, fixture) => {
  await installHostMenu(page, true);
  await page.evaluate(() => {
    window.archiveTargets = [];
    document.addEventListener("contextmenu", event => archiveTargets.push(event.target.closest("li").dataset.threadItem), true);
  });
  const archive = '[role="toolbar"] [data-action="archive"]';
  await clickRowAction(page, archive, "remote");
  assert.deepEqual(await page.evaluate(() => [archiveTargets, window.hostResult, !!window.lastMenu, location.pathname]),
    [["remote:thread:1"], "archive", false, "/a/thread%3A1"]);
  await page.evaluate(async archive => {
    await window.__TSR_ROUTER__.navigate({ params: { environmentId: "remote", threadId: "thread:1" } });
    window.hostResult = undefined;
    document.querySelector("#remote [data-irisrail-host=row]").shadowRoot.querySelector(archive).focus();
  }, archive);
  await page.press("Enter");
  assert.deepEqual(await page.evaluate(() => [archiveTargets, window.hostResult, !!window.lastMenu]),
    [["remote:thread:1", "remote:thread:1"], "archive", false]);
  await page.evaluate(() => { hostItems.find(item => item.id === "archive").disabled = true; });
  await clickRowAction(page, archive, "remote");
  assert.equal(await page.evaluate(() => hostResult), null);
  assert.deepEqual(fixture.commands, []);
}, { paired: true }));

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
    await page.waitFor("提示先连接本机 T3", () => ui("notices", ".ir-notice").textContent.includes("请先在 Iris 设置中连接本机 T3"));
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
}, { preferences: { context: true }, paired: true, large: true }));

test("sidebar preserves native device labels and badges alongside running timers and completed durations", { timeout }, t => withChat(t, async (page, fixture) => {
  const devices = () => page.evaluate(() => [...document.querySelectorAll("#live, #remote")].map(row => {
    const [icon, name, badge, diff] = row.querySelector('[class~="mt-0.5"]').children;
    return [icon.checkVisibility(), name.checkVisibility(), name.textContent, badge.offsetLeft, diff.offsetLeft];
  }));
  const before = await devices();
  assert.deepEqual(before.map(row => row.slice(0, 3)), [[true, true, "MacBook Pro"], [true, true, "Remote Linux"]]);
  await sidebarSettings(page);
  assert.equal(await page.evaluate(() => !!ui("modal", '[data-setting="hideLocalMachine"]')), false);
  await closeSettings(page);
  assert.deepEqual(await devices(), before);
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
  await page.waitFor("标为未读后显示绿色", expected => {
    const row = document.querySelector("#live");
    return row.dataset.irisrailState === "completed-unread" && !row.hasAttribute("data-irisrail-duration") &&
      getComputedStyle(row.querySelector("[data-sidebar-row]"), "::before").backgroundColor === expected;
  }, await referenceStripe(page, "#10b981", .665));
  thread.lastVisitedAt = thread.latestRunCompletedAt + 1;
  await page.evaluate(() => {
    document.querySelector('#live [class~="group/sidebar-status-slot"] > span').textContent = "刚刚";
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitFor("再次访问恢复已读并替换相对时间", () => document.querySelector("#live").dataset.irisrailState === "idle" &&
    document.querySelector("#live").dataset.irisrailDuration === "10m 40s");
}, { preferences: { hideLocalMachine: true }, paired: true }));

test("Edge leaves device labels visible across unpaired local, remote and inert rows", { timeout }, t => withChat(t, async page => {
  await page.waitFor("宿主环境 ID", () => document.documentElement.dataset.irisrailHostEnv === "host");
  const rows = await page.evaluate(() => ["live", "host-card", "host-folder", "folder-header", "host-drag", "remote"].map(id => {
    const row = document.getElementById(id);
    const [icon, name] = row.querySelector(".mt-0\\.5").children;
    return [row.hasAttribute("data-irisrail-hide-machine"), getComputedStyle(icon).display === "none", getComputedStyle(name).display === "none"];
  }));
  assert.deepEqual(rows, [[false, false, false], [false, false, false], [false, false, false],
    [false, false, false], [false, false, false], [false, false, false]]);
  await page.evaluate(() => choose("unavailable", "m1"));
  await page.click(hud, "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-quota-card").innerText), /当前来源未提供额度/);
}, { preferences: { hideLocalMachine: true }, hostMode: "async" }));

test("Edge tracks active instance demand and updates static context segments in place", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.click(hud, "hud");
  const panel = await page.evaluate(() => {
    const window = ui("hud", ".ir-context-bar"), legend = ui("hud", ".ir-context-legend");
    globalThis.contextFill = window.querySelector('[data-tone="tools"]');
    return { total: [...window.querySelectorAll("i")].reduce((sum, node) => sum + parseFloat(node.style.width), 0),
      percent: ui("hud", ".ir-context-used").textContent, legend: legend.innerText, description: legend.querySelector("[data-tone=system]").getAttribute("aria-label"),
      threshold: window.querySelector(".ir-threshold[data-kind=auto]").getAttribute("aria-label"), compact: !ui("hud", '[aria-label="填入 /compact"]').hidden,
      model: ui("hud", ".ir-kv-list").textContent, spark: ui("hud", ".ir-spark-card").innerText.replace(/\s/g,""),
      motion: [getComputedStyle(contextFill).animationName, getComputedStyle(contextFill).transitionDuration, getComputedStyle(window, "::after").animationName] };
  });
  assert.ok(Math.abs(panel.total - 487623 * 100 / 1048576) < 0.0001);
  assert.equal(panel.percent, "已用 46.5%");
  assert.match(panel.legend, /系统与规则\s*≈32\.8k.*对话\s*≈.*工具输出\s*≈.*推理\s*≈/s);
  assert.equal(panel.description, "系统与规则 ≈32,768 tokens · 占总窗口 3.1% · 按可见会话结构估算");
  assert.equal(panel.threshold, "自动压缩阈值 45%");
  assert.ok(panel.compact); assert.deepEqual(panel.motion, ["none", "0s", "none"]);
  assert.match(panel.model, /GPT-6.2 Sol \(Extra High\).*缓存命中/);
  assert.match(panel.spark, /吞吐速率tok\/s近5秒速率0近3分钟均值0会话均值—.*近3分钟暂无输出记录/);
  const systemLegend = '.ir-legend-item[data-tone=system]';
  const gridTop = await page.evaluate(() => ui("hud", ".ir-token-grid").getBoundingClientRect().top);
  await page.hover(systemLegend, "hud");
  await page.waitFor("图例原位从 token 切为占比，分段高亮且卡片不移动", (selector, gridTop) => {
    const item = ui("hud", selector);
    const fill = ui("hud", ".ir-context-bar [data-tone=system]"), tools = ui("hud", ".ir-context-bar [data-tone=tools]");
    return item.innerText.includes("3.1%") && !item.innerText.includes("32.8k") &&
      !ui("hud", ".ir-context-hints, .ir-tooltip:popover-open") && gridTop === ui("hud", ".ir-token-grid").getBoundingClientRect().top &&
      !item.hasAttribute("title") && fill.dataset.focused === "true" && Number(getComputedStyle(tools).opacity) < 1;
  }, systemLegend, gridTop);
  await page.hover(".ir-context-bar [data-tone=system]", "hud");
  await page.waitFor("分段反向高亮对应图例并显示同一行明细", () =>
    ui("hud", ".ir-legend-item[data-tone=system]").dataset.focused === "true" &&
    ui("hud", ".ir-legend-item[data-tone=system]").innerText.includes("3.1%") &&
    !ui("hud", ".ir-context-bar [data-tone=system]").hasAttribute("title"));
  const reasoning = ".ir-context-bar [data-tone=reasoning]";
  const tinyWidth = await page.evaluate(selector => ui("hud", selector).getBoundingClientRect().width, reasoning);
  assert.ok(tinyWidth < 3);
  await page.hover(".ir-legend-item[data-tone=reasoning]", "hud");
  assert.equal(await page.evaluate(selector => ui("hud", selector).getBoundingClientRect().width, reasoning), tinyWidth);
  assert.match(await page.evaluate(() => ui("hud", ".ir-legend-item[data-tone=reasoning]").innerText), /<0\.1%/);
  await page.evaluate(() => ui("hud", ".ir-threshold[data-kind=auto]").focus());
  await page.press("Tab");
  assert.match(await page.evaluate(() => ui("hud", ".ir-legend-item:focus").innerText), /3\.1%/);
  for (const [kind, label, style] of [["guide", "压缩参考 65%", "dashed"], ["auto", "自动压缩阈值 45%", "solid"]]) {
    const tick = `.ir-threshold[data-kind=${kind}]`;
    await page.hover(tick, "hud", { x: 1 });
    await page.waitFor(label, label => ui("hud", ".ir-context-totals .ir-metric-value:not([hidden])").textContent === label, label);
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
}, { preferences: { context: true }, paired: true, large: true, composition: true }));

const triggerRevision = () => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
const weekText = () => ui("hud", '.ir-hud [data-part="week"]')?.textContent;

test("usage details align wrapped rate labels in both languages and hide the whole percent readout without a limit", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => choose("demo_secondary", "gemini-fast"));
  await page.waitFor("载入双窗口额度", () => ui("hud", ".ir-hud [data-part=week]")?.textContent === "周43%");
  await page.click(hud, "hud");
  for (const [lang, used, labels, axis] of [
    ["en", "Used", ["5-second rate", "3-minute average", "Session average"], ["3 min ago", "2 min ago", "1 min ago", "Now"]],
    ["zh", "已用", ["近 5 秒速率", "近 3 分钟均值", "会话均值"], ["3 分钟前", "2 分钟前", "1 分钟前", "现在"]]
  ]) {
    await page.evaluate(lang => { document.documentElement.lang = lang; }, lang);
    await page.waitFor("占用标签跟随宿主语言", used => ui("hud", ".ir-context-used").textContent === `${used} 35.0%`, used);
    assert.deepEqual(await page.evaluate(() => [...ui("hud", ".ir-spark-stats").querySelectorAll("dt")].map(n => n.textContent)), labels);
    assert.deepEqual(await page.evaluate(() => [...ui("hud", ".ir-spark-time").children].map(n => n.textContent)), axis);
    for (const width of [440, 280]) {
      const layout = await page.evaluate(width => {
        const panel = ui("hud", ".ir-detail"), stats = panel.querySelector(".ir-spark-stats");
        panel.style.width = `${width}px`;
        const values = [...stats.querySelectorAll("dd")], tops = values.map(n => n.getBoundingClientRect().top);
        const widths = [...stats.children].map(n => n.getBoundingClientRect().width);
        const quotas = [...panel.querySelectorAll(".ir-quota-window")].map(n => n.getBoundingClientRect());
        const range = document.createRange();
        range.selectNodeContents(stats.querySelector(".ir-mean-rate dt"));
        return {
          aligned: Math.max(...tops) - Math.min(...tops) < 1 && Math.max(...widths) - Math.min(...widths) < 1,
          font: [...values, panel.querySelector(".ir-context-percent")].map(n => getComputedStyle(n).fontSize),
          smallerSign: parseFloat(getComputedStyle(panel.querySelector(".ir-percent-sign")).fontSize) < 16,
          wrapped: range.getClientRects().length > 1, fits: panel.scrollWidth === panel.clientWidth,
          quotaRows: quotas.map(rect => rect.top)
        };
      }, width);
      assert.ok(layout.aligned && layout.fits && layout.smallerSign);
      assert.deepEqual(layout.font, Array(4).fill("16px"));
      assert.equal(layout.quotaRows.length, 2);
      assert.equal(new Set(layout.quotaRows).size, width === 280 ? 2 : 1);
      if (lang === "en") assert.equal(layout.wrapped, width === 280);
    }
  }
  const usage = fixture.detail.projection.providerThreads[0].contextUsage;
  delete usage.maxTokens;
  fixture.detail.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("缺少上限时只显示实际 token 数", () => !ui("hud", ".ir-context-used").checkVisibility() &&
    !ui("hud", ".ir-context-bar").checkVisibility() && ui("hud", ".ir-context-totals").innerText.trim() === "35 tokens");
  Object.assign(usage, { usedTokens: 0, maxTokens: 100 });
  fixture.detail.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("有上限的零占用保留完整读数", () => ui("hud", ".ir-context-used").checkVisibility() &&
    ui("hud", ".ir-context-used").textContent === "已用 0.0%" && ui("hud", ".ir-metric-value").textContent === "0 / 100 tokens");
}, { paired: true }));

test("Edge displays one quota state while the first desktop view loads, resolves empty, fails or needs pairing", { timeout }, async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  t.after(() => gate.resolve());
  const initialView = () => { started.resolve(); return gate.promise; };
  await withChat(t, async (page, fixture) => {
    await started.promise;
    const quotaTab = '[role="tab"][aria-label="套餐配额"]';
    const expect = async label => {
      await page.waitFor(label, label => ui("hud", '.ir-hud [data-part="quota-status"]')?.textContent === label &&
        ui("modal", ".ir-quota-empty .ir-setting-label")?.textContent === label, label);
      await page.press("Escape");
      await page.click(hud, "hud");
      await page.waitFor("matching quota in usage details", label => ui("hud", ".ir-quota-body .ir-note")?.innerText === label, label);
      // A successful overview can arrive before the detail that moves the settings button.
      if (label === "当前来源未提供额度") {
        await page.waitFor("会话详情已载入", () => ui("hud", ".ir-context-totals")?.checkVisibility());
      }
      await page.click(gear, "hud");
      await page.waitFor("套餐配额设置已打开", () => ui("modal", ".ir-quota-empty .ir-setting-label")?.checkVisibility());
    };
    await page.click(hud, "hud");
    await page.click(gear, "hud");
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
    await page.waitFor("配对失效时提供连接设置", () => ui("hud", '.ir-hud [data-part="quota-status"]').textContent === "需重新连接" &&
      ui("modal", ".ir-quota-empty .ir-setting-label").textContent === "连接后即可读取账号额度");
    await page.press("Escape");
    await page.click(hud, "hud");
    assert.ok(await page.evaluate(() => ui("hud", ".ir-quota-banner").innerText.includes("查看连接")));
    await page.click('[aria-label="查看连接"]', "hud");
    assert.equal(await page.evaluate(() => ui("modal", '[role="tab"][aria-selected="true"]').getAttribute("aria-label")), "本机连接");
  }, { paired: true, initialView });
});

test("Edge keeps the flat HUD and ready quotas through preload, through reconnect and clears them on authoritative removal", { timeout }, t => withChat(t, async (page, fixture) => {
  const style = await page.evaluate(() => {
    const { padding, borderRadius, backgroundColor, boxShadow } = getComputedStyle(ui("hud", '.ir-hud [data-part="week"]'));
    return [padding, borderRadius, backgroundColor, boxShadow];
  });
  assert.deepEqual(style, ["0px", "0px", "rgba(0, 0, 0, 0)", "none"]);
  await page.waitFor("初始模型读取", () => ui("hud", ".ir-hud").textContent.includes("0 tok/s"));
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
  const label = "Atlas Preview ".repeat(10).trim();
  fixture.quotas.demo_secondary.label = label;
  fixture.quotas.demo_secondary.checkedAt = new Date(Date.now() - 120000).toISOString();
  fixture.detail.projection.thread.modelSelection = { instanceId: "demo_secondary", model: "Claude-opus" };
  await page.evaluate(() => { choose("demo_secondary", "Claude-opus"); window.dispatchEvent(new Event("focus")); });
  await page.click(hud, "hud");
  await page.waitFor("长标题", label => ui("hud", ".ir-quota-card strong").title.startsWith(label), label);
  const layout = await page.evaluate(() => {
    const title = ui("hud", ".ir-quota-card .ir-metric-title"), name = title.querySelector("strong"), badge = title.querySelector(".ir-source");
    const stamp = title.querySelector(".ir-quota-stamp"), time = stamp.getBoundingClientRect();
    const tabs = ui("hud", ".ir-quota-card .ir-pool-tabs");
    return { title: name.title, rows: tabs.getBoundingClientRect().top > title.getBoundingClientRect().bottom &&
      Math.abs(tabs.getBoundingClientRect().left - title.getBoundingClientRect().left) < 1,
      titleWrap: getComputedStyle(title).flexWrap, ellipsis: getComputedStyle(name).textOverflow,
      clipped: name.scrollWidth > name.clientWidth, badge: badge.getBoundingClientRect().left >= name.getBoundingClientRect().right,
      wrappedTime: stamp.checkVisibility() && time.top >= name.getBoundingClientRect().bottom - 1 && time.right <= badge.getBoundingClientRect().left };
  });
  assert.deepEqual(layout, { title: label + " · Claude / GPT 模型", rows: true, titleWrap: "nowrap", ellipsis: "ellipsis", clipped: true, badge: true, wrappedTime: true });
  await page.click('[role="tab"][aria-label="Gemini"]', "hud");
  assert.ok(await page.evaluate(() => ui("hud", '[role="tab"][aria-label="Gemini"]').matches('[aria-selected="true"]')));
  await page.evaluate(() => window.__TSR_ROUTER__.navigate({ params: { environmentId: "b", threadId: "thread:1" } }));
  await page.waitFor("新环境的同名模型按默认池", () => JSON.parse(document.documentElement.dataset.irisrailSelection).environmentId === "b" &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周5%");
  if (!(await page.evaluate(() => ui("hud", ".ir-detail").matches(":popover-open")))) await page.click(hud, "hud");
  await page.waitFor("新环境默认 Claude 池", () => ui("hud", '[role="tab"][aria-label="Claude/GPT"]').matches('[aria-selected="true"]'));
}, { paired: true }));

test("Edge shows the same HUD and zero output in fresh drafts across providers, with cache hits only when input was reported", { timeout }, t => withChat(t, async (page, fixture) => {
  const projection = fixture.detail.projection;
  projection.providerTurns = [];
  projection.providerThreads[0].contextUsage = { usedTokens: 35, maxTokens: 100 };
  fixture.data.threads[0].status = "running";
  await page.evaluate(triggerRevision);
  await page.waitFor("无输出的会话显示零速度", () => ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "0 tok/s" &&
    ui("hud", '.ir-hud [data-part="cache"]')?.textContent === "缓存—");
  assert.match(await page.evaluate(() => ui("hud", ".ir-hud").getAttribute("aria-label")), /0 tok\/s.*缓存命中暂无数据/);
  await page.click(hud, "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-kv-list").textContent), /缓存命中—/);
  assert.equal(await page.evaluate(() => ui("hud", ".ir-current-rate").textContent), "近 5 秒速率0");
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
  await page.waitFor("草稿复用常规仪表", () => location.pathname === "/draft/new" &&
    ui("hud", '.ir-hud [data-part="cache"]')?.textContent === "缓存—" && ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "0 tok/s" &&
    ui("hud", '.ir-hud [data-part="context"]')?.textContent === "0%");
  await page.click(hud, "hud");
  for (const [id, model, quota] of [["demo_secondary", "gemini-fast", "周43%"], ["demo-primary", "m1", "周89%"], ["remote-gateway", "other", "自定义网关"]]) {
    await page.evaluate((id, model) => choose(id, model, false), id, model);
    await page.waitFor("切换提供方保留首屏明细", quota => ui("hud", ".ir-hud")?.textContent.includes(quota) &&
      ui("hud", '.ir-hud [data-part="cache"]')?.textContent === "缓存—" && ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "0 tok/s" &&
      ui("hud", ".ir-spark").querySelectorAll("[data-spark-point]").length === 36, quota);
    assert.deepEqual(await page.evaluate(() => [...ui("hud", ".ir-token-grid").querySelectorAll("dd")].map(el => el.textContent)), ["0", "0", "0", "0"]);
  }
  await page.press("Escape");
  for (const id of ["first-reply", "existing-reply"]) {
    const fresh = id === "first-reply", reply = bounded(id), start = Date.now();
    if (!fresh) {
      await page.click("#new-thread");
      await page.waitFor("返回草稿", () => location.pathname === "/draft/new" && ui("hud", ".ir-hud [data-part=context]")?.textContent === "0%");
    }
    const thread = reply.projection.thread;
    Object.assign(thread, { ...(fresh && { createdAt: start }), status: "running", latestRunStartedAt: start, latestRunCompletedAt: null });
    reply.projection.providerTurns = [{ id: "turn", providerThreadId: "provider-thread", status: "running", startedAt: start }];
    fixture.details.set(id, reply);
    fixture.data.threads.push(thread); fixture.data.snapshotSequence++;
    const gate = Promise.withResolvers();
    t.after(gate.resolve);
    fixture.control.view = ref => ref.threadId === id ? gate.promise : undefined;
    await page.evaluate(threadId => __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId } }), id);
    await page.waitFor("只给此草稿创建的新会话显示初始零", (id, expected) => location.pathname === "/a/" + id &&
      ui("hud", ".ir-hud [data-part=context]")?.textContent === expected, id, fresh ? "0%" : "—");
    await page.evaluate(id => {
      const source = document.createElement("div");
      Object.assign(source.dataset, { assistantCitationEnvironment: "a", assistantCitationThread: id, assistantCitationSource: "reply" });
      source.innerHTML = '<div data-streaming><p></p></div>'; source.querySelector("p").textContent = "字".repeat(100);
      document.getElementById("timeline-sentinel").append(source);
    }, id);
    gate.resolve();
    await page.waitFor("当前会话的额度和缓存", () => ui("hud", ".ir-hud [data-part=week]")?.textContent === "周89%" &&
      ui("hud", ".ir-hud [data-part=cache]")?.textContent === "缓存—");
    if (!fresh) {
      await page.waitFor("重开旧会话时已显示的文字不计入本次速度", () =>
        ui("hud", ".ir-hud [data-part=tps]")?.title === "任务运行中，近 5 秒未收到新的输出样本");
      await page.evaluate(id => { document.querySelector(`[data-assistant-citation-thread="${id}"] p`).textContent += "新".repeat(100); }, id);
    }
    await page.waitFor("当前会话新增的 100 字更新实时速度", () => ui("hud", ".ir-hud [data-part=tps]")?.textContent === "12 tok/s");
    await page.click("#go-chat");
    await page.waitFor("切回原会话不会带入新会话的速度", () => ui("hud", ".ir-hud [data-part=tps]")?.textContent === "0 tok/s" &&
      ui("hud", ".ir-hud [data-part=cache]")?.textContent === "缓存0%");
  }
}, { preferences: { context: true }, paired: true, rightPanel: true }));

test("the main composer keeps the context ring in place from draft through the first receipt", { timeout }, t => withChat(t, async (page, fixture) => {
  const slot = "button.ir-hud [data-part=context]";
  async function reading(text) {
    await page.waitFor(`上下文圆环显示 ${text}`, (slot, text) => {
      const part = ui("hud", slot);
      return part?.textContent === text && part.querySelector("svg").getBoundingClientRect().width > 0;
    }, slot, text);
    return page.evaluate(slot => {
      const part = ui("hud", slot), box = part.getBoundingClientRect();
      return { x: box.x, width: box.width };
    }, slot);
  }
  await page.click("#new-thread");
  await page.resize(560);
  const draft = await reading("0%");

  const fresh = bounded("first-reply"), thread = fresh.projection.thread;
  Object.assign(thread, { createdAt: Date.now(), status: "running", latestRunStartedAt: Date.now(), latestRunCompletedAt: null });
  fixture.details.set(thread.id, fresh);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  fixture.control.view = ref => ref.threadId === thread.id ? gate.promise : undefined;
  await page.evaluate(threadId => __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId } }), thread.id);
  try {
    await page.waitFor("首份上下文用量尚未到达", () => ui("hud", "button.ir-hud")?.getAttribute("aria-label")?.includes("等待首次上下文用量"));
    assert.deepEqual(await reading("0%"), draft);
  } finally { gate.resolve(); }
  fixture.data.threads.push(thread);
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("首轮开始，尚无上下文回执", () => ui("hud", "button.ir-hud").getAttribute("aria-label").includes("0 tok/s"));
  assert.deepEqual(await reading("0%"), draft);

  const usage = { usedTokens: 375, maxTokens: 1000 };
  fresh.projection.providerThreads = [{ id: thread.activeProviderThreadId, contextUsage: usage }];
  fresh.snapshotSequence++;
  await page.evaluate(triggerRevision);
  assert.deepEqual(await reading("37.5%"), draft);
  usage.usedTokens = 0;
  fresh.snapshotSequence++;
  await page.evaluate(triggerRevision);
  assert.deepEqual(await reading("0%"), draft);
  assert.equal(await page.evaluate(slot => ui("hud", slot).title, slot), "上下文已用 0%");
  delete usage.maxTokens;
  usage.usedTokens = 1234;
  fresh.snapshotSequence++;
  await page.evaluate(triggerRevision);
  assert.deepEqual(await reading("1.2k"), draft);
  assert.equal(await page.evaluate(slot => ui("hud", slot).title, slot), "上下文已用 1,234 tokens");

  await page.click("#go-chat");
  await reading("35%");
  delete fresh.projection.providerThreads[0].contextUsage;
  thread.status = "completed";
  fresh.snapshotSequence++;
  const reread = Promise.withResolvers();
  t.after(reread.resolve);
  fixture.control.view = ref => ref.threadId === thread.id ? reread.promise : undefined;
  await page.evaluate(threadId => __TSR_ROUTER__.navigate({ params: { environmentId: "b", threadId } }), thread.id);
  await reading("—");
  await page.evaluate(threadId => __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId } }), thread.id);
  try { assert.deepEqual(await reading("1.2k"), draft); } finally { reread.resolve(); }
  await reading("—");
  await page.resize(470);
  await page.waitFor("窄窗口优先保留发送按钮", () => ui("hud", "button.ir-hud").hidden &&
    document.getElementById("send").getBoundingClientRect().right <= innerWidth);
}, { preferences: { context: true }, paired: true }));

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
  await clickRowAction(page, moreAction, "cycle");
  await clickRowControl(page, '[role="menu"] [data-command="tasks"]', "cycle");
  await page.hover("#cycle [data-irisrail-host=relation-links]");
  await page.evaluate(() => document.querySelector("textarea").focus());
  assert.ok(await page.evaluate(() => getComputedStyle(cycleStamp.parentElement, "::before").visibility !== "hidden"));
  await page.press("Escape");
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

test("Edge preserves native card and folder layout and hides only matching timestamps", { timeout }, t => withChat(t, async (page, fixture) => {
  const base = fixture.data.threads[0];
  fixture.data.threads.push({ ...base, id: "compact", pinnedAt: 1 }, { ...base, id: "badges", pinnedAt: 1 },
    ...["ordinary", "folder-time", "single", "slim-time"].map(id => ({ ...base, id })));
  await page.evaluate(addSidebarRows, [
    ["compact", "card", "pinned"], ["badges", "card", "pinned", "<span>PR +2 −1</span>"], ["ordinary", "card", ""],
    ["folder-time", "folder", "folder:test", "footer"], ["single", "folder", "folder:test"], ["slim-time", "slim", ""]
  ]);
  await page.evaluate(triggerRevision);
  await page.waitFor("置顶卡片显示完成耗时", () => document.querySelector("#compact").dataset.irisrailDuration === "2m 00s");
  assert.ok(await page.evaluate(() => ["compact", "ordinary", "folder-time", "single", "slim-time"].every(id => {
    const row = document.getElementById(id), stamp = row.querySelector(".native-stamp");
    const pseudo = getComputedStyle(stamp.parentElement, "::before");
    return row.dataset.irisrailDuration === "2m 00s" && pseudo.content === '"2m 00s"' &&
      getComputedStyle(stamp).display === "none" && pseudo.display !== "none";
  })));
  assert.deepEqual(await page.evaluate(() => {
    const card = document.querySelector("#compact [data-testid] > div");
    const footer = document.querySelector("#folder-time [class~='mt-0.5']");
    return [getComputedStyle(card).display, getComputedStyle(card).height, card.lastElementChild.querySelector(".truncate").checkVisibility(),
      getComputedStyle(footer).marginTop, getComputedStyle(document.querySelector("#single [data-sidebar-row]")).paddingTop];
  }), ["block", "60px", true, "0px", "8px"]);
  await page.evaluate(() => {
    document.querySelector("#badges .native-stamp").textContent = "Pending";
    document.querySelector("#ordinary .native-stamp").innerHTML = '<span class="inline-flex">2m</span>';
    for (const id of ["folder-time", "single", "slim-time"]) {
      const stamp = document.querySelector(`#${id} .native-stamp`);
      stamp.classList.add("inline-flex"); stamp.textContent = "now";
    }
  });
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[role="tab"][aria-label="会话栏"]', "modal");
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
}, { preferences: { hideLocalMachine: true }, paired: true }));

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
}, { preferences: { context: true }, paired: true }));

async function dragMouse(page, type, x, y, modifiers = 1) {
  await page.send("Input.dispatchMouseEvent", { type, x, y, modifiers, button: "left",
    buttons: type === "mouseReleased" ? 0 : 1, ...(type !== "mouseMoved" && { clickCount: 1 }) });
}
async function startRowDrag(page, id) {
  const point = await page.evaluate(id => {
    const target = document.getElementById(id).querySelector(".ir-row-grip");
    target.scrollIntoView({ block: "nearest" });
    const box = target.getBoundingClientRect();
    if (!box.width || !box.height) throw new Error(`无法拖动 ${id}`);
    return [box.left + Math.min(8, box.width / 2), box.top + box.height / 2];
  }, id);
  await page.mouse("mouseMoved", ...point);
  await dragMouse(page, "mousePressed", ...point, 0);
  assert.equal(await page.evaluate(id => document.getElementById(id).hasAttribute("data-irisrail-dragging"), id), false);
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

const rowBoxes = () => Object.fromEntries([...document.querySelector("#test-thread-list").children].map(row => {
  const { x, y, width, height } = row.getBoundingClientRect();
  return [row.id, [x, y, width, height]];
}));

async function dropWithoutJump(page, point, modifiers = 0) {
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const preview = await page.evaluate(rowBoxes);
  await page.evaluate(() => {
    const row = document.querySelector("[data-irisrail-dragging]"), head = row.querySelector("[data-sidebar-row]");
    const top = () => head.getBoundingClientRect().top;
    const before = top(), slot = row.getBoundingClientRect().top;
    window.rowLanding = null;
    window.addEventListener("pointerup", () => {
      const animation = row.getAnimations().find(item => item.effect.getKeyframes().some(frame => "--ir-row-drag-y" in frame));
      if (!animation) { window.rowLanding = { before, slot, start: top(), end: top() }; return; }
      animation.pause(); animation.currentTime = 0;
      const start = top();
      animation.currentTime = animation.effect.getTiming().duration / 2;
      const middle = top();
      animation.finish();
      window.rowLanding = { before, slot, start, middle, end: top() };
    }, { once: true, capture: true });
  });
  await dragMouse(page, "mouseReleased", ...point, modifiers);
  assert.deepEqual(await page.evaluate(rowBoxes), preview);
  const { before, slot, start, middle, end } = await page.evaluate(() => rowLanding);
  assert.ok(Math.abs(start - before) < 1 && Math.abs(end - slot) < 1, `head: ${before} → ${start} → ${end}, slot ${slot}`);
  if (Math.abs(before - slot) > 1) assert.ok(middle > Math.min(start, end) && middle < Math.max(start, end));
  return preview;
}

test("the static stripe and drag target follow the conversation head through single, double and expanded rows", { timeout }, t => withChat(t, async page => {
  await page.evaluate(addSidebarRows, [["sizing", "folder", "folder:heights", "footer"], ["neighbor", "folder", "folder:heights"]]);
  await page.evaluate(relationQueries);
  await page.waitFor("展开前父行有拖动和子任务", () => linksFor("sizing")?.querySelector('[data-related=jobs]') && document.querySelector("#sizing .ir-row-grip"));
  await page.evaluate(() => linksFor("sizing").querySelector('[data-related=jobs]').click());
  for (const height of [24, 32, 48, 72, 96]) {
    const metrics = await page.evaluate(height => {
      const target = document.querySelector("#sizing [data-sidebar-row]"), grip = target.querySelector(".ir-row-grip");
      target.style.height = `${height}px`;
      target.scrollIntoView({ block: "nearest" });
      const head = target.getBoundingClientRect(), hit = grip.getBoundingClientRect(), style = getComputedStyle(target, "::before");
      const length = parseFloat(style.height), center = head.top + head.height / 2;
      const points = [center - length / 2 + 1, center + length / 2 - 1].map(y => [hit.left + 3, y]);
      return { length, height: head.height, width: hit.width, centerError: Math.abs((hit.top + hit.bottom) / 2 - center),
        animation: style.animationName, cover: points.every(([x, y]) => document.elementFromPoint(x, y) === grip),
        points, inHead: hit.top >= head.top && hit.bottom <= head.bottom, outerHeight: target.parentElement.offsetHeight };
    }, height);
    assert.ok(Math.abs(metrics.length - (height - 12)) < .1, JSON.stringify(metrics));
    assert.equal(metrics.height, height);
    assert.equal(metrics.width, 16);
    assert.ok(metrics.cover && metrics.inHead && metrics.centerError < .1 && metrics.outerHeight > height);
    assert.equal(metrics.animation, "none");
    for (const [x, y] of metrics.points) {
      const paint = () => {
        const row = document.querySelector("#sizing");
        return [row.querySelector(".truncate"), row.querySelector("[data-sidebar-row]"), linksFor("sizing").querySelector(".ir-rel-item")]
          .map(node => node.getBoundingClientRect().top);
      };
      const initial = await page.evaluate(paint);
      await page.mouse("mouseMoved", x, y);
      await dragMouse(page, "mousePressed", x, y, 0);
      for (const delta of [6, 12, 8]) {
        await dragMouse(page, "mouseMoved", x, y + delta);
        assert.ok(await page.evaluate(() => document.querySelector("#sizing").hasAttribute("data-irisrail-dragging")));
        const tops = await page.evaluate(paint);
        assert.ok(tops.every((top, index) => Math.abs(top - initial[index] - delta) < 1), JSON.stringify({ height, delta, tops, initial }));
      }
      await page.press("Escape"); await dragMouse(page, "mouseReleased", x + 6, y);
      assert.deepEqual(await page.evaluate(paint), initial);
    }
  }
}, { paired: true, threads: base => [{ ...base, id: "sizing" }, { ...base, id: "neighbor" }, formalChild(base, "child", "sizing")] }));

test("the lifted title paints beyond its layout slot in a content-visibility sidebar, including with reduced motion", { timeout }, t => withChat(t, async page => {
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await page.evaluate(addSidebarRows, ["lift-a", "lift-b", "lift-c"].map(id => [id, "folder", "folder:lift"]));
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = ":where(#test-thread-list > li) { content-visibility:auto } #lift-a .truncate {pointer-events:auto}";
    document.head.append(style);
    document.querySelector("#lift-a [data-sidebar-row]").style.height = "58px";
  });
  await page.waitFor("原生渲染优化下手柄就绪", () => document.querySelector("#lift-a .ir-row-grip"));
  const start = await startRowDrag(page, "lift-a"), target = await rowDropPoint(page, "lift-b");
  await dragMouse(page, "mouseMoved", ...target, 0);
  const slot = await page.evaluate(() => document.querySelector("#lift-a").getBoundingClientRect().top);
  const titleBefore = await page.evaluate(() => document.querySelector("#lift-a .truncate").getBoundingClientRect().top);
  const middle = await page.evaluate(() => document.querySelector("#lift-c").getBoundingClientRect().top - 1);
  await dragMouse(page, "mouseMoved", start[0], middle, 0);
  assert.ok(await page.evaluate((slot, titleBefore, distance) => {
    const row = document.querySelector("#lift-a"), title = row.querySelector(".truncate"), box = title.getBoundingClientRect();
    const y = box.bottom - 1;
    return getComputedStyle(row).contentVisibility === "visible" && row.getBoundingClientRect().top === slot &&
      y > row.getBoundingClientRect().bottom && Math.abs(box.top - titleBefore - distance) < 1 &&
      title.contains(document.elementFromPoint(box.x + box.width / 2, y));
  }, slot, titleBefore, middle - target[1]));
  const neighbors = await page.evaluate(rowBoxes);
  await dragMouse(page, "mouseReleased", start[0], middle, 0);
  assert.deepEqual(await page.evaluate(rowBoxes), neighbors);
  assert.deepEqual(await page.evaluate(() => {
    const row = document.querySelector("#lift-a");
    return [row.querySelector("[data-sidebar-row]").getBoundingClientRect().top, row.hasAttribute("data-irisrail-landing"), getComputedStyle(row).contentVisibility];
  }), [slot, false, "auto"]);
}, { paired: true }));

test("Edge orders visible folder conversations by CSS, shares keyboard and drag order, and preserves hidden threads", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(addSidebarRows, [
    ["f1", "folder", "folder:one"], ["f2", "folder", "folder:one"], ["f3", "folder", "folder:one"],
    ["g1", "folder", "folder:two"], ["g2", "folder", "folder:two"]
  ]);
  await page.waitFor("文件夹标题可用键盘排序", () => document.querySelector("#f1[data-irisrail-sortable] [data-sidebar-row]")?.ariaKeyShortcuts.includes("Alt+ArrowUp"));
  await page.evaluate(() => {
    window.fixturePointerDown = 0;
    window.fixtureRowClicks = 0;
    document.querySelector("#f1 [data-sidebar-row]").addEventListener("click", () => fixtureRowClicks++);
    document.querySelector("#f1 [data-sidebar-row]").addEventListener("pointerdown", () => fixturePointerDown++);
  });
  const press = await startRowDrag(page, "f1");
  await dragMouse(page, "mouseMoved", press[0] + 2, press[1], 0);
  await dragMouse(page, "mouseReleased", press[0] + 2, press[1], 0);
  assert.equal(await page.evaluate(() => fixtureRowClicks), 1);
  const tops = await page.evaluate(() => ["f1", "f2", "f3"].map(id => document.getElementById(id).getBoundingClientRect().top));
  await startRowDrag(page, "f1");
  let target = await rowDropPoint(page, "f3");
  await dragMouse(page, "mouseMoved", ...target);
  await page.waitFor("拖拽显示分区落点", () => !!document.querySelector(".ir-row-drop") && fixturePointerDown === 0);
  assert.ok(await page.evaluate(tops => {
    const [moved, next, last] = ["f1", "f2", "f3"].map(id => document.getElementById(id).getBoundingClientRect().top);
    return moved > tops[1] && next === tops[0] && last === tops[1];
  }, tops));
  await dropWithoutJump(page, target);
  assert.equal(await page.evaluate(() => fixtureRowClicks), 1);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f3", "f1", "g1", "g2"]);
  assert.deepEqual(await page.evaluate(() => [...document.querySelector("#test-thread-list").children].map(row => row.id)),
    ["f1", "f2", "f3", "g1", "g2"]);
  assert.equal(fixture.commands.length, 0);

  await page.evaluate(() => document.querySelector("#f1 [data-sidebar-row]").focus());
  await page.press("ArrowUp", 1);
  assert.ok(await page.evaluate(() => document.querySelector("#f1 [data-sidebar-row]").matches(":focus")));
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);
  await page.press("ArrowDown", 1);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f3", "f1", "g1", "g2"]);
  await page.press("ArrowUp", 1);
  await page.evaluate(() => document.querySelector("textarea").focus());
  await page.press("ArrowUp", 1);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);

  await startRowDrag(page, "f2");
  target = await rowDropPoint(page, "g2");
  await dragMouse(page, "mouseMoved", ...target); await dragMouse(page, "mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);
  await startRowDrag(page, "f2");
  target = await rowDropPoint(page, "f3");
  await dragMouse(page, "mouseMoved", ...target); await page.press("Escape"); await dragMouse(page, "mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);
  await startRowDrag(page, "f2");
  await dragMouse(page, "mouseMoved", 600, target[1]);
  assert.equal(await page.evaluate(() => !!document.querySelector(".ir-row-drop")), false);
  await dragMouse(page, "mouseMoved", ...target);
  await page.waitFor("指针返回恢复落点", () => !!document.querySelector(".ir-row-drop"));
  await page.press("Escape"); await dragMouse(page, "mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);

  await page.evaluate(() => window.addEventListener("pointerdown", event => { window.fixturePointerId = event.pointerId; }, { once: true, capture: true }));
  await startRowDrag(page, "f2");
  await dragMouse(page, "mouseMoved", ...target);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: fixturePointerId })));
  await dragMouse(page, "mouseReleased", ...target);
  assert.deepEqual(await page.evaluate(orderedRows), ["f2", "f1", "f3", "g1", "g2"]);

  await startRowDrag(page, "f2");
  await dragMouse(page, "mouseMoved", ...target);
  await page.evaluate(() => { document.querySelector("#f1").hidden = true; });
  await page.waitFor("分区变化取消落点", () => !document.querySelector(".ir-row-drop"));
  await dragMouse(page, "mouseReleased", ...target);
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
  const savedOrder = await page.evaluate(orderedRows);
  for (const location of ["/", "/#/"]) {
    await page.evaluate(async path => {
      history.pushState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, location);
    assert.deepEqual(await page.evaluate(orderedRows), savedOrder);
  }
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

function addPinMarkers() {
  const list = document.querySelector("#test-thread-list");
  const folder = list.querySelector('[data-testid="sidebar-row-folder"]').parentElement;
  const header = document.createElement("li"), divider = document.createElement("li"), project = document.createElement("li");
  header.dataset.testid = "sidebar-pinned-header";
  divider.dataset.testid = "sidebar-pinned-divider";
  const label = document.createElement("button");
  label.dataset.sidebarRow = folder.firstElementChild.dataset.sidebarParent;
  label.setAttribute("aria-expanded", "true");
  project.dataset.testid = "sidebar-project-folder";
  project.append(label);
  project.style.height = "32px";
  list.prepend(header);
  folder.before(divider, project);
}

test("dropping a sole pin only updates its own folder and holds the preview when the host replaces the card before acknowledgement", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await page.evaluate(addSidebarRows, [["pin", "card", "pinned"], ["near", "folder", "folder:home"],
    ["far", "folder", "folder:home"], ["away", "folder", "folder:other"]]);
  await page.evaluate(addPinMarkers);
  await page.evaluate(() => {
    document.querySelector("#test-thread-list button[aria-expanded]").textContent = "Atlas";
    const saved = { "folder:home": ["a:near", "a:hidden", "a:far"], "folder:other": ["a:away"] };
    localStorage.setItem("irisrail.folderOrder.v1", JSON.stringify(saved));
    dispatchEvent(new StorageEvent("storage", { key: "irisrail.folderOrder.v1" }));
  });
  await page.waitFor("唯一置顶行有拖动手柄", () => !!document.querySelector("#pin .ir-row-grip"));
  const saved = () => JSON.parse(localStorage.getItem("irisrail.folderOrder.v1"));
  const initial = await page.evaluate(saved);
  const noticeVisible = () => ui("notices", ".ir-notice").checkVisibility();
  // Give the divider a measurable gap, separate from the first folder heading.
  const gap = await page.evaluate(() => {
    const divider = document.querySelector('[data-testid="sidebar-pinned-divider"]');
    divider.style.height = "18px";
    const { left, top, width, height } = divider.getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  });
  await startRowDrag(page, "pin");
  await dragMouse(page, "mouseMoved", ...gap, 0);
  assert.equal(await page.evaluate(() => !!document.querySelector("[data-irisrail-unpin-label]")), false);
  await dragMouse(page, "mouseReleased", ...gap, 0);
  assert.deepEqual(fixture.commands, []);
  assert.equal(await page.evaluate(noticeVisible), false);
  await page.waitFor("分隔线松手后回位", () => !document.querySelector("#pin[data-irisrail-landing]"));

  await startRowDrag(page, "pin");
  const wrong = await rowDropPoint(page, "away");
  await dragMouse(page, "mouseMoved", ...wrong, 0);
  assert.equal(await page.evaluate(noticeVisible), false);
  assert.equal(await page.evaluate(() => !!document.querySelector(".ir-unpin-hint")), false);
  await page.press("Escape");
  await dragMouse(page, "mouseReleased", ...wrong, 0);
  assert.equal(await page.evaluate(noticeVisible), false);

  await startRowDrag(page, "pin");
  await dragMouse(page, "mouseMoved", ...wrong, 0);
  await page.evaluate(() => {
    window.addEventListener("pointerup", () => {
      const returning = document.getElementById("pin").getAnimations()
        .find(animation => animation.effect.getKeyframes().some(frame => "--ir-row-drag-y" in frame));
      if (returning) {
        returning.pause();
        returning.currentTime = returning.effect.getTiming().duration / 3;
      }
    }, { once: true, capture: true });
  });
  await dragMouse(page, "mouseReleased", ...wrong, 0);
  await page.waitFor("在错误文件夹松手后提示原文件夹", () => {
    const notice = ui("notices", ".ir-notice");
    return notice.checkVisibility() && notice.textContent.includes("文件夹不对，请拖回「Atlas」。");
  });
  assert.deepEqual(fixture.commands, []);
  assert.deepEqual(await page.evaluate(saved), initial);

  async function dropInMiddle(regrab = false) {
    const gripTop = () => document.querySelector("#pin .ir-row-grip").getBoundingClientRect().top;
    if (!regrab) await page.waitFor("回位后再次抓住同一张卡", () => !document.querySelector("#pin[data-irisrail-landing]"));
    const top = await page.evaluate(gripTop);
    const [x, y] = await startRowDrag(page, "pin");
    if (regrab) {
      assert.ok(Math.abs((await page.evaluate(gripTop)) - top) < 1, "pressing the returning grip should hold its visible position");
      await dragMouse(page, "mouseMoved", x + 8, y, 0);
      assert.ok(Math.abs((await page.evaluate(gripTop)) - top) < 1, "the lifted grip should stay under the pointer");
    }
    const spot = await rowDropPoint(page, "far", false);
    await dragMouse(page, "mouseMoved", ...spot, 0);
    const positions = await page.evaluate(() => ["near", "pin", "far"].map(id => document.getElementById(id).offsetTop));
    assert.ok(positions[0] < positions[1] && positions[1] < positions[2], JSON.stringify(positions));
    await dragMouse(page, "mouseReleased", ...spot, 0);
    return positions;
  }
  fixture.control.command = () => false;
  assert.ok(await page.evaluate(() => !!document.querySelector("#pin[data-irisrail-landing]")));
  await dropInMiddle(true);
  await page.waitFor("派发失败时复原", () => !document.querySelector("[data-irisrail-unpin-transfer], [data-irisrail-preview]") &&
    ui("notices", ".ir-notice").textContent.includes("fixture command rejected"));
  assert.deepEqual(await page.evaluate(saved), initial);

  const gate = Promise.withResolvers(), received = Promise.withResolvers();
  t.after(() => gate.resolve(true));
  fixture.control.command = command => { received.resolve(command); return gate.promise; };
  const preview = await dropInMiddle();
  assert.equal((await received.promise).type, "thread.unpin");
  assert.deepEqual(await page.evaluate(saved), initial);
  const landed = await page.evaluate(async () => {
    const source = document.getElementById("pin"), first = document.getElementById("near");
    const next = first.cloneNode(true);
    next.querySelector("[data-irisrail-host=row]")?.remove();
    next.id = source.id;
    next.dataset.threadItem = next.firstElementChild.dataset.sidebarRow = source.dataset.threadItem;
    // T3 mounts in native order while Iris's shell still reports the old pin.
    source.remove();
    first.before(next);
    await new Promise(queueMicrotask);
    return ["near", "pin", "far"].map(id => document.getElementById(id).offsetTop);
  });
  assert.deepEqual(landed.slice(0, 2), preview.slice(0, 2));
  assert.ok(landed[2] > landed[1]);
  gate.resolve(true);
  await page.waitFor("确认后保存指定位置", () => JSON.parse(localStorage.getItem("irisrail.folderOrder.v1"))["folder:home"].includes("a:pin"));
  const after = await page.evaluate(saved);
  assert.deepEqual(after["folder:home"].filter(key => key !== "a:hidden"), ["a:near", "a:pin", "a:far"]);
  assert.deepEqual(after["folder:home"].filter(key => key !== "a:pin"), initial["folder:home"]);
  assert.deepEqual(after["folder:other"], initial["folder:other"]);
}, { paired: true, threads: base => [{ ...base, id: "pin", pinnedAt: 1 }, ...["near", "far"].map(id => ({ ...base, id })),
  { ...base, id: "away", projectId: "other" }] }));

for (const alreadyLimited of [true, false]) test(
  `unpinning a thread reveals its selected slot when the folder reaches its limit ${alreadyLimited ? "before" : "on"} unpin`,
  { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(addSidebarRows, [["old", "card", "pinned"], ["first", "folder", "folder:garden"], ["second", "folder", "folder:garden"]]);
  await page.evaluate(addPinMarkers);
  await page.evaluate(alreadyLimited => {
    const list = document.getElementById("test-thread-list");
    list.querySelector("button[aria-expanded]").textContent = "Garden";
    const item = document.createElement("li");
    item.innerHTML = '<button data-sidebar-row="folder:garden:more" data-sidebar-parent="folder:garden">Show more</button>';
    const appendRow = id => {
      const row = document.getElementById("first").cloneNode(true);
      row.querySelector("[data-irisrail-host=row]")?.remove();
      row.removeAttribute("style");
      row.id = id;
      row.dataset.threadItem = row.firstElementChild.dataset.sidebarRow = `a:${id}`;
      list.append(row);
    };
    let expanded = false;
    item.firstElementChild.onclick = () => {
      expanded = true;
      if (alreadyLimited) appendRow("hidden");
      if (!document.getElementById("old")) appendRow("old");
      item.remove();
    };
    if (alreadyLimited) list.append(item);
    window.mountUnpinnedRow = () => {
      document.getElementById("old").remove();
      if (expanded) appendRow("old");
      else list.append(item);
    };
  }, alreadyLimited);
  await page.waitFor("旧置顶会话出现手柄", () => !!document.querySelector("#old .ir-row-grip"));
  const received = Promise.withResolvers();
  fixture.control.command = command => { received.resolve(command); return true; };
  await startRowDrag(page, "old");
  const point = await rowDropPoint(page, "second", false);
  await dragMouse(page, "mouseMoved", ...point, 0);
  await dragMouse(page, "mouseReleased", ...point, 0);
  assert.equal((await received.promise).type, "thread.unpin");
  await page.waitFor("原槽位已保存", () => JSON.parse(localStorage.getItem("irisrail.folderOrder.v1"))?.["folder:garden"]?.includes("a:old"));
  await page.evaluate(() => window.mountUnpinnedRow());
  await page.waitFor("新会话落入所选槽位", () => !!document.querySelector("#old [data-testid=sidebar-row-folder]") &&
    document.getElementById("old").offsetTop < document.getElementById("second").offsetTop);
  const expected = ["first", "old", "second", ...(alreadyLimited ? ["hidden"] : [])];
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#test-thread-list li[data-thread-item]")]
    .sort((a, b) => a.offsetTop - b.offsetTop).map(row => row.id)), expected);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.folderOrder.v1"))["folder:garden"]),
    expected.map(id => `a:${id}`));
}, { paired: true, threads: base => [{ ...base, id: "old", pinnedAt: 1 }, ...["first", "second", "hidden"].map(id => ({ ...base, id }))] }));

test("a lone folder row can preview its first pin, cancel, and recover from a rejected drop", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(addSidebarRows, [["solo", "folder", "folder:solo"]]);
  await page.evaluate(addPinMarkers);
  await page.waitFor("单行文件夹出现置顶手柄", () => document.querySelector("#solo .ir-row-grip"));
  assert.equal(await page.evaluate(() => document.querySelector("#solo [data-sidebar-row]").ariaKeyShortcuts), null);
  const initial = await page.evaluate(() => document.querySelector("#solo").offsetTop);
  async function liftToHeader() {
    const [x, y] = await startRowDrag(page, "solo");
    await dragMouse(page, "mouseMoved", x + 7, y, 0);
    const target = await page.evaluate(() => {
      const header = document.querySelector("[data-irisrail-pin-label]").getBoundingClientRect();
      return [header.left + 8, header.top + header.height / 2];
    });
    await dragMouse(page, "mouseMoved", ...target, 0);
    await page.waitFor("空置顶区中预览首张卡片", () => document.querySelector("#solo[data-irisrail-pin-transfer]") &&
      document.querySelector("#solo").offsetTop < document.querySelector('[data-testid="sidebar-pinned-divider"]').offsetTop);
    return target;
  }
  const cancel = await liftToHeader();
  await page.press("Escape");
  await dragMouse(page, "mouseReleased", ...cancel, 0);
  assert.deepEqual(fixture.commands, []);
  assert.equal(await page.evaluate(() => document.querySelector("#solo").offsetTop), initial);

  fixture.control.command = () => false;
  const drop = await liftToHeader();
  await dragMouse(page, "mouseReleased", ...drop, 0);
  await page.waitFor("拒绝置顶后恢复原位", () => ui("notices", ".ir-notice").textContent.includes("fixture command rejected") &&
    !document.querySelector("[data-irisrail-preview], [data-irisrail-pin-transfer], [data-irisrail-pin-label], [data-irisrail-pin-folder]"));
  assert.deepEqual(fixture.commands.map(({ type, threadId, orderKey }) => [type, threadId, orderKey]), [["thread.pin", "solo", "n"]]);
  assert.equal(await page.evaluate(() => document.querySelector("#solo").offsetTop), initial);
}, { paired: true, threads: base => [{ ...base, id: "solo" }] }));

for (const [drawer, folderHeight, cardHeight] of [["jobs", 40, 88], ["chats", 96, 48]]) {
  test(`pinning a folder with expanded ${drawer} preserves its rows and interpolates the native card height`, { timeout }, t => withChat(t, async (page, fixture) => {
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await page.evaluate(addSidebarRows, [["left", "card", "pinned"], ["right", "card", "pinned"], ["transfer", "folder", "folder:project"]]);
    await page.evaluate(addPinMarkers);
    await page.evaluate(relationQueries);
    await page.waitFor("两行都有关联入口", drawer => linksFor("transfer")?.querySelector(`[data-related="${drawer}"]`) &&
      linksFor("right")?.querySelector("[data-related=jobs]") && document.querySelector("#transfer .ir-row-grip"), drawer);
    await page.evaluate((drawer, height) => {
      document.querySelector("#transfer [data-sidebar-row]").style.height = `${height}px`;
      if (drawer === "chats") document.getElementById("test-thread-list").style.transform = "translateY(0px)";
      linksFor("transfer").querySelector(`[data-related="${drawer}"]`).click();
      linksFor("right").querySelector("[data-related=jobs]").click();
    }, drawer, folderHeight);
    const initialPath = await page.evaluate(() => location.href);
    const gate = Promise.withResolvers(), began = Promise.withResolvers();
    t.after(() => gate.resolve(true));
    fixture.control.command = command => { began.resolve(command); return gate.promise; };
    await startRowDrag(page, "transfer");
    const point = await rowDropPoint(page, "right", false);
    await dragMouse(page, "mouseMoved", ...point, 0);
    const slots = () => ["left", "transfer", "right"].map(id => document.getElementById(id).offsetTop);
    const preview = await page.evaluate(slots);
    assert.ok(preview[0] < preview[1] && preview[1] < preview[2]);
    await page.evaluate(async () => {
      await Promise.all(document.querySelector("#right").getAnimations().map(animation => animation.finished));
      document.querySelector("#transfer [data-sidebar-row]").focus();
    });
    await dragMouse(page, "mouseReleased", ...point, 0);
    const command = await began.promise;
    assert.deepEqual([command.type, command.threadId], ["thread.pin", "transfer"]);
    assert.ok(command.orderKey > "d" && command.orderKey < "m");
    assert.deepEqual(await page.evaluate(slots), preview);
    const lastHeight = drawer === "chats" ? folderHeight - 12.25 : folderHeight;
    await page.evaluate(async (height, translated) => {
      const head = document.querySelector("#transfer [data-sidebar-row]");
      if (translated) {
        await Promise.allSettled(head.parentElement.getAnimations().map(animation => animation.finished));
        // At this fractional origin, subtracting the painted edges loses precision.
        head.closest("ul").style.transform = `translateY(${219.3 - head.getBoundingClientRect().top}px)`;
      }
      head.style.height = `${height}px`;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, lastHeight, drawer === "chats");
    gate.resolve(true);
    Object.assign(fixture.data.threads.find(thread => thread.id === "transfer"), { pinnedAt: 1, pinOrderKey: command.orderKey });
    fixture.data.snapshotSequence++;
    await page.evaluate(triggerRevision);
    const samples = await page.evaluate(async cardHeight => {
      const old = document.querySelector("#transfer"), right = document.querySelector("#right");
      const leftTop = document.querySelector("#left").offsetTop, top = old.offsetTop, peerTop = right.getBoundingClientRect().top;
      const drawer = linksFor("transfer"), peerDrawer = linksFor("right");
      const ghost = old.cloneNode(true), card = right.cloneNode(true);
      ghost.inert = true; ghost.removeAttribute("id"); ghost.removeAttribute("data-thread-item"); ghost.style.position = "absolute";
      card.id = old.id; card.dataset.threadItem = old.dataset.threadItem;
      const head = card.querySelector("[data-sidebar-row]");
      head.dataset.sidebarRow = old.dataset.threadItem;
      head.style.height = `${cardHeight}px`;
      card.querySelector("[data-irisrail-host=relation-links]").remove();
      card.querySelector("[data-irisrail-host=row]")?.remove();
      old.replaceWith(ghost);
      const project = right.parentElement.querySelector('[data-testid="sidebar-project-folder"]');
      const folderGhost = project.cloneNode(true);
      folderGhost.inert = true;
      folderGhost.style.position = "absolute";
      project.replaceWith(folderGhost);
      right.before(card);
      right.animate([{ transform: "translateY(100px)" }, { transform: "translateY(0px)" }], { duration: 160 });
      await new Promise(queueMicrotask);
      const resize = head.getAnimations().find(animation => animation.effect.getKeyframes().some(frame => frame.height));
      resize.pause();
      const readings = [0, .25, .5, .75, 1].map(progress => {
        resize.currentTime = progress * resize.effect.getTiming().duration;
        const box = head.getBoundingClientRect();
        return { height: box.height, peerDelta: right.getBoundingClientRect().top - peerTop,
          slotDelta: card.offsetTop - top, leftDelta: document.querySelector("#left").offsetTop - leftTop,
          sameLists: linksFor("transfer") === drawer && linksFor("right") === peerDrawer,
          counts: [drawer, peerDrawer].map(root => root.querySelectorAll(".ir-rel-item").length),
          gap: drawer.host.getBoundingClientRect().top - box.bottom };
      });
      resize.finish();
      return readings;
    }, cardHeight);
    assert.ok(Math.abs(samples[0].height - lastHeight) < 1 / 64);
    assert.ok(Math.abs(samples.at(-1).height - cardHeight) < 1 / 64);
    for (const [index, frame] of samples.entries()) {
      assert.ok(frame.sameLists && Math.abs(frame.gap) < 1);
      assert.deepEqual(frame.counts, [2, 1]);
      assert.deepEqual([frame.slotDelta, frame.leftDelta], [0, 0]);
      assert.ok(Math.abs(frame.peerDelta - (frame.height - lastHeight)) < 1, JSON.stringify(frame));
      if (index) assert.ok((frame.height - samples[index - 1].height) * (cardHeight - lastHeight) > 0);
    }
    await page.waitFor("归位后标题接续焦点", () => !document.querySelector("[data-irisrail-preview]") &&
      document.querySelector("#transfer [data-sidebar-row]").matches(":focus"));
    const finalSlots = await page.evaluate(slots);
    assert.deepEqual(finalSlots, [preview[0], preview[1], preview[2] + cardHeight - folderHeight]);
    assert.equal(await page.evaluate(() => document.querySelector("[inert][data-irisrail-pin-transfer]").checkVisibility({ visibilityProperty: true })), false);
    assert.equal(await page.evaluate(() => document.querySelector("[inert][data-irisrail-pin-folder]").checkVisibility({ visibilityProperty: true })), false);
    assert.equal(await page.evaluate(() => location.href), initialPath);
    assert.equal(fixture.commands.length, 1);
  }, { paired: true, threads: base => [{ ...base, id: "left", pinnedAt: 1, pinOrderKey: "d" },
    { ...base, id: "right", pinnedAt: 1, pinOrderKey: "m" }, { ...base, id: "transfer" },
    formalChild(base, "peer-job", "right"), ...["one", "two"].map(id => formalChild(base, id, "transfer",
      drawer === "chats" ? { relationshipToParent: "side_chat" } : {}))] }));
}

test("Edge reverses mixed-height drags and holds the drop when the native keys already match", { timeout }, t => withChat(t, async (page, fixture) => {
  const ids = ["p1", "p2", "p3", "p4"];
  await page.evaluate(addSidebarRows, [...ids.map(id => [id, "card", "pinned"]), ["f1", "folder", "folder:other"]]);
  await page.evaluate(() => {
    [56, 28, 72, 36].forEach((height, index) => {
      document.querySelector(`#p${index + 1} [data-sidebar-row]`).style.height = `${height}px`;
    });
  });
  await page.waitFor("置顶手柄就绪", () => document.querySelector("#p1[data-irisrail-sortable] .ir-row-grip"));
  const initial = await page.evaluate(rowBoxes);
  assert.deepEqual(ids.map(id => initial[id][3]), [56, 28, 72, 36]);
  await startRowDrag(page, "p1");
  async function moveTo(id, after, order) {
    const point = await rowDropPoint(page, id, after);
    await dragMouse(page, "mouseMoved", ...point, 0);
    assert.deepEqual(await page.evaluate(orderedRows), [...order, "f1"]);
    return point;
  }
  await moveTo("p4", true, ["p2", "p3", "p4", "p1"]);
  await moveTo("p3", false, ["p2", "p1", "p3", "p4"]);
  const outside = await moveTo("f1", true, ids);
  assert.deepEqual(await page.evaluate(rowBoxes), initial);
  await page.press("Escape");
  await dragMouse(page, "mouseReleased", ...outside, 0);
  assert.deepEqual(await page.evaluate(rowBoxes), initial);

  await startRowDrag(page, "p1");
  await moveTo("p4", true, ["p2", "p3", "p4", "p1"]);
  const target = await moveTo("p3", false, ["p2", "p1", "p3", "p4"]);
  const boxes = await dropWithoutJump(page, target);
  const painted = await page.evaluate(async initial => {
    const nodes = ["p1", "p2"].map(id => document.getElementById(id));
    const nextFrame = () => new Promise(requestAnimationFrame);
    await nextFrame();
    nodes[1].after(nodes[0]);
    // T3's sidebar layout effect animates from its last recorded positions after applying a native reorder.
    for (const row of nodes) {
      const delta = initial[row.id][1] - row.getBoundingClientRect().top;
      row.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0px)" }], { duration: 150, easing: "ease-out" });
    }
    const frames = [];
    const start = await nextFrame();
    do {
      frames.push(nodes.map(row => row.querySelector("[data-sidebar-row]").getBoundingClientRect().top));
    } while ((await nextFrame()) - start < 200);
    return frames;
  }, initial);
  for (const frame of painted) assert.deepEqual(frame, [boxes.p1[1], boxes.p2[1]], `post-drop frames: ${JSON.stringify(painted)}`);
  await page.waitFor("宿主 DOM 追平后交回排序", () => !document.querySelector("#p1").style.order);
  assert.deepEqual(await page.evaluate(rowBoxes), boxes);
  assert.deepEqual(fixture.commands, []);
}, { paired: true, threads: base => ["d", "b", "n", "t"].map((pinOrderKey, index) => ({
  ...base, id: `p${index + 1}`, pinnedAt: 2, pinOrderKey
})) }));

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
  await page.waitFor("原生分区标题可用键盘排序", () => document.querySelector("#p1[data-irisrail-sortable] [data-sidebar-row]")?.ariaKeyShortcuts.includes("Alt+ArrowDown"));
  assert.ok(await page.evaluate(() => ["p1", "a3"].every(id =>
    !document.getElementById(id).hasAttribute("data-irisrail-hide-machine") && document.getElementById(id).querySelector(".ir-row-grip").offsetWidth === 16)));
  await sidebarSettings(page);
  await page.click(switchFor("会话状态底色"), "modal");
  await closeSettings(page);
  await page.hover("#p1 [data-sidebar-row]");
  assert.ok(await page.evaluate(() => {
    const row = document.getElementById("p1"), head = row.querySelector("[data-sidebar-row]");
    const bar = parseFloat(getComputedStyle(head, "::before").height), hit = row.querySelector(".ir-row-grip").offsetHeight;
    return !row.hasAttribute("data-irisrail-tint") && Math.abs(bar - (head.clientHeight - 12)) < .1 &&
      Math.abs(hit - (head.clientHeight - 6)) <= 1;
  }));
  const gate = Promise.withResolvers(), began = Promise.withResolvers();
  t.after(() => gate.resolve(true));
  fixture.control.command = () => { began.resolve(); return gate.promise; };
  await startRowDrag(page, "p1");
  const point = await rowDropPoint(page, "p3");
  await dragMouse(page, "mouseMoved", ...point, 0);
  await page.waitFor("置顶分区落点", () => document.querySelector(".ir-row-drop") && document.querySelector("#p1").dataset.irisrailDragging);
  const pinnedBoxes = await dropWithoutJump(page, point);
  await Promise.race([began.promise, delay(2000).then(() => assert.fail("no pinned reorder: " + JSON.stringify(fixture.commands)))]);
  assert.equal(fixture.commands.length, 1);
  const [pin] = fixture.commands;
  assert.equal(pin.type, "thread.pin.reorder"); assert.equal(pin.threadId, "p1");
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p3", "p1", "a1", "a2", "a3", "a4"]);
  gate.resolve(true);
  await page.evaluate(triggerRevision);
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p3", "p1", "a1", "a2", "a3", "a4"]);
  fixture.data.threads.find(thread => thread.id === "p1").pinOrderKey = pin.orderKey;
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("快照先确认时，宿主重排行之前保持位置", () => document.querySelector("#p1[data-irisrail-sortable]") &&
    document.querySelector("#p1").style.order && document.querySelector("#p3").getBoundingClientRect().bottom <= document.querySelector("#p1").getBoundingClientRect().top);
  assert.deepEqual(await page.evaluate(rowBoxes), pinnedBoxes);
  await page.evaluate(() => document.querySelector("#p3").after(document.querySelector("#p1")));
  await page.evaluate(triggerRevision);
  await page.waitFor("快照确认后清除乐观排序", () => !document.querySelector("#p1").style.order);
  assert.deepEqual(await page.evaluate(rowBoxes), pinnedBoxes);
  const firstWrite = Promise.withResolvers(), allowFirst = Promise.withResolvers();
  t.after(() => allowFirst.resolve(true));
  fixture.control.command = async body => {
    if (body.threadId !== "a3") return false;
    firstWrite.resolve(body);
    return allowFirst.promise;
  };
  await startRowDrag(page, "a3");
  const active = await rowDropPoint(page, "a1", false);
  await dragMouse(page, "mouseMoved", ...active);
  await page.waitFor("活动分区落点", () => document.querySelector(".ir-row-drop") && document.querySelector("#a3").dataset.irisrailDragging);
  const activeBoxes = await dropWithoutJump(page, active);
  const accepted = await Promise.race([firstWrite.promise, delay(2000).then(() => assert.fail("no active reorder: " + JSON.stringify(fixture.commands)))]);
  assert.equal(fixture.commands.length, 2);
  fixture.data.threads.find(thread => thread.id === "a3").activeOrderKey = accepted.orderKey;
  await page.evaluate(() => document.querySelector("#a1").before(document.querySelector("#a3")));
  await page.waitFor("宿主 DOM 先追平时交回布局", () => !document.querySelector("#a3").style.order);
  assert.deepEqual(await page.evaluate(rowBoxes), activeBoxes);
  allowFirst.resolve(true);
  await page.waitFor("部分失败按快照恢复", () => ui("notices", ".ir-notice").textContent.includes("fixture command rejected") &&
    !document.querySelector("#a3").style.order);
  assert.equal(fixture.commands.length, 3);
  assert.deepEqual(await page.evaluate(rowBoxes), activeBoxes);
  assert.deepEqual(fixture.commands.map(({ type, threadId }) => [type, threadId]), [["thread.pin.reorder", "p1"],
    ["thread.active.reorder", "a3"], ["thread.active.reorder", "a1"]]);
  assert.deepEqual(await page.evaluate(orderedRows), ["p2", "p3", "p1", "a3", "a1", "a2", "a4"]);
  const moved = Promise.withResolvers();
  fixture.control.command = body => { moved.resolve(body); return true; };
  await page.evaluate(() => document.querySelector("#p1 [data-sidebar-row]").focus());
  await page.press("ArrowUp", 1);
  const keyboard = await Promise.race([moved.promise, delay(2000).then(() => assert.fail("keyboard reorder did not dispatch"))]);
  assert.deepEqual([keyboard.type, keyboard.threadId], ["thread.pin.reorder", "p1"]);
  fixture.data.threads.find(thread => thread.id === "p1").pinOrderKey = keyboard.orderKey;
  fixture.data.snapshotSequence++;
  await page.evaluate(() => document.querySelector("#p3").before(document.querySelector("#p1")));
  await page.evaluate(triggerRevision);
  await page.waitFor("原生排序确认后恢复标题焦点", () => document.querySelector("#p1 [data-sidebar-row]").matches(":focus"));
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
    return [row.dataset.irisrailState, style.backgroundColor, style.width, Boolean(row.querySelector("[data-irisrail-host=row]").shadowRoot.querySelector(".ir-elapsed"))];
  })), [
    ["waiting-approval", await referenceStripe(page, "#f59e0b", .745), "3px", false],
    ["waiting-input", "rgb(168, 85, 247)", "3px", false],
    ["waiting-input", "rgb(168, 85, 247)", "3px", false]
  ]);
  await page.evaluate(() => { document.querySelector("#test-thread-list").style.width = "132px"; });
  await clickRowAction(page, moreAction, "plan");
  assert.deepEqual(await page.evaluate(visibleRowActions, "plan"), ["more"]);
  assert.ok(await page.evaluate(() => {
    const menu = document.querySelector("#plan [data-irisrail-host=row]").shadowRoot.querySelector('[role="menu"]');
    return menu.querySelector('[data-command="archive"]').checkVisibility() &&
      menu.querySelector('[data-command="unread"]').matches(':disabled, [aria-disabled="true"]');
  }));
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
  const applied = new Set();
  fixture.control.command = async command => {
    if (command.type !== "thread.mark-unread") return false;
    attempts++;
    if (!applied.has(command.commandId)) {
      applied.add(command.commandId);
      const routePath = await page.evaluate(() => location.pathname);
      // An open ThreadRouteView immediately revisits the thread.
      thread.lastVisitedAt = routePath === "/a/thread%3A1" ? "2026-11-03T00:00:00.000Z" : "2026-11-01T00:01:59.999Z";
      fixture.data.snapshotSequence++;
    }
    if (attempts === 1) {
      await page.evaluate(() => {
        fixtureOffline = true;
        document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
      });
      return 401;
    }
    return true;
  };
  await page.hover("#live [data-sidebar-row]"); await clickRowAction(page, unread);
  await page.waitFor("点击后等待授权续期", () => ui("notices", ".ir-notice").innerText.includes("正在恢复本机连接"));
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await delay(2200);
  assert.equal(attempts, 1);
  await page.evaluate(() => {
    fixtureOffline = false;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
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
  assert.equal(applied.size, 1);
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
  ]), [null, await referenceStripe(page, "#f59e0b", .745), "rgb(168, 85, 247)"]);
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
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[aria-label="会话栏"]', "modal");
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
  await page.waitFor("鉴权刷新触发 Iris 通知", () => fixtureNotices.length === 2);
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
  assert.match(remaining[4], /^重置于 \d+月\d+日 \d{2}:\d{2} · 预计本周期用不完，重置时约余 73%$/);
  await page.click(gear, "hud"); await page.click('[aria-label="套餐配额"]', "modal");
  await page.click('[aria-label="已用百分比"]', "modal"); await page.press("Escape");
  await page.click(hud, "hud");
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
  await page.click(hud, "hud"); await page.click(gear, "hud"); await page.click('[aria-label="会话栏"]', "modal");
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

test("Edge keeps native card heights and device labels for pinned and ordinary rows without a shell snapshot", { timeout }, t => withChat(t, async page => {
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
  await page.waitFor("新卡片已挂载行操作", () => document.querySelector('#cached-pinned [data-irisrail-host="row"]'));
  assert.ok(await page.evaluate(() => ["cached-pinned", "pinned-icon", "ordinary-pending", "pinned-extra"].every(id => {
    const row = document.getElementById(id), card = row.querySelector("[data-sidebar-row] > div");
    return getComputedStyle(card).height === "60px" && card.lastElementChild.querySelector(".truncate").checkVisibility() &&
      !row.hasAttribute("data-irisrail-compact-card");
  })));
}, { preferences: { hideLocalMachine: true }, hostMode: "sync" }));

function relationQueries() {
  window.linksFor = (id = "live") => document.querySelector(`#${id} > [data-irisrail-host="relation-links"]`)?.shadowRoot;
}

function formalChild(base, id, parentThreadId, extra = {}) {
  return { ...base, id, title: id, parentThreadId, rootThreadId: parentThreadId, creationSource: "mcp",
    relationshipToParent: "subagent", ...extra };
}

async function checkSummaryBaselines(page, expectedCounts = [4, 4]) {
  const baselines = await page.evaluate(() => {
    const headers = [ui("relation-links", '[data-related="jobs"]'), ui("task-preview", ".ir-preview-toggle")];
    return headers.map(header => [...header.children].map(label => {
      const text = label.firstChild, span = document.createElement("span"), marker = document.createElement("i");
      marker.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      text.replaceWith(span);
      span.append(text, marker);
      const baseline = marker.getBoundingClientRect().top;
      span.replaceWith(text);
      return baseline;
    }));
  });
  for (const [index, positions] of baselines.entries()) {
    assert.equal(positions.length, expectedCounts[index]);
    assert.ok(Math.max(...positions) - Math.min(...positions) <= .5, `Text baselines: ${positions.join(", ")}`);
  }
}

async function enableTaskPreview(page) {
  await page.click(hud, "hud"); await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="输入框"]', "modal");
  const toggle = switchFor("在输入框上方显示子任务");
  assert.equal(await page.evaluate(selector => ui("modal", selector).ariaChecked, toggle), "false");
  await page.click(toggle, "modal"); await closeSettings(page);
}

test("sidebar and composer show the child environment's provider and refine it from the selected run", { timeout }, t => withChat(t, async (page, fixture) => {
  await enableTaskPreview(page);
  const base = fixture.data.threads[0];
  fixture.config.providers.push({ instanceId: "shared", driver: "codex", displayName: "Local Codex" },
    { instanceId: "custom", driver: "custom", displayName: "Local Gateway" });
  const linked = { ...base, id: "linked", status: "running", activeRunId: "linked-run", providerInstanceId: "shared",
    creationSource: "mcp", delegatedFrom: { environmentId: "a", threadId: base.id } };
  fixture.control.view = ref => ref.environmentId === "b" && !ref.detailOnly ? {
    shell: { sequence: 9, threads: [linked], projects: [] },
    config: { providers: [{ instanceId: "shared", driver: "claude-code", displayName: "Remote Claude" },
      { instanceId: "pro", driver: "antigravity", displayName: "Atlas Preview" },
      { instanceId: "ultra", driver: "antigravity", displayName: "Antigravity Ultra" }] }
  } : undefined;
  fixture.control.history = { environmentId: "b", projection: { thread: { id: "linked" }, runs: [
    { id: "old", threadId: "linked", providerInstanceId: "ultra" },
    { id: "linked-run", threadId: "linked", providerInstanceId: "pro", status: "running" }
  ] } };
  await page.evaluate(() => { document.querySelector("#remote").dataset.threadItem = "b:mirror"; });
  fixture.data.snapshotSequence++; await page.evaluate(triggerRevision);
  await page.waitFor("输入框预览区分两个环境的同名实例", () =>
    ui("task-preview", '[data-focus="b:linked"] [data-brand=claude]')?.title === "Remote Claude" &&
    ui("task-preview", '[data-focus="a:local"] [data-brand=codex]')?.title === "Local Codex");
  await page.click('[data-related="jobs"]', "relation-links");
  assert.deepEqual(await page.evaluate(() => {
    const custom = ui("relation-links", '[data-focus="a:custom"] .ir-rel-mark');
    return [custom.title, custom.querySelector(".ir-provider-initials").textContent,
      getComputedStyle(ui("relation-links", '[data-brand=codex]'), "::before").maskImage.includes("data:image/svg+xml")];
  }), ["Local Gateway", "LG", true]);
  assert.ok(await page.evaluate(() => {
    const row = ui("relation-links", '[data-focus="a:local"]'), mark = row.querySelector(".ir-rel-mark");
    return parseFloat(getComputedStyle(mark, "::before").height) <= parseFloat(getComputedStyle(row).fontSize) &&
      mark.querySelector(".ir-provider-initials").offsetHeight < mark.offsetHeight && row.offsetHeight >= 26;
  }));
  assert.equal(fixture.historyReads.length, 0);
  await page.click('[data-focus="b:linked"]', "relation-links");
  await page.waitFor("打开正确环境并按当前回合修正执行实例", () => location.pathname === "/b/linked" &&
    ui("relation-links", '[data-focus="b:linked"] [data-brand=antigravity]')?.title === "Atlas Preview" &&
    ui("relation-links", '[data-focus="b:linked"] .ir-provider-initials').textContent === "AP" &&
    getComputedStyle(ui("relation-links", '[data-brand=antigravity]'), "::before").backgroundImage.includes("data:image/png"));
  assert.deepEqual(fixture.historyReads, [{ environmentId: "b", threadId: "linked" }]);
  assert.equal(await page.evaluate(() => ui("relation-links", '[data-focus="a:local"] .ir-rel-mark').title), "Local Codex");
}, { paired: true, threads: base => [
  formalChild(base, "local", base.id, { modelSelection: { instanceId: "shared" }, providerInstanceId: "shared", status: "running" }),
  formalChild(base, "custom", base.id, { providerInstanceId: "custom", modelSelection: { instanceId: "shared" } })
] }));

test("the parent composer previews two delegated tasks, shows hidden requests and keeps a manual collapse for the run", { timeout }, t => withChat(t, async (page, fixture) => {
  await enableTaskPreview(page);
  const primary = () => [...document.querySelector('[data-irisrail-host="task-preview"]').shadowRoot.querySelectorAll(".ir-rel-item")]
    .map(node => node.dataset.focus);
  const refresh = async () => { fixture.data.snapshotSequence++; await page.evaluate(triggerRevision); };
  await page.waitFor("主聊天输入框上方出现预览", () => document.querySelector('[data-irisrail-host="task-preview"]')?.nextElementSibling?.dataset.slot === "composer-shell");
  assert.deepEqual(await page.evaluate(primary), ["a:review", "a:run"]);
  assert.deepEqual(await page.evaluate(() => [ui("task-preview", '[data-focus="preview"]').textContent,
    ui("task-preview", '[data-focus="remaining"]').textContent, document.querySelectorAll("[data-side-chat-pane] [data-irisrail-host=task-preview]").length]),
  ["子任务 5 待审批 1 运行中 2 失败 1", "其余 3 项 运行中 1 失败 1", 0]);
  await page.click('[data-focus="remaining"]', "task-preview");
  assert.deepEqual(await page.evaluate(primary), ["a:review", "a:run", "a:older", "a:failure", "a:read"]);
  await page.click('[data-focus="a:failure"]', "task-preview");
  await page.waitFor("从预览直接打开原生右栏", () => document.querySelector("[data-side-chat-pane]").dataset.sideChatPane === "failure" &&
    ui("task-preview", '[data-focus="a:failure"]')?.getAttribute("aria-current") === "true" &&
    !ui("relation-links", ".ir-rel-list") && location.pathname === "/a/thread%3A1");
  await page.click('[data-focus="preview"]', "task-preview");
  for (const id of ["older", "run"]) fixture.data.threads.find(thread => thread.id === id).pendingRuntimeRequest = { kind: "user_input", id: `ask-${id}` };
  await refresh();
  await page.waitFor("手动收起后只保留审批提示", () => ui("task-preview", '[data-focus="preview"]').ariaExpanded === "false" &&
    ui("task-preview", '[data-focus="preview"]').textContent === "子任务 5 待审批 1" && !ui("task-preview", ".ir-rel-item"));
  fixture.data.threads[0].activeRunId = "next-parent-run";
  await refresh();
  await page.waitFor("新一轮重新预览，余项不把答复算作审批", () => ui("task-preview", '[data-focus="preview"]').ariaExpanded === "true" &&
    ui("task-preview", '[data-focus="remaining"]').textContent === "其余 3 项");
  assert.equal((await page.evaluate(primary)).length, 2);
  await page.click('[data-related="chats"]', "relation-links");
  assert.equal(await page.evaluate(() => document.querySelector('[data-irisrail-host=relation-links]').shadowRoot.querySelectorAll('[data-group=chats]').length), 2);
  assert.equal(fixture.commands.length, 0);
}, { paired: true, rightPanel: true, initialRowState: "waiting-approval", threads: base => [
  formalChild(base, "review", base.id, { status: "running", pendingRuntimeRequest: { kind: "command" } }),
  formalChild(base, "run", base.id, { status: "running", createdAt: 3 }), formalChild(base, "older", base.id, { status: "running", createdAt: 2 }),
  formalChild(base, "failure", base.id, { status: "failed", latestRunId: "bad" }),
  formalChild(base, "read", base.id, { lastVisitedAt: "2026-11-02T00:00:00Z" }),
  { ...base, id: "fork", relationshipToParent: "fork", parentThreadId: base.id },
  { ...base, id: "side", relationshipToParent: "side_chat", parentThreadId: base.id }
] }));

test("sidebar summaries survive navigation and only opening the target marks its result read", { timeout }, t => withChat(t, async (page, fixture) => {
  await enableTaskPreview(page);
  await page.evaluate(relationQueries);
  await page.evaluate(() => { document.querySelector("#root").style.gridTemplateColumns = "320px minmax(0, 1fr)"; });
  await page.evaluate(addSidebarRows, [["other-parent", "folder", "folder:test"]]);
  await page.waitFor("父行同时展示审批、运行、失败，提问不计入审批", () => linksFor()?.querySelector('[data-related="jobs"]')?.textContent === "子任务 6 待审批 1 运行中 1 失败 1" &&
    linksFor("other-parent")?.querySelector('[data-related="jobs"]')?.textContent === "子任务 6 待审批 1");
  await checkSummaryBaselines(page);
  await page.evaluate(() => linksFor().querySelector('[data-related="jobs"]').focus());
  await page.press("Enter");
  const failed = '[data-focus="a:failure"]';
  const order = () => [...linksFor().querySelectorAll(".ir-rel-item")].map(node => node.dataset.focus);
  assert.deepEqual(await page.evaluate(order), ["a:review", "a:running", "a:done", "a:failure", "a:read-done", "a:read-failure"]);
  assert.deepEqual(await page.evaluate(() => [...linksFor().querySelectorAll(".ir-rel-status")].map(node =>
    [node.firstElementChild.textContent, node.firstElementChild.dataset.status, node.querySelector(".ir-rel-sr")?.textContent ?? null])), [
    ["待审批", "waiting-approval", null], ["运行中", "running", null], ["完成", "completed", "未读"], ["失败", "failed", "未读"],
    ["完成", "completed", "已读"], ["失败", "failed", "已读"]
  ]);
  assert.ok(await page.evaluate(() => {
    const root = linksFor(), badge = root.querySelector(".ir-rel-badge"), count = root.querySelector(".ir-rel-count");
    const tones = [...root.querySelectorAll(".ir-rel-outcome")].map(node => getComputedStyle(node).color);
    return badge.getBoundingClientRect().left - count.getBoundingClientRect().right >= 8 &&
      new Set(tones.slice(0, 4)).size === 4 && tones[3] !== tones[5];
  }));
  assert.ok(await page.evaluate(() => !linksFor().querySelector("details") && !document.querySelector('[data-irisrail-host=relations]')));
  await page.evaluate(() => {
    window.restoreGetState = fixturePanel.getState;
    fixturePanel.getState = () => ({ ...restoreGetState.call(fixturePanel), openThread() { throw new Error("fixture panel unavailable"); } });
  });
  await page.click(failed, "relation-links");
  await page.waitFor("宿主拒绝打开时显示提示", () => ui("notices", ".ir-notice")?.textContent.includes("T3 未能打开子任务"));
  assert.equal(await page.evaluate(selector => linksFor().querySelector(selector).dataset.group, failed), "failure");
  assert.equal(fixture.historyReads.length, 0);
  await page.evaluate(() => { fixturePanel.getState = restoreGetState; });
  await page.click(failed, "relation-links");
  await page.waitFor("右栏打开后已读失败按时间下沉", () => fixturePanel.calls.at(-1)?.threadId === "failure" &&
    linksFor().querySelector('[data-focus="a:failure"]').dataset.group === "history" && !linksFor().querySelector(".ir-rel-detail"));
  assert.deepEqual(await page.evaluate(order), ["a:review", "a:running", "a:done", "a:read-done", "a:failure", "a:read-failure"]);
  assert.equal(await page.evaluate(() => linksFor().querySelector('[data-related="jobs"]').textContent), "子任务 6 待审批 1 运行中 1");
  await page.evaluate(() => linksFor("other-parent").querySelector('[data-related="jobs"]').click());
  assert.deepEqual(await page.evaluate(() => [...linksFor("other-parent").querySelectorAll(".ir-rel-outcome")].map(node =>
    [node.textContent, node.dataset.status])), [
    ["待审批", "waiting-approval"], ["待我答复", "waiting-input"], ["需刷新鉴权", "waiting-approval"],
    ["受阻", "blocked"], ["等待子任务", "thread-wait"], ["未运行", "idle"]
  ]);
  const before = await page.evaluate(() => document.querySelector("#other-parent").getBoundingClientRect().y);
  await page.evaluate(() => __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "other-parent" } }));
  await page.waitFor("切换后保留两个父会话的展开状态", () => ui("task-preview", '[data-focus="a:other-job"]') &&
    linksFor().querySelector(".ir-rel-list") && linksFor("other-parent").querySelector(".ir-rel-list"));
  assert.equal(await page.evaluate(() => document.querySelector("#other-parent").getBoundingClientRect().y), before);
  assert.equal(await page.evaluate(() => ui("relation-links", '[data-focus="a:done"]').dataset.group), "results");
  const child = fixture.data.threads.find(thread => thread.id === "failure");
  child.latestRunId = "r2"; fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("新失败回合再次未读", selector => linksFor().querySelector(selector)?.dataset.group === "failure", failed);
  await page.waitFor("新父会话的用量按钮可见", selector => location.pathname === "/a/other-parent" &&
    ui("hud", selector)?.checkVisibility(), hud);
  await page.click(hud, "hud"); await page.click(gear, "hud");
  await selectLanguage(page, "modal", "en");
  await page.waitFor("英文显示三种计数且明细保留已读状态", () => linksFor().querySelector('[data-related="jobs"]').textContent ===
    "Subtasks 6 1 to approve 1 running 1 failed" && linksFor().querySelector('[data-focus="a:read-done"] .ir-rel-outcome').textContent === "Completed" &&
    linksFor().querySelector('[data-focus="a:read-done"] small').title === "Read");
  // Let the dialog restore focus to the HUD before focusing a subtask.
  await page.evaluate(() => {
    ui("modal", "dialog").addEventListener("close", () => { window.settingsClosed = true; }, { once: true });
  });
  await page.press("Escape");
  await page.waitFor("设置弹窗完成关闭", () => window.settingsClosed);
  await checkSummaryBaselines(page, [4, 2]);
  assert.ok(await page.evaluate(() => {
    const toggle = linksFor().querySelector('[data-related="jobs"]');
    toggle.style.width = "130px";
    const bounds = toggle.getBoundingClientRect(), badges = [...toggle.querySelectorAll("small")].map(node => node.getBoundingClientRect());
    const fits = badges.every(box => box.left >= bounds.left && box.right <= bounds.right + 1) && badges.at(-1).top > badges[0].top;
    toggle.style.removeProperty("width");
    return fits;
  }));
  await page.evaluate(selector => linksFor().querySelector(selector).focus(), failed);
  await page.press("Escape");
  assert.ok(await page.evaluate(() => linksFor().activeElement?.dataset.related === "jobs"));
}, { paired: true, rightPanel: true, initialRowState: "waiting-approval", threads: base => [
  formalChild(base, "review", base.id, { status: "running", pendingRuntimeRequest: { kind: "command" } }),
  formalChild(base, "failure", base.id, { status: "failed", latestRunId: "r1" }),
  formalChild(base, "running", base.id, { status: "running" }), formalChild(base, "done", base.id, { latestRunId: "success" }),
  formalChild(base, "read-failure", base.id, { status: "failed", lastVisitedAt: 450, latestRunCompletedAt: 400, createdAt: 1 }),
  formalChild(base, "read-done", base.id, { lastVisitedAt: 450, latestRunCompletedAt: 390, createdAt: 300 }),
  { ...base, id: "other-parent" }, formalChild(base, "other-job", "other-parent", { pendingRuntimeRequest: { kind: "user_input", createdAt: 300 } }),
  formalChild(base, "other-auth", "other-parent", { pendingRuntimeRequest: { kind: "auth_refresh", createdAt: 100 } }),
  formalChild(base, "other-blocked", "other-parent", { status: "waiting" }),
  formalChild(base, "other-waiting", "other-parent", { status: "running", blockedOnThreadWait: true }),
  formalChild(base, "other-idle", "other-parent", { status: "idle", latestRunId: null, latestRunCompletedAt: null }),
  formalChild(base, "other-review", "other-parent", { pendingRuntimeRequest: { kind: "command" } })
] }));

test("subtasks order by the event for their state, with read history stable across later visits", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.click('[data-related="jobs"]', "relation-links");
  const order = () => [...ui("relation-links", ".ir-rel-list").querySelectorAll(".ir-rel-item")].map(node => node.dataset.focus.slice(2));
  const expected = ["review-new", "review-old", "run-new", "run-old", "reply", "done-new", "done-old", "fail-new", "fail-old",
    "blocked", "read-new", "read-tie-a", "read-tie-b", "read-earlier-request", "read-no-end", "read-fail-new", "read-fail-old"];
  await page.click('[data-focus="a:read-no-end"]', "relation-links");
  await page.waitFor("缺少结束时间的旧任务读过后归入历史", () => fixturePanel.calls.at(-1)?.threadId === "read-no-end" &&
    ui("relation-links", '[data-focus="a:read-no-end"]')?.dataset.group === "history");
  assert.deepEqual(await page.evaluate(order), expected);
  Object.assign(fixture.data.threads.find(item => item.id === "read-no-end"), { updatedAt: 1500, lastVisitedAt: 1500 });
  fixture.data.threads.push(...fixture.data.threads.splice(1).reverse());
  fixture.data.threads.find(item => item.id === "reply").title = "Updated fixture request";
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("收到重排后的同一份数据", () => ui("relation-links", '[data-focus="a:reply"] .ir-rel-title')?.textContent === "Updated fixture request");
  assert.deepEqual(await page.evaluate(order), expected);
  await page.click('[data-focus="a:done-old"]', "relation-links");
  await page.waitFor("刚读过的旧结果排在更新的已读结果之后", () => ui("relation-links", '[data-focus="a:done-old"]')?.dataset.group === "history");
  const afterRead = expected.filter(id => id !== "done-old");
  afterRead.splice(afterRead.indexOf("read-new") + 1, 0, "done-old");
  assert.deepEqual(await page.evaluate(order), afterRead);
}, { paired: true, rightPanel: true, initialRowState: "waiting-approval", threads: base => {
  const child = (id, fields) => formalChild(base, id, base.id, { createdAt: 1, latestRunId: id, latestRunStartedAt: null,
    latestRunCompletedAt: null, ...fields });
  const done = (id, end, fields) => child(id, { latestRunCompletedAt: end, ...fields });
  const read = (id, end, fields) => done(id, end, { lastVisitedAt: 900, ...fields });
  return [
    child("review-old", { status: "running", pendingRuntimeRequest: { kind: "permission", createdAt: 60 }, updatedAt: 999 }),
    child("review-new", { status: "running", pendingRuntimeRequest: { kind: "command", createdAt: 80 } }),
    child("run-old", { status: "running", latestRunStartedAt: 70, updatedAt: 999 }),
    child("run-new", { status: "running", activityRunStartedAt: 90, latestRunStartedAt: 10 }),
    child("reply", { pendingRuntimeRequest: { kind: "user_input", createdAt: 95 } }),
    done("done-old", 55, { latestRunRequestedAt: 50 }), done("done-new", 100, { latestRunRequestedAt: 1 }),
    done("fail-old", 65, { status: "failed", latestRunRequestedAt: 60 }), done("fail-new", 110, { status: "failed" }),
    child("blocked", { status: "waiting" }), read("read-new", 82), read("read-earlier-request", 50, { latestRunRequestedAt: 4 }),
    read("read-tie-b", 50, { latestRunRequestedAt: 44 }), read("read-tie-a", 50, { latestRunRequestedAt: 44 }),
    read("read-no-end", null, { latestRunRequestedAt: 25, updatedAt: 1400 }),
    read("read-fail-old", 36, { status: "failed", lastVisitedAt: 1100 }), read("read-fail-new", 78, { status: "failed" })
  ];
} }));

test("the native context menu only adds a source action for a known fork point", { timeout }, t => withChat(t, async page => {
  await page.evaluate(addSidebarRows, [["fork", "slim", ""], ["child", "slim", ""]]);
  await installHostMenu(page, true);
  for (const [id, visible] of [["fork", true], ["child", false]]) {
    await page.contextmenu(`#${id} [data-sidebar-row]`);
    assert.equal(await page.evaluate(() => lastMenu.items.some(item => item.id === "irisrail-origin")), visible);
    await page.evaluate(() => chooseItem(null));
  }
  await clickRowAction(page, moreAction, "child");
  assert.ok(await page.evaluate(() => lastMenu.items.some(item => item.id === "irisrail-origin")));
  await page.evaluate(() => chooseItem(null));
}, { paired: true, preferences: { menuActions: ["origin"] }, threads: base => [
  { ...base, id: "child", parentThreadId: base.id, relationshipToParent: "subagent" },
  { ...base, id: "fork", parentThreadId: base.id, relationshipToParent: "fork", forkedFrom: { type: "run", threadId: base.id, runId: "source-run" } }
] }));

test("Edge distinguishes branch origins from side chats and jumps to the confirmed source message", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(relationQueries);
  await page.evaluate(addSidebarRows, [["fork", "slim", ""]]);
  await page.evaluate(() => document.querySelector("#fork [data-sidebar-row]").addEventListener("click", () =>
    __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "fork" } })));
  await page.waitFor("分支与侧聊归入关联聊天", () => ui("relation-links", '[data-related="chats"]')?.textContent === "关联聊天 2");
  await clickRowAction(page, moreAction, "fork");
  await clickRowControl(page, '[role="menu"] [data-command="origin"]', "fork");
  assert.deepEqual(await page.evaluate(() => [linksFor("fork").querySelector('[data-focus="source"]').textContent,
    linksFor("fork").querySelector(".ir-rel-source code").textContent, !!linksFor("fork").querySelector('[data-focus="run"]')]), ["会话 thread:1", "source-run", false]);
  await page.press("Escape");
  fixture.control.history = { environmentId: "a", projection: { thread: { id: "thread:1" },
    runs: [{ id: "source-run", ordinal: 4, userMessageId: "main-message" }],
    messages: [{ id: "main-message", role: "user", runId: "source-run", text: "Start the fixture branch here." }] } };
  await clickRowAction(page, moreAction, "fork");
  await clickRowControl(page, '[role="menu"] [data-command="origin"]', "fork");
  await page.waitFor("来源回合对应用户消息才提供定位", () => linksFor("fork").querySelector('[data-focus="run"]')?.checkVisibility() &&
    linksFor("fork").querySelector(".ir-rel-source").textContent.includes("Start the fixture branch here."));
  await page.evaluate(() => linksFor("fork").querySelector('[data-focus="run"]').click());
  await page.waitFor("定位来源时间线上的准确消息", () => document.querySelector('#timeline-sentinel [data-message-id="main-message"]')?.dataset.irisrailCheckpoint === "true");
  await page.click('[data-related="chats"]', "relation-links");
  await page.click('[data-focus="a:fork"]', "relation-links");
  await page.waitFor("关联分支直接在右栏打开", () => fixturePanel.calls.at(-1)?.threadId === "fork" &&
    location.pathname === "/a/thread%3A1" && !linksFor().querySelector(".ir-rel-detail"));
  await chooseRelationAction(page, "fork", "main");
  await page.waitFor("在主视图打开同一个分支", () => location.pathname === "/a/fork");
  await clickRowAction(page, moreAction, "fork");
  await clickRowControl(page, '[role="menu"] [data-command="origin"]', "fork");
  await page.evaluate(() => linksFor("fork").querySelector('[data-focus="source"]').click());
  await page.waitFor("从分支返回真正来源", () => location.pathname === "/a/thread%3A1");
  await page.click('[data-focus="a:side"]', "relation-links");
  await page.waitFor("侧聊在宿主分栏打开", () => fixturePanel.calls.at(-1)?.threadId === "side" && location.pathname === "/a/thread%3A1");
  assert.ok(await page.evaluate(() => !linksFor().querySelector('.ir-rel-item small, .ir-rel-delete') &&
    linksFor().querySelector('[data-focus="a:side"]').getAttribute("aria-haspopup") === "menu"));
}, { paired: true, rightPanel: true, threads: base => [
  { ...base, id: "side", parentThreadId: base.id, relationshipToParent: "side_chat" },
  { ...base, id: "fork", title: "Fixture fork", parentThreadId: base.id, relationshipToParent: "fork", forkedFrom: { type: "run", threadId: base.id, runId: "source-run" } }
] }));

test("Edge keeps sidebar relation lists keyboard accessible across history, native panels and inert rows", { timeout }, t => withChat(t, async page => {
  await page.evaluate(relationQueries);
  await page.evaluate(() => linksFor().querySelector('[data-related="jobs"]').focus());
  await page.press(" ");
  await page.waitFor("键盘展开后已读项在列表末尾直接可见", () => linksFor().querySelectorAll(".ir-rel-item").length === 18 &&
    linksFor().querySelector('[data-related="jobs"]').ariaExpanded === "true" && !linksFor().querySelector("details") &&
    linksFor().querySelector(".ir-rel-entry:last-child button").dataset.focus === "a:task-18");
  assert.equal(await page.evaluate(() => linksFor().querySelectorAll("[data-thread-item], [data-sidebar-row]").length), 0);
  await page.evaluate(() => linksFor().querySelector('[data-focus="a:task-18"]').focus());
  await page.press("Enter");
  await page.waitFor("键盘打开已读任务，焦点保留在条目", () => fixturePanel.calls.at(-1)?.threadId === "task-18" &&
    linksFor().activeElement?.dataset.focus === "a:task-18" && !linksFor().querySelector(".ir-rel-detail, .ir-rel-delete"));
  await page.press("Escape");
  assert.equal(await page.evaluate(() => linksFor().querySelector('[data-related="jobs"]').ariaExpanded), "false");
  assert.equal(await page.evaluate(() => linksFor().activeElement?.dataset.focus), "jobs");
  await page.evaluate(() => { document.querySelector("#live").inert = true; });
  await page.waitFor("inert 行移除关系控件", () => !linksFor());
}, { paired: true, rightPanel: true, threads: base => Array.from({ length: 18 }, (_, index) =>
  formalChild(base, `task-${index + 1}`, base.id, { lastVisitedAt: index === 17 ? "2026-11-02T00:00:00Z" : null,
    ...(index === 0 && { status: "running", latestRunStartedAt: Date.now() - 13000 }) })) }));

const deletionThreads = base => [
  ...["side-a", "side-b"].map(id => ({ ...base, id, title: id, parentThreadId: base.id, relationshipToParent: "side_chat",
    latestUserMessageAt: id === "side-a" ? base.latestRunStartedAt : null })),
  { ...base, id: "fork", parentThreadId: base.id, relationshipToParent: "fork" }, formalChild(base, "job", base.id, { latestRunId: "sample-run" })
];

async function chooseRelationAction(page, id, action) {
  await page.contextmenu(`[data-focus="a:${id}"]`, "relation-links");
  await page.click(`.ir-rel-menu [data-action="${action}"]`, "relation-links");
}

test("relation menus preserve unread tasks, restore keyboard focus and open the selected thread in main", { timeout }, t => withChat(t, async (page, fixture) => {
  await installHostMenu(page, false);
  await page.evaluate(relationQueries);
  await page.click('[data-related="jobs"]', "relation-links");
  const job = '[data-focus="a:job"]';
  const before = await page.evaluate(job => ui("relation-links", job).textContent, job);
  await page.contextmenu(job, "relation-links");
  assert.deepEqual(await page.evaluate(() => [lastMenu.source, lastMenu.items.map(item => item.label), !!linksFor().querySelector("[role=menu]")]),
    ["mouse", ["在主视图中打开"], false]);
  await page.evaluate(() => chooseItem(null));
  assert.deepEqual(await page.evaluate(job => [linksFor().activeElement.dataset.focus, ui("relation-links", job).textContent,
    fixturePanel.calls.length, fixtureRoutes.calls.length, window.hostResult ?? null], job), ["a:job", before, 0, 0, null]);
  assert.match(before, /未读/);
  await page.press("F10", 8);
  assert.equal(await page.evaluate(() => lastMenu.source), "keyboard");
  await page.evaluate(() => chooseItem("main"));
  await page.waitFor("从键盘菜单直接进入原子任务", () => location.pathname === "/a/job" && fixturePanel.calls.length === 0);
  await page.click('[data-related="chats"]', "relation-links");
  await page.click('[data-focus="a:fork"]', "relation-links");
  await page.click('[data-focus="a:side-a"]', "relation-links");
  await page.evaluate(addSidebarRows, [["side-a", "slim", ""]]);
  await page.evaluate(() => document.querySelector("#side-a [data-sidebar-row]").addEventListener("click", () => {
    throw Error("A sidebar click would reopen the parent panel");
  }));
  await page.contextmenu('[data-focus="a:side-a"]', "relation-links");
  assert.deepEqual(await page.evaluate(() => lastMenu.items.map(({ id, disabled, destructive }) => [id, !!disabled, !!destructive])),
    [["main", false, false], ["add", false, false], ["delete", false, true]]);
  await page.evaluate(() => chooseItem("main"));
  await page.waitFor("仅目标标签移入主视图", () => location.pathname === "/a/side-a" &&
    fixturePanel.getState().byThreadKey["a:thread:1"].surfaces.map(tab => tab.threadId).join() === "fork");
  assert.deepEqual(fixture.commands, []);
}, { paired: true, rightPanel: true, threads: deletionThreads }));

test("Add to chat uses the native side chat control and preserves the parent's unsent draft", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => { document.querySelector('[aria-label="草稿"]').value = "Unsent note"; });
  await page.click('[data-related="chats"]', "relation-links");
  await page.contextmenu('[data-focus="a:side-b"]', "relation-links");
  assert.ok(await page.evaluate(() => ui("relation-links", '.ir-rel-menu [data-action="add"]').disabled &&
    fixturePanel.calls.length === 0));
  await page.press("Escape");
  await chooseRelationAction(page, "side-a", "add");
  await page.waitFor("引用只加入对应父会话的草稿", () => document.querySelector('[data-thread-context="side-a"]') &&
    location.pathname === "/a/thread%3A1" && document.querySelector('[aria-label="草稿"]').value === "Unsent note");
  await page.evaluate(() => {
    document.querySelector("[data-side-chat-pane] [data-add]").setAttribute("aria-disabled", "true");
  });
  await page.contextmenu('[data-focus="a:side-a"]', "relation-links");
  assert.ok(await page.evaluate(() => ui("relation-links", '.ir-rel-menu [data-action="add"]').disabled));
  await page.press("Escape");
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-thread-context]").length), 1);
  assert.deepEqual(fixture.commands, []);
}, { mv3: true, rightPanel: true, threads: deletionThreads }));

test("the related-chat menu reuses the exact native deletion confirmation and cancellation in MV3", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(async () => { await import("/assets/toast-fixture.js"); });
  await page.click('[data-related="chats"]', "relation-links");
  await page.contextmenu('[data-focus="a:fork"]', "relation-links");
  assert.deepEqual(await page.evaluate(() => [...ui("relation-links", ".ir-rel-menu").querySelectorAll("button")].map(node => node.dataset.action)), ["main"]);
  await page.press("Escape");
  await chooseRelationAction(page, "side-a", "delete");
  await page.waitFor("打开目标侧聊自己的删除确认", () => document.querySelector("main dialog[open]") &&
    document.querySelector("[data-side-chat-pane]").dataset.sideChatPane === "side-a");
  await page.click('main dialog [value=cancel]');
  assert.deepEqual(fixture.removedSideChats, []);
  assert.ok(await page.evaluate(() => ui("relation-links", '[data-focus="a:side-a"]').isConnected));
  await chooseRelationAction(page, "side-a", "delete");
  await page.waitFor("再次点击可确认", () => !!document.querySelector("main dialog[open]"));
  await page.click('main dialog [value=delete]');
  await page.waitFor("确认后清单与原生面板同步", () => !ui("relation-links", '[data-focus="a:side-a"]') &&
    ui("relation-links", '[data-focus="a:side-b"]') && document.querySelector("[data-side-chat-pane]").hidden);
  assert.deepEqual(fixture.removedSideChats, ["side-a"]);
  assert.deepEqual(fixture.commands, []);
}, { mv3: true, rightPanel: true, threads: deletionThreads }));

test("side-chat deletion respects disabled controls, target switches and a host with confirmation disabled", { timeout }, t => withChat(t, async (page, fixture) => {
  await page.evaluate(async () => { await import("/assets/toast-fixture.js"); });
  await page.click('[data-related="chats"]', "relation-links");
  await page.evaluate(() => {
    localStorage.setItem("t3code:client-settings:v1", '{"confirmThreadDelete":false}');
    window.fixtureDeleteDisabled = true;
    window.confirmCalls = [];
    window.confirm = message => { confirmCalls.push(message); return window.allowDelete === true; };
  });
  await chooseRelationAction(page, "side-a", "delete");
  await page.waitFor("宿主禁用的按钮不会被点击", () => document.querySelector('[data-side-chat-pane] button[aria-label="Delete side chat"]')?.disabled &&
    ui("notices", ".ir-notice")?.textContent.includes("原生删除按钮暂不可用"));
  await chooseRelationAction(page, "side-a", "delete");
  await page.click('[data-focus="a:side-b"]', "relation-links");
  await page.waitFor("切换到另一个右栏目标", () => document.querySelector('[data-side-chat-pane]').dataset.sideChatPane === "side-b");
  assert.deepEqual(await page.evaluate(() => confirmCalls), []);
  assert.deepEqual(fixture.removedSideChats, []);
  await page.evaluate(() => { window.fixtureDeleteDisabled = false; });
  await page.click('[data-focus="a:side-a"]', "relation-links");
  await page.waitFor("回到具有权限的目标", () => document.querySelector('[data-side-chat-pane="side-a"] button[aria-label="Delete side chat"]')?.disabled === false);
  await chooseRelationAction(page, "side-a", "delete");
  await page.waitFor("关闭宿主确认后仍询问一次", () => confirmCalls.length === 1 && !document.querySelector("main dialog[open]"));
  assert.match(await page.evaluate(() => confirmCalls[0]), /side-a/);
  assert.deepEqual(fixture.removedSideChats, []);
  await page.evaluate(() => { window.allowDelete = true; });
  await chooseRelationAction(page, "side-a", "delete");
  await page.waitFor("确认一次只删除所选侧聊", () => !ui("relation-links", '[data-focus="a:side-a"]') &&
    ui("relation-links", '[data-focus="a:side-b"]') && confirmCalls.length === 2);
  assert.deepEqual(fixture.removedSideChats, ["side-a"]);
}, { paired: true, rightPanel: true, threads: deletionThreads }));

test("Edge expanded drawers preserve the row-head drag midpoint and the last outer-row drop boundary", { timeout }, t => withChat(t, async page => {
  await page.evaluate(addSidebarRows, [
    ["drag-a", "folder", "folder:drawer"], ["drag-b", "folder", "folder:drawer"], ["drag-c", "folder", "folder:drawer"]
  ]);
  await page.evaluate(relationQueries);
  for (const id of ["drag-b", "drag-c"]) {
    await page.waitFor("展开按钮就绪", id => linksFor(id)?.querySelector("[data-related=jobs]"), id);
    await page.evaluate(id => linksFor(id).querySelector("[data-related=jobs]").click(), id);
  }
  await page.waitFor("两个展开清单均在对应行下", () => ["drag-b", "drag-c"].every(id => linksFor(id)?.querySelectorAll(".ir-rel-item").length === 4));
  await startRowDrag(page, "drag-a");
  let target = await page.evaluate(() => {
    const row = document.querySelector("#drag-b"), head = row.firstElementChild.getBoundingClientRect(), outer = row.getBoundingClientRect();
    if (head.bottom + 2 >= (outer.top + outer.bottom) / 2) throw new Error("fixture drawer must extend past the outer midpoint");
    return [head.left + 15, head.bottom + 2];
  });
  await dragMouse(page, "mouseMoved", ...target);
  await page.waitFor("按行头中线计算落点", () => document.querySelector(".ir-row-drop"));
  await dropWithoutJump(page, target);
  await page.waitFor("抽屉打开时仍按行头排序", () => document.querySelector("#drag-b").getBoundingClientRect().top <
    document.querySelector("#drag-a").getBoundingClientRect().top);
  await startRowDrag(page, "drag-a");
  const bottom = await page.evaluate(() => {
    const row = document.querySelector("#drag-c").getBoundingClientRect();
    return [row.left + 15, row.bottom];
  });
  target = [bottom[0], bottom[1] - 2];
  await dragMouse(page, "mouseMoved", ...target);
  await page.waitFor("抽屉底部指示线", edge => Math.abs(document.querySelector(".ir-row-drop")?.getBoundingClientRect().top - edge) < 1, bottom[1]);
  await dropWithoutJump(page, target);
  await page.waitFor("末尾落点排序完成", () => document.querySelector("#drag-c").getBoundingClientRect().top <
    document.querySelector("#drag-a").getBoundingClientRect().top);
  assert.deepEqual(await page.evaluate(orderedRows), ["drag-b", "drag-c", "drag-a"]);
}, { paired: true, threads: base => ["drag-a", "drag-b", "drag-c"].flatMap(id => [
  { ...base, id }, ...Array.from({ length: 4 }, (_, index) => formalChild(base, `${id}-${index}`, id, { createdAt: index }))
]) }));

test("Edge MV3 bridges native right-panel navigation and activation without changing the main composer or timeline", { timeout }, t => withChat(t, async (page, fixture) => {
  const child = bounded("native-child");
  child.projection.providerThreads = [{ id: child.projection.thread.activeProviderThreadId, contextUsage: { usedTokens: 24, maxTokens: 100 } }];
  fixture.details.set("native-child", child);
  await page.evaluate(relationQueries);
  await page.waitFor("跨世界 store 订阅与子任务入口", () => linksFor()?.querySelector('[data-related="jobs"]') && fixturePanel.count === 2);
  await page.evaluate(() => {
    window.openResults = [];
    document.addEventListener("irisrail:open-right-thread-result:v1", event => openResults.push(JSON.parse(event.detail)));
    window.timeline = document.getElementById("timeline-sentinel");
    window.timelineHTML = timeline.outerHTML;
  });
  await page.click('[data-related="jobs"]', "relation-links");
  await page.click('[data-focus="a:native-child"]', "relation-links");
  await page.waitFor("原对话经桥打开原生分栏", () => document.querySelector("[data-side-chat-pane]").dataset.childThread === "native-child" &&
    openResults.at(-1)?.status === "opened");
  assert.ok(await page.evaluate(() => {
    const footers = document.querySelectorAll("[data-chat-composer-footer]");
    const hud = document.querySelector("[data-irisrail-host=hud]");
    return footers.length === 2 && footers[0].closest("[data-side-chat-pane]") && footers[1].contains(hud) &&
      hud.previousElementSibling.matches("[data-chat-composer-footer-controls]") && hud.nextElementSibling.id === "voice" &&
      document.getElementById("timeline-sentinel") === timeline && timeline.outerHTML === timelineHTML &&
      document.querySelectorAll("[data-irisrail-host=hud]").length === 1;
  }));
  await page.waitFor("首次子会话读取完成后再检查切换标签的请求数", () => ui("side-hud", ".ir-hud [data-part=context]")?.textContent === "24%");
  const callsBeforeTabChanges = fixture.requests.length;
  await page.evaluate(() => fixturePanel.tab("a:thread:1", "diff"));
  await page.waitFor("切 Diff 清理高亮", () => !document.documentElement.dataset.irisrailRightThread);
  await page.evaluate(() => fixturePanel.tab("a:thread:1", "thread:native-child", "thread"));
  await page.waitFor("切回子会话恢复高亮", () => JSON.parse(document.documentElement.dataset.irisrailRightThread ?? "null")?.childThreadId === "native-child");
  await page.evaluate(() => fixturePanel.close("a:thread:1"));
  await page.waitFor("右栏关闭清理高亮", () => !document.documentElement.dataset.irisrailRightThread);
  assert.equal(fixture.requests.length, callsBeforeTabChanges);

  await page.evaluate(async () => {
    await __TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "other" } });
    window.releaseParent = fixtureRoutes.hold("thread:1");
  });
  await clickRowAction(page, moreAction);
  await clickRowControl(page, '[role="menu"] [data-command="tasks"]');
  assert.ok(await page.evaluate(() => ui("relation-links", '[data-focus="a:native-child"]').checkVisibility()));
  await page.click('[data-focus="a:native-child"]', "relation-links");
  await page.waitFor("先发起父路由跳转", () => fixtureRoutes.calls.at(-1) === "thread:1");
  assert.ok(await page.evaluate(() => location.pathname === "/a/other" && fixturePanel.calls.length === 1));
  await page.evaluate(() => releaseParent());
  await page.waitFor("父路由到达后才打开右栏", () => fixturePanel.calls.at(-1).path === "/a/thread%3A1" &&
    fixturePanel.calls.length === 2 && openResults.at(-1)?.status === "opened" && openResults[1].requestId > openResults[0].requestId);
  for (const [id, button] of [["native-child", "left"], ["native-child-older", "middle"]]) {
    await clickRowAction(page, moreAction);
    await clickRowControl(page, '[role="menu"] [data-command="tasks"]');
    const point = await page.evaluate(id => {
      const box = ui("relation-links", `[data-focus="a:${id}"]`).getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }, id);
    for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", {
      ...point, type, button, clickCount: 1, modifiers: button === "middle" ? 0 : 4
    });
    await page.waitFor("组合键和中键均在主区域打开原对话", id => location.pathname === `/a/${id}` &&
      openResults.at(-1)?.status === "main" && fixturePanel.calls.length === 2, id);
  }
  await page.click("#go-chat");
  await page.waitFor("父会话用量已在主输入框显示", () => location.pathname === "/a/thread%3A1" &&
    ui("hud", '.ir-hud [data-part="context"]')?.checkVisibility());
  await page.click(hud, "hud");
  await page.click(gear, "hud");
  await page.click('[role="tab"][aria-label="输入框"]', "modal");
  const previewSwitch = switchFor("在输入框上方显示子任务");
  await page.waitFor("默认关闭输入框预览但保留侧栏和订阅", selector => ui("modal", selector)?.checkVisibility() &&
    ui("modal", selector).ariaChecked === "false" && !document.querySelector('[data-irisrail-host=task-preview]') &&
    linksFor()?.querySelector('[data-related="jobs"]') && fixturePanel.count === 2, previewSwitch);
  await page.click(previewSwitch, "modal");
  await page.waitFor("重新开启后恢复当前父会话预览", () => !!ui("task-preview", '[data-focus="preview"]'));
  await page.click('[role="tab"][aria-label="会话栏"]', "modal");
  await page.click(switchFor("在侧栏显示子任务与关联聊天"), "modal");
  await page.waitFor("单独关闭侧栏清单仍可使用预览", () => !linksFor() && ui("task-preview", '[data-focus="preview"]') && fixturePanel.count === 2);
  await page.click('[role="tab"][aria-label="输入框"]', "modal");
  await page.click(previewSwitch, "modal");
  await page.waitFor("右栏用量单独保留订阅", () => !linksFor() && !document.querySelector('[data-irisrail-host=task-preview]') && fixturePanel.count === 2);
  await page.click('[role="tab"][aria-label="输入框"]', "modal");
  await page.click(switchFor("在侧聊与子任务中显示用量明细"), "modal");
  await page.waitFor("全部关闭后卸载面板订阅", () => !linksFor() && !document.querySelector('[data-irisrail-host=task-preview]') && fixturePanel.count === 1);
}, { preferences: { context: true }, mv3: true, rightPanel: true, threads: base => [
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
    await page.evaluate(relationQueries);
    await page.waitFor("裁剪缓存先显示主行状态和原生相对时间", () => {
      const row = document.querySelector("#garden-journal");
      return row.dataset.irisrailState === "idle" && !linksFor("garden-journal") && !linksFor("settled-parent") &&
        !row.hasAttribute("data-irisrail-duration") && row.querySelector(".native-stamp").checkVisibility();
    });
    await clickRowAction(page, moreAction, "garden-journal");
    assert.ok(await page.evaluate(() => !document.querySelector("#garden-journal [data-irisrail-host=row]").shadowRoot.querySelector('[role="menu"] [data-command="tasks"]')));
    await page.press("Escape");
    coldGate.resolve();
    await page.waitFor("完整快照到达后显示完成耗时", () => document.querySelector("#garden-journal").dataset.irisrailDuration === "2m 00s");
    const checkLists = async () => {
      for (const [id, count] of [["garden-journal", 6], ["settled-parent", 2]]) {
        if (!await page.evaluate(id => !!linksFor(id)?.querySelector(".ir-rel-list"), id)) {
          await clickRowAction(page, moreAction, id);
          await clickRowControl(page, '[role="menu"] [data-command="tasks"]', id);
        }
        assert.equal(await page.evaluate(id => linksFor(id).querySelectorAll(".ir-rel-item").length, id), count, id);
      }
    };
    await checkLists();
    await page.evaluate(() => {
      window.listSizes = [];
      for (const id of ["garden-journal", "settled-parent"]) {
        const record = () => {
          if (linksFor(id)?.querySelector(".ir-rel-list")) listSizes.push([id, linksFor(id).querySelectorAll(".ir-rel-item").length]);
        };
        record();
        new MutationObserver(record).observe(linksFor(id), { childList: true, subtree: true });
      }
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
    await checkLists();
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

    await checkLists();
    const sizes = await page.evaluate(() => listSizes);
    assert.ok(sizes.every(([id, count]) => count === (id === "garden-journal" ? 6 : 2)), JSON.stringify(sizes));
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
    ui("notices", ".ir-notice").textContent.includes("请先在 Iris 设置中连接"));
  assert.ok(Date.now() - unpairedAt < 1000);
  assert.equal(fixture.commands.length, 1);
}, { paired: true }));

test("a single mark-unread click while offline waits for its environment and cancels on a pairing change", { timeout }, t => withChat(t, async (page, fixture) => {
  const thread = fixture.data.threads[0], unread = '.ir-row-actions [data-action="unread"]';
  thread.lastVisitedAt = "2026-11-28T18:00:00Z";
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("可标未读", selector => !ui("row", selector).disabled, unread);
  const offline = () => page.evaluate(() => {
    fixtureOffline = true;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  const waiting = () => page.waitFor("保留刚才的点击", () => ui("notices", ".ir-notice").innerText.includes("正在恢复本机连接"));
  await offline();
  await clickRowAction(page, unread);
  await waiting();
  await page.evaluate(() => {
    fixtureOffline = false;
    fixtureConnected = false;
    fixtureStatusEnvironment = "b";
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("切换配对后取消原操作", selector => !ui("row", selector).disabled && !ui("notices", ".ir-notice").innerText.includes("正在恢复"), unread);
  assert.equal(fixture.commands.length, 0);
  await page.evaluate(() => {
    fixtureStatusEnvironment = "a";
    fixtureConnected = true;
    fixtureOffline = true;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await clickRowAction(page, unread);
  await waiting();
  await delay(2200);
  assert.equal(fixture.commands.length, 0);
  fixture.control.command = command => {
    if (command.type !== "thread.mark-unread") return false;
    thread.lastVisitedAt = new Date(Date.parse(thread.latestRunCompletedAt) - 1).toISOString();
    fixture.data.snapshotSequence++;
    return true;
  };
  await page.evaluate(() => {
    fixtureOffline = false;
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("一次点击恢复后完成", () => document.querySelector("#live").dataset.irisrailState === "completed-unread" && ui("notices", ".ir-notice").hidden);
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
  fixture.quotas.demo_secondary = { instanceId: "demo_secondary", driver: "antigravity",
    quotaScope: fixture.quotas.demo_secondary.quotaScope, label: "Antigravity", status: "unavailable" };
  await page.evaluate(triggerRevision);
  await page.waitFor("探针超时仍保留额度和上下文", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%" &&
    ui("hud", '.ir-hud [data-part="context"]')?.textContent === "0%" && ui("hud", ".ir-stale-dot"));
  const offlineShell = Promise.withResolvers();
  fixture.control.shell = () => offlineShell.resolve();
  await page.evaluate(() => {
    choose("remote-gateway", "gateway");
    fixtureOffline = true;
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  // The same-origin fallback reads IndexedDB before requesting the shell.
  await offlineShell.promise;
  await page.waitFor("离线仍识别自定义网关", () => ui("hud", '.ir-hud [data-part="quota-status"]')?.textContent === "自定义网关");
  fixture.config.providers.find(item => item.instanceId === "remote-gateway").driver = "codex";
  fixture.quotas["remote-gateway"] = { ...fixture.quotas["demo-primary"], instanceId: "remote-gateway" };
  await page.evaluate(() => {
    fixtureOffline = false;
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("重连后显示同一实例的新套餐额度", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周89%" &&
    !ui("hud", '.ir-hud [data-part="quota-status"]'));
}, { preferences: { context: true }, paired: true }));

test("the throughput HUD measures a single-batch assistant reply and applies a receipt within the same second", { timeout }, t => withChat(t, async (page, fixture) => {
  const at = Math.ceil(Date.now() / 5000) * 5000 + 100;
  const thread = fixture.data.threads[0], projection = fixture.detail.projection;
  const providerThreadId = projection.thread.activeProviderThreadId;
  const turn = { id: "short-reply", ordinal: 1, providerThreadId, status: "running", startedAt: at - 1000 };
  Object.assign(thread, { status: "running", latestRunStartedAt: turn.startedAt });
  projection.providerThreads.find(provider => provider.id === providerThreadId).driver = "codex";
  projection.providerTurns = [turn];
  fixture.detail.snapshotSequence++; fixture.data.snapshotSequence++;
  await page.evaluate(at => { window.sampleTime = at; Date.now = () => window.sampleTime; }, at);
  await page.evaluate(triggerRevision);
  await page.click(hud, "hud");
  await page.waitFor("开始接收本轮样本", () => ui("hud", ".ir-current-rate dd")?.hasAttribute("title"));
  await page.evaluate(() => {
    const timeline = document.getElementById("timeline-sentinel");
    const source = document.createElement("div");
    Object.assign(source.dataset, { assistantCitationEnvironment: "a", assistantCitationThread: "thread:1", assistantCitationSource: "short" });
    source.innerHTML = '<div class="chat-markdown" data-streaming></div>';
    timeline.append(source);
    source.firstChild.textContent = "流".repeat(100);
    source.firstChild.removeAttribute("data-streaming");
  });
  await page.waitFor("一批渲染完的回答也产生实时速率", () => ui("hud", ".ir-current-rate dd").textContent === "12" &&
    ui("hud", ".ir-hud [data-part=tps]").textContent === "12 tok/s" && ui("hud", ".ir-spark-line").getBBox().height > 0);
  turn.tokenUsage = { outputTokens: 130, updatedAt: at + 50 };
  fixture.detail.snapshotSequence++;
  await page.evaluate(() => { window.sampleTime += 50; });
  await page.evaluate(triggerRevision);
  await page.waitFor("同一秒内的回执校准到 26 tok/s", () => ui("hud", ".ir-current-rate dd").textContent === "26" &&
    ui("hud", ".ir-mean-rate dd").textContent === "0.7");
  await page.evaluate(() => { window.sampleTime += 5100; });
  await page.evaluate(triggerRevision);
  await page.waitFor("没有新输出时速率归零，已校准的峰值仍可查看", () => ui("hud", ".ir-current-rate dd").textContent === "0" &&
    ui("hud", ".ir-mean-rate dd").textContent === "0.7" && ui("hud", ".ir-spark-line").getBBox().height > 0);
}, { paired: true, rightPanel: true }));

test("Edge measures only new assistant output in the main timeline, calibrates it on completion and reads child usage on demand", { timeout }, t => withChat(t, async (page, fixture) => {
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
  assert.equal(await page.evaluate(() => ui("hud", ".ir-spark").querySelectorAll("[data-spark-point]").length), 36);
  assert.equal(await page.evaluate(() => ui("hud", ".ir-mean-rate").textContent), "近 3 分钟均值0");
  await page.waitFor("运行中零读数说明最近五秒没有输出样本", () => {
    const rate = ui("hud", ".ir-current-rate dd"), hint = "任务运行中，近 5 秒未收到新的输出样本";
    return rate.title === hint && rate.getAttribute("aria-label") === `0 tok/s · ${hint}` &&
      ui("hud", ".ir-hud [data-part=tps]").title === hint;
  });
  await page.waitFor("无样本时显示说明和零速率曲线", () => ui("hud", ".ir-spark-empty").checkVisibility() &&
    ui("hud", ".ir-spark-plot").checkVisibility() && ui("hud", ".ir-spark-line").getBBox().width > 0);
  const overviewCount = fixture.views.filter(view => !view.detailOnly).length;
  projection.providerThreads[0].contextUsage.usedTokens = 62;
  fixture.detail.snapshotSequence++;
  await page.evaluate(() => {
    const timeline = document.getElementById("timeline-sentinel");
    const source = document.createElement("div");
    Object.assign(source.dataset, { assistantCitationEnvironment: "a", assistantCitationThread: "thread:1", assistantCitationSource: "live-body" });
    source.innerHTML = '<div class="chat-markdown" data-streaming><p></p></div>';
    timeline.append(source);
    const history = source.cloneNode(true);
    history.dataset.assistantCitationSource = "old-body";
    history.firstChild.removeAttribute("data-streaming");
    history.querySelector("p").textContent = "history".repeat(2000);
    timeline.prepend(history);
    const child = source.cloneNode(true);
    child.dataset.assistantCitationThread = "exec";
    child.querySelector("p").textContent = "side".repeat(2000);
    document.querySelector("[data-side-chat-pane]").append(child);
    source.querySelector("p").textContent = "流".repeat(100);
  });
  await page.waitFor("只计算本会话新输出的 100 个汉字", () => ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "12 tok/s" &&
    ui("hud", ".ir-current-rate dd").hasAttribute("data-live") && !ui("hud", ".ir-current-rate dd").hasAttribute("title"));
  await page.evaluate(() => {
    const body = document.querySelector('[data-assistant-citation-source="live-body"] [data-streaming]');
    body.replaceWith(body.cloneNode(true));
  });
  await page.waitFor("轻量轮询刷新上下文", () => ui("hud", '.ir-hud [data-part="context"]')?.textContent === "62%");
  assert.equal(await page.evaluate(() => ui("hud", '.ir-hud [data-part="tps"]').textContent), "12 tok/s");
  assert.equal(fixture.views.filter(view => !view.detailOnly).length, overviewCount);
  Object.assign(running, report(3, 150), { id: "running", startedAt: now, completedAt: Date.now() });
  thread.status = "completed";
  fixture.detail.snapshotSequence++; fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("停止时当前速率立即归零，已上报的 150 tokens 留在窗口均值", () =>
    ui("hud", '.ir-hud [data-part="tps"]')?.textContent === "0 tok/s" && ui("hud", ".ir-current-rate dd").textContent === "0" &&
    !ui("hud", ".ir-current-rate dd").hasAttribute("aria-label") && ui("hud", ".ir-mean-rate dd").textContent === "0.8");
  await page.press("Escape");
  await page.click(hud, "hud");
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId === "exec").length, 1);
}, { preferences: { context: true, hud: true, tps: true, preset: "自定义", powerSave: true }, paired: true, rightPanel: true }));

test("Edge preserves native controls across row layouts, returns idle space to titles and clamps tooltips", { timeout }, t => withChat(t, async (page, fixture) => {
  const base = fixture.data.threads[0], ids = ["layout-card", "layout-double", "layout-single", "layout-flat"];
  for (const id of ids) {
    const thread = { ...base, id, lastVisitedAt: "2026-11-28T18:00:00Z" };
    fixture.data.threads.push(thread, formalChild(thread, id + "-child", id));
  }
  fixture.data.snapshotSequence++;
  await page.evaluate(addSidebarRows, [[ids[0], "card", "pinned"], [ids[1], "folder", "folder:test", "footer"],
    [ids[2], "folder", "folder:test", "contents"], [ids[3], "slim", ""]]);
  await page.evaluate(triggerRevision);
  await page.waitFor("四种行都有工具栏", ids => ids.every(id => document.querySelector("#" + id + ' [data-irisrail-host="row"]')
    ?.shadowRoot.querySelector('[role="toolbar"]')), ids);
  for (const id of ids) {
    await page.hover("textarea");
    const measure = id => {
      const row = document.getElementById(id), host = row.querySelector('[data-irisrail-host="row"]'), root = host.shadowRoot;
      const toolbar = root.querySelector('[role="toolbar"]');
      const action = row.querySelector(".native-action");
      const box = action.getBoundingClientRect(), hitsNative = box.width > 0 && action.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      const dimensions = { title: row.querySelector(".truncate").getBoundingClientRect().width,
        head: row.querySelector("[data-sidebar-row]").getBoundingClientRect().height, hitsNative,
        visible: toolbar.checkVisibility({ visibilityProperty: true }), width: toolbar.getBoundingClientRect().width,
        fits: toolbar.getBoundingClientRect().right <= box.left };
      host.style.setProperty("display", "none", "important");
      dimensions.nativeHeight = row.querySelector("[data-sidebar-row]").getBoundingClientRect().height;
      host.style.removeProperty("display");
      return dimensions;
    };
    const before = await page.evaluate(measure, id);
    assert.equal(before.visible, false);
    assert.equal(before.width, 0);
    await page.hover("#" + id + " [data-sidebar-row]");
    const after = await page.evaluate(measure, id);
    assert.equal(after.head, after.nativeHeight, id);
    assert.ok(after.title > 0 && after.title <= before.title && after.width > 0 && after.visible && after.fits && after.hitsNative,
      `${id}: ${JSON.stringify({ before, after })}`);
  }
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

async function dragQuote(page, selector, text) {
  const [start, end] = await page.evaluate((selector, text) => {
    getSelection().removeAllRanges();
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
}

test("Edge leaves pointer and keyboard text selections to the host even without a native action", { timeout }, t => withChat(t, async (page, fixture) => {
  const text = "Select this conversation";
  await dragQuote(page, "#timeline-sentinel p", text);
  assert.equal(await page.evaluate(() => getSelection().toString()), text);
  await page.evaluate(() => {
    const paragraph = document.querySelector("#timeline-sentinel p");
    paragraph.tabIndex = 0;
    paragraph.focus();
    getSelection().setBaseAndExtent(paragraph.firstChild, 0, paragraph.firstChild, 5);
  });
  await page.press("ArrowRight", 8);
  assert.equal(await page.evaluate(() => getSelection().toString()), "Select");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-irisrail-host="followup"]')), false);
  assert.deepEqual(fixture.commands, []);
}, { paired: true, rightPanel: true }));

test("one native selection action opens one side chat and Iris shows it among related chats", { timeout }, t => withChat(t, async (page, fixture) => {
  const selected = "一个有出处的段落";
  await dragQuote(page, "#timeline-sentinel p", selected);
  assert.equal(await page.evaluate(() => getSelection().toString()), selected);
  await page.evaluate(() => {
    document.querySelector("#timeline-sentinel p").dataset.assistantCitationSource = "answer";
    const bar = document.createElement("div");
    bar.className = "fixed"; bar.setAttribute("role", "toolbar");
    bar.style.cssText = "position:fixed;top:25px;left:380px";
    bar.innerHTML = '<button aria-label="引用"><svg class="lucide-quote"></svg>引用</button><button id="native-side-chat"><svg class="lucide-messages-square"></svg>在侧聊中提问</button>';
    const action = bar.querySelector("#native-side-chat");
    action.onmousedown = event => event.preventDefault();
    action.onclick = () => {
      const quote = getSelection().toString();
      fixturePanel.getState().openThread({ environmentId: "a", threadId: "thread:1" }, "native-side");
      document.querySelector("[data-side-chat-pane] textarea").value = quote;
    };
    document.body.append(bar);
  });
  await page.click("#native-side-chat");
  assert.equal(await page.evaluate(() => document.querySelector("[data-side-chat-pane] textarea").value), selected);
  const main = fixture.data.threads[0];
  fixture.data.threads.push({ ...main, id: "native-side", parentThreadId: main.id, relationshipToParent: "side_chat" });
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("原生侧聊计入关联聊天", () => ui("relation-links", '[data-related="chats"]')?.textContent === "关联聊天 1" &&
    !ui("relation-links", '[data-related="jobs"]'));
  await page.hover("#live [data-sidebar-row]");
  await page.click('[data-related="chats"]', "relation-links");
  await page.waitFor("关联聊天标记当前右栏侧聊", () => {
    const target = ui("relation-links", '[data-focus="a:native-side"]');
    return target?.getAttribute("aria-current") === "true" && target.getAttribute("aria-haspopup") === "menu" &&
      !target.querySelector("small") && document.querySelector("[data-side-chat-pane]").dataset.sideChatPane === "native-side";
  });
  await page.press("Escape");
  await page.click(hud, "hud");
  assert.ok(await page.evaluate(() => !ui("hud", ".ir-child-usage")));
  assert.deepEqual(await page.evaluate(() => fixturePanel.calls), [
    { ref: { environmentId: "a", threadId: "thread:1" }, threadId: "native-side", path: "/a/thread%3A1" }
  ]);
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-irisrail-host="followup"]')), false);
  assert.deepEqual(fixture.commands, []);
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

test("Edge keeps the native row click and opens the overflow menu with keyboard or pointer", { timeout }, t => withChat(t, async page => {
  await page.evaluate(() => {
    window.nativeRowClicks = 0;
    document.querySelector("#live [data-sidebar-row]").addEventListener("click", () => nativeRowClicks++);
  });
  await page.click("#live [data-sidebar-row]", null, { x: 45, y: 15 });
  await page.hover("#live [data-sidebar-row]");
  await page.evaluate(selector => ui("row", selector).focus(), moreAction);
  await page.press("Enter");
  await page.waitFor("键盘打开快捷菜单", () => ui("row", '[role="menu"]')?.checkVisibility());
  await page.press("End");
  assert.ok(await page.evaluate(() => ui("row", '[role="menu"] [data-command="customize"]').matches(":focus")));
  await page.press("Home");
  assert.ok(await page.evaluate(() => ui("row", '[role="menu"] button:enabled').matches(":focus")));
  await page.press("Escape");
  assert.ok(await page.evaluate(selector => ui("row", selector).matches(":focus"), moreAction));
  await clickRowAction(page, moreAction);
  await clickRowControl(page, '[role="menu"] [data-command="customize"]');
  await page.waitFor("点击自定义进入侧栏设置", () => ui("modal", "dialog").open && ui("modal", '[aria-label="会话栏"][aria-selected=true]'));
  assert.equal(await page.evaluate(() => nativeRowClicks), 1);
}));

test("Edge clamps captured drags beyond the first and last rows and scrolls near the sidebar edge", { timeout }, t => withChat(t, async page => {
  const ids = ["clamp-a", "clamp-b", "clamp-c"];
  await page.evaluate(addSidebarRows, ids.map(id => [id, "folder", "folder:clamp"]));
  await page.evaluate(() => { document.getElementById("test-thread-list").style.paddingBlock = "12px"; });
  await page.waitFor("可拖文件夹行", () => document.querySelector("#clamp-c [data-irisrail-host=row]")?.shadowRoot);
  const bounds = (id, atTop, offset) => {
    const side = document.querySelector("[data-slot=sidebar-inner]").getBoundingClientRect();
    const rect = document.getElementById(id).getBoundingClientRect();
    const edge = atTop ? rect.top : rect.bottom;
    return [side.right - 4, edge + offset, edge];
  };
  await startRowDrag(page, "clamp-c");
  const [x, y, edge] = await page.evaluate(bounds, "clamp-a", true, -10);
  await dragMouse(page, "mouseMoved", x, y);
  await page.waitFor("首行上方夹紧", edge => document.querySelector(".ir-row-drop")?.getBoundingClientRect().top === edge, edge);
  await dragMouse(page, "mouseReleased", x, y);
  assert.deepEqual(await page.evaluate(orderedRows), ["clamp-c", "clamp-a", "clamp-b"]);
  await startRowDrag(page, "clamp-c");
  const [lastX, lastY, lastEdge] = await page.evaluate(bounds, "clamp-b", false, 11);
  await dragMouse(page, "mouseMoved", lastX, lastY);
  await page.waitFor("末行下方夹紧", edge => document.querySelector(".ir-row-drop")?.getBoundingClientRect().top === edge, lastEdge);
  await dragMouse(page, "mouseReleased", lastX, lastY);
  assert.deepEqual(await page.evaluate(orderedRows), ["clamp-a", "clamp-b", "clamp-c"]);
  assert.equal(await page.evaluate(() => !!document.querySelector("[data-irisrail-dragging]")), false);
  await page.evaluate(addSidebarRows, Array.from({ length: 24 }, (_, index) => [`scroll-${index}`, "folder", "folder:clamp"]));
  await startRowDrag(page, "clamp-a");
  const endpoint = await page.evaluate(() => {
    const box = document.querySelector("[data-slot=scroll-area-viewport]").getBoundingClientRect();
    return [box.left + 16, box.bottom - 6];
  });
  await dragMouse(page, "mouseMoved", ...endpoint);
  await page.waitFor("到下边缘时滚动", () => document.querySelector("[data-slot=scroll-area-viewport]").scrollTop > 10);
  await page.press("Escape"); await dragMouse(page, "mouseReleased", ...endpoint);
}, { paired: true }));

test("Edge puts the quota reading time after the plan and preserves it during refresh in both languages", { timeout }, t => withChat(t, async (page, fixture) => {
  const account = fixture.quotas["demo-primary"], checkedAt = new Date(Date.now() - 125000).toISOString();
  Object.assign(account, { pools: {}, checkedAt, creditsBalance: 0, plan: "Professional workspace plan" });
  await page.evaluate(() => { fixtureShellRevision++; window.dispatchEvent(new Event("focus")); });
  await page.click(hud, "hud");
  await page.waitFor("仅点数也显示更新时间", () => ui("hud", ".ir-quota-stamp")?.textContent === "2 分钟前更新" && !ui("hud", ".ir-quota-window"));
  assert.deepEqual(await page.evaluate(() => {
    const balance = ui("hud", ".ir-credit-value"), stamp = ui("hud", ".ir-quota-stamp");
    const plan = ui("hud", ".ir-quota-heading strong"), name = plan.getBoundingClientRect(), time = stamp.getBoundingClientRect();
    return [balance.textContent, stamp.title, plan.nextElementSibling === stamp,
      time.left >= name.right && time.top < name.bottom && time.bottom > name.top];
  }), ["0", checkedAt, true, true]);
  await page.click(gear, "hud"); await selectLanguage(page, "modal", "en"); await page.press("Escape");
  await page.click(hud, "hud");
  await page.waitFor("英文点数时间", () => ui("hud", ".ir-quota-stamp").textContent === "Updated 2 minutes ago");
  await page.hover(".ir-legend-item[data-tone=system]", "hud");
  assert.match(await page.evaluate(() => ui("hud", ".ir-legend-item[data-tone=system]").getAttribute("aria-label")), /System and rules.*3\.1% of the context window.*Estimated from visible messages/);
  const refreshing = Promise.withResolvers();
  t.after(refreshing.resolve);
  fixture.control.refreshQuota = () => refreshing.promise;
  await page.click('[aria-label="Refresh quota"]', "hud");
  await page.waitFor("刷新期间保留原点数和时间", checkedAt => ui("hud", ".ir-quota-banner").innerText === "Refreshing quota" &&
    ui("hud", ".ir-quota-stamp").textContent === "Last reading · Updated 2 minutes ago" &&
    ui("hud", ".ir-quota-stamp").title === checkedAt && ui("hud", ".ir-credit-value").textContent === "0", checkedAt);
  Object.assign(account, { stale: true, refreshFailed: true });
  refreshing.resolve();
  await page.waitFor("读取失败保留时间与重试", checkedAt => ui("hud", ".ir-quota-stamp").textContent === "Last reading · Updated 2 minutes ago" &&
    ui("hud", ".ir-quota-stamp").title === checkedAt && ui("hud", ".ir-quota-banner").innerText.includes("Retry"), checkedAt);
  await page.resize(320);
  await page.waitFor("窄屏主输入框收起用量入口和明细", () => ui("hud", ".ir-hud").hidden && !ui("hud", ".ir-detail").matches(":popover-open"));
  fixture.details.set("quota-child", bounded("quota-child"));
  await page.evaluate(() => {
    document.querySelector("[data-side-chat-pane]").style.width = "100%";
    fixturePanel.getState().openThread({ environmentId: "a", threadId: "thread:1" }, "quota-child");
  });
  await page.waitFor("窄屏右栏用量入口可见", () => ui("side-hud", ".ir-hud")?.checkVisibility());
  await page.click(hud, "side-hud");
  await page.waitFor("窄屏右栏显示同一条额度读数", checkedAt => {
    const stamp = ui("side-hud", ".ir-quota-stamp");
    return stamp?.checkVisibility() && stamp.textContent === "Last reading · Updated 2 minutes ago" && stamp.title === checkedAt;
  }, checkedAt);
  assert.ok(await page.evaluate(() => {
    const heading = ui("side-hud", ".ir-quota-heading"), plan = heading.querySelector("strong"), stamp = heading.querySelector(".ir-quota-stamp");
    const box = stamp.getBoundingClientRect(), panel = ui("side-hud", ".ir-detail").getBoundingClientRect();
    return plan.nextElementSibling === stamp && box.top >= plan.getBoundingClientRect().bottom &&
      panel.left >= 0 && panel.right <= innerWidth && box.left >= panel.left && box.right <= panel.right && heading.scrollWidth <= heading.clientWidth + 1;
  }));
}, { preferences: { context: true }, paired: true, large: true, composition: true, rightPanel: true,
  threads: base => [formalChild(base, "quota-child", base.id)] }));

test("opening usage details in an idle chat rechecks the selected instance without forcing a probe", { timeout }, t => withChat(t, async (page, fixture) => {
  const account = fixture.quotas.demo_secondary;
  account.checkedAt = new Date(Date.now() - 360000).toISOString();
  await page.evaluate(() => { choose("demo_secondary", "gemini-fast"); fixtureShellRevision++; window.dispatchEvent(new Event("focus")); });
  await page.waitFor("仪表栏已读到此前的账号快照", at => ui("hud", '[data-part="week"]')?.textContent === "周43%" &&
    JSON.parse(localStorage.getItem("irisrail.quotas.cache.v1"))?.a?.demo_secondary?.checkedAt === at, account.checkedAt);
  const beforeOpen = fixture.views.length;
  Object.assign(account.pools.gemini.windows.find(item => item.id === "week"), { usedPercent: 17, remainingPercent: 83 });
  account.checkedAt = new Date().toISOString();
  await page.click(hud, "hud");
  await page.waitFor("打开明细复核当前账号的读数", () => ui("hud", ".ir-quota-stamp")?.textContent === "刚刚更新" &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周83%");
  assert.ok(fixture.views.slice(beforeOpen).some(view => view.instanceId === "demo_secondary" && view.includeDetail === false));
  assert.equal(fixture.refreshes.length, 0);
}, { paired: true }));

test("Edge keeps token counts without a window capacity and credits without a reading time", { timeout }, t => withChat(t, async (page, fixture) => {
  delete fixture.detail.projection.providerThreads[0].contextUsage.maxTokens;
  await page.evaluate(() => { fixtureShellRevision++; window.dispatchEvent(new Event("focus")); });
  await page.click(hud, "hud");
  await page.waitFor("缺少窗口容量时仍展示 token 数", () => ui("hud", ".ir-context-bar").hidden && !ui("hud", ".ir-context-legend").hidden);
  const item = ".ir-legend-item:not([hidden])";
  await page.hover(item, "hud");
  const reading = await page.evaluate(selector => {
    const item = ui("hud", selector);
    return [item.innerText, item.getAttribute("aria-label"), ui("hud", ".ir-credit-value").innerText,
      ui("hud", ".ir-quota-stamp").checkVisibility()];
  }, item);
  assert.match(reading[0], /\d/); assert.doesNotMatch(reading[0], /%/);
  assert.doesNotMatch(reading[1], /占总窗口/); assert.deepEqual(reading.slice(2), ["19,632.08", false]);
}, { preferences: { context: true }, paired: true, large: true, composition: true }));

test("Edge keeps Antigravity quota during refresh, failure, reconnect and reload and fits usage cards in one view", { timeout }, t => withChat(t, async (page, fixture) => {
  const now = Date.now(), checkedAt = new Date(now - 125000).toISOString();
  const source = fixture.quotas.demo_secondary;
  source.checkedAt = checkedAt;
  const ends = source.pools.gemini.windows;
  for (const item of ends) item.resetsAt = new Date(now + (item.kind === "week" ? 4 * 86400000 : 4 * 3600000)).toISOString();
  fixture.detail.projection.providerTurns.push({ ...fixture.detail.projection.providerTurns[0], id: "turn-two", ordinal: 2, startedAt: 2500, completedAt: 3500 });
  await page.evaluate(() => { choose("demo_secondary", "gemini-fast"); fixtureShellRevision++; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")); });
  await page.waitFor("仪表栏已切换到 AGY 周额度", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%");
  await page.click(hud, "hud");
  // The initial frame already shows 43%, before the timestamped view arrives.
  await page.waitFor("已接收所选账号本次带时间的读数", at =>
    JSON.parse(localStorage.getItem("irisrail.quotas.cache.v1"))?.a?.demo_secondary?.checkedAt === at, checkedAt);
  assert.deepEqual(await page.evaluate(() => {
    const tabs = ui("hud", ".ir-pool-tabs").getBoundingClientRect(), stamp = ui("hud", ".ir-quota-stamp");
    const box = stamp.getBoundingClientRect(), plan = ui("hud", ".ir-quota-heading strong").getBoundingClientRect();
    return [stamp.textContent, stamp.title, box.left >= plan.right && box.top < plan.bottom && box.bottom <= tabs.top];
  }), ["2 分钟前更新", checkedAt, true]);
  const measured = await page.evaluate(() => {
    const detail = ui("hud", ".ir-detail");
    const cards = [...detail.querySelectorAll(".ir-quota-window")].map(node => node.getBoundingClientRect());
    return { width: detail.offsetWidth, height: detail.offsetHeight, noOverflow: detail.scrollHeight <= detail.clientHeight + 1,
      heights: cards.map(box => box.top), widths: cards.map(box => box.width),
      spark: detail.querySelector(".ir-spark")?.getBoundingClientRect().height, stats: detail.querySelectorAll(".ir-token-grid > div").length, sections: [...detail.querySelectorAll(".ir-metric-section")].map(node => node.offsetHeight) };
  });
  assert.equal(measured.width, 440);
  assert.ok(measured.noOverflow && measured.height <= 704, JSON.stringify(measured));
  assert.deepEqual(measured.heights, [measured.heights[0], measured.heights[0]]);
  assert.deepEqual(measured.widths, [measured.widths[0], measured.widths[0]]);
  assert.ok(measured.spark > 0, "the idle throughput chart is visible beside the quota readings");
  assert.equal(measured.stats, 4);
  const refreshing = Promise.withResolvers();
  t.after(refreshing.resolve);
  fixture.control.refreshQuota = async () => {
    await refreshing.promise;
    fixture.quotas.demo_secondary = { instanceId: "demo_secondary", driver: source.driver, quotaScope: source.quotaScope, status: "unavailable" };
  };
  await page.click('[aria-label="刷新配额"]', "hud");
  await page.waitFor("后台刷新保留原百分比", () => ui("hud", ".ir-quota-banner").innerText.includes("正在同步最新额度") && ui("hud", '.ir-hud [data-part=week]').textContent === "周43%");
  refreshing.resolve();
  await page.waitFor("读取失败显示上次可信读数和重试", () => ui("hud", ".ir-quota-banner").innerText.includes("本次额度读取失败") &&
    ui("hud", ".ir-quota-stamp").textContent === "上次读数 · 2 分钟前更新" && ui("hud", ".ir-quota-card .ir-source").hidden &&
    ui("hud", ".ir-quota-banner button").innerText === "重试" && ui("hud", ".ir-hud .ir-stale-dot") && ui("hud", '.ir-hud [data-part=week]').textContent === "周43%");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.quotas.cache.v1")).a.demo_secondary.checkedAt), checkedAt);
  await page.evaluate(() => {
    fixtureOffline = true; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("守护离线只显示重连和上次读数", () => ui("hud", ".ir-quota-banner").innerText === "正在重连本机 T3" &&
    ui("hud", '.ir-hud [data-part=week]').textContent === "周43%" && ui("notices", ".ir-notice").hidden);
  await page.evaluate(async () => {
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:dispose"));
    const script = document.createElement("script");
    script.src = "/runtime.js";
    await new Promise(resolve => { script.onload = resolve; document.head.append(script); });
  });
  await page.waitFor("脚本重装从 localStorage 恢复", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%" &&
    ui("hud", ".ir-hud .ir-stale-dot"));
  fixture.quotas.demo_secondary = { ...source, checkedAt: new Date().toISOString() };
  await page.evaluate(() => { fixtureOffline = false; fixtureShellRevision++; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")); });
  await page.click(hud, "hud");
  await page.waitFor("自动恢复后刷新提示和旧读数标记均消失", () => ui("hud", ".ir-quota-banner").hidden &&
    !ui("hud", ".ir-hud .ir-stale-dot") && ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%");
}, { paired: true }));

test("Edge waits for a scoped Antigravity reading across upgrade, old daemon responses and provider failure", { timeout }, t => withChat(t, async (page, fixture) => {
  const id = "demo_secondary", source = fixture.quotas[id];
  await page.evaluate(() => choose("demo_secondary", "gemini-fast"));
  await page.waitFor("旧版升级夹具已准备", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%");
  await page.evaluate(async () => {
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:dispose"));
    fixtureOffline = true;
    const key = "irisrail.quotas.cache.v1", cached = JSON.parse(localStorage.getItem(key));
    const legacy = cached.a.demo_secondary;
    delete legacy.quotaScope; delete legacy.driver;
    legacy.pools.gemini.windows[0].remainingPercent = 99;
    localStorage.setItem(key, JSON.stringify(cached));
    const script = document.createElement("script");
    script.src = "/runtime.js";
    await new Promise(resolve => { script.onload = resolve; document.head.append(script); });
  });
  const unconfirmed = () => ui("hud", '.ir-hud [data-part="quota-status"]')?.textContent === "额度待确认" &&
    !ui("hud", '.ir-hud [data-part="week"]') && !ui("hud", ".ir-quota-window");
  await page.waitFor("离线升级不展示旧余额", unconfirmed);
  await page.click(hud, "hud");
  await page.waitFor("卡内区分重连与未核实额度", () => ui("hud", ".ir-quota-banner").innerText === "正在重连本机 T3" &&
    ui("hud", ".ir-quota-body .ir-note").textContent === "额度待确认");
  const { quotaScope, ...legacy } = source;
  fixture.quotas[id] = legacy;
  await page.evaluate(() => { fixtureOffline = false; fixtureShellRevision++; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")); });
  await page.waitFor("旧守护即使返回成功也不显示百分比", () => ui("hud", ".ir-quota-banner").hidden &&
    ui("hud", ".ir-quota-body .ir-note")?.textContent === "额度待确认" && !ui("hud", ".ir-quota-window"));
  fixture.quotas[id] = { instanceId: id, driver: source.driver, quotaScope, status: "unavailable" };
  await page.evaluate(triggerRevision);
  await page.waitFor("首次可信读取失败时可重试", () => {
    const banner = ui("hud", ".ir-quota-banner"), retry = banner.querySelector('[aria-label="重试"]');
    return banner.querySelector("span").innerText === "本次额度读取失败" && retry.checkVisibility() && !retry.disabled &&
      ui("hud", ".ir-quota-body .ir-note")?.textContent === "额度待确认" && !ui("hud", '.ir-hud [data-part="week"]');
  });
  fixture.control.refreshQuota = () => { fixture.quotas[id] = { ...source, checkedAt: new Date().toISOString() }; };
  await page.click('[aria-label="重试"]', "hud");
  await page.waitFor("首次可信余额写入并清除警告", () => ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%" &&
    ui("hud", ".ir-quota-banner").hidden && !ui("hud", ".ir-hud .ir-stale-dot") &&
    JSON.parse(localStorage.getItem("irisrail.quotas.cache.v1")).a.demo_secondary.quotaScope === "fixture-demo_secondary");
  await page.evaluate(() => {
    const request = fixtureDesktop.request;
    fixtureDesktop.request = function (path, ...args) {
      if (path !== "refresh-quota") return request(path, ...args);
      this.request = request;
      return Promise.reject(new Error("fixture refresh transport unavailable"));
    };
  });
  await page.click('[aria-label="刷新配额"]', "hud");
  await page.waitFor("手动刷新传输失败保留可信读数", () => ui("hud", ".ir-quota-banner").innerText.includes("读取失败") &&
    ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%");
  fixture.quotas[id] = { ...source, checkedAt: new Date().toISOString() };
  await page.evaluate(triggerRevision);
  await page.waitFor("自动读取成功后清除手动刷新的失败状态", () => ui("hud", ".ir-quota-banner").hidden &&
    !ui("hud", ".ir-hud .ir-stale-dot") && ui("hud", '.ir-hud [data-part="week"]')?.textContent === "周43%");
}, { paired: true }));

test("Edge summarizes 23 children with four requests at a time, caches empty details and shows pending work on the parent", { timeout }, t => withChat(t, async (page, fixture) => {
  const parent = fixture.data.threads[0], children = fixture.data.threads.slice(1);
  const now = Date.now(), account = fixture.quotas.demo_secondary;
  account.checkedAt = new Date(now - 60000).toISOString();
  for (const window of account.pools.gemini.windows) window.resetsAt = new Date(now + (window.kind === "weekly" ? 4 * 86400000 : 4 * 3600000)).toISOString();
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
  await page.evaluate(relationQueries);
  await page.evaluate(() => choose("demo_secondary", "gemini-fast"));
  await page.evaluate(triggerRevision);
  await page.waitFor("有效的 Antigravity 配额双窗口", () => ui("hud", '.ir-hud [data-part=week]')?.textContent === "周43%");
  await page.waitFor("父行只标一项运行中，待答复留在清单", () => linksFor()?.querySelector('[data-related="jobs"]')?.textContent === "子任务 23 运行中 1" &&
    !linksFor().querySelector(".ir-rel-list"));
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

    return { labels: rows.map(row => row.querySelector(".ir-kv-label").textContent),
      top: rows.map(row => row.getBoundingClientRect().top),
      right: values.map(value => value.getBoundingClientRect().right),
      sizes: [...sections, ...values].map(node => [getComputedStyle(node).fontSize, getComputedStyle(node).fontWeight]),
      actions: [...panel.querySelectorAll(".ir-detail-head button")].map(button => button.getAttribute("aria-label")),
      quotaCards: panel.querySelectorAll(".ir-quota-window").length, spark: panel.querySelector(".ir-spark")?.getBoundingClientRect().height,
      noOverflow: panel.scrollHeight <= panel.clientHeight + 1, height: panel.offsetHeight, scrollHeight: panel.scrollHeight };
  });
  assert.deepEqual(layout.labels, ["当前模型", "缓存命中", "关联子任务（23）"]);
  assert.ok(layout.top[0] < layout.top[1] && layout.top[1] < layout.top[2]);
  assert.ok(layout.right.every(right => Math.abs(right - layout.right[0]) < 1), JSON.stringify(layout));
  assert.ok(layout.sizes.every(([size, weight]) => size === "12.5px" && weight === "600"));
  assert.deepEqual(layout.actions, ["刷新配额", "打开设置"]);
  assert.equal(layout.quotaCards, 2);
  assert.ok(layout.spark > 0, "the idle throughput chart is visible with the child usage totals");
  assert.ok(layout.noOverflow && layout.height <= 704, JSON.stringify(layout));
  assert.equal(peak, 4);
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId.startsWith("usage-")).length, 23);
  await page.press("Escape"); await page.click(hud, "hud");
  assert.equal(fixture.views.filter(view => view.detailOnly && view.threadId.startsWith("usage-")).length, 23);
  Object.assign(children[22], { status: "completed" });
  delete children[21].pendingRuntimeRequest;
  fixture.data.snapshotSequence++;
  await page.evaluate(triggerRevision);
  await page.waitFor("全部完成后清除待处理提示", () => linksFor()?.querySelector('[data-related="jobs"]')?.textContent === "子任务 23" && !linksFor().querySelector(".ir-rel-list"));
}, { paired: true, threads: base => Array.from({ length: 23 }, (_, index) => formalChild(base, `usage-${index}`, base.id, { createdAt: 100 + index })) }));

test("Edge hot-switches language and HUD quota period and exports clean Markdown from a native row menu", { timeout }, t => withChat(t, async (page, fixture) => {
  fixture.control.history = { projection: { thread: { id: "thread:1", title: "Fixture history" },
    messages: [{ role: "user", createdAt: "2026-11-30T09:00:00Z", content: "Question" },
      { role: "assistant", content: "```js\nconsole.log('history')\n```" }] } };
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
  await selectLanguage(page, "modal", "en");
  await page.waitFor("英文选项和 HUD 热更新", () => ui("modal", '[aria-label="Privacy & maintenance"]') &&
    ui("hud", '.ir-detail[aria-label="Usage details"]') && ui("hud", ".ir-hud").textContent.includes("Week"));
  assert.deepEqual(await page.evaluate(() => {
    const panel = ui("hud", ".ir-detail");
    return [panel.querySelector('[data-usage-fold="overview"] .ir-metric-title strong').innerText,
      ...[...panel.querySelectorAll(".ir-kv-label")].map(node => node.textContent),
      ...[...panel.querySelectorAll(".ir-threshold")].map(node => node.getAttribute("aria-label"))];
  }), ["Conversation overview", "Current model", "Cache hit rate", "Compaction guide 65%", "Auto-compaction threshold 80%"]);
  await page.click('[aria-label="Subscription quota"]', "modal");
  await page.click('[aria-label="Auto Alert"]', "modal");
  assert.ok(await page.evaluate(() => ui("hud", ".ir-hud [data-part=week]") && !ui("hud", ".ir-hud [data-part=five]")));
  await page.click('[aria-label="Privacy & maintenance"]', "modal");
  assert.match(await page.evaluate(() => ui("modal", '[role=tabpanel]:not([hidden])').innerText), /Local maintenance is available on desktop/);
  await page.click('[aria-label="Sidebar"]', "modal");
  for (const label of ["Append Iris actions", "Drag to reorder"]) {
    assert.ok(await page.evaluate(label => ui("modal", `[role="switch"][aria-label="${label}"]`), label));
  }
  assert.deepEqual(await page.evaluate(() => ["archive", "unread"].map(id => ui("modal", `[data-pick="${id}"]`).getAttribute("aria-label"))),
    ["Archive conversation", "Mark unread"]);
  assert.deepEqual(await page.evaluate(() => [...ui("modal", '[role="radiogroup"][aria-label="Row actions"]').querySelectorAll('[role="radio"]')]
    .map(button => [button.getAttribute("aria-label"), button.getAttribute("aria-checked")])), [["Hide", "false"], ["Icons + ⋯", "true"]]);
  assert.ok(await page.evaluate(() => !ui("modal", '[role=switch][aria-label="Export Markdown"]') &&
    ui("modal", '[data-pick=export]').getAttribute("aria-label") === "Export Markdown"));
  await page.click('[aria-label="Privacy & maintenance"]', "modal");
  await page.press("Escape"); await page.press("Escape");
  await page.contextmenu("#live [data-sidebar-row]");
  await page.waitFor("原生菜单末尾追加英文导出", () => [...document.querySelectorAll("[data-irisrail-menu] button")].some(button => button.textContent === "Export Markdown"));
  const exportIndex = await page.evaluate(() => [...document.querySelectorAll("[data-irisrail-menu] button")]
    .findIndex(button => button.textContent === "Export Markdown"));
  await page.click(`[data-irisrail-menu] button:nth-child(${exportIndex + 1})`);
  await page.waitFor("关闭原生菜单", () => !document.querySelector('[role="menu"]'));
  await page.waitFor("读取完再选择保存位置", () => ui("export", "dialog")?.open && ui("export", '[aria-label="Choose save location…"]:enabled') &&
    ui("export", ".ir-export-file").textContent === "Fixture history.md" && ui("export", "[role=status]").textContent === "2 messages");
  await page.press("Escape");
  await page.click("#go-settings");
  await page.waitFor("外观页显示英文设置", () => ui("settings", '[aria-label="Privacy & maintenance"]'));
  await selectLanguage(page, "settings", "zh");
  await page.waitFor("切回中文时即时更新两个设置入口", () => ui("settings", '[aria-label="隐私与维护"]') &&
    ui("modal", '[aria-label="隐私与维护"][aria-selected=true]'));
  await page.click("#go-chat");
  await page.waitFor("返回会话后 HUD 保持中文", () => ui("hud", '.ir-detail[aria-label="用量明细"]') && ui("hud", ".ir-hud").textContent.includes("周"));
}, { mv3: true }));

test("Edge exports visible unpaired messages with fenced code when full history is unavailable", { timeout }, t => withChat(t, async page => {
  await page.enableDownloads();
  await page.evaluate(() => {
    window.showSaveFilePicker = undefined;
    document.querySelector("#timeline-sentinel").innerHTML = '<article data-message-id="first" data-message-role="assistant" data-created-at="2026-11-30T09:00:00Z">' +
      '<p>Visible answer</p><pre><code class="language-js">console.log(42);</code><button>Copy code</button></pre></article>';
  });
  await page.hover("#live [data-sidebar-row]");
  await clickRowAction(page, moreAction);
  await clickRowControl(page, '[role="menu"] [data-command="export"]');
  await page.waitFor("可见范围和下载按钮", () => ui("export", "[role=status]")?.textContent === "仅导出当前可见消息");
  await page.click('[aria-label="下载 Markdown"]', "export");
  const markdown = await page.downloaded("会话 thread-1.md");
  assert.match(markdown, /## Assistant · 2026-11-30T09:00:00.000Z\n\nVisible answer/);
  assert.ok(markdown.includes("```js\nconsole.log(42);\n```"));
  assert.doesNotMatch(markdown, /Copy code/);
}, { preferences: { menuActions: ["export"] }, rightPanel: true }));

test("desktop menu export handles a replaced row, cancellation, write failure and confirmed file contents", { timeout }, t => withChat(t, async (page, fixture) => {
  fixture.control.history = { projection: { thread: { id: "thread:1", title: "Demo: release" }, messages: [
    { role: "user", text: "Question" }, { role: "assistant", text: "```js\nconsole.log('demo')\n```" }
  ] } };
  await installHostMenu(page, true);
  await page.evaluate(() => {
    window.pickMode = "cancel";
    window.showSaveFilePicker = async options => {
      if (!navigator.userActivation.isActive || options.suggestedName !== "Demo- release.md") throw new Error("invalid picker request");
      if (pickMode === "cancel") throw new DOMException("Cancelled", "AbortError");
      if (pickMode === "error") return { createWritable: async () => { throw new Error("write unavailable"); } };
      const folder = await navigator.storage.getDirectory();
      return folder.getFileHandle("chosen-location.md", { create: true });
    };
  });
  const open = async () => {
    await page.contextmenu("#live [data-sidebar-row]");
    await page.evaluate(() => chooseItem("irisrail-export"));
    await page.waitFor("选择文件位置前可见导出窗口", () => ui("export", '[aria-label="选择保存位置…"]:enabled'));
  };
  await page.contextmenu("#live [data-sidebar-row]");
  await page.evaluate(() => {
    const row = document.getElementById("live"), next = row.cloneNode(true);
    for (const host of next.querySelectorAll("[data-irisrail-host]")) host.remove();
    row.replaceWith(next);
    chooseItem("irisrail-export");
  });
  await page.waitFor("原生菜单返回时仍导出原会话", () => ui("export", ".ir-export-file")?.textContent === "Demo- release.md");
  await page.click('[aria-label="选择保存位置…"]', "export");
  await page.waitFor("取消后退出且没有文件", async () => {
    const files = await navigator.storage.getDirectory();
    return !ui("export", "dialog") && (await Array.fromAsync(files.keys())).length === 0;
  });
  await page.evaluate(() => { window.pickMode = "error"; });
  await open(); await page.click('[aria-label="选择保存位置…"]', "export");
  await page.waitFor("保存失败时原地重试", () => ui("export", "[role=status]")?.textContent.includes("保存失败") && ui("export", "button:last-child:enabled"));
  await page.evaluate(() => { window.pickMode = "file"; });
  await page.click('[aria-label="选择保存位置…"]', "export");
  await page.waitFor("写入完成才提示成功", () => !ui("export", "dialog") && ui("notices", ".ir-notice")?.textContent.includes("Markdown 已保存"));
  assert.equal(await page.evaluate(async () => {
    const folder = await navigator.storage.getDirectory();
    return (await (await folder.getFileHandle("chosen-location.md")).getFile()).text();
  }), "# Demo: release\n\n## User\n\nQuestion\n\n## Assistant\n\n```js\nconsole.log('demo')\n```\n");
}, { paired: true }));

test("a stopped Web thread cannot acquire an unread shortcut absent from the native menu", { timeout }, t => withChat(t, async page => {
  await installHostMenu(page, false);
  await page.evaluate(() => { window.hostItems = hostItems.filter(item => item.id !== "mark-unread"); });
  await page.contextmenu("#live [data-sidebar-row]");
  assert.ok(await page.evaluate(() => !lastMenu.items.some(item => item.id === "irisrail-unread")));
  assert.ok(await page.evaluate(() => ui("row", '[data-action="unread"]').disabled));
}, { mv3: true, initialRowState: "idle", threads: base => { base.status = "interrupted"; return []; } }));
