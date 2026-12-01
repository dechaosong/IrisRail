import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { selectLanguage, withChat } from "./browser-fixture.mjs";
import { temporary } from "./fixtures.mjs";
import { createHostPrivacy } from "../src/desktop/host-privacy.mjs";
import { setPageTelemetryBlocked } from "../src/adapters/telemetry.mjs";

const run = promisify(execFile);
test("language and connection details fit narrow and wide modal and inline settings in both languages", { timeout: 30000 }, t => withChat(t, async page => {
  await page.click(".ir-hud", "hud");
  await page.click('[aria-label="打开设置"]', "hud");
  for (const host of ["modal", "settings"]) {
    if (host === "settings") {
      await page.resize(1000);
      await page.press("Escape"); await page.press("Escape");
      await page.click("#go-settings");
      await page.waitFor("外观设置已挂载", () => !!ui("settings", ".ir-language [role=radio]"));
    }
    await selectLanguage(page, host, "zh");
    await page.click('[aria-label="隐私与宿主"]', host);
    for (const width of [320, 540, 1000]) {
      await page.resize(width);
      for (const language of ["zh", "en"]) {
        await selectLanguage(page, host, language);
        await page.waitFor("语言即时切换", (host, name) => ui(host, ".ir-pairing h3").textContent === name,
          host, language === "zh" ? "连接与配对" : "Connections and pairing");
        const layout = await page.evaluate(host => {
          const bounds = node => node.getBoundingClientRect();
          const left = ui(host, ".ir-settings-head strong"), language = ui(host, ".ir-language");
          const close = host === "modal" ? ui(host, ".ir-modal > button") : null;
          const panel = ui(host, ".ir-pairing"), outer = bounds(panel), list = panel.querySelector("dl");
          return bounds(left).right < bounds(language).left && (!close || bounds(language).right < bounds(close).left) &&
            outer.left >= 0 && outer.right <= innerWidth && bounds(list).left > outer.left && bounds(list).right < outer.right &&
            [...list.querySelectorAll("dt, dd")].every(node => bounds(node).left >= bounds(list).left && bounds(node).right <= bounds(list).right &&
              node.scrollWidth <= node.clientWidth + 1) &&
            getComputedStyle(list.querySelector(".ir-audit-value")).textAlign ===
              (panel.clientWidth - 32 <= 17 * parseFloat(getComputedStyle(document.documentElement).fontSize) ? "start" : "end");
        }, host);
        assert.ok(layout, `${host}, ${width}px, ${language}`);
      }
    }
    await page.evaluate(host => ui(host, ".ir-language [aria-checked=true]").focus(), host);
    await page.press("Home");
    assert.ok(await page.evaluate(host => ui(host, '[data-lang=auto]').matches(':focus[aria-checked=true]'), host));
    await page.press("ArrowRight");
    assert.ok(await page.evaluate(host => ui(host, '[data-lang=zh]').matches(':focus[aria-checked=true]'), host));
  }
}, { paired: true }));

