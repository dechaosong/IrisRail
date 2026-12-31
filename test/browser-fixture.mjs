import { version as pluginVersion } from "../src/version.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { bounded, shell } from "./fixtures.mjs";
import { servePage, withEdge } from "./edge.mjs";
import { shellData, threadData } from "../src/adapters/snapshots.mjs";
import { antigravityQuota } from "../src/desktop/provider-quotas.mjs";

async function bootFixture(paired, liveStore, hostMode, cachedDetail, cachedShell, rightPanel, extension, sideChats, preferences) {
  if (preferences && !localStorage.getItem("irisrail.settings.v1")) {
    localStorage.setItem("irisrail.settings.v1", JSON.stringify({ idleTime: "duration", ...preferences }));
  }
  if (!localStorage.getItem("irisrail.pluginUpdates.v1")) localStorage.setItem("irisrail.pluginUpdates.v1", '{"daily":false}');
  window.ui = (host, selector) => {
    const path = `[data-irisrail-host="${host}"]`;
    const surface = document.querySelector(path) ?? document.querySelector('[data-irisrail-host="modal"]')?.shadowRoot.querySelector(path) ??
      document.querySelector('[data-irisrail-host="settings"]')?.shadowRoot.querySelector(path);
    return surface?.shadowRoot.querySelector(selector);
  };
  const main = document.querySelector("main");
  const panel = rightPanel ? (await import("/assets/rightPanelStore-fixture.js")).P : null;
  if (panel) window.fixturePanel = panel;
  function renderPanel() {
    const pane = main.querySelector("[data-side-chat-pane]");
    if (!pane) return;
    const key = location.pathname.split("/").slice(1).map(decodeURIComponent).join(":");
    const state = panel.getState().byThreadKey[key];
    const active = state?.isOpen && state.surfaces.find(surface => surface.id === state.activeSurfaceId);
    if (active?.kind === "thread") {
      pane.hidden = false;
      const switched = pane.dataset.childThread !== active.threadId;
      pane.dataset.childThread = active.threadId;
      pane.dataset.sideChatPane = active.threadId;
      if (switched) {
        pane.replaceChildren(document.getElementById("side-composer").content.cloneNode(true));
        const side = sideChats.find(item => item.id === active.threadId);
        if (side) {
          const header = document.getElementById("side-header").content.cloneNode(true);
          const add = header.querySelector("[data-add]"), remove = header.querySelector('[aria-label="Delete side chat"]'), childId = active.threadId;
          if (!side.hasMessage || window.fixtureAddDisabled) add.setAttribute("aria-disabled", "true");
          add.onclick = () => {
            if (add.getAttribute("aria-disabled") === "true") throw Error("Clicked disabled Add to chat");
            const composer = main.querySelector('[data-slot="composer-host"]');
            const context = document.createElement("span");
            context.dataset.threadContext = childId; context.textContent = childId;
            composer.prepend(context);
          };
          remove.disabled = window.fixtureDeleteDisabled === true;
          remove.onclick = async () => {
            const setting = JSON.parse(localStorage.getItem("t3code:client-settings:v1"));
            if (setting?.confirmThreadDelete !== false) {
              const dialog = main.appendChild(document.createElement("dialog"));
              dialog.innerHTML = '<form method="dialog"><p>Delete this side chat?</p><button value="cancel">Cancel</button><button value="delete">Delete</button></form>';
              dialog.showModal();
              await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
              dialog.remove();
              if (dialog.returnValue !== "delete") return;
            }
            await request("side-delete", { threadId: childId });
            panel.close(key);
            window.fixtureShellRevision++;
            document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
          };
          pane.prepend(header);
        }
      }
    } else {
      pane.hidden = true;
      delete pane.dataset.childThread;
      pane.dataset.sideChatPane = "";
      pane.replaceChildren();
    }
  }
  panel?.subscribe(renderPanel);
  function route() {
    const id = location.pathname === "/settings/access" ? "access-page" : location.pathname === "/settings/appearance" ? "appearance" : "chat";
    main.replaceChildren(document.getElementById(id).content.cloneNode(true));
    if (panel) renderPanel();
  }
  document.querySelector("nav").addEventListener("click", event => {
    const link = event.target.closest("a");
    if (link) { event.preventDefault(); history.pushState(null, "", link.href); route(); }
  });
  window.addEventListener("popstate", route);
  route();
  const pendingRoutes = new Map();
  window.fixtureRoutes = {
    calls: [], hold(id) {
      const gate = Promise.withResolvers();
      pendingRoutes.set(id, gate.promise);
      return () => { pendingRoutes.delete(id); gate.resolve(); };
    }
  };
  window.__TSR_ROUTER__ = { navigate({ to, hash, search, params }) {
    if (to === "/settings/access") {
      history.pushState(null, "", `${to}?${new URLSearchParams(search)}#${hash}`);
      route(); return;
    }
    const move = () => {
      history.pushState(null, "", params.draftId ? `/draft/${params.draftId}` : `/${params.environmentId}/${encodeURIComponent(params.threadId)}`);
      route();
    };
    fixtureRoutes.calls.push(params.threadId ?? params.draftId);
    const pending = pendingRoutes.get(params.threadId);
    return pending ? pending.then(move) : move();
  } };
  let saved = { draftsByThreadKey: {} };
  const store = liveStore ? (await import("/assets/utils-BRWZdN09.js")).F : { getState: () => saved, set(state) { saved = state; } };
  if (hostMode) window.desktopBridge = { getHostEnvironmentId: () => hostMode === "sync" ? "host" : Promise.resolve("host") };
  window.choose = (instanceId, model, persist = true, options) => {
    const state = structuredClone(store.getState()), key = location.pathname.startsWith("/draft/") ? "new" : location.pathname.slice(1).split("/").map(decodeURIComponent).join(":");
    state.draftsByThreadKey[key] = { activeProvider: instanceId, modelSelectionExplicit: true, modelSelectionByProvider: { [instanceId]: { instanceId, model, options } } };
    if (persist) localStorage.setItem("t3code:composer-drafts:v1", JSON.stringify({ version: 9, state }));
    store.set(state);
  };
  const request = async (name, body, signal) => {
    const reply = await fetch(`/fixture/${name}`, { method: "POST", body: JSON.stringify(body ?? null), signal });
    const value = await reply.json();
    if (name === "source") window.fixtureSource = value.source;
    if (!reply.ok) throw Object.assign(new Error("fixture command rejected"), { status: reply.status, code: value.error });
    return value;
  };
  window.fixtureConnected = paired;
  window.fixtureConnecting = false;
  window.fixtureOffline = false;
  window.fixtureWakeCalls = 0;
  window.fixtureStatusEnvironment = "a";
  window.fixtureReconnect = false;
  window.fixtureGeneration = "fixture-first";
  window.fixtureShellRevision = 0;
  window.fixtureDesktop = paired && {
    status: () => ({ daemon: fixtureOffline ? "offline" : "ready", connection: fixtureOffline ? "disconnected" : fixtureReconnect ? "reconnect" : fixtureConnecting ? "connecting" : fixtureConnected ? "connected" : "disconnected",
      desktop: "connected", environmentId: fixtureReconnect ? null : fixtureStatusEnvironment, connectionGeneration: fixtureGeneration,
      source: window.fixtureSource, shellRevision: fixtureShellRevision }),
    connection: id => fixtureConnected && !fixtureOffline && !fixtureConnecting && !fixtureReconnect && ["a", "b"].includes(id) ?
      { environmentId: id, generation: fixtureGeneration, view: (ref, signal) => request("view", ref, signal),
        listScheduledTasks: signal => request("schedules", { environmentId: id }, signal),
        history: (threadId, signal) => request("history", { environmentId: id, threadId }, signal),
        recoverBatch: (items, text, signal) => request("recover-batch", { environmentId: id, items, text }, signal),
        dispatch: command => request("command", command) } : null,
    wake() { fixtureWakeCalls++; return window.fixtureWake?.() ?? Promise.resolve(this.status()); },
    request, close() {}
  };
  document.querySelector("#live [data-sidebar-row]").addEventListener("click", () => window.__TSR_ROUTER__.navigate({ params: { environmentId: "a", threadId: "thread:1" } }));
  document.querySelector("#new-thread").addEventListener("click", () => window.__TSR_ROUTER__.navigate({ params: { draftId: "new" } }));
  if (paired) {
    const state = { draftsByThreadKey: {}, draftThreadsByThreadKey: { new: { environmentId: "a", projectId: "project", threadId: "first-reply" } },
      stickyActiveProvider: "demo_secondary", stickyModelSelectionByProvider: { demo_secondary: { instanceId: "demo_secondary", model: "gemini-fast" } } };
    localStorage.setItem("t3code:composer-drafts:v1", JSON.stringify({ version: 9, state })); store.set(state);
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("t3code:connection-runtime", 5);
    request.onupgradeneeded = () => { for (const store of ["shell", "thread", "server-config"]) request.result.createObjectStore(store); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction(["shell", "thread", "server-config"], "readwrite");
  if (cachedShell) tx.objectStore("shell").put(JSON.stringify({
    schemaVersion: 3, environmentId: "a", snapshot: cachedShell.snapshot, origin: cachedShell.origin
  }), "a");
  if (cachedDetail) tx.objectStore("thread").put({
    schemaVersion: 5, environmentId: "a", threadId: "thread:1", snapshot: cachedDetail
  }, "a:thread:1");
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
  for (const source of extension ? [] : ["/bridge.js", "/runtime.js", "/runtime.js"]) await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = source; script.onload = resolve; script.onerror = reject; document.head.append(script);
  });
}

