import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withChat, selectLanguage } from "./browser-fixture.mjs";
import { temporary, quota } from "./fixtures.mjs";
import { quotaSource } from "../src/desktop/source.mjs";

test("Codex and Antigravity show each window's observation period, forecast and reading age", t => withChat(t, async (page, fixture) => {
  const observedAt = Date.now() - 120000, minute = 60000;
  const reset = (duration, elapsed) => new Date(observedAt + (duration - elapsed) * minute).toISOString();
  const primary = fixture.quotas["demo-primary"], agy = fixture.quotas.demo_secondary;
  primary.checkedAt = agy.checkedAt = new Date(observedAt).toISOString();
  Object.assign(primary.pools.default.windows[0], { usedPercent: 9, remainingPercent: 91, resetsAt: reset(10080, 30) });
  for (const window of agy.pools.gemini.windows) {
    window.resetsAt = window.kind === "weekly" ? reset(10080, 30) : reset(300, 45);
  }
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.click("button.ir-hud", "hud");
  await page.waitFor("Codex 周额度在早期显示观察截止时间和最近读数", () => ui("hud", ".ir-quota-pace")?.innerText.includes("观察至") &&
    ui("hud", ".ir-quota-line b")?.innerText.includes("91%") &&
    ui("hud", ".ir-quota-heading .ir-quota-stamp")?.innerText === "2 分钟前更新");
  await page.evaluate(() => choose("demo_secondary", "gemini-fast"));
  await page.waitFor("Antigravity 五小时额度已有预测，周额度仍在观察", () => {
    const forecasts = [...ui("hud", ".ir-quota-body").querySelectorAll(".ir-quota-pace")].map(node => node.innerText);
    return forecasts.length === 2 && /预计 .* 用完/.test(forecasts[0]) && forecasts[1].includes("观察至") &&
      ui("hud", ".ir-quota-heading .ir-quota-stamp")?.innerText === "2 分钟前更新";
  });
  await page.click('[aria-label="打开设置"]', "hud");
  await selectLanguage(page, "modal", "en");
  await page.press("Escape");
  await page.click(".ir-hud", "hud");
  await page.waitFor("英文展示预计耗尽和观察截止时间", () => {
    const body = ui("hud", ".ir-quota-body")?.textContent;
    return body?.includes("Runs out around") && body.includes("Observing until") &&
      ui("hud", ".ir-quota-heading .ir-quota-stamp")?.textContent === "Updated 2 minutes ago";
  });
  primary.pools.default.windows[0].resetsAt = reset(10080, 12 * 60);
  await page.evaluate(() => choose("demo-primary", "m1"));
  await page.waitFor("已过观察期的 Codex 周额度显示耗尽时间", () => ui("hud", ".ir-credit-value")?.checkVisibility() &&
    ui("hud", ".ir-quota-pace")?.textContent.includes("Runs out around"));
}, { paired: true }));

const quotaTab = '[role=tab][aria-label="套餐配额"]';
async function openQuota(page) {
  await page.waitFor("输入框仪表栏已挂载", () => ui("hud", ".ir-hud")?.checkVisibility());
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click(quotaTab, "modal");
}

async function openAppearanceQuota(page) {
  await page.click("#go-settings");
  await page.waitFor("外观页的配额标签已挂载", selector => ui("settings", selector)?.checkVisibility(), quotaTab);
  await page.click(quotaTab, "settings");
}

const agyInstance = '[data-account="demo_secondary"]';
const wakeup = `${agyInstance} .ir-wakeup`;
const geminiWeek = `${wakeup} [data-pool=gemini] [data-window=week]`;

function prepareWakeup(fixture) {
  const account = fixture.quotas.demo_secondary;
  account.checkedAt = new Date().toISOString();
  account.wakeup = { gemini: { week: false, five: false }, "claude-gpt": { week: false, five: false } };
  return account;
}

// Runs in Edge; used both inside the click dispatch and after a row is recreated.
function wakeupState(selector) {
  const toggle = ui("settings", selector), box = toggle.closest(".ir-wakeup");
  return {
    checked: toggle.ariaChecked, busy: toggle.ariaBusy === "true", locked: toggle.ariaDisabled === "true",
    message: box.querySelector("output").innerText,
    otherChecked: [...box.querySelectorAll("[data-window]")].filter(button => button !== toggle && button.ariaChecked === "true").length,
    otherBusy: [...box.querySelectorAll('[data-window][aria-busy=true]')].filter(button => button !== toggle).length
  };
}

const savingWeek = { checked: "true", busy: true, locked: true, message: "正在保存…", otherChecked: 0, otherBusy: 0 };

