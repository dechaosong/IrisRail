import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";

async function openPicker(page) {
  await page.click(".ir-menu-trigger", "modal");
  await page.waitFor("subscription picker on screen", () =>
    ui("modal", ".ir-menu-picker").checkVisibility({ visibilityProperty: true }));
}

test("the desktop settings let the user choose any combination without granting usage access", t => withChat(t, async (page, f) => {
  await page.evaluate(() => {
    window.menuReports = [];
    const { status, request } = fixtureDesktop;
    fixtureDesktop.status = () => ({ ...status(), menuBar: true, usageOptions: { localUsage: false } });
    fixtureDesktop.request = async (path, body, signal) => {
      if (path === "menu-bar") { menuReports.push(body); return {}; }
      if (path === "usage-options") throw Error("unexpected permission change");
      return request(path, body, signal);
    };
  });
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[aria-label="本机连接"]', "modal");
  const click = key => page.click("[data-setting=" + key + "]", "modal");
  const last = () => page.evaluate(() => menuReports.at(-1));
  assert.equal(await last(), undefined);
  await click("menuBar");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-settings-head strong").textContent), "Iris");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-flower-label").textContent), "鸢尾花图标");
  assert.ok("five" in await last() && "week" in await last());
  const preference = key => page.evaluate(k => JSON.parse(localStorage.getItem("irisrail.settings.v1"))[k], key);
  assert.equal(await preference("menuMark"), "static");
  assert.equal(await preference("menuInterval"), 5);
  for (const minutes of [1, 2, 5, 10]) {
    await page.click('.ir-menu-display button[aria-label="' + minutes + ' 分钟"]', "modal");
    assert.equal(await preference("menuInterval"), minutes);
  }
  await page.click('.ir-menu-display [aria-label="隐藏"]', "modal");
  assert.equal((await last()).hideMark, true);
  await page.click('.ir-menu-display [aria-label="静态"]', "modal");
  assert.equal(await preference("menuMark"), "static");
  assert.equal("hideMark" in await last(), false);
  const state = async patch => {
    Object.assign(f.data.threads[0], patch);
    f.data.snapshotSequence++; f.detail.snapshotSequence++;
    await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  };
  await state({ status: "running", activeRunId: "current", latestRunId: "current" });
  assert.equal((await last()).active, undefined);
  await page.click('.ir-menu-display [aria-label="动态"]', "modal");
  assert.equal(await preference("menuMark"), "dynamic");
  await page.waitFor("the active conversation animates only on request", () => menuReports.at(-1).active === true);
  await state({ pendingRuntimeRequest: { id: "wait", kind: "user_input" } });
  await page.waitFor("waiting for input stops motion", () => !menuReports.at(-1).active);
  await state({ pendingRuntimeRequest: null });
  await page.waitFor("working resumes motion", () => menuReports.at(-1).active === true);
  await state({ status: "completed", activeRunId: null });
  await page.waitFor("the finished conversation rests", () => !menuReports.at(-1).active);
  await click("menuTokens");
  assert.equal((await last()).tokens, "off");
  assert.match(await page.evaluate(() => ui("modal", ".ir-menu-display").innerText), /本机 Token 与模型/);
  await page.click('[aria-label="打开统计选项"]', "modal");
  await page.waitFor("本机统计单独授权", () => {
    const local = ui("modal", '[data-feature="localUsage"]');
    return local?.offsetWidth && local.getAttribute("aria-checked") === "false";
  });
  await page.click('[aria-label="本机连接"]', "modal");
  await click("menuWeek"); await click("menuTokens");
  assert.equal("week" in await last(), false); assert.equal("five" in await last(), true);
  await click("menuFive");
  assert.deepEqual(Object.keys(await last()).sort(), ["enabled", "english", "focused", "used"]);
  await click("menuBar");
  assert.deepEqual(await last(), { enabled: false });
  assert.equal(await page.evaluate(() => ui("modal", ".ir-menu-display").hidden), true);
}, { paired: true }));

