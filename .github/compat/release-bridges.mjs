import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { compareVersions } from "./releases.mjs";

// Inspect already requested host modules by their store contract, independently of the
// bridge's chunk names and minified exports. Only import scripts containing the store field.
async function findStore(page, field) {
  const store = await page.evaluateHandle(async field => {
    const scripts = performance.getEntriesByType("resource").filter(entry => {
      const url = new URL(entry.name);
      return ["link", "script"].includes(entry.initiatorType) && url.origin === location.origin &&
        url.pathname.startsWith("/assets/") && url.pathname.endsWith(".js");
    });
    for (const url of new Set(scripts.map(entry => entry.name))) {
      if (!(await (await fetch(url)).text()).includes(field)) continue;
      const module = await import(url);
      const store = Object.values(module).find(value => typeof value?.subscribe === "function" && value.getState?.()?.[field]);
      if (store) return store;
    }
  }, field);
  assert.ok(await store.evaluate(value => !!value), `live host store with ${field}`);
  return store;
}

async function nextReply(page, name) {
  const receipt = await page.evaluateHandle(name => {
    const receipt = {};
    document.addEventListener(name, event => { receipt.result = JSON.parse(event.detail); }, { once: true });
    return receipt;
  }, name);
  return async () => {
    try { return await (await page.waitForFunction(receipt => receipt.result, receipt)).jsonValue(); }
    catch (cause) { throw new Error(`Release bridge did not return ${name}`, { cause }); }
  };
}

function watchFileGrants(page, path) {
  const grants = [];
  page.on("websocket", socket => {
    const pending = new Map();
    socket.on("framesent", ({ payload }) => {
      let frame;
      try { frame = JSON.parse(String(payload)); } catch { return; }
      if (frame.tag === "assets.createUrl" && frame.payload?.resource?.path === path) {
        pending.set(String(frame.id), frame.payload.resource);
      }
    });
    socket.on("framereceived", ({ payload }) => {
      if (!pending.size) return;
      let frame;
      try { frame = JSON.parse(String(payload)); } catch { return; }
      const id = String(frame.requestId), resource = pending.get(id);
      if (resource && frame._tag === "Exit") {
        pending.delete(id);
        if (frame.exit?._tag === "Success") grants.push({ resource, relativeUrl: frame.exit.value.relativeUrl });
      }
    });
  });
  return grants;
}

async function checkExternalHtml(page, origin, ref, childId, file, grants, tag) {
  const panel = await findStore(page, "openFile");
  // Use an absolute path so htmlAssetUrl has to invoke the host's file-reference export too.
  await panel.evaluate((store, { ref, path, childId }) => {
    store.getState().openFile(ref, path);
    store.getState().openThread(ref, childId);
  }, { ref, path: file.path, childId });
  const tab = page.locator('[data-right-panel-tab-list] [data-active-tab="false"]').filter({ hasText: file.name });
  await tab.waitFor();
  // Simulate the desktop bridge. The tab, target resolution, T3 client modules,
  // signing RPC and asset HTTP response all come from the release.
  const capture = await page.evaluateHandle(() => {
    const capture = {};
    window.desktopBridge = {
      getClientPlatform: () => "darwin",
      getWindowZoomFactor: () => 1,
      showContextMenu: async items => {
        const external = items.find(item => item.id === "irisrail-open-external" && !item.disabled);
        capture.offered = !!external && items.some(item => item.id === "copy-path");
        return external?.id ?? null;
      },
      openExternal: async url => { capture.url = url; return true; }
    };
    // Exercise T3's zoom lookup while the bridge is installed, before the context click.
    window.dispatchEvent(new Event("resize"));
    document.addEventListener("irisrail:external-browser-failed:v1", () => { capture.failed = true; }, { once: true });
    return capture;
  });
  try {
    const before = grants.length;
    await tab.click({ button: "right" });
    if (compareVersions(tag, "v0.1.17") < 0) {
      await page.waitForFunction(capture => capture.offered !== undefined, capture);
      assert.equal(await capture.evaluate(value => value.offered), true, "native file menu offers external open");
    } else {
      const menu = page.getByRole("menu");
      await menu.getByRole("menuitem", { name: /^(Copy path|复制路径)$/i }).waitFor();
      const external = menu.getByRole("menuitem", { name: /^(Open in system browser|在系统浏览器中打开)$/i });
      await external.waitFor();
      assert.equal(await external.count(), 1);
      assert.ok(await external.isEnabled());
      await external.click();
      assert.equal(await capture.evaluate(value => value.offered), undefined);
    }
    await page.waitForFunction(capture => !!capture.url || capture.failed, capture);
    const signed = await capture.evaluate(value => value.url);
    assert.ok(signed, "htmlAssetUrl resolved the selected file through the released T3 modules");
    const url = new URL(signed);
    assert.ok(url.origin === origin && /^\/api\/assets\/[^/]+\/[^/]+$/.test(url.pathname), "host issued an asset URL");
    assert.equal(decodeURIComponent(url.pathname.split("/").at(-1)), file.name);
    const grant = grants.slice(before).find(item => new URL(item.relativeUrl, origin).href === signed);
    assert.ok(grant, "external open received the URL returned by this file menu's assets.createUrl RPC");
    assert.deepEqual(grant.resource, { _tag: "workspace-file", threadId: ref.threadId, path: file.path });
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
    assert.ok((await response.text()).includes(file.marker), "signed GET returned this run's HTML fixture");
    console.log("Release bridge: external browser menu signed the background HTML file and its URL served the fixture");
  } finally {
    await page.evaluate(() => { delete window.desktopBridge; });
  }
}

