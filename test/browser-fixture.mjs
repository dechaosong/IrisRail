import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bounded, shell } from "./fixtures.mjs";
import { servePage, withEdge } from "./edge.mjs";
import { shellData, threadData } from "../src/adapters/snapshots.mjs";
import { antigravityQuota } from "../src/desktop/provider-quotas.mjs";

async function bootFixture(paired, liveStore) {
  window.ui = (host, selector) => document.querySelector(`[data-irisrail-host="${host}"]`)?.shadowRoot.querySelector(selector);
  const main = document.querySelector("main");
  function route() {
    const id = location.pathname === "/settings/appearance" ? "appearance" : "chat";
    main.replaceChildren(document.getElementById(id).content.cloneNode(true));
  }
  document.querySelector("nav").addEventListener("click", event => {
    const link = event.target.closest("a");
    if (link) { event.preventDefault(); history.pushState(null, "", link.href); route(); }
  });
  window.addEventListener("popstate", route);
  route();
  window.__TSR_ROUTER__ = { navigate({ params }) {
    history.pushState(null, "", params.draftId ? `/draft/${params.draftId}` : `/${params.environmentId}/${encodeURIComponent(params.threadId)}`); route();
  } };
  let saved = { draftsByThreadKey: {} };
  const store = liveStore ? (await import("/assets/utils-BRWZdN09.js")).F : { getState: () => saved, set(state) { saved = state; } };
  window.choose = (instanceId, model, persist = true) => {
    const state = structuredClone(store.getState()), key = location.pathname.startsWith("/draft/") ? "new" : "a:thread:1";
    state.draftsByThreadKey[key] = { activeProvider: instanceId, modelSelectionExplicit: true, modelSelectionByProvider: { [instanceId]: { instanceId, model } } };
    if (persist) localStorage.setItem("t3code:composer-drafts:v1", JSON.stringify({ version: 9, state }));
    store.set(state);
  };
  const request = async (name, body) => (await fetch(`/fixture/${name}`, { method: "POST", body: JSON.stringify(body) })).json();
  window.fixtureConnected = paired;
  window.fixtureDesktop = paired && { status: () => ({ daemon: "ready", connection: fixtureConnected ? "connected" : "disconnected", desktop: "connected", environmentId: "a" }),
    connection: id => fixtureConnected && id === "a" ? { environmentId: id, view: ref => request("view", ref), dispatch: command => request("command", command) } : null, request, close() {} };
  document.querySelector("#live [data-sidebar-row]").addEventListener("click", () => window.__TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "thread:1" } }));
  document.querySelector("#new-thread").addEventListener("click", () => window.__TSR_ROUTER__.navigate({ params: { draftId: "new" } }));
  if (paired) {
    const state = { draftsByThreadKey: {}, draftThreadsByThreadKey: { new: { environmentId: "a", projectId: "project" } },
      stickyActiveProvider: "demo_secondary", stickyModelSelectionByProvider: { demo_secondary: { instanceId: "demo_secondary", model: "gemini-fast" } } };
    localStorage.setItem("t3code:composer-drafts:v1", JSON.stringify({ version: 9, state })); store.set(state);
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("t3code:connection-runtime", 5);
    request.onupgradeneeded = () => { for (const store of ["shell", "thread", "server-config"]) request.result.createObjectStore(store); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction("server-config", "readwrite");
  tx.objectStore("server-config").put(JSON.stringify({
    environmentId: "a", schemaVersion: 1, config: {
      keybindings: [{ command: "commandPalette.toggle", shortcut: { key: "k", modKey: true } }],
      providers: [{ instanceId: "demo-primary", usageLimits: { windows: [
        { id: "5h", label: "5h", kind: "session", usedPercent: 33, resetsAt: new Date(Date.now() + 300000).toISOString() },
        { id: "w", label: "Weekly", kind: "weekly", usedPercent: 41 }
      ] } }]
    }
  }), "a");
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  db.close();
  for (const source of ["/bridge.js", "/runtime.js", "/runtime.js"]) await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = source; script.onload = resolve; script.onerror = reject; document.head.append(script);
  });
}