test("menu sources select two Codex accounts and separate AGY pools without changing the composer quota", t => withChat(t, async (page, fixture) => {
  const primary = fixture.quotas["demo-primary"];
  Object.assign(primary, { driver: "codex", quotaScope: "fixture-a", label: "Personal", checkedAt: new Date().toISOString() });
  fixture.quotas.second = { ...primary, instanceId: "second", quotaScope: "fixture-b", label: "Work" };
  fixture.quotas.demo_secondary.checkedAt = primary.checkedAt;
  delete fixture.quotas.antigravity;
  delete fixture.quotas.cold;
  await page.evaluate(() => {
    window.menuReports = [];
    const { status, request } = fixtureDesktop;
    fixtureDesktop.status = () => ({ ...status(), menuBar: true });
    fixtureDesktop.request = async (path, body, signal) => {
      if (path === "menu-bar") { menuReports.push(body); return {}; }
      return request(path, body, signal);
    };
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[aria-label="本机连接"]', "modal");
  await page.click("[data-setting=menuBar]", "modal");
  await openPicker(page);
  await page.waitFor("two accounts and both pools", () => {
    const list = ui("modal", ".ir-menu-sources");
    return list.textContent.includes("Work") && list.textContent.includes("Claude / GPT");
  });
  const names = () => page.evaluate(() => [...ui("modal", ".ir-menu-sources").querySelectorAll(".ir-menu-name")]
    .map(n => [n.firstChild.textContent, n.lastChild.textContent]));
  const available = await names();
  assert.deepEqual(available.filter(([name]) => name === "Codex"), [["Codex", "Personal"], ["Codex", "Work"]]);
  assert.ok(available.some(([name]) => name === "AGY · Gemini") && available.some(([name]) => name === "AGY · Claude / GPT"));
  assert.doesNotMatch(available.flat().join(" "), /Remote Gateway|sample-proxy/);
  const row = name => ".ir-menu-account:nth-child(" + (available.findIndex(labels => labels.includes(name)) + 1) + ") ";
  for (const name of ["Work", "AGY · Gemini", "AGY · Claude / GPT", "Personal"]) {
    await page.click(row(name) + ".ir-check", "modal");
  }
  assert.deepEqual((await names()).filter(([name]) => name.startsWith("Codex")), [["Codex 1", "Personal"], ["Codex 2", "Work"]]);
  const last = () => page.evaluate(() => menuReports.at(-1));
  const report = await last();
  assert.deepEqual(report.sources.map(r => [r.brand, r.number, r.pool, r.five?.remaining, r.week?.remaining]),
    [["codex", 2, "default", undefined, 89], ["antigravity", 0, "gemini", 63, 43],
      ["antigravity", 0, "claude-gpt", 20, 5], ["codex", 1, "default", undefined, 89]]);
  assert.doesNotMatch(JSON.stringify(report), /Personal|Work|fixture-|demo-primary|demo_secondary/);
  const first = row("Work");
  await page.click(first + ".ir-menu-values button:first-child", "modal");
  assert.equal("five" in (await last()).sources[0], false);
  assert.equal((await last()).sources[1].five.remaining, 63);
  await page.click(first + ".ir-menu-values button:last-child", "modal");
  assert.deepEqual((await last()).sources[0], { brand: "codex", number: 2, pool: "default" });
  // Closing the editor or resizing the window moves the picker in ResizeObserver.
  // Let it reposition before measuring the next pointer target.
  const settlePicker = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  const rename = () => page.click(first + ".ir-menu-rename", "modal");
  const type = text => page.send("Input.insertText", { text });
  await rename();
  await type("长".repeat(17));
  await page.press("Enter");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-menu-editor input").getAttribute("aria-invalid")), "true");
  await page.press("Escape");
  assert.ok(await page.evaluate(() => ui("modal", ".ir-menu-picker").matches(":popover-open") && !ui("modal", ".ir-menu-editor")));
  assert.equal((await last()).sources[0].alias, undefined);
  await settlePicker();
  await rename();
  await type(" 主力 ");
  await page.press("Enter");
  assert.deepEqual((await last()).sources[0], { brand: "codex", number: 2, pool: "default", alias: "主力" });
  assert.doesNotMatch(JSON.stringify(await last()), /Personal|Work|fixture-|demo-primary|demo_secondary/);
  assert.deepEqual((await names()).slice(0, 2), [["Codex", "Personal"], ["主力", "Work"]]);
  await settlePicker();
  await page.click(first + ".ir-menu-values button:first-child", "modal");
  assert.equal((await last()).sources[0].alias, "主力");
  await page.click(first + ".ir-menu-values button:first-child", "modal");
  await page.press("Escape");
  await page.waitFor("only the subscription picker is dismissed", () => !ui("modal", ".ir-menu-picker").matches(":popover-open") &&
    ui("modal", "dialog").open);
  await page.click('[data-setting="menuLabels"]', "modal");
  assert.equal((await last()).labels, false);
  await page.click('.ir-menu-display [aria-label="已用"]', "modal");
  assert.equal((await last()).used, true);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).quotaMode), "remaining");
  await page.click('.ir-menu-display [aria-label="跟随当前模型"]', "modal");
  assert.equal((await last()).week.remaining, 89);
  assert.equal(await page.evaluate(() => ui("modal", ".ir-menu-sources").childElementCount), 0);
  await openPicker(page);
  assert.equal((await last()).sources.length, 4);
  assert.deepEqual((await names())[1], ["主力", "Work"]);
  await rename();
  assert.equal(await page.evaluate(() => ui("modal", ".ir-menu-editor input").value), "主力");
  for (const width of [320, 540, 1030]) {
    await page.resize(width);
    await settlePicker();
    assert.equal(await page.evaluate(() => {
      const node = ui("modal", ".ir-menu-display");
      return node.scrollWidth - node.clientWidth;
    }), 0);
    assert.equal(await page.evaluate(() => {
      const node = ui("modal", ".ir-menu-picker");
      return node.scrollWidth - node.clientWidth;
    }), 0);
  }
  await type(" ");
  await page.click(".ir-menu-editor .ir-button:last-of-type", "modal");
  assert.deepEqual((await last()).sources[0], { brand: "codex", number: 2, pool: "default" });
  assert.deepEqual((await names())[1], ["Codex 2", "Work"]);
  assert.equal(await page.evaluate(() => ui("modal", ".ir-menu-picker").matches(":popover-open")), true);
  await page.press("Escape");
  await page.click("[data-setting=menuBar]", "modal");
  assert.deepEqual(await last(), { enabled: false });
}, { paired: true }));