test("the paired AGY quota panel changes only the selected pool and window and retains errors", { timeout: 30000 }, t => withChat(t, async (page, fixture) => {
  const account = prepareWakeup(fixture);
  account.pools["claude-gpt"].windows = account.pools["claude-gpt"].windows.filter(item => item.id === "week");
  const writes = [], success = Promise.withResolvers(), failure = Promise.withResolvers();
  t.after(() => { success.resolve(); failure.resolve(); });
  fixture.control.configureWakeup = async target => {
    writes.push(target);
    if (writes.length > 1) { await failure.promise; return; }
    await success.promise;
    account.wakeup[target.pool][target.window] = target.enabled;
    account.wakeup[target.pool].status = "watching";
    return account;
  };
  await openAppearanceQuota(page);
  await page.click(`${wakeup} summary`, "settings");
  await page.waitFor("只展示本模型池实际可用的窗口", sel => {
    const box = ui("settings", sel);
    return box?.open && !box.querySelector('[data-pool="claude-gpt"] [data-window="five"]').checkVisibility() &&
      box.querySelector('[data-pool="gemini"] [data-window="five"]').checkVisibility();
  }, wakeup);
  assert.equal(await page.evaluate(() => ui("settings", '[data-account="demo-primary"] .ir-wakeup').checkVisibility()), false);
  assert.deepEqual(writes, []);
  await page.evaluate(sel => {
    const button = ui("settings", sel);
    button.addEventListener("click", event => {
      const box = button.closest(".ir-wakeup");
      window.wakeupClick = { checked: button.ariaChecked, busy: button.ariaBusy, locked: button.ariaDisabled,
        message: box.querySelector("output").innerText, ms: performance.now() - event.timeStamp, trusted: event.isTrusted };
    }, { once: true });
  }, geminiWeek);
  await page.click(geminiWeek, "settings");
  const { ms, ...immediate } = await page.evaluate(() => window.wakeupClick);
  assert.deepEqual(immediate, { checked: "true", busy: "true", locked: "true", message: "正在保存…", trusted: true });
  assert.deepEqual(await page.evaluate(wakeupState, geminiWeek), savingWeek);
  t.diagnostic(`Edge click to optimistic state and saving message: ${ms.toFixed(1)} ms (loopback fixture)`);
  await page.click('[aria-label="Codex"]', "settings");
  assert.equal(await page.evaluate(sel => !!ui("settings", sel), wakeup), false);
  await page.click('[aria-label="Antigravity"]', "settings");
  if (!await page.evaluate(sel => ui("settings", sel).open, wakeup)) await page.click(`${wakeup} summary`, "settings");
  assert.deepEqual(await page.evaluate(wakeupState, geminiWeek), savingWeek);
  await page.click(geminiWeek, "settings");
  success.resolve();
  await page.waitFor("周窗启用，短窗仍关闭", (sel, week) => ui("settings", week).ariaChecked === "true" &&
    ui("settings", week).ariaBusy !== "true" && ui("settings", `${sel} output`).textContent === "" &&
    ui("settings", `${sel} [data-pool=gemini] [data-window=five]`).ariaChecked === "false" &&
    ui("settings", `${sel} [data-pool=gemini] small`).textContent === "等待窗口到期", wakeup, geminiWeek);
  assert.deepEqual(writes[0], { environmentId: "a", generation: "fixture-first", instanceId: "demo_secondary", quotaScope: account.quotaScope,
    pool: "gemini", window: "week", enabled: true });
  await page.evaluate(sel => ui("settings", sel).focus(), geminiWeek);
  await page.press(" ");
  assert.deepEqual(await page.evaluate(wakeupState, geminiWeek), { ...savingWeek, checked: "false" });
  assert.ok(await page.evaluate(sel => ui("settings", sel).matches(":focus-visible"), geminiWeek));
  await page.press("Enter");
  failure.resolve();
  await page.waitFor("未保存时恢复服务端状态并提示", (sel, week) => ui("settings", `${sel} output`).innerText === "未保存，请刷新此账号后重试。" &&
    ui("settings", week).ariaChecked === "true" && ui("settings", week).ariaBusy !== "true" && ui("settings", week).ariaDisabled !== "true", wakeup, geminiWeek);
  assert.deepEqual(writes, [writes[0], { ...writes[0], enabled: false }]);
}, { paired: true }));

test("a second settings surface uses the pending decision and the acknowledged value while the account view catches up", t => withChat(t, async (page, fixture) => {
  const account = prepareWakeup(fixture), gate = Promise.withResolvers(), decisions = [];
  t.after(gate.resolve);
  fixture.control.configureWakeup = async target => {
    decisions.push(target.enabled);
    if (!target.enabled) return;
    await gate.promise;
    const saved = structuredClone(account);
    saved.wakeup.gemini.week = true;
    return saved; // The overview still returns the original account.
  };
  await openAppearanceQuota(page);
  await page.click(`${wakeup} summary`, "settings");
  await page.click(geminiWeek, "settings");
  await page.click("#go-chat");
  await openQuota(page);
  await page.waitFor("弹层接续同一账号的保存状态", sel => ui("modal", sel)?.ariaBusy === "true", geminiWeek);
  await page.click(`${wakeup} summary`, "modal");
  await page.click(geminiWeek, "modal");
  gate.resolve();
  await page.waitFor("旧读数仍显示本次已确认的选择", sel => {
    const button = ui("modal", sel);
    return button.ariaBusy === "false" && button.ariaChecked === "true";
  }, geminiWeek);
  await page.click(geminiWeek, "modal");
  await page.waitFor("关闭失败后恢复上次确认的开启状态", (sel, box) => ui("modal", sel).ariaChecked === "true" &&
    ui("modal", `${box} output`).textContent.includes("未保存"), geminiWeek, wakeup);
  assert.deepEqual(decisions, [true, false]);
  await page.click('[aria-label="Codex"]', "modal");
  await page.click('[aria-label="Antigravity"]', "modal");
  await page.click(`${wakeup} summary`, "modal");
  assert.ok(await page.evaluate((sel, box) => ui("modal", sel).ariaChecked === "true" &&
    ui("modal", `${box} output`).innerText.includes("未保存"), geminiWeek, wakeup));
}, { paired: true }));

