import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bounded, shell } from "./fixtures.mjs";
import { servePage, withEdge } from "./edge.mjs";

async function bootFixture() {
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
  for (let load = 0; load < 2; load++) await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/runtime.js"; script.onload = resolve; script.onerror = reject; document.head.append(script);
  });
}

function pageHtml() {
  const row = `<div role="button" tabindex="0" data-sidebar-row="a:thread:1" data-testid="sidebar-row-card" aria-current="page">
    <span>合成会话</span><span class="group/sidebar-status-slot">●</span></div>`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
    :root { --foreground:#202124; --background:#fff; --popover:#fff; --muted-foreground:#666; --border:#bbb;
      --primary:#245ad4; --ring:#316eda; --success:#00a653; font:14px system-ui; }
    * {box-sizing:border-box} body {margin:0}
    #root {display:grid;grid-template-columns:260px minmax(0,1fr);height:100vh}
    aside {display:flex;flex-direction:column;min-height:0} nav {display:flex;gap:12px;padding:8px}
    [data-slot=scroll-area] {overflow:hidden;flex:1} [data-slot=scroll-area-viewport] {height:100%;overflow:auto}
    ul {padding:0;margin:0;list-style:none} [data-sidebar-row] {height:38px;display:flex;align-items:center;padding:4px 8px}
    [data-sidebar-row]>:first-child {margin-right:auto} [inert] {pointer-events:none}
    main {display:grid;align-items:end;padding:16px;min-width:0} [data-slot=composer-host] {min-width:0}
    textarea {width:100%;height:72px} [data-chat-composer-footer], [data-chat-composer-actions], [data-chat-composer-footer-controls] {display:flex;align-items:center;gap:6px}
    [data-chat-composer-actions] {flex:1;min-width:0;justify-content:flex-end}
    [data-chat-composer-footer-controls], [data-chat-composer-actions] button {flex:none}
    #model {width:112px} #voice,#send {width:32px} [data-settings-page-scroll] {height:100%;overflow:auto}
    @media(max-width:479px) {#root {grid-template-columns:1fr} aside {display:none}}
    </style><body><div id="root">
    <aside data-slot="sidebar-inner"><nav><a id="go-chat" href="/a/thread%3A1">会话</a><a id="go-settings" href="/settings/appearance">外观</a></nav>
    <div data-slot="scroll-area"><div data-slot="scroll-area-viewport"><div data-slot="sidebar-content">
    <ul inert><li data-thread-item="a:thread:1">${row}</li></ul><ul>
    <li inert data-thread-item="a:thread:1">${row}</li><li id="live" data-thread-item="a:thread:1">${row}</li></ul>
    </div></div></div></aside><main></main></div>
    <template id="chat"><div data-slot="composer-host"><div data-chat-composer-main-surface="true"><textarea aria-label="草稿"></textarea>
    <div data-chat-composer-footer="true"><div data-chat-composer-actions="right"><div data-chat-composer-footer-controls="true">
    <button id="model">模型</button></div><button id="voice">麦</button><button id="send">发</button></div></div></div></div></template>
    <template id="appearance"><div data-settings-page-scroll><div><section id="appearance-interface">外观</section>
    <section id="native-appearance-end">原生外观选项</section></div></div></template>
    <script>window.fixtureReady = (${bootFixture})();</script></body></html>`;
}

export async function withChat(t, run) {
  const runtime = await readFile(new URL("../dist/ui-runtime.js", import.meta.url));
  const detail = bounded(), requests = [];
  detail.projection.providerThreads = [{ id: "provider-thread", contextUsage: { usedTokens: 35, maxTokens: 100,
    uncachedInputTokens: 56, cachedInputTokens: 844, cacheCreationTokens: 100, outputTokens: 400 }, updatedAt: "2026-11-01T00:00:00Z" }];
  const origin = await servePage(t, (request, response) => {
    const path = request.url;
    if (path === "/runtime.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(runtime);
    if (path === "/a/thread%3A1") return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(pageHtml());
    response.setHeader("content-type", "application/json");
    if (path === "/.well-known/t3/environment") return response.end(JSON.stringify({ environmentId: "a", orchestrationProtocolVersion: 2 }));
    if (path === "/api/orchestration/shell" || path === "/api/orchestration/threads/thread%3A1/bounded") {
      requests.push(request.headers["x-t3-orchestration-protocol"]);
      return response.end(JSON.stringify(path.endsWith("/bounded") ? detail : shell()));
    }
    response.writeHead(404).end();
  });
  await withEdge(t, origin + "/a/thread%3A1", async page => {
    await page.evaluate(() => window.fixtureReady.then(() => true));
    await page.waitFor("会话快照与官方周额度", () => ui("hud", ".ir-hud")?.textContent.includes("59%") &&
      ui("hud", '.ir-hud [data-part="context"]')?.textContent === "35%" && document.querySelector("#live").dataset.irisrailState === "completed-unread");
    await run(page);
  });
  assert.ok(requests.length >= 2 && requests.every(value => value === "2"));
}
