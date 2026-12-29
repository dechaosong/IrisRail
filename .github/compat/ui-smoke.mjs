import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collaborationFixture } from "../../test/collaboration-history-fixture.mjs";

export async function checkInterface({ browser, origin, cookieForOrigin, environmentId, threads, dir }) {
  const [parent, second, child] = threads;
  const stamp = new Date().toISOString();
  const message = { id: "sample-note", threadId: parent.id, role: "user", text: "Count the map symbols.",
    attachments: [], createdAt: stamp, updatedAt: stamp };
  const sampleQuota = new Map([[parent.provider, 19], [second.provider, 68]]);
  function addLineage(thread) {
    if (thread?.id === child.id) Object.assign(thread, { createdBy: "agent", creationSource: "mcp",
      lineage: { rootThreadId: parent.id, parentThreadId: parent.id, relationshipToParent: "subagent" } });
  }
  function addReadings(providers) {
    for (const provider of providers ?? []) {
      if (sampleQuota.has(provider.instanceId)) Object.assign(provider, { enabled: true, auth: { status: "authenticated" },
        usageLimits: { checkedAt: stamp, windows: [{ id: "weekly", label: "Weekly", kind: "weekly",
          usedPercent: sampleQuota.get(provider.instanceId) }] } });
    }
  }
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  let collaboration;
  try {
    await context.addCookies([cookieForOrigin]);
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/orchestration/")) return route.continue();
      const selected = /^\/api\/orchestration\/(?:v2\/)?threads\/([^/]+)$/.exec(url.pathname);
      const history = selected && collaboration?.get(decodeURIComponent(selected[1]));
      if (history) return route.fulfill({ json: history });
      const reply = await route.fetch({ maxRedirects: 0 });
      if (!reply.ok() || !reply.headers()["content-type"]?.includes("json")) return route.fulfill({ response: reply });
      const json = await reply.json();
      json.threads?.forEach(addLineage);
      if (json.projection) {
        addLineage(json.projection.thread);
        if (json.projection.thread.id === parent.id) json.projection.messages.push(message);
      }
      return route.fulfill({ response: reply, json });
    });
    await context.routeWebSocket("**/*", socket => {
      const url = new URL(socket.url());
      if (url.host !== new URL(origin).host) return socket.close();
      const peer = socket.connectToServer();
      if (!url.searchParams.has("wsTicket") || url.searchParams.has("clientSurface")) return;
      peer.onMessage(raw => {
        let frame;
        try { frame = JSON.parse(String(raw)); } catch { return socket.send(raw); }
        for (const item of Array.isArray(frame) ? frame : [frame]) {
          for (const value of item.values ?? []) {
            value.snapshot?.threads?.forEach(addLineage);
            addLineage(value.thread);
            addReadings(value.config?.providers ?? value.payload?.providers);
          }
        }
        socket.send(JSON.stringify(frame));
      });
    });
    await context.addInitScript(() => {
      window.showSaveFilePicker = undefined;
      localStorage.setItem("irisrail.settings.v1", JSON.stringify({ collaboration: true }));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${origin}/${environmentId}/${parent.id}`);
    await page.locator("[data-chat-composer-main-surface]").first().waitFor();
    await page.addScriptTag({ path: fileURLToPath(new URL("../../dist/irisrail.user.js", import.meta.url)) });
    const hud = page.locator('[data-irisrail-host="hud"] button.ir-hud:visible');
    const quota = remaining => hud.locator('[data-part="week"]').filter({ hasText: `${remaining}%` }).waitFor();
    await quota(81);
    await hud.click();
    await page.locator(".ir-detail:visible").getByRole("button", { name: /^(Open settings|打开设置)$/i }).click();
    const settings = page.locator("dialog.ir-modal[open]");
    await settings.getByRole("tab", { name: /^(Sidebar|会话栏)$/ }).click();
    await settings.getByRole("radio", { name: /^⋯ (menu|菜单)$/i }).click();
    await settings.locator('[data-pick="export"][aria-pressed="false"]').click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const row = id => page.locator(`li[data-thread-item="${environmentId}:${id}"]:visible [data-sidebar-row]`).first();
    await row(second.id).click();
    await quota(32);
    await row(parent.id).click();
    await quota(81);
    console.log("Release UI: composer details and quota isolation across two sample instances passed");

    // A linked desktop row relies on the host's persisted shell. The live HTTP
    // checks above still pass when a new T3 cache schema breaks that path.
    const runtime = await readFile(new URL("../../dist/ui-runtime.js", import.meta.url), "utf8");
    const readCache = await page.evaluateHandle(runtime.replace('modules["src/runtime/index.js"].boot();',
      'return modules["src/adapters/snapshots.mjs"].readCache;'));
    await page.waitForFunction(async ({ readCache, environmentId, threadId, provider }) => {
      const { shell, detail } = await readCache({ environmentId, threadId }, indexedDB);
      return shell?.threads.some(thread => thread.id === threadId) && detail?.providerInstanceId === provider;
    }, { readCache, environmentId, threadId: parent.id, provider: parent.provider }, { polling: 250 });
    await readCache.dispose();
    console.log("Release UI: Iris read the sidebar row and thread details from T3's own IndexedDB snapshots");

    // Use the release's composer, navigation and history reader. Only the
    // collaboration payloads are synthetic. No provider work is dispatched.
    collaboration = collaborationFixture(parent.id).histories;
    await page.locator(".ir-team-trigger:visible").click();
    assert.equal(await page.locator(".ir-team-discussion select").inputValue(), "2");
    await page.locator(".ir-team-history:visible").click();
    const log = page.locator(".ir-team-record:visible");
    await log.locator('.ir-log-outcome[data-confirmed="true"]').waitFor();
    assert.equal(await log.locator(".ir-log-story .ir-log-statement").count(), 8);
    await log.locator(".ir-log-step").nth(2).click();
    await log.locator('[data-part="current"]').click();
    await log.locator('.ir-log-dialogue [data-kind="supplement"]').waitFor();
    assert.equal(await log.locator(".ir-log-dialogue .ir-log-line").count(), 3);
    await log.locator(".ir-log-back").click();
    assert.equal(await log.locator('.ir-log-step[aria-pressed="true"] b').innerText(), "v3");
    await log.locator("#ir-log-tab-1").click();
    assert.equal(await log.locator(".ir-log-block").count(), 11);
    await log.locator(".ir-log-block").nth(8).click();
    await log.locator(".ir-log-inspect").click();
    assert.equal(await log.locator('.ir-log-dialogue [data-kind="supplement"]').count(), 2);
    await log.locator(".ir-log-back").click();
    assert.equal(await log.locator(".ir-log-group").count(), 3);
    await log.locator("#ir-log-tab-2").click();
    await log.locator('[data-kind="supplement"]').first().waitFor();
    assert.equal(await log.locator('[data-kind="supplement"]').count(), 4);
    assert.equal(await log.locator(".ir-log-line").count(), 26);
    const author = collaboration.get("member-1").projection;
    const reviewer = collaboration.get("member-2").projection;
    Object.assign(author.messages.find(m => m.id === "extra-13"),
      { senderThreadId: reviewer.thread.id, text: "【协作｜时段差异｜v2｜质疑】分母一致吗？" });
    Object.assign(reviewer.messages.find(m => m.id === reviewer.runs[1].userMessageId),
      { senderThreadId: author.thread.id, text: "【协作｜时段差异｜v2｜回应】采纳，已撤回。" });
    await log.locator("#ir-log-tab-0").click();
    await log.locator(".ir-detail-head .ir-icon").first().click();
    await log.locator(".ir-log-peers").click();
    await log.locator(".ir-log-direct .ir-log-row").nth(1).waitFor();
    assert.equal(await log.locator('.ir-log-direct [data-kind="peer"]').count(), 2);
    await log.locator(".ir-log-related summary").click();
    await log.locator(".ir-log-related [data-state=复验通过]").waitFor();
    await page.keyboard.press("Escape");
    await log.waitFor({ state: "hidden" });
    collaboration = null;
    console.log("Release UI: discussion settings, revision history, cross-run direct messages and source navigation passed with synthetic messages");

    const draftText = "Check the tide tables, trail markers and opening times along the coastal route.";
    await page.getByRole("button", { name: /^(New thread|新建会话)$/i }).click({ modifiers: ["Shift"] });
    await page.waitForURL("**/draft/**");
    const editor = page.getByRole("textbox", { name: /New thread|新建会话|新会话/i });
    await editor.fill(draftText);
    await row(parent.id).click();
    const draft = page.getByTestId("sidebar-draft-row").filter({ hasText: draftText });
    const preview = draft.getByText(draftText, { exact: true });
    await preview.waitFor();
    const layout = await preview.evaluate(line => ({
      bottomGap: line.closest("[data-sidebar-row]").getBoundingClientRect().bottom - line.getBoundingClientRect().bottom,
      padding: parseFloat(getComputedStyle(line.parentElement).paddingBottom),
      truncated: line.scrollWidth > line.clientWidth && getComputedStyle(line).textOverflow === "ellipsis",
    }));
    assert.equal(Math.round(layout.bottomGap), Math.round(layout.padding), "only the native padding follows the draft preview");
    assert.ok(layout.truncated, "a long draft preview fits within the sidebar");
    await draft.press("Enter");
    await page.waitForURL("**/draft/**");
    await editor.filter({ hasText: draftText }).waitFor();
    assert.equal(await editor.innerText(), draftText);
    await row(parent.id).click();
    await quota(81);
    console.log("Release UI: standalone draft height, long preview and keyboard reopening passed");

    const parentRow = row(parent.id);
    await parentRow.hover();
    await parentRow.locator('[data-action="more"]').click();
    await page.getByRole("menuitem", { name: /^Export Markdown$|^导出 Markdown$/i }).click();
    const dialog = page.locator("dialog.ir-export[open]");
    await dialog.getByText(`${parent.title}.md`, { exact: true }).waitFor();
    const downloading = page.waitForEvent("download");
    await dialog.locator(".ir-export-actions button").last().click();
    const download = await downloading;
    assert.equal(download.suggestedFilename(), `${parent.title}.md`);
    const path = join(dir, "export.md");
    await download.saveAs(path);
    assert.equal(await readFile(path, "utf8"), `# ${parent.title}\n\n## User · ${stamp}\n\n${message.text}\n`);
    console.log("Release UI: row menu export, suggested filename and downloaded Markdown contents passed");

    await page.locator('[data-related="jobs"]:visible').first().click();
    await page.locator(`[data-focus="${environmentId}:${child.id}"]:visible`).click();
    const sideHud = page.locator(`[data-side-chat-pane="${child.id}"]:visible [data-irisrail-host="side-hud"]`);
    await sideHud.locator('button.ir-hud [data-part="week"]').filter({ hasText: "32%" }).waitFor();
    assert.ok(await sideHud.evaluate(host => {
      const controls = host.previousElementSibling, actions = host.parentElement;
      const picker = controls?.querySelector("[data-chat-provider-model-picker], [data-chat-provider-unavailable]");
      const next = host.nextElementSibling;
      if (!controls?.matches("[data-chat-composer-footer-controls]") || !picker || !next ||
          !actions.matches('[data-chat-composer-actions="right"]')) return false;
      const hud = host.getBoundingClientRect(), model = picker.getBoundingClientRect(), trailing = next.getBoundingClientRect();
      return model.width > 0 && hud.width > 0 && model.right <= hud.left + 1 && hud.right <= trailing.left + 1 &&
        Math.min(model.bottom, hud.bottom, trailing.bottom) > Math.max(model.top, hud.top, trailing.top);
    }), "child usage shares the native model/voice/send row without overlap");
    await quota(81);
    await sideHud.locator("button.ir-hud").click();
    await sideHud.locator(".ir-detail:visible").getByRole("button", { name: /Refresh usage|刷新用量/ }).waitFor();
    assert.equal(await sideHud.locator("[data-part=tps], .ir-spark-card").count(), 0);
    await sideHud.locator(".ir-detail:visible").getByRole("button", { name: /^(Open settings|打开设置)$/ }).click();
    const sideSetting = settings.locator('[role=tabpanel]:visible [data-setting="sideUsage"]');
    assert.ok(await sideSetting.evaluate(toggle => toggle.matches(":focus") && toggle.checkVisibility()));
    assert.equal(await sideSetting.evaluate(toggle => toggle.closest("[role=tabpanel]").id), "ir-modal-panel-0");
    assert.deepEqual(await settings.locator(".ir-related-settings [role=switch]").evaluateAll(
      switches => switches.map(toggle => toggle.dataset.setting)),
      ["subagents", "subtaskStripe", "subtaskTint", "sideChatColors", "sideChatUnread"]);
    assert.equal(new URL(page.url()).pathname, `/${environmentId}/${parent.id}`);
    console.log("Release UI: child quota beside the native model picker, separate parent quota, child details and direct settings focus passed");
  } finally { await context.close(); }
}