// Exercise the released client's own family reader and command dispatcher.
// Only the desktop host identity is simulated. The disposable thread has no
// checkpoint, so the real server must reject the ordinary branch request.
async function checkLinkedThreads(page, environmentId, threadId) {
  const result = await page.evaluate(async ({ environmentId, threadId }) => {
    const root = document.body.appendChild(document.createElement("div"));
    root.id = "irisrail-root";
    root.dataset.channel = "daemon";
    document.documentElement.dataset.irisrailHostEnv = "fixture-desktop";
    const key = environmentId + ":" + threadId, targetThreadId = crypto.randomUUID();
    const emit = (type, detail) => !root.dispatchEvent(new CustomEvent(type, {
      bubbles: true, cancelable: true, detail: JSON.stringify(detail)
    }));
    const read = (type, accepts) => new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 5000);
      root.addEventListener(type, event => {
        const data = JSON.parse(event.detail);
        if (accepts(data)) { clearTimeout(timeout); resolve(data); }
      });
    });
    try {
      const rows = read("irisrail:family-rows:v1", reply => reply.families.some(family =>
        family.environmentId === environmentId && family.rows.some(row => row.id === threadId)));
      if (!emit("irisrail:watch-families:v1", { revision: 1, keys: [key] }) || !await rows) return "missing family";
      const fork = read("irisrail:fork-linked-result:v1", reply => reply.targetThreadId === targetThreadId);
      if (!emit("irisrail:fork-linked:v1", { key, targetThreadId })) return "unsupported branch";
      return (await fork)?.code;
    } finally {
      emit("irisrail:watch-families:v1", { revision: 2, keys: [] });
      root.remove();
      delete document.documentElement.dataset.irisrailHostEnv;
    }
  }, { environmentId, threadId });
  assert.equal(result, "fork_no_checkpoint");
  console.log("Release bridge: linked family and checkpoint rejection passed");
}