test("AGY window labels, switch tracks and disclosure follow the settings layout in both themes", t => withChat(t, async (page, fixture) => {
  const account = prepareWakeup(fixture);
  account.wakeup.gemini.week = true;
  await openAppearanceQuota(page);
  await page.waitFor("额度窗口入口可见", sel => ui("settings", `${sel} summary`)?.checkVisibility(), wakeup);
  const closed = await page.evaluate(sel => {
    const summary = ui("settings", `${sel} summary`);
    summary.focus();
    return getComputedStyle(summary.querySelector("svg")).transform;
  }, wakeup);
  await page.press("Enter");
  await page.waitFor("回车展开窗口选项", sel => ui("settings", sel).open, wakeup);
  await page.press("Tab");
  assert.ok(await page.evaluate(sel => {
    const button = ui("settings", sel);
    return button.matches('button[role="switch"]:focus-visible') && parseFloat(getComputedStyle(button).outlineWidth) > 0;
  }, geminiWeek));
  for (const width of [1000, 320]) {
    await page.resize(width);
    await page.hover(geminiWeek, "settings");
    for (const dark of [false, true]) {
      await page.evaluate(dark => {
        const style = document.documentElement.style;
        style.colorScheme = dark ? "dark" : "light";
        for (const [token, value] of Object.entries({ foreground: dark ? "#ececec" : "#202124", background: dark ? "#202124" : "#fff",
          primary: dark ? "#96b5ff" : "#245ad4", "primary-foreground": dark ? "#17181a" : "#fff" })) style.setProperty(`--${token}`, value);
      }, dark);
      const layout = await page.evaluate(async sel => {
        const box = ui("settings", sel), summary = box.querySelector("summary"), arrow = summary.querySelector("svg");
        const bounds = node => node.getBoundingClientRect();
        // Force the new theme to apply before waiting for the background transitions.
        getComputedStyle(box.querySelector("[data-window]")).backgroundColor;
        await Promise.all(box.getAnimations({ subtree: true }).map(effect => effect.finished));
        const groups = [...box.querySelectorAll("[data-pool]")].map(bounds);
        const reference = ui("settings", ".ir-quota-tools [role=switch]");
        const options = [...box.querySelectorAll("[data-window]")].map(button => {
          const label = button.closest("label"), text = label.querySelector("span"), range = document.createRange();
          range.selectNodeContents(text);
          const words = range.getBoundingClientRect(), track = bounds(button), thumb = bounds(button.firstElementChild), row = bounds(label);
          return { window: button.dataset.window, label: text.innerText, checked: button.ariaChecked === "true",
            readable: words.width > 0 && words.height > 0 && words.left >= row.left - 1 && words.right < track.left &&
              words.top >= row.top - 1 && words.bottom <= row.bottom + 1 && track.right <= row.right + 1,
            contained: thumb.width > 0 && thumb.height === thumb.width && thumb.left >= track.left && thumb.top >= track.top &&
              thumb.right <= track.right && thumb.bottom <= track.bottom,
            aligned: Math.abs((track.top + track.bottom) - (thumb.top + thumb.bottom)) <= 2,
            thumbOnRight: thumb.left - track.left > track.right - thumb.right,
            standardSize: track.width === bounds(reference).width && track.height === bounds(reference).height,
            thumbColor: getComputedStyle(button.firstElementChild).backgroundColor, trackColor: getComputedStyle(button).backgroundColor,
            labelColor: getComputedStyle(text).color };
        });
        return { options, arrowTransform: getComputedStyle(arrow).transform,
          arrowVisible: bounds(arrow).width > 0 && bounds(arrow).left >= bounds(summary.firstElementChild).right && bounds(arrow).right <= bounds(summary).right,
          wide: Math.abs(groups[0].top - groups[1].top) <= 1 && groups[0].right <= groups[1].left,
          stacked: groups[0].bottom <= groups[1].top && Math.abs(groups[0].left - groups[1].left) <= 1,
          fits: box.scrollWidth <= box.clientWidth + 1 && groups.every(group => group.left >= bounds(box).left - 1 && group.right <= bounds(box).right + 1) };
      }, wakeup);
      const mode = `${width}px ${dark ? "dark" : "light"}`;
      assert.ok(layout.fits && (width === 320 ? layout.stacked : layout.wide), `${mode} pool layout`);
      assert.ok(layout.arrowVisible && layout.arrowTransform !== closed, `${mode} disclosure chevron`);
      assert.equal(layout.options.length, 4);
      for (const option of layout.options) {
        assert.equal(option.label, option.window === "week" ? "7 天" : "5 小时");
        assert.ok(option.readable && option.contained && option.aligned && option.standardSize, `${mode} ${JSON.stringify(option)}`);
        assert.equal(option.thumbOnRight, option.checked, `${mode} ${option.label}`);
        assert.equal(option.labelColor, dark ? "rgb(236, 236, 236)" : "rgb(32, 33, 36)");
        assert.notEqual(option.trackColor, option.thumbColor);
      }
      const on = layout.options.find(option => option.checked), off = layout.options.find(option => !option.checked);
      assert.equal(on.trackColor, dark ? "rgb(150, 181, 255)" : "rgb(36, 90, 212)");
      assert.notEqual(off.trackColor, on.trackColor);
    }
  }
  await page.evaluate(sel => ui("settings", `${sel} summary`).focus(), wakeup);
  await page.press(" ");
  assert.ok(await page.evaluate((sel, closed) => !ui("settings", sel).open && getComputedStyle(ui("settings", `${sel} summary svg`)).transform === closed, wakeup, closed));
}, { paired: true }));

