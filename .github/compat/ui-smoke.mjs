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
    const hud = page.locator("button.ir-hud:visible").first();
    const quota = remaining => hud.locator('[data-part="week"]').filter({ hasText: `${remaining}%` }).waitFor();
    await quota(81);
    await hud.click();
    await page.locator(".ir-detail:visible").waitFor();
    await page.keyboard.press("Escape");
    const row = id => page.locator(`li[data-thread-item="${environmentId}:${id}"]:visible [data-sidebar-row]`).first();
    await row(second.id).click();
    await quota(32);
    await row(parent.id).click();
    await quota(81);
    console.log("Release UI: composer details and quota isolation across two sample instances passed");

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
    await page.locator(`[data-side-chat-pane="${child.id}"]:visible`).waitFor();
    assert.equal(new URL(page.url()).pathname, `/${environmentId}/${parent.id}`);
    console.log("Release UI: child thread opened in the native right panel with the parent still selected");
  } finally { await browser.close(); }
}