export async function checkReleaseBridges({ browser, origin, cookieForOrigin, environmentId, threads, htmlFile, tag, projectId: expectedProjectId }) {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  try {
    await context.addCookies([cookieForOrigin]);
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.routeWebSocket("**/*", socket => new URL(socket.url()).host === new URL(origin).host ? socket.connectToServer() : socket.close());
    const [parent, second, child] = threads;
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const grants = watchFileGrants(page, htmlFile.path);
    const parentPath = `/${environmentId}/${parent.id}`;
    await page.goto(origin + parentPath);
    await page.locator("[data-chat-composer-main-surface]").first().waitFor();
    await page.evaluate(() => {
      localStorage.setItem("irisrail.settings.v1", JSON.stringify({ rowIcons: ["copy-thread", "copy", "branch"] }));
    });
    await page.addScriptTag({ path: fileURLToPath(new URL("../../dist/edge-mv3/navigation-bridge.js", import.meta.url)) });
    if (compareVersions(tag, "v0.1.18") >= 0) await checkLinkedThreads(page, environmentId, parent.id);
    await page.addScriptTag({ path: fileURLToPath(new URL("../../dist/irisrail.user.js", import.meta.url)) });
    const row = page.locator(`li[data-thread-item="${environmentId}:${parent.id}"]:visible [data-sidebar-row]`).first();
    await row.locator('[data-irisrail-host="row"]').waitFor({ state: "attached" });
    const menuReply = await nextReply(page, "irisrail:row-menu-result:v1");
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Export Markdown$|^导出 Markdown$/i }).click();
    // A DOM fallback can render the same label, but only the native menu hook replies.
    await page.locator("dialog.ir-export[open]").waitFor();
    assert.equal((await menuReply()).action, "export");
    await page.keyboard.press("Escape");
    console.log("Release bridge: native row menu selected IrisRail export");

    // Capture only the synthetic row's clipboard writes inside this disposable context.
    const copied = await page.evaluateHandle(() => {
      const values = [];
      Object.defineProperty(navigator, "clipboard", { value: { async writeText(text) { values.push(text); } } });
      return values;
    });
    await row.hover();
    await row.locator('[data-action="copy-thread"]:visible').click();
    await page.waitForFunction(values => values.length === 1, copied);
    const link = await copied.evaluate(values => values[0]);
    assert.ok(link.includes(environmentId) && link.includes(parent.id), "Copy link identifies the originating thread");
    await row.locator('[data-action="copy"]:visible').click();
    const copyId = page.getByRole("menuitem", { name: /^(Thread ID|会话 ID)$/i });
    await copyId.waitFor();
    assert.equal(await page.getByRole("menuitem", { name: /^(Thread link|Copy link|会话链接|复制链接)$/i }).count(), 0);
    await copyId.click();
    await page.waitForFunction(values => values.length === 2, copied);
    assert.equal(await copied.evaluate(values => values[1]), parent.id);
    console.log("Release bridge: Copy link and Copy other returned the native thread link and ID");

    const request = { requestId: 1, environmentId, parentThreadId: parent.id, childThreadId: child.id,
      fullWidth: false, panelOnly: true, confirmDelete: true };
    const panelReply = await nextReply(page, "irisrail:open-right-thread-result:v1");
    assert.equal(await page.evaluate(request => {
      const send = (name, detail) => !document.dispatchEvent(new CustomEvent(name, { detail, cancelable: true }));
      return send("irisrail:observe-right-thread:v1", "start") && send("irisrail:open-right-thread:v1", JSON.stringify(request));
    }, request), true, "bridge accepted the panel request");
    assert.deepEqual(await panelReply(), { requestId: request.requestId, status: "opened", hostConfirms: true },
      "panel-only bridge and host delete preference");
    await page.locator(`[data-side-chat-pane="${child.id}"]:visible`).waitFor();
    assert.equal(new URL(page.url()).pathname, parentPath);
    assert.deepEqual(await page.evaluate(() => JSON.parse(document.documentElement.dataset.irisrailRightThread)),
      { environmentId, parentThreadId: parent.id, childThreadId: child.id });
    console.log("Release bridge: active child pane, parent route and delete confirmation preference passed");

    await checkExternalHtml(page, origin, { environmentId, threadId: parent.id }, child.id, htmlFile, grants, tag);

    const fullWidth = { ...request, requestId: 2, fullWidth: true, panelOnly: false };
    const mainReply = await nextReply(page, "irisrail:open-right-thread-result:v1");
    assert.equal(await page.evaluate(detail => !document.dispatchEvent(new CustomEvent("irisrail:open-right-thread:v1",
      { detail: JSON.stringify(detail), cancelable: true })), fullWidth), true);
    assert.deepEqual(await mainReply(), { requestId: 2, status: "main", hostConfirms: false });
    await page.waitForURL(url => url.pathname === `/${environmentId}/${child.id}`);
    const panel = await findStore(page, "openFile");
    const surfaces = await panel.evaluate((store, key) => store.getState().byThreadKey[key].surfaces, `${environmentId}:${parent.id}`);
    assert.ok(surfaces.some(item => item.kind === "file" && item.relativePath === htmlFile.path));
    assert.ok(!surfaces.some(item => item.kind === "thread" && item.threadId === child.id));
    console.log("Release bridge: opening the child in main closed only its side tab and retained the file tab");

    const visits = await findStore(page, "markThreadUnread");
    const visibility = await visits.evaluate((store, id) => {
      const visible = () => !document.dispatchEvent(new CustomEvent("irisrail:sidebar-visible:v1", { detail: id, cancelable: true }));
      const original = store.getState().sidebarExcludedEnvironmentIds;
      if (!Array.isArray(original)) return [visible()];
      const before = visible();
      store.setState({ sidebarExcludedEnvironmentIds: [id] });
      const during = visible();
      store.setState({ sidebarExcludedEnvironmentIds: original });
      return [before, during, visible()];
    }, environmentId);
    assert.deepEqual(visibility, compareVersions(tag, "v0.1.17") < 0 ? [true] : [true, false, true],
      "recovery follows the live sidebar filter before persistence");
    const completedAt = "2026-01-02T00:00:00.000Z", key = `${environmentId}:${second.id}`;
    await page.evaluate(input => {
      document.documentElement.dataset.irisrailMarkUnread = JSON.stringify(input);
      document.dispatchEvent(new Event("irisrail:mark-unread:v1"));
    }, { key, completedAt });
    await page.waitForFunction(({ visits, key, expected }) => visits.getState().threadLastVisitedAtById[key] === expected,
      { visits, key, expected: new Date(Date.parse(completedAt) - 1).toISOString() });
    await page.getByRole("button", { name: /^(New thread|新建会话)$/i }).click({ modifiers: ["Shift"] });
    await page.waitForURL("**/draft/**");
    const drafts = await findStore(page, "draftThreadsByThreadKey");
    const selection = await drafts.evaluate(store => {
      const id = location.pathname.split("/").at(-1), model = "irisrail-smoke-draft", state = store.getState();
      const previous = state.draftsByThreadKey[id], provider = "codex";
      store.setState({ draftsByThreadKey: { ...state.draftsByThreadKey, [id]: { ...previous, activeProvider: provider,
        modelSelectionByProvider: { ...previous?.modelSelectionByProvider, [provider]: { instanceId: provider, model } } } } });
      return { published: JSON.parse(document.documentElement.dataset.irisrailSelection),
        draftThreadKey: state.draftThreadsByThreadKey[id]?.threadId ? `${state.draftThreadsByThreadKey[id].environmentId}:${state.draftThreadsByThreadKey[id].threadId}` : undefined,
        persisted: localStorage.getItem("t3code:composer-drafts:v1")?.includes(model) === true, id, model, provider };
    });
    assert.equal(selection.persisted, false, "draft change precedes persistence");
    assert.deepEqual(selection.published, { draftId: selection.id, environmentId, projectId: expectedProjectId, instanceId: selection.provider, model: selection.model,
      ...(selection.draftThreadKey && { draftThreadKey: selection.draftThreadKey }) });
    console.log("Release bridge: in-memory unread timestamp and unpersisted draft model passed");

    const editor = page.getByRole("textbox", { name: /New thread|新建会话|新会话/i });
    const text = "Resume this project draft.";
    await editor.fill(text);
    const projectId = await drafts.evaluate((store, id) => store.getState().draftThreadsByThreadKey[id].projectId, selection.id);
    await row.click();
    await page.waitForURL(url => url.pathname === parentPath);
    const openDraft = detail => page.evaluate(detail => !document.dispatchEvent(new CustomEvent("irisrail:open-draft:v1",
      { detail: JSON.stringify(detail), cancelable: true })), detail);
    assert.equal(await openDraft({ environmentId, threadId: parent.id, projectId: "missing-project" }), false);
    assert.equal(await openDraft({ environmentId, threadId: parent.id, projectId }), true);
    await page.waitForURL(url => url.pathname === `/draft/${selection.id}`);
    await editor.filter({ hasText: text }).waitFor();
    console.log("Release bridge: the matching project draft reopened with its unsent text");
  } finally { await context.close(); }
}