test("a late AGY save failure belongs to the original quota scope", { timeout: 30000 }, t => withChat(t, async (page, fixture) => {
  const account = prepareWakeup(fixture), oldScope = account.quotaScope;
  const oldSave = Promise.withResolvers(), newSave = Promise.withResolvers(), writes = [];
  t.after(() => { oldSave.resolve(); newSave.resolve(); });
  fixture.control.configureWakeup = async target => {
    writes.push(target);
    if (target.quotaScope === oldScope) { await oldSave.promise; return; }
    await newSave.promise;
    account.wakeup[target.pool][target.window] = target.enabled;
    account.wakeup[target.pool].status = "watching";
    return account;
  };
  await openAppearanceQuota(page);
  await page.click(`${wakeup} summary`, "settings");
  await page.evaluate(oldScope => {
    const request = fixtureDesktop.request;
    fixtureDesktop.request = async (...args) => {
      try { return await request(...args); }
      finally { if (args[0] === "quota-wakeup" && args[1].quotaScope === oldScope) window.oldWakeupReturned = true; }
    };
  }, oldScope);
  await page.click(geminiWeek, "settings");
  account.quotaScope = "replacement-login";
  account.pools.gemini.windows.find(window => window.id === "week").remainingPercent = 81;
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("同一实例展示新登录账号的额度", sel => ui("settings", sel)?.innerText.includes("81%"), agyInstance);
  if (!await page.evaluate(sel => ui("settings", sel).open, wakeup)) await page.click(`${wakeup} summary`, "settings");
  assert.deepEqual(await page.evaluate(wakeupState, geminiWeek), { ...savingWeek, checked: "false", busy: false, locked: false, message: "" });
  await page.click(geminiWeek, "settings");
  await page.evaluate(sel => {
    const output = ui("settings", `${sel} output`);
    window.replacementFeedback = [];
    new MutationObserver(() => window.replacementFeedback.push(output.textContent)).observe(output, { subtree: true, childList: true, characterData: true });
  }, wakeup);
  oldSave.resolve();
  await page.waitFor("旧账号的失败响应已返回", () => window.oldWakeupReturned);
  assert.deepEqual(await page.evaluate(wakeupState, geminiWeek), savingWeek);
  newSave.resolve();
  await page.waitFor("新登录账号保存成功并保留自己的窗口状态", sel => {
    const box = ui("settings", sel), button = box.querySelector('[data-pool=gemini] [data-window=week]');
    return button.ariaChecked === "true" && button.ariaBusy !== "true" && box.querySelector("output").textContent === "" &&
      box.querySelector("[data-pool=gemini] small").textContent === "等待窗口到期";
  }, wakeup);
  assert.ok(await page.evaluate(() => window.replacementFeedback.every(message => !message.includes("未保存"))));
  assert.deepEqual(writes.map(write => [write.quotaScope, write.enabled]), [[oldScope, true], [account.quotaScope, true]]);
}, { paired: true }));

test("the account refresh icon acknowledges the click immediately and suppresses duplicate reads", { timeout: 30000 }, t => withChat(t, async (page, fixture) => {
  const account = prepareWakeup(fixture);
  fixture.quotas.antigravity.checkedAt = account.checkedAt;
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  fixture.control.refreshQuota = request => request.ifStale ? undefined : gate.promise;
  await openAppearanceQuota(page);
  await page.click('[aria-label="Antigravity"]', "settings");
  const refresh = `${agyInstance} .ir-account-identity button`;
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await page.waitFor("账号刷新按钮就绪", sel => ui("settings", sel)?.checkVisibility() && !ui("settings", sel).disabled, refresh);
  const state = await page.evaluate(sel => {
    const button = ui("settings", sel), group = button.closest('[role="tabpanel"]').querySelector(".ir-page-head button");
    button.click();
    const result = { busy: button.ariaBusy, disabled: button.disabled, status: button.closest("article").querySelector(".ir-account-status").innerText,
      iconSpins: getComputedStyle(button.querySelector("svg")).animationName !== "none", groupBusy: group.ariaBusy };
    button.click(); group.click(); group.click();
    return result;
  }, refresh);
  assert.deepEqual(state, { busy: "true", disabled: true, status: "正在读取…", iconSpins: true, groupBusy: "true" });
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await page.waitFor("减少动效时停转图标并保留刷新反馈", sel => {
    const button = ui("settings", sel);
    return button.ariaBusy === "true" && button.disabled &&
      button.closest("article").querySelector(".ir-account-status").innerText === "正在读取…" &&
      getComputedStyle(button.querySelector("svg")).animationName === "none";
  }, refresh);
  gate.resolve();
  await page.waitFor("刷新完成后图标恢复", sel => {
    const button = ui("settings", sel), group = button.closest('[role="tabpanel"]').querySelector(".ir-page-head button");
    return button.ariaBusy !== "true" && !button.disabled && getComputedStyle(button.querySelector("svg")).animationName === "none" && group.ariaBusy !== "true";
  }, refresh);
  assert.deepEqual(fixture.refreshes.filter(item => !item.ifStale).map(item => [item.environmentId, item.instanceId]).sort(),
    [["a", "antigravity"], ["a", "demo_secondary"]]);
}, { paired: true }));