test("Edge host controls intercept telemetry and safely purge a temporary T3 database", { timeout: 30000 }, async t => {
  const dir = await temporary(t), stateDir = await temporary(t), db = join(stateDir, "statev2.sqlite");
  const sqlite = async sql => (await run("/usr/bin/sqlite3", ["-init", "/dev/null", db, sql])).stdout.trim();
  await writeFile(join(stateDir, "settings.json"), '{"enableProviderUpdateChecks":true,"fixture":1}');
  await sqlite(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('old','2026-01-01'), ('live', NULL);
    CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, status TEXT);
    INSERT INTO orchestration_v2_projection_runs VALUES ('live','running');
    CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, content BLOB);
    INSERT INTO orchestration_v2_projection_messages VALUES ('old',randomblob(70000)), ('live','keep');
    CREATE TABLE auth_sessions (client_ip_address TEXT, expires_at TEXT, revoked_at TEXT);
  `);
  await withChat(t, async (page, fixture) => {
    const environment = new Map(), telemetry = [];
    await page.evaluate(() => {
      const nativeFetch = window.fetch;
      window.telemetryAttempts = [];
      window.fetch = (input, ...args) => {
        if (String(input).startsWith("https://ingest.t3.codes/")) { telemetryAttempts.push("fetch"); return Promise.resolve(true); }
        return nativeFetch(input, ...args);
      };
      navigator.sendBeacon = () => { telemetryAttempts.push("beacon"); return true; };
    });
    const host = await createHostPrivacy({ dir, stateDir, origin: () => null, bind: async () => true, changed: () => {},
      async telemetry(blocked) {
        telemetry.push(blocked);
        await page.evaluate((source, blocked) => (0, eval)(`(${source})(${blocked})`), setPageTelemetryBlocked.toString(), blocked);
      },
      async exec(program, args, options) {
        if (program === "/usr/bin/sqlite3") { assert.equal(args.at(-2), db); return run(program, args, options); }
        assert.equal(program, "/bin/launchctl");
        const [op, key, value] = args;
        if (op === "getenv") return { stdout: environment.get(key) ?? "" };
        if (op === "setenv") environment.set(key, value);
        else environment.delete(key);
      }
    });
    const cleanup = Promise.withResolvers();
    t.after(cleanup.resolve);
    fixture.control.hostPrivacy = async body => {
      try {
        if (body?.clean) await cleanup.promise;
        return await (body ? host.update(body, () => true) : host.status());
      }
      catch (error) { return { error: error.message }; }
    };
    await page.click(".ir-hud", "hud");
    await page.click('[aria-label="打开设置"]', "hud");
    await page.click('[aria-label="隐私与宿主"]', "modal");
    await page.waitFor("显示监听范围、中继开关和有效授权数", () => [...ui("modal", ".ir-pairing").querySelectorAll(".ir-audit-value")]
      .map(node => node.textContent).join("|") === "仅本机回环|已关闭|0 条有效授权" &&
      ui("modal", ".ir-host-maintenance").innerText.includes("1 个待清理会话"));
    const block = '[aria-label="拦截 T3 遥测"]';
    const update = '[aria-label="关闭后台 CLI 更新检查"]';
    const clean = '[aria-label="立即清理并压缩"]';
    assert.equal(await page.evaluate(block => ui("modal", block).getAttribute("aria-checked"), block), "false");
    await page.click(block, "modal");
    await page.waitFor("遥测已拦截", block => ui("modal", block).getAttribute("aria-checked") === "true", block);
    assert.deepEqual(await page.evaluate(async () => {
      const fetchBlocked = await fetch("https://ingest.t3.codes/test").then(() => false, () => true);
      const beacon = navigator.sendBeacon("https://ingest.t3.codes/test");
      return [fetchBlocked, beacon, telemetryAttempts.length];
    }), [true, false, 0]);
    await page.click(update, "modal");
    await page.waitFor("真实更新开关已关闭", update => ui("modal", update).getAttribute("aria-checked") === "true", update);
    assert.deepEqual(JSON.parse(await readFile(join(stateDir, "settings.json"), "utf8")), { enableProviderUpdateChecks: false, fixture: 1 });
    const loading = await page.evaluate(clean => {
      const button = ui("modal", clean);
      button.click();
      return [button.disabled, button.getAttribute("aria-busy"), button.innerText, ui("modal", ".ir-host-callout").innerText];
    }, clean);
    assert.deepEqual(loading, [true, "true", "正在备份并清理…", "正在安全备份数据库并清理软删除残留，请稍候…"]);
    await selectLanguage(page, "modal", "en");
    await page.waitFor("英文清理状态与待清理计数", () => {
      const panel = ui("modal", '[role=tabpanel]:not([hidden])');
      return panel.innerText.includes("Purge deleted data & compact storage") &&
        panel.innerText.includes("1 conversation pending cleanup") &&
        panel.innerText.includes("Backing up the database and clearing data from deleted conversations…") &&
        ui("modal", '[aria-label="Backing up and cleaning…"]')?.disabled &&
        !panel.innerText.includes("Markdown");
    });
    cleanup.resolve();
    await page.waitFor("清理成功时更新待清理数，顶部轻提示可见", () => {
      const status = ui("modal", ".ir-host-callout"), toast = ui("modal", ".ir-notice:popover-open");
      return status.dataset.tone === "success" && status.innerText.includes("Removed 1 record from 1 deleted conversation") &&
        ui("modal", ".ir-host-maintenance").innerText.includes("0 conversations pending cleanup") &&
        toast?.checkVisibility() && toast.innerText.includes(status.innerText);
    });
    await page.resize(540);
    assert.ok(await page.evaluate(() => {
      const panel = ui("modal", '[role=tabpanel]:not([hidden])'), callout = ui("modal", ".ir-host-callout");
      const frame = panel.getBoundingClientRect(), box = callout.getBoundingClientRect();
      return panel.scrollWidth <= panel.clientWidth && box.left >= frame.left + 12 && box.right <= frame.right - 12 &&
        callout.parentElement.classList.contains("ir-setting-row");
    }));
    await selectLanguage(page, "modal", "zh");
    await page.waitFor("恢复中文结果和常态按钮", clean => !ui("modal", clean)?.disabled &&
      ui("modal", ".ir-host-callout").innerText.includes("已清除 1 个已删会话的 1 条明细") &&
      ui("modal", ".ir-host-maintenance").innerText.includes("0 个待清理会话"), clean);
    assert.equal(await sqlite("SELECT content FROM orchestration_v2_projection_messages;"), "keep");
    assert.equal(await sqlite("SELECT status FROM orchestration_v2_projection_runs WHERE thread_id='live';"), "running");
    assert.equal((await readdir(join(dir, "backups"))).length, 1);
    await page.click(block, "modal");
    await page.waitFor("已恢复桌面遥测开关", block => ui("modal", block).getAttribute("aria-checked") === "false", block);
    assert.deepEqual(telemetry, [true, false]);
    assert.equal(environment.size, 0);
  }, { paired: true });
});