test("a verified AGY menu pin survives credential renewal in the picker and never moves to another login", t => withChat(t, async (page, f) => {
  const agy = f.quotas.demo_secondary;
  Object.assign(agy, { menuScope: "agy:stable", checkedAt: new Date().toISOString() });
  delete f.quotas.antigravity;
  delete f.quotas.cold;
  await page.evaluate(() => {
    window.menuReports = [];
    const { status, request } = fixtureDesktop;
    fixtureDesktop.status = () => ({ ...status(), menuBar: true });
    fixtureDesktop.request = async (path, ...args) => {
      if (path === "menu-bar") { menuReports.push(args[0]); return {}; }
      return request(path, ...args);
    };
  });
  const refresh = () => page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).menuSources);
  await refresh();
  await page.waitFor("the verified old pin migrates", () =>
    JSON.parse(localStorage.getItem("irisrail.settings.v1")).menuSources[0].scope === "agy:stable");
  const pins = await stored();
  assert.deepEqual(pins, [{ environment: "a", instance: "demo_secondary", scope: "agy:stable",
    brand: "antigravity", pool: "gemini", alias: "主力", five: false, week: true }]);
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[aria-label="本机连接"]', "modal");
  await page.click("[data-setting=menuBar]", "modal");
  await openPicker(page);
  await page.waitFor("old reading", () => menuReports.at(-1)?.sources?.[0]?.week?.remaining === 43);
  await page.evaluate(() => { fixtureConnecting = true; menuReports.length = 0; });
  await refresh();
  await page.waitFor("reconnecting keeps the pinned weekly reading", () =>
    menuReports.at(-1)?.sources?.[0]?.week?.remaining === 43 && menuReports.at(-1).sources[0].week.stale);
  assert.ok(await page.evaluate(() => menuReports.every(report => report.sources[0].week?.remaining === 43)));
  await page.evaluate(() => { fixtureConnecting = false; fixtureGeneration = "renewed"; });
  agy.quotaScope = "renewed";
  Object.assign(agy.pools.gemini.windows[0], { remainingPercent: 28, usedPercent: 72 });
  await refresh();
  await page.waitFor("updated weekly quota without reselecting", () => menuReports.at(-1)?.sources?.[0]?.week?.remaining === 28);
  const selected = () => page.evaluate(() => [...ui("modal", ".ir-menu-sources").querySelectorAll(".ir-menu-account:has(.ir-check:checked)")]
    .map(row => [row.querySelector(".ir-menu-name span").textContent, row.querySelector(".ir-menu-values button:last-child span:last-child").textContent,
      row.querySelector(".ir-menu-rename").hidden]));
  assert.deepEqual(await selected(), [["主力", "28%", false]]);
  assert.deepEqual(await stored(), pins);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(menuReports)), /agy:stable|demo_secondary|renewed/);
  agy.quotaScope = "changed";
  agy.menuScope = "agy:other";
  await refresh();
  await page.waitFor("replacement account stays unselected", () => menuReports.at(-1)?.sources?.[0]?.week === null);
  assert.deepEqual(await selected(), [["主力", "—", true]]);
  assert.deepEqual(await stored(), pins);
  agy.menuScope = "agy:stable";
  agy.quotaScope = "returned";
  await refresh();
  await page.waitFor("the verified login returns", () => menuReports.at(-1)?.sources?.[0]?.week?.remaining === 28);
  assert.deepEqual(await selected(), [["主力", "28%", false]]);
}, { paired: true, preferences: { menuFixed: true, menuSources: [
  { environment: "a", instance: "demo_secondary", scope: "fixture-demo_secondary",
    brand: "antigravity", pool: "gemini", alias: "主力", five: false, week: true }
] } }));