test("reset cards follow their own account in the HUD and list partial expiries in either language", t => withChat(t, async (page, fixture) => {
  const primary = fixture.quotas["demo-primary"];
  const dates = ["2030-02-21T03:04:00.000Z", "2030-03-01T15:11:00.000Z"];
  primary.checkedAt = new Date(Date.now() - 120000).toISOString();
  primary.creditsBalance = 12345.678912;
  primary.resetCredits = 4; primary.resetCreditExpiries = [...dates, null];
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.click(".ir-hud", "hud");
  await page.waitFor("套餐名后显示更新时间，卡数排在点数上方", () => {
    const points = ui("hud", ".ir-credit-value");
    return points?.textContent === "12,345.68" && points.title === "12345.678912" &&
      points.closest(".ir-credit-line")?.previousElementSibling?.textContent === "额度重置卡4 张" &&
      ui("hud", ".ir-quota-heading strong + .ir-quota-stamp")?.textContent === "2 分钟前更新";
  });
  assert.ok(await page.evaluate(() => {
    const labelStyle = getComputedStyle(ui("hud", ".ir-context-used .ir-reading-label"));
    const valueStyle = getComputedStyle(ui("hud", ".ir-token-grid dd"));
    const rows = ui("hud", ".ir-quota-body").querySelectorAll("dl .ir-credit-line");
    return rows.length === 2 && [...rows].every(row => {
      const name = getComputedStyle(row.querySelector("dt")), value = getComputedStyle(row.querySelector("dd"));
      return name.fontSize === labelStyle.fontSize && name.color === labelStyle.color &&
        value.fontSize === valueStyle.fontSize && value.fontWeight === valueStyle.fontWeight;
    });
  }));
  const balance = primary.creditsBalance;
  delete primary.creditsBalance;
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("没有点数时套餐名后仍显示更新时间", () => !ui("hud", ".ir-credit-value") &&
    ui("hud", ".ir-credit-line")?.textContent === "额度重置卡4 张" &&
    ui("hud", ".ir-quota-heading strong + .ir-quota-stamp")?.innerText === "2 分钟前更新");
  primary.creditsBalance = balance;
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("恢复点数后套餐名旁仍显示更新时间", () => ui("hud", ".ir-credit-value")?.checkVisibility() &&
    ui("hud", ".ir-quota-heading .ir-quota-stamp")?.innerText === "2 分钟前更新");
  await page.click('[aria-label="打开设置"]', "hud"); await page.click(quotaTab, "modal");
  const account = '[data-account="demo-primary"]';
  await page.resize(320);
  for (const language of ["zh", "en"]) {
    await selectLanguage(page, "modal", language);
    await page.click(".ir-reset-option button", "modal");
    await page.waitFor("关闭时收起窗口和卡片时间，保留卡数、点数与账号更新时间", selector => {
      const root = ui("modal", selector);
      return ui("modal", ".ir-reset-option button").getAttribute("aria-checked") === "false" &&
        !root.querySelector(".ir-card-expiries, .ir-account-reset") &&
        root.querySelector(".ir-reset-cards")?.checkVisibility() && root.querySelector(".ir-account-stamp")?.checkVisibility() &&
        root.querySelector("tbody tr:last-child td")?.textContent === "12,345.68" &&
        root.querySelector("tbody tr:last-child td")?.title === "12345.678912" &&
        root.querySelector("tbody tr:last-child")?.textContent.match(/可用点数|Available credits/);
    }, account);
    await page.click(".ir-reset-option button", "modal");
    await page.waitFor("窄屏下两种语言均可扫读日期、时间和不完整明细", (selector, dates, lang) => {
      const root = ui("modal", selector), block = root?.querySelector(".ir-card-expiries");
      if (!block || !block.checkVisibility()) return false;
      const times = [...block.querySelectorAll("time")], items = block.querySelectorAll("li");
      const localDate = new Intl.DateTimeFormat(lang, { year: "numeric", month: "short", day: "numeric" });
      const localTime = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
      return root.querySelector(".ir-reset-cards").textContent === (lang === "zh" ? "4 张" : "4 cards") &&
        block.querySelector(".ir-expiry-heading").textContent === (lang === "zh" ? "到期时间" : "Expiry dates") &&
        times.length === 2 && times.every((time, i) => time.dateTime === dates[i] &&
          time.firstElementChild.textContent === localDate.format(new Date(dates[i])) &&
          time.lastElementChild.textContent === localTime.format(new Date(dates[i]))) &&
        items.length === 3 && items[2].textContent === (lang === "zh" ? "永不过期" : "No expiry") &&
        block.querySelector("small")?.textContent === (lang === "zh" ? "有 1 张未提供到期时间" : "Expiry unavailable for 1 card") &&
        [...block.querySelectorAll("*"), block].every(node => node.scrollWidth <= node.clientWidth + 1);
    }, account, dates, language);
  }
  assert.equal(await page.evaluate(() => ui("modal", '[data-account="antigravity"] .ir-reset-cards') === null), true);
  primary.resetCreditExpiries = [];
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("只返回总数时仅标注缺失张数", selector => {
    const block = ui("modal", `${selector} .ir-card-expiries`);
    return block?.textContent === "Expiry unavailable for 4 cards" && !block.querySelector("ul");
  }, account);
  await page.click(".ir-reset-option button", "modal");
  await page.press("Escape"); await page.press("Escape");
  await page.resize(1000);
  await page.click("#go-settings");
  await page.waitFor("外观设置使用上次选择的语言", () => ui("settings", '[role="tab"][aria-label="Subscription quota"]')?.checkVisibility());
  await page.click('[role="tab"][aria-label="Subscription quota"]', "settings");
  await page.waitFor("从外观页重开，关闭的开关仍收起未知日期提示", selector => {
    const root = ui("settings", selector);
    return ui("settings", ".ir-reset-option button")?.getAttribute("aria-checked") === "false" &&
      root?.querySelector(".ir-reset-cards")?.textContent === "4 cards" && !root.querySelector(".ir-card-expiries");
  }, account);
  await page.click(".ir-reset-option button", "settings");
  primary.resetCredits = 0;
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("零张清空旧日期", selector => ui("settings", `${selector} .ir-reset-cards`)?.textContent === "0 cards" &&
    !ui("settings", `${selector} .ir-card-expiries`), account);
  delete primary.resetCredits; delete primary.resetCreditExpiries;
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("没有卡数时保留点数并收起卡行", selector => !ui("settings", `${selector} .ir-reset-cards`) &&
    ui("settings", selector).textContent.includes("Available credits"), account);
}, { paired: true }));