function pageHtml(paired, liveStore) {
  const row = `<div role="button" tabindex="0" data-sidebar-row="a:thread:1" data-testid="sidebar-row-card" aria-current="page">
    <span>合成会话</span><span class="group/sidebar-status-slot">●</span>
    <div class="mt-0.5"><svg class="text-icon-muted" width="12" height="12"></svg><span class="flex-1 truncate">MacBook Pro</span><span class="ml-auto">MC</span><span>+2 −1</span></div></div>`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
    :root { --foreground:#202124; --background:#fff; --popover:#fff; --muted-foreground:#666; --border:#bbb;
      --primary:#245ad4; --ring:#316eda; --success:#00a653; font:14px system-ui; }
    * {box-sizing:border-box} body {margin:0}
    #root {display:grid;grid-template-columns:260px minmax(0,1fr);height:100vh}
    aside {display:flex;flex-direction:column;min-height:0} nav {display:flex;gap:12px;padding:8px}
    [data-slot=scroll-area] {overflow:hidden;flex:1} [data-slot=scroll-area-viewport] {height:100%;overflow:auto}
    ul {padding:0;margin:0;list-style:none} [data-sidebar-row] {height:38px;display:flex;align-items:center;padding:4px 8px}
    [data-sidebar-row]>:first-child {margin-right:auto} [inert] {pointer-events:none}
    [data-sidebar-row] {position:relative} [data-sidebar-row] > .mt-0\\.5 {display:flex;align-items:center;position:absolute;bottom:0;left:8px;right:8px;font-size:9px;gap:4px}
    .flex-1 {flex:1}.ml-auto {margin-left:auto}
    main {display:grid;align-items:end;padding:16px;min-width:0} [data-slot=composer-host] {min-width:0}
    textarea {width:100%;height:72px} [data-chat-composer-footer], [data-chat-composer-actions], [data-chat-composer-footer-controls] {display:flex;align-items:center;gap:6px}
    [data-chat-composer-actions] {flex:1;min-width:0;justify-content:flex-end}
    [data-chat-composer-footer-controls], [data-chat-composer-actions] button {flex:none}
    #model {width:112px} #voice,#send {width:32px} [data-settings-page-scroll] {height:100%;overflow:auto}
    @media(max-width:479px) {#root {grid-template-columns:1fr} aside {display:none}}
    </style><body><div id="root">
    <aside data-slot="sidebar-inner"><nav><a id="go-chat" href="/a/thread%3A1">会话</a><a id="go-settings" href="/settings/appearance">外观</a><button id="new-thread" aria-label="New thread">＋</button></nav>
    <div data-slot="scroll-area"><div data-slot="scroll-area-viewport"><div data-slot="sidebar-content">
    <ul inert><li data-thread-item="a:thread:1">${row}</li></ul><ul>
    <li inert data-thread-item="a:thread:1">${row}</li><li id="live" data-thread-item="a:thread:1">${row}</li>
    ${paired ? `<li id="remote" data-thread-item="remote:thread:1">${row.replace("MacBook Pro", "Remote Linux")}</li>` : ""}</ul>
    </div></div></div></aside><main></main></div>
    <template id="chat"><div data-slot="composer-host"><div data-chat-composer-main-surface="true"><textarea aria-label="草稿"></textarea>
    <div data-chat-composer-footer="true"><div data-chat-composer-actions="right"><div data-chat-composer-footer-controls="true">
    <button id="model">模型</button></div><button id="voice">麦</button><button id="send">发</button></div></div></div></div></template>
    <template id="appearance"><div data-settings-page-scroll><div><section id="appearance-interface">外观</section>
    <section id="native-appearance-end">原生外观选项</section></div></div></template>
    <script>window.fixtureReady = (${bootFixture})(${Boolean(paired)},${Boolean(liveStore)});</script></body></html>`;
}

export async function withChat(t, run, { paired = false, large = false, liveStore = true } = {}) {
  let runtime = await readFile(new URL("../dist/ui-runtime.js", import.meta.url), "utf8");
  if (paired) runtime = runtime.replace('modules["src/runtime/index.js"].boot();', 'if (!document.querySelector("#irisrail-root")) modules["src/runtime/index.js"].install(window, window.fixtureDesktop);');
  const bridge = await readFile(new URL("../dist/edge-mv3/navigation-bridge.js", import.meta.url));
  const detail = bounded(), requests = [];
  const data = shell(), commands = [], refreshes = [], views = [];
  const week = { kind: "weekly", id: "week", label: "周", usedPercent: 11, remainingPercent: 89 };
  const quotas = { "demo-primary": { status: "ready", instanceId: "demo-primary", label: "Codex", plan: "Pro 套餐", creditsBalance: 19632.08, pools: { default: { windows: [week] } } },
    "sample-proxy": { status: "proxy", instanceId: "sample-proxy", label: "Magpie" } };
  for (const [id, remaining] of [["antigravity", 0.75], ["demo_secondary", 0.43]]) {
    quotas[id] = { instanceId: id, label: id, ...antigravityQuota({ quota: { groups: [{ buckets: [
      { id: "gemini-weekly", remaining_fraction: remaining }, { id: "gemini-5h", remaining_fraction: 0.63 },
      { id: "3p-weekly", remaining_fraction: 0.05 }, { id: "3p-5h", remaining_fraction: 0.20 }
    ] }] } }) };
  }
  detail.projection.providerThreads = [{ id: "provider-thread", contextUsage: { usedTokens: 35, maxTokens: 100,
    uncachedInputTokens: 56, cachedInputTokens: 844, cacheCreationTokens: 100, outputTokens: 400 }, updatedAt: "2026-11-01T00:00:00Z" }];
  if (large) Object.assign(detail.projection.providerThreads[0].contextUsage, { usedTokens: 487623, maxTokens: 1048576 });
  detail.projection.providerTurns = [{ id: "turn", providerThreadId: "provider-thread", status: "completed", startedAt: 1000, completedAt: 2000,
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens: 58, cachedInputTokens: large ? 29700000 : 844,
      uncachedInputTokens: large ? 139000 : 56, cacheCreationTokens: large ? 7200 : 100 } }];
  const origin = await servePage(t, async (request, response) => {
    const path = request.url;
    if (path === "/assets/utils-BRWZdN09.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(
      "let state = { draftsByThreadKey: {} }; const listeners = new Set(); export const F = {getState:()=>state, subscribe:callback=>listeners.add(callback), set(next){state=next; for(const listener of listeners) listener()}};");
    if (path === "/bridge.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(bridge);
    if (path === "/runtime.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(runtime);
    if (path === "/a/thread%3A1") return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(pageHtml(paired, liveStore));
    response.setHeader("content-type", "application/json");
    if (path.startsWith("/fixture/")) {
      let text = ""; for await (const chunk of request) text += chunk;
      const body = JSON.parse(text);
      if (path === "/fixture/command") { commands.push(body); return response.end('{"ok":true}'); }
      if (path === "/fixture/refresh-quota") { refreshes.push(body); return response.end(JSON.stringify(quotas[body.instanceId])); }
      views.push(body);
      return response.end(JSON.stringify({ shell: shellData(data), detail: threadData(detail, body.threadId), quotas, config: { providers: [] } }));
    }
    if (path === "/.well-known/t3/environment") return response.end(JSON.stringify({ environmentId: "a", orchestrationProtocolVersion: 2 }));
    if (path === "/api/orchestration/shell" || path === "/api/orchestration/threads/thread%3A1/bounded") {
      requests.push(request.headers["x-t3-orchestration-protocol"]);
      return response.end(JSON.stringify(path.endsWith("/bounded") ? detail : shell()));
    }
    response.writeHead(404).end();
  });
  await withEdge(t, origin + "/a/thread%3A1", async page => {
    await page.evaluate(() => window.fixtureReady.then(() => true));
    await page.waitFor("会话快照与官方周额度", (week, large) => ui("hud", ".ir-hud")?.textContent.includes(week) &&
      ui("hud", '.ir-hud [data-part="context"]')?.textContent === (large ? "46.5%" : "35%") && document.querySelector("#live").dataset.irisrailState === "completed-unread",
    paired ? "89%" : "59%", large);
    await run(page, { data, detail, quotas, commands, refreshes, views });
  });
  if (paired) assert.ok(views.length > 0);
  else assert.ok(requests.length >= 2 && requests.every(value => value === "2"));
}
