import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function checkInterface({ bundle, origin, cookie, environmentId, threads, dir }) {
  const { chromium } = await import(pathToFileURL(join(bundle, "node_modules/playwright-core/index.mjs")).href);
  const browser = await chromium.launch({ channel: "msedge", executablePath: process.env.IRISRAIL_TEST_EDGE,
    args: ["--disable-background-networking", "--disable-component-update", "--use-mock-keychain"] });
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
  try {
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
    const equals = cookie.indexOf("=");
    await context.addCookies([{ name: cookie.slice(0, equals), value: cookie.slice(equals + 1), url: origin, httpOnly: true }]);
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/orchestration/")) return route.continue();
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
    assert.equal(await settings.locator(".ir-related-settings [role=switch]").count(), 4);
    assert.equal(new URL(page.url()).pathname, `/${environmentId}/${parent.id}`);
    console.log("Release UI: child quota beside the native model picker, separate parent quota, child details and direct settings focus passed");
  } finally { await browser.close(); }
}