test("the quota tab reads inactive instances on demand, filters pools and keeps refreshes in their environment", t => withChat(t, async (page, fixture) => {
  const { quotas, config, control, refreshes } = fixture;
  const primary = quotas["demo-primary"], pro = quotas.demo_secondary;
  delete quotas.cold;
  primary.driver = "codex"; primary.checkedAt = quotas.antigravity.checkedAt = new Date().toISOString();
  pro.checkedAt = new Date(Date.now() - 600000).toISOString();
  pro.refreshFailed = true;
  config.providers.push({ instanceId: "paused", driver: "codex", enabled: false });
  quotas.paused = { instanceId: "paused", label: "Paused", status: "unauthenticated", driver: "codex" };
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  control.refreshQuota = async ({ instanceId }) => {
    if (instanceId === pro.instanceId) {
      await gate.promise;
      pro.checkedAt = new Date().toISOString();
      delete pro.refreshFailed;
      pro.pools.gemini.windows.find(item => item.id === "week").remainingPercent = 82;
    }
  };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await openQuota(page);
  const proRow = '[data-account="demo_secondary"]';
  await page.waitFor("只开 Codex 时自动读取过期的 agy", row => ui("modal", row)?.innerText.includes("正在读取") &&
    ui("modal", row).innerText.includes("10 分钟前更新") && ui("modal", row).innerText.includes("Claude / GPT"), proRow);
  assert.equal(await page.evaluate(row => ui("modal", `${row} .ir-account-status`).dataset.warning, proRow), "false");
  assert.deepEqual(refreshes, [{ instanceId: pro.instanceId, environmentId: "a", ifStale: true }]);
  await page.click('[aria-label="Antigravity"]', "modal");
  await page.waitFor("筛选保留两套独立账号", () => ui("modal", ".ir-accounts").children.length === 2);
  assert.match(await page.evaluate(() => ui("modal", ".ir-figures").textContent), /2 个账号实例 · 2 个低余量窗口/);
  gate.resolve();
  await page.waitFor("新读数仅进入对应实例", row => ui("modal", row).innerText.includes("82%") &&
    !ui("modal", row).innerText.includes("正在读取"), proRow);
  await page.click('[aria-label="刷新本组"]', "modal");
  await page.waitFor("本组刷新已结束", () => !ui("modal", '[data-account="demo_secondary"] button').disabled);
  assert.deepEqual(refreshes.filter(item => !item.ifStale).map(item => item.instanceId).sort(), ["antigravity", "demo_secondary"]);
  assert.match(await page.evaluate(() => ui("modal", ".ir-other-list").textContent), /Paused已停用/);
  await page.click('[aria-label="已用百分比"]', "modal");
  assert.match(await page.evaluate(row => ui("modal", row).innerText, proRow), /18%/);
  for (const language of ["zh", "en"]) {
    await selectLanguage(page, "modal", language); await page.resize(320);
    assert.ok(await page.evaluate(() => {
      const panel = ui("modal", "[role=tabpanel]:not([hidden])");
      return panel.scrollWidth <= panel.clientWidth && [...panel.querySelectorAll(".ir-account th,.ir-account td")]
        .every(cell => cell.scrollWidth <= cell.clientWidth + 1);
    }));
  }
  await page.evaluate(() => {
    fixtureStatusEnvironment = "b"; fixtureGeneration = "next";
    history.pushState(null, "", "/b/fixture"); document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  control.view = body => body.environmentId === "b" && !body.detailOnly && !body.shellOnly ?
    { quotas: { other: { instanceId: "other", driver: "codex", label: "Second environment", status: "ready", checkedAt: new Date().toISOString(),
      pools: { default: { windows: [{ id: "week", kind: "weekly", usedPercent: 64 }] } } } } } : undefined;
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("切换环境后清空之前的筛选与读数", () => ui("modal", '[data-account="other"]') &&
    !ui("modal", '[data-account="demo_secondary"]'));
}, { paired: true }));

test("upgraded desktops can retry and retire a masked legacy source, with native T3 readings taking precedence", t => withChat(t, async (page, fixture) => {
  const dir = await temporary(t);
  const address = "https://meter.example/private-path?sample=demo";
  await writeFile(join(dir, "quota-source.json"), JSON.stringify({ url: address }), { mode: 0o600 });
  const data = quota();
  data.accounts[0].windows.push({ id: "week", label: "Week", kind: "weekly", usedPercent: 71 });
  data.accounts.push({ ...data.accounts[0], id: "second", providerInstanceId: "demo_secondary" });
  const seen = [], source = await quotaSource(dir, 47331, () => {}, async url => {
    seen.push(url);
    return seen.length === 1 ? new Response(null, { status: 503 }) : Response.json(data);
  });
  fixture.control.source = async body => {
    let error;
    try {
      if (body.retry === true) await source.retry();
      else if (body.url === "") await source.remove();
      else assert.fail("unexpected source action");
    } catch (exception) {
      if (exception.code !== "source_read_failed") throw exception;
      error = exception.code;
    }
    fixture.control.custom = source.forWindow();
    return { source: source.status(), error };
  };
  await assert.rejects(source.read(), { code: "source_read_failed" });
  await page.evaluate(status => { window.fixtureSource = status; }, source.status());
  await openQuota(page);
  await page.click(".ir-legacy-source > summary", "modal");
  await page.waitFor("读取失败后保留来源且提供重试", () => ui("modal", '[aria-label="重新读取"]').checkVisibility() &&
    ui("modal", ".ir-legacy-source summary").innerText.includes("读取失败 · meter.example") &&
    !ui("modal", ".ir-legacy-source input") && !ui("modal", ".ir-legacy-source").innerHTML.includes("private-path"));
  await page.click('[aria-label="重新读取"]', "modal");
  await page.waitFor("只补充缺少的五小时窗口", () => {
    const row = ui("modal", '[data-account="demo-primary"]');
    return row?.innerText.includes("87.5%") && row.innerText.includes("89%") && row.querySelectorAll(".ir-supplement").length === 1 &&
      ui("modal", ".ir-legacy-source summary").innerText.includes("已匹配 · meter.example");
  });
  const reset = '[data-account="demo-primary"] time.ir-account-reset';
  const toggle = '.ir-reset-option [role=switch]';
  assert.ok(await page.evaluate((reset, toggle) => ui("modal", reset)?.checkVisibility() &&
    ui("modal", reset).dateTime === "2028-02-29T12:34:56.000Z" && ui("modal", toggle).ariaChecked === "true", reset, toggle));
  assert.ok(await page.evaluate(reset => ui("modal", reset).title === new Date(ui("modal", reset).dateTime).toLocaleString("zh"), reset));
  await page.click(".ir-reset-option", "modal");
  assert.ok(await page.evaluate((reset, toggle) => !ui("modal", reset) && ui("modal", toggle).ariaChecked === "false" &&
    ui("modal", '[data-account="demo-primary"]').innerText.includes("87.5%"), reset, toggle));
  await page.press("Escape"); await page.press("Escape");
  await openAppearanceQuota(page);
  assert.equal(await page.evaluate(toggle => ui("settings", toggle).ariaChecked, toggle), "false");
  await page.click(toggle, "settings");
  await page.waitFor("总设置恢复重置时间", reset => ui("settings", reset)?.checkVisibility(), reset);
  await page.click("#go-chat");
  await openQuota(page);
  await page.waitFor("弹层沿用显示选择", reset => ui("modal", reset)?.checkVisibility(), reset);
  await selectLanguage(page, "modal", "en");
  assert.ok(await page.evaluate(reset => ui("modal", reset).title === new Date(ui("modal", reset).dateTime).toLocaleString("en"), reset));
  assert.equal(await page.evaluate(() => ui("modal", ".ir-source-body > .ir-setting-hint").textContent), "Codex · demo_secondary");
  await page.resize(320);
  await page.evaluate(() => { ui("modal", ".ir-legacy-source").open = true; });
  assert.ok(await page.evaluate(() => {
    const drawer = ui("modal", ".ir-legacy-source");
    return drawer.innerText.includes("T3 Settings → Providers") && !drawer.querySelector("form") &&
      drawer.scrollWidth <= drawer.clientWidth && drawer.querySelectorAll("button:enabled").length === 2;
  }));
  await page.resize(1000);
  await selectLanguage(page, "modal", "zh");
  data.accounts = [{ ...data.accounts[0], providerInstanceId: "not-present" }];
  await page.click('[aria-label="重新读取"]', "modal");
  await page.waitFor("来源不再匹配时移除旧读数", () => ui("modal", ".ir-legacy-source summary").innerText.includes("尚未匹配实例") &&
    !ui("modal", ".ir-accounts .ir-supplement"));
  fixture.config.usageLimitSources = [{ id: "t3-native", label: "T3 HTTP", checkedAt: new Date().toISOString(),
    quotaAccounts: [{ ...quota().accounts[0], windows: [{ id: "5h", kind: "session", usedPercent: 25 }] }] }];
  await page.click('[aria-label="移除来源"]', "modal");
  await page.waitFor("移除旧来源后保留 T3 配置的窗口和内置读数", () => {
    const row = ui("modal", '[data-account="demo-primary"]');
    return ui("modal", ".ir-legacy-source").hidden && row.innerText.includes("75%") && row.innerText.includes("89%") &&
      !ui("modal", '[data-account="demo_secondary"]').innerText.includes("75%") && !ui("modal", ".ir-accounts .ir-supplement");
  });
  assert.deepEqual(seen, [address, address, address]);
}, { paired: true }));

test("checking empty site quotas shows progress until the site responds", { timeout: 30000 }, t => withChat(t, async (page, fixture) => {
  await openAppearanceQuota(page);
  await page.waitFor("站点账号可见", () => !!ui("settings", '[data-account="demo-primary"]'));
  await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const open = indexedDB.open("t3code:connection-runtime", 5); open.onsuccess = () => resolve(open.result);
    });
    const tx = db.transaction("server-config", "readwrite");
    tx.objectStore("server-config").put(JSON.stringify({ environmentId: "a", schemaVersion: 1, config: { providers: [] } }), "a");
    await new Promise(resolve => { tx.oncomplete = resolve; });
    db.close(); document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("空态提供重新检查", () => ui("settings", '.ir-quota-empty button[aria-label="重新检查"]:enabled')?.checkVisibility());
  const background = Promise.withResolvers(), backgroundIssued = Promise.withResolvers();
  t.after(background.resolve);
  fixture.control.shell = () => { backgroundIssued.resolve(); return background.promise; };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await backgroundIssued.promise;
  const gate = Promise.withResolvers(), issued = Promise.withResolvers();
  t.after(gate.resolve);
  fixture.control.shell = () => { issued.resolve(); return gate.promise; };
  const feedback = await page.evaluate(() => {
    const button = ui("settings", ".ir-quota-empty button"); button.click();
    return [button.textContent, button.disabled];
  });
  assert.deepEqual(feedback, ["正在读取…", true]);
  background.resolve();
  await issued.promise;
  assert.ok(await page.evaluate(() => ui("settings", ".ir-quota-empty button").disabled));
  gate.resolve();
  await page.waitFor("请求结束后可重新检查", () => !!ui("settings", '.ir-quota-empty button[aria-label="重新检查"]:enabled'));
}, { mv3: true }));