function pageHtml(paired, liveStore, hostMode, cachedDetail, cachedShell, rightPanel, extension, sideChats, preferences) {
  const row = `<div role="button" tabindex="0" data-sidebar-row="a:thread:1" data-testid="sidebar-row-card" aria-current="page">
    <span>合成会话</span><span class="group/sidebar-status-slot">●</span>
    <div class="mt-0.5"><svg class="text-icon-muted" width="12" height="12"></svg><span class="flex-1 truncate">MacBook Pro</span><span class="ml-auto">MC</span><span>+2 −1</span></div></div>`;
  const hostRows = hostMode ? `<li id="host-card" data-thread-item="host:card">${row}</li>
    <li id="host-folder" data-thread-item="host:folder">${row.replace("sidebar-row-card", "sidebar-row-folder")}</li>
    <li id="folder-header" data-thread-item="host:header">${row.replace("sidebar-row-card", "sidebar-project-folder")}</li>
    <li id="host-drag" data-thread-item="host:card" inert>${row}</li>` : "";
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="modulepreload" href="/assets/uiStateStore-fixture.js"><style>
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
    main {display:grid;align-items:end;padding:16px;min-width:0} [data-slot=composer-shell], [data-slot=composer-host] {min-width:0}
    textarea {width:100%;height:72px} [data-chat-composer-footer], [data-chat-composer-actions], [data-chat-composer-footer-controls] {display:flex;align-items:center;gap:6px}
    [data-chat-composer-actions] {flex:1;min-width:0;justify-content:flex-end}
    [data-chat-composer-footer-controls], [data-chat-composer-actions] button {flex:none}
    #model {width:112px} #voice,#send {width:32px} [data-settings-page-scroll] {height:100%;overflow:auto}
    [data-side-chat-pane] { width: 480px; padding: 6px; border: 1px solid var(--border); }
    @media(max-width:479px) {#root {grid-template-columns:1fr} aside {display:none}}
    </style><body><div id="root">
    <aside data-slot="sidebar-inner"><nav><a id="go-chat" href="/a/thread%3A1">会话</a><a id="go-settings" href="/settings/appearance">外观</a><button id="new-thread" aria-label="New thread">＋</button></nav>
    <div data-slot="scroll-area"><div data-slot="scroll-area-viewport"><div data-slot="sidebar-content">
    <ul inert><li data-thread-item="a:thread:1">${row}</li></ul><ul>
    <li inert data-thread-item="a:thread:1">${row}</li><li id="live" data-thread-item="a:thread:1">${row}</li>
    ${paired || hostMode ? `<li id="remote" data-thread-item="remote:thread:1">${row.replace("MacBook Pro", "Remote Linux")}</li>` : ""}${hostRows}</ul>
    </div></div></div></aside><main></main></div>
    <template id="chat">${rightPanel ? '<div data-side-chat-pane hidden></div><section id="timeline-sentinel" data-timeline-root><p data-message-id="main-message" data-message-role="assistant">原生主会话消息</p></section>' : ''}
    <div data-slot="composer-shell"><div data-slot="composer-host"><div data-chat-composer-main-surface="true"><textarea aria-label="草稿"></textarea>
    <div data-chat-composer-footer="true"><div data-chat-composer-actions="right"><div data-chat-composer-footer-controls="true">
    <button id="model">模型</button></div><button id="voice">麦</button><button id="send">发</button></div></div></div></div></div></template>
    ${rightPanel ? `<template id="side-header"><div><h2>Side chat</h2><button data-add>Add to chat</button><button aria-label="Delete side chat">Delete</button></div></template>
    <template id="side-composer"><textarea aria-label="右栏草稿"></textarea><div data-chat-composer-footer="true"><div data-chat-composer-actions="right">
    <div data-chat-composer-footer-controls="true"><button data-chat-provider-model-picker="true">模型</button></div><button data-voice>麦</button><button>发</button></div></div></template>` : ""}
    <template id="appearance"><div data-settings-page-scroll><div><section id="appearance-interface">外观</section>
    <section id="native-appearance-end">原生外观选项</section></div></div></template>
    <template id="access-page"><div data-settings-page-scroll><section id="authorized-clients">Authorized clients</section></div></template>
    <script>window.fixtureReady = (${bootFixture})(${Boolean(paired)},${Boolean(liveStore)},${JSON.stringify(hostMode)},${JSON.stringify(cachedDetail ?? null)},${JSON.stringify(cachedShell ?? null)},${Boolean(rightPanel)},${Boolean(extension)},${JSON.stringify(sideChats)},${JSON.stringify(preferences)});</script></body></html>`;
}

function rightPanelFixture() {
  const listeners = new Set(), byThreadKey = {};
  function set(key, next) {
    byThreadKey[key] = next;
    for (const listener of listeners) listener();
  }
  return {
    calls: [],
    get count() { return listeners.size; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getState() { return { byThreadKey, closeSurface: (ref, id) => {
      const key = `${ref.environmentId}:${ref.threadId}`, current = byThreadKey[key];
      const surfaces = current.surfaces.filter(surface => surface.id !== id);
      const activeSurfaceId = current.activeSurfaceId === id ? surfaces[0]?.id : current.activeSurfaceId;
      set(key, { surfaces, activeSurfaceId, isOpen: current.isOpen && surfaces.length > 0 });
    }, openThread: (ref, threadId) => {
      const key = `${ref.environmentId}:${ref.threadId}`, id = `thread:${threadId}`;
      this.calls.push({ ref, threadId, path: location.pathname });
      const surfaces = byThreadKey[key]?.surfaces ?? [];
      set(key, { isOpen: true, activeSurfaceId: id, surfaces: surfaces.some(surface => surface.id === id) ? surfaces :
        [...surfaces, { id, kind: "thread", threadId }] });
    } }; },
    tab(key, id, kind = "diff") {
      const current = byThreadKey[key];
      const surfaces = current.surfaces.some(surface => surface.id === id) ? current.surfaces : [...current.surfaces, { id, kind }];
      set(key, { ...current, isOpen: true, activeSurfaceId: id, surfaces });
    },
    close(key) { set(key, { ...byThreadKey[key], isOpen: false }); }
  };
}

export async function installHostMenu(page, desktop) {
  await page.evaluate(async desktop => {
    const menu = (await import("/assets/toast-fixture.js")).S().contextMenu;
    const original = menu.show;
    window.menuBound = () => menu.show !== original;
    window.hostItems = [
      { id: "rename", label: "Rename" }, { id: "mark-unread", label: "Mark unread" },
      { id: "copy-thread", label: "Copy link" },
      { id: "copy", label: "Copy other", children: [{ id: "copy-thread-id", label: "Copy thread ID" }] },
      { id: "archive", label: "Archive" }, { id: "settle", label: "Settle" }, { id: "regenerate-title", label: "Regenerate title", disabled: true },
      { id: "delete", label: "Delete" }
    ];
    const show = (items, position, source) => {
      window.lastMenu = { items, position, source };
      return new Promise(resolve => { window.chooseItem = resolve; });
    };
    if (desktop) window.desktopBridge = Object.freeze({ showContextMenu: show });
    else window.fixtureWebMenu = show;
    document.querySelector("[data-slot=sidebar-inner]").addEventListener("contextmenu", event => {
      event.preventDefault();
      const row = event.target.closest("li[data-thread-item]");
      void menu.show(hostItems, { x: event.clientX, y: event.clientY }, "mouse").then(id => {
        window.hostResult = id;
        if (id !== "delete" || !row) return;
        const dialog = document.createElement("dialog");
        dialog.id = "fixture-delete";
        dialog.innerHTML = '<form method="dialog">Delete this conversation? <button value="cancel">Cancel</button><button value="delete">Delete</button></form>';
        dialog.addEventListener("close", () => {
          if (dialog.returnValue === "delete") row.remove();
          dialog.remove();
        }, { once: true });
        document.body.append(dialog);
        dialog.showModal();
      });
    });
  }, desktop);
  await page.waitFor("T3 菜单已接入", () => menuBound());
}

export function selectLanguage(page, host, value) {
  return page.click(`.ir-language [data-lang="${value}"]`, host);
}

export async function openSettingsForLoadedChat(page) {
  await page.click("button.ir-hud", "hud");
  // The first detail snapshot changes the popover height and moves its toolbar.
  await page.waitFor("用量明细显示当前会话读数", () => ui("hud", ".ir-context-totals")?.checkVisibility());
  await page.click('[aria-label="打开设置"]', "hud");
}

export async function withChat(t, run, { paired = false, large = false, liveStore = true, hostMode = null, composition = false, initialView, cacheDetail = false, cachedShell = null, rightPanel = false, mv3 = false, threads, preferences, initialRowState = "completed-unread" } = {}) {
  let runtime = await readFile(new URL("../dist/ui-runtime.js", import.meta.url), "utf8");
  if (paired) runtime = runtime.replace('modules["src/runtime/index.js"].boot();', 'if (!document.querySelector("#irisrail-root")) modules["src/runtime/index.js"].install(window, window.fixtureDesktop);');
  const bridge = await readFile(new URL("../dist/edge-mv3/navigation-bridge.js", import.meta.url));
  const detail = bounded(), details = new Map(), requests = [];
  const data = shell(), commands = [], refreshes = [], views = [], recoveries = [];
  if (threads) data.threads.push(...threads(data.threads[0]));
  const extension = typeof mv3 === "string" ? mv3 : mv3 ? fileURLToPath(new URL("../dist/edge-mv3", import.meta.url)) : null;
  const week = { kind: "weekly", id: "week", label: "周", usedPercent: 11, remainingPercent: 89 };
  const quotas = { "demo-primary": { status: "ready", instanceId: "demo-primary", label: "Codex", plan: "Pro 套餐", creditsBalance: 19632.08, resetCredits: 2, pools: { default: { windows: [week] } } },
    "remote-gateway": { status: "proxy", instanceId: "remote-gateway", label: "Remote Gateway" },
    "sample-proxy": { status: "ready", instanceId: "sample-proxy", label: "sample-proxy", plan: "Pro 套餐",
      pools: { default: { windows: [{ ...week, usedPercent: 21, remainingPercent: 79 }] } } } };
  for (const [id, remaining] of [["antigravity", 0.75], ["demo_secondary", 0.43]]) {
    quotas[id] = { instanceId: id, driver: "antigravity", quotaScope: `fixture-${id}`, label: id, ...antigravityQuota({ quota: { groups: [{ buckets: [
      { id: "gemini-weekly", remaining_fraction: remaining }, { id: "gemini-5h", remaining_fraction: 0.63 },
      { id: "3p-weekly", remaining_fraction: 0.05 }, { id: "3p-5h", remaining_fraction: 0.20 }
    ] }] } }) };
  }
  quotas.cold = { ...quotas.antigravity, instanceId: "cold", quotaScope: "fixture-cold", label: "Cold" };
  let coldRead = false;
  const config = { providers: [{ instanceId: "demo-primary", models: [{ slug: "m1", name: "GPT-6.2 Sol" }] },
    { instanceId: "sample-proxy", displayName: "sample-proxy", proxy: true },
    { instanceId: "demo_secondary", driver: "antigravity", models: [{ slug: "Claude-opus", name: "Claude Opus" }, { slug: "gemini-fast", name: "Gemini", contextWindowTokens: 1048576 }] },
    { instanceId: "remote-gateway", driver: "magpie" },
    { instanceId: "cold", models: [{ slug: "gemini-carbon", name: "Gemini 4 Carbon" }] }] };
  detail.projection.thread.modelSelection.options = { reasoningEffort: "xhigh" };
  detail.projection.providerThreads = [{ id: "provider-thread", contextUsage: { usedTokens: 35, maxTokens: 100,
    uncachedInputTokens: 56, cachedInputTokens: 844, cacheCreationTokens: 100, outputTokens: 400 }, updatedAt: "2026-11-01T00:00:00Z" }];
  if (large) Object.assign(detail.projection.providerThreads[0].contextUsage, { usedTokens: 487623, maxTokens: 1048576 });
  if (composition) {
    const provider = detail.projection.providerThreads[0];
    provider.contextUsage.autoCompactThreshold = 45;
    detail.projection.visibleTurnItems = [
      { item: { id: "dialogue", providerThreadId: provider.id, type: "user_message", text: "fixture chat".repeat(200) } },
      { item: { id: "tool", providerThreadId: provider.id, type: "command_execution", output: "fixture output", outputOmitted: true } },
      { item: { id: "reasoning", providerThreadId: provider.id, type: "reasoning", text: "fixture reasoning" } }
    ];
  }
  detail.projection.providerTurns = [{ id: "turn", providerThreadId: "provider-thread", status: "completed", startedAt: 1000, completedAt: 2000,
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens: 58, cachedInputTokens: large ? 29700000 : 844,
      uncachedInputTokens: large ? 139000 : 56, cacheCreationTokens: large ? 7200 : 100 } }];
  const control = { view: initialView }, removedSideChats = [], historyReads = [];
  const origin = await servePage(t, async (request, response) => {
    const path = request.url;
    if (path === "/assets/toast-fixture.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(
      `const api = { persistence: { getClientSettings: async () => JSON.parse(localStorage.getItem("t3code:client-settings:v1")) },
        contextMenu: { show: (...args) => window.desktopBridge ? window.desktopBridge.showContextMenu(...args) : window.fixtureWebMenu(...args) } };
        export const S = () => api;`);
    if (path === "/assets/utils-BRWZdN09.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(
      "let state = { draftsByThreadKey: {} }; const listeners = new Set(); export const F = {getState:()=>state, subscribe:callback=>{listeners.add(callback);return()=>listeners.delete(callback)}, get count(){return listeners.size}, set(next){state=next; for(const listener of listeners) listener()}};");
    if (path === "/assets/uiStateStore-fixture.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(
      `let state = { threadLastVisitedAtById: {}, calls: [], markThreadUnread(key, stamp) {
        this.calls.push([key, stamp]); this.threadLastVisitedAtById[key] = new Date(Date.parse(stamp) - 1).toISOString();
      } };
      const listeners = new Set();
      export const r = {
        getState: () => state,
        setState(patch) { state = { ...state, ...patch }; for (const listener of listeners) listener(state); },
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        get count() { return listeners.size; }
      };`);
    if (rightPanel && path === "/assets/rightPanelStore-fixture.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(
      `export const P = (${rightPanelFixture})();`);
    if (path === "/bridge.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(bridge);
    if (path === "/runtime.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(runtime);
    if (path === "/a/thread%3A1") return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(pageHtml(paired, liveStore, hostMode, cacheDetail ? detail : null, cachedShell, rightPanel, extension,
      data.threads.filter(thread => thread.relationshipToParent === "side_chat").map(thread => ({
        id: thread.id, hasMessage: thread.latestUserMessageAt != null
      })), preferences));
    response.setHeader("content-type", "application/json");
    if (path.startsWith("/fixture/")) {
      let text = ""; for await (const chunk of request) text += chunk;
      const body = JSON.parse(text);
      if (path === "/fixture/schedules") return response.end(JSON.stringify(
        (control.schedules ?? []).filter(task => task.environmentId === body.environmentId)));
      if (path === "/fixture/command") {
        commands.push(body);
        const accepted = control.command ? await control.command(body) : true;
        // Closing a reused socket before the headers makes Edge retry the POST itself.
        if (accepted === "drop-reply") return response.end('{"ok":');
        if (accepted === 401) { response.statusCode = 401; return response.end('{"error":"window"}'); }
        if (accepted === "fork_no_checkpoint") { response.statusCode = 409; return response.end(JSON.stringify({ error: accepted })); }
        if (!accepted) response.statusCode = 409;
        return response.end(JSON.stringify({ ok: Boolean(accepted) }));
      }
      if (path === "/fixture/recover-batch") {
        recoveries.push(body);
        const result = control.recoverBatch ? await control.recoverBatch(body) : {
          results: (body.items ?? []).map(item => ({ threadId: item.threadId, expectedRunId: item.expectedRunId, outcome: "dispatched" }))
        };
        if (result?.status) { response.statusCode = result.status; return response.end(JSON.stringify(result.body ?? { error: "recover_failed" })); }
        return response.end(JSON.stringify(result));
      }
      if (path === "/fixture/refresh-quota") {
        refreshes.push(body);
        await control.refreshQuota?.(body);
        return response.end(JSON.stringify(quotas[body.instanceId]));
      }
      if (path === "/fixture/widget-sync" || path === "/fixture/usage-options") {
        const result = await control.usageSettings?.(path,body);
        if (!result || result.error) response.statusCode = 409;
        return response.end(JSON.stringify(result ?? { error:"changed" }));
      }
      if (path === "/fixture/account-alias") {
        const result = await control.setAlias?.(body);
        if (!result) response.statusCode = 409;
        return response.end(JSON.stringify(result ?? { error:"usage_scope_changed" }));
      }
      if (path === "/fixture/quota-wakeup") {
        const result = await control.configureWakeup?.(body);
        if (!result) response.statusCode = 409;
        return response.end(JSON.stringify(result ?? { error: "quota_wakeup_unavailable" }));
      }
      if (path === "/fixture/source") {
        const result = await control.source?.(body);
        if (result?.error) response.statusCode = 502;
        return response.end(JSON.stringify(result ?? {}));
      }
      if (path === "/fixture/host-privacy?scope=network") return response.end(JSON.stringify(await control.network?.() ?? {}));
      if (path === "/fixture/host-privacy") {
        const result = await control.hostPrivacy?.(body);
        if (result?.error) response.statusCode = 409;
        return response.end(JSON.stringify(result ?? {}));
      }
      if (path === "/fixture/side-delete") {
        const index = data.threads.findIndex(thread => thread.id === body.threadId && thread.relationshipToParent === "side_chat");
        assert.notEqual(index, -1);
        removedSideChats.push(body.threadId);
        data.threads.splice(index, 1);
        data.snapshotSequence++;
        return response.end("{}");
      }
      if (path === "/fixture/history") {
        historyReads.push(body);
        if (control.readHistory) return response.end(JSON.stringify(await control.readHistory(body)));
        return response.end(JSON.stringify(control.history ?? {}));
      }
      views.push(body);
      const status = await control.view?.(body, response);
      if (status && typeof status === "object") return response.end(JSON.stringify(status));
      if (status) return response.writeHead(status).end("{}");
      if (body.archivedOnly) return response.end(JSON.stringify({ archivedShell: shellData(control.archived ?? { snapshotSequence: data.snapshotSequence, threads: [], projects: [] }) }));
      if (body.detailOnly) return response.end(JSON.stringify({
        detail: threadData(details.get(body.threadId) ?? detail, body.threadId, body.includeCollaboration === true)
      }));
      if (body.shellOnly) return response.end(JSON.stringify({ shell: shellData(data) }));
      if (body.instanceId === "cold") coldRead = true;
      const accounts = coldRead || !quotas.cold ? quotas : { ...quotas, cold: { instanceId: "cold", label: "Cold", status: "idle" } };
      return response.end(JSON.stringify({ shell: shellData(data), quotas: accounts, config, custom: control.custom ?? [] }));
    }
    if (path.startsWith("/api/orchestration/v2/threads/") && control.history) return response.end(JSON.stringify(control.history));
    if (path === "/.well-known/t3/environment") return response.end(JSON.stringify({ environmentId: "a", orchestrationProtocolVersion: 2 }));
    const boundedId = rightPanel && path.match(/^\/api\/orchestration\/threads\/([^/]+)\/bounded\?deferWork=1$/)?.[1];
    if (path === "/api/orchestration/shell" || path === "/api/orchestration/threads/thread%3A1/bounded?deferWork=1" || boundedId) {
      requests.push(request.headers["x-t3-orchestration-protocol"]);
      if (path === "/api/orchestration/shell" && control.shell) await control.shell();
      const snapshot = boundedId && boundedId !== "thread%3A1" ? details.get(decodeURIComponent(boundedId)) ?? bounded(decodeURIComponent(boundedId)) : detail;
      return response.end(JSON.stringify(path.includes("/bounded?") ? snapshot : data));
    }
    response.writeHead(404).end();
  });
  await withEdge(t, origin + "/a/thread%3A1", async page => {
    await page.evaluate(() => window.fixtureReady.then(() => true));
    if (mv3) {
      await page.waitFor("MV3 运行时挂载", expected => document.getElementById("irisrail-root")?.dataset.version === expected, pluginVersion);
      await page.evaluate(() => document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state")));
    }
    if (!initialView) await page.waitFor("会话快照与官方周额度", (week, large, state, context) => ui("hud", ".ir-hud")?.textContent.includes(week) &&
      (context ? ui("hud", '.ir-hud [data-part="context"]')?.textContent === (large ? "46.5%" : "35%") : !ui("hud", '.ir-hud [data-part="context"]')) && document.querySelector("#live").dataset.irisrailState === state,
    paired ? "89%" : "59%", large, initialRowState, preferences?.context);
    await run(page, { data, detail, details, config, quotas, commands, refreshes, views, recoveries, requests, control, removedSideChats, historyReads });
  }, { extension });
  if (paired) assert.ok(views.length > 0);
  else assert.ok(requests.length >= 2 && requests.every(value => value === "2"));
}
