import test from "node:test";
import assert from "node:assert/strict";
import { selectLanguage, withChat } from "./browser-fixture.mjs";
import { archiveThread } from "../src/adapters/native-actions.mjs";

test("archiveThread guards scheduled threads only when opt-in guard is enabled", async () => {
  const ref = { environmentId: "a", threadId: "t1" };
  let scheduledChecks = 0, scheduledPrompts = 0, plainPrompts = 0, dispatched = 0;
  const baseOptions = overrides => ({
    thread: () => ({ id: "t1", title: "每日巡检", projectId: "p1", status: "idle", creationSource: "scheduled_task" }),
    confirmArchive: true,
    confirm: async () => { plainPrompts++; return true; },
    isScheduled: async () => { scheduledChecks++; return true; },
    confirmScheduled: async () => { scheduledPrompts++; return false; },
    href: () => "t3code://app/a/t1",
    current: () => ref,
    dispatch: async () => { dispatched++; },
    undo: () => {},
    draft: async () => null,
    ...overrides
  });

  assert.equal(await archiveThread(ref, baseOptions({ guardScheduledArchive: false })), "archived");
  assert.equal(scheduledChecks, 0);
  assert.equal(scheduledPrompts, 0);
  assert.equal(plainPrompts, 1);
  assert.equal(dispatched, 1);

  assert.equal(await archiveThread(ref, baseOptions({ guardScheduledArchive: true })), "cancelled");
  assert.equal(scheduledChecks, 1);
  assert.equal(scheduledPrompts, 1);
  assert.equal(plainPrompts, 1);
  assert.equal(dispatched, 1);

  assert.equal(await archiveThread(ref, baseOptions({
    guardScheduledArchive: true,
    confirmScheduled: async () => { scheduledPrompts++; return true; }
  })), "archived");
  assert.equal(scheduledPrompts, 2);
  assert.equal(plainPrompts, 1);
  assert.equal(dispatched, 2);
});

test("multiEnvSupport and scheduledArchiveGuard stay off by default and enable remote quota fallback and env badges", { timeout: 30000 }, t => withChat(t, async page => {
  await page.evaluate(async () => {
    const detail = JSON.stringify({ schemaVersion: 7, environmentId: "remote-dev", threadId: "remote-t1",
      snapshot: { snapshotSequence: 5, projection: {
        thread: { id: "remote-t1", providerInstanceId: "remote-codex", activeProviderThreadId: "session" },
        providerThreads: [{ id: "session", contextUsage: { usedTokens: 4200, maxTokens: 10000 } }]
      } }
    });
    const packed = new Blob([detail]).stream().pipeThrough(new CompressionStream("gzip"));
    const gzip = new Uint8Array(await new Response(packed).arrayBuffer());
    const req = indexedDB.open("t3code:connection-runtime", 5);
    const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const tx = db.transaction(["shell", "thread", "server-config"], "readwrite");
    tx.objectStore("thread").put({ head: detail.slice(0, detail.indexOf('"projection":')), gzip }, "remote-dev:remote-t1");
    tx.objectStore("shell").put(JSON.stringify({
      schemaVersion: 3, environmentId: "remote-dev", origin: "http://127.0.0.1:13773",
      snapshot: {
        snapshotSequence: 5,
        projects: [{ id: "p-remote", workspaceRoot: "/srv/workspace/demo-app" }],
        threads: [{
          id: "remote-t1", projectId: "p-remote", title: "Remote build check", status: "idle",
          creationSource: "mcp", delegatedFrom: { environmentId: "a", threadId: "thread:1" },
          providerInstanceId: "remote-codex", modelSelection: { instanceId: "remote-codex", model: "gpt-5.4" },
          updatedAt: "2026-12-10T12:00:00.000Z"
        }]
      }
    }), "remote-dev");
    tx.objectStore("server-config").put(JSON.stringify({
      schemaVersion: 1, environmentId: "remote-dev",
      config: {
        environmentName: "Devbox",
        providers: [{
          instanceId: "remote-codex", driver: "codex", displayName: "Remote Codex",
          usageLimits: {
            checkedAt: new Date().toISOString(),
            windows: [
              { id: "5h", kind: "primary", usedPercent: 18, windowDurationMins: 300 },
              { id: "7d", kind: "secondary", usedPercent: 25, windowDurationMins: 10080 }
            ]
          }
        }]
      }
    }), "remote-dev");
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
    document.querySelector("#remote").dataset.threadItem = "remote-dev:remote-t1";
    window.__TSR_ROUTER__.navigate({ params: { environmentId: "remote-dev", threadId: "remote-t1" } });
  });

  await page.waitFor("默认关闭多环境适配时不显示远端限额", () =>
    location.pathname === "/remote-dev/remote-t1" && !ui("hud", ".ir-hud")?.innerText.includes("75%"));
  await page.waitFor("远程会话从压缩缓存恢复自己的上下文占比", () => ui("hud", '[data-part="context"]')?.textContent === "42%");

  await page.click("#go-settings");
  await page.waitFor("外观设置已挂载", () => !!ui("settings", '[aria-label="会话栏"]'));
  await page.click('[aria-label="会话栏"]', "settings");
  const defaults = await page.evaluate(() => ({
    guard: ui("settings", '[data-setting="scheduledArchiveGuard"]')?.getAttribute("aria-checked"),
    multiEnv: ui("settings", '[data-setting="multiEnvSupport"]')?.getAttribute("aria-checked"),
    removedConnect: !!ui("settings", '[data-setting="connectionDiagnostics"]'),
    removedAudit: !!ui("settings", '[data-setting="configAudit"]')
  }));
  assert.deepEqual(defaults, { guard: "false", multiEnv: "false", removedConnect: false, removedAudit: false });

  await selectLanguage(page, "settings", "en");
  await page.waitFor("英文标签正确翻译", () =>
    ui("settings", '[data-setting="multiEnvSupport"]')?.closest(".ir-setting-row")?.innerText.includes("Multi-environment sidebar badges"));
  await selectLanguage(page, "settings", "zh");

  await page.click('[data-setting="multiEnvSupport"]', "settings");
  await page.evaluate(() => window.__TSR_ROUTER__.navigate({ params: { environmentId: "remote-dev", threadId: "remote-t1" } }));

  await page.waitFor("开启多环境适配后，聊天窗自动回退显示远端 T3 上报的周限额 75%", () =>
    ui("hud", ".ir-hud")?.checkVisibility() && ui("hud", ".ir-hud")?.innerText.includes("75%"));

  await page.evaluate(() => window.__TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "thread:1" } }));
  await page.waitFor("切回本机不沿用远程读数", () => ui("hud", '[data-part="context"]')?.textContent === "35%");
  await page.waitFor("切回本机后父会话展示跨环境子任务入口", () => !!ui("relation-links", '[data-related="jobs"]'));
  await page.click('[data-related="jobs"]', "relation-links");
  await page.waitFor("开启多环境适配后，跨环境子任务行显示 Devbox 环境标签", () =>
    ui("relation-links", ".ir-rel-env")?.textContent === "Devbox");
}, { paired: true, preferences: { context: true } }));