test("disabled providers show their status in usage details in both languages", t => withChat(t, async (page, fixture) => {
  fixture.config.providers.find(provider => provider.instanceId === "demo-primary").enabled = false;
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.click(".ir-hud", "hud");
  await page.waitFor("停用状态取代旧的点数", () => ui("hud", ".ir-quota-body")?.innerText.includes("已停用") &&
    !ui("hud", ".ir-credit-value"));
  await page.click('[aria-label="打开设置"]', "hud");
  await selectLanguage(page, "modal", "en");
  await page.press("Escape");
  await page.click(".ir-hud", "hud");
  await page.waitFor("英文显示停用状态", () => ui("hud", ".ir-quota-body")?.textContent.includes("Disabled"));
}, { paired: true }));

test("a missing native reading names the instance's T3 setting in the details and account list", t => withChat(t, async (page, fixture) => {
  const id = "demo-primary";
  Object.assign(fixture.config.providers.find(provider => provider.instanceId === id), { driver: "opencode", needsUsageAccess: true });
  fixture.quotas[id] = { instanceId: id, label: "Sample Go", driver: "opencode", status: "unavailable" };
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.click(".ir-hud", "hud");
  await page.waitFor("当前实例指出 T3 用量访问入口", () => ui("hud", ".ir-quota-body")?.innerText.includes("智能体提供方 → 用量访问"));
  await page.click('[aria-label="打开设置"]', "hud");
  await page.click(quotaTab, "modal");
  await selectLanguage(page, "modal", "en");
  await page.waitFor("英文账号列表给出对应入口并保留其他实例读数", () =>
    ui("modal", '[data-account="demo-primary"]')?.innerText.includes("T3 Settings → Providers → Usage access") &&
    ui("modal", '[data-account="antigravity"]')?.innerText.includes("%"));
}, { paired: true }));

