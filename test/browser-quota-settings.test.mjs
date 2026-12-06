import test from "node:test";
import assert from "node:assert/strict";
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

test("reset cards follow their own account in the HUD and list partial expiries in either language", t => withChat(t, async (page, fixture) => {
  const primary = fixture.quotas["demo-primary"];
  const dates = ["2030-02-21T03:04:00.000Z", "2030-03-01T15:11:00.000Z"];
  primary.checkedAt = new Date(Date.now() - 120000).toISOString();
  primary.resetCredits = 4; primary.resetCreditExpiries = [...dates, null];
  await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
  await page.click(".ir-hud", "hud");
  await page.waitFor("套餐名后显示更新时间，卡数排在点数上方", () => {
    const points = ui("hud", ".ir-credit-value")?.closest(".ir-credit-line");
    return points?.previousElementSibling?.textContent === "额度重置卡4 张" &&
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

test("custom source is verified, masked, retried, matched and removed without overriding built-in readings", t => withChat(t, async (page, fixture) => {
  const dir = await temporary(t);
  const data = quota();
  data.accounts[0].windows.push({ id: "week", label: "Week", kind: "weekly", usedPercent: 71 });
  data.accounts.push({ ...data.accounts[0], id: "second", providerInstanceId: "demo_secondary" });
  const seen = [], source = await quotaSource(dir, 47331, () => {}, async url => {
    seen.push(url);
    return seen.length === 1 ? new Response(null, { status: 503 }) : Response.json(data);
  });
  fixture.control.source = async body => {
    let error;
    try { if (body.retry) await source.retry(); else await source.set(body.url); } catch (exception) { error = exception.code; }
    fixture.control.custom = source.forWindow();
    return { source: source.status(), error };
  };
  await openQuota(page);
  await page.click(".ir-settings-drawer:has(form) > summary", "modal");
  const submit = async url => page.evaluate(url => {
    const form = ui("modal", ".ir-source-form"); form.querySelector("input").value = url; form.requestSubmit();
  }, url);
  const address = "https://meter.example/private-path?sample=demo";
  await submit(address);
  await page.waitFor("读取失败后保留来源且提供重试", () => ui("modal", '[aria-label="重新读取"]').checkVisibility() &&
    ui("modal", ".ir-settings-drawer:has(form) summary").innerText.includes("读取失败 · meter.example") && !ui("modal", ".ir-source-form input").value);
  await page.click('[aria-label="重新读取"]', "modal");
  await page.waitFor("只补充缺少的五小时窗口", () => {
    const row = ui("modal", '[data-account="demo-primary"]');
    return row?.innerText.includes("87.5%") && row.innerText.includes("89%") && row.querySelectorAll(".ir-supplement").length === 1 &&
      ui("modal", ".ir-settings-drawer:has(form) summary").innerText.includes("已匹配 · meter.example");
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
  assert.ok(await page.evaluate(() => {
    const form = ui("modal", ".ir-source-form");
    return form.querySelector("input").getBoundingClientRect().bottom <= form.querySelector("button").getBoundingClientRect().top &&
      form.scrollWidth <= form.clientWidth;
  }));
  await page.resize(1000);
  await selectLanguage(page, "modal", "zh");
  data.accounts = [{ ...data.accounts[0], providerInstanceId: "not-present" }];
  await submit("https://meter.example/replacement");
  await page.waitFor("同域替换不保留原来源的读数", () => ui("modal", ".ir-settings-drawer:has(form) summary").innerText.includes("尚未匹配实例") &&
    !ui("modal", ".ir-accounts .ir-supplement"));
  await page.click('[aria-label="移除来源"]', "modal");
  await page.waitFor("移除来源后内置额度仍在", () => ui("modal", ".ir-settings-drawer:has(form) summary").innerText.includes("可选") &&
    ui("modal", '[data-account="demo-primary"]').innerText.includes("89%"));
  assert.deepEqual(seen, [address, address, "https://meter.example/replacement"]);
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
  assert.ok(await page.evaluate(() => !ui("settings", ".ir-source-form").checkVisibility() &&
    !ui("settings", '[data-account="demo-primary"] button').checkVisibility() &&
    ui("settings", ".ir-page-head").innerText.includes("额度来自当前 T3 站点")));
  await page.click('[aria-label="隐私与维护"]', "settings");
  assert.ok(await page.evaluate(() => ui("settings", "[role=tabpanel]:not([hidden])").innerText.includes("本机维护由桌面版提供")));
}, { mv3: true }));

test("a new pairing waits for its own account list before showing cached instances", t => withChat(t, async (page, fixture) => {
  await openQuota(page);
  await page.waitFor("当前配对的实例可见", () => !!ui("modal", '[data-account="demo_secondary"]'));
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
        !ui(host, ".ir-settings-drawer:has(form)").checkVisibility();
    }, host);
    assert.ok(await page.evaluate(host => parseFloat(getComputedStyle(ui(host, ".ir-quota-empty")).borderTopWidth) > 0, host));
  }
  assert.ok(fixture.refreshes.every(call => call.environmentId !== "remote"));
  await page.evaluate(() => {
    history.pushState(null, "", "/settings/appearance?machine=a");
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  });
  await page.waitFor("切回本机恢复账号和来源", () => ui("settings", ".ir-accounts").childElementCount > 0 &&
    ui("settings", ".ir-settings-drawer:has(form)").checkVisibility());
}, { paired: true }));