test("a missing subscription stays removable and the picker follows its trigger from the first frame", t => withChat(t, async (page, f) => {
  delete f.quotas.antigravity;
  delete f.quotas.cold;
  f.quotas.demo_secondary.checkedAt = new Date().toISOString();
  await page.evaluate(() => {
    window.menuErrors = [];
    window.addEventListener("error", event => menuErrors.push(event.message));
    const { status, request } = fixtureDesktop;
    fixtureDesktop.status = () => ({ ...status(), menuBar: true });
    fixtureDesktop.request = async (path, ...args) => path === "menu-bar" ? {} : request(path, ...args);
    document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click('[aria-label="本机连接"]', "modal");
  await page.click("[data-setting=menuBar]", "modal");
  await page.evaluate(() => {
    const button = ui("modal", ".ir-menu-trigger"), picker = ui("modal", ".ir-menu-picker");
    button.scrollIntoView({ block: "center" });
    window.pickerPosition = () => {
      const p = picker.getBoundingClientRect(), b = button.getBoundingClientRect();
      return { right: p.right, bottom: p.bottom, left: p.left, top: p.top, buttonTop: b.top,
        above: b.top - p.bottom, below: p.top - b.bottom, edge: p.right - b.right, width: innerWidth, height: innerHeight };
    };
    picker.addEventListener("beforetoggle", () => requestAnimationFrame(() => { window.firstFrame = pickerPosition(); }), { once: true });
  });
  const position = () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return pickerPosition();
  });
  function anchored(p) {
    assert.ok(p.left >= 5 && p.top >= 5 && p.right <= p.width - 5 && p.bottom <= p.height - 5, JSON.stringify(p));
    assert.ok(Math.abs(p.above - 6) < 1 || Math.abs(p.below - 6) < 1, JSON.stringify(p));
    if (p.width > 500) assert.ok(Math.abs(p.edge) < 1, JSON.stringify(p));
  }
  await openPicker(page);
  const initial = await position();
  anchored(await page.evaluate(() => firstFrame));
  anchored(initial);
  await page.evaluate(() => {
    const parent = ui("modal", ".ir-menu-trigger").closest(".ir-settings-page");
    parent.scrollTop += parent.scrollTop > 30 ? -24 : 24;
  });
  const scrolled = await position();
  assert.notEqual(scrolled.buttonTop, initial.buttonTop);
  anchored(scrolled);
  await page.resize(320);
  anchored(await position());
  await page.resize(920);
  anchored(await position());
  const missing = ".ir-menu-account:last-child";
  assert.deepEqual(await page.evaluate(selector => {
    const row = ui("modal", selector);
    return [row.querySelector(".ir-check").checked, row.querySelector("small").textContent, row.querySelector(".ir-menu-rename").hidden,
      ...[...row.querySelectorAll(".ir-menu-values button")].map(b => b.disabled && b.lastChild.textContent)];
  }, missing), [true, "来源不可用，取消勾选可移除", true, "—", "—"]);
  await page.click(missing + " .ir-check", "modal");
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).menuSources), []);
  assert.equal(await page.evaluate(() => ui("modal", ".ir-menu-sources").querySelectorAll(".ir-check:checked").length), 0);
  await page.press("Escape");
  await openPicker(page);
  anchored(await position());
  assert.match(await page.evaluate(() => ui("modal", ".ir-menu-sources").textContent), /AGY · Gemini/);
  assert.doesNotMatch(await page.evaluate(() => ui("modal", ".ir-menu-sources").textContent), /旧订阅|来源不可用/);
  await page.evaluate(() => {
    const panel = ui("modal", ".ir-menu-trigger").closest(".ir-settings-page");
    panel.scrollTop = panel.scrollHeight;
  });
  await page.waitFor("scrolling past the trigger dismisses just the picker", () =>
    !ui("modal", ".ir-menu-picker").matches(":popover-open") && ui("modal", "dialog").open);
  assert.deepEqual(await page.evaluate(() => menuErrors), []);
}, { paired: true, preferences: { menuFixed: true, menuSources: [
  { environment: "a", brand: "antigravity", pool: "gemini", scope: "old", instance: "demo_secondary", alias: "旧订阅" }
] } }));