test("web Appearance reads site quotas without a selected chat and explains desktop-only features", t => withChat(t, async page => {
  await openAppearanceQuota(page);
  await page.waitFor("外观页从当前站点读取账号额度", () => ui("settings", '[data-account="demo-primary"]')?.innerText.includes("59%"));
  assert.ok(await page.evaluate(() => !ui("settings", ".ir-source-form") && ui("settings", ".ir-legacy-source").hidden &&
    !ui("settings", '[data-account="demo-primary"] button').checkVisibility() &&
    ui("settings", ".ir-page-head").innerText.includes("额度来自当前 T3 站点")));
  await page.click('[aria-label="隐私与维护"]', "settings");
  assert.ok(await page.evaluate(() => ui("settings", "[role=tabpanel]:not([hidden])").innerText.includes("本机维护由桌面版提供")));
}, { mv3: true }));

test("a new pairing waits for its own account list before showing cached instances", t => withChat(t, async (page, fixture) => {
  await openQuota(page);
  await page.waitFor("当前配对的实例可见", () => !!ui("modal", '[data-account="demo_secondary"]'));
  assert.ok(await page.evaluate(() => ui("modal", ".ir-legacy-source").hidden && !ui("modal", ".ir-source-form")));
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  fixture.control.view = async body => {
    if (body.shellOnly || body.detailOnly) return;
    await gate.promise;
    return { quotas: {}, config: { providers: [] } };
  };
  await page.evaluate(() => { fixtureGeneration = "new-pairing"; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")); });
  await page.waitFor("验证新配对期间不显示或探测旧实例", () => !ui("modal", ".ir-accounts").children.length &&
    ui("modal", ".ir-quota-empty .ir-setting-label").textContent === "正在读取");
  const issued = fixture.refreshes.length;
  gate.resolve();
  await page.waitFor("新配对的空列表替换旧数据", () => !ui("modal", ".ir-accounts").children.length &&
    ui("modal", ".ir-quota-empty .ir-setting-label").textContent === "当前来源未提供额度");
  assert.equal(fixture.refreshes.length, issued);
}, { paired: true }));

test("a linked conversation or Appearance machine explains quota scope without directing users to pair again", t => withChat(t, async (page, fixture) => {
  await page.evaluate(() => { window.fixtureSource = { state: "configured", origin: "https://meter.example", revision: 0 }; });
  await openQuota(page);
  await page.waitFor("本机配对的账号已载入", () => ui("modal", ".ir-accounts").childElementCount > 0);
  for (const host of ["modal", "settings"]) {
    if (host === "settings") {
      await page.press("Escape"); await page.press("Escape");
      await page.click("#go-settings");
    }
    await page.evaluate(host => {
      history.pushState(null, "", host === "modal" ? "/remote/fixture" : "/settings/appearance?machine=remote");
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    }, host);
    if (host === "settings") await page.click(quotaTab, host);
    await page.waitFor("远端环境有明确说明，没有指向本机配对的按钮或来源", host => {
      const empty = ui(host, ".ir-quota-empty");
      return empty?.checkVisibility() && empty.innerText.includes("远端环境") && !empty.querySelector("button").checkVisibility() &&
        !ui(host, ".ir-page-head .ir-setting-hint").checkVisibility() && !ui(host, ".ir-accounts").childElementCount &&
        ui(host, ".ir-legacy-source").hidden;
    }, host);
    assert.ok(await page.evaluate(host => parseFloat(getComputedStyle(ui(host, ".ir-quota-empty")).borderTopWidth) > 0, host));
  }
  assert.ok(fixture.refreshes.every(call => call.environmentId !== "remote"));
  await page.evaluate(() => {
    history.pushState(null, "", "/settings/appearance?machine=a");
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("切回本机恢复账号和来源", () => ui("settings", ".ir-accounts").childElementCount > 0 &&
    ui("settings", ".ir-legacy-source").checkVisibility());
}, { paired: true }));

test("AGY wakeup clearly explains unstarted rolling windows in both languages", t => withChat(t, async (page, fixture) => {
  const account = prepareWakeup(fixture);
  account.wakeup.gemini = { week: true, five: true, status: "watching", unstarted: ["five"], windows: {} };
  await openAppearanceQuota(page);
  await page.click('[aria-label="Antigravity"]', "settings");
  await page.click(`${wakeup} summary`, "settings");
  await page.waitFor("中英文显示混合未启动提示", sel =>
    ui("settings", `${sel} [data-pool=gemini] small`)?.textContent === "等待 7 天窗口到期；5 小时窗口尚未启动，需先发一次消息", wakeup);
  await selectLanguage(page, "settings", "en");
  await page.waitFor("英文显示混合未启动提示", sel =>
    ui("settings", `${sel} [data-pool=gemini] small`)?.textContent === "Waiting for 7d reset; 5h window not started until you send a message.", wakeup);
  account.wakeup.gemini = { week: false, five: true, status: "watching", unstarted: ["five"], windows: {} };
  await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.waitFor("单开 5 小时未启动提示", sel =>
    ui("settings", `${sel} [data-pool=gemini] small`)?.textContent === "5h window not started yet. Send a message to start the timer.", wakeup);
  await selectLanguage(page, "settings", "zh");
  await page.waitFor("中文单开 5 小时未启动提示", sel =>
    ui("settings", `${sel} [data-pool=gemini] small`)?.textContent === "5 小时窗口尚未启动，发一次消息后开始计时", wakeup);
}, { paired: true }));
