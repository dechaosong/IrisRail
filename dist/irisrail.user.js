// ==UserScript==
// @name         IrisRail
// @namespace    io.github.dechaosong.irisrail
// @version      2.0.13
// @description  T3 Code 会话导轨与输入框仪表条
// @match        https://app.t3.codes/*
// @match        http://localhost/*
// @match        http://127.0.0.1/*
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==
(() => {
"use strict";
const modules = Object.create(null);
modules["src/adapters/selectors.js"] = (() => {
const slots = Object.freeze({
  sidebar: '[data-slot="sidebar-inner"]',
  row: 'li[data-thread-item]:not([inert])',
  button: 'div[role="button"][data-sidebar-row]',
  composer: '[data-slot="composer-host"]',
  surface: '[data-chat-composer-main-surface="true"]',
  header: '[data-chat-header]',
  folder: '[data-testid="sidebar-project-folder"], [data-testid="sidebar-row-folder"]',
  working: '[data-sidebar-row="shelf:working"]',
  palette: '[data-command-palette="true"]',
  paletteItem: '[data-slot="command-item"]',
  paletteInput: 'input[role="combobox"], input[data-slot="autocomplete-input"]',
  newThread: 'button[aria-label="New thread"], button[aria-label="新会话"], button[aria-label="新建会话"], button[data-sidebar="menu-button"]:has(svg.lucide-square-pen)'
});

function splitKey(value) {
  if (typeof value !== "string") return null;
  const index = value.indexOf(":");
  if (index < 1 || index === value.length - 1) return null;
  return { environmentId: value.slice(0, index), threadId: value.slice(index + 1) };
}

function realRows(container) {
  return Array.from(container?.querySelectorAll(slots.row) ?? []).filter(row => !row.closest("[inert]"));
}

function realRow(target) {
  return target?.closest?.("[inert]") ? null : target?.closest?.(slots.row) ?? null;
}

function nativeSettings(storage, observed = {}) {
  try {
    const settings = JSON.parse(storage.getItem("t3code:client-settings:v1")) ?? {};
    return {
      confirmArchive: observed.confirmArchive ?? settings.confirmThreadArchive ?? false,
      notificationMode: settings.notificationMode ?? "off",
      working: observed.working ?? settings.sidebarWorkingShelfEnabled ?? true,
      boring: observed.boring ?? settings.boringSidebarEnabled ?? false
    };
  } catch {
    return { confirmArchive: observed.confirmArchive ?? false, working: observed.working ?? true, boring: observed.boring ?? false };
  }
}

function visibleSettings(document, observed) {
  for (const [field, id] of [["confirmArchive", "archive-confirmation"], ["working", "working-shelf"], ["boring", "boring-sidebar"]]) {
    const state = document.getElementById(id)?.querySelector('[role="switch"]')?.getAttribute("aria-checked");
    if (state === "true" || state === "false") observed[field] = state === "true";
  }
}

return { slots, splitKey, realRows, realRow, nativeSettings, visibleSettings };
})();
modules["src/adapters/selection.mjs"] = (() => {
const composerKey = "t3code:composer-drafts:v1";

function composerRoute(href) {
  const url = new URL(href);
  const path = url.hash.startsWith("#/") ? url.hash.slice(1).split(/[?#]/)[0] : url.pathname;
  const parts = path.split("/").filter(Boolean);
  if (parts.length !== 2 || ["settings", "projects", "threads", "linked"].includes(parts[0])) return null;
  try {
    const id = decodeURIComponent(parts[1]);
    return parts[0] === "draft" ? { draftId: id } : { environmentId: decodeURIComponent(parts[0]), threadId: id };
  } catch { return null; }
}

function composerState(storage) {
  try { const saved = JSON.parse(storage.getItem(composerKey)); return saved?.state ?? saved; } catch { return null; }
}

const efforts = { xhigh: "Extra High", high: "High", medium: "Medium", low: "Low", max: "Max", ultra: "Ultra" };

function reasoningEffort(options) {
  for (const id of ["thought_level", "reasoningEffort", "effort"]) {
    const value = Array.isArray(options) ? options.find(option => option?.id === id)?.value : options?.[id];
    if (typeof value === "string" && Object.hasOwn(efforts, value.toLowerCase())) return value.toLowerCase();
  }
}

function modelSlug(value) {
  return typeof value === "string" && /^[\w.+-]+(?:[/:][\w.+-]+)*$/.test(value) ? value : undefined;
}

function modelDisplay(selection, config) {
  if (!selection?.model) return "";
  const provider = config?.providers?.find(item => item.instanceId === selection.instanceId);
  const name = provider?.models?.find(item => item.slug === selection.model)?.name ?? selection.model;
  const effort = efforts[selection.effort];
  return effort ? `${name} (${effort})` : name;
}

function composerSelection(route, state, detail, thread) {
  if (!route) return null;
  const isDraft = !!route.draftId, key = route.draftId ?? `${route.environmentId}:${route.threadId}`;
  const meta = isDraft && state?.draftThreadsByThreadKey?.[key], draft = state?.draftsByThreadKey?.[key];
  const active = draft?.activeProvider ?? (isDraft ? state?.stickyActiveProvider : null);
  const choice = active && (draft?.modelSelectionByProvider?.[active] ?? (isDraft && state?.stickyModelSelectionByProvider?.[active]));
  const explicit = isDraft || draft?.modelSelectionExplicit === true;
  const effort = explicit && active ? reasoningEffort(choice?.options) : detail?.effort ?? thread?.effort;
  const target = meta?.promotedTo ?? meta;
  return { environmentId: route.environmentId ?? meta?.environmentId, projectId: meta?.projectId, isDraft,
    ...(target?.environmentId && target.threadId && { draftThreadKey: `${target.environmentId}:${target.threadId}` }),
    instanceId: explicit && active ? choice?.instanceId ?? active : detail?.providerInstanceId ?? thread?.providerInstanceId,
    model: modelSlug(explicit && active ? choice?.model : detail?.model ?? thread?.model), ...(effort && { effort }) };
}

return { composerKey, composerRoute, composerState, reasoningEffort, modelSlug, modelDisplay, composerSelection };
})();
modules["src/adapters/right-panel.mjs"] = (() => {
const { composerRoute } = modules["src/adapters/selection.mjs"];

const assetPattern = /\/assets\/(?:rightPanelStore|issuePresentation|collapsible|PierreEntryIcon)-[\w-]+\.js$/;
const moduleSelector = 'script[type="module"][src], link[rel="modulepreload"][href], link[rel="preload"][as="script"][href]';
const rightThreadEvents = {
  observe: "irisrail:observe-right-thread:v1", open: "irisrail:open-right-thread:v1",
  result: "irisrail:open-right-thread-result:v1", change: "irisrail:right-thread:v1", ready: "irisrail:right-thread-bridge:v1"
};

function isStore(candidate) {
  try {
    if (typeof candidate?.subscribe !== "function") return false;
    const state = candidate.getState?.();
    return typeof state?.openThread === "function" && !!state.byThreadKey;
  } catch { return false; }
}

function rightPanelAccess(page, load = url => import(url)) {
  const document = page.document;
  let store, pending;
  function discover() {
    if (store) return Promise.resolve(store);
    if (pending) return pending;
    const names = [
      ...page.performance.getEntriesByType("resource").map(entry => entry.name),
      ...[...document.querySelectorAll(moduleSelector)].map(node => node.src || node.href)
    ];
    const assets = new Set();
    for (const name of names) {
      const url = new URL(name, page.location.href);
      if (url.protocol === page.location.protocol && url.host === page.location.host && assetPattern.test(url.pathname)) assets.add(url.href);
    }
    pending = Promise.allSettled([...assets].map(url => load(url))).then(results => {
      store = results.filter(result => result.status === "fulfilled").flatMap(result => Object.values(result.value)).find(isStore);
      return store;
    }).finally(() => { pending = null; });
    return pending;
  }
  function observe() {
    const listeners = new AbortController(), { signal } = listeners;
    let unsubscribe, resourceObserver, published;
    function publish(active) {
      const dataset = document.documentElement.dataset, value = active && JSON.stringify(active);
      published = value;
      if (dataset.irisrailRightThread === value) return;
      if (value === undefined) delete dataset.irisrailRightThread;
      else dataset.irisrailRightThread = value;
      document.dispatchEvent(new page.Event(rightThreadEvents.change));
    }
    function sync() {
      const route = composerRoute(page.location.href);
      const panel = route?.threadId && store?.getState().byThreadKey[`${route.environmentId}:${route.threadId}`];
      const surface = panel?.isOpen === true && panel.surfaces.find(item => item.id === panel.activeSurfaceId);
      publish(surface?.kind === "thread" ? {
        environmentId: route.environmentId, parentThreadId: route.threadId, childThreadId: surface.threadId
      } : undefined);
    }
    async function bind() {
      const found = await discover();
      if (signal.aborted || !found || unsubscribe) return;
      resourceObserver?.disconnect();
      unsubscribe = found.subscribe(sync);
      sync();
    }
    function routeChanged() { sync(); if (!unsubscribe) void bind(); }
    for (const type of ["popstate", "hashchange", "pageshow", "load"]) page.addEventListener(type, routeChanged, { signal });
    page.navigation?.addEventListener("currententrychange", routeChanged, { signal });
    if (page.PerformanceObserver) {
      resourceObserver = new page.PerformanceObserver(list => {
        if (list.getEntries().some(entry => assetPattern.test(new URL(entry.name).pathname))) void bind();
      });
      resourceObserver.observe({ type: "resource" });
    }
    routeChanged();
    return () => {
      listeners.abort();
      resourceObserver?.disconnect();
      unsubscribe?.();
      if (published !== undefined && document.documentElement.dataset.irisrailRightThread === published) publish(undefined);
    };
  }
  function closeThreadSurface(parent, childThreadId) {
    const state = store?.getState(), panel = state?.byThreadKey[`${parent.environmentId}:${parent.threadId}`];
    const surface = panel?.surfaces.find(item => item.kind === "thread" && item.threadId === childThreadId);
    if (surface) state.closeSurface(parent, surface.id);
  }
  return { discover, observe, closeThreadSurface };
}

function rightThreadRequests({ discover, navigate, current, closeThreadSurface }) {
  let latest = 0, tail = Promise.resolve();
  return {
    cancel() { latest++; },
    open({ environmentId, parentThreadId, childThreadId, fullWidth, panelOnly }) {
      const request = ++latest;
      const stale = () => request !== latest;
      // Let an in-flight native navigation settle before another request can change its destination.
      tail = tail.then(async () => {
        if (stale()) return "superseded";
        try {
          const parent = { environmentId, threadId: parentThreadId }, child = { environmentId, threadId: childThreadId };
          if (fullWidth) {
            closeThreadSurface?.(parent, childThreadId);
            await navigate(child, true);
            return stale() ? "superseded" : "main";
          }
          const store = await discover();
          if (stale()) return "superseded";
          if (!store) {
            if (panelOnly) return "failed";
            await navigate(child, false);
            return stale() ? "superseded" : "fallback";
          }
          const atParent = () => {
            const route = current();
            return route?.environmentId === environmentId && route?.threadId === parentThreadId;
          };
          if (!atParent()) await navigate(parent, true);
          if (stale()) return "superseded";
          if (!atParent()) return "failed";
          store.getState().openThread(parent, childThreadId);
          return "opened";
        } catch { return stale() ? "superseded" : "failed"; }
      });
      return tail;
    }
  };
}

return { rightThreadEvents, rightPanelAccess, rightThreadRequests };
})();
modules["src/adapters/host-components.mjs"] = (() => {
// A DOM node can point at either half of React's tree. Only use the committed
// path, including after a row, a background tab or a whole viewport is reused.
function hostComponents(node) {
  const key = Object.keys(node).find(key => key.startsWith("__reactFiber$"));
  let fiber = node[key];
  const path = [], components = [];
  while (fiber?.return) { path.push(fiber); fiber = fiber.return; }
  let current = fiber?.stateNode?.current;
  if (!current) return [];
  for (const child of path.reverse()) {
    current = current.child;
    while (current && current !== child && current !== child.alternate) current = current.sibling;
    if (!current) return [];
    if (current.memoizedProps) components.push(current);
  }
  return components.reverse();
}

return { hostComponents };
})();
modules["src/adapters/host-menu.mjs"] = (() => {
const { hostComponents } = modules["src/adapters/host-components.mjs"];

const rowMenuEvents = {
  prepare: "irisrail:prepare-row-menu:v1", result: "irisrail:row-menu-result:v1"
};
const shortcutIds = { rename: ["rename"], pin: ["pin", "unpin"], "copy-thread": ["copy-thread"], copy: ["copy"],
  snooze: ["snooze", "unsnooze"], settle: ["settle", "unsettle"], "regenerate-title": ["regenerate-title"], delete: ["delete"] };
// Stable releases rename the shared host API chunk and its minified getter alias.
// Keep each alias tied to its audited release asset instead of invoking arbitrary exports.
const hostApiAsset = /\/assets\/(?:(?:toast|presentation)-[\w-]+|diffRendering-(?:DymrpUg7|C4CKImKg)|ownerWindow-C16ireSR)\.js$/;
const localApiExport = { toast: "S", presentation: "L", "diffRendering-DymrpUg7.js": "BC", "diffRendering-C4CKImKg.js": "Cw", "ownerWindow-C16ireSR.js": "wD" };
const hostShortcutIds = { ...shortcutIds, archive: ["archive"], unread: ["mark-unread"] };

function shortcutItem(items, id) {
  if (!Object.hasOwn(hostShortcutIds, id)) return;
  const item = items.find(entry => hostShortcutIds[id].includes(entry.id));
  // Before 0.1.17 the thread link lived inside Copy. Keep the host in charge of copying it.
  if (id === "copy-thread" && !item) {
    const parent = items.find(entry => entry.id === "copy");
    const link = parent?.children?.find(child => child.id === id);
    if (link) return { ...link, disabled: !!(parent.disabled || link.disabled) };
  }
  if (id !== "copy" || !item?.children) return item;
  const children = item.children.filter(child => child.id !== "copy-thread");
  if (children.length) return { ...item, children };
}

function selectedLeaf(items, id) {
  for (const item of items) {
    if (item.disabled) continue;
    if (item.children?.length) {
      const child = selectedLeaf(item.children, id);
      if (child) return child;
    } else if (item.id === id) return item;
  }
}

function findHostAssets(page, pattern, candidates = [
  ...page.performance.getEntriesByType("resource").map(entry => entry.name),
  ...Array.from(page.document.querySelectorAll("script[src], link[href]"), node => node.src || node.href)
]) {
  const matches = new Set();
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const url = new URL(raw, page.location.href);
      if (url.protocol === page.location.protocol && url.host === page.location.host && pattern.test(url.pathname)) matches.add(url.href);
    } catch {}
  }
  return [...matches];
}

async function hostStore(page, pattern, accepts) {
  for (const asset of findHostAssets(page, pattern)) {
    try {
      const module = await import(asset);
      const store = Object.values(module).find(candidate => typeof candidate?.getState === "function" && accepts(candidate.getState()));
      if (store) return store;
    } catch {}
  }
}

function hostComposerStore(page) {
  return hostStore(page, /\/assets\/(?:button|utils|diffRendering|ownerWindow)-[\w-]+\.js$/,
    state => state?.draftsByThreadKey && state.draftThreadsByThreadKey);
}

async function readHostApi(page, candidates) {
  for (const asset of findHostAssets(page, hostApiAsset, candidates)) {
    try {
      const bundle = await import(asset);
      const file = new URL(asset).pathname.split("/").pop(), chunk = file.split("-")[0];
      const read = bundle[localApiExport[file] ?? localApiExport[chunk]];
      const api = read?.();
      if (typeof api?.contextMenu?.show === "function") return { api, asset };
    } catch {}
  }
}

async function hostConfirmsSideChatDelete(page) {
  try {
    const host = await readHostApi(page);
    if (!host) return false;
    const settings = await host.api.persistence.getClientSettings();
    return settings?.confirmThreadDelete !== false;
  } catch { return false; }
}

const folderRequest = "irisrail:unpin-folder:v1", folderResult = "irisrail:unpin-folder-result:v1";
const confirmRequest = "irisrail:confirm-unpin:v1", confirmResult = "irisrail:confirm-unpin-result:v1";
const wrongFolderNotice = "irisrail:wrong-folder-notice:v1";

function showWrongFolderNotice(page, row, message) {
  return !row.dispatchEvent(new page.CustomEvent(wrongFolderNotice, { bubbles: true, cancelable: true, detail: message }));
}

function committedUnpinFolder(row, projectId) {
  const path = hostComponents(row), key = row.dataset.threadItem;
  const card = path.find(({ memoizedProps: p }) => p.sortableId === key && p.thread);
  if (!card) return undefined;
  const { thread, isPinned, pinningSupported, contextDrag } = card.memoizedProps;
  if (!isPinned || !pinningSupported || !contextDrag || thread.projectId !== projectId ||
      `${thread.environmentId}:${thread.id}` !== key) return null;
  if (!row.querySelector('button[class~="group/unpin"]') &&
      !path.some(({ memoizedProps: p }) => p.isPinned && p.sortable?.listeners)) return null;
  // 0.1.15's sidebar keeps its complete project groups in a ref for row menus.
  // Folder headers use these same group keys even when no active row is mounted.
  for (const component of path) {
    for (let hook = component.memoizedState; hook; hook = hook.next) {
      const groups = hook.memoizedState?.current;
      if (!Array.isArray(groups)) continue;
      const group = groups.find(g => g?.memberProjectRefs?.some(p =>
        p.environmentId === thread.environmentId && p.projectId === projectId));
      if (group?.projectKey && group.displayName) return { name: `folder:${group.projectKey}`, label: group.displayName };
    }
  }
  return null;
}

function hostUnpinFolder(page, row, projectId) {
  let folder;
  const receive = event => { folder = JSON.parse(event.detail); };
  row.addEventListener(folderResult, receive);
  try {
    row.dispatchEvent(new page.CustomEvent(folderRequest, { bubbles: true, detail: projectId }));
  } finally { row.removeEventListener(folderResult, receive); }
  return folder === undefined ? committedUnpinFolder(row, projectId) : folder;
}

async function confirmDialog(page, message, checkUnpinSetting = true) {
  const host = await readHostApi(page);
  if (checkUnpinSetting) {
    let settings;
    if (host?.api.persistence?.getClientSettings) {
      try { settings = await host.api.persistence.getClientSettings(); } catch {}
    } else if (["http:", "https:"].includes(page.location.protocol)) {
      // An empty web profile uses T3's default (off). An unreadable setting asks.
      try { settings = JSON.parse(page.localStorage.getItem("t3code:client-settings:v1") ?? "{}"); } catch {}
    }
    if (settings && typeof settings === "object" && (settings.confirmThreadUnpin ?? false) === false) return true;
  }
  return host?.api.dialogs?.confirm ? host.api.dialogs.confirm(message) : page.confirm(message);
}

async function requestHostConfirm(page, target, message, signal, always = false) {
  const requestId = page.crypto.randomUUID(), result = Promise.withResolvers(), listeners = new AbortController();
  try {
    if (signal?.aborted) return false;
    signal?.addEventListener("abort", () => result.resolve(false), { signal: listeners.signal });
    target.addEventListener(`${confirmResult}:${requestId}`, event => result.resolve(event.detail === "yes"), { signal: listeners.signal });
    const direct = target.dispatchEvent(new page.CustomEvent(confirmRequest, { bubbles: true, cancelable: true,
      detail: JSON.stringify({ requestId, message, ...(always && { always: true }) }) }));
    return direct ? await confirmDialog(page, message, !always) : await result.promise;
  } finally { listeners.abort(); }
}

function confirmRowUnpin(page, row, title, language, signal) {
  const message = language === "en" ?
    `Unpin thread "${title ?? "this thread"}"?\nThis will move the thread out of your pinned section.` :
    `取消置顶会话“${title ?? "此会话"}”？\n这会将会话移出置顶区域。`;
  return requestHostConfirm(page, row, message, signal, false);
}

function confirmHostDialog(page, message, signal) {
  const target = page.document?.documentElement ?? page.document;
  return requestHostConfirm(page, target, message, signal, true);
}

function bindHostRowMenu(page, signal, externalBrowserMenus) {
  const document = page.document, icons = { branch: "git-branch", unread: "mail-open", export: "message-square",
    tasks: "list", chats: "message-square", origin: "git-branch", context: "info",
    archive: "archive", customize: "settings", up: "arrow-up", down: "arrow-down" };
  let preparing, restore, present, pending, expiry, resources;
  document.addEventListener(wrongFolderNotice, event => {
    if (event.defaultPrevented || !event.target.dataset?.threadItem || typeof event.detail !== "string") return;
    const viewport = document.querySelector('[data-slot="toast-viewport"]');
    if (!viewport) return;
    const provider = hostComponents(viewport).find(({ memoizedProps }) => typeof memoizedProps.toastManager?.add === "function");
    if (provider) {
      provider.memoizedProps.toastManager.add({ id: "irisrail-wrong-folder", type: "warning", title: event.detail });
      event.preventDefault();
    }
  }, { signal });
  document.addEventListener(folderRequest, event => {
    const row = event.target;
    if (!row.dataset?.threadItem) return;
    const folder = committedUnpinFolder(row, event.detail);
    if (folder !== undefined) row.dispatchEvent(new page.CustomEvent(folderResult, { detail: JSON.stringify(folder) }));
  }, { signal });
  document.addEventListener(confirmRequest, event => {
    const target = event.target;
    if (event.defaultPrevented) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    if (typeof request?.requestId !== "string" || typeof request.message !== "string") return;
    if (!request.always && !target?.dataset?.threadItem) return;
    event.preventDefault();
    const reply = ok => target.dispatchEvent(new page.CustomEvent(`${confirmResult}:${request.requestId}`, { detail: ok ? "yes" : "no" }));
    void confirmDialog(page, request.message, !request.always).then(reply, () => reply(false));
  }, { signal });
  async function connect(candidates) {
    if (preparing || restore || signal.aborted) return;
    if (!findHostAssets(page, hostApiAsset, candidates).length) return;
    preparing = true;
    try {
      const host = await readHostApi(page, candidates);
      if (!host || signal.aborted) return;
      const menu = host.api.contextMenu;
      const externalMenu = externalBrowserMenus?.(page, signal, host.asset);
      const original = menu.show;
      async function show(items, ...args) {
        const request = pending;
        pending = null;
        const external = externalMenu?.(items);
        if (!request && external) {
          const selected = await original.call(this, external.items, ...args);
          if (selected !== external.id) return selected;
          await external.open();
          return null;
        }
        if (!request) return original.call(this, items, ...args);
        const single = items.some(item => item.id === "rename") && items.some(item => item.id === "archive");
        const report = (data, cancelable = false) => document.dispatchEvent(new page.CustomEvent(rowMenuEvents.result, {
          cancelable, detail: JSON.stringify({ requestId: request.requestId, ...data })
        }));
        if (request.personal && Array.isArray(request.choices)) {
          if (!single) { report({}); return null; }
          const menuItems = [];
          for (const [id, label, disabled] of request.choices) {
            const native = shortcutItem(items, id);
            if (Object.hasOwn(shortcutIds, id)) {
              if (native) menuItems.push({ ...native, label: id === "copy" || id === "copy-thread" ? label : native.label,
                separatorBefore: false, disabled: !!(native.disabled || disabled) });
            } else if (Object.hasOwn(icons, id)) {
              menuItems.push({ id: `irisrail-${id}`, label, icon: native?.icon ?? icons[id],
                disabled: !!(disabled || native?.disabled || (id === "branch" && items.some(item => item.id === "delete" && item.disabled))),
                separatorBefore: id === "customize" && menuItems.length > 0 });
            }
          }
          try {
            const result = await original.call(this, menuItems, args[0], request.source ?? args[1]);
            const selected = selectedLeaf(menuItems, result);
            const action = selected?.id.startsWith("irisrail-") ? selected.id.slice("irisrail-".length) : null;
            // The originating row acknowledges the result while it is still mounted.
            if (signal.aborted || report({ action }, true)) return null;
            return action ? null : selected?.id ?? null;
          } catch (error) { report({}); throw error; }
        }
        if (Object.hasOwn(hostShortcutIds, request.shortcut)) {
          const item = single && shortcutItem(items, request.shortcut);
          report({ available: !!item && !item.disabled });
          if (!item || item.disabled) return null;
          if (!item.children) return item.id;
          const result = await original.call(this, item.children, args[0], request.source ?? args[1]);
          return signal.aborted ? null : selectedLeaf(item.children, result)?.id ?? null;
        }
        const readOnly = items.some(item => item.id === "delete" && item.disabled);
        const additions = (single ? request.choices : []).filter(([name]) => Object.hasOwn(icons, name) &&
          (name !== "unread" || !items.some(item => item.id === "mark-unread")))
          .map(([name, label]) => ({ id: `irisrail-${name}`, label, icon: icons[name], ...(name === "branch" && readOnly && { disabled: true }) }));
        if (additions.length) additions[0].separatorBefore = true;
        const result = await original.call(this, additions.length ? [...items, ...additions] : items, ...args);
        const selected = additions.find(item => item.id === result && !item.disabled);
        if (!signal.aborted) report({ action: selected?.id.slice("irisrail-".length) });
        return selected ? null : result;
      }
      menu.show = show;
      present = original.bind(menu);
      restore = () => { if (menu.show === show) menu.show = original; };
      resources?.disconnect();
    } catch {} finally { preparing = false; }
  }
  document.addEventListener(rowMenuEvents.prepare, event => {
    if (!restore || event.defaultPrevented) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    if (!Array.isArray(request?.choices) && !Object.hasOwn(hostShortcutIds, request?.shortcut)) return;
    if (request.relation) {
      const { choices, position, source, requestId } = request;
      if (!Array.isArray(choices) || !Number.isFinite(position?.x) || !Number.isFinite(position.y)) return;
      const items = choices.filter(([id]) => ["main", "add", "delete"].includes(id)).map(([id, label, disabled]) => ({
        id, label, disabled: !!disabled, ...(id === "add" && { icon: "message-square-plus" }),
        ...(id === "delete" && { icon: "trash", separatorBefore: true, destructive: true })
      }));
      const reply = data => {
        if (!signal.aborted) document.dispatchEvent(new page.CustomEvent(rowMenuEvents.result, {
          detail: JSON.stringify({ requestId, ...data })
        }));
      };
      event.preventDefault();
      Promise.resolve().then(() => present(items, position, source)).then(
        id => reply({ action: items.find(item => item.id === id && !item.disabled)?.id }),
        () => reply({ unavailable: true }));
      return;
    }
    event.preventDefault();
    pending = request;
    page.clearTimeout(expiry);
    expiry = page.setTimeout(() => {
      if (pending?.personal) document.dispatchEvent(new page.CustomEvent(rowMenuEvents.result, {
        detail: JSON.stringify({ requestId: pending.requestId })
      }));
      pending = null;
    }, 0);
  }, { signal });
  if (page.PerformanceObserver) {
    resources = new page.PerformanceObserver(list => { void connect(list.getEntries().map(entry => entry.name)); });
    resources.observe({ type: "resource" });
  }
  signal.addEventListener("abort", () => {
    pending = null; page.clearTimeout(expiry); resources?.disconnect(); restore?.();
  }, { once: true });
  void connect();
}

return { rowMenuEvents, shortcutIds, findHostAssets, hostStore, hostComposerStore, readHostApi, hostConfirmsSideChatDelete, showWrongFolderNotice, hostUnpinFolder, confirmRowUnpin, confirmHostDialog, bindHostRowMenu };
})();
modules["src/adapters/navigation.js"] = (() => {
const { slots, splitKey, realRows } = modules["src/adapters/selectors.js"];
const { composerRoute } = modules["src/adapters/selection.mjs"];
const { rightPanelAccess, rightThreadEvents, rightThreadRequests } = modules["src/adapters/right-panel.mjs"];
const { hostConfirmsSideChatDelete, hostUnpinFolder } = modules["src/adapters/host-menu.mjs"];

function routeRef(href) {
  const route = composerRoute(href);
  return route?.threadId ? route : null;
}

function sameRef(left, right) {
  return !!left && !!right && left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function hostAccessRoute(environmentId) {
  return { to: "/settings/access", hash: "authorized-clients", hashScrollIntoView: false,
    state: { settingsTargetHighlight: true }, ...(environmentId && { search: { machine: environmentId } }) };
}

function openHostAccess(page, environmentId) {
  const route = hostAccessRoute(environmentId);
  if (page.__TSR_ROUTER__?.navigate) return page.__TSR_ROUTER__.navigate(route);
  const request = new page.CustomEvent("irisrail:open-access:v1", { cancelable: true, detail: environmentId });
  if (!page.document.dispatchEvent(request)) return;
  const query = environmentId ? `?${new URLSearchParams({ machine: environmentId })}` : "";
  const path = route.to + query + "#" + route.hash;
  page.location.assign(page.location.hash.startsWith("#/") ? "#" + path : path);
}

async function navigateThread(key, page = window) {
  const ref = splitKey(key);
  if (!ref) throw new Error("无效的会话标识");
  const row = realRows(page.document.querySelector(slots.sidebar)).find(item =>
    item.dataset.threadItem === key && item.checkVisibility?.({ visibilityProperty: true }) !== false);
  const button = row?.querySelector(slots.button);
  if (button) return button.click();
  if (page.__TSR_ROUTER__?.navigate) {
    return page.__TSR_ROUTER__.navigate({ to: "/$environmentId/$threadId", params: ref });
  }
  const request = new page.CustomEvent("irisrail:navigate:v1", { detail: JSON.stringify(ref), cancelable: true });
  if (page.document.dispatchEvent(request)) throw new Error("T3 路由尚未就绪，请展开会话所在分区");
}

function navigateChecked(key, page, lifetime) {
  const ref = splitKey(key);
  if (sameRef(ref, routeRef(page.location.href))) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const controller = new AbortController(), { signal } = controller;
    const finish = error => {
      controller.abort();
      page.clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    const arrived = () => { if (sameRef(ref, routeRef(page.location.href))) finish(); };
    const failed = () => finish(new Error("T3 未切换到目标会话，请展开会话所在分区后重试"));
    const timer = page.setTimeout(failed, 900);
    lifetime?.addEventListener("abort", () => finish(lifetime.reason), { signal });
    for (const name of ["popstate", "hashchange"]) page.addEventListener(name, arrived, { signal });
    page.navigation?.addEventListener("currententrychange", arrived, { signal });
    page.document.addEventListener("irisrail:navigate-failed:v1", event => {
      if (event.detail === JSON.stringify(ref)) failed();
    }, { signal });
    if (lifetime?.aborted) finish(lifetime.reason);
    else void navigateThread(key, page).then(arrived, finish);
  });
}

function navigateRightThread(ref, direct, page, signal) {
  const key = `${ref.environmentId}:${ref.threadId}`;
  if (!direct) return navigateThread(key, page);
  if (page.__TSR_ROUTER__?.navigate) return page.__TSR_ROUTER__.navigate({ to: "/$environmentId/$threadId", params: ref });
  return navigateChecked(key, page, signal);
}

let rightRequestId = 0;

function subagentNavigation(page, notify) {
  const document = page.document, access = rightPanelAccess(page);
  let listeners, stopDirect, bridged, pending;
  const requests = rightThreadRequests({
    discover: access.discover, closeThreadSurface: access.closeThreadSurface, current: () => routeRef(page.location.href),
    navigate: (ref, direct) => navigateRightThread(ref, direct, page, listeners?.signal)
  });
  function bridge(enabled) {
    return !document.dispatchEvent(new page.CustomEvent(rightThreadEvents.observe, {
      detail: enabled ? "start" : "stop", cancelable: true
    }));
  }
  const isolated = !!page[Symbol.for("irisrail.isolated.v2")] || !!globalThis.chrome?.runtime?.id;
  function connect() {
    if (!page.__TSR_ROUTER__?.navigate) {
      stopDirect?.(); stopDirect = null;
      bridged = bridge(true);
    }
    if (!bridged && !isolated && !stopDirect) stopDirect = access.observe();
  }
  function complete(requestId, status, hostConfirms = false) {
    if (requestId !== pending?.id) return;
    page.clearTimeout(pending.timeout);
    const { resolve } = pending;
    pending = null;
    resolve({ status, hostConfirms });
    if (status === "failed") notify("T3 未能打开子任务");
  }
  return {
    enable(enabled, render) {
      if (!!enabled === !!listeners) return;
      if (!enabled) {
        if (pending) complete(pending.id, "superseded");
        listeners.abort(); listeners = null;
        requests.cancel();
        stopDirect?.(); stopDirect = null;
        if (bridged) bridge(false);
        bridged = false;
        return;
      }
      listeners = new AbortController();
      const { signal } = listeners;
      document.addEventListener(rightThreadEvents.change, render, { signal });
      document.addEventListener(rightThreadEvents.ready, connect, { signal });
      document.addEventListener(rightThreadEvents.result, event => {
        try { const { requestId, status, hostConfirms } = JSON.parse(event.detail); complete(requestId, status, hostConfirms === true); } catch {}
      }, { signal });
      connect();
    },
    active(ref) {
      if (!ref?.threadId) return null;
      try {
        const raw = document.documentElement.dataset.irisrailRightThread;
        if (!raw) return null;
        const entry = JSON.parse(raw);
        if (entry.environmentId === ref.environmentId && entry.parentThreadId === ref.threadId &&
            typeof entry.childThreadId === "string") return `${entry.environmentId}:${entry.childThreadId}`;
      } catch {}
      return null;
    },
    async open(environmentId, parentThreadId, childThreadId, fullWidth, sideAction) {
      if (!listeners) return { status: "superseded" };
      if (pending) complete(pending.id, "superseded");
      const request = { requestId: ++rightRequestId, environmentId, parentThreadId, childThreadId, fullWidth,
        panelOnly: !!sideAction, confirmDelete: sideAction === "delete" };
      const result = new Promise(resolve => { pending = { id: request.requestId, resolve,
        timeout: page.setTimeout(() => complete(request.requestId, "failed"), 5000) }; });
      if (bridged && !document.dispatchEvent(new page.CustomEvent(rightThreadEvents.open, {
        detail: JSON.stringify(request), cancelable: true
      }))) return result;
      void requests.open(request).then(async status => {
        const hostConfirms = request.confirmDelete && status === "opened" && await hostConfirmsSideChatDelete(page);
        complete(request.requestId, status, hostConfirms);
      });
      return result;
    }
  };
}

function workspaceFolderName(ref, projectId, project) {
  let path = project?.id === projectId ? project?.workspaceRoot?.trim() : null;
  if (path && !/^(?:\/|\\|[A-Za-z]:[\\/])$/.test(path)) path = path.replace(/[\\/]+$/, "");
  if (path && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)) path = path.replaceAll("/", "\\").toLowerCase();
  return path && `folder:${ref.environmentId}:${path}`;
}

function projectDraftButton(ref, projectId, page, project) {
  const sidebar = page.document.querySelector(slots.sidebar), name = workspaceFolderName(ref, projectId, project);
  return name && Array.from(sidebar?.querySelectorAll("button[data-sidebar-action-for]") ?? [])
    .find(item => item.dataset.sidebarActionFor === name);
}

function resolveUnpinFolder(page, row, ref, projectId, project, threads) {
  if (!projectId) return null;
  const host = hostUnpinFolder(page, row, projectId);
  if (host !== undefined) return host;
  const list = row.parentElement, names = new Set();
  for (const peer of realRows(list)) {
    const key = peer.dataset.threadItem;
    if (peer.parentElement !== list || splitKey(key)?.environmentId !== ref.environmentId || threads.get(key)?.projectId !== projectId) continue;
    const name = peer.querySelector(slots.button)?.dataset.sidebarParent;
    if (name?.startsWith("folder:")) names.add(name);
  }
  if (names.size > 1) return null;
  const name = names.values().next().value ?? workspaceFolderName(ref, projectId, project);
  if (!name) return null;
  const header = Array.from(list.querySelectorAll(':scope > [data-testid="sidebar-project-folder"]:not([inert]) button[data-sidebar-row][aria-expanded]'))
    .find(button => button.dataset.sidebarRow === name && !button.closest("[inert]"));
  const label = (header?.querySelector(".truncate") ?? header)?.textContent.trim();
  return label ? { name, label } : null;
}

function openProjectDraft(ref, projectId, page = window, project, threads = []) {
  if (!sameRef(ref, routeRef(page.location.href))) return false;
  const sidebar = page.document.querySelector(slots.sidebar);
  const projectButton = projectDraftButton(ref, projectId, page, project);
  if (projectButton && !projectButton.disabled) { projectButton.click(); return true; }
  const candidates = new Set(threads.filter(thread => projectId && thread.projectId === projectId && thread.id !== ref.threadId && !thread.archivedAt)
    .map(thread => `${ref.environmentId}:${thread.id}`));
  const rows = realRows(sidebar), index = rows.findIndex(row => row.dataset.threadItem === `${ref.environmentId}:${ref.threadId}`);
  const adjacent = rows.slice(index + 1).concat(rows.slice(0, index).reverse())
    .find(row => candidates.has(row.dataset.threadItem))?.querySelector(slots.button);
  if (adjacent) { adjacent.click(); return true; }
  const button = sidebar?.querySelector(slots.newThread);
  if (!button || button.disabled) return false;
  button.dispatchEvent(new page.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
  return true;
}

return { routeRef, sameRef, hostAccessRoute, openHostAccess, navigateThread, navigateChecked, navigateRightThread, subagentNavigation, projectDraftButton, resolveUnpinFolder, openProjectDraft };
})();
modules["src/adapters/throughput.mjs"] = (() => {
const tpsWindowMs = 5000;
const tpsHistoryMs = 180000;
const bucketCount = tpsHistoryMs / tpsWindowMs;

function textTokenEstimate(text) {
  let tokens = 0;
  for (const char of text) {
    if (/\s/u.test(char)) continue;
    tokens += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char) ? 0.6 : 0.26;
  }
  return tokens;
}

function rateNumber(value) {
  return value === 0 ? "0" : value < 10 ? value.toFixed(1) : String(Math.round(value));
}

function formatTps({ value }) {
  return `${rateNumber(value)} tok/s`;
}

// Each meter belongs to one environment/thread. Only numeric time and token samples are retained.
function createTpsMeter() {
  const turns = new Map();
  let lastOutputAt = -Infinity, history, historyEnd, revision = 0, historyRevision;
  function getTurn(id, start) {
    if (!turns.has(id)) turns.set(id, { start, through: start, confirmed: [], pending: [], pastPending: 0, total: 0 });
    return turns.get(id);
  }
  function prune(now, activeId) {
    const before = now - tpsHistoryMs - tpsWindowMs;
    for (const [id, turn] of turns) {
      while (turn.pending.length && turn.pending[0].at <= before) turn.pastPending += turn.pending.shift().tokens;
      turn.confirmed = turn.confirmed.filter(sample => sample.at > before);
      if (id !== activeId && !turn.confirmed.length && !turn.pending.length && (turn.end ?? turn.through) <= before) turns.delete(id);
    }
  }
  function addText(id, start, tokens, at) {
    if (!(tokens > 0)) return;
    const turn = getTurn(id, start);
    if (turn.end != null || at <= turn.through) return;
    const tail = turn.pending.at(-1);
    if (tail?.at === at) tail.tokens += tokens;
    else turn.pending.push({ from: at, at, tokens });
    lastOutputAt = Math.max(lastOutputAt, at);
    revision++;
  }
  // Replace the estimates covered by this receipt. Preserve their timing when observed.
  // Without text observations only the interval average is known.
  function settle(turn, at, tokens, final = false) {
    const covered = [], remaining = [];
    for (const sample of turn.pending) (final || sample.at <= at ? covered : remaining).push(sample);
    const weight = covered.reduce((sum, sample) => sum + sample.tokens, turn.pastPending);
    if (tokens > 0 && weight > 0) {
      const span = { start: turn.pastPending ? turn.through : Math.min(covered[0].at, at),
        end: Math.min(covered.at(-1)?.at ?? at, at) };
      for (const sample of covered) {
        const time = Math.min(sample.at, at);
        turn.confirmed.push({ from: time, at: time, tokens: tokens * sample.tokens / weight, span });
      }
    } else if (tokens > 0) {
      // A higher final total may include missed intermediate receipts. Their timing is unknown.
      turn.confirmed.push({ from: final ? turn.start : turn.through, at, tokens });
    }
    if (tokens > 0 && turn.confirmed.length) lastOutputAt = Math.max(lastOutputAt, turn.confirmed.at(-1).at);
    turn.pending = remaining;
    turn.pastPending = 0;
    turn.through = at;
    turn.total += tokens;
    revision++;
  }
  function response(id, start, at, tokens) {
    const turn = getTurn(id, start);
    if (turn.end != null || at <= turn.through) return;
    // Codex reports the last model response, not a monotonically increasing turn counter.
    settle(turn, at, tokens);
  }
  function complete(id, start, at, total) {
    const turn = getTurn(id, start);
    if (turn.end === at && turn.total === total) return;
    if (turn.total > 0 && total !== turn.total && (total < turn.total || turn.end != null)) {
      for (const sample of turn.confirmed) {
        sample.tokens *= total / turn.total;
        sample.span = { start: turn.start, end: at };
      }
      turn.total = total;
    }
    settle(turn, at, total - turn.total, true);
    turn.end = at;
  }
  function rate(end) {
    const start = end - tpsWindowMs;
    let tokens = 0, estimated = false;
    for (const turn of turns.values()) {
      for (const sample of turn.confirmed) {
        if (sample.at <= start || sample.from > end || !sample.tokens) continue;
        const duration = sample.at - sample.from;
        const fraction = duration > 0 ? Math.max(0, Math.min(end, sample.at) - Math.max(start, sample.from)) / duration : 1;
        tokens += sample.tokens * fraction;
        estimated ||= fraction > 0 && (fraction < 1 || sample.span?.start <= start || sample.span?.end > end);
      }
      for (const sample of turn.pending) if (sample.at > start && sample.at <= end) {
        tokens += sample.tokens;
        estimated = true;
      }
    }
    return { value: tokens / (tpsWindowMs / 1000), estimated };
  }
  function chart(now) {
    const end = Math.max(Math.floor(now / tpsWindowMs) * tpsWindowMs, Math.min(lastOutputAt, now));
    if (historyEnd !== end || historyRevision !== revision) {
      const points = Array.from({ length: bucketCount }, (_, i) => rate(end - (bucketCount - 1 - i) * tpsWindowMs));
      history = { points, average: { value: points.reduce((sum, point) => sum + point.value, 0) / bucketCount,
        estimated: points.some(point => point.estimated) } };
      historyEnd = end;
      historyRevision = revision;
    }
    return history;
  }
  return { addText, response, complete, rate, chart, prune,
    get revision() { return revision; },
    get lastOutputAt() { return lastOutputAt; },
    identify(previous, id) {
      if (turns.has(previous) && !turns.has(id)) { turns.set(id, turns.get(previous)); turns.delete(previous); }
    }
  };
}

return { tpsWindowMs, tpsHistoryMs, textTokenEstimate, rateNumber, formatTps, createTpsMeter };
})();
modules["src/adapters/usage.mjs"] = (() => {
const compact = value => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}k` : String(value);

const creditNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

function formatCredits(balance) {
  return balance > 0 && balance < 0.01 ? "<0.01" : creditNumber.format(balance);
}

function compactDuration(milliseconds) {
  if (milliseconds < 60000) return `${milliseconds / 1000} s`;
  const minutes = Number((milliseconds / 60000).toFixed(1));
  return minutes < 60 ? `${minutes} min` : `${Number((milliseconds / 3600000).toFixed(1))} h`;
}

const count = value => Number.isSafeInteger(value) && value >= 0;

function tokenBreakdown(values) {
  if (!values.length) return null;
  let input = 0, cached = 0, written = 0, uncached = 0, output = 0;
  let knowWrites = true, knowUncached = true, knowOutput = true;
  for (const value of values) {
    if (!count(value?.cachedInputTokens)) return null;
    const parts = count(value.uncachedInputTokens) && count(value.cacheCreationTokens);
    const denominator = parts ? value.uncachedInputTokens + value.cachedInputTokens + value.cacheCreationTokens : value.inputTokens;
    if (!count(denominator) || value.cachedInputTokens > denominator) return null;
    input += denominator;
    cached += value.cachedInputTokens;
    knowWrites &&= count(value.cacheCreationTokens);
    knowUncached &&= parts;
    knowOutput &&= count(value.outputTokens);
    if (knowWrites) written += value.cacheCreationTokens;
    if (knowUncached) uncached += value.uncachedInputTokens;
    if (knowOutput) output += value.outputTokens;
  }
  return { input, cached, written: knowWrites ? written : null, uncached: knowUncached ? uncached : null,
    output: knowOutput ? output : null, total: knowOutput ? input + output : null, cacheRate: input ? 100 * cached / input : null };
}

function windowKind(item) {
  if (["week", "weekly"].includes(item.kind) || item.windowDurationMins === 10080) return "week";
  if (item.kind === "five" || item.windowDurationMins === 300 || (item.kind === "session" && /5\s*(?:h|hour|小时)/i.test(`${item.id} ${item.label}`))) return "five";
  return null;
}

function observed(at, stale) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  if (!Number.isFinite(minutes)) return stale ? "上次读数" : "";
  const stamp = minutes ? `${minutes} 分钟前更新` : "刚刚更新";
  return stale ? `上次读数 · ${stamp}` : stamp;
}

function resetTime(at, now) {
  const reset = new Date(at ?? NaN).getTime();
  const minutes = Math.ceil((reset - now) / 60000);
  if (!Number.isFinite(minutes) || reset <= 0) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}d` : ""}${hours ? `${hours}h` : ""}${days || !(minutes % 60) ? "" : `${minutes % 60}m`}`;
}

function localTime(at, now, date) {
  const value = new Date(at), today = new Date(now);
  const clock = `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
  return date || value.toDateString() !== today.toDateString() ? `${value.getMonth() + 1}月${value.getDate()}日 ${clock}` : clock;
}

function quotaPace(window, now, quotaMode = "remaining", stale = false, checkedAt = window.checkedAt) {
  const resetAt = new Date(window.resetsAt ?? NaN).getTime();
  if (!Number.isFinite(resetAt) || resetAt <= 0) return { text: "" };
  const kind = windowKind(window);
  const reset = `重置于 ${localTime(resetAt, now, kind === "week")}`;
  const mins = window.windowDurationMins;
  const durationMs = (Number.isFinite(mins) && mins > 0 ? mins : { week: 10080, five: 300 }[kind]) * 60000;
  const remainingMs = resetAt - now, elapsedMs = durationMs - remainingMs;
  const elapsedRatio = elapsedMs / durationMs;
  const used = quotaMode === "used";
  const progress = 100 * (used ? elapsedRatio : 1 - elapsedRatio);
  const tick = elapsedRatio >= 0 && elapsedRatio <= 1 ?
    { position: progress, title: `本周期时间${used ? "已过" : "剩余"} ${Math.round(progress)}%` } : undefined;
  const result = { text: reset, tick };
  const percent = window.usedPercent ?? 100 - window.remainingPercent;
  const remaining = window.remainingPercent ?? 100 - percent;
  const startAt = resetAt - durationMs;
  const sampledAt = Math.min(now, checkedAt == null ? now : new Date(checkedAt).getTime());
  if (stale || remainingMs <= 0 || !Number.isFinite(sampledAt) || sampledAt < startAt) return result;
  if (percent >= 100 || remaining <= 0) {
    return { ...result, text: `${reset} · 本周期额度已用尽`, tone: "critical" };
  }
  if (!Number.isFinite(durationMs) || !Number.isFinite(percent)) return result;
  const forecastFrom = startAt + durationMs * 0.05;
  if (sampledAt < forecastFrom) {
    const note = now < forecastFrom ? `观察至 ${localTime(forecastFrom, now)}` : "等待读数更新";
    return { ...result, text: `${reset} · ${note}` };
  }
  const observedMs = sampledAt - startAt;
  const projectedUsed = percent * (durationMs / observedMs);
  if (projectedUsed >= 100) {
    const exhaustAt = startAt + observedMs * (100 / percent);
    const tone = exhaustAt - now < durationMs * 0.1 || remaining <= 5 ? "critical" : "low";
    return { ...result, text: `${reset} · 按此速度，预计 ${localTime(exhaustAt, now)} 用完`, tone };
  }
  const prediction = percent === 0 ? "节奏充裕" : `预计本周期用不完，重置时约余 ${Math.round(100 - projectedUsed)}%`;
  return { ...result, text: `${reset} · ${prediction}` };
}

return { compact, formatCredits, compactDuration, tokenBreakdown, windowKind, observed, resetTime, quotaPace };
})();
modules["src/adapters/quota-cache.mjs"] = (() => {
const quotaCacheKey = "irisrail.quotas.cache.v1";

// T3 exposes the total and at most the earliest expiry. Keep only display fields.
function hostResetCards(summary) {
  if (!Number.isSafeInteger(summary?.availableCount) || summary.availableCount < 0) return {};
  const expires = Date.parse(summary.nextExpiresAt);
  return { resetCredits: summary.availableCount, resetCreditExpiries: summary.availableCount && Number.isFinite(expires) ? [new Date(expires).toISOString()] : [] };
}

const hasQuota = account => Number.isFinite(account?.resetCredits) || Number.isFinite(account?.creditsBalance) || Object.values(account?.pools ?? {}).some(pool => pool.windows?.length);
const isAntigravity = driver => driver === "antigravity" || driver === "antigravity-acp";
function quotaFreshUntil(account) {
  const checked = Date.parse(account.checkedAt);
  let expires = checked + 300000;
  for (const expiry of account.resetCreditExpiries ?? []) {
    const at = Date.parse(expiry);
    if (at > checked) expires = Math.min(expires, at);
  }
  if (isAntigravity(account.driver)) {
    for (const pool of Object.values(account.pools ?? {})) for (const window of pool.windows) {
      const reset = Date.parse(window.resetsAt);
      if (reset > checked) expires = Math.min(expires, reset);
    }
  }
  return expires;
}
const missingScope = account => !account?.quotaScope && (isAntigravity(account?.driver) || account?.pools?.gemini || account?.pools?.["claude-gpt"]);
const verifiedReading = account => hasQuota(account) && !missingScope(account);
const unconfirmed = (id, account) => ({ instanceId: id, driver: account.driver ?? "antigravity", label: account.label, status: "pendingVerification" });

function staleQuotas(quotas, refreshFailed = false) {
  const result = [];
  for (const [id, account] of Object.entries(quotas ?? {})) {
    if (refreshFailed && account?.status === "proxy") result.push([id, { instanceId: id, label: account.label, status: "proxy" }]);
    else if (verifiedReading(account)) result.push([id, { ...account, status: "ready", stale: true, refreshFailed: refreshFailed || account.refreshFailed }]);
    else if (hasQuota(account) || account?.status === "pendingVerification") result.push([id, unconfirmed(id, account)]);
  }
  return Object.fromEntries(result);
}

function retainQuotas(previous, next, providers = []) {
  let result = next;
  for (const [id, account] of Object.entries(next)) {
    const old = previous?.[id];
    let value;
    if (hasQuota(account) && missingScope(account)) value = unconfirmed(id, account);
    else if (verifiedReading(old) && !missingScope(account) && old.quotaScope === account.quotaScope &&
        ["idle", "loading", "unavailable", "failed"].includes(account.status) &&
        !providers.some(provider => provider.instanceId === id && provider.needsUsageAccess)) {
      value = { ...account, ...old, status: "ready", stale: true, refreshFailed: ["unavailable", "failed"].includes(account.status) };
    } else continue;
    if (result === next) result = { ...next };
    result[id] = value;
  }
  return result;
}

const safe = value => typeof value === "string" && !value.includes("@") ? value : undefined;
function quotaCache(storage) {
  let environments;
  try { environments = JSON.parse(storage.getItem(quotaCacheKey)) ?? {}; }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; environments = {}; }
  return {
    read(environmentId) { return staleQuotas(environments[environmentId], true); },
    save(environmentId, quotas) {
      const accounts = Object.fromEntries(Object.entries(quotas).filter(([, account]) => verifiedReading(account)).map(([id, account]) => [
        id, { ...(account.quotaScope && { quotaScope: account.quotaScope, driver: account.driver }),
          plan: safe(account.plan), checkedAt: account.checkedAt, creditsBalance: account.creditsBalance, resetCredits: account.resetCredits, resetCreditExpiries: account.resetCreditExpiries,
          pools: Object.fromEntries(Object.entries(account.pools ?? {}).map(([key, pool]) => [key, {
            label: safe(pool.label), windows: pool.windows.map(({ id, kind, label, usedPercent, remainingPercent, checkedAt, resetsAt,
              windowDurationMins, modelIds }) => ({ id, kind, label: safe(label), usedPercent, remainingPercent, checkedAt, resetsAt,
              windowDurationMins, modelIds }))
          }])) }
      ]));
      if (JSON.stringify(environments[environmentId]) === JSON.stringify(accounts)) return;
      environments = { ...environments, [environmentId]: accounts };
      try { storage.setItem(quotaCacheKey, JSON.stringify(environments)); }
      catch (error) { if (!["QuotaExceededError", "SecurityError"].includes(error.name)) throw error; }
    }
  };
}

return { quotaCacheKey, hostResetCards, hasQuota, isAntigravity, quotaFreshUntil, staleQuotas, retainQuotas, quotaCache };
})();
modules["src/adapters/metrics.mjs"] = (() => {
const { tpsHistoryMs, tpsWindowMs } = modules["src/adapters/throughput.mjs"];
const { tokenBreakdown, windowKind } = modules["src/adapters/usage.mjs"];
const { hasQuota, isAntigravity, quotaFreshUntil } = modules["src/adapters/quota-cache.mjs"];

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function timeMs(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
}

const ended = new Set(["completed", "interrupted", "cancelled", "failed", "rolled_back"]);

// A T3 run can span several provider turns or attempts. Count its running time once.
function sessionOutput(projection) {
  if (!projection?.thread || !Array.isArray(projection.runs) || !Array.isArray(projection.providerTurns)) return null;
  const runs = new Map();
  for (const run of projection.runs) {
    if (run.threadId !== projection.thread.id || !ended.has(run.status)) continue;
    if (run.startedAt == null && ["cancelled", "failed"].includes(run.status)) continue;
    runs.set(run.id, { providerThreadId: run.providerThreadId, durationMs: timeMs(run.completedAt) - timeMs(run.startedAt),
      tokens: null, incomplete: false });
  }
  if (!runs.size) return null;
  const attempts = new Map((projection.attempts ?? []).map(item => [item.id, item]));
  const nodes = new Map((projection.nodes ?? []).map(item => [item.id, item.runId]));
  const measuredTurns = new Set();
  let itemRuns;
  for (const turn of projection.providerTurns) {
    if (turn.promptDropped) { measuredTurns.add(turn.id); continue; }
    const attempt = attempts.get(turn.runAttemptId);
    let runId = attempt?.runId ?? nodes.get(turn.nodeId) ?? turn.runId;
    if (!runId) {
      itemRuns ??= new Map((projection.turnItems ?? []).filter(item => item.providerTurnId && item.runId)
        .map(item => [item.providerTurnId, item.runId]));
      runId = itemRuns.get(turn.id);
    }
    const run = runs.get(runId);
    if (!run) {
      if (!runId && ended.has(turn.status)) return null;
      continue;
    }
    const provider = attempt?.providerThreadId ?? run.providerThreadId;
    if (provider && provider !== turn.providerThreadId) continue;
    const report = turn.turnTokenUsage;
    if (report?.usageScope && report.usageScope !== "main_agent") continue;
    if (report?.usageScope !== "main_agent" || report.usageStatus !== "complete" || count(report.outputTokens) === null) {
      run.incomplete = true;
      continue;
    }
    run.tokens = (run.tokens ?? 0) + report.outputTokens;
    measuredTurns.add(turn.id);
  }
  for (const attempt of attempts.values()) {
    const run = runs.get(attempt.runId);
    if (run && attempt.providerTurnId && !measuredTurns.has(attempt.providerTurnId)) run.incomplete = true;
  }
  // Omit both the tokens and time of a run if any of its main-agent receipts are missing.
  let tokens = 0, durationMs = 0, turns = 0;
  for (const run of runs.values()) {
    if (run.incomplete || run.tokens === null || !(run.durationMs > 0)) continue;
    tokens += run.tokens;
    durationMs += run.durationMs;
    turns++;
  }
  return turns ? { tokens, durationMs, turns, totalTurns: runs.size, value: tokens * 1000 / durationMs } : null;
}

const dialogueTypes = new Set(["user_message", "assistant_message", "plan", "todo_list", "handoff"]);
const toolTypes = new Set(["command_execution", "dynamic_tool", "mcp_tool_call", "file_change", "file_search", "web_search", "subagent"]);
const textFields = ["text", "content", "body", "parts", "message", "output", "stdout", "stderr", "aggregatedOutput",
  "result", "summary", "diff", "changes", "reasoning", "command", "input", "arguments", "query", "items"];

function textSize(value, depth = 0) {
  if (typeof value === "string") return value.length;
  if (depth >= 4 || !value || typeof value !== "object") return 0;
  const children = Array.isArray(value) ? value : textFields.map(key => value[key]);
  return children.reduce((sum, child) => sum + textSize(child, depth + 1), 0);
}

function visibleComposition(projection, activeId, items, turnsById, compactedAt) {
  const weights = { dialogue: 0, tools: 0, reasoning: 0 };
  const seen = new Set();
  const ambiguous = projection.providerThreads?.some(provider => provider.id !== activeId);
  let omitted = 0, tools = 0;
  for (const entry of items) {
    const item = entry?.item ?? entry;
    if (!item) continue;
    const turn = turnsById.get(item.providerTurnId ?? entry.providerTurnId ?? item.turnId ?? entry.turnId);
    const providerId = item.providerThreadId ?? entry.providerThreadId ?? turn?.providerThreadId;
    if (activeId && (providerId ? providerId !== activeId : ambiguous)) continue;
    const at = timeMs(item.createdAt ?? entry.createdAt ?? item.startedAt ?? item.completedAt ?? item.updatedAt ?? turn?.startedAt);
    if (compactedAt !== -Infinity && !(at > compactedAt)) continue;
    const type = item.type ?? (item.role && `${item.role}_message`);
    const kind = dialogueTypes.has(type) ? "dialogue" : toolTypes.has(type) ? "tools" : type === "reasoning" ? "reasoning" : null;
    if (!kind) continue;
    const id = item.messageId ?? item.id;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const data = item.payload?.data ?? item.payload ?? item.data ?? item;
    weights[kind] += Math.max(8, Math.ceil(textSize(data) / 4));
    if (kind === "tools") {
      tools++;
      if (item.outputOmitted || data.outputOmitted || entry.outputOmitted) omitted++;
    }
  }
  return { weights, omitted, tools };
}

function segmentsOf(used, cached, usage, compacted, composition) {
  const segment = (kind, tokens) => ({ kind, tokens });
  if (compacted) return { segments: [segment("compacted", used)] };
  const { weights, omitted, tools } = composition;
  const visible = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  if (visible > 0 && used > 0) {
    const residual = Math.max(0, used - visible);
    const hiddenTools = omitted ? Math.round(Math.max(0, residual - 32768) * omitted / tools) : 0;
    const system = Math.min(32768, residual - hiddenTools);
    const distributable = used - system - hiddenTools;
    let running = 0, assigned = 0;
    const segments = [segment("system", system), ...Object.entries(weights).map(([kind, weight]) => {
      running += weight;
      const next = Math.round(distributable * running / visible);
      const amount = next - assigned + (kind === "tools" ? hiddenTools : 0);
      assigned = next;
      return segment(kind, amount);
    })];
    return { segments: segments.filter(part => part.tokens > 0), estimated: true };
  }
  if (cached != null && cached <= used) {
    const input = count(usage?.inputTokens), output = count(usage?.outputTokens);
    const reconciledOutput = input != null && output != null && input >= cached && input + output === used ? output : 0;
    return { segments: [segment("cached", cached), segment("input", used - cached - reconciledOutput),
      segment("output", reconciledOutput)].filter(part => part.tokens > 0) };
  }
  return { segments: [segment("context", used)] };
}

function compactThreshold(value, maxTokens) {
  if (!Number.isFinite(value) || value <= 0) return null;
  const percent = value <= 1 ? value * 100 : value <= 100 ? value : maxTokens ? value * 100 / maxTokens : NaN;
  return percent <= 100 ? percent : null;
}

function projectionMetrics(projection, now = Date.now()) {
  const thread = projection?.thread;
  if (!thread) return { context: null, turn: null };
  const activeId = thread.activeProviderThreadId;
  const provider = projection.providerThreads?.find(entry => entry.id === activeId);
  const turns = (projection.providerTurns ?? []).filter(turn => !activeId || turn.providerThreadId === activeId);
  let latestUsage = null, latestTurn = null;
  for (const turn of turns) {
    if (turn.promptDropped) continue;
    if (!latestTurn || (turn.ordinal ?? 0) >= (latestTurn.ordinal ?? 0)) latestTurn = turn;
    if (turn.tokenUsage && (!latestUsage || timeMs(turn.tokenUsage.updatedAt) >= timeMs(latestUsage.updatedAt))) {
      latestUsage = turn.tokenUsage;
    }
  }
  const origin = thread.forkedFrom;
  const instanceId = thread.modelSelection?.instanceId ?? thread.providerInstanceId;
  const inherited = latestUsage == null && provider?.contextUsage == null && origin?.type === "run" ?
    projection.contextTransfers?.find(item => item.type === "fork" && item.targetThreadId === thread.id &&
      item.sourceThreadId === origin.threadId && item.sourcePoint?.runId === origin.runId &&
      (!item.sourceProviderInstanceId || item.sourceProviderInstanceId === instanceId) &&
      (item.status === "pending" || item.resolution?.strategy === "native_fork"))?.sourceTokenUsage : null;
  const usage = latestUsage ?? provider?.contextUsage ?? inherited;
  const usageTime = timeMs(latestUsage?.updatedAt ?? provider?.updatedAt ?? inherited?.updatedAt);
  let compactedAt = -Infinity, compacted = false;
  const items = [...(projection.visibleTurnItems ?? []), ...(projection.turnItems ?? []), ...(projection.messages ?? [])];
  const turnsById = new Map((projection.providerTurns ?? []).map(turn => [turn.id, turn]));
  let usedTokens = count(usage?.usedTokens), cachedInputTokens = count(usage?.cachedInputTokens);
  const maxTokens = count(usage?.maxTokens) || null;
  for (const entry of items) {
    const item = entry?.item ?? entry;
    const turn = turnsById.get(item?.providerTurnId ?? entry?.providerTurnId ?? item?.turnId ?? entry?.turnId);
    const providerId = item?.providerThreadId ?? entry?.providerThreadId ?? turn?.providerThreadId;
    if (item?.type !== "compaction" || item.status !== "completed" ||
        (activeId && (providerId ? providerId !== activeId : projection.providerThreads?.some(provider => provider.id !== activeId)))) continue;
    const at = timeMs(item.completedAt ?? item.updatedAt);
    if (at <= compactedAt || !Number.isFinite(at)) continue;
    compactedAt = at;
    compacted = !Number.isFinite(usageTime) || at > usageTime;
    if (compacted) {
      usedTokens = count(item.afterTokenCount);
      cachedInputTokens = null;
    }
  }
  const threshold = compactThreshold(usage?.autoCompactThreshold ?? provider?.contextUsage?.autoCompactThreshold, maxTokens);
  const context = usedTokens === null ? null : {
    usedTokens, maxTokens, cachedInputTokens, compacted,
    usedPercent: maxTokens ? Math.min(100, usedTokens * 100 / maxTokens) : null,
    ...(threshold != null && { autoCompactThreshold: threshold }),
    ...segmentsOf(usedTokens, cachedInputTokens, usage, compacted,
      visibleComposition(projection, activeId, items, turnsById, compactedAt))
  };
  const turn = latestTurn && {
    id: latestTurn.id, ...(latestTurn.runId && { runId: latestTurn.runId }), status: latestTurn.status, startedAt: latestTurn.startedAt, completedAt: latestTurn.completedAt,
    scope: latestTurn.turnTokenUsage?.usageScope, usageStatus: latestTurn.turnTokenUsage?.usageStatus,
    outputTokens: count(latestTurn.turnTokenUsage?.outputTokens),
    ...(provider?.driver === "codex" && { responseTokens: count(latestTurn.tokenUsage?.outputTokens), responseAt: latestTurn.tokenUsage?.updatedAt })
  };
  const reports = turns.filter(item => !item.promptDropped && item.turnTokenUsage?.usageScope === "main_agent" &&
    item.turnTokenUsage?.usageStatus === "complete").map(item => item.turnTokenUsage);
  const breakdown = tokenBreakdown(reports) ?? (!compacted && usage ? tokenBreakdown([usage]) : null);
  const recentOutput = turns.flatMap(item => {
    const report = item.turnTokenUsage, tokens = count(report?.outputTokens);
    const start = timeMs(item.startedAt), end = timeMs(item.completedAt);
    return item.id && !item.promptDropped && report?.usageScope === "main_agent" && report.usageStatus === "complete" &&
      tokens !== null && end > start && end >= now - tpsHistoryMs - tpsWindowMs ? [{ id: item.id, start, end, tokens }] : [];
  });
  return { context, turn, breakdown, recentOutput };
}

function instanceWindows(config, providerInstanceId, custom, hostWindows) {
  if (!providerInstanceId) return [];
  const provider = config?.providers?.find(item => item.instanceId === providerInstanceId);
  const local = (provider?.usageLimits?.windows ?? []).map(item => ({ ...item, source: "官方额度", sourceId: providerInstanceId, checkedAt: provider.usageLimits.checkedAt }));
  const from = (sources, supplemental) => sources.flatMap(source => (source.quotaAccounts ?? [])
    .filter(account => account.providerInstanceId === providerInstanceId)
    .flatMap(account => account.windows.map(item => ({ ...item, source: source.label ?? "外部额度", sourceId: source.id,
      account: account.label, accountId: account.id, checkedAt: source.checkedAt, supplemental }))));
  const seen = new Set();
  return [...(hostWindows ? local : []), ...from(config?.usageLimitSources ?? [], false), ...from(custom, true)].filter(item => {
    if (!Number.isFinite(item.usedPercent) || item.usedPercent < 0 || item.usedPercent > 100) return false;
    const identity = JSON.stringify([item.supplemental, item.sourceId, item.accountId, item.id ?? item.label, item.modelIds]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function quotaWindows(config, providerInstanceId, model, custom = [], hostWindows = true) {
  return instanceWindows(config, providerInstanceId, custom, hostWindows).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
}

const agyPool = model => /^(?:claude|gpt)/i.test(model ?? "") ? "claude-gpt" : "gemini";
const restrictedQuota = ["proxy", "unverified", "externalUsage", "unauthenticated", "interactionRequired", "disabled"];
const supportsQuotaProbe = driver => driver === "codex" || isAntigravity(driver);
function quotaReadFailed(account, driver = account?.driver) {
  return !!account?.refreshFailed || (supportsQuotaProbe(driver) && ["unavailable", "failed"].includes(account?.status));
}
function windowPools(item) {
  const explicit = /^(gemini|3p)-(?:5h|weekly)$/.exec(item.id);
  if (explicit) return [explicit[1] === "3p" ? "claude-gpt" : "gemini"];
  return item.modelIds?.length ? [...new Set(item.modelIds.map(agyPool))] : [];
}

function overviewPools(account, windows, agy, now) {
  const rows = new Map();
  const row = id => {
    if (!rows.has(id)) rows.set(id, { id });
    return rows.get(id);
  };
  if (agy) { row("gemini"); row("claude-gpt"); }
  else row("default");
  function insert(pool, item, checkedAt, stale) {
    const kind = windowKind(item);
    if (!kind || row(pool)[kind]) return;
    const remaining = item.remainingPercent ?? 100 - item.usedPercent;
    const expires = Date.parse(item.resetsAt);
    row(pool)[kind] = { remaining, resetsAt: item.resetsAt, checkedAt, stale: !!stale || expires <= now,
      ...(item.supplemental && { supplemental: true }) };
  }
  function fill(item, id, checkedAt, stale) {
    const kind = windowKind(item);
    if (!kind) return;
    const pools = agy && id === "default" ? windowPools(item) : [id];
    if (pools.length) for (const pool of pools) insert(pool, item, checkedAt, stale);
    else if (!row("gemini")[kind] || !row("claude-gpt")[kind]) insert("default", item, checkedAt, stale);
  }
  for (const [pool, data] of Object.entries(account?.pools ?? {})) {
    for (const item of data.windows) fill(item, pool, account.checkedAt, account.stale || quotaFreshUntil(account) <= now);
  }
  for (const item of windows) {
    fill(item, "default", item.checkedAt, Date.parse(item.checkedAt) + 300000 <= now);
  }
  return [...rows.values()];
}

function accountOverview(frame, managed, now = Date.now()) {
  const providers = new Map((frame?.config?.providers ?? []).map(provider => [provider.instanceId, provider]));
  const quotas = frame?.quotas ?? {};
  const ids = managed ? Object.keys(quotas) : [...providers.keys()];
  return ids.map(instanceId => {
    const provider = providers.get(instanceId);
    const account = managed ? quotas[instanceId] : provider?.usageLimits;
    const driver = account?.driver ?? provider?.driver, agy = isAntigravity(driver);
    const status = provider?.enabled === false ? "disabled" : account?.status ??
      (provider?.proxy || driver === "magpie" ? "proxy" : provider?.authStatus);
    const label = account?.label ?? provider?.displayName ?? instanceId;
    const group = agy ? "Antigravity" : driver === "codex" ? "Codex" : driver ?? label;
    const base = { instanceId, label, group, brand: agy ? "antigravity" : driver, status };
    if (restrictedQuota.includes(status)) return { ...base, other: true };
    const windows = instanceWindows(frame?.config, instanceId, frame?.custom ?? [], !managed);
    const pools = overviewPools(account, windows, agy, now);
    const readings = pools.flatMap(pool => [pool.five, pool.week]).filter(Boolean);
    const refreshable = managed && supportsQuotaProbe(driver);
    const hasCredits = account?.creditsBalance != null || account?.resetCredits != null;
    if (provider?.needsUsageAccess && !windows.length && !hasQuota(account)) {
      return { ...base, status: "needsUsageAccess", pools: [], refreshable: false };
    }
    const checkedAt = (readings.length || hasCredits) ?
      account?.checkedAt ?? readings.find(item => item.checkedAt)?.checkedAt : undefined;
    if (!readings.length && !refreshable && !hasCredits) return { ...base, status: status ?? "noSource", other: true };
    return { ...base, pools, checkedAt, plan: account?.plan, creditsBalance: account?.creditsBalance,
      resetCredits: account?.resetCredits, resetCreditExpiries: account?.resetCreditExpiries,
      status: status ?? "ready", refreshable, quotaScope: account?.quotaScope,
      ...(managed && agy && account?.wakeup && { wakeup: account.wakeup }),
      stale: !!account?.stale || readings.some(item => item.stale), refreshFailed: quotaReadFailed(account, driver),
      refreshing: !!account?.refreshing || status === "loading",
      needsRefresh: refreshable && (status !== "ready" || account.stale || account.needsResetCardRead || account.needsCreditsRead ||
        !Number.isFinite(Date.parse(checkedAt)) || quotaFreshUntil(account) <= now) };
  });
}

function subscriptionView(frame, selection, managed = false, selectedPool) {
  const id = selection?.instanceId, model = selection?.model, account = frame?.quotas?.[id];
  const provider = frame?.config?.providers?.find(item => item.instanceId === id);
  const label = account?.label ?? provider?.displayName ?? id;
  const proxy = provider?.proxy || provider?.driver === "magpie";
  const status = provider?.enabled === false ? "disabled" : managed ? account?.status ?? (proxy ? "proxy" : frame?.quotaState) :
    proxy ? "proxy" : provider?.authStatus ?? account?.status;
  const needsReading = managed && isAntigravity(account?.driver ?? provider?.driver) &&
    ["idle", "loading", "failed", "unavailable", "noSource", "reconnecting"].includes(status);
  if (!id || (managed && !account) || restrictedQuota.includes(status) || status === "pendingVerification") {
    return { account: status === "disabled" ? undefined : account, label, status: needsReading ? "pendingVerification" : status, windows: [] };
  }
  const preferred = agyPool(model);
  let pools = account?.pools;
  const agy = isAntigravity(account?.driver ?? provider?.driver);
  if (agy && pools?.default && !pools.gemini && !pools["claude-gpt"]) {
    // Native T3 limits keep both model groups in a single array. Older cached frames do too.
    const grouped = {};
    for (const item of pools.default.windows) {
      const ids = windowPools(item);
      for (const id of ids.length ? ids : ["default"]) {
        const bucket = grouped[id] ??= { windows: [] };
        bucket.windows.push(item);
      }
    }
    pools = grouped;
  }
  const dual = pools?.gemini && pools?.["claude-gpt"];
  const poolKey = dual && selectedPool ? selectedPool : preferred;
  const pool = pools?.[poolKey] ?? pools?.default ?? (!agy ? pools?.gemini ?? pools?.["claude-gpt"] : undefined);
  const otherPool = dual ? pools[poolKey === "gemini" ? "claude-gpt" : "gemini"] : undefined;
  const own = (pool?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = instanceWindows(frame?.config, id, frame?.custom ?? [], !managed && !account).filter(item => {
    if (agy) {
      const bound = windowPools(item);
      if (bound.length) return bound.includes(poolKey);
      if (item.supplemental) return false;
    }
    return (!selectedPool || selectedPool === preferred) && (!item.modelIds?.length || item.modelIds.includes(model));
  });
  const windows = [], kinds = new Set();
  for (const item of [...own, ...external]) {
    const kind = windowKind(item);
    if (kind && kinds.has(kind)) continue;
    if (kind) kinds.add(kind);
    windows.push({ ...item, remainingPercent: item.remainingPercent ?? 100 - item.usedPercent });
  }
  const balance = account ?? (!managed && provider?.usageLimits?.resetCredits != null ? provider.usageLimits : undefined);
  let displayStatus = status;
  if (!windows.length && balance?.creditsBalance == null && balance?.resetCredits == null) {
    if (provider?.needsUsageAccess) displayStatus = "needsUsageAccess";
    else if (needsReading) displayStatus = "pendingVerification";
  }
  return { account: balance, label, status: displayStatus, pool, poolKey, otherPool, windows,
    five: windows.find(item => windowKind(item) === "five"), week: windows.find(item => windowKind(item) === "week") };
}

return { timeMs, sessionOutput, compactThreshold, projectionMetrics, quotaWindows, quotaReadFailed, accountOverview, subscriptionView };
})();
modules["src/adapters/subagents.mjs"] = (() => {
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { splitKey } = modules["src/adapters/selectors.js"];

const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);

function foreign(thread, environmentId) {
  return thread?.delegatedFrom?.environmentId && thread.delegatedFrom.environmentId !== environmentId;
}

function host(thread, environmentId) {
  return thread && !foreign(thread, environmentId) && !childKinds.has(thread.relationshipToParent) &&
    !thread.archivedAt && !thread.deletedAt;
}

function familyRoot(key, thread, threads) {
  const { environmentId } = splitKey(key);
  if (foreign(thread, environmentId)) return null;
  const keyOf = id => `${environmentId}:${id}`;
  if (thread.rootThreadId && thread.rootThreadId !== thread.id) {
    const root = keyOf(thread.rootThreadId);
    return host(threads.get(root), environmentId) ? root : null;
  }
  const seen = new Set([thread.id]);
  let ancestor = thread;
  while (ancestor?.parentThreadId) {
    const id = ancestor.parentThreadId;
    if (seen.has(id)) return null;
    seen.add(id);
    ancestor = threads.get(keyOf(id));
    if (foreign(ancestor, environmentId)) return null;
  }
  return ancestor !== thread && host(ancestor, environmentId) ? keyOf(ancestor.id) : null;
}

function sortTime(thread) {
  const created = timeMs(thread.createdAt), updated = timeMs(thread.updatedAt);
  return Number.isFinite(created) ? created : Number.isFinite(updated) ? updated : -Infinity;
}

function groupChildren(threads, includes, owner = familyRoot) {
  const groups = new Map();
  for (const [key, thread] of threads) {
    if (!includes(thread) || thread.archivedAt || thread.deletedAt) continue;
    const parent = owner(key, thread, threads);
    if (!parent) continue;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push({ key, thread });
  }
  return groups;
}

function groupSubagents(threads) {
  const groups = groupChildren(threads, thread => thread.relationshipToParent === "side_chat" || (thread.relationshipToParent === "subagent" && thread.creationSource === "mcp"));
  for (const children of groups.values()) children.sort((a, b) => sortTime(b.thread) - sortTime(a.thread) ||
    (a.thread.id < b.thread.id ? -1 : Number(a.thread.id !== b.thread.id)));
  return groups;
}

function groupExecutionChildren(threads) {
  return groupChildren(threads, ({ relationshipToParent }) => relationshipToParent === "subagent" || relationshipToParent === "workflow_step");
}

function isDelegatedJob(thread) {
  return thread?.creationSource === "mcp" && (thread.relationshipToParent === "subagent" ||
    (!thread.relationshipToParent && !!thread.delegatedFrom?.threadId));
}

function groupUsageChildren(threads) {
  return groupChildren(threads, thread => thread.relationshipToParent === "workflow_step" ||
    thread.relationshipToParent === "subagent" || isDelegatedJob(thread), owningConversation);
}

function relationSource(key, threads) {
  const thread = threads.get(key), ref = splitKey(key);
  if (!thread || !ref) return null;
  const delegated = thread.delegatedFrom;
  if (isDelegatedJob(thread) && delegated?.threadId) {
    const sourceKey = `${delegated.environmentId}:${delegated.threadId}`, source = threads.get(sourceKey);
    if (!delegated.environmentId || !source || source.deletedAt || sourceKey === key ||
        thread.id !== ref.threadId || source.id !== delegated.threadId) return null;
    return { key: sourceKey, thread: source, ref: splitKey(sourceKey), runId: null };
  }
  if (foreign(thread, ref.environmentId)) return null;
  const fork = thread.forkedFrom;
  const sourceId = thread.parentThreadId ?? (fork?.type === "run" ? fork.threadId : null) ?? thread.delegatedFrom?.threadId;
  if (!sourceId || sourceId === ref.threadId) return null;
  const sourceKey = `${ref.environmentId}:${sourceId}`, source = threads.get(sourceKey);
  if (!source || source.deletedAt) return null;
  return { key: sourceKey, thread: source, ref: splitKey(sourceKey),
    runId: fork?.type === "run" && fork.threadId === sourceId ? fork.runId ?? null : null };
}

function owningConversation(key, thread, threads) {
  const seen = new Set([key]);
  let ancestor = relationSource(key, threads);
  while (ancestor && !seen.has(ancestor.key) && (childKinds.has(ancestor.thread.relationshipToParent) || isDelegatedJob(ancestor.thread)) &&
      !ancestor.thread.archivedAt) {
    seen.add(ancestor.key);
    ancestor = relationSource(ancestor.key, threads);
  }
  const parent = ancestor?.key ?? (!thread.delegatedFrom && !thread.parentThreadId && thread.rootThreadId ?
    `${splitKey(key).environmentId}:${thread.rootThreadId}` : null);
  if (!parent || seen.has(parent) || !host(threads.get(parent), splitKey(parent).environmentId) || isDelegatedJob(threads.get(parent))) return null;
  return parent;
}

function groupRelations(threads) {
  const groups = new Map();
  for (const [key, thread] of threads) {
    const kind = thread.relationshipToParent;
    const job = isDelegatedJob(thread);
    if ((!job && kind !== "side_chat" && kind !== "fork") || thread.archivedAt || thread.deletedAt) continue;
    const parent = owningConversation(key, thread, threads);
    if (!parent) continue;
    if (!groups.has(parent)) groups.set(parent, { jobs: [], chats: [] });
    groups.get(parent)[job ? "jobs" : "chats"].push({ key, thread });
  }
  for (const { jobs, chats } of groups.values()) {
    for (const entries of [jobs, chats]) entries.sort((left, right) =>
      sortTime(right.thread) - sortTime(left.thread) || left.key.localeCompare(right.key));
  }
  return groups;
}

const providerMarks = new Map([
  ["codex", "codex"], ["openai", "codex"],
  ["claude", "claude"], ["claude-code", "claude"], ["claudeAgent", "claude"],
  ["antigravity", "antigravity"], ["antigravity-acp", "antigravity"]
]);

function subagentBadge(instanceId, providers = []) {
  if (!instanceId) return null;
  const provider = providers.find(item => item.instanceId === instanceId);
  const label = provider?.displayName?.trim();
  const name = label && /^[\p{L}\p{N} _().,:/·+-]{1,80}$/u.test(label) ? label :
    /^[\w.-]{1,80}$/.test(instanceId) ? instanceId : null;
  if (!name) return null;
  let words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 1) words = words[0].replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").split(" ");
  const text = (words.length > 1 ? words.slice(0, 2).map(word => [...word][0]).join("") :
    [...(words[0] ?? "")].slice(0, 2).join("")).toUpperCase();
  const mark = providerMarks.get(provider?.driver || instanceId);
  return text ? { text, name, ...(mark && { mark }) } : null;
}

return { groupSubagents, groupExecutionChildren, isDelegatedJob, groupUsageChildren, relationSource, groupRelations, subagentBadge };
})();
modules["src/adapters/usage-command-output.mjs"] = (() => {
// The v2 command item records the command and its output, but has no file revision.
// Compare the recorded text. Never run the command or open the reported file.
const excerptLimit = 2400;

function sameOpeningLines(left, right) {
  let a = 0, b = 0, lines = 0;
  while (a < left.length && b < right.length) {
    const nextA = left.indexOf("\n", a), nextB = right.indexOf("\n", b);
    const endA = nextA < 0 ? left.length : nextA - Number(left[nextA - 1] === "\r");
    const endB = nextB < 0 ? right.length : nextB - Number(right[nextB - 1] === "\r");
    if (endA - a !== endB - b || left.slice(a, endA) !== right.slice(b, endB)) break;
    lines++;
    if (nextA < 0 || nextB < 0) break;
    a = nextA + 1;
    b = nextB + 1;
  }
  return lines;
}

function prefix(text, limit) {
  if (text.length <= limit) return text;
  const lastUnit = text.charCodeAt(limit - 1);
  return text.slice(0, lastUnit >= 0xd800 && lastUnit <= 0xdbff ? limit - 1 : limit);
}

function excerpt(record) {
  const { row, item } = record;
  const output = typeof item.output === "string" && !item.outputOmitted ? item.output : null;
  return { run:row.run, turn:row.turn, command:prefix(item.input, 320), output:output === null ? null : prefix(output, excerptLimit),
    clipped:output != null && output.length > excerptLimit };
}

function hasOutput(item) {
  return typeof item?.output === "string" && !item.outputOmitted;
}

async function readRecordedItem(expected, readItem, signal) {
  signal?.throwIfAborted();
  const full = (await readItem(expected.threadId, expected.id, signal))?.item;
  signal?.throwIfAborted();
  return full && full.id === expected.id && full.threadId === expected.threadId && full.runId === expected.runId &&
    full.providerTurnId === expected.providerTurnId && full.type === expected.type ? full : null;
}

function commandRecords(projection, owned, selected) {
  if (!selected) return null;
  const seen = new Set(), current = [], previous = new Map();
  function visit(item) {
    if (item?.type !== "command_execution" || !item.id || seen.has(item.id) || item.threadId !== projection.thread.id ||
        typeof item.input !== "string" || !item.input.trim()) return;
    const row = owned.get(item.providerTurnId);
    if (!row || row.runId !== item.runId) return;
    seen.add(item.id);
    const record = { item, row };
    if (row.id === selected.id) { current.push(record); return; }
    if (row.stream !== selected.stream || row.nativeStream !== selected.nativeStream || row.turn == null ||
        selected.turn == null || row.turn >= selected.turn || item.status !== "completed") return;
    let prior = previous.get(item.input);
    if (!prior) { prior = {}; previous.set(item.input, prior); }
    for (const key of hasOutput(item) ? ["latest", "available"] : ["latest"]) {
      const last = prior[key];
      if (!last || row.turn > last.row.turn || (row.turn === last.row.turn && item.ordinal > last.item.ordinal)) prior[key] = record;
    }
  }
  for (const item of projection.turnItems ?? []) visit(item);
  for (const entry of projection.visibleTurnItems ?? []) {
    if (entry.visibility === "local" && entry.sourceThreadId === projection.thread.id) visit(entry.item);
  }
  return {current, previous};
}

function rankedCommands(current) {
  const bytes = new TextEncoder();
  const ranked = current.map(record => {
    const size = hasOutput(record.item) ? bytes.encode(record.item.output).byteLength : null;
    return { record, size };
  }).sort((a, b) => (b.size ?? -1) - (a.size ?? -1));
  return ranked.slice(0,3);
}

function commandOutputs(records, ranked = records && rankedCommands(records.current)) {
  if (!records) return null;
  const {current, previous} = records;
  return { count:current.length, available:current.filter(r => hasOutput(r.item)).length, commands:ranked.map(({ record, size }) => {
    const prior = previous.get(record.item.input);
    const before = hasOutput(prior?.latest?.item) ? prior.latest : prior?.available;
    const comparable = before && size != null && record.item.status === "completed";
    return { ...excerpt(record), size, ...(comparable && { previous:excerpt(before),
      sameLines:sameOpeningLines(before.item.output, record.item.output) }) };
  }) };
}

// Full T3 history can omit command bodies too. Request only this selection;
// prioritize repeated commands, then recent ones, when the selection is large.
async function readCommandOutputs(records, readItem, signal) {
  if (!records) return null;
  const {current, previous} = records;
  async function hydrate(record) {
    signal.throwIfAborted();
    const {item} = record;
    if (hasOutput(item)) return;
    try {
      const full = await readRecordedItem(item, readItem, signal);
      if (hasOutput(full) && full.input === item.input) record.item = full;
    } catch { signal.throwIfAborted(); }
  }
  const missing = current.filter(r => !hasOutput(r.item)).sort((a,b) =>
    Number(previous.has(b.item.input)) - Number(previous.has(a.item.input)) || b.item.ordinal - a.item.ordinal);
  for (const record of missing.slice(0,16)) await hydrate(record);
  const ranked = rankedCommands(current);
  const earlier = new Set(ranked.filter(r => r.size != null).map(r => previous.get(r.record.item.input)?.latest).filter(Boolean));
  for (const record of earlier) await hydrate(record);
  return commandOutputs(records, ranked);
}

return { readRecordedItem, commandRecords, commandOutputs, readCommandOutputs };
})();
modules["src/adapters/usage-history-stream.mjs"] = (() => {
// Stream-project a T3 v2 full thread snapshot JSON into the minimal usage and
// compaction fields needed for statistics, skipping message, command, diff and
// reasoning bodies without allocating strings for them.
const defaultHistoryByteLimit = 128 * 1024 * 1024;
const defaultHistoryRecordLimit = 200000;

const maxKeyRawChars = 128;
const maxScalarRawChars = 65536;
const maxSkipDepth = 4096;
const maxModelsPerTurn = 64;

const schemas = {
  root: {
    snapshotSequence: "scalar",
    environmentId: "scalar",
    historyCursor: "scalar",
    hasMoreHistory: "scalar",
    projection: { kind: "object", schema: "projection" }
  },
  projection: {
    thread: { kind: "object", schema: "thread" },
    runs: { kind: "array", item: { kind: "object", schema: "run" } },
    attempts: { kind: "array", item: { kind: "object", schema: "attempt" } },
    nodes: { kind: "array", item: { kind: "object", schema: "node" } },
    providerThreads: { kind: "array", item: { kind: "object", schema: "providerThread" } },
    providerTurns: { kind: "array", item: { kind: "object", schema: "providerTurn" } },
    turnItems: { kind: "array", item: { kind: "object", schema: "turnItem" } },
    visibleTurnItems: { kind: "array", item: { kind: "object", schema: "visibleTurnItem" } }
  },
  thread: { id: "scalar", lineage: { kind:"object", schema:"lineage" } },
  lineage: { relationshipToParent:"scalar" },
  run: {
    id: "scalar",
    threadId: "scalar",
    ordinal: "scalar",
    startedAt: "scalar",
    providerThreadId: "scalar",
    modelSelection: { kind: "object", schema: "modelSelection" }
  },
  modelSelection: { model: "scalar" },
  attempt: {
    id: "scalar",
    runId: "scalar",
    providerThreadId: "scalar",
    providerTurnId: "scalar",
    startedAt: "scalar",
    completedAt: "scalar"
  },
  node: { id: "scalar", threadId: "scalar", runId: "scalar", kind:"scalar", providerThreadId:"scalar", providerTurnId:"scalar" },
  nativeRef: { driver: "scalar", nativeId: "scalar", strength: "scalar" },
  providerThread: {
    id: "scalar",
    appThreadId: "scalar",
    driver: "scalar",
    providerInstanceId: "scalar",
    nativeThreadRef: { kind: "object", schema: "nativeRef" }
  },
  providerTurn: {
    id: "scalar",
    nodeId: "scalar",
    runId: "scalar",
    runAttemptId: "scalar",
    providerThreadId: "scalar",
    ordinal: "scalar",
    status: "scalar",
    model: "scalar",
    startedAt: "scalar",
    completedAt: "scalar",
    promptDropped: "scalar",
    nativeThreadRef: { kind: "object", schema: "nativeRef" },
    nativeTurnRef: { kind: "object", schema: "nativeRef" },
    turnTokenUsage: { kind: "object", schema: "turnTokenUsage" }
  },
  turnTokenUsage: {
    usageScope: "scalar",
    usageStatus: "scalar",
    inputTokens: "scalar",
    outputTokens: "scalar",
    cachedInputTokens: "scalar",
    cacheCreationTokens: "scalar",
    localCommand: "scalar",
    models: { kind: "array", item: "scalar" }
  },
  turnItem: {
    id: "scalar",
    threadId: "scalar",
    type: "scalar",
    status: "scalar",
    providerThreadId: "scalar",
    providerTurnId: "scalar",
    runId: "scalar",
    completedAt: "scalar",
    updatedAt: "scalar",
    beforeTokenCount: "scalar",
    afterTokenCount: "scalar"
  },
  visibleTurnItem: {
    visibility: "scalar",
    sourceThreadId: "scalar",
    item: { kind: "object", schema: "turnItem" }
  }
};

const isSpace = c => c === 32 || c === 9 || c === 10 || c === 13;
const isDelim = c => isSpace(c) || c === 44 || c === 125 || c === 93;
const isPrimStart = c => c === 45 || (c >= 48 && c <= 57) || c === 116 || c === 102 || c === 110;
const isPrimChar = c =>
  (c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) ||
  c === 43 || c === 45 || c === 46;

function clampHistoryLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback;
}

function createUsageSnapshotParser(ref, maxRecords) {
  const root = {}, stack = [], skipOpen = [];
  let done = false, strMode = null, strEscaped = false, strBuf = "", strOverflow = false;
  let primMode = null, primBuf = "", retainedRecords = 0, limitReason = null;

  function valueFinished() {
    const frame = stack.at(-1);
    if (frame) frame.expect = "comma_or_end";
  }

  function assignScalar(value) {
    const frame = stack.at(-1);
    if (frame.kind === "object") {
      if (frame.key != null && Object.hasOwn(schemas[frame.schema], frame.key)) {
        const spec = schemas[frame.schema][frame.key];
        if (spec === "scalar" || value === null) frame.target[frame.key] = value;
      }
      frame.expect = "comma_or_end";
    } else {
      if (typeof value === "string" && frame.target.length < maxModelsPerTurn) frame.target.push(value);
      frame.expect = "comma_or_end";
    }
  }

  function keepElement(name, item) {
    if (name === "turnItems") return item.type === "compaction" && item.status === "completed";
    if (name === "visibleTurnItems") {
      return item.visibility === "local" && item.item?.type === "compaction" &&
        item.item.status === "completed" && (!ref?.threadId || item.sourceThreadId === ref.threadId);
    }
    if (name === "providerThreads") return Boolean(item.id && (!ref?.threadId || !item.appThreadId || item.appThreadId === ref.threadId));
    if (name === "nodes") return Boolean(item.id && (item.runId || (item.kind === "root_turn" && item.providerTurnId)) &&
      (!ref?.threadId || item.threadId === ref.threadId));
    return true;
  }

  function closeFrame() {
    const closed = stack.pop();
    if (!stack.length) { done = true; return; }
    const parent = stack.at(-1);
    if (parent.kind === "object") {
      if (closed.kind === "object" && closed.parentKey != null && closed.parentKey !== "projection") {
        parent.target[closed.parentKey] = closed.target;
      }
      parent.expect = "comma_or_end";
      return;
    }
    if (closed.kind === "object" && keepElement(parent.name, closed.target)) {
      if (++retainedRecords > maxRecords) { limitReason = "max_records"; return; }
      parent.target.push(closed.target);
    }
    parent.expect = "comma_or_end";
  }

  function write(text) {
    let i = 0;
    const len = text.length;
    while (i < len && !limitReason) {
      if (strMode !== null) {
        if (strMode === "skip") {
          while (i < len) {
            const c = text.charCodeAt(i++);
            if (strEscaped) { strEscaped = false; continue; }
            if (c === 92) { strEscaped = true; continue; }
            if (c === 34) {
              strMode = null;
              if (!skipOpen.length) valueFinished();
              break;
            }
          }
          continue;
        }
        const limit = strMode === "key" ? maxKeyRawChars : maxScalarRawChars;
        const start = i;
        let closed = false;
        while (i < len) {
          const c = text.charCodeAt(i++);
          if (strEscaped) { strEscaped = false; continue; }
          if (c === 92) { strEscaped = true; continue; }
          if (c === 34) { closed = true; break; }
        }
        if (!strOverflow) {
          const end = closed ? i - 1 : i;
          if (strBuf.length + (end - start) > limit) { strOverflow = true; strBuf = ""; }
          else if (end > start) strBuf += text.slice(start, end);
        }
        if (closed) {
          const mode = strMode, raw = strBuf, overflow = strOverflow;
          strMode = null; strBuf = ""; strOverflow = false;
          if (mode === "key") {
            const frame = stack.at(-1);
            frame.key = overflow ? null : JSON.parse(raw + '"');
            frame.expect = "colon";
          } else {
            const frame = stack.at(-1);
            const fallback = frame.kind === "object" && frame.schema === "root" && frame.key === "historyCursor" ? "overflow" : null;
            assignScalar(overflow ? fallback : JSON.parse(raw + '"'));
          }
        }
        continue;
      }
      if (skipOpen.length) {
        while (i < len) {
          const c = text.charCodeAt(i++);
          if (c === 34) { strMode = "skip"; strEscaped = false; break; }
          if (c === 123) {
            if (skipOpen.length >= maxSkipDepth) throw new SyntaxError("JSON nesting too deep");
            skipOpen.push(125);
          } else if (c === 91) {
            if (skipOpen.length >= maxSkipDepth) throw new SyntaxError("JSON nesting too deep");
            skipOpen.push(93);
          } else if (c === 125 || c === 93) {
            if (skipOpen.pop() !== c) throw new SyntaxError("Mismatched JSON bracket");
            if (!skipOpen.length) { valueFinished(); break; }
          }
        }
        continue;
      }
      if (primMode !== null) {
        const start = i;
        let ended = false;
        while (i < len) {
          const c = text.charCodeAt(i);
          if (isDelim(c)) { ended = true; break; }
          if (!isPrimChar(c)) throw new SyntaxError("Unexpected character in JSON primitive");
          i++;
        }
        if (primMode === "capture") {
          if (primBuf.length + (i - start) > 64) throw new SyntaxError("Invalid JSON primitive");
          primBuf += text.slice(start, i);
        }
        if (ended) {
          const mode = primMode, raw = primBuf;
          primMode = null; primBuf = "";
          if (mode === "capture") assignScalar(JSON.parse(raw));
          else valueFinished();
        }
        continue;
      }
      while (i < len && isSpace(text.charCodeAt(i))) i++;
      if (i >= len) break;
      const c = text.charCodeAt(i);
      if (done) throw new SyntaxError("Unexpected token after JSON root");
      if (!stack.length) {
        if (c !== 123) throw new SyntaxError("Expected JSON object");
        i++;
        stack.push({ kind: "object", schema: "root", expect: "key_or_end", key: null, target: root });
        continue;
      }
      const frame = stack.at(-1);
      if (frame.kind === "object") {
        if (frame.expect === "key_or_end") {
          if (c === 125) { i++; closeFrame(); continue; }
          if (c === 34) { i++; strMode = "key"; strEscaped = false; strBuf = '"'; strOverflow = false; continue; }
          throw new SyntaxError("Expected JSON object key");
        }
        if (frame.expect === "key") {
          if (c === 34) { i++; strMode = "key"; strEscaped = false; strBuf = '"'; strOverflow = false; continue; }
          throw new SyntaxError("Expected JSON object key");
        }
        if (frame.expect === "colon") {
          if (c === 58) { i++; frame.expect = "value"; continue; }
          throw new SyntaxError("Expected colon");
        }
        if (frame.expect === "comma_or_end") {
          if (c === 44) { i++; frame.key = null; frame.expect = "key"; continue; }
          if (c === 125) { i++; closeFrame(); continue; }
          throw new SyntaxError("Expected comma or closing brace");
        }
        const spec = frame.key != null && Object.hasOwn(schemas[frame.schema], frame.key) ? schemas[frame.schema][frame.key] : null;
        if (!spec) {
          if (c === 123) { i++; skipOpen.push(125); }
          else if (c === 91) { i++; skipOpen.push(93); }
          else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
          else if (isPrimStart(c)) { primMode = "skip"; }
          else throw new SyntaxError("Unexpected JSON value");
          continue;
        }
        if (spec === "scalar") {
          if (c === 34) { i++; strMode = "value"; strEscaped = false; strBuf = '"'; strOverflow = false; }
          else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 123) { i++; skipOpen.push(125); }
          else if (c === 91) { i++; skipOpen.push(93); }
          else throw new SyntaxError("Unexpected JSON scalar");
          continue;
        }
        if (spec.kind === "object") {
          if (c === 123) {
            i++;
            const target = {};
            if (frame.key === "projection") frame.target.projection = target;
            stack.push({ kind: "object", schema: spec.schema, expect: "key_or_end", key: null, target, parentKey: frame.key });
          } else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
          else if (c === 91) { i++; skipOpen.push(93); }
          else throw new SyntaxError("Unexpected JSON object value");
          continue;
        }
        if (spec.kind === "array") {
          if (c === 91) {
            i++;
            const target = [];
            frame.target[frame.key] = target;
            stack.push({ kind: "array", name: frame.key, item: spec.item, expect: "value_or_end", target });
          } else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
          else if (c === 123) { i++; skipOpen.push(125); }
          else throw new SyntaxError("Unexpected JSON array value");
          continue;
        }
      } else {
        if (frame.expect === "comma_or_end") {
          if (c === 44) { i++; frame.expect = "value"; continue; }
          if (c === 93) { i++; closeFrame(); continue; }
          throw new SyntaxError("Expected comma or closing bracket");
        }
        if (frame.expect === "value_or_end" && c === 93) { i++; closeFrame(); continue; }
        const spec = frame.item;
        if (spec === "scalar") {
          if (c === 34) { i++; strMode = "value"; strEscaped = false; strBuf = '"'; strOverflow = false; }
          else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 123) { i++; skipOpen.push(125); }
          else if (c === 91) { i++; skipOpen.push(93); }
          else throw new SyntaxError("Unexpected JSON array scalar");
          continue;
        }
        if (c === 123) {
          i++;
          stack.push({ kind: "object", schema: spec.schema, expect: "key_or_end", key: null, target: {}, parentKey: null });
        } else if (c === 91) { i++; skipOpen.push(93); }
        else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
        else if (isPrimStart(c)) { primMode = "skip"; }
        else throw new SyntaxError("Unexpected JSON array item");
      }
    }
  }

  return {
    write,
    get limitReason() { return limitReason; },
    finish() {
      if (!done || stack.length || skipOpen.length || strMode !== null || primMode !== null) {
        throw new SyntaxError("Unexpected end of JSON input");
      }
      return root;
    },
    capped(reason) {
      const projection = root.projection;
      if (!ref?.threadId || projection?.thread?.id !== ref.threadId) return null;
      if (ref.environmentId && root.environmentId && root.environmentId !== ref.environmentId) return null;
      projection.runs ??= [];
      projection.attempts ??= [];
      projection.nodes ??= [];
      projection.providerTurns ??= [];
      projection.turnItems ??= [];
      projection.visibleTurnItems ??= [];
      return { ...root, truncated: true, limitReason: reason, hasMoreHistory: true };
    }
  };
}

async function streamUsageHistorySnapshot(response, ref, options = {}, signal) {
  signal?.throwIfAborted();
  const maxBytes = clampHistoryLimit(options.maxBytes, defaultHistoryByteLimit);
  const maxRecords = clampHistoryLimit(options.maxRecords, defaultHistoryRecordLimit);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parser = createUsageSnapshotParser(ref, maxRecords);
  let bytesRead = 0, limitReason = null, streamEnded = false;
  const onAbort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) { streamEnded = true; break; }
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (bytesRead + chunk.byteLength > maxBytes) {
        const remaining = maxBytes - bytesRead;
        if (remaining > 0) {
          const text = decoder.decode(chunk.subarray(0, remaining), { stream: true });
          if (text) parser.write(text);
        }
        bytesRead = maxBytes;
        limitReason = parser.limitReason ?? "max_bytes";
        break;
      }
      bytesRead += chunk.byteLength;
      const text = decoder.decode(chunk, { stream: true });
      if (text) parser.write(text);
      if (parser.limitReason) { limitReason = parser.limitReason; break; }
    }
    signal?.throwIfAborted();
    if (limitReason) return parser.capped(limitReason);
    const tail = decoder.decode();
    if (tail) parser.write(tail);
    if (parser.limitReason) return parser.capped(parser.limitReason);
    return parser.finish();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!streamEnded) await reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
}

return { defaultHistoryByteLimit, defaultHistoryRecordLimit, clampHistoryLimit, streamUsageHistorySnapshot };
})();
modules["src/adapters/usage-file-reads.mjs"] = (() => {
const readers = new Set(["read", "readfile", "notebookread", "open_file", "read_file", "view_file", "view_image",
  "get_file_contents", "read_text_file", "read_multiple_files"]);

function isFileReadTool(name) {
  return typeof name === "string" && readers.has(name.trim().toLowerCase().split(/__|\./).at(-1));
}

// Recognize simple file reads from the recorded command, including T3's
// quoted shell wrapper. No command is run and no referenced path is opened.
function isFileReadCommand(command) {
  if (typeof command !== "string") return false;
  const text = command.trim();
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:bash|sh|zsh)\s+-l?c\s+(['"])(.*)\1$/.exec(text);
  const body = wrapped ? wrapped[2] : text;
  if (/[|;&><`$\n\r\\]/.test(body)) return false;
  const words = body.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? [];
  const [program, ...args] = words.map(word => word.replace(/^(['"])(.*)\1$/, "$2"));
  if (program === "sed") {
    if (args.shift() !== "-n" || !/^\d+(?:,\d+)?p$/.test(args.shift() ?? "")) return false;
  } else if (program === "head" || program === "tail") {
    if (args[0] === "-n" || args[0] === "-c") {
      args.shift();
      if (!/^\d+$/.test(args.shift() ?? "")) return false;
    } else if (/^-\d+$/.test(args[0])) args.shift();
  } else if (program !== "cat") return false;
  if (args[0] === "--") args.shift();
  return args.length > 0 && args.every(path => path.length > 0 && !path.startsWith("-"));
}

return { isFileReadTool, isFileReadCommand };
})();
modules["src/adapters/usage-turn-evidence.mjs"] = (() => {
const { compactThreshold } = modules["src/adapters/metrics.mjs"];
const { readRecordedItem } = modules["src/adapters/usage-command-output.mjs"];
const { isFileReadCommand, isFileReadTool } = modules["src/adapters/usage-file-reads.mjs"];

const nonnegative = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const date = value => typeof value === "string" ? Date.parse(value) : NaN;
const bytes = new TextEncoder();
const truncationMarker = "\n… output truncated for transport";
const unfinishedStatuses = new Set(["idle", "pending", "running", "waiting"]);
const passiveTypes = new Set(["checkpoint", "fork", "system_notice", "handoff", "feedback_request", "thread_created"]);
const appliedOutputs = new WeakMap();
const toolSizeBatch = 16;

const isFinished = item => !unfinishedStatuses.has(item.status);
const nativeKeyOf = turn => turn?.nativeThreadRef?.nativeId ? JSON.stringify([turn.nativeThreadRef.driver, turn.nativeThreadRef.nativeId]) : null;

function stripTruncation(text) {
  return text.endsWith(truncationMarker)
    ? { text:text.slice(0, -truncationMarker.length), truncated:true }
    : { text, truncated:false };
}

function fileChangeOutput(item) {
  if (typeof item.diffStr === "string" && item.diffStr.trim()) return stripTruncation(item.diffStr);
  const parts = [item.oldStr, item.newStr].filter(value => typeof value === "string" && value.length);
  if (parts.length) {
    let truncated = false;
    const clean = parts.map(part => {
      const stripped = stripTruncation(part);
      truncated ||= stripped.truncated;
      return stripped.text;
    });
    return { text:clean.join("\n"), truncated };
  }
  return typeof item.diffStr === "string" ? { text:item.diffStr, truncated:false } : null;
}

function toolOutput(item) {
  let output, label, fileChange = null;
  switch (item.type) {
    case "command_execution": output = item.output; label = item.input; break;
    case "dynamic_tool":
    case "mcp_tool_call": output = item.output ?? item.result; label = item.toolName ?? item.name; break;
    case "file_change": fileChange = fileChangeOutput(item); label = item.fileName; break;
    case "file_search": output = item.results; label = item.pattern; break;
    case "web_search": output = item.results; label = item.patterns?.join(" "); break;
    default: return null;
  }
  const labelText = String(label || item.title || item.type).slice(0, 160);
  if (item.outputOmitted) return { text:null, truncated:false, label:labelText };
  if (item.type === "file_change") {
    return { text:fileChange?.text ?? null, truncated:fileChange?.truncated ?? false, label:labelText };
  }
  if (output == null) return { text:null, truncated:false, label:labelText };
  if (typeof output === "string") {
    const stripped = stripTruncation(output);
    return { text:stripped.text, truncated:stripped.truncated, label:labelText };
  }
  return { text:JSON.stringify(output), truncated:false, label:labelText };
}

function returnsFileText(item) {
  return item.type === "command_execution" ? isFileReadCommand(item.input) :
    (item.type === "dynamic_tool" || item.type === "mcp_tool_call") && isFileReadTool(item.toolName ?? item.name);
}

// The wire snapshot omits bodies. Return only their measured sizes, display
// labels and non-body ordering metadata, keeping originals out of UI and index.
async function readToolSizes(ref, candidates, readItem, signal) {
  const sizes = [], failed = [], seen = new Set();
  for (const candidate of candidates.slice(0, toolSizeBatch)) {
    const { id, turnId, runId, type } = candidate ?? {};
    if (!id || !turnId || (runId !== null && !runId) || !type || seen.has(id)) continue;
    seen.add(id);
    try {
      const item = await readRecordedItem({ id, threadId:ref.threadId, providerTurnId:turnId, runId, type }, readItem, signal);
      const output = item && toolOutput(item);
      if (output?.text != null) {
        const at = date(item.completedAt ?? item.updatedAt);
        const ordinal = nonnegative(item.ordinal);
        sizes.push({
          id,
          label:output.label,
          bytes:bytes.encode(output.text).byteLength,
          characters:output.text.length,
          fileOutput:returnsFileText(item),
          ...(Number.isFinite(at) && { at }),
          ...(ordinal != null && { ordinal }),
          ...(output.truncated && { truncated:true })
        });
      }
    } catch {
      signal?.throwIfAborted();
      failed.push(id);
    }
  }
  return { threadId:ref.threadId, environmentId:ref.environmentId, sizes, failed };
}

function comparePosition(a, b) {
  const aFinite = Number.isFinite(a.at), bFinite = Number.isFinite(b.at);
  if (aFinite && bFinite && a.at !== b.at) return a.at - b.at;
  if (a.turnId != null && b.turnId != null && a.turnId === b.turnId) {
    if (a.ordinal != null && b.ordinal != null && a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    return 0;
  }
  if (a.turnOrder != null && b.turnOrder != null && a.turnOrder !== b.turnOrder) return a.turnOrder - b.turnOrder;
  return 0;
}

function isAfterReset(entry, reset) {
  if (!reset) return true;
  if (!Number.isFinite(reset.at)) {
    if (entry.turnOrder != null && reset.turnOrder != null) return entry.turnOrder > reset.turnOrder;
    return false;
  }
  if (entry.at > reset.at) return true;
  if (entry.at < reset.at) return false;
  if (entry.turnId != null && reset.turnId != null && entry.turnId === reset.turnId) {
    return entry.ordinal != null && reset.ordinal != null && entry.ordinal > reset.ordinal;
  }
  if (entry.turnOrder != null && reset.turnOrder != null && entry.turnOrder !== reset.turnOrder) {
    return entry.turnOrder > reset.turnOrder;
  }
  return false;
}

function isBeforeBoundary(entry, bound, targetItemId = null, targetMessageId = null) {
  if (targetItemId != null && entry.itemId === targetItemId) return false;
  if (targetMessageId != null && entry.messageId === targetMessageId) return false;
  if (entry.turnOrder != null && bound.turnOrder != null && entry.turnOrder > bound.turnOrder) return false;
  if (entry.at > bound.at) return false;
  if (bound.basis === "turn_start") {
    if (entry.turnId != null && entry.turnId === bound.turnId) return entry.kind === "dialogue" && entry.role === "user";
    return true;
  }
  if (entry.at < bound.at) {
    if (entry.turnId != null && entry.turnId === bound.turnId && entry.ordinal != null && bound.ordinal != null) {
      return entry.ordinal < bound.ordinal;
    }
    return true;
  }
  if (entry.turnId != null && entry.turnId === bound.turnId) {
    if (entry.ordinal != null && bound.ordinal != null) return entry.ordinal < bound.ordinal;
    return entry.kind === "dialogue" && entry.role === "user" && entry.starter === true;
  }
  if (entry.turnOrder != null && bound.turnOrder != null) return entry.turnOrder < bound.turnOrder;
  return false;
}

function estimateComposition(row) {
  const { dialogue, tool, fileCharacters = 0 } = row.visibleInput;
  const known = Math.ceil((dialogue + tool) / 4);
  if (!known || !row.lastInput) return;
  const used = Math.min(known, row.lastInput), chat = Math.round(used * dialogue / (dialogue + tool));
  const toolTokens = used - chat;
  const files = tool && fileCharacters ? Math.round(toolTokens * fileCharacters / tool) : 0;
  row.composition = { system:null, dialogue:chat, ...(files > 0 && {files}), tool:toolTokens-files, other:row.lastInput-used };
}

function toolWindowEntry(item, measured) {
  const at = Number.isFinite(measured?.at) ? measured.at : (Number.isFinite(item?.at) ? item.at : NaN);
  const ordinal = nonnegative(measured?.ordinal) ?? nonnegative(item?.ordinal);
  return {
    kind:"tool",
    itemId:item?.id ?? null,
    messageId:null,
    turnId:item?.turnId ?? null,
    turnOrder:nonnegative(item?.turn),
    ordinal,
    at
  };
}

function rowResetOf(input) {
  const hasAt = Number.isFinite(input.since);
  const sinceTurn = nonnegative(input.sinceTurn);
  if (!hasAt && sinceTurn == null) return null;
  return {
    at:hasAt ? input.since : NaN,
    turnId:input.sinceTurnId ?? null,
    turnOrder:sinceTurn,
    ordinal:nonnegative(input.sinceOrdinal)
  };
}

function rowBoundOf(input) {
  return {
    basis:input.basis ?? "turn_start",
    at:input.at,
    turnId:input.turnId ?? null,
    turnOrder:nonnegative(input.turn),
    ordinal:nonnegative(input.ordinal)
  };
}

function toolMatchesRowInput(row, item, measured) {
  const input = row?.visibleInput;
  if (!input || !item || input.group !== item.group) return false;
  const entry = toolWindowEntry(item, measured);
  if (!Number.isFinite(entry.at)) return false;
  if (item.id != null && appliedOutputs.get(input)?.has(item.id)) return false;
  return isAfterReset(entry, rowResetOf(input)) && isBeforeBoundary(entry, rowBoundOf(input));
}

function pendingToolsForRow(row, ...lists) {
  const result = [], seen = new Set();
  for (const list of lists) {
    for (const item of list ?? []) {
      if (!item?.id || seen.has(item.id)) continue;
      if (toolMatchesRowInput(row, item)) {
        seen.add(item.id);
        result.push(item);
      }
    }
  }
  return result;
}

// A fetched output may help explain a later request (or this turn's confirmed
// final request). Apply its length once only to matching stream windows after
// the preceding compaction and strictly before the target request boundary.
function includeReadToolOutput(rows, item, characters, measured) {
  if (!item || !Number.isSafeInteger(characters) || characters < 0) return;
  const entry = toolWindowEntry(item, measured);
  const initialEntry = Number.isFinite(item.at) ? toolWindowEntry(item) : null;
  if (!Number.isFinite(entry.at) && !initialEntry) return;
  for (const row of rows) {
    const input = row?.visibleInput;
    if (!input || input.group !== item.group) continue;
    let applied = appliedOutputs.get(input);
    if (item.id != null && applied?.has(item.id)) continue;
    const reset = rowResetOf(input), bound = rowBoundOf(input);
    const matchedInitially = !!initialEntry && isAfterReset(initialEntry, reset) && isBeforeBoundary(initialEntry, bound);
    const matches = Number.isFinite(entry.at) && isAfterReset(entry, reset) && isBeforeBoundary(entry, bound);
    if (!matches && !matchedInitially) continue;
    if (item.id != null) {
      if (!applied) { applied = new Set(); appliedOutputs.set(input, applied); }
      applied.add(item.id);
    }
    if (matchedInitially && Number.isSafeInteger(input.omittedTools) && input.omittedTools > 0) {
      input.omittedTools--;
      if (row.inputBoundary && Number.isSafeInteger(row.inputBoundary.omittedTools) && row.inputBoundary.omittedTools > 0) {
        row.inputBoundary.omittedTools--;
      }
    }
    if (!matches) continue;
    if (characters > 0) input.tool += characters;
    if (characters > 0 && (measured?.fileOutput ?? item.fileOutput)) input.fileCharacters = (input.fileCharacters ?? 0) + characters;
    if (measured?.truncated || item.truncated) {
      input.truncatedTools = (input.truncatedTools ?? 0) + 1;
      if (row.inputBoundary) row.inputBoundary.truncatedTools = input.truncatedTools;
    }
    if (characters > 0) estimateComposition(row);
  }
}

function classifyResetAgainstTarget(reset, target) {
  if (reset.turnOrder != null && target.turnOrder != null && reset.turnOrder > target.turnOrder) return "later_turn";
  if (!Number.isFinite(reset.at)) {
    if (reset.turnId != null && reset.turnId === target.turnId) return "ambiguous";
    if (reset.turnOrder != null && target.turnOrder != null && reset.turnOrder < target.turnOrder) return "before";
    return "ambiguous";
  }
  if (reset.at < target.at) {
    if (reset.turnId != null && reset.turnId === target.turnId && reset.ordinal != null && target.ordinal != null && reset.ordinal > target.ordinal) {
      return "after";
    }
    return "before";
  }
  if (reset.at > target.at) return "after";
  if (reset.turnId != null && reset.turnId === target.turnId) {
    if (reset.ordinal != null && target.ordinal != null) return reset.ordinal < target.ordinal ? "before" : "after";
    return "ambiguous";
  }
  if (reset.turnOrder != null && target.turnOrder != null && reset.turnOrder !== target.turnOrder) {
    return reset.turnOrder < target.turnOrder ? "before" : "later_turn";
  }
  return "ambiguous";
}

function hasActivityAfterTarget(turnItems, runSteers, target, boundaryAt, usageAt) {
  if (target.ordinal != null && target.deferredLastOrdinal != null && target.deferredLastOrdinal > target.ordinal) return true;
  for (const other of turnItems) {
    if (other.id === target.id) continue;
    if (target.ordinal != null && other.deferredLastOrdinal != null && other.deferredLastOrdinal > target.ordinal) return true;
    if (passiveTypes.has(other.type) || other.type === "compaction") continue;
    if (other.type === "assistant_message" && other.delivery === "async") continue;
    if (other.type === "user_message" && other.status === "cancelled") continue;
    if (target.ordinal != null && other.ordinal != null && other.ordinal > target.ordinal) return true;
    if (Number.isFinite(other.startedAt) && other.startedAt > boundaryAt && other.startedAt <= usageAt) return true;
    if (other.type === "reasoning") {
      if (other.ordinal == null && !Number.isFinite(other.startedAt) &&
          Number.isFinite(other.at) && other.at > boundaryAt && other.at <= usageAt) return true;
      continue;
    }
    if (!isFinished(other) && other.type !== "subagent") {
      const provedEarlier = (other.ordinal != null && target.ordinal != null && other.ordinal < target.ordinal) ||
        (Number.isFinite(other.startedAt) && other.startedAt < boundaryAt);
      if (!provedEarlier) return true;
    }
    if (Number.isFinite(other.at) && other.at > boundaryAt && other.at <= usageAt) return true;
  }
  for (const steer of runSteers) {
    if (steer.status === "cancelled") continue;
    if (Number.isFinite(steer.at) && steer.at > boundaryAt && steer.at <= usageAt) return true;
  }
  return false;
}

function assistantOrderTime(item, messageById) {
  if (Number.isFinite(item.startedAt)) return item.startedAt;
  const created = item.messageId ? date(messageById.get(item.messageId)?.createdAt) : NaN;
  if (Number.isFinite(created)) return created;
  return item.at;
}

function resolveTargetBoundary(row, turn, turnStart, usageAt, streamResets, turnItems, runSteers, messageById) {
  if (!Number.isFinite(usageAt)) return { ok:false, reason:"missing_receipt_time" };
  const assistants = turnItems.filter(item => item.type === "assistant_message" && item.delivery !== "async");
  if (!assistants.length) return { ok:false, reason:"no_final_answer" };
  const allOrdinal = assistants.every(item => item.ordinal != null);
  const rank = item => {
    const orderAt = assistantOrderTime(item, messageById);
    return {
      item,
      orderAt,
      t1:Number.isFinite(orderAt) ? orderAt : Infinity,
      t2:Number.isFinite(item.at) ? item.at : Infinity,
      isFinal:item.phase === "final_answer" ? 1 : 0
    };
  };
  const ranked = assistants.map(rank).sort((a, b) =>
    (allOrdinal && a.item.ordinal !== b.item.ordinal ? a.item.ordinal - b.item.ordinal : 0) ||
    (a.t1 !== b.t1 ? a.t1 - b.t1 : 0) ||
    (a.t2 !== b.t2 ? a.t2 - b.t2 : 0) ||
    (a.isFinal - b.isFinal) ||
    String(a.item.id).localeCompare(String(b.item.id))
  );
  const last = ranked.at(-1), target = last.item;
  const earlier = ranked.slice(0, -1);
  const hasEarlierFinal = earlier.some(({ item }) => item.phase === "final_answer" && item.status === "completed" && !item.streaming);
  if (target.status !== "completed" || target.streaming) {
    return { ok:false, reason:hasEarlierFinal ? "activity_after_final" : "no_final_answer" };
  }
  if (target.phase === "commentary" || target.phase === "partial_answer") {
    return { ok:false, reason:hasEarlierFinal ? "activity_after_final" : "no_final_answer" };
  }
  if (target.phase !== "final_answer" && turn.status !== "completed") {
    return { ok:false, reason:"no_final_answer" };
  }
  for (const prev of earlier) {
    const other = prev.item;
    if (other.streaming || !isFinished(other)) return { ok:false, reason:"activity_after_final" };
    if (other.ordinal != null && target.ordinal != null) {
      if (other.ordinal >= target.ordinal) return { ok:false, reason:"activity_after_final" };
      continue;
    }
    if (!Number.isFinite(prev.orderAt) || !Number.isFinite(last.orderAt) || prev.orderAt > last.orderAt) {
      return { ok:false, reason:"activity_after_final" };
    }
    if (prev.orderAt === last.orderAt) {
      const commentaryBeforeFinal = target.phase === "final_answer" &&
        (other.phase === "commentary" || other.phase === "partial_answer") &&
        other.status === "completed" && (!Number.isFinite(other.at) || other.at <= last.orderAt);
      if (!commentaryBeforeFinal) return { ok:false, reason:"activity_after_final" };
    }
  }
  const message = target.messageId ? messageById.get(target.messageId) : undefined;
  if (message && (message.role !== "assistant" || message.streaming === true || message.runId !== row.runId ||
      (message.nodeId && target.nodeId && message.nodeId !== target.nodeId))) {
    return { ok:false, reason:"no_final_answer" };
  }
  const hasItemStart = Number.isFinite(target.startedAt);
  const msgCreatedAt = message ? date(message.createdAt) : NaN;
  const hasMsgCreate = Number.isFinite(msgCreatedAt);
  if (!hasItemStart && !hasMsgCreate) return { ok:false, reason:"missing_boundary_time" };
  const boundaryAt = hasItemStart ? target.startedAt : msgCreatedAt;
  const source = hasItemStart
    ? (target.phase === "final_answer" ? "final_answer_started_at" : "final_message_started_at")
    : "final_message_created_at";
  if (boundaryAt > usageAt) return { ok:false, reason:"boundary_after_receipt" };
  if ((Number.isFinite(turnStart) && boundaryAt < turnStart) ||
      (Number.isFinite(target.completedAt) && boundaryAt > target.completedAt)) {
    return { ok:false, reason:"invalid_boundary_time" };
  }
  const targetPos = { at:boundaryAt, turnId:row.id, turnOrder:row.turn, ordinal:target.ordinal };
  let latestReset = null;
  for (const ev of streamResets) {
    if (Number.isFinite(ev.at) && ev.at > usageAt) continue;
    const rel = classifyResetAgainstTarget(ev, targetPos);
    if (rel === "later_turn") continue;
    if (rel === "after" || rel === "ambiguous") return { ok:false, reason:"compaction_after_boundary" };
    if (!latestReset || comparePosition(ev, latestReset) >= 0) latestReset = ev;
  }
  if (hasActivityAfterTarget(turnItems, runSteers, target, boundaryAt, usageAt)) {
    return { ok:false, reason:"activity_after_final" };
  }
  return {
    ok:true,
    basis:"final_request",
    source,
    at:boundaryAt,
    ordinal:target.ordinal,
    targetItemId:target.id,
    targetMessageId:target.messageId,
    reset:latestReset
  };
}

// Inspected-session evidence only. No command text, tool output or prompt is
// needed to populate the all-session statistics index.
function addTurnEvidence(projection, data, owned, selected) {
  const threadId = projection.thread.id, turns = new Map(projection.providerTurns.map(t => [t.id, t]));
  const groups = new Map(), resets = new Map(), turnItemsByRow = new Map(), runSteersByRun = new Map();
  const ranking = [], pending = [], pendingById = new Map();
  let total = 0, measured = 0;
  const messageById = new Map((projection.messages ?? []).filter(m => m.threadId === threadId).map(m => [m.id, m]));
  const nodeById = new Map((projection.nodes ?? []).filter(n => n.threadId === threadId).map(n => [n.id, n]));
  const runById = new Map(projection.runs.filter(r => r.threadId === threadId).map(r => [r.id, r]));
  const firstAttemptTurnByRun = new Map();
  for (const attempt of projection.attempts ?? []) {
    if (attempt?.runId && !firstAttemptTurnByRun.has(attempt.runId)) firstAttemptTurnByRun.set(attempt.runId, attempt.providerTurnId);
  }
  const rowsByRun = new Map();
  for (const row of owned.values()) {
    if (!row?.runId) continue;
    if (!rowsByRun.has(row.runId)) rowsByRun.set(row.runId, []);
    rowsByRun.get(row.runId).push(row);
  }
  for (const list of rowsByRun.values()) {
    list.sort((a, b) => (a.turn ?? Infinity) - (b.turn ?? Infinity) || (a.at ?? 0) - (b.at ?? 0));
  }
  function groupOf(row) {
    const key = JSON.stringify([row.stream, row.nativeStream, row.model]);
    if (!groups.has(key)) {
      groups.set(key, { id:groups.size, provider:turns.get(row.id)?.providerThreadId, nativeStream:row.nativeStream ?? null, records:[], omitted:[] });
    }
    return groups.get(key);
  }
  const itemIds = new Set(), messageIds = new Set();
  function resolveTurnlessUserRow(item, when) {
    const candidates = (rowsByRun.get(item.runId) ?? []).filter(row =>
      !item.providerThreadId || turns.get(row.id)?.providerThreadId === item.providerThreadId);
    if (!candidates.length) return null;
    const isSteer = item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer";
    if (isSteer && Number.isFinite(when)) {
      let best = null;
      for (const row of candidates) {
        const start = date(turns.get(row.id)?.startedAt);
        if (Number.isFinite(start) && start <= when) best = row;
      }
      return best ?? candidates[0];
    }
    const firstId = firstAttemptTurnByRun.get(item.runId);
    return candidates.find(row => row.id === firstId) ?? candidates[0];
  }
  function visit(item) {
    if (!item?.id || item.threadId !== threadId || itemIds.has(item.id)) return;
    itemIds.add(item.id);
    const at = date(item.completedAt ?? item.updatedAt);
    const ordinal = nonnegative(item.ordinal);
    if (item.type === "compaction") {
      if (item.status === "completed") {
        const turn = turns.get(item.providerTurnId);
        const provider = item.providerThreadId ?? turn?.providerThreadId;
        const sameTurn = !!(turn && (!item.providerThreadId || turn.providerThreadId === item.providerThreadId));
        if (provider && (Number.isFinite(at) || sameTurn)) {
          if (!resets.has(provider)) resets.set(provider, []);
          resets.get(provider).push({
            id:item.id,
            at,
            turnId:sameTurn ? item.providerTurnId : null,
            turnOrder:sameTurn ? nonnegative(turn.ordinal) : null,
            ordinal,
            nativeKey:sameTurn ? nativeKeyOf(turn) : null
          });
        }
      }
      return;
    }
    const message = item.messageId ? messageById.get(item.messageId) : undefined;
    const isSteer = item.type === "user_message" && (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer");
    const userWhen = item.type === "user_message" ? date(message?.createdAt ?? item.startedAt ?? item.updatedAt) : NaN;
    let row = owned.get(item.providerTurnId);
    let turnlessUser = false;
    if (!row && item.type === "user_message" && item.providerTurnId == null && item.runId != null) {
      row = resolveTurnlessUserRow(item, userWhen);
      turnlessUser = !!row;
      if (isSteer && item.status !== "cancelled" && Number.isFinite(userWhen)) {
        if (!runSteersByRun.has(item.runId)) runSteersByRun.set(item.runId, []);
        runSteersByRun.get(item.runId).push({
          id:item.id,
          at:userWhen,
          providerThreadId:item.providerThreadId ?? null,
          status:item.status
        });
      }
    }
    if (!row || row.runId !== item.runId || (item.providerThreadId && item.providerThreadId !== turns.get(row.id)?.providerThreadId)) return;
    if (!turnlessUser) {
      if (!turnItemsByRow.has(row.id)) turnItemsByRow.set(row.id, []);
      turnItemsByRow.get(row.id).push({
        id:item.id,
        type:item.type,
        status:item.status,
        ordinal,
        startedAt:date(item.startedAt),
        completedAt:date(item.completedAt),
        at:item.type === "user_message" ? userWhen : at,
        deferredLastOrdinal:nonnegative(item.deferredWork?.lastOrdinal),
        phase:item.phase ?? null,
        delivery:item.delivery ?? null,
        streaming:item.streaming === true,
        messageId:item.messageId ?? null,
        nodeId:item.nodeId ?? null
      });
    }
    const group = groupOf(row);
    if (item.type === "user_message" || item.type === "assistant_message") {
      if (item.type === "user_message" && item.status === "cancelled") return;
      const text = item.text || message?.text;
      const dedupeId = item.messageId ?? item.id;
      if (messageIds.has(dedupeId)) return;
      const when = item.type === "user_message" ? userWhen : date(item.completedAt ?? item.updatedAt ?? item.startedAt);
      if (typeof text === "string" && text.length && Number.isFinite(when)) {
        messageIds.add(dedupeId);
        const starter = item.type === "user_message" && !isSteer;
        group.records.push({
          kind:"dialogue",
          role:item.type === "user_message" ? "user" : "assistant",
          starter,
          itemId:item.id,
          messageId:item.messageId ?? null,
          turnId:row.id,
          turnOrder:row.turn,
          ordinal:turnlessUser ? null : ordinal,
          at:when,
          size:text.length
        });
      }
      return;
    }
    const output = toolOutput(item);
    if (!output) return;
    const { text, truncated, label } = output;
    const finished = isFinished(item);
    const fileOutput = returnsFileText(item);
    const needsBody = text == null || (item.type === "file_change" && truncated);
    if (!needsBody && text && Number.isFinite(at) && finished) {
      group.records.push({
        kind:"tool", fileOutput,
        itemId:item.id,
        messageId:null,
        turnId:row.id,
        turnOrder:row.turn,
        ordinal,
        at,
        size:text.length
      });
    }
    const point = { turnId:row.id, runId:row.runId, run:row.run, turn:row.turn };
    const canFetchBody = needsBody && finished && (item.outputOmitted || item.type === "file_change");
    const candidate = canFetchBody
      ? { id:item.id, type:item.type, group:group.id, at:Number.isFinite(at) ? at : null, ordinal, ...(fileOutput && {fileOutput}), ...point }
      : null;
    if (candidate) group.omitted.push(candidate);
    if (selected && !selected.has(row.id)) return;
    total++;
    if (needsBody) {
      if (candidate) {
        pending.push(candidate);
        pendingById.set(candidate.id, candidate);
      }
      return;
    }
    measured++;
    if (!text) return;
    const length = bytes.encode(text).byteLength;
    if (ranking.length === 3 && length <= ranking[2].bytes) return;
    ranking.push({ ...point, label, bytes:length });
    ranking.sort((a, b) => b.bytes - a.bytes);
    ranking.length = Math.min(3, ranking.length);
  }
  // Full objects, when present, precede reduced visible overlays for the same item.
  for (const item of projection.turnItems ?? []) visit(item);
  for (const entry of projection.visibleTurnItems ?? []) {
    if (entry.visibility === "local" && entry.sourceThreadId === threadId) visit(entry.item);
  }
  for (const message of messageById.values()) {
    if (message.role !== "assistant" || !message.nodeId) continue;
    const node = nodeById.get(message.nodeId);
    if (!node || node.kind !== "assistant_message") continue;
    const row = owned.get(node.providerTurnId);
    if (!row || node.runId !== row.runId || message.runId !== row.runId ||
        node.providerThreadId !== turns.get(row.id)?.providerThreadId) continue;
    const list = turnItemsByRow.get(row.id);
    if (list?.some(item => item.type === "assistant_message" && (item.messageId === message.id || item.nodeId === message.nodeId))) continue;
    const targetList = list ?? [];
    if (!list) turnItemsByRow.set(row.id, targetList);
    targetList.push({
      id:`msg:${message.id}`,
      type:"assistant_message",
      status:node.status === "completed" && message.streaming !== true ? "completed" : (message.streaming === true ? "running" : node.status),
      ordinal:null,
      startedAt:NaN,
      completedAt:date(node.completedAt),
      at:date(node.completedAt ?? message.updatedAt ?? message.createdAt),
      deferredLastOrdinal:null,
      phase:null,
      delivery:null,
      streaming:message.streaming === true,
      messageId:message.id,
      nodeId:message.nodeId
    });
  }
  for (const row of owned.values()) {
    if (!row) continue;
    const run = runById.get(row.runId);
    const starter = messageById.get(run?.userMessageId);
    if (starter && !messageIds.has(starter.id) && starter.role === "user" && starter.text && starter.runId === row.runId) {
      const at = date(starter.createdAt);
      const firstId = firstAttemptTurnByRun.get(run.id);
      const starterRowId = firstId && owned.get(firstId)?.runId === run.id ? firstId : rowsByRun.get(run.id)?.[0]?.id;
      if (Number.isFinite(at) && row.id === starterRowId) {
        groupOf(row).records.push({
          kind:"dialogue",
          role:"user",
          starter:true,
          itemId:null,
          messageId:starter.id,
          turnId:row.id,
          turnOrder:row.turn,
          ordinal:null,
          at,
          size:starter.text.length
        });
        messageIds.add(starter.id);
      }
    }
  }
  const requested = new Set(data.rows.map(r => r.id));
  const earlierPending = [], earlierPendingIds = new Set();
  for (const row of owned.values()) {
    if (!row || !requested.has(row.id)) continue;
    const turn = turns.get(row.id), last = turn.tokenUsage;
    row.lastInput = nonnegative(last?.inputTokens);
    row.lastCached = nonnegative(last?.cachedInputTokens);
    if (row.lastCached > row.lastInput || row.lastInput == null) row.lastCached = null;
    const limit = compactThreshold(last?.autoCompactThreshold, row.max);
    if (limit != null) row.autoCompactThreshold = limit;
    if (row.lastInput == null) continue;

    // A model turn can contain multiple API requests. Use the confirmed final
    // request boundary when available, falling back to turn start only when no
    // compaction occurred during the turn.
    const turnStart = date(turn.startedAt), usageAt = date(last?.updatedAt), completedAt = date(turn.completedAt);
    const readAt = Number.isFinite(usageAt) ? usageAt : completedAt;
    const rowNativeKey = nativeKeyOf(turn);
    const streamResets = (resets.get(turn.providerThreadId) ?? []).filter(ev =>
      ev.nativeKey == null || rowNativeKey == null || ev.nativeKey === rowNativeKey);
    const resetDuringTurn = streamResets.some(ev => {
      if (ev.turnOrder != null && row.turn != null && ev.turnOrder > row.turn) return false;
      if (ev.turnId === row.id) return !Number.isFinite(ev.at) || !Number.isFinite(readAt) || ev.at <= readAt;
      return Number.isFinite(ev.at) && Number.isFinite(turnStart) && Number.isFinite(readAt) && turnStart < ev.at && ev.at <= readAt;
    });
    const runSteers = (runSteersByRun.get(row.runId) ?? []).filter(steer =>
      !steer.providerThreadId || steer.providerThreadId === turn.providerThreadId);
    const resolved = resolveTargetBoundary(row, turn, turnStart, usageAt, streamResets, turnItemsByRow.get(row.id) ?? [], runSteers, messageById);
    const compactedDuringTurn = resetDuringTurn || resolved.reason === "compaction_after_boundary";

    let window = null;
    if (resolved.ok) {
      window = { ...resolved, compactedDuringTurn, fallbackReason:null };
    } else if (!compactedDuringTurn && Number.isFinite(turnStart)) {
      let latestReset = null;
      for (const ev of streamResets) {
        if (ev.turnId === row.id) continue;
        if (ev.turnOrder != null && row.turn != null && ev.turnOrder >= row.turn) continue;
        if (Number.isFinite(ev.at) && ev.at > turnStart) continue;
        if (!Number.isFinite(ev.at) && !(ev.turnOrder != null && row.turn != null && ev.turnOrder < row.turn)) continue;
        if (!latestReset || comparePosition(ev, latestReset) >= 0) latestReset = ev;
      }
      window = {
        basis:"turn_start",
        source:"turn_started_at",
        at:turnStart,
        ordinal:null,
        targetItemId:null,
        targetMessageId:null,
        reset:latestReset,
        compactedDuringTurn:false,
        fallbackReason:resolved.reason
      };
    } else {
      row.inputBoundary = {
        status:"unavailable",
        basis:null,
        compactedDuringTurn,
        reason:compactedDuringTurn ? "compacted_during_turn" : "missing_turn_start",
        detail:resolved.reason
      };
      continue;
    }

    const group = groupOf(row);
    const bound = { basis:window.basis, at:window.at, turnId:row.id, turnOrder:row.turn, ordinal:window.ordinal };
    let dialogue = 0, tool = 0, fileCharacters = 0, omittedTools = 0;
    for (const entry of group.records) {
      if (!isAfterReset(entry, window.reset) || !isBeforeBoundary(entry, bound, window.targetItemId, window.targetMessageId)) continue;
      if (entry.kind === "dialogue") dialogue += entry.size;
      else if (entry.kind === "tool") {
        tool += entry.size;
        if (entry.fileOutput) fileCharacters += entry.size;
      }
    }
    for (const candidate of group.omitted) {
      if (!Number.isFinite(candidate.at)) continue;
      const entry = toolWindowEntry(candidate);
      if (!isAfterReset(entry, window.reset) || !isBeforeBoundary(entry, bound)) continue;
      omittedTools++;
      if (!pendingById.has(candidate.id) && !earlierPendingIds.has(candidate.id)) {
        earlierPendingIds.add(candidate.id);
        earlierPending.push(candidate);
      }
    }
    const sinceAt = Number.isFinite(window.reset?.at) ? window.reset.at : null;
    row.visibleInput = {
      group:group.id,
      basis:window.basis,
      boundarySource:window.source,
      compactedDuringTurn:window.compactedDuringTurn,
      at:window.at,
      since:sinceAt,
      turnId:row.id,
      turn:row.turn,
      ordinal:window.ordinal,
      sinceTurnId:window.reset?.turnId ?? null,
      sinceTurn:window.reset?.turnOrder ?? null,
      sinceOrdinal:window.reset?.ordinal ?? null,
      dialogue,
      tool,
      ...(fileCharacters && {fileCharacters}),
      omittedTools,
      ...(window.fallbackReason && { fallbackReason:window.fallbackReason })
    };
    row.inputBoundary = {
      status:"ready",
      basis:window.basis,
      source:window.source,
      at:window.at,
      since:sinceAt,
      compactedDuringTurn:window.compactedDuringTurn,
      omittedTools,
      ...(window.fallbackReason && { fallbackReason:window.fallbackReason })
    };
    estimateComposition(row);
  }
  const active = projection.thread.activeProviderThreadId;
  const context = projection.providerThreads?.find(p => p.id === active)?.contextUsage;
  if (data.current) {
    const last = data.rows.findLast(row => turns.get(row.id)?.providerThreadId === active && row.autoCompactThreshold != null);
    const threshold = last?.autoCompactThreshold ?? compactThreshold(context?.autoCompactThreshold, data.current.max);
    if (threshold != null) data.current.autoCompactThreshold = threshold;
  }
  data.topTools = ranking;
  data.topToolCoverage = { measured, total };
  data.pendingToolOutputs = pending.reverse();
  if (earlierPending.length) data.earlierPendingToolOutputs = earlierPending.reverse();
  data.topToolsPartial = !!(data.cropped || data.deferred || measured < total);
  return data;
}

return { toolSizeBatch, readToolSizes, toolMatchesRowInput, pendingToolsForRow, includeReadToolOutput, addTurnEvidence };
})();
modules["src/adapters/usage-analysis.mjs"] = (() => {
const { commandRecords, commandOutputs, readCommandOutputs } = modules["src/adapters/usage-command-output.mjs"];
const { streamUsageHistorySnapshot } = modules["src/adapters/usage-history-stream.mjs"];
const { addTurnEvidence, readToolSizes } = modules["src/adapters/usage-turn-evidence.mjs"];

// T3 v2 thread projection. A provider turn can have usage even when
// its run failed or never produced a final assistant message.
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
// Provider-reported names may contain spaces. They are display text here.
const modelName = value => typeof value === "string" ? value.trim() || null : null;
const toolKinds = new Set(["command_execution", "mcp_tool_call", "dynamic_tool", "file_change", "file_search", "web_search"]);
const maxRows = 200;

function receiptTotals(rows) {
  const full = rows.filter(row => row.complete);
  const partial = rows.filter(row => !row.complete && row.partial);
  const recovered = rows.filter(row => !row.complete && !row.partial && row.recovered);
  const counted = [...full, ...partial, ...recovered];
  const withInput = counted.filter(row => row.input != null);
  const withOutput = counted.filter(row => row.output != null);
  const cache = withInput.filter(row => row.cached != null);
  const add = (list, key) => list.length ? list.reduce((n, row) => n + row[key], 0) : null;
  const cacheInput = add(cache, "input"), cached = add(cache, "cached");
  return { calls: rows.length, full: full.length, partial: partial.length,
    ...(recovered.length && { recovered: recovered.length }),
    input: add(withInput, "input"), output: add(withOutput, "output"),
    cached, cacheCalls: cache.length, cacheInput, rate: cacheInput ? 100 * cached / cacheInput : null,
    written: withInput.length && withInput.every(row => row.written != null) ? add(withInput, "written") : null };
}

// Combine disjoint date/model buckets. Unknown cache writes on any counted
// input receipt make the combined write count unknown as well.
function combineReceiptTotals(parts) {
  const sum = key => parts.reduce((n, part) => n + (part[key] ?? 0), 0);
  const full = sum("full"), partial = sum("partial"), recovered = sum("recovered"), cacheCalls = sum("cacheCalls");
  const hasInput = parts.some(p => p.input != null), hasOutput = parts.some(p => p.output != null);
  const cacheInput = cacheCalls ? sum("cacheInput") : null, cached = cacheCalls ? sum("cached") : null;
  return { calls:sum("calls"), full, partial, ...(recovered && { recovered }),
    input:hasInput ? sum("input") : null, output:hasOutput ? sum("output") : null,
    cached, cacheCalls, cacheInput, rate:cacheInput ? 100 * cached / cacheInput : null,
    written:hasInput && parts.every(p => p.input == null || p.written != null) ? sum("written") : null };
}

// Dates belong to the viewing window, including when the paired daemon projects them.
function usageDays(timeZone) {
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone, year:"numeric", month:"2-digit", day:"2-digit" });
  return at => at == null ? "" : format.format(at);
}

function statistics(rows, events, dayOf) {
  const buckets = new Map();
  function bucket(record) {
    const day = dayOf(record.at), model = record.model, key = JSON.stringify([day, model]);
    if (!buckets.has(key)) buckets.set(key, { day, model, rows:[], events:0 });
    return buckets.get(key);
  }
  for (const row of rows) bucket(row).rows.push(row);
  for (const event of events) bucket(event).events++;
  return [...buckets.values()].map(({ day, model, rows, events }) => ({ day, model, events, ...receiptTotals(rows) }));
}

function adjacentUsageTurns(prev, next) {
  if (!prev || !next || prev.stream == null || prev.stream !== next.stream ||
      prev.turn == null || next.turn !== prev.turn + 1 || prev.mixedModels || next.mixedModels) return false;
  if (prev.at != null && next.at != null && prev.at > next.at) return false;
  if (prev.nativeStream != null && next.nativeStream != null && prev.nativeStream !== next.nativeStream) return false;
  if (prev.model != null && next.model != null) return prev.model === next.model;
  if (prev.requestedModel != null && next.requestedModel != null) return prev.requestedModel === next.requestedModel;
  const left = prev.model ?? prev.requestedModel, right = next.model ?? next.requestedModel;
  return left == null || right == null || left === right;
}

function selectDetails(rows, scoped) {
  const byStream = new Map();
  for (const row of rows) {
    if (row.stream == null || row.turn == null) continue;
    if (!byStream.has(row.stream)) byStream.set(row.stream, new Map());
    const turns = byStream.get(row.stream);
    turns.set(row.turn, turns.has(row.turn) ? null : row);
  }
  let best;
  for (const row of rows) {
    const turns = byStream.get(row.stream), prior = turns?.get(row.turn - 1);
    if (turns?.get(row.turn) === row && adjacentUsageTurns(prior, row) && prior.used != null && row.used != null) {
      row.delta = row.used - prior.used;
      if (row.delta > 0 && (!best || row.delta >= best.delta)) best = row;
    }
  }
  const inputRow = scoped && !best && (rows.findLast(r => r.input > 0) ?? rows.findLast(r => r.input != null));
  const selected = (scoped && best) || inputRow || rows.at(-1);
  const detail = rows.slice(-maxRows);
  if (selected && !detail.includes(selected)) detail.splice(0, 1, selected);
  return { selectedId:selected?.id ?? null, selectedBy:scoped && best ? "growth" : inputRow ? "input" : null, rows:detail };
}

function turnRow(turn, run, localReceipt = null) {
  const r = turn.turnTokenUsage, measured = r?.usageScope === "main_agent" && ["complete", "partial"].includes(r.usageStatus);
  const useLocal = !measured && localReceipt != null && count(localReceipt.input) != null && count(localReceipt.output) != null;
  const input = measured ? count(r.inputTokens) : useLocal ? count(localReceipt.input) : null;
  const output = measured ? count(r.outputTokens) : useLocal ? count(localReceipt.output) : null;
  const cached = measured ? count(r.cachedInputTokens) : useLocal ? count(localReceipt.cached) : null;
  const written = measured ? count(r.cacheCreationTokens) : useLocal ? count(localReceipt.written) : null;
  const reportedModels = Array.isArray(r?.models) ? [...new Set(r.models.map(modelName).filter(Boolean))] : [];
  const recoveredModels = useLocal && !reportedModels.length && !modelName(turn.model) && Array.isArray(localReceipt.models)
    ? [...new Set(localReceipt.models.map(modelName).filter(Boolean))] : [];
  const models = reportedModels.length ? reportedModels : recoveredModels;
  const complete = measured && r.usageStatus === "complete" && input != null && output != null;
  const partial = measured && !complete && (input != null || output != null);
  return { id: turn.id, runId: run?.id ?? null, run: run?.ordinal ?? null, turn: count(turn.ordinal), at: stamp(turn.completedAt ?? turn.startedAt),
    requestedModel: modelName(run?.modelSelection?.model),
    model: models.length > 1 ? null : models[0] ?? modelName(turn.model),
    ...(models.length > 1 && { mixedModels: true }),
    complete, ...(partial && { partial: true }),
    ...(useLocal && { recovered: true, recoverySource: localReceipt.source ?? "local_codex" }),
    input, output,
    cached: cached != null && cached <= input && input != null ? cached : null,
    written: written != null && input != null && written + (cached ?? 0) <= input ? written : null,
    used: count(turn.tokenUsage?.usedTokens), max: count(turn.tokenUsage?.maxTokens), tools: {} };
}

function analyzeSnapshot(snapshot, ref, totalsOnly, options = {}, wantCommands = false) {
  const p = snapshot?.projection, thread = p?.thread;
  if (!ref?.threadId || thread?.id !== ref.threadId ||
      (ref.environmentId && snapshot.environmentId && snapshot.environmentId !== ref.environmentId) || !Array.isArray(p.providerTurns) || !Array.isArray(p.runs)) return null;
  const runs = new Map(p.runs.filter(r => r.threadId === ref.threadId).map(r => [r.id, r]));
  const nodes = new Map((p.nodes ?? []).filter(n => n.threadId === ref.threadId).map(n => [n.id, n]));
  const attempts = (p.attempts ?? []).filter(a => runs.has(a.runId));
  const byAttempt = new Map(attempts.map(a => [a.id, a])), byTurn = new Map(attempts.map(a => [a.providerTurnId, a]));
  const active = thread.activeProviderThreadId;
  const provider = (p.providerThreads ?? []).find(v => v.id === active && (!v.appThreadId || v.appThreadId === ref.threadId));
  const owned = new Map(), seenAttempts = new Set(), rows = [], events = [], itemsSeen = new Set();
  const nativeStreams = new Map(), streams = new Map(), observedRuns = new Set();
  const streamOf = id => {
    if (!id) return null;
    if (!streams.has(id)) streams.set(id, streams.size);
    return streams.get(id);
  };
  let current = null, deferred = false;
  function windowReading(usage, at) {
    if (count(usage?.usedTokens) == null || current && (at == null || current.at > at)) return;
    current = { used: usage.usedTokens, max: count(usage.maxTokens) || count(provider?.contextUsage?.maxTokens), at, compacted: false };
  }
  // The provider row can change for unrelated reasons. A dated turn reading
  // or completed compaction takes precedence over this undated fallback.
  windowReading(provider?.contextUsage, null);
  for (const turn of p.providerTurns) {
    const attempt = byAttempt.get(turn.runAttemptId) ?? byTurn.get(turn.id);
    const node = nodes.get(turn.nodeId);
    const run = runs.get(attempt?.runId ?? node?.runId ?? turn.runId);
    // Provider-created child sessions record their own model turns without a T3
    // run. The local root node identifies both the provider thread and turn.
    const childTurn = !run && !attempt && turn.runAttemptId == null && turn.runId == null &&
      thread.lineage?.relationshipToParent === "subagent" && node?.kind === "root_turn" && node.runId === null &&
      node.providerTurnId === turn.id && node.providerThreadId === turn.providerThreadId;
    if (!turn.providerThreadId || owned.has(turn.id) || !(childTurn || (run && turn.providerThreadId === (attempt?.providerThreadId ?? run.providerThreadId)))) continue;
    if (run) observedRuns.add(run.id);
    if (attempt) seenAttempts.add(attempt.id);
    owned.set(turn.id, null);
    if (turn.promptDropped || turn.turnTokenUsage?.localCommand || (turn.turnTokenUsage?.usageScope && turn.turnTokenUsage.usageScope !== "main_agent")) continue;
    if (turn.providerThreadId === active) windowReading(turn.tokenUsage, stamp(turn.tokenUsage?.updatedAt));
    const row = turnRow(turn, run, options.recoveredReceipts?.get(turn.id) ?? null);
    row.stream = streamOf(turn.providerThreadId);
    const native = turn.nativeThreadRef;
    if (native?.nativeId) {
      const key = JSON.stringify([native.driver, native.nativeId]);
      if (!nativeStreams.has(key)) nativeStreams.set(key, nativeStreams.size);
      row.nativeStream = nativeStreams.get(key);
    }
    rows.push(row); owned.set(turn.id, row);
  }
  if (options.outputFor && !totalsOnly && !options.statistics) {
    const records = commandRecords(p, owned, owned.get(options.outputFor));
    if (wantCommands) return records;
    return { environmentId:ref.environmentId, threadId:ref.threadId, outputFor:options.outputFor,
      evidence:commandOutputs(records) };
  }
  for (const attempt of attempts) {
    if (!seenAttempts.has(attempt.id) && (attempt.providerTurnId || attempt.startedAt)) {
      const run = runs.get(attempt.runId);
      observedRuns.add(run.id);
      rows.push(turnRow({ id: attempt.providerTurnId ?? attempt.id, startedAt: attempt.startedAt, completedAt: attempt.completedAt }, run));
    }
  }
  const truncated = snapshot.truncated === true;
  const missingItems = !totalsOnly && !Array.isArray(p.turnItems) && !Array.isArray(p.visibleTurnItems);
  const cropped = truncated || missingItems || !!snapshot.historyCursor || (snapshot.hasMoreHistory ?? !options.history) ||
    (runs.size > 0 && [...runs.values()].every(r => r.ordinal > 1));
  const missingRuns = [...runs.values()].filter(r => r.startedAt != null && !observedRuns.has(r.id)).length;
  const totals = receiptTotals(rows);
  if (totalsOnly) return { ...totals, cropped, missingRuns };
  function itemEvidence(item) {
    if (!item?.id || itemsSeen.has(item.id) || item.threadId !== ref.threadId) return;
    itemsSeen.add(item.id);
    deferred ||= !!item.deferredWork;
    const row = owned.get(item.providerTurnId);
    if (row && item.deferredWork) row.deferred = true;
    if (row && toolKinds.has(item.type)) row.tools[item.type] = (row.tools[item.type] ?? 0) + 1;
    if (item.type !== "compaction" || item.status !== "completed") return;
    const at = stamp(item.completedAt ?? item.updatedAt), after = count(item.afterTokenCount);
    events.push({ at, stream: streamOf(item.providerThreadId), run: runs.get(item.runId)?.ordinal ?? null, model: row?.model ?? null,
      before: count(item.beforeTokenCount), after });
    if (active && active === item.providerThreadId && at != null && (!current || current.at == null || at > current.at)) {
      current = { used: after, max: current?.max ?? count(provider?.contextUsage?.maxTokens), at, compacted: true };
    }
  }
  for (const { item, visibility, sourceThreadId } of p.visibleTurnItems ?? []) {
    if (visibility === "local" && sourceThreadId === ref.threadId) itemEvidence(item);
  }
  for (const item of p.turnItems ?? []) itemEvidence(item);
  if (!current && thread.forkedFrom?.type === "run") {
    const origin = thread.forkedFrom, instance = thread.modelSelection?.instanceId ?? thread.providerInstanceId;
    const transfer = p.contextTransfers?.find(t => t.type === "fork" && t.sourceThreadId === origin.threadId && t.targetThreadId === ref.threadId &&
      t.sourcePoint?.runId === origin.runId && t.resolution?.strategy === "native_fork" && ["resolved_native", "consumed"].includes(t.status) &&
      (!t.targetProviderInstanceId || t.targetProviderInstanceId === instance) && (!t.sourceProviderInstanceId || t.sourceProviderInstanceId === instance));
    windowReading(transfer?.sourceTokenUsage, stamp(transfer?.sourceTokenUsage?.updatedAt));
    if (current) current.inherited = true;
  }
  events.sort((a, b) => a.at - b.at);
  const sequence = count(snapshot.snapshotSequence);
  const coverage = {
    missingRuns, environmentId:ref.environmentId, threadId:ref.threadId, cropped,
    ...(sequence != null && { snapshotSequence: sequence }),
    ...(truncated && { truncated: true, ...(typeof snapshot.limitReason === "string" && { limitReason: snapshot.limitReason }) })
  };
  const dayOf = usageDays(options.timeZone);
  if (options.statistics) return { ...coverage, buckets:statistics(rows, events, dayOf) };
  const scope = options.scope;
  function matches(record) {
    const day = dayOf(record.at);
    return (!scope.from || day >= scope.from) && (!scope.to || (day && day <= scope.to)) &&
      (!scope.model || (record.model ?? "?") === scope.model);
  }
  const hasRunlessTurns = rows.some(row => row.run == null);
  rows.sort((a, b) => (hasRunlessTurns ? 0 : a.run - b.run) || (a.at ?? 0) - (b.at ?? 0) || a.turn - b.turn);
  const selectedRows = scope ? rows.filter(matches) : rows, selectedEvents = scope ? events.filter(matches) : events;
  const data = { ...coverage, title:thread.title, current, deferred, totals, scopeTotals:scope ? receiptTotals(selectedRows) : totals,
    ...selectDetails(selectedRows, !!scope), eventCount:selectedEvents.length, events:selectedEvents.slice(-maxRows) };
  return options.visuals ? addTurnEvidence(p, data, owned, scope && new Set(selectedRows.map(r => r.id))) : data;
}

function snapshotReceiptTotals(snapshot, threadId) {
  return analyzeSnapshot(snapshot, { threadId }, true);
}

function projectUsage(snapshot, ref, options = {}) {
  return ref?.environmentId ? analyzeSnapshot(snapshot, ref, false, options) : null;
}

async function readUsageProjection(snapshot, ref, options, readItem, signal) {
  if (!options.outputFor || options.statistics) return projectUsage(snapshot, ref, options);
  const records = analyzeSnapshot(snapshot, ref, false, options, true);
  const evidence = await readCommandOutputs(records, readItem, signal);
  return { environmentId:ref.environmentId, threadId:ref.threadId, outputFor:options.outputFor, evidence };
}

async function readUsageHistoryStatistics(response, ref, options = {}, signal) {
  if (signal?.aborted) {
    await response?.body?.cancel?.(signal.reason).catch(() => {});
    signal.throwIfAborted();
  }
  const effective = { ...options, statistics: true, history: true };
  const snapshot = typeof response?.body?.getReader === "function"
    ? await streamUsageHistorySnapshot(response, ref, effective, signal)
    : await response.json();
  signal?.throwIfAborted();
  const recoveredReceipts = typeof options.recoverReceipts === "function"
    ? await options.recoverReceipts(snapshot, ref, signal) : null;
  signal?.throwIfAborted();
  return projectUsage(snapshot, ref, recoveredReceipts ? { ...effective, recoveredReceipts } : effective);
}

async function readThreadUsage(reader, ref, options = {}, readItem, signal) {
  signal?.throwIfAborted();
  if (!options.statistics && Array.isArray(options.toolItems)) return readToolSizes(ref, options.toolItems, readItem, signal);
  const history = options.history === true;
  const effective = { ...options, history };
  if (effective.statistics && history && typeof reader.historyResponse === "function") {
    const response = await reader.historyResponse(ref.threadId, signal);
    return readUsageHistoryStatistics(response, ref,
      typeof reader.recoverReceipts === "function" ? { ...effective, recoverReceipts: reader.recoverReceipts } : effective, signal);
  }
  const snapshot = await (history ? reader.history(ref.threadId, signal) : reader.detail(ref.threadId, signal));
  signal?.throwIfAborted();
  const recoveredReceipts = !options.outputFor && typeof reader.recoverReceipts === "function"
    ? await reader.recoverReceipts(snapshot, ref, signal) : null;
  signal?.throwIfAborted();
  const data = await readUsageProjection(snapshot, ref,
    recoveredReceipts ? { ...effective, recoveredReceipts } : effective, readItem, signal);
  if (data && options.visuals && !options.statistics && !options.outputFor) reader.rememberInputs?.(snapshot, ref, data);
  return data;
}

return { receiptTotals, combineReceiptTotals, adjacentUsageTurns, snapshotReceiptTotals, projectUsage, readUsageProjection, readUsageHistoryStatistics, readThreadUsage };
})();
modules["src/adapters/reply-usage.mjs"] = (() => {
const { timeMs } = modules["src/adapters/metrics.mjs"];

const terminal = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
const count = value => Number.isSafeInteger(value) && value >= 0;

// A bounded projection may omit an earlier turn of the very same attempt.
// Use it only to invalidate a reading, never to certify a run's totals.
function replyUsageRevision(projection) {
  const ended = (projection.runs ?? []).filter(run => terminal.has(run.status));
  const ids = new Set(ended.map(run => run.id));
  const answers = (projection.visibleTurnItems ?? []).filter(({ item, visibility }) => visibility === "local" &&
    item?.type === "assistant_message" && !item.streaming && ids.has(item.runId));
  return JSON.stringify([ended.map(run => [run.id, run.startedAt, run.completedAt]),
    answers.map(({ item }) => [item.messageId, item.phase]),
    (projection.providerTurns ?? []).filter(turn => terminal.has(turn.status)).map(turn => {
      const usage = turn.turnTokenUsage;
      return [turn.id, turn.promptDropped, usage?.localCommand, usage?.usageStatus, usage?.inputTokens, usage?.cachedInputTokens, usage?.outputTokens];
    })]);
}

function summarize(run, receipts) {
  let complete = 0, measured = false;
  const sums = { input: 0, cached: 0, output: 0 }, known = { input: false, cached: false, output: false };
  let allCached = true;
  for (const receipt of receipts.values()) {
    const input = receipt?.inputTokens, output = receipt?.outputTokens, cached = receipt?.cachedInputTokens;
    if (receipt?.usageStatus === "complete" && count(input) && count(output)) complete++;
    allCached &&= count(cached) && (!count(input) || cached <= input);
    for (const [key, value] of [["input", input], ["output", output], ["cached", count(input) && cached > input ? null : cached]]) {
      if (count(value)) { known[key] = measured = true; sums[key] += value; }
    }
  }
  if (!measured) return null;
  const full = complete === receipts.size, duration = timeMs(run.completedAt) - timeMs(run.startedAt);
  return { status: full ? "complete" : "partial", calls: receipts.size, missing: receipts.size - complete,
    input: known.input && count(sums.input) ? sums.input : null, output: known.output && count(sums.output) ? sums.output : null,
    cached: allCached && count(sums.cached) ? sums.cached : null,
    total: full && count(sums.input + sums.output) ? sums.input + sums.output : null,
    durationMs: count(duration) ? duration : null };
}

function replyUsage(snapshot, ref) {
  const projection = snapshot?.projection;
  if (!ref?.threadId || projection?.thread?.id !== ref.threadId || snapshot.hasMoreHistory ||
      (snapshot.environmentId && snapshot.environmentId !== ref.environmentId)) return [];
  const runs = new Map((projection.runs ?? []).filter(run => run.threadId === ref.threadId && terminal.has(run.status))
    .map(run => [run.id, { run, receipts: new Map() }]));
  const nodes = new Map((projection.nodes ?? []).filter(node => node.threadId === ref.threadId).map(node => [node.id, node]));
  const attempts = new Map((projection.attempts ?? []).filter(attempt => runs.has(attempt.runId)).map(attempt => [attempt.id, attempt]));
  const attemptByTurn = new Map(), seenAttempts = new Set();
  for (const attempt of attempts.values()) if (attempt.providerTurnId) attemptByTurn.set(attempt.providerTurnId, attempt);
  const turns = new Map((projection.providerTurns ?? []).map(turn => [turn.id, turn]));
  const itemRun = new Map((projection.turnItems ?? []).filter(item => item.threadId === ref.threadId && item.providerTurnId && item.runId)
    .map(item => [item.providerTurnId, item.runId]));
  for (const turn of turns.values()) {
    const attempt = attempts.get(turn.runAttemptId) ?? attemptByTurn.get(turn.id);
    const entry = runs.get(attempt?.runId ?? nodes.get(turn.nodeId)?.runId ?? itemRun.get(turn.id));
    if (!entry || !turn.providerThreadId || turn.providerThreadId !== (attempt?.providerThreadId ?? entry.run.providerThreadId)) continue;
    if (attempt) seenAttempts.add(attempt.id);
    const receipt = turn.turnTokenUsage;
    if (turn.promptDropped || receipt?.localCommand || (receipt?.usageScope && receipt.usageScope !== "main_agent")) continue;
    entry.receipts.set(turn.id, terminal.has(turn.status) && receipt?.usageScope === "main_agent" &&
      ["complete", "partial"].includes(receipt.usageStatus) ? receipt : null);
  }
  for (const attempt of attempts.values()) {
    if (attempt.providerTurnId ? !turns.has(attempt.providerTurnId) : attempt.startedAt != null && !seenAttempts.has(attempt.id)) {
      runs.get(attempt.runId).receipts.set(attempt.providerTurnId ?? attempt.id, null);
    }
  }
  // T3's terminal message is the last assistant message in timeline order for a run.
  // The native footer additionally confirms that it is visible and has finished streaming.
  const finalIds = new Map();
  for (const { visibility, sourceThreadId, item } of projection.visibleTurnItems ?? []) {
    if (visibility !== "local" || sourceThreadId !== ref.threadId || item?.threadId !== ref.threadId ||
        item.type !== "assistant_message" || item.delivery === "async" || item.streaming || !runs.has(item.runId)) continue;
    const turn = turns.get(item.providerTurnId);
    const owner = attempts.get(turn?.runAttemptId) ?? attemptByTurn.get(item.providerTurnId);
    if (item.providerThreadId && item.providerThreadId !== (owner?.providerThreadId ?? runs.get(item.runId).run.providerThreadId)) continue;
    finalIds.set(item.runId, item.phase && item.phase !== "final_answer" ? null : item.messageId);
  }
  const results = [];
  for (const [runId, messageId] of finalIds) {
    if (!messageId) continue;
    const { run, receipts } = runs.get(runId), usage = summarize(run, receipts);
    if (usage) results.push({ messageId, runId, ...usage });
  }
  return results;
}

return { replyUsageRevision, replyUsage };
})();
modules["src/adapters/order.mjs"] = (() => {
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { realRows, slots } = modules["src/adapters/selectors.js"];

const validOrderKey = value => typeof value === "string" && /^0?[a-z]*[b-z]$/.test(value);

function midpoint(lower, upper) {
  let prefix = "";
  let offset = 0;
  while (upper && (lower[offset] ?? "a") === upper[offset]) prefix += upper[offset++];
  const low = lower.charCodeAt(offset) - 97 || 0;
  const high = upper ? upper.charCodeAt(offset) - 97 : 26;
  if (high - low > 1) return prefix + String.fromCharCode(97 + Math.round((low + high) / 2));
  if (upper.length > offset + 1) return prefix + upper[offset];
  return prefix + String.fromCharCode(97 + low) + midpoint(lower.slice(offset + 1), "");
}

function orderKeyBetween(before, after) {
  const lower = before ?? "";
  const upper = after ?? "";
  if ((lower && !validOrderKey(lower)) || (upper && (!validOrderKey(upper) || lower >= upper))) return null;
  if (upper.startsWith("0")) return "0" + midpoint(lower.slice(1), upper.slice(1));
  if (lower.startsWith("0")) return "0" + midpoint(lower.slice(1), "");
  return midpoint(lower, upper);
}

function digits(value, width) {
  let key = "";
  for (let index = 0; index < width; index++) {
    key = String.fromCharCode(97 + (value % 26)) + key;
    value = Math.floor(value / 26);
  }
  return key;
}

function activeOrderKey(thread) {
  if (thread.activeOrderKey != null) return thread.activeOrderKey;
  const epoch = Math.max(timeMs(thread.createdAt) || 0, timeMs(thread.unsettledAt) || 0, 0);
  const max = 26 ** 10 - 1;
  return "0" + digits(max - Math.min(max, epoch), 10) + "n";
}

function manualSection(thread, layout) {
  if (!thread || thread.archivedAt || ["snoozed", "settled", "working"].includes(layout.shelf)) return null;
  if (thread.pinnedAt) return "pinned";
  if (layout.boring || layout.working || thread.settledAt || thread.snoozedUntil) return null;
  return "active";
}

function reorderItems(items, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to ||
      from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const ordered = items.slice();
  ordered.splice(to, 0, ...ordered.splice(from, 1));
  return ordered;
}

function orderAnchors(ordered, keys, excluded) {
  const tails = [], previous = [];
  for (const [index, id] of ordered.entries()) {
    const key = keys.get(id);
    if (index === excluded || !validOrderKey(key)) continue;
    let start = 0, end = tails.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (keys.get(ordered[tails[middle]]) < key) start = middle + 1;
      else end = middle;
    }
    previous[index] = tails[start - 1];
    tails[start] = index;
  }
  const anchors = [];
  for (let index = tails.at(-1); index !== undefined; index = previous[index]) anchors.push(index);
  return anchors.reverse();
}

function assignOrderKeys(ordered, to, keys) {
  const visible = new Set(ordered);
  const reserved = new Set([...keys].filter(([id, key]) => !visible.has(id) && key).map(([, key]) => key));

  // Preserve as many existing keys as possible. Prefer moving only the requested row when both plans preserve the same number.
  const stationary = orderAnchors(ordered, keys, to), all = orderAnchors(ordered, keys);
  const anchors = all.length > stationary.length ? all : stationary;
  anchors.push(ordered.length);
  const changes = [];
  let start = 0, lower;
  for (const anchor of anchors) {
    const upper = keys.get(ordered[anchor]);
    for (; start < anchor; start++) {
      let key = orderKeyBetween(lower, upper);
      while (reserved.has(key)) key = orderKeyBetween(key, upper);
      const id = ordered[start];
      if (keys.get(id) !== key) changes.push({ id, orderKey: key });
      lower = key;
    }
    start = anchor + 1;
    lower = upper;
  }
  return changes;
}

function planReorder(ids, from, to, keys) {
  const ordered = reorderItems(ids, from, to);
  return ordered === ids ? [] : assignOrderKeys(ordered, to, keys);
}

function planPin(pinned, id, to, keys) {
  if (pinned.includes(id) || !Number.isInteger(to) || to < 0 || to > pinned.length) return [];
  const ordered = pinned.slice();
  ordered.splice(to, 0, id);
  return assignOrderKeys(ordered, to, keys);
}

function planMove(ids, moved, direction, keys) {
  const from = ids.indexOf(moved);
  return Math.abs(direction) === 1 ? planReorder(ids, from, from + direction, keys) : [];
}

function folderVisualOrder(visible, saved) {
  const visibleSet = new Set(visible), savedSet = new Set(saved);
  return visible.filter(id => !savedSet.has(id)).concat(saved.filter(id => visibleSet.has(id)));
}

function saveFolderOrder(visible, saved, ordered) {
  const visibleSet = new Set(visible), savedSet = new Set(saved);
  const slots = visible.filter(id => !savedSet.has(id)).concat(saved);
  let index = 0;
  return slots.map(id => visibleSet.has(id) ? ordered[index++] : id);
}

function insertFolderThread(saved, id, { ids, to }) {
  if (!Array.isArray(ids) || ids.includes(id) || new Set(ids).size !== ids.length ||
      !Number.isInteger(to) || to < 0 || to > ids.length) return null;
  const order = saveFolderOrder(ids, saved.filter(peer => peer !== id), ids);
  const index = to < ids.length ? order.indexOf(ids[to]) : ids.length ? order.indexOf(ids.at(-1)) + 1 : 0;
  order.splice(index, 0, id);
  return order;
}

function appendMissing(order, ids) {
  const known = new Set(order), extra = [];
  for (const id of ids) {
    if (known.has(id)) continue;
    known.add(id);
    extra.push(id);
  }
  return extra.length ? order.concat(extra) : order;
}

function unpinOrder(saved, job) {
  return appendMissing(insertFolderThread(saved, job.key, job.placement), job.extraIds);
}

function folderUnpinOrders(read, write) {
  const pending = new Map(), placements = new WeakMap(), unsaved = new Map();
  function withLocalOrders(saved) {
    let orders = saved;
    for (const [name, { previous, next }] of unsaved) {
      const current = saved[name] ?? [];
      if (previous.length === current.length && previous.every((id, index) => id === current[index])) {
        orders = { ...orders, [name]: next };
      } else unsaved.delete(name); // A subsequent saved reorder takes precedence.
    }
    return orders;
  }
  function save(name, update) {
    const all = read(), before = withLocalOrders(all)[name] ?? [], next = update(before);
    if (!next) return false;
    if (next === before) return true;
    try {
      write({ ...all, [name]: next });
      unsaved.delete(name);
    } catch (error) {
      unsaved.set(name, { previous: all[name] ?? [], next });
      throw error;
    }
    return true;
  }
  return {
    pending, withLocalOrders,
    begin(key, name, placement, pinnedAt) {
      const job = { key, name, placement, pinnedAt, extraIds: [], confirmed: false };
      pending.set(key, job);
      // The row drag may still be waiting for "Show more" after the live shell catches up.
      if (placement) placements.set(placement, job);
      return job;
    },
    commit(job) {
      job.confirmed = true;
      if (job.placement) save(job.name, saved => unpinOrder(saved, job));
    },
    cancel(job) {
      pending.delete(job.key);
      if (job.placement) placements.delete(job.placement);
    },
    extend(key, name, placement, ids) {
      const job = placements.get(placement);
      if (!job || job.name !== name || job.key !== key || !Array.isArray(ids)) return false;
      if (job.confirmed) return save(name, saved => saved.includes(key) ? appendMissing(saved, ids) : null);
      job.extraIds = appendMissing(job.extraIds, ids);
      return true;
    }
  };
}

function folderUnpinView(sidebar, threads, saved, pending) {
  let visibleThreads = threads, orders = saved;
  for (const job of pending.values()) {
    if (job.placement && !job.confirmed) orders = { ...orders, [job.name]: unpinOrder(orders[job.name] ?? [], job) };
  }
  for (const row of pending.size ? realRows(sidebar) : []) {
    const key = row.dataset.threadItem, job = pending.get(key);
    if (!job || row.querySelector(slots.button)?.dataset.sidebarParent !== job.name) continue;
    // The host may commit its replacement before either dispatch or the shell update.
    const thread = threads.get(key);
    if (thread?.pinnedAt === job.pinnedAt) {
      if (visibleThreads === threads) visibleThreads = new Map(threads);
      visibleThreads.set(key, { ...thread, pinnedAt: null });
    }
  }
  return { threads: visibleThreads, orders };
}

return { validOrderKey, orderKeyBetween, activeOrderKey, manualSection, reorderItems, planReorder, planPin, planMove, folderVisualOrder, saveFolderOrder, insertFolderThread, folderUnpinOrders, folderUnpinView };
})();
modules["src/adapters/native-actions.mjs"] = (() => {
const { validOrderKey } = modules["src/adapters/order.mjs"];
const { sameRef } = modules["src/adapters/navigation.js"];

const reorderTypes = new Set(["thread.pin.reorder", "thread.active.reorder"]);
const actions = new Set(["thread.archive", "thread.unarchive", "thread.mark-unread", "thread.pin", "thread.unpin", "thread.fork", ...reorderTypes]);
const liveStates = new Set(["queued", "preparing", "starting", "running", "waiting"]);

function isRunning(thread) {
  return !!thread && (!!thread.activeRunId || liveStates.has(thread.status) || liveStates.has(thread.activityRunStatus));
}

function buildCommand(type, threadId, orderKey, commandId = crypto.randomUUID()) {
  if (!actions.has(type) || typeof threadId !== "string" || !threadId.trim() || typeof commandId !== "string" || !commandId.trim()) throw new Error("不支持的会话操作");
  if (type === "thread.fork") {
    const { targetThreadId, title, sideChat } = orderKey ?? {};
    if (sideChat !== undefined || typeof targetThreadId !== "string" || !targetThreadId.trim() ||
        (title !== undefined && typeof title !== "string")) throw new Error("无效的聊天分支参数");
    const name = title?.trim();
    return { type, commandId, createdBy: "user", creationSource: "web", sourceThreadId: threadId,
      targetThreadId, sourcePoint: { type: "latest_stable" }, ...(name && { title: name }) };
  }
  if ((reorderTypes.has(type) || orderKey !== undefined) && !validOrderKey(orderKey)) throw new Error("无效的 orderKey");
  if (orderKey !== undefined && !reorderTypes.has(type) && type !== "thread.pin") throw new Error("此操作不接受 orderKey");
  return { type, commandId, threadId, ...(orderKey === undefined ? {} : { orderKey }) };
}

function actionClient(connectionFor) {
  return async (ref, type, key, commandId) => {
    const connection = connectionFor(ref.environmentId);
    if (!connection?.dispatch || connection.environmentId !== ref.environmentId) throw new Error("请先在 IrisRail 中配对此环境");
    return connection.dispatch(buildCommand(type, ref.threadId, key, commandId));
  };
}

async function archiveThread(ref, options) {
  const thread = options.thread();
  if (!thread || isRunning(thread)) return "blocked";
  let confirmed = false;
  if (options.guardScheduledArchive && await options.isScheduled?.(thread)) {
    if (!await options.confirmScheduled(thread.title)) return "cancelled";
    confirmed = true;
  }
  if (!confirmed && options.confirmArchive && !await options.confirm(thread.title)) return "cancelled";
  const currentThread = options.thread();
  if (!currentThread || isRunning(currentThread)) return "blocked";
  const href = options.href();
  const revision = options.routeRevision?.();
  const wasOpen = sameRef(options.current(), ref);
  await options.dispatch(ref, "thread.archive");
  let departure;
  const onDraft = () => departure?.href && options.href() === departure.href && options.routeRevision?.() === departure.revision;
  options.undo(async () => {
    const restorePage = onDraft();
    await options.dispatch(ref, "thread.unarchive");
    if (restorePage && onDraft()) await options.back?.(ref);
  });
  if (wasOpen && options.href() === href && options.routeRevision?.() === revision) departure = await options.draft(ref, thread.projectId);
  return "archived";
}

return { isRunning, buildCommand, actionClient, archiveThread };
})();
modules["src/adapters/recovery.mjs"] = (() => {
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { splitKey } = modules["src/adapters/selectors.js"];

const RECOVERY_MAX_BATCH = 20;
const RECOVERY_MAX_PROMPT = 1000;
const RECOVERY_WAVE_GAP_MS = 120000;
const RECOVERY_WAVE_SPAN_MS = 600000;
const RECOVERY_RECENT_MS = 86400000;

const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);
const toolItemTypes = new Set(["command_execution", "mcp_tool_call", "dynamic_tool"]);

function cleanErrorText(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/gu, " ").trim();
  if (!cleaned) return null;
  const chars = [...cleaned];
  return chars.length > 120 ? chars.slice(0, 120).join("") + "…" : cleaned;
}

function providerName(instanceId, providers = []) {
  if (!instanceId) return "";
  const provider = providers.find(item => item?.instanceId === instanceId);
  const label = typeof provider?.displayName === "string" ? provider.displayName.trim() : "";
  if (label && !label.includes("@")) return label;
  return typeof instanceId === "string" && !instanceId.includes("@") ? instanceId : "";
}

function recoveryPresets(lang = "zh") {
  if (lang === "en") {
    return {
      safe: {
        id: "safe",
        label: "Safe resume",
        text: "The previous run stopped due to an error. First check existing progress and any external receipts to avoid duplicating committed or irreversible actions, then continue the remaining steps."
      },
      short: {
        id: "short",
        label: "Quick continue",
        text: "Continue"
      },
      custom: {
        id: "custom",
        label: "Custom"
      }
    };
  }
  return {
    safe: {
      id: "safe",
      label: "安全续跑",
      text: "上一轮因运行异常中断。请先核对已有进展与外部回执，避免重复执行已提交或不可逆操作，再继续完成剩余步骤。"
    },
    short: {
      id: "short",
      label: "简短继续",
      text: "继续吧"
    },
    custom: {
      id: "custom",
      label: "自定义"
    }
  };
}

function needsUserAction(thread) {
  return thread.needsUserAction === true || thread.pendingBackgroundTasks?.some(task => task.needsUserAction === true);
}

function hasPendingRequest({ thread, runtimeRequests, providerThreads }) {
  // Detail snapshots keep background work on the provider thread, unlike shell rows.
  return Boolean(thread.pendingRuntimeRequest) || needsUserAction(thread) ||
    (runtimeRequests ?? []).some(request => request?.status === "pending") ||
    (providerThreads ?? []).some(provider => (!thread.activeProviderThreadId || provider.id === thread.activeProviderThreadId) &&
      (!provider.appThreadId || provider.appThreadId === thread.id) && needsUserAction(provider));
}

function recoveryCandidates(threads, environmentId, { now = Date.now(), providers = [] } = {}) {
  const empty = { all: [], primary: [], earlier: [], wave: [], isBurst: false, waveAt: null, commonProvider: null };
  if (!environmentId || !threads) return empty;
  const map = threads instanceof Map ? threads : new Map(threads);
  const hidden = new Set();
  for (const [key, thread] of map) {
    const ref = splitKey(key);
    if (!ref || ref.environmentId !== environmentId || !thread) continue;
    const lineage = childKinds.has(thread.relationshipToParent);
    const delegated = thread.delegatedFrom;
    const owner = delegated && map.get(`${delegated.environmentId}:${delegated.threadId}`);
    if (lineage || (thread.relationshipToParent !== "fork" && owner && !owner.archivedAt && !owner.deletedAt)) {
      hidden.add(key);
    }
  }
  const all = [];
  for (const [key, thread] of map) {
    const ref = splitKey(key);
    if (!ref || ref.environmentId !== environmentId || !thread?.id || hidden.has(key)) continue;
    if (thread.delegatedFrom?.environmentId && thread.delegatedFrom.environmentId !== environmentId) continue;
    if (thread.archivedAt || thread.deletedAt || thread.settledAt || timeMs(thread.snoozedUntil) > now) continue;
    if (isRunning(thread) || thread.status !== "failed" || thread.pendingRuntimeRequest || needsUserAction(thread)) continue;
    if (typeof thread.latestRunId !== "string" || !thread.latestRunId) continue;
    const completedAt = timeMs(thread.latestRunCompletedAt);
    const updatedAt = timeMs(thread.updatedAt);
    const failedAt = Number.isFinite(completedAt) ? completedAt : Number.isFinite(updatedAt) ? updatedAt : 0;
    const visitedAt = timeMs(thread.lastVisitedAt);
    const viewed = Number.isFinite(visitedAt) && Number.isFinite(completedAt) && visitedAt >= completedAt;
    const hasActiveChild = Boolean(thread.completionHeld || thread.blockedOnThreadWait || thread.waitingChildIds?.length);
    const providerInstanceId = thread.providerInstanceId || null;
    all.push({
      key,
      token: `${key}:${thread.latestRunId}`,
      threadId: thread.id,
      expectedRunId: thread.latestRunId,
      title: thread.title?.trim() || thread.id,
      providerInstanceId,
      providerLabel: providerName(providerInstanceId, providers),
      model: thread.model || null,
      failedAt,
      viewed,
      hasActiveChild,
      inWave: false,
      defaultChecked: false
    });
  }
  if (!all.length) return empty;
  all.sort((a, b) => b.failedAt - a.failedAt || (a.threadId < b.threadId ? -1 : Number(a.threadId !== b.threadId)));
  const wave = [all[0]];
  const newestAt = all[0].failedAt;
  if (newestAt > 0) {
    for (let index = 1; index < all.length; index++) {
      const item = all[index];
      const previous = wave[wave.length - 1];
      if (item.failedAt > 0 && previous.failedAt - item.failedAt <= RECOVERY_WAVE_GAP_MS &&
          newestAt - item.failedAt <= RECOVERY_WAVE_SPAN_MS) {
        wave.push(item);
      } else {
        break;
      }
    }
  }
  const isBurst = wave.length >= 2;
  let primary, earlier;
  if (isBurst) {
    primary = wave;
    earlier = all.slice(wave.length);
    for (const item of primary) {
      item.inWave = true;
      item.defaultChecked = !item.viewed && !item.hasActiveChild;
    }
  } else {
    const recent = all.filter(item => item.failedAt > 0 && now - item.failedAt <= RECOVERY_RECENT_MS);
    const older = all.filter(item => !(item.failedAt > 0 && now - item.failedAt <= RECOVERY_RECENT_MS));
    if (recent.length) {
      primary = recent;
      earlier = older;
      for (const item of primary) item.defaultChecked = !item.viewed && !item.hasActiveChild;
    } else {
      primary = all;
      earlier = [];
    }
  }
  const distinctProviders = new Set(primary.map(item => item.providerLabel).filter(Boolean));
  const commonProvider = distinctProviders.size === 1 ? [...distinctProviders][0] : null;
  return { all, primary, earlier, wave: isBurst ? wave : [], isBurst, waveAt: isBurst ? primary[0].failedAt : null, commonProvider };
}

function inspectFailureDetail(snapshot, threadId, expectedRunId) {
  const projection = snapshot?.projection, thread = projection?.thread;
  if (!projection || !thread || (threadId && thread.id !== threadId)) return null;
  const runs = Array.isArray(projection.runs) ? projection.runs.filter(run => run && (!run.threadId || run.threadId === thread.id)) : [];
  const latestRun = runs.length ? runs.reduce((best, item) => ((item.ordinal ?? 0) >= (best.ordinal ?? 0) ? item : best), runs[0]) : null;
  const runId = expectedRunId ?? thread.latestRunId ?? latestRun?.id ?? null;
  if (!runId) return null;
  const run = runs.find(item => item.id === runId) ?? null;
  if (run ? run.status !== "failed" : thread.status !== "failed") return null;
  const seen = new Set(), items = [];
  for (const entry of [...(projection.turnItems ?? []), ...(projection.visibleTurnItems ?? [])]) {
    const item = entry?.item ?? entry;
    if (!item || typeof item !== "object") continue;
    if (item.threadId && item.threadId !== thread.id) continue;
    if (item.runId !== runId) continue;
    if (item.id && seen.has(item.id)) continue;
    if (item.id) seen.add(item.id);
    items.push(item);
  }
  let hasFileChange = false, hasCommandOrTool = false, error = null, errorOrdinal = -Infinity;
  for (const item of items) {
    if (item.type === "file_change") hasFileChange = true;
    else if (toolItemTypes.has(item.type)) hasCommandOrTool = true;
    else if (item.type === "error") {
      const ordinal = Number.isFinite(item.ordinal) ? item.ordinal : errorOrdinal + 1;
      const text = cleanErrorText(item.failure?.message ?? item.message ?? item.title);
      if (text && ordinal >= errorOrdinal) {
        error = text;
        errorOrdinal = ordinal;
      }
    }
  }
  if (!error) error = cleanErrorText(run?.failure?.message ?? run?.error ?? null);
  return { runId, error, hasFileChange, hasCommandOrTool, hasPendingRequest: hasPendingRequest(projection) };
}

return { RECOVERY_MAX_BATCH, RECOVERY_MAX_PROMPT, RECOVERY_WAVE_GAP_MS, RECOVERY_WAVE_SPAN_MS, RECOVERY_RECENT_MS, recoveryPresets, hasPendingRequest, recoveryCandidates, inspectFailureDetail };
})();
modules["src/adapters/native-menu.mjs"] = (() => {
const { slots } = modules["src/adapters/selectors.js"];
const { rowMenuEvents } = modules["src/adapters/host-menu.mjs"];

const labels = {
  en: "Archive thread", zh: "归档会话", de: "Thread archivieren", es: "Archivar hilo", fr: "Archiver le fil",
  ja: "スレッドをアーカイブ", ko: "스레드 보관", pt: "Arquivar thread", ru: "Архивировать тред", sv: "Arkivera tråd"
};

function archiveLabel(value) {
  return Object.values(labels).includes(value.trim());
}

const unreadLabels = new Set([
  "Mark unread", "标为未读", "Als ungelesen markieren", "Marcar como no leído", "Marquer comme non lu",
  "未読にする", "읽지 않음으로 표시", "Marcar como não lida", "Отметить непрочитанным", "Markera som oläst"
]);

function unreadLabel(value) {
  return unreadLabels.has(value.trim());
}

function paletteBinding(rules) {
  const bindings = (rules ?? []).filter(({ shortcut }) => shortcut?.key?.toLowerCase() === "k" &&
    !shortcut.shiftKey && !shortcut.altKey && (shortcut.modKey || shortcut.ctrlKey || shortcut.metaKey));
  return bindings.length > 0 && bindings.every(rule => rule.command === "commandPalette.toggle") ? bindings[0].shortcut : null;
}

function awaitControl(page, find, container) {
  const current = find();
  if (current) return Promise.resolve(current);
  return new Promise(resolve => {
    const observer = new page.MutationObserver(() => { const node = find(); if (node) finish(node); });
    const timer = page.setTimeout(() => finish(null), 650);
    function finish(node) { observer.disconnect(); page.clearTimeout(timer); resolve(node); }
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["role", "data-context-menu", "aria-disabled", "data-disabled", "hidden"] });
  });
}

async function nativeRowAction(page, button, matches, stillCurrent) {
  if (!button || !stillCurrent()) return false;
  const id = matches === archiveLabel ? "archive" : matches === unreadLabel ? "unread" : null;
  return runRowShortcut(page, button, id, button, matches, stillCurrent);
}

async function clickDomMenuItem(page, button, matches, stillCurrent) {
  // Electron's popup is outside the DOM. Replaying a right-click there would
  // leave the full native menu open with no way for the DOM fallback to select.
  const doc = page.document;
  if (page.location.protocol === "t3code:" || doc.documentElement.dataset.irisrailHostEnv) return false;
  const menuSelector = '[data-context-menu="true"][role="menu"]';
  const existing = new Set(doc.querySelectorAll(menuSelector));
  const rect = button.getBoundingClientRect();
  button.dispatchEvent(new page.MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 8
  }));
  const item = await awaitControl(page, () => {
    for (const menu of doc.querySelectorAll(menuSelector)) {
      if (existing.has(menu)) continue;
      const item = [...menu.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"], [data-disabled], :disabled)')]
        .find(entry => !entry.closest("[data-irisrail-menu]") && matches(entry.textContent));
      if (item) return item;
    }
  }, doc.body);
  if (!item) return false;
  // T3 enables its Web menu click handler on the first frame after mounting.
  await new Promise(resolve => page.requestAnimationFrame(resolve));
  if (!item.isConnected || !stillCurrent()) return false;
  item.click();
  return true;
}

const nativeShortcutText = {
  rename: /^(?:Rename(?: thread| conversation)?|重命名(?:会话)?)$/i,
  pin: /^(?:(?:Un)?pin(?: thread| conversation)?|(?:取消)?置顶(?:会话)?)$/i,
  "copy-thread": /^(?:Copy link|Thread link|复制链接|会话链接)$/i,
  copy: /^(?:Copy(?: other)?|复制(?:其他)?)\s*[›▶]?$/i,
  snooze: /^(?:Snooze|Wake thread|暂缓|唤醒(?:会话)?)\s*[›▶]?$/i,
  settle: /^(?:(?:Un)?settle(?: thread)?|收尾(?:会话)?|取消收尾|重新打开(?:会话)?)$/i,
  "regenerate-title": /^(?:Regenerate title|重新生成标题)$/i,
  delete: /^(?:Delete(?: thread| conversation)?|删除(?:会话)?)$/i
};

function showRelationMenu(page, choices, position, source, signal, finish) {
  const { document } = page, requestId = page.crypto.randomUUID();
  function receive(event) {
    let result;
    try { result = JSON.parse(event.detail); } catch { return; }
    if (result?.requestId !== requestId) return;
    document.removeEventListener(rowMenuEvents.result, receive);
    finish(result);
  }
  document.addEventListener(rowMenuEvents.result, receive, { signal });
  return !document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
    cancelable: true, detail: JSON.stringify({ requestId, relation: true, choices, position, source })
  }));
}

function showRowShortcuts(page, target, anchor, choices, signal, finish, source = "mouse") {
  const document = page.document, requestId = page.crypto.randomUUID();
  if (document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
    detail: JSON.stringify({ requestId, personal: true, choices, source }), cancelable: true
  }))) return false;
  const row = target.closest("li[data-thread-item]"), key = row?.dataset.threadItem;
  document.addEventListener(rowMenuEvents.result, event => {
    let result;
    try { result = JSON.parse(event.detail); } catch { return; }
    if (result?.requestId !== requestId) return;
    const current = row?.isConnected && row.contains(target) && row.dataset.threadItem === key && !target.closest("[inert]");
    if (current) event.preventDefault();
    finish(current ? result.action : null);
  }, { signal });
  target.dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2,
    clientX: Math.round(anchor.left), clientY: Math.round(anchor.bottom) }));
  return true;
}

async function nativeRowShortcut(page, target, id, anchor, stillCurrent) {
  if (!target || !Object.hasOwn(nativeShortcutText, id) || !stillCurrent()) return false;
  return runRowShortcut(page, target, id, anchor, text => nativeShortcutText[id].test(text.trim()), stillCurrent);
}

async function runRowShortcut(page, target, id, anchor, matches, stillCurrent) {
  const document = page.document, requestId = page.crypto.randomUUID(), listeners = new AbortController();
  const receipt = new Promise(resolve => {
    document.addEventListener(rowMenuEvents.result, event => {
      let result;
      try { result = JSON.parse(event.detail); } catch { return; }
      if (result?.requestId === requestId) resolve(result.available === true);
    }, { signal: listeners.signal });
  });
  try {
    const source = anchor?.matches(":focus-visible") ? "keyboard" : "mouse";
    if (!id || document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
      detail: JSON.stringify({ requestId, shortcut: id, source }), cancelable: true
    }))) return clickDomMenuItem(page, target, matches, stillCurrent);
    const box = (anchor ?? target).getBoundingClientRect();
    target.dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left), clientY: Math.round(box.bottom) }));
    let timer;
    try { return await Promise.race([receipt, new Promise(resolve => { timer = page.setTimeout(() => resolve(false), 700); })]); }
    finally { page.clearTimeout(timer); }
  } finally { listeners.abort(); }
}

async function archiveInPalette(page, binding, stillCurrent) {
  if (!binding || !stillCurrent()) return "unavailable";
  const doc = page.document;
  if (doc.querySelector(slots.palette)) return "cancelled";
  const mac = /Mac|iPhone|iPad/.test(page.navigator.platform);
  doc.body.dispatchEvent(new page.KeyboardEvent("keydown", {
    bubbles: true, cancelable: true, key: binding.key, code: "KeyK",
    metaKey: binding.metaKey || (binding.modKey && mac), ctrlKey: binding.ctrlKey || (binding.modKey && !mac)
  }));
  const panel = await awaitControl(page, () => doc.querySelector(slots.palette), doc.body);
  if (!stillCurrent()) return "cancelled";
  if (!panel) return "unavailable";
  const find = () => [...panel.querySelectorAll(slots.paletteItem)].find(item =>
    item.querySelector("svg.lucide-archive") && archiveLabel(item.textContent) &&
    !item.matches('[aria-disabled="true"], [data-disabled], :disabled'));
  let item = find();
  if (!item) {
    const input = panel.querySelector(slots.paletteInput);
    const label = labels[doc.documentElement.lang.split("-")[0]] ?? labels.en;
    if (!input || input.value) return "menu";
    Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, "value").set.call(input, `>${label}`);
    input.dispatchEvent(new page.Event("input", { bubbles: true }));
    item = await awaitControl(page, find, panel);
  }
  if (!stillCurrent() || !panel.isConnected) return "cancelled";
  if (!item) return "menu";
  item.click();
  return "chosen";
}

function extendRowMenus(page, sidebar, realRow, options, act, translate, signal) {
  const document = page.document, menuSelector = '[role="menu"]:not([hidden], [data-state="closed"])';
  let pending, extension, hostRequest;
  function clear() { extension?.group.remove(); extension = null; }
  function cancel() {
    pending?.observer.disconnect(); page.clearTimeout(pending?.timeout); pending = null;
  }
  function sync() {
    if (!extension) return;
    const { menu, group, row, buttons } = extension;
    if (!menu.isConnected || !menu.matches(menuSelector) || !row.isConnected || !group.isConnected) { clear(); return; }
    const choices = options(row).filter(([name]) => name !== "branch" && (name !== "unread" || ![...menu.querySelectorAll('[role="menuitem"]')]
      .some(item => !group.contains(item) && unreadLabel(item.textContent))));
    for (const [name, button] of buttons) {
      const option = choices.find(([id]) => id === name);
      button.hidden = !option;
      if (option) {
        const label = translate(option[1]);
        if (button.textContent !== label) button.textContent = label;
      }
    }
    group.hidden = !choices.length;
  }
  document.addEventListener(rowMenuEvents.result, event => {
    let result;
    try { result = JSON.parse(event.detail); } catch { return; }
    if (!hostRequest || hostRequest.id !== result?.requestId) return;
    const { row, key } = hostRequest;
    hostRequest = null;
    if (result.action === "branch" || result.action === "export" || (row.dataset.threadItem === key && realRow(sidebar(), row) &&
        options(row).some(([name]) => name === result.action))) {
      void act(result.action, row, key);
    }
  }, { signal });
  document.addEventListener("contextmenu", event => {
    if (!event.isTrusted) return;
    cancel(); clear(); hostRequest = null;
    if (event.target.closest?.('[data-irisrail-host="relation-links"], [data-irisrail-host="task-preview"]')) return;
    const row = event.target.closest?.("li[data-thread-item]");
    if (!row || !realRow(sidebar(), row)) return;
    const choices = options(row).map(([name, label]) => [name, translate(label)]);
    if (!choices.length) return;
    const requestId = page.crypto.randomUUID();
    if (!document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
      detail: JSON.stringify({ requestId, choices }), cancelable: true
    }))) {
      hostRequest = { id: requestId, row, key: row.dataset.threadItem };
      return;
    }
    if (choices.every(([name]) => name === "branch")) return;
    const existing = new Set(document.querySelectorAll(menuSelector));
    function attach(mutations = []) {
      const menu = [...document.querySelectorAll(menuSelector)].find(node => node.getBoundingClientRect().width &&
        (!existing.has(node) || mutations.some(record => record.target === node && record.attributeName === "data-state")));
      if (!menu || !row.isConnected) return;
      cancel();
      const choices = options(row).filter(([name]) => name !== "branch");
      if (!choices.length) return;
      const group = document.createElement("div");
      group.dataset.irisrailMenu = "";
      group.setAttribute("role", "group");
      const buttons = new Map();
      for (const [name, label] of choices) {
        const button = document.createElement("button");
        button.type = "button"; button.setAttribute("role", "menuitem");
        button.textContent = translate(label);
        button.addEventListener("click", click => {
          click.stopPropagation();
          menu.dispatchEvent(new page.KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
          if (menu.isConnected && menu.matches(menuSelector)) document.body.dispatchEvent(new page.PointerEvent("pointerdown", { bubbles: true }));
          clear();
          void act(name, row);
        });
        group.append(button); buttons.set(name, button);
      }
      menu.append(group);
      extension = { row, menu, group, buttons };
      sync();
    }
    const observer = new page.MutationObserver(attach);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "hidden", "role"] });
    pending = { observer, timeout: page.setTimeout(cancel, 700) };
    page.queueMicrotask(() => { if (pending?.observer === observer) attach(); });
  }, { capture: true, signal });
  signal.addEventListener("abort", () => { cancel(); clear(); }, { once: true });
  return sync;
}

return { archiveLabel, unreadLabel, paletteBinding, nativeRowAction, showRelationMenu, showRowShortcuts, nativeRowShortcut, archiveInPalette, extendRowMenus };
})();
modules["src/adapters/snapshots.mjs"] = (() => {
const { hostResetCards, retainQuotas, staleQuotas } = modules["src/adapters/quota-cache.mjs"];
const { modelSlug, reasoningEffort } = modules["src/adapters/selection.mjs"];
const { snapshotReceiptTotals } = modules["src/adapters/usage-analysis.mjs"];
const { replyUsageRevision } = modules["src/adapters/reply-usage.mjs"];
const { projectionMetrics, sessionOutput, timeMs } = modules["src/adapters/metrics.mjs"];
const { inspectFailureDetail } = modules["src/adapters/recovery.mjs"];
const { paletteBinding } = modules["src/adapters/native-menu.mjs"];

const databaseName = "t3code:connection-runtime";
const protocolHeader = { "x-t3-orchestration-protocol": "2" };
// T3 0.1.15 writes full thread records as v7 in the same v5 IndexedDB.
const versions = { shell: [3], thread: [5, 7], "server-config": [1] };
const threadFields = ["id", "projectId", "title", "providerInstanceId", "status", "activeRunId", "activityRunStatus", "activityRunStartedAt",
  "latestUserAuthoredMessageAt", "latestUserMessageAt", "latestRunId", "latestRunRequestedAt", "latestRunStartedAt", "latestRunCompletedAt", "latestRunStopRequested",
  "latestRunQuiet", "lastVisitedAt", "createdAt", "updatedAt", "archivedAt",
  "deletedAt", "pinnedAt", "pinOrderKey", "activeOrderKey", "settledAt", "unsettledAt", "snoozedUntil", "interactionMode", "hasActionableProposedPlan"];

function modelData(thread) {
  const effort = reasoningEffort(thread.modelSelection?.options);
  return { model: modelSlug(thread.modelSelection?.model), ...(effort && { effort }) };
}

function rowData(thread) {
  const { lineage, delegatedFrom, pendingRuntimeRequest: request } = thread;
  // Keep the newest mark for ordering and notification identity, without task descriptions.
  let action;
  for (const task of thread.pendingBackgroundTasks ?? []) {
    if (task.needsUserAction !== true) continue;
    if (!action || !action.needsUserActionAt || task.needsUserActionAt > action.needsUserActionAt) action = task;
  }
  const relationship = lineage?.sideChat ? "side_chat" : lineage?.workflowStep ? "workflow_step" :
    lineage?.relationshipToParent ?? thread.relationshipToParent;
  return {
    ...Object.fromEntries(threadFields.map(field => [field, thread[field]])),
    providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId, ...modelData(thread),
    ...(thread.providerInstanceId && thread.modelSelection?.instanceId && thread.providerInstanceId !== thread.modelSelection.instanceId &&
      { executorInstanceId: thread.providerInstanceId }),
    ...(Number.isSafeInteger(thread.itemCount) && thread.itemCount >= 0 && { itemCount: thread.itemCount }),
    ...(thread.activeProviderThreadId !== undefined && { activeProviderThreadId: thread.activeProviderThreadId }),
    creationSource: thread.creationSource,
    rootThreadId: lineage?.rootThreadId ?? thread.rootThreadId ?? null,
    parentThreadId: lineage?.parentThreadId ?? thread.parentThreadId,
    relationshipToParent: relationship,
    ...(action && { needsUserAction: true, needsUserActionAt: action.needsUserActionAt }),
    ...(thread.forkedFrom?.type === "run" && thread.forkedFrom.threadId && thread.forkedFrom.runId && {
      forkedFrom: { type: "run", threadId: thread.forkedFrom.threadId, runId: thread.forkedFrom.runId }
    }),
    ...(thread.blockedOnThreadWait === true && {
      blockedOnThreadWait: true,
      waitingChildIds: [...new Set((thread.pendingBackgroundTasks ?? []).filter(task =>
        task.kind === "subagent" && task.childThreadId && (!task.runId || task.runId === thread.activeRunId)
      ).map(task => task.childThreadId))]
    }),
    ...((thread.pendingBackgroundTasks ?? []).some(task => task.awaited === true ||
      task.kind === "subagent" || task.kind === "background_task" ||
      (thread.latestRunBackgroundWake === true && task.kind === "monitor" && !task.taskId?.startsWith("pull-request-watch:"))) &&
      { completionHeld: true }),
    delegatedFrom: delegatedFrom && { environmentId: delegatedFrom.environmentId, threadId: delegatedFrom.threadId },
    pendingRuntimeRequest: request && { kind: request.kind, blocking: request.blocking, id: request.id, createdAt: request.createdAt, userOnly: request.userOnly }
  };
}

function shellData(snapshot) {
  if (!Array.isArray(snapshot?.threads) || !Number.isSafeInteger(snapshot.snapshotSequence)) return null;
  return { sequence: snapshot.snapshotSequence, threads: snapshot.threads.filter(row => row?.id).map(rowData),
    projects: (snapshot.projects ?? []).map(({ id, workspaceRoot }) => ({ id, workspaceRoot })) };
}

function applyShellEvent(shell, event, after = shell?.sequence) {
  if (event.kind === "snapshot") {
    const next = shellData(event.snapshot);
    if (!next || event.resolvedRepositoryIdentityRoots === undefined) return next ?? shell;
    if (!shell) return shell;
    const projects = new Map(shell.projects.map(project => [project.id, project]));
    for (const project of next.projects) projects.set(project.id, project);
    return { ...shell, sequence: Math.max(shell.sequence, next.sequence), projects: [...projects.values()] };
  }
  if (!shell || !Number.isSafeInteger(event.sequence) || event.sequence <= after) return shell;
  const sequence = Math.max(shell.sequence, event.sequence);
  if (event.kind === "thread.updated" || event.kind === "thread.removed") {
    const id = event.thread?.id ?? event.threadId;
    const threads = shell.threads.filter(thread => thread.id !== id);
    if (event.kind === "thread.updated" && event.location === "active") threads.push(rowData(event.thread));
    return { ...shell, sequence, threads };
  }
  if (event.kind === "project.updated" || event.kind === "project.removed") {
    const id = event.project?.id ?? event.projectId;
    const projects = shell.projects.filter(project => project.id !== id);
    if (event.project) projects.push({ id, workspaceRoot: event.project.workspaceRoot });
    return { ...shell, sequence, projects };
  }
  return shell;
}

function scheduledRuns({ thread, runs = [], messages = [] }) {
  const starters = new Map();
  for (const message of messages) {
    if (message.threadId === thread.id && message.role === "user" && message.scheduledTaskId) starters.set(message.id, message);
  }
  if (!starters.size) return [];
  return runs.flatMap(run => {
    const starter = starters.get(run.userMessageId);
    return run.threadId === thread.id && starter && (starter.runId == null || starter.runId === run.id)
      ? [{ runId: run.id, scheduledTaskId: starter.scheduledTaskId }] : [];
  });
}

function latestSideReply({ thread, messages = [], visibleTurnItems = [] }) {
  // A fork can show its parent's timeline. Only a reply authored in this side chat counts.
  let latest, stamp = -Infinity;
  function consider(id, date, text) {
    const at = timeMs(date);
    if (id && text?.trim() && at >= stamp && Number.isFinite(at)) {
      latest = { id, updatedAt: date };
      stamp = at;
    }
  }
  for (const { item, sourceThreadId } of visibleTurnItems) {
    if (sourceThreadId !== thread.id || item?.type !== "assistant_message") continue;
    consider(item.messageId, item.updatedAt ?? item.completedAt, item.text);
  }
  for (const message of messages) {
    if (message.threadId === thread.id && message.role === "assistant") {
      consider(message.id, message.updatedAt, message.text);
    }
  }
  return latest;
}

function threadData(snapshot, threadId) {
  if (!threadId || snapshot?.projection?.thread?.id !== threadId) return null;
  const projection = snapshot.projection, thread = projection.thread;
  const side = thread.lineage?.sideChat || thread.relationshipToParent === "side_chat";
  // Bounded snapshots trim older runs as well as timeline items. Only a completed
  // run or a changed receipt should invalidate an open panel's full-history read.
  const cropped = snapshot.hasMoreHistory !== false || (projection.runs?.length > 0 && projection.runs[0].ordinal > 1);
  const historyKey = cropped && JSON.stringify([
    (projection.runs ?? []).filter(run => run.completedAt).map(run => [run.id, run.startedAt, run.completedAt]),
    (projection.providerTurns ?? []).filter(turn => turn.completedAt).map(turn =>
      [turn.id, turn.turnTokenUsage?.usageStatus, turn.turnTokenUsage?.outputTokens])
  ]);
  const latestFailure = inspectFailureDetail(snapshot, threadId);
  return {
    sequence: snapshot.snapshotSequence, providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId,
    receiptTotals: snapshotReceiptTotals(snapshot, threadId), replyUsageRevision: replyUsageRevision(projection),
    ...modelData(thread), ...projectionMetrics(projection), scheduledRuns: scheduledRuns(projection),
    ...(latestFailure && { latestFailure }),
    ...(side && { sideReply: latestSideReply(projection) }),
    ...(cropped ? { sessionHistoryKey: historyKey } : { sessionOutput: sessionOutput(projection) })
  };
}

function configData(config) {
  const labelOf = label => typeof label === "string" && !label.includes("@") ? label : undefined;
  const windows = values => (values ?? []).map(({ id, kind, label, usedPercent, resetsAt, modelIds, windowDurationMins }) =>
    ({ id, kind, label: labelOf(label), usedPercent, resetsAt, modelIds, windowDurationMins }));
  const environmentName = labelOf(config?.environmentName ?? config?.environment?.name ?? config?.machineName);
  return {
    ...(environmentName && { environmentName }),
    paletteBinding: paletteBinding(config?.keybindings),
    providers: (config?.providers ?? []).map(provider => {
      const displayName = labelOf(provider.displayName ?? provider.name);
      return {
        instanceId: provider.instanceId, ...(provider.driver && { driver: provider.driver }),
        ...(displayName && { displayName }),
        ...(provider.enabled === false && { enabled: false }),
        ...(provider.usageLimits?.needsUsageAccess === true && { needsUsageAccess: true }),
        ...(["unauthenticated", "interactionRequired"].includes(provider.auth?.status) && { authStatus: provider.auth.status }),
        ...(Array.isArray(provider.models) && { models: provider.models.flatMap(model => {
          const slug = modelSlug(model?.slug), name = labelOf(model?.name);
          const limits = Object.fromEntries(["contextWindowTokens", "maxContextTokens"].flatMap(key =>
            Number.isSafeInteger(model?.[key]) && model[key] > 0 ? [[key, model[key]]] : []));
          return slug && name ? [{ slug, name, ...limits }] : [];
        }) }),
        ...(["apiKey", "customEndpoint"].includes(provider.auth?.type) && { proxy: true }),
        usageLimits: { windows: windows(provider.usageLimits?.windows),
          ...(provider.driver === "codex" && hostResetCards(provider.usageLimits?.resetCredits)),
          ...(provider.usageLimits?.checkedAt && { checkedAt: provider.usageLimits.checkedAt }),
          ...(provider.usageLimits?.unavailable && { unavailable: { reason: "unsupported" } }) }
      };
    }),
    usageLimitSources: (config?.usageLimitSources ?? []).map(source => ({
      id: source.id, label: labelOf(source.label), checkedAt: source.checkedAt,
      quotaAccounts: (source.quotaAccounts ?? []).map(account => ({
        id: account.id, providerInstanceId: account.providerInstanceId, label: labelOf(account.label), windows: windows(account.windows)
      }))
    }))
  };
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readCache(ref, factory = globalThis.indexedDB) {
  if (!factory?.databases || !(await factory.databases()).some(db => db.name === databaseName && db.version === 5)) return {};
  const request = factory.open(databaseName);
  request.onupgradeneeded = () => request.transaction.abort();
  const database = await requestValue(request);
  try {
    if (database.version !== 5) return {};
    const stores = Object.keys(versions).filter(store => database.objectStoreNames.contains(store) && (store !== "thread" || ref.threadId));
    if (!stores.length) return {};
    const transaction = database.transaction(stores, "readonly");
    const records = await Promise.all(stores.map(async store => {
      const key = store === "thread" ? `${ref.environmentId}:${ref.threadId}` : ref.environmentId;
      const raw = await requestValue(transaction.objectStore(store).get(key));
      let record;
      try { record = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return []; }
      if (!versions[store].includes(record?.schemaVersion) || record.environmentId !== ref.environmentId) return [];
      if (store === "shell") return [["shell", shellData(record.snapshot)], ["origin", record.origin]];
      if (store === "server-config") return [["config", configData(record.config)]];
      if (record.threadId !== ref.threadId) return [];
      return [["detail", threadData(record.snapshot, ref.threadId)]];
    }));
    return Object.fromEntries(records.flat());
  } finally {
    database.close();
  }
}

function httpReader(origin, fetcher, authorize = {}) {
  async function request(path, signal) {
    const response = await fetcher(new URL(path, origin), {
      headers: { ...protocolHeader, ...authorize.headers }, credentials: authorize.credentials ?? "same-origin",
      redirect: "error", cache: "no-store", signal
    });
    if (!response.ok) throw Object.assign(new Error(`T3 HTTP ${response.status}`), { status: response.status });
    return response;
  }
  const get = async (path, signal) => (await request(path, signal)).json();
  async function historyResponse(id, signal) {
    const suffix = `/threads/${encodeURIComponent(id)}`;
    try {
      const response = await request("/api/orchestration" + suffix, signal);
      if (!/^text\/html\b/i.test(response.headers.get("content-type"))) return response;
      await response.body?.cancel();
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    const fallback = await request("/api/orchestration/v2" + suffix, signal);
    if (/^text\/html\b/i.test(fallback.headers.get("content-type"))) {
      await fallback.body?.cancel();
      throw new SyntaxError("T3 返回了 HTML 而非会话历史 JSON");
    }
    return fallback;
  }
  return {
    descriptor: signal => get("/.well-known/t3/environment", signal),
    shell: (query, signal) => get(`/api/orchestration/shell${query.size ? "?" + query : ""}`, signal),
    historyResponse,
    history: async (id, signal) => (await historyResponse(id, signal)).json(),
    detail: (id, signal) => get(`/api/orchestration/threads/${encodeURIComponent(id)}/bounded?deferWork=1`, signal)
  };
}

function applyOverview(state, frame) {
  if (frame.shell) {
    state.shell = frame.shell;
    state.shellSource = "live";
    state.shellCropped = false;
    state.shellOmitsIdleSubagents = false;
  } else if (frame.shellError && state.shell) state.shellSource = "cached";
  if (frame.config) state.config = frame.config;
  if (Object.hasOwn(frame, "quotas")) {
    state.quotas = retainQuotas(state.quotas, frame.quotas, state.config?.providers);
    state.quotaConfirmed = true;
  }
  if (Object.hasOwn(frame, "custom")) state.custom = frame.custom;
  state.viewStatus = "ready";
}

async function readLiveDetail(connection, ref, signal) {
  if (connection.view) return (await connection.view({ environmentId: ref.environmentId, threadId: ref.threadId, detailOnly: true }, signal)).detail;
  return threadData(await connection.detail(ref.threadId, signal), ref.threadId);
}

function createSnapshotTracker({ cache = readCache, cachedQuotas, connectionFor, publish }) {
  let active, controller, stopStream, shellRequest, detailRequest, shellVersion = 0;
  function stopSelection() {
    controller?.abort();
    detailRequest = null;
    stopStream?.();
    stopStream = null;
  }
  function stop() {
    stopSelection();
    shellRequest?.controller.abort();
    shellRequest = null;
  }
  async function select(ref, connectionGeneration) {
    const previous = active;
    const sameEnvironment = previous?.ref.environmentId === ref.environmentId;
    const sameConnection = sameEnvironment && previous.connectionGeneration === connectionGeneration;
    const same = sameConnection && previous.ref.threadId === ref.threadId;
    if (same && previous.ref.instanceId === ref.instanceId && previous.ref.model === ref.model) stopSelection();
    else stop();
    const state = same ? { ...previous, ref, error: null } : {
      ref, shell: null, detail: null, config: null, shellSource: null, detailSource: null,
      shellCropped: false, shellOmitsIdleSubagents: false, error: null
    };
    state.connectionGeneration = connectionGeneration;
    active = state;
    controller = new AbortController();
    const { signal } = controller;
    const emit = () => { if (!signal.aborted) publish({ ...state }); };
    const fail = (field, message = "会话数据暂时无法读取") => {
      if (signal.aborted) return;
      if (field && state[field]) state[`${field}Source`] = "cached";
      state.error = message;
      emit();
    };
    if (!same && sameEnvironment) {
      if (previous.shell) {
        state.shell = previous.shell;
        state.shellSource = "cached";
        state.shellCropped = previous.shellCropped;
        state.shellOmitsIdleSubagents = previous.shellOmitsIdleSubagents;
      }
      state.config = previous.config;
    }
    if (!same) {
      if (sameConnection && Object.hasOwn(previous, "quotas")) {
        state.quotas = previous.quotas; state.quotaConfirmed = previous.quotaConfirmed;
      }
      else {
        const quotas = sameEnvironment && Object.hasOwn(previous, "quotas") ?
          staleQuotas(previous.quotas, !connectionGeneration) : cachedQuotas?.(ref.environmentId);
        if (quotas && Object.keys(quotas).length) state.quotas = quotas;
      }
      if (sameConnection && Object.hasOwn(previous, "custom")) state.custom = previous.custom;
    }
    let cached = {};
    const preload = (async () => {
      try { cached = await cache(ref); } catch { fail(); }
      if (signal.aborted) return;
      const cachedOmitsIdleSubagents = cached.origin?.omitIdleSubagents === true;
      const cachedCropped = cachedOmitsIdleSubagents || cached.origin?.omitOlderSettled === true;
      if (state.shellSource !== "live" && cached.shell && (!state.shell ||
          (cached.shell.sequence >= state.shell.sequence && (!cachedCropped || state.shellCropped) &&
            (!cachedOmitsIdleSubagents || state.shellOmitsIdleSubagents)))) {
        state.shell = cached.shell;
        state.shellSource = "cached";
        state.shellCropped = cachedCropped;
        state.shellOmitsIdleSubagents = cachedOmitsIdleSubagents;
      }
      if (state.detailSource !== "live" && cached.detail && (!state.detail || cached.detail.sequence >= state.detail.sequence)) {
        state.detail = cached.detail;
        state.detailSource = "cached";
      }
      if (cached.config && (!state.config || state.viewStatus !== "ready")) state.config = cached.config;
      emit();
    })();
    try {
      const connection = await connectionFor(ref.environmentId, signal);
      if (signal.aborted) return;
      if (!connection || connection.environmentId !== ref.environmentId) { await preload; return; }
      if (connection.view) {
        const issuedAt = shellVersion;
        const overview = Promise.resolve().then(() => connection.view({ ...ref, includeDetail: false }, signal)).then(frame => {
          if (signal.aborted || issuedAt !== shellVersion) return;
          applyOverview(state, frame);
          emit();
        }).catch(() => {
          if (!signal.aborted && issuedAt === shellVersion) { state.viewStatus = "failed"; if (state.quotas) state.quotas = staleQuotas(state.quotas, true); fail("shell"); }
        });
        const detail = ref.threadId && requestDetail(connection, state, signal, fail);
        await Promise.all([overview, detail, preload]);
        return;
      }
      await preload;
      if (signal.aborted) return;
      async function shellTask() {
        const query = new URLSearchParams();
        const origin = cached.origin;
        const omissions = {};
        const cacheAge = Date.now() - origin?.snapshotAt;
        if (connection.subscribe && origin && origin.omitIdleSubagents !== true && state.shell && cached.shell?.sequence === state.shell.sequence &&
            origin.serverVersion === connection.version && origin.databaseMigration === connection.migration && cacheAge >= 0 && cacheAge < 12 * 3600000) {
          if (origin.omitOlderSettled === true) { query.set("omitOlderSettled", "1"); omissions.omitOlderSettled = true; }
          query.set("resumeFrom", state.shell.sequence);
        }
        async function load(query) {
          let response = await connection.shell(query, signal);
          if (signal.aborted) return;
          if (response?.resumable && (!query.has("resumeFrom") || !connection.subscribe)) {
            response = await connection.shell(new URLSearchParams(), signal);
            if (response?.resumable) throw new Error("环境未返回重新同步所需的完整快照");
          }
          if (signal.aborted) return;
          if (!response?.resumable) {
            const shell = shellData(response);
            if (!shell) throw new Error("不兼容的 shell 快照");
            state.shell = shell;
            state.shellSource = "live";
            state.shellCropped = Boolean(omissions.omitOlderSettled);
            state.shellOmitsIdleSubagents = false;
            emit();
          }
          if (connection.subscribe && state.shell) startStream();
        }
        let generation = 0;
        function startStream() {
          const current = ++generation;
          let after = state.shell.sequence;
          stopStream = connection.subscribe(after, event => {
            if (signal.aborted || generation !== current) return;
            if (event.kind === "snapshot-required") {
              generation++;
              stopStream?.();
              stopStream = null;
              state.shellSource = "cached";
              emit();
              const fresh = new URLSearchParams(Object.keys(omissions).map(name => [name, "1"]));
              void load(fresh).catch(() => fail("shell"));
              return;
            }
            if (event.kind === "synchronized") { state.shellSource = "live"; state.shellOmitsIdleSubagents = false; }
            else {
              const shell = applyShellEvent(state.shell, event, after);
              if (shell === state.shell) return;
              state.shell = shell;
              if (event.kind === "snapshot" && event.resolvedRepositoryIdentityRoots === undefined) after = shell.sequence;
              if (Number.isSafeInteger(event.sequence)) after = event.sequence;
            }
            emit();
          }, () => { if (generation === current) fail("shell"); }, signal, omissions);
        }
        await load(query);
      }
      const tasks = [shellTask().catch(() => fail("shell"))];
      if (ref.threadId) tasks.push(requestDetail(connection, state, signal, fail));
      if (connection.config) tasks.push(connection.config(signal).then(config => {
        if (!signal.aborted) { state.config = configData(config); emit(); }
      }));
      await Promise.all(tasks.map(task => task.catch(() => fail())));
      if (!signal.aborted && connection.limits) {
        const limits = await connection.limits(state.detail, state.config);
        if (!signal.aborted) { Object.assign(state, limits); emit(); }
      }
    } catch { fail(); }
  }
  function requestDetail(connection, state, signal, fail) {
    if (detailRequest) return detailRequest;
    const task = readLiveDetail(connection, state.ref, signal).then(detail => {
      if (signal.aborted) return;
      if (!detail) { fail?.("detail", "会话快照与当前路由不匹配"); return; }
      if (state.detail && detail.sequence < state.detail.sequence) return;
      state.detail = detail;
      state.detailSource = "live";
      publish({ ...state });
    }).catch(() => fail?.("detail")).finally(() => { if (detailRequest === task) detailRequest = null; });
    detailRequest = task;
    return task;
  }
  async function refreshDetail(ref, connectionGeneration, { afterPending = false } = {}) {
    if (!ref.threadId || active?.ref.environmentId !== ref.environmentId || active.ref.threadId !== ref.threadId ||
        active.connectionGeneration !== connectionGeneration) return;
    const state = active, { signal } = controller;
    if (detailRequest) {
      // A snapshot already in flight can predate a newly mounted answer.
      if (!afterPending) return detailRequest;
      await detailRequest;
      if (signal.aborted) return;
    }
    try {
      const connection = await connectionFor(ref.environmentId, signal);
      if (!signal.aborted && connection?.environmentId === ref.environmentId) return requestDetail(connection, state, signal);
    } catch { /* Retain live detail during a brief read failure. */ }
  }
  async function refreshShell(environmentId, connectionGeneration) {
    if (shellRequest) { shellRequest.dirty = true; return; }
    const task = { controller: new AbortController(), dirty: false };
    shellRequest = task;
    const { signal } = task.controller;
    try {
      do {
        task.dirty = false;
        try {
          const connection = await connectionFor(environmentId, signal);
          if (signal.aborted || !connection?.view) return;
          const { ref } = active;
          const frame = await connection.view({ ...ref, includeDetail: false }, signal);
          if (signal.aborted || active.ref.environmentId !== environmentId || active.connectionGeneration !== connectionGeneration) return;
          shellVersion++;
          applyOverview(active, frame);
          publish({ ...active });
        } catch { /* The full view reports read errors. */ }
      } while (task.dirty && !signal.aborted);
    } finally {
      if (shellRequest === task) shellRequest = null;
    }
  }
  function patchThread(threadId, patch) {
    if (!active?.shell) return;
    active.shell = { ...active.shell, threads: active.shell.threads.map(item => item.id === threadId ? { ...item, ...patch } : item) };
    publish({ ...active });
  }
  return { select, stop, refreshShell, refreshDetail, patchThread };
}

return { databaseName, protocolHeader, shellData, applyShellEvent, threadData, configData, readCache, httpReader, readLiveDetail, createSnapshotTracker };
})();
modules["src/adapters/rpc.mjs"] = (() => {
const { configData, protocolHeader } = modules["src/adapters/snapshots.mjs"];
const { paletteBinding } = modules["src/adapters/native-menu.mjs"];

function requestFailure(exit) {
  const error = new Error("T3 请求被拒绝");
  if (Array.isArray(exit?.cause) && exit.cause.some(reason => {
    const failure = reason.error;
    return reason._tag === "Fail" && failure?._tag === "OrchestrationV2DispatchCommandError" &&
      failure.commandType === "thread.fork" && failure.message === "No stable source run was found for fork source latest_stable.";
  })) error.code = "fork_no_checkpoint";
  return error;
}

function applyConfig(current, event) {
  if (event.type === "snapshot") {
    const next = configData(event.config);
    if (current && !event.config.usageLimitSources) next.usageLimitSources = current.usageLimitSources;
    return next;
  }
  if (!current) return current;
  if (event.type === "usageLimitSourcesUpdated") {
    return { ...current, usageLimitSources: configData({ usageLimitSources: event.payload.sources }).usageLimitSources };
  }
  if (event.type === "providerStatuses") return { ...current, providers: configData(event.payload).providers };
  if (event.type === "providerStatusDeltas") {
    const updates = new Map(configData(event.payload).providers.map(provider => [provider.instanceId, provider]));
    return { ...current, providers: current.providers.map(provider => updates.get(provider.instanceId) ?? provider)
      .concat([...updates.values()].filter(update => !current.providers.some(provider => provider.instanceId === update.instanceId))) };
  }
  if (event.type === "keybindingsUpdated") return { ...current, paletteBinding: paletteBinding(event.payload.keybindings) };
  return current;
}

function createRpc({ origin, fetcher = fetch, Socket = WebSocket, headers = {}, credentials = "omit", disconnected = () => {} }) {
  let socket, opening, closed = false, sequence = 0;
  const pending = new Map();
  async function open() {
    const reply = await fetcher(new URL("/api/auth/websocket-ticket", origin), { method: "POST",
      headers: { ...protocolHeader, ...headers }, credentials, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!reply.ok) throw Object.assign(new Error(`连接票据 HTTP ${reply.status}`), { status: reply.status });
    const { ticket } = await reply.json();
    if (!ticket || closed) throw new Error("独立连接不可用");
    const url = new URL("/ws", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.search = new URLSearchParams({ wsTicket: ticket, orchestrationProtocol: "2" });
    const peer = new Socket(url.href);
    peer.binaryType = "arraybuffer";
    socket = peer;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error("连接 T3 超时")); peer.close(); }, 5000);
      peer.onopen = () => { clearTimeout(timeout); resolve(peer); };
      peer.onerror = () => { clearTimeout(timeout); reject(new Error("连接 T3 失败")); };
      peer.onclose = () => {
        clearTimeout(timeout);
        const error = new Error("T3 连接已关闭");
        reject(error);
        if (socket !== peer) return;
        socket = null;
        for (const item of pending.values()) item.finish(error);
        if (!closed) disconnected(error);
      };
      peer.onmessage = message => {
        if (socket !== peer) return;
        try {
          const payload = JSON.parse(typeof message.data === "string" ? message.data : new TextDecoder().decode(message.data));
          for (const frame of Array.isArray(payload) ? payload : [payload]) {
            const request = pending.get(String(frame.requestId));
            if (!request) continue;
            if (frame._tag === "Chunk" && request.first) {
              if (frame.values.length) request.interrupt(null, frame.values[0]);
              else peer.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
              continue;
            }
            if (frame._tag === "Chunk" && request.chunk) {
              clearTimeout(request.timeout);
              for (const value of frame.values) request.chunk(value);
              peer.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
            }
            if (frame._tag === "Exit") request.finish(frame.exit?._tag === "Success" ? null : requestFailure(frame.exit), frame.exit?.value);
          }
        } catch { peer.close(); }
      };
    });
  }
  async function ready() {
    if (closed) throw new Error("连接已结束");
    if (!opening && socket?.readyState !== 1) opening = open().finally(() => { opening = null; });
    return opening ?? socket;
  }
  async function request(tag, payload, chunk, first = false, signal) {
    signal?.throwIfAborted();
    const peer = await ready();
    signal?.throwIfAborted();
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      const abort = () => item.interrupt(signal.reason);
      const item = { chunk, first, finish(error, value) {
        pending.delete(id);
        clearTimeout(item.timeout);
        signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve(value);
      }, interrupt(error, value) {
        item.finish(error, value);
        if (peer.readyState === 1) peer.send(JSON.stringify({ _tag: "Interrupt", requestId: id, interruptors: [] }));
      } };
      item.timeout = setTimeout(() => item.interrupt(new Error("等待 T3 响应超时")), 15000);
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, item);
      try { peer.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] })); }
      catch (error) { item.finish(error); }
    });
  }
  return { ready, request, first: (tag, payload, signal) => request(tag, payload, null, true, signal),
    close() { closed = true; socket?.close(); } };
}

return { applyConfig, createRpc };
})();
modules["src/adapters/connections.mjs"] = (() => {
const { httpReader, shellData } = modules["src/adapters/snapshots.mjs"];
const { applyConfig, createRpc } = modules["src/adapters/rpc.mjs"];
const { readThreadUsage } = modules["src/adapters/usage-analysis.mjs"];

function sameOriginConnection(page, fetcher = page.fetch.bind(page), changed) {
  let identity, rpc, live, stream, lastAttempt = -Infinity, closed = false;
  const transport = () => rpc ??= createRpc({ origin: page.location.origin, fetcher, Socket: page.WebSocket, credentials: "same-origin" });
  function subscribe() {
    if (!changed || closed || stream || Date.now() - lastAttempt < 10000) return;
    lastAttempt = Date.now();
    stream = transport().request("subscribeServerConfig", { usageLimitSources: true }, event => {
      const next = applyConfig(live, event);
      if (next !== live) { live = next; changed(); }
    }).catch(() => {}).finally(() => { stream = null; });
  }
  async function siteEnvironment(signal) {
    if (!["https:", "http:"].includes(page.location.protocol)) return null;
    if (identity === undefined) {
      const descriptor = await httpReader(page.location.origin, fetcher).descriptor(signal);
      if (signal.aborted) return null;
      identity = descriptor.orchestrationProtocolVersion === 2 ? descriptor.environmentId : null;
    }
    return identity;
  }
  const resolve = async (environmentId, signal) => {
    await siteEnvironment(signal);
    if (identity !== environmentId) return null;
    subscribe();
    const reader = httpReader(page.location.origin, fetcher);
    const turnItem = (threadId, itemId, signal) => transport().request("orchestration.getTurnItem", { threadId, itemId }, null, false, signal);
    return { ...reader, environmentId, turnItem,
      archivedShell: signal => transport().request("orchestration.getArchivedShellSnapshot", {}, null, false, signal).then(snapshot => {
        const parsed = shellData(snapshot);
        if (!parsed) throw new Error("invalid_archived_shell");
        return parsed;
      }),
      usage: (ref, options, signal) => ref?.environmentId === environmentId && ref?.threadId
        ? readThreadUsage(reader, ref, options, turnItem, signal) : Promise.resolve(null),
      fork: command => transport().request("orchestration.dispatchCommand", command), limits: (detail, cached) => ({ config: live ?? cached }) };
  };
  resolve.verified = environmentId => identity === environmentId && !closed;
  resolve.siteEnvironment = siteEnvironment;
  resolve.environmentId = () => identity;
  resolve.close = () => { closed = true; rpc?.close(); };
  resolve.localEnvironment = () => ["localhost", "127.0.0.1", "[::1]"].includes(page.location.hostname) ? identity : null;
  return resolve;
}

return { sameOriginConnection };
})();
modules["src/adapters/local-html-client.mjs"] = (() => {
const tabSelector = "[data-right-panel-tab-list] [data-active-tab]";
const chipSelector = ".chat-markdown-file-link";
// T3 renders a custom Markdown label as a text link without the file chip class.
const fileLinkSelector = `${chipSelector}, .chat-markdown a[href][data-markdown-copy]`;
const fileTargetSelector = `${tabSelector}, ${fileLinkSelector}`;
const localRequest = "irisrail:local-html:v1";
const localResult = "irisrail:local-html-result:v1";

function webUrl(value) {
  if (typeof value !== "string") return null;
  const url = URL.parse(value);
  return url && ["https:", "http:"].includes(url.protocol) ? url.href : null;
}

// The desktop credential stays in the isolated world. Accept one request for
// the exact file link or tab that received a physical context click, while enabled.
function bindLocalHtmlClient(page, desktop, enabled, signal) {
  if (!desktop) return;
  let clicked;
  page.document.addEventListener("contextmenu", event => {
    clicked = event.isTrusted && enabled() ? event.target.closest?.(fileTargetSelector) : null;
  }, { capture: true, signal });
  page.document.addEventListener(localRequest, event => {
    if (!clicked || clicked !== event.target || !enabled() || event.defaultPrevented) return;
    clicked = null;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    if (!request || !desktop.connection(request.environmentId) || !webUrl(request.url)) return;
    event.preventDefault();
    const { id, url, environmentId } = request;
    const reply = status => page.document.dispatchEvent(new page.CustomEvent(localResult, {
      detail: JSON.stringify({ id, status })
    }));
    void desktop.request("open-local-html", { url, environmentId }, signal).then(
      result => reply(result.handled ? "opened" : "web"), () => reply("failed"));
  }, { signal });
}

return { tabSelector, chipSelector, fileLinkSelector, fileTargetSelector, localRequest, localResult, webUrl, bindLocalHtmlClient };
})();
modules["src/adapters/turn-history.mjs"] = (() => {
const { hostComponents } = modules["src/adapters/host-components.mjs"];

const turnViewEvent = "irisrail:turn-view:v1";

const timelineSelector = ".messages-timeline-scroll";
const surfaceSelector = `${timelineSelector},[data-thread-find-bar],[data-side-chat-pane]`;
const atBottom = scroll => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;

// T3 0.1.14 keeps a committed display identity on ThreadTimeline, and the
// actual target of its history callbacks in threadDetailRef. During a switch
// the list can still be painting a remembered timeline.
function historyBinding(scroll) {
  const path = hostComponents(scroll);
  const timeline = path.find(({ memoizedProps: props }) => Array.isArray(props.timelineEntries) &&
    props.listRef?.current?.getScrollableNode?.() === scroll)?.memoizedProps;
  if (!timeline) return;
  const owner = path.find(({ memoizedProps: props }) => props.threadDetailRef && props.listRef === timeline.listRef)?.memoizedProps;
  const ref = owner?.threadDetailRef;
  if (!ref) return;
  const key = `${ref.environmentId}:${ref.threadId}`;
  if (owner.activeThreadKey !== key || (timeline.displayThreadKey ?? timeline.routeThreadKey) !== key) return;
  const chat = path.find(({ memoizedProps: props }) => props.routeKind === "server" &&
    props.environmentId === ref.environmentId && props.threadId === ref.threadId);

  // useThreadHistory is a useSyncExternalStore hook. Subscribe to its native
  // notifications: an offscreen gap need not change any mounted DOM node.
  for (let hook = chat?.memoizedState; hook; hook = hook.next) {
    const meta = hook.memoizedState;
    if (!meta || typeof meta.hasMoreHistory !== "boolean" || !("historyCursor" in meta)) continue;
    const subscribe = hook.next?.memoizedState?.deps?.[0];
    if (typeof hook.queue?.getSnapshot === "function" && typeof subscribe === "function") {
      const listProps = path.find(({ memoizedProps: p }) => typeof p.keyExtractor === "function" &&
        "maintainVisibleContentPosition" in p)?.memoizedProps;
      return { key, timeline, listProps, meta, read: hook.queue.getSnapshot, subscribe };
    }
  }
}

function bindAutoHistory(page, signal) {
  if (signal.aborted) return;
  const doc = page.document, threads = new Map();
  let observer, frame = 0, waitingForCommit = false;

  function schedule() {
    if (observer && !frame) frame = page.requestAnimationFrame(reconcile);
  }

  function settleFollow(thread, binding) {
    const follow = thread.follow;
    if (!follow || !binding || binding.key !== thread.key) return;
    const { timeline, meta, listProps } = binding;
    const list = timeline.listRef.current, state = list.getState();
    if (state.data === follow.data || (meta.gaps?.at(-1)?.cursor ?? meta.historyCursor) === follow.cursor) return;
    thread.follow = null;
    if (follow.interrupted || list.getScrollableNode() !== follow.scroll || !timeline.liveFollowEnabled || !listProps?.maintainScrollAtEnd ||
        !state.isFollowingEnd || timeline.findExpanded || timeline.citationRequest) return;
    // A smooth follow through a large prepend can paint old turns for several
    // frames. Settle the just-committed list before paint, with the same end
    // measurement that T3 uses when restoring a following viewport.
    void list.scrollToEnd({ animated: false });
    follow.scroll.scrollTo({ top: follow.scroll.scrollHeight, behavior: "instant" });
  }

  function reconcile() {
    frame = 0;
    waitingForCommit = false;
    const visible = new Set();
    for (const scroll of doc.querySelectorAll(timelineSelector)) {
      if (!scroll.clientHeight || !scroll.clientWidth || scroll.closest("[inert],[hidden]")) continue;
      const binding = historyBinding(scroll);
      if (!binding) continue;
      const { key, timeline, listProps, meta, read, subscribe } = binding;
      visible.add(key);
      let thread = threads.get(key);
      if (thread?.subscribe !== subscribe) {
        thread?.stop(); thread?.stopWaiting?.();
        let previous = read();
        const stop = subscribe(() => {
          const next = read();
          if (next.historyCursor !== previous.historyCursor || next.loading !== previous.loading ||
              next.hasMoreHistory !== previous.hasMoreHistory || next.error !== previous.error ||
              next.gaps !== previous.gaps) schedule();
          previous = next;
        });
        thread = { key, subscribe, stop, attempted: new Set() };
        threads.set(key, thread);
      }
      // Native Find owns its detached jumps and viewport while navigating.
      // LegendList itself maintains the reading anchor and live bottom follow.
      if (timeline.findExpanded) continue;
      if (timeline.syncing || meta !== read()) {
        waitingForCommit = true;
        continue;
      }
      const controls = timeline.historyControls;
      const gap = meta.gaps?.at(-1);
      const cursor = gap ? gap.cursor : meta.hasMoreHistory && meta.historyCursor;
      const list = timeline.listRef.current;
      const state = list.getState();
      const expectsEnd = timeline.liveFollowEnabled && listProps?.maintainScrollAtEnd && !timeline.citationRequest;
      const following = expectsEnd && state.isFollowingEnd;
      settleFollow(thread, binding);
      if (!meta.hasMoreHistory && !meta.gaps?.length) thread.attempted.clear();
      // An existing native load (including retry) may have scrolled its
      // header into view without a wheel event. Its next page is a prepend
      // for that reader, even if the outer follow prop still says true.
      if (meta.loading || meta.error !== null) thread.positionedOn = scroll;
      if (!controls || meta.loading || meta.error !== null) continue;
      if (!cursor) continue;
      const request = JSON.stringify([gap?.seamItemId ?? null, cursor]);
      if (thread.attempted.has(request)) continue;
      const load = gap ? controls.onLoadGap : controls.onLoadEarlier;
      if (typeof load !== "function") continue;
      // A newly reused list may have rows well before T3 has restored this
      // visit. LegendList returns a measurement only after its initial scroll
      // and data transition finish. hold:false reads it without anchoring.
      const nearBottom = atBottom(scroll);
      if (!listProps?.maintainVisibleContentPosition || !list.anchorVisibleContent({ hold: false }) ||
          (thread.positionedOn !== scroll && expectsEnd && (!following || !nearBottom))) {
        waitingForCommit = true;
        if (!thread.stopWaiting) {
          const stops = ["readyToRender", "isAtEnd", "isFollowingEnd"].map(name => state.listen(name, schedule));
          thread.stopWaiting = () => stops.forEach(stop => stop());
        }
        continue;
      }
      thread.stopWaiting?.(); thread.stopWaiting = null;
      // Remember before calling. A rejected/no-op page or repeated render
      // must leave retry to the native button. A manual success advances the
      // cursor and wakes this subscription, even for an unmounted seam.
      thread.positionedOn = scroll;
      thread.follow = following && nearBottom ? { scroll, list, cursor, read, data: state.data } : null;
      thread.attempted.add(request);
      if (gap) Promise.resolve(load(gap.seamItemId)).catch(() => {});
      else load();
    }
    for (const [key, thread] of threads) if (!visible.has(key)) {
      thread.stop(); thread.stopWaiting?.(); threads.delete(key);
    }
  }

  function surfacesChanged(records) {
    for (const thread of threads.values()) {
      const follow = thread.follow;
      if (follow && follow.scroll.isConnected && follow.list.getState().data !== follow.data) {
        settleFollow(thread, historyBinding(follow.scroll));
      }
    }
    if (waitingForCommit) return schedule();
    for (const record of records) {
      if (record.type === "attributes" || record.target.closest?.("[data-chat-header]")) return schedule();
      // Recycled list rows and streaming text cannot introduce another pane.
      if (record.target.closest?.(timelineSelector)) continue;
      for (const nodes of [record.addedNodes, record.removedNodes]) for (const node of nodes) {
        if (node.matches?.(surfaceSelector) || node.querySelector?.(surfaceSelector)) return schedule();
      }
    }
  }

  function stop() {
    observer?.disconnect(); observer = null;
    page.cancelAnimationFrame(frame); frame = 0;
    for (const thread of threads.values()) { thread.stop(); thread.stopWaiting?.(); }
    threads.clear();
  }
  function configure() {
    const value = doc.querySelector("body > #irisrail-root:not([data-paused])")?.dataset.turnView;
    if (!value?.includes("h")) return stop();
    if (!observer) {
      observer = new page.MutationObserver(surfacesChanged);
      observer.observe(doc.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ["data-side-chat-pane", "data-chat-column-maximized-away"] });
    }
    schedule();
  }
  doc.addEventListener("scroll", event => {
    if (waitingForCommit) schedule();
    for (const { follow } of threads.values()) {
      if (!follow?.interrupted || follow.scroll !== event.target) continue;
      if (!atBottom(follow.scroll)) follow.sawAway = true;
      else if (follow.sawAway && follow.list.getState().isFollowingEnd) {
        // A reader can return to live follow while the page is in flight.
        // A scroll caused by the prepend itself must not re-arm it.
        const meta = follow.read();
        if ((meta.gaps?.at(-1)?.cursor ?? meta.historyCursor) === follow.cursor) follow.interrupted = false;
      }
    }
  }, { capture: true, passive: true, signal });
  function releaseFollow(event) {
    const scroll = event.target.closest?.(timelineSelector);
    for (const { follow } of threads.values()) {
      if (!scroll || follow?.scroll !== scroll) continue;
      const away = !atBottom(scroll);
      if (event.type === "wheel" && event.deltaY > 0 && !away && follow.list.getState().isFollowingEnd) continue;
      follow.interrupted = true;
      follow.sawAway = away;
    }
  }
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    doc.addEventListener(type, releaseFollow, { capture: true, passive: true, signal });
  }
  doc.addEventListener("input", event => {
    if (event.target.closest?.("[data-thread-find-bar]")) schedule();
  }, { signal });
  page.navigation?.addEventListener("currententrychange", schedule, { signal });
  doc.addEventListener(turnViewEvent, configure, { signal });
  signal.addEventListener("abort", stop, { once: true });
  configure();
}

return { turnViewEvent, bindAutoHistory };
})();
modules["src/adapters/notifications.mjs"] = (() => {
const { navigateChecked } = modules["src/adapters/navigation.js"];
const { splitKey } = modules["src/adapters/selectors.js"];

const permissionEvent = "irisrail:notification-permission:v1";
const permissionResult = "irisrail:notification-permission-result:v1";
const deliveryEvent = "irisrail:notify:v1";

async function notificationPermission(page) {
  const Notification = page.Notification;
  if (!Notification) return "unavailable";
  return Notification.permission === "default" ? Notification.requestPermission() : Notification.permission;
}

function requestNotificationPermission(page, report, signal) {
  const doc = page.document, result = event => {
    if (["default", "granted", "denied", "unavailable"].includes(event.detail)) report(event.detail);
  };
  doc.addEventListener(permissionResult, result, { once: true, signal });
  if (doc.dispatchEvent(new page.Event(permissionEvent, { cancelable: true }))) {
    doc.removeEventListener(permissionResult, result);
    void notificationPermission(page).then(report, () => report("unavailable"));
  }
}

function showNotification(page, { key, title, body }, onError, reveal) {
  if (!splitKey(key) || page.Notification?.permission !== "granted") return;
  const item = new page.Notification(title, { body, tag: `irisrail:${key}`, silent: false });
  item.addEventListener("click", () => {
    item.close();
    page.focus();
    if (reveal) void Promise.resolve().then(reveal).catch(onError);
    void navigateChecked(key, page).catch(onError);
  });
}

function deliverNotification(page, value, onError) {
  const event = new page.CustomEvent(deliveryEvent, { detail: JSON.stringify(value), cancelable: true });
  if (page.document.dispatchEvent(event)) showNotification(page, value, onError);
}

function bindNotifications(page, signal, reveal) {
  const doc = page.document;
  doc.addEventListener(permissionEvent, event => {
    event.preventDefault();
    const reply = detail => {
      if (!signal.aborted) doc.dispatchEvent(new page.CustomEvent(permissionResult, { detail }));
    };
    void notificationPermission(page).then(reply, () => reply("unavailable"));
  }, { signal });
  doc.addEventListener(deliveryEvent, event => {
    event.preventDefault();
    const unavailable = () => doc.dispatchEvent(new page.Event("irisrail:notification-error:v1"));
    try {
      const value = JSON.parse(event.detail);
      if (typeof value?.title !== "string" || typeof value.body !== "string") return;
      showNotification(page, value, unavailable, reveal);
    } catch { unavailable(); }
  }, { signal });
}

return { notificationPermission, requestNotificationPermission, showNotification, deliverNotification, bindNotifications };
})();
modules["src/runtime/i18n.js"] = (() => {
const english = {
  "重置后激活额度窗口": "Activate quota windows after reset", "7 天": "7 days",
  "窗口到期后，会用该账号和模型池的额度，在同一条 Scratch 会话发送简短任务。两窗同时到期只发一次。会话已归档或删除时会新建。": "After a reset, a short task uses this account and model pool’s quota in the same Scratch conversation. Simultaneous resets send one message. Archiving or deleting the conversation starts a new one at the next activation.",
  "正在保存…": "Saving…",
  "等待窗口到期": "Waiting for the window to expire", "窗口已由正常使用激活": "Activated by regular use",
  "5 小时窗口尚未启动，发一次消息后开始计时": "5h window not started yet. Send a message to start the timer.",
  "7 天窗口尚未启动，发一次消息后开始计时": "7d window not started yet. Send a message to start the timer.",
  "7 天和 5 小时窗口尚未启动，发一次消息后开始计时": "7d and 5h windows not started yet. Send a message to start the timer.",
  "等待 7 天窗口到期；5 小时窗口尚未启动，需先发一次消息": "Waiting for 7d reset; 5h window not started until you send a message.",
  "等待 5 小时窗口到期；7 天窗口尚未启动，需先发一次消息": "Waiting for 5h reset; 7d window not started until you send a message.",
  "任务已发送，等待新的截止时间": "Task sent, waiting for the new reset time", "已读到新的截止时间": "New reset time confirmed",
  "发送结果待确认，本次不再重发": "Delivery unconfirmed, no repeat for this reset", "未保存，请刷新此账号后重试。": "Could not save. Refresh this account and try again.",
  "会话底色深浅": "Conversation tint", "会话亮条亮度": "Conversation bar brightness",
  "子任务底色深浅": "Subtask tint", "子任务亮条亮度": "Subtask bar brightness",
  "项目标题底色深浅": "Project tint", "项目标题颜色": "Project color",
  "恢复默认": "Reset",
  "暖灰": "Warm gray", "蓝灰": "Slate blue", "青灰": "Sage", "自选颜色": "Custom color",
  "为项目名添加底色。收起时颜色更淡。": "Tint project headers. Collapsed folders use a fainter tint.",
  "侧聊与分支也显示状态色": "Tint side chats and branches",
  "侧聊与分支有状态时，沿用子任务的底色和亮条设置。": "Use the subtask background and bar settings for side chats and branches with a status.",
  "突出显示项目标题": "Highlight project headers",
  "在项目分组视图中，用暖石灰底色和半粗体标出项目名。收起时底色更淡。": "Give project folders a warm gray background and a semibold name. Collapsed folders use a fainter tint.",
  "HTML 文件与浏览器标签": "HTML files and browser tabs", "在系统浏览器中打开": "Open in system browser",
  "右击消息中的 HTML 文件或右栏的网页、HTML 标签，可用系统默认浏览器打开。": "Right-click an HTML file in a message, or a web page or HTML tab in the right pane, to open it in your default browser.",
  "未能在外部浏览器中打开": "Could not open in the external browser",
  "会话过程": "Turn details",
  "自动加载更早的轮次": "Automatically load earlier turns",
  "打开会话后自动逐页加载早期轮次。较长的会话可能需要一些时间。": "Load earlier turns page by page when you open a chat. Long conversations may take a while.",
  "回答下方": "Below replies", "显示本轮 token 用量": "Show token usage per reply",
  "点击原生时间旁的用量，查看本轮主模型的回执。": "Select usage beside the timestamp to see this run’s main-model receipts.",
  "有新版本": "Update available", "查看 IrisRail 更新": "View IrisRail updates",
  "IrisRail 设置": "IrisRail settings", "IrisRail 设置分类": "IrisRail settings categories", "展开或折叠 IrisRail 设置": "Toggle IrisRail settings",
  "关闭设置": "Close settings", "打开设置": "Open settings", "语言": "Language",
  "完整增强": "Full", "专注极简": "Focus", "静默省电": "Power saver", "自定义": "Custom", "场景预设": "Preset",
  "额度、测速、缓存与侧栏操作": "Quota, output speed, cache and sidebar actions",
  "保留额度、会话状态与关联聊天": "Quota, conversation status and related chats",
  "收起增强功能，暂停实时采样": "Hide enhancements and pause live sampling",
  "输入框": "Composer", "选择要看的指标": "Choose which metrics to show",
  "会话栏": "Sidebar", "主输入框": "Main composer", "输入框上方": "Above the composer", "右栏输入框": "Side-pane composer",
  "会话行": "Conversation rows", "行尾与右键": "Row actions and context menu", "通知": "Notifications", "调整会话列表": "Customize the conversation list",
  "套餐配额": "Subscription quota", "查看账号与限额": "View accounts and limits",
  "本机连接": "Local connection", "连接桌面环境": "Connect the desktop environment",
  "显示底部仪表栏": "Show HUD", "在模型选择器旁查看当前会话的用量。": "Show current conversation usage next to the model picker.",
  "显示套餐配额": "Show subscription quota", "跟随当前账号与模型，显示套餐的可用额度。": "Show the limits for the current account and model.",
  "显示上下文占用": "Show context usage", "圆环表示本轮上下文已占用的比例。": "The ring shows how much of this turn’s context window is used.",
  "显示输出速度 (TPS)": "Show output speed (TPS)", "输入框显示当前速率，点开明细可看均值。": "Shows the current rate. Open usage details for averages.",
  "显示缓存命中率": "Show cache hit rate", "显示累计输入中从缓存读取的比例。": "Show the share of input tokens read from cache.",
  "在侧栏显示子任务与关联聊天": "Show subtasks and related chats in the sidebar",
  "从父会话查看委派任务的结果、聊天分支与侧聊。": "View delegated results, chat branches and side chats from the parent conversation.",
  "左侧状态亮条": "Left status stripe", "状态渐变底色": "Gradient background",
  "标出待审批、运行中和有未读结果的子任务。": "Mark subtasks awaiting approval, running or with unread results.",
  "沿子任务行显示渐变，可与亮条同时开启。": "Tint each subtask row. The stripe can be enabled alongside it.",
  "提示侧聊未读回复": "Mark unread side chat replies", "侧聊有新回复时显示圆点，读到该回复后消失。": "Show a dot for a new side chat reply until you view it.",
  "有未读回复": "Unread reply", "右栏用量": "Side panel usage", "查看设置": "View settings",
  "在输入框上方显示子任务": "Show subtasks above the composer",
  "有子任务时，最多预览两条待处理或运行中的任务，其余收起。": "Preview up to two subtasks that need attention or are running. Expand to see the rest.",
  "会话状态色条": "Conversation status colors", "用每行左侧的颜色区分运行、等待和完成。": "Distinguish running, waiting and completed conversations by color.",
  "更多会话操作 (⋯)": "More conversation actions (⋯)",
  "行尾入口": "Row actions", "图标＋⋯": "Icons + ⋯", "指向或聚焦会话时显示快捷操作。": "Show shortcuts when a conversation is hovered or focused.",
  "快捷图标": "Shortcut icons", "按选择顺序显示，空间不足的图标移入 ⋯。": "Icons follow selection order. Extra icons move into ⋯ when space is tight.",
  "⋯ 中的原生快捷项": "T3 shortcuts in ⋯", "追加 IrisRail 操作": "Append IrisRail actions",
  "保留 T3 全部菜单项，并在末尾加入适用于这条会话的 IrisRail 操作。": "Keep every T3 menu item and append applicable IrisRail actions.",
  "拖动左侧短条或按 Alt＋↑ / ↓ 可调整组内顺序。在配对桌面版，可拖到置顶区，或拖回原项目取消置顶。展开的子任务和侧聊随会话一起移动。": "Drag the left stripe or press Alt+↑ / ↓ to reorder within a group. On a paired desktop, drag a conversation into the pinned section or back to its project to unpin it. Expanded subtasks and side chats move with it.",
  "文件夹不对，请拖回「{project}」。": "Wrong folder. Drag this conversation back to “{project}”.",
  "⋯ 菜单": "⋯ menu", "快捷操作设置": "Shortcut settings", "收尾会话": "Settle conversation", "取消会话收尾": "Unsettle conversation",
  "跟随 T3 语言": "Use T3 language", "已设为快捷图标": "Already a shortcut icon",
  "点击选择操作。拖动已选项到任意格子排序，也可按 Alt＋← / →。": "Click to select actions. Drag a selected action to any cell to reorder, or use Alt + ← / →.",
  "仅可加入 ⋯ 菜单": "Available only in the ⋯ menu", "已选": "Selected",
  "删除会话": "Delete conversation",
  "重新生成标题": "Regenerate title", "复制链接": "Copy link", "复制其他": "Copy other",
  "上移一位": "Move up", "下移一位": "Move down", "等待子任务": "Waiting for subtasks",
  "重命名会话": "Rename conversation", "置顶会话": "Pin conversation", "取消置顶": "Unpin conversation",
  "暂缓": "Snooze", "唤醒会话": "Wake conversation", "自定义快捷操作…": "Customize shortcuts…",
  "查看上下文窗口": "View context window", "查看子任务": "View subtasks", "查看关联聊天": "View related chats", "查看来源会话": "View source conversation",
  "T3 继续显示运行中计时与未读徽章。": "T3 shows running timers and unread badges.",
  "子任务与关联聊天": "Subtasks and related chats", "子任务": "Subtasks", "关联聊天": "Related chats", "聊天分支": "Chat branch",
  "此会话尚未委派子任务。": "No subtasks have been delegated.", "此会话尚无侧聊或聊天分支。": "No side chats or branches yet.",
  "需要我处理": "Needs my action", "待我审查": "Needs my review", "待我答复": "Needs my reply", "未读失败": "Unread failures",
  "受阻": "Blocked", "等待别人": "Waiting on others", "进行中": "In progress", "未运行": "Not started", "新结果": "New results", "已读记录": "Read history",
  "失败 · 未读": "Failed · unread", "失败 · 已读": "Failed · read", "完成 · 已读": "Completed · read", "完成 · 未读": "Completed · unread",
  "等待中": "Waiting", "等待子代理": "Waiting for a subagent", "已完成": "Completed", "完成": "Completed", "收起": "Collapse", "耗时": "Elapsed",
  "待审批": "Needs approval", "已读": "Read", "未读": "Unread",
  "当前进展": "Progress", "失败原因": "Failure reason", "回传结果": "Result",
  "正在读取…": "Loading…", "等待本轮回传结果。": "Waiting for the result of this run.",
  "仅有状态记录，可打开原对话查看。": "Only the status is available. Open the conversation for details.",
  "执行实例未知": "Unknown provider instance", "暂时读不到本轮结果": "Could not load this run’s result", "暂时读不到分支起点": "Could not load the branch point",
  "展开父会话所在的侧栏分组即可查看详情。": "Expand the parent conversation’s sidebar group to see the details.",
  "返回清单": "Back to list", "去原对话处理": "Respond in conversation", "打开原对话": "Open conversation",
  "来源会话": "Source conversation", "分支起点": "Branch point", "定位到分支起点": "Go to branch point", "关闭": "Close",
  "T3 未能打开来源会话": "Could not open the source conversation", "已打开来源会话，该回合尚未载入时间线": "Source conversation opened. That turn is not loaded in the timeline.",
  "后台待处理与完成提醒": "Background alerts", "窗口在后台时，提醒审批、提问、需你处理的后台任务、失败和普通会话完成。定时任务成功完成时保持静默。": "Get background alerts for approvals, questions, tasks that need your action, failures and ordinary completions. Successful scheduled runs stay quiet.",
  "会话状态底色": "Tint rows by status", "用淡色背景区分运行、等待和完成的会话。": "Tint the background of running, waiting and completed conversations.",
  "显示左侧亮条": "Show left status bar", "沿会话行左侧显示状态色条。": "Show a colored status bar along the left edge of each conversation.",
  "桌面插件": "Desktop plugin", "停用 IrisRail": "Turn off IrisRail", "启用 IrisRail": "Enable IrisRail", "IrisRail 已停用": "IrisRail is off",
  "停用后可在 T3 设置 → 外观中重新启用。": "Turn it back on in T3 Settings → Appearance.",
  "启用后恢复侧栏、用量和原有设置。": "Restore sidebar features, usage details and your saved preferences.",
  "普通启动后如何启用？": "How do I enable it after a normal launch?",
  "在聚焦搜索中打开 IrisRail。如果 T3 提示重新打开，请先保存工作，也可以选「稍后」。": "Open IrisRail from Spotlight. If prompted, save your work before reopening T3, or choose Later.",
  "无法更改插件状态，请重试。": "Could not change the plugin state. Try again.",
  "静息会话时间": "Idle conversation time", "上次运行总耗时": "Last run duration", "默认相对时间": "Relative time", "隐藏": "Hide",
  "运行中计时与未读徽章始终由 T3 显示；子任务抽屉内始终显示各子任务耗时。": "T3 shows running timers and unread badges. The drawer shows subtask durations.",
  "子任务展开方式": "Subtask expansion", "运行中自动预览": "Preview when running", "始终手动展开": "Always manual",
  "有活跃子任务时预览最新一条。": "Preview the newest active subtask.",
  "百分比显示方式": "Percentage display", "剩余百分比": "Percent remaining", "已用百分比": "Percent used", "同时应用到底栏和明细。": "Applies to the HUD and usage details.",
  "账号额度": "Account quotas", "显示偏好": "Display preferences", "用于账号总览、输入框底栏和用量明细。": "Applies to account quotas, the composer and usage details.",
  "使用当前 T3 环境已有的订阅登录，可跨会话查看。": "Uses subscription accounts already signed in to this T3 environment.",
  "额度来自当前 T3 站点。": "Quota is provided by this T3 site.", "按提供方筛选": "Filter by provider", "全部": "All",
  "刷新全部": "Refresh all", "刷新本组": "Refresh group", "刷新中…": "Refreshing…", "显示重置时间": "Show reset times",
  "模型池": "Model pool", "5 小时": "5h", "5 小时剩余": "5h left", "5 小时已用": "5h used", "周额度剩余": "Weekly remaining", "周额度已用": "Weekly used",
  "账号级": "Account-wide", "订阅": "Subscription", "当前会话": "Current chat", "其他提供方": "Other providers",
  "待首次读取": "Awaiting first reading", "刷新失败": "Refresh failed", "此来源未提供这个窗口的额度": "No reading for this window",
  "补充来源": "Custom source", "按最近有效读数统计剩余额度不超过 20% 的窗口。": "Counts fresh windows with 20% or less remaining.",
  "已停用": "Disabled", "连接后即可读取账号额度": "Connect to read account quotas",
  "当前选择的是远端环境": "A remote environment is selected",
  "请在对应机器的 IrisRail 查看远端额度。切回本机环境即可查看本机账号。": "Open IrisRail on the remote machine to see its quotas. Switch to the local environment to see accounts on this machine.",
  "请在所选环境的 T3 站点查看账号额度。": "Open the selected environment’s T3 site to see its quotas.",
  "在本机连接中查看服务和配对状态。": "Open Local connection to check service and pairing status.",
  "请在 T3 提供方设置中完成登录，然后重新检查。": "Sign in under T3 provider settings, then check again.", "重新检查": "Check again",
  "旧版 HTTP 配额源": "Legacy HTTP quota source",
  "要迁移此来源，请在 T3 设置 → 智能体提供方中添加同一 HTTP 地址，确认读数后再移除旧来源。": "To migrate this source, add the same HTTP endpoint in T3 Settings → Providers. Once its readings appear, remove the legacy source.",
  "重新读取": "Read again", "移除来源": "Remove source",
  "已移除来源": "Source removed", "读取完成": "Read complete",
  "读取失败，已保留地址。": "Read failed. The address is saved.", "操作未完成，请检查地址或本机连接。": "Check the address and local connection, then try again.",
  "等待可用账号": "Waiting for accounts",
  "服务可读取，待当前环境的账号就绪后匹配。": "The source is readable. Matching starts when accounts are available.",
  "尚未匹配实例": "No matching instance", "请核对服务返回的 providerInstanceId 与 T3 实例标识。": "Check the providerInstanceId against the T3 instance ID.",
  "已匹配": "Matched", "正在匹配…": "Matching…", "启动本机服务后可重试或移除旧来源。": "Start the local service to retry or remove the legacy source.",
  "连接诊断": "Connection diagnostics", "IrisRail 本机服务": "IrisRail local service", "T3 桌面窗口": "T3 desktop window",
  "IrisRail 的本机配对": "IrisRail local pairing", "T3 网络直连范围": "T3 network listener", "待检测": "Not yet checked",
  "已接入": "Attached", "已配对": "Paired", "待配对": "Pairing needed", "仅本机地址": "Local addresses only", "包含网络地址": "Includes network addresses",
  "等待读取本机 T3 的监听信息。": "Waiting for T3 listener information.", "T3 仅在本机地址监听。": "T3 listens on local addresses only.",
  "同一网络上的设备可以尝试连接。能否连通取决于网络和防火墙，读取会话仍需相应权限。": "Devices on the network can try to connect. Reachability depends on the network and firewall. Reading chats requires permission.",
  "正在使用浏览器版": "Using the browser version", "已连接本机 T3": "Connected to local T3", "正在连接本机 T3…": "Connecting to local T3…",
  "本机 T3 环境待配对": "Local T3 needs pairing", "本机服务未启动": "Local service offline", "连接本机 T3": "Connect local T3",
  "额度由当前 T3 站点提供。读取这台 Mac 的订阅需在桌面版启用 IrisRail。": "This T3 site supplies quota readings. Enable IrisRail on the desktop to read subscriptions on this Mac.",
  "可读取本机账号额度，并向 T3 同步归档、标为未读等会话操作。": "Read local account quotas and sync actions such as archiving or marking chats unread.",
  "桌面版正在尝试连接本机环境。": "The desktop app is connecting to the local environment.",
  "本机服务已就绪，配对后即可读取这个环境的账号额度。": "The local service is ready. Pair to read this environment’s accounts.",
  "启动 IrisRail 本机服务后即可连接桌面 T3。": "Start the IrisRail local service to connect to T3 desktop.", "查看启用步骤": "Show setup steps",
  "在这台 Mac 的 IrisRail 项目目录运行以下命令。若 T3 提示重新打开，请先保存工作。": "Run this command in the IrisRail project directory on this Mac. Save your work if T3 asks to reopen.",
  "隐私与维护": "Privacy & maintenance", "外部访问授权": "External access grants", "未发现有效记录": "No active records",
  "暂时无法读取": "Reading unavailable", "可在 T3 查看客户端及其权限。": "See clients and their permissions in T3.",
  "这些客户端仍可按已授予的权限连接，例如查看对话。可在 T3 核对或撤销。": "These clients can reconnect with their granted permissions, such as reading chats. Review or revoke access in T3.",
  "仅统计 T3 记为网络地址的有效授权。完整列表可在 T3 查看。": "Counts active grants recorded with a network address. See the complete list in T3.",
  "按有效授权记录计数。同一设备可有多条记录，也可能离线。": "Counts active grants. One device can have multiple records and may be offline.",
  "在 T3 查看授权": "View grants in T3", "未能打开 T3 的授权列表": "Could not open T3 access settings",
  "拦截 T3 遥测上报": "Block T3 telemetry", "拦截已接入窗口的 T3 遥测，并为后续启动关闭遥测。模型请求仍发往所选提供方。": "Block T3 telemetry in attached windows and opt out for future launches. Model requests still reach your provider.",
  "本机维护由桌面版提供": "Local maintenance is available on desktop", "正在连接本机服务…": "Connecting to the local service…",
  "请在 macOS 桌面版查看访问授权和遥测设置。": "Open the macOS desktop app to review access and telemetry.",
  "启动本机服务后可查看访问授权并管理遥测设置。": "Start the local service to review grants and manage telemetry.", "查看本机连接": "View local connection",
  "底栏限额周期": "HUD Quota Period", "5h + 周": "5h + Weekly", "仅周限额": "Weekly Only", "自动预警": "Auto Alert",
  "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。": "Weekly Only falls back to 5h. Auto Alert shows the period with the least remaining quota.",
  "当前环境账号状态": "Current environment accounts", "按账号查看订阅状态与最近一次额度。": "See subscription status and the latest reading per account.",
  "保存": "Save", "已保存": "Saved", "立即刷新": "Refresh now",
  "后台守护": "Background daemon", "负责本机配对和订阅额度读取。": "Handles local pairing and subscription quota.",
  "T3 主窗口": "T3 main window", "显示桌面主窗口接入情况。": "Shows whether the desktop window is attached.",
  "当前环境连接": "Environment connection", "连接后可读取账号额度、归档会话和标为未读。": "Connect to read quotas, archive conversations and mark them unread.",
  "一键连接本机 T3 环境": "Connect to local T3", "已完成本机配对": "Local pairing complete",
  "已就绪": "Ready", "已连接": "Connected", "连接中": "Connecting", "需重新连接": "Reconnect required",
  "未启动": "Offline", "待连接": "Disconnected", "等待窗口": "Waiting for a window", "等待主窗口": "Waiting for the main window",
  "等待启用": "Waiting to be enabled", "未配置": "Not configured", "已配置": "Configured", "读取失败": "Read failed",
  "暂不可用": "Unavailable", "提示未显示": "Prompt unavailable", "自定义网关": "Custom gateway", "等待账号设置": "Waiting for account setup",
  "未登录": "Signed out", "需登录验证": "Sign-in verification required", "等待读取": "Waiting to read", "正在读取": "Loading",
  "请查看官方用量": "See official usage", "当前来源未提供额度": "No quota from this source", "等待数据": "Waiting for data",
  "请在 T3 设置 → 智能体提供方 → 用量访问中允许此实例读取用量。": "Allow usage access for this instance in T3 Settings → Providers → Usage access.",
  "通过代理网关接入，不计入官方订阅限额": "This gateway is separate from official subscription quota.",
  "查看 ChatGPT 用量": "View ChatGPT usage", "外部额度": "External quota", "Gemini 模型": "Gemini models", "Claude / GPT 模型": "Claude / GPT models",
  "打开用量明细": "Open usage details", "用量明细": "Usage details", "刷新配额": "Refresh quota",
  "上下文窗口": "Context window", "填入 /compact": "Insert /compact", "缓存快照": "Cached snapshot",
  "会话快照": "Conversation snapshot", "已压缩": "Compacted", "压缩参考": "Compaction guide", "自动压缩阈值": "Auto-compaction threshold",
  "系统与规则": "System and rules", "对话": "Conversation", "工具输出": "Tool output", "推理": "Reasoning",
  "缓存读取": "Cache read", "其余输入": "Other input", "输出": "Output", "压缩后上下文": "Compacted context", "当前上下文": "Current context",
  "总输入": "Total input", "未缓存输入": "Uncached input", "缓存写入": "Cache write", "按可见会话结构估算": "Estimated from visible messages",
  "会话概览": "Conversation overview", "当前模型": "Current model", "缓存命中": "Cache hit rate", "缓存命中暂无数据": "Cache hit rate unavailable",
  "在侧聊与子任务中显示用量明细": "Show usage details in side chats and subtasks", "刷新用量": "Refresh usage", "上下文用量暂无数据": "Context usage unavailable",
  "等待首次上下文用量": "Waiting for the first context usage reading",
  "在右栏显示当前侧聊或子任务的上下文、账号额度和缓存命中率。": "Show context, account quota and cache hit rate for the conversation in the side panel.",
  "查看统计口径": "How rates are calculated", "近 5 秒速率": "5-second rate", "近 3 分钟均值": "3-minute average", "会话均值": "Session average",
  "任务运行中，近 5 秒未收到新的输出样本": "Run active. No new output samples in the last 5 seconds.",
  "近 5 秒速率按主会话观测到的输出计算。近 5 秒没有新样本或任务已停止时显示 0。流式输出先估算，收到用量回执后校准。": "The 5-second rate uses observed main-chat output. It shows 0 when no samples arrive for 5 seconds or the run has stopped. Streaming output is estimated until usage is reported.",
  "近 3 分钟均值包含空闲时间，图中用虚线表示。": "The 3-minute average includes idle time. The dashed line shows this average.",
  "会话均值只计入用量和运行时间完整的已结束主轮次。部分轮次缺数据时显示已统计轮数，没有可统计的轮次时显示 —。": "The session average uses finished main-agent runs with complete usage and timing. A count shows how many runs qualified when some are missing data. A dash means none qualified.",
  "已统计轮数 / 已结束轮数": "Measured runs / finished runs",
  "3 分钟均值": "3-min avg", "现在": "Now", "每 5 秒一个点": "5-second intervals",
  "近 3 分钟暂无输出记录": "No output recorded in the last 3 minutes", "输出速率": "Output rate", "均值": "Average", "输出速度": "Output speed",
  "吞吐速率": "Throughput", "输出速度暂无数据": "Output speed unavailable", "最近 3 分钟的输出速度": "Output speed over the last 3 minutes",
  "最近 5 秒的输出速度": "Output speed over the last 5 seconds", "最近 3 分钟 · 每 5 秒一个点": "Last 3 minutes · 5-second intervals",
  "正在汇总…": "Syncing…", "模型额度池": "Model quota pool", "可用点数": "Available credits",
  "额度重置卡": "Rate limit reset cards", "重置卡到期时间": "Reset card expiry dates", "到期时间": "Expiry dates", "永不过期": "No expiry", "到期": "Expires",
  "充裕": "Healthy", "适中": "Moderate", "偏紧": "Low", "告急": "Critical", "等待重置": "Awaiting reset",
  "5h 窗口": "5h window", "周额度": "Weekly quota", "周": "Week", "剩余": "Remaining", "已用": "Used", "缓存": "Cache",
  "上次读数": "Last reading", "刚刚更新": "Just updated", "刚刚": "just now", "重试": "Retry", "过期配额": "Expired quota",
  "额度待确认": "Quota not yet verified", "正在重连本机 T3": "Reconnecting to local T3", "此 T3 环境需要配对": "Pairing required for this environment",
  "查看连接": "View connection", "本次额度读取失败": "Quota refresh failed", "正在同步最新额度": "Refreshing quota",
  "会话操作": "Conversation actions", "更多会话操作": "More conversation actions", "归档会话": "Archive conversation",
  "创建聊天分支": "Create chat branch", "请先连接此会话所在的 T3 环境": "Connect to this conversation’s T3 environment first.",
  "聊天分支已创建，可从侧栏打开": "Chat branch created. Open it from the sidebar.",
  "此会话还没有可分支的检查点，请等一轮完成后再试": "This conversation has no checkpoint yet. Try again after a turn completes.",
  "标为未读": "Mark unread", "拖动调整顺序": "Drag to reorder", "当前已是未读状态": "Already unread",
  "当前会话暂无可标未读的完成回合": "No completed turn to mark unread", "会话运行中，完成后可标为未读": "Mark unread after the current run completes",
  "运行中": "Running", "等待审批": "Approval needed", "等待输入": "Input needed", "需刷新鉴权": "Authentication required",
  "完成未读": "Completed and unread", "失败": "Failed", "空闲": "Idle",
  "未命名子任务": "Untitled subtask", "收起较早项": "Hide older items", "侧聊": "Side", "侧边聊天": "Side chat",
  "在主视图中打开": "Open in main view", "添加到对话": "Add to chat", "发送首条侧聊消息后可用": "Available after the first side chat message",
  "此侧聊暂时无法添加到对话": "This side chat cannot be added right now",
  "删除侧聊": "Delete side chat", "这会永久清除它的对话记录。": "This permanently clears its conversation history.",
  "此侧聊的原生删除按钮暂不可用": "The native delete button for this side chat is unavailable.",
  "T3 未能打开子任务": "T3 could not open the subtask", "T3 未能打开提醒中的会话": "T3 could not open the conversation from the notification",
  "已导出当前可见消息": "Exported the visible messages", "无法读取此会话的消息": "Could not read messages for this conversation",
  "关闭提示": "Dismiss", "撤销": "Undo", "撤销归档": "Undo archive", "已归档会话": "Conversation archived", "已恢复会话": "Conversation restored",
  "正在重连本机 T3，请稍候再试": "Reconnecting to local T3. Try again shortly.", "请先在 IrisRail 设置中连接本机 T3": "Connect to local T3 in IrisRail settings.",
  "正在恢复本机连接，恢复后会继续操作": "Reconnecting to local T3. Your action will continue when connected.",
  "已切换环境，已取消此次操作": "Environment changed. Action canceled.",
  "请在 T3 命令面板中选择归档会话": "Choose Archive thread in the T3 command palette.",
  "此窗口暂时无法发送系统通知": "System notifications are unavailable in this window.",
  "系统通知暂时无法投递": "Unable to deliver the system notification.",
  "系统提醒暂时无法投递或打开会话": "Unable to deliver the notification or open the conversation.",
  "系统通知权限已关闭，可在系统或浏览器设置中开启": "Enable notification permission in system or browser settings.",
  "未找到当前会话输入框": "Could not find the conversation input.", "输入框已有草稿，请先清空或发送": "Clear or send the existing draft first.",
  "输入框暂时无法填入 /compact": "Could not insert /compact.", "会话数据暂时无法读取": "Conversation data is temporarily unavailable.",
  "窗口授权已过期，正在等待守护续期": "Window authorization expired. Waiting for the daemon to renew it.",
  "守护请求未完成，请检查本机连接或配额源": "The daemon request failed. Check the local connection or quota source.",
  "请先启用 IrisRail 本机守护": "Enable the IrisRail local daemon first.", "请先在 IrisRail 中配对此环境": "Pair this environment in IrisRail first.",
  "隐私与宿主": "Privacy & Host", "本机隐私与会话维护": "Local privacy and conversation maintenance",
  "拦截 T3 遥测": "Block T3 telemetry", "拦截当前桌面窗口的遥测请求，并为后续启动设置退出遥测环境变量。": "Block telemetry requests from current desktop windows and opt out on future launches.",
  "连接与配对": "Connections and pairing", "监听范围": "Listening interfaces", "仅本机回环": "Local loopback only", "含网络接口": "Includes a network interface",
  "其他设备能否直连，还取决于网络和防火墙。": "Direct access from another device depends on the network and firewall.",
  "外部中继": "External relay", "已开启": "On", "已关闭": "Off", "T3 可通过中继连接关联环境，也可直接连接。": "T3 can connect linked environments through a relay or directly.",
  "外部配对授权": "External pairing grants", "统计来自非本机回环地址、仍在有效期内的授权。设备在线状态未知。": "Counts valid grants from non-loopback addresses. Device online status is unknown.",
  "需要连接 IrisRail 本机守护": "Connect the IrisRail local daemon to use host controls.",
  "宿主设置刚刚发生变化，请重试": "Host settings changed. Try again.",
  "宿主状态暂不可用": "Host status is temporarily unavailable.",
  "重新读取本机设置": "Reload local settings",
  "导出 Markdown": "Export Markdown", "正在读取会话…": "Reading conversation…", "选择保存位置…": "Choose save location…",
  "下载 Markdown": "Download Markdown", "仅导出当前可见消息": "Only currently visible messages will be exported",
  "此会话没有可导出的消息": "This conversation has no messages to export", "Markdown 已保存": "Markdown saved",
  "已请求下载 Markdown": "Markdown download requested", "此窗口无法打开保存选择器，可通过下载保存。": "The save picker is unavailable in this window. Use Download to save.",
  "保存失败，请重试或选择其他位置。": "Could not save. Try again or choose another location.",
  "归档定时任务前提醒": "Confirm archiving scheduled threads",
  "归档绑定了定时任务的会话前弹窗确认，提醒归档会阻断定时投递，建议改用暂缓。": "Ask before archiving a thread tied to a scheduled task, warning that archiving blocks scheduled runs and suggesting Snooze instead.",
  "多环境": "Multi-environment",
  "多环境侧栏标签与远端额度": "Multi-environment sidebar badges and remote quota",
  "为跨环境子任务与关联聊天显示所属环境标签，并在切换到远端环境时回退显示该环境的官方限额。": "Show environment badges on cross-environment subtasks and related chats, and fall back to remote provider limits when viewing remote threads.",
  "失败恢复": "Failure recovery",
  "侧栏失败聚合与批量恢复": "Sidebar failure banner and batch recovery",
  "侧栏显示已配对的本机环境且有至少 2 个可恢复的顶层失败会话时，在顶部显示入口，可检查详情后批量恢复。": "Show a banner to inspect and recover failed threads when the paired local environment is visible and at least two top-level threads qualify.",
  "本机": "Local"
};

const patterns = [
  [/^(\d+\/\d+) 轮$/, "$1 runs"],
  [/(\d+) 个账号实例/g, (_, n) => `${n} account instance${n === "1" ? "" : "s"}`],
  [/(\d+) 个低余量窗口/g, (_, n) => `${n} low window${n === "1" ? "" : "s"}`],
  [/待审批 (\d+)/g, "$1 to approve"], [/运行中 (\d+)/g, "$1 running"], [/失败 (\d+)/g, "$1 failed"],
  [/共 (\d+) 条消息/g, (_, count) => `${count} message${count === "1" ? "" : "s"}`],
  [/其余 (\d+) 项/g, "$1 more"], [/(\d+) 项未读失败/g, "$1 unread failures"],
  [/(\d+) 待答复/g, "$1 awaiting reply"], [/(\d+) 待审查/g, "$1 awaiting review"],
  [/(\d+) 条有效授权/g, (_, count) => `${count} valid grant${count === "1" ? "" : "s"}`],
  [/关联子任务（(\d+)）/g, "Related subtasks ($1)"],
  [/(\d+) 项等我/g, "$1 need my action"], [/T3 会话菜单中暂时没有「(.+?)」/g, "Unavailable in the T3 conversation menu: $1"],
  [/其中 (\d+) 个已产生用量/g, "$1 with usage data"],
  [/(展开|收起) (\d+) 个关联子任务/g, (_, action, count) => (action === "展开" ? "Show " : "Hide ") + count + " related subtasks"],
  [/，有运行中或待处理任务/g, ", active or pending"], [/，当前有选中项/g, ", contains the selected subtask"],
  [/展开更早 (\d+) 条/g, "Show $1 older"], [/3 分钟均值 /g, "3-minute average "],
  [/(\d+)–(\d+) 秒前/g, "$1–$2 s ago"], [/^(\d+) 分钟前$/, "$1 min ago"],
  [/\b(Pro|Plus|Team|Business|Enterprise|Free) 套餐/g, "$1 plan"],
  [/有 (\d+) 张未提供到期时间/g, (_, n) => `Expiry unavailable for ${n} card${n === "1" ? "" : "s"}`],
  [/(\d+) 张/g, (_, n) => `${n} card${n === "1" ? "" : "s"}`], [/(\d+) 分钟前更新/g, (_, n) => `Updated ${n} minute${n === "1" ? "" : "s"} ago`], [/(\d+)分前/g, "$1m ago"],
  [/占总窗口 (<?[\d.]+%)/g, "$1 of the context window"],
  [/本周期时间已过 (\d+%)/g, "$1 of period elapsed"], [/本周期时间剩余 (\d+%)/g, "$1 of period remaining"],
  [/(\d+)月(\d+)日 /g, "$1/$2 "], [/重置于 /g, "Resets "],
  [/观察至 /g, "Observing until "], [/等待读数更新/g, "Waiting for the next reading"],
  [/本周期额度已用尽/g, "Period quota exhausted"],
  [/按此速度，预计 (.+?) 用完/g, "Runs out around $1 at this pace"],
  [/预计本周期用不完，重置时约余 (\d+%)/g, "Expected to last until reset with about $1 left"],
  [/已过 (\d+%)/g, "$1 elapsed"], [/节奏充裕/g, "On pace"],
  [/预计提前耗尽/g, "Expected to run out early"], [/距重置 /g, "Until reset "], [/额度已耗尽/g, "Quota exhausted"],
  [/立即刷新 /g, "Refresh "], [/上下文已用 /g, "Context used "],
  [/归档会话“(.+?)”？\n此会话绑定了定时任务。归档会阻断定时投递，建议改用「暂缓」保持静默。/g,
    'Archive thread "$1"?\nThis thread is tied to a scheduled task. Archiving blocks scheduled runs—use Snooze to silence it instead.'],
  [/归档会话“(.+?)”？/g, 'Archive thread "$1"?']
];

function locale(document, choice) {
  if (choice === "zh" || choice === "en") return choice;
  let language = document.documentElement.lang;
  if (!language) {
    try {
      const preference = JSON.parse(document.defaultView.localStorage.getItem("t3code:client-settings:v1"))?.language;
      if (typeof preference === "string" && preference !== "auto") language = preference;
    } catch (error) { if (!(error instanceof SyntaxError) && error.name !== "SecurityError") throw error; }
  }
  language ||= document.defaultView.navigator.language;
  return /^zh(?:-|$)/i.test(language) ? "zh" : "en";
}

const states = new WeakMap();
const phrases = Object.keys(english).sort((a, b) => b.length - a.length);
const words = new RegExp(phrases.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
function englishText(value) {
  if (!/[\u3400-\u9fff]/.test(value)) return value;
  for (const [pattern, replacement] of patterns) value = value.replace(pattern, replacement);
  return value.replace(words, part => english[part]).replaceAll("，", ", ");
}
function t(document, value) {
  return states.get(document)?.language === "en" ? englishText(value) : value;
}

function localized(node, key, value, language, state) {
  if (!value) return value;
  const controls = state.originals.get(node) ?? new Map();
  const previous = controls.get(key);
  const original = previous?.rendered === value ? previous.original : value;
  const rendered = language === "en" ? englishText(original) : original;
  if (original !== rendered || previous) {
    controls.set(key, { original, rendered });
    state.originals.set(node, controls);
  }
  return rendered;
}
const attributes = ["title", "aria-label", "aria-valuetext", "data-ir-tip"];
function translate(node, state) {
  if (node.nodeType === 3) {
    if (node.parentElement?.closest('[translate="no"]')) return;
    const value = localized(node, "text", node.data, state.language, state);
    if (node.data !== value) node.data = value;
    return;
  }
  if (node.nodeType === 1) {
    if (node.closest('[translate="no"]')) return;
    for (const key of attributes) {
      const old = node.getAttribute(key), value = localized(node, key, old, state.language, state);
      if (old !== value) node.setAttribute(key, value);
    }
  }
  for (const child of node.childNodes) translate(child, state);
}

function localizeShadow(document, choice) {
  let state = states.get(document);
  if (!state) {
    state = { originals: new WeakMap(), language: "zh" };
    state.observer = new document.defaultView.MutationObserver(records => {
      if (state.language !== "en") return;
      for (const { type, target, addedNodes, attributeName } of records) {
        if (type === "childList") for (const node of addedNodes) translate(node, state);
        else if (type === "characterData") translate(target, state);
        else {
          const old = target.getAttribute(attributeName);
          const value = localized(target, attributeName, old, state.language, state);
          if (value !== old && !target.closest('[translate="no"]')) target.setAttribute(attributeName, value);
        }
      }
    });
    states.set(document, state);
  }
  const language = locale(document, choice);
  if (state.language === language) return;
  state.language = language;
  for (const host of document.querySelectorAll("[data-irisrail-host]")) if (host.shadowRoot) translate(host.shadowRoot, state);
}

function translateSurface(document, shadow) {
  const state = states.get(document);
  if (state) translate(shadow, state);
}

function observeTranslations(document, shadow) {
  states.get(document)?.observer.observe(shadow, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: attributes });
}

function stopTranslations(document) {
  states.get(document)?.observer.disconnect();
  states.delete(document);
}

return { locale, t, localizeShadow, translateSurface, observeTranslations, stopTranslations };
})();
modules["src/runtime/controls.js"] = (() => {
const { observeTranslations } = modules["src/runtime/i18n.js"];

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function control(document, text, label, run) {
  const button = element(document, "button", "ir-button", text);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", run);
  return button;
}

const sheets = new WeakMap();
function shadowHost(document, kind) {
  const host = element(document, "div");
  host.dataset.irisrailHost = kind;
  const shadow = host.attachShadow({ mode: "open" });
  if (!sheets.has(document)) {
    const sheet = new document.defaultView.CSSStyleSheet();
    sheet.replaceSync(":host {\n  color: var(--foreground); font: 400 13px/1.45 var(--font-sans, system-ui, sans-serif);\n  --ir-line: color-mix(in srgb, var(--border) 78%, transparent); --ir-dim: var(--muted-foreground);\n  --ir-soft: color-mix(in srgb, var(--foreground) 6%, transparent);\n  --ir-glass: color-mix(in srgb, var(--popover) 88%, transparent);\n  --ir-shadow: color-mix(in srgb, var(--foreground) 15%, transparent);\n  --ir-highlight: inset 0 1px 0 color-mix(in srgb, var(--foreground) 7%, transparent);\n  --ir-surface-shadow: var(--ir-highlight), 0 3px 8px var(--ir-shadow), 0 14px 36px color-mix(in srgb, var(--foreground) 9%, transparent);\n  --ir-ease: 150ms cubic-bezier(.22, 1, .36, 1);\n}\n*, *::before, *::after { box-sizing: border-box; }\n[hidden], :host([hidden]) { display: none !important; }\nbutton, input, textarea { font: inherit; color: inherit; }\nbutton { cursor: pointer; background: transparent; border: 0; padding: 0; }\nbutton:disabled { cursor: default; opacity: .42; }\nbutton:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }\nbutton:not(:disabled):where(:not(.ir-wakeup .ir-switch)):hover { background: var(--sidebar-row-hover, var(--ir-soft)); }\n.ir-button { border-radius: 6px; }\n.ir-icon { display: inline-grid; place-items: center; height: 22px; width: 22px; flex: 0 0 22px; color: var(--ir-dim); }\n.ir-icon:not(:disabled):hover { color: var(--foreground); }\nsvg { display: block; flex: none; }\n:host(:is([data-irisrail-host=hud], [data-irisrail-host=side-hud])) { flex: 0 0 auto; display: inline-flex; align-items: center; min-width: 0; }\n:host([data-context-icon]) .ir-hud:not(.ir-probe) [data-part=context] b { display: none; }\n:host([data-collapsed=true]) { display: contents; }\n.ir-hud { display: inline-flex; height: 28px; align-items: center; gap: 6px; padding: 0 6px; border: 0; border-radius: 999px; white-space: nowrap; font-size: 12px; line-height: 1; transition: background var(--ir-ease); }\n.ir-hud:hover, .ir-hud[aria-expanded=true] { background: var(--ir-soft); }\n.ir-probe { position: fixed; inset: 0 auto auto 0; width: max-content; visibility: hidden; pointer-events: none; }\n.ir-part { display: inline-flex; align-items: center; gap: 3px; }\n.ir-part[data-part=context] { gap: 4px; }\n:host([data-irisrail-host=hud]) .ir-part[data-part=context] b { min-inline-size: 5ch; text-align: start; }\n.ir-label { font-weight: 450; color: color-mix(in srgb, var(--foreground) 52%, transparent); }\n.ir-part b { font-weight: 600; font-variant-numeric: tabular-nums; color: color-mix(in srgb, var(--foreground) 92%, transparent); }\n[data-warning=low] b { color: #f59e0b; }\n[data-warning=critical] b { color: #ef4444; }\n.ir-part:is([data-part=tps], [data-part=quota-status]) .ir-label { display: none; }\n.ir-dot-sep { margin-inline: 2px; opacity: .27; }\n.ir-track { stroke: color-mix(in srgb, var(--foreground) 16%, transparent); }\n.ir-detail, .ir-modal, .ir-row-menu {\n  margin: 0; inset: auto; position: fixed; border: 1px solid var(--ir-line); color: var(--foreground);\n  background: var(--ir-glass); backdrop-filter: blur(18px); box-shadow: var(--ir-surface-shadow); border-radius: 14px;\n}\n.ir-detail, .ir-modal, .ir-row-menu, .ir-export, .ir-notice, .ir-recovery-banner, .ir-recovery-panel,\n.ir-detail button, .ir-modal button, .ir-row-menu button, .ir-export button, .ir-notice button,\n.ir-recovery-banner button, .ir-recovery-panel :is(button, input, textarea, summary, label) {\n  -webkit-app-region: no-drag; app-region: no-drag;\n}\n.ir-detail, .ir-modal {\n  background: var(--popover); color: var(--popover-foreground, var(--foreground));\n  border-color: var(--border); border-radius: 10px; backdrop-filter: none;\n  box-shadow: 0 2px 6px rgb(0 0 0 / .14);\n}\n.ir-detail {\n  --ir-panel-width: min(var(--ir-panel-max-width, 440px), calc(100vw - 20px));\n  width: var(--ir-panel-width);\n  left: clamp(8px, calc(var(--ir-anchor-right, 100vw) - var(--ir-panel-width)), calc(100vw - var(--ir-panel-width) - 8px));\n  max-height: min(86dvh, 700px); padding: 15px 18px; overflow: auto;\n}\n.ir-detail-head, .ir-metric-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n.ir-metric-title strong, .ir-kv-value { font-size: 12.5px; font-weight: 600; color: var(--foreground); }\n.ir-metric-title > .ir-source { margin-inline-start: auto; }\n.ir-metric-title > .ir-button { margin-inline-start: auto; }\n.ir-metric-title > .ir-button:not([hidden]) + .ir-source { margin-inline-start: 0; }\n.ir-detail-head { font-size: 15px; }\n.ir-detail-head .ir-icon { border-radius: 8px; transition: background var(--ir-ease), color var(--ir-ease); }\n.ir-detail-head strong { margin-inline-end: auto; }\n.ir-detail-head [aria-busy=true] svg, .ir-account .ir-icon[aria-busy=true] svg, .ir-page-head [aria-busy=true] svg { animation: ir-refresh .8s linear infinite; }\n@keyframes ir-refresh { to { transform: rotate(360deg); } }\n.ir-metric-title .ir-button, .ir-account .ir-button { padding: 2px 6px; border-radius: 4px; background: var(--ir-soft); font-size: 11px; }\n.ir-quota-line { display: flex; justify-content: space-between; gap: 8px; font-variant-numeric: tabular-nums; }\n.ir-metric-section { padding: 11px 0; border-top: 1px solid var(--ir-line); }\n.ir-detail-head + div { margin-top: 6px; }\n.ir-context-title { justify-content:flex-start; }\n.ir-metric-title.ir-context-title > .ir-source { margin-inline-start:0; }\n.ir-usage-caption { display:flex; align-items:baseline; justify-content:space-between; gap:8px; margin-top:8px; font-size:12px; }\n.ir-usage-caption + .ir-token-grid { margin-top:4px; }\n.ir-detail [data-usage-entry] { display:flex; align-items:center; width:100%; min-height:32px; gap:6px; padding:3px 0; text-align:start; font-size:12.5px; }\n.ir-detail [data-usage-entry] span { flex:1; font-weight:600; }\n.ir-detail [data-usage-entry=session] { margin-top:5px; }\n.ir-detail [data-usage-entry] svg, .ir-fold-toggle svg { width:14px; height:14px; color:var(--ir-dim); transform:rotate(-90deg); }\n.ir-usage-footer { border-top:1px solid var(--ir-line); padding-top:5px; }\n[data-usage-fold] > .ir-metric-title { position:relative; min-height:24px; gap:6px; border-radius:5px; }\n.ir-fold-toggle { display:grid; place-items:center; flex:none; margin-inline-start:auto; border-radius:inherit; }\n.ir-fold-toggle::after { content:\"\"; position:absolute; inset:0; border-radius:5px; }\n.ir-fold-toggle:focus-visible { outline:0; }\n.ir-fold-toggle:focus-visible::after { outline:2px solid var(--ring); outline-offset:1px; }\n[data-usage-fold] > .ir-metric-title:has(.ir-fold-toggle:hover) { background:var(--sidebar-row-hover,var(--ir-soft)); }\n.ir-fold-toggle[aria-expanded=true] svg { transform:none; }\n.ir-fold-reading { margin-inline-start:auto; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }\n.ir-metric-title:has(:is(.ir-source,.ir-icon,.ir-fold-reading):not([hidden])) .ir-fold-toggle { margin-inline-start:0; }\n[data-usage-fold][data-collapsed] :is(.ir-rate-unit,.ir-metric-title .ir-icon,.ir-quota-stamp,.ir-metric-title .ir-source) { display:none; }\n.ir-metric-title .ir-icon { position:relative; z-index:1; }\n.ir-metric-section:last-child { padding-bottom: 0; }\n.ir-source, .ir-version { border-radius: 100px; padding: 1px 7px; color: var(--ir-dim); background: var(--ir-soft); font-size: 10px; font-weight: 500; }\n.ir-source[data-tone=rich] { color: #10b981; background: color-mix(in srgb, #10b981 15%, transparent); }\n.ir-source[data-tone=ok] { color: #3b82f6; background: color-mix(in srgb, #3b82f6 15%, transparent); }\n.ir-source[data-tone=low] { color: #f59e0b; background: color-mix(in srgb, #f59e0b 16%, transparent); }\n.ir-source[data-tone=critical] { color: #ef4444; background: color-mix(in srgb, #ef4444 16%, transparent); }\n.ir-context-totals { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 12px; margin: 6px 0 7px; font-variant-numeric: tabular-nums; }\n.ir-context-used { display: inline-flex; align-items: baseline; gap: 7px; }\n.ir-reading-label { color: var(--ir-dim); font-size: 11.5px; font-weight: 400; line-height: 1.45; }\n.ir-reading { color: var(--foreground); font-size: 16px; font-weight: 540; line-height: 1.2; letter-spacing: -.025em; font-variant-numeric: tabular-nums; }\n.ir-percent-sign { font-size: .79em; padding-inline-start: 1px; }\n.ir-metric-value { margin-inline-start: auto; text-align: end; color: var(--ir-dim); font-size: 11px; }\n.ir-bar { display: flex; height: 7px; position: relative; overflow: hidden; background: var(--ir-soft);\n  border-radius: 99px; margin: 5px 0 4px; box-shadow: inset 0 1px 3px var(--ir-shadow); }\n.ir-time-tick { position: absolute; inset-block: 0; width: 2px; z-index: 1; transform: translateX(-50%);\n  background: var(--foreground); box-shadow: 0 0 0 1px color-mix(in srgb, var(--popover) 65%, transparent); }\n.ir-context-bar { height: 9px; margin: 5px 0; overflow: visible; }\n.ir-bar i { display: block; flex: none; background: var(--ir-segment, var(--primary)); }\n.ir-context-bar i[data-active=true] { box-shadow: inset -1px 0 0 color-mix(in srgb, var(--popover) 60%, transparent); }\n.ir-context-bar i:nth-child(1 of [data-active=true]) { border-start-start-radius: 99px; border-end-start-radius: 99px; }\n.ir-thresholds { position: absolute; inset: 0; z-index: 3; pointer-events: none; }\n.ir-threshold { position: absolute; inset-block: -2px; width: 7px; transform: translateX(-50%); pointer-events: auto; }\n.ir-threshold::before { content: \"\"; position: absolute; inset-block: 1px; inset-inline-start: 50%;\n  border-inline-start: 1.5px dashed color-mix(in srgb, var(--foreground) 42%, transparent); }\n.ir-threshold[data-kind=auto]::before { border-inline-start-style: solid; border-inline-start-color: #f43f5e; }\n[data-tone=system] { --ir-segment: #6366f1; }\n[data-tone=dialogue], [data-tone=input] { --ir-segment: #3b82f6; }\n[data-tone=tools] { --ir-segment: #06b6d4; }\n[data-tone=reasoning], [data-tone=output] { --ir-segment: #f59e0b; }\n[data-tone=cached] { --ir-segment: #38bdf8; }\n[data-tone=compacted] { --ir-segment: #10b981; }\n[data-focus-tone] .ir-context-bar i[data-active=true]:not([data-focused]) { opacity: .27; }\n[data-focus-tone] .ir-legend-item:not([data-focused]) { opacity: .72; }\n.ir-context-bar i[data-active=true][data-focused] { box-shadow: inset 0 0 0 1px var(--foreground); }\n.ir-bar [data-tone=low] { --ir-segment: #f59e0b; }\n.ir-bar [data-tone=critical] { --ir-segment: #ef4444; }\n.ir-context-legend { display: flex; flex-wrap: wrap; gap: 4px; color: var(--ir-dim); font-size: 11px; }\n.ir-legend-number { display: inline-grid; font-variant-numeric: tabular-nums; }\n.ir-legend-number > span { grid-area: 1 / 1; }\n.ir-legend-share, .ir-legend-item[data-focused] .ir-legend-number:has(.ir-legend-share:not(:empty)) > :first-child { visibility: hidden; }\n.ir-legend-item[data-focused] .ir-legend-share { visibility: visible; }\n.ir-legend-item { display: inline-flex; align-items: center; gap: 4px; padding: 1px 5px; border-radius: 999px;\n  cursor: default; }\n.ir-legend-item[data-focused] { background: color-mix(in srgb, var(--ir-segment, var(--primary)) 16%, transparent); color: var(--foreground); }\n.ir-legend-item:focus-visible, .ir-threshold:focus-visible { outline: 1px solid var(--ring); outline-offset: 1px; }\n.ir-legend-item i { width: 7px; height: 7px; border-radius: 50%; background: var(--ir-segment, var(--primary)); }\n.ir-kv-list { display: grid; gap: 6px; margin: 6px 0 0; }\n.ir-kv-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }\n.ir-kv-label { color: var(--ir-dim); font-size: 12.5px; font-weight: 450; flex: none; }\n.ir-kv-value { min-width: 0; margin: 0; text-align: end; font-variant-numeric: tabular-nums; }\n.ir-kv-sub { color: var(--ir-dim); font-size: 11px; font-weight: 450; }\n.ir-quota-card .ir-metric-title { flex-wrap: nowrap; gap: 6px; }\n.ir-quota-heading { display: flex; flex-wrap: wrap; align-items: baseline; min-width: 0; gap: 1px 7px; }\n.ir-quota-card .ir-metric-title strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ir-quota-card .ir-metric-title .ir-source { flex-shrink: 0; margin-left: auto; }\n.ir-quota-card .ir-pool-tabs { display: flex; width: max-content; flex-wrap: nowrap; padding: 2px; margin-top: 6px; }\n.ir-quota-pace { display: block; color: var(--ir-dim); font-size: 11px; line-height: 1.35; font-variant-numeric: tabular-nums; }\n.ir-quota-pace[data-tone=low] { color: color-mix(in srgb, #f59e0b 55%, var(--foreground)); }\n.ir-quota-pace[data-tone=critical] { color: color-mix(in srgb, #ef4444 74%, var(--foreground)); }\n.ir-quota-card .ir-pool-tabs button { padding: 2px 6px; font-size: 11px; white-space: nowrap; }\n.ir-quota-body > .ir-note { display: block; margin-top: 4px; }\n.ir-note, .ir-feedback, .ir-quota-stamp { color: var(--ir-dim); font-size: 11px; }\n.ir-token-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px 5px; margin: 8px 0 0; }\n.ir-token-grid > div { display: grid; grid-template-rows: subgrid; grid-row: span 2; min-width: 0; background: var(--ir-soft); padding: 5px 8px; border-radius: 6px; }\n.ir-token-grid dt { color: var(--ir-dim); font-size: 10.5px; line-height: 1.35; overflow-wrap: anywhere; }\n.ir-token-grid dd, .ir-credit-line dd { margin: 0; font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; }\n:host([data-irisrail-host=settings]) { display: block; margin-block: 16px; }\n:host([data-irisrail-host=modal]), :host([data-irisrail-host=notices]) { display: contents; }\n.ir-settings { overflow: hidden; container: ir-settings / inline-size; border: 1px solid var(--ir-line); border-radius: 14px;\n  background: var(--popover); }\n.ir-settings-head { width: 100%; min-height: 54px; display: flex; align-items: center; gap: 9px; text-align: start; padding: 12px 16px; }\n.ir-settings-head > strong { font-size: 17px; font-weight: 700; letter-spacing: -.035em; }\n.ir-settings-head > svg:first-child { height: 26px; width: 26px; stroke: var(--primary); }\n.ir-prism-edge { stroke: color-mix(in srgb, var(--ring) 62%, var(--background)); }\n.ir-settings-body { display: grid; gap: 13px; padding: 0 14px 14px; }\n.ir-pills, .ir-tabs { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 100px; background: var(--ir-soft); }\n.ir-pills button, .ir-tabs button { padding: 4px 9px; border-radius: 100px; font-size: 12px; color: var(--ir-dim); }\n.ir-pills [aria-checked=true], .ir-tabs [aria-selected=true] { color: var(--foreground); background: var(--popover); box-shadow: 0 1px 3px var(--ir-shadow); font-weight: 600; }\n.ir-preset { display: flex; align-items: center; gap: 8px; width: fit-content; color: var(--ir-dim); font-size: 12px; }\n.ir-preset-field { position: relative; display: inline-flex; align-items: center; gap: 8px; min-height: 26px; padding: 3px 8px;\n  border: 1px solid var(--ir-line); border-radius: 6px; background: var(--popover); color: var(--foreground); }\n.ir-preset-field svg { width: 12px; height: 12px; color: var(--ir-dim); }\n.ir-preset-field select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font: inherit; }\n.ir-preset-field:has(select:focus-visible) { outline: 2px solid var(--ring); outline-offset: 2px; }\n.ir-tabs { display: grid; grid-template-columns: repeat(6,minmax(0,1fr)); border-radius: 9px; }\n@media (max-width: 520px) { .ir-tabs { grid-template-columns: repeat(3,minmax(0,1fr)); } }\n.ir-tabs button { border-radius: 7px; padding: 6px 3px; transition: background var(--ir-ease), color var(--ir-ease); }\n.ir-tabs [aria-selected=true] { box-shadow: var(--ir-highlight), 0 1px 4px var(--ir-shadow); }\n.ir-group { border: 1px solid var(--ir-line); border-radius: 12px; overflow: hidden; }\n.ir-setting-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 13px 16px; }\n.ir-setting-row + .ir-setting-row { border-top: 1px solid color-mix(in srgb, var(--foreground) 7%, transparent); }\n.ir-sub-settings { margin: 0 16px 14px; container: ir-picks / inline-size; }\n.ir-sub-settings + .ir-setting-row { border-top: 1px solid var(--ir-line); }\n.ir-setting-label { font-size: 13px; font-weight: 500; }\n.ir-setting-copy { display: grid; flex: 1 1 160px; gap: 2px; }\n.ir-setting-hint { color: var(--ir-dim); font-size: 11px; }\n.ir-appearance-detail { margin: -3px 16px 10px; min-width: 0; font-size: 11px; color: var(--ir-dim); }\n.ir-appearance-detail + .ir-setting-row { border-top: 1px solid color-mix(in srgb, var(--foreground) 7%, transparent); }\n.ir-appearance-line, .ir-appearance-range, .ir-project-palette, .ir-project-picker { display: flex; align-items: center; gap: 8px; }\n.ir-appearance-line { flex-wrap: wrap; }\n.ir-appearance-range { min-width: 0; flex: 1 1 160px; }\n.ir-appearance-range span, .ir-appearance-reset { white-space: nowrap; }\n.ir-appearance-range input { flex: 1; min-width: 36px; height: 20px; accent-color: var(--primary); cursor: pointer; }\n.ir-appearance-range output { min-width: 4ch; text-align: end; font-variant-numeric: tabular-nums; }\n.ir-appearance-reset { padding: 2px; text-decoration: underline; text-underline-offset: 2px; }\n.ir-appearance-reset:disabled { opacity: .45; cursor: default; }\n.ir-project-palette { flex-wrap: wrap; gap: 4px; margin-bottom: 6px; }\n.ir-project-palette :is(button,label) { display: inline-flex; align-items: center; gap: 4px; border: 1px solid transparent; border-radius: 5px; padding: 2px 5px; color: inherit; cursor: pointer; }\n.ir-project-palette :is([aria-pressed=true], [data-custom]) { border-color: var(--ir-line); background: var(--ir-soft); color: var(--foreground); }\n.ir-project-palette button::before { content: \"\"; width: 10px; height: 10px; border-radius: 50%; background: var(--ir-swatch); }\n.ir-project-picker input { appearance: auto; padding: 0; width: 18px; height: 18px; cursor: pointer; }\n.ir-settings-page { border: 0; border-radius: 0; overflow: visible; min-width: 0; }\n.ir-settings-page h3 { font-size: 13px; line-height: 1.4; font-weight: 600; margin: 0; }\n.ir-settings-page .ir-section-title { margin: 14px 0 6px; }\n.ir-settings-page > .ir-section-title:first-child { margin-top: 0; }\n.ir-setting-section, .ir-settings-drawer, .ir-accounts:not(:empty), .ir-accounts + .ir-figures {\n  border: 1px solid var(--ir-line); border-radius: 9px; }\n.ir-settings-page .ir-setting-copy { min-width: 0; overflow-wrap: anywhere; }\n.ir-activation .ir-feedback:empty { display: none; }\n.ir-recovery { font-size: 11px; color: var(--ir-dim); margin: 0 16px 12px; }\n.ir-recovery summary { width: fit-content; cursor: pointer; }\n.ir-recovery code { color: var(--foreground); overflow-wrap: anywhere; user-select: all; }\n.ir-settings-page .ir-setting-row > button:not(.ir-switch), .ir-page-head button,\n.ir-source-actions button { padding: 5px 9px; background: var(--ir-soft); font-size: 12px; }\n.ir-page-head, .ir-quota-tools, .ir-account-identity, .ir-account-name, .ir-page-head button { display: flex; align-items: center; gap: 7px; }\n.ir-page-head, .ir-quota-tools { justify-content: space-between; flex-wrap: wrap; margin-bottom: 9px; }\n.ir-quota-tools { margin-top: 10px; }\n.ir-quota-tools .ir-pills { max-width: 100%; border-radius: 8px; }\n.ir-quota-tools [aria-pressed=true] { background: var(--popover); box-shadow: 0 0 0 1px var(--ir-line); color: var(--foreground); }\n.ir-reset-option { display: inline-flex; align-items: center; gap: 7px; margin-inline-start: auto; min-height: 26px;\n  font-size: 12px; color: var(--ir-dim); cursor: pointer; }\n.ir-accounts:not(:empty) { border-radius: 9px 9px 0 0; }\n.ir-account { display: grid; align-items: center; grid-template-columns: minmax(0,.72fr) minmax(0,1fr); gap: 8px 15px; padding: 10px 12px; font-size: 12px; }\n.ir-account + .ir-account { border-top: 1px solid var(--ir-line); }\n.ir-account-identity { min-width: 0; }\n.ir-account-name { flex-wrap: wrap; gap: 2px 6px; }\n.ir-account .ir-icon { width: 22px; height: 22px; flex: 0 0 22px; padding: 3px; }\n.ir-account :is(.ir-account-stamp,.ir-account-status,td small) { color: var(--ir-dim); font-size: 10px; }\n.ir-account-status[data-warning=true] { color: var(--destructive, #ba5147); }\n.ir-account table { width: 100%; table-layout: fixed; border-collapse: collapse; text-align: start; font-size: 12px; }\n.ir-wakeup { grid-column: 1 / -1; min-width: 0; border-top: 1px solid var(--ir-line); }\n.ir-wakeup summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 2px;\n  list-style: none; cursor: pointer; color: var(--foreground); border-radius: 4px; }\n.ir-wakeup summary::-webkit-details-marker { display: none; }\n.ir-wakeup summary:is(:hover,:focus-visible) { background: var(--ir-soft); }\n.ir-wakeup summary:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }\n.ir-wakeup summary svg { color: var(--ir-dim); transform: rotate(-90deg); }\n.ir-wakeup[open] summary svg { transform: none; }\n.ir-wakeup p { margin: 0 0 8px; overflow-wrap: anywhere; }\n.ir-wakeup-pools { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 8px; }\n.ir-wakeup fieldset { min-width: 0; margin: 0; padding: 2px 10px 6px; border: 1px solid var(--ir-line); border-radius: 8px; }\n.ir-wakeup legend { padding: 0 4px; font-weight: 550; }\n.ir-wakeup-options { display: grid; }\n.ir-wakeup-options .ir-reset-option { justify-content: space-between; min-height: 30px; margin: 0; color: var(--foreground); }\n.ir-wakeup-options .ir-switch { flex: none; }\n.ir-wakeup-options .ir-switch[aria-checked=false] span { background: light-dark(var(--background), var(--ir-dim)); }\n.ir-wakeup-options [aria-disabled=true] { cursor: wait; }\n.ir-wakeup fieldset > small { display: block; margin-top: 2px; line-height: 1.45; overflow-wrap: anywhere; }\n.ir-wakeup output { display: block; margin-top: 6px; }\n.ir-wakeup output[data-warning=true] { color: var(--destructive, var(--foreground)); }\n.ir-wakeup output:empty { display: none; }\n.ir-account :is(td,th) { text-align: start; vertical-align: top; overflow-wrap: anywhere; padding: 3px; font-weight: 450; }\n.ir-account thead th { font-size: 10px; color: var(--ir-dim); }\n.ir-account-meter { display: flex; align-items: center; gap: 4px; white-space: nowrap; font-variant-numeric: tabular-nums; }\n.ir-account-meter > :first-child { min-width: 4.7ch; font-weight: 550; }\n.ir-account-track { flex: 1 1 25px; max-width: 35px; height: 3px; border-radius: 2px; background: var(--ir-soft); overflow: hidden; }\n.ir-account-track i { display: block; height: 100%; background: var(--ir-dim); }\n.ir-account-meter[data-tone=low] i { background: #d39b36; }\n.ir-account-meter[data-tone=critical] i { background: #d36a62; }\n.ir-account-meter[data-tone=stale] { color: var(--ir-dim); }\n.ir-account td small { display: block; }\n.ir-account .ir-reset-cards { font-weight: 550; font-variant-numeric: tabular-nums; }\n.ir-account:has(.ir-card-expiries) .ir-account-identity { align-self: start; }\n.ir-card-expiries { display: grid; gap: 3px; margin-block: -2px 2px; padding-inline-start: 8px;\n  border-inline-start: 1px solid var(--ir-line); font-size: 11px; line-height: 1.45; color: var(--ir-dim); }\n.ir-expiry-heading { font-size: 10px; }\n.ir-card-expiries ul { display: grid; gap: 2px; list-style: none; margin: 0; padding: 0; }\n.ir-card-expiries time { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 6px; font-variant-numeric: tabular-nums; }\n.ir-card-expiries time > :first-child { color: var(--foreground); }\n.ir-account-reset { display: flex; align-items: baseline; gap: 3px; margin-top: 2px; color: var(--ir-dim);\n  font-size: 10px; line-height: 1.35; font-variant-numeric: tabular-nums; }\n.ir-account-reset svg { align-self: center; width: 10px; height: 10px; }\n.ir-accounts + .ir-figures { color: var(--ir-dim); padding: 7px 12px; font-size: 11px; border-top: 0; border-radius: 0 0 9px 9px; }\n.ir-settings-drawer { margin-top: 10px; }\n.ir-settings-drawer summary { padding: 9px 12px; font-size: 12px; cursor: pointer; overflow-wrap: anywhere; }\n.ir-settings-drawer > summary small { margin-inline-start: 9px; }\n.ir-other-list { margin: 0; padding: 0 12px 8px; list-style: none; }\n.ir-other-list li { display: flex; justify-content: space-between; gap: 8px; padding-block: 4px; font-size: 12px; overflow-wrap: anywhere; }\n.ir-source-body { display: grid; gap: 8px; padding: 0 12px 12px; font-size: 12px; }\n.ir-source-actions { display: flex; flex-wrap: wrap; gap: 6px; }\n.ir-grant-count { display: inline-block; margin-inline-start: 7px; color: var(--ir-dim); font-size: 11px; }\n.ir-enable-steps { padding: 0 16px 12px; }\n@container ir-settings (max-width: 27rem) {\n  .ir-account { grid-template-columns: minmax(0,1fr); }\n  .ir-account-track { max-width: 45px; }\n  .ir-tabs { grid-template-columns: repeat(3,minmax(0,1fr)); }\n}\n.ir-switch { width: 34px; height: 19px; border-radius: 100px; background: color-mix(in srgb, var(--foreground) 20%, var(--background)); padding: 2px; transition: background var(--ir-ease); }\n.ir-switch span { display: block; width: 15px; height: 15px; border-radius: 50%; background: var(--background); box-shadow: 0 1px 3px var(--ir-shadow); transition: transform var(--ir-ease); }\n.ir-switch[aria-checked=true] { background: var(--primary); }\n.ir-switch[aria-checked=true] span { background: var(--primary-foreground,var(--background)); transform: translateX(15px); }\n.ir-feedback:not(:empty) { display: block; padding: 4px 16px 10px; }\n.ir-service-state { font-size: 13px; overflow-wrap: anywhere; }\n.ir-connection { display: grid; gap: 12px; }\n.ir-connection > .ir-section-title { margin: 0; }\n.ir-pairing { min-width: 0; padding: 12px 16px; border: 1px solid var(--ir-line); border-radius: 9px; }\n.ir-pairing .ir-section-title { margin: 0 0 3px; }\n.ir-pairing dl { margin: 0; }\n.ir-audit-field { display: grid; grid-template-columns: minmax(0, 1fr) fit-content(48%); gap: 2px 10px; padding-block: 8px; overflow-wrap: anywhere; }\n.ir-audit-field:last-child { padding-bottom: 0; }\n.ir-audit-field + .ir-audit-field { border-block-start: 1px solid var(--ir-line); }\n.ir-audit-field dt { font-size: 12px; font-weight: 550; }\n.ir-audit-field dd { margin: 0; }\n.ir-audit-field .ir-setting-hint { grid-column: 1 / -1; }\n.ir-audit-value { font-size: 12px; text-align: end; font-variant-numeric: tabular-nums; }\n.ir-service-state::before { content: \"\"; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: var(--ir-dim); opacity: .55; }\n.ir-service-state:is([data-state=ready],[data-state=connected])::before { background: #10b981; opacity: 1; }\n.ir-service-state:is([data-state=connecting],[data-state=loading],[data-state=waiting],[data-state=waiting-window],[data-state=dock])::before { background: #f59e0b; opacity: 1; }\n.ir-service-state:is([data-state=failed],[data-state=offline],[data-state=reconnect],[data-state=unavailable],[data-state=prompt-failed])::before { background: #ef4444; opacity: 1; }\n.ir-modal { inset: 0; margin: auto; padding: 0; width: min(580px, calc(100vw - 24px)); max-height: min(82dvh, 700px); overflow: clip; }\n.ir-modal[open], .ir-modal .ir-settings, .ir-modal .ir-settings-body { display: flex; flex-direction: column; min-height: 0; }\n.ir-modal .ir-settings-top, .ir-modal .ir-tabs, .ir-modal .ir-settings-body > .ir-preset { flex: none; }\n.ir-modal .ir-settings-body { padding-bottom: 0; }\n.ir-modal .ir-settings-page { margin-inline: -14px; padding: 0 14px 14px; }\n.ir-modal .ir-settings-page, .ir-modal > [data-irisrail-host=\"usage-analysis\"] {\n  min-height: 0; overflow-y: auto; overscroll-behavior: contain;\n  scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--foreground) 30%, transparent) transparent;\n}\n.ir-modal .ir-settings-page:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }\n@media (forced-colors: active) {\n  .ir-modal .ir-settings-page, .ir-modal > [data-irisrail-host=\"usage-analysis\"] { scrollbar-color: auto; }\n}\n.ir-modal::backdrop { background: rgb(0 0 0 / .18); }\n.ir-modal > .ir-icon { position: absolute; z-index: 1; inset: 15px 12px auto auto; }\n.ir-modal .ir-settings { border: 0; background: transparent; box-shadow: none; backdrop-filter: none; }\n.ir-elapsed { font-size: 10px; color: var(--ir-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }\n:host([data-irisrail-host=row]) { display: none; align-items: center; align-self: center; height: 0; flex: 0 0 auto; margin-inline-start: auto; z-index: 1; }\n:host([data-irisrail-host=row]):host-context([data-sidebar-row]:is(:hover,:focus-within)), :host([data-irisrail-host=row][data-open]) { display: inline-flex; }\n@media (hover: none) { :host([data-irisrail-host=row]) { display: inline-flex; } }\n.ir-row-actions, .ir-action-strip { display: inline-flex; align-items: center; gap: 1px; }\n.ir-action-strip:not(:has(> :not([hidden]))) { display: none; }\n.ir-row-actions .ir-icon { width: 21px; height: 21px; flex-basis: 21px; border-radius: 4px; }\n.ir-row-actions .ir-icon svg { width: 13px; height: 13px; }\n.ir-row-menu { min-width: min(176px, calc(100vw - 8px)); max-height: calc(100dvh - 8px); max-width: calc(100vw - 8px);\n  padding: 4px; overflow: auto; border-radius: 7px; background: var(--popover); }\n.ir-row-menu button { display: block; width: 100%; padding: 5px 9px; border-radius: 4px; text-align: start; }\n.ir-row-menu button:focus-visible { outline-offset: -2px; background: var(--ir-soft); }\n.ir-row-menu [data-command=customize] { margin-block-start: 3px; border-top: 1px solid var(--ir-line); border-radius: 0; }\n.ir-row-menu [aria-haspopup=menu]::after { content: \"›\"; float: inline-end; color: var(--ir-dim); }\n.ir-pick-bar { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }\n.ir-pick-bar output { margin-inline-start: auto; font-variant-numeric: tabular-nums; color: var(--ir-dim); font-size: 12px; }\n.ir-pick-bar output::before { content: attr(aria-label); margin-inline-end: 4px; }\n.ir-pick-hint { color: var(--ir-dim); font-size: 11px; margin: 0 0 7px; }\n.ir-quick-picks { position: relative; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px; }\n@container ir-picks (max-width: 489px) { .ir-quick-picks { grid-template-columns: repeat(3, minmax(0, 1fr)); } }\n@container ir-picks (max-width: 359px) { .ir-quick-picks { grid-template-columns: repeat(2, minmax(0, 1fr)); } }\n@container ir-picks (max-width: 234px) { .ir-quick-picks { grid-template-columns: minmax(0, 1fr); } }\n.ir-pick-cell { position: relative; min-width: 0; }\n.ir-pick-cell:has(> [data-dragging])::before { content: \"\"; position: absolute; inset: 0; border-radius: 6px;\n  border: 1px dashed color-mix(in srgb, var(--primary) 55%, var(--ir-line)); background: var(--ir-soft); }\n.ir-quick-picks button { position: relative; display: flex; width: 100%; align-items: center; gap: 4px; height: 29px; padding: 0 6px;\n  border: 1px solid var(--ir-line); font-size: 12px; text-align: start; }\n.ir-quick-picks button span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }\n.ir-pick-grip { display: none; width: 10px; height: 13px; margin-inline-start: auto; opacity: .65; stroke-width: 3; }\n.ir-quick-picks [aria-pressed=true] .ir-pick-grip { display: block; }\n.ir-quick-picks button[aria-pressed=true] { cursor: grab; touch-action: none; user-select: none; color: var(--primary); background: color-mix(in srgb, var(--primary) 8%, transparent);\n  border-color: color-mix(in srgb, var(--primary) 45%, var(--ir-line)); }\n.ir-quick-picks button[data-dragging] { z-index: 2; cursor: grabbing; box-shadow: 0 3px 10px var(--ir-shadow);\n  background: color-mix(in srgb, var(--primary) 10%, var(--popover)); }\n.ir-notice { position: fixed; z-index: 901; inset: 52px auto auto 50%; transform: translateX(-50%); margin: 0; padding: 8px 12px;\n  max-width: calc(100vw - 24px); border: 1px solid var(--ir-line); border-radius: 10px; color: var(--foreground); background: var(--ir-glass);\n  backdrop-filter: blur(14px); box-shadow: var(--ir-surface-shadow); }\n.ir-notice button { padding: 2px 5px; }\n.ir-export { width: min(360px, calc(100vw - 24px)); margin: auto; padding: 16px; border: 1px solid var(--ir-line);\n  border-radius: 12px; background: var(--popover); color: var(--foreground); box-shadow: var(--ir-surface-shadow); }\n.ir-export::backdrop { background: #0005; }\n.ir-export h2 { margin: 0 0 12px; font: 600 15px/1.4 var(--font-sans, system-ui, sans-serif); }\n.ir-export-file { overflow-wrap: anywhere; }\n.ir-export p { margin: 5px 0 16px; color: var(--ir-dim); font-size: 12px; }\n.ir-export-actions { display: flex; justify-content: flex-end; gap: 6px; }\n.ir-export-actions button { padding: 5px 10px; border: 1px solid var(--ir-line); }\n.ir-export-actions button:last-child { background: var(--primary); color: var(--primary-foreground, var(--background)); }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; } }\n\n.ir-notice[data-pulse=\"0\"] { animation: ir-notice-in 180ms ease-out; }\n.ir-notice[data-pulse=\"1\"] { animation: ir-notice-repeat 180ms ease-out; }\n@keyframes ir-notice-in { from { opacity: .67; translate: 0 -3px; } }\n@keyframes ir-notice-repeat { from { opacity: .67; translate: 0 -3px; } }\n.ir-tooltip { position: fixed; inset: auto; margin: 0; width: max-content; max-width: calc(100vw - 8px);\n  padding: 3px 7px; border: 1px solid var(--ir-line); border-radius: 6px; pointer-events: none;\n  background: color-mix(in srgb, #171717 92%, var(--popover)); color: #fff; box-shadow: 0 2px 8px #0005; font-size: 11px; }\n.ir-usage-detail { max-height: calc(100dvh - 16px); padding-block: 12px; }\n.ir-usage-detail .ir-metric-section { padding-block: 7px; }\n.ir-usage-column { min-width: 0; }\n@media (max-height: 820px) {\n  .ir-usage-detail {\n    --ir-plot-height: clamp(48px, calc(40dvh - 223px), 88px);\n    padding-block: 8px;\n    & .ir-metric-section { padding-block: 4px; }\n    & [data-usage-fold] > .ir-metric-title { min-height: 22px; }\n    & .ir-usage-caption, & [data-usage-entry=\"session\"] { margin-top: 3px; }\n    & .ir-token-grid { margin-top: 2px; }\n    & .ir-token-grid > div { padding-block: 3px; }\n    & .ir-kv-list { gap: 3px; margin-top: 4px; }\n    & .ir-spark-stats { margin-block: 4px 5px; }\n    & .ir-usage-footer { padding-top: 2px; }\n  }\n}\n/* Keep the usual width until the expanded readings would overflow the viewport. */\n.ir-usage-detail[data-wide] {\n  --ir-panel-max-width: 760px;\n  & .ir-usage-sections { display: flex; flex-wrap: wrap; column-gap: 14px; align-items: start; }\n  & .ir-usage-column { flex: 1 1 200px; }\n  & .ir-usage-footer { flex-basis: 100%; }\n}\n@media (max-width: 590px) {\n  .ir-usage-detail[data-wide] {\n    padding-inline: 10px;\n    & .ir-usage-sections { column-gap: 10px; }\n    & .ir-quota-window { padding: 4px 7px; }\n    & .ir-quota-windows { gap: 4px; }\n  }\n}\n.ir-spark-card { --ir-curve: light-dark(#277b68, #63c5aa); }\n.ir-spark-card[data-idle=true] { --ir-plot-height: 48px; }\n.ir-spark-card .ir-rate-unit { margin-inline-start: auto; color: var(--ir-dim); font-size: 11px; }\n.ir-spark-card .ir-metric-title .ir-icon { margin-inline-start: 0; width: 22px; height: 22px; flex: 0 0 22px; padding: 3px; background: transparent; }\n.ir-spark-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px 10px; margin: 8px 0 10px; }\n.ir-spark-stats > div { display: grid; grid-template-rows: subgrid; grid-row: span 2; min-width: 0; }\n.ir-spark-stats dt { overflow-wrap: anywhere; }\n.ir-spark-stats dd { margin: 0; }\n.ir-session-rate dd { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 5px; }\n.ir-rate-coverage { font-size: 10.5px; font-weight: 400; letter-spacing: normal; white-space: nowrap; color: var(--ir-dim); }\n.ir-rate-coverage:empty { display: none; }\n.ir-current-rate [data-live] { color: var(--ir-curve); }\n.ir-reading[data-missing] { color: var(--ir-dim); font-weight: 450; }\n.ir-spark-foot { color: var(--ir-dim); font-size: 10px; }\n.ir-rate-help { margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--ir-line); font-size: 11px; color: var(--ir-dim); }\n.ir-rate-help p { margin: 3px 0; }\n.ir-rate-formula { font-variant-numeric: tabular-nums; }\n.ir-rate-formula:empty { display: none; }\n.ir-spark-grid { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 1px 5px; }\n.ir-spark, .ir-spark-plot, .ir-spark-axis { height: var(--ir-plot-height, 96px); }\n.ir-spark-axis { display: flex; flex-direction: column; justify-content: space-between; align-items: end; }\n.ir-spark-time { display: flex; justify-content: space-between; grid-column: 2; }\n.ir-spark-axis, .ir-spark-time { color: var(--ir-dim); font: 400 10px/1.1 var(--font-sans, system-ui, sans-serif); font-variant-numeric: tabular-nums; }\n.ir-spark-empty { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; color: var(--ir-dim);\n  font-size: 11px; text-align: center; pointer-events: none; }\n.ir-spark-plot { position: relative; min-width: 0; cursor: crosshair; }\n.ir-spark-plot:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }\n.ir-spark { width: 100%; color: var(--ir-curve); }\n.ir-spark-line, .ir-spark-mean, .ir-spark-gridline, .ir-spark-guide { fill: none; stroke: currentColor; vector-effect: non-scaling-stroke; }\n.ir-spark-line { stroke-width: 1.7; stroke-linejoin: round; }\n.ir-spark-gridline { stroke: var(--ir-line); stroke-dasharray: 2 4; }\n.ir-spark-mean, .ir-spark-guide { stroke: var(--ir-dim); stroke-dasharray: 4 3; }\n.ir-spark-guide { stroke-dasharray: 2 3; }\n.ir-spark-foot { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 9px; margin-top: 4px; }\n.ir-spark-caption { margin-inline-start: auto; font-size: inherit; }\n.ir-spark-key::before { content: \"\"; display: inline-block; width: 11px; margin-inline-end: 3px; vertical-align: middle; border-top: 2px solid var(--ir-curve); }\n.ir-mean-key::before { border-top: 1px dashed var(--ir-dim); }\n\n.ir-quota-windows { display: grid; gap: 10px; margin-block: 6px 2px; }\n.ir-quota-windows[data-dual=true] { grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr)); }\n.ir-quota-window { min-width: 0; padding: 7px 12px; border-radius: 8px; background: var(--ir-soft); }\n.ir-quota-window .ir-note { display: block; }\n.ir-quota-window .ir-bar { margin-block: 4px; }\n.ir-quota-banner { display: flex; justify-content: space-between; align-items: center; gap: 6px;\n  margin-block: 8px; padding: 5px 8px; border-radius: 6px; background: var(--ir-soft); font-size: 11px; color: var(--ir-dim); }\n.ir-quota-banner[data-failed=true] { background: color-mix(in srgb, #f59e0b 15%, transparent);\n  color: color-mix(in srgb, #b46a04 65%, var(--foreground)); }\n.ir-quota-banner button { flex: none; padding: 2px 5px; color: inherit; text-decoration: underline; }\n.ir-stale-dot { width: 5px; height: 5px; margin-inline-start: 2px; border-radius: 50%; background: #f59e0b; }\n.ir-settings-top { display: flex; align-items: center; padding-inline-end: 14px; }\n.ir-settings-top .ir-settings-head { flex: 1; width: auto; min-width: 0; flex-wrap: wrap; row-gap: 2px; }\n.ir-settings-top > .ir-preset { margin-inline-end:10px; }\n@container ir-settings (max-width:27rem) {\n  .ir-settings-top:has(> .ir-preset) { display:grid; grid-template-columns:minmax(0,1fr) auto; }\n  .ir-settings-top > .ir-preset { grid-area:2 / 1 / 3 / -1; margin:0 0 8px 14px; }\n  .ir-settings-top:has(> .ir-preset) .ir-language { grid-area:1 / 2; }\n}\n.ir-language { flex: none; flex-wrap: nowrap; border-radius: 7px; gap: 1px; padding: 2px; }\n.ir-language button { border-radius: 5px; padding: 3px 6px; font-size: 11px; }\n.ir-modal .ir-settings-top { padding-inline-end: 42px; }\n.ir-modal .ir-settings-top .ir-settings-head { padding-inline-end: 8px; }\n@container ir-settings (max-width: 22rem) {\n  .ir-settings-top .ir-settings-head { padding-inline-start: 10px; column-gap: 4px; }\n  .ir-settings-head > svg:first-child { width: 20px; height: 20px; }\n  .ir-settings-head .ir-version { padding-inline: 4px; }\n}\n.ir-host-callout { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px;\n  flex: 1 0 100%; min-width: 0; padding: 8px 10px; border-radius: 7px; font-size: 12px;\n  overflow-wrap: anywhere; color: var(--foreground); background: var(--ir-soft); }\n.ir-host-callout > button { padding: 3px 8px; background: var(--ir-soft); }\n.ir-host-callout[data-tone=success] { background: color-mix(in srgb, #10b981 16%, var(--popover)); }\n.ir-host-callout[data-tone=warning] { background: color-mix(in srgb, #f59e0b 18%, var(--popover)); }\n\n.ir-update-chip, .ir-update-link { display: inline-flex; align-items: center; justify-content: center; gap: 5px; color: var(--primary); }\n.ir-update-chip { padding: 2px 8px; min-height: 25px; border-radius: 7px; font-size: 11.5px; font-weight: 600; white-space: nowrap; background: color-mix(in srgb, var(--primary) 10%, transparent); }\n.ir-update-chip svg:last-child { width: 10px; transform: rotate(-90deg); }\n.ir-updates { container-type: inline-size; }\n.ir-updates > .ir-section-title { margin: 0 0 6px; }\n.ir-update-check, .ir-update-links { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 8px; margin-top: 6px; }\n.ir-update-check .ir-setting-hint { min-width: 0; overflow-wrap: anywhere; }\n.ir-update-check .ir-update-link { margin-inline-start: auto; }\n.ir-update-link { padding: 3px; font-size: 11px; text-decoration: none; }\n.ir-update-brief { padding: 12px 16px 8px; border-radius: inherit; border-end-start-radius: 0; border-end-end-radius: 0; background: var(--ir-soft); }\n[data-offer=true] > .ir-update-brief { background: color-mix(in srgb, var(--primary) 8%, transparent); }\n.ir-update-top { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; gap: 10px; }\n.ir-update-glyph { display: grid; place-items: center; height: 32px; border-radius: 8px; color: var(--primary); background: color-mix(in srgb, var(--primary) 12%, transparent); }\n.ir-update-glyph svg { width: 18px; height: 18px; }\n.ir-update-top { overflow-wrap: anywhere; }\n.ir-update-top p { margin: 3px 0 0; }\n.ir-update-apply { min-height: 30px; padding: 4px 12px; border-radius: 7px; color: var(--primary-foreground); background: var(--primary); font-weight: 600; }\n.ir-update-apply:not(:disabled):hover { background: color-mix(in srgb, var(--primary) 85%, var(--foreground)); }\n.ir-update-summary, .ir-update-notes, .ir-update-guide { overflow-wrap: anywhere; font-size: 12px; margin: 9px 0 0; }\n.ir-update-notes p { white-space: pre-wrap; max-height: 12em; overflow: auto; }\n.ir-update-brief + .ir-setting-row { border-top: 1px solid var(--ir-line); }\n@container (max-width: 380px) { .ir-update-glyph { display: none; } .ir-update-top { grid-template-columns: minmax(0,1fr) auto; } }\n@container (max-width: 255px) { .ir-update-top { grid-template-columns: 1fr; } .ir-update-apply { justify-self: start; } }\n\n:host([data-irisrail-host=recovery]) { display: block; flex: none; margin: 4px var(--sidebar-content-inset, 8px) 6px; min-width: 0; }\n.ir-recovery-banner {\n  display: flex; align-items: center; gap: 7px; min-height: 32px; padding: 4px 6px 4px 9px;\n  border-radius: 8px; border: 1px solid color-mix(in srgb, #ef4444 26%, var(--ir-line));\n  background: color-mix(in srgb, #ef4444 7%, var(--popover));\n  color: var(--foreground); cursor: pointer;\n  transition: background var(--ir-ease), border-color var(--ir-ease);\n}\n.ir-recovery-banner:hover, .ir-recovery-banner[data-open=true] {\n  border-color: color-mix(in srgb, #ef4444 42%, var(--ir-line));\n  background: color-mix(in srgb, #ef4444 10%, var(--popover));\n}\n.ir-recovery-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: #ef4444; }\n.ir-recovery-summary {\n  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;\n  font-size: 12px; font-weight: 550; font-variant-numeric: tabular-nums;\n}\n.ir-recovery-toggle {\n  flex: none; padding: 2px 8px; min-height: 22px; border-radius: 6px; font-size: 11.5px; font-weight: 550;\n  white-space: nowrap; background: var(--popover); border: 1px solid var(--ir-line); color: var(--foreground);\n}\n.ir-recovery-toggle:not(:disabled):hover { background: var(--ir-soft); }\n\n.ir-recovery-panel {\n  --ir-panel-max-width: 420px; width: min(420px, calc(100vw - 16px)); max-height: min(82dvh, 620px);\n  padding: 0; overflow: hidden;\n}\n.ir-recovery-panel:popover-open { display: flex; flex-direction: column; }\n.ir-recovery-head {\n  flex: none; display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;\n  padding: 13px 14px 10px 16px; border-bottom: 1px solid var(--ir-line);\n}\n.ir-recovery-head-text { min-width: 0; display: grid; gap: 2px; }\n.ir-recovery-heading { font-size: 14px; font-weight: 600; line-height: 1.35; }\n.ir-recovery-meta { margin: 0; font-size: 11.5px; color: var(--ir-dim); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }\n.ir-recovery-close { border-radius: 7px; margin-top: -2px; }\n\n.ir-recovery-body {\n  flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 10px 14px;\n  scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--foreground) 30%, transparent) transparent;\n}\n.ir-recovery-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }\n.ir-recovery-section-label { font-size: 11.5px; font-weight: 600; color: var(--ir-dim); }\n.ir-recovery-link { padding: 2px 6px; font-size: 11.5px; color: var(--primary); font-weight: 550; }\n.ir-recovery-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 5px; }\n.ir-recovery-item {\n  display: grid; grid-template-columns: 16px minmax(0, 1fr); align-items: start; gap: 8px;\n  padding: 7px 9px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--border) 48%, transparent);\n  background: color-mix(in srgb, var(--ir-soft) 78%, transparent);\n}\n.ir-recovery-check { width: 15px; height: 15px; margin: 2px 0 0; accent-color: var(--primary); cursor: pointer; }\n.ir-recovery-check:disabled { cursor: default; opacity: .5; }\n.ir-recovery-item-body { min-width: 0; display: grid; gap: 3px; }\n.ir-recovery-item-top { display: flex; align-items: center; gap: 6px; min-width: 0; }\n.ir-recovery-title {\n  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;\n  text-align: start; font-size: 12.5px; font-weight: 550; line-height: 1.35; color: var(--foreground);\n}\n.ir-recovery-title:not(:disabled):hover { background: transparent; text-decoration: underline; text-underline-offset: 2px; }\n.ir-recovery-time { flex: none; font-size: 10.5px; color: var(--ir-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }\n.ir-recovery-outcome { flex: none; }\n.ir-recovery-item-meta { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-size: 11px; color: var(--ir-dim); }\n.ir-recovery-provider { flex: none; font-weight: 550; color: color-mix(in srgb, var(--foreground) 72%, transparent); }\n.ir-recovery-error { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ir-recovery-error[data-loading=true] { opacity: .72; }\n.ir-recovery-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 1px; }\n.ir-recovery-tags .ir-source[data-tone=low], .ir-recovery-outcome[data-tone=low] {\n  color: light-dark(#b45309, #fbbf24);\n  background: color-mix(in srgb, #f59e0b 16%, transparent);\n}\n\n.ir-recovery-earlier { margin-top: 10px; border-top: 1px solid var(--ir-line); padding-top: 8px; }\n.ir-recovery-earlier summary {\n  display: flex; align-items: center; gap: 5px; padding: 4px 2px; list-style: none; cursor: pointer;\n  font-size: 11.5px; font-weight: 550; color: var(--ir-dim); border-radius: 6px;\n}\n.ir-recovery-earlier summary::-webkit-details-marker { display: none; }\n.ir-recovery-earlier summary:is(:hover, :focus-visible) { background: var(--ir-soft); color: var(--foreground); }\n.ir-recovery-earlier summary:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }\n.ir-recovery-earlier summary svg { width: 12px; height: 12px; transform: rotate(-90deg); transition: transform var(--ir-ease); }\n.ir-recovery-earlier[open] summary svg { transform: none; }\n.ir-recovery-earlier .ir-recovery-list { margin-top: 6px; }\n\n.ir-recovery-done { display: grid; gap: 6px; justify-items: start; padding: 12px 4px; }\n.ir-recovery-done-title { margin: 0; font-size: 13px; font-weight: 600; }\n.ir-recovery-done-detail { margin: 0; font-size: 12px; color: var(--ir-dim); overflow-wrap: anywhere; }\n\n.ir-recovery-prompt {\n  flex: none; display: grid; gap: 7px; padding: 10px 14px; border-top: 1px solid var(--ir-line);\n  background: color-mix(in srgb, var(--ir-soft) 45%, transparent);\n}\n.ir-recovery-prompt-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }\n.ir-recovery-presets { padding: 2px; border-radius: 8px; }\n.ir-recovery-presets button { padding: 3px 8px; border-radius: 6px; font-size: 11px; }\n.ir-recovery-input {\n  width: 100%; min-height: 48px; max-height: 96px; field-sizing: content; resize: none; overflow-y: auto;\n  padding: 7px 9px; border-radius: 7px; border: 1px solid color-mix(in srgb, var(--border) 72%, transparent);\n  background: var(--popover); color: var(--foreground); font-size: 12px; line-height: 1.45;\n}\n.ir-recovery-input::placeholder { color: var(--ir-dim); }\n.ir-recovery-input:disabled { opacity: .6; cursor: default; }\n\n.ir-recovery-foot {\n  flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 10px;\n  padding: 10px 14px 12px; border-top: 1px solid var(--ir-line);\n}\n.ir-recovery-status { flex: 1 1 160px; min-width: 0; font-size: 11.5px; color: var(--ir-dim); overflow-wrap: anywhere; }\n.ir-recovery-status[data-tone=ok] { color: light-dark(#047857, #34d399); }\n.ir-recovery-status[data-tone=warning] { color: var(--destructive, #ef4444); }\n.ir-recovery-actions { display: flex; align-items: center; gap: 6px; margin-inline-start: auto; flex-wrap: wrap; }\n.ir-recovery-secondary {\n  min-height: 29px; padding: 4px 10px; border-radius: 7px; font-size: 12px; font-weight: 550;\n  border: 1px solid var(--ir-line); background: var(--ir-soft); color: var(--foreground);\n}\n.ir-recovery-primary {\n  min-height: 29px; padding: 4px 12px; border-radius: 7px; font-size: 12px; font-weight: 600;\n  background: var(--primary); color: var(--primary-foreground, var(--background));\n}\n.ir-recovery-primary:not(:disabled):hover { background: color-mix(in srgb, var(--primary) 85%, var(--foreground)); }\n:host([data-irisrail-host=relation-links]), :host([data-irisrail-host=task-preview]) {\n  display: block; min-width: 0; font: 400 12px/1.45 var(--font-sans, system-ui, sans-serif);\n  color: var(--secondary-label, var(--ir-dim));\n  --ir-wash-light: initial; --ir-wash-dark: initial; --ir-task-line: initial;\n  --ir-row-alpha: initial; --ir-task-alpha: initial;\n  --ir-rel-ink: light-dark(color-mix(in srgb, var(--foreground) 55%, var(--ir-dim)), var(--ir-dim));\n}\n.ir-rel-links { display: flex; align-items: center; flex-wrap: wrap; gap: 0 8px;\n  padding: 0 6px 2px var(--sidebar-row-content-inset, 9px); }\n.ir-rel-links:has(.ir-rel-list) { display: grid; grid-template-columns: minmax(0, 1fr); padding-inline-end: 8px; }\n.ir-rel-links .ir-rel-list { margin-inline: var(--ir-folder-list-indent, 4px) 0; }\n/* Folder rows in T3 use ps-9. Align the disclosure chevron to that title and\n   the child bar to the disclosure text, without indenting the composer list. */\n:host([data-irisrail-host=relation-links]) .ir-rel-links {\n  padding-inline-start: var(--ir-folder-content-inset, var(--sidebar-row-content-inset, 9px));\n}\n.ir-rel-link { border-radius: 4px; padding: 2px 3px; text-align: start; overflow-wrap: anywhere; }\n.ir-rel-links .ir-rel-link, .ir-preview-toggle { display: flex; flex-wrap: wrap; align-items: baseline; gap: 1px 8px; max-width: 100%; min-height: 21px; }\n.ir-rel-count { position: relative; padding-inline-start: 14px; white-space: nowrap; margin-inline-end: 2px; }\n.ir-rel-count::before {\n  content: \"\"; position: absolute; inset-inline-start: 2px; top: 50%; width: 5px; height: 5px;\n  border: solid currentColor; border-width: 0 1.3px 1.3px 0; translate: 0 -50%; transform: rotate(-45deg);\n}\n[aria-expanded=true] > .ir-rel-count::before { transform: rotate(45deg); }\n.ir-rel-badge, .ir-rel-status { font-size: 11px; white-space: nowrap; }\n.ir-rel-badge { color: color-mix(in srgb, var(--ir-state) 60%, var(--foreground)); font-weight: 500; font-variant-numeric: tabular-nums; }\n.ir-rel-status { color: var(--ir-dim); }\n.ir-rel-outcome { color: color-mix(in srgb, var(--ir-state) 45%, var(--ir-rel-ink)); }\n[data-group=history] .ir-rel-outcome { color: color-mix(in srgb, var(--ir-state) 30%, var(--ir-rel-ink)); }\n.ir-rel-list { min-inline-size: 0; margin: 1px 6px 5px var(--sidebar-row-content-inset, 12px); padding-inline-start: 5px; border-inline-start: 1px solid var(--ir-line); }\n.ir-rel-entry:not([data-history]) + .ir-rel-entry[data-history] { border-top: 1px solid var(--ir-line); margin-top: 3px; padding-top: 2px; }\n.ir-rel-entry { display: flex; align-items: center; min-width: 0; }\n.ir-rel-menu { border-radius: 10px; background: var(--ir-glass); backdrop-filter: blur(18px); }\n.ir-rel-menu hr { margin: 3px 5px; border: 0; border-top: 1px solid var(--ir-line); }\n.ir-rel-menu [data-action=delete] { color: var(--destructive, #c74943); }\n.ir-rel-item { position: relative; display: grid; grid-template-columns: 20px minmax(0, 1fr) max-content; align-items: center; gap: 6px; text-align: start; width: 100%; min-width: 0;\n  min-height: 26px; padding: 1px 4px; border-block: 2px solid transparent; border-radius: 6px; }\n.ir-rel-item:is([aria-current=true],:hover,:focus-visible) { background-color: var(--sidebar-row-hover, var(--ir-soft)); }\n:host([data-irisrail-host=relation-links]) .ir-rel-item[aria-current=true]:is(:not([data-group=chats]),[data-status]) {\n  --ir-wash-weight: .55;\n  background-color: var(--sidebar-row-active, var(--ir-soft));\n  box-shadow: inset 0 0 0 1px light-dark(color-mix(in srgb, var(--sidebar-border, var(--border)) 70%, transparent), transparent);\n}\n:host([data-task-tint]) .ir-rel-item[data-status] {\n  --ir-tint-scale: var(--ir-task-tint-scale, 1);\n  background-image: var(--ir-state-gradient);\n  background-clip: padding-box;\n}\n:host([data-task-stripe]) .ir-rel-item[data-status]::before {\n  content: \"\"; position: absolute; pointer-events: none; inset: 3px auto 3px 0; width: 2px;\n  border-radius: 2px; background: var(--ir-task-line, oklch(from var(--ir-state) l c h / min(1, var(--ir-task-stripe-scale, 1))));\n}\n.ir-rel-item[data-group=chats] { grid-template-columns: 20px minmax(0, 1fr) 10px; }\n.ir-reply-dot { justify-self: center; width: 6px; height: 6px; border-radius: 50%; background: var(--color-emerald-500, #10b981); }\n:is([data-unread-reply], [data-group=results], [data-group=failure]) .ir-rel-title { font-weight: 600; }\n.ir-rel-mark { display: inline-grid; place-items: center; position: relative; flex: 0 0 20px; height: 18px; }\n.ir-rel-mark svg, .ir-rel-mark[data-brand]::before { width: 1em; height: 1em; }\n.ir-rel-item[data-group=chats] .ir-rel-mark svg { width: 14px; height: 14px; }\n.ir-rel-mark[data-brand]::before { content: \"\"; background: center / contain no-repeat; }\n.ir-rel-mark[data-brand=codex]::before { background-color: var(--foreground); mask: url(\"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjEwMCAxMDAgNDExIDQxMSI+PHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBkPSJNMjUyLjc5NCAxMDguODAyQzI4OS4xOTEgOTkuMDQ4NCAzMjYuMjY1IDExMC4zMDUgMzUxLjE0OCAxMzUuMTM1QzM4NS4xMTMgMTI2LjA3MiA0MjIuODUgMTM0Ljg2MiA0NDkuNDkyIDE2MS41MDVDNDc2LjEzNiAxODguMTQ5IDQ4NC45MjUgMjI1Ljg4OCA0NzUuODYyIDI1OS44NVYyNTkuODU0QzUwMC42OTYgMjg0LjczNSA1MTEuOTUgMzIxLjgxIDUwMi4xOTggMzU4LjIwN0M0OTIuNDQ3IDM5NC42MDIgNDY0LjE2MSA0MjEuMDg0IDQzMC4yMTUgNDMwLjIxN0M0MjEuMDgzIDQ2NC4xNjIgMzk0LjYwMyA0OTIuNDQ4IDM1OC4yMDYgNTAyLjE5OUMzMjEuODEyIDUxMS45NTEgMjg0LjczNCA1MDAuNjkzIDI1OS44NTIgNDc1Ljg2NEMyMjUuODg3IDQ4NC45MjcgMTg4LjE1IDQ3Ni4xMzcgMTYxLjUwNyA0NDkuNDk1QzEzNC44NjQgNDIyLjg1MSAxMjYuMDczIDM4NS4xMTEgMTM1LjEzNiAzNTEuMTQ5QzExMC4zMDQgMzI2LjI2NiA5OS4wNDk2IDI4OS4xOTIgMTA4LjgwMSAyNTIuNzk1QzExOC41NTIgMjE2LjQgMTQ2Ljg0IDE4OS45MTggMTgwLjc4NCAxODAuNzg1QzE4OS45MTcgMTQ2Ljg0MSAyMTYuMzk2IDExOC41NTMgMjUyLjc5NCAxMDguODAyWk0zNzQuMjkyIDQwNy4xNDVDMzc0LjI5MiA0MTEuMjcxIDM3Mi4wOTIgNDE1LjA4NiAzNjguNTE3IDQxNy4xNDhMMjgzLjcyMyA0NjYuMTAyQzMwMi40ODcgNDgwLjU4NSAzMjcuNTU1IDQ4Ni40NTkgMzUyLjIxNyA0NzkuODUyQzM4Ni45OTcgNDcwLjUzMiA0MTAuMDY4IDQzOS4zMTIgNDEwLjU1NSA0MDUuMDA2VjMxNy43MTdDNDEwLjU1NSAzMTUuMDggNDA5LjEyNSAzMTIuNjIxIDQwNi44NDMgMzExLjMwM0wzNzQuMjkyIDI5Mi41MDlWNDA3LjE0NVpNMjUxLjg2OCA0MTUuODk3QzI0OC4yOTYgNDE3Ljk1OSAyNDMuODkzIDQxNy45NTkgMjQwLjMxNyA0MTUuODk3TDE1NS41MjYgMzY2Ljk0MkMxNTIuMzY2IDM5MC40MzYgMTU5LjgxMSA0MTUuMDggMTc3Ljg2NiA0MzMuMTM2SDE3Ny44NjNDMjAzLjMyNSA0NTguNTk0IDI0MS44OTYgNDYyLjk2MiAyNzEuODUgNDQ2LjIzMkwzNDcuNDQ5IDQwMi41ODZDMzQ5LjczNSA0MDEuMjY4IDM1MS4xNDggMzk4LjggMzUxLjE0OCAzOTYuMTYzVjM1OC41NzlMMjUxLjg2OCA0MTUuODk3Wk0zNjguNjAyIDIyMC42MjhDMzY2LjMxOSAyMTkuMzA5IDM2My40NzQgMjE5LjMxOCAzNjEuMTkxIDIyMC42MzdMMzI4LjY0MSAyMzkuNDMxTDQyNy45MjEgMjk2Ljc0OUM0MzEuNDk2IDI5OC44MTEgNDMzLjY5NyAzMDIuNjI3IDQzMy42OTcgMzA2Ljc1MlY0MDQuNjYxQzQ1NS42MjIgMzk1LjY1NCA0NzMuMjQ0IDM3Ni44ODEgNDc5Ljg1MSAzNTIuMjE4QzQ4OS4xNjkgMzE3LjQ0MiA0NzMuNjY4IDI4MS44NSA0NDQuMjAxIDI2NC4yNzRMMzY4LjYwMiAyMjAuNjI4Wk0xNzcuMzAzIDIwNi4zNEMxNTUuMzc3IDIxNS4zNDggMTM3Ljc1NiAyMzQuMTIyIDEzMS4xNDggMjU4Ljc4M0MxMjEuODMyIDI5My41NjEgMTM3LjMzMSAzMjkuMTUzIDE2Ni43OTkgMzQ2LjcyN0wyNDIuMzk4IDM5MC4zNzNDMjQ0LjY4IDM5MS42OTIgMjQ3LjUyNSAzOTEuNjg0IDI0OS44MDcgMzkwLjM2NkwyODIuMzU3IDM3MS41NzJMMTgzLjA3OCAzMTQuMjUzQzE3OS41MDQgMzEyLjE4OSAxNzcuMzAzIDMwOC4zNzUgMTc3LjMwMyAzMDQuMjUxVjIwNi4zNFpNMjU5Ljg0OSAyNzkuMTQ1VjMzMS44NThMMzA1LjUgMzU4LjIxM0wzNTEuMTUgMzMxLjg1OFYyNzkuMTQ1TDMwNS41IDI1Mi43ODlMMjU5Ljg0OSAyNzkuMTQ1Wk0zMjcuMjc2IDE0NC45QzMwOC41MTIgMTMwLjQxOCAyODMuNDQ1IDEyNC41NDMgMjU4Ljc4MiAxMzEuMTVDMjI0LjAwMiAxNDAuNDcxIDIwMC45MzEgMTcxLjY5MSAyMDAuNDQ1IDIwNS45OTVWMjkzLjI4NkMyMDAuNDQ1IDI5NS45MjMgMjAxLjg3NSAyOTguMzgxIDIwNC4xNTggMjk5LjdMMjM2LjcwNyAzMTguNDkzVjIwMy44NTZDMjM2LjcwNyAxOTkuNzMxIDIzOC45MDkgMTk1LjkxNiAyNDIuNDgzIDE5My44NTNMMzI3LjI3NiAxNDQuOVpNNDMzLjEzNyAxNzcuODY3QzQwNy42NzUgMTUyLjQwNyAzNjkuMTAzIDE0OC4wMzggMzM5LjE0OSAxNjQuNzY5TDI2My41NSAyMDguNDE1QzI2MS4yNjUgMjA5LjczNCAyNTkuODUyIDIxMi4yMDIgMjU5Ljg1MiAyMTQuODM4VjI1Mi40MjNMMzU5LjEzMiAxOTUuMTA1QzM2Mi43MDMgMTkzLjA0MSAzNjcuMTA4IDE5My4wNDEgMzcwLjY4MiAxOTUuMTA1TDQ1NS40NzMgMjQ0LjA2QzQ1OC42MzUgMjIwLjU2NyA0NTEuMTg5IDE5NS45MjIgNDMzLjEzNSAxNzcuODY3SDQzMy4xMzdaIi8+PC9zdmc+Cg==\") center / contain no-repeat; }\n.ir-rel-mark[data-brand=antigravity]::before { background-image: url(\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAQAElEQVR4nOx9CbhsVXXmWvucqst7AmpQwDmoDUgQpTtGmcRIBEHhAwxEMRpCjEOa2NoK7/Hw02drGGSUJE3brdGOHe2gaaLSUdMmxAAyPhklpuOswYHG/sLorTp776z/X+vUvQY1DHeoe9/deqnp1Kl6tdZew7/+tU6StbVVryRra6teawqwla81BdjK15oCbOWrla1o3XHB0/doyvCANJanSSc7aLa/WZ2RonfION0hpd7WZLlq3Xk3f162kqWyytftH3rGS+o4H6s5HdaM66M1N9WELzpWSblW7cwIdmq3glvha/7c55siF8/m2T995Adu/aGs0rUqFeDbFz1xXcrbnpyynKgm9JQhUKmJwsWfVgg7Zbsdi5oyVM0azwuVIJmi1M5ew/NFLzYF2rTuw9d8XVbZWnUK8K2Ld3+FlnSmjMvjG+zsYv/EkQkU93P127EdaEqho2LCTRXWwJ6rkhvRXOx4e81ukr1GBSlUIDFXceE9dw/e8dhPXnGXrJK1ahTg6xc/+1F1MP6QjPSl2hXBrtdSadqxwxsTvmQIv9rjVJMJ2IRLq1DHiYphFsEFnU34cBF2jOI8Zi1qp0qlyPLNLOm4R/zpVV+UVbBWRRbwpf+913NnB/XWcUkvzUlrSal2VWquardaXa6pmuBMtqnWJLhfqtrrYqbeVMVsgR1n7zV9MLWxcyiO8cf2vG0V0yB7X9Kn2KMrfvSrz/tdWQVrxSvAl/9y71+sST9rVvqxFGKF8BsTJm7VrDbvFyhDqU0pqSk4JptEcZwpQ8GxJmEKHvscAq/Y7/aaeRC7H3+NiV5wDB+/595f3eetssLXilaAL35u731mVf5PTml9B8Fjl3NXw9qbEMWEbTu92C53wUulkohbBgi6QAlMQUyJTNj4g4WwW2iG/TyVlsPcPxWkVwZ/r0UO75o9et+TZQWvFRsDbLl0n6fX0l1lQdv28NmWv1fuYUbwAj9eG0T+JnVFtD+q0mYEeoz8zcfTvzMWSIgF8NiE3thx6umgIoDEuZRZRKVtaMzUMDuwwxgj2NP2zAkzf3blR2UFrhWpAJddtv+jm9HoWhPCkyEsM+xVEPAVCA9CrQj6LOoXpntQiqaLgNAi+zQriAQ8+jcBtwgORx44th2VRF3wkQZakCjmQ/i44D2wGVACZgtqZqazkOGQ9Rd/4UpZYWtluoCS/8RM+5MzfL2Z67GJo9PWNmYLE17GJt6xNAj8BH5fzPwXuANt49ZkVuEWEPwl3s90DY2dp3FXInGLILKx6A+mP8H02+fDdSQEj/ifWQ+V1l686O4jnruTrLC14qDgSy/f703jXA7CPofttR1p+1AQ2EtmqM5QDs6e8mlgsZHWKQM8gDq1tSwBRqNRyNXeZP9p0sDiAcVOt2OZCZqc6ecR+eEBIwJEgBYrmJrYR9gXwCkSPlZlhySD99uRh8sKWivKBXzm8v1+oSnNVSakgUIWELBJsvSm3cw+c3i7NRNuOT6AHyG6Z767SLgC5Pt0EwCEzJ83hvqlcdam81gCmgQXQB8/TvY6XAFjC7qBhFygII2AWtj7CxWHamCKd/J2n7zsD2SFrBWjABdddEzzyCfcfpXZ6z0Fib35cCJ1kL7taqJ+UIrO9rEFdyGwwrhgTAi4wr+bsIgEQsCtxwUmeNYFCAXDvw8yj3c/DxTRtn0DZYLQsf1z8QAQsQL2vj3fwExQCXSUmvTM9f/rb74jK2CtGBew7on//w2jkvaE4C0flzRCCofVmlCJ2FoiaEJGaKbunBPdQaJLQLAD841UEOm8uQZoh7kBpIqGFpgczU3YYysBKC2+RRHY3gIUEL5GUoIlgVOw+MFOmuw16F8suhL7DsOc63n2+BhZAWtFWIBPXHXQTjk3N0vO23GfM+VTRv72splyz9GJ5xeYeSHub7uyKNI6yM8AgyZbdm8R/QC6M0akb6khYOJCV6F0DWZBWsC+Y1cKaJYJXZsxwkXsfksFgRxg9wNORjqYCRshwoB1EKIE0hy97Scu/axM+VoRWUAng3daVL5ttijf/hDt13FpZFztz/z3yAzxyFI4wLqAb/F4bFH6yKzDSAdlVDxDGCFTaOy5Oqg4VwF4xKi/QdZAFLEmOwZBIm7NBlRFgE8E0Xa9w8yZgBNBJ1gVgk/MEkwd7HXTzwYPzqmbp//3bWTK10evfPHP20b7Lz0ea0ISFOzghYniFaR6cMMNIdxsimF7t5ikYZPtcWsRP1E9Hos/QkZCbBc2AudU5BHiaSNhP7HzwLxofG5x04/sQgj9MD9wqTMXkMgVJXyB6KO77+/yrdO+/PWbZIrX1GuoGel35zwwy9yaNbZdWWzHpkEZ19YUoRXs6nHx3TqbB9V2u3SWuI8t5x/BUrAWgN07b7fbe0ZlILAk3cDSP5xPYDEMO+Bxg9Ilh48DF7DqcbLPN8GnxotGsASIH5QFJk8AEFzgNRaVoHz6tluO2WMoU7ymOgj88OVH7Gau+WhkWURcCoJwpn/YpRBCMT9gwiGzB45XILfioLD5fK/rm00wZ4Bw0DY8gj/4eoSQsAt2v0UWQaDfwf6Ck6OqaAfCmCcgPdnzTooa0WDhYyICNAjVY0+hLSk0KOavnvCk+x7/cpFb/1imdE21Aozb5g0I6iqTvgbYDjEZR/0J1ADhqRUpHP7H2q1IE0dhlyJQbG3H5wyYKKEsZFkAwCCTVG6FypSgRPZjQNoZ+WNLTWgZE9it+RygwQ1PWsy2QNwgmZhC2Hs72+74Gi3BIeQHDdJD5o32nVE2nloFmNos4AOXH7FdTcNv2EZbR8mjnFsc/jHbCv9dkP+j9AfejwE7ntcht8eOBhLYJQi4tID1LEMYVAeGmqwsEiGlaxC1W0bQQsUs8k+jogOTXEsmUNYh3oPIfxwAUM5pyM8EgMTaIWqJ/EMmYOEisgRYKOgGapGmQOng7S/5zFTWCabWAozSzG/Yj7y+0HDb78nd7cGXOVumewzKuDQCr8pdjl3d1ajuQQ9Q5EFcCEEzXEtmOJAHpEovDmNgCjEwcbbI8QpxfwBApIPgUxATJhM4cIaR7ewBviSMPfISdYi4wY7ne0wJ+JI7CTvsdXb0mgI8mGWO9/U5I2GHDBqm/IgBKiP1iF2ZeDUo/gtlVih8h+4h/JpYEqB9DmAIicAAcjGlQJHH/D9/hIYF3hy+38y+CbypiPoh1EJP0eBTEE9o40wCFhISy4O4jwAD9WX6B/KQXB0tRjjizqMO2mH7i//qDpmyNZUKcMHVLz+g6/RpyLWVFTmBItTiPyfZPEy5CNlBGZT7zuJB2418jWrQ0QLgPkAhZXaOoK8wCRSU8Fg8Ml0ATGy727PiglpxB78CX99ZRtjQBBUzA22akMbwOmL/6p9eGUtQ7lACuBcYqswgph3Xdb9up36vTNmaSgWw4Oy3slf0yMrJXod1KID1u8YtAzN9CBSYfMsgfgTsv3poo0jZ7ByG/FE5EApAxDDTMPs4tJhrgN8vqPKZZpj8rNLE8EJBJEXa1yJjQFGZT9AXINZnBRJKNbYPblF4gA40hZYACQo+PCVgDxn68VqZQgWYuiDwvEuPf1QZ1u9x12d1UCfjt2wY++MW1qB2ZH8yzGZRGHEBIoOe2WuvUSVQ6UOJF8d0iOBJ6aiNFXkGxPTs/phBnG1TE34hpCOtKUWL4039TKZqWxjZAFQPloPwL19HjFCcYtpWFokYEDoTEeedCxTti73k8RdfcrlM0Zo6C1Bm0iu7XLlLweQuhYImvCrCTaX0tSBowSubC8CGhJMuUApG3uoJuecHrAUQrwdKn5z+xeKdvb/N7kQgRDcclQEnLYzleXwDrEWidskgFwYcCeXEIBsgjBwQZDDcALloeISWcASSA1gIZJQJbmCqFGDqkEAz1SdksnkQcg3NFRsCyGgbeH9r4dZAkJyNu4F2RAMbMcTP/xL3q0XphvDZcSMZWv6erB7Uyqw5grHF7rN1aFXfGQsf7DXhn6GLhhPYc3zdnh81A3vfoOLPagkVzxk6aFmlfa79jSxWyPa8IZKGOA8Q8wNltOdaoIisExS8374TagrVUUgoylG3HX74epmiNVUW4IzLTnhWZyXfSmgXvhNFPcusgddzbykDLtB3EdYFq9e3M/r5CMsqk/TETAHFXpaGmSOijtAyhENOX7D/EWZ4+tZhxxbAuQJkhx4lJzggU4vqoE4HmkGWIflA8CkoJGvgUs4SSeo0pBbAE2rOGSXnxOfti8+UYTraPvJ/yJSsqVIA2zGvQt6fvXgDYTLZqjT9ZhEsbyueCjLkLplkMGQFCsoXbThDM/zXXQMTNyKAwAK0jODLGdtZ1jAyqAlUcJh3CLj4a0gi2uoMD4QeaCMBhWzA4l82S5MV+f+AfQWZeT/jxMQuBIeTNXnaqE5Wayr1Dsug4TUFuP8CIeey9GvZsmxsJbjazJy/rV7t4561TYl+PcgaX92PQUxQ0BIkvRNHnq7E8Bn6M2mDIwd4jLgxEdVLLC0A3TOBi29ilvghcGaSibUHtAojFCEUaSJuQUgIwSOZLAYlMnOAKUBcYLue6WJ2cgJPQkcBNSz7fe2IV+z01E9+9PsyBWtqFODUv/33B5hwd+x6+q24Jche7gXzB25ArGynMPUoBdtrpG1XYvbI1ZuoCzhNlBgilQGgDvEE27UQLyBblhEMVEjVwzQzNybLBh0j9jm0Oybowm8HcLewmoREEbhAG8hEzZ22pIAAJXSb5TgAmgqql6sT6oaF1ecWNPLh4Eg76ftkCtb0WABNx3Tmz5nmiRDtg39nqZVKgGY9YAJI7iDMvl7vlqGK1/NZIOoIv9kmJYhrcmioJ2DxkOtFfEGiYIOiDoqKJZoAveSE5gJL6hMLPzTmGbGA6UILbFkIP2qYeCsVtsCem8xSI9xFi6JEgiolEFIrPyyjDAm1zEfJmgL8+DLU7mXw6R36sqr7d+xl+H77eenrq3P3oRiK35I7k4qhvvtB9M4EbYHIIiSz7WyRuO1XEjktBrANmyxZILaAmMFwPgVQ1DJM9DDCc0qAQZ3zRHA/9UAwgAQoJtLGzNgBhYJiwh8QCmZJET0HwAXIJbT4tY5RFDLhj5EjaHruLcccv/OeH/vQ92SZ11QowIZL37K/Wd7HeN9eQwYPzD3A+q6jOwiTj7CfUAx3qWcA9qMDc4WCoA6HzQlLALgHNE+D5qAt1dI9cProHNgpCrROuZthGFjWzaR61gxhmqAtyBOPLbP6D+WccWGG0KAcWAvr1Rn0UtaHUTuw7wN3AFyAISi0oXWKMpSE7sQQwkPthB+UZV5ToQBjTYcz1SttAEDI+227Fk/T8GMzDawM3cQqsnbcgGANHDdpXgB+usbLAHYexOCE7akMA8JCVrczM16iuQPoHJs/GfbD2lg6WLsO4SVRR3LKKUAGfcIGA3AIUDRqlTtfhyggmbIOaBFSCNzTwxbWgD1rpoAZ4S0HDCjB7ZIOkzUF8GVAz9GCPmtxfAAAEABJREFU3B+7memep4AkVyL6J06PFLDlLYsCIHmQCI64i3EB+3iQKiLp6wpTQ9v9jTowl3gm0MpglfHOxLrR0MN3Myx5lBMDOpC+GiANRQwRtkegomZ1PjCifwA8EHLmpJGWbUKd2Rj8nJ4hwEmY27FPNPgI57Qc1AJGEXYqw6LkA759zJvXPelj590ny7iWXQFOvPSU3c3kP8Xz/4YKQMYtBI4dTd+bWKWBGLw0nHhrlsGTeNKCkgeCygKQ7TIL3+x1kjjh1HOY/+KkLbKGWBVi0o5GEQsRBshA7QxAAM0NILUDFk1uICBgBH4NTT7VCmchHNTJTJPqLJpKmrEdBkvTsT0ZWMEInYvFaWbOU8J3boa3DfNBdpJLZBnXsiuACe4wMn0h0NoyuifcT/MPc99wlyErgAkvxPLCUiANx17KYF3AFSgzBbKFePKWpF62itAMBD8AFJBSSSNAoYc5XybNUDlOACAE0T4I2sneLWmAEfgpaggljs/8PrMAhuhzCBzUYBiTstTCNSBeAInRUoQWDqKhA3uRbO0KYHj+ITT5kfYBVIOgPc3rKd0tf1gEWuaDmf8jNUMFsOO+bn3yA/Iu7WMCFnGUrd2UfnR2wh4QNhay+RN5A+r4MBBGfBmcovO+IYDRQKII+cDWd5kQkRWKoKVWb3Ba+sB5Q8qhQ96YFAoKAIp1ZUXPAfuOlOgUjM9BssxrWcvBr/3U5vVW/bvDhJ2Y9lWPA5DS0RIUNm/A1BMUQmnX9mIpHXH+ynSxNGwMLWD8FYL5zhIAX5CVwIbMDi/xmZ2AyNnjzzoiWkrB5rEKIUu4hJAGnBjE5BGzB+BMKsjoLQGljKjBbMxIaY9g9l1lLSlAiQhMY7sV0MbMNGWUndC14CWjNqMshBJy57XMkvf95Q9t/rIs01pWC5CH7UFouUEw1wM/gH6rR/oM7HIIWeqw0jWw5As3YQHZuPFdj8dWlfMacSIlLMFXe3aAOMEet0zyWRUGE8SqevAdUIPCHJ2WBQJFfAjQzvYoJkgMCkeJIBJ1N8Ie8zYNyPZhScjOMeOkQWYAg0TwgMWkQYMYwBTCMAVS2QaNp4qC4hYUp8IKbKUKUNMhHvh5DEAXwOAuHpd4XN3Pi+9FloY5xku8TgCwBwQR7Fmmg3wNUJ8pRWai4O16BIdpL8AlVAyVYFwfDKKWsb739rFtWLexbIKE8QqghzMFxIXLn86RP8vtM9oSTPbm7wEuIEZg1pCcIErQOXnqCGvBOTaJMYn5o1+xk/2hLNNaVj6ABXiHw69D2Kzt219nuTXuI8+vqP1XjwcAy1jdXtERBKAVwCwLRVbT93hhEGVi4noWx80QS+BxZcAUEnUBUxJLBWdYuDUjjc/iMfY55r1TypYLdNjd4ACYOMd1KONmoMji8VpNAwsrwC1o+d6x8nXhcw1em5HObpH8gUMAjsLYnAX5BFZDwHF4bZTwPjumndn/U69937JxBJbNArz602ftZf7+cQzyfOdXpE/0srQCyPkTIVgAQYX8GuzggQu8cAoYi0Zk5mXnCCSf7uUFo+xN4SRrFU77sE3LQNBwGbA24SgaFhEBBqDvPAbGRWUxikS4QeIAH5Eq1Q71xQRcgD7J2aAtcQtMnVCHiElj90kTAIicVJqZwbS0KIgGsjmJ8QtlmbKBZVOAcWkOK8H0IcDDXZ/8Fi1dLARZPNAx7ye6h51fOJipCep1cso4WBxsFEVxkHUB99XCEA9Bn3ozZyLxC+3eqOgBmMtkCyMLQI7P8h28takbAk/k7igYoPPMysAmtMyKUSagYK+nAfOI7Px/M1qDTu392XvMIOzqgBFxAGqaio8p5XybmDuXli0dXDYFMFP/YmG5d8Cijfv7SPtC2KwCFgaGQhI3hz22hF7B9gF/W6J0jFyfrdygCKMKyMJew2mPYpkDf3iiRk0NbWDNB8QR5wAPnDVgcUPOrETZJyWSBEgrqhJTIoWl54b5vY8qAD8dCkUNbMQnT/LkyRWR342DioBbYKqJVx1xy47j8iJZprUsaeAxF53xyDLc9gce5Q8C1UsBAg24GZHWYVcDEJI+OyiBACIFzO46MPKlcvc7p5+dH+wCUBL8i7sFniOoolAMzn9Baxd/BOQRJAdQytV7iZOziREUZq8YAhpGOufIQyEshW4hj1RAAyDEK4MYPGuqDWiLqR+dm78OpjDTxpbnG3u3Uir7vfz8V/+dLPFaFgvQzWx3UO2BnhC+m/9hZfcPzLYpAIGUCAALtx4COXVqL0h7QtiYwR2j/uK8AKC3jUS+3zCW4JAn8oLZzS+OKXDIH0sD5B+23ncM6IcugXUIzAeKOZHS2wEUiiFkFIIauiQFSji0+2hjN1BBkVH46AhvNgUA5MUH8/9tdrCRtkdpMqxsgDhg61AA270Hg3HvuD6E1vI2fLeDOg4IcZ95zAXT6ameU7Xt18zBAaieUhXyvhrO8QOkk8ASyi7vktgN4MQ8Yn4eF0QXTyLg61BhRTNH13nlUDkAjFGCOtvcg7sWlUNWdYXdQwOzWuMgrhH9M/yaytaw8ZAwpJ0YfAJS06B0UDEGhcxpul+WZUgHlyUNtLLvwVHZ8wAwtzThUALQuT0e4AAHDwzLwJWFytB4Pw7jhIHE+2KSc+slWVqKBmBSYs2vgx9u1QXNsrLJhpVGteohcf8Kj64tx0cVMoeSBXNNYtsAqvtO69aO3GHla2NL8TqJ1JKpIAEp4AtkEOD1MejoyVLGFlT0GYy7YZppqWJQzc2BtCg+zex/we/+xYws8VpyC3D4xz+4u0XeT6DfZsTfgz3qAmUXBn7kxtvA0IfrHcFUAMVoUMC7tQnuYO8yGoIuvsvRkev1A6cIqqOCGuaf+D3YY4kBISxHk2q4GQL49ONCCqlPkxzYfZSYYbcgvIYnKHyTTxtHUNIScsLn8KsQglJaHwQtjPpBRzIFHrLg3fnEC1irJs8YcrGvfblLZQnXkiuA5f4vikCOplUC6SPPP8rBNdwCyRw5drzTwvjjQfiO+Km7hj4TSG10ELc0/QzZJ0bOewpAAxLPwsQhYuf9es5eWV2E2clJozHd6Xwd1TSRQtaqD4LIHBlevUEV3gPTJxHQQFVZObBikb02QCbpdERPGSs4iChPJ/FUEefEACu6gdWtAMh5+1IvwB4Xdm/W+Ve9+tdG2zcDvxjkNKhe2VPWA7iTE2gfnN4XSqIheJL7fG4AEjzQw4qn5w4S8RmWbJW8nUgMixsMITOwbzysEkMIkC1g9oCiR8ArBc4AZJqqbA0mk6gj8lQYWTgITQuVECXA76PghT6izD6GyiDRNAd1gbfLEq4lTQMP/YsLZro7d/yB/egz/Y73wI+7vRLxo2AHXqyvLVm/tBRe5xcRrx3AfOcoCTt324s/ZO3ApHZuysWxPboDZdYf5H/SyNnU41NipO8qgBMhkMgO4riCgETXQV+qYhjpHYvOSW6qdy96xxEgLG9RQfWQuQ5Zg/aY1UCGspMGOIybGjj3SYb17l3fePpht8sSrSW1AKO7djrA/tkzLIKUNvh4PWs3IGH8dCFsZt7VLYMG7VvC/FvgqMRlgQx657+neTVF1O8wjgRVrLcIXtSrXpL3sf8+MDo6yDT2bXR5E+4tbBpXzoqH54aLIauQMKH6AALGFSj0SBDO2TkszlJHg2vn/eiIIkhZ9ggB/oYKzYjGikplW1iB/ylLtJZUASxeOpjWsrgvF/r3YPcQ2mWqF1F95Pxk5qQ5BnAfN2BfEscJtE+c+FHqnOknV6D65L4giMBN83nvKkjiE2Xo5ZlOak8aDV4PLIGy8p+9dkg2oDAeIG2UkBF7zon3kVVADEEIG7D3EKEkKpPebELGMGZbAKISgEQcQZd5MYqmaVavAlj6dwjbb2Dyq8Zu7hk8jZdxnd/v5hwCyl7/92CRFqD6ENgUbBti+qRz135SkPKqUP6AwI8PdGQIVv2fXHzAmESox6k/Gn2EGhPnSeCOQ5RcRUZ6DhA3ZI4xoOPEMcwQYFcyWMUo89rruPSYKycnWLVUh7jggATf2NJANKEkmiYkmnqw+BT7KkuwliwGOODDf/a4qsOv+URNB30oxD4LIPzeVg/Pm9i9seNZNXOmUK29Kwh3QNJf8t8su/DdoqdoEZMw3/i1w9r3GRo0AFf/ILjoVkPZG+AxQQolYFgJ348tTpAgEaFABTBUl/mJMxOysw5YUNLq1ylDxk/VJZyc+rjBy1ssbieHkmktLOU86NTNz1qSy9ItmQUwgOfw/tIOGuncRIDc7RzVFMFeG1WXcAXeHha5foq0K80Jn4pUSbqgBYi6AE14KISPefSJ4Dyhzw6iNpSYLMbFKmHhsT6GpvpIOG52nKXhlBBgTDGzRH32hNNNcgyRTCwtIV3hcDqUi8g4rkFEZqThDoIwOCcIOMvdLEsFSWRJFGDpkMDUHMLUjoFdIHqIqTO4fG0UdFKfyvUBofQwby/8Gt3AZPlw/Ffy671JBIeoyTorUMn+DQCAxyV/rC4vn+7t9zRmins9iNRv9cwd9kF9GHiWGAfIa8uJP3ZmoKex3rxCQ26KwLi/4zWr8J5obgXyx1sniTjC2DhABBJK4lCJX5ElWkviAva46KLh9vdu/wPzkkOafgoVVb+k3mcV5nziEhgbBP2bHHp3A+KpXNC7+lkAwf1j94Xb+OpBHzd7XN3Dh7z2UYJ7WGdx68TjOmc4oHx/GFbEP0n7FlT1XJKP4/oE3phGLNFTQ566RAhbSUBDMMGqBwvgNS5l6Q0obdx6h0ORdVmfsnnzv7lTFnktiQXYbvaRB5pwhvTzAHq6wO/VIVzi+rmdw/XhGYuXf3vhi84Fir2r4Co+L9bLvb1iUIR+lSBCsn4swVtP/RC932n693cm8WvtGTRperW4tx4ROoR3iPeBUMiZBH3RySfU+sQKn2Zm+EK2vzGtRSN+/WlNY9Yp3BqMoQ6wFA4L06J0pI5xWDXqDnpvIwfLEqwliQGs5H2IB3etC5SlWo8Fau5TuNQHetwLfermibv2Y95dEXqqV/D/PViMrR1TQ0neqN7/bY+vM5l+3p663H76rw0GM9+68j/q/VqynvPu+iQ71RMNr/sle++B5uP3t+Rie4cRa1wkSoJCAulz7geH1wDRa9TTvhSYRPY8loFEEz1HxZ2Fdx0zKElhI0oPK9O6GOQIksjHZZHX0iiADA6D8MnKCwjX/X3crx7xs8GjttGj7QHixO/3wq8hfHGLEPP8e+Mdwici9GWrv7x7dvRPn7l18453P5Dvee3b9Nt2gz+MdeVMv31PHz3HPvNEE+XLNaJGzxG8skxCGMrDSCiaqCeIhxVsOorJo8hSxxgfJ2xaZCicffy1ki9Q+suVZZ9tUGVJWEKLHgPs/Ud/u0fK9Vq/wE4bETqbNXzcW58NAP6NHT0x+TlJlNP4mKhf+SnCL9xN0I2bzKCetmXDI/5cFnDtf1rdtTbjt9t3eZl6hMgYwOMDZ+lxsZYAABAASURBVI4mDyOdoMa00fuOJboAengYVytE9bHx97FrOJGbWGIQLi96i+Lzwe/dtMvVsohr0S2Ahcov8UIPGzcI26I+z/AIJjXAn6BpODpIV8AYXd2Ee3lVadJ9NpAHdr7rPbYj6rJ5y4bhuaIzCw6iXL5J/6/d/PrzThtf2DTpIzWXnZMXCNhEzg4kpyozWggvxSsVNpFxohGRVcrkiaB4HVM7NrM7twWbhOkhz53MdcqiKsCiB4HmNw/jxZu9bi/Ot1Rn9aD4o8MyAXuKY/bOBkoO8RaHWPy6AW0wazn9I2oJUITma/ajHrhlwzbn9Nd5XKx11abBFVruenZq9dM07CViTwaIHseUsAs+nyppf02pjD4FdQVnR1JKkTMklItBMsGQU0W/Iwkl2r5YFnktqgvY879dtZOFSV/xHdzyOjypTgI9YOzVsQGhwP3anG3s7kAC8SVBrYupYGRXcHnqZ/+/dPa+O495oH5+Ide+p49PNSvwDpgAyp4ziD09lKCmBGVF+nkEOkdonyCCUI/AOHlR4qaEY0yca7Ln72/Y4TuySGtRLYD94w8nSIqGjxKesXrJlu3XRSc1gZ4PMFfwmcvxK327RAAoUUVjMPZXd62bOXI5hI/1hVMGv2ew3Vt9Ig1LgN5rSCDJU0dONKGo/WKjEpeeZZTI3ge3ABEekj4Ey9DReyaZVV3US9EuqgJYpH9UhEjOtCFaNmRbfQ3IJJA+maSBceUtQu3SzAWBfkkerT16Z8JPjxoe+ZU36qws47p80/ACC+ffyjqEc048bQ1XkD1cDCCKpQY2r3RRmkZrMvCCsU85pYvA+9ARBQpaTvUoWcS1aC5grwuv2LHI8B8U4xGYyw/ZZF+cxBGRP34xTvUQmWP0EmOlC0hh8kuKkr3DtrbZbrlzm+F+yy38+euAM8Zn2Zf7D7xODBvUYjylOizlpJJ+1hnj35L6xjb1JBjXoW98JFZcuNoRxXY0u9v7T91pUQZLLpoFqDo4UrwdAhx/595UL+M6J4C5fq06ZwEmeX9KnuJltn/HGTUolvrDphkeNU3Cx9r5qe1G+8rX1NITS50GLn5BaXcN4rc1JhSylU3UzT17h4gC8gKYTkZ1VRjNrH+ZLNJaNAWwci7Mfw3z7dF8mVfyDYo3hR6xQB9N1x4fCFg20MMw/s0rr30LAZupWh87VnN7X3OkgULfrUEr4dxBRoe8wqSWYCNzJJH6PGGJ/oRcHQsDkpjFM6BMohlb2hbNDSyKAuzxh7fsbMDO82JWHwexgCAlJHF5TOwJtDjKFzEdaTXRGCrirN4e4ROv375zy4bBpTKl62826/+zTf2KGj6/BBxNcpHb9CgzazAAImicHB/vSa4cJeBjqy0854Qz73m8LMJaHAug3ZGRt9cqPanDTT0Hc8V95/CFb69Nj9tLX82L6wFJ1HSvv+G+bc6UKV9XbtQv2Bc+hzudXlwnlxTCP74kdwMqc26BOsI55M5NwO7IdBsS2YNlA40cKYuwFkUBTLhHscwbNG+mejlas1DpU4dxJfiB3jkhMqkBiF9rzREgoGhltmvKcbJZi6yA9cP70tvt3/L3k05C5xIEiFW1HyuTw/zzouTBaWQmIDEpLadQCF4CcVHcwIIrwK4X3vAEc3y/6DAtTL2PVqrxD3S17rvzJiaeVULt/b5GgZ7CB0DUbrjppHVflxWybt2sI/vH/RpDmAgCWZ2k+U+Eg2tcbxxpohPLJJSkjxP8eboFRQubPueYc+99gizwWnAF0K59pbN32lp6DMAL61Hs8f5cp805PCw6oXA5O4PduX1mINd+ceNwKiZrP5h1xUb9kgnyDOlJySIcLiHEAGjmAzJ25Lo0RJVp4mqUNzwQlGhPY/r8SlngtbAKsBmkKz3eo383+dqbeWF0E+PdA/jhrldn3cz7KtGmhR2DgXC/KSt0PfIR6V22i79BW1YcICrcz31Q60JGuRjjZwozBXH3kLyalNmI6vUQyyxOcOh04daCKsDuO3zpRVbNeqwLM+r6HtayEbTn+M/V7n2pj9yR3k2IRhe/ytlfPGWbr8gKXZ82rKJJ8hrubHXquESKGHKMhkX3+X4hDI5BUY6YTp4hVZ9QjDhh56PO6RaUL7iwFkDbV3lQh9Ko8+F9wPL86F6dPxVB33zBu9vXPiD8xg0bZt4pK3xddrJ+3n6MixwGVI6mJ6PQWexRMyjqRNiekO6egZbBa2EESr2iWo6XBVwLpgBPu/ArOypGnyYf2uzDVlKkeQ6MslJb/Wog6nWwSafvhI7p98DM3SirZNVxOskCgG5Syk49pWQyvyLSG6eiE/XEEIkanU4ZHBI2l6M7/tAjzq87yQKtBVOAdlx/U9hp69fc7i/f6o2bMdgxO6Ln/8AI+ELkXirz+6Yk19ywsf2ErJJ15dv0Hw3kP59ooJIQ5EXiKBREv0qf4/IKBN5a5sc6b8AxFAZQ4+7VskBrYRRgM4efHNdPVK99G1d20rN35gRRIxojwuQHhVvm0ECahZk3yipb3b1yugn7DkcFhTOJavz7Ufj3WQMOHvUkE595G97S/9SnnspvLVQwuCAKsOsOXz2k1sFj4e/9et9+XT8HwXraVlC++scaaJ8QEuPQBiKF2nzk+o16o6yydfVmvTNLeWffllY82/WLHVb3j4QGAgbmBPwIHNmfSC6k+gW1VHY+YoGCwQVRAKts/I7/i7zCx13eB32TOMAVVie7XyetXYwZEnv+7x2m5lRZpevJu6T32c74aq8Enu9LT2H3aWURD7BApE4KqREAFl4pQ6N9TE6UBVgPWwF2+/2v7Gdmfu9Jxy5LvE2AQDEDYF7e72PcNFqpdEKoi6jx7GtP1mW/ktZiLVQM7Wc50eO82PEUfiQ+bglIiSi9QgThmZPukhPIvAlFDnzpGaNnycNcD98CdOlNk6qdekNHb/a9q3ZeRS8i3NRz/ueQANz7zj3r2/Nkla+rTtLP2e9wSV/68DI4X1Lf5VE46mlTIp4e8m5lSkj3ANpY22ySh7kelgLsev5Xn2M7/rn074HvS5j2xES3z+/7GGBO4P7/OeUwv/eWaSN5LNYaV3mLBHc56G/ady0SJOLP5imgX/LIMQIPDOe5ilIPOeRhWoGHpQBJmzdF6daDvuKj1xzta+okq5f+9l8oQdxaGPDXN21sPyVbybruFP2a7fLfm+xwcVPQX7aylH6wiTeRC2eLaQBDGjB5YGbJMIaHsR6yAjz9nG/sbd9g3+RTdb3nD5SvHAhHBIF+mWadQwIdDtK5wFDvs2rf62QrW49+hKWFol/vHxeZ2y3BISG30JFC3/IxuJR60xEyZuh02MFn193lIa6HrABtSm+Mnn0v5ZAI6WkqGz9jx9e4TNuE5DHx/e4TrND5rus36G2ylS3UCczyvabqHGZWexSQ0b+niMXRQfpRWoHqAaLTy3nhcysi5ZPlIa6HpAC7nf/tvey7PV97/+7ovri/nysBT8w+b2JKZ5C6wxrceP2G4QWyla4rrU5gUv8w7vcmvUzaCT0G0B5QrX2yFMVTn0rF1+0tRx10Tt1VHsJ6SApgqvkOXlqz9OZ93g6XueBuTrUZ3ugkE3B6N2ZsvV628lVKeqsJ/PYQbO1BMloG6f9COSI99GmEHiH2DSe1yw+JLvegFWC3c795rH2PZ85H+Nzkp3mnnFgA7S2CM99lbjiLyLtu3jhzs2zl65pNhIePd6vIWeSx3QPwyT2rKMAC6ZXDrUWh9eV8pANfeFb3oLuIHpQC7PaB27czQZ8kfbmHbrzptTac2aSzd+6NgW7MwwNuvOFH7dmytriuPkX/0nbyf58YTHSM+OXQ5jJl8dtc+2JSYAg8zi2CoUxn7nNuXScPYj0oBUh3/ehUU4Dt/CJJGuMRwqeT8ZCc05Q8JtDa7/YeBu7HrbS/sVIInku1BipvtvTu2720kSyVwIJK/7v1WQAPkN49aPYiAoKHnWe68qDAoQesALuf/a1DzNQfrnEJ96B3iX/h3gWEQvS1TvVaQPyL4tj6ppstD5a19WPrig16V0r6KmePz+WE/Xi73nrWcKGTZlNOpXVmkWME8oYD3zM+4IF+7gNSgF3P/vvHaGo2O9IXs/rw4cU5/iHcOh/Z6/2V9rO3XHc/deMpwz+StfUT11Un6xX2u73N+wTCIQRjPk+AoqpBLvXk0GNBJ9nWfnpKunC/M+t2D+QzH5ACpLTte0zoj+jr+hOWTwR7kzBVJKqA4RgmfX38cl9eNzP4bVlbP3Ndc4paNF8/3Y+vqz04EEa1BqhWoz5QQggsE6eAiqvu1NT8Bw/k8/5VBXjGef94sgl174B3g9OvTuvQPv9v+tw+LtGqEcUG5afoPbXJx/2kyVxr6/7rnlk9zn65b/aXK6mBEYE1Ij0M7FDAxLW6BegtAWcnH3rAWflN/9pn/UwFeMbZtx1pn3Is0jz3+OnHzTyDkmZyqn7wemQA6uQwu0362yupsWO5162b9W4r9h1tP999fUjImxQNtDqXGvrlq10eOTqRsmsEWu83Pv/08c+cN/hTFeAXLvj+swynPcXn1nlw57P44pItHoHw2MlQ5j506blM7vfffv3G9tOyth7Uuvokvcl+xldWZ9Pyucrp5U4Zj7JKPC9hbSXSQpYJFHMKS2ouPOC0usdP+5yfqAB7nfW9HevYkKXq19hQ6SP+voffmftzp+gBIR+qKzIZ0f4nFvQ9IF+0tu6/rt2oViHVN0gI2EWs8zZj0INkghjHtQmDgu2zj9fbo4+94Nz69J/0GfdTgKdf8A8z41TOsp2/vQ93SJOALwX0gzyfY9Em5t8HMIv2p2T+99c3zrZvlrX1sJYFhe+3X/S9zhvQCUHUU8QoElZ3A95u5jEA2cR4jaxieVQ3qh9//ln37fIvz38/BRjmbTeacHdRvxyKTzOYTOjsGzxjztv8NE8i8ifNS66/e/3g1Wtgz8KsqzfqSfar/vm8KloUjSZUrAlHAOY/96kCHmKPklhaH5PzzMf2O+PeJ88/948pwO7nfu+1dp4X9P36cyXc8PN9e4rtfA5JdFQiUj6fiGXf7JZG7zp2a2H3LNUqP2fxQK2XTCB1DUKxhP/v/QOvdetTapxvGGUYtxCPLbrNH7/gvPqo/rwTBXjGed99Sar12JTdfysbuuaBPrUHdeOafdmtfp92+ChX+UI7GhyxZePP/ZOsrQVdW16n4+s2pZfZb/0RH0MoPmY5iDUlgkWohiOJdZI8OIeAdDN0mT5lNKof7M9LBdj9vO/+vJn635F50C4vt+bYs6d6gftjaYxCg1ol7aHg+rnxbHvcls16r6ytRVvXbpQT7Mf+ryWQv0m/TfVYoMcI6iRejw3KodRBRy+y1z5nVlLJKNE9zvnuf1Zpd+E4zppav1ZaavyyN7j8cfLh/pxmmxoQ/7y3G3OvWYr6xI2bhquum2ea1787vf4nkzGE6FPxhReviLjPh/JUz8ty9ate+iVL2W4AyKBQBBmKAAABz0lEQVSW0qWD057nfv9gixSePJmEToDHyV2xuwPdE3cJ3t0agQcYSXLamvCXfm05Rd9uEnu5/d3Z22WvCdQJ5wKrBJWoTyMDKBKOpG/Lsdi9L07Fx7NUb1t1dy8e+TulI9yChPl3RbnN1OFlN67A6R2rZV23UT9h2/nfmuAv87qBOJtIHCGMUEDnEwqqxLQ9HpwONMc+eHwP5CT1qfUMAznQMtpXe2BHo0JR9LPjHw0OvX7jcNX18K20BULtlk36Ytu6bKmr4smZz6rsiVg1rrLugWENK15qeVxKRX4g/XV4Yh6v7/ZGYqaJxmQLDLIe2Sk2m8k/EXi1rK2pWYYavtekvI9J97oejO8zAwdjomYvfqFbTx7SDRbqDy7WCYQTbL15/Xq80p7DfFeUlF960ykzH5W1NZXrulP1lus26QtN4q83z30bc7ri81l6BNE7jv3aRqrj8ynoZ5157y8Vya+xgP9pHvmLD/RRvdmcyZaayiU3bVi/aDPr19bCr0MvqDO33yvHm7SfbfnBk+yppxqwvz2ajs0EXG253Xuu2UBrMbeeeXp9dE2jnUvN99y6cf23ZG2t+qWytrbq9fDbw9fWil5rCrCVrzUF2MrXPwMAAP//z9dnYQAAAAZJREFUAwCDZN+FnSK/OAAAAABJRU5ErkJggg==\"); }\n.ir-rel-mark[data-brand=claude]::before { background-image: url(\"data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNTYgMjU3Ij48cGF0aCBmaWxsPSIjZDk3NzU3IiBkPSJtNTAuMjI4IDE3MC4zMjEgNTAuMzU3LTI4LjI1Ny44NDMtMi40NjMtLjg0My0xLjM2MWgtMi40NjJsLTguNDI2LS41MTgtMjguNzc1LS43NzgtMjQuOTUyLTEuMDM3LTI0LjE3NS0xLjI5Ni02LjA5Mi0xLjI5N0wwIDEyNS43OTZsLjU4My0zLjc1OSA1LjEyLTMuNDM0IDcuMzI0LjY0OCAxNi4yMDIgMS4xMDEgMjQuMzA0IDEuNjg1IDE3LjYyOSAxLjAzNyAyNi4xMTggMi43MjJoNC4xNDhsLjU4My0xLjY4NS0xLjQyNi0xLjAzNy0xLjEwMS0xLjAzNy0yNS4xNDctMTcuMDQ1LTI3LjIyLTE4LjAxNy0xNC4yNTgtMTAuMzctNy43MTMtNS4yNS0zLjg4OC00LjkyNS0xLjY4NS0xMC43NTggNy03LjcxMyA5LjM5Ny42NDkgMi4zOTguNjQ4IDkuNTI3IDcuMzIzIDIwLjM1IDE1Ljc1TDk0LjgxNyA5MS45bDMuODg5IDMuMjQgMS41NTUtMS4xMDIuMTk1LS43NzctMS43NS0yLjkxNy0xNC40NTMtMjYuMTE4LTE1LjQyNS0yNi41NzItNi44Ny0xMS4wMTgtMS44MTQtNi42MWMtLjY0OC0yLjcyMy0xLjEwMi00Ljk5MS0xLjEwMi03Ljc3OGw3Ljk3Mi0xMC44MjNMNzEuNDIgMCA4Mi4wNSAxLjQyNmw0LjQ3MiAzLjg4OCA2LjYxIDE1LjEwMSAxMC42OTQgMjMuNzg2IDE2LjU5MSAzMi4zNCA0Ljg2MSA5LjU5MiAyLjU5MiA4Ljg3OS45NzMgMi43MjJoMS42ODV2LTEuNTU2bDEuMzYtMTguMjExIDIuNTI4LTIyLjM2IDIuNDYzLTI4Ljc3Ni44NDMtOC4xIDQuMDE4LTkuNzIyIDcuOTcxLTUuMjUgNi4yMjIgMi45ODEgNS4xMiA3LjMyNC0uNzEzIDQuNzMtMy4wNDYgMTkuNzY4LTUuOTYyIDMwLjk4LTMuODg5IDIwLjczOWgyLjI2OGwyLjU5My0yLjU5MyAxMC40OTktMTMuOTM0IDE3LjYyOC0yMi4wMzYgNy43NzgtOC43NDkgOS4wNzMtOS42NTcgNS44MzMtNC42MDFoMTEuMDE4bDguMSAxMi4wNTUtMy42MjggMTIuNDQzLTExLjM0MiAxNC4zODgtOS4zOTggMTIuMTg0LTEzLjQ4IDE4LjE0Ny04LjQyNiAxNC41MTguNzc4IDEuMTY2IDIuMDEtLjE5NCAzMC40Ni02LjQ4MSAxNi40NjItMi45ODIgMTkuNjM3LTMuMzcgOC44OCA0LjE0OC45NzEgNC4yMTMtMy41IDguNjItMjAuOTk4IDUuMTg0LTI0LjYyOCA0LjkyNi0zNi42ODIgOC42ODUtLjQ1NC4zMjQuNTE5LjY0OCAxNi41MjYgMS41NTUgNy4wNjUuMzg5aDE3LjMwNGwzMi4yMSAyLjM5OCA4LjQyNiA1LjU3NCA1LjA1NSA2LjgwNS0uODQzIDUuMTg0LTEyLjk2MiA2LjYxMS0xNy40OTgtNC4xNDgtNDAuODMtOS43MjEtMTQtMy41aC0xLjk0NHYxLjE2N2wxMS42NjYgMTEuNDA2IDIxLjM4NyAxOS4zMTQgMjYuNzY3IDI0Ljg4NyAxLjM2IDYuMTU3LTMuNDM0IDQuODYtMy42My0uNTE4LTIzLjUyNi0xNy42OTMtOS4wNzMtNy45NzItMjAuNTQ1LTE3LjMwNGgtMS4zNnYxLjgxNGw0LjczIDYuOTM1IDI1LjAxNyAzNy41OSAxLjI5NiAxMS41MzYtMS44MTQgMy43Ni02LjQ4MSAyLjI2OC03LjEzLTEuMjk3LTE0LjY0Ny0yMC41NDQtMTUuMS0yMy4xMzgtMTIuMTg1LTIwLjczOS0xLjQ5Ljg0My03LjE5NCA3Ny40NDgtMy4zNyAzLjk1My03Ljc3OCAyLjk4MS02LjQ4LTQuOTI1LTMuNDM2LTcuOTcyIDMuNDM1LTE1Ljc0OSA0LjE0OC0yMC41NDQgMy4zNy0xNi4zMzMgMy4wNDYtMjAuMjg1IDEuODE1LTYuNzQtLjEzLS40NTQtMS40OS4xOTQtMTUuMjk1IDIwLjk5OS0yMy4yNjcgMzEuNDMzLTE4LjQwNiAxOS43MDItNC40MDcgMS43NS03LjY0OC0zLjk1NC43MTMtNy4wNjQgNC4yNzctNi4yODYgMjUuNDctMzIuNDA1IDE1LjM2LTIwLjA5MiA5LjkxNy0xMS42LS4wNjUtMS42ODZoLS41ODNMNDQuMDcgMTk4LjEyNWwtMTIuMDU1IDEuNTU1LTUuMTg1LTQuODYuNjQ4LTcuOTcyIDIuNDYzLTIuNTkzIDIwLjM1LTEzLjk5OS0uMDY0LjA2NVoiLz48L3N2Zz4K\"); }\n.ir-provider-initials { position: absolute; inset-inline-end: 0; bottom: 0; border-radius: 3px; padding: 0 1px;\n  color: var(--foreground); background: var(--popover); box-shadow: 0 0 0 .5px var(--ir-line); font: 650 7px/8px system-ui, sans-serif; }\n.ir-rel-title { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--foreground); }\n[data-history] .ir-rel-title { color: inherit; }\n.ir-rel-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }\n.ir-rel-detail { min-width: 0; padding: 4px 5px 7px 25px; overflow-wrap: anywhere; user-select: text; cursor: auto; }\n.ir-rel-detail h3 { margin: 5px 0 1px; font: inherit; font-weight: 550; color: var(--foreground); }\n.ir-rel-detail p { margin: 2px 0; }\n.ir-rel-detail-actions { display: flex; flex-wrap: wrap; align-items: baseline; gap: 1px 9px; margin-top: 3px; }\n.ir-rel-detail .ir-rel-link { padding-inline: 0; text-decoration: underline; text-underline-offset: 2px; }\n.ir-rel-source code { display: block; font-size: 11px; }\n:host([data-irisrail-host=task-preview]) { margin: 0 0 5px; }\n.ir-preview-toggle { width: 100%; min-height: 24px; padding: 2px 8px; border-radius: 5px; text-align: start; }\n.ir-preview-list { max-height: min(28vh, 210px); overflow: auto; overscroll-behavior: contain; padding-inline-start: 12px; }\n.ir-preview-list .ir-rel-item { min-height: 23px; padding-inline: 8px; }\n.ir-rel-env { flex: none; max-width: 92px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;\n  padding: 0 5px; border-radius: 4px; font-size: 10px; line-height: 1.5; color: var(--ir-dim); background: var(--ir-soft); }\n:is([data-irisrail-state=\"waiting-approval\"],[data-status=\"waiting-approval\"]) { --ir-state: var(--color-amber-500, #f59e0b); }\n:is([data-irisrail-state=\"waiting-action\"],[data-status=\"waiting-action\"]),\n:is([data-irisrail-state=\"waiting-input\"],[data-status=\"waiting-input\"]) { --ir-state: var(--color-violet-500, #a855f7); }\n:is([data-irisrail-state=\"running\"],[data-status=\"running\"]) { --ir-state: var(--color-blue-500, #3b82f6); }\n:is([data-irisrail-state=\"thread-wait\"],[data-status=\"thread-wait\"]) { --ir-state: var(--color-cyan-500, #06b6d4); }\n:is([data-irisrail-state=\"blocked\"],[data-status=\"blocked\"]) { --ir-state: var(--color-orange-500, #f97316); }\n:is([data-irisrail-state=\"failed\"],[data-status=\"failed\"]) { --ir-state: var(--color-red-500, #ef4444); }\n:is([data-irisrail-state=\"completed-unread\"],[data-status=\"completed-unread\"],[data-status=\"completed\"]) { --ir-state: var(--color-emerald-500, #10b981); }\n:is([data-irisrail-state=\"idle\"],[data-status=\"idle\"]) { --ir-state: var(--muted-foreground); }\n[data-irisrail-state=\"draft\"] { --ir-state: light-dark(#b78121, #e8b657); }\n\nli[data-irisrail-state=\"waiting-approval\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"waiting-approval\"] {\n  --ir-wash-light: .086; --ir-wash-dark: .066;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .745), oklch(from var(--ir-state) l c h / .49));\n  --ir-task-alpha: var(--ir-row-alpha);\n}\nli[data-irisrail-state=\"running\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"running\"] {\n  --ir-wash-light: .095; --ir-wash-dark: .100;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .79), oklch(from var(--ir-state) l c h / .73));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .875), oklch(from var(--ir-state) l c h / .75));\n}\nli[data-irisrail-state=\"failed\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"failed\"] {\n  --ir-wash-light: .090; --ir-wash-dark: .078;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .685), oklch(from var(--ir-state) l c h / .52));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .76), oklch(from var(--ir-state) l c h / .52));\n}\nli[data-irisrail-state=\"completed-unread\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item:is([data-status=\"completed-unread\"],[data-status=\"completed\"]) {\n  --ir-wash-light: .088; --ir-wash-dark: .072;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .665), oklch(from var(--ir-state) l c h / .48));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .74), oklch(from var(--ir-state) l c h / .48));\n}\nli[data-irisrail-state=\"idle\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"idle\"] {\n  --ir-wash-light: .085; --ir-wash-dark: .055;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .205), oklch(from var(--ir-state) l c h / .16));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .65), oklch(from var(--ir-state) l c h / .30));\n}\n\n:is([data-irisrail-state], .ir-rel-item[data-status]) {\n  --ir-wash-weight: 1;\n  --ir-row-opacity: 1;\n  --ir-row-line: oklch(from var(--ir-row-alpha) l c h / calc(alpha * var(--ir-row-stripe-scale, 1)));\n  --ir-task-line: oklch(from var(--ir-task-alpha) l c h / calc(alpha * var(--ir-task-stripe-scale, 1)));\n  --ir-wash: light-dark(\n    oklch(from var(--ir-state) .54 min(c, .14) h / calc(var(--ir-wash-light, .10) * var(--ir-wash-weight) * var(--ir-tint-scale, 1) / var(--ir-row-opacity))),\n    oklch(from var(--ir-state) .74 min(c, .14) h / calc(var(--ir-wash-dark, .105) * var(--ir-wash-weight) * var(--ir-tint-scale, 1) / var(--ir-row-opacity))));\n  --ir-state-gradient: linear-gradient(90deg, var(--ir-wash), transparent 80%);\n}\n");
    sheets.set(document, sheet);
  }
  shadow.adoptedStyleSheets = [sheets.get(document)];
  observeTranslations(document, shadow);
  return { host, shadow };
}

const paths = {
  panel: "M3 4h18v16H3z M15 4v16",
  trend: "M3 4v16h18 M6 15l4-5 4 2 5-7",
  chart: "M3 20h18 M6 16v-5 M12 16V5 M18 16V8",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6m0-10v.2",
  globe: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20Z",
  trash: "M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l1 14h10l1-14M10 10v6m4-6v6",
  branch: "M6 5v14m12-13v2a5 5 0 0 1-5 5H6 M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4m0 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4m12-14a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  export: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
  chat: "M20 11a7 7 0 0 1-7 7H8l-4 3v-6a7 7 0 0 1 6-11h3a7 7 0 0 1 7 7ZM9 11h.01m4 0h.01m4 0h.01",
  archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4",
  rename: "m14 5 5 5 M4 20l4-1L20 7l-4-4L4 15z",
  pin: "m9 3 10 6-2 1-3 5 1 3-10-6 3-1 3-6z M8 14l-4 7",
  tasks: "m2 7 2 2 3-4 M10 7h11 M3 14h2 M10 14h11 M3 19h2 M10 19h8",
  chats: "M3 4h15v11H8l-5 4z M20 8h2v13l-5-3h-5",
  origin: "m10 5-7 6 7 6 M4 11h8a7 7 0 0 1 7 7", copy: "M8 8h12v13H8z M5 16H3V3h12v2",
  snooze: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M12 6v6l4 2", settle: "m4 12 5 5 11-11",
  "copy-thread": "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.8 M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.8-1.8",
  "regenerate-title": "M4 10a8 8 0 1 1 1 8 M4 4v6h6", filter: "M3 5h18l-7 8v5l-4 2v-7z",
  up: "m5 14 7-7 7 7", down: "m5 10 7 7 7-7", context: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M12 2v10l7 6",
  close: "m6 6 12 12 M18 6 6 18", chevron: "m6 9 6 6 6-6",
  gear: "m9 3 .6-1h4.8l.6 2 2 .9 2-.5 2.3 4-1.4 1.5v2.4l1.4 1.5-2.3 4-2-.5-2 .9-.6 2H9.6l-.6-2-2-.9-2 .5-2.3-4 1.4-1.5v-2.4L2.7 9.4l2.3-4 2 .5 2-.9z M15.2 11.7a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0z",
  grip: "M9 5h.01 M15 5h.01 M9 12h.01 M15 12h.01 M9 19h.01 M15 19h.01",
  more: "M4 12h1 M11.5 12h1 M19 12h1", bolt: "m13 2-9 12h7l-1 8 10-13h-7z",
  refresh: "M20 7v5h-5 M19.4 10a7.5 7.5 0 1 0-.8 6",
  unread: "M22 10.5V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10.5 M2 7l10 6 3.5-2.1",
  prism: "m3 17 8-14 4 7-4 7z M5 21h10l6-10h-6"
};
function svgNode(document, tag, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}
function icon(document, name) {
  const svg = svgNode(document, "svg", { viewBox: "0 0 24 24", width: 14, height: 14, fill: "none", stroke: "currentColor",
    "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": true });
  svg.append(svgNode(document, "path", { d: paths[name] }));
  if (name === "unread") svg.append(svgNode(document, "circle", { cx: 19, cy: 6, r: 3, fill: "currentColor", stroke: "none" }));
  if (name === "prism") svg.append(svgNode(document, "path", { d: "m11 17 4-7 6 1-6 10H5", class: "ir-prism-edge" }));
  return svg;
}
const tooltips = new WeakMap(), tooltipLabels = new WeakMap();

function tooltip(button, label) {
  if (tooltipLabels.get(button) === label) return;
  tooltipLabels.set(button, label);
  button.dataset.irTip = label;
  const active = tooltips.get(button.getRootNode());
  if (active?.owner === button) {
    if (label) active.tip.textContent = label;
    else { active.tip.hidePopover(); active.owner = null; }
  }
  if (button.hasAttribute("data-ir-tip-bound")) return;
  button.dataset.irTipBound = "";
  button.removeAttribute("title");
  const page = button.ownerDocument.defaultView;
  let timer;
  function hide() {
    page.clearTimeout(timer);
    const node = tooltips.get(button.getRootNode());
    if (node?.owner === button) { node.tip.hidePopover(); node.owner = null; }
  }
  function show() {
    page.clearTimeout(timer);
    timer = page.setTimeout(() => {
      const box = boxOf(button);
      if (!box || !button.dataset.irTip) return;
      const root = button.getRootNode(), scope = button.closest("dialog, [popover]") ?? root;
      let node = tooltips.get(root);
      if (!node) {
        const tip = element(button.ownerDocument, "div", "ir-tooltip");
        tip.popover = "manual"; tip.setAttribute("aria-hidden", "true");
        node = { tip }; tooltips.set(root, node);
      }
      const { tip } = node;
      if (tip.parentNode !== scope) scope.append(tip);
      node.owner = button;
      tip.textContent = button.dataset.irTip;
      if (!tip.matches(":popover-open")) tip.showPopover();
      tip.style.left = Math.max(4, Math.min(page.innerWidth - tip.offsetWidth - 4, (box.left + box.right - tip.offsetWidth) / 2)) + "px";
      tip.style.top = (box.top >= tip.offsetHeight + 8 ? box.top - tip.offsetHeight - 4 : box.bottom + 4) + "px";
    }, 80);
  }
  button.addEventListener("pointerenter", show);
  button.addEventListener("pointerleave", hide);
  button.addEventListener("focus", () => { if (button.matches(":focus-visible")) show(); });
  button.addEventListener("blur", hide);
  button.addEventListener("click", hide);
}

function iconButton(document, name, label, run) {
  const button = control(document, "", label, run);
  button.classList.add("ir-icon");
  tooltip(button, label);
  button.append(icon(document, name));
  return button;
}

function loadValue(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function boxOf(node) {
  if (!node?.isConnected) return null;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? box : null;
}

function positionUsagePopover(panel, anchor) {
  if (!panel.matches(":popover-open")) return;
  const page = panel.ownerDocument.defaultView, box = boxOf(anchor);
  const { height } = panel.getBoundingClientRect();
  const maxTop = page.innerHeight - height - 8;
  // The composer can hide its HUD when the viewport narrows. Keep the open
  // panel at its last visible position while the anchor is absent.
  const above = box ? box.top - height - 6 : (parseFloat(panel.style.top) || maxTop);
  const top = box && above < 8 ? box.bottom + 6 : above;
  if (box) panel.style.setProperty("--ir-anchor-right", `${box.right}px`);
  panel.style.top = `${Math.max(8, Math.min(maxTop, top))}px`;
}

function dragScrolling(start, place, { boundary, range } = {}) {
  const page = start.ownerDocument.defaultView;
  let scroll, point, frame;
  for (let node = start; node; node = node.parentElement ?? node.getRootNode().host) {
    if (node.scrollHeight > node.clientHeight &&
        (node === start.ownerDocument.scrollingElement || /auto|scroll/.test(page.getComputedStyle(node).overflowY))) {
      scroll = node; break;
    }
    if (node === boundary) break;
  }
  const viewport = scroll === start.ownerDocument.scrollingElement;
  const scrollTarget = viewport ? start.ownerDocument : scroll;
  let scrollTop = scroll?.scrollTop;
  const anchor = scroll?.style.overflowAnchor;
  if (scroll) scroll.style.overflowAnchor = "none";
  function update() { if (point) place(point); }
  function scrolled() {
    if (scroll.scrollTop === scrollTop) return;
    scrollTop = scroll.scrollTop;
    update();
  }
  function step() {
    frame = 0;
    const box = viewport ? { left: 0, top: 0, right: page.innerWidth, bottom: page.innerHeight } : scroll.getBoundingClientRect();
    const { clientX, clientY } = point;
    if (clientX < box.left || clientX >= box.right || clientY < box.top - 96 || clientY > box.bottom + 96) return;
    const edge = 28, speed = clientY < box.top + edge ? -Math.min(edge, box.top + edge - clientY) :
      Math.min(edge, Math.max(0, clientY - box.bottom + edge));
    if (!speed) return;
    let distance = Math.ceil(Math.abs(speed) / 3);
    if (range) {
      const content = range.getBoundingClientRect();
      const available = speed > 0 ? content.bottom - clientY : clientY - content.top;
      distance = Math.min(distance, Math.max(0, Math.floor(available - 1)));
    }
    const before = scroll.scrollTop;
    scroll.scrollTop += Math.sign(speed) * distance;
    if (scroll.scrollTop !== before) { frame = page.requestAnimationFrame(step); scrolled(); }
  }
  scrollTarget?.addEventListener("scroll", scrolled);
  page.addEventListener("resize", update);
  return {
    move(event) { point = event; if (scroll && !frame) frame = page.requestAnimationFrame(step); },
    stop() {
      page.cancelAnimationFrame(frame);
      scrollTarget?.removeEventListener("scroll", scrolled); page.removeEventListener("resize", update);
      if (scroll?.style.overflowAnchor === "none") scroll.style.overflowAnchor = anchor;
    }
  };
}

const featureLabels = {
  hud: "显示底部仪表栏", quota: "显示套餐配额", context: "显示上下文占用", tps: "显示输出速度 (TPS)", cache: "显示缓存命中率",
  status: "会话状态底色", rowStripe: "显示左侧亮条",
  subagents: "在侧栏显示子任务与关联聊天", subtaskStripe: "左侧状态亮条", subtaskTint: "状态渐变底色",
  composerSubtasks: "在输入框上方显示子任务", sideChatUnread: "提示侧聊未读回复", sideUsage: "在侧聊与子任务中显示用量明细",
  actions: "更多会话操作 (⋯)", notify: "后台待处理与完成提醒"
};
const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", "waiting-action": "需要我处理", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲", "thread-wait": "等待子任务", blocked: "受阻"
};

function statusLabel(status, request) {
  return status === "waiting-approval" && request?.kind === "auth_refresh" ? "需刷新鉴权" : statusLabels[status];
}

return { element, control, shadowHost, svgNode, icon, tooltip, iconButton, loadValue, boxOf, positionUsagePopover, dragScrolling, featureLabels, statusLabels, statusLabel };
})();
modules["src/runtime/reply-usage.js"] = (() => {
const { compact, compactDuration } = modules["src/adapters/usage.mjs"];
const { element } = modules["src/runtime/controls.js"];

// AssistantMessageMeta in T3 0.1.13 renders this paragraph in either the message
// row or a separate assistant-meta row after trailing tools. Stay out of markdown.
const timeSelector = '[data-timeline-root] :is([data-timeline-row-kind="message"][data-message-role="assistant"], [data-timeline-row-kind="assistant-meta"])[data-message-id] > div > div.flex.items-center.tabular-nums > p.text-muted-foreground.tabular-nums:last-child';
const styles = `
.ir-reply-usage { font: inherit; font-variant-numeric: tabular-nums; line-height: inherit; color: var(--muted-foreground, GrayText); background: none; border: 0; padding: 0 2px; border-radius: 3px; cursor: pointer; min-width: 0; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.ir-reply-usage:is(:hover,:focus-visible,[aria-expanded=true]) { color: var(--foreground, CanvasText); background: var(--muted, ButtonFace); }
.ir-reply-usage:focus-visible { outline: 2px solid var(--ring, Highlight); outline-offset: 1px; }
.ir-reply-usage + p { flex-shrink: 0; }
#ir-reply-detail { position: fixed; inset: auto; z-index: 10000; box-sizing: border-box; margin: 0; width: max-content; max-width: min(18rem,calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow: auto; padding: 10px 12px; border: 1px solid var(--border, GrayText); border-radius: var(--radius, 6px); background: var(--popover, Canvas); color: var(--popover-foreground, CanvasText); font: inherit; font-size: 12px; line-height: 1.5; box-shadow: 0 3px 14px #0002; -webkit-app-region: no-drag; app-region: no-drag; }
#ir-reply-detail dl { display: grid; grid-template-columns: auto auto; gap: 3px 16px; margin: 0; }
#ir-reply-detail dt, #ir-reply-detail p { color: var(--muted-foreground, GrayText); }
#ir-reply-detail dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; }
#ir-reply-detail p { margin: 0 0 6px; }
@media (pointer:coarse) { .ir-reply-usage { min-height: 24px; } }`;

function replyFooters(page, root, read, changed) {
  const document = page.document, readings = new Map(), mounted = new Map();
  const style = element(document, "style", "", styles);
  const panel = element(document, "div");
  panel.id = "ir-reply-detail"; panel.popover = "manual"; panel.setAttribute("role", "region");
  const events = new AbortController();
  let open, lang, format;
  function close() {
    if (!open) return;
    open.button.setAttribute("aria-expanded", "false"); open = null;
    if (panel.matches(":popover-open")) panel.hidePopover();
  }
  function position() {
    if (!open) return;
    const r = open.button.getBoundingClientRect(), p = panel.getBoundingClientRect();
    if (!open.button.isConnected || r.bottom < 0 || r.top > page.innerHeight) { close(); return; }
    const above = r.top - p.height - 4;
    panel.style.left = `${Math.max(8, Math.min(r.left, page.innerWidth - p.width - 8))}px`;
    panel.style.top = `${Math.max(8, above >= 8 ? above : Math.min(r.bottom + 4, page.innerHeight - p.height - 8))}px`;
  }
  function details(entry) {
    const u = entry.usage, en = lang === "en";
    panel.setAttribute("aria-label", en ? "This run’s usage" : "本轮用量");
    const dl = element(document, "dl");
    panel.replaceChildren();
    if (u.status === "partial") panel.append(element(document, "p", "", en ?
      `Incomplete receipts for ${u.missing} of ${u.calls} main-model turns. Reported counts only.` :
      `${u.calls} 次主模型调用中有 ${u.missing} 次回执不完整。以下仅列已回报的用量。`));
    for (const [name, key] of [[en ? "Input" : "输入", "input"], [en ? "Of which cached" : "其中缓存读取", "cached"],
      [en ? "Output" : "输出", "output"], [en ? "Run time" : "耗时", "durationMs"]]) {
      const value = u[key], reading = element(document, "dd");
      if (value == null) {
        reading.textContent = en ? "Unavailable" : "未提供";
      } else if (key === "durationMs") {
        reading.textContent = compactDuration(value);
        reading.title = `${format.format(value / 1000)} s`;
      } else {
        reading.textContent = compact(value);
        reading.title = `${format.format(value)} tokens`;
      }
      dl.append(element(document, "dt", "", name), reading);
    }
    panel.append(dl);
  }
  function remove(entry) {
    if (open === entry) close();
    entry.button.remove(); mounted.delete(entry.time);
  }
  function mount(time, key, usage, languageChanged) {
    let entry = mounted.get(time);
    if (entry && (entry.key !== key || entry.usage.messageId !== usage.messageId)) { remove(entry); entry = null; }
    if (!entry) {
      const button = element(document, "button", "ir-reply-usage");
      button.type = "button"; button.dataset.irisrailHost = "reply-usage";
      button.setAttribute("aria-controls", panel.id); button.setAttribute("aria-expanded", "false");
      entry = { time, key, button };
      button.addEventListener("click", event => {
        event.stopPropagation();
        if (open === entry) { close(); return; }
        close(); open = entry; details(entry); panel.showPopover(); position();
        if (open) button.setAttribute("aria-expanded", "true");
      });
      mounted.set(time, entry);
    }
    if (entry.usage !== usage || languageChanged) {
      entry.usage = usage;
      const partial = usage.total == null, en = lang === "en";
      const total = partial ? "" : compact(usage.total);
      entry.button.textContent = partial ? (en ? "Usage incomplete" : "本轮用量不完整") : (en ? `${total} tokens` : `本轮 ${total} tokens`);
      entry.button.setAttribute("aria-label", en ? `This run’s usage, ${entry.button.textContent}. Show details` : `${entry.button.textContent}，查看明细`);
      if (open === entry) details(entry);
    }
    if (time.previousElementSibling !== entry.button) time.before(entry.button);
  }
  function load(context, id) {
    const { key, revision, ref } = context;
    let entry = readings.get(key);
    if (entry?.revision === revision && !(entry.retryAt <= Date.now())) {
      // A new native footer can appear before the next bounded snapshot arrives.
      // Refresh that snapshot only once for a missing ID. Scrolling back is free.
      if (entry.values && !entry.values.has(id) && !entry.checked.has(id)) {
        entry.checked.add(id);
        context.refresh();
      }
      return entry.values;
    }
    entry?.controller.abort();
    const controller = new AbortController();
    entry = { revision, controller, checked: new Set([id]) };
    readings.set(key, entry);
    Promise.resolve().then(() => controller.signal.aborted ? [] : read(ref, controller.signal)).then(rows => {
      if (readings.get(key) === entry) entry.values = new Map(rows.map(row => [row.messageId, row]));
    }).catch(() => { entry.retryAt = Date.now() + 10000; }).finally(() => {
      if (readings.get(key) === entry) changed();
    });
    return null;
  }
  function sync(contexts, language) {
    const languageChanged = language !== lang;
    if (languageChanged) { lang = language; format = new Intl.NumberFormat(lang); }
    const keys = new Set(contexts.map(ctx => ctx.key));
    for (const [key, entry] of readings) if (!keys.has(key)) { entry.controller.abort(); readings.delete(key); }
    const keep = new Set();
    for (const time of contexts.length ? document.querySelectorAll(timeSelector) : []) {
      if (time.closest('[hidden],[inert],[data-settings-page-scroll]')) continue;
      const pane = time.closest('[data-side-chat-pane]'), ctx = contexts.find(ctx => ctx.pane === pane);
      if (!ctx) continue;
      const row = time.closest('[data-message-id]'), id = row.dataset.messageId;
      const source = row.querySelector('[data-assistant-citation-source]');
      if (source && (source.dataset.assistantCitationSource !== id || source.dataset.assistantCitationThread !== ctx.ref.threadId ||
          source.dataset.assistantCitationEnvironment !== ctx.ref.environmentId)) continue;
      const usage = load(ctx, id)?.get(id);
      if (!usage) continue;
      keep.add(time);
      if (!style.isConnected) root.append(style, panel);
      mount(time, ctx.key, usage, languageChanged);
    }
    for (const entry of mounted.values()) if (!keep.has(entry.time)) remove(entry);
    position();
  }
  const on = (target, type, fn) => target.addEventListener(type, fn, { capture: true, signal: events.signal });
  on(document, "pointerdown", event => {
    if (open && !event.composedPath().includes(open.button) && !event.composedPath().includes(panel)) close();
  });
  on(document, "keydown", event => {
    if (open && event.key === "Escape") {
      const button = open.button; close(); button.focus({ preventScroll: true }); event.preventDefault(); event.stopPropagation();
    }
  });
  on(document, "scroll", position); on(page, "resize", position);
  return { sync, dispose() { sync([], lang); events.abort(); panel.remove(); style.remove(); } };
}

return { replyFooters };
})();
modules["src/runtime/sidebar-appearance.js"] = (() => {
const { control, element } = modules["src/runtime/controls.js"];

const appearanceDefaults = {
  rowTintStrength: 100, rowStripeStrength: 100, taskTintStrength: 100, taskStripeStrength: 100,
  projectTintStrength: 100, projectColor: "warm", sideChatColors: false
};

const ranges = {
  status: ["rowTintStrength", "会话底色深浅"], rowStripe: ["rowStripeStrength", "会话亮条亮度"],
  subtaskTint: ["taskTintStrength", "子任务底色深浅"], subtaskStripe: ["taskStripeStrength", "子任务亮条亮度"],
  projectHeaderHighlight: ["projectTintStrength", "项目标题底色深浅"]
};
const swatches = [["warm", "暖灰", "#93867b"], ["#788897", "蓝灰", "#788897"], ["#798b83", "青灰", "#798b83"]];

function normalizeAppearance(settings) {
  for (const [key] of Object.values(ranges)) {
    const value = settings[key];
    settings[key] = Number.isFinite(value) ? Math.min(175, Math.max(25, Math.round(value / 5) * 5)) : 100;
  }
  settings.projectColor = /^#[0-9a-f]{6}$/i.test(settings.projectColor) ? settings.projectColor.toLowerCase() : "warm";
  settings.sideChatColors = settings.sideChatColors === true;
  return settings;
}

function projectFill(color, strength, expanded) {
  const warm = expanded ? "light-dark(#ece9e6, #24211f)" : "light-dark(#f3f1ef, #1a1817)";
  const toned = lightness => `oklch(from ${color} ${lightness} min(c, .085) h)`;
  const base = color === "warm" ? warm : `light-dark(${toned(expanded ? ".91" : ".95")},${toned(expanded ? ".31" : ".25")})`;
  if (strength === 100) return base;
  if (strength < 100) return `color-mix(in srgb, ${base} ${strength}%, var(--sidebar, var(--background, Canvas)))`;
  return `color-mix(in srgb, ${base}, var(--foreground, CanvasText) ${(strength - 100) / 4}%)`;
}

// The sidebar and the relation shadow hosts are siblings of the plugin root.
// Keep overrides in its removable stylesheet so all of them inherit the same preferences.
function paintSidebar(style, settings) {
  const declarations = [];
  for (const [key, name] of [["rowTintStrength", "row-tint"], ["rowStripeStrength", "row-stripe"],
    ["taskTintStrength", "task-tint"], ["taskStripeStrength", "task-stripe"]]) {
    if (settings[key] !== 100) declarations.push(`--ir-${name}-scale:${settings[key] / 100}`);
  }
  if (settings.projectColor !== "warm" || settings.projectTintStrength !== 100) {
    for (const [state, expanded] of [["open", true], ["closed", false]]) {
      declarations.push(`--ir-project-${state}:${projectFill(settings.projectColor, settings.projectTintStrength, expanded)}`);
    }
  }
  const rules = declarations.length ? `body{${declarations.join(";")}}` : "";
  if (style.textContent !== rules) style.textContent = rules;
}

function appearanceControl(parent, enabled, store, preview, syncers) {
  const document = parent.ownerDocument, [key, label] = ranges[enabled];
  const project = enabled === "projectHeaderHighlight";
  const box = element(document, "div", "ir-appearance-detail");
  const range = element(document, "input"), output = element(document, "output");
  range.type = "range"; range.min = "25"; range.max = "175"; range.step = "5";
  range.dataset.strength = key; range.setAttribute("aria-label", label);
  const rangeLabel = element(document, "label", "ir-appearance-range");
  rangeLabel.append(element(document, "span", "", label), range, output);
  const reset = control(document, "恢复默认", "恢复默认", () => store.set(project ? { [key]: 100, projectColor: "warm" } : { [key]: 100 }));
  reset.className = "ir-appearance-reset";
  const line = element(document, "div", "ir-appearance-line");
  line.append(rangeLabel, reset);
  const selectColor = color => store.set({ projectColor: color });
  let colorInput, swatchButtons;
  if (project) {
    const palette = element(document, "div", "ir-project-palette");
    palette.setAttribute("role", "group"); palette.setAttribute("aria-label", "项目标题颜色");
    swatchButtons = swatches.map(([value, name, sample]) => {
      const button = control(document, name, name, () => selectColor(value));
      button.style.setProperty("--ir-swatch", sample);
      button.dataset.color = value; palette.append(button); return button;
    });
    const picker = element(document, "label", "ir-project-picker");
    colorInput = element(document, "input"); colorInput.type = "color"; colorInput.setAttribute("aria-label", "自选颜色");
    // A native color picker can emit input before the user cancels it.
    colorInput.addEventListener("change", () => selectColor(colorInput.value));
    picker.append(colorInput, element(document, "span", "", "自选颜色")); palette.append(picker); box.append(palette);
  }
  const readout = value => { output.textContent = `${value}%`; range.setAttribute("aria-valuetext", `${value}%`); };
  range.addEventListener("input", () => { readout(range.valueAsNumber); preview({ [key]: range.valueAsNumber }); });
  range.addEventListener("change", () => store.set({ [key]: range.valueAsNumber }));
  range.addEventListener("pointercancel", () => {
    const saved = store.get()[key];
    range.value = String(saved);
    readout(saved);
    preview({});
  });
  box.append(line); parent.append(box);
  syncers.push(flags => {
    box.hidden = !flags[enabled];
    // Keep a live drag intact if an unrelated host reading refreshes the settings.
    if (box.getRootNode().activeElement !== range || range.dataset.saved !== String(flags[key])) {
      if (range.value !== String(flags[key])) range.value = String(flags[key]);
      if (output.textContent !== `${flags[key]}%`) readout(flags[key]);
    }
    range.dataset.saved = String(flags[key]);
    reset.disabled = flags[key] === 100 && (!project || flags.projectColor === "warm");
    if (!project) return;
    const color = flags.projectColor;
    const selected = swatches.find(([value]) => value === color);
    for (const button of swatchButtons) button.setAttribute("aria-pressed", String(button.dataset.color === color));
    if (box.getRootNode().activeElement !== colorInput || colorInput.dataset.saved !== color) colorInput.value = selected?.[2] ?? color;
    colorInput.dataset.saved = color;
    colorInput.parentElement.toggleAttribute("data-custom", !selected);
  });
}

return { appearanceDefaults, normalizeAppearance, paintSidebar, appearanceControl };
})();
modules["src/runtime/stream-text.js"] = (() => {
const { textTokenEstimate } = modules["src/adapters/throughput.mjs"];

// Markdown can replace a paragraph or remount a virtualized row. Keep the length by
// native message ID so that rebuilding the same text does not count as model output.
function createStreamTextSampler(document, timelineSelector, excludedChat) {
  let ref, turnId;
  const lengths = new Map(), dirty = new Map();
  function remember(body, baseline, at) {
    const source = body.closest("[data-assistant-citation-source]");
    if (!source || source.dataset.assistantCitationEnvironment !== ref.environmentId ||
        source.dataset.assistantCitationThread !== ref.threadId || !source.closest(timelineSelector) || source.closest(excludedChat)) return;
    const id = source.dataset.assistantCitationSource;
    if (baseline) lengths.set(id, body.textContent.length);
    else dirty.set(id, { body, at });
  }
  function select(next, id) {
    if (turnId === id && ref?.threadId === next?.threadId && ref?.environmentId === next?.environmentId) return;
    ref = next; turnId = id; dirty.clear(); lengths.clear();
    if (ref) for (const body of document.querySelectorAll("[data-streaming]")) remember(body, true);
  }
  function observe(records, now) {
    if (!ref || document.hidden) return;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (!target) continue;
      if (record.type === "attributes") {
        // T3 can write the last chunk and remove data-streaming in the same render.
        if (record.attributeName === "data-streaming") remember(target, false, now);
        continue;
      }
      const body = target.closest("[data-streaming]");
      if (body) { remember(body, false, now); continue; }
      if (record.type !== "childList" || target.closest(excludedChat)) continue;
      for (const node of record.addedNodes) if (node.nodeType === 1) {
        if (node.matches("[data-streaming]")) remember(node, false, now);
        else for (const child of node.querySelectorAll("[data-streaming]")) remember(child, false, now);
      }
    }
  }
  function flush(add) {
    for (const [id, { body, at }] of dirty) {
      const text = body.textContent, previous = lengths.get(id) ?? 0;
      if (text.length > previous) {
        add(textTokenEstimate(text.slice(previous)), at);
        lengths.set(id, text.length);
      }
    }
    dirty.clear();
  }
  return { select, observe, flush };
}

return { createStreamTextSampler };
})();
modules["src/runtime/attention.js"] = (() => {
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { splitKey } = modules["src/adapters/selectors.js"];
const { isDelegatedJob, relationSource } = modules["src/adapters/subagents.mjs"];

const approvals = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission", "dynamic_tool_call", "auth_refresh"]);
const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);
const attentionOrder = ["waiting-approval", "waiting-input", "failed", "waiting-action", "completed-unread"];

function requestStatus(request) {
  if (request?.kind === "user_input") return "waiting-input";
  if (approvals.has(request?.kind)) return "waiting-approval";
}

function hasCompletedResult(thread) {
  if (!thread || thread.latestRunQuiet === true || thread.needsUserAction === true || isRunning(thread)) return false;
  return thread.status === "completed" ||
    (thread.status === "idle" && !!thread.latestRunId && Number.isFinite(timeMs(thread.latestRunCompletedAt)));
}

function isCompletedRun(thread) {
  return hasCompletedResult(thread) && Number.isFinite(timeMs(thread.latestRunCompletedAt));
}

function isUnread(thread) {
  return isCompletedRun(thread) && timeMs(thread.latestRunCompletedAt) > (timeMs(thread?.lastVisitedAt) || 0);
}

function canMarkUnread(thread, renderedState) {
  if (!isCompletedRun(thread)) return false;
  if (renderedState) return renderedState === "idle" || renderedState === "draft";
  return !isUnread(thread);
}

function rowStatus(thread) {
  if (!thread) return "idle";
  const status = requestStatus(thread.pendingRuntimeRequest);
  if (status) return status;
  if (thread.needsUserAction === true && thread.status !== "failed") return "waiting-action";
  if (thread.blockedOnThreadWait === true && isRunning(thread)) return "thread-wait";
  if (thread.status === "waiting" || thread.activityRunStatus === "waiting") return "blocked";
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan === true &&
      (thread.latestRunId || thread.latestRunCompletedAt || thread.status === "completed")) return "waiting-input";
  return isUnread(thread) ? "completed-unread" : "idle";
}

function resultToken(thread) {
  const failed = thread?.status === "failed" && !isRunning(thread);
  if (!failed && !hasCompletedResult(thread)) return null;
  const run = thread.latestRunId ?? thread.latestRunCompletedAt;
  return run == null ? null : JSON.stringify([failed ? "failed" : "completed", run]);
}

function taskGroup(thread, seen = false, status = rowStatus(thread)) {
  if (status === "waiting-approval" || status === "waiting-input" || status === "waiting-action") return "me";
  if (status === "failed") return seen || timeMs(thread.lastVisitedAt) >= timeMs(thread.latestRunCompletedAt) ? "history" : "failure";
  if (status === "thread-wait") return "other";
  if (status === "blocked") return "blocked";
  if (status === "running") return "running";
  if (thread.latestRunQuiet === true && (thread.status === "completed" || thread.status === "idle")) return "history";
  if (hasCompletedResult(thread)) {
    return seen || timeMs(thread.lastVisitedAt) >= timeMs(thread.latestRunCompletedAt) ? "history" : "results";
  }
  return "inactive";
}

const visible = (thread, now) => !thread.archivedAt && !thread.deletedAt && !thread.settledAt && !(timeMs(thread.snoozedUntil) > now);
const compare = (a, b) => attentionOrder.indexOf(a.status) - attentionOrder.indexOf(b.status) || b.at - a.at ||
  (a.key < b.key ? -1 : Number(a.key !== b.key));

function attentionRows(threads, now = Date.now(), seenResult = () => false) {
  const parents = new Map(), hidden = new Set(), candidates = new Map();
  for (const [key, thread] of threads) {
    const { environmentId } = splitKey(key);
    const lineage = childKinds.has(thread.relationshipToParent);
    const delegated = thread.delegatedFrom;
    const owner = delegated && threads.get(`${delegated.environmentId}:${delegated.threadId}`);
    if (lineage || (thread.relationshipToParent !== "fork" && owner && !owner.archivedAt && !owner.deletedAt)) hidden.add(key);
    if (isDelegatedJob(thread) && delegated?.threadId) {
      const source = relationSource(key, threads);
      if (source) parents.set(key, source.key);
      continue;
    }
    if (delegated?.environmentId && delegated.environmentId !== environmentId) continue;
    if (lineage && thread.parentThreadId) parents.set(key, `${environmentId}:${thread.parentThreadId}`);
    else if (owner && delegated.environmentId === environmentId) parents.set(key, `${environmentId}:${delegated.threadId}`);
    else if (lineage && thread.rootThreadId) parents.set(key, `${environmentId}:${thread.rootThreadId}`);
  }
  for (const [key, thread] of threads) {
    if (!visible(thread, now)) continue;
    const status = rowStatus(thread);
    if (!attentionOrder.includes(status)) continue;
    const request = requestStatus(thread.pendingRuntimeRequest) === status ? thread.pendingRuntimeRequest : undefined;
    if (hidden.has(key) && !request) {
      if (status === "waiting-action") {
        if (thread.relationshipToParent === "subagent" && thread.creationSource === "provider") continue;
      } else if (!isDelegatedJob(thread) || !["failure", "me"].includes(taskGroup(thread, seenResult(key, thread), status))) continue;
    }
    const requestedAt = status === "waiting-action" ? thread.needsUserActionAt : request?.createdAt;
    const at = timeMs(requestedAt) || timeMs(status === "completed-unread" ? thread.latestRunCompletedAt : thread.updatedAt) ||
      timeMs(thread.latestRunCompletedAt) || 0;
    const candidate = { key, thread, status, request, at };
    if (!hidden.has(key)) {
      const previous = candidates.get(key);
      if (!previous || attentionOrder.indexOf(status) <= attentionOrder.indexOf(previous.status)) candidates.set(key, candidate);
      continue;
    }
    let parent = parents.get(key);
    const seen = new Set([key]);
    while (parent && hidden.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      const ancestor = threads.get(parent);
      parent = ancestor && visible(ancestor, now) ? parents.get(parent) : undefined;
    }
    const main = threads.get(parent);
    if (!main || hidden.has(parent) || !visible(main, now)) continue;
    const rollup = { ...candidate, key: parent, thread: main, childKey: key, child: thread };
    const previous = candidates.get(parent);
    if (!previous || attentionOrder.indexOf(status) < attentionOrder.indexOf(previous.status) ||
        (previous.childKey && compare(rollup, previous) < 0)) candidates.set(parent, rollup);
  }
  return [...candidates.values()].sort(compare);
}

return { attentionOrder, isCompletedRun, isUnread, canMarkUnread, rowStatus, resultToken, taskGroup, attentionRows };
})();
modules["src/runtime/row-commands.js"] = (() => {
const commandNames = {
  archive: "归档会话", unread: "标为未读", branch: "创建聊天分支", rename: "重命名会话", pin: "置顶会话",
  tasks: "查看子任务", chats: "查看关联聊天", origin: "查看来源会话", snooze: "暂缓",
  "copy-thread": "复制链接", copy: "复制其他", settle: "收尾会话",
  delete: "删除会话", export: "导出 Markdown", "regenerate-title": "重新生成标题", context: "查看上下文窗口",
  up: "上移一位", down: "下移一位", customize: "自定义快捷操作…"
};
const menuChoices = Object.keys(commandNames).filter(id => id !== "customize");
const iconChoices = menuChoices.filter(id => id !== "delete");
const extensionChoices = ["branch", "tasks", "chats", "origin", "context", "export"];
const menuDefaults = ["rename", "pin", "tasks", "chats", "origin", "delete"];

function selectedCommands(value, choices, limit = choices.length) {
  return [...new Set(value)].filter(id => choices.includes(id)).slice(0, limit);
}

return { commandNames, menuChoices, iconChoices, extensionChoices, menuDefaults, selectedCommands };
})();
modules["src/runtime/folder-drop.js"] = (() => {
const { slots } = modules["src/adapters/selectors.js"];

const heading = 'button[data-sidebar-row^="folder:"][aria-expanded]';

function folderDropTargets(page, list, row, pins, folder) {
  const homeButton = () => [...list.querySelectorAll(heading)].find(button =>
    !button.closest("[inert]") && button.dataset.sidebarRow === folder.name);
  const moreButton = () => [...list.querySelectorAll("button[data-sidebar-parent]")].find(button =>
    button.dataset.sidebarParent === folder.name && button.dataset.sidebarRow === `${folder.name}:more` && !button.closest("[inert]"));
  let hoverTimer, temporary, marked, expandedMore;

  function restore() {
    if (expandedMore) {
      expandedMore = false;
      const more = moreButton();
      if (more?.querySelector("svg.rotate-180")) more.click();
    }
    if (!temporary) return;
    temporary = false;
    const button = homeButton();
    if (button?.getAttribute("aria-expanded") === "true") button.click();
  }
  function mark(node) {
    if (marked === node) return;
    marked?.removeAttribute("data-irisrail-unpin-target");
    marked = node;
    marked?.setAttribute("data-irisrail-unpin-target", "");
  }
  function show(target) {
    const onHeader = target?.kind === "header";
    const button = onHeader && target.button;
    if (button && button.getAttribute("aria-expanded") === "false") {
      hoverTimer ??= page.setTimeout(() => {
        hoverTimer = undefined;
        if (button.isConnected && button.getAttribute("aria-expanded") === "false") {
          temporary = true;
          button.click();
        }
      }, 500);
    } else {
      page.clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
    if (!onHeader && target?.kind !== "slot") restore();
    mark(onHeader ? button : null);
  }
  return {
    at(y, baseline, previous) {
      // Hit-test layout slots. Transforms on the lifted card and on moving
      // neighbours describe their animation, not a change of destination.
      const local = y - (pins.header.getBoundingClientRect().top - pins.header.offsetTop);
      if (local < pins.divider.offsetTop) return;
      let hit = baseline.find(item => !item.inert && item.offsetHeight && local >= item.offsetTop - 1 &&
        local < item.offsetTop + item.offsetHeight);
      // A card can lose its pinned padding as it crosses the boundary. Keep the
      // trailing edge of a visible folder row droppable throughout that shift.
      if (!hit) hit = baseline.find(item => {
        if (!item.matches(slots.row) || !item.querySelector(slots.button)?.dataset.sidebarParent?.startsWith("folder:")) return false;
        const bottom = item.offsetTop + item.offsetHeight;
        return item.offsetHeight && local >= bottom && local < bottom + 8;
      });
      if (!hit) return;
      if (hit === row && previous?.kind === "slot") return previous;
      const button = hit.querySelector(heading);
      const parent = button?.dataset.sidebarRow ?? hit.querySelector(slots.button)?.dataset.sidebarParent;
      if (!parent?.startsWith("folder:")) return;
      if (parent !== folder.name) return { kind: "foreign" };
      const header = button ?? homeButton();
      if (button || header?.getAttribute("aria-expanded") !== "true") return { kind: "header", button: header };
      const peers = baseline.filter(item => item.matches(slots.row) && item !== row &&
        item.querySelector(slots.button)?.dataset.sidebarParent === folder.name && item.checkVisibility({ visibilityProperty: true }));
      const index = peers.indexOf(hit);
      if (index < 0) return;
      const head = hit.querySelector(slots.button);
      const middle = hit.offsetTop + (head.getBoundingClientRect().top - hit.getBoundingClientRect().top) + head.offsetHeight / 2;
      return { kind: "slot", peers, to: local < middle ? index : index + 1 };
    },
    show,
    restore,
    showMore() {
      if (homeButton()?.getAttribute("aria-expanded") !== "true") return false;
      const more = moreButton();
      if (!more || more.disabled || more.querySelector("svg.rotate-180")) return false;
      expandedMore = true;
      more.click();
      return true;
    },
    end(keepOpen) {
      page.clearTimeout(hoverTimer);
      mark(null);
      if (!keepOpen) restore();
    }
  };
}

return { folderDropTargets };
})();
modules["src/runtime/rows.js"] = (() => {
const { realRows, slots } = modules["src/adapters/selectors.js"];
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { folderVisualOrder, manualSection, reorderItems } = modules["src/adapters/order.mjs"];
const { shadowHost, element, iconButton, tooltip, dragScrolling } = modules["src/runtime/controls.js"];
const { rowStatus } = modules["src/runtime/attention.js"];
const { commandNames } = modules["src/runtime/row-commands.js"];
const { showRowShortcuts } = modules["src/adapters/native-menu.mjs"];
const { t } = modules["src/runtime/i18n.js"];
const { folderDropTargets } = modules["src/runtime/folder-drop.js"];

function formatDuration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` :
    `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function duration(thread, now = Date.now()) {
  if (!thread) return "";
  const running = isRunning(thread);
  const start = timeMs((running && thread.activityRunStartedAt) || thread.latestRunStartedAt);
  const end = running ? now : timeMs(thread.latestRunCompletedAt);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? formatDuration(end - start) : "";
}

function promptDuration(thread, children = []) {
  if (!thread || isRunning(thread)) return "";
  const parentEnd = timeMs(thread.latestRunCompletedAt);
  if (!Number.isFinite(parentEnd)) return "";
  const authored = timeMs(thread.latestUserAuthoredMessageAt);
  const runStart = Math.min(...[thread.latestRunRequestedAt, thread.latestRunStartedAt].map(timeMs).filter(Number.isFinite));
  const start = Number.isFinite(authored) && authored <= parentEnd ? Math.min(authored, runStart) : runStart;
  if (!Number.isFinite(start) || parentEnd < start) return "";
  let end = parentEnd;
  for (const { thread: child } of children) {
    if (!(timeMs(child.createdAt) >= start || timeMs(child.latestRunStartedAt) >= start)) continue;
    if (isRunning(child)) return "";
    const completed = timeMs(child.latestRunCompletedAt);
    if (Number.isFinite(completed)) end = Math.max(end, completed);
  }
  return formatDuration(end - start);
}

function setRowAttribute(row, name, value) {
  if (!value) {
    if (row.hasAttribute(name)) row.removeAttribute(name);
  } else if (row.getAttribute(name) !== value) row.setAttribute(name, value);
}

function statusSlot(button) {
  if (!button) return null;
  if (button.matches(cardKind)) return button.querySelector('[class~="group/sidebar-status-slot"]');
  if (!button.matches(`${folderKind}, ${slimKind}`)) return null;
  return button.querySelector(":scope > span.ml-auto.shrink-0:not(.mt-0\\.5, .mt-0\\.5 *), " +
    ":scope > :first-child:not(.mt-0\\.5) > span.ml-auto.shrink-0, :scope > div.contents > span.ml-auto.shrink-0");
}

function relativeTimestamp(text) {
  return /^(?:刚刚|(?:just )?now|\d+\s*(?:s|sec(?:ond)?s?|m|min(?:ute)?s?|h|hr?s?|hours?|d|days?|w|weeks?|mo|months?|y|years?)(?:\s+ago)?|\d+\s*(?:秒钟?|分钟?|小时|天|周|个?月|年)(?:前)?)$/i.test(text.trim());
}

const cardKind = '[data-testid="sidebar-row-card"]';
const folderKind = '[data-testid="sidebar-row-folder"]';
const slimKind = '[data-testid="sidebar-row-slim"]';
function rowSection(parent, thread, prefs) {
  if (parent.startsWith("folder:")) return thread?.pinnedAt || thread?.archivedAt ? null : parent;
  return manualSection(thread, { ...prefs, shelf: parent.replace(/^shelf:/, "") });
}

function domStatus(row, surface, time, status, feedback, authority) {
  const key = row.dataset.threadItem, previous = feedback.get(key);
  const waiting = row.querySelector('[data-sidebar-row] span.text-muted-foreground > svg.lucide-circle-dot-dashed');
  const badge = surface?.querySelector('svg.lucide-shield-question-mark') ? "waiting-approval" :
    surface?.querySelector('svg.lucide-message-circle-question-mark, .bg-indigo-500, .bg-violet-500') ? "waiting-input" :
    surface?.querySelector('svg.text-success-foreground, .text-success-foreground svg, .bg-emerald-500') ? "completed-unread" : null;
  const next = { authority, badge, override: previous?.override };
  if (previous && authority !== previous.authority) next.override = undefined;
  else if (badge && badge !== previous?.badge) next.override = badge;
  else if (!badge && previous?.badge) next.override = time && previous.badge === "completed-unread" ? "idle" : undefined;
  if (["waiting-approval", "waiting-input", "waiting-action", "failed", "thread-wait"].includes(status) ||
      (status === "running" && !["waiting-approval", "waiting-input"].includes(next.override))) next.override = undefined;
  feedback.set(key, next);
  if (waiting && !["waiting-approval", "waiting-input", "waiting-action", "failed", "blocked"].includes(status)) return "thread-wait";
  return next.override ?? (status !== "idle" || authority ? status : null);
}

function setRowAppearance(row, flags, status) {
  setRowAttribute(row, "data-irisrail-state", (flags.status || flags.rowStripe) && status);
  setRowAttribute(row, "data-irisrail-tint", flags.status && status && "true");
  setRowAttribute(row, "data-irisrail-stripe", flags.rowStripe && "true");
}

function decorateRows(sidebar, threads, flags, promptDurations, feedback, authorityFor, attention) {
  for (const draft of sidebar?.querySelectorAll('li:not([inert], [inert] *) > [data-testid="sidebar-draft-row"]') ?? []) {
    setRowAppearance(draft.parentElement, flags, "draft");
  }
  for (const row of sidebar?.querySelectorAll('li:is([data-irisrail-duration], [data-irisrail-hide-timestamp]):is([inert], [inert] *)') ?? []) {
    row.removeAttribute("data-irisrail-duration");
    row.removeAttribute("data-irisrail-hide-timestamp");
    const slot = row.querySelector("[data-irisrail-timestamp-slot]");
    slot?.removeAttribute("data-irisrail-timestamp-slot");
    slot?.removeAttribute("data-irisrail-run-time");
  }
  const observed = new Set();
  for (const row of realRows(sidebar)) {
    const key = row.dataset.threadItem, thread = threads.get(key), button = row.querySelector(slots.button);
    const slot = statusSlot(button);
    const inlineTime = button?.querySelector('span.truncate.tabular-nums[class~="shrink-[0.01]"]');
    const stamp = inlineTime ?? slot?.firstElementChild;
    const stampSlot = inlineTime ?? slot;
    const time = stamp && !stamp.matches('svg, button, [aria-hidden="true"].tabular-nums') &&
      !stamp.querySelector('svg, button, .inline-flex, [aria-hidden="true"] .tabular-nums') &&
      relativeTimestamp(stamp.textContent);
    const event = attention?.get(key);
    let status = event?.status ?? (thread && rowStatus(thread));
    if (feedback) {
      observed.add(key);
      const authority = authorityFor(key, thread, event);
      status = domStatus(row, slot ?? button, time, status ?? "idle", feedback, authority) ?? status;
      if (status === "completed-unread" && thread?.latestRunQuiet) status = "idle";
    }
    if ((!status || ["idle", "running", "completed-unread"].includes(status)) &&
        button?.querySelector("span.text-muted-foreground > svg.lucide-circle-dot-dashed")) status = "thread-wait";
    if ((!status || status === "idle") && button?.querySelector('[data-testid^="sidebar-draft-indicator-"]')) status = "draft";
    setRowAppearance(row, flags, status);
    const span = time && flags.duration && promptDurations?.get(key);
    const hideTimestamp = !span && flags.hideNativeTimestamp && !isRunning(thread) && time;
    setRowAttribute(row, "data-irisrail-duration", span);
    setRowAttribute(row, "data-irisrail-hide-timestamp", hideTimestamp && "true");
    const marked = row.querySelector("[data-irisrail-timestamp-slot]");
    if (marked && marked !== stampSlot) {
      marked.removeAttribute("data-irisrail-timestamp-slot");
      marked.removeAttribute("data-irisrail-run-time");
    }
    if (stampSlot) {
      setRowAttribute(stampSlot, "data-irisrail-timestamp-slot", (span || hideTimestamp) && "true");
      setRowAttribute(stampSlot, "data-irisrail-run-time", span);
    }
  }
  if (feedback) for (const key of feedback.keys()) if (!observed.has(key)) feedback.delete(key);
}

function sidebarOrdering() {
  const applied = new Map(), marked = new Set(), previewedMoves = new Map();
  function settleMoves(mutations) {
    if (!previewedMoves.size) return;
    const changedLists = new Set(mutations.filter(record => record.type === "childList" && record.target.tagName === "UL" &&
      [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 && !node.inert)).map(record => record.target));
    for (const [row, slot] of previewedMoves) {
      if (!row.isConnected) { previewedMoves.delete(row); continue; }
      if (!changedLists.has(row.parentElement)) continue;
      previewedMoves.delete(row);
      const top = row.offsetTop;
      for (const animation of row.getAnimations()) {
        const frames = animation.effect?.getKeyframes();
        if (frames?.length !== 2 || frames[0].opacity !== undefined || frames[1].opacity !== undefined ||
            frames[0].transform !== `translateY(${slot.from - top}px)` || frames[1].transform !== "translateY(0px)") continue;
        // T3 animates the list from its last layout pass. Subtract only the distance
        // IrisRail already moved this row, leaving any subsequent host layout shift.
        const remaining = slot.to - top;
        if (remaining) animation.effect.setKeyframes([{ transform: `translateY(${remaining}px)` }, { transform: "translateY(0px)" }]);
        else animation.finish();
        break;
      }
    }
  }
  function sync(styles) {
    for (const [item, original] of applied) if (!styles.has(item)) {
      if (item.style.order === original.applied) item.style.setProperty("order", original.value, original.priority);
      applied.delete(item);
    }
    const lists = new Set();
    for (const [item, order] of styles) {
      lists.add(item.parentElement);
      const previous = applied.get(item);
      if (!previous || item.style.order !== previous.applied) {
        applied.set(item, { value: item.style.order, priority: item.style.getPropertyPriority("order"), applied: order });
      } else previous.applied = order;
      if (item.style.order !== order) item.style.order = order;
    }
    for (const list of marked) if (!lists.has(list)) { list.removeAttribute("data-irisrail-ordered"); marked.delete(list); }
    for (const list of lists) if (!marked.has(list)) { list.dataset.irisrailOrdered = "true"; marked.add(list); }
  }
  return {
    recordMove(rows, render) {
      const before = rows.map(row => row.offsetTop);
      render();
      rows.forEach((row, index) => {
        const from = previewedMoves.get(row)?.from ?? before[index], to = row.offsetTop;
        if (from === to) previewedMoves.delete(row);
        else previewedMoves.set(row, { from, to });
      });
    },
    settleMoves,
    render(sidebar, threads, prefs, saved, optimistic) {
      if (!sidebar) previewedMoves.clear();
      const groups = new Map(), lists = new Map(), styles = new Map();
      for (const row of realRows(sidebar)) {
        if (!row.parentElement.matches("ul")) continue;
        const link = row.querySelector(slots.button);
        const name = link && rowSection(link.dataset.sidebarParent ?? "", threads.get(row.dataset.threadItem), prefs);
        if (!name) continue;
        if (!lists.has(row.parentElement)) lists.set(row.parentElement, new Map());
        lists.get(row.parentElement).set(row, name);
      }
      for (const [list, eligible] of lists) {
        const children = [...list.children], ordered = children.slice();
        const sections = [];
        let group;
        for (const [index, row] of children.entries()) {
          const name = eligible.get(row);
          if (!name) { group = null; continue; }
          if (group?.name !== name) {
            group = { list, name, rows: [], slots: [] };
            sections.push(group);
          }
          if (!row.checkVisibility({ visibilityProperty: true })) continue;
          group.rows.push(row);
          group.slots.push(index);
          groups.set(row, group);
        }
        for (const group of sections) {
          const byId = new Map(group.rows.map(row => [row.dataset.threadItem, row]));
          const ids = [...byId.keys()], desired = group.name.startsWith("folder:") ? saved[group.name] :
            optimistic(list, group.name, ids)?.ids;
          if (!desired?.length) continue;
          const sorted = folderVisualOrder(ids, desired).map(id => byId.get(id));
          group.slots.forEach((slot, index) => { ordered[slot] = sorted[index]; });
          group.rows = sorted;
        }
        if (ordered.some((row, index) => row !== children[index])) ordered.forEach((row, index) => styles.set(row, String(index)));
      }
      sync(styles);
      return groups;
    },
    dispose() { previewedMoves.clear(); sync(new Map()); }
  };
}

const pinHeader = '[data-testid="sidebar-pinned-header"]', pinDivider = '[data-testid="sidebar-pinned-divider"]';

function rowHeaderHeight(head) {
  // A fractional translation can paint an 84px header at 83.99998px.
  // Align both height keyframes to Chromium's 1/64 CSS pixel layout precision.
  return Math.round(head.getBoundingClientRect().height * 64) / 64;
}

function pinnedSection(list) {
  const header = list.querySelector(`:scope > ${pinHeader}:not([inert])`);
  const divider = list.querySelector(`:scope > ${pinDivider}:not([inert])`);
  if (!header || !divider) return null;
  const rows = [];
  for (let item = header.nextElementSibling; item; item = item.nextElementSibling) {
    if (item === divider) return { header, divider, rows };
    if (item.matches(slots.row) && item.checkVisibility({ visibilityProperty: true })) rows.push(item);
  }
  return null;
}

function rowDrag(page, sidebar, currentGroup, commit, { canPin, pinAt, unpinFolder, unpinAt, extendUnpinOrder, wrongFolder }) {
  const line = element(page.document, "div", "ir-row-drop");
  const shifts = new Map();
  let drag, landing, pendingTransfer;
  function clearShifts() {
    for (const animation of shifts.values()) animation.cancel();
    shifts.clear();
  }
  function finishLanding() {
    if (!landing) return;
    landing.animation.cancel();
    delete landing.row.dataset.irisrailLanding;
    landing = null;
  }
  function clearPreview(list, children) {
    list.removeAttribute("data-irisrail-preview");
    for (const item of children) item.style.removeProperty("--ir-preview-order");
  }
  function clearTransferSize(row) {
    delete row.dataset.irisrailPinTransfer;
    delete row.dataset.irisrailUnpinTransfer;
    delete row.dataset.irisrailUnpinHold;
    row.style.removeProperty("--ir-pin-inset");
  }
  function clearTransfer(pending, restore = false) {
    if (!pending || pending !== pendingTransfer) return;
    pending.resize.disconnect();
    if (restore) pending.targets?.restore();
    pending.folderHeader?.removeAttribute("data-irisrail-pin-folder");
    clearPreview(pending.list, pending.children);
    clearTransferSize(pending.row);
    pending.row.style.removeProperty("--ir-row-drag-y");
    pendingTransfer = null;
  }
  function endDrag(keepPreview = false) {
    if (!drag) return;
    const { events, handle, pointer, row, group, scroll } = drag;
    scroll?.stop();
    drag.pins?.header.removeAttribute("data-irisrail-pin-label");
    drag.targets?.end(keepPreview);
    if (!keepPreview) {
      clearPreview(group.list, drag.children);
      clearTransferSize(row);
    }
    delete row.dataset.irisrailDragging;
    row.style.removeProperty("--ir-row-drag-y");
    drag = null;
    events.abort();
    line.remove();
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }
  function cancel() {
    finishLanding();
    clearShifts();
    clearTransfer(pendingTransfer, true);
    endDrag();
  }
  function visualOrder(children) {
    return children.slice().sort((left, right) => Number(page.getComputedStyle(left).order) - Number(page.getComputedStyle(right).order));
  }
  function validate() {
    if (pendingTransfer && (!pendingTransfer.list.isConnected ||
        (!pendingTransfer.row.isConnected && !pendingTransfer.revealing))) clearTransfer(pendingTransfer);
    if (!drag) return;
    const current = currentGroup(drag.row);
    if (sidebar() !== drag.side || current?.list !== drag.group.list || current.name !== drag.group.name ||
        !current.list.isConnected || current.rows.length !== drag.group.rows.length || !current.rows.every((row, index) =>
          row === drag.group.rows[index] && row.dataset.threadItem === drag.ids[index] &&
          row.querySelector(slots.button)?.dataset.sidebarParent === drag.parents[index] &&
          row.checkVisibility({ visibilityProperty: true }))) { cancel(); return; }
    const children = current.list.children;
    if (children.length === drag.children.length && drag.children.every((item, index) => item === children[index])) return true;
    // The host mounts and retires folder rows when hover opens or closes a
    // project. Keep the captured pin, but resolve its destination again.
    if (!drag.targets || !drag.pinSection.divider.isConnected || !drag.pinSection.header.isConnected) { cancel(); return; }
    clearPreview(current.list, drag.children);
    clearTransferSize(drag.row);
    drag.children = [...children];
    drag.baseline = visualOrder(drag.children);
    drag.drop = drag.to = drag.point = undefined;
    return true;
  }
  function preview(layout) {
    layout.forEach((item, index) => item.style.setProperty("--ir-preview-order", index));
    drag.group.list.dataset.irisrailPreview = "";
  }
  function animatePreview(change) {
    if (page.matchMedia("(prefers-reduced-motion: reduce)").matches) { change(); return; }
    const { row, side, children } = drag, area = side.getBoundingClientRect();
    const positions = new Map();
    for (const item of children) {
      if (item === row || item.inert) continue;
      const box = item.getBoundingClientRect();
      if (box.height && box.bottom >= area.top && box.top < area.bottom) positions.set(item, box.top);
    }
    clearShifts();
    change();
    for (const [item, oldTop] of positions) {
      const distance = oldTop - item.getBoundingClientRect().top;
      if (Math.abs(distance) < .5) continue;
      const animation = item.animate([{ translate: `0 ${distance}px` }, { translate: "0 0" }],
        { duration: 130, easing: "cubic-bezier(.2,.8,.25,1)" });
      shifts.set(item, animation);
      animation.onfinish = () => { if (shifts.get(item) === animation) shifts.delete(item); };
    }
  }
  function placeInPins(y) {
    const { pins, row, baseline } = drag;
    const top = pins.header.getBoundingClientRect().top;
    const origin = top - pins.header.offsetTop;
    if (y < top || y > origin + pins.divider.offsetTop + 2) return false;
    // The grip crosses a header's midpoint. All of its expanded links belong to that
    // header, even while the whole block is animating to another slot.
    const before = pins.rows.find(item => {
      const head = (item.querySelector(slots.button) ?? item).getBoundingClientRect();
      const inset = head.top - item.getBoundingClientRect().top;
      return y < origin + item.offsetTop + inset + head.height / 2;
    });
    const to = before ? pins.rows.indexOf(before) : pins.rows.length;
    if (drag.pinTo !== to) animatePreview(() => {
      const layout = baseline.filter(item => item !== row);
      layout.splice(layout.indexOf(before ?? pins.divider), 0, row);
      if (pins.rows.length) row.style.setProperty("--ir-pin-inset", page.getComputedStyle(pins.rows[0]).paddingTop);
      row.dataset.irisrailPinTransfer = "";
      drag.pinTo = to;
      preview(layout);
    });
    return true;
  }
  function placeInGroup(x, y, area) {
    const { group, row, from } = drag;
    const origin = row.getBoundingClientRect();
    const siblings = group.rows.filter(item => item !== row);
    const top = Math.min(origin.top, siblings[0]?.getBoundingClientRect().top ?? origin.top);
    const bottom = Math.max(origin.bottom, siblings.at(-1)?.getBoundingClientRect().bottom ?? origin.bottom);
    const pointedRow = page.document.elementFromPoint(x, y)?.closest("li[data-thread-item]");
    const inside = x >= area.left && x < area.right && y >= top - 16 && y <= bottom + 16 &&
      (!pointedRow || group.rows.includes(pointedRow));
    const before = siblings.findIndex(item => {
      const head = item.querySelector(slots.button).getBoundingClientRect();
      return y < (head.top + head.bottom) / 2;
    });
    const to = inside ? (before < 0 ? siblings.length : before) : from;
    if (drag.to !== to) {
      drag.to = to;
      const layout = drag.baseline.slice();
      const ordered = reorderItems(group.rows, from, to);
      group.slots.forEach((slot, index) => { layout[slot] = ordered[index]; });
      preview(layout);
    }
    return inside;
  }
  function placeInFolder(drop) {
    const { row, baseline, group, from } = drag;
    const previous = drag.drop;
    drag.drop = drop;
    if (drop?.kind === "slot") {
      const { peers, to } = drop;
      if (previous?.kind === "slot" && previous.to === to && previous.peers.length === peers.length &&
          peers.every((item, index) => item === previous.peers[index])) return;
      animatePreview(() => {
        const layout = baseline.filter(item => item !== row);
        const index = peers[to] ? layout.indexOf(peers[to]) : layout.indexOf(peers.at(-1)) + 1;
        layout.splice(index, 0, row);
        row.style.setProperty("--ir-pin-inset", page.getComputedStyle(peers[0]).paddingTop);
        row.dataset.irisrailUnpinTransfer = "";
        drag.to = from;
        preview(layout);
      });
    } else if (previous?.kind === "slot" || (drop && drag.to !== from)) {
      animatePreview(() => {
        clearTransferSize(row);
        clearPreview(group.list, drag.children);
        drag.to = from;
      });
    }
  }
  function place(event) {
    if (!validate()) return;
    const area = drag.side.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    const { group, row, from } = drag;
    const inSidebar = x >= area.left && x < area.right && y >= area.top && y < area.bottom;
    const inPins = drag.pins && inSidebar && placeInPins(y);
    const drop = drag.targets && inSidebar ? drag.targets.at(y, drag.baseline, drag.drop) : undefined;
    if (drag.targets) {
      placeInFolder(drop);
      drag.targets.show(drop);
    }
    drag.point = { x, y };
    let inside = false;
    if (!inPins && drag.pinTo !== undefined) animatePreview(() => {
      drag.pinTo = undefined;
      drag.to = undefined;
      clearTransferSize(row);
      clearPreview(group.list, drag.children);
      inside = placeInGroup(x, y, area);
    });
    else if (!inPins && !drop) inside = placeInGroup(x, y, area);
    const { to } = drag;
    const box = row.getBoundingClientRect();
    const inset = inPins || drop?.kind === "slot" ? parseFloat(page.getComputedStyle(row).paddingTop) - drag.startInset : 0;
    row.style.setProperty("--ir-row-drag-y", `${inside || ((drag.pins || drag.targets) && inSidebar) ? y - drag.grabY - box.top - inset : 0}px`);
    if (!inPins && drop?.kind !== "slot" && (to === from || drop)) line.remove();
    else {
      const edge = !inPins && to > from ? box.bottom : box.top;
      Object.assign(line.style, { left: `${box.left + 4}px`, width: `${box.width - 8}px`, top: `${edge}px` });
      if (!line.isConnected) drag.side.append(line);
    }
  }
  function land(row, head, from) {
    const offset = from - head.getBoundingClientRect().top;
    if (!head.isConnected || Math.abs(offset) <= .5 || page.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    finishLanding();
    row.dataset.irisrailLanding = "";
    const animation = row.animate({ "--ir-row-drag-y": [`${offset}px`, "0px"] },
      { duration: 130, easing: "cubic-bezier(.2,.8,.25,1)" });
    landing = { row, animation };
    animation.onfinish = () => { if (landing?.animation === animation) finishLanding(); };
  }
  function settleTransferMoves(pin, card) {
    const reduceMotion = page.matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const item of pin.list.children) {
      if (item.inert) continue;
      const from = pin.tops.get(item) ?? (item === card ? pin.tops.get(pin.row) : undefined);
      const top = item.offsetTop, remaining = from === undefined ? 0 : from - top;
      let matched = false;
      const frames = [{ transform: `translateY(${remaining}px)` }, { transform: "translateY(0px)" }];
      for (const animation of item.getAnimations()) {
        const hostFrames = animation.effect?.getKeyframes();
        if (hostFrames?.length !== 2 || !hostFrames[0].transform?.startsWith("translateY(") ||
            hostFrames[1].transform !== "translateY(0px)") continue;
        matched = true;
        if (reduceMotion) animation.finish();
        else if (from === undefined && hostFrames[0].opacity !== undefined) {
          animation.effect.setKeyframes([{ opacity: 0 }, { opacity: 1 }]);
        } else if (Math.abs(remaining) < 1) animation.finish();
        else animation.effect.setKeyframes(frames);
      }
      if (!pin.positioned && !matched && Math.abs(remaining) >= 1 && !reduceMotion) {
        item.animate(frames, { duration: 150, easing: "ease-out" });
      }
      // Newly revealed rows are already in their intended slots when the
      // host runs a second list animation for the actual unpin.
      if (from === undefined) pin.tops.set(item, top);
    }
  }
  function transfer(head, liftedTop) {
    const { row, group, children, folder, targets, drop, pins, pinTo } = drag;
    const placement = drop?.kind === "slot" ? { ids: drop.peers.map(item => item.dataset.threadItem), to: drop.to } : null;
    const positioned = !folder || !!placement;
    // T3 also retires the source folder heading if its last row was pinned.
    const folderHeader = folder ? null : children.find(item => item.firstElementChild?.dataset.sidebarRow === group.name);
    if (folderHeader) folderHeader.setAttribute("data-irisrail-pin-folder", "");
    const pending = { row, key: row.dataset.threadItem, list: group.list, children, folderHeader, folder, targets, placement, positioned,
      peers: placement && new Map(drop.peers.map(item => [item.dataset.threadItem, item])) };
    pendingTransfer = pending;
    endDrag(true);
    if (!positioned) {
      row.dataset.irisrailUnpinHold = "";
      row.style.setProperty("--ir-row-drag-y", `${liftedTop - head.getBoundingClientRect().top}px`);
    }
    const measure = () => {
      if (pendingTransfer !== pending || !head.isConnected || head.matches(folderKind) === !!folder) return;
      pending.headHeight = rowHeaderHeight(head);
      pending.tops = new Map(pending.children.map(item => [item, item.offsetTop]));
      if (!positioned) pending.tops.set(row, head.getBoundingClientRect().top - group.list.getBoundingClientRect().top);
    };
    measure();
    pending.resize = new page.ResizeObserver(measure);
    for (const item of [head, row, group.list]) pending.resize.observe(item);
    const isCurrent = () => pendingTransfer === pending && sidebar()?.contains(row) && !row.closest("[inert]") &&
      row.dataset.threadItem === pending.key;
    const operation = folder ? unpinAt(row, folder, placement, isCurrent, () => {
      pending.dispatched = true;
      // Reveal the seventh slot before the native update can retire a visible
      // neighbour with an open drawer (or omit the returned thread entirely).
      if (placement) pending.revealing = targets.showMore();
    }) : pinAt(row, pins.rows, pinTo);
    void operation.then(ok => {
      if (ok) pending.confirmed = true;
      else if (pendingTransfer === pending) {
        const from = head.getBoundingClientRect().top;
        finishLanding();
        clearShifts();
        clearTransfer(pending, true);
        land(row, head, from);
      }
    });
    if (positioned) land(row, head, liftedTop);
  }
  return {
    settle(mutations, renderOrdering, transferRelations) {
      const pin = pendingTransfer;
      if (!pin || !mutations.some(record => record.type === "childList" &&
          (record.target === pin.list || record.target.dataset?.threadItem === pin.key))) return;
      const folderRows = pin.folder && realRows(pin.list).filter(item => item.parentElement === pin.list &&
        item.querySelector(slots.button)?.dataset.sidebarParent === pin.folder.name);
      const card = pin.folder ? folderRows.find(item => item.dataset.threadItem === pin.key) :
        pinnedSection(pin.list)?.rows.find(item => item.dataset.threadItem === pin.key);
      // With exactly six rows there was no "Show more" until unpinning added
      // the seventh. Open the new control during the host's first commit.
      if (pin.dispatched && pin.placement && !pin.revealing && !pin.row.isConnected &&
          (!card || folderRows.filter(item => pin.peers.has(item.dataset.threadItem)).length < pin.peers.size) && pin.targets.showMore()) {
        pin.revealing = true;
        return;
      }
      if (pin.dispatched && pin.placement && pin.revealing) {
        const extra = folderRows.filter(item => item.dataset.threadItem !== pin.key && !pin.peers.has(item.dataset.threadItem));
        if (extra.length) extendUnpinOrder(pin.key, pin.folder, pin.placement, extra.map(item => item.dataset.threadItem));
        if (pin.row.isConnected && pin.row.querySelector(slots.button)?.matches(cardKind)) {
          if (extra.some(item => !item.style.getPropertyValue("--ir-preview-order"))) {
            const layout = visualOrder([...pin.list.children].filter(item => !item.inert && !extra.includes(item)));
            const peers = new Set([pin.row, ...pin.peers.values()]);
            layout.splice(layout.findLastIndex(item => peers.has(item)) + 1, 0, ...extra);
            layout.forEach((item, index) => item.style.setProperty("--ir-preview-order", index));
            pin.children = layout;
            settleTransferMoves(pin);
          }
          return;
        }
      }
      const head = card?.querySelector(slots.button);
      if (!head || head.matches(folderKind) !== !!pin.folder) return;
      // A newly mounted content-visibility:auto row reports its intrinsic
      // placeholder height for the first paint, even with the drawer attached.
      // Measure the whole block before discounting the host's FLIP transforms.
      card.dataset.irisrailMeasuring = "";
      transferRelations(pin.row, card);
      const replacements = new Set([card]);
      if (pin.peers) for (const peer of folderRows) {
        const previous = pin.peers.get(peer.dataset.threadItem);
        if (!previous || previous === peer) continue;
        transferRelations(previous, peer);
        peer.dataset.irisrailMeasuring = "";
        replacements.add(peer);
        pin.tops.set(peer, pin.tops.get(previous));
      }
      clearTransfer(pin);
      if (pin.folder || pin.list.hasAttribute("data-irisrail-ordered")) renderOrdering();
      // Resize the replacement's header in normal flow so its entire drawer
      // and the rows below it follow the same motion.
      const height = rowHeaderHeight(head), reduceMotion = page.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const measured = () => { for (const item of replacements) delete item.dataset.irisrailMeasuring; };
      if (Math.abs(pin.headHeight - height) > .5 && !reduceMotion) {
        const resize = head.animate([
          { height: `${pin.headHeight}px`, overflow: "clip", boxSizing: "border-box" },
          { height: `${height}px`, overflow: "clip", boxSizing: "border-box" }
        ], { duration: 160, easing: "ease-in-out" });
        resize.onfinish = resize.oncancel = measured;
      } else page.requestAnimationFrame(() => page.requestAnimationFrame(measured));
      if (landing?.row === pin.row && pin.row !== card) {
        delete pin.row.dataset.irisrailLanding;
        card.dataset.irisrailLanding = "";
        landing.animation.effect.target = card;
        landing.row = card;
      }
      settleTransferMoves(pin, card);
    },
    start(event, row, lifted) {
      if (drag || event.button !== 0 || !event.isPrimary || (pendingTransfer && !pendingTransfer.confirmed)) return;
      clearTransfer(pendingTransfer);
      clearShifts();
      const group = currentGroup(row);
      if (!group) return;
      const pinSection = pinnedSection(group.list);
      const pins = pinSection && canPin(row) ? pinSection : null;
      const folder = pinSection && unpinFolder(row);
      if (group.rows.length < 2 && !pins && !folder) return;
      event.stopPropagation();
      const handle = event.currentTarget, head = handle.parentElement, pointer = event.pointerId, events = new AbortController();
      const from = group.rows.indexOf(row);
      const children = [...group.list.children];
      let grabY = event.clientY - row.getBoundingClientRect().top;
      if (landing?.row === row) {
        // Catch a returning card where its grip is painted. The row's layout
        // slot stays at the destination throughout the landing animation.
        landing.animation.pause();
        grabY -= parseFloat(page.getComputedStyle(row).getPropertyValue("--ir-row-drag-y")) || 0;
      } else finishLanding();
      const side = sidebar(), targets = folder && folderDropTargets(page, group.list, row, pinSection, folder);
      drag = { handle, pointer, events, row, group, pins, pinSection, folder, targets, side, from, to: from,
        startX: event.clientX, startY: event.clientY, grabY, children,
        startInset: parseFloat(page.getComputedStyle(row).paddingTop), baseline: visualOrder(children),
        ids: group.rows.map(item => item.dataset.threadItem), parents: group.rows.map(item => item.querySelector(slots.button)?.dataset.sidebarParent) };
      const on = (type, run) => page.addEventListener(type, run, { capture: true, signal: events.signal });
      on("pointermove", move => {
        if (move.pointerId !== pointer) return;
        if (!drag.active) {
          if (Math.hypot(move.clientX - drag.startX, move.clientY - drag.startY) < 5) return;
          finishLanding();
          drag.active = true;
          lifted();
          handle.setPointerCapture(pointer);
          row.dataset.irisrailDragging = "true";
          if (pins && !pins.rows.length) pins.header.dataset.irisrailPinLabel = t(page.document, "置顶会话");
          drag.scroll = dragScrolling(group.list, place, { boundary: drag.side });
        }
        move.stopPropagation(); move.preventDefault();
        drag.scroll.move(move); place(move);
      });
      on("pointerup", up => {
        if (up.pointerId !== pointer) return;
        if (!drag.active) { endDrag(); landing?.animation.play(); return; }
        up.stopPropagation();
        const liftedTop = head.getBoundingClientRect().top;
        if (!validate()) return;
        if (up.clientX !== drag.point?.x || up.clientY !== drag.point?.y) place(up);
        if (!drag) return;
        const { to, pinTo, drop } = drag;
        if (pinTo !== undefined || (drop && drop.kind !== "foreign")) {
          transfer(head, liftedTop);
        } else {
          cancel();
          if (!drop && to !== from) void commit(row, to);
          land(row, head, liftedTop);
          if (drop?.kind === "foreign") wrongFolder(row, folder);
        }
      });
      on("pointercancel", event => { if (event.pointerId === pointer) cancel(); });
      on("keydown", event => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); cancel(); } });
      on("blur", event => { if (event.target === page) cancel(); });
      handle.addEventListener("lostpointercapture", cancel, { signal: events.signal });
    },
    validate, cancel
  };
}

function sharedClock(tick, timers = globalThis) {
  let interval = null;
  return active => {
    if (active && interval === null) interval = timers.setInterval(tick, 1000);
    if (!active && interval !== null) { timers.clearInterval(interval); interval = null; }
  };
}

function rowTools(document, act, startDrag) {
  const entries = new Map();
  const page = document.defaultView;
  let openEntry, pendingFocus;
  function closeMenu(focus = false, hidePopover = true) {
    if (!openEntry) return;
    const { menu, more, host, menuEvents } = openEntry;
    openEntry = null;
    menuEvents?.abort(); host.removeAttribute("data-open");
    if (hidePopover && menu.matches(":popover-open")) menu.hidePopover();
    more.setAttribute("aria-expanded", "false");
    if (focus && more.isConnected) more.focus({ preventScroll: true });
  }
  function fit(entry) {
    const { host, target, slot, more, buttons, model } = entry;
    if (!host.isConnected || !host.getClientRects().length) return;
    const siblings = host.parentElement, head = siblings.matches(".contents") ? siblings.parentElement : siblings;
    const style = page.getComputedStyle(head), px = value => parseFloat(value) || 0;
    const nativeActions = slot?.querySelector(":scope > .items-stretch:has(> button)");
    const controls = [...target.querySelectorAll("button")].filter(node => node.offsetWidth &&
      (nativeActions?.contains(node) || page.getComputedStyle(node).pointerEvents !== "none"));
    const native = new Set(), slotNative = new Set();
    for (const button of controls) {
      if (button.querySelector(".lucide-pin,.lucide-pin-off")) native.add("pin");
      else if (slot?.contains(button)) {
        if (button.querySelector(".lucide-check,.lucide-undo2")) { native.add("settle"); slotNative.add("settle"); }
        if (button.querySelector(".lucide-clock,.lucide-alarm-clock-off")) { native.add("snooze"); slotNative.add("snooze"); }
      }
    }
    const bounds = slot?.getBoundingClientRect();
    const overhang = bounds ? Math.max(0, (nativeActions?.offsetWidth ?? 0) - bounds.width,
      ...controls.filter(node => slot.contains(node)).map(node => bounds.left - node.getBoundingClientRect().left)) : 0;
    const peers = [...siblings.children].filter(node => node !== slot && node !== host && node.getClientRects().length &&
      !["absolute", "fixed"].includes(page.getComputedStyle(node).position));
    const flexibleTitle = peers.find(node => node.matches(".truncate,.flex-1"));
    const title = flexibleTitle ?? peers.find(node => node.tagName === "SPAN" && !node.querySelector("svg"));
    const fixed = peers.filter(node => node !== title).reduce((width, node) => width + node.getBoundingClientRect().width, 0);
    const space = head.clientWidth - px(style.paddingInlineStart) - px(style.paddingInlineEnd) - (bounds?.width ?? 0) - overhang -
      fixed - px(style.columnGap) * (peers.length + Number(!!slot));
    const titleBelow = target.matches(cardKind) && siblings !== target && siblings.nextElementSibling?.querySelector(".truncate");
    const iconWidth = 21, preferredRowContent = 128;
    const fixedTitleWidth = !flexibleTitle && title ? title.getBoundingClientRect().width : 0;
    // The card's first line carries the project name. Its conversation title has its own line.
    const fontSize = px(style.fontSize);
    const shortcutCount = [...buttons.keys()].filter(id => model.applicable(id) && !native.has(id)).length;
    const allTools = iconWidth + shortcutCount * (iconWidth + 1);
    const projectMinimum = space - allTools >= fontSize * 1.5 ? 1.5 : 2;
    const titleSpace = Math.max(fixedTitleWidth, fontSize * (titleBelow ? projectMinimum : 4));
    const toolbarSpace = Math.min(entry.row.clientWidth - preferredRowContent, space - titleSpace);
    host.style.marginInlineEnd = overhang ? `${overhang}px` : "";
    more.hidden = space < iconWidth + fixedTitleWidth;
    let remaining = Math.max(0, Math.floor((toolbarSpace - iconWidth) / (iconWidth + 1)));
    entry.direct = slotNative;
    for (const [id, button] of buttons) {
      button.hidden = !model.applicable(id) || native.has(id) || remaining === 0;
      if (!button.hidden) { remaining--; entry.direct.add(id); }
    }
  }
  function menuChoices(entry) {
    const { model, buttons } = entry;
    return [...new Set([...buttons.keys(), ...model.shortcuts, "customize"])].filter(id => !entry.openDirect.has(id) && model.applicable(id))
      .map(id => [id, model.labels[id] ?? commandNames[id], !!model.disabled[id]]);
  }
  function syncMenu(entry) {
    const { menu, model } = entry, menuItems = menuChoices(entry);
    const signature = JSON.stringify(menuItems);
    if (entry.menuSignature !== signature) {
      const focus = menu.querySelector(":focus")?.dataset.command;
      menu.replaceChildren(...menuItems.map(([id, label, disabled]) => {
        const button = element(document, "button", "", label);
        button.type = "button"; button.dataset.command = id; button.disabled = disabled;
        button.setAttribute("role", "menuitem");
        if (id === "copy" || (id === "snooze" && !model.labels.snooze)) button.setAttribute("aria-haspopup", "menu");
        return button;
      }));
      entry.menuSignature = signature;
      if (focus) (menu.querySelector(`[data-command="${focus}"]:enabled`) ?? menu.querySelector("button:enabled"))?.focus();
    }
  }
  function make(row, target) {
    const { host, shadow } = shadowHost(document, "row");
    const listeners = new AbortController(), { signal } = listeners;
    const entry = { row, key: row.dataset.threadItem, host, target, listeners, buttons: new Map() };
    const tools = element(document, "div", "ir-row-actions");
    tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", "会话操作");
    const strip = element(document, "div", "ir-action-strip");
    const menu = element(document, "div", "ir-row-menu");
    menu.popover = "auto"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "更多会话操作");
    const more = iconButton(document, "more", "更多会话操作", event => {
      if (openEntry === entry) { closeMenu(true); return; }
      closeMenu(); fit(entry);
      const anchor = more.getBoundingClientRect();
      entry.openDirect = new Set(entry.direct);
      openEntry = entry; host.dataset.open = ""; more.setAttribute("aria-expanded", "true");
      entry.menuEvents = new AbortController();
      const choices = menuChoices(entry).map(([id, label, disabled]) => [id, t(document, label), disabled]);
      more.focus({ preventScroll: true });
      const source = event.detail === 0 ? "keyboard" : "mouse";
      if (showRowShortcuts(page, target, anchor, choices, entry.menuEvents.signal, id => {
        closeMenu(); if (id && entry.model.applicable(id)) void act(id, row, entry.key, more);
      }, source)) return;
      syncMenu(entry); menu.showPopover();
      menu.style.left = Math.max(4, Math.min(page.innerWidth - menu.offsetWidth - 4, anchor.right - menu.offsetWidth)) + "px";
      menu.style.top = Math.max(4, anchor.bottom + menu.offsetHeight + 4 <= page.innerHeight ? anchor.bottom + 3 : anchor.top - menu.offsetHeight - 3) + "px";
      menu.querySelector("button:enabled")?.focus({ preventScroll: true });
    });
    more.dataset.action = "more";
    more.setAttribute("aria-expanded", "false"); more.setAttribute("aria-haspopup", "menu");
    menu.addEventListener("beforetoggle", event => {
      if (event.newState === "closed" && openEntry === entry) closeMenu(false, false);
    });
    menu.addEventListener("click", event => {
      const button = event.target.closest("button:enabled");
      if (button) { closeMenu(true); void act(button.dataset.command, row, entry.key, more); }
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); closeMenu(true); return; }
      if (event.key === "Tab") { closeMenu(true); return; }
      const items = [...menu.querySelectorAll("button:enabled")], index = items.indexOf(event.target);
      const next = { Home: 0, End: items.length - 1, ArrowDown: (index + 1) % items.length,
        ArrowUp: (index + items.length - 1) % items.length }[event.key];
      if (next !== undefined) { event.preventDefault(); items[next]?.focus(); }
    });
    for (const type of ["click", "dblclick", "pointerdown", "keydown"]) host.addEventListener(type, event => event.stopPropagation());
    menu.addEventListener("contextmenu", event => event.stopPropagation());
    const grip = target.querySelector(":scope > .ir-row-grip") ?? element(document, "span", "ir-row-grip");
    grip.setAttribute("aria-hidden", "true");
    let suppressClick = false;
    target.addEventListener("pointerdown", () => { suppressClick = false; }, { capture: true, signal });
    grip.addEventListener("pointerdown", event => startDrag(event, row, () => { suppressClick = true; }), { signal });
    target.addEventListener("click", event => {
      if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopImmediatePropagation(); }
    }, { capture: true, signal });
    target.addEventListener("keydown", event => {
      if (!entry.model.sortable || event.target !== target) return;
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      void act(event.key === "ArrowUp" ? "up" : "down", row);
    }, { capture: true, signal });
    for (const type of ["pointerenter", "focusin"]) target.addEventListener(type, () => fit(entry), { signal });
    tools.append(strip, more); shadow.append(tools, menu);
    return Object.assign(entry, { tools, strip, more, menu, grip, originalKeys: target.getAttribute("aria-keyshortcuts") });
  }
  function remove(entry) {
    if (openEntry === entry) closeMenu();
    setRowAttribute(entry.target, "aria-keyshortcuts", entry.originalKeys);
    entry.row.removeAttribute("data-irisrail-sortable");
    entry.listeners.abort(); entry.grip.remove(); entry.host.remove(); entries.delete(entry.row);
    resize.unobserve(entry.row);
    if (entry.slot) resize.unobserve(entry.slot);
  }
  const resize = new page.ResizeObserver(records => {
    const rows = new Set(records.map(({ target }) => target.closest("li[data-thread-item]")));
    for (const row of rows) if (entries.has(row)) fit(entries.get(row));
  });
  return {
    render(rows, flags, options) {
      const visible = new Set(rows);
      for (const [row, entry] of entries) if (!visible.has(row) || entry.key !== row.dataset.threadItem ||
          entry.target !== row.querySelector(slots.button)) remove(entry);
      for (const row of rows) {
        const target = row.querySelector(slots.button);
        if (!target?.matches(`${cardKind},${slimKind},${folderKind}`)) continue;
        const model = options(row), slot = statusSlot(target);
        const first = target.firstElementChild, fallback = first?.matches("div.flex, div.items-center, div.contents") ? first : target;
        let ui = entries.get(row);
        if (!flags.actions && !model.draggable) { if (ui) remove(ui); continue; }
        if (!ui) { ui = make(row, target); entries.set(row, ui); resize.observe(row); }
        ui.model = model;
        if (ui.slot !== slot) {
          if (ui.slot) resize.unobserve(ui.slot);
          ui.slot = slot;
          if (slot) resize.observe(slot);
        }
        if (model.draggable && ui.grip.parentNode !== target) target.append(ui.grip);
        if (!model.draggable && ui.grip.isConnected) ui.grip.remove();
        if (flags.actions && (slot ? slot.previousElementSibling !== ui.host : ui.host.parentElement !== fallback)) {
          if (slot) slot.before(ui.host); else fallback.append(ui.host);
        }
        if (!flags.actions && ui.host.isConnected) { if (openEntry === ui) closeMenu(); ui.host.remove(); }
        setRowAttribute(row, "data-irisrail-sortable", model.draggable && "true");
        setRowAttribute(target, "aria-keyshortcuts", model.sortable ?
          [ui.originalKeys, "Alt+ArrowUp Alt+ArrowDown"].filter(Boolean).join(" ") : ui.originalKeys);
        if (ui.iconOrder !== flags.rowIcons.join(",")) {
          ui.buttons.clear(); ui.strip.replaceChildren();
          for (const id of flags.rowIcons) {
            const item = iconButton(document, id, commandNames[id], () => { void act(id, row, ui.key, item); });
            item.dataset.action = id; ui.strip.append(item); ui.buttons.set(id, item);
          }
          ui.iconOrder = flags.rowIcons.join(",");
        }
        for (const [id, item] of ui.buttons) {
          item.disabled = !!model.disabled[id];
          const label = model.labels[id] ?? commandNames[id];
          setRowAttribute(item, "aria-label", label);
          tooltip(item, model.tips[id] ?? label);
        }
        fit(ui);
        if (openEntry === ui && ui.menu.matches(":popover-open")) syncMenu(ui);
        if (pendingFocus?.key === ui.key && (pendingFocus.target !== target || pendingFocus.previous !== row.previousElementSibling)) {
          if (document.activeElement === document.body) target.focus({ preventScroll: true });
          pendingFocus = null;
        }
      }
      if (pendingFocus && ![document.body, pendingFocus.target].includes(document.activeElement)) pendingFocus = null;
    },
    closeMenu,
    rememberReorderFocus(row) {
      const target = entries.get(row)?.target;
      if (document.activeElement === target) pendingFocus = { key: row.dataset.threadItem, target, previous: row.previousElementSibling };
    },
    dispose() { resize.disconnect(); for (const entry of entries.values()) remove(entry); pendingFocus = null; }
  };
}

return { duration, promptDuration, relativeTimestamp, rowSection, decorateRows, sidebarOrdering, rowDrag, sharedClock, rowTools };
})();
modules["src/runtime/side-chat-reads.js"] = (() => {
const { splitKey } = modules["src/adapters/selectors.js"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { loadValue } = modules["src/runtime/controls.js"];

const keyPrefix = "irisrail.sideChatRead.v1:";

// T3 can visit a thread as soon as it opens. After the initial migration use the actual
// assistant message in view, including its revision if the same message is updated.
function sideChatReads(document, changed) {
  const page = document.defaultView, receipts = new Map(), watched = new Map();
  function save(key, receipt) {
    receipts.set(key, receipt);
    try { page.localStorage.setItem(keyPrefix + key, JSON.stringify(receipt)); }
    catch { /* Keep the receipt in this window when storage is unavailable. */ }
  }
  function unread(key, thread, reply, open = false) {
    if (thread?.relationshipToParent !== "side_chat") return false;
    const at = timeMs(reply?.updatedAt);
    if (!open && !Number.isFinite(at)) return false;
    if (!receipts.has(key)) {
      const stored = loadValue(page.localStorage, keyPrefix + key, null);
      if (stored) receipts.set(key, stored);
      else save(key, !open && timeMs(thread.lastVisitedAt) >= at ? { id: reply.id, at } : { at: 0 });
    }
    const read = receipts.get(key);
    if (!Number.isFinite(at)) return false;
    return at > read.at || (at === read.at && reply.id !== read.id);
  }
  function forget(key) {
    watched.get(key)?.observer.disconnect();
    watched.delete(key);
  }
  function stopWatching() {
    for (const key of watched.keys()) forget(key);
  }
  function sync(threads, replies, routeKey, childKey) {
    const active = new Set();
    if (!document.hidden && document.hasFocus()) {
      for (const key of [routeKey, childKey]) {
        if (!replies.has(key)) continue;
        const reply = replies.get(key);
        if (!unread(key, threads.get(key), reply, true)) continue;
        const { id, updatedAt } = reply, at = timeMs(updatedAt);
        const { environmentId, threadId } = splitKey(key), escape = page.CSS.escape;
        const pane = key === childKey && document.querySelector(`[data-side-chat-pane="${escape(threadId)}"]:not([inert], [inert] *)`);
        if (key === childKey && !pane) continue;
        const citation = `[data-assistant-citation-source="${escape(id)}"][data-assistant-citation-thread="${escape(threadId)}"][data-assistant-citation-environment="${escape(environmentId)}"]`;
        const row = `[data-message-id="${escape(id)}"][data-message-role="assistant"]`;
        const node = [...(pane || document).querySelectorAll(pane ? `${citation}, ${row}` : citation)].find(item =>
          item.closest("[data-timeline-root], [data-chat-message-timeline]") &&
          item.closest("[data-side-chat-pane]") === (pane || null) &&
          !item.closest("[inert], [hidden], [data-slot=composer-host]") &&
          item.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
        if (!node) continue;
        active.add(key);
        const existing = watched.get(key);
        if (existing?.node === node && existing.id === id && existing.at === at) continue;
        forget(key);
        const observer = new page.IntersectionObserver(entries => {
          if (watched.get(key)?.observer !== observer || document.hidden || !document.hasFocus() ||
              !node.isConnected || !entries.some(entry => entry.isIntersecting && entry.intersectionRect.height > 0 && entry.intersectionRect.width > 0)) return;
          save(key, { id, at }); forget(key); changed();
        });
        watched.set(key, { node, id, at, observer });
        observer.observe(node);
      }
    }
    for (const key of watched.keys()) if (!active.has(key)) forget(key);
  }
  function storage(event) {
    if (event.key === null) receipts.clear();
    else if (event.key.startsWith(keyPrefix)) receipts.delete(event.key.slice(keyPrefix.length));
    else return;
    changed();
  }
  page.addEventListener("storage", storage);
  page.addEventListener("blur", stopWatching);
  page.addEventListener("focus", changed);
  return { unread, sync, dispose() {
    stopWatching();
    page.removeEventListener("storage", storage);
    page.removeEventListener("blur", stopWatching);
    page.removeEventListener("focus", changed);
  } };
}

return { sideChatReads };
})();
modules["src/runtime/relations.js"] = (() => {
const { isDelegatedJob, relationSource, subagentBadge } = modules["src/adapters/subagents.mjs"];
const { slots, splitKey } = modules["src/adapters/selectors.js"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { resultToken, rowStatus, taskGroup } = modules["src/runtime/attention.js"];
const { element, icon, shadowHost } = modules["src/runtime/controls.js"];
const { showRelationMenu } = modules["src/adapters/native-menu.mjs"];
const { t } = modules["src/runtime/i18n.js"];
const { sideChatReads } = modules["src/runtime/side-chat-reads.js"];

const kinds = { jobs: "子任务", chats: "关联聊天" };
const priority = ["review", "running", "me", "results", "failure", "blocked", "other", "inactive", "history", "read-failure"];
const summaryStates = [
  ["review", "waiting-approval", "待审批"], ["running", "running", "运行中"], ["failure", "failed", "失败"]
];

function scopedProjection(snapshot, ref) {
  return snapshot?.projection?.thread?.id === ref.threadId && (!snapshot.environmentId || snapshot.environmentId === ref.environmentId)
    ? snapshot.projection : null;
}

function forkPoint(snapshot, ref, runId) {
  const projection = scopedProjection(snapshot, ref);
  const run = runId && projection?.runs?.find(item => item.id === runId && (!item.threadId || item.threadId === ref.threadId));
  if (!run) return null;
  const message = run.userMessageId && projection.messages?.find(item => item.id === run.userMessageId && item.role === "user" &&
    (!item.threadId || item.threadId === ref.threadId) && (item.runId === runId || (item.runId == null && item.threadId === ref.threadId)));
  const text = typeof message?.text === "string" ? message.text.trim().replace(/\s+/gu, " ") : "";
  const excerpt = [...text].slice(0, 100).join("");
  return { ordinal: Number.isSafeInteger(run.ordinal) && run.ordinal > 0 ? run.ordinal : null,
    messageId: message?.id ?? null, excerpt: excerpt.length < text.length ? `${excerpt}…` : excerpt };
}

function runProviderInstance(snapshot, ref, runId) {
  return scopedProjection(snapshot, ref)?.runs?.find(run =>
    run.id === runId && (!run.threadId || run.threadId === ref.threadId))?.providerInstanceId;
}

function selectedRelationHistory(readHistory, changed) {
  let request;
  function clear() {
    request?.controller.abort();
    request = null;
  }
  function select(key, token, project) {
    if (request && request.key === key && request.token === token) return request;
    clear();
    if (!token || !readHistory) return null;
    const controller = new AbortController(), ref = splitKey(key);
    const current = { key, token, controller };
    request = current;
    Promise.resolve().then(() => controller.signal.aborted ? null : readHistory(ref, controller.signal)).then(snapshot => {
      if (request === current) current.value = project(snapshot, ref);
    }).catch(() => { current.error = true; current.value = undefined; }).finally(() => {
      if (request !== current) return;
      changed();
    });
    return current;
  }
  return { clear, select };
}

function taskLabel(thread, group) {
  if (group === "me") {
    if (thread.pendingRuntimeRequest?.kind === "auth_refresh") return "需刷新鉴权";
    if (thread.pendingRuntimeRequest?.kind === "user_input") return "待我答复";
    if (!thread.pendingRuntimeRequest && thread.needsUserAction) return "需要我处理";
    return thread.pendingRuntimeRequest ? "待审批" : "待我审查";
  }
  if (group === "history") return thread.status === "failed" ? "失败" : "完成";
  return { failure: "失败", results: "完成", other: "等待子任务", blocked: "受阻",
    running: "运行中", inactive: "未运行" }[group];
}

function taskRank(thread, group, status) {
  if (group === "history" && thread.status === "failed") return "read-failure";
  if (status === "waiting-action") return group;
  if (group === "me" && !["user_input", "auth_refresh"].includes(thread.pendingRuntimeRequest?.kind)) return "review";
  return group;
}

function firstTime(...values) {
  for (const value of values) {
    const stamp = timeMs(value);
    if (Number.isFinite(stamp)) return stamp;
  }
  return 0;
}

function taskTimes(thread, group) {
  const submittedAt = firstTime(thread.latestRunRequestedAt, thread.createdAt);
  let eventTime;
  if (group === "me") eventTime = thread.pendingRuntimeRequest?.createdAt ?? thread.needsUserActionAt ?? thread.latestRunCompletedAt;
  else if (["results", "failure", "history"].includes(group)) eventTime = thread.latestRunCompletedAt;
  else if (["running", "blocked", "other"].includes(group)) eventTime = thread.activityRunStartedAt;
  return { at: firstTime(eventTime, thread.latestRunStartedAt, submittedAt), submittedAt };
}

function summaryCounts(jobs) {
  const counts = { review: 0, running: 0, failure: 0 };
  for (const { rank } of jobs) if (Object.hasOwn(counts, rank)) counts[rank]++;
  return counts;
}

function createRelations(document, { rightOpen, sideChatAction, canAddSideChat, readHistory, readSideReply, openSource, canLocateRun, openRun, onRead, generationFor }) {
  const entries = new Map(), expanded = new Map(), readTokens = new Map(), runInstances = new Map();
  const preview = shadowHost(document, "task-preview");
  let threads = new Map(), groups = new Map(), rows = [], flags = {}, providers, environmentLabel, routeKey, activeChild;
  let previewIdentity, previewOpen, restOpen = false, previewSignature, pendingFocus, contextMenu;
  const storeKey = key => `irisrail.relationRead.v1:${key}`;
  const epoch = key => generationFor?.(splitKey(key).environmentId);
  const openedRun = selectedRelationHistory(readHistory, refresh);
  const sideReads = sideChatReads(document, refresh);
  const replies = new Map();

  function appearance(host) {
    host.toggleAttribute("data-task-stripe", !!flags.subtaskStripe);
    host.toggleAttribute("data-task-tint", !!flags.subtaskTint);
  }

  function seenResult(key, thread) {
    const token = resultToken(thread);
    if (!token) return false;
    if (!readTokens.has(key)) {
      try { readTokens.set(key, document.defaultView.localStorage.getItem(storeKey(key))); }
      catch { readTokens.set(key, null); }
    }
    return readTokens.get(key) === token;
  }
  function trackOpenedTask() {
    const key = activeChild ?? routeKey, thread = threads.get(key);
    if ((!flags.subagents && !flags.composerSubtasks) || !isDelegatedJob(thread)) { openedRun.clear(); return; }
    const runId = thread.activeRunId ?? thread.latestRunId;
    const generation = epoch(key);
    const data = openedRun.select(key, runId && JSON.stringify([runId, generation]), (snapshot, ref) => runProviderInstance(snapshot, ref, runId));
    if (data?.value) runInstances.set(key, { id: runId, epoch: generation, instanceId: data.value });
    const token = resultToken(thread);
    if (!token || taskGroup(thread) === "me" || seenResult(key, thread)) return;
    readTokens.set(key, token);
    try { document.defaultView.localStorage.setItem(storeKey(key), token); } catch { /* Still read in this window. */ }
    document.defaultView.queueMicrotask(onRead);
  }
  function fold(parentKey) {
    expanded.get(parentKey)?.history?.clear();
    expanded.delete(parentKey);
  }
  function plain(tag, text, className = "") {
    const node = element(document, tag, className, text);
    node.translate = false;
    return node;
  }
  function button(text, action, focusId, className = "ir-rel-link") {
    const node = element(document, "button", className, text);
    node.type = "button";
    node.dataset.focus = focusId;
    node.addEventListener("click", event => action(node, event));
    return node;
  }
  function countButton(label, counts, open, action, id, className) {
    const node = button(undefined, action, id, className);
    node.setAttribute("aria-expanded", String(open));
    node.append(element(document, "span", "ir-rel-count", label));
    for (const [rank, status, text] of summaryStates) {
      if (!counts?.[rank]) continue;
      const badge = element(document, "small", "ir-rel-badge", `${text} ${counts[rank]}`);
      badge.dataset.status = status;
      node.append(" ", badge);
    }
    return node;
  }
  function refocus(root, id, scroll = false) {
    const target = id && [...root.querySelectorAll("[data-focus]")].find(node => node.dataset.focus === id);
    if (!target) return false;
    if (scroll) target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    target.focus({ preventScroll: true });
    return true;
  }
  function executor(key, thread) {
    const run = runInstances.get(key);
    const instanceId = run && run.id === (thread.activeRunId ?? thread.latestRunId) && run.epoch === epoch(key) ?
      run.instanceId : thread.executorInstanceId ?? thread.providerInstanceId;
    return subagentBadge(instanceId, providers?.(splitKey(key).environmentId));
  }
  function itemViews(parentKey, kind, withBadges = true) {
    const views = (groups.get(parentKey)?.[kind] ?? []).map(({ key, thread }) => {
      const job = kind === "jobs";
      const status = job || flags.sideChatColors ? rowStatus(thread) : null;
      const group = job ? taskGroup(thread, seenResult(key, thread), status) : null;
      const badge = withBadges && group ? executor(key, thread) : null;
      const label = group ? taskLabel(thread, group) : null;
      const rank = taskRank(thread, group, status);
      const tone = rank === "results" || rank === "history" ? "completed" : status;
      const accent = job && status !== "waiting-action" ?
        { review: "waiting-approval", running: "running", results: "completed", failure: "failed", other: "thread-wait" }[rank] :
        status === "idle" ? null : status;
      const envLabel = flags.multiEnvSupport ? environmentLabel?.(key, parentKey) : null;
      return { key, title: thread.title || thread.id, group, badge, rank, tone, ...(group && withBadges && taskTimes(thread, group)),
        accent, ...(envLabel && { envLabel }),
        unreadReply: kind === "chats" && flags.sideChatUnread && sideReads.unread(key, thread, replies.get(key), key === activeChild || key === routeKey),
        label, sideChat: thread.relationshipToParent === "side_chat",
        current: key === activeChild && parentKey === routeKey };
    });
    return kind === "jobs" && withBadges ? views.sort((left, right) => priority.indexOf(left.rank) - priority.indexOf(right.rank) ||
      right.at - left.at || right.submittedAt - left.submittedAt || left.key.localeCompare(right.key)) : views;
  }
  function openOriginal(parentKey, childKey, fullWidth) {
    const thread = threads.get(childKey), ref = splitKey(childKey), parent = splitKey(parentKey);
    if (!thread) return;
    if (ref.environmentId !== parent.environmentId) openSource(ref);
    else rightOpen(ref.environmentId, parent.threadId, ref.threadId, fullWidth);
  }
  function closeContextMenu(focus = false) {
    if (!contextMenu) return;
    const { menu, trigger, listeners } = contextMenu;
    contextMenu = null;
    listeners.abort();
    menu?.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (focus && trigger.isConnected) trigger.focus({ preventScroll: true });
  }
  function showContextMenu(event, trigger, parentKey, item) {
    if (!event.isTrusted) return;
    event.preventDefault(); event.stopPropagation();
    closeContextMenu();
    const page = document.defaultView, listeners = new AbortController();
    const rect = trigger.getBoundingClientRect();
    const pointing = event.type === "contextmenu" && event.button !== -1 && (event.clientX || event.clientY);
    const x = pointing ? event.clientX : rect.left, y = pointing ? event.clientY : rect.bottom;
    const choices = [["main", "在主视图中打开"]];
    if (item.sideChat) choices.push(["add", "添加到对话", !canAddSideChat(parentKey, item.key)], ["delete", "删除侧聊"]);
    const session = { trigger, root: trigger.getRootNode(), listeners };
    contextMenu = session;
    trigger.setAttribute("aria-expanded", "true");
    function choose(id) {
      if (contextMenu !== session || !session.trigger.isConnected) return;
      closeContextMenu(true);
      if (id === "main") openOriginal(parentKey, item.key, true);
      else if (item.sideChat && (id === "delete" || (id === "add" && canAddSideChat(parentKey, item.key)))) {
        void sideChatAction(parentKey, item.key, id);
      }
    }
    const offered = choices.map(([id, label, disabled]) => [id, t(document, label), !!disabled]);
    if (showRelationMenu(page, offered, { x: Math.round(x), y: Math.round(y) }, pointing ? "mouse" : "keyboard",
      listeners.signal, result => {
        if (result.unavailable) showFallback();
        else choose(result.action);
      })) return;
    showFallback();

    function showFallback() {
      if (contextMenu !== session || !session.trigger.isConnected) return;
      mountRelationMenu(session, choices, choose, x, y);
    }
  }
  function mountRelationMenu(session, choices, choose, x, y) {
    const { listeners, root } = session, page = document.defaultView;
    const menu = element(document, "div", "ir-row-menu ir-rel-menu");
    // On macOS contextmenu can precede pointerup. An auto popover then
    // light-dismisses during the same click that opened it.
    menu.popover = "manual"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "会话操作");
    for (const [id, label, disabled] of choices) {
      const option = element(document, "button", "", label);
      option.type = "button"; option.dataset.action = id; option.setAttribute("role", "menuitem");
      if (disabled) {
        option.disabled = true; option.title = "发送首条侧聊消息后可用";
      }
      if (id === "delete") menu.append(element(document, "hr"));
      menu.append(option);
    }
    menu.addEventListener("click", click => {
      click.stopPropagation();
      const choice = click.target.closest("button:enabled")?.dataset.action;
      if (click.isTrusted && choice) choose(choice);
    });
    menu.addEventListener("keydown", key => {
      key.stopPropagation();
      if (key.key === "Tab") { closeContextMenu(true); return; }
      if (key.key === "Escape") { key.preventDefault(); closeContextMenu(true); return; }
      const items = [...menu.querySelectorAll("button:enabled")], index = items.indexOf(key.target);
      const next = { Home: 0, End: items.length - 1, ArrowDown: (index + 1) % items.length,
        ArrowUp: (index + items.length - 1) % items.length }[key.key];
      if (next !== undefined) { key.preventDefault(); items[next].focus(); }
    });
    menu.addEventListener("toggle", toggle => {
      if (toggle.newState === "closed" && contextMenu?.menu === menu) closeContextMenu();
    });
    session.menu = menu;
    root.append(menu);
    page.addEventListener("pointerdown", down => {
      if (!down.composedPath().includes(menu)) closeContextMenu();
    }, { capture: true, signal: listeners.signal });
    page.addEventListener("blur", () => closeContextMenu(), { signal: listeners.signal });
    menu.showPopover();
    menu.style.left = `${Math.max(4, Math.min(x, page.innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, page.innerHeight - menu.offsetHeight - 4))}px`;
    menu.querySelector("button").focus({ preventScroll: true });
  }
  function relationItem(parentKey, item) {
    const open = event => {
      event.preventDefault();
      openOriginal(parentKey, item.key, event.ctrlKey || event.metaKey || event.button === 1);
    };
    const node = button(undefined, (_, event) => open(event), item.key, "ir-rel-item");
    const menu = event => showContextMenu(event, node, parentKey, item);
    node.setAttribute("aria-haspopup", "menu"); node.setAttribute("aria-expanded", "false");
    node.setAttribute("aria-keyshortcuts", "Shift+F10");
    node.addEventListener("contextmenu", menu);
    node.addEventListener("keydown", event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) menu(event);
    });
    node.addEventListener("auxclick", event => { if (event.button === 1) open(event); });
    const mark = plain("span", undefined, "ir-rel-mark");
    mark.setAttribute("aria-hidden", "true");
    if (item.badge) {
      mark.title = item.badge.name;
      if (item.badge.mark) mark.dataset.brand = item.badge.mark;
      else mark.append(icon(document, "tasks"));
      mark.append(plain("span", item.badge.text, "ir-provider-initials"));
    } else mark.append(icon(document, item.group ? "tasks" : item.sideChat ? "chat" : "branch"));
    const name = plain("span", item.title, "ir-rel-title");
    name.title = item.title;
    node.append(mark, name);
    if (item.envLabel) {
      const env = plain("small", item.envLabel, "ir-rel-env");
      env.title = item.envLabel;
      node.append(env);
    }
    if (item.accent) node.dataset.status = item.accent;
    if (item.unreadReply) {
      node.dataset.unreadReply = "";
      node.append(element(document, "span", "ir-reply-dot"), element(document, "span", "ir-rel-sr", "有未读回复"));
    }
    if (item.label) {
      const status = element(document, "small", "ir-rel-status");
      const outcome = element(document, "span", "ir-rel-outcome", item.label);
      outcome.dataset.status = item.tone;
      status.append(outcome);
      if (["results", "failure", "history"].includes(item.group)) {
        const readState = item.group === "history" ? "已读" : "未读";
        status.title = readState;
        status.append(" ", element(document, "span", "ir-rel-sr", readState));
      }
      node.append(status);
    }
    if (item.badge) node.append(plain("span", item.badge.name, "ir-rel-sr"));
    node.dataset.group = item.group ?? "chats";
    if (item.current) node.setAttribute("aria-current", "true");
    return node;
  }
  function originData(key, view) {
    const source = relationSource(key, threads);
    const request = view.history.select(source.key, source.runId,
      (snapshot, ref) => forkPoint(snapshot, ref, source.runId));
    const canJump = source.runId && (request?.value?.messageId || canLocateRun?.(source.ref, source.runId));
    return { source, request, canJump };
  }
  function originBody(parentKey, view, { source, request, canJump }) {
    const body = element(document, "div", "ir-rel-detail");
    const block = element(document, "div", "ir-rel-source");
    const link = button(undefined, () => openSource(source.ref), "source");
    link.append(plain("span", source.thread.title || source.ref.threadId));
    block.append(element(document, "h3", "", "来源会话"), link);
    if (source.runId) {
      const point = request?.value;
      block.append(element(document, "h3", "", "分支起点"));
      if (point?.ordinal) block.append(element(document, "p", "ir-rel-muted", `第 ${point.ordinal} 轮`));
      if (point?.excerpt) block.append(plain("p", point.excerpt));
      if (!point?.ordinal && !point?.excerpt) block.append(plain("code", source.runId));
      if (canJump) block.append(button("定位到分支起点", () => openRun(source.ref, source.runId, point?.messageId ?? undefined), "run"));
      if (request?.error) block.append(element(document, "p", "ir-rel-muted", "暂时读不到分支起点"));
    }
    body.append(block);
    const actions = element(document, "div", "ir-rel-detail-actions");
    if (request?.error) actions.append(button("重试", () => { view.history.clear(); refreshRows(); }, "retry"));
    actions.append(button("收起", () => {
      fold(parentKey); refresh(); rows.find(row => row.dataset.threadItem === parentKey)?.querySelector(slots.button)?.focus({ preventScroll: true });
    }, "close"));
    body.append(actions);
    return body;
  }
  function refreshPreview() {
    const parent = threads.get(routeKey);
    const shell = flags.composerSubtasks && groups.get(routeKey)?.jobs.length && [...document.querySelectorAll('[data-slot="composer-shell"] > [data-slot="composer-host"]')]
      .find(node => !node.closest("[data-side-chat-pane], [inert]") && node.checkVisibility())?.parentElement;
    if (!shell || !parent) { preview.host.remove(); previewSignature = undefined; return; }
    appearance(preview.host);
    if (preview.host.nextElementSibling !== shell) shell.before(preview.host);
    const identity = JSON.stringify([routeKey, parent.activeRunId ?? parent.latestRunId ?? null]);
    if (identity !== previewIdentity) {
      previewIdentity = identity; previewOpen = undefined; restOpen = false;
    }
    const ordered = itemViews(routeKey, "jobs"), active = ordered.filter(view => view.group === "me" || view.group === "running").slice(0, 2);
    const open = previewOpen ?? active.length > 0, remaining = ordered.filter(view => !active.includes(view));
    const signature = JSON.stringify([identity, ordered, open, restOpen]);
    if (previewSignature === signature) return;
    previewSignature = signature;
    const focus = preview.shadow.activeElement?.dataset.focus;
    const header = countButton(`子任务 ${ordered.length}`, summaryCounts(ordered), open, () => {
      previewOpen = !open; restOpen = false; refreshPreview();
    }, "preview", "ir-preview-toggle");
    const content = element(document, "div", "ir-preview-list");
    if (open) {
      for (const item of active.length ? active : ordered) content.append(relationItem(routeKey, item));
      if (active.length && remaining.length) {
        content.append(countButton(`其余 ${remaining.length} 项`, restOpen ? null : summaryCounts(remaining), restOpen,
          () => { restOpen = !restOpen; refreshPreview(); }, "remaining", "ir-preview-toggle"));
        if (restOpen) for (const item of remaining) content.append(relationItem(routeKey, item));
      }
    }
    preview.shadow.replaceChildren(header, content);
    if (focus && !refocus(preview.shadow, focus)) header.focus({ preventScroll: true });
  }
  function refreshRows() {
    const visible = new Set(rows);
    for (const [row, entry] of entries) {
      if (visible.has(row) && entry.key === row.dataset.threadItem && flags.subagents &&
          (groups.has(entry.key) || expanded.get(entry.key)?.kind === "origin")) continue;
      entry.host.remove(); entries.delete(row);
    }
    if (!flags.subagents) return;
    for (const row of rows) {
      const key = row.dataset.threadItem, group = groups.get(key), view = expanded.get(key);
      if (!group && view?.kind !== "origin") continue;
      let entry = entries.get(row);
      if (!entry) {
        entry = { ...shadowHost(document, "relation-links"), key };
        for (const type of ["click", "auxclick", "dblclick", "pointerdown", "contextmenu"]) entry.host.addEventListener(type, event => event.stopPropagation());
        entry.host.addEventListener("keydown", event => {
          event.stopPropagation();
          if (event.key !== "Escape" || !expanded.has(key)) return;
          event.preventDefault();
          const { kind } = expanded.get(key);
          fold(key);
          refresh();
          if (!refocus(entry.shadow, kind)) entry.host.parentElement?.querySelector(slots.button)?.focus({ preventScroll: true });
        });
        entries.set(row, entry);
      }
      if (entry.host.parentNode !== row) row.append(entry.host);
      appearance(entry.host);
      const jobs = group?.jobs.length ? itemViews(key, "jobs", view?.kind === "jobs") : [];
      const counts = summaryCounts(jobs), kind = view?.kind;
      const items = kind === "jobs" ? jobs : kind === "chats" ? itemViews(key, kind) : [];
      const data = kind === "origin" && originData(key, view), request = data?.request;
      const signature = JSON.stringify([jobs.length, group?.chats.length, counts, kind, items, request?.token,
        request?.error, data?.source?.key, data?.source?.thread.title, data?.canJump]);
      if (signature === entry.signature && entry.value === request?.value) continue;
      entry.signature = signature;
      entry.value = request?.value;
      const focus = entry.shadow.activeElement?.dataset.focus;
      const links = element(document, "div", "ir-rel-links");
      const content = element(document, "div", "ir-rel-list");
      for (const tab of Object.keys(kinds)) {
        if (!group?.[tab].length) continue;
        const toggle = countButton(`${kinds[tab]} ${group[tab].length}`, tab === "jobs" ? counts : null, kind === tab, trigger => {
          if (kind === tab) { fold(key); refresh(); } else openList(key, tab, trigger);
        }, tab);
        toggle.dataset.related = tab;
        links.append(toggle);
        if (kind === tab) links.append(content);
      }
      if (kind === "origin") content.append(originBody(key, view, data));
      else for (const item of items) {
        const wrap = element(document, "div", "ir-rel-entry");
        if (item.group === "history" || item.group === "inactive") wrap.dataset.history = "";
        const node = relationItem(key, item);
        if (item.group === "inactive") node.dataset.status = "idle";
        wrap.append(node);
        content.append(wrap);
      }
      entry.shadow.replaceChildren(...(links.childElementCount ? [links] : []), ...(kind === "origin" ? [content] : []));
      if (focus && !refocus(entry.shadow, focus)) refocus(entry.shadow, kind);
    }
    if (pendingFocus) {
      const { parentKey, id, row } = pendingFocus;
      const target = entries.get(row) ?? [...entries.values()].find(entry => entry.key === parentKey && entry.host.getClientRects().length);
      if (target?.key === parentKey && target.host.getBoundingClientRect().right > 0 && refocus(target.shadow, id, true)) pendingFocus = null;
    }
  }
  function refresh() {
    trackOpenedTask();
    replies.clear();
    if (!document.hidden && flags.subagents) {
      for (const key of [routeKey, activeChild]) if (threads.get(key)?.relationshipToParent === "side_chat") replies.set(key, null);
      if (flags.sideChatUnread) for (const row of rows) {
        const parent = row.dataset.threadItem;
        if (expanded.get(parent)?.kind !== "chats") continue;
        for (const { key, thread } of groups.get(parent)?.chats ?? []) {
          if (thread.relationshipToParent === "side_chat") replies.set(key, null);
        }
      }
      for (const key of replies.keys()) {
        replies.set(key, readSideReply(key, threads.get(key)));
      }
    }
    sideReads.sync(threads, replies, routeKey, activeChild);
    refreshRows(); refreshPreview();
  }
  function focusRequest(parentKey, id, trigger) {
    pendingFocus = { parentKey, id, row: trigger?.getRootNode().host?.closest("[data-thread-item]") };
  }
  function openList(parentKey, kind = "jobs", trigger) {
    if (!flags.subagents || !groups.get(parentKey)?.[kind]?.length) return false;
    fold(parentKey);
    expanded.set(parentKey, { kind, epoch: epoch(parentKey) });
    focusRequest(parentKey, kind, trigger);
    refresh();
    return true;
  }
  function openOrigin(key, trigger) {
    const source = relationSource(key, threads);
    if (!flags.subagents || !source) return false;
    fold(key);
    expanded.set(key, { kind: "origin", epoch: epoch(key), sourceKey: source.key, sourceEpoch: epoch(source.key),
      history: selectedRelationHistory(readHistory, () => { validate(); refreshRows(); }) });
    focusRequest(key, "source", trigger);
    refresh();
    return true;
  }
  function validate() {
    for (const [key, view] of expanded) {
      const { kind } = view;
      if (!flags.subagents || view.epoch !== epoch(key) ||
          (kind === "origin" ? relationSource(key, threads)?.key !== view.sourceKey || epoch(view.sourceKey) !== view.sourceEpoch :
            !groups.get(key)?.[kind]?.length)) fold(key);
    }
  }
  return { openList, openOrigin, seenResult, wantsReply: key => replies.has(key),
    transferRow(from, to) {
      const entry = entries.get(from);
      if (from === to || !entry || entry.key !== to.dataset.threadItem) return;
      entries.delete(from);
      entries.set(to, entry);
      to.append(entry.host);
      rows = rows.map(row => row === from ? to : row);
    },
    render(nextRows, state) {
      if (routeKey !== state.routeKey) closeContextMenu();
      if (routeKey !== state.routeKey || !state.flags.subagents) pendingFocus = null;
      ({ threads, groups, routeKey, flags, providers, environmentLabel, activeChild } = state);
      rows = nextRows;
      for (const key of runInstances.keys()) if (!threads.has(key)) runInstances.delete(key);
      validate(); refresh();
      if (contextMenu && !contextMenu.trigger.isConnected) {
        const { root, trigger } = contextMenu;
        const replacement = root.host.isConnected && [...root.querySelectorAll(".ir-rel-item")].find(node => node.dataset.focus === trigger.dataset.focus);
        if (replacement) { contextMenu.trigger = replacement; replacement.setAttribute("aria-expanded", "true"); }
        else closeContextMenu();
      }
    },
    dispose() {
      closeContextMenu();
      sideReads.dispose();
      openedRun.clear();
      for (const key of expanded.keys()) fold(key);
      for (const entry of entries.values()) entry.host.remove();
      entries.clear(); preview.host.remove();
    }
  };
}

return { forkPoint, runProviderInstance, selectedRelationHistory, taskLabel, createRelations };
})();
modules["src/runtime/notifications.js"] = (() => {
const { attentionRows } = modules["src/runtime/attention.js"];
const { statusLabel } = modules["src/runtime/controls.js"];
const { timeMs } = modules["src/adapters/metrics.mjs"];

const nativeModes = new Set(["notifications", "notifications-and-sound"]);
const childRuntime = new Set(["preparing", "starting", "running", "waiting"]);

function coveredByHost(entry, mode) {
  if (!nativeModes.has(mode)) return false;
  const { thread, child, request, status } = entry;
  if (status === "failed" || status === "completed-unread" || status === "waiting-action") return true;
  if (!request || request.kind === "auth_refresh") return false;
  if (!child) return true;
  const active = child.activityRunStatus === undefined ? childRuntime.has(child.status) : child.activityRunStatus !== null;
  // The host bubbles side chats and running child approvals. Ordinary child input stays on the child.
  return child.relationshipToParent === "side_chat" ||
    (child.relationshipToParent === "subagent" && active && (request.kind !== "user_input" || request.userOnly === true)) ||
    (status === "waiting-approval" && thread.pendingRuntimeRequest && !["user_input", "auth_refresh"].includes(thread.pendingRuntimeRequest.kind));
}

function completionToken(thread) {
  return [thread.latestRunId ?? null, timeMs(thread.latestRunCompletedAt)];
}

function eventToken({ thread, status, request, childKey, child }) {
  if (request) return JSON.stringify([childKey, request.id ?? request.kind, request.id ? null : request.createdAt]);
  if (status === "waiting-action") {
    const source = child ?? thread;
    return [childKey, source.needsUserActionAt ?? source.latestRunId ?? source.latestRunCompletedAt];
  }
  if (status === "completed-unread") return completionToken(thread);
  return thread.latestRunId ?? thread.latestRunCompletedAt ?? status;
}

function isScheduled(detail, runId) {
  return detail?.scheduledRuns?.some(run => run.runId === runId && run.scheduledTaskId);
}

function notificationTracker(deliver) {
  const environments = new Map();
  async function complete(frame, state, thread, value, event) {
    const { readDetail } = state.options;
    const runId = thread.latestRunId, environmentId = frame.ref.environmentId;
    const detail = frame.ref.threadId === thread.id ? frame.detail : null;
    if (runId && isScheduled(detail, runId)) return;
    if (!runId || !readDetail || (Array.isArray(detail?.scheduledRuns) && detail.sequence >= frame.shell.sequence)) {
      deliver(value);
      return;
    }
    try {
      if (isScheduled(await readDetail({ environmentId, threadId: thread.id }), runId)) return;
    } catch { /* Keep ordinary completion alerts available when the bounded detail cannot be read. */ }
    const policy = state.options;
    if (environments.get(environmentId) === state && state.completions.get(value.key) === event &&
        policy.enabled && policy.background && !nativeModes.has(policy.nativeMode) &&
        (policy.canDeliver?.() ?? true)) deliver(value);
  }
  return {
    forget: id => environments.delete(id),
    accept(frame, options) {
      const { enabled, background, nativeMode, now } = options;
      const id = frame.ref.environmentId, generation = frame.connectionGeneration;
      let state = environments.get(id);
      if (frame.shellSource !== "live" || !frame.shell) {
        if (state && state.generation !== generation) environments.delete(id);
        return;
      }
      const baseline = !state || state.generation !== generation;
      if (baseline) {
        state = { generation, seen: new Map(), sequence: -1 };
        environments.set(id, state);
      }
      state.options = options;
      if (frame.shell.sequence <= state.sequence) return;
      state.sequence = frame.shell.sequence;
      const threads = new Map(frame.shell.threads.map(thread => [`${id}:${thread.id}`, thread]));
      const pending = [];
      state.completions = new Map();
      for (const entry of attentionRows(threads, now)) {
        const { key, status, request, thread } = entry;
        const event = JSON.stringify([status, eventToken(entry)]);
        const completion = status === "completed-unread";
        if (completion && thread.completionHeld) continue;
        if (!entry.childKey && (completion || status === "failed") && thread.delegatedFrom?.environmentId &&
            thread.delegatedFrom.environmentId !== id) continue;
        if (completion && !thread.latestRunStopRequested) state.completions.set(key, event);
        const seen = state.seen.get(key) ?? new Set();
        state.seen.set(key, seen);
        if (!seen.has(event) && !baseline && enabled && background && !coveredByHost(entry, nativeMode) &&
            (!completion || !thread.latestRunStopRequested)) {
          const title = completion ? "会话已完成" : status === "failed" ? "会话失败" : statusLabel(status, request);
          const body = thread.title?.replace(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[邮箱]") || "打开会话";
          const value = { key, title, body };
          if (completion) pending.push(complete(frame, state, thread, value, event));
          else deliver(value);
        }
        seen.add(event);
      }
      for (const [key, thread] of threads) {
        if (!thread.latestRunCompletedAt || (!baseline && thread.completionHeld)) continue;
        const seen = state.seen.get(key) ?? new Set();
        seen.add(JSON.stringify(["completed-unread", completionToken(thread)]));
        state.seen.set(key, seen);
      }
      if (pending.length) return Promise.all(pending);
    }
  };
}

return { notificationTracker };
})();
modules["src/runtime/usage-trend.js"] = (() => {
const { compact } = modules["src/adapters/usage.mjs"];
const { adjacentUsageTurns } = modules["src/adapters/usage-analysis.mjs"];
const { element, control, svgNode } = modules["src/runtime/controls.js"];

function niceTop(peak) {
  const unit = 10 ** Math.floor(Math.log10(peak || 1));
  return ([1, 2, 4, 5, 8, 10].find(n => n * unit >= peak) ?? 10) * unit;
}

function associateEvents(recent, events) {
  const gaps = new Map();
  if (!recent.length || !Array.isArray(events) || !events.length) return gaps;
  const dated = events.map((event, index) => ({ event, index }))
    .filter(({ event }) => event && event.at != null && event.stream != null)
    .sort((a, b) => a.event.at - b.event.at || a.index - b.index);
  for (const item of dated) {
    const { event } = item;
    let beforePos = -1, afterPos = -1;
    for (let i = 0; i < recent.length; i++) {
      const r = recent[i];
      if (r.stream !== event.stream || r.at == null) continue;
      if (r.at < event.at) {
        beforePos = i;
      } else if (r.at === event.at) {
        const looksAfter = event.after != null && r.used === event.after && event.before !== r.used;
        if (looksAfter) {
          afterPos = i;
          break;
        }
        beforePos = i;
      } else {
        afterPos = i;
        break;
      }
    }
    if (beforePos < 0) continue;
    let targetGap = -1;
    if (afterPos >= 0) {
      if (afterPos === beforePos + 1 && recent[beforePos].at <= recent[afterPos].at) {
        targetGap = beforePos;
      }
    } else if (beforePos === recent.length - 1) {
      targetGap = beforePos;
    }
    if (targetGap < 0) continue;
    if (!gaps.has(targetGap)) {
      gaps.set(targetGap, { key: `event:${item.index}`, left: recent[targetGap], right: recent[targetGap + 1], entries: [] });
    }
    gaps.get(targetGap).entries.push(item);
  }
  return gaps;
}

function formatClock(at, lang, multiDay) {
  if (at == null) return "";
  const date = new Date(at);
  if (multiDay) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

// Turns own the x axis. Compactions annotate the intervals between observations.
function usageTrend(document, rows, options) {
  const {
    cache = false,
    requestSeries = false,
    events = [],
    max = null,
    autoCompactThreshold = null,
    selected,
    selectedGroup = null,
    choose,
    chooseGroup,
    selectOnArrow = false,
    label,
    lang
  } = options;
  const l = (zh, en) => lang === "en" ? en : zh;
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const num = n => n == null ? "—" : n.toLocaleString(lang);
  const rateText = n => n == null ? "—" : `${Number(n.toFixed(1))}%`;
  const inputOf = r => requestSeries ? r.lastInput : r.input;
  const cachedOf = r => requestSeries ? r.lastCached : r.cached;
  const valueOf = cache
    ? r => cachedOf(r) != null && inputOf(r) > 0 ? 100 * cachedOf(r) / inputOf(r) : null
    : r => r.used;

  const recent = rows.slice(-32);
  if (!recent.length) return null;
  const groups = associateEvents(recent, events);
  const knownValues = recent.map(valueOf).filter(Number.isFinite);
  if (!cache) {
    for (const group of groups.values()) {
      if (!group.right) continue;
      for (const { event } of group.entries) {
        if (event.before != null) knownValues.push(event.before);
        if (event.after != null) knownValues.push(event.after);
      }
    }
  }
  if (!knownValues.length) return null;

  let capacity = null;
  let top = 100;
  if (!cache) {
    const peak = Math.max(...knownValues);
    const rowMaxes = new Set(recent.map(r => r.max).filter(n => Number.isFinite(n) && n > 0));
    if (rowMaxes.size === 1) capacity = [...rowMaxes][0];
    else if (rowMaxes.size === 0 && Number.isFinite(max) && max > 0) capacity = max;
    top = capacity != null ? (peak <= capacity ? capacity : niceTop(peak)) : niceTop(peak);
  }

  const autoPct = !cache && capacity != null && Number.isFinite(autoCompactThreshold) && autoCompactThreshold > 0 && autoCompactThreshold <= 100
    ? autoCompactThreshold
    : null;

  const formatY = n => cache ? `${Number(n.toFixed(1))}%` : n === 0 ? "0" : compact(n);
  const plot = el("div", "ir-trend");
  if (cache) plot.classList.add("ir-cache-trend");
  plot.dataset.metric = cache ? "hit" : "used";
  plot.dataset.capacityScale = cache ? "percent" : (capacity != null ? "capacity" : "peak");

  const axis = el("div", "ir-trend-y");
  axis.setAttribute("aria-hidden", "true");
  for (const n of [top, top / 2, 0]) axis.append(el("span", "", formatY(n)));

  const grid = el("div", "ir-usage-bars");
  grid.style.setProperty("--ir-point-width", `${100 / recent.length}%`);
  grid.style.setProperty("--ir-gap-width", `${100 / Math.max(1, recent.length - 1)}%`);
  if (recent.length > 8) plot.classList.add("ir-trend-dense");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", cache
    ? l("缓存命中率趋势，可用左右方向键切换", "Cache hit trend, use arrow keys to move")
    : l("上下文占用趋势，可用左右方向键切换", "Context usage trend, use arrow keys to move"));

  const svg = svgNode(document, "svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": true });
  for (const y of [0, 50, 100]) svg.append(svgNode(document, "line", { class: "ir-trend-grid", x1: 0, x2: 100, y1: y, y2: y }));

  const refOverlay = [];
  if (!cache && capacity != null) {
    const refs = [];
    const sameAsAuto = autoPct != null && Math.abs(autoPct - 65) < 0.05;
    if (!sameAsAuto) {
      refs.push({ kind: "65", pct: 65, text: l("65% 参考", "65% ref") });
    }
    if (autoPct != null) {
      refs.push({ kind: "auto", pct: autoPct, text: `${Number(autoPct.toFixed(1))}% ${l("自动", "auto")}` });
    }
    const closeTogether = refs.length === 2 && Math.abs(refs[0].pct - refs[1].pct) < 10;
    for (const ref of refs) {
      const val = capacity * ref.pct / 100;
      if (val > top) continue;
      const y = 100 - 100 * val / top;
      svg.append(svgNode(document, "line", {
        class: `ir-trend-ref${ref.kind === "auto" ? " ir-trend-ref-auto" : ""}`,
        "data-reference": ref.kind,
        x1: 0, x2: 100, y1: y, y2: y
      }));
      const tag = el("span", `ir-trend-ref-label${ref.kind === "auto" ? " ir-trend-ref-label-auto" : ""}`, ref.text);
      tag.dataset.reference = ref.kind;
      tag.setAttribute("aria-hidden", "true");
      tag.style.top = `${Math.max(8, Math.min(92, y))}%`;
      if (closeTogether && ref.kind === "65") tag.classList.add("ir-trend-ref-right");
      refOverlay.push(tag);
    }
  }

  const areaGroup = svgNode(document, "g", { class: "ir-trend-areas" });
  const guideGroup = svgNode(document, "g", { class: "ir-trend-guides" });
  const lineGroup = svgNode(document, "g", { class: "ir-trend-lines" });
  svg.append(areaGroup, guideGroup, lineGroup);
  grid.append(svg);
  for (const tag of refOverlay) grid.append(tag);

  const xAt = i => recent.length === 1 ? 50 : 100 * i / (recent.length - 1);
  const yAt = value => 100 - 100 * Math.max(0, Math.min(top, value)) / top;
  const positions = recent.map((row, i) => {
    const value = valueOf(row);
    return value == null ? null : { x: xAt(i), y: yAt(value) };
  });
  const points = [];
  let selectedDeltaCoord = null, tailButton = null;
  let hasRail = false, hasMissing = false, hasDashed = false;

  function connect(a, b, dashed, active = false) {
    if (!a || !b) return;
    if (dashed) hasDashed = true;
    else areaGroup.append(svgNode(document, "polygon", {
      class: "ir-trend-area", points: `${a.x},100 ${a.x},${a.y} ${b.x},${b.y} ${b.x},100`
    }));
    lineGroup.append(svgNode(document, "line", {
      class: `ir-trend-line${dashed ? " ir-trend-unmeasured" : ""}${active ? " ir-trend-line-active" : ""}`,
      x1: a.x, y1: a.y, x2: b.x, y2: b.y
    }));
  }

  function measuredDiamond(x, value) {
    const marker = el("i", "ir-trend-measured");
    marker.setAttribute("aria-hidden", "true");
    marker.style.left = `${x}%`;
    marker.style.top = `${yAt(value)}%`;
    grid.append(marker);
  }

  function drawInterval(i, group) {
    const left = recent[i], right = recent[i + 1];
    const continuous = adjacentUsageTurns(left, right);
    const active = !selectedGroup && right.id === selected;
    if (cache || !group) {
      if (continuous) connect(positions[i], positions[i + 1], false, active);
      return;
    }
    // A reported before/after pair has two measured y values at one event.
    // A time alone only tells us that the path between the readings is unknown.
    const comparable = continuous && group.entries.every(({ event }) => event.model == null ||
      ((left.model == null || left.model === event.model) && (right.model == null || right.model === event.model)));
    let anchor = positions[i], unmeasured = false;
    group.entries.forEach(({ event }, j) => {
      const x = xAt(i) + (xAt(i + 1) - xAt(i)) * (j + 1) / (group.entries.length + 1);
      const before = event.before == null ? null : { x, y: yAt(event.before) };
      const after = event.after == null ? null : { x, y: yAt(event.after) };
      if (before || after) {
        if (comparable) connect(anchor, before ?? after, unmeasured || !before);
        if (before && after) {
          lineGroup.append(svgNode(document, "line", {
            class: `ir-trend-compact-drop${selectedGroup === group.key ? " ir-trend-compact-drop-active" : ""}`,
            x1: x, x2: x, y1: before.y, y2: after.y
          }));
          measuredDiamond(x, event.before);
        }
        if (group.entries.length > 1) measuredDiamond(x, event.after ?? event.before);
        anchor = after ?? before;
      }
      unmeasured = !after;
    });
    if (comparable) connect(anchor, positions[i + 1], unmeasured, active);
  }

  function addTurn(row, i) {
    const value = valueOf(row), pos = positions[i];
    if (!pos && !cache) return;
    const isSelected = !selectedGroup && row.id === selected;
    let reading;
    if (value == null) {
      hasMissing = true;
      reading = inputOf(row) === 0 ? l("输入为 0，无命中率", "Input is 0") : l("缓存未记录", "Cache not recorded");
    } else {
      reading = cache ? `${rateText(value)} (${num(cachedOf(row))} / ${num(inputOf(row))})`
        : `${num(value)} tokens${row.delta != null ? ` (${row.delta > 0 ? "+" : ""}${num(row.delta)})` : ""}`;
    }
    const point = control(document, "", `${label(row)} · ${reading}`, () => choose(row));
    point.classList.add("ir-point");
    point.dataset.pointKind = "turn";
    point.dataset.pointId = point.dataset.turnId = row.id;
    point.setAttribute("aria-pressed", String(isSelected));
    point.style.left = `${xAt(i)}%`;
    point.style.top = `${pos?.y ?? 100}%`;
    if (!pos) {
      point.classList.add("ir-point-missing");
      point.dataset.missing = "true";
    }
    grid.append(point);
    points.push(point);
    if (!cache && isSelected && row.delta) selectedDeltaCoord = { ...pos, delta: row.delta };
  }

  function addGroup(group, i) {
    const { entries, left, right, key } = group;
    const range = right ? `#${left.turn} → #${right.turn}` : l(`第 ${left.turn} 回合之后`, `After turn ${left.turn}`);
    const quantity = l(`${entries.length} 次压缩`, `${entries.length} compaction${entries.length === 1 ? "" : "s"}`);
    const isSelected = selectedGroup === key;
    const point = control(document, "", `${range} · ${quantity}`, () => chooseGroup(group));
    point.dataset.pointKind = "compaction";
    point.dataset.pointId = point.dataset.eventKey = key;
    point.dataset.eventCount = String(entries.length);
    point.setAttribute("aria-expanded", String(isSelected));
    point.setAttribute("aria-pressed", String(isSelected));
    if (entries.length === 1) point.dataset.eventIndex = String(entries[0].index);
    points.push(point);
    if (!right) {
      point.classList.add("ir-trend-tail");
      point.textContent = `${range} · ${quantity}`;
      point.dataset.positioned = "after";
      tailButton = point;
      return;
    }
    const x = (xAt(i) + xAt(i + 1)) / 2;
    const measured = !cache && entries.length === 1 ? entries[0].event.after ?? entries[0].event.before : null;
    point.classList.add("ir-point", "ir-point-compact");
    point.style.left = `${x}%`;
    if (measured != null || isSelected) {
      guideGroup.append(svgNode(document, "line", {
        class: `ir-trend-compact-guide${isSelected ? " ir-trend-compact-guide-active" : ""}`,
        x1: x, x2: x, y1: 0, y2: 100
      }));
    }
    if (measured != null) {
      point.style.top = `${yAt(measured)}%`;
      point.dataset.positioned = "axis";
    } else {
      hasRail = true;
      point.style.top = "calc(100% + 12px)";
      point.dataset.positioned = "rail";
      if (entries.length > 1) point.append(el("span", "ir-compaction-count", `×${entries.length}`));
    }
    grid.append(point);
  }

  for (let i = 0; i < recent.length; i++) {
    addTurn(recent[i], i);
    const group = groups.get(i);
    if (i + 1 < recent.length) drawInterval(i, group);
    if (group) addGroup(group, i);
  }

  if (selectedDeltaCoord) {
    const { x, y, delta } = selectedDeltaCoord;
    const sign = delta > 0 ? "+" : "−";
    const text = `${sign}${compact(Math.abs(delta))}`;
    const badge = el("span", "ir-trend-delta", text);
    badge.setAttribute("aria-hidden", "true");
    badge.style.left = `${x}%`;
    badge.style.top = `${y}%`;
    if (x < 22) badge.dataset.align = "start";
    else if (x > 78) badge.dataset.align = "end";
    else badge.dataset.align = "center";
    if (y <= 24) badge.dataset.place = "below";
    // Keep interactive point buttons as the trailing children so button:last-child always matches.
    grid.insertBefore(badge, points[0] ?? null);
  }

  if (hasRail) plot.classList.add("ir-trend-has-rail");
  plot.dataset.hasCompactions = String(groups.size > 0);
  plot.dataset.hasDashed = String(hasDashed);
  plot.dataset.hasMissing = String(hasMissing);
  plot.dataset.hasAutoThreshold = String(autoPct != null);

  // One tab stop enters the chart. Arrows move across plotted points; Enter activates.
  const active = points.find(b => b.getAttribute("aria-pressed") === "true") ?? points.at(-1);
  for (const point of points) point.tabIndex = point === active ? 0 : -1;
  plot.addEventListener("keydown", event => {
    const i = points.indexOf(event.target);
    if (i < 0) return;
    const pos = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: points.length - 1 }[event.key];
    if (pos == null) return;
    event.preventDefault();
    const next = points[Math.max(0, Math.min(points.length - 1, pos))];
    if (next === event.target) return;
    event.target.tabIndex = -1;
    next.tabIndex = 0;
    if (selectOnArrow) next.click();
    else next.focus();
  });

  const times = recent.map(row => row.at).filter(t => t != null);
  const multiDay = new Set(times.map(t => new Date(t).toDateString())).size > 1;
  const ticks = el("div", "ir-trend-x");
  const tickCount = Math.min(5, recent.length);
  for (let n = 0; n < tickCount; n++) {
    const i = tickCount === 1 ? 0 : Math.round(n * (recent.length - 1) / (tickCount - 1));
    const row = recent[i], text = el("span", "", `#${row.turn ?? "—"}`);
    text.style.left = `${xAt(i)}%`;
    if (tickCount > 1) {
      if (i === 0) text.dataset.edge = "start";
      else if (i === recent.length - 1) text.dataset.edge = "end";
    }
    if (row.at != null) text.append(el("small", "", formatClock(row.at, lang, multiDay)));
    ticks.append(text);
  }
  plot.append(axis, grid, ticks);
  if (tailButton) plot.append(tailButton);
  return plot;
}

return { usageTrend };
})();
modules["src/runtime/usage-analysis.js"] = (() => {
const { compact } = modules["src/adapters/usage.mjs"];
const { includeReadToolOutput, toolMatchesRowInput, toolSizeBatch } = modules["src/adapters/usage-turn-evidence.mjs"];
const { usageTrend } = modules["src/runtime/usage-trend.js"];
const { element, control, icon, shadowHost, positionUsagePopover } = modules["src/runtime/controls.js"];

const usageWords = { "查看会话分析": "View session analysis", "所有会话用量": "All session usage", "用量统计": "Usage statistics", "快照用量": "Snapshot usage" };

const usageStyle = `
.ir-analysis {
  --ir-system: #7374f4; --ir-dialogue: #4382f0; --ir-tools: #06adc7; --ir-other: #797c83;
  --ir-definitions: #b084d8; --ir-skills: #d59c41; --ir-memory: #c97d94; --ir-files: #49a781; --ir-agents: #c47c51;
  --ir-reason: #edaa3e; --ir-cache: #41b7de; --ir-good: #36b991;
  --ir-threshold: light-dark(#af5068, #df899d);
  --ir-accent: var(--ring, var(--primary, #4382f0));
  min-width:0; overflow-wrap:anywhere; font-variant-numeric:tabular-nums;
}
.ir-analysis h2,.ir-analysis h3,.ir-analysis p { margin:0 }
.ir-analysis h2 { font-size:15px; line-height:1.4; font-weight:620 }
.ir-analysis h3 { font-size:12.5px; line-height:1.45; font-weight:630 }
.ir-analysis section { display:grid; gap:7px; margin-top:10px; padding-top:11px; border-top:1px solid var(--ir-line) }
.ir-analysis .ir-note { display:block; margin:0; color:var(--ir-dim); font-size:11.5px; line-height:1.45 }
.ir-analysis .ir-usage-controls { display:flex; flex-wrap:wrap; align-items:center; gap:6px }
.ir-analysis :is(button,select) { max-width:100%; min-width:0; font:inherit; color:inherit }
.ir-analysis button { border:0; border-radius:6px; padding:4px 8px; background:var(--ir-soft); font-size:12px }
.ir-analysis select { border:1px solid var(--ir-line); border-radius:6px; background:var(--popover); padding:4px 7px }
.ir-analysis :is(button,select):focus-visible { outline:2px solid var(--ring); outline-offset:1px }
.ir-analysis .ir-usage-tabs { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:stretch; gap:2px; padding:3px; margin:10px 0; background:var(--ir-soft); border-radius:8px }
.ir-analysis .ir-usage-tabs button { background:transparent; color:var(--ir-dim); line-height:1.25; min-height:27px; padding:4px; border-radius:6px }
.ir-analysis .ir-usage-tabs button[aria-pressed=true] { background:var(--popover); color:var(--foreground); font-weight:600; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--foreground) 10%,transparent),0 1px 3px var(--ir-shadow) }
.ir-analysis .ir-usage-values { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:5px; margin:0 }
.ir-usage-values div { background:var(--ir-soft); border-radius:6px; padding:6px 8px; min-width:0 }
.ir-usage-values dt { color:var(--ir-dim); font-size:10.5px }
.ir-usage-values dd { margin:0; font-weight:580; font-size:14px; line-height:1.35 }
.ir-analysis .ir-usage-filter { display:grid; flex:1 1 95px; min-width:0; gap:3px; font-size:12px }
.ir-analysis section>button { justify-self:start }
.ir-analysis .ir-heading-line,.ir-analysis .ir-window-line,.ir-analysis .ir-request-heading,.ir-analysis .ir-pane-footer { display:flex; align-items:center; justify-content:space-between; gap:8px }
.ir-analysis .ir-heading-line { flex-wrap:wrap; gap:4px 8px }
.ir-detail.ir-analysis-dialog { --ir-panel-max-width:500px; max-height:min(80dvh,640px); overscroll-behavior:contain; container:ir-inspector / inline-size }
.ir-analysis-dialog:not([popover]) { position:static; width:100%; max-height:none; overflow:visible; border:0; border-radius:0; box-shadow:none; background:transparent }
.ir-analysis-dialog:not([popover]) .ir-pane-head .ir-heading-line { padding-inline-end:32px }
.ir-analysis-dialog .ir-pane-head { display:grid; gap:5px }
.ir-analysis .ir-pane-head .ir-heading-line { justify-content:flex-start; gap:6px; flex-wrap:nowrap }
.ir-analysis .ir-session-title { font-size:12px; color:var(--ir-dim); line-height:1.4 }
.ir-analysis .ir-pane-meta { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:3px 9px }
.ir-analysis .ir-icon-action { display:inline-grid; place-items:center; flex:none; width:28px; height:28px; padding:4px; background:transparent; color:var(--ir-dim) }
.ir-analysis .ir-window-section { margin:0; padding:0; border:0; gap:5px }
.ir-analysis .ir-window-line { flex-wrap:wrap; justify-content:flex-start; align-items:baseline; gap:5px 7px; font-size:12px }
.ir-analysis .ir-window-pct { font-size:14px; font-weight:640; letter-spacing:-.02em }
.ir-window-line .ir-window-last { margin-inline-start:auto }
.ir-analysis .ir-window-meter { position:relative; height:6px; background:var(--ir-soft); border-radius:99px; overflow:visible }
.ir-analysis .ir-window-meter i { display:block; height:100%; border-radius:99px; background:var(--ir-dialogue) }
.ir-analysis .ir-meter-ref,.ir-analysis .ir-meter-auto { position:absolute; top:-1px; bottom:-1px; pointer-events:none }
.ir-analysis .ir-meter-ref { border-inline-start:1px dashed color-mix(in srgb,var(--ir-dim) 82%,transparent) }
.ir-analysis .ir-meter-auto { width:1.5px; background:var(--ir-threshold) }
.ir-analysis .ir-trend-legend { display:inline-flex; flex-wrap:wrap; align-items:center; gap:3px 9px; color:var(--ir-dim); font-size:11px }
.ir-analysis .ir-trend-legend span { display:inline-flex; align-items:center; gap:4px; white-space:nowrap }
.ir-analysis .ir-dot { width:7px; height:7px; flex:none; display:inline-block; border-radius:50%; background:var(--tone,var(--ir-dim)) }
.ir-analysis .ir-dot-diamond { border-radius:1px; transform:rotate(45deg) }
.ir-analysis .ir-dot-dash { width:14px; height:0; border-radius:0; border-top:2px dashed var(--tone); background:transparent }
.ir-analysis .ir-dot-free { background:transparent; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ir-dim) 55%,var(--ir-line)) }
.ir-analysis .ir-dot-missing { border-radius:1.5px; background:transparent; border:1.5px dashed var(--ir-dim) }
.ir-analysis .ir-trend { --trace:var(--ir-dialogue); display:grid; grid-template-columns:max-content minmax(0,1fr); gap:6px 8px; padding:16px 15px 6px 9px; border-radius:9px; border:1px solid var(--ir-line); background:color-mix(in srgb,var(--background) 62%,var(--popover)); overflow:hidden }
.ir-analysis .ir-cache-trend { --trace:var(--ir-cache) }
.ir-trend-y { display:flex; flex-direction:column; justify-content:space-between; text-align:end; color:var(--ir-dim); font-size:10px; height:124px; line-height:1 }
.ir-trend-y span:first-child { transform:translateY(-4px) }
.ir-trend-y span:last-child { transform:translateY(4px) }
.ir-trend-x { grid-column:2; position:relative; height:25px; margin:2px 5px 0; color:var(--ir-dim); font-size:10px; line-height:1.25 }
.ir-trend-x span { position:absolute; top:0; transform:translateX(-50%); white-space:nowrap; text-align:center }
.ir-trend-x span[data-edge=start] { transform:none; text-align:start }
.ir-trend-x span[data-edge=end] { transform:translateX(-100%); text-align:end }
.ir-trend-x small { display:block; font:inherit }
.ir-analysis .ir-trend-has-rail .ir-trend-x { margin-top:22px }
.ir-analysis .ir-usage-bars { position:relative; height:124px; min-width:0; margin:0 5px }
.ir-usage-bars svg { display:block; width:100%; height:100%; overflow:visible }
.ir-trend-grid,.ir-trend-line,.ir-trend-line-active,.ir-trend-ref,.ir-trend-compact-guide,.ir-trend-compact-drop { vector-effect:non-scaling-stroke; fill:none }
.ir-trend-grid { stroke:var(--ir-line); stroke-width:1 }
.ir-trend-ref { stroke:var(--ir-dim); stroke-width:1; stroke-dasharray:3 4; opacity:.55 }
.ir-trend-ref-auto { stroke:var(--ir-threshold); stroke-dasharray:1.5 3.5; opacity:.75 }
.ir-trend-compact-guide { stroke:var(--ir-reason); stroke-width:1; stroke-dasharray:2.5 3.5; opacity:.5 }
.ir-trend-compact-guide-active { stroke-width:1.5; opacity:.9 }
.ir-trend-compact-drop { stroke:var(--ir-reason); stroke-width:1.8; stroke-dasharray:4 3 }
.ir-trend-compact-drop-active { stroke-width:3 }
.ir-trend-line { stroke:var(--trace); stroke-width:1.8; stroke-linejoin:round; stroke-linecap:round }
.ir-trend-line-active { stroke:var(--trace); stroke-width:3.2; stroke-linecap:round }
.ir-trend-unmeasured { stroke-dasharray:4 4 }
.ir-trend-measured { position:absolute; width:6px; height:6px; border:1px solid var(--ir-reason); background:var(--popover); transform:translate(-50%,-50%) rotate(45deg); pointer-events:none }
.ir-trend-area { fill:color-mix(in srgb,var(--trace) 11%,transparent) }
.ir-analysis .ir-trend-ref-label { position:absolute; left:3px; transform:translateY(-50%); padding:0 4px; border-radius:3px; background:color-mix(in srgb,var(--background) 62%,var(--popover)); color:var(--ir-dim); font-size:9.5px; line-height:1.25; white-space:nowrap; pointer-events:none }
.ir-analysis .ir-trend-ref-label-auto { color:var(--ir-threshold) }
.ir-analysis .ir-trend-ref-right { left:auto; right:3px }
.ir-analysis .ir-trend-delta { position:absolute; z-index:2; padding:1px 5px; border-radius:4px; background:var(--popover); color:var(--foreground); border:1px solid color-mix(in srgb,var(--ir-line) 85%,transparent); font-size:10px; font-weight:620; line-height:1.3; white-space:nowrap; pointer-events:none; transform:translate(-50%,calc(-100% - 9px)) }
.ir-analysis .ir-trend-delta[data-align=start] { transform:translate(0,calc(-100% - 9px)) }
.ir-analysis .ir-trend-delta[data-align=end] { transform:translate(-100%,calc(-100% - 9px)) }
.ir-analysis .ir-trend-delta[data-place=below] { transform:translate(-50%,10px) }
.ir-analysis .ir-trend-delta[data-place=below][data-align=start] { transform:translate(0,10px) }
.ir-analysis .ir-trend-delta[data-place=below][data-align=end] { transform:translate(-100%,10px) }
.ir-analysis .ir-usage-bars button { position:absolute; z-index:1; display:grid; place-items:center; width:clamp(12px,var(--ir-point-width),26px); height:26px; transform:translate(-50%,-50%); padding:0; border:0; border-radius:50%; background:transparent; color:var(--trace) }
.ir-usage-bars button::after { content:""; width:6px; height:6px; border-radius:50%; border:1.5px solid currentColor; background:var(--popover) }
.ir-analysis .ir-usage-bars button.ir-point-compact { color:var(--ir-reason) }
.ir-analysis .ir-usage-bars button.ir-point-compact::after { width:6.5px; height:6.5px; border-radius:1px; transform:rotate(45deg) }
.ir-analysis .ir-point-compact[data-positioned=rail] { display:flex; justify-content:center; align-items:center; gap:4px; padding:0 3px; width:max-content; min-width:min(22px,var(--ir-gap-width)); max-width:var(--ir-gap-width); height:20px; border-radius:5px }
.ir-point-compact[data-positioned=rail]::after { order:-1; flex:none }
.ir-compaction-count { font-size:10px; line-height:1; white-space:nowrap }
.ir-trend-dense .ir-compaction-count { display:none }
.ir-analysis .ir-trend-tail { grid-column:2; justify-self:end; padding:2px 4px; background:transparent; color:var(--ir-dim); font-size:10.5px }
.ir-analysis .ir-usage-bars button.ir-point-missing { color:var(--ir-dim) }
.ir-analysis .ir-usage-bars button.ir-point-missing::after { width:6px; height:6px; border-radius:1.5px; border-style:dashed }
.ir-analysis .ir-usage-bars button:is(:hover,:focus-visible) { background:color-mix(in srgb,currentColor 18%,transparent) }
.ir-analysis .ir-usage-bars button:focus-visible { outline:1.5px solid currentColor; outline-offset:0 }
.ir-analysis .ir-usage-bars button[aria-pressed=true] { z-index:2; background:color-mix(in srgb,currentColor 24%,transparent) }
.ir-analysis .ir-usage-bars button[aria-pressed=true]::after { background:currentColor }
.ir-analysis .ir-ranked { display:flex; align-items:center; flex-wrap:wrap; gap:4px; color:var(--ir-dim); font-size:11.5px }
.ir-analysis .ir-ranked button { padding:3px 7px; color:var(--foreground); font-size:11.5px }
.ir-analysis .ir-ranked button[aria-pressed=true] { color:var(--ir-accent); background:color-mix(in srgb,var(--ir-accent) 13%,var(--popover)); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ir-accent) 45%,var(--ir-line)); font-weight:560 }
.ir-analysis .ir-inspected-request { display:grid; gap:4px; padding-inline-start:9px; border-inline-start:2px solid color-mix(in srgb,var(--ir-dialogue) 70%,var(--ir-line)) }
.ir-analysis .ir-request-heading { flex-wrap:wrap; font-size:12px }
.ir-analysis .ir-change-head { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 10px }
.ir-analysis .ir-change-delta { font-size:14px; font-weight:640; color:var(--foreground); white-space:nowrap }
.ir-analysis .ir-change-delta small { font-size:11px; font-weight:450; color:var(--ir-dim) }
.ir-analysis .ir-text-action { display:inline-flex; align-items:center; gap:4px; color:var(--ir-accent); padding:3px 0; background:transparent; font-weight:560; text-align:start }
.ir-text-action svg { width:13px; color:currentColor; transform:rotate(-90deg) }
.ir-analysis .ir-pane-footer .ir-text-action { color:var(--foreground) }
.ir-analysis .ir-pane-footer .ir-text-action svg { color:var(--ir-dim) }
.ir-analysis .ir-anatomy { display:grid; grid-template-columns:minmax(0,1fr) minmax(140px,1fr); gap:12px; align-items:center; margin-top:2px }
.ir-analysis .ir-cell-wrap { display:grid; gap:5px; min-width:0 }
.ir-analysis .ir-cell-grid { display:grid; grid-template-columns:repeat(10,minmax(0,1fr)); gap:2px; max-width:176px }
.ir-analysis .ir-cell-grid > i { display:flex; min-width:0; height:6px; border-radius:2px; overflow:hidden }
.ir-analysis .ir-cell-grid [data-segment] { background-color:var(--cell,transparent) }
.ir-analysis .ir-cell-grid i > span { flex-basis:0; min-width:1px }
.ir-analysis .ir-cell-grid [data-segment="free"] { box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ir-dim) 52%,var(--ir-line)) }
.ir-analysis .ir-cell-key { display:grid; gap:3px; margin:0; font-size:11px }
.ir-analysis .ir-cell-key>div { display:flex; align-items:center; justify-content:space-between; gap:6px; min-width:0 }
.ir-analysis .ir-cell-key dt { display:inline-flex; align-items:center; gap:5px; color:var(--ir-dim); min-width:0 }
.ir-analysis .ir-cell-key dd { margin:0; font-weight:550; color:var(--foreground); white-space:nowrap }
.ir-analysis .ir-cell-key .ir-dot-missing { box-sizing:border-box; border-width:1px }
.ir-analysis .ir-cell-key .ir-dot-zero { visibility:hidden }
.ir-analysis .ir-top-tool-list { display:grid; border-top:1px solid var(--ir-line) }
.ir-analysis .ir-top-tool-row { display:flex; align-items:center; gap:4px; min-width:0; border-bottom:1px solid var(--ir-line) }
.ir-analysis .ir-tool-evidence,.ir-analysis .ir-tool-evidence-static { display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:6px; align-items:center; flex:1; min-width:0; text-align:start; min-height:29px; padding:4px; border-radius:5px; background:transparent; font-size:11.5px }
.ir-analysis .ir-tool-evidence-static { grid-template-columns:minmax(0,1fr) auto }
.ir-analysis .ir-tool-evidence[aria-current=true] { background:color-mix(in srgb,var(--ir-accent) 10%,transparent) }
.ir-analysis .ir-tool-label { display:flex; align-items:baseline; gap:4px; min-width:0 }
.ir-analysis .ir-tool-turn { color:var(--ir-dim); font-size:11px; white-space:nowrap; flex:none }
.ir-analysis .ir-tool-label code { font:.94em var(--font-mono,ui-monospace,monospace); min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--foreground) }
.ir-analysis .ir-tool-bytes { color:var(--ir-dim); font-size:11.5px; white-space:nowrap }
.ir-analysis .ir-tool-chevron { width:12px; height:12px; color:var(--ir-dim); transform:rotate(-90deg) }
.ir-analysis .ir-tool-locate { flex:none; padding:3px 6px; font-size:11px; color:var(--ir-accent); background:transparent; white-space:nowrap }
.ir-analysis .ir-cache-selected { display:grid; gap:6px; padding:8px 10px; border-radius:8px; border:1px solid var(--ir-line); background:color-mix(in srgb,var(--background) 42%,var(--popover)) }
.ir-compaction-times { display:grid; gap:3px; list-style:none; margin:0; padding:0; max-height:11rem; overflow:auto }
.ir-compaction-times li { display:flex; justify-content:space-between; flex-wrap:wrap; gap:1px 8px; font-size:11.5px; font-variant-numeric:tabular-nums }
.ir-analysis .ir-cache-facts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; margin:0 }
.ir-analysis .ir-cache-facts>div { background:var(--ir-soft); border-radius:6px; padding:6px 8px; min-width:0 }
.ir-analysis .ir-cache-facts dt { color:var(--ir-dim); font-size:10.5px }
.ir-analysis .ir-cache-facts dd { margin:0; font-size:13.5px; font-weight:600; line-height:1.35; overflow-wrap:anywhere }
.ir-analysis .ir-cache-facts .ir-cache-rate-val { color:var(--ir-cache) }
.ir-analysis .ir-event-list { list-style:none; margin:0; padding:0; display:grid; gap:6px }
.ir-analysis .ir-event-list>li { display:grid; gap:5px; padding:8px 10px; border:1px solid var(--ir-line); border-radius:8px; font-size:12px; background:color-mix(in srgb,var(--background) 35%,var(--popover)) }
.ir-analysis .ir-event-list>li[data-selected=true] { border-color:color-mix(in srgb,var(--ir-reason) 70%,var(--ir-line)); background:color-mix(in srgb,var(--ir-reason) 8%,var(--popover)) }
.ir-analysis .ir-event-head { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:2px 10px }
.ir-analysis .ir-bar-compare { display:grid; grid-template-columns:46px minmax(48px,1fr) 52px; gap:8px; align-items:center; font-size:11.5px }
.ir-analysis .ir-bar-compare strong { text-align:end; white-space:nowrap }
.ir-analysis .ir-sliver { display:flex; height:6px; border-radius:5px; overflow:hidden; background:var(--ir-soft) }
.ir-analysis .ir-sliver i { display:block; height:100%; border-radius:inherit }
.ir-analysis .ir-observations { display:grid; grid-template-columns:repeat(auto-fit,minmax(76px,1fr)); gap:5px }
.ir-analysis .ir-observations button { display:grid; gap:1px; padding:5px 7px; border-radius:6px; background:var(--ir-soft); text-align:start }
.ir-analysis .ir-observations small,.ir-analysis .ir-observations span { color:var(--ir-dim); font-size:10px; line-height:1.3 }
.ir-analysis .ir-observations strong { font-size:13px; font-weight:620; color:var(--foreground) }
.ir-analysis .ir-callout { border-inline-start:2px solid var(--ir-reason); padding:6px 8px; border-radius:0 6px 6px 0; background:color-mix(in srgb,var(--ir-reason) 9%,var(--popover)); font-size:11.5px; color:var(--foreground) }
.ir-analysis .ir-pane-footer { margin-top:14px; padding-top:8px; border-top:1px solid var(--ir-line) }
.ir-analysis .ir-stepper { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px }
.ir-stepper label { max-width:100% }
.ir-analysis .ir-stepper .ir-usage-filter { display:flex; align-items:center; gap:6px; flex-wrap:wrap; color:var(--ir-dim) }
.ir-analysis .ir-stepper select { color:var(--foreground) }
.ir-analysis .ir-turn-facts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:5px 16px; margin:0; padding:8px 10px; border-radius:7px; background:var(--ir-soft) }
.ir-turn-facts div { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px }
.ir-turn-facts dt { color:var(--ir-dim); font-size:11.5px }
.ir-turn-facts dd { margin:0; font-size:12px; font-weight:600 }
.ir-analysis .ir-output-pair { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,205px),1fr)); gap:8px }
.ir-analysis .ir-output-pair figure { min-width:0; margin:0 }
.ir-analysis .ir-output-pair pre { white-space:pre-wrap; overflow-wrap:anywhere; font:11px/1.45 ui-monospace,monospace; max-height:14rem; overflow:auto; padding:8px; border-radius:6px; background:var(--ir-soft); margin:4px 0 }
@container ir-inspector (max-width:380px) {
  .ir-analysis .ir-usage-values { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .ir-analysis .ir-usage-tabs button { font-size:11px }
}
@container ir-inspector (max-width:350px) {
  .ir-analysis .ir-anatomy { grid-template-columns:1fr; gap:8px }
  .ir-analysis .ir-cell-grid { max-width:190px }
  .ir-analysis .ir-cache-facts,.ir-analysis .ir-turn-facts { grid-template-columns:1fr }
}
`;

function validTokens(n) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

function validNonNegInt(n) {
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function normalizeNativeUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.source !== "antigravity") return null;
  const input = validNonNegInt(raw.input);
  if (input == null) return null;
  const cached = raw.cached == null ? null : validNonNegInt(raw.cached);
  if (raw.cached != null && (cached == null || cached > input)) return null;
  const output = raw.output == null ? null : validNonNegInt(raw.output);
  if (raw.output != null && output == null) return null;
  const modelReplies = raw.modelReplies == null ? null : validNonNegInt(raw.modelReplies);
  if (raw.modelReplies != null && modelReplies == null) return null;
  const checkpoints = raw.checkpoints == null ? 0 : validNonNegInt(raw.checkpoints);
  if (checkpoints == null) return null;
  const checkpointInput = raw.checkpointInput == null ? null : validNonNegInt(raw.checkpointInput);
  if (raw.checkpointInput != null && checkpointInput == null) return null;
  const checkpointCached = raw.checkpointCached == null ? null : validNonNegInt(raw.checkpointCached);
  if (raw.checkpointCached != null && (checkpointCached == null || (checkpointInput != null && checkpointCached > checkpointInput))) return null;
  const checkpointOutput = raw.checkpointOutput == null ? null : validNonNegInt(raw.checkpointOutput);
  if (raw.checkpointOutput != null && checkpointOutput == null) return null;
  return {
    source: "antigravity",
    input,
    cached,
    output,
    windowTokens: validNonNegInt(raw.windowTokens) || null,
    modelReplies,
    checkpoints,
    checkpointInput,
    checkpointCached,
    checkpointOutput
  };
}

function formatBytes(n, lang) {
  if (n == null || !Number.isFinite(n) || n < 0) return "—";
  if (n >= 1024 * 1024) return `${Number((n / (1024 * 1024)).toFixed(1))} MB`;
  if (n >= 1024) return `${Number((n / 1024).toFixed(1))} KB`;
  return lang === "en" ? `${n.toLocaleString(lang)} B` : `${n.toLocaleString(lang)} 字节`;
}

function legendDot(document, cls, tone, text) {
  const span = element(document, "span");
  const dot = element(document, "i", `ir-dot${cls ? ` ${cls}` : ""}`);
  if (tone) dot.style.setProperty("--tone", tone);
  span.append(dot, document.createTextNode(text));
  return span;
}

function compositionGrid(document, parts, total) {
  const grid = element(document, "div", "ir-cell-grid");
  grid.setAttribute("aria-hidden", "true");
  let tokens = 0;
  const visible = parts.filter(part => part.share > 0);
  const ranges = visible.map((part, index) => {
    const start = 100 * tokens / total;
    tokens += part.share;
    const end = index === visible.length - 1 ? 100 : 100 * tokens / total;
    return { part, start, end };
  });
  // Each cell covers [i, i+1) percent. Only a category boundary needs extra DOM.
  for (let i = 0; i < 100; i++) {
    const cell = element(document, "i");
    const slices = ranges.filter(({start, end}) => start < i + 1 && end > i);
    if (slices.length > 1) cell.dataset.segment = "mixed";
    for (const {part, start, end} of slices) {
      const piece = slices.length === 1 ? cell : element(document, "span");
      piece.dataset.segment = part.key;
      if (part.color) piece.style.setProperty("--cell", part.color);
      if (piece !== cell) {
        piece.style.flexGrow = String(100 * (Math.min(end, i + 1) - Math.max(start, i)));
        cell.append(piece);
      }
    }
    grid.append(cell);
  }
  return grid;
}

function usageUI(document, lang) {
  const l = (zh, en) => lang === "en" ? en : zh;
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const num = n => n == null ? "—" : n.toLocaleString(lang);
  const rate = n => n == null ? "—" : `${Number(n.toFixed(1))}%`;
  const note = text => el("p", "ir-note", text);
  const button = (text, run) => control(document, text, text, run);
  function section(parent, title) {
    const node = el("section");
    if (title) node.append(el("h3", "", title));
    parent.append(node);
    return node;
  }
  function figures(parent, pairs, cls = "ir-usage-values") {
    const dl = el("dl", cls);
    for (const [name, value, title, valueCls] of pairs) {
      const cell = el("div"), reading = el("dd", valueCls ?? "", value);
      if (title) reading.title = title;
      cell.append(el("dt", "", name), reading);
      dl.append(cell);
    }
    parent.append(dl);
  }
  function totals(parent, a) {
    const fields = [[l("总输入", "Total input"), a.input], [l("缓存读取", "Cache read"), a.cached],
      [l("缓存写入", "Cache write"), a.written], [l("输出", "Output"), a.output]];
    figures(parent, fields.map(([key, n]) => [key, n >= 100000 ? compact(n) : num(n), num(n)]));
    const partial = a.partial ?? 0, recovered = a.recovered ?? 0, counted = a.full + partial + recovered;
    const extras = [];
    if (partial > 0) extras.push(l(`${partial} 条部分回执`, `${partial} partial`));
    if (recovered > 0) extras.push(l(`${recovered} 条本机补算`, `${recovered} recovered locally`));
    const coverage = note(extras.length
      ? l(`已计入回执 ${counted} / ${a.calls}（含 ${extras.join("、")}） · 加权缓存命中 ${rate(a.rate)}`,
          `Counted receipts ${counted} / ${a.calls} (${extras.join(", ")}) · Weighted cache hit ${rate(a.rate)}`)
      : l(`完整回执 ${a.full} / ${a.calls} · 加权缓存命中 ${rate(a.rate)}`,
          `Complete receipts ${a.full} / ${a.calls} · Weighted cache hit ${rate(a.rate)}`));
    coverage.title = extras.length
      ? l(`按有缓存字段的 ${a.cacheCalls} 条回执的输入量加权。`, `Weighted by input across ${a.cacheCalls} receipts with cache counts.`)
      : l(`按有缓存字段的 ${a.cacheCalls} 条完整回执的输入量加权。`, `Weighted by input across ${a.cacheCalls} complete receipts with cache counts.`);
    parent.append(coverage);
  }
  function picker(parent, label, options, value, change) {
    const wrap = el("label", "ir-usage-filter", label), select = el("select");
    select.setAttribute("aria-label", label);
    for (const [id, text] of options) {
      const opt = el("option", "", text);
      opt.value = id;
      select.append(opt);
    }
    select.value = value;
    select.addEventListener("change", () => change(select.value));
    wrap.append(select);
    parent.append(wrap);
    return select;
  }
  return { l, el, num, rate, note, button, section, figures, totals, picker };
}

function usageInspector(document, actions) {
  const { host, shadow } = shadowHost(document, "usage-analysis");
  const dialog = element(document, "section", "ir-detail ir-analysis-dialog ir-analysis");
  dialog.popover = "manual";
  dialog.translate = false;
  dialog.setAttribute("role", "dialog");
  shadow.append(element(document, "style", "", usageStyle), dialog);
  let view;
  function place() { if (view && !view.settingsCard) positionUsagePopover(dialog, view.anchor()); }
  const resize = new document.defaultView.ResizeObserver(place);
  function cssEscape(value) {
    return document.defaultView.CSS.escape(String(value));
  }
  function stopToolRead(v) {
    v?.toolRequest?.controller.abort();
    if (v) v.toolRequest = null;
  }
  function stopComposition(v) {
    v?.inputRequest?.controller.abort();
    if (v) v.inputRequest = null;
  }
  async function readComposition(v, row) {
    if (!row?.localInputKey || Object.hasOwn(row, "localComposition") || v.controller || v.inputRequest?.row === row) return;
    stopComposition(v);
    const controller = new AbortController(), data = v.data;
    const pending = { row, controller };
    v.inputRequest = pending;
    let composition = null, nativeUsage = null;
    try {
      const reply = await actions.read(v.ref, controller.signal, { compositionFor:row.id, localInputKey:row.localInputKey });
      if (reply?.compositionFor == null || reply.compositionFor === row.id) {
        composition = reply?.composition && typeof reply.composition === "object" && !Array.isArray(reply.composition)
          ? reply.composition : null;
        nativeUsage = normalizeNativeUsage(reply?.nativeUsage);
      }
    } catch { /* The T3 estimate remains available when local evidence is unavailable. */ }
    if (view !== v || v.data !== data || v.inputRequest !== pending || controller.signal.aborted || !v.valid()) return;
    v.inputRequest = null;
    row.localComposition = composition;
    row.localNativeUsage = nativeUsage;
    if (composition && v.toolRequest?.row === row) stopToolRead(v);
    if (v.tab === 1 && v.data?.rows[v.index] === row) refreshToolSections(v);
  }
  function finish(restore = true) {
    const last = view;
    view = null;
    last?.listeners.abort();
    last?.controller?.abort();
    last?.outputRequest?.abort();
    stopComposition(last);
    stopToolRead(last);
    resize.disconnect();
    if (dialog.matches(":popover-open")) dialog.hidePopover();
    dialog.replaceChildren();
    host.remove();
    last?.restoreSettings?.();
    if (restore && last?.valid()) last.back();
  }
  async function load(v, history = v.history) {
    const previous = v.data?.rows[v.index]?.id;
    v.controller?.abort();
    v.outputRequest?.abort();
    stopComposition(v);
    stopToolRead(v);
    v.outputRequest = null;
    v.output = null;
    v.selectedGroup = null;
    const work = new AbortController();
    v.controller = work;
    v.error = false;
    render();
    try {
      const data = await actions.read(v.ref, work.signal, { history, scope: v.scope, visuals: true });
      if (view !== v || work.signal.aborted) return;
      if (!v.data && v.fromStats && !data.rows.length && data.events.length) v.tab = 2;
      v.data = data;
      v.toolQueue = new Map();
      for (const item of data.pendingToolOutputs ?? []) v.toolQueue.set(item.id, { item, ranked:true });
      for (const item of data.earlierPendingToolOutputs ?? []) {
        if (!v.toolQueue.has(item.id)) v.toolQueue.set(item.id, { item, ranked:false });
      }
      v.startedInputs = new Set();
      v.rankingStarted = false;
      v.history = history;
      const kept = (!v.fromStats || v.picked) && data.rows.find(r => r.id === previous);
      v.index = Math.max(0, data.rows.findIndex(r => r.id === (kept?.id ?? data.selectedId)));
    } catch {
      if (view !== v || work.signal.aborted) return;
      v.error = true;
    }
    v.controller = null;
    if (!v.valid()) { finish(false); return; }
    render();
  }
  async function loadOutput(v, row) {
    v.outputRequest?.abort();
    const request = new AbortController();
    v.outputRequest = request;
    v.output = { id: row.id };
    render("output");
    try {
      const result = await actions.read(v.ref, request.signal, { history: true, outputFor: row.id });
      if (!request.signal.aborted) v.output = { id: row.id, data: result.evidence };
    } catch {
      if (!request.signal.aborted) v.output = { id: row.id, failed: true };
    }
    if (view !== v || request.signal.aborted) return;
    v.outputRequest = null;
    if (v.valid()) render("output");
  }
  function toolQueueFor(v, row) {
    const entries = [...v.toolQueue.values()].filter(({item, ranked}) => row ? toolMatchesRowInput(row, item) : ranked);
    const unread = entries.filter(entry => !entry.failed);
    return { entries: unread.length ? unread : entries, retry:entries.length > 0 && !unread.length };
  }
  function refreshToolSections(v) {
    v.refreshNativeUsage?.();
    v.refreshComposition?.();
    v.refreshRanking?.();
    place();
  }
  async function loadToolSizes(v, row, firstBatchOnly = false) {
    if (view !== v || v.tab !== 1 || v.controller || v.toolRequest || !v.valid() || (row && row !== v.data.rows[v.index])) return;
    const queue = toolQueueFor(v, row).entries;
    const entries = firstBatchOnly ? queue.slice(0, toolSizeBatch) : queue;
    if (!entries.length) return;
    const request = { controller:new AbortController(), row }, data = v.data;
    v.toolRequest = request;
    if (row) v.startedInputs.add(row.id);
    else v.rankingStarted = true;
    refreshToolSections(v);
    let offset = 0;
    try {
      while (offset < entries.length) {
        const batch = entries.slice(offset, offset + toolSizeBatch);
        const result = await actions.read(v.ref, request.controller.signal, { toolItems:batch.map(entry => entry.item) });
        if (request.controller.signal.aborted || !v.valid() || data !== v.data) return;
        const sizes = new Map(result.sizes.map(item => [item.id, item]));
        const failed = new Set(result.failed);
        for (const entry of batch) {
          const { item, ranked } = entry;
          const measured = sizes.get(item.id);
          if (failed.has(item.id)) { entry.failed = true; continue; }
          v.toolQueue.delete(item.id);
          if (!measured) continue;
          includeReadToolOutput(data.rows, item, measured.characters, measured);
          if (ranked) {
            data.topToolCoverage.measured++;
            if (measured.bytes > 0) data.topTools.push({ ...item, label:measured.label, bytes:measured.bytes });
          }
        }
        offset += batch.length;
        data.topTools.sort((a,b) => b.bytes - a.bytes);
        data.topTools.length = Math.min(3, data.topTools.length);
        data.topToolsPartial = data.cropped || data.deferred || data.topToolCoverage.measured < data.topToolCoverage.total;
        if (offset < entries.length) refreshToolSections(v);
      }
    } catch {
      if (!request.controller.signal.aborted) {
        for (const entry of entries.slice(offset, offset + toolSizeBatch)) entry.failed = true;
      }
    } finally {
      if (v.toolRequest === request) {
        v.toolRequest = null;
        if (view === v && v.valid()) refreshToolSections(v);
      }
    }
  }
  function render(focus) {
    const v = view;
    if (!v) return;
    const { l, el, num, rate, note, button, section, figures, totals, picker } = usageUI(document, actions.lang());
    v.lang = actions.lang();
    const data = v.data;
    if (v.inputRequest && (v.tab !== 1 || v.inputRequest.row !== data?.rows[v.index])) stopComposition(v);
    if (v.toolRequest?.row && v.toolRequest.row !== data?.rows[v.index]) stopToolRead(v);
    v.refreshNativeUsage = null;
    v.refreshComposition = null;
    v.refreshRanking = null;
    const head = el("header", "ir-pane-head"), heading = el("div", "ir-heading-line");
    const back = button(v.fromStats ? l("返回用量统计", "Back to usage statistics") : l("返回用量明细", "Back to usage details"), () => finish());
    const backIcon = icon(document, "chevron");
    backIcon.style.transform = "rotate(90deg)";
    back.classList.add("ir-icon-action");
    back.replaceChildren(backIcon);
    heading.append(back, el("h2", "", l("会话分析", "Session analysis")));
    head.append(heading, el("p", "ir-session-title", [v.title || data?.title || l("当前会话", "Current session"), v.project].filter(Boolean).join(" · ")));
    if (v.scope) {
      const { from, to, model } = v.scope;
      const dates = !from ? l("全部日期", "All dates") : from === to ? from : `${from} — ${to}`;
      const name = model === "?" ? l("未知或多个模型", "Unknown or mixed") : model || l("全部模型", "All models");
      head.append(note(`${l("所选范围（本地日期）", "Selection (local dates)")} · ${dates} · ${name}`));
    }
    dialog.setAttribute("aria-label", l("会话分析", "Session analysis"));
    dialog.replaceChildren(head);
    if (!data) {
      const status = note(v.error ? l("无法读取此环境的会话用量。", "Session usage is unavailable in this environment.") : l("正在读取会话用量…", "Reading session usage…"));
      status.setAttribute("role", "status");
      dialog.append(status);
      if (v.error) dialog.append(button(l("重试", "Retry"), () => load(v)));
      place();
      back.focus({ preventScroll: true });
      return;
    }
    const current = data.current, rows = data.rows, row = rows[v.index];
    const autoThreshold = Number.isFinite(current?.autoCompactThreshold) && current.autoCompactThreshold > 0 && current.autoCompactThreshold <= 100
      ? current.autoCompactThreshold : null;
    const meta = el("div", "ir-pane-meta");
    const latestModel = rows.at(-1)?.model;
    if (latestModel && !v.scope) meta.append(note(latestModel));
    const counts = note(l(`${data.scopeTotals.calls} 个模型回合 · ${data.eventCount} 次压缩`, `${data.scopeTotals.calls} model turns · ${data.eventCount} compactions`));
    counts.title = l("T3 按模型回合汇总用量。一次回合内可以多次调用模型。", "T3 reports usage per model turn. A turn can contain multiple model calls.");
    meta.append(counts);
    head.append(meta);
    const tabNames = [l("概览", "Overview"), l("回合与工具", "Turns & tools"), l("缓存与压缩", "Cache & compaction")];
    const bar = el("div", "ir-usage-tabs");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", l("会话分析视图", "Session analysis views"));
    function closeOutput() { v.outputRequest?.abort(); v.outputRequest = null; v.output = null; }
    tabNames.forEach((name, index) => {
      const item = button(name, () => {
        closeOutput();
        if (index !== 1) stopToolRead(v);
        if (index !== 2) v.selectedGroup = null;
        v.tab = index;
        render("tab");
      });
      item.setAttribute("aria-pressed", String(v.tab === index));
      bar.append(item);
    });
    dialog.append(bar);
    if (v.controller) {
      const status = note(l("正在读取会话用量…", "Reading session usage…"));
      status.setAttribute("role", "status");
      dialog.append(status, button(l("取消读取", "Cancel reading"), () => { v.controller.abort(); v.controller = null; render(); }));
    } else {
      if (v.error) dialog.append(note(l("此次读取失败，仍显示上次读到的用量。", "Read failed. Showing the last available usage.")));
      if (data.cropped || (data.deferred && !v.history)) {
        const history = el("div", "ir-usage-controls");
        history.append(note(v.history ? l("宿主返回的历史仍缺少早期回合。", "Earlier turns are still missing from the returned history.") :
          data.cropped ? l("当前显示近期快照，早期回合可能未计入。", "Recent snapshot. Earlier turns may be missing.") :
          l("近期快照省略了部分工具记录。", "Some tool records were omitted from the recent snapshot.")));
        if (!v.history) history.append(button(l("加载完整历史", "Load full history"), () => load(v, true)));
        dialog.append(history);
      }
    }
    if (rows.length < data.scopeTotals.calls || data.events.length < data.eventCount) {
      dialog.append(note(l(`明细显示 ${rows.length} / ${data.scopeTotals.calls} 个模型回合、${data.events.length} / ${data.eventCount} 次压缩。累计包含所有已读取记录。`,
        `Details show ${rows.length} / ${data.scopeTotals.calls} model turns and ${data.events.length} / ${data.eventCount} compactions. Totals include all records read.`)));
    }
    if (data.missingRuns) dialog.append(note(l(`另有 ${data.missingRuns} 轮已开始，但缺少对应的模型回合记录。`, `${data.missingRuns} additional runs have started but have no associated model turns.`)));

    const labels = [l("窗口占用", "Window used"), l("输入", "Input"), l("缓存读取", "Cache read"), l("缓存写入", "Cache write"), l("输出", "Output")];
    const turnLabel = r => r.run == null ? l(`模型回合 ${num(r.turn)}`, `Model turn ${num(r.turn)}`) :
      l(`第 ${num(r.run)} 轮 · 模型回合 ${num(r.turn)}`, `Run ${num(r.run)} · Model turn ${num(r.turn)}`);
    const short = n => n == null ? "—" : compact(n);
    const when = ms => ms == null ? "—" : new Date(ms).toLocaleString(v.lang);
    const signed = delta => `${delta > 0 ? "+" : ""}${num(delta)} tokens`;
    const signedCompact = delta => delta == null ? "—" : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${compact(Math.abs(delta))}`;
    const requestSeries = rows.some(r => r.lastInput > 0 && r.lastCached != null);
    const cacheFields = r => requestSeries ? [r?.lastCached, r?.lastInput] : [r?.cached, r?.input];
    const hitOf = r => {
      const [cached, input] = cacheFields(r);
      return cached != null && input > 0 ? 100 * cached / input : null;
    };

    function inspectRow(r) {
      closeOutput();
      v.index = rows.indexOf(r);
      v.picked = true;
      v.selectedGroup = null;
      v.tab = 1;
      render("picker");
    }
    function selectRowInOverview(r) {
      closeOutput();
      v.index = rows.indexOf(r);
      v.picked = true;
      v.selectedGroup = null;
      render({ kind: "ranked", id: r.id });
    }
    function selectRowInCache(r) {
      closeOutput();
      v.index = rows.indexOf(r);
      v.picked = true;
      v.selectedGroup = null;
      render({ kind: "point", id: r.id });
    }
    function selectCompactions(group) {
      closeOutput();
      v.selectedGroup = v.selectedGroup?.key === group.key ? null : group;
      render({ kind: "point", id: group.key });
    }

    function compactionDetails(group) {
      const { left, right, entries } = group, count = entries.length;
      const card = el("div", "ir-cache-selected");
      card.dataset.selectedKind = "compaction";
      const range = right ? `#${left.turn} → #${right.turn}` : l(`第 ${left.turn} 回合之后`, `After turn ${left.turn}`);
      const head = el("div", "ir-request-heading");
      head.append(el("strong", "", l(`${count} 次压缩`, `${count} compaction${count === 1 ? "" : "s"}`)), note(range));
      const times = el("ol", "ir-compaction-times");
      const hasCounts = entries.some(({ event }) => event.before != null || event.after != null);
      for (const { event } of entries) {
        const item = el("li"), time = el("time", "", when(event.at));
        time.dateTime = new Date(event.at).toISOString();
        item.append(time);
        const values = [];
        if (event.before != null) values.push(l(`压缩前 ${num(event.before)}`, `Before ${num(event.before)}`));
        if (event.after != null) values.push(l(`压缩后 ${num(event.after)}`, `After ${num(event.after)}`));
        if (values.length) item.append(note(`${values.join(" → ")} tokens`));
        else if (hasCounts) item.append(note(l("仅记录时间", "Time only")));
        times.append(item);
      }
      card.append(head, times);
      if (!hasCounts) card.append(note(l("T3 未提供压缩前后的 token 数。", "T3 did not report before or after token counts.")));
      if (count === 1) {
        const { event, index } = entries[0], adj = adjacentCacheTurns(event, index);
        if (adj && hitOf(adj.prior) != null && hitOf(adj.firstAfter) != null) {
          card.append(note(l(`相邻模型回合缓存命中 ${rate(hitOf(adj.prior))} → ${rate(hitOf(adj.firstAfter))}`,
            `Adjacent model turn cache hit ${rate(hitOf(adj.prior))} → ${rate(hitOf(adj.firstAfter))}`)));
        }
      }
      return card;
    }

    function adjacentCacheTurns(event, eventIndex) {
      if (v.scope || rows.length !== data.scopeTotals.calls || event.stream == null || event.at == null) return null;
      const nearby = rows.filter(r => r.stream === event.stream && r.at != null).sort((a, b) => a.at - b.at);
      const prior = nearby.findLast(r => r.at < event.at);
      const nextEvent = data.events.slice(eventIndex + 1).find(e => e.stream === event.stream && e.at != null && e.at > event.at);
      const afterList = nearby.filter(r => r.at > event.at && (!nextEvent || r.at < nextEvent.at));
      const firstAfter = afterList[0] ?? null;
      const latestAfter = afterList.length > 1 ? afterList.at(-1) : null;
      return { prior, firstAfter, latestAfter };
    }

    // Both views measure the same T3 items. A single queue preserves completed
    // measurements when the user changes turn, stops a read, or opens the ranking.
    function outputReadControl(parent, row) {
      const { entries, retry } = toolQueueFor(v, row);
      const reading = v.toolRequest && v.toolRequest.row === row;
      if (!entries.length && !reading) return;
      const started = row ? v.startedInputs.has(row.id) : v.rankingStarted;
      const name = reading ? l("停止读取", "Stop reading") : retry ? l("重试读取工具输出", "Retry tool outputs") :
        started ? l("继续读取工具输出", "Resume reading outputs") :
        row ? l("补读本次请求的工具输出", "Read tool outputs for this request") : l("读取工具输出", "Read tool outputs");
      const read = button(name, () => {
        if (reading) {
          stopToolRead(v);
          v.autoToolsPaused = true;
          refreshToolSections(v);
        }
        else void loadToolSizes(v, row);
      });
      read.disabled = Boolean(v.controller || (v.toolRequest && !reading));
      read.classList.add("ir-text-action");
      if (row) read.dataset.inputRead = "";
      else read.dataset.rankingFocus = "load";
      parent.append(read);
      const auto = row ? !row.localInputKey || Object.hasOwn(row, "localComposition") : entries.length <= toolSizeBatch;
      if (auto && !v.autoToolsPaused && !started && !retry && !read.disabled && !reading) {
        queueMicrotask(() => { if (read.isConnected) void loadToolSizes(v, row, true); });
      }
    }

    function renderNativeUsage(parent, r, previous) {
      const nativeUsage = r.localNativeUsage ?? normalizeNativeUsage(r.nativeUsage);
      const hadFocus = previous?.contains(shadow.activeElement);
      let next = null;
      if (nativeUsage) {
        next = el("section", "ir-native-usage");
        next.dataset.source = nativeUsage.source;
        const head = el("div", "ir-heading-line");
        head.append(el("h3", "", l("最后一次模型回复", "Last model reply")));
        const tag = nativeUsage.modelReplies > 0
          ? l(`Antigravity 原生 · 共 ${num(nativeUsage.modelReplies)} 次回复`,
              `Antigravity native · ${num(nativeUsage.modelReplies)} ${nativeUsage.modelReplies === 1 ? "reply" : "replies"}`)
          : l("Antigravity 原生", "Antigravity native");
        head.append(note(tag));
        next.append(head);

        const nativeHit = nativeUsage.cached != null && nativeUsage.input > 0
          ? 100 * nativeUsage.cached / nativeUsage.input : null;
        const cachedTitle = nativeUsage.cached == null
          ? l("未记录缓存读取量", "Cache read count unavailable")
          : nativeHit != null
          ? l(`占本次回复输入的 ${rate(nativeHit)}（输入已包含缓存读取）`, `${rate(nativeHit)} of reply input (included in input)`)
          : l("本次回复输入已包含缓存读取", "Included in reply input");
        figures(next, [
          [l("回复输入", "Reply input"), num(nativeUsage.input), l(`总输入 ${num(nativeUsage.input)} tokens（含缓存读取）`, `Total input ${num(nativeUsage.input)} tokens (includes cache read)`)],
          [l("其中缓存读取", "Cache read (included)"), num(nativeUsage.cached), cachedTitle],
          [l("回复输出", "Reply output"), num(nativeUsage.output), nativeUsage.output != null ? `${num(nativeUsage.output)} tokens` : ""],
          [l("回复缓存命中", "Reply cache hit"), rate(nativeHit), nativeHit != null ? `${num(nativeUsage.cached)} / ${num(nativeUsage.input)} tokens` : ""]
        ], "ir-turn-facts");

        next.append(note(l(
          "来自 Antigravity 本机记录，仅统计本回合最后一次模型回复（输入含缓存读取），与上方回合累计分开展示。",
          "From local Antigravity records for the last model reply only (input includes cache read), shown separately from the turn totals above."
        )));

        if (nativeUsage.checkpoints > 0) {
          const cpParts = [];
          if (nativeUsage.checkpointInput != null && nativeUsage.checkpointCached != null) {
            cpParts.push(l(
              `累计输入 ${num(nativeUsage.checkpointInput)}（其中缓存读取 ${num(nativeUsage.checkpointCached)}）`,
              `total input ${num(nativeUsage.checkpointInput)} (cache read ${num(nativeUsage.checkpointCached)})`
            ));
          } else if (nativeUsage.checkpointInput != null) {
            cpParts.push(l(`累计输入 ${num(nativeUsage.checkpointInput)}`, `total input ${num(nativeUsage.checkpointInput)}`));
          } else if (nativeUsage.checkpointCached != null) {
            cpParts.push(l(`缓存读取 ${num(nativeUsage.checkpointCached)}`, `cache read ${num(nativeUsage.checkpointCached)}`));
          }
          if (nativeUsage.checkpointOutput != null) {
            cpParts.push(l(`累计输出 ${num(nativeUsage.checkpointOutput)}`, `output ${num(nativeUsage.checkpointOutput)}`));
          }
          const cpNote = note(cpParts.length
            ? l(`本回合包含 ${num(nativeUsage.checkpoints)} 个检查点，检查点${cpParts.join("，")} tokens。`,
                `This turn includes ${num(nativeUsage.checkpoints)} checkpoint${nativeUsage.checkpoints === 1 ? "" : "s"}: checkpoint ${cpParts.join(", ")} tokens.`)
            : l(`本回合包含 ${num(nativeUsage.checkpoints)} 个检查点。`,
                `This turn includes ${num(nativeUsage.checkpoints)} checkpoint${nativeUsage.checkpoints === 1 ? "" : "s"}.`));
          cpNote.classList.add("ir-native-checkpoints");
          cpNote.dataset.checkpoints = String(nativeUsage.checkpoints);
          next.append(cpNote);
        }
      }

      if (previous?.isConnected) {
        if (next) previous.replaceWith(next);
        else previous.remove();
      } else if (next) {
        const compNode = parent.querySelector(".ir-composition");
        if (compNode) compNode.before(next);
        else parent.append(next);
      }

      v.refreshNativeUsage = () => {
        if (next?.isConnected) renderNativeUsage(parent, r, next);
        else if (parent.isConnected && v.tab === 1 && v.data?.rows[v.index] === r) renderNativeUsage(parent, r, null);
      };

      if (hadFocus && next) {
        next.tabIndex = -1;
        next.focus({ preventScroll: true });
      }
    }

    function renderComposition(parent, r, previous) {
      const compSec = el("section", "ir-composition");
      const hadFocus = previous?.contains(shadow.activeElement);
      if (previous) previous.replaceWith(compSec);
      else parent.append(compSec);
      v.refreshComposition = () => { if (compSec.isConnected) renderComposition(parent, r, compSec); };
      const compHead = el("div", "ir-heading-line");
      compHead.append(el("h3", "", l("本次请求的输入构成", "Request input composition")));
      const rowCap = Number.isFinite(r.max) && r.max > 0 ? r.max : null;
      const fallbackCap = !rowCap && Number.isFinite(current?.max) && current.max > 0 &&
        rows.every(item => !item.max || item.max === current.max) &&
        (!r.model || !rows.at(-1)?.model || r.model === rows.at(-1).model)
        ? current.max : null;
      const nativeUsage = r.localNativeUsage ?? normalizeNativeUsage(r.nativeUsage);
      const cap = rowCap ?? nativeUsage?.windowTokens ?? fallbackCap;
      const comp = r.localComposition ?? ((!nativeUsage || nativeUsage.input === r.lastInput) ? r.composition : null);
      const detailed = comp?.source === "magpie" || comp?.source === "codex";
      const agyComp = comp?.source === "antigravity";
      const nativeInput = validTokens(nativeUsage?.input);
      const t3Input = validTokens(r.lastInput);
      const compInput = agyComp ? (nativeInput ?? t3Input) : (t3Input ?? nativeInput);
      const inputFromNative = compInput != null && (agyComp ? nativeInput != null : t3Input == null);
      const readingLocal = v.inputRequest?.row === r;

      if (compInput == null) {
        compSec.dataset.mode = "degraded";
        compSec.dataset.source = "t3";
        if (readingLocal) compSec.dataset.loading = "true";
        compSec.append(compHead, note(r.input != null
          ? l(`T3 记录了本回合累计输入 ${num(r.input)} tokens，未单列最后一次请求的输入量。`,
            `T3 recorded ${num(r.input)} input tokens across this turn. The last request’s input count is unavailable.`)
          : l("T3 未提供本次请求的输入量。", "T3 did not report input for this request.")));
        if (readingLocal) {
          compSec.append(note(l("正在读取本机原生记录…", "Reading local native records…")));
        }
        return;
      }

      compSec.dataset.source = detailed ? comp.source : (agyComp || inputFromNative) ? "antigravity" : "t3";
      function finishComposition() {
        if (!detailed && !agyComp && compInput > 0) outputReadControl(compSec, r);
        if (hadFocus) {
          compSec.tabIndex = -1;
          (compSec.querySelector("[data-input-read]:enabled") ?? compSec).focus({preventScroll:true});
        }
      }
      const sys = validTokens(comp?.system);
      const fields = [
        ["system", detailed || agyComp ? l("系统提示", "System prompt") : l("系统与规则", "System & rules"), "--ir-system", sys],
        ["definitions", l("工具定义", "Tool definitions"), "--ir-definitions", validTokens(comp?.definitions)],
        ["skills", l("技能清单", "Skill list"), "--ir-skills", validTokens(comp?.skills)],
        ["memory", agyComp ? l("规则与指令", "Rules & instructions") : l("记忆与指令文件", "Memory & instructions"), "--ir-memory", validTokens(comp?.memory)],
        ["agents", l("子 Agent 说明", "Subagent descriptions"), "--ir-agents", validTokens(comp?.agents)],
        ["dialogue", detailed || agyComp ? l("对话与工具调用", "Dialogue & tool calls") : l("对话", "Dialogue"), "--ir-dialogue", validTokens(comp?.dialogue)],
        ["files", detailed ? l("文件与图像", "Files & images") : l("文件读取", "File reads"), "--ir-files", validTokens(comp?.files)],
        ["tool", detailed || agyComp || comp?.files > 0 ? l("其他工具输出", "Other tool output") : l("工具输出", "Tool output"), "--ir-tools", validTokens(comp?.tool)]
      ];
      const attributedSum = fields.reduce((sum, field) => sum + (field[3] ?? 0), 0);
      const hasAttributed = attributedSum > 0;
      const withinWindow = cap != null && compInput <= cap;

      if (compInput === 0 && cap == null) {
        compSec.dataset.mode = "degraded";
        compHead.append(note("0 tokens"));
        compSec.append(compHead, note(inputFromNative
          ? l("Antigravity 本机记录显示最后一次模型回复输入为 0 tokens，且缺少模型窗口容量。",
            "Local Antigravity records reported 0 input tokens for the last model reply, and window capacity is unavailable.")
          : l("该模型回合输入为 0 tokens，且缺少模型窗口容量。", "Input is 0 tokens and window capacity is unavailable.")));
        return;
      }
      if (!hasAttributed && !withinWindow) {
        compSec.dataset.mode = "degraded";
        compHead.append(note(cap ? `${short(compInput)} / ${short(cap)} tokens` : `${short(compInput)} tokens`));
        compSec.append(compHead, note(cap
          ? (inputFromNative
            ? l(`最后一次模型回复输入 ${short(compInput)} 超过单次窗口容量 ${short(cap)}，且缺少来源归类正文。`,
              `Last model reply input ${short(compInput)} exceeds window capacity ${short(cap)}, and source breakdown is unavailable.`)
            : l(`本回合输入 ${short(compInput)} 超过单次窗口容量 ${short(cap)}，且缺少来源归类正文。`,
              `Turn input ${short(compInput)} exceeds window capacity ${short(cap)}, and source breakdown is unavailable.`))
          : (inputFromNative
            ? l("已从 Antigravity 本机记录取得输入总量，但缺少模型窗口容量与输入来源明细，暂无法绘制百格构成。",
              "Input total read from local Antigravity records, but window capacity and source breakdown are unavailable.")
            : l("已取得输入总量，但缺少模型窗口容量与输入来源明细，暂无法绘制百格构成。",
              "Input total recorded, but window capacity and source breakdown are unavailable."))));
        finishComposition();
        return;
      }

      const basis = withinWindow ? "window" : "input";
      const denom = withinWindow ? cap : compInput;
      compSec.dataset.mode = hasAttributed ? "attributed" : "uncategorized";
      compSec.dataset.basis = basis;

      const summaryNote = withinWindow
        ? note(`${short(compInput)} / ${short(cap)} tokens`)
        : note(cap ? `${short(compInput)} tokens · ${l("单次窗口", "Window")} ${short(cap)}` : `${short(compInput)} tokens`);
      summaryNote.title = cap
        ? `${num(compInput)} / ${num(cap)} tokens`
        : `${num(compInput)} tokens`;
      compHead.append(summaryNote);
      compSec.append(compHead);

      const parts = [];
      if (hasAttributed) {
        const otherAmount = Math.max(0, compInput - attributedSum);
        const rawSum = attributedSum + otherAmount;
        const shareOf = amount => rawSum > 0 ? amount * (compInput / rawSum) : 0;
        for (const [key, name, tone, amount] of fields) {
          if (amount != null) {
            parts.push({ key, name, color:`var(${tone})`, amount, share: shareOf(amount), estimate: true });
          }
        }
        if (otherAmount > 0) {
          parts.push({ key: "other", name: l("未归类输入", "Uncategorized"), color: "var(--ir-other)", amount: otherAmount, share: shareOf(otherAmount), estimate: true });
        }
      } else if (compInput > 0) {
        parts.push({ key: "other", name: l("未归类输入", "Uncategorized input"), color: "var(--ir-other)", amount: compInput, share: compInput, estimate: false });
      }
      if (withinWindow) {
        const free = Math.max(0, cap - compInput);
        parts.push({ key: "free", name: l("模型窗口余量", "Window headroom"), color: "", amount: free, share: free, estimate: false, free: true });
      }

      const anatomy = el("div", "ir-anatomy");
      const gridWrap = el("div", "ir-cell-wrap");
      const cellCaption = note(withinWindow
        ? l("每格约占模型窗口的 1%", "Each cell ≈ 1% of context window")
        : l("每格约占本次请求输入的 1%", "Each cell ≈ 1% of request input"));
      cellCaption.title = l("同一格内按占比分色。极小的非零占比至少显示 1 像素。", "Colors can share a cell. Very small positive shares use at least one pixel.");
      gridWrap.append(compositionGrid(document, parts, denom), cellCaption);

      const keyList = el("dl", "ir-cell-key");
      if (sys == null && compInput > 0 && !detailed && !agyComp && !inputFromNative) {
        const unknown = el("div"), label = el("dt");
        unknown.title = l("T3 未提供单独的系统输入用量。", "T3 did not report a separate system input count.");
        const missing = el("dd", "ir-note", "—");
        missing.setAttribute("aria-label", unknown.title);
        label.append(el("i", "ir-dot ir-dot-missing"), document.createTextNode(l("系统与规则", "System & rules")));
        unknown.append(label, missing);
        keyList.append(unknown);
      }
      for (const part of parts) {
        const item = el("div");
        const dt = el("dt");
        const dot = el("i", `ir-dot${part.free ? " ir-dot-free" : ""}`);
        if (part.share <= 0) dot.classList.add("ir-dot-zero");
        else if (part.color) dot.style.setProperty("--tone", part.color);
        dt.append(dot, document.createTextNode(part.name));
        const dd = el("dd", "", `${part.estimate ? "≈ " : ""}${short(part.amount)}`);
        const percent = 100 * part.share / denom;
        const sharePct = percent > 0 && percent < .1 ? "<0.1%" : rate(percent);
        dd.title = `${part.estimate ? "≈ " : ""}${num(part.amount)} tokens (${sharePct})`;
        item.append(dt, dd);
        keyList.append(item);
      }

      anatomy.append(gridWrap, keyList);
      compSec.append(anatomy);
      const explanation = compInput === 0
        ? (inputFromNative
          ? l("Antigravity 本机记录显示最后一次模型回复输入为 0 tokens。",
              "Local Antigravity records reported zero input tokens for the last model reply.")
          : l("T3 回执记录本次请求输入为 0 tokens。", "T3 reported zero input tokens for this request."))
        : comp?.source === "magpie"
        ? l("总量来自 T3 回执。各类按 Magpie 记录的同一次请求估算，并按实测输入总量校准。",
            "The total comes from T3. Categories are estimated from the matching Magpie request and scaled to its measured input.")
        : comp?.source === "codex"
        ? l("总量来自 T3 回执。各类按 Codex 本机记录中可归属的输入估算，余下列为未归类。",
            "The total comes from T3. Categories are estimated from identifiable input in the local Codex record. The remainder is uncategorized.")
        : agyComp && hasAttributed
        ? l("输入总量来自最后一次请求的回执。各类按 Antigravity 原生 token 估算显示，合计超过实测输入时按比例缩减，余下列为未归类。",
            "Total input comes from the last request’s receipt. Categories use Antigravity’s native token estimates, scaled down if they exceed measured input. The remainder is uncategorized.")
        : inputFromNative && !hasAttributed
        ? l("总量来自 Antigravity 本机记录。现有记录暂无法按来源拆分正文，已全部列为未归类。",
            "The total comes from local Antigravity records. Source categories are unavailable, so all input is shown as uncategorized.")
        : r.inputBoundary?.compactedDuringTurn
        ? r.inputBoundary.status === "unavailable"
          ? l("本回合发生过压缩。T3 记录了输入总量，但无法定位最后一次请求的起点。",
              "This turn included a compaction. T3 recorded the input total, but the last request’s boundary is unclear.")
          : l("总量来自 T3 回执。按最近一次压缩后、最终回答开始前能定位的对话和工具输出估算，余下列为未归类。",
              "The total comes from T3. Estimates use identifiable dialogue and tool outputs after the last compaction and before the final answer.")
        : hasAttributed
        ? l("总量来自 T3 最后一次请求的回执。对话和工具输出按可定位到该请求前的正文估算，余下列为未归类。",
            "The total is from T3’s last request. Estimates use dialogue and tool output identifiable before that request. The remainder is uncategorized.")
        : l("T3 记录了输入总量。现有记录还无法确定哪些正文进入了这次请求。",
            "T3 recorded the input total. The available records do not identify which content went into this request.");
      compSec.append(note(explanation));
      finishComposition();
    }

    function renderTopTools(parent, previous) {
      if (!Array.isArray(data.topTools)) return;
      const sec = el("section", "ir-top-tools");
      const active = shadow.activeElement;
      const focusKey = previous?.contains(active) ? active.dataset.rankingFocus : null;
      if (previous) previous.replaceWith(sec);
      else parent.append(sec);
      v.refreshRanking = () => { if (sec.isConnected) renderTopTools(parent, sec); };
      sec.dataset.partial = String(Boolean(data.topToolsPartial));
      const topHead = el("div", "ir-heading-line");
      const coverage = data.topToolCoverage;
      topHead.append(
        el("h3", "", v.scope ? l("所选范围中输出最大的工具调用", "Largest tool outputs in selection") : l("整个会话中输出最大的工具调用", "Largest tool outputs in session")),
        note(coverage?.total ? l(`已测 ${num(coverage.measured)} / ${num(coverage.total)} 条 · 字节`, `Measured ${num(coverage.measured)} / ${num(coverage.total)} · bytes`) : l("可见输出 · 字节", "Visible output · bytes"))
      );
      sec.append(topHead);
      outputReadControl(topHead);

      const list = el("div", "ir-top-tool-list");
      for (const item of data.topTools) {
        const rowEl = el("div", "ir-top-tool-row");
        const targetIndex = item.turnId ? rows.findIndex(r => r.id === item.turnId) : -1;
        const chatTarget = item.runId ? v.locate?.(item.runId) : null;
        const prefix = item.turn != null
          ? l(`第 ${num(item.turn)} 回合`, `Turn ${num(item.turn)}`)
          : item.run != null ? l(`第 ${num(item.run)} 轮`, `Run ${num(item.run)}`) : "";
        const byteText = formatBytes(item.bytes, v.lang);
        const exactBytes = item.bytes != null ? l(`可见输出 ${num(item.bytes)} 字节`, `Visible output: ${num(item.bytes)} bytes`) : "";

        const labelWrap = el("span", "ir-tool-label");
        if (prefix) labelWrap.append(el("span", "ir-tool-turn", `${prefix} ·`));
        labelWrap.append(el("code", "", item.label || l("工具调用", "Tool call")));
        const bytesSpan = el("span", "ir-tool-bytes", byteText);
        if (exactBytes) bytesSpan.title = exactBytes;

        if (targetIndex >= 0 || chatTarget) {
          const actionText = targetIndex >= 0
            ? l(`查看 ${prefix || item.label}，${exactBytes}`, `Inspect ${prefix || item.label}, ${exactBytes}`)
            : l(`在会话中查看 ${prefix || item.label}，${exactBytes}`, `Show ${prefix || item.label} in chat, ${exactBytes}`);
          const btn = control(document, "", actionText, () => {
            if (targetIndex >= 0) {
              closeOutput();
              v.index = targetIndex;
              v.picked = true;
              render("picker");
            } else {
              const target = v.valid() && v.locate?.(item.runId);
              if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
            }
          });
          btn.className = "ir-tool-evidence";
          btn.dataset.rankingFocus = `tool-${item.id ?? item.turnId + item.label}`;
          if (item.turnId) btn.dataset.topToolTurn = item.turnId;
          if (item.bytes != null) btn.dataset.topToolBytes = String(item.bytes);
          if (targetIndex >= 0 && targetIndex === v.index) btn.setAttribute("aria-current", "true");
          const chev = icon(document, "chevron");
          chev.classList.add("ir-tool-chevron");
          btn.replaceChildren(labelWrap, bytesSpan, chev);
          rowEl.append(btn);
          if (targetIndex >= 0 && chatTarget) {
            const locateBtn = button(l("在会话中查看", "In chat"), () => {
              const target = v.valid() && v.locate?.(item.runId);
              if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
            });
            locateBtn.className = "ir-tool-locate";
            locateBtn.dataset.rankingFocus = `chat-${btn.dataset.rankingFocus}`;
            locateBtn.dataset.topToolLocate = item.runId;
            locateBtn.setAttribute("aria-label", l(`在会话中查看 ${prefix || item.label}`, `Show ${prefix || item.label} in chat`));
            rowEl.append(locateBtn);
          }
        } else {
          const staticRow = el("div", "ir-tool-evidence-static");
          if (item.turnId) staticRow.dataset.topToolTurn = item.turnId;
          if (item.bytes != null) staticRow.dataset.topToolBytes = String(item.bytes);
          staticRow.append(labelWrap, bytesSpan);
          rowEl.append(staticRow);
        }
        list.append(rowEl);
      }
      if (list.childElementCount) sec.append(list);
      if (data.topToolsPartial) sec.append(note(l("排行仅覆盖已取得的工具输出。", "Ranking covers the outputs measured so far.")));
      else if (!list.childElementCount) sec.append(note(l("已读取的记录中没有可见工具输出。", "No visible tool output in the records read.")));
      if (focusKey) {
        const target = sec.querySelector(`[data-ranking-focus="${cssEscape(focusKey)}"]`) ?? sec.querySelector("button") ?? sec;
        if (target === sec) sec.tabIndex = -1;
        target.focus({ preventScroll:true });
      }
    }

    let select, outputButton;
    if (v.tab === 0) {
      const win = section(dialog);
      win.classList.add("ir-window-section");
      const percentage = current?.max && current.used != null ? current.used * 100 / current.max : null;
      const summary = el("div", "ir-window-line");
      summary.append(el("h3", "", l("当前窗口", "Current window")), el("strong", "ir-window-pct", rate(percentage)));
      const countsText = note(`${short(current?.used)} / ${short(current?.max)} tokens`);
      countsText.title = `${num(current?.used)} / ${num(current?.max)} tokens${current?.at != null ? ` · ${when(current.at)}` : ""}`;
      summary.append(countsText);
      win.append(summary);
      const measured = rows.filter(r => r.used != null);
      if (measured.length) {
        const peak = Math.max(...measured.map(r => r.used));
        const high = note(`${l("峰值", "Peak")} ${short(peak)}`);
        high.classList.add("ir-window-last");
        high.title = l(`所示模型回合的最高读数 ${num(peak)} tokens`, `Peak in the displayed model turns: ${num(peak)} tokens`);
        summary.append(high);
      }
      if (percentage != null) {
        const meter = el("div", "ir-window-meter"), fill = el("i");
        meter.setAttribute("role", "meter");
        meter.setAttribute("aria-label", labels[0]);
        meter.setAttribute("aria-valuenow", String(Math.max(0, Math.min(100, percentage))));
        meter.setAttribute("aria-valuetext", countsText.title);
        fill.style.width = `${Math.min(percentage, 100)}%`;
        meter.append(fill);
        if (autoThreshold == null || Math.abs(autoThreshold - 65) >= 0.05) {
          const refTick = el("b", "ir-meter-ref");
          refTick.dataset.reference = "65";
          refTick.style.left = "65%";
          refTick.title = l("压缩参考 65%", "Compaction guide 65%");
          meter.append(refTick);
        }
        if (autoThreshold != null) {
          const autoTick = el("b", "ir-meter-auto");
          autoTick.dataset.reference = "auto";
          autoTick.style.left = `${autoThreshold}%`;
          autoTick.title = l(`自动压缩阈值 ${rate(autoThreshold)}`, `Auto-compaction threshold ${rate(autoThreshold)}`);
          meter.append(autoTick);
        }
        win.append(meter);
      }
      if (current?.inherited) win.append(note(l("已确认的原生分支起点。", "Confirmed native fork starting point.")));

      const trend = section(dialog), trendHead = el("div", "ir-heading-line");
      trendHead.append(el("h3", "", l("上下文占用", "Context usage")));
      const chart = usageTrend(document, rows, {
        cache: false,
        events: data.events,
        max: current?.max,
        autoCompactThreshold: autoThreshold,
        lang: v.lang,
        label: turnLabel,
        selected: row?.id,
        choose: inspectRow,
        selectedGroup: v.selectedGroup?.key,
        chooseGroup: selectCompactions
      });
      if (chart) {
        const legend = el("div", "ir-trend-legend");
        legend.append(legendDot(document, "", "var(--ir-dialogue)", l("占用", "Used")));
        if (chart.dataset.hasCompactions === "true") {
          legend.append(legendDot(document, "ir-dot-diamond", "var(--ir-reason)", l("压缩", "Compaction")));
        }
        if (chart.dataset.hasDashed === "true") {
          const dashed = legendDot(document, "ir-dot-dash", "var(--ir-dialogue)", l("压缩读数不全", "Missing compaction counts"));
          dashed.title = l("虚线连接已记录的占用值，区间内的变化未知。", "Dashed lines join observed readings across an unknown change in usage.");
          legend.append(dashed);
        }
        trendHead.append(legend);
        trend.append(trendHead, chart);
        if (v.selectedGroup) trend.append(compactionDetails(v.selectedGroup));
        if (chart.dataset.capacityScale === "peak") {
          trend.append(note(l("窗口容量缺失或跨模型变化，纵轴按已测峰值缩放。", "Window capacity unavailable or varies by model; y-axis scaled to peak.")));
        }
        const largest = rows.filter(r => r.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 3);
        if (largest.length) {
          const rank = el("div", "ir-ranked", l("增长最多", "Largest increases"));
          for (const r of largest) {
            const jumpLabel = v.lang === "en" ? `Turn ${num(r.turn)} +${short(r.delta)}` : `第 ${num(r.turn)} 回合 +${short(r.delta)}`;
            const jump = button(jumpLabel, () => selectRowInOverview(r));
            jump.dataset.rankedTurn = r.id;
            jump.setAttribute("aria-pressed", String(row?.id === r.id));
            jump.title = `${turnLabel(r)} · ${signed(r.delta)}`;
            rank.append(jump);
          }
          trend.append(rank);
        }
      } else {
        trendHead.append(note(l("最近模型回合 · tokens", "Recent model turns · tokens")));
        trend.append(trendHead, note(l("最近模型回合缺少窗口占用读数。", "No window readings in recent model turns.")));
      }
      if (row) {
        const turnHead = el("div", "ir-request-heading");
        turnHead.append(el("strong", "", turnLabel(row)));
        const original = row.runId && v.locate?.(row.runId);
        if (original) {
          const locate = button(l("在会话中查看 ↗", "In chat ↗"), () => {
            const target = v.valid() && v.locate(row.runId);
            if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
          });
          locate.classList.add("ir-text-action");
          turnHead.append(locate);
        } else {
          turnHead.append(note(when(row.at)));
        }
        const selected = el("div", "ir-inspected-request");
        const changeHead = el("div", "ir-change-head");
        const leftMeta = note([original ? when(row.at) : null, row.model, `${labels[0]} ${short(row.used)}`].filter(Boolean).join(" · "));
        leftMeta.title = `${labels[0]} ${num(row.used)} tokens`;
        changeHead.append(leftMeta);
        if (row.delta != null) {
          const deltaEl = el("strong", "ir-change-delta");
          deltaEl.append(document.createTextNode(`${signedCompact(row.delta)} `), el("small", "", "tokens"));
          deltaEl.title = signed(row.delta);
          changeHead.append(deltaEl);
        }
        selected.append(changeHead);
        const toolEntries = Object.entries(row.tools ?? {});
        if (toolEntries.length) {
          selected.append(note(l("快照中的工具调用", "Tool calls in snapshot") + ` · ${toolEntries.map(([name, n]) => `${name} × ${n}`).join(", ")}`));
        }
        const detail = button(l("查看本轮用量与工具", "View turn usage and tools"), () => inspectRow(row));
        detail.append(icon(document, "chevron"));
        detail.classList.add("ir-text-action");
        trend.append(turnHead, selected, detail);
      }
      if (v.scope) totals(section(dialog, l("所选范围累计", "Totals in selection")), data.scopeTotals);
      totals(section(dialog, data.cropped ? l("会话已读部分累计", "Session totals in available history") : l("会话累计", "Session totals")), data.totals);
      if (!v.fromStats && !v.controller) {
        const footer = el("div", "ir-pane-footer");
        const reload = button(l("刷新会话用量", "Refresh session usage"), () => load(v));
        reload.classList.add("ir-text-action");
        footer.append(reload);
        if (v.allUsage) {
          const all = button(l("所有会话用量", "All session usage"), () => { if (v.valid()) { finish(false); v.allUsage(); } });
          all.classList.add("ir-text-action");
          footer.append(all);
        }
        dialog.append(footer);
      }
    } else if (v.tab === 1) {
      const pane = section(dialog);
      if (row) {
        const stepper = el("div", "ir-stepper"), arrows = el("div", "ir-usage-controls");
        pane.append(stepper);
        select = picker(stepper, l("选择模型回合", "Select model turn"), rows.map((r, i) => [String(i), turnLabel(r)]), String(v.index), value => {
          closeOutput();
          v.index = Number(value);
          v.picked = true;
          render("picker");
        });
        for (const [offset, name] of [[-1, l("上一个模型回合", "Previous model turn")], [1, l("下一个模型回合", "Next model turn")]]) {
          const next = rows[v.index + offset];
          const item = button(name, () => {
            if (next) {
              closeOutput();
              v.index += offset;
              v.picked = true;
              render("picker");
            }
          });
          const arrow = icon(document, "chevron");
          arrow.style.transform = `rotate(${offset < 0 ? 90 : -90}deg)`;
          item.replaceChildren(arrow);
          item.classList.add("ir-icon-action");
          item.disabled = !next;
          arrows.append(item);
        }
        stepper.append(arrows);
        pane.append(note(`${when(row.at)} · ${row.model ?? l("模型未报告或涉及多个模型", "Model unknown or mixed")} · ${row.complete ? l("完整回执", "Complete receipt") : row.partial ? l("部分回执（已计入累计）", "Partial receipt (included in totals)") : row.recovered ? l("本机日志补算（已计入累计）", "Recovered from local log (included in totals)") : l("缺少回执", "Missing receipt")}`));
        if (v.fromStats && !v.picked && row.id === data.selectedId) {
          if (data.selectedBy === "growth") pane.append(note(l("已定位到所选范围内上下文增长最多的模型回合。", "Selected the model turn with the largest context increase in this range.")));
          if (data.selectedBy === "input") pane.append(note(l("所选范围内没有可比较的正增长，已定位到有输入记录的一轮。", "No comparable positive increase in this range. Selected a request with reported input.")));
        }
        if (row.requestedModel && row.requestedModel !== row.model) pane.append(note(`${l("请求所选模型", "Requested model")} · ${row.requestedModel}`));
        const ledger = section(pane, l("本回合用量", "Model turn usage"));
        const turnHit = row.cached != null && row.input > 0 ? 100 * row.cached / row.input : null;
        figures(ledger, [
          ...labels.map((name, i) => [name, num([row.used, row.input, row.cached, row.written, row.output][i])]),
          [l("缓存命中", "Cache hit"), rate(turnHit)]
        ], "ir-turn-facts");
        if (row.delta != null) {
          const delta = row.delta;
          pane.append(note(l("较上一模型回合的窗口变化", "Window change since previous model turn") + ` · ${delta > 0 ? "+" : ""}${num(delta)} tokens`));
        }
        const original = row.runId && v.locate?.(row.runId);
        if (original) pane.append(button(l("在会话中查看该回合", "Show run in chat"), () => {
          const target = v.valid() && v.locate(row.runId);
          if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
        }));
        const tools = Object.entries(row.tools).map(([name, n]) => `${name} × ${n}`);
        if (tools.length) pane.append(note(l("快照中的工具调用", "Tool calls in snapshot") + ` · ${tools.join(", ")}`));
        if (data.deferred) pane.append(note(l("宿主折叠了部分过程，工具列表可能不全。", "T3 deferred some work. Tool counts may be incomplete.")));
        if (row.tools.command_execution || row.deferred) {
          const evidence = v.output?.id === row.id ? v.output : null;
          const name = evidence?.failed ? l("重试读取命令输出", "Retry reading output") : evidence
            ? l("收起命令输出", "Hide command output") : l("查看命令输出", "View command output");
          outputButton = button(name, () => {
            if (!evidence || evidence.failed) void loadOutput(v, row);
            else { closeOutput(); render("output"); }
          });
          outputButton.setAttribute("aria-expanded", String(!!evidence));
          pane.append(outputButton);
          if (evidence) {
            if (v.outputRequest || evidence.failed) pane.append(note(v.outputRequest ? l("正在读取…", "Reading…") : l("此次读取失败。", "Read failed.")));
            if (evidence.data) {
              const { commands, count, available } = evidence.data;
              pane.append(note(l(`按可见输出大小显示 ${commands.length} / ${count} 条命令。`, `Showing ${commands.length} / ${count} commands by visible output size.`)));
              if (available < count) pane.append(note(l(`可比对的正文 ${available} / ${count}。每次最多补读当前模型回合的 16 条命令。`,
                `Output available for ${available} / ${count}. Up to 16 omitted outputs are fetched per model turn.`)));
              for (const cmd of commands) {
                const group = section(pane);
                group.append(el("code", "", cmd.command));
                if (cmd.size != null) group.append(note(l(`可见输出 ${num(cmd.size)} 字节`, `Visible output: ${num(cmd.size)} bytes`)));
                if (cmd.previous) group.append(note(l(`与上一次有输出记录的相同命令相比，开头连续相同 ${num(cmd.sameLines)} 行。`,
                  `Compared with the last recorded output of this command, ${num(cmd.sameLines)} opening lines match.`)));
                const pair = el("div", "ir-output-pair");
                group.append(pair);
                for (const item of [cmd.previous, cmd].filter(Boolean)) {
                  const figure = el("figure");
                  figure.append(el("figcaption", "ir-note", turnLabel(item)),
                    el("pre", "", item.output ?? l("宿主未返回输出正文。", "Output was omitted by the host.")));
                  if (item.clipped) figure.append(note(l("显示开头节选", "Showing opening excerpt")));
                  pair.append(figure);
                }
              }
            }
          }
        }
        void readComposition(v, row);
        renderNativeUsage(dialog, row);
        renderComposition(dialog, row);
      } else {
        pane.append(note(l("此会话没有可归属的模型回合。", "No model turns attributable to this session.")));
      }
      renderTopTools(dialog);
    } else {
      const ratesSec = section(dialog);
      const rateHead = el("div", "ir-heading-line");
      rateHead.append(el("h3", "", requestSeries ? l("各回合最后一次请求的缓存命中率", "Last request cache hit by turn") :
        l("各模型回合缓存命中率", "Cache hit by model turn")));
      const chart = rows.length ? usageTrend(document, rows, {
        cache: true, requestSeries,
        events: data.events,
        lang: v.lang,
        label: turnLabel,
        selected: row?.id,
        selectedGroup: v.selectedGroup?.key,
        choose: selectRowInCache,
        chooseGroup: selectCompactions,
        selectOnArrow: true
      }) : null;
      if (chart) {
        const legend = el("div", "ir-trend-legend");
        legend.append(legendDot(document, "", "var(--ir-cache)", l("命中率", "Hit rate")));
        if (chart.dataset.hasCompactions === "true") {
          legend.append(legendDot(document, "ir-dot-diamond", "var(--ir-reason)", l("压缩", "Compaction")));
        }
        if (chart.dataset.hasMissing === "true") {
          legend.append(legendDot(document, "ir-dot-missing", "", l("缓存未记录", "Not recorded")));
        }
        rateHead.append(legend);
        ratesSec.append(rateHead, chart);
      } else {
        ratesSec.append(rateHead, note(rows.length
          ? l("最近模型回合缺少可计算缓存命中率的读取字段。", "No cache read counts available in recent model turns.")
          : l("此会话没有可归属的模型回合。", "No model turns attributable to this session.")));
      }

      if (v.selectedGroup) {
        ratesSec.append(compactionDetails(v.selectedGroup));
      } else if (row) {
        const card = el("div", "ir-cache-selected");
        card.dataset.selectedKind = "turn";
        card.dataset.turnId = row.id;
        const cardHead = el("div", "ir-request-heading");
        cardHead.append(el("strong", "", turnLabel(row)));
        const rightControls = el("div", "ir-usage-controls");
        if (rows.length > 1) {
          for (const [offset, name, dir] of [[-1, l("上一个模型回合", "Previous model turn"), "prev"], [1, l("下一个模型回合", "Next model turn"), "next"]]) {
            const next = rows[v.index + offset];
            const stepBtn = button(name, () => {
              if (next) {
                closeOutput();
                v.index += offset;
                v.picked = true;
                v.selectedGroup = null;
                render({ kind: "cache-step", dir });
              }
            });
            const arrow = icon(document, "chevron");
            arrow.style.transform = `rotate(${offset < 0 ? 90 : -90}deg)`;
            stepBtn.replaceChildren(arrow);
            stepBtn.classList.add("ir-icon-action");
            stepBtn.dataset.cacheStep = dir;
            stepBtn.disabled = !next;
            rightControls.append(stepBtn);
          }
        }
        cardHead.append(rightControls);
        card.append(cardHead);
        const hit = hitOf(row);
        const [cached, input] = cacheFields(row);
        const ratio = `${num(cached)} / ${num(input)}`;
        figures(card, [
          [requestSeries ? l("本次请求缓存命中", "Request cache hit") : l("本回合缓存命中", "Model turn cache hit"), rate(hit), null, hit != null ? "ir-cache-rate-val" : ""],
          [l("读取 / 输入", "Read / input"), ratio, `${ratio} tokens`]
        ], "ir-cache-facts");
        const detailMeta = [when(row.at), row.model].filter(Boolean).join(" · ");
        if (hit == null) {
          card.append(note(`${detailMeta ? `${detailMeta} · ` : ""}${input === 0
            ? l("该模型回合输入为 0，无缓存命中率。", "Input is 0 for this model turn.")
            : l("该模型回合缺少缓存读取字段。", "Cache read count unavailable for this model turn.")}`));
        } else {
          const openTurn = button(l("查看本轮用量与工具", "View turn usage and tools"), () => inspectRow(row));
          openTurn.append(icon(document, "chevron"));
          openTurn.classList.add("ir-text-action");
          const foot = el("div", "ir-heading-line");
          foot.append(note(detailMeta), openTurn);
          card.append(foot);
        }
        ratesSec.append(card);
      }

      const weightedSource = v.scope ? data.scopeTotals : data.totals;
      const weightedPartial = weightedSource.partial ?? 0;
      const weightedRecovered = weightedSource.recovered ?? 0;
      const weightedNonComplete = weightedPartial + weightedRecovered;
      const weightedCounted = weightedSource.full + weightedNonComplete;
      ratesSec.append(note(v.scope
        ? weightedNonComplete
          ? l(`所选范围加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} 条回执含缓存字段`,
            `Selection weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} receipts with cache counts`)
          : l(`所选范围加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} 条完整回执含缓存字段`,
            `Selection weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} complete receipts with cache counts`)
        : weightedNonComplete
          ? l(`会话加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} 条回执含缓存字段`,
            `Session weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} receipts with cache counts`)
          : l(`会话加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} 条完整回执含缓存字段`,
            `Session weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} complete receipts with cache counts`)));

      const eventsSec = section(dialog);
      const eventsHead = el("div", "ir-heading-line");
      eventsHead.append(el("h3", "", l("已记录的压缩", "Recorded compactions")), note(l(`${data.eventCount} 次`, `${data.eventCount}`)));
      eventsSec.append(eventsHead);
      const list = el("ul", "ir-event-list");
      if (!data.events.length) eventsSec.append(note(l("已读取的历史中没有压缩记录。", "No compactions in the history read.")));
      const timedOnly = data.events.filter(e => e.before == null && e.after == null).length;
      if (timedOnly) eventsSec.append(note(l(`其中 ${timedOnly} 次，T3 未提供压缩前后的 token 数。`, `T3 did not report before or after token counts for ${timedOnly} compactions.`)));

      const selectedEvents = new Set(v.selectedGroup?.entries.map(item => item.index));
      for (let i = data.events.length - 1; i >= 0; i--) {
        const event = data.events[i];
        const key = `event:${i}`;
        const item = el("li"), quantities = [];
        item.dataset.eventKey = key;
        if (selectedEvents.has(i)) item.dataset.selected = "true";
        if (event.before != null) quantities.push(l(`压缩前 ${num(event.before)}`, `Before ${num(event.before)}`));
        if (event.after != null) quantities.push(l(`压缩后 ${num(event.after)}`, `After ${num(event.after)}`));
        const itemHead = el("div", "ir-event-head");
        itemHead.append(el("span", "", event.at == null ? l("时间未提供", "Time unavailable") : when(event.at)));
        if (quantities.length) itemHead.append(el("span", "ir-note", `${quantities.join(" → ")} tokens`));
        item.append(itemHead);

        if (event.before != null && event.after != null) {
          const barMax = Math.max(current?.max || 0, event.before, event.after, 1);
          for (const [barLabel, val, color] of [
            [l("压缩前", "Before"), event.before, "var(--ir-reason)"],
            [l("压缩后", "After"), event.after, "var(--ir-good)"]
          ]) {
            const compareRow = el("div", "ir-bar-compare");
            const sliver = el("span", "ir-sliver");
            sliver.setAttribute("aria-hidden", "true");
            const barFill = el("i");
            barFill.style.width = `${Math.min(100, 100 * val / barMax)}%`;
            barFill.style.background = color;
            sliver.append(barFill);
            const valEl = el("strong", "", short(val));
            valEl.title = `${num(val)} tokens`;
            compareRow.append(el("span", "ir-note", barLabel), sliver, valEl);
            item.append(compareRow);
          }
          if (event.before > event.after) {
            item.append(note(l(`本次占用减少 ${short(event.before - event.after)} tokens`, `Reduced by ${short(event.before - event.after)} tokens`)));
          }
        }

        const adj = adjacentCacheTurns(event, i);
        if (adj) {
          const priorHit = hitOf(adj.prior), afterHit = hitOf(adj.firstAfter);
          if (priorHit != null && afterHit != null) {
            item.append(note(l(`相邻模型回合缓存命中 ${rate(priorHit)} → ${rate(afterHit)}`,
              `Adjacent model turn cache hit ${rate(priorHit)} → ${rate(afterHit)}`)));
            const obsList = [
              [l("压缩前一请求", "Before"), adj.prior, priorHit],
              [l("压缩后首个请求", "First after"), adj.firstAfter, afterHit]
            ];
            const latestHit = hitOf(adj.latestAfter);
            if (adj.latestAfter && latestHit != null) {
              obsList.push([l("后续最近请求", "Latest after"), adj.latestAfter, latestHit]);
            }
            const obsWrap = el("div", "ir-observations");
            for (const [obsTitle, targetRow, obsRate] of obsList) {
              const obsBtn = button(`${obsTitle} · ${turnLabel(targetRow)} · ${rate(obsRate)}`, () => selectRowInCache(targetRow));
              obsBtn.replaceChildren(
                el("small", "", obsTitle),
                el("strong", "", rate(obsRate)),
                el("span", "", `#${num(targetRow.turn)}`)
              );
              obsWrap.append(obsBtn);
            }
            item.append(obsWrap);
          }
        }
        list.append(item);
      }
      if (list.childElementCount) eventsSec.append(list);
      if (current?.max > 0 && current.used != null && current.used / current.max >= 0.65) {
        eventsSec.append(el("p", "ir-callout", l("当前上下文已达到 65% 压缩参考线。", "Context usage has reached the 65% compaction guide.")));
      }
      if (v.compact) eventsSec.append(button(l("填入 /compact", "Insert /compact"), () => { if (v.valid()) { finish(false); v.compact(); } }));
    }

    let target = back;
    if (focus === "output") target = outputButton;
    else if (focus === "picker") target = select;
    else if (focus === "tab") target = bar.children[v.tab];
    else if (focus && typeof focus === "object") {
      if (focus.kind === "point") {
        target = dialog.querySelector(`.ir-trend button[data-point-id="${cssEscape(focus.id)}"]`) ?? back;
      } else if (focus.kind === "ranked") {
        target = dialog.querySelector(`.ir-ranked button[data-ranked-turn="${cssEscape(focus.id)}"]`) ?? back;
      } else if (focus.kind === "cache-step") {
        const same = dialog.querySelector(`[data-cache-step="${focus.dir}"]`);
        target = same && !same.disabled ? same : (dialog.querySelector('[data-cache-step]:not(:disabled)') ?? back);
      }
    }
    place();
    target?.focus({ preventScroll: true });
  }
  return {
    open(options) {
      if (!options.valid()) return;
      finish(false);
      const v = {
        ...options,
        history: Boolean(options.history),
        tab: options.fromStats ? 1 : 0,
        index: 0,
        selectedGroup: null,
        listeners: new AbortController()
      };
      view = v;
      const { signal } = v.listeners;
      if (v.settingsCard) {
        const card = v.settingsCard, frame = card.closest("dialog");
        const scroller = frame ? card.querySelector('[role="tabpanel"]:not([hidden])') :
          card.getRootNode().host.closest("[data-settings-page-scroll]") ?? document.scrollingElement;
        const scrollTop = scroller.scrollTop, scrollLeft = scroller.scrollLeft;
        // Keep the actual settings viewport while loading the drill-down and
        // keep its list mounted so filters, the reader and row focus survive.
        if (frame) frame.style.height = `${frame.getBoundingClientRect().height}px`;
        dialog.removeAttribute("popover");
        dialog.setAttribute("role", "region");
        card.hidden = true;
        card.after(host);
        if (frame) host.scrollTop = 0;
        else host.scrollIntoView({ block:"start", behavior:"instant" });
        v.restoreSettings = () => {
          card.hidden = false;
          if (frame) frame.style.removeProperty("height");
          if (scroller.isConnected) scroller.scrollTo({ left:scrollLeft, top:scrollTop, behavior:"instant" });
        };
        frame?.addEventListener("close", () => finish(false), { signal });
      } else {
        dialog.popover = "manual";
        dialog.setAttribute("role", "dialog");
        document.body.append(host);
        document.addEventListener("pointerdown", event => {
          if (!event.composedPath().includes(host)) finish(false);
        }, { capture:true, signal });
        document.defaultView.addEventListener("resize", place, { signal });
        document.addEventListener("scroll", place, { capture:true, signal });
        dialog.showPopover();
        resize.observe(dialog);
        const anchor = v.anchor();
        if (anchor) resize.observe(anchor);
      }
      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); finish(); }
      }, { capture: true, signal });
      void load(v);
      place();
    },
    sync() {
      if (view && (!view.valid() || document.hidden)) finish(false);
      else if (view && view.lang !== actions.lang()) render();
    },
    dispose() { finish(false); }
  };
}

return { usageWords, usageUI, usageInspector };
})();
modules["src/runtime/usage-index.js"] = (() => {
// One record per T3 session and reading mode. The current shell supplies titles and
// project membership. Only date/model buckets and their coverage are retained here.
const table = "sessions";
const modeKey = "irisrail.usage-history-mode.v1";

function usageIndex(page) {
  let opening, mode = "recent";
  const scopes = new Map();
  try { if (page.localStorage.getItem(modeKey) === "full") mode = "full"; } catch {}

  function database() {
    opening ??= new Promise((resolve, reject) => {
      const request = page.indexedDB.open("irisrail.usage-statistics.v1", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(table, { keyPath:["scope", "id"] });
        store.createIndex("scope", "scope");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(() => null);
    return opening;
  }

  function forScope(environment, timeZone, mode) {
    const key = JSON.stringify([environment, timeZone, mode]);
    if (scopes.has(key)) return scopes.get(key);
    const entries = new Map();
    const index = { entries, loaded:false, persistent:true };
    scopes.set(key, index);
    index.ready = database().then(db => {
      if (!db) throw new Error("IndexedDB unavailable");
      return new Promise((resolve, reject) => {
        const request = db.transaction(table).objectStore(table).index("scope").getAll(key);
        request.onsuccess = () => {
          for (const entry of request.result) entries.set(entry.id, entry);
          resolve();
        };
        request.onerror = () => reject(request.error);
      });
    }).catch(() => { index.persistent = false; }).finally(() => { index.loaded = true; });

    // Compare and replace atomically when two windows have read the same session.
    function write(id, change) {
      void database().then(db => {
        if (!db) return;
        const tx = db.transaction(table, "readwrite");
        const store = tx.objectStore(table);
        const request = store.get([key, id]);
        request.onsuccess = () => change(store, request.result);
        tx.onabort = () => { index.persistent = false; };
      }).catch(() => { index.persistent = false; });
    }
    index.save = (id, revision, started, { buckets, missingRuns, cropped, truncated, limitReason, snapshotSequence }) => {
      const entry = { scope:key, id, revision, started, snapshotSequence,
        data:{ buckets, missingRuns, cropped, ...(truncated && { truncated, limitReason }) } };
      // Responses from simultaneous windows can arrive in a different order to their snapshots.
      const newer = prior => prior && (prior.snapshotSequence != null && snapshotSequence != null && prior.snapshotSequence !== snapshotSequence
        ? prior.snapshotSequence > snapshotSequence : prior.started > started);
      if (newer(entries.get(id))) return;
      entries.set(id, entry);
      write(id, (store, prior) => {
        if (!newer(prior)) store.put(entry);
        else if (entries.get(id) === entry) entries.set(id, prior);
      });
    };
    index.prune = ids => {
      for (const [id, entry] of entries) {
        if (ids.has(id)) continue;
        entries.delete(id);
        write(id, (store, prior) => {
          if (prior && prior.started <= entry.started) store.delete([key, id]);
        });
      }
    };
    return index;
  }
  return { forScope, mode:() => mode, setMode(value) {
    mode = value === "full" ? "full" : "recent";
    try { page.localStorage.setItem(modeKey, mode); } catch {}
  } };
}

return { usageIndex };
})();
modules["src/adapters/plugin-releases.mjs"] = (() => {
const releasePage = "https://github.com/dechaosong/IrisRail/releases";
const releaseApi = "https://api.github.com/repos/dechaosong/IrisRail/releases/latest";
const dayMs = 24 * 60 * 60 * 1000;
const stableTag = /^v?((?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8}))$/;

function releaseVersion(tag) {
  return typeof tag === "string" ? stableTag.exec(tag)?.[1] : undefined;
}

function newerVersion(candidate, installed) {
  if (!releaseVersion(candidate) || !releaseVersion(installed)) return false;
  const left = releaseVersion(candidate).split(".").map(Number), right = releaseVersion(installed).split(".").map(Number);
  const index = left.findIndex((part, i) => part !== right[i]);
  return index !== -1 && left[index] > right[index];
}

async function findPluginRelease({ fetcher = fetch, publicRedirect = false } = {}) {
  const options = { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000) };
  const response = await fetcher(releaseApi, { ...options, headers: { accept: "application/vnd.github+json" } });
  if (response.ok) {
    const data = await response.json(), version = releaseVersion(data.tag_name);
    if (!version || data.draft !== false || data.prerelease !== false) throw new Error("invalid_release");
    return { release: { tag: data.tag_name, version, notes: String(data.body ?? "").slice(0, 12000) }, source: releaseApi };
  }
  const limited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
  if (response.status !== 404 && !limited) throw new Error(`HTTP ${response.status}`);
  if (!publicRedirect) {
    if (limited) throw new Error("rate_limit");
    // The latest endpoint also returns 404 for a missing repository. The list
    // distinguishes a public repository with no stable release from that case.
    const list = await fetcher(releaseApi.replace("/latest", "?per_page=1"), options);
    if (!list.ok) throw new Error(`HTTP ${list.status}`);
    if (!Array.isArray(await list.json())) throw new Error("invalid_release");
    return { release: null, source: releaseApi };
  }
  const source = releasePage + "/latest";
  const web = await fetcher(source, { ...options, method: "HEAD", redirect: "manual" });
  const location = web.headers.get("location");
  if (![301, 302, 303, 307, 308].includes(web.status) || !location) throw new Error(`HTTP ${web.status}`);
  const target = new URL(location, source).href;
  if (target === releasePage) return { release: null, source };
  const tag = target.startsWith(releasePage + "/tag/") && target.slice((releasePage + "/tag/").length);
  const version = releaseVersion(tag);
  if (!version) throw new Error("invalid_release");
  return { release: { tag, version, notes: "" }, source };
}

function createReleaseTracker({ saved, save, lookup = findPluginRelease, now = Date.now, changed = () => {} }) {
  let state = { daily: true, skipped: null, checkedAt: null, release: null, error: null, ...saved };
  let checking, writes = Promise.resolve();
  const status = () => ({ ...state, checking: !!checking });
  function patch(fields) {
    const work = writes.then(async () => {
      const next = { ...state, ...fields };
      await save(next); state = next; changed();
    });
    writes = work.catch(() => {});
    return work;
  }
  async function check(due = false) {
    if (due && (!state.daily || (state.checkedAt !== null && now() - state.checkedAt < dayMs))) return status();
    if (!checking) {
      checking = Promise.resolve().then(async () => {
        let fields;
        try {
          const found = await lookup();
          const release = found.release && !found.release.notes && state.release?.tag === found.release.tag && state.release.notes
            ? { ...found.release, notes: state.release.notes } : found.release;
          fields = { ...found, release, error: null };
        }
        catch (error) { fields = { error: /^(?:rate_limit|invalid_release|HTTP \d{3})$/.test(error.message) ? error.message : "network" }; }
        await patch({ ...fields, checkedAt: now() });
      }).finally(() => { checking = null; changed(); });
      changed();
    }
    await checking; return status();
  }
  async function act(body) {
    if (body.action === "check" || body.action === "due") return check(body.action === "due");
    if (body.action === "daily" && typeof body.enabled === "boolean") await patch({ daily: body.enabled });
    else if (body.action === "skip" && state.release && body.version === state.release.version && typeof body.skipped === "boolean") {
      await patch({ skipped: body.skipped ? body.version : null });
    } else throw new Error("invalid_update_action");
    return status();
  }
  return { status, act };
}

return { releasePage, releaseApi, dayMs, releaseVersion, newerVersion, findPluginRelease, createReleaseTracker };
})();
modules["src/version.mjs"] = (() => {
const version = "2.0.13";
return { version };
})();
modules["src/runtime/update-settings.js"] = (() => {
const { element, icon } = modules["src/runtime/controls.js"];
const { locale } = modules["src/runtime/i18n.js"];
const { newerVersion, releasePage } = modules["src/adapters/plugin-releases.mjs"];
const { version } = modules["src/version.mjs"];

function updateSettings(document, panel, prefix, client, language) {
  const el = (tag, cls) => element(document, tag, cls);
  const button = (cls, click) => {
    const node = el("button", cls); node.type = "button"; node.addEventListener("click", click); return node;
  };
  const section = el("section", "ir-updates"); section.translate = false;
  const heading = el("h3", "ir-section-title");
  heading.id = `${prefix}-updates`; heading.tabIndex = -1; section.setAttribute("aria-labelledby", heading.id);
  const checkRow = el("div", "ir-update-check");
  const lastCheck = el("small", "ir-setting-hint"), check = button("ir-update-link", () => run({ action: "check" }));
  const checkText = el("span"); check.append(icon(document, "refresh"), checkText); checkRow.append(lastCheck, check);
  const box = el("div", "ir-setting-section"), brief = el("div", "ir-update-brief"), top = el("div", "ir-update-top");
  const glyph = el("span", "ir-update-glyph"), copy = el("div"), title = el("span", "ir-setting-label ir-update-title"), installed = el("p", "ir-setting-hint");
  title.setAttribute("role", "status"); copy.append(title, installed); glyph.append(icon(document, "export"));
  const apply = button("ir-update-apply", () => {
    const target = client.status()?.release?.version;
    if (client.channel === "desktop") void run({ action: "apply", version: target });
    else { guide.hidden = !guide.hidden; sync(); }
  });
  top.append(glyph, copy, apply);
  const summary = el("p", "ir-update-summary"), links = el("div", "ir-update-links");
  const details = button("ir-update-link", () => { notes.hidden = !notes.hidden; sync(); });
  const skip = button("ir-update-link", () => {
    const state = client.status(); void run({ action: "skip", version: state.release.version, skipped: state.skipped !== state.release.version });
  });
  links.append(details, skip);
  const notes = el("div", "ir-update-notes"), noteText = el("p"), releaseLink = el("a", "ir-update-link");
  releaseLink.target = "_blank"; releaseLink.rel = "noopener noreferrer"; notes.append(noteText, releaseLink); notes.hidden = true;
  const guide = el("ol", "ir-update-guide"); guide.hidden = true;
  const steps = Array.from({ length: 3 }, () => guide.appendChild(el("li")));
  notes.id = `${prefix}-release-notes`; guide.id = `${prefix}-update-guide`; details.setAttribute("aria-controls", notes.id);
  brief.append(top, summary, links, notes, guide, checkRow);
  const row = el("div", "ir-setting-row"), dailyCopy = el("div", "ir-setting-copy"), dailyLabel = el("span", "ir-setting-label"), hint = el("span", "ir-setting-hint");
  const daily = button("ir-switch", () => run({ action: "daily", enabled: !client.status()?.daily }));
  daily.setAttribute("role", "switch"); dailyLabel.id = `${prefix}-update-daily`; daily.setAttribute("aria-labelledby", dailyLabel.id);
  daily.append(el("span")); dailyCopy.append(dailyLabel, hint); row.append(dailyCopy, daily); box.append(brief, row); section.append(heading, box); panel.prepend(section);
  let pending, failed = false, lastRelease, signature;
  async function run(body) {
    if (pending) return;
    if (body.action === "apply") section.dataset.applying = body.version;
    pending = body.action; failed = false; sync();
    try { await client.act(body); } catch { failed = true; delete section.dataset.applying; }
    finally { pending = null; sync(); }
  }
  function sync() {
    const state = client.status(), release = state?.release, lang = locale(document, language());
    if (lastRelease !== release?.tag) { notes.hidden = guide.hidden = true; lastRelease = release?.tag; }
    const key = JSON.stringify([state, lang, pending, failed, notes.hidden, guide.hidden]);
    if (key === signature) return;
    signature = key;
    const text = (zh, en) => lang === "en" ? en : zh;
    const target = release?.version, offer = newerVersion(target, version), desktop = client.channel === "desktop";
    const skipped = offer && state.skipped === target, checking = state?.checking || pending === "check";
    const install = state?.install?.phase && state.install.version === target ? state.install.phase : null;
    if (["done", "failed"].includes(install) && !pending) delete section.dataset.applying;
    const busy = ["downloading", "loading", "verifying"].includes(install) || pending === "apply";
    const error = failed || state?.error;
    heading.textContent = text("IrisRail 更新", "IrisRail updates");
    checkText.textContent = checking ? text("正在检查…", "Checking…") : text("检查更新", "Check for updates");
    lastCheck.textContent = state?.checkedAt ? text("上次检查 ", "Last checked ") + new Date(state.checkedAt).toLocaleString(lang, {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"}) : "";
    const unavailable = desktop && !state;
    check.disabled = daily.disabled = busy || !!pending || !!checking || unavailable;
    let description = "", label;
    if (unavailable) label = text("等待本机更新服务", "Waiting for the desktop updater");
    else if (checking) label = text("正在检查正式版", "Checking stable releases");
    else if (error) {
      label = failed ? text("操作未完成", "Action failed") : text("检查更新失败", "Update check failed");
      description = error === "rate_limit" ? text("GitHub 请求已达限额，请稍后再检查。", "GitHub’s rate limit was reached. Check again later.") :
        text("请检查连接后重试。", "Check your connection and try again.") + (/^HTTP \d+$/.test(error) ? ` (${error})` : "");
    } else if (install === "done" && target === version) label = text("当前窗口已更新", "Window updated");
    else if (install === "failed") {
      label = text("更新未完成", "Update failed");
      description = state.install.error === "download" ? text("下载或校验失败，可重新尝试。", "The download or verification failed. You can retry.") :
        state.install.error === "recovery" ? text("请重新启动 IrisRail 本机服务。", "Restart the IrisRail desktop service.") :
        text("新版未能在发起更新的窗口完成加载，已恢复上一版本。", "The requesting window could not load the update. The previous version was restored.");
    } else if (busy) label = install === "verifying" ? text("正在确认窗口版本", "Checking the window version") : install === "loading" ? text("正在加载新版", "Loading the update") : text("正在下载并校验", "Downloading and verifying");
    else if (offer) label = skipped ? text(`已跳过 v${target}`, `Skipped v${target}`) : text(`可更新至 v${target}`, `v${target} is available`);
    else if (!state?.checkedAt) label = text("尚未检查更新", "No check yet");
    else if (!release) label = text("尚无正式发布版本", "No stable release published");
    else label = newerVersion(version, target) ? text("当前窗口版本高于正式版", "This window is ahead of the stable release") : text("已是最新版本", "Up to date");
    title.textContent = label;
    installed.textContent = text(`当前窗口 v${version}`, `This window v${version}`) + (offer && !error ? " · " + (desktop ? text("无需重启 T3", "No T3 restart needed") : client.channel === "edge" ? text("本地加载的扩展", "Unpacked extension") : text("用户脚本", "Userscript")) : "");
    box.dataset.offer = String(offer && !skipped && !error);
    const lines = release?.notes?.split("\n").map(line => line.trim()).filter(Boolean) ?? [];
    summary.textContent = description || (offer && !busy && !checking ? (lines.find(line => !line.startsWith("#")) ?? "").replace(/^[-*]\s+/, "") : "");
    summary.hidden = !summary.textContent;
    apply.hidden = !offer || checking || !!error; apply.disabled = busy || !!pending;
    apply.textContent = desktop ? busy ? text("更新中…", "Updating…") : install === "failed" ? text("重试更新", "Retry update") : text("立即更新", "Update now") :
      guide.hidden ? text("查看更新步骤", "View update steps") : text("收起步骤", "Hide steps");
    if (!desktop) { apply.setAttribute("aria-controls", guide.id); apply.setAttribute("aria-expanded", String(!guide.hidden)); }
    links.hidden = !offer || !!error || checking || busy;
    if (links.hidden) { notes.hidden = true; guide.hidden = true; }
    skip.textContent = skipped ? text("恢复此版提醒", "Restore reminder") : text("跳过此版", "Skip this version");
    details.textContent = text("更新说明", "Release notes"); details.setAttribute("aria-expanded", String(!notes.hidden));
    noteText.textContent = release?.notes ?? ""; noteText.hidden = !noteText.textContent;
    if (release) releaseLink.href = `${releasePage}/tag/${encodeURIComponent(release.tag)}`;
    releaseLink.textContent = text("在 GitHub 查看正式版", "View release on GitHub");
    const edge = client.channel === "edge";
    steps[0].textContent = edge ? text("将已加载的 dist/edge-mv3 目录更新到此正式版。", "Update the loaded dist/edge-mv3 folder to this release.") : text("从此正式版获取 dist/irisrail.user.js。", "Get dist/irisrail.user.js from this release.");
    steps[1].textContent = edge ? text("在 edge://extensions 找到 IrisRail 并点击「重新加载」。", "Find IrisRail in edge://extensions and select Reload.") : text("在用户脚本管理器中安装新版脚本。", "Install the new script in your userscript manager.");
    steps[2].textContent = text("刷新 T3 页面，在设置中核对当前窗口版本。", "Refresh the T3 page and check the window version in settings.");
    dailyLabel.textContent = text("每天检查插件更新", "Check for plugin updates daily");
    daily.setAttribute("aria-checked", String(state?.daily ?? true));
    hint.textContent = state?.daily === false ? text("后台检查已关闭，仍可手动检查更新。", "Background checks are off. You can still check manually.") :
      text("向 GitHub 检查 IrisRail 正式版，有新版时在用量明细提示。", "Check GitHub for stable IrisRail releases and show updates in Usage details.");
  }
  return { sync, focus(target) { if (target) section.dataset.applying = target; heading.focus({ preventScroll: true }); heading.scrollIntoView({ block: "nearest" }); } };
}

return { updateSettings };
})();
modules["src/runtime/activation.js"] = (() => {
const { control, element, icon, iconButton, shadowHost } = modules["src/runtime/controls.js"];
const { locale, localizeShadow, stopTranslations, translateSurface } = modules["src/runtime/i18n.js"];

function appearanceColumn(page) {
  const path = page.location.hash.startsWith("#/") ? page.location.hash.slice(1).split(/[?#]/)[0] : page.location.pathname;
  return /^\/settings\/appearance\/?$/.test(path) && page.document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement;
}

function activationControl(document, enabled, change) {
  const box = element(document, "div", "ir-setting-section ir-activation");
  const row = element(document, "div", "ir-setting-row"), copy = element(document, "div", "ir-setting-copy");
  const label = enabled ? "停用 IrisRail" : "启用 IrisRail";
  copy.append(element(document, "span", "ir-setting-label", enabled ? "桌面插件" : "IrisRail 已停用"),
    element(document, "span", "ir-setting-hint", enabled ? "停用后可在 T3 设置 → 外观中重新启用。" : "启用后恢复侧栏、用量和原有设置。"));
  const feedback = element(document, "output", "ir-feedback");
  feedback.setAttribute("aria-live", "polite");
  const button = control(document, label, label, async event => {
    if (!event.isTrusted) return;
    button.disabled = true;
    try { await change(!enabled); }
    catch { feedback.textContent = "无法更改插件状态，请重试。"; }
    finally { button.disabled = false; }
  });
  const recovery = element(document, "details", "ir-recovery");
  recovery.append(element(document, "summary", "", "普通启动后如何启用？"),
    element(document, "p", "ir-setting-hint", "在聚焦搜索中打开 IrisRail。如果 T3 提示重新打开，请先保存工作，也可以选「稍后」。"));
  row.append(copy, button); box.append(row, recovery, feedback);
  return box;
}

function activationAppearance(page, language) {
  const setting = page.localStorage.getItem("t3code:theme-appearance-mode");
  const appearance = ["dark", "light"].includes(setting) ? setting : "system";
  return { language: locale(page.document, language), appearance };
}

function changeActivation(page, desktop, enabled, language) {
  return desktop.request("activation", { enabled, ...activationAppearance(page, language) });
}

function mountPausedSettings(page, root, desktop, language, showModal) {
  const document = page.document;
  localizeShadow(document, language);
  const view = shadowHost(document, "settings"), overlay = shadowHost(document, "modal");
  const dialog = element(document, "dialog", "ir-modal");
  dialog.setAttribute("aria-label", "本机连接");
  const card = element(document, "section", "ir-settings");
  const head = element(document, "header", "ir-settings-head");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"));
  const body = element(document, "div", "ir-settings-body ir-settings-page");
  body.append(element(document, "h3", "ir-section-title", "本机连接"),
    activationControl(document, false, enabled => changeActivation(page, desktop, enabled, language)));
  card.append(head, body);
  const close = iconButton(document, "close", "关闭设置", () => dialog.close());
  dialog.append(close); overlay.shadow.append(dialog); root.append(overlay.host);
  function mount() {
    if (dialog.open) return;
    const column = appearanceColumn(page);
    if (column) {
      if (card.parentNode !== view.shadow) view.shadow.append(card);
      if (view.host.parentNode !== column) { column.append(view.host); translateSurface(document, view.shadow); }
    } else view.host.remove();
  }
  dialog.addEventListener("close", mount);
  const observer = new page.MutationObserver(mount);
  observer.observe(document.body, { childList: true, subtree: true });
  const localeObserver = new page.MutationObserver(() => localizeShadow(document, language));
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  const listeners = new AbortController(), options = { signal: listeners.signal };
  page.navigation?.addEventListener("currententrychange", mount, options);
  page.addEventListener("hashchange", mount, options);
  function dispose() {
    listeners.abort(); observer.disconnect(); localeObserver.disconnect();
    dialog.removeEventListener("close", mount);
    if (dialog.open) dialog.close();
    stopTranslations(document); view.host.remove(); root.remove();
  }
  root.addEventListener("irisrail:mode-change", dispose, options);
  const stop = () => { dispose(); desktop.close(); };
  root.addEventListener("irisrail:dispose", stop, options);
  page.addEventListener("pagehide", event => { if (!event.persisted) stop(); }, options);
  if (showModal) { dialog.append(card); dialog.showModal(); translateSurface(document, overlay.shadow); }
  else mount();
}

return { appearanceColumn, activationControl, activationAppearance, changeActivation, mountPausedSettings };
})();
modules["src/runtime/usage-analysis-stats.js"] = (() => {
const { element, icon } = modules["src/runtime/controls.js"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { compact } = modules["src/adapters/usage.mjs"];
const { combineReceiptTotals } = modules["src/adapters/usage-analysis.mjs"];
const { usageUI } = modules["src/runtime/usage-analysis.js"];

const barMaxHeight = 80;
const progressPaintMs = 240;
const fastYieldBatch = 8;

const statsStyle = `
.ir-stats {
  --st-cache: #41b7de; --st-plain: #6188ef; --st-unknown: #797c83; --st-accent: var(--ring, var(--primary, #3b82f6));
  container: ir-stats / inline-size; min-width: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; color: var(--foreground);
}
.ir-stats [hidden] { display: none; }
.ir-stats :is(h2, h3, p, dl, dt, dd) { margin: 0; }
.ir-stats :is(button, select) { font: inherit; color: inherit; max-width: 100%; min-width: 0; }
.ir-stats :is(button, select, summary):focus-visible { outline: 2px solid var(--st-accent); outline-offset: 2px; }
.ir-st-top { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; min-height: 24px; margin-bottom: 8px; }
.ir-st-top h2 { font-size: 14.5px; font-weight: 650; line-height: 1.3; letter-spacing: -.01em; }
.ir-st-meta { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-inline-start: auto; }
.ir-st-env { font-size: 11px; color: var(--ir-dim); white-space: nowrap; }
.ir-st-action { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 6px; background: var(--ir-soft); color: var(--foreground); font-size: 11.5px; line-height: 1.4; white-space: nowrap; }
.ir-st-action:hover { background: color-mix(in srgb, var(--foreground) 11%, transparent); }
.ir-st-action svg { width: 12px; height: 12px; color: var(--ir-dim); }
.ir-st-filters { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 8px; margin-bottom: 7px; }
.ir-st-pills { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 999px; background: var(--ir-soft); max-width: 100%; }
.ir-st-pills button { padding: 4px 9px; border-radius: 999px; font-size: 11.5px; line-height: 1.35; color: var(--ir-dim); white-space: nowrap; transition: background var(--ir-ease, 150ms ease), color var(--ir-ease, 150ms ease); }
.ir-st-pills button:not([aria-pressed="true"]):hover { color: var(--foreground); background: color-mix(in srgb, var(--foreground) 5%, transparent); }
.ir-st-pills button[aria-pressed="true"] { background: var(--popover); color: var(--foreground); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--foreground) 10%, transparent), 0 1px 3px var(--ir-shadow); }
.ir-st-selects { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; max-width: 100%; }
.ir-st-select { position: relative; display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
.ir-st-select::after { content: ""; position: absolute; inset-inline-end: 9px; width: 5px; height: 5px; border: solid var(--ir-dim); border-width: 0 1.5px 1.5px 0; transform: translateY(-2px) rotate(45deg); pointer-events: none; }
.ir-st-select select { appearance: none; min-height: 28px; max-width: 146px; padding: 3px 23px 3px 9px; border: 1px solid var(--ir-line); border-radius: 7px; background: var(--popover); color: var(--foreground); font-size: 11.5px; line-height: 1.35; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-st-select select option { background: var(--popover); color: var(--foreground); }
.ir-st-select select:hover { border-color: color-mix(in srgb, var(--foreground) 24%, var(--ir-line)); }
.ir-st-scope-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 5px 8px; margin-bottom: 8px; }
.ir-st-scope { font-size: 11.5px; color: var(--ir-dim); line-height: 1.4; min-width: 0; }
.ir-st-scope-tools { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-inline-start: auto; max-width: 100%; }
.ir-st-progress { width: 100%; height: 3px; margin: -2px 0 8px; border-radius: 999px; background: var(--ir-soft); overflow: hidden; }
.ir-st-progress i { display: block; height: 100%; border-radius: inherit; background: var(--st-accent); transition: width var(--ir-ease, 150ms ease); }
.ir-st-progress[data-paused="true"] i { background: var(--ir-dim); }
.ir-st-progress[data-indeterminate="true"] i { width: 28%; animation: ir-st-slide 1.2s ease-in-out infinite; }
@keyframes ir-st-slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(360%); } }
@media (prefers-reduced-motion: reduce) {
  .ir-st-progress i { transition: none; }
  .ir-st-progress[data-indeterminate="true"] i { animation: none; width: 20%; }
}
.ir-st-day-select select { min-height: 24px; max-width: 132px; padding: 2px 21px 2px 8px; font-size: 11px; color: var(--ir-dim); background: transparent; }
.ir-st-day-select[data-active="true"] select { color: var(--st-accent); border-color: color-mix(in srgb, var(--st-accent) 40%, var(--ir-line)); background: color-mix(in srgb, var(--st-accent) 10%, var(--popover)); font-weight: 550; }
.ir-st-day-select[data-active="true"]::after { border-color: var(--st-accent); }
.ir-st-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--st-accent) 13%, var(--popover)); color: var(--st-accent); border: 1px solid color-mix(in srgb, var(--st-accent) 32%, transparent); font-size: 11px; font-weight: 550; white-space: nowrap; }
.ir-st-chip:hover { background: color-mix(in srgb, var(--st-accent) 20%, var(--popover)); }
.ir-st-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-bottom: 8px; }
.ir-st-kpi { display: grid; grid-template-rows: subgrid; grid-row: span 2; row-gap: 2px; min-width: 0; padding: 8px 10px; border-radius: 8px; background: var(--ir-soft); }
.ir-st-kpi dt { font-size: 10.5px; color: var(--ir-dim); line-height: 1.3; overflow-wrap: anywhere; }
.ir-st-kpi dd { font-size: clamp(15px, 3.1cqi, 18px); font-weight: 620; line-height: 1.25; letter-spacing: -.02em; color: var(--foreground); overflow-wrap: anywhere; }
.ir-st-kpi dd[data-missing="true"] { color: var(--ir-dim); font-weight: 500; }
.ir-st-coverage { font-size: 11px; color: var(--ir-dim); margin-bottom: 10px; }
.ir-st-coverage summary { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; padding: 3px 4px; border-radius: 5px; cursor: pointer; list-style: none; line-height: 1.4; }
.ir-st-coverage summary::-webkit-details-marker { display: none; }
.ir-st-coverage summary::before { content: ""; width: 0; height: 0; flex: none; border-style: solid; border-width: 3.5px 0 3.5px 5px; border-color: transparent transparent transparent var(--ir-dim); transition: transform var(--ir-ease, 150ms ease); }
.ir-st-coverage[open] summary::before { transform: rotate(90deg); }
.ir-st-coverage summary:hover { background: var(--ir-soft); color: var(--foreground); }
.ir-st-cov-title { font-weight: 550; }
.ir-st-cov-body { display: grid; gap: 4px; margin-top: 6px; padding: 8px 10px; border-radius: 7px; background: var(--ir-soft); line-height: 1.48; }
.ir-st-section { padding-top: 10px; border-top: 1px solid var(--ir-line); }
.ir-st-chart-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 7px; }
.ir-stats .ir-st-chart-head h3 { font-size: 12.5px; font-weight: 630; line-height: 1.35; }
.ir-st-legend { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 10px; font-size: 11px; color: var(--ir-dim); }
.ir-st-legend-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.ir-st-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--dot, var(--ir-dim)); }
.ir-st-chart-box { border: 1px solid var(--ir-line); border-radius: 10px; padding: 8px 6px 6px; background: color-mix(in srgb, var(--background, var(--popover)) 55%, var(--popover)); overflow: hidden; }
.ir-st-daily { position: relative; display: flex; align-items: stretch; gap: clamp(2px, 1.4cqi, 10px); }
.ir-st-daily.ir-st-daily-dense { gap: 2px; }
.ir-st-avg { position: absolute; inset-inline: 4px; bottom: calc(23px + var(--avg)); border-top: 1px dashed color-mix(in srgb, var(--ir-dim) 56%, transparent); pointer-events: none; z-index: 1; }
.ir-st-day { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 4px 1px; border-radius: 6px; border: 0; background: transparent; position: relative; }
button.ir-st-day:hover { background: var(--ir-soft); }
button.ir-st-day[aria-pressed="true"] { background: color-mix(in srgb, var(--st-accent) 13%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--st-accent) 44%, var(--ir-line)); }
.ir-st-day-val { height: 14px; font-size: 10px; line-height: 14px; color: var(--ir-dim); white-space: nowrap; }
.ir-st-day-track { width: 100%; height: ${barMaxHeight + 1}px; display: flex; align-items: flex-end; justify-content: center; border-bottom: 1px solid var(--ir-line); }
.ir-st-bar { width: min(72%, 40px); display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden; border-radius: 3px 3px 0 0; }
.ir-st-bar i { display: block; width: 100%; flex: none; min-height: 0; }
.ir-st-bar-missing { width: min(56%, 24px); height: 3px; border-top: 2px dotted var(--st-unknown); }
.ir-st-day-lbl { height: 15px; font-size: 10.5px; line-height: 15px; color: var(--foreground); font-weight: 520; white-space: nowrap; }
.ir-st-day-empty .ir-st-day-lbl { color: var(--ir-dim); font-weight: 400; }
.ir-st-daily-dense .ir-st-day { padding-inline: 0; }
.ir-st-daily-dense .ir-st-bar { width: min(84%, 15px); border-radius: 2px 2px 0 0; }
.ir-st-daily-dense .ir-st-day-val { visibility: hidden; padding: 0 3px; border-radius: 3px; }
.ir-st-daily-dense button.ir-st-day[aria-pressed="true"] .ir-st-day-val { visibility: visible; position: relative; z-index: 2; background: var(--popover); color: var(--foreground); }
.ir-st-daily-dense button.ir-st-day:is(:hover, :focus-visible) .ir-st-day-val { visibility: visible; position: relative; z-index: 3; background: var(--popover); color: var(--foreground); }
.ir-st-daily-dense .ir-st-day-lbl { font-size: 9.5px; color: var(--ir-dim); font-weight: 450; }
.ir-st-daily-dense .ir-st-day-lbl[data-tick="false"] { visibility: hidden; }
.ir-st-daily-dense button.ir-st-day[aria-pressed="true"] .ir-st-day-lbl { visibility: visible; color: var(--foreground); font-weight: 600; }
.ir-st-daily .ir-st-day[data-edge="start"] :is(.ir-st-day-lbl, .ir-st-day-val) { align-self: flex-start; }
.ir-st-daily .ir-st-day[data-edge="end"] :is(.ir-st-day-lbl, .ir-st-day-val) { align-self: flex-end; }
.ir-st-single { display: grid; gap: 7px; padding: 10px 10px 8px; }
.ir-st-single-btn { display: grid; gap: 6px; width: 100%; padding: 5px 6px; border-radius: 7px; text-align: start; }
.ir-st-single-btn:hover { background: var(--ir-soft); }
.ir-st-single-btn[aria-pressed="true"] { background: color-mix(in srgb, var(--st-accent) 12%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--st-accent) 42%, var(--ir-line)); }
.ir-st-single-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.ir-st-single-top strong { font-size: 13px; font-weight: 600; }
.ir-st-meter { display: flex; width: 100%; height: 10px; border-radius: 99px; overflow: hidden; background: var(--ir-soft); }
.ir-st-meter i { display: block; height: 100%; flex: none; }
.ir-st-caption { font-size: 11px; color: var(--ir-dim); margin-top: 6px; line-height: 1.45; }
.ir-st-table-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; margin: 12px 0 6px; }
.ir-st-count { font-size: 11.5px; color: var(--ir-dim); }
.ir-st-table, .ir-st-rows { display: grid; }
.ir-st-row { display: grid; grid-template-columns: minmax(0, 1fr) 78px 76px 70px; align-items: center; gap: 8px; width: 100%; padding: 7px 4px; border-bottom: 1px solid var(--ir-line); text-align: start; }
.ir-st-head { padding-block: 3px 6px; color: var(--ir-dim); font-size: 10.5px; font-weight: 500; }
.ir-st-sort { display: inline-flex; align-items: center; justify-content: flex-end; gap: 2px; min-height: 24px; padding: 0 2px; border-radius: 4px; color: var(--ir-dim); font-size: 10.5px; font-weight: 500; justify-self: end; white-space: nowrap; }
.ir-st-sort:hover { color: var(--foreground); background: var(--ir-soft); }
.ir-st-sort[data-sort-active="true"] { color: var(--foreground); font-weight: 600; }
button.ir-st-row { border-radius: 5px; transition: background var(--ir-ease, 150ms ease); }
button.ir-st-row:hover { background: var(--ir-soft); }
button.ir-st-row:focus-visible { outline-offset: -2px; }
.ir-st-cell-main { display: grid; gap: 2px; min-width: 0; }
.ir-st-name { display: inline-flex; align-items: center; gap: 3px; min-width: 0; max-width: 100%; font-size: 12.5px; font-weight: 580; line-height: 1.35; color: var(--foreground); }
.ir-st-name-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-st-name svg { width: 11px; height: 11px; flex: none; color: var(--ir-dim); }
.ir-st-chevron { transform: rotate(-90deg); }
.ir-st-sub { display: block; font-size: 10.5px; color: var(--ir-dim); line-height: 1.35; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-st-cell-num { font-size: 12px; text-align: end; white-space: nowrap; color: var(--foreground); }
.ir-st-cell-num[data-dim="true"] { color: var(--ir-dim); }
.ir-st-amount { display: grid; justify-items: end; gap: 4px; }
.ir-st-amount-val { font-weight: 550; line-height: 1.2; }
.ir-st-mark { display: block; width: 44px; max-width: 100%; height: 3px; border-radius: 99px; background: var(--ir-soft); overflow: hidden; }
.ir-st-mark i { display: block; height: 100%; border-radius: inherit; background: var(--st-plain); }
.ir-st-empty { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; padding: 14px 10px; border-radius: 8px; background: var(--ir-soft); color: var(--ir-dim); font-size: 12px; text-align: center; }
.ir-st-link { color: var(--st-accent); font-weight: 550; padding: 2px 5px; border-radius: 4px; font-size: 11.5px; }
.ir-st-link:hover { background: color-mix(in srgb, var(--st-accent) 12%, transparent); }
@container ir-stats (max-width: 440px) {
  .ir-st-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ir-st-selects { width: 100%; }
  .ir-st-select { flex: 1 1 110px; }
  .ir-st-select select { width: 100%; max-width: 100%; }
  .ir-st-day-select { flex: 0 1 auto; }
  .ir-st-day-select select { width: auto; max-width: 128px; }
}
@container ir-stats (max-width: 390px) {
  .ir-st-col-compact { display: none; }
  .ir-st-row { grid-template-columns: minmax(0, 1fr) 58px 66px; gap: 6px; }
  .ir-st-pills button { padding: 4px 7px; font-size: 11px; }
  .ir-st-day-val, .ir-st-day-lbl { font-size: 9px; }
  .ir-st-daily { gap: 2px; }
  .ir-st-daily.ir-st-daily-dense { gap: 1px; }
  .ir-st-chart-box { padding-inline: 4px; }
}
`;

function dayKey(at) {
  if (at == null) return "";
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shortDay(key, showYear = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  const base = `${Number(m[2])}/${Number(m[3])}`;
  return showYear ? `${m[1].slice(2)}/${base}` : base;
}

function fmtTokens(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n >= 1e9) return `${Number((n / 1e9).toFixed(1))}B`;
  return compact(n);
}

function tzLabel() {
  const offset = -new Date().getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset), h = Math.floor(abs / 60), m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

function dailyParts(a) {
  const input = a.input ?? 0;
  const cached = a.cacheCalls ? (a.cached ?? 0) : 0;
  const cacheInput = a.cacheCalls ? (a.cacheInput ?? 0) : 0;
  const plain = Math.max(0, cacheInput - cached);
  const unknown = Math.max(0, input - cacheInput);
  return { input, cached, plain, unknown };
}

function denseTickSet(count) {
  const ticks = new Set([0, count - 1]);
  if (count <= 5) {
    for (let i = 0; i < count; i++) ticks.add(i);
    return ticks;
  }
  const step = Math.ceil((count - 1) / 4);
  for (let i = step; i < count - 1; i += step) {
    if (count - 1 - i >= Math.max(2, Math.floor(step / 2))) ticks.add(i);
  }
  return ticks;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setLabel(node, label) {
  if (node.title !== label) node.title = label;
  if (node.getAttribute("aria-label") !== label) node.setAttribute("aria-label", label);
}

function usageStats(document, panel, actions) {
  const win = document.defaultView ?? globalThis;
  const nowMs = () => win.performance?.now?.() ?? Date.now();
  const cssEscape = value => win.CSS?.escape ? win.CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&");

  const page = element(document, "div", "ir-analysis ir-stats");
  page.translate = false;
  panel.append(element(document, "style", "", statsStyle), page);

  // Failed reads are retryable. The previous successful contribution stays in the index.
  const attempts = new Map();
  let index, timeZone, historyMode, lastEnvironment;
  let scope = null, identity = null, controller = null, lang = null;
  let archivedShell = null, archivedStatus = "idle", archiveController = null, archiveToken = 0;
  let archiveFilter = "all", project = "", model = "", period = "7", day = "";
  let group = "session", sortKey = "input", sortDesc = true;
  let paused = false;
  let sessionToken = 0, runToken = 0, mountedConnected = false;
  let lastPaintAt = 0, dirtySincePaint = false;
  let progressTimer = null, pointerFlushTimer = null;
  let pointerDownInPage = false, selectOpen = null;
  let pendingBodyRender = false, pendingControlsRender = false, pendingSelectSync = false;
  let shell = null, listeners = null;

  function scopeStillCurrent() {
    const cur = actions.scope();
    return JSON.stringify([cur?.environmentId, cur?.generation]) === identity;
  }

  function isAlive() {
    return !!scope && (!mountedConnected || page.isConnected) && !panel.hidden && !document.hidden && scopeStillCurrent();
  }

  function clearProgressTimer() {
    if (progressTimer != null) {
      win.clearTimeout(progressTimer);
      progressTimer = null;
    }
  }

  function clearPointerFlushTimer() {
    if (pointerFlushTimer != null) {
      win.clearTimeout(pointerFlushTimer);
      pointerFlushTimer = null;
    }
  }

  function stop() {
    runToken++;
    clearProgressTimer();
    controller?.abort();
    controller = null;
  }

  function catalog(source = actions.scope()) {
    const rawActive = Array.isArray(source?.threads) ? source.threads : [];
    const rawArchived = Array.isArray(archivedShell?.threads) ? archivedShell.threads : [];
    const projectMap = new Map();
    for (const p of Array.isArray(archivedShell?.projects) ? archivedShell.projects : []) {
      if (p?.id) projectMap.set(p.id, p);
    }
    for (const p of Array.isArray(source?.projects) ? source.projects : []) {
      if (p?.id) projectMap.set(p.id, p);
    }
    const seen = new Set(), activeIds = new Set(), threads = [];
    for (const t of rawActive) {
      if (!t?.id || t.deletedAt || t.archivedAt || seen.has(t.id)) continue;
      seen.add(t.id);
      activeIds.add(t.id);
      threads.push({ ...t, _archived: false });
    }
    for (const t of rawArchived) {
      if (!t?.id || t.deletedAt || seen.has(t.id)) continue;
      seen.add(t.id);
      threads.push({ ...t, _archived: true });
    }
    threads.sort((a, b) => (timeMs(b.updatedAt) || 0) - (timeMs(a.updatedAt) || 0));
    const recoveryTag = source?.localRecovery ? "codex-v1" : "t3";
    const revisions = new Map(threads.map(t => {
      const stamp = JSON.stringify([t.updatedAt, t.latestRunId,
      t.latestRunRequestedAt, t.latestRunStartedAt, t.latestRunCompletedAt, t.activeRunId, t.activityRunStatus,
      t.status, t.itemCount, t.activeProviderThreadId]);
      // Encode receipt-recovery capability and version so browser/remote caches
      // stay isolated from desktop-recovered totals and refresh cleanly on upgrade.
      return [t.id, t.relationshipToParent === "subagent" ? `receipts-v4:${recoveryTag}:child:${stamp}` : `receipts-v4:${recoveryTag}:${stamp}`];
    }));
    return { ...source, projects:[...projectMap.values()], threads, activeIds, revisions };
  }

  function clear() {
    sessionToken++;
    archiveToken++;
    stop();
    archiveController?.abort();
    archiveController = null;
    archivedShell = null;
    archivedStatus = "idle";
    clearPointerFlushTimer();
    listeners?.abort();
    listeners = null;
    scope = identity = index = null;
    attempts.clear();
    paused = false;
    mountedConnected = false;
    lastPaintAt = 0;
    dirtySincePaint = false;
    pointerDownInPage = false;
    selectOpen = null;
    pendingBodyRender = pendingControlsRender = pendingSelectSync = false;
    shell = null;
    page.replaceChildren();
  }

  function archiveMatches(thread) {
    if (archiveFilter === "active") return !thread._archived;
    if (archiveFilter === "archived") return thread._archived;
    return true;
  }

  function candidates() {
    return scope ? scope.threads.filter(t => archiveMatches(t) && (!project || project === t.projectId)) : [];
  }

  function needsUpdate(thread) {
    const revision = scope.revisions.get(thread.id);
    const attempt = attempts.get(thread.id);
    if (attempt?.revision === revision) return false;
    // An open window may receive shell updates for each streaming output. Recheck an
    // ongoing run on the next visit or when it settles, without chasing each token.
    if (isRunning(thread) && attempt?.running && attempt.runId === (thread.activeRunId ?? thread.latestRunId)) return false;
    const saved = index.entries.get(thread.id);
    return !saved || saved.revision !== revision || isRunning(thread) ||
      !(thread.updatedAt || thread.latestRunCompletedAt || thread.latestRunStartedAt || thread.createdAt);
  }

  function unreadCandidates() {
    return candidates().filter(needsUpdate);
  }

  function scopedFailedCount() {
    let count = 0;
    for (const t of candidates()) {
      if (attempts.get(t.id)?.failed && !needsUpdate(t)) count++;
    }
    return count;
  }

  function hasSelectionIn(node) {
    if (!node) return false;
    const root = page.getRootNode();
    const sel = (typeof root?.getSelection === "function" ? root.getSelection() : null)
      ?? win.getSelection?.();
    if (!sel || sel.isCollapsed) return false;
    const { anchorNode, focusNode } = sel;
    return !!(anchorNode && node.contains(anchorNode)) || !!(focusNode && node.contains(focusNode));
  }

  function flushPending() {
    clearPointerFlushTimer();
    if (!scope || !shell || !isAlive()) return;
    if (!pendingBodyRender && !pendingControlsRender && !pendingSelectSync) return;
    render(null, { force: false });
  }

  function schedulePointerFlush() {
    clearPointerFlushTimer();
    const mySession = sessionToken;
    pointerFlushTimer = win.setTimeout(() => {
      pointerFlushTimer = null;
      if (mySession !== sessionToken) return;
      flushPending();
    }, 0);
  }

  function scheduleProgressPaint(mySession) {
    if (progressTimer != null) return;
    const elapsed = nowMs() - lastPaintAt;
    if (elapsed >= progressPaintMs) {
      dirtySincePaint = false;
      render(null, { force: false });
      return;
    }
    const delay = Math.max(16, Math.round(progressPaintMs - elapsed));
    progressTimer = win.setTimeout(() => {
      progressTimer = null;
      if (!scope || mySession !== sessionToken || !isAlive()) return;
      if (!dirtySincePaint) return;
      dirtySincePaint = false;
      render(null, { force: false });
    }, delay);
  }

  function yieldTurn(signal) {
    return new Promise(resolve => {
      if (signal.aborted) { resolve(); return; }
      const onAbort = () => {
        win.clearTimeout(timer);
        resolve();
      };
      const timer = win.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, 0);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function onArchiveChange(nextArchive, focusId) {
    archiveFilter = ["active", "archived"].includes(nextArchive) ? nextArchive : "all";
    stop();
    if (!index?.loaded) return;
    if (!paused && unreadCandidates().length > 0) void start(focusId);
    else render(focusId, { force: true });
  }

  function onProjectChange(nextProject, focusId, resetSubFilters = true) {
    project = nextProject;
    if (resetSubFilters) day = model = "";
    stop();
    if (!index?.loaded) return;
    if (!paused && unreadCandidates().length > 0) void start(focusId);
    else render(focusId, { force: true });
  }

  function acceptCatalog(next) {
    scope = catalog(next);
    const catalogComplete = !scope.partial && archivedStatus !== "loading" && archivedStatus !== "idle";
    if (project && catalogComplete && !scope.threads.some(t => t.projectId === project)) project = "";
    if (index?.loaded && !scope.partial && archivedStatus === "loaded") index.prune(scope.revisions);
  }

  async function loadArchived(environmentId) {
    archiveController?.abort();
    archiveController = null;
    if (typeof actions.readArchived !== "function" || !environmentId) {
      archivedShell = null;
      archivedStatus = "unavailable";
      return;
    }
    const work = new AbortController();
    archiveController = work;
    const mySession = sessionToken, myToken = ++archiveToken;
    archivedStatus = "loading";
    try {
      const result = await actions.readArchived(environmentId, work.signal);
      if (work.signal.aborted || mySession !== sessionToken || myToken !== archiveToken || !isAlive()) return;
      if (result && Array.isArray(result.threads)) {
        archivedShell = result;
        archivedStatus = "loaded";
      } else {
        archivedShell = null;
        archivedStatus = "unavailable";
      }
    } catch {
      if (work.signal.aborted || mySession !== sessionToken || myToken !== archiveToken || !isAlive()) return;
      archivedShell = null;
      archivedStatus = "failed";
    } finally {
      if (archiveController === work) archiveController = null;
    }
  }

  async function refreshArchived(environmentId) {
    const mySession = sessionToken;
    await loadArchived(environmentId);
    if (mySession !== sessionToken || !isAlive()) return;
    acceptCatalog(actions.scope());
    if (index?.loaded && !paused && !controller && unreadCandidates().length) void start();
    else if (!controller) render();
  }

  async function openIndex(next, focus = null) {
    stop();
    attempts.clear();
    paused = false;
    identity = JSON.stringify([next.environmentId, next.generation]);
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    historyMode = actions.index.mode();
    index = actions.index.forScope(next.environmentId, timeZone, historyMode);
    const mySession = sessionToken, loading = index;
    const waitIndex = !loading.loaded ? loading.ready : null;
    const waitArchive = loadArchived(next.environmentId);
    acceptCatalog(next);
    if (waitIndex || archivedStatus === "loading") {
      render(focus);
      await Promise.all([waitIndex, waitArchive]);
      if (mySession !== sessionToken || index !== loading || !isAlive()) return;
      acceptCatalog(actions.scope());
    }
    await start(focus);
  }

  async function start(focus = null) {
    stop();
    if (!isAlive()) return;
    const queue = unreadCandidates();
    if (!queue.length) {
      render(focus, { force: true });
      return;
    }
    paused = false;
    const work = new AbortController();
    const myRun = runToken, mySession = sessionToken;
    controller = work;
    dirtySincePaint = false;
    render(focus === "reload" ? "load" : focus, { force: true });

    let fastStreak = 0;
    // One T3 session at a time, including when a full history is requested.
    for (let i = 0; i < queue.length; i++) {
      const thread = queue[i];
      if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
        if (controller === work) stop();
        return;
      }
      if (!scope.revisions.has(thread.id)) continue;
      const revision = scope.revisions.get(thread.id);
      const reqStart = nowMs();
      const started = Date.now();
      const attempt = { revision, running:isRunning(thread), runId:thread.activeRunId ?? thread.latestRunId };
      try {
        const data = await actions.read(
          { environmentId: scope.environmentId, threadId: thread.id },
          work.signal,
          { statistics:true, timeZone, ...(historyMode === "full" && { history:true }) }
        );
        if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
          if (controller === work) stop();
          return;
        }
        const validData = Array.isArray(data?.buckets) &&
          (!data.threadId || data.threadId === thread.id) &&
          (!data.environmentId || !scope.environmentId || data.environmentId === scope.environmentId);
        if (!scope.revisions.has(thread.id)) continue;
        if (!validData) throw new Error("usage_unavailable");
        const previous = index.entries.get(thread.id);
        if (data.truncated && previous && !previous.data.cropped) {
          attempts.set(thread.id, { ...attempt, failed:true, limitReason:data.limitReason });
        } else {
          index.save(thread.id, revision, started, data);
          attempts.set(thread.id, attempt);
        }
      } catch {
        if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
          if (controller === work) stop();
          return;
        }
        attempts.set(thread.id, { ...attempt, failed:true });
      }
      if (i < queue.length - 1) {
        dirtySincePaint = true;
        scheduleProgressPaint(mySession);
        if (nowMs() - reqStart < 2) {
          fastStreak++;
          if (fastStreak >= fastYieldBatch) {
            fastStreak = 0;
            await yieldTurn(work.signal);
          }
        } else {
          fastStreak = 0;
        }
      }
    }
    if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
      if (controller === work) stop();
      return;
    }
    clearProgressTimer();
    controller = null;
    dirtySincePaint = false;
    if (unreadCandidates().length > 0) { void start(); return; }
    render(null, { force: false });
  }

  function makePersistentSelect(focusId, onChange, cls = "") {
    const wrap = element(document, "label", `ir-st-select${cls ? ` ${cls}` : ""}`);
    const select = element(document, "select");
    select.dataset.usageFocus = focusId;
    select.addEventListener("pointerdown", () => {
      if (pendingSelectSync) {
        selectOpen = null;
        flushPending();
      }
      selectOpen = select;
    });
    select.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        if (selectOpen === select) {
          selectOpen = null;
          flushPending();
        }
      } else if (event.key === "Enter" && selectOpen === select) {
        selectOpen = null;
        schedulePointerFlush();
      } else if ([" ", "Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
        if (selectOpen !== select && pendingSelectSync) {
          selectOpen = null;
          flushPending();
        }
        selectOpen = select;
      }
    });
    select.addEventListener("blur", () => {
      if (selectOpen === select) {
        selectOpen = null;
        flushPending();
      }
    });
    select.addEventListener("change", () => {
      if (selectOpen === select) selectOpen = null;
      onChange(select.value);
    });
    wrap.append(select);
    return { wrap, select };
  }

  function syncSelect(picker, label, options, value) {
    const { select } = picker;
    if (select.getAttribute("aria-label") !== label) select.setAttribute("aria-label", label);
    let same = select.options.length === options.length;
    if (same) {
      for (let i = 0; i < options.length; i++) {
        if (select.options[i].value !== options[i][0] || select.options[i].textContent !== options[i][1]) {
          same = false;
          break;
        }
      }
    }
    if (same && select.value === value) return;
    if (selectOpen === select) {
      pendingSelectSync = true;
      return;
    }
    if (!same) {
      const frag = document.createDocumentFragment();
      for (const [id, text] of options) {
        const opt = element(document, "option", "", text);
        opt.value = id;
        frag.append(opt);
      }
      select.replaceChildren(frag);
    }
    if (select.value !== value) select.value = value;
  }

  function ensureShell() {
    if (shell) return shell;
    listeners?.abort();
    listeners = new AbortController();
    const sig = listeners.signal;

    page.addEventListener("pointerdown", event => {
      if (event.target?.tagName === "SELECT") return;
      pointerDownInPage = true;
    }, { signal: sig });

    const releasePointer = () => {
      if (!pointerDownInPage) return;
      pointerDownInPage = false;
      schedulePointerFlush();
    };
    win.addEventListener("pointerup", releasePointer, { signal: sig });
    win.addEventListener("pointercancel", releasePointer, { signal: sig });
    win.addEventListener("pointermove", event => {
      if (pointerDownInPage && event.buttons === 0) releasePointer();
    }, { signal: sig });
    win.addEventListener("blur", () => {
      let needsFlush = false;
      if (pointerDownInPage) { pointerDownInPage = false; needsFlush = true; }
      if (selectOpen) { selectOpen = null; needsFlush = true; }
      if (needsFlush) flushPending();
    }, { signal: sig });
    document.addEventListener("selectionchange", () => {
      if (!pendingBodyRender && !pendingControlsRender) return;
      if (pointerDownInPage) return;
      if (shell && !hasSelectionIn(shell.dataBody) && !hasSelectionIn(shell.statusLine)) flushPending();
    }, { signal: sig });

    // --- 1. Persistent Header ---
    const top = element(document, "div", "ir-st-top");
    const heading = element(document, "h2");
    const meta = element(document, "div", "ir-st-meta");
    const env = element(document, "span", "ir-st-env");
    const reloadBtn = element(document, "button", "ir-st-action");
    reloadBtn.type = "button";
    reloadBtn.dataset.usageFocus = "reload";
    const reloadText = document.createTextNode("");
    reloadBtn.append(icon(document, "refresh"), reloadText);
    reloadBtn.addEventListener("click", () => { void openIndex(actions.scope(), "reload"); });
    const modePicker = makePersistentSelect("history-mode", value => {
      actions.index.setMode(value);
      void openIndex(actions.scope(), "history-mode");
    }, "ir-st-day-select");
    meta.append(env, modePicker.wrap, reloadBtn);
    top.append(heading, meta);

    // --- 2. Persistent Filter Bar ---
    const filterBar = element(document, "div", "ir-st-filters");
    const periodPills = element(document, "div", "ir-st-pills");
    periodPills.setAttribute("role", "group");
    const periodButtons = new Map();
    for (const val of ["1", "7", "30", "all"]) {
      const b = element(document, "button");
      b.type = "button";
      b.dataset.usageFocus = `period-${val}`;
      b.addEventListener("click", () => { period = val; day = ""; render(`period-${val}`, { force: true }); });
      periodPills.append(b);
      periodButtons.set(val, b);
    }
    const selects = element(document, "div", "ir-st-selects");
    const archivePicker = makePersistentSelect("archive", value => { onArchiveChange(value, "archive"); });
    const projectPicker = makePersistentSelect("project", value => { onProjectChange(value, "project", true); });
    const modelPicker = makePersistentSelect("model", value => { model = value; render("model", { force: true }); });
    selects.append(archivePicker.wrap, projectPicker.wrap, modelPicker.wrap);
    filterBar.append(periodPills, selects);

    // --- 3. Persistent Scope & Progress Strip ---
    const scopeBar = element(document, "div", "ir-st-scope-bar");
    const statusLine = element(document, "p", "ir-st-scope");
    statusLine.setAttribute("role", "status");
    const scopeTools = element(document, "div", "ir-st-scope-tools");
    const queueBtn = element(document, "button", "ir-st-action");
    queueBtn.type = "button";
    queueBtn.dataset.usageFocus = "load";
    queueBtn.hidden = true;
    queueBtn.addEventListener("click", () => {
      if (!scope) return;
      if (controller) {
        paused = true;
        stop();
        const hasAction = unreadCandidates().length > 0 || scopedFailedCount() > 0;
        render(hasAction ? "load" : "reload", { force: true });
      } else if (unreadCandidates().length > 0) {
        paused = false;
        void start("load");
      } else if (scopedFailedCount() > 0) {
        for (const thread of candidates()) {
          if (attempts.get(thread.id)?.failed) attempts.delete(thread.id);
        }
        paused = false;
        void start("load");
      }
    });
    const dayPicker = makePersistentSelect("day", value => { day = value; render("day", { force: true }); }, "ir-st-day-select");
    const clearDayBtn = element(document, "button", "ir-st-chip");
    clearDayBtn.type = "button";
    clearDayBtn.dataset.usageFocus = "clear-day";
    clearDayBtn.hidden = true;
    clearDayBtn.addEventListener("click", () => { day = ""; render("day", { force: true }); });
    scopeTools.append(queueBtn, dayPicker.wrap, clearDayBtn);
    scopeBar.append(statusLine, scopeTools);

    const progressTrack = element(document, "div", "ir-st-progress");
    progressTrack.setAttribute("role", "progressbar");
    progressTrack.hidden = true;
    const progressFill = element(document, "i");
    progressTrack.append(progressFill);

    // --- 4. Data Region (KPIs, Coverage, Chart, Table) ---
    const dataBody = element(document, "div");

    const kpis = element(document, "dl", "ir-st-kpis");
    const kpiCards = [];
    for (let i = 0; i < 4; i++) {
      const card = element(document, "div", "ir-st-kpi");
      const dt = element(document, "dt");
      const dd = element(document, "dd");
      card.append(dt, dd);
      kpis.append(card);
      kpiCards.push({ card, dt, dd });
    }

    const covDetails = element(document, "details", "ir-st-coverage");
    const covSummary = element(document, "summary");
    covSummary.dataset.usageFocus = "coverage";
    const covTitle = element(document, "span", "ir-st-cov-title");
    const covBrief = element(document, "span");
    covSummary.append(covTitle, covBrief);
    const covBody = element(document, "div", "ir-st-cov-body");
    covDetails.append(covSummary, covBody);

    const mainSection = element(document, "section", "ir-st-section");
    const chartSlot = element(document, "div");
    const tableBar = element(document, "div", "ir-st-table-bar");
    const groupPills = element(document, "div", "ir-st-pills");
    groupPills.setAttribute("role", "group");
    const groupButtons = new Map();
    for (const id of ["session", "model", "project"]) {
      const b = element(document, "button");
      b.type = "button";
      b.dataset.usageFocus = `group-${id}`;
      b.addEventListener("click", () => { group = id; render(`group-${id}`, { force: true }); });
      groupPills.append(b);
      groupButtons.set(id, b);
    }
    const countEl = element(document, "span", "ir-st-count");
    tableBar.append(groupPills, countEl);
    const tableSlot = element(document, "div");
    mainSection.append(chartSlot, tableBar, tableSlot);

    dataBody.append(kpis, covDetails, mainSection);
    page.replaceChildren(top, filterBar, scopeBar, progressTrack, dataBody);

    shell = {
      heading, env, modePicker, reloadBtn, reloadText,
      periodPills, periodButtons, archivePicker, projectPicker, modelPicker,
      statusLine, queueBtn, dayPicker, clearDayBtn, progressTrack, progressFill,
      dataBody, kpiCards, covDetails, covTitle, covBrief, covBody,
      chartSlot, groupPills, groupButtons, countEl, tableSlot
    };
    return shell;
  }

  function render(focus = null, { force = true } = {}) {
    if (!scope) return;
    if (force) {
      clearProgressTimer();
      dirtySincePaint = false;
    }
    lastPaintAt = nowMs();

    const s = ensureShell();
    const { l, el, num, rate, button } = usageUI(document, lang);

    const dotItem = (tone, label) => {
      const span = el("span", "ir-st-legend-item");
      const dot = el("i", "ir-st-dot");
      dot.style.setProperty("--dot", `var(--st-${tone})`);
      span.append(dot, document.createTextNode(label));
      return span;
    };

    // --- Scope & filter computations ---
    const projects = new Map(scope.projects.map(p => [p.id, p.workspaceRoot?.split(/[\\/]/).filter(Boolean).at(-1) ?? p.id]));
    const projectIds = [...new Set(scope.threads.filter(archiveMatches).map(t => t.projectId).filter(Boolean))];
    const today = new Date(), upper = dayKey(today.getTime());
    let lower = "";
    if (period !== "all") {
      const since = new Date(today);
      since.setDate(today.getDate() - Number(period) + 1);
      lower = dayKey(since.getTime());
    }
    const inPeriod = bucket => period === "all" || (bucket.day >= lower && bucket.day <= upper);

    const scopedThreads = candidates();
    const scopedLoaded = [];
    let failed = 0, unread = 0, stale = 0;
    for (const thread of scopedThreads) {
      const entry = index.entries.get(thread.id);
      const pending = needsUpdate(thread), error = !pending && attempts.get(thread.id)?.failed;
      if (pending) unread++;
      if (error) failed++;
      if (entry) {
        scopedLoaded.push({ thread, data:entry.data });
        if (pending || error) stale++;
      }
    }
    const totalCandidates = scopedThreads.length;
    const attempted = totalCandidates - unread;

    const models = new Set(), availableDays = new Set();
    let undated = 0;
    for (const { data } of scopedLoaded) {
      for (const row of data.buckets) {
        if (!row.day) undated += row.calls + row.events;
        if (inPeriod(row)) {
          models.add(row.model ?? "?");
          if (row.day) availableDays.add(row.day);
        }
      }
    }
    if (!controller && unread === 0) {
      if (model && !models.has(model)) model = "";
      if (day && !availableDays.has(day)) day = "";
    }

    const sessionGroups = [], daily = new Map();
    for (const entry of scopedLoaded) {
      const selected = [];
      for (const bucket of entry.data.buckets) {
        if (!inPeriod(bucket)) continue;
        if (model && (bucket.model ?? "?") !== model) continue;
        if (bucket.day) {
          if (!daily.has(bucket.day)) daily.set(bucket.day, []);
          daily.get(bucket.day).push(bucket);
        }
        if (!day || day === bucket.day) selected.push(bucket);
      }
      sessionGroups.push({
        ...entry,
        selected,
        totals: combineReceiptTotals(selected),
        events: selected.reduce((n, part) => n + part.events, 0)
      });
    }

    const overall = combineReceiptTotals(sessionGroups.map(g => g.totals));
    const compactions = sessionGroups.reduce((n, g) => n + g.events, 0);
    const results = sessionGroups.filter(g => g.totals.calls || g.events || (period === "all" && !model && !day));
    const missing = scopedLoaded.reduce((n, item) => n + item.data.missingRuns, 0);
    const cropped = scopedLoaded.filter(item => item.data.cropped && !item.data.truncated).length;
    const limitFor = item => attempts.get(item.thread.id)?.limitReason ?? item.data.limitReason;
    const byteLimited = scopedLoaded.filter(item => limitFor(item) === "max_bytes").length;
    const recordLimited = scopedLoaded.filter(item => limitFor(item) === "max_records").length;
    const cutShort = scopedLoaded.some(item => item.data.truncated);
    const childCount = results.filter(g => g.thread.parentThreadId).length;
    const archivedMatched = results.filter(g => g.thread._archived).length;
    const sortedAvailable = [...availableDays].sort();

    // Date range caption
    let rangeText;
    if (day) {
      rangeText = shortDay(day, day.slice(0, 4) !== upper.slice(0, 4));
    } else if (period === "1") {
      rangeText = shortDay(upper);
    } else if (period !== "all") {
      const diffYr = lower.slice(0, 4) !== upper.slice(0, 4);
      rangeText = `${shortDay(lower, diffYr)}–${shortDay(upper, diffYr)}`;
    } else if (sortedAvailable.length) {
      const first = sortedAvailable[0], last = sortedAvailable.at(-1);
      const diffYr = first.slice(0, 4) !== last.slice(0, 4);
      rangeText = first === last ? shortDay(first, first.slice(0, 4) !== upper.slice(0, 4)) : `${shortDay(first, diffYr)}–${shortDay(last, diffYr)}`;
    } else {
      rangeText = l("全部日期", "All dates");
    }

    // --- 1. Update Persistent Header ---
    setText(s.heading, l("用量统计", "Usage statistics"));
    setText(s.env, `${l("当前环境", "Current environment")} · ${tzLabel()}`);
    if (scope.environmentId) s.env.title = scope.environmentId;
    else s.env.removeAttribute("title");
    const reloadLabel = l("检查更新", "Check for updates");
    setLabel(s.reloadBtn, reloadLabel);
    if (s.reloadText.data !== reloadLabel) s.reloadText.data = reloadLabel;
    s.reloadBtn.hidden = !!controller || !index.loaded || archivedStatus === "loading";

    // --- 2. Update Persistent Filters ---
    s.periodPills.setAttribute("aria-label", l("日期范围", "Date range"));
    const periodOptions = [
      ["1", l("今天", "Today"), l("今天", "Today")],
      ["7", l("近 7 天", "7d"), l("近 7 天", "Last 7 days")],
      ["30", l("近 30 天", "30d"), l("近 30 天", "Last 30 days")],
      ["all", l("全部", "All"), l("全部日期", "All dates")]
    ];
    for (const [val, shortText, fullLabel] of periodOptions) {
      const b = s.periodButtons.get(val);
      setLabel(b, fullLabel);
      setText(b, shortText);
      b.setAttribute("aria-pressed", String(period === val));
    }

    pendingSelectSync = false;
    syncSelect(s.modePicker, l("统计来源", "History coverage"), [
      ["recent", l("近期快照", "Recent snapshots")], ["full", l("完整历史", "Full history")]
    ], historyMode);
    syncSelect(s.archivePicker, l("会话状态", "Session scope"), [
      ["all", l("全部会话", "All sessions")],
      ["active", l("仅未归档", "Active only")],
      ["archived", l("仅已归档", "Archived only")]
    ], archiveFilter);
    const projectList = [...projectIds];
    if (project && !projectList.includes(project)) projectList.push(project);
    syncSelect(
      s.projectPicker,
      l("项目", "Project"),
      [["", l("全部项目", "All projects")], ...projectList.map(id => [id, projects.get(id) ?? id])],
      project
    );
    const modelList = new Set(models);
    if (model) modelList.add(model);
    syncSelect(
      s.modelPicker,
      l("模型", "Model"),
      [["", l("全部模型", "All models")], ...[...modelList].sort().map(id => [id, id === "?" ? l("未知或多个模型", "Unknown or mixed") : id])],
      model
    );

    // --- 3. Update Persistent Scope & Progress Strip ---
    const scopeParts = [
      rangeText,
      l(
        `已读取 ${scopedLoaded.length} / ${totalCandidates} 个会话${failed ? `，${failed} 个读取失败` : ""}`,
        `Read ${scopedLoaded.length} / ${totalCandidates} sessions${failed ? `, ${failed} failed` : ""}`
      )
    ];
    if (scopedLoaded.length && results.length !== scopedLoaded.length) {
      scopeParts.push(l(`命中 ${results.length} 个`, `${results.length} matched`));
    }
    if (!index.loaded) scopeParts.push(l("正在打开已保存的统计…", "Opening saved totals…"));
    else if (archivedStatus === "loading" && archiveFilter !== "active") scopeParts.push(l("正在读取已归档列表…", "Loading archived list…"));
    else if (controller) scopeParts.push(l("读取中…", "Reading…"));
    else if (unread > 0) scopeParts.push(l("已停止", "Stopped"));
    if (archivedStatus === "failed" && archiveFilter !== "active") scopeParts.push(l("归档列表读取失败", "Archived list failed"));
    if (stale) scopeParts.push(l(`${stale} 个沿用上次统计`, `${stale} using previous totals`));
    const extras = [];
    if (archiveFilter === "all" && archivedMatched) extras.push(l(`${archivedMatched} 个已归档`, `${archivedMatched} archived`));
    if (childCount) extras.push(l(`${childCount} 个子任务`, `${childCount} child`));
    const scopeText = `${scopeParts.join(" · ")}${extras.length ? l(`（含 ${extras.join("、")}）`, ` (${extras.join(", ")})`) : ""}`;

    if (force || !hasSelectionIn(s.statusLine)) {
      setText(s.statusLine, scopeText);
      if (scope.environmentId) s.statusLine.title = scope.environmentId;
      else s.statusLine.removeAttribute("title");
      pendingControlsRender = false;
    } else {
      pendingControlsRender = true;
    }

    const wasQueueFocused = page.getRootNode().activeElement === s.queueBtn;
    if (controller) {
      const stopLabel = l("停止读取", "Stop reading");
      setLabel(s.queueBtn, stopLabel);
      setText(s.queueBtn, stopLabel);
      s.queueBtn.dataset.queueAction = "stop";
      s.queueBtn.hidden = false;
    } else if (unread > 0 && index.loaded) {
      const resumeAria = l(`继续读取剩余 ${unread} 个会话`, `Resume reading ${unread} remaining sessions`);
      setLabel(s.queueBtn, resumeAria);
      setText(s.queueBtn, l("继续读取", "Resume reading"));
      s.queueBtn.dataset.queueAction = "resume";
      s.queueBtn.hidden = false;
    } else if (failed > 0) {
      const retryAria = l(`重试读取 ${failed} 个失败会话`, `Retry ${failed} failed sessions`);
      setLabel(s.queueBtn, retryAria);
      setText(s.queueBtn, l(`重试失败 (${failed})`, `Retry failed (${failed})`));
      s.queueBtn.dataset.queueAction = "retry";
      s.queueBtn.hidden = false;
    } else {
      delete s.queueBtn.dataset.queueAction;
      s.queueBtn.hidden = true;
      if (wasQueueFocused && !focus && !s.reloadBtn.hidden) {
        s.reloadBtn.focus({ preventScroll: true });
      }
    }

    const dayList = new Set(availableDays);
    if (day) dayList.add(day);
    syncSelect(
      s.dayPicker,
      l("选定日期", "Selected day"),
      [["", l("整个范围", "Entire range")], ...[...dayList].sort().reverse().map(k => [k, k])],
      day
    );
    if (day) s.dayPicker.wrap.dataset.active = "true";
    else delete s.dayPicker.wrap.dataset.active;

    s.clearDayBtn.hidden = !day;
    if (day) {
      setLabel(s.clearDayBtn, l(`清除日期筛选 ${day}`, `Clear day filter ${day}`));
      setText(s.clearDayBtn, l("清除 ×", "Clear ×"));
    }

    const showProgress = index.loaded && totalCandidates > 0 && (!!controller || unread > 0);
    s.progressTrack.hidden = !showProgress;
    if (showProgress) {
      const pct = Math.round((100 * attempted) / totalCandidates);
      const indeterminate = !!controller && attempted === 0;
      s.progressTrack.dataset.paused = String(!controller && unread > 0);
      s.progressTrack.dataset.indeterminate = String(indeterminate);
      s.progressTrack.setAttribute("aria-label", l("会话读取进度", "Session reading progress"));
      s.progressTrack.setAttribute("aria-valuemin", "0");
      s.progressTrack.setAttribute("aria-valuemax", String(totalCandidates));
      s.progressTrack.setAttribute("aria-valuenow", String(attempted));
      s.progressTrack.setAttribute("aria-valuetext", l(
        `已处理 ${attempted} / ${totalCandidates} 个会话（${pct}%）`,
        `Processed ${attempted} / ${totalCandidates} sessions (${pct}%)`
      ));
      s.progressFill.style.width = indeterminate ? "" : `${(100 * attempted) / totalCandidates}%`;
    }

    // Defer body repaints while user is pressing inside the panel or selecting text inside the data region.
    if (!force && (pointerDownInPage || hasSelectionIn(s.dataBody))) {
      pendingBodyRender = true;
      return;
    }
    pendingBodyRender = false;

    const active = page.getRootNode().activeElement;
    const activeInBody = !!(active && s.dataBody.contains(active));
    const bodyFocusKey = activeInBody ? active.dataset.usageFocus : null;

    // --- 4. Four top-row KPI cards ---
    const unreadOnly = !scopedLoaded.length && (unread > 0 || failed > 0 || scope.partial || (archivedStatus === "loading" && archiveFilter !== "active"));
    const kpiDefs = [
      {
        label: l("累计输入", "Total input"),
        value: fmtTokens(overall.input),
        missing: overall.input == null,
        title: overall.input != null
          ? `${num(overall.input)} tokens`
          : l("暂无主模型回执", "No main-model receipts")
      },
      {
        label: l("加权缓存命中", "Weighted cache hit"),
        value: rate(overall.rate),
        missing: overall.rate == null,
        title: overall.rate != null
          ? l(
              `缓存读取 ${num(overall.cached)} ÷ 含缓存回执输入 ${num(overall.cacheInput)} tokens`,
              `Cache read ${num(overall.cached)} / ${num(overall.cacheInput)} tokens with cache counts`
            )
          : l("缺少可计算缓存命中率的回执", "No receipts with cache counts")
      },
      {
        label: l("累计输出", "Total output"),
        value: fmtTokens(overall.output),
        missing: overall.output == null,
        title: overall.output != null
          ? `${num(overall.output)} tokens`
          : l("暂无主模型回执", "No main-model receipts")
      },
      {
        label: l("原生压缩", "Compactions"),
        value: unreadOnly || (cutShort && !compactions) ? "—" : `${cutShort ? "≥ " : ""}${l(`${num(compactions)} 次`, num(compactions))}`,
        missing: unreadOnly || (cutShort && !compactions),
        title: unreadOnly
          ? l("尚未读到会话记录", "No sessions read yet")
          : l(`已读取会话在当前筛选范围内的压缩次数：${num(compactions)}`, `Recorded compactions in loaded sessions: ${num(compactions)}`)
      }
    ];
    kpiDefs.forEach((item, index) => {
      const { card, dt, dd } = s.kpiCards[index];
      card.title = item.title;
      setText(dt, item.label);
      setText(dd, item.value);
      if (item.missing) dd.dataset.missing = "true";
      else delete dd.dataset.missing;
    });

    // --- 5. Collapsible coverage details (exact totals + all real caveats) ---
    setText(s.covTitle, l("统计覆盖", "Coverage"));
    const overallPartial = overall.partial ?? 0;
    const overallRecovered = overall.recovered ?? 0;
    const overallCounted = overall.full + overallPartial + overallRecovered;
    const overallMissing = Math.max(0, overall.calls - overallCounted);
    const covExtras = [];
    if (overallPartial > 0) covExtras.push(l(`${overallPartial} 个部分回执`, `${overallPartial} partial`));
    if (overallRecovered > 0) covExtras.push(l(`${overallRecovered} 个本机补算`, `${overallRecovered} recovered locally`));
    const covBriefText = overall.calls > 0
      ? covExtras.length
        ? l(
            `${overallCounted}/${overall.calls} 个模型回合有回执（含 ${covExtras.join("、")}） · ${overall.cacheCalls} 个有缓存读数`,
            `${overallCounted}/${overall.calls} model turns with receipts (${covExtras.join(", ")}) · ${overall.cacheCalls} with cache counts`
          )
        : l(
            `${overall.full}/${overall.calls} 个模型回合有完整回执 · ${overall.cacheCalls} 个有缓存读数`,
            `${overall.full}/${overall.calls} model turns with complete receipts · ${overall.cacheCalls} with cache counts`
          )
      : controller && !scopedLoaded.length
        ? l("正在读取会话用量…", "Reading session usage…")
        : unreadOnly
          ? failed > 0 && unread === 0
            ? l("会话读取失败，暂无可用记录", "Session reads failed; no records available")
            : l("尚未读到会话记录", "No sessions read yet")
          : controller
            ? l("已读记录中暂无匹配的模型回合，正在继续读取…", "Still reading. No matching model turns yet.")
            : l("已读记录中没有匹配的模型回合", "No matching model turns in the loaded records");
    const archiveGap = archiveFilter !== "active" && (archivedStatus === "failed" || archivedStatus === "unavailable");
    const hasCaveat = unread > 0 || failed > 0 || scope.partial || archiveGap || missing > 0 || cropped > 0 || byteLimited > 0 || recordLimited > 0 || undated > 0 || !index.persistent;
    setText(s.covBrief, `${covBriefText}${hasCaveat ? l(" · 含缺口说明", " · notes") : ""}`);

    const covNodes = [];
    covNodes.push(el("p", "", historyMode === "full"
      ? l("统计范围为当前 T3 环境的完整会话历史（默认包含未归档与已归档会话，不含 T3 之外的独立 CLI 工具）。下次打开时复用已有结果，只更新新增或有变化的会话。", "Scoped to full session histories in the current T3 environment (active and archived sessions by default; excludes standalone CLI tools outside T3). Reopening updates new or changed sessions.")
      : l("统计范围为当前 T3 环境的近期快照（默认包含未归档与已归档会话，不含 T3 之外的独立 CLI 工具）。要计入更早的回合，请在上方选择「完整历史」。", "Scoped to recent snapshots in the current T3 environment (active and archived sessions by default; excludes standalone CLI tools outside T3). Select Full history above to include earlier turns.")));
    if (!index.persistent) covNodes.push(el("p", "", l("本机存储不可用，统计暂存于当前窗口。", "Local storage is unavailable. Totals are kept in this window.")));
    if (overallCounted > 0) {
      const breakdownParts = [l(`T3 完整回执 ${overall.full} 个`, `${overall.full} complete`)];
      if (overallPartial > 0) breakdownParts.push(l(`T3 部分回执 ${overallPartial} 个`, `${overallPartial} partial`));
      if (overallRecovered > 0) breakdownParts.push(l(`本机日志补算 ${overallRecovered} 个`, `${overallRecovered} recovered locally`));
      if (overallMissing > 0) breakdownParts.push(l(`仍缺回执 ${overallMissing} 个`, `${overallMissing} missing`));
      covNodes.push(el("p", "", (overallPartial > 0 || overallRecovered > 0 || overallMissing > 0)
        ? l(
            `当前环境已记录主模型用量共输入 ${num(overall.input)}、输出 ${num(overall.output)} tokens，覆盖 ${overallCounted} / ${overall.calls} 个模型回合（${breakdownParts.join("，")}）。`,
            `Recorded main-model usage covers ${overallCounted} of ${overall.calls} model turns (${breakdownParts.join(", ")}) with ${num(overall.input)} input and ${num(overall.output)} output tokens.`
          )
        : l(
            `完整主模型回执共输入 ${num(overall.input)}、输出 ${num(overall.output)} tokens，覆盖 ${overall.full} / ${overall.calls} 个模型回合。`,
            `Complete receipts cover ${overall.full} of ${overall.calls} model turns and record ${num(overall.input)} input and ${num(overall.output)} output tokens.`
          )));
      if (overallRecovered > 0) {
        covNodes.push(el("p", "", l(
          "本机日志补算仅对 T3 缺少回执的已结束 Codex 回合按原生回合 ID 从本机会话日志精确恢复，不与 T3 回执重复计数；若 T3 后续补发回执，会自动以 T3 回执为准。",
          "Local log recovery fills only finished Codex turns missing a T3 receipt by matching native turn IDs without double counting; official T3 receipts take precedence whenever present."
        )));
      } else if (!scope.localRecovery && overallMissing > 0) {
        covNodes.push(el("p", "", l(
          "当前连接未启用本机守护进程补算，T3 缺失回执的回合暂按未知计入。",
          "Local daemon receipt recovery is unavailable on this connection; turns missing a T3 receipt remain uncounted."
        )));
      }
      const receiptWord = (overallPartial > 0 || overallRecovered > 0) ? l("条回执", "receipts") : l("条完整回执", "complete receipts");
      if (overall.cacheInput) {
        const missingCacheInput = Math.max(0, (overall.input ?? 0) - overall.cacheInput);
        covNodes.push(el("p", "", l(
          `缓存读取 ${num(overall.cached)} ÷ 含缓存字段输入 ${num(overall.cacheInput)} = ${rate(overall.rate)}（${overall.cacheCalls} / ${overallCounted} ${receiptWord}）。${missingCacheInput ? `另有 ${num(missingCacheInput)} 输入 tokens 缺少缓存字段，未计入命中率。` : ""}`,
          `Cache read ${num(overall.cached)} / ${num(overall.cacheInput)} = ${rate(overall.rate)} (${overall.cacheCalls} / ${overallCounted} ${receiptWord}).${missingCacheInput ? ` ${num(missingCacheInput)} additional input tokens lack cache fields and are excluded from the hit rate.` : ""}`
        )));
      } else if (overall.cacheCalls) {
        covNodes.push(el("p", "", l(
          `含缓存字段的 ${overall.cacheCalls} 条回执输入共 0 tokens，无法计算命中率。`,
          `Receipts with cache counts (${overall.cacheCalls}) total 0 input tokens, so the hit rate is undefined.`
        )));
      } else {
        covNodes.push(el("p", "", l(
          "当前范围的回执缺少缓存读取字段，缓存命中率显示为 —（不按 0% 计）。",
          "Receipts in this range lack cache read counts; cache hit rate is shown as — (never faked as 0%)."
        )));
      }
      covNodes.push(el("p", "", overall.written != null
        ? l(`缓存写入 ${num(overall.written)} tokens。`, `Cache write: ${num(overall.written)} tokens.`)
        : l("部分或全部回执缺少缓存写入字段，缓存写入显示为 —。", "Some or all receipts omit cache write counts; cache write is unknown (—).")));
    } else {
      covNodes.push(el("p", "", l(
        `累计已记录的主模型回执（完整、部分与本机补算回执，当前 ${overallCounted} / ${overall.calls}）。`,
        `Sums recorded main-model receipts (complete, partial, and locally recovered; currently ${overallCounted} / ${overall.calls}).`
      )));
    }
    covNodes.push(el("p", "", l(
      "按模型回合完成的本地日期统计，缺少完成时间时取开始日期。",
      "Model turns use the local completion date, or the start date when completion time is missing."
    )));
    const scopeKind = archiveFilter === "active"
      ? l("未归档会话", "unarchived sessions")
      : archiveFilter === "archived"
        ? l("已归档会话", "archived sessions")
        : l("会话", "sessions");
    if (unread > 0) {
      covNodes.push(el("p", "", controller
        ? l(
            `正在自动读取剩余 ${unread} 个${scopeKind}，当前仅统计已读取的 ${scopedLoaded.length} / ${totalCandidates} 个会话，未读取会话不按 0 计入。`,
            `Still reading ${unread} remaining ${scopeKind}; totals currently cover ${scopedLoaded.length} / ${totalCandidates} loaded sessions and unread sessions are not treated as zero.`
          )
        : l(
            `已停止自动读取，当前仅统计已读取的 ${scopedLoaded.length} / ${totalCandidates} 个${scopeKind}，未读取会话不按 0 计入。`,
            `Automatic reading is stopped; totals cover the ${scopedLoaded.length} / ${totalCandidates} loaded ${scopeKind} and unread sessions are not treated as zero.`
          )));
    }
    if (archivedStatus === "failed" && archiveFilter !== "active") {
      covNodes.push(el("p", "", l(
        "未能读取已归档会话列表，当前仅统计未归档会话。可点击右上角「检查更新」重试。",
        "Could not load archived sessions; totals currently cover active sessions only. Click Check for updates to retry."
      )));
    } else if (archivedStatus === "unavailable" && archiveFilter !== "active") {
      covNodes.push(el("p", "", l(
        "当前连接暂不支持读取已归档会话列表，仅统计未归档会话。",
        "Archived sessions are unavailable on this connection; totals currently cover active sessions only."
      )));
    }
    if (failed) covNodes.push(el("p", "", l(`${failed} 个会话读取失败。有上次统计的沿用上次结果，其余待重试。`, `${failed} sessions failed to update. Previous totals are retained where available.`)));
    if (scope.partial) covNodes.push(el("p", "", l("会话列表来自缓存或已被裁剪。", "The session list is cached or cropped.")));
    if (missing) covNodes.push(el("p", "", l(`${missing} 个已启动回合缺少模型回合记录。`, `${missing} started runs lack model-turn records.`)));
    if (cropped) covNodes.push(el("p", "", l(`${cropped} 个会话可能缺少早期模型回合。`, `${cropped} sessions may omit earlier model turns.`)));
    if (byteLimited) covNodes.push(el("p", "", l(`${byteLimited} 个会话的完整历史达到单次读取大小上限。`, `${byteLimited} sessions reached the history download size limit.`)));
    if (recordLimited) covNodes.push(el("p", "", l(`${recordLimited} 个会话的完整历史达到单次读取记录数上限。`, `${recordLimited} sessions reached the history record limit.`)));
    if (undated) covNodes.push(el("p", "", l(`${undated} 条记录缺少日期。`, `${undated} records lack dates.`)));
    s.covBody.replaceChildren(...covNodes);

    // --- 6. Daily input stacked chart ---
    const chartFrag = document.createDocumentFragment();
    const activeDays = [...daily.keys()].sort();
    const chartHead = el("div", "ir-st-chart-head");
    const isTodayView = period === "1";
    const isSingleActiveDay = !isTodayView && period !== "7" && activeDays.length === 1;

    if (isTodayView || isSingleActiveDay) {
      const targetDay = isTodayView ? upper : activeDays[0];
      const buckets = daily.get(targetDay) ?? [];
      const a = buckets.length ? combineReceiptTotals(buckets) : null;
      const parts = a ? dailyParts(a) : null;
      chartHead.append(
        el("h3", "", isTodayView ? l("当天输入构成", "Today's input breakdown") : l("单日输入构成", "Single-day input breakdown")),
        el("span", "ir-st-env", shortDay(targetDay, targetDay.slice(0, 4) !== upper.slice(0, 4)))
      );
      chartFrag.append(chartHead);
      const box = el("div", "ir-st-chart-box ir-st-single");
      if (a && a.input != null && a.input > 0) {
        const label = `${targetDay} · ${l("输入", "Input")} ${num(a.input)} · ${l("缓存读取", "Cache read")} ${num(a.cached)}`;
        const toggle = button(label, () => { day = day === targetDay ? "" : targetDay; render(`day-${targetDay}`, { force: true }); });
        toggle.className = "ir-st-single-btn";
        toggle.dataset.usageFocus = `day-${targetDay}`;
        toggle.setAttribute("aria-pressed", String(day === targetDay));
        const topRow = el("span", "ir-st-single-top");
        topRow.append(
          el("span", "", `${targetDay} · ${l("输入", "Input")}`),
          el("strong", "", `${fmtTokens(a.input)} tokens`)
        );
        const meter = el("span", "ir-st-meter");
        for (const [amount, tone] of [[parts.cached, "cache"], [parts.plain, "plain"], [parts.unknown, "unknown"]]) {
          if (!amount) continue;
          const seg = el("i");
          seg.style.width = `${(100 * amount) / a.input}%`;
          seg.style.background = `var(--st-${tone})`;
          meter.append(seg);
        }
        toggle.replaceChildren(topRow, meter);
        const legend = el("div", "ir-st-legend");
        if (a.cacheCalls > 0) {
          legend.append(
            dotItem("cache", `${l("缓存读取", "Cache read")} ${fmtTokens(parts.cached)}`),
            dotItem("plain", `${l("其余输入", "Other input")} ${fmtTokens(parts.plain)}`)
          );
        }
        if (parts.unknown > 0) legend.append(dotItem("unknown", `${l("缓存信息缺失", "Cache unavailable")} ${fmtTokens(parts.unknown)}`));
        box.append(toggle, legend);
      } else if (a?.input === 0) {
        box.append(el("p", "ir-st-caption", l("回执记录的输入为 0 tokens。", "Receipts recorded 0 input tokens.")));
      } else if (a && (a.calls || buckets.some(b => b.events))) {
        box.append(el("p", "ir-st-caption", l(
          `${targetDay} 已有记录，但缺少输入回执。`,
          `${targetDay} has records, but no input receipts.`
        )));
      } else {
        const emptyDayText = controller && !scopedLoaded.length
          ? l("正在读取会话用量…", "Reading session usage…")
          : unreadOnly
            ? failed > 0 && unread === 0
              ? l("会话读取失败，暂无可展示记录。", "Session reads failed; no records available.")
              : l("尚未读到会话记录。", "No sessions read yet.")
            : controller
              ? l("已读取会话当天暂无按日期记录的输入，仍在继续读取…", "No dated input today in loaded sessions yet; still reading…")
              : l("当天暂无按日期记录的输入。", "No dated input recorded today.");
        box.append(el("p", "ir-st-caption", emptyDayText));
      }
      chartFrag.append(box);
    } else {
      let slots = [];
      if (period === "7" && activeDays.length) {
        for (let i = 6; i >= 0; i--) {
          const d = new Date(today);
          d.setDate(today.getDate() - i);
          const k = dayKey(d.getTime());
          slots.push({ day: k, buckets: daily.get(k) ?? null });
        }
      } else if (activeDays.length) {
        slots = activeDays.slice(-30).map(k => ({ day: k, buckets: daily.get(k) }));
      }

      const totalsBySlot = slots.map(slot => slot.buckets ? combineReceiptTotals(slot.buckets) : null);
      const partsBySlot = totalsBySlot.map(a => a ? dailyParts(a) : null);
      const anyUnknown = partsBySlot.some(p => p && p.unknown > 0);
      const legend = el("div", "ir-st-legend");
      legend.append(
        dotItem("cache", l("缓存读取", "Cache read")),
        dotItem("plain", l("其余输入", "Other input"))
      );
      if (anyUnknown) legend.append(dotItem("unknown", l("缓存信息缺失", "Cache unavailable")));
      chartHead.append(el("h3", "", l("每日输入", "Daily input")), legend);
      chartFrag.append(chartHead);

      if (!slots.length) {
        const emptyChartText = controller && !scopedLoaded.length
          ? l("正在读取每日输入…", "Reading daily input…")
          : unreadOnly
            ? failed > 0 && unread === 0
              ? l("会话读取失败，暂无可展示记录。", "Session reads failed; no records available.")
              : l("尚未读到会话记录。", "No sessions read yet.")
            : controller
              ? l("已读取会话在所选范围暂无按日期记录的输入，仍在继续读取…", "No dated input in loaded sessions yet; still reading…")
              : l("所选范围暂无按日期记录的输入。", "No dated input recorded in this range.");
        chartFrag.append(el("div", "ir-st-empty", emptyChartText));
      } else {
        const dense = slots.length > 8;
        const ticks = dense ? denseTickSet(slots.length) : null;
        const multiYear = slots[0].day.slice(0, 4) !== slots.at(-1).day.slice(0, 4);
        const peak = Math.max(1, ...totalsBySlot.map(a => a?.input ?? 0));
        const box = el("div", "ir-st-chart-box");
        const plot = el("div", `ir-st-daily${dense ? " ir-st-daily-dense" : ""}`);
        plot.setAttribute("role", "group");
        plot.setAttribute("aria-label", l("每日输入，点击日期柱筛选统计与明细", "Daily input, click a day bar to filter totals and rows"));

        slots.forEach((slot, index) => {
          const a = totalsBySlot[index], p = partsBySlot[index];
          const prevYear = index > 0 ? slots[index - 1].day.slice(0, 4) : "";
          const showYear = multiYear && (index === 0 || slot.day.slice(0, 4) !== prevYear);
          const lblText = shortDay(slot.day, showYear);
          const edge = dense ? (index === 0 ? "start" : index === slots.length - 1 ? "end" : "") : "";
          if (!a) {
            const emptyCol = el("div", "ir-st-day ir-st-day-empty");
            emptyCol.setAttribute("aria-hidden", "true");
            if (edge) emptyCol.dataset.edge = edge;
            emptyCol.append(
              el("span", "ir-st-day-val", ""),
              el("span", "ir-st-day-track"),
              el("span", "ir-st-day-lbl", lblText)
            );
            plot.append(emptyCol);
            return;
          }
          const label = `${slot.day} · ${l("输入", "Input")} ${num(a.input)} · ${l("缓存读取", "Cache read")} ${num(a.cached)}${p.unknown ? ` · ${l("缓存信息缺失", "Cache unavailable")} ${num(p.unknown)}` : ""}`;
          const col = button(label, () => { day = day === slot.day ? "" : slot.day; render(`day-${slot.day}`, { force: true }); });
          col.className = "ir-st-day";
          col.dataset.usageFocus = `day-${slot.day}`;
          if (edge) col.dataset.edge = edge;
          col.setAttribute("aria-pressed", String(day === slot.day));

          const valEl = el("span", "ir-st-day-val", a.input != null ? fmtTokens(a.input) : "—");
          const track = el("span", "ir-st-day-track");
          if (a.input != null && a.input > 0) {
            const bar = el("span", "ir-st-bar");
            bar.style.height = `${Math.max(3, Math.round(barMaxHeight * a.input / peak))}px`;
            for (const [amount, tone] of [[p.unknown, "unknown"], [p.plain, "plain"], [p.cached, "cache"]]) {
              if (!amount) continue;
              const seg = el("i");
              seg.style.height = `${(100 * amount) / a.input}%`;
              seg.style.background = `var(--st-${tone})`;
              bar.append(seg);
            }
            track.append(bar);
          } else if (a.input === 0) {
            const bar = el("span", "ir-st-bar");
            bar.style.height = "2px";
            const seg = el("i");
            seg.style.height = "100%";
            seg.style.background = "var(--ir-line)";
            bar.append(seg);
            track.append(bar);
          } else {
            track.append(el("span", "ir-st-bar-missing"));
          }
          const lblEl = el("span", "ir-st-day-lbl", lblText);
          if (ticks) lblEl.dataset.tick = String(ticks.has(index));
          col.replaceChildren(valEl, track, lblEl);
          plot.append(col);
        });

        const measured = totalsBySlot.filter(a => a && a.input != null);
        const mean = measured.length >= 2 ? Math.round(measured.reduce((sum, a) => sum + a.input, 0) / measured.length) : 0;
        if (mean > 0) {
          const avgLine = el("i", "ir-st-avg");
          avgLine.style.setProperty("--avg", `${Math.round(barMaxHeight * mean / peak)}px`);
          avgLine.setAttribute("aria-hidden", "true");
          plot.append(avgLine);
        }
        box.append(plot);
        chartFrag.append(box);

        const captionParts = [];
        if (mean > 0) {
          captionParts.push(period === "7" && measured.length === 7
            ? l(`虚线为所选 7 天日均输入 ${fmtTokens(mean)} tokens。`, `Dashed line: 7-day average ${fmtTokens(mean)} tokens/day.`)
            : l(`虚线为图中 ${measured.length} 个有记录日的日均输入 ${fmtTokens(mean)} tokens。`, `Dashed line: average ${fmtTokens(mean)} tokens/day across ${measured.length} recorded days shown.`));
        }
        if (activeDays.length > slots.length) {
          captionParts.push(l(
            `仅展示最近 ${slots.length} / ${activeDays.length} 个有记录日，可在上方日期下拉中选择更早日期。`,
            `Showing latest ${slots.length} of ${activeDays.length} active days; use the day selector above for earlier dates.`
          ));
        }
        if (captionParts.length) chartFrag.append(el("p", "ir-st-caption", captionParts.join(" ")));
      }
    }
    s.chartSlot.replaceChildren(chartFrag);

    const receiptSummary = totals => {
      const partial = totals.partial ?? 0, recovered = totals.recovered ?? 0, counted = totals.full + partial + recovered;
      const extras = [];
      if (partial > 0) extras.push(l(`${partial} 部分`, `${partial} partial`));
      if (recovered > 0) extras.push(l(`${recovered} 补算`, `${recovered} recovered`));
      return extras.length
        ? l(`${counted}/${totals.calls} 个模型回合有回执（含 ${extras.join("、")}）`, `${counted}/${totals.calls} model turns with receipts (${extras.join(", ")})`)
        : l(`${totals.full}/${totals.calls} 个模型回合有完整回执`, `${totals.full}/${totals.calls} model turns with complete receipts`);
    };

    // --- 7. Grouping pills & aligned breakdown table ---
    let rows = [];
    if (group === "session") {
      rows = results.map(g => {
        const usedModels = [...new Set(g.selected.map(b => b.model).filter(Boolean))];
        const modelText = usedModels.length === 1
          ? usedModels[0]
          : usedModels.length > 1
            ? l(`${usedModels.length} 个模型`, `${usedModels.length} models`)
            : g.selected.length ? l("未知模型", "Unknown model") : "";
        const projText = g.thread.projectId ? (projects.get(g.thread.projectId) ?? g.thread.projectId) : "";
        const relText = g.thread.relationshipToParent === "side_chat"
          ? l("侧聊", "Side chat")
          : g.thread.parentThreadId ? l("子任务", "Child") : "";
        const archText = g.thread._archived ? l("已归档", "Archived") : "";
        return {
          kind: "session",
          key: g.thread.id,
          title: g.thread.title || g.thread.id,
          sub: [modelText, projText, relText, archText].filter(Boolean).join(" · "),
          totals: g.totals,
          events: g.events
        };
      });
    } else if (group === "model") {
      const byModel = new Map();
      for (const g of sessionGroups) {
        for (const b of g.selected) {
          const id = b.model ?? "?";
          if (!byModel.has(id)) byModel.set(id, { buckets: [], threads: new Set(), events: 0 });
          const rec = byModel.get(id);
          rec.buckets.push(b);
          rec.threads.add(g.thread.id);
          rec.events += b.events;
        }
      }
      rows = [...byModel.entries()].map(([id, rec]) => {
        const totals = combineReceiptTotals(rec.buckets);
        return {
          kind: "model",
          key: id,
          title: id === "?" ? l("未知或多个模型", "Unknown or mixed") : id,
          sub: `${l(`${rec.threads.size} 个会话`, `${rec.threads.size} sessions`)} · ${receiptSummary(totals)}`,
          totals,
          events: rec.events
        };
      });
    } else {
      const byProject = new Map();
      for (const g of results) {
        const id = g.thread.projectId ?? "";
        if (!byProject.has(id)) byProject.set(id, []);
        byProject.get(id).push(g);
      }
      rows = [...byProject.entries()].map(([id, items]) => {
        const totals = combineReceiptTotals(items.map(g => g.totals));
        return {
          kind: "project",
          key: id,
          title: id ? (projects.get(id) ?? id) : l("未归属项目", "No project"),
          sub: `${l(`${items.length} 个会话`, `${items.length} sessions`)} · ${receiptSummary(totals)}`,
          totals,
          events: items.reduce((n, g) => n + g.events, 0)
        };
      });
    }

    const metricOf = row => sortKey === "events" ? row.events : row.totals[sortKey];
    rows.sort((a, b) => {
      const av = metricOf(a), bv = metricOf(b);
      if (av == null || bv == null) return Number(av == null) - Number(bv == null);
      return (sortDesc ? bv - av : av - bv) ||
        ((b.totals.input ?? -1) - (a.totals.input ?? -1)) ||
        a.title.localeCompare(b.title);
    });

    s.groupPills.setAttribute("aria-label", l("统计明细分组", "Breakdown grouping"));
    for (const [id, text] of [["session", l("会话", "Sessions")], ["model", l("模型", "Models")], ["project", l("项目", "Projects")]]) {
      const b = s.groupButtons.get(id);
      setLabel(b, text);
      setText(b, text);
      b.setAttribute("aria-pressed", String(group === id));
    }
    const countLabel = group === "session"
      ? l(`${rows.length} 个会话`, `${rows.length} sessions`)
      : group === "model"
        ? l(`${rows.length} 个模型`, `${rows.length} models`)
        : l(`${rows.length} 个项目`, `${rows.length} projects`);
    setText(s.countEl, countLabel);

    const tableFrag = document.createDocumentFragment();
    if (!rows.length) {
      const empty = el("div", "ir-st-empty");
      const emptyTableText = controller && !scopedLoaded.length
        ? l("正在读取会话用量…", "Reading session usage…")
        : unreadOnly
          ? failed > 0 && unread === 0
            ? l("会话读取失败，暂无可展示记录。", "Session reads failed; no records available.")
            : l("尚未读到会话记录。", "No sessions read yet.")
          : controller
            ? l("已读取会话在当前筛选下暂无记录，仍在继续读取…", "No matching records in loaded sessions yet; still reading…")
            : l("当前筛选没有记录。", "No records match these filters.");
      empty.append(el("span", "", emptyTableText));
      if (period !== "7" || archiveFilter !== "all" || project || model || day) {
        const resetBtn = button(l("重置筛选", "Reset filters"), () => {
          const changedScope = !!project || archiveFilter !== "all";
          period = "7"; archiveFilter = "all"; day = model = project = ""; group = "session"; sortKey = "input"; sortDesc = true;
          if (changedScope) onProjectChange("", "period-7", false);
          else render("period-7", { force: true });
        });
        resetBtn.className = "ir-st-link";
        resetBtn.dataset.usageFocus = "reset-filters";
        empty.append(resetBtn);
      }
      tableFrag.append(empty);
    } else {
      const table = el("div", "ir-st-table");
      const head = el("div", "ir-st-row ir-st-head");
      const primaryHeading = group === "session"
        ? l("会话", "Session")
        : group === "model" ? l("模型", "Model") : l("项目", "Project");
      head.append(el("span", "", primaryHeading));
      const sortCols = [
        ["input", l("输入", "Input"), l("按输入排序", "Sort by input"), ""],
        ["rate", l("缓存命中", "Cache hit"), l("按缓存命中排序", "Sort by cache hit"), ""],
        ["events", l("压缩", "Compacts"), l("按压缩次数排序", "Sort by compactions"), "ir-st-col-compact"]
      ];
      for (const [colKey, colLabel, aria, extraCls] of sortCols) {
        const activeSort = sortKey === colKey;
        const b = button(aria, () => {
          sortDesc = sortKey === colKey ? !sortDesc : true;
          sortKey = colKey;
          render(`sort-${colKey}`, { force: true });
        });
        b.className = `ir-st-sort${extraCls ? ` ${extraCls}` : ""}`;
        b.dataset.usageFocus = `sort-${colKey}`;
        b.dataset.sortActive = String(activeSort);
        const arrow = el("span", "", activeSort ? (sortDesc ? "↓" : "↑") : "↕");
        arrow.setAttribute("aria-hidden", "true");
        b.replaceChildren(document.createTextNode(colLabel), arrow);
        head.append(b);
      }
      table.append(head);

      const maxRowInput = Math.max(1, ...rows.map(r => r.totals.input ?? 0));
      const body = el("div", "ir-st-rows");
      for (const row of rows) {
        const canDrill = row.kind === "session" || row.kind === "model" || (row.kind === "project" && !!row.key);
        let line;
        if (row.kind === "session") {
          const rowKey = row.key, rowTitle = row.title;
          line = button(rowTitle, () => {
            const opened = sessionToken;
            const origin = () => page.querySelector(`[data-usage-focus="${cssEscape(rowKey)}"]`);
            actions.inspect({
              ref: { environmentId: scope.environmentId, threadId: rowKey },
              title: rowTitle,
              fromStats: true, history:historyMode === "full",
              anchor: origin,
              scope: { from: day || lower, to: day || (period === "all" ? "" : upper), model },
              valid: () => opened === sessionToken && isAlive(),
              back: () => origin()?.focus({ preventScroll: true })
            });
          });
          line.className = "ir-usage-line ir-st-row";
          line.dataset.usageFocus = rowKey;
        } else if (canDrill) {
          const actionLabel = row.kind === "model"
            ? l(`筛选模型：${row.title}`, `Filter model: ${row.title}`)
            : l(`筛选项目：${row.title}`, `Filter project: ${row.title}`);
          line = button(actionLabel, () => {
            if (row.kind === "model") {
              model = row.key;
              group = "session";
              render("model", { force: true });
            } else {
              group = "session";
              onProjectChange(row.key, "project", false);
            }
          });
          line.className = "ir-st-row";
          line.dataset.usageFocus = `drill-${row.kind}-${row.key}`;
        } else {
          line = el("div", "ir-st-row");
        }

        const mainCell = el("span", "ir-st-cell-main");
        const nameRow = el("span", "ir-st-name");
        nameRow.append(el("span", "ir-st-name-text", row.title));
        if (row.kind === "session") {
          const chev = icon(document, "chevron");
          chev.classList.add("ir-st-chevron");
          nameRow.append(chev);
        } else if (canDrill) {
          nameRow.append(icon(document, "filter"));
        }
        mainCell.append(nameRow);
        if (row.sub) mainCell.append(el("small", "ir-st-sub", row.sub));

        const amountCell = el("span", "ir-st-cell-num ir-st-amount");
        const compactInput = fmtTokens(row.totals.input);
        const exactInput = num(row.totals.input);
        amountCell.title = row.totals.input != null
          ? `${exactInput} tokens`
          : l("无输入回执", "No input receipts");
        const valSpan = el("span", "ir-st-amount-val", compactInput);
        if (row.totals.input == null) amountCell.dataset.dim = "true";
        amountCell.append(valSpan);
        const mark = el("span", "ir-st-mark");
        mark.setAttribute("aria-hidden", "true");
        const fill = el("i");
        fill.style.width = row.totals.input != null && row.totals.input > 0
          ? `${Math.max(3, (100 * row.totals.input) / maxRowInput)}%`
          : "0%";
        mark.append(fill);
        amountCell.append(mark);

        const rateCell = el("span", "ir-st-cell-num", rate(row.totals.rate));
        if (row.totals.rate == null) rateCell.dataset.dim = "true";
        else rateCell.title = l(
          `缓存读取 ${num(row.totals.cached)} ÷ 含缓存回执输入 ${num(row.totals.cacheInput)}`,
          `Cache read ${num(row.totals.cached)} / ${num(row.totals.cacheInput)} with cache counts`
        );

        const compactCell = el("span", "ir-st-cell-num ir-st-col-compact", num(row.events));
        if (!row.events) compactCell.dataset.dim = "true";

        if (canDrill) line.setAttribute("aria-description", [
          row.sub, `${l("输入", "Input")} ${exactInput}`, `${l("缓存命中", "Cache hit")} ${rate(row.totals.rate)}`,
          `${l("压缩", "Compactions")} ${num(row.events)}`
        ].filter(Boolean).join(" · "));
        line.replaceChildren(mainCell, amountCell, rateCell, compactCell);
        body.append(line);
      }
      table.append(body);
      tableFrag.append(table);
    }
    s.tableSlot.replaceChildren(tableFrag);

    if (focus) {
      page.querySelector(`[data-usage-focus="${cssEscape(focus)}"]`)?.focus({ preventScroll: true });
    } else if (activeInBody && !active.isConnected && bodyFocusKey) {
      page.querySelector(`[data-usage-focus="${cssEscape(bodyFocusKey)}"]`)?.focus({ preventScroll: true });
    }
  }

  return function sync(visible, language) {
    if (!visible) { if (scope) clear(); return; }
    const next = actions.scope(), nextId = JSON.stringify([next.environmentId, next.generation]);
    if (!scope || identity !== nextId) {
      clear();
      mountedConnected = page.isConnected;
      lang = language;
      if (lastEnvironment !== next.environmentId) {
        lastEnvironment = next.environmentId;
        period = "7"; archiveFilter = "all"; day = project = model = "";
        group = "session"; sortKey = "input"; sortDesc = true;
      }
      void openIndex(next);
    } else if (scope.sequence !== next.sequence || scope.partial !== next.partial || scope.localRecovery !== next.localRecovery) {
      lang = language;
      const prevActiveIds = scope.activeIds;
      acceptCatalog(next);
      const lostActive = prevActiveIds && [...prevActiveIds].some(id => !scope.activeIds.has(id));
      if (lostActive && typeof actions.readArchived === "function") void refreshArchived(next.environmentId);
      if (index.loaded && !paused && !controller && unreadCandidates().length) void start();
      else if (!controller) render();
    } else if (language !== lang) {
      lang = language;
      render(null, { force: true });
    }
  };
}

return { usageStats };
})();
modules["src/runtime/quota-settings.js"] = (() => {
const { control, element, icon, iconButton, tooltip } = modules["src/runtime/controls.js"];
const { locale } = modules["src/runtime/i18n.js"];
const { formatCredits, observed, resetTime } = modules["src/adapters/usage.mjs"];

// The Appearance page and settings dialog can render the same account independently.
const wakeupChanges = new WeakMap();

function quotaSettings(document, panel, actions, preferences, statusText, { openConnection, setResetTimes }) {
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const button = (text, run) => control(document, text, text, run);
  const plain = (tag, text) => { const node = el(tag, "", text); node.translate = false; return node; };
  const head = el("div", "ir-page-head"), copy = el("div", "ir-setting-copy");
  const intro = el("span", "ir-setting-hint");
  copy.append(el("h3", "", "账号额度"), intro);
  const refresh = button("刷新全部", () => refreshAccounts(visibleList));
  const refreshLabel = el("span");
  refresh.replaceChildren(icon(document, "refresh"), refreshLabel); head.append(copy, refresh);
  const toolbar = el("div", "ir-quota-tools"), filters = el("div", "ir-pills");
  filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "按提供方筛选");
  const resetOption = el("label", "ir-reset-option", "显示重置时间");
  const resets = control(document, "", "显示重置时间", () => setResetTimes(!settings.showQuotaResetTimes));
  resets.className = "ir-switch"; resets.setAttribute("role", "switch");
  resets.append(el("span")); resetOption.append(resets); toolbar.append(filters, resetOption);
  const list = el("div", "ir-accounts"), empty = el("div", "ir-setting-section ir-setting-row ir-quota-empty");
  const emptyCopy = el("div", "ir-setting-copy"), emptyTitle = el("span", "ir-setting-label"), emptyHint = el("span", "ir-setting-hint");
  const emptyAction = button("查看本机连接", () => {
    if (emptyAction.dataset.action === "connection") openConnection();
    else void check();
  });
  emptyCopy.append(emptyTitle, emptyHint); empty.append(emptyCopy, emptyAction);
  const figures = el("div", "ir-figures"), others = el("details", "ir-settings-drawer"), otherTitle = el("summary"), otherList = el("ul", "ir-other-list");
  const otherCount = el("small", "ir-note");
  otherTitle.append(el("strong", "", "其他提供方"), otherCount); others.append(otherTitle, otherList);
  panel.append(head, toolbar, empty, list, figures, others, el("h3", "ir-section-title", "显示偏好"), preferences);

  const source = el("details", "ir-settings-drawer ir-legacy-source"), summary = el("summary"), sourceState = el("small", "ir-note");
  source.hidden = true;
  summary.append(el("strong", "", "旧版 HTTP 配额源"), sourceState);
  const content = el("div", "ir-source-body"), reason = el("span", "ir-setting-hint");
  const sourceActions = el("div", "ir-source-actions");
  const retry = button("重新读取", () => writeSource({ retry: true }));
  const remove = button("移除来源", () => writeSource({ url: "" }));
  sourceActions.append(retry, remove);
  const sourceFeedback = el("output", "ir-note"); sourceFeedback.setAttribute("aria-live", "polite");
  content.append(el("span", "", "要迁移此来源，请在 T3 设置 → 智能体提供方中添加同一 HTTP 地址，确认读数后再移除旧来源。"), reason, sourceActions, sourceFeedback);
  source.append(summary, content); panel.append(source);
  let sourceBusy = false, checking, checkFailed = false;
  async function writeSource(body) {
    if (sourceBusy) return;
    sourceBusy = true; sourceFeedback.textContent = ""; update();
    try {
      await actions.source(body);
      sourceFeedback.textContent = body.url === "" ? "已移除来源" : "读取完成";
    } catch (error) {
      sourceFeedback.textContent = error.code === "source_read_failed" ? "读取失败，已保留地址。" : "操作未完成，请检查地址或本机连接。";
    } finally { sourceBusy = false; update(); }
  }
  function updateSource(status, data, accounts) {
    const upstream = status.source;
    source.hidden = !status.desktopWindow || data.differentEnvironment || !upstream?.origin;
    if (source.hidden) return;
    const available = status.daemon === "ready";
    const matched = accounts.filter(account => data.matched.includes(account.instanceId));
    let label, hint = "";
    if (upstream.state === "failed") label = "读取失败";
    else if (upstream.state !== "ready") label = "等待读取";
    else if (!data.generation || !accounts.length) { label = "等待可用账号"; hint = "服务可读取，待当前环境的账号就绪后匹配。"; }
    else if (!data.sourceRead) label = "正在匹配…";
    else if (!matched.length) { label = "尚未匹配实例"; hint = "请核对服务返回的 providerInstanceId 与 T3 实例标识。"; }
    else { label = "已匹配"; hint = matched.map(account => account.label).join(" · "); }
    sourceState.replaceChildren(document.createTextNode(label), plain("span", ` · ${new URL(upstream.origin).host}`));
    reason.translate = !(matched.length && label === "已匹配" && available);
    reason.textContent = available ? hint : "启动本机服务后可重试或移除旧来源。"; reason.hidden = !reason.textContent;
    retry.disabled = remove.disabled = sourceBusy || !available;
  }

  let active = false, filter = "", scope, visibleList = [], last, settings;
  const attempts = new Map(), articles = new Map(), filterButtons = new Map();
  if (!wakeupChanges.has(actions)) wakeupChanges.set(actions, { accounts: new Map(), panels: new Set() });
  const changes = wakeupChanges.get(actions);
  function redrawWakeup(id) { articles.get(id)?.wakeup.draw(); }
  async function check() {
    const target = scope;
    if (checking === target) return;
    checking = target; checkFailed = false; update();
    try { await actions.checkAccounts(); }
    catch { if (scope === target) checkFailed = true; }
    finally { if (checking === target) { checking = null; update(); } }
  }
  function refreshAccounts(accounts, automatic = false) {
    for (const account of accounts) {
      if (!account.refreshable || account.refreshing) continue;
      if (automatic) {
        if (!account.needsRefresh || !active) continue;
        const key = JSON.stringify([account.instanceId, account.quotaScope]);
        if (Date.now() < (attempts.get(key) ?? 0)) continue;
        attempts.set(key, Date.now() + 60000);
      }
      void actions.refreshQuota(account.instanceId, automatic, scope.id);
    }
  }
  function cell(reading, mode, origin) {
    const cell = el("td");
    if (!reading) { cell.textContent = "—"; cell.title = "此来源未提供这个窗口的额度"; return cell; }
    const value = mode === "used" ? 100 - reading.remaining : reading.remaining;
    const meter = el("div", "ir-account-meter"), track = el("span", "ir-account-track"), fill = el("i");
    meter.dataset.tone = reading.stale ? "stale" : reading.remaining <= 5 ? "critical" : reading.remaining <= 20 ? "low" : "normal";
    fill.style.width = `${value}%`; track.append(fill); track.setAttribute("aria-hidden", "true");
    meter.append(el("span", "", `${Number(value.toFixed(1))}%`), track); cell.append(meter);
    const countdown = settings.showQuotaResetTimes && resetTime(reading.resetsAt, Date.now());
    if (countdown) {
      const reset = el("time", "ir-account-reset");
      reset.dateTime = new Date(reading.resetsAt).toISOString();
      reset.setAttribute("aria-label", countdown === "等待重置" ? countdown : `距重置 ${countdown}`);
      reset.append(icon(document, "snooze"), document.createTextNode(countdown));
      reset.title = new Date(reading.resetsAt).toLocaleString(locale(document, settings.lang)); cell.append(reset);
    }
    if (reading.supplemental) { const tag = el("small", "ir-supplement", "补充来源"); tag.title = origin ?? ""; cell.append(tag); }
    return cell;
  }
  function appendResetCards(body, account) {
    const line = el("tr"), label = el("th", "", "额度重置卡"), count = el("td", "ir-reset-cards", `${account.resetCredits} 张`);
    label.scope = "row"; count.colSpan = 2; line.append(label, count); body.append(line);
    if (!settings.showQuotaResetTimes || account.resetCredits === 0) return;

    const detail = el("tr"), cell = el("td"), block = el("div", "ir-card-expiries");
    cell.colSpan = 3;
    const expiries = account.resetCreditExpiries ?? [];
    if (expiries.length) {
      const dates = el("ul"); dates.setAttribute("aria-label", "重置卡到期时间");
      const lang = locale(document, settings.lang);
      const dateFormat = new Intl.DateTimeFormat(lang, { year: "numeric", month: "short", day: "numeric" });
      const timeFormat = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
      for (const expires of expiries) {
        const item = el("li");
        if (expires === null) item.textContent = "永不过期";
        else {
          const date = new Date(expires), time = plain("time");
          time.dateTime = expires;
          time.append(el("span", "", dateFormat.format(date)), document.createTextNode(" "), el("span", "", timeFormat.format(date)));
          item.append(time);
        }
        dates.append(item);
      }
      block.append(el("span", "ir-expiry-heading", "到期时间"), dates);
    }
    const missing = account.resetCredits - expiries.length;
    if (missing > 0) block.append(el("small", "", `有 ${missing} 张未提供到期时间`));
    cell.append(block); detail.append(cell); body.append(detail);
  }
  function wakeupControls() {
    const box = el("details", "ir-wakeup"), title = el("summary");
    title.append(el("span", "ir-setting-label", "重置后激活额度窗口"), icon(document, "chevron"));
    const hint = el("p", "ir-setting-hint", "窗口到期后，会用该账号和模型池的额度，在同一条 Scratch 会话发送简短任务。两窗同时到期只发一次。会话已归档或删除时会新建。");
    const pools = el("div", "ir-wakeup-pools"), message = el("output", "ir-note");
    message.setAttribute("aria-live", "polite");
    box.append(title, hint, pools, message);
    let current, key;
    const views = new Map();
    const statusNames = { watching: "等待窗口到期", alreadyUsed: "窗口已由正常使用激活", submitted: "任务已发送，等待新的截止时间",
      confirmed: "已读到新的截止时间", uncertain: "发送结果待确认，本次不再重发" };
    const windowLabels = { week: "7 天", five: "5 小时" };
    function statusText(policy) {
      if (!policy.status) return "";
      const unstarted = Array.isArray(policy.unstarted) ? policy.unstarted.filter(key => policy[key]) : [];
      if (policy.status === "watching" && unstarted.length) {
        const active = ["week", "five"].filter(key => policy[key] && !unstarted.includes(key));
        if (!active.length) {
          return unstarted.length === 2 ? "7 天和 5 小时窗口尚未启动，发一次消息后开始计时"
            : `${windowLabels[unstarted[0]]}窗口尚未启动，发一次消息后开始计时`;
        }
        return `等待 ${windowLabels[active[0]]}窗口到期；${windowLabels[unstarted[0]]}窗口尚未启动，需先发一次消息`;
      }
      return statusNames[policy.status] ?? "";
    }
    for (const pool of ["gemini", "claude-gpt"]) {
      const group = el("fieldset"), caption = el("legend", "", pool === "gemini" ? "Gemini" : "Claude / GPT");
      const options = el("div", "ir-wakeup-options"), state = el("small", "ir-note");
      const buttons = {};
      for (const [window, label] of [["week", "7 天"], ["five", "5 小时"]]) {
        const line = el("label", "ir-reset-option"), toggle = control(document, "", label, () => saveWindow(pool, window));
        toggle.className = "ir-switch"; toggle.dataset.window = window; toggle.setAttribute("role", "switch");
        toggle.append(el("span")); line.append(el("span", "", label), toggle); options.append(line);
        buttons[window] = toggle;
      }
      group.dataset.pool = pool; group.append(caption, options, state); pools.append(group);
      views.set(pool, { group, state, buttons });
    }
    async function saveWindow(pool, window) {
      const policy = current?.wakeup?.[pool], previous = changes.accounts.get(key);
      if (!active || !box.isConnected || !policy || previous?.pending) return;
      const target = { environmentId: scope.id, generation: scope.generation, instanceId: current.instanceId,
        quotaScope: current.quotaScope, pool, window, enabled: !checked(policy, previous, pool, window) };
      const requestKey = key, change = { pending: target, confirmed: previous?.confirmed ?? [] };
      changes.accounts.set(requestKey, change);
      for (const redraw of changes.panels) redraw(target.instanceId);
      try {
        const saved = await actions.configureWakeup(target);
        if (saved?.instanceId === target.instanceId && saved.quotaScope === target.quotaScope && saved.wakeup?.[pool]?.[window] === target.enabled) {
          change.confirmed = change.confirmed.filter(item => item.pool !== pool || item.window !== window);
          change.confirmed.push(target);
        }
      } catch {
        change.error = "未保存，请刷新此账号后重试。";
      } finally {
        change.pending = null;
        const data = actions.accounts();
        const account = data.id === target.environmentId && data.generation === target.generation &&
          data.list.find(item => item.instanceId === target.instanceId && item.quotaScope === target.quotaScope);
        if (account) reconcile(requestKey, account);
        else changes.accounts.delete(requestKey);
        for (const redraw of changes.panels) redraw(target.instanceId);
      }
    }
    function reconcile(accountKey, account) {
      const change = changes.accounts.get(accountKey);
      if (!change) return;
      // A read issued before a write may still contain the old setting. Keep only
      // the acknowledged windows until this account's view reflects each change.
      change.confirmed = change.confirmed.filter(({ pool, window, enabled }) => account.wakeup?.[pool]?.[window] !== enabled);
      if (!change.pending && !change.error && !change.confirmed.length) changes.accounts.delete(accountKey);
    }
    function checked(policy, change, pool, window) {
      const target = change?.pending;
      if (target?.pool === pool && target.window === window) return target.enabled;
      const confirmed = change?.confirmed.find(item => item.pool === pool && item.window === window);
      return confirmed?.enabled ?? (policy[window] === true);
    }
    function sync(account) {
      const next = account && JSON.stringify([scope.id, scope.generation, account.instanceId, account.quotaScope]);
      if (key !== next) box.open = false;
      key = next; current = account;
      if (account) reconcile(key, account);
      draw();
    }
    function draw() {
      const change = changes.accounts.get(key);
      box.hidden = !current || !Object.keys(current.wakeup ?? {}).some(pool => views.has(pool));
      const feedback = change?.pending ? "正在保存…" : change?.error ?? "";
      if (message.dataset.feedback !== feedback) {
        message.dataset.feedback = feedback; message.textContent = feedback;
        message.dataset.warning = String(!!change?.error);
      }
      for (const [pool, { group, state, buttons }] of views) {
        const policy = current?.wakeup?.[pool];
        group.hidden = !policy;
        if (!policy) continue;
        const reading = current.pools.find(item => item.id === pool);
        for (const [window, toggle] of Object.entries(buttons)) {
          const saving = change?.pending?.pool === pool && change.pending.window === window;
          const enabled = checked(policy, change, pool, window);
          toggle.parentElement.hidden = !saving && !enabled && (!reading?.[window] || reading[window].supplemental);
          toggle.setAttribute("aria-checked", String(enabled));
          toggle.setAttribute("aria-disabled", String(!!change?.pending));
          toggle.setAttribute("aria-busy", String(saving));
        }
        state.textContent = statusText(policy);
        state.hidden = !state.textContent;
      }
    }
    return { box, sync, draw };
  }
  function syncArticle(account, index, mode, current, origin, canRefresh) {
    const id = account.instanceId;
    let view = articles.get(id);
    if (!view) {
      const article = el("article", "ir-account"), identity = el("div", "ir-account-identity");
      article.dataset.account = id;
      const mark = el("span", "ir-rel-mark"), name = plain("strong", account.label), currentTag = el("small", "ir-note", "当前会话");
      const stamp = el("small", "ir-account-stamp"), state = el("small", "ir-account-status");
      const read = iconButton(document, "refresh", `立即刷新 ${account.label}`, () => refreshAccounts(visibleList.filter(item => item.instanceId === id)));
      const copy = el("div", "ir-setting-copy"), title = el("div", "ir-account-name");
      title.append(name, currentTag); copy.append(title, state, stamp); identity.append(mark, copy, read);
      const table = el("table"), body = el("tbody"), headers = el("tr");
      for (const text of ["模型池", "5 小时", "周额度"]) {
        const heading = el("th", "", text); heading.scope = "col"; headers.append(heading);
      }
      table.createTHead().append(headers); table.append(body);
      const wakeup = wakeupControls();
      article.append(identity, table, wakeup.box); view = { article, mark, name, currentTag, stamp, state, read, body, table, wakeup }; articles.set(id, view);
    }
    if (list.children[index] !== view.article) list.insertBefore(view.article, list.children[index] ?? null);
    if (view.name.textContent !== account.label) {
      view.name.textContent = account.label;
      const refreshName = `立即刷新 ${account.label}`;
      view.read.setAttribute("aria-label", refreshName); tooltip(view.read, refreshName);
    }
    view.article.setAttribute("aria-label", account.label);
    view.mark.hidden = !["codex", "antigravity", "claude"].includes(account.brand);
    if (!view.mark.hidden) view.mark.dataset.brand = account.brand;
    view.currentTag.hidden = current !== id;
    view.read.hidden = !canRefresh || !account.refreshable; view.read.disabled = account.refreshing;
    view.read.setAttribute("aria-busy", String(account.refreshing));
    view.wakeup.sync(canRefresh && account.brand === "antigravity" && account.quotaScope ? account : null);
    view.table.hidden = account.status === "needsUsageAccess";
    const status = account.status === "needsUsageAccess" ? statusText(account.status) :
      account.refreshing ? "正在读取…" : account.refreshFailed ? "刷新失败" : account.stale ? "上次读数" :
      account.status === "idle" ? "待首次读取" : "";
    view.state.textContent = status; view.state.hidden = !status;
    view.state.dataset.warning = String(account.refreshFailed && !account.refreshing);
    const stamp = observed(account.checkedAt, account.stale && account.refreshFailed);
    view.stamp.textContent = stamp; view.stamp.hidden = !stamp; view.stamp.title = account.checkedAt ?? "";
    const suffix = mode === "used" ? "已用" : "剩余";
    view.table.tHead.rows[0].cells[1].textContent = `5 小时${suffix}`;
    view.table.tHead.rows[0].cells[2].textContent = `周额度${suffix}`;
    view.body.replaceChildren(...account.pools.map(pool => {
      const line = el("tr"), name = pool.id === "default" ? account.pools.length > 1 ? "账号级" : account.plan || "订阅" :
        pool.id === "claude-gpt" ? "Claude / GPT" : "Gemini";
      const th = el("th", "", name); th.scope = "row"; line.append(th, cell(pool.five, mode, origin), cell(pool.week, mode, origin));
      return line;
    }));
    if (account.resetCredits != null) appendResetCards(view.body, account);
    if (account.creditsBalance != null) {
      const balance = account.creditsBalance;
      const line = el("tr"), th = el("th", "", "可用点数"), td = el("td", "", formatCredits(balance));
      td.title = String(balance);
      th.scope = "row"; td.colSpan = 2; line.append(th, td); view.body.append(line);
    }
  }
  function update() {
    if (!active) return;
    const data = actions.accounts(), status = actions.status();
    if (!scope || scope.id !== data.id || scope.generation !== data.generation) {
      scope = { id: data.id, generation: data.generation }; filter = ""; attempts.clear(); sourceFeedback.textContent = "";
      checking = null; checkFailed = false;
    }
    const accounts = data.list.filter(item => !item.other), groups = [...new Set(accounts.map(item => item.group))];
    if (!groups.includes(filter)) filter = "";
    visibleList = accounts.filter(item => !filter || item.group === filter);
    const signature = JSON.stringify([data, status.desktopWindow, status.daemon, status.connection, status.source, settings.quotaMode, filter,
      settings.showQuotaResetTimes, locale(document, settings.lang), sourceBusy, !!checking, checkFailed, Math.floor(Date.now() / 60000)]);
    if (signature === last) return;
    last = signature;
    const desktop = status.desktopWindow, canRefresh = desktop && !!data.generation;
    intro.hidden = data.differentEnvironment;
    intro.textContent = desktop ? "使用当前 T3 环境已有的订阅登录，可跨会话查看。" : "额度来自当前 T3 站点。";
    for (const [id, node] of filterButtons) if (id && !groups.includes(id)) { node.remove(); filterButtons.delete(id); }
    for (const group of ["", ...groups]) {
      if (!filterButtons.has(group)) {
        const node = button(group || "全部", () => { filter = group; update(); });
        if (group) node.translate = false;
        filters.append(node); filterButtons.set(group, node);
      }
      filterButtons.get(group).setAttribute("aria-pressed", String(filter === group));
    }
    filters.hidden = groups.length < 2; toolbar.hidden = !accounts.length;
    resets.setAttribute("aria-checked", String(settings.showQuotaResetTimes));
    const refreshable = visibleList.filter(account => account.refreshable);
    refresh.hidden = !canRefresh || !refreshable.length; refresh.disabled = refreshable.every(account => account.refreshing);
    refresh.setAttribute("aria-busy", String(refreshable.some(account => account.refreshing)));
    const refreshText = refresh.disabled ? "刷新中…" : filter ? "刷新本组" : "刷新全部";
    refreshLabel.textContent = refreshText; refresh.setAttribute("aria-label", refreshText); refresh.title = refreshText;
    empty.hidden = !!accounts.length;
    const needsConnection = desktop && !data.generation && !data.differentEnvironment;
    const signIn = data.list.some(item => ["unauthenticated", "interactionRequired"].includes(item.status));
    emptyTitle.textContent = data.differentEnvironment ? "当前选择的是远端环境" : checkFailed ? "读取失败" : needsConnection ? "连接后即可读取账号额度" : statusText(data.state);
    emptyHint.textContent = data.differentEnvironment ? (desktop ? "请在对应机器的 IrisRail 查看远端额度。切回本机环境即可查看本机账号。" :
      "请在所选环境的 T3 站点查看账号额度。") : needsConnection ? "在本机连接中查看服务和配对状态。" :
      signIn ? "请在 T3 提供方设置中完成登录，然后重新检查。" : "";
    emptyHint.hidden = !emptyHint.textContent;
    const action = needsConnection ? "查看本机连接" : checking ? "正在读取…" : "重新检查";
    emptyAction.textContent = action; emptyAction.setAttribute("aria-label", action); emptyAction.title = action;
    emptyAction.dataset.action = needsConnection ? "connection" : "check"; emptyAction.disabled = !needsConnection && !!checking;
    emptyAction.hidden = data.differentEnvironment;
    for (const [id, view] of articles) if (!visibleList.some(account => account.instanceId === id)) { view.article.remove(); articles.delete(id); }
    visibleList.forEach((account, index) => syncArticle(account, index, settings.quotaMode, data.current, status.source?.origin, canRefresh));
    const low = visibleList.flatMap(account => account.pools.flatMap(pool => [pool.five, pool.week]))
      .filter(window => window && !window.stale && window.remaining <= 20).length;
    figures.hidden = !visibleList.length;
    figures.textContent = `${visibleList.length} 个账号实例 · ${low} 个低余量窗口`;
    figures.title = "按最近有效读数统计剩余额度不超过 20% 的窗口。";
    const other = data.list.filter(account => account.other); others.hidden = !other.length;
    otherCount.textContent = String(other.length);
    otherList.replaceChildren(...other.map(account => {
      const line = el("li"); line.append(plain("span", account.label), el("span", "ir-note",
        account.status === "disabled" ? "已停用" : statusText(account.status))); return line;
    }));
    updateSource(status, data, accounts);
    if (canRefresh) document.defaultView.queueMicrotask(() => { if (active && last === signature) refreshAccounts(visibleList, true); });
  }
  return (flags, visible) => {
    const opened = !active && visible;
    active = visible; settings = flags;
    if (!active) { changes.panels.delete(redrawWakeup); attempts.clear(); last = undefined; return; }
    changes.panels.add(redrawWakeup);
    update();
    if (opened) void check();
  };
}

return { quotaSettings };
})();
modules["src/runtime/settings.js"] = (() => {
const { element, control, icon, iconButton, shadowHost, featureLabels, loadValue, dragScrolling } = modules["src/runtime/controls.js"];
const { iconChoices, menuChoices, extensionChoices, menuDefaults, commandNames, selectedCommands } = modules["src/runtime/row-commands.js"];
const { reorderItems } = modules["src/adapters/order.mjs"];
const { translateSurface } = modules["src/runtime/i18n.js"];
const { updateSettings } = modules["src/runtime/update-settings.js"];
const { activationControl, appearanceColumn } = modules["src/runtime/activation.js"];
const { usageStats } = modules["src/runtime/usage-analysis-stats.js"];
const { quotaSettings } = modules["src/runtime/quota-settings.js"];
const { appearanceControl, appearanceDefaults, normalizeAppearance } = modules["src/runtime/sidebar-appearance.js"];
const { version } = modules["src/version.mjs"];

const storageKey = "irisrail.settings.v1";
const defaultIcons = ["archive", "unread", "branch"];
const rowActionDefaults = { order: true, extendMenu: true };
const basic = { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, true])), ...rowActionDefaults,
  context: false, notify: false, composerSubtasks: false };
const withIdleFlags = flags => ({ ...flags, duration: flags.idleTime === "duration", hideNativeTimestamp: flags.idleTime === "hidden" });
const presets = {
  "完整增强": { ...basic, idleTime: "duration" },
  "专注极简": { ...basic, actions: false, order: false, extendMenu: false, idleTime: "relative", cache: false, tps: false },
  "静默省电": { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, false])),
    ...rowActionDefaults, order: false, extendMenu: false, idleTime: "relative" }
};
const presetHints = {
  "完整增强": "额度、测速、缓存与侧栏操作",
  "专注极简": "保留额度、会话状态与关联聊天",
  "静默省电": "收起增强功能，暂停实时采样"
};
function normalizeChoices(settings) {
  normalizeAppearance(settings);
  settings.preset = Object.keys(presets).find(name =>
    Object.entries(presets[name]).every(([key, flag]) => settings[key] === flag)) ?? "自定义";
  settings.powerSave = settings.preset === "静默省电";
  settings.rowIcons = selectedCommands(Array.isArray(settings.rowIcons) ? settings.rowIcons : defaultIcons, iconChoices, 3);
  settings.menuActions = selectedCommands(Array.isArray(settings.menuActions) ? settings.menuActions : menuDefaults, menuChoices);
  const saved = Array.isArray(settings.menuLayout) ? settings.menuLayout : menuChoices;
  const layout = selectedCommands([...saved, ...menuChoices], menuChoices);
  const icons = settings.rowIcons, menu = settings.menuActions.filter(id => !icons.includes(id));
  let nextIcon = 0, nextMenu = 0;
  settings.menuLayout = layout.map(id => icons.includes(id) ? icons[nextIcon++] : menu.includes(id) ? menu[nextMenu++] : id);
  settings.menuActions = settings.menuLayout.filter(id => settings.menuActions.includes(id));
  return settings;
}
function settingsStore(storage) {
  const read = () => {
    const stored = loadValue(storage, storageKey, null);
    const { turnProgress, turnFold, hideLocalMachine, ...saved } = stored ?? {};
    const preset = presets[saved.preset] ?? presets["完整增强"];
    const result = { ...preset, quotaMode: "remaining", quotaWindow: "primary", externalBrowser: true, showQuotaResetTimes: true, replyUsage: false, lang: "auto",
      autoHistory: false, projectHeaderHighlight: false,
      scheduledArchiveGuard: false, multiEnvSupport: false, batchRecovery: false, ...appearanceDefaults,
      rowIcons: defaultIcons, menuActions: menuDefaults, menuLayout: null };
    for (const key of [...Object.keys(result), "preset"]) if (Object.hasOwn(saved, key)) result[key] = saved[key];
    if (!Object.hasOwn(saved, "rowStripe") && typeof saved.status === "boolean") result.rowStripe = saved.status;
    if (Object.hasOwn(presets, saved.preset)) result.composerSubtasks = preset.composerSubtasks;
    if (!Array.isArray(saved.menuActions) && Array.isArray(saved.nativeShortcuts)) result.menuActions = [...extensionChoices, ...saved.nativeShortcuts];
    if (stored && !Object.hasOwn(saved, "idleTime")) {
      result.idleTime = saved.duration === true ? "duration" : saved.hideNativeTimestamp === true ? "hidden" : "relative";
    }
    if (stored && !Object.hasOwn(saved, "rowIcons")) {
      result.rowIcons = defaultIcons.filter(id => (id !== "archive" || saved.rowArchive !== false) && (id !== "unread" || saved.rowUnread !== false));
      if (saved.actions === false && !Object.hasOwn(saved, "extendMenu")) { result.extendMenu = false; result.order = false; }
    }
    normalizeChoices(result);
    if (["mutedSchedules", "relationPlacement", "exportMarkdown", "rowArchive", "rowUnread", "subagentExpand", "fiveBudget", "weekBudget", "tpm", "inbox"].some(key => Object.hasOwn(saved, key))) {
      storage.setItem(storageKey, JSON.stringify(result));
    } else if (turnProgress !== undefined || turnFold !== undefined || hideLocalMachine !== undefined) {
      storage.setItem(storageKey, JSON.stringify(saved));
    }
    return withIdleFlags(result);
  };
  let value = read();
  const listeners = new Set();
  function publish(next) { value = next; for (const callback of listeners) callback(value); }
  function set(patch) {
    const { duration, hideNativeTimestamp, ...fields } = patch;
    const next = { ...read(), ...fields };
    if (!Object.hasOwn(fields, "idleTime")) {
      if (duration === true) next.idleTime = "duration";
      else if (hideNativeTimestamp === true) next.idleTime = "hidden";
      else if ((duration === false && next.idleTime === "duration") ||
          (hideNativeTimestamp === false && next.idleTime === "hidden")) next.idleTime = "relative";
    }
    const { duration: derivedDuration, hideNativeTimestamp: derivedHidden, ...saved } = withIdleFlags(normalizeChoices(next));
    storage.setItem(storageKey, JSON.stringify(saved));
    publish({ ...saved, duration: derivedDuration, hideNativeTimestamp: derivedHidden });
  }
  return { get: () => value, set, reload: () => publish(read()), listen: callback => listeners.add(callback),
    preset(name) { if (Object.hasOwn(presets, name)) set(presets[name]); },
    label: () => value.preset
  };
}

function choiceGroup(document, label, options, choose, role = "radiogroup") {
  const group = element(document, "div", role === "tablist" ? "ir-tabs" : "ir-pills");
  group.setAttribute("role", role); group.setAttribute("aria-label", label);
  const buttons = options.map(([value, text], index) => {
    const button = control(document, text, text, () => choose(value));
    button.setAttribute("role", role === "tablist" ? "tab" : "radio");
    button.addEventListener("keydown", event => {
      const next = { ArrowLeft: (index + options.length - 1) % options.length, ArrowRight: (index + 1) % options.length,
        Home: 0, End: options.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault(); event.stopPropagation(); buttons[next].focus(); choose(options[next][0]);
    });
    group.append(button);
    return button;
  });
  return { group, buttons, sync(value) {
    const selected = options.findIndex(([id]) => id === value);
    buttons.forEach((button, index) => {
      button.setAttribute(role === "tablist" ? "aria-selected" : "aria-checked", String(index === selected));
      button.tabIndex = index === (selected < 0 ? 0 : selected) ? 0 : -1;
    });
  } };
}
const tabs = ["输入框", "会话栏", "套餐配额", "用量统计", "本机连接", "隐私与维护"];
const statsTab = tabs.indexOf("用量统计"), connectionTab = tabs.indexOf("本机连接"), privacyTab = tabs.indexOf("隐私与维护");

function bindPickOrdering(grid, move) {
  let press, landing, suppressClick = false;
  const sortable = 'button[aria-pressed="true"]:enabled';
  const page = grid.ownerDocument.defaultView;
  function reset() {
    landing?.cancel(); landing = null;
    if (!press) return;
    const { button, pointer, cells, scroll } = press;
    press = null;
    scroll?.stop();
    if (scroll) {
      page.removeEventListener("blur", reset);
      for (const cell of cells) cell.style.removeProperty("order");
      button.style.removeProperty("translate");
      delete button.dataset.dragging;
    }
    if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
  }
  function place(event) {
    const { button, cells, from } = press, box = grid.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    let to = from;
    if (x >= 0 && x <= box.width && y >= 0 && y <= box.height) {
      let nearest = Infinity;
      for (const [index, cell] of press.order.entries()) {
        const dx = x - cell.offsetLeft - cell.offsetWidth / 2, dy = y - cell.offsetTop - cell.offsetHeight / 2;
        const distance = dx * dx + dy * dy;
        if (distance < nearest) { nearest = distance; to = index; }
      }
    }
    if (to !== press.to) {
      press.to = to;
      press.order = reorderItems(cells, from, to);
      press.order.forEach((cell, index) => { cell.style.order = index; });
    }
    const slot = button.parentElement.getBoundingClientRect();
    button.style.translate = `${event.clientX - slot.left - press.grabX}px ${event.clientY - slot.top - press.grabY}px`;
  }
  grid.addEventListener("pointerdown", event => {
    if (press || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const button = event.target.closest(sortable);
    if (!button) return;
    reset();
    const cells = [...grid.children], from = cells.indexOf(button.parentElement), box = button.getBoundingClientRect();
    press = { button, pointer: event.pointerId, cells, order: cells, from, to: from, x: event.clientX, y: event.clientY,
      grabX: event.clientX - box.left, grabY: event.clientY - box.top };
    button.setPointerCapture(event.pointerId);
  });
  grid.addEventListener("pointermove", event => {
    if (press?.pointer !== event.pointerId) return;
    if (!press.scroll) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
      suppressClick = true;
      press.button.dataset.dragging = "";
      press.scroll = dragScrolling(grid, place, { range: grid });
      page.addEventListener("blur", reset);
    }
    place(event); press.scroll.move(event);
  });
  grid.addEventListener("pointerup", event => {
    if (press?.pointer !== event.pointerId) return;
    if (press.scroll) place(event);
    const { button, cells, from, to } = press;
    const lifted = press.scroll && button.getBoundingClientRect();
    reset();
    if (to !== from) move(button.dataset.pick, cells[to].firstElementChild.dataset.pick);
    if (lifted && !page.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const slot = button.parentElement.getBoundingClientRect(), dx = lifted.left - slot.left, dy = lifted.top - slot.top;
      if (Math.hypot(dx, dy) > .5) {
        const animation = button.animate({ translate: [`${dx}px ${dy}px`, "0px 0px"], zIndex: ["2", "2"] },
          { duration: 130, easing: "cubic-bezier(.2,.8,.25,1)" });
        landing = animation;
        animation.onfinish = () => { if (landing === animation) landing = null; };
      }
    }
  });
  for (const type of ["pointercancel", "lostpointercapture"]) grid.addEventListener(type, event => {
    if (press?.pointer === event.pointerId) reset();
  });
  grid.addEventListener("click", event => {
    if (suppressClick && event.detail) { event.stopImmediatePropagation(); event.preventDefault(); }
    suppressClick = false;
  }, true);
  grid.addEventListener("keydown", event => {
    if (event.key === "Escape" && press) { event.preventDefault(); event.stopPropagation(); reset(); return; }
    const button = event.target.closest(sortable);
    if (!button || !event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const buttons = [...grid.querySelectorAll(sortable)], next = buttons[buttons.indexOf(button) + (event.key === "ArrowLeft" ? -1 : 1)];
    if (next) move(button.dataset.pick, next.dataset.pick);
  });
  return reset;
}
const hints = {
  externalBrowser: "右击消息中的 HTML 文件或右栏的网页、HTML 标签，可用系统默认浏览器打开。",
  hud: "在模型选择器旁查看当前会话的用量。", quota: "跟随当前账号与模型，显示套餐的可用额度。", context: "圆环表示本轮上下文已占用的比例。",
  tps: "输入框显示当前速率，点开明细可看均值。", cache: "显示累计输入中从缓存读取的比例。",
  autoHistory: "打开会话后自动逐页加载早期轮次。较长的会话可能需要一些时间。",
  replyUsage: "点击原生时间旁的用量，查看本轮主模型的回执。",
  sideUsage: "在右栏显示当前侧聊或子任务的上下文、账号额度和缓存命中率。",
  subagents: "从父会话查看委派任务的结果、聊天分支与侧聊。",
  subtaskStripe: "标出待审批、运行中和有未读结果的子任务。",
  subtaskTint: "沿子任务行显示渐变，可与亮条同时开启。",
  sideChatUnread: "侧聊有新回复时显示圆点，读到该回复后消失。",
  sideChatColors: "侧聊与分支有状态时，沿用子任务的底色和亮条设置。",
  composerSubtasks: "有子任务时，最多预览两条待处理或运行中的任务，其余收起。",
  status: "用淡色背景区分运行、等待和完成的会话。",
  rowStripe: "沿会话行左侧显示状态色条。",
  projectHeaderHighlight: "为项目名添加底色。收起时颜色更淡。",
  extendMenu: "保留 T3 全部菜单项，并在末尾加入适用于这条会话的 IrisRail 操作。",
  order: "拖动左侧短条或按 Alt＋↑ / ↓ 可调整组内顺序。在配对桌面版，可拖到置顶区，或拖回原项目取消置顶。展开的子任务和侧聊随会话一起移动。",
  scheduledArchiveGuard: "归档绑定了定时任务的会话前弹窗确认，提醒归档会阻断定时投递，建议改用暂缓。",
  multiEnvSupport: "为跨环境子任务与关联聊天显示所属环境标签，并在切换到远端环境时回退显示该环境的官方限额。",
  batchRecovery: "侧栏显示已配对的本机环境且有至少 2 个可恢复的顶层失败会话时，在顶部显示入口，可检查详情后批量恢复。",
  notify: "窗口在后台时，提醒审批、提问、需你处理的后台任务、失败和普通会话完成。定时任务成功完成时保持静默。"
};
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "已停用",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示",
  proxy: "自定义网关", unverified: "等待账号设置", unauthenticated: "未登录", interactionRequired: "需登录验证",
  idle: "等待读取", loading: "正在读取", pendingVerification: "额度待确认", reconnecting: "正在重连本机 T3",
  pairingRequired: "此 T3 环境需要配对", externalUsage: "请查看官方用量", noSource: "当前来源未提供额度",
  needsUsageAccess: "请在 T3 设置 → 智能体提供方 → 用量访问中允许此实例读取用量。" };

const proxyQuotaNote = "通过代理网关接入，不计入官方订阅限额";
function quotaStatusText(status) { return stateText[status] ?? stateText.noSource; }

function settingsCard(document, store, actions, prefix, foreground) {
  const card = element(document, "section", "ir-settings"), body = element(document, "div", "ir-settings-body");
  const head = element(document, "div", "ir-settings-head");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"), element(document, "span", "ir-version", `v${version}`));
  const languages = [["auto", "Auto"], ["zh", "中文"], ["en", "EN"]];
  const language = choiceGroup(document, "语言", languages, lang => store.set({ lang }));
  language.group.classList.add("ir-language");
  language.buttons.forEach((button, index) => {
    button.dataset.lang = languages[index][0];
    const name = element(document, "span", "", languages[index][1]);
    name.translate = false;
    button.replaceChildren(name);
    button.title = ["跟随 T3 语言", "中文", "English"][index];
    button.setAttribute("aria-label", button.title);
  });
  const top = element(document, "header", "ir-settings-top");
  top.append(head, language.group);
  const preset = element(document, "label", "ir-preset");
  const presetField = element(document, "span", "ir-preset-field"), currentPreset = element(document, "span");
  currentPreset.setAttribute("aria-hidden", "true");
  const selectPreset = element(document, "select");
  selectPreset.setAttribute("aria-label", "场景预设");
  for (const [name, hint] of Object.entries(presetHints)) {
    const option = element(document, "option", "", `${name} · ${hint}`);
    option.value = name; selectPreset.append(option);
  }
  const custom = element(document, "option", "", "自定义");
  custom.value = "自定义"; custom.disabled = true; selectPreset.append(custom);
  selectPreset.addEventListener("change", () => store.preset(selectPreset.value));
  const arrow = icon(document, "chevron"); arrow.setAttribute("aria-hidden", "true");
  presetField.append(currentPreset, arrow, selectPreset);
  preset.append(element(document, "span", "", "场景预设"), presetField);
  const use = (key, value) => store.set({ [key]: value });
  const panels = tabs.map((tab, index) => {
    const panel = element(document, "div", "ir-group");
    panel.classList.add("ir-settings-page");
    if (prefix === "ir-modal") panel.tabIndex = -1;
    panel.id = `${prefix}-panel-${index}`; panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", `${prefix}-tab-${index}`);
    return panel;
  });
  const tabBar = choiceGroup(document, "IrisRail 设置分类", tabs.map((name, index) => [index, name]), select, "tablist");
  let cancelPick;
  tabBar.buttons.forEach((button, index) => {
    button.id = `${prefix}-tab-${index}`; button.setAttribute("aria-controls", panels[index].id);
  });
  function select(index) {
    if (index !== 1) cancelPick?.();
    if (index === statsTab) top.insertBefore(preset, language.group);
    else if (preset.parentElement === top) body.prepend(preset);
    tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; });
    sync();
  }
  const syncers = [];
  function settingRow(parent, label, hint, widget) {
    const line = element(document, "div", "ir-setting-row");
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", label), element(document, "span", "ir-setting-hint", hint));
    line.append(copy, widget); parent.append(line);
    return line;
  }
  function feature(parent, key, label = featureLabels[key]) {
    const toggle = control(document, "", label, () => {
      const value = !store.get()[key];
      use(key, value);
      if (key === "notify" && value) actions.enableNotifications();
    });
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.dataset.setting = key;
    toggle.append(element(document, "span")); settingRow(parent, label, hints[key], toggle);
    syncers.push(flags => toggle.setAttribute("aria-checked", String(flags[key])));
    return toggle;
  }
  function section(panel, title) {
    const group = element(document, "section", "ir-setting-section");
    group.setAttribute("aria-label", title);
    panel.append(element(document, "h3", "ir-section-title", title), group);
    return group;
  }
  const mainInput = section(panels[0], "主输入框");
  for (const key of ["hud", "context", "quota", "cache", "tps"]) feature(mainInput, key);
  feature(section(panels[0], "回答下方"), "replyUsage", "显示本轮 token 用量");
  const turnDetails = section(panels[0], "会话过程");
  feature(turnDetails, "autoHistory", "自动加载更早的轮次");
  if (actions.status().desktopWindow) feature(section(panels[0], "HTML 文件与浏览器标签"), "externalBrowser", "在系统浏览器中打开");
  feature(section(panels[0], "输入框上方"), "composerSubtasks");
  const sideUsageToggle = feature(section(panels[0], "右栏输入框"), "sideUsage");
  function focusSideUsage() {
    select(0);
    sideUsageToggle.focus({ preventScroll: true });
    sideUsageToggle.closest(".ir-setting-row").scrollIntoView({ block: "nearest" });
  }
  const appearance = section(panels[1], "会话行");
  for (const key of ["rowStripe", "status"]) {
    feature(appearance, key);
    appearanceControl(appearance, key, store, actions.previewAppearance, syncers);
  }
  feature(appearance, "order", "拖动调整顺序");
  feature(appearance, "projectHeaderHighlight", "突出显示项目标题");
  appearanceControl(appearance, "projectHeaderHighlight", store, actions.previewAppearance, syncers);
  const rowActions = section(panels[1], "行尾与右键");
  const rowMode = choiceGroup(document, "行尾入口", [[false, "隐藏"], [true, "图标＋⋯"]], value => use("actions", value));
  settingRow(rowActions, "行尾入口", "指向或聚焦会话时显示快捷操作。", rowMode.group);
  const sub = element(document, "div", "ir-sub-settings");
  rowActions.append(sub);
  let scope = "rowIcons";
  const picker = choiceGroup(document, "快捷操作设置", [["rowIcons", "快捷图标"], ["menuActions", "⋯ 菜单"]],
    value => { scope = value; updatePicks(store.get()); });
  const counter = element(document, "output"), bar = element(document, "div", "ir-pick-bar");
  counter.setAttribute("aria-label", "已选");
  bar.append(picker.group, counter);
  const hint = element(document, "div", "ir-pick-hint", "点击选择操作。拖动已选项到任意格子排序，也可按 Alt＋← / →。");
  const choices = element(document, "div", "ir-quick-picks");
  choices.setAttribute("role", "group");
  cancelPick = bindPickOrdering(choices, (from, to) => {
    const flags = store.get(), layout = flags.menuLayout;
    const ordered = reorderItems(layout, layout.indexOf(from), layout.indexOf(to));
    store.set({ menuLayout: ordered, rowIcons: ordered.filter(id => flags.rowIcons.includes(id)),
      menuActions: ordered.filter(id => flags.menuActions.includes(id)) });
  });
  const buttons = new Map(menuChoices.map(id => {
    const button = control(document, "", commandNames[id], () => {
      const flags = store.get(), selected = flags[scope];
      if (button.disabled) return;
      if (selected.includes(id)) use(scope, selected.filter(name => name !== id));
      else use(scope, flags.menuLayout.filter(name => name === id || selected.includes(name)));
    });
    const cell = element(document, "div", "ir-pick-cell"), grip = icon(document, "grip");
    grip.classList.add("ir-pick-grip");
    button.append(icon(document, id === "delete" ? "trash" : id), element(document, "span", "", commandNames[id]), grip);
    button.dataset.pick = id; cell.append(button); choices.append(cell);
    return [id, button];
  }));
  let previousPicks;
  function updatePicks(flags) {
    const signature = JSON.stringify([scope, flags.actions, flags.rowIcons, flags.menuActions, flags.menuLayout]);
    if (previousPicks === signature) return;
    cancelPick();
    previousPicks = signature;
    rowMode.sync(flags.actions); sub.hidden = !flags.actions; picker.sync(scope);
    const direct = scope === "rowIcons", selected = flags[scope];
    choices.setAttribute("aria-label", direct ? "快捷图标" : "⋯ 菜单");
    counter.value = direct ? `${selected.length} / 3` : String(selected.filter(id => !flags.rowIcons.includes(id)).length);
    const focus = choices.getRootNode().activeElement;
    for (const [index, id] of flags.menuLayout.entries()) {
      const button = buttons.get(id), cell = button.parentElement;
      if (choices.children[index] !== cell) choices.insertBefore(cell, choices.children[index]);
      const occupied = !direct && flags.rowIcons.includes(id);
      const menuOnly = direct && !iconChoices.includes(id);
      const chosen = !occupied && selected.includes(id);
      button.setAttribute("aria-pressed", String(chosen));
      if (chosen) button.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
      else button.removeAttribute("aria-keyshortcuts");
      button.disabled = occupied || menuOnly || (direct && !chosen && selected.length >= 3);
      button.title = menuOnly ? "仅可加入 ⋯ 菜单" : occupied ? "已设为快捷图标" : commandNames[id];
    }
    if (choices.contains(focus) && focus !== choices.getRootNode().activeElement) focus.focus({ preventScroll: true });
  }
  sub.append(bar, hint, choices);
  syncers.push(updatePicks);
  feature(rowActions, "extendMenu", "追加 IrisRail 操作");
  feature(rowActions, "scheduledArchiveGuard", "归档定时任务前提醒");
  const related = section(panels[1], "子任务与关联聊天");
  related.classList.add("ir-related-settings");
  feature(related, "subagents");
  for (const key of ["subtaskStripe", "subtaskTint"]) {
    feature(related, key);
    appearanceControl(related, key, store, actions.previewAppearance, syncers);
  }
  const sideColorRow = feature(related, "sideChatColors", "侧聊与分支也显示状态色").closest(".ir-setting-row");
  syncers.push(flags => {
    sideColorRow.hidden = !flags.subagents || (!flags.subtaskTint && !flags.subtaskStripe);
  });
  feature(related, "sideChatUnread");
  const batchRecovery = section(panels[1], "失败恢复");
  feature(batchRecovery, "batchRecovery", "侧栏失败聚合与批量恢复");
  const multiEnv = section(panels[1], "多环境");
  feature(multiEnv, "multiEnvSupport", "多环境侧栏标签与远端额度");
  const notifications = section(panels[1], "通知");
  feature(notifications, "notify");
  const idleTime = choiceGroup(document, "静息会话时间", [
    ["duration", "上次运行总耗时"], ["relative", "默认相对时间"], ["hidden", "隐藏"]
  ], value => use("idleTime", value));
  settingRow(appearance, "静息会话时间", "T3 继续显示运行中计时与未读徽章。", idleTime.group);
  syncers.push(flags => idleTime.sync(flags.idleTime));
  const mode = choiceGroup(document, "百分比显示方式", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  const display = element(document, "div", "ir-setting-section");
  settingRow(display, "百分比显示方式", "用于账号总览、输入框底栏和用量明细。", mode.group);
  syncers.push(flags => mode.sync(flags.quotaMode));
  const windows = choiceGroup(document, "底栏限额周期", [["both", "5h + 周"], ["primary", "仅周限额"],
    ["urgent", "自动预警"]], value => use("quotaWindow", value));
  settingRow(display, "底栏限额周期", "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。", windows.group);
  syncers.push(flags => { windows.sync(flags.quotaWindow); language.sync(flags.lang); });
  const quota = quotaSettings(document, panels[2], actions, display, quotaStatusText, {
    openConnection: () => select(connectionTab),
    setResetTimes: showQuotaResetTimes => store.set({ showQuotaResetTimes })
  });
  const statsButton = tabBar.buttons[statsTab];
  statsButton.translate = false;
  const syncUsage = usageStats(document, panels[statsTab], {
    ...actions.usage,
    inspect(options) {
      actions.usage.inspect({ ...options, settingsCard:card });
    }
  });
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const connectionTitle = el("strong", "ir-service-state"), connectionHint = el("span", "ir-setting-hint");
  const connectionCopy = el("div", "ir-setting-copy"), connectionRow = el("div", "ir-setting-row");
  const install = el("div", "ir-enable-steps");
  install.append(el("p", "ir-setting-hint", "在这台 Mac 的 IrisRail 项目目录运行以下命令。若 T3 提示重新打开，请先保存工作。"),
    el("code", "", "node bin/irisrail.mjs enable"));
  install.hidden = true;
  const message = element(document, "output", "ir-feedback"); message.setAttribute("aria-live", "polite");
  let pairing = false;
  const pair = control(document, "连接本机 T3", "连接本机 T3", async () => {
    if (!actions.hostConnected()) { install.hidden = !install.hidden; return; }
    pairing = pair.disabled = true;
    sync();
    try { await actions.pair(); message.textContent = "已完成本机配对"; } catch (error) { message.textContent = error.message; }
    finally { pairing = false; sync(); }
  });
  connectionCopy.append(connectionTitle, connectionHint); connectionRow.append(connectionCopy, pair);
  const connectionBox = el("div", "ir-setting-section"); connectionBox.append(connectionRow, install, message);
  const diagnostics = el("section", "ir-pairing"), fields = el("dl");
  diagnostics.append(el("h3", "ir-section-title", "连接诊断"), fields);
  const diagnosticValues = ["IrisRail 本机服务", "T3 桌面窗口", "IrisRail 的本机配对", "T3 网络直连范围"].map(label => {
    const field = el("div", "ir-audit-field"), value = el("dd", "ir-audit-value");
    field.append(el("dt", "", label), value); fields.append(field); return value;
  });
  const networkHint = el("dd", "ir-setting-hint"); fields.lastChild.append(networkHint);
  panels[connectionTab].classList.add("ir-connection");
  panels[connectionTab].append(el("h3", "ir-section-title", "本机连接"), connectionBox, diagnostics);
  const activation = activationControl(document, true, actions.setActivation);
  panels[connectionTab].append(activation);
  const privacyState = el("div", "ir-setting-section"), privacyControls = el("div", "ir-setting-section");
  const privacyReason = el("span", "ir-setting-label"), privacyHint = el("span", "ir-setting-hint"), privacyCopy = el("div", "ir-setting-copy");
  const privacyAction = control(document, "查看本机连接", "查看本机连接", () => select(connectionTab));
  privacyCopy.append(privacyReason, privacyHint);
  const privacyRow = el("div", "ir-setting-row"); privacyRow.append(privacyCopy, privacyAction); privacyState.append(privacyRow);
  panels[privacyTab].append(el("h3", "ir-section-title", "隐私与维护"), privacyState, privacyControls);
  const updates = updateSettings(document, panels[privacyTab], prefix, actions.pluginUpdates, () => store.get().lang);
  const grants = el("span", "ir-grant-count");
  const access = control(document, "在 T3 查看授权", "在 T3 查看授权", async () => {
    const dialog = card.closest("dialog[open]");
    try { await actions.openAccess(); dialog?.close(); }
    catch { actions.notify("未能打开 T3 的授权列表", null, dialog); }
  });
  const grantRow = settingRow(privacyControls, "外部访问授权", "", access);
  grantRow.querySelector(".ir-setting-label").append(grants);
  const grantHint = grantRow.querySelector(".ir-setting-hint");
  const hostMessage = el("div", "ir-host-callout"), hostText = el("output");
  hostText.setAttribute("aria-live", "polite");
  const retryHost = control(document, "重新读取", "重新读取本机设置", () => inspectHost());
  hostMessage.append(hostText, retryHost);
  hostMessage.hidden = true;
  let host, hostBusy = false, connected, inspected, networkOnly, epoch = 0, networkRequest;
  function showHostMessage(row, message, tone, retry = false) {
    row.append(hostMessage);
    hostMessage.hidden = false;
    hostMessage.dataset.tone = tone;
    hostText.textContent = message;
    retryHost.hidden = !retry;
  }
  async function inspectHost(body, feedbackRow = grantRow) {
    if (hostBusy || !actions.hostConnected()) return;
    hostBusy = true;
    const revision = epoch;
    hostMessage.hidden = true;
    sync();
    try {
      const result = await actions.hostPrivacy(body);
      if (revision !== epoch) return;
      host = result;
    } catch (error) {
      if (revision !== epoch) return;
      if (!body) host = null;
      const message = error.code === "host_settings_changed"
        ? "宿主设置刚刚发生变化，请重试" : "宿主状态暂不可用";
      showHostMessage(feedbackRow, message, "warning", true);
    } finally { if (revision === epoch) { hostBusy = false; sync(); } }
  }
  const telemetryLabel = "拦截 T3 遥测上报";
  const telemetry = control(document, "", telemetryLabel, () => inspectHost({ blockTelemetry: !host.blockTelemetry }, telemetryRow));
  telemetry.className = "ir-switch"; telemetry.setAttribute("role", "switch");
  telemetry.append(element(document, "span"));
  const telemetryRow = settingRow(privacyControls, telemetryLabel, "拦截已接入窗口的 T3 遥测，并为后续启动关闭遥测。模型请求仍发往所选提供方。", telemetry);
  syncers.push(() => {
    telemetry.disabled = hostBusy || !actions.hostConnected() || !host;
    telemetry.setAttribute("aria-checked", String(host?.blockTelemetry === true));
  });
  function syncHostControls() {
    const next = actions.hostConnected();
    if (connected !== next) {
      connected = next; epoch++; host = networkOnly = networkRequest = inspected = null;
      hostBusy = false; hostMessage.hidden = true; message.textContent = "";
    }
    const count = host?.externalPairs;
    grants.textContent = count == null ? hostBusy ? "正在读取…" : "暂时无法读取" : count ? `${count} 条有效授权` : "未发现有效记录";
    grantHint.textContent = count == null ? "可在 T3 查看客户端及其权限。" : count ?
      "这些客户端仍可按已授予的权限连接，例如查看对话。可在 T3 核对或撤销。" : "仅统计 T3 记为网络地址的有效授权。完整列表可在 T3 查看。";
    grants.title = "按有效授权记录计数。同一设备可有多条记录，也可能离线。";
  }
  body.append(preset, tabBar.group, ...panels); card.append(top, body);
  function sync() {
    const flags = store.get(), status = actions.status();
    const visible = !document.hidden && card.isConnected && foreground();
    if (currentPreset.dataset.value !== flags.preset) {
      currentPreset.dataset.value = flags.preset;
      currentPreset.textContent = flags.preset;
      selectPreset.value = flags.preset;
      custom.hidden = flags.preset !== custom.value;
    }
    for (const callback of syncers) callback(flags);
    const usageLanguage = actions.usage.lang(), statsName = usageLanguage === "en" ? "Usage statistics" : "用量统计";
    if (statsButton.textContent !== statsName) { statsButton.textContent = statsButton.title = statsName; statsButton.setAttribute("aria-label", statsName); }
    syncUsage(visible && !panels[statsTab].hidden, usageLanguage);
    quota(flags, visible && !panels[2].hidden);
    if (!visible || (panels[connectionTab].hidden && panels[privacyTab].hidden)) { inspected = null; return; }
    if (!panels[privacyTab].hidden) updates.sync();
    syncHostControls();
    const web = !status.desktopWindow, online = status.daemon === "ready", paired = online && status.connection === "connected";
    activation.hidden = web || !online || typeof status.enabled !== "boolean";
    const connecting = pairing || status.daemon === "waiting" || (online && status.connection === "connecting");
    const title = web ? "正在使用浏览器版" : paired ? "已连接本机 T3" : connecting ? "正在连接本机 T3…" :
      online ? "本机 T3 环境待配对" : "本机服务未启动";
    connectionTitle.textContent = title; connectionTitle.dataset.state = paired || web ? "connected" : connecting ? "connecting" : "disconnected";
    connectionHint.textContent = web ? "额度由当前 T3 站点提供。读取这台 Mac 的订阅需在桌面版启用 IrisRail。" :
      paired ? "可读取本机账号额度，并向 T3 同步归档、标为未读等会话操作。" :
      connecting ? "桌面版正在尝试连接本机环境。" : online ? "本机服务已就绪，配对后即可读取这个环境的账号额度。" : "启动 IrisRail 本机服务后即可连接桌面 T3。";
    pair.hidden = web || connecting || paired;
    const label = online ? "连接本机 T3" : "查看启用步骤";
    pair.textContent = label; pair.title = label; pair.setAttribute("aria-label", label);
    pair.disabled = pairing; if (online || web) install.hidden = true;
    diagnostics.hidden = web;
    const network = paired ? networkOnly : null;
    const values = [online ? "运行中" : connecting ? "待检测" : "未启动", online ? status.desktop === "connected" ? "已接入" : stateText[status.desktop] ?? "待检测" : "待检测",
      paired ? "已配对" : connecting ? "连接中" : online ? "待配对" : "待检测", network == null ? "待检测" : network ? "仅本机地址" : "包含网络地址"];
    diagnosticValues.forEach((node, index) => { node.textContent = values[index]; });
    networkHint.textContent = network == null ? "等待读取本机 T3 的监听信息。" : network ? "T3 仅在本机地址监听。" :
      "同一网络上的设备可以尝试连接。能否连通取决于网络和防火墙，读取会话仍需相应权限。";
    privacyState.hidden = online; privacyControls.hidden = !online;
    privacyReason.textContent = web ? "本机维护由桌面版提供" : connecting ? "正在连接本机服务…" : "本机服务未启动";
    privacyHint.textContent = web ? "请在 macOS 桌面版查看访问授权和遥测设置。" : "启动本机服务后可查看访问授权并管理遥测设置。";
    privacyAction.hidden = web;
    const inspect = visible && online && (!panels[privacyTab].hidden ? "privacy" : !panels[connectionTab].hidden && paired ?
      `network:${status.environmentId}:${status.connectionGeneration}` : null);
    if (inspect !== inspected) {
      inspected = inspect;
      if (inspect === "privacy") void inspectHost();
      else if (inspect) {
        networkOnly = null;
        const work = actions.hostNetwork(); networkRequest = work;
        void work.then(value => { if (networkRequest === work) networkOnly = value.loopbackOnly; }, () => {}).finally(() => {
          if (networkRequest === work) { networkRequest = null; sync(); }
        });
      }
    }
  }
  select(0);
  return { card, sync, select, cancelPick, focusSideUsage, focusUpdates: updates.focus };
}

function createSettings(document, store, actions) {
  const embed = shadowHost(document, "settings"), overlay = shadowHost(document, "modal");
  const dialog = element(document, "dialog", "ir-modal");
  const inline = settingsCard(document, store, actions, "ir-inline", () => !dialog.open);
  embed.shadow.append(inline.card);
  dialog.setAttribute("aria-label", "IrisRail 设置");
  const modal = settingsCard(document, store, actions, "ir-modal", () => dialog.open);
  const close = iconButton(document, "close", "关闭设置", () => dialog.close());
  dialog.append(close, modal.card); overlay.shadow.append(dialog); document.body.append(overlay.host);
  let trigger;
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) dialog.close();
  });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dialog.close(); }
  });
  dialog.addEventListener("close", () => {
    modal.cancelPick(); sync();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  });
  function sync() { inline.sync(); modal.sync(); }
  return { sync, mount(page) {
    const column = appearanceColumn(page);
    if (column && column.lastElementChild !== embed.host) {
      column.append(embed.host);
      translateSurface(document, embed.shadow);
      inline.sync();
    }
    else if (!column && embed.host.isConnected) { inline.cancelPick(); embed.host.remove(); inline.sync(); }
  }, showConnection(surface) {
    if (surface === "modal") this.open(null, "本机连接");
    else inline.select(connectionTab);
  }, resumeUpdate({ surface, target }) {
    if (surface === "settings" && embed.host.isConnected) { inline.select(privacyTab); inline.focusUpdates(target); }
    if (surface === "modal") { this.open(null, "updates"); modal.focusUpdates(target); }
  }, open(button, tab) {
    trigger = button;
    if (tab && tab !== "sideUsage") modal.select(tabs.indexOf(tab === "updates" ? "隐私与维护" : tab));
    if (!dialog.open) dialog.showModal();
    sync();
    if (tab === "sideUsage") modal.focusSideUsage();
    else if (tab === "updates") modal.focusUpdates(); else close.focus();
  },
  close() { if (dialog.open) dialog.close(); },
  dispose() { inline.cancelPick(); modal.cancelPick(); if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); sync(); } };
}

return { settingsStore, choiceGroup, proxyQuotaNote, quotaStatusText, createSettings };
})();
modules["src/runtime/throughput-card.js"] = (() => {
const { formatTps, rateNumber, tpsHistoryMs, tpsWindowMs } = modules["src/adapters/throughput.mjs"];
const { element, iconButton, svgNode } = modules["src/runtime/controls.js"];

const count = tpsHistoryMs / tpsWindowMs;
const width = 350, height = 80, inset = 4;
const x = index => inset + index * (width - 2 * inset) / (count - 1);

function ceiling(peak) {
  if (!peak) return 1;
  const unit = 10 ** Math.floor(Math.log10(peak));
  return [1, 2, 5, 10].find(step => step * unit >= peak) * unit;
}

function throughputCard(document) {
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const svg = (tag, attrs) => svgNode(document, tag, attrs);
  const card = el("section", "ir-metric-section ir-spark-card");
  const head = el("div", "ir-metric-title");
  const help = el("div", "ir-rate-help");
  help.id = "ir-throughput-help"; help.hidden = true;
  const helpButton = iconButton(document, "info", "查看统计口径", () => {
    help.hidden = !help.hidden;
    helpButton.setAttribute("aria-expanded", String(!help.hidden));
  });
  helpButton.setAttribute("aria-controls", help.id); helpButton.setAttribute("aria-expanded", "false");
  const unit = el("small", "ir-rate-unit", "tok/s");
  head.append(el("strong", "", "吞吐速率"), unit, helpButton);
  const stats = el("dl", "ir-spark-stats");
  function metric(cls, label) {
    const column = el("div", cls), value = el("dd", "ir-reading");
    column.append(el("dt", "ir-reading-label", label), value);
    stats.append(column);
    return value;
  }
  const current = metric("ir-current-rate", "近 5 秒速率");
  const mean = metric("ir-mean-rate", "近 3 分钟均值");
  const session = metric("ir-session-rate", "会话均值");
  const sessionValue = el("span"), coverage = el("small", "ir-rate-coverage");
  coverage.title = "已统计轮数 / 已结束轮数";
  session.append(sessionValue, coverage);
  const formula = el("p", "ir-rate-formula");
  help.append(el("p", "", "近 5 秒速率按主会话观测到的输出计算。近 5 秒没有新样本或任务已停止时显示 0。流式输出先估算，收到用量回执后校准。"),
    el("p", "", "近 3 分钟均值包含空闲时间，图中用虚线表示。"),
    el("p", "", "会话均值只计入用量和运行时间完整的已结束主轮次。部分轮次缺数据时显示已统计轮数，没有可统计的轮次时显示 —。"), formula);
  const graph = el("div", "ir-spark-grid"), axis = el("div", "ir-spark-axis");
  const axisLabels = [el("span"), el("span"), el("span", "", "0")];
  axis.append(...axisLabels); axis.setAttribute("aria-hidden", "true");
  const plot = el("div", "ir-spark-plot");
  plot.tabIndex = 0; plot.setAttribute("role", "slider");
  plot.setAttribute("aria-label", "最近 3 分钟的输出速度");
  plot.setAttribute("aria-valuemin", "1"); plot.setAttribute("aria-valuemax", String(count));
  const drawing = svg("svg", { class: "ir-spark", viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", "aria-hidden": true });
  const defs = svg("defs", {}), gradient = svg("linearGradient", { id: "ir-spark-fill", x2: "0%", y2: "100%" });
  for (const [offset, opacity] of [[0, .25], [1, .015]]) gradient.append(svg("stop", { offset, "stop-color": "currentColor", "stop-opacity": opacity }));
  defs.append(gradient); drawing.append(defs);
  for (const y of [inset, height / 2, height - inset]) drawing.append(svg("line", { x1: inset, x2: width - inset, y1: y, y2: y, class: "ir-spark-gridline" }));
  const area = svg("path", { fill: "url(#ir-spark-fill)" }), line = svg("path", { class: "ir-spark-line" });
  const meanLine = svg("line", { x1: inset, x2: width - inset, class: "ir-spark-mean" });
  const cursor = svg("line", { y1: inset, y2: height - inset, class: "ir-spark-guide" });
  const marker = svg("circle", { r: 2.8, fill: "currentColor" });
  drawing.append(area, meanLine, line, cursor, marker);
  let chart, scale, selected;
  const caption = el("small", "ir-spark-caption");
  const y = value => height - inset - (height - 2 * inset) * value / scale;
  function select(index) {
    if (!chart) return;
    selected = index;
    const i = index ?? count - 1, point = chart.points[i], seconds = (count - i) * tpsWindowMs / 1000;
    const text = `${seconds}–${seconds - tpsWindowMs / 1000} 秒前 · ${formatTps(point)}`;
    caption.textContent = index != null ? text : "每 5 秒一个点";
    plot.setAttribute("aria-valuenow", String(i + 1)); plot.setAttribute("aria-valuetext", text);
    marker.setAttribute("cx", x(i)); marker.setAttribute("cy", y(point.value));
    cursor.setAttribute("x1", x(i)); cursor.setAttribute("x2", x(i)); cursor.style.display = index == null ? "none" : "";
  }
  for (let i = 0; i < count; i++) {
    const left = i ? (x(i - 1) + x(i)) / 2 : 0, right = i + 1 < count ? (x(i) + x(i + 1)) / 2 : width;
    const hit = svg("rect", { x: left, y: 0, width: right - left, height, fill: "transparent", "data-spark-point": i });
    hit.addEventListener("pointerenter", () => select(i));
    drawing.append(hit);
  }
  plot.addEventListener("pointerleave", () => select(undefined));
  plot.addEventListener("blur", () => select(undefined));
  plot.addEventListener("keydown", event => {
    const i = selected ?? count - 1, next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: count - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); select(Math.max(0, Math.min(next, count - 1))); }
  });
  const empty = el("p", "ir-spark-empty", "近 3 分钟暂无输出记录");
  empty.hidden = true;
  plot.append(drawing, empty);
  const time = el("div", "ir-spark-time");
  time.setAttribute("aria-hidden", "true");
  for (const label of ["3 分钟前", "2 分钟前", "1 分钟前", "现在"]) time.append(el("span", "", label));
  graph.append(axis, plot, time);
  const foot = el("div", "ir-spark-foot");
  foot.append(el("span", "ir-spark-key", "输出速率"), el("span", "ir-spark-key ir-mean-key", "3 分钟均值"), caption);
  card.append(head, stats, graph, foot, help);
  function reading(node, rate) {
    const next = rate ? rateNumber(rate.value) : "—";
    if (node.textContent !== next) node.textContent = next;
    node.closest("dd").toggleAttribute("data-missing", !rate);
  }
  let lastCoverage;
  return { node: card, update(rate, next, totals, waitingHint) {
    reading(current, rate); reading(mean, next?.average); reading(sessionValue, totals);
    const covered = totals && totals.turns < totals.totalTurns ? `${totals.turns}/${totals.totalTurns} 轮` : "";
    if (lastCoverage !== covered) { coverage.textContent = covered; lastCoverage = covered; }
    current.toggleAttribute("data-live", !!rate?.value);
    if (Boolean(waitingHint) !== current.hasAttribute("title")) {
      if (waitingHint) {
        current.title = waitingHint;
        current.setAttribute("aria-label", `${formatTps(rate)} · ${waitingHint}`);
      } else {
        current.removeAttribute("title");
        current.removeAttribute("aria-label");
      }
    }
    const calculation = totals ? `${totals.tokens.toLocaleString("en-US")} tokens ÷ ${Number((totals.durationMs / 1000).toFixed(3))} s = ${formatTps(totals)}` : "";
    if (formula.textContent !== calculation) formula.textContent = calculation;
    const idle = !!next && !rate?.value && !next.points.some(point => point.value > 0);
    graph.hidden = foot.hidden = !next;
    empty.hidden = !idle;
    card.dataset.idle = String(idle);
    if (!next) { chart = null; selected = undefined; return; }
    if (chart === next) return;
    chart = next;
    scale = ceiling(Math.max(...next.points.map(point => point.value)));
    axisLabels[0].textContent = String(scale); axisLabels[1].textContent = String(Number((scale / 2).toPrecision(3)));
    const path = next.points.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(point.value).toFixed(2)}`).join(" ");
    line.setAttribute("d", path); area.setAttribute("d", `${path} L${x(count - 1)} ${height - inset} H${inset} Z`);
    meanLine.setAttribute("y1", y(next.average.value)); meanLine.setAttribute("y2", y(next.average.value));
    select(selected);
  } };
}

return { throughputCard };
})();
modules["src/runtime/composer.js"] = (() => {
const { usageWords } = modules["src/runtime/usage-analysis.js"];
const { translateSurface } = modules["src/runtime/i18n.js"];
const { element, control, icon, iconButton, svgNode, shadowHost, boxOf, positionUsagePopover } = modules["src/runtime/controls.js"];
const { modelDisplay } = modules["src/adapters/selection.mjs"];
const { choiceGroup, proxyQuotaNote, quotaStatusText } = modules["src/runtime/settings.js"];
const { quotaReadFailed, subscriptionView } = modules["src/adapters/metrics.mjs"];
const { throughputCard } = modules["src/runtime/throughput-card.js"];
const { formatTps } = modules["src/adapters/throughput.mjs"];
const { compact, formatCredits, observed, quotaPace, resetTime, windowKind } = modules["src/adapters/usage.mjs"];
const { quotaFreshUntil } = modules["src/adapters/quota-cache.mjs"];

const zeroRate = { value: 0, estimated: false };
const draftBreakdown = { input: 0, uncached: 0, cached: 0, written: 0, output: 0, cacheRate: null };
const awaitingFirstContext = { usedPercent: 0 };
const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const contextCount = value => value < 1000 ? tokens(value) : `${tokens(Math.round(value / 1000))}k`;
const warning = value => value <= 5 ? "critical" : value <= 20 ? "low" : "";
const percentOf = (window, flags) => flags.quotaMode === "used" ? window.usedPercent : window.remainingPercent;

const segmentLabels = { system: "系统与规则", dialogue: "对话", tools: "工具输出", reasoning: "推理",
  cached: "缓存读取", input: "其余输入", output: "输出", compacted: "压缩后上下文", context: "当前上下文" };

function quotaHealth(windows) {
  if (!windows.length) return ["", ""];
  const remaining = Math.min(...windows.map(item => item.remainingPercent));
  return remaining <= 5 ? ["告急", "critical"] : remaining <= 20 ? ["偏紧", "low"] :
    remaining <= 50 ? ["适中", "ok"] : ["充裕", "rich"];
}

function fillCompact(document, composer) {
  const input = [...(composer?.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]') ?? [])]
    .find(node => (node.tagName === "TEXTAREA" || node.isContentEditable) && !node.disabled && !node.readOnly && boxOf(node) && !node.closest("[inert]"));
  if (!input) return "未找到当前会话输入框";
  const textarea = input.tagName === "TEXTAREA";
  if ((textarea ? input.value : input.textContent).replaceAll("\u200b", "").length ||
      input.querySelector('[contenteditable="false"],img') || composer.querySelector('[data-chat-composer-expanded-image], [data-chat-composer-resting-images] img')) return "输入框已有草稿，请先清空或发送";
  input.focus();
  if (textarea) {
    Object.getOwnPropertyDescriptor(document.defaultView.HTMLTextAreaElement.prototype, "value").set.call(input, "/compact");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "/compact" }));
  } else if (!document.execCommand("insertText", false, "/compact")) return "输入框暂时无法填入 /compact";
  return null;
}
function ring(document, value) {
  const svg = svgNode(document, "svg", { width: 14, height: 14, viewBox: "0 0 14 14", "aria-hidden": true, class: "ir-ring" });
  const circle = { cx: 7, cy: 7, r: 5.2, fill: "none", "stroke-width": 2 };
  svg.append(svgNode(document, "circle", { ...circle, class: "ir-track" }), svgNode(document, "circle", { ...circle,
    pathLength: 100, "stroke-dasharray": `${Math.max(0, Math.min(100, value))} 100`, transform: "rotate(-90 7 7)",
    stroke: value >= 90 ? "#ef4444" : value >= 75 ? "#f59e0b" : "#3b82f6" }));
  return svg;
}

function createComposer(document, actions, side = false) {
  const page = document.defaultView, { host, shadow } = shadowHost(document, side ? "side-hud" : "hud");
  const signal = new AbortController();
  const summary = control(document, "", "打开用量明细", () => open(!panel.matches(":popover-open")));
  summary.className = "ir-hud"; summary.setAttribute("aria-haspopup", "dialog"); summary.setAttribute("aria-expanded", "false");
  const probe = element(document, "div", "ir-hud ir-probe"); probe.setAttribute("aria-hidden", "true"); probe.inert = true;
  const panel = element(document, "section", "ir-detail ir-usage-detail"); panel.popover = "manual";
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "用量明细");
  const heading = element(document, "header", "ir-detail-head"), content = element(document, "div");
  function openSettings(tab) {
    open(false);
    actions.settings(summary, tab);
  }
  const gear = iconButton(document, "gear", "打开设置", () => openSettings(side ? "sideUsage" : undefined));
  const reload = iconButton(document, "refresh", side ? "刷新用量" : "刷新配额", () => actions.refreshQuota(model.selection?.instanceId));
  const update = control(document, "", "查看 IrisRail 更新", () => openSettings("updates"));
  update.className = "ir-update-chip";
  update.append(icon(document, "export"), element(document, "span", "", "有新版本"), icon(document, "chevron"));
  const sessionColumn = element(document, "div", "ir-usage-column"), quotaColumn = element(document, "div", "ir-usage-column");
  content.className = "ir-usage-sections";
  content.append(sessionColumn, quotaColumn);
  heading.append(element(document, "strong", "", "用量明细"), reload, gear); panel.append(heading, content);
  shadow.append(summary, probe, panel);
  let footer, group, controls, model = {}, parts = [], signature, displayed, timer, manualPool, poolSelection;
  const recentContext = new Map();
  function ringReading(frame, selection, context) {
    const draft = selection?.draftThreadKey, ref = frame?.ref;
    const key = draft ?? (ref?.threadId && `${ref.environmentId}:${ref.threadId}`);
    if (!key) return context;
    const last = recentContext.get(key);
    let reading = context;
    // T3 reserves a thread ID before sending. Only that thread inherits the draft's zero.
    if (draft) reading = last ?? awaitingFirstContext;
    else if (!frame.detail || (!context && last === awaitingFirstContext)) return last;
    if (reading !== last) {
      recentContext.delete(key);
      if (reading) {
        recentContext.set(key, reading);
        if (recentContext.size > 64) recentContext.delete(recentContext.keys().next().value);
      }
    }
    return draft ? context : reading;
  }
  function section(column, label) {
    const node = element(document, "section", "ir-metric-section");
    const title = element(document, "div", "ir-metric-title");
    const name = element(document, "strong", "", label);
    const badge = element(document, "small", "ir-source");
    title.append(name, badge); node.append(title); column.append(node);
    return { node, title, name, badge };
  }
  const contextSection = section(sessionColumn, "上下文窗口");
  contextSection.name.tabIndex = -1;
  contextSection.name.setAttribute("role", "heading");
  contextSection.name.setAttribute("aria-level", "2");
  const compactButton = control(document, "填入 /compact", "填入 /compact", () => {
    const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
    if (result) actions.notify(result); else open(false);
  });
  contextSection.title.classList.add("ir-context-title");
  contextSection.title.append(compactButton);
  const contextTotals = element(document, "div", "ir-context-totals");
  const contextUsed = element(document, "span", "ir-context-used");
  const contextPercent = element(document, "span", "ir-context-percent ir-reading");
  const percentNumber = document.createTextNode("");
  contextPercent.append(percentNumber, element(document, "span", "ir-percent-sign", "%"));
  contextUsed.append(element(document, "span", "ir-reading-label", "已用"), " ", contextPercent);
  const contextCounts = element(document, "span", "ir-metric-value");
  const thresholdLabel = element(document, "span", "ir-metric-value");
  thresholdLabel.hidden = true;
  contextTotals.append(contextUsed, contextCounts, thresholdLabel);
  const contextBar = element(document, "div", "ir-bar ir-context-bar");
  contextBar.setAttribute("role", "group");
  const legend = element(document, "div", "ir-context-legend");
  let hoveredContext, focusedContext;
  function bindContext(nodes, kind) {
    for (const node of nodes) {
      // A newly opened popover can place a threshold under a stationary pointer.
      node.addEventListener("pointermove", () => {
        if (hoveredContext !== kind) { hoveredContext = kind; focusContext(); }
      });
      node.addEventListener("pointerleave", () => { hoveredContext = undefined; focusContext(); });
      node.addEventListener("focus", () => { hoveredContext = undefined; focusedContext = kind; focusContext(); });
      node.addEventListener("blur", () => { focusedContext = undefined; focusContext(); });
    }
  }
  const segments = new Map(Object.keys(segmentLabels).map(kind => {
    const fill = element(document, "i"), item = element(document, "span", "ir-legend-item");
    const number = element(document, "span", "ir-legend-number");
    const quantity = element(document, "span"), share = element(document, "span", "ir-legend-share");
    number.append(quantity, share);
    const dot = element(document, "i");
    item.append(dot, document.createTextNode(segmentLabels[kind]), number);
    item.setAttribute("role", "group");
    item.dataset.tone = kind;
    item.tabIndex = 0;
    fill.dataset.tone = kind;
    fill.setAttribute("aria-hidden", "true");
    fill.style.width = "0%";
    contextBar.append(fill);
    legend.append(item);
    bindContext([fill, item], kind);
    return [kind, { fill, item, quantity, share }];
  }));
  function focusContext() {
    const kind = hoveredContext ?? focusedContext;
    const tick = model.context && ticks.find(node => node.dataset.kind === kind && !node.hidden && !contextBar.hidden);
    contextCounts.hidden = !!tick;
    thresholdLabel.hidden = !tick;
    if (tick) thresholdLabel.textContent = tickLabel(tick);
    const section = contextSection.node, previous = segments.get(section.dataset.focusTone);
    previous?.fill.removeAttribute("data-focused");
    previous?.item.removeAttribute("data-focused");
    if (segments.has(kind) && !segments.get(kind).item.hidden) {
      const { fill, item } = segments.get(kind);
      section.dataset.focusTone = kind;
      fill.dataset.focused = item.dataset.focused = "true";
    } else delete section.dataset.focusTone;
  }
  const thresholds = element(document, "div", "ir-thresholds");
  function tickLabel(tick) {
    return tick.dataset.kind === "guide" ? "压缩参考 65%" : `自动压缩阈值 ${pct(model.context.autoCompactThreshold ?? 80)}`;
  }
  const ticks = ["guide", "auto"].map(kind => {
    const tick = element(document, "span", "ir-threshold");
    tick.dataset.kind = kind;
    tick.tabIndex = 0;
    thresholds.append(tick);
    bindContext([tick], kind);
    return tick;
  });
  contextBar.append(thresholds);
  const tokenGrid = element(document, "dl", "ir-token-grid");
  const snapshotLabel = element(document, "strong"), coverage = element(document, "small", "ir-note");
  const inspect = control(document, "", "查看会话分析", () => {
    const target = model.frame?.ref;
    if (!target?.threadId) return;
    open(false);
    actions.inspect(target, { anchor:() => summary, back:() => open(true, inspect), allUsage:() => openSettings("用量统计"), compact:side ? undefined : () => {
      const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
      if (result) { open(true, inspect); actions.notify(result); } else open(false);
    } });
  });
  inspect.dataset.usageEntry = "session";
  const usageCaption = element(document, "div", "ir-usage-caption");
  usageCaption.translate = false; usageCaption.append(snapshotLabel, coverage);
  contextSection.node.append(contextTotals, contextBar, legend, usageCaption, tokenGrid, inspect);
  const overview = section(sessionColumn, "会话概览");
  overview.badge.hidden = true;
  const metrics = element(document, "dl", "ir-kv-list");
  overview.node.append(metrics);
  const throughput = side ? null : throughputCard(document);
  if (throughput) quotaColumn.append(throughput.node);
  let overviewSignature;
  const quotaSection = section(quotaColumn, "");
  quotaSection.node.classList.add("ir-quota-card");
  const planHeading = element(document, "div", "ir-quota-heading");
  const quotaStamp = element(document, "small", "ir-quota-stamp");
  quotaSection.name.replaceWith(planHeading);
  planHeading.append(quotaSection.name, quotaStamp);
  const poolChoices = [["gemini", "Gemini"], ["claude-gpt", "Claude/GPT"]];
  const poolTabs = choiceGroup(document, "模型额度池", poolChoices, key => {
    manualPool = key;
    renderQuota();
    positionPanel();
  }, "tablist");
  poolTabs.group.classList.add("ir-pool-tabs");
  const quotaBanner = element(document, "div", "ir-quota-banner");
  const quotaNotice = element(document, "span");
  const retry = control(document, "重试", "重试", () => actions.refreshQuota(model.selection?.instanceId));
  const viewConnection = control(document, "查看连接", "查看连接", () => openSettings("本机连接"));
  quotaBanner.append(quotaNotice, retry, viewConnection);
  const quotaBody = element(document, "div", "ir-quota-body");
  quotaBody.id = "ir-quota-pools";
  poolTabs.buttons.forEach((button, index) => {
    button.id = `ir-quota-pool-${index}`;
    button.setAttribute("aria-controls", quotaBody.id);
  });
  quotaSection.node.append(quotaBanner, poolTabs.group, quotaBody);
  function disclosure(section, name, key) {
    const title = section.firstElementChild, body = element(document, "div");
    const reading = element(document, "small", "ir-note ir-fold-reading");
    const toggle = control(document, "", name, () => {
      body.hidden = !body.hidden;
      section.toggleAttribute("data-collapsed", body.hidden);
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      reading.hidden = !body.hidden;
      positionPanel();
    });
    section.dataset.usageFold = key;
    body.id = `ir-fold-${key}`;
    body.append(...[...section.children].slice(1));
    section.append(body);
    toggle.className = "ir-fold-toggle";
    toggle.setAttribute("aria-expanded", "true");
    toggle.setAttribute("aria-controls", body.id);
    toggle.append(icon(document, "chevron"));
    reading.translate = false;
    reading.hidden = true;
    title.append(reading, toggle);
    return reading;
  }
  const overviewSummary = disclosure(overview.node, "会话概览", "overview");
  const speedSummary = throughput && disclosure(throughput.node, "吞吐速率", "speed");
  const quotaSummary = disclosure(quotaSection.node, "套餐配额", "quota");
  const stats = control(document, "", "所有会话用量", () => openSettings("用量统计"));
  stats.dataset.usageEntry = "all";
  const bottom = element(document, "footer", "ir-usage-footer"); bottom.append(stats); content.append(bottom);
  for (const button of [inspect, stats]) {
    button.append(element(document, "span"), element(document, "small", "ir-note"), icon(document, "chevron"));
    button.translate = false;
  }
  snapshotLabel.translate = false;
  const watched = new Set();
  const resize = new page.ResizeObserver(() => layout());
  resize.observe(panel);
  page.addEventListener("resize", () => {
    panel.removeAttribute("data-wide");
    positionPanel();
  }, { signal: signal.signal });
  function watch(nodes) {
    for (const node of watched) if (!nodes.includes(node)) { resize.unobserve(node); watched.delete(node); }
    for (const node of nodes) if (!watched.has(node)) { watched.add(node); resize.observe(node); }
  }
  function positionPanel() {
    if (!panel.matches(":popover-open")) return;
    if (!panel.hasAttribute("data-wide") && page.innerWidth >= 480) {
      const anchor = boxOf(summary);
      // Reserve the same viewport margin and anchor gap as positionUsagePopover.
      const space = anchor && Math.max(anchor.top, page.innerHeight - anchor.bottom) - 14;
      if (panel.scrollHeight > panel.clientHeight + 1 || (anchor && panel.offsetHeight > space)) panel.setAttribute("data-wide", "");
    }
    positionUsagePopover(panel, summary);
  }
  function open(yes, focusTarget = gear) {
    if (yes && host.isConnected) {
      const opening = !panel.matches(":popover-open");
      if (opening) { panel.removeAttribute("data-wide"); panel.showPopover(); }
      detail(); positionPanel(); focusTarget.focus({ preventScroll: true });
      if (opening) actions.onOpen?.();
      clearInterval(timer); timer = page.setInterval(() => { detail(); positionPanel(); }, 30000);
    } else {
      if (panel.matches(":popover-open")) panel.hidePopover();
      hoveredContext = focusedContext = undefined;
      focusContext();
      clearInterval(timer);
    }
    summary.setAttribute("aria-expanded", String(yes));
  }
  function show() {
    if (!host.isConnected || summary.hidden || !(model.context || model.breakdown)) return false;
    open(true, contextSection.name);
    panel.scrollTop = 0;
    return true;
  }
  document.addEventListener("pointerdown", event => {
    if (!panel.matches(":popover-open") || event.composedPath().includes(host) ||
        event.composedPath().some(node => ["modal", "usage-analysis"].includes(node.dataset?.irisrailHost))) return;
    open(false);
  }, { capture: true, signal: signal.signal });
  shadow.addEventListener("keydown", event => {
    if (event.key === "Escape" && panel.matches(":popover-open")) { event.preventDefault(); open(false); summary.focus(); }
  });
  function part(key, label, text, value) {
    const node = element(document, "span", "ir-part"); node.dataset.part = key;
    node.append(key === "context" ? ring(document, value) : element(document, "span", "ir-label", label), element(document, "b", "", text));
    return node;
  }
  function fill(target, nodes) {
    target.replaceChildren();
    nodes.forEach((node, index) => {
      if (index) target.append(element(document, "span", "ir-dot-sep", "·"));
      target.append(node.cloneNode(true));
    });
  }
  function renderContext() {
    const { context, frame, receipts, breakdown } = model;
    const english = actions.lang?.() === "en";
    for (const [button, label] of [[inspect, "查看会话分析"], [stats, "所有会话用量"]]) {
      const name = english ? usageWords[label] : label;
      const caption = button.querySelector("span");
      if (caption.textContent !== name) {
        caption.textContent = button.title = name;
        button.setAttribute("aria-label", name);
      }
    }
    inspect.hidden = !model.frame?.ref?.threadId || model.selection?.isDraft;
    stats.querySelector("small").textContent = english ? "In settings" : "在设置中查看";
    const entryNote = inspect.querySelector("small");
    entryNote.textContent = receipts?.calls ? (english ? `${receipts.calls} model turns` : `${receipts.calls} 个模型回合`) : "";
    snapshotLabel.textContent = english ? usageWords["快照用量"] : "快照用量";
    coverage.textContent = ""; coverage.removeAttribute("title");
    if (receipts) {
      const label = receipts.cropped ? (english ? "Snapshot totals" : "快照内累计") : (english ? "Session totals" : "会话累计");
      snapshotLabel.textContent = label;
      const partial = receipts.partial ?? 0, recovered = receipts.recovered ?? 0, counted = receipts.full + partial + recovered;
      const extras = [];
      if (partial) extras.push(english ? `${partial} partial` : `${partial} 条部分`);
      if (recovered) extras.push(english ? `${recovered} recovered` : `${recovered} 条补算`);
      coverage.textContent = extras.length
        ? english ? `${counted}/${receipts.calls} receipts (${extras.join(", ")})` : `${counted}/${receipts.calls} 条回执（含 ${extras.join("、")}）`
        : `${receipts.full}/${receipts.calls} ${english ? "complete receipts" : "条完整回执"}`;
      coverage.title = english ? `${receipts.cacheCalls} with cache counts · ${receipts.missingRuns} runs without requests` :
        `${receipts.cacheCalls} 条有缓存字段 · ${receipts.missingRuns} 个回合缺少请求记录`;
    }
    usageCaption.hidden = !breakdown;
    contextSection.node.hidden = !context && !breakdown && inspect.hidden;
    if (!context && !breakdown) {
      contextTotals.hidden = contextBar.hidden = legend.hidden = compactButton.hidden = true;
      tokenGrid.replaceChildren(); contextSection.badge.textContent = "";
      return;
    }
    contextSection.badge.textContent = context?.compacted ? "已压缩" : frame?.detailSource === "cached" ? "缓存快照" : "会话快照";
    compactButton.hidden = side || !(context?.usedPercent != null &&
      (context.usedPercent >= 65 || context.usedPercent >= (context.autoCompactThreshold ?? Infinity)));
    contextTotals.hidden = !context;
    contextBar.hidden = context?.usedPercent == null;
    legend.hidden = !context?.segments?.length;
    if (context) {
      const text = format => `${format(context.usedTokens)}${context.maxTokens ? ` / ${format(context.maxTokens)}` : ""} tokens`;
      contextCounts.textContent = text(contextCount);
      contextCounts.title = text(tokens);
      const percent = context.usedPercent;
      contextUsed.hidden = percent == null;
      if (percent != null) {
        percentNumber.data = percent.toFixed(1);
        contextBar.setAttribute("aria-label", `上下文已用 ${pct(percent)}`);
        const auto = context.autoCompactThreshold ?? 80;
        for (const [index, mark] of [65, auto].entries()) {
          const tick = ticks[index];
          tick.style.left = `${mark}%`;
          tick.hidden = index === 0 && mark === auto;
          tick.setAttribute("aria-label", tickLabel(tick));
        }
      }
      const segmentTokens = new Map(context.segments?.map(({ kind, tokens }) => [kind, tokens]));
      for (const [kind, { fill, item, quantity, share }] of segments) {
        const amount = segmentTokens.get(kind) ?? 0;
        const width = percent != null && context.usedTokens ? percent * amount / context.usedTokens : 0;
        fill.style.width = `${width}%`;
        fill.dataset.active = String(width > 0);
        item.hidden = !amount;
        if (!amount) continue;
        const estimate = context.estimated ? "≈" : "";
        const percentOfWindow = context.maxTokens ? amount * 100 / context.maxTokens : null;
        const portion = percentOfWindow == null ? "" : percentOfWindow < .1 ? "<0.1%" : pct(percentOfWindow);
        quantity.textContent = estimate + compact(amount);
        share.textContent = portion;
        item.setAttribute("aria-label", `${segmentLabels[kind]} ${estimate}${tokens(amount)} tokens${portion ? ` · 占总窗口 ${portion}` : ""}${context.estimated ? " · 按可见会话结构估算" : ""}`);
      }
      focusContext();
    }
    tokenGrid.replaceChildren();
    if (breakdown) {
      for (const [name, value] of [[breakdown.uncached == null ? "总输入" : "未缓存输入", breakdown.uncached ?? breakdown.input],
        ["缓存读取", breakdown.cached], ["缓存写入", breakdown.written], ["输出", breakdown.output]]) {
        const amount = element(document, "dd", "", value == null ? "—" : compact(value));
        if (value != null) amount.title = tokens(value);
        const stat = element(document, "div");
        stat.append(element(document, "dt", "", name), amount); tokenGrid.append(stat);
      }
    }
  }
  function renderQuota() {
    const { frame, selection, flags = {}, managed, refreshing } = model;
    const { account, label, status, windows, pool, poolKey, otherPool } = subscriptionView(frame, selection, managed, manualPool);
    quotaBody.replaceChildren();
    poolTabs.group.hidden = !otherPool;
    if (otherPool) {
      poolTabs.sync(poolKey);
      quotaBody.setAttribute("role", "tabpanel");
      quotaBody.setAttribute("aria-labelledby", poolTabs.buttons[poolKey === "gemini" ? 0 : 1].id);
    } else {
      quotaBody.removeAttribute("role");
      quotaBody.removeAttribute("aria-labelledby");
    }
    quotaSection.name.textContent = [label ?? "套餐配额", pool?.label ?? account?.plan].filter(Boolean).join(" · ");
    quotaSection.name.title = quotaSection.name.textContent;
    const checkedAt = account?.checkedAt ?? windows[0]?.checkedAt;
    const hasCredits = account?.creditsBalance != null;
    const hasReading = hasCredits || account?.resetCredits != null || windows.length > 0;
    const pending = refreshing || account?.refreshing;
    const needsPairing = ["pairingRequired", "reconnect"].includes(frame?.quotaState);
    const reconnecting = frame?.quotaState === "reconnecting";
    const failed = !pending && !reconnecting && !needsPairing && status !== "needsUsageAccess" && quotaReadFailed(account);
    const stale = account?.stale || failed || pending || reconnecting || needsPairing ||
      (managed && account?.status === "ready" && quotaFreshUntil(account) <= Date.now());
    const [healthText, healthTone] = quotaHealth(stale ? [] : windows);
    quotaSection.badge.textContent = healthText;
    quotaSection.badge.dataset.tone = healthTone;
    quotaBanner.hidden = status === "proxy" || !(needsPairing || reconnecting || failed || (pending && hasReading));
    quotaBanner.dataset.failed = String(!!(failed || needsPairing));
    retry.hidden = !failed;
    retry.disabled = !frame?.canRetryQuota;
    viewConnection.hidden = !needsPairing;
    if (reconnecting || needsPairing) quotaNotice.textContent = quotaStatusText(frame.quotaState);
    else if (failed) quotaNotice.textContent = "本次额度读取失败";
    else if (pending) quotaNotice.textContent = "正在同步最新额度";
    quotaStamp.textContent = hasReading ? observed(checkedAt, stale) : "";
    quotaStamp.title = checkedAt ?? "";
    quotaStamp.hidden = !quotaStamp.textContent;
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    const ordered = [...windows].sort((a, b) => Number(windowKind(b) === "five") - Number(windowKind(a) === "five"));
    const now = Date.now(), cards = element(document, "div", "ir-quota-windows");
    cards.dataset.dual = String(ordered.length > 1);
    if (ordered.length) quotaBody.append(cards);
    for (const item of ordered) {
      const percent = percentOf(item, flags), kind = windowKind(item), reset = resetTime(item.resetsAt, now);
      const pace = quotaPace(item, now, flags.quotaMode, stale || item.stale, item.checkedAt ?? checkedAt);
      const line = element(document, "div", "ir-quota-line");
      line.dataset.warning = warning(item.remainingPercent);
      const card = element(document, "div", "ir-quota-window");
      cards.append(card);
      const reading = element(document, "b", "", `${mode} ${pct(percent)}`);
      line.append(element(document, "span", "", kind === "week" ? "周额度" : kind === "five" ? "5h 窗口" : item.label), reading);
      const track = element(document, "div", "ir-bar");
      track.setAttribute("role", "img");
      track.setAttribute("aria-label", [`${line.firstElementChild.textContent} ${mode} ${pct(percent)}`, pace.tick?.title].filter(Boolean).join(" · "));
      const fill = element(document, "i");
      fill.dataset.tone = warning(item.remainingPercent) || "quota";
      fill.style.width = pct(percent);
      track.append(fill);
      if (pace.tick) {
        const tick = element(document, "span", "ir-time-tick");
        tick.style.left = `${pace.tick.position}%`;
        tick.title = pace.tick.title;
        track.append(tick);
      }
      card.append(line, track);
      if (pace.text) {
        const note = element(document, "small", "ir-quota-pace", pace.text);
        if (reset) note.title = reset === "等待重置" ? reset : `距重置 ${reset}`;
        if (pace.tone) note.dataset.tone = pace.tone;
        card.append(note);
      }
      const note = [item.account, item.source].filter(Boolean).join(" · ");
      if (note) card.append(element(document, "small", "ir-note", note));
    }
    if (account?.resetCredits != null || hasCredits) {
      const balances = element(document, "dl", "ir-kv-list");
      function addBalance(name, text) {
        const row = element(document, "div", "ir-kv-row ir-credit-line");
        const label = element(document, "dt", "ir-reading-label", name);
        const value = element(document, "dd", "", text);
        row.append(label, value); balances.append(row);
        return value;
      }
      if (account.resetCredits != null) addBalance("额度重置卡", `${account.resetCredits} 张`);
      if (hasCredits) {
        const value = addBalance("可用点数", formatCredits(account.creditsBalance));
        value.className = "ir-credit-value"; value.title = String(account.creditsBalance);
      }
      quotaBody.append(balances);
    }
    if (status === "proxy") {
      quotaSection.badge.textContent = quotaStatusText(status);
      quotaSection.badge.dataset.tone = "";
      quotaBody.append(element(document, "small", "ir-note", proxyQuotaNote));
    } else if (account?.externalUsage) {
      const link = element(document, "a", "", account.externalUsage.label);
      link.href = account.externalUsage.url; link.target = "_blank"; link.rel = "noreferrer"; quotaBody.append(link);
    } else if (!quotaBody.childElementCount && (quotaBanner.hidden || status === "pendingVerification")) {
      quotaBody.append(element(document, "small", "ir-note", quotaStatusText(status)));
    }
    quotaSection.badge.hidden = !quotaSection.badge.textContent;
    {
      const first = ordered.find(item => windowKind(item) === "week") ?? ordered[0];
      const english = actions.lang?.() === "en";
      const period = first && ({ week:english ? "Weekly" : "周", five:"5h" }[windowKind(first)] || first.label || "");
      const modeLabel = flags.quotaMode === "used" ? (english ? "used" : "已用") : (english ? "left" : "剩余");
      const value = first && pct(percentOf(first, flags));
      const summary = first && (english ? `${period} ${value} ${modeLabel}` : `${period}${modeLabel} ${value}`);
      quotaSummary.translate = true;
      quotaSummary.textContent = (!quotaBanner.hidden && quotaNotice.textContent) || summary || quotaSection.badge.textContent || quotaStatusText(status);
    }
    // The English quota notes can wrap onto another line. Position the open
    // popover using that height before the pointer can reach its toolbar.
    if (actions.lang?.() === "en") translateSurface(document, quotaSection.node);
  }
  function detail() {
    if (!side && actions.updateVersion()) { if (!update.parentElement) heading.insertBefore(update, reload); }
    else update.remove();
    renderContext();
    const { frame, selection, breakdown, tps, chart, flags, children } = model;
    const hit = flags?.cache && breakdown?.cacheRate != null ? pct(breakdown.cacheRate) : "—";
    const rows = [
      ["当前模型", modelDisplay(selection, frame?.config)],
      ["缓存命中", flags?.cache && hit]
    ];
    overviewSummary.textContent = hit;
    overviewSummary.title = `${actions.lang?.() === "en" ? "Cache hit rate" : "缓存命中率"} ${hit}`;
    const overviewKey = JSON.stringify([rows, children]);
    if (overviewSignature !== overviewKey) {
      overviewSignature = overviewKey;
      metrics.replaceChildren();
      if (children) rows.push([`关联子任务（${children.count}）`,
        children.syncing ? "正在汇总…" : children.total == null ? "—" : compact(children.total) + " tokens",
        !children.syncing && children.cacheRate != null ? " · 缓存 " + pct(children.cacheRate) : "", true]);
      for (const [label, text, note, childRow] of rows) {
        if (!text) continue;
        const line = element(document, "div", "ir-kv-row"), value = element(document, "dd", "ir-kv-value", text);
        if (note) value.append(element(document, "small", "ir-kv-sub", note));
        if (childRow) {
          line.classList.add("ir-child-usage");
          line.title = children.reported < children.count ? `其中 ${children.reported} 个已产生用量` : "";
        }
        line.append(element(document, "dt", "ir-kv-label", label), value);
        metrics.append(line);
      }
      overview.node.hidden = !metrics.childElementCount;
    }
    if (throughput) {
      throughput.node.hidden = !flags?.tps;
      speedSummary.textContent = tps ? formatTps(tps) : "—";
      if (flags?.tps) throughput.update(tps, chart, model.session, model.waitingHint);
    }
    renderQuota();
  }
  function mount(pane) {
    const match = [...(pane ?? document).querySelectorAll('[data-chat-composer-footer="true"]')].find(node =>
      !node.closest("[inert]") && node.closest("[data-side-chat-pane]") === (pane ?? null) && boxOf(node));
    group = match?.querySelector('[data-chat-composer-actions="right"]');
    controls = group?.querySelector(':scope > [data-chat-composer-footer-controls="true"]');
    footer = match;
    if (!controls) { open(false); host.remove(); watch([]); return; }
    if (controls.nextElementSibling !== host) {
      controls.after(host);
      translateSurface(document, shadow);
    }
    watch([group, controls, ...[...group.children].filter(node => node !== host && node !== controls), ...controls.children]);
    layout();
  }
  function layout() {
    if (!host.isConnected || !controls) return;
    const px = value => parseFloat(value) || 0;
    const style = page.getComputedStyle(group), native = page.getComputedStyle(controls);
    const widths = nodes => nodes.reduce((sum, node) => sum + node.getBoundingClientRect().width, 0);
    const shown = nodes => [...nodes].filter(node => node !== host && node !== controls && boxOf(node) && !["absolute", "fixed"].includes(page.getComputedStyle(node).position));
    const others = shown(group.children), items = shown(controls.children);
    const fullControls = widths(items) + Math.max(0, items.length - 1) * px(native.columnGap) + px(native.paddingLeft) + px(native.paddingRight);
    // The native side picker can truncate its label and put secondary controls in its own overflow.
    // Use a stable width budget there so showing the HUD cannot make its own space disappear.
    const reserved = side ? Math.min(144, Math.max(72, group.clientWidth * .4)) : Math.max(44, fullControls);
    const available = group.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - widths(others) -
      (others.length + 1) * px(style.columnGap) - reserved;
    const hidden = native.display === "none" || !boxOf(footer) || (!side && page.matchMedia("(max-width: 479px)").matches);
    const sizes = new Map([...probe.querySelectorAll(".ir-part")].map(node => [node.dataset.part, node.getBoundingClientRect().width]));
    const gap = px(page.getComputedStyle(probe).columnGap), dot = probe.querySelector(".ir-dot-sep")?.getBoundingClientRect().width ?? 0;
    const fits = list => 12 + list.reduce((sum, node) => sum + (sizes.get(node.dataset.part) ?? 0), 0) + Math.max(0, list.length - 1) * (2 * gap + dot + 4) <= available;
    const withoutTps = parts.filter(node => node.dataset.part !== "tps");
    const withoutCache = withoutTps.filter(node => node.dataset.part !== "cache");
    const primary = withoutCache.filter(node => node.dataset.part !== "five" || !model.subscription?.week);
    const context = primary.filter(node => node.dataset.part === "context");
    const selected = hidden ? [] : [parts, withoutTps, withoutCache, primary, context.length ? context : primary.slice(0, 1)]
      .find(list => list.length && fits(list)) ?? (side ? context : []);
    host.toggleAttribute("data-context-icon", side && !!context.length && !fits(context));
    const key = signature + "/" + selected.map(node => node.dataset.part).join(",");
    if (displayed !== key) { displayed = key; fill(summary, selected); }
    host.dataset.collapsed = String(!selected.length);
    summary.hidden = !selected.length;
    if (summary.hidden && panel.matches(":popover-open")) open(false); else positionPanel();
  }
  function render(frame, selection, tps, flags, managed, refreshing, thread, children, chart, session) {
    const draftModel = selection?.isDraft && frame?.config?.providers?.find(item => item.instanceId === selection.instanceId)
      ?.models?.find(item => item.slug === selection.model);
    const context = frame?.detail?.context ?? (selection?.isDraft ? { usedTokens: 0, usedPercent: 0,
      maxTokens: draftModel?.contextWindowTokens ?? draftModel?.maxContextTokens } : null);
    const totals = frame?.detail?.receiptTotals;
    const receipts = !selection?.isDraft && totals?.calls ? totals : null;
    const breakdown = receipts ? { ...receipts, cacheRate: receipts.rate } : selection?.isDraft ? draftBreakdown : frame?.detail?.breakdown;
    if (selection?.isDraft) tps = zeroRate;
    const subscription = subscriptionView(frame, selection, managed), { five, week, account, status } = subscription;
    const poolKey = JSON.stringify([selection?.environmentId, selection?.instanceId, selection?.model]);
    if (poolKey !== poolSelection) { poolSelection = poolKey; manualPool = undefined; }
    const canRefresh = !!account && status !== "proxy" && !refreshing && !!frame?.canRefreshQuota;
    const waitingHint = tps?.running && tps.value === 0 ? "任务运行中，近 5 秒未收到新的输出样本" : "";
    model = { frame, selection, context, receipts, breakdown, subscription, tps, chart, session, waitingHint, flags, managed, children, refreshing };
    const busy = !!refreshing || (side && !!frame?.detailPending);
    reload.disabled = side ? !frame?.canRefreshDetail || busy : !canRefresh;
    reload.setAttribute("aria-busy", String(busy));
    const urgent = five && week ? five.remainingPercent < week.remainingPercent ? five : week : week ?? five;
    const quotas = (flags.quotaWindow === "primary" ? [week ?? five] : flags.quotaWindow === "urgent" ? [urgent] : [five, week])
      .filter(item => flags.quota && item);
    const quotaLabel = flags.quota && managed && !quotas.length &&
      ["loading", "pendingVerification", "failed", "unavailable", "reconnecting", "reconnect", "pairingRequired", "noSource", "proxy"].includes(status) ? quotaStatusText(status) : "";
    const hasConversation = selection?.isDraft || frame?.detail || thread;
    const cacheRate = breakdown?.cacheRate, tpsText = tps && formatTps(tps);
    const cache = flags.cache && (cacheRate != null ? pct(cacheRate) : hasConversation ? "—" : "");
    const speed = flags.tps && (tpsText || (hasConversation ? "— tok/s" : ""));
    const reading = ringReading(frame, selection, context);
    const percent = flags.context ? reading?.usedPercent : null;
    let contextHint = "";
    if (flags.context && selection) {
      if (reading === awaitingFirstContext) contextHint = "等待首次上下文用量";
      else if (percent != null) contextHint = `上下文已用 ${pct(percent)}`;
      else if (reading?.usedTokens != null) contextHint = `上下文已用 ${tokens(reading.usedTokens)} tokens`;
      else contextHint = "上下文用量暂无数据";
    }
    const stale = account?.refreshFailed && !refreshing;
    const next = JSON.stringify([flags.hud, quotas, quotaLabel, speed, waitingHint, cache, percent, contextHint, flags.quotaMode, stale]);
    if (signature !== next) {
      signature = next; parts = [];
      if (flags.hud) {
        if (quotaLabel) parts.push(part("quota-status", "", quotaLabel));
        for (const item of quotas) {
          const key = windowKind(item), node = part(key, key === "week" ? "周" : "5h", pct(percentOf(item, flags)));
          if (stale) {
            const dot = element(document, "i", "ir-stale-dot");
            dot.title = "过期配额";
            node.append(dot);
          }
          node.dataset.warning = warning(item.remainingPercent); parts.push(node);
        }
        if (cache) parts.push(part("cache", "缓存", cache));
        if (speed) {
          const node = part("tps", "", speed);
          node.title = waitingHint || "最近 5 秒的输出速度"; parts.push(node);
        }
        if (contextHint) {
          const value = percent != null ? pct(percent) : reading?.usedTokens != null ? compact(reading.usedTokens) : "—";
          const node = part("context", "", value, percent ?? 0);
          node.title = contextHint;
          parts.push(node);
        }
      }
      if (!parts.length) {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", quotaLabel, ...quotas.map(item => `${windowKind(item) === "week" ? "周" : "5h"} ${flags.quotaMode === "used" ? "已用" : "剩余"} ${pct(percentOf(item, flags))}`), flags.hud && speed ? tpsText || "输出速度暂无数据" : "", flags.hud && speed && waitingHint,
        flags.hud && cache ? cacheRate == null ? "缓存命中暂无数据" : `缓存 ${cache}` : "", flags.hud && contextHint].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
  }
  return { mount, render, layout, show, isOpen: () => panel.matches(":popover-open"), dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}

return { createComposer };
})();
modules["src/runtime/desktop-client.js"] = (() => {
function desktopClient(page, changed) {
  let key, endpoint, polling, wakePoll, longPoll, probe, renewal, stopped = false;
  const waiting = { daemon: "waiting", desktop: "waiting", connection: "disconnected" };
  let state = waiting;
  const abort = new AbortController();
  async function request(path, body, signal) {
    if (!key) throw new Error("请先启用 IrisRail 本机守护");
    const usedKey = key, address = endpoint, generation = state.connectionGeneration;
    const method = body === undefined ? "GET" : "POST";
    const lifetime = signal ? AbortSignal.any([abort.signal, signal]) : abort.signal;
    async function send(credential) {
      const reply = await page.fetch(address + "/v1/" + path, { method,
        credentials: "omit", cache: "no-store", redirect: "error", signal: lifetime,
        headers: { "x-irisrail-window": credential, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!reply.ok) {
        if (reply.status === 401 && key === credential && address === endpoint && renewal?.rejected !== key) {
          renewal = { rejected: key, ...Promise.withResolvers() };
          page.irisrailRenewWindow?.("");
          longPoll?.abort(); wakePoll?.();
          changed();
        }
        const code = ["host-privacy", "command", "source", "recover-batch"].includes(path) && (await reply.json().catch(() => null))?.error;
        throw Object.assign(new Error(reply.status === 401 ? "窗口授权已过期，正在等待守护续期" :
          "守护请求未完成，请检查本机连接或配额源"), { status: reply.status, code });
      }
      return reply.json();
    }
    try { return await send(usedKey); }
    catch (error) {
      const quotaRead = path === "refresh-quota" && generation === state.connectionGeneration && body?.environmentId === state.environmentId;
      if (!lifetime.aborted && endpoint === address && key && key !== usedKey &&
          (method === "GET" || ((path === "view" || quotaRead) && error.status === 401))) return send(key);
      throw error;
    }
  }
  function publish(next, currentRequest = false, recovered = false) {
    const sameSession = state.connectionGeneration && next.connectionGeneration === state.connectionGeneration;
    const stale = state.daemon === "ready" && next.revision < state.revision && (!currentRequest || sameSession);
    const update = !stale && ["daemon", "desktop", "revision", "connection", "environmentId", "connectionGeneration", "shellRevision"]
      .some(field => state[field] !== next[field]);
    if (!stale) state = next;
    if (update || recovered) changed();
  }
  function waitForPoll() {
    return new Promise(resolve => {
      wakePoll = () => { page.clearTimeout(timer); wakePoll = null; resolve(); };
      const timer = page.setTimeout(wakePoll, 1500);
    });
  }
  async function poll() {
    while (!stopped) {
      // A rejected key cannot recover. Resume on delivery, then verify that
      // the new key can read the status before releasing pending commands.
      if (renewal?.rejected === key) { await renewal.promise; continue; }
      const usedKey = key, address = endpoint, activeProbe = probe;
      longPoll = !activeProbe && !renewal && state.daemon === "ready" ? new AbortController() : null;
      try {
        const next = await request(longPoll ? `changes?after=${state.revision}` : "status", undefined, longPoll?.signal);
        if (!stopped && address === endpoint) {
          const recovered = !!renewal && usedKey === key && key !== renewal.rejected && !longPoll;
          if (recovered) renewal = null;
          publish(next, usedKey === key, recovered);
        }
        if (activeProbe) { probe = null; activeProbe.resolve(address === endpoint ? next : null); }
      } catch (error) {
        if (stopped) return;
        if (longPoll?.signal.aborted || (key && key !== usedKey) || (probe && !activeProbe)) continue;
        if (activeProbe) { probe = null; activeProbe.resolve(null); }
        if (renewal?.rejected === key) continue;
        if (state.daemon !== "offline") { state = { ...state, daemon: "offline", connection: "disconnected" }; changed(); }
        await waitForPoll();
      }
    }
  }
  function wake() {
    if (!key || stopped || renewal?.rejected === key) return Promise.resolve(null);
    probe ??= Promise.withResolvers();
    longPoll?.abort(); wakePoll?.();
    return probe.promise;
  }
  const receive = (address, credential, initialStatus) => {
    if (stopped || !/^http:\/\/127\.0\.0\.1:\d+$/.test(address) || typeof credential !== "string") return false;
    const previous = endpoint, rotated = credential !== key || address !== previous;
    endpoint = address; key = credential;
    if (address !== previous) state = waiting;
    if (initialStatus?.daemon === "ready" && Number.isSafeInteger(initialStatus.revision)) publish(initialStatus);
    if (rotated) { renewal?.resolve(); longPoll?.abort(); wakePoll?.(); }
    polling ??= poll();
    return true;
  };
  const symbol = Symbol.for("irisrail.desktop.v2");
  if (page.location.protocol === "t3code:") page[symbol] = receive;
  return {
    status: () => state, request, wake,
    connection(environmentId) {
      if (!key || renewal || state.connection !== "connected" || state.environmentId !== environmentId) return null;
      return { environmentId, generation: state.connectionGeneration, view: (ref, signal) => request("view", ref, signal),
        history: (threadId, signal) => request("thread-history", { environmentId, threadId }, signal),
        replyUsage: (threadId, signal) => request("thread-history", { environmentId, threadId, summary: "reply-usage" }, signal),
        sessionOutput: (threadId, signal) => request("thread-history", { environmentId, threadId, summary: "throughput" }, signal),
        recoverBatch: (items, text, signal) => request("recover-batch", { environmentId, items, text }, signal),
        dispatch: command => request("command", { environmentId, command }) };
    },
    close() { stopped = true; key = null; renewal?.resolve(); probe?.resolve(null); abort.abort(); wakePoll?.(); if (page[symbol] === receive) delete page[symbol]; }
  };
}

return { desktopClient };
})();
modules["src/runtime/update-client.js"] = (() => {
const { createReleaseTracker, newerVersion } = modules["src/adapters/plugin-releases.mjs"];
const { version } = modules["src/version.mjs"];

const key = "irisrail.pluginUpdates.v1";
function updateOffer(state) {
  const target = state?.release?.version;
  return !state?.error && newerVersion(target, version) && target !== state.skipped &&
    !["downloading", "loading", "verifying"].includes(state.install?.phase) ? target : null;
}

function pluginUpdateClient(page, desktop, changed) {
  if (desktop || page.location.protocol === "t3code:") return {
    channel: "desktop", status: () => desktop?.status().daemon === "ready" ? desktop.status().pluginUpdates : null,
    async act(body) { const result = await desktop.request("plugin-updates", body); await desktop.wake?.(); return result; },
    start() {}, close() {}
  };
  const extension = globalThis.chrome?.runtime?.id && globalThis.chrome;
  let state, timer, closed = false;
  function publish(next) { if (!closed) { state = next; changed(); } }
  function read() { try { return JSON.parse(page.localStorage.getItem(key)); } catch { return null; } }
  function storage(event) { if (event.key === key || event.key === null) publish(read()); }
  function stored(changes, area) { if (area === "local" && changes[key]) publish(changes[key].newValue); }
  async function act(body) {
    let next;
    if (extension) {
      const reply = await extension.runtime.sendMessage({ ...body, type: key });
      if (!reply?.value) throw new Error("updates_unavailable");
      next = reply.value;
    } else {
      const run = () => createReleaseTracker({ saved: read(), save: value => page.localStorage.setItem(key, JSON.stringify(value)) }).act(body);
      next = page.navigator.locks ? await page.navigator.locks.request(key, run) : await run();
    }
    publish(next); return next;
  }
  const due = () => { void act({ action: "due" }).catch(() => publish({ ...state, error: "network" })); };
  const wake = () => { if (!page.document.hidden) due(); };
  return { channel: extension ? "edge" : "userscript", status: () => state, act,
    start() {
      if (extension) extension.storage.onChanged.addListener(stored);
      else { state = read(); page.addEventListener("storage", storage); }
      due(); timer = page.setInterval(due, 60 * 60 * 1000);
      page.document.addEventListener("visibilitychange", wake);
    }, close() {
      closed = true; page.clearInterval(timer); page.document.removeEventListener("visibilitychange", wake);
      if (extension) extension.storage.onChanged.removeListener(stored); else page.removeEventListener("storage", storage);
    } };
}

return { updateOffer, pluginUpdateClient };
})();
modules["src/adapters/markdown.mjs"] = (() => {
const titleText = value => value?.replace(/\s+/g, " ").trim() || "Conversation";

function historyMessages(snapshot, threadId) {
  const { projection } = snapshot ?? {};
  if (projection?.thread?.id !== threadId || !Array.isArray(projection.messages)) return null;
  return { title: projection.thread.title, messages: projection.messages.flatMap(message => {
    const text = message.content ?? message.text;
    const content = typeof text === "string" ? text : Array.isArray(text) ?
      text.filter(part => typeof part.text === "string").map(part => part.text).join("\n\n") : "";
    return content.trim() ? [{ role: message.role, time: message.createdAt, content }] : [];
  }) };
}

function conversationMarkdown(title, messages) {
  const headings = { user: "User", assistant: "Assistant", system: "System", tool: "Tool" };
  return [`# ${titleText(title)}`, ...messages.map(({ role, time, content }) => {
    const at = new Date(time ?? NaN);
    return `## ${headings[role] ?? "Message"}${Number.isFinite(at.getTime()) ? " · " + at.toISOString() : ""}\n\n${content.trim()}`;
  })].join("\n\n") + "\n";
}

function visibleMarkdown(node) {
  const copy = node.cloneNode(true);
  for (const item of copy.querySelectorAll("button, [role=button], [aria-hidden=true], [hidden], svg")) item.remove();
  for (const pre of copy.querySelectorAll("pre")) {
    const code = pre.querySelector("code"), text = code?.textContent ?? pre.textContent;
    const language = /\blanguage-([\w+-]+)\b/.exec(code?.className ?? "")?.[1] ?? "";
    const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(match => match[0].length + 1)));
    pre.replaceWith(copy.ownerDocument.createTextNode("\n\n" + fence + language + "\n" + text.trimEnd() + "\n" + fence + "\n\n"));
  }
  for (const heading of copy.querySelectorAll("h1,h2,h3,h4,h5,h6")) heading.prepend("#".repeat(Number(heading.tagName[1])) + " ");
  for (const line of copy.querySelectorAll("p,li,blockquote,br,h1,h2,h3,h4,h5,h6")) {
    if (line.matches("li,blockquote")) line.prepend(line.matches("li") ? "- " : "> ");
    line.after("\n");
  }
  return copy.textContent.trim();
}

function visibleMessages(timelines) {
  const seen = new Set();
  return timelines.flatMap(timeline => [...timeline.querySelectorAll("[data-message-id]")].flatMap(node => {
    const id = node.dataset.messageId;
    if (seen.has(id) || node.closest("[hidden], [inert]")) return [];
    const content = visibleMarkdown(node);
    if (!content) return [];
    seen.add(id);
    return [{ role: node.dataset.messageRole, time: node.querySelector("time")?.dateTime ?? node.dataset.createdAt, content }];
  }));
}

function markdownFilename(title) {
  return titleText(title).replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 100) + ".md";
}

function downloadMarkdown(page, name, content) {
  const url = page.URL.createObjectURL(new page.Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = page.document.createElement("a");
  link.download = name;
  link.href = url;
  page.document.body.append(link);
  link.click();
  link.remove();
  page.setTimeout(() => page.URL.revokeObjectURL(url), 1000);
}

return { historyMessages, conversationMarkdown, visibleMessages, markdownFilename, downloadMarkdown };
})();
modules["src/runtime/export.js"] = (() => {
const { conversationMarkdown, downloadMarkdown, markdownFilename } = modules["src/adapters/markdown.mjs"];
const { control, element, shadowHost } = modules["src/runtime/controls.js"];

function markdownExport(page, load, notify, lifetime) {
  let active;
  lifetime.addEventListener("abort", () => active?.close(), { once: true });
  return async function open(ref) {
    if (active?.open) return;
    const document = page.document;
    const { host, shadow } = shadowHost(document, "export");
    const dialog = element(document, "dialog", "ir-export");
    active = dialog;
    dialog.setAttribute("aria-labelledby", "ir-export-heading");
    const heading = element(document, "h2", "", "导出 Markdown");
    heading.id = "ir-export-heading";
    const file = element(document, "div", "ir-export-file");
    file.translate = false;
    const status = element(document, "p", "", "正在读取会话…");
    status.setAttribute("role", "status");
    const actions = element(document, "div", "ir-export-actions");
    const cancel = control(document, "取消", "取消", () => dialog.close());
    let usePicker = typeof page.showSaveFilePicker === "function";
    const saveLabel = () => usePicker ? "选择保存位置…" : "下载 Markdown";
    const save = control(document, saveLabel(), saveLabel(), write);
    save.disabled = true;
    const selection = new AbortController();
    const signal = AbortSignal.any([lifetime, selection.signal]);
    let content, name, writing = false;
    actions.append(cancel, save);
    dialog.append(heading, file, status, actions); shadow.append(dialog); document.body.append(host);
    dialog.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      selection.abort(); host.remove();
      if (active === dialog) active = null;
    }, { once: true });
    dialog.showModal();
    try {
      const history = await load(ref, signal);
      if (signal.aborted || !dialog.open) return;
      if (!history.messages.length) { status.textContent = "此会话没有可导出的消息"; return; }
      name = markdownFilename(history.title);
      content = conversationMarkdown(history.title, history.messages);
      file.textContent = name;
      status.textContent = history.visible ? "仅导出当前可见消息" : `共 ${history.messages.length} 条消息`;
      save.disabled = false;
    } catch {
      if (!signal.aborted) status.textContent = "无法读取此会话的消息";
    }
    async function write() {
      if (writing || signal.aborted) return;
      writing = true; cancel.disabled = save.disabled = true;
      try {
        if (usePicker) {
          const handle = await page.showSaveFilePicker({ suggestedName: name, types: [
            { description: "Markdown", accept: { "text/markdown": [".md"] } }
          ] });
          if (signal.aborted || !dialog.open) return;
          const stream = await handle.createWritable();
          try { await stream.write(content); await stream.close(); }
          catch (error) { await stream.abort().catch(() => {}); throw error; }
        } else downloadMarkdown(page, name, content);
        if (!signal.aborted) { dialog.close(); notify(usePicker ? "Markdown 已保存" : "已请求下载 Markdown"); }
      } catch (error) {
        if (error.name === "AbortError") { dialog.close(); return; }
        if (["SecurityError", "NotSupportedError"].includes(error.name)) {
          usePicker = false;
          save.textContent = save.title = saveLabel();
          save.setAttribute("aria-label", saveLabel());
          status.textContent = "此窗口无法打开保存选择器，可通过下载保存。";
        } else status.textContent = "保存失败，请重试或选择其他位置。";
      } finally {
        writing = false; cancel.disabled = save.disabled = false;
      }
    }
  };
}

return { markdownExport };
})();
modules["src/runtime/recovery.js"] = (() => {
const { RECOVERY_MAX_BATCH, RECOVERY_MAX_PROMPT, recoveryCandidates, recoveryPresets } = modules["src/adapters/recovery.mjs"];
const { boxOf, element, icon, iconButton, shadowHost } = modules["src/runtime/controls.js"];

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatClock(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatRowTime(ms, now, lang) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms), current = new Date(now);
  const clock = formatClock(ms);
  if (date.getFullYear() === current.getFullYear() && date.getMonth() === current.getMonth() && date.getDate() === current.getDate()) {
    return clock;
  }
  const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1);
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) {
    return lang === "en" ? `Yesterday ${clock}` : `昨天 ${clock}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}

function countLabel(n, lang) {
  return lang === "en" ? `${n} thread${n === 1 ? "" : "s"}` : `${n} 个会话`;
}

function outcomeBadge(outcome, lang) {
  const map = lang === "en" ? {
    dispatched: ["Dispatched", "rich"],
    skipped_running: ["Running", "ok"],
    skipped_changed: ["State changed", "neutral"],
    skipped_duplicate: ["Already sent", "neutral"],
    skipped_blocked: ["Blocked", "low"],
    failed: ["Failed", "critical"]
  } : {
    dispatched: ["已派发", "rich"],
    skipped_running: ["运行中", "ok"],
    skipped_changed: ["状态已变更", "neutral"],
    skipped_duplicate: ["已派发过", "neutral"],
    skipped_blocked: ["有待确认项", "low"],
    failed: ["派发失败", "critical"]
  };
  return map[outcome] ?? null;
}

function summarizeResults(results, { probe, remainingCount, lang }) {
  const counts = { dispatched: 0, skipped_running: 0, skipped_changed: 0, skipped_duplicate: 0, skipped_blocked: 0, failed: 0 };
  for (const item of results ?? []) if (Object.hasOwn(counts, item.outcome)) counts[item.outcome]++;
  const skipped = counts.skipped_running + counts.skipped_changed + counts.skipped_duplicate + counts.skipped_blocked;
  if (probe && counts.dispatched === 1 && skipped === 0 && counts.failed === 0 && remainingCount > 0) {
    return {
      tone: "ok",
      text: lang === "en"
        ? "Dispatched 1 thread to verify. Recover the rest once it looks healthy."
        : "已先派发 1 个会话，可观察恢复情况后再处理剩余项。"
    };
  }
  const parts = [];
  if (counts.dispatched > 0) {
    parts.push(lang === "en" ? `Dispatched ${counts.dispatched}` : `已派发 ${counts.dispatched} 个`);
  }
  if (skipped > 0) {
    const reasons = [];
    if (counts.skipped_running) reasons.push(lang === "en" ? `${counts.skipped_running} running` : `${counts.skipped_running} 个运行中`);
    if (counts.skipped_changed) reasons.push(lang === "en" ? `${counts.skipped_changed} state changed` : `${counts.skipped_changed} 个状态已变更`);
    if (counts.skipped_duplicate) reasons.push(lang === "en" ? `${counts.skipped_duplicate} already sent` : `${counts.skipped_duplicate} 个已派发过`);
    if (counts.skipped_blocked) reasons.push(lang === "en" ? `${counts.skipped_blocked} blocked` : `${counts.skipped_blocked} 个待确认或无模型配置`);
    parts.push(lang === "en" ? `skipped ${skipped} (${reasons.join(", ")})` : `跳过 ${skipped} 个（${reasons.join("、")}）`);
  }
  if (counts.failed > 0) {
    parts.push(lang === "en" ? `${counts.failed} failed` : `失败 ${counts.failed} 个`);
  }
  if (!parts.length) {
    return { tone: "neutral", text: lang === "en" ? "No threads were dispatched." : "本次未派发任何会话。" };
  }
  return {
    tone: counts.failed > 0 ? "warning" : counts.dispatched > 0 ? "ok" : "neutral",
    text: lang === "en" ? parts.join(", ") + "." : parts.join("，") + "。"
  };
}

function createRecovery(page, { sidebar, openThread, readDetail, dispatchBatch, afterDispatch }) {
  const document = page.document;
  const { host, shadow } = shadowHost(document, "recovery");
  host.hidden = true;

  const banner = element(document, "div", "ir-recovery-banner");
  banner.translate = false;
  const dot = element(document, "span", "ir-recovery-dot");
  dot.setAttribute("aria-hidden", "true");
  const summary = element(document, "span", "ir-recovery-summary");
  const toggleButton = element(document, "button", "ir-button ir-recovery-toggle");
  toggleButton.type = "button";
  toggleButton.setAttribute("aria-haspopup", "dialog");
  toggleButton.setAttribute("aria-expanded", "false");
  banner.append(dot, summary, toggleButton);

  const panel = element(document, "section", "ir-detail ir-recovery-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "false");
  panel.popover = "manual";
  panel.translate = false;

  const head = element(document, "header", "ir-recovery-head");
  const headText = element(document, "div", "ir-recovery-head-text");
  const titleNode = element(document, "strong", "ir-recovery-heading");
  const metaNode = element(document, "p", "ir-recovery-meta");
  headText.append(titleNode, metaNode);
  const closeButton = iconButton(document, "close", "", () => close());
  closeButton.classList.add("ir-recovery-close");
  head.append(headText, closeButton);

  const body = element(document, "div", "ir-recovery-body");
  const doneBox = element(document, "div", "ir-recovery-done");
  doneBox.hidden = true;
  const doneTitle = element(document, "p", "ir-recovery-done-title");
  const doneDetail = element(document, "p", "ir-recovery-done-detail");
  const doneClose = element(document, "button", "ir-button ir-recovery-secondary");
  doneClose.type = "button";
  doneClose.addEventListener("click", () => close());
  doneBox.append(doneTitle, doneDetail, doneClose);

  const primarySection = element(document, "div", "ir-recovery-group");
  const primaryBar = element(document, "div", "ir-recovery-bar");
  const primaryHeading = element(document, "span", "ir-recovery-section-label");
  const selectAllButton = element(document, "button", "ir-button ir-recovery-link");
  selectAllButton.type = "button";
  primaryBar.append(primaryHeading, selectAllButton);
  const primaryList = element(document, "ul", "ir-recovery-list");
  primarySection.append(primaryBar, primaryList);

  const earlierDetails = element(document, "details", "ir-recovery-earlier");
  earlierDetails.hidden = true;
  const earlierSummary = element(document, "summary");
  const earlierChevron = icon(document, "chevron");
  const earlierLabel = element(document, "span");
  earlierSummary.append(earlierChevron, earlierLabel);
  const earlierList = element(document, "ul", "ir-recovery-list");
  earlierDetails.append(earlierSummary, earlierList);
  earlierDetails.addEventListener("toggle", () => { layout(); if (earlierDetails.open) queueDetails(); });

  body.append(doneBox, primarySection, earlierDetails);

  const promptSection = element(document, "div", "ir-recovery-prompt");
  const promptHead = element(document, "div", "ir-recovery-prompt-head");
  const promptLabel = element(document, "label", "ir-recovery-section-label");
  promptLabel.htmlFor = "ir-recovery-prompt-input";
  const presetGroup = element(document, "div", "ir-pills ir-recovery-presets");
  presetGroup.setAttribute("role", "radiogroup");
  const presetIds = ["safe", "short", "custom"];
  const presetButtons = presetIds.map((id, index) => {
    const btn = element(document, "button", "ir-button");
    btn.type = "button";
    btn.dataset.preset = id;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(id === "safe"));
    btn.tabIndex = id === "safe" ? 0 : -1;
    btn.addEventListener("click", () => selectPreset(id));
    btn.addEventListener("keydown", event => {
      const next = { ArrowLeft: (index + presetIds.length - 1) % presetIds.length, ArrowRight: (index + 1) % presetIds.length,
        Home: 0, End: presetIds.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      presetButtons[next].focus();
      selectPreset(presetIds[next]);
    });
    presetGroup.append(btn);
    return btn;
  });
  promptHead.append(promptLabel, presetGroup);
  const textarea = element(document, "textarea", "ir-recovery-input");
  textarea.id = "ir-recovery-prompt-input";
  textarea.rows = 2;
  textarea.maxLength = RECOVERY_MAX_PROMPT;
  textarea.addEventListener("input", () => {
    if (presetMode !== "custom") {
      presetMode = "custom";
      syncPresetControls();
    }
    syncFooter();
  });
  promptSection.append(promptHead, textarea);

  const footer = element(document, "footer", "ir-recovery-foot");
  const statusOutput = element(document, "output", "ir-recovery-status");
  statusOutput.setAttribute("aria-live", "polite");
  const actions = element(document, "div", "ir-recovery-actions");
  const probeButton = element(document, "button", "ir-button ir-recovery-secondary ir-recovery-probe");
  probeButton.type = "button";
  probeButton.addEventListener("click", () => void runRecovery(true));
  const submitButton = element(document, "button", "ir-button ir-recovery-primary ir-recovery-submit");
  submitButton.type = "button";
  submitButton.addEventListener("click", () => void runRecovery(false));
  actions.append(probeButton, submitButton);
  footer.append(statusOutput, actions);

  panel.append(head, body, promptSection, footer);
  shadow.append(banner, panel);

  let currentLang = "zh";
  let currentEnv = null, currentGeneration = null, canDispatch = false, currentNow = Date.now();
  let model = { all: [], primary: [], earlier: [], wave: [], isBurst: false, waveAt: null, commonProvider: null };
  let open = false, dispatching = false;
  let presetMode = "safe";
  let lastResult = null; // { results, probe, remainingCount } | { error }
  let lastRenderSignature = "";
  const seenTokens = new Map(); // key -> token
  const selected = new Set(); // token
  const detailCache = new Map(); // cacheKey -> { status, failure }
  const detailQueue = [];
  const rowOutcomes = new Map(); // token -> outcome string
  let detailInFlight = 0;
  let detailAbort = null, dispatchAbort = null;
  let disposed = false;

  textarea.value = recoveryPresets(currentLang).safe.text;

  function cacheKeyFor(item) {
    return `${currentEnv}:${currentGeneration}:${item.token}`;
  }

  function isBlockedByDetail(item) {
    return detailCache.get(cacheKeyFor(item))?.failure?.hasPendingRequest === true;
  }

  function selectableCandidates() {
    return model.all.filter(item => !isBlockedByDetail(item) && rowOutcomes.get(item.token) !== "dispatched");
  }

  function selectedCandidates() {
    return selectableCandidates().filter(item => selected.has(item.token));
  }

  function selectPreset(mode) {
    presetMode = mode;
    const presets = recoveryPresets(currentLang);
    if (mode === "safe" || mode === "short") {
      textarea.value = presets[mode].text;
    } else {
      textarea.focus();
    }
    syncPresetControls();
    syncFooter();
  }

  function syncPresetControls() {
    const presets = recoveryPresets(currentLang);
    promptLabel.textContent = currentLang === "en" ? "Recovery prompt" : "恢复消息";
    presetGroup.setAttribute("aria-label", currentLang === "en" ? "Recovery prompt presets" : "恢复消息预设");
    textarea.placeholder = currentLang === "en"
      ? "Enter the message to send to selected threads…"
      : "输入要发送到选中会话的消息…";
    for (const btn of presetButtons) {
      const id = btn.dataset.preset;
      btn.textContent = presets[id].label;
      btn.setAttribute("aria-checked", String(presetMode === id));
      btn.tabIndex = presetMode === id ? 0 : -1;
      btn.disabled = dispatching;
    }
    textarea.disabled = dispatching;
  }

  function syncFooter() {
    const chosen = selectedCandidates();
    const promptText = textarea.value.trim();
    const disabled = dispatching || !chosen.length || !promptText;
    const batchCount = Math.min(chosen.length, RECOVERY_MAX_BATCH);
    probeButton.hidden = chosen.length < 2;
    probeButton.disabled = disabled;
    probeButton.textContent = currentLang === "en" ? "Try 1 first" : "先试 1 个";
    submitButton.disabled = disabled;
    if (chosen.length === 1) {
      submitButton.textContent = currentLang === "en" ? "Recover 1 thread" : "恢复这 1 个";
    } else if (chosen.length > 1) {
      submitButton.textContent = currentLang === "en"
        ? `Recover selected (${batchCount})`
        : `恢复选中 (${batchCount})`;
    } else {
      submitButton.textContent = currentLang === "en" ? "Recover selected" : "恢复选中";
    }
    if (dispatching) {
      statusOutput.dataset.tone = "neutral";
      statusOutput.textContent = currentLang === "en" ? "Checking and dispatching…" : "正在逐条校验并派发…";
    } else if (lastResult?.error) {
      statusOutput.dataset.tone = "warning";
      statusOutput.textContent = lastResult.error;
    } else if (lastResult?.results) {
      const info = summarizeResults(lastResult.results, {
        probe: lastResult.probe,
        remainingCount: model.all.filter(item => rowOutcomes.get(item.token) !== "dispatched").length,
        lang: currentLang
      });
      statusOutput.dataset.tone = info.tone;
      statusOutput.textContent = info.text;
    } else if (chosen.length > RECOVERY_MAX_BATCH) {
      statusOutput.dataset.tone = "neutral";
      statusOutput.textContent = currentLang === "en"
        ? `Up to ${RECOVERY_MAX_BATCH} threads per batch; the first ${RECOVERY_MAX_BATCH} will be sent.`
        : `每次最多派发 ${RECOVERY_MAX_BATCH} 个会话，本次将先处理前 ${RECOVERY_MAX_BATCH} 个。`;
    } else {
      statusOutput.dataset.tone = "neutral";
      statusOutput.textContent = currentLang === "en"
        ? "Each thread is rechecked before staggered dispatch."
        : "派发前会逐条复核状态，并错峰发送。";
    }
  }

  function renderRow(item, inPrimary) {
    const li = element(document, "li", "ir-recovery-item");
    li.dataset.threadId = item.threadId;
    const detailState = detailCache.get(cacheKeyFor(item));
    const failure = detailState?.failure;
    const outcome = rowOutcomes.get(item.token);
    const blocked = failure?.hasPendingRequest === true;
    const alreadySent = outcome === "dispatched";

    const checkbox = element(document, "input", "ir-recovery-check");
    checkbox.type = "checkbox";
    checkbox.checked = !blocked && !alreadySent && selected.has(item.token);
    checkbox.disabled = dispatching || blocked || alreadySent;
    checkbox.setAttribute("aria-label", currentLang === "en" ? `Select ${item.title}` : `选择 ${item.title}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(item.token);
      else selected.delete(item.token);
      syncHeaderAndControls();
      syncFooter();
    });

    const content = element(document, "div", "ir-recovery-item-body");
    const top = element(document, "div", "ir-recovery-item-top");
    const titleButton = element(document, "button", "ir-recovery-title", item.title);
    titleButton.type = "button";
    titleButton.title = item.title;
    titleButton.setAttribute("aria-label", currentLang === "en" ? `Open ${item.title} to inspect` : `打开会话「${item.title}」查看`);
    titleButton.addEventListener("click", () => openThread(item.key));

    const timeNode = element(document, "span", "ir-recovery-time", formatRowTime(item.failedAt, currentNow, currentLang));
    top.append(titleButton);
    if (outcome) {
      const badgeInfo = outcomeBadge(outcome, currentLang);
      if (badgeInfo) {
        const chip = element(document, "span", "ir-source ir-recovery-outcome", badgeInfo[0]);
        if (badgeInfo[1] !== "neutral") chip.dataset.tone = badgeInfo[1];
        top.append(chip);
      }
    }
    if (timeNode.textContent) top.append(timeNode);

    const meta = element(document, "div", "ir-recovery-item-meta");
    const showProvider = item.providerLabel && (!inPrimary || !model.commonProvider);
    if (showProvider) {
      meta.append(element(document, "span", "ir-recovery-provider", item.providerLabel));
    }
    const errNode = element(document, "span", "ir-recovery-error");
    if (!detailState || detailState.status === "loading") {
      errNode.textContent = currentLang === "en" ? "Loading failure details…" : "正在读取失败详情…";
      errNode.dataset.loading = "true";
    } else if (detailState.status === "error") {
      errNode.textContent = currentLang === "en" ? "Could not load failure details" : "暂无法读取失败详情";
    } else if (failure?.error) {
      errNode.textContent = failure.error;
      errNode.title = failure.error;
    } else {
      errNode.textContent = currentLang === "en" ? "No error details recorded" : "未记录具体错误";
    }
    meta.append(errNode);
    content.append(top, meta);

    const tags = [];
    if (failure?.hasFileChange) tags.push([currentLang === "en" ? "Edited files" : "含文件改动", "low"]);
    if (failure?.hasCommandOrTool) tags.push([currentLang === "en" ? "Ran tools" : "含命令/工具", "low"]);
    if (item.hasActiveChild) tags.push([currentLang === "en" ? "Active subtask" : "含活跃子任务", "low"]);
    if (failure?.hasPendingRequest) tags.push([currentLang === "en" ? "Pending request" : "待确认请求", "low"]);
    if (item.viewed) tags.push([currentLang === "en" ? "Viewed" : "已查看", "neutral"]);
    if (tags.length) {
      const tagRow = element(document, "div", "ir-recovery-tags");
      for (const [label, tone] of tags) {
        const tag = element(document, "span", "ir-source", label);
        if (tone !== "neutral") tag.dataset.tone = tone;
        tagRow.append(tag);
      }
      content.append(tagRow);
    }

    li.append(checkbox, content);
    return li;
  }

  function syncHeaderAndControls() {
    titleNode.textContent = currentLang === "en" ? "Recover failed threads" : "批量恢复失败会话";
    const closeLabel = currentLang === "en" ? "Close recovery panel" : "关闭批量恢复面板";
    closeButton.setAttribute("aria-label", closeLabel);
    closeButton.dataset.irTip = closeLabel;
    doneClose.textContent = currentLang === "en" ? "Close" : "关闭";

    const waveClock = formatClock(model.waveAt);
    if (model.all.length === 0) {
      metaNode.textContent = currentLang === "en" ? "No failed threads remaining" : "当前已无待恢复的失败会话";
    } else if (model.isBurst) {
      const base = model.commonProvider
        ? (currentLang === "en"
          ? `${waveClock} burst · ${model.primary.length} from ${model.commonProvider}`
          : `${waveClock} 集中失败 · ${model.primary.length} 个来自 ${model.commonProvider}`)
        : (currentLang === "en"
          ? `${waveClock} burst · ${countLabel(model.primary.length, "en")}`
          : `${waveClock} 集中失败 · ${countLabel(model.primary.length, "zh")}`);
      const extra = model.earlier.length
        ? (currentLang === "en" ? ` · ${model.earlier.length} earlier` : ` · 另有 ${model.earlier.length} 个更早`)
        : "";
      metaNode.textContent = base + extra;
    } else if (model.earlier.length) {
      metaNode.textContent = currentLang === "en"
        ? `${model.primary.length} in last 24h · ${model.earlier.length} earlier`
        : `近 24 小时 ${model.primary.length} 个 · 另有 ${model.earlier.length} 个更早`;
    } else {
      metaNode.textContent = currentLang === "en"
        ? `${model.all.length} failed thread${model.all.length === 1 ? "" : "s"}`
        : `共 ${model.all.length} 个失败会话`;
    }

    const primarySelectable = model.primary.filter(item => !isBlockedByDetail(item) && rowOutcomes.get(item.token) !== "dispatched");
    const primaryAllSelected = primarySelectable.length > 0 && primarySelectable.every(item => selected.has(item.token));
    primaryHeading.textContent = model.isBurst
      ? (currentLang === "en" ? `Latest burst (${model.primary.length})` : `本波失败 (${model.primary.length})`)
      : (currentLang === "en" ? `Failed threads (${model.primary.length})` : `当前失败 (${model.primary.length})`);
    selectAllButton.textContent = primaryAllSelected
      ? (currentLang === "en" ? "Clear selection" : "取消全选")
      : (currentLang === "en" ? "Select all" : "全选");
    selectAllButton.disabled = dispatching || primarySelectable.length === 0;
    selectAllButton.onclick = () => {
      if (primaryAllSelected) {
        for (const item of primarySelectable) selected.delete(item.token);
      } else {
        for (const item of primarySelectable) selected.add(item.token);
      }
      renderLists(true);
      syncHeaderAndControls();
      syncFooter();
    };
    earlierLabel.textContent = currentLang === "en"
      ? `Earlier failures (${model.earlier.length}, unchecked by default)`
      : `更早失败（${model.earlier.length} 个，默认不勾选）`;
  }

  function buildListSignature() {
    return JSON.stringify([
      currentLang,
      dispatching,
      model.isBurst,
      model.commonProvider,
      model.primary.map(item => [item.token, item.title, item.failedAt, item.viewed, item.hasActiveChild,
        detailCache.get(cacheKeyFor(item))?.status, detailCache.get(cacheKeyFor(item))?.failure,
        rowOutcomes.get(item.token), selected.has(item.token)]),
      model.earlier.map(item => [item.token, item.title, item.failedAt, item.viewed, item.hasActiveChild,
        detailCache.get(cacheKeyFor(item))?.status, detailCache.get(cacheKeyFor(item))?.failure,
        rowOutcomes.get(item.token), selected.has(item.token)])
    ]);
  }

  function renderLists(force = false) {
    const empty = model.all.length === 0;
    doneBox.hidden = !empty;
    primarySection.hidden = empty;
    earlierDetails.hidden = empty || model.earlier.length === 0;
    promptSection.hidden = empty;
    footer.hidden = empty;
    if (empty) {
      doneTitle.textContent = currentLang === "en"
        ? "All failed threads in this batch have been handled"
        : "本批失败会话已全部处理";
      doneDetail.textContent = lastResult?.results
        ? summarizeResults(lastResult.results, { probe: lastResult.probe, remainingCount: 0, lang: currentLang }).text
        : (lastResult?.error ?? "");
      lastRenderSignature = "empty:" + currentLang + ":" + doneDetail.textContent;
      return;
    }
    const signature = buildListSignature();
    if (!force && signature === lastRenderSignature) return;
    lastRenderSignature = signature;
    primaryList.replaceChildren(...model.primary.map(item => renderRow(item, true)));
    earlierList.replaceChildren(...model.earlier.map(item => renderRow(item, false)));
  }

  function syncBanner() {
    const waveClock = formatClock(model.waveAt);
    if (model.isBurst) {
      summary.textContent = currentLang === "en"
        ? `${waveClock} · ${model.primary.length} failed`
        : `${waveClock} 集中失败 · ${model.primary.length} 个`;
      summary.title = model.earlier.length
        ? (currentLang === "en"
          ? `${waveClock} burst: ${model.primary.length} failed, plus ${model.earlier.length} earlier`
          : `${waveClock} 集中失败 ${model.primary.length} 个，另有 ${model.earlier.length} 个更早失败`)
        : summary.textContent;
    } else if (model.all.length === 1) {
      summary.textContent = currentLang === "en" ? "1 failed thread left" : "剩余 1 个失败会话";
      summary.title = summary.textContent;
    } else if (model.all.length >= 2) {
      summary.textContent = currentLang === "en"
        ? `${model.all.length} failed threads`
        : `失败会话 · ${model.all.length} 个`;
      summary.title = summary.textContent;
    } else {
      summary.textContent = currentLang === "en" ? "Batch recovery" : "批量恢复";
      summary.title = summary.textContent;
    }
    toggleButton.textContent = open
      ? (currentLang === "en" ? "Hide" : "收起")
      : (currentLang === "en" ? "Recover" : "恢复");
    toggleButton.setAttribute("aria-expanded", String(open));
    banner.dataset.open = String(open);
  }

  function layout() {
    if (!open || !panel.matches(":popover-open")) return;
    const box = boxOf(banner);
    const rect = panel.getBoundingClientRect();
    const width = rect.width || Math.min(420, page.innerWidth - 16);
    const height = rect.height || 300;
    let left = 8, top = 8;
    if (box) {
      if (box.right + 8 + width + 8 <= page.innerWidth) {
        left = box.right + 8;
        top = Math.max(8, Math.min(box.top, page.innerHeight - height - 8));
      } else {
        left = Math.max(8, Math.min(box.left, page.innerWidth - width - 8));
        top = Math.max(8, Math.min(box.bottom + 6, page.innerHeight - height - 8));
      }
    }
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function pumpDetails() {
    if (!open || disposed || !currentEnv || !readDetail) return;
    while (detailInFlight < 3 && detailQueue.length) {
      const { item, env, generation, key } = detailQueue.shift();
      if (!open || disposed || env !== currentEnv || generation !== currentGeneration) continue;
      const pending = detailCache.get(key);
      if (pending?.status !== "loading") continue;
      detailInFlight++;
      const signal = AbortSignal.any([detailAbort.signal, AbortSignal.timeout(8000)]);
      Promise.resolve().then(() => readDetail(env, item.threadId, signal)).then(detail => {
        if (disposed || detailCache.get(key) !== pending) return;
        const failure = detail?.latestFailure && detail.latestFailure.runId === item.expectedRunId
          ? detail.latestFailure
          : detail?.latestFailure ?? null;
        detailCache.set(key, { status: "ready", failure });
        if (failure?.hasPendingRequest) selected.delete(item.token);
      }).catch(() => {
        if (disposed || detailCache.get(key) !== pending) return;
        if (!signal.aborted) detailCache.set(key, { status: "error", failure: null });
        else detailCache.delete(key);
      }).finally(() => {
        detailInFlight--;
        if (!disposed && open && env === currentEnv && generation === currentGeneration) {
          renderLists();
          syncHeaderAndControls();
          syncFooter();
          layout();
          pumpDetails();
        }
      });
    }
  }

  function queueDetails() {
    if (!open || !currentEnv || !readDetail) return;
    const targets = earlierDetails.open ? model.all : model.primary;
    for (const item of targets) {
      const key = cacheKeyFor(item);
      if (detailCache.has(key)) continue;
      detailCache.set(key, { status: "loading", failure: null });
      detailQueue.push({ item, env: currentEnv, generation: currentGeneration, key });
    }
    pumpDetails();
  }

  function openPanel() {
    if (open || !canDispatch || host.hidden) return;
    open = true;
    detailAbort?.abort();
    detailAbort = new AbortController();
    syncBanner();
    syncHeaderAndControls();
    syncPresetControls();
    renderLists(true);
    syncFooter();
    if (!panel.matches(":popover-open")) panel.showPopover();
    layout();
    queueDetails();
    closeButton.focus({ preventScroll: true });
  }

  function close() {
    if (!open) return;
    open = false;
    detailAbort?.abort();
    detailAbort = null;
    detailQueue.length = 0;
    if (panel.matches(":popover-open")) panel.hidePopover();
    if (model.all.length < 2) {
      lastResult = null;
      host.hidden = true;
    }
    syncBanner();
  }

  async function runRecovery(probe) {
    if (!open || dispatching || !canDispatch || !currentEnv) return;
    const text = textarea.value.trim();
    if (!text) return;
    const chosen = selectedCandidates();
    if (!chosen.length) return;
    const targets = probe ? chosen.slice(0, 1) : chosen.slice(0, RECOVERY_MAX_BATCH);
    dispatching = true;
    lastResult = null;
    dispatchAbort?.abort();
    dispatchAbort = new AbortController();
    const env = currentEnv, { signal } = dispatchAbort;
    syncPresetControls();
    renderLists(true);
    syncHeaderAndControls();
    syncFooter();
    try {
      const response = await dispatchBatch(env, targets.map(({ threadId, expectedRunId }) => ({ threadId, expectedRunId })), text, signal);
      if (signal.aborted) return;
      const results = Array.isArray(response?.results) ? response.results : [];
      for (const item of results) {
        const token = `${env}:${item.threadId}:${item.expectedRunId}`;
        rowOutcomes.set(token, item.outcome);
        if (item.outcome !== "failed") selected.delete(token);
      }
      lastResult = { results, probe };
      afterDispatch?.();
    } catch (error) {
      if (signal.aborted) return;
      lastResult = {
        error: currentLang === "en"
          ? "Could not dispatch batch recovery. Check the local daemon connection and try again."
          : (error?.message || "批量恢复请求未完成，请检查本机连接后重试。")
      };
    } finally {
      if (!signal.aborted) {
        dispatching = false;
        dispatchAbort = null;
        syncPresetControls();
        renderLists(true);
        syncHeaderAndControls();
        syncFooter();
        layout();
      }
    }
  }

  toggleButton.addEventListener("click", event => {
    event.stopPropagation();
    if (open) close();
    else openPanel();
  });
  banner.addEventListener("click", event => {
    if (event.target === toggleButton || toggleButton.contains(event.target)) return;
    if (open) close();
    else openPanel();
  });

  function onKeydown(event) {
    if (open && event.key === "Escape") {
      event.preventDefault();
      close();
      toggleButton.focus({ preventScroll: true });
    }
  }
  function onPointerDown(event) {
    if (!open) return;
    if (!event.composedPath().includes(host)) close();
  }
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("pointerdown", onPointerDown, true);

  function resetEnvironment() {
    detailAbort?.abort();
    detailAbort = null;
    dispatchAbort?.abort();
    dispatchAbort = null;
    detailQueue.length = 0;
    detailCache.clear();
    rowOutcomes.clear();
    selected.clear();
    seenTokens.clear();
    lastResult = null;
    lastRenderSignature = "";
    dispatching = false;
    if (open) close();
  }

  function findMountTarget(side) {
    const scrollArea = side.querySelector('[data-slot="scroll-area"]') ??
      side.querySelector('[data-slot="scroll-area-viewport"]')?.parentElement;
    if (scrollArea && scrollArea !== side && scrollArea.parentElement && side.contains(scrollArea.parentElement)) {
      return { parent: scrollArea.parentElement, before: scrollArea };
    }
    const content = side.querySelector('[data-slot="sidebar-content"]');
    if (content && side.contains(content)) {
      return { parent: content, before: content.firstElementChild };
    }
    return null;
  }

  function mount() {
    if (disposed) return;
    const side = sidebar();
    if (!side) return;
    const target = findMountTarget(side);
    if (!target) {
      host.remove();
      return;
    }
    if (host.parentNode !== target.parent || host.nextElementSibling !== target.before) {
      target.parent.insertBefore(host, target.before);
    }
    layout();
  }

  function render({ threads, environmentId, generation, providers, lang = "zh", canRecover = false, now = Date.now() }) {
    if (disposed) return;
    const nextLang = lang === "en" ? "en" : "zh";
    if (nextLang !== currentLang) {
      currentLang = nextLang;
      if (presetMode === "safe" || presetMode === "short") {
        textarea.value = recoveryPresets(currentLang)[presetMode].text;
      }
    }
    currentNow = now;
    if (environmentId !== currentEnv || generation !== currentGeneration) {
      currentEnv = environmentId ?? null;
      currentGeneration = generation ?? null;
      resetEnvironment();
    }
    canDispatch = Boolean(canRecover && currentEnv);
    if (!canDispatch) {
      if (open) close();
      host.hidden = true;
      return;
    }
    mount();
    model = recoveryCandidates(threads, currentEnv, { now, providers });
    const activeTokens = new Set(model.all.map(item => item.token));
    for (const token of [...selected]) if (!activeTokens.has(token)) selected.delete(token);
    for (const [key, token] of [...seenTokens]) if (!activeTokens.has(token)) seenTokens.delete(key);
    for (const item of model.all) {
      if (seenTokens.get(item.key) !== item.token) {
        seenTokens.set(item.key, item.token);
        if (item.defaultChecked && !isBlockedByDetail(item)) selected.add(item.token);
        else selected.delete(item.token);
      }
    }
    const visible = model.all.length >= 2 || (open && (model.all.length >= 1 || lastResult !== null || dispatching));
    host.hidden = !visible;
    if (!visible) {
      if (open) close();
      return;
    }
    syncBanner();
    if (open) {
      syncHeaderAndControls();
      syncPresetControls();
      renderLists();
      syncFooter();
      queueDetails();
      layout();
    }
  }

  function dispose() {
    disposed = true;
    detailAbort?.abort();
    dispatchAbort?.abort();
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("pointerdown", onPointerDown, true);
    if (panel.matches(":popover-open")) panel.hidePopover();
    host.remove();
  }

  return { mount, render, layout, close, dispose, isOpen: () => open };
}

return { createRecovery };
})();
modules["src/runtime/index.js"] = (() => {
const { slots, realRows, splitKey, nativeSettings, visibleSettings } = modules["src/adapters/selectors.js"];
const { sameRef, navigateChecked, navigateThread, openHostAccess, openProjectDraft, resolveUnpinFolder, subagentNavigation } = modules["src/adapters/navigation.js"];
const { rightThreadEvents } = modules["src/adapters/right-panel.mjs"];
const { composerKey, composerRoute, composerSelection, composerState, modelSlug, reasoningEffort } = modules["src/adapters/selection.mjs"];
const { groupExecutionChildren, groupRelations, groupUsageChildren, relationSource } = modules["src/adapters/subagents.mjs"];
const { createSnapshotTracker, readLiveDetail } = modules["src/adapters/snapshots.mjs"];
const { sameOriginConnection } = modules["src/adapters/connections.mjs"];
const { activeOrderKey, folderUnpinOrders, folderUnpinView, insertFolderThread, planPin, planReorder, reorderItems, saveFolderOrder } = modules["src/adapters/order.mjs"];
const { isRunning, actionClient, archiveThread, buildCommand } = modules["src/adapters/native-actions.mjs"];
const { archiveInPalette, archiveLabel, extendRowMenus, nativeRowAction, nativeRowShortcut, unreadLabel } = modules["src/adapters/native-menu.mjs"];
const { bindLocalHtmlClient } = modules["src/adapters/local-html-client.mjs"];
const { bindAutoHistory, turnViewEvent } = modules["src/adapters/turn-history.mjs"];
const { bindHostRowMenu, confirmHostDialog, confirmRowUnpin, hostComposerStore, shortcutIds, showWrongFolderNotice } = modules["src/adapters/host-menu.mjs"];
const { deliverNotification, requestNotificationPermission } = modules["src/adapters/notifications.mjs"];
const { accountOverview, sessionOutput, timeMs } = modules["src/adapters/metrics.mjs"];
const { createTpsMeter, tpsHistoryMs, tpsWindowMs } = modules["src/adapters/throughput.mjs"];
const { replyUsage } = modules["src/adapters/reply-usage.mjs"];
const { replyFooters } = modules["src/runtime/reply-usage.js"];
const { paintSidebar } = modules["src/runtime/sidebar-appearance.js"];
const { createStreamTextSampler } = modules["src/runtime/stream-text.js"];
const { decorateRows, promptDuration, rowDrag, rowTools, sharedClock, sidebarOrdering } = modules["src/runtime/rows.js"];
const { commandNames, extensionChoices } = modules["src/runtime/row-commands.js"];
const { createRelations, selectedRelationHistory } = modules["src/runtime/relations.js"];
const { element, control, loadValue, shadowHost, boxOf } = modules["src/runtime/controls.js"];
const { attentionRows, canMarkUnread, rowStatus } = modules["src/runtime/attention.js"];
const { notificationTracker } = modules["src/runtime/notifications.js"];
const { usageInspector } = modules["src/runtime/usage-analysis.js"];
const { usageIndex } = modules["src/runtime/usage-index.js"];
const { createComposer } = modules["src/runtime/composer.js"];
const { createSettings, settingsStore } = modules["src/runtime/settings.js"];
const { locale, localizeShadow, stopTranslations, t } = modules["src/runtime/i18n.js"];
const { desktopClient } = modules["src/runtime/desktop-client.js"];
const { activationAppearance, changeActivation, mountPausedSettings } = modules["src/runtime/activation.js"];

const { pluginUpdateClient, updateOffer } = modules["src/runtime/update-client.js"];
const { version } = modules["src/version.mjs"];

const { isAntigravity, quotaCache, quotaFreshUntil, staleQuotas } = modules["src/adapters/quota-cache.mjs"];
const { historyMessages, visibleMessages } = modules["src/adapters/markdown.mjs"];
const { markdownExport } = modules["src/runtime/export.js"];
const { createRecovery } = modules["src/runtime/recovery.js"];

const rowCss = "li[data-thread-item]:not([inert]):not([inert] *) { container: irisrail-row / inline-size; }\nbody:has(> #irisrail-root[data-project-header-highlight]) [data-testid=\"sidebar-project-folder\"]:not([inert], [inert] *) > button[data-sidebar-row^=\"folder:\"][aria-expanded] {\n  --ir-project-fill: var(--ir-project-closed, light-dark(#f3f1ef, #1a1817));\n  background-color: var(--ir-project-fill);\n  &[aria-expanded=\"true\"] { --ir-project-fill: var(--ir-project-open, light-dark(#ece9e6, #24211f)); }\n  & > span.truncate { font-weight: 600; }\n  @media (hover: hover) {\n    &:hover { background-color: color-mix(in srgb, var(--ir-project-fill) 96%, currentColor); }\n  }\n}\n[inert] [data-irisrail-host=\"subagents\"], [inert] [data-irisrail-host=\"row\"] { display: none; }\nli[data-irisrail-state]:not([inert], [inert] *) > [data-sidebar-row] { position: relative; }\nli[data-irisrail-tint]:not([inert], [inert] *) > [data-sidebar-row],\nli[data-irisrail-tint]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] {\n  background-image: var(--ir-state-gradient);\n}\nli[data-irisrail-tint]:has(> [data-sidebar-row]:is([aria-current=\"page\"], .bg-sidebar-row-active, .bg-sidebar-row-selected)) { --ir-wash-weight: .55; }\nli[data-irisrail-tint] { --ir-tint-scale: var(--ir-row-tint-scale, 1); }\n/* T3 dims quiet rows as a whole until hover or focus. Keep their wash at the shared strength. */\nli[data-irisrail-tint]:has(> [data-sidebar-row].opacity-70:not(:hover, :focus-within)) { --ir-row-opacity: .7; }\nli[data-irisrail-stripe][data-irisrail-state]:not([inert], [inert] *) > [data-sidebar-row]::before,\nli[data-irisrail-stripe][data-irisrail-sortable]:not([data-irisrail-state], [inert], [inert] *) > [data-sidebar-row]:is(:hover,:focus-within)::before {\n  content: \"\"; position: absolute; pointer-events: none; z-index: 11; inset: 50% auto auto 2px;\n  transform: translateY(-50%); height: var(--ir-stripe-height); width: 3px; border-radius: 3px; background: var(--ir-row-line, color-mix(in srgb, var(--ir-state, var(--muted-foreground)) min(100%, calc(85% * var(--ir-row-stripe-scale, 1))), transparent));\n}\nli[data-irisrail-stripe][data-irisrail-state=\"waiting-action\"]:not([inert], [inert] *) > [data-sidebar-row]::before,\nli[data-irisrail-stripe][data-irisrail-state=\"waiting-input\"]:not([inert], [inert] *) > [data-sidebar-row]::before {\n  background: var(--ir-state); box-shadow: 0 0 6px color-mix(in srgb, var(--ir-state) 36%, transparent);\n  opacity: min(1, var(--ir-row-stripe-scale, 1));\n}\n/* The native badge describes this thread, even when a child's failure takes priority on its stripe. */\nli[data-irisrail-state=\"blocked\"] { --ir-wait-ink: var(--ir-state); }\nli[data-irisrail-state]:not([inert], [inert] *)\n  > [data-sidebar-row] span.text-muted-foreground:has(> svg.lucide-circle-dot-dashed) {\n  --ir-badge-ink: var(--ir-wait-ink, var(--color-cyan-500, #06b6d4));\n  color: light-dark(oklch(from var(--ir-badge-ink) .45 min(c, .13) h), oklch(from var(--ir-badge-ink) .79 min(c, .13) h));\n}\nli[data-thread-item]:is(:not([data-irisrail-pin-transfer]):has(> [data-testid=\"sidebar-row-folder\"]), [data-irisrail-unpin-transfer]) > [data-irisrail-host=\"relation-links\"] {\n  --ir-folder-content-inset: calc(var(--spacing, .25rem) * 9 - 5px);\n  --ir-folder-list-indent: 11px;\n}\n/* T3 gives standalone drafts the height of a card with a device footer. */\n[data-testid=\"sidebar-draft-row\"]:not([inert], [inert] *) > div:first-child { height: auto; }\nli:is([data-irisrail-duration], [data-irisrail-hide-timestamp=\"true\"]):not([inert], [inert] *) [data-irisrail-timestamp-slot] > :first-child { display: none; }\nli[data-irisrail-duration]:not([inert], [inert] *) [data-irisrail-timestamp-slot]::before {\n  content: attr(data-irisrail-run-time); font-size: .75rem; line-height: 1; font-variant-numeric: tabular-nums;\n  white-space: nowrap; color: var(--secondary-label, var(--muted-foreground)); align-self: center; pointer-events: none;\n}\nli[data-irisrail-duration]:not([inert], [inert] *) > [data-sidebar-row]:is(:hover, :focus-within) [data-irisrail-timestamp-slot]::before {\n  position: absolute; inset-inline-end: 0; visibility: hidden;\n}\nli[data-irisrail-hide-timestamp=\"true\"]:not([inert], [inert] *) > [data-sidebar-row]:not(:hover, :focus-visible, :has(:focus-visible)) [data-irisrail-timestamp-slot] { min-width: 0; }\nul:is([data-irisrail-ordered], [data-irisrail-preview]) { display: flex; flex-direction: column; }\nul[data-irisrail-preview] > * { order: var(--ir-preview-order) !important; }\n.ir-row-drop { position: fixed; z-index: 30; height: 2px; background: var(--primary); border-radius: 2px; pointer-events: none; }\n[data-irisrail-pin-label] { min-height: 24px; color: var(--muted-foreground); }\n[data-irisrail-pin-label]::before { content: attr(data-irisrail-pin-label); display: block; padding-inline: 8px; line-height: 24px; font-size: .75rem; }\nul:has(> [data-irisrail-pin-transfer]) > [data-irisrail-pin-label] { min-height: 0; }\nul:has(> [data-irisrail-pin-transfer]) > [data-irisrail-pin-label]::before { display: none; }\nli:is([data-irisrail-pin-transfer], [data-irisrail-unpin-transfer]) { padding-block: var(--ir-pin-inset, .125rem); }\nli[inert]:is([data-irisrail-pin-transfer], [data-irisrail-pin-folder], [data-irisrail-unpin-transfer], [data-irisrail-unpin-hold]) { visibility: hidden; }\nli[data-irisrail-measuring] { content-visibility: visible; }\nbutton[data-irisrail-unpin-target] { outline: 1px solid var(--primary); outline-offset: -1px; }\n[data-testid=\"sidebar-row-folder\"] > .contents > .truncate { min-width: 0; flex: 1 1 0%; }\nli:is([data-thread-item], [data-irisrail-state=\"draft\"]):not([inert], [inert] *) > [data-sidebar-row] {\n  position: relative; --ir-stripe-height: calc(100% - 12px);\n}\nli[data-thread-item]:not([inert], [inert] *) [class~=\"group/sidebar-status-slot\"] > .items-stretch:has(> button) { width: max-content; }\n\n.ir-row-grip { position: absolute; z-index: 12; inset-inline-start: 0; top: 50%; transform: translateY(-50%);\n  width: 16px; height: min(100%, max(24px, calc(100% - 6px))); cursor: grab; touch-action: none; user-select: none; }\n[inert] .ir-row-grip { display: none; }\n@property --ir-row-drag-y { syntax: \"<length>\"; inherits: true; initial-value: 0px; }\nli:is([data-irisrail-dragging], [data-irisrail-landing], [data-irisrail-unpin-hold]) {\n  position: relative; z-index: 25; overflow: visible; content-visibility: visible;\n}\nli[data-irisrail-dragging] { pointer-events: none; cursor: grabbing; }\nul:has(> li[data-irisrail-dragging]), ul:has(> li[data-irisrail-dragging]) * { cursor: grabbing !important; }\nli:is([data-irisrail-dragging], [data-irisrail-landing], [data-irisrail-unpin-hold]) > *,\nli:is([data-irisrail-dragging], [data-irisrail-landing])::after { translate: 0 var(--ir-row-drag-y); }\nli:is([data-irisrail-dragging], [data-irisrail-landing])::after { content: \"\"; position: absolute; inset: 0; z-index: -1;\n  pointer-events: none; border-radius: 6px; background: var(--sidebar, var(--background, Canvas)); box-shadow: 0 3px 10px #0003; }\n[data-irisrail-checkpoint=\"true\"] { outline: 2px solid var(--primary); outline-offset: -2px; }\n[data-irisrail-menu] { border-top: 1px solid var(--border, #80808044); padding-top: 3px; margin-top: 3px; }\n[data-irisrail-menu] > button:not([hidden]) { display: block; width: 100%; padding: 5px 8px; border-radius: 5px; font-size: 13px; line-height: 1.4; cursor: pointer; text-align: start; }\n[data-irisrail-menu] > button:is(:hover,:focus-visible) { background: var(--accent, #80808022); }\n\n/* The inline time token contains a text node rather than a separate label and hover controls. */\nli[data-irisrail-hide-timestamp=\"true\"] [data-irisrail-timestamp-slot].truncate.tabular-nums { display: none; }\nli[data-irisrail-duration] [data-irisrail-timestamp-slot].truncate.tabular-nums { font-size: 0; }\nli[data-irisrail-duration] > [data-sidebar-row]:is(:hover, :focus-within) [data-irisrail-timestamp-slot].truncate.tabular-nums::before { position: static; visibility: visible; }\n:is([data-irisrail-state=\"waiting-approval\"]) { --ir-state: var(--color-amber-500, #f59e0b); }\n:is([data-irisrail-state=\"waiting-action\"]),\n:is([data-irisrail-state=\"waiting-input\"]) { --ir-state: var(--color-violet-500, #a855f7); }\n:is([data-irisrail-state=\"running\"]) { --ir-state: var(--color-blue-500, #3b82f6); }\n:is([data-irisrail-state=\"thread-wait\"]) { --ir-state: var(--color-cyan-500, #06b6d4); }\n:is([data-irisrail-state=\"blocked\"]) { --ir-state: var(--color-orange-500, #f97316); }\n:is([data-irisrail-state=\"failed\"]) { --ir-state: var(--color-red-500, #ef4444); }\n:is([data-irisrail-state=\"completed-unread\"]) { --ir-state: var(--color-emerald-500, #10b981); }\n:is([data-irisrail-state=\"idle\"]) { --ir-state: var(--muted-foreground); }\n[data-irisrail-state=\"draft\"] { --ir-state: light-dark(#b78121, #e8b657); }\n\nli[data-irisrail-state=\"waiting-approval\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"waiting-approval\"] {\n  --ir-wash-light: .086; --ir-wash-dark: .066;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .745), oklch(from var(--ir-state) l c h / .49));\n  --ir-task-alpha: var(--ir-row-alpha);\n}\nli[data-irisrail-state=\"running\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"running\"] {\n  --ir-wash-light: .095; --ir-wash-dark: .100;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .79), oklch(from var(--ir-state) l c h / .73));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .875), oklch(from var(--ir-state) l c h / .75));\n}\nli[data-irisrail-state=\"failed\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"failed\"] {\n  --ir-wash-light: .090; --ir-wash-dark: .078;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .685), oklch(from var(--ir-state) l c h / .52));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .76), oklch(from var(--ir-state) l c h / .52));\n}\nli[data-irisrail-state=\"completed-unread\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item:is([data-status=\"completed-unread\"]) {\n  --ir-wash-light: .088; --ir-wash-dark: .072;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .665), oklch(from var(--ir-state) l c h / .48));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .74), oklch(from var(--ir-state) l c h / .48));\n}\nli[data-irisrail-state=\"idle\"],\n:host([data-irisrail-host=relation-links]) .ir-rel-item[data-status=\"idle\"] {\n  --ir-wash-light: .085; --ir-wash-dark: .055;\n  --ir-row-alpha: light-dark(oklch(from var(--ir-state) l c h / .205), oklch(from var(--ir-state) l c h / .16));\n  --ir-task-alpha: light-dark(oklch(from var(--ir-state) l c h / .65), oklch(from var(--ir-state) l c h / .30));\n}\n\n:is([data-irisrail-state], .ir-rel-item[data-status]) {\n  --ir-wash-weight: 1;\n  --ir-row-opacity: 1;\n  --ir-row-line: oklch(from var(--ir-row-alpha) l c h / calc(alpha * var(--ir-row-stripe-scale, 1)));\n  --ir-task-line: oklch(from var(--ir-task-alpha) l c h / calc(alpha * var(--ir-task-stripe-scale, 1)));\n  --ir-wash: light-dark(\n    oklch(from var(--ir-state) .54 min(c, .14) h / calc(var(--ir-wash-light, .10) * var(--ir-wash-weight) * var(--ir-tint-scale, 1) / var(--ir-row-opacity))),\n    oklch(from var(--ir-state) .74 min(c, .14) h / calc(var(--ir-wash-dark, .105) * var(--ir-wash-weight) * var(--ir-tint-scale, 1) / var(--ir-row-opacity))));\n  --ir-state-gradient: linear-gradient(90deg, var(--ir-wash), transparent 80%);\n}\n";
const excludedChat = '[data-slot="sidebar-inner"], [data-slot="composer-host"], [data-side-chat-pane], [data-settings-page-scroll], [data-irisrail-host], [inert], input, textarea, [contenteditable]';
const timelineSelector = "[data-timeline-root], [data-chat-message-timeline]";
const folderOrderKey = "irisrail.folderOrder.v1";
const addToChatLabels = new Set(["Add to chat", "添加到对话", "Zum Chat hinzufügen", "Añadir al chat", "Ajouter à la discussion",
  "チャットに追加", "채팅에 추가", "Adicionar ao chat", "Добавить в чат", "Lägg till i chatten"]);

let activeRoot = null;

function install(page = window, desktop) {
  const document = page.document;
  if (page.top !== page || page.opener || !document.body) return false;
  const existing = document.getElementById("irisrail-root");
  const paused = desktop?.status().enabled === false;
  if (existing && existing === activeRoot && existing.dataset.version === version && (!desktop || existing.dataset.channel === "daemon") &&
      paused === existing.hasAttribute("data-paused")) return true;
  if (!document.querySelector("#root") || !document.querySelector(`${slots.sidebar},${slots.composer},${slots.header},[data-settings-page-scroll]`)) return false;
  const oldUpdate = existing && ["modal", "settings"].map(surface => {
    const shadow = document.querySelector(`[data-irisrail-host="${surface}"]`)?.shadowRoot;
    return shadow?.querySelector(`${surface === "modal" ? "dialog[open] " : ""}[role=tabpanel]:not([hidden]) .ir-updates[data-applying]`);
  }).find(Boolean);
  const resumeUpdates = oldUpdate && { surface: oldUpdate.getRootNode().host.dataset.irisrailHost, target: oldUpdate.dataset.applying };
  const changingMode = existing && existing === activeRoot && paused !== existing.hasAttribute("data-paused");
  const wasModal = changingMode && !!document.querySelector('[data-irisrail-host="modal"]')?.shadowRoot?.querySelector("dialog[open]");
  if (existing) { existing.dispatchEvent(new page.Event(changingMode ? "irisrail:mode-change" : "irisrail:dispose")); existing.remove(); }
  const storage = page.localStorage;
  const root = element(document, "div");
  activeRoot = root;
  root.id = "irisrail-root";
  root.dataset.channel = desktop ? "daemon" : "web";
  root.toggleAttribute("data-paused", paused);
  document.body.append(root);
  if (desktop) document.dispatchEvent(new page.Event("irisrail:activation:v1"));
  const settings = settingsStore(storage);
  if (paused) {
    mountPausedSettings(page, root, desktop, settings.get().lang, wasModal);
    root.dataset.version = version;
    return true;
  }
  root.append(element(document, "style", "", rowCss));
  const frames = new Map(), watches = new Map(), rowFeedback = new Map();
  const connection = id => desktop?.connection(id);
  const connectionGeneration = id => { const link = connection(id); return link ? link.generation ?? true : null; };
  const desktopWindow = !!desktop || page.location.protocol === "t3code:";
  const sameOrigin = sameOriginConnection(page, page.fetch.bind(page), () => { if (!flags.powerSave) refresh(true); });
  const busy = new Set(), childDetails = new Map();
  const meters = new Map(), stream = createStreamTextSampler(document, timelineSelector, excludedChat);
  const zeroMeter = createTpsMeter();
  const idleRate = { value: 0, estimated: false };
  const recentQuotas = quotaCache(storage);
  let flags = settings.get();
  const appearanceStyle = element(document, "style");
  root.append(appearanceStyle);
  function syncRootSettings() {
    localizeShadow(document, flags.lang);
    paintSidebar(appearanceStyle, flags);
    root.toggleAttribute("data-project-header-highlight", flags.projectHeaderHighlight === true);
    root.dataset.externalBrowserLabel = flags.externalBrowser ? t(document, "在系统浏览器中打开") : "";
    const value = flags.autoHistory === true ? "h" : "";
    const language = locale(document, flags.lang);
    if (root.dataset.turnView !== value || root.dataset.turnLanguage !== language) {
      root.dataset.turnView = value; root.dataset.turnLanguage = language;
      document.dispatchEvent(new page.Event(turnViewEvent));
    }
  }
  syncRootSettings();
  let threads = new Map(), related = new Map(), usageChildren = new Map(), promptDurations = new Map();
  let lastHref, previousRoute, lastRefresh = -Infinity, detailRefreshAt = -Infinity;
  let meter, sampledSecond, measuredDetail, textTurn, textStart, firstTurnSince, tps, chart;
  let pendingFrame = 0, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences);
  const subscriptions = new AbortController();
  bindLocalHtmlClient(page, desktop, () => flags.externalBrowser, subscriptions.signal);
  if (!desktopWindow && !globalThis.chrome?.runtime?.id && !page[Symbol.for("irisrail.navigation.dispose")]) {
    bindHostRowMenu(page, subscriptions.signal);
    bindAutoHistory(page, subscriptions.signal);
  }
  const clock = sharedClock(() => {
    render();
    const ref = current(), key = previousRoute?.key, now = Date.now();
    if ((flags.hud || relations.wantsReply(key)) && ref?.threadId && isRunning(threads.get(key)) && now - detailRefreshAt >= 1500) {
      detailRefreshAt = now;
      void watches.get(ref.environmentId)?.tracker.refreshDetail(ref, connectionGeneration(ref.environmentId));
    }
    if (flags.hud && [...threads.values()].some(isRunning)) refresh(false);
  }, page);
  const notices = shadowHost(document, "notices");
  const notice = element(document, "div", "ir-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  notices.shadow.append(notice); root.append(notices.host);
  let undoAction = null, noticeTimer, noticeEnd, noticeRemaining, pulse = 0;
  function hideNotice() {
    page.clearTimeout(noticeTimer);
    noticeTimer = undefined;
    notice.hidden = true;
    if (notice.hasAttribute("popover")) {
      notice.hidePopover();
      notice.removeAttribute("popover");
      notices.shadow.append(notice);
    }
    undoAction = null;
  }
  function clearNotice() { if (!undoAction) hideNotice(); }
  function resumeNotice() {
    if (notice.hidden || noticeTimer !== undefined || notice.matches(":hover, :focus-within")) return;
    noticeEnd = Date.now() + noticeRemaining;
    noticeTimer = page.setTimeout(hideNotice, noticeRemaining);
  }
  function pauseNotice() {
    if (noticeTimer === undefined) return;
    page.clearTimeout(noticeTimer); noticeTimer = undefined;
    noticeRemaining = Math.max(0, noticeEnd - Date.now());
  }
  for (const event of ["pointerenter", "focusin"]) notice.addEventListener(event, pauseNotice);
  for (const event of ["pointerleave", "focusout"]) notice.addEventListener(event, () => page.queueMicrotask(resumeNotice));
  function notify(message, undo, dialog, duration = undo ? 8000 : 4000) {
    if (disposed) return;
    page.clearTimeout(noticeTimer); noticeTimer = undefined;
    undoAction = undo ?? null;
    noticeRemaining = duration;
    notice.replaceChildren(document.createTextNode(message));
    if (undo) notice.append(control(document, "撤销", "撤销归档", async event => {
      event.currentTarget.disabled = true;
      try { await undo(); if (undoAction === undo) notify("已恢复会话"); refresh(true); }
      catch (error) { notify(error.message); }
    }));
    notice.append(control(document, "×", "关闭提示", hideNotice));
    notice.dataset.pulse = String(++pulse % 2);
    notice.hidden = false;
    if (dialog) {
      if (notice.parentNode !== dialog) dialog.append(notice);
      notice.popover = "manual";
      if (!notice.matches(":popover-open")) notice.showPopover();
    } else if (notice.hasAttribute("popover")) {
      notice.hidePopover();
      notice.removeAttribute("popover");
      notices.shadow.append(notice);
    }
    resumeNotice();
  }
  const sidebar = () => document.querySelector(slots.sidebar);
  let draftStore;
  function selection(route, detail, thread, side = false) {
    const data = document.documentElement.dataset[side ? "irisrailSideSelection" : "irisrailSelection"];
    if (data !== undefined) {
      try {
        const selected = JSON.parse(data), resolved = composerSelection(route, null, detail, thread);
        const matches = route && (route.draftId ? route.draftId === selected?.draftId && !selected?.threadId :
          sameRef(route, selected) && !selected?.draftId);
        if (resolved && matches && typeof selected.environmentId === "string") {
          resolved.environmentId = selected.environmentId;
          if (resolved.isDraft && typeof selected.draftThreadKey === "string") resolved.draftThreadKey = selected.draftThreadKey;
          if (typeof selected.instanceId === "string") {
            resolved.instanceId = selected.instanceId; resolved.model = modelSlug(selected.model);
            resolved.effort = reasoningEffort({ effort: selected.effort });
          }
          return resolved;
        }
      } catch {}
    }
    const state = route?.draftId && draftStore ? draftStore.getState() : composerState(storage);
    return composerSelection(route, state, detail, thread);
  }
  const localEnvironment = () => document.documentElement.dataset.irisrailHostEnv || desktop?.status().environmentId || sameOrigin.localEnvironment();
  const isLocalQuotaEnv = env => {
    if (!desktop) return false;
    if (!flags.multiEnvSupport || !env) return true;
    const hostEnv = desktop.status().environmentId || localEnvironment();
    return !hostEnv || env === hostEnv;
  };
  const environmentLabel = (key, parentKey) => {
    const childEnv = splitKey(key)?.environmentId, parentEnv = splitKey(parentKey)?.environmentId;
    if (!childEnv) return null;
    const hostEnv = localEnvironment();
    if (childEnv === parentEnv && (!hostEnv || childEnv === hostEnv)) return null;
    const name = frames.get(childEnv)?.config?.environmentName;
    if (name) return name;
    if (hostEnv && childEnv === hostEnv) return "本机";
    return childEnv.length > 14 ? childEnv.slice(0, 12) + "…" : childEnv;
  };
  function current() {
    const route = composerRoute(page.location.href);
    if (!route?.draftId) return route;
    const environmentId = selection(route)?.environmentId ?? localEnvironment();
    return environmentId ? { environmentId, threadId: null, draftId: route.draftId } : null;
  }
  const dispatch = actionClient(connection);
  const notifications = notificationTracker(value => {
    try { deliverNotification(page, value, () => notify("T3 未能打开提醒中的会话")); }
    catch { notify("系统通知暂时无法投递"); }
  });
  function enableNotifications() {
    requestNotificationPermission(page, permission => {
      if (disposed || !flags.notify) return;
      if (permission === "denied") notify("系统通知权限已关闭，可在系统或浏览器设置中开启");
      if (permission === "unavailable") notify("此窗口暂时无法发送系统通知");
    }, subscriptions.signal);
  }
  const refreshing = new Set(), refreshFailures = new Map();
  function appLocation() {
    return page.location.hash.startsWith("#/") ? new URL(page.location.hash.slice(1), page.location.href) : page.location;
  }
  function accountEnvironment() {
    const route = appLocation();
    const machine = route.pathname.startsWith("/settings/") && new URLSearchParams(route.search).get("machine");
    return current()?.environmentId ?? (machine || (desktop ? localEnvironment() : sameOrigin.environmentId()));
  }
  function quotaState(id, selected = selectedModel(current())) {
    if (!desktop) return;
    const status = desktop.status(), frame = frames.get(id), generation = connectionGeneration(id);
    const provider = frame?.config?.providers?.find(item => item.instanceId === selected?.instanceId);
    if (provider?.proxy || provider?.driver === "magpie" || frame?.quotas?.[selected?.instanceId]?.status === "proxy") return "proxy";
    if (status.connection === "reconnect") return "reconnect";
    if (status.daemon === "offline" || (id && status.environmentId === id && ["connecting", "disconnected"].includes(status.connection))) return "reconnecting";
    if (status.daemon === "waiting") return "loading";
    if (status.daemon === "ready" && status.connection === "disconnected" && !status.environmentId) return "pairingRequired";
    if (generation) {
      if (frame?.connectionGeneration !== generation) return "loading";
      if (!Object.hasOwn(frame, "quotas")) return frame.viewStatus === "failed" ? "failed" : "loading";
    }
    return "noSource";
  }
  async function refreshQuota(instanceId, ifStale = false, environmentId = accountEnvironment()) {
    const key = JSON.stringify([environmentId, instanceId]);
    if (!instanceId || !desktop || refreshing.has(key)) return;
    const previous = frames.get(environmentId)?.quotas?.[instanceId];
    refreshing.add(key); refreshFailures.delete(key); render();
    try {
      if (!await waitConnection(environmentId)) return;
      await desktop.request("refresh-quota", { environmentId, instanceId, ...(ifStale && { ifStale: true }) });
      refresh(true);
    } catch { refreshFailures.set(key, { checkedAt: previous?.checkedAt, quotaScope: previous?.quotaScope }); }
    finally { refreshing.delete(key); render(); }
  }
  function currentSources(frame) {
    const source = desktop?.status().source;
    return source ? (frame?.custom ?? []).filter(item => source.state === "ready" && item.revision === source.revision) : frame?.custom;
  }
  const pluginUpdates = pluginUpdateClient(page, desktop, render);
  const usageLanguage = () => locale(document, flags.lang);
  async function readUsage(ref, lifetime, options = {}) {
    const usageOptions = { timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(!options.statistics && !options.outputFor && !options.toolItems && !options.compositionFor && { visuals:true }), ...options };
    const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(options.history || options.compositionFor ? 30000 : 12000)]);
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
    if (!ref.threadId || link?.environmentId !== ref.environmentId || (options.compositionFor && !link.view)) throw new Error("usage_unavailable");
    const result = link.view ? (await link.view({ ...ref, detailOnly:true, usageAnalysis:true, usageOptions }, signal)).usageAnalysis :
      await link.usage(ref, usageOptions, signal);
    signal.throwIfAborted();
    const usable = options.statistics ? Array.isArray(result?.buckets) : options.compositionFor ? result?.compositionFor === options.compositionFor :
      options.toolItems ? Array.isArray(result?.sizes) : options.outputFor ?
      result?.outputFor === options.outputFor && Array.isArray(result.evidence?.commands) : result?.scopeTotals;
    if (!sameRef(ref, result) || !usable) throw new Error("usage_unavailable");
    return result;
  }
  async function readArchived(environmentId, lifetime) {
    if (!environmentId) return null;
    const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(12000)].filter(Boolean));
    const link = connection(environmentId) ?? await sameOrigin(environmentId, signal);
    if (!link || link.environmentId !== environmentId) return null;
    const result = link.view ? (await link.view({ environmentId, archivedOnly: true }, signal))?.archivedShell :
      link.archivedShell ? await link.archivedShell(signal) : null;
    signal.throwIfAborted();
    return Array.isArray(result?.threads) ? result : null;
  }
  const inspector = usageInspector(document, { read:readUsage, lang:usageLanguage });
  function inspectComposer(ref, options, valid) {
    const generation = connectionGeneration(ref.environmentId);
    const thread = threads.get(`${ref.environmentId}:${ref.threadId}`);
    const project = frames.get(ref.environmentId)?.shell?.projects.find(p => p.id === thread?.projectId);
    inspector.open({ ...options, ref, locate:runId => {
      if (sameRef(current(), ref)) return checkpointNode(ref, runId);
      const pane = sidePane(ref.threadId);
      return pane?.querySelector(`[data-timeline-root] [data-run-id="${page.CSS.escape(runId)}"]`);
    }, title:thread?.title, project:project?.workspaceRoot?.split(/[\\/]/).filter(Boolean).at(-1),
      valid:() => valid() && connectionGeneration(ref.environmentId) === generation });
  }
  const usage = { read:readUsage, readArchived, inspect:inspector.open, lang:usageLanguage, index:usageIndex(page), scope() {
    const environmentId = accountEnvironment(), frame = frames.get(environmentId);
    const generation = connectionGeneration(environmentId);
    const shell = frame?.connectionGeneration === generation ? frame?.shell : null;
    const localRecovery = Boolean(desktop && connection(environmentId));
    return { generation, environmentId, localRecovery, sequence:shell?.sequence, partial:!shell || frame.shellSource !== "live" || frame.shellCropped || frame.shellOmitsIdleSubagents,
      threads:shell?.threads ?? [], projects:shell?.projects ?? [] };
  } };
  const center = createSettings(document, settings, {
    previewAppearance: patch => paintSidebar(appearanceStyle, { ...flags, ...patch }),
    usage,
    status: () => ({ desktopWindow, ...desktop?.status() }),
    accounts: () => {
      const id = accountEnvironment(), generation = connectionGeneration(id), candidate = frames.get(id);
      const supportedId = desktop ? desktop.status().environmentId || localEnvironment() : sameOrigin.environmentId();
      const differentEnvironment = !!(id && supportedId && id !== supportedId && !generation);
      const localManaged = isLocalQuotaEnv(id);
      const verified = localManaged ? generation && candidate?.connectionGeneration === generation && candidate.quotaConfirmed :
        (candidate?.config?.providers?.length ? true : sameOrigin.verified(id));
      const frame = verified ? candidate : null;
      const custom = currentSources(frame) ?? [];
      const list = accountOverview(frame && { ...frame, custom }, localManaged).map(account => {
        const key = JSON.stringify([id, account.instanceId]), failure = refreshFailures.get(key);
        return { ...account, refreshing: account.refreshing || refreshing.has(key),
          refreshFailed: account.refreshFailed || !!(failure && failure.quotaScope === account.quotaScope && failure.checkedAt === account.checkedAt) };
      });
      const state = desktop && generation && !verified ? candidate?.viewStatus === "failed" ? "failed" : "loading" : quotaState(id, null) ?? "noSource";
      return { id, generation, differentEnvironment, current: selectedModel(current())?.instanceId, state,
        list, sourceRead: custom.length > 0, matched: [...new Set(custom.flatMap(item => item.quotaAccounts.map(account => account.providerInstanceId)))] };
    },
    async checkAccounts() {
      if (!desktop && !current()?.environmentId && !sameOrigin.environmentId()) {
        await sameOrigin.siteEnvironment(subscriptions.signal);
      }
      refresh(true);
      const watch = watches.get(accountEnvironment());
      // readWatch starts the queued refresh as soon as the in-flight read settles.
      if (watch?.dirty) await watch.pending;
      await watch?.pending;
    },
    refreshQuota, enableNotifications, notify,
    async configureWakeup(target) {
      if (!desktop || target.environmentId !== accountEnvironment() || target.generation !== connectionGeneration(target.environmentId)) {
        throw new Error("quota_scope_changed");
      }
      try { return await desktop.request("quota-wakeup", target); }
      finally {
        refresh(true);
        const watch = watches.get(target.environmentId);
        if (watch?.dirty) await watch.pending;
        await watch?.pending;
      }
    },
    pluginUpdates,
    setActivation: enabled => changeActivation(page, desktop, enabled, flags.lang),
    hostConnected: () => desktop?.status().daemon === "ready",
    hostPrivacy: body => desktop.request("host-privacy", body),
    hostNetwork: () => desktop.request("host-privacy?scope=network"),
    openAccess: () => openHostAccess(page, localEnvironment()),
    pair: () => desktop.request("pair", { environmentId: current()?.environmentId }),
    async source(body) {
      try { return await desktop.request("source", body); }
      finally { await desktop.wake?.(); refresh(true); }
    }
  });
  const hud = createComposer(document, { refreshQuota, notify, lang:usageLanguage,
    inspect:(ref, options) => inspectComposer(ref, options, () => sameRef(current(), ref)), updateVersion: () => updateOffer(pluginUpdates.status()),
    onOpen() {
      render();
      const ref = current(), generation = connectionGeneration(ref?.environmentId);
      if (!flags.quota || !generation) return;
      const frame = frames.get(ref.environmentId);
      const account = frame?.quotas?.[selectedModel(ref, frame)?.instanceId];
      if (frame?.connectionGeneration === generation && account?.status === "ready" &&
          !account.refreshing && quotaFreshUntil(account) <= Date.now()) refresh(true);
    }, settings: (button, tab) => center.open(button, tab) });
  const ordering = sidebarOrdering(), optimistic = new Map();
  const fullSession = selectedRelationHistory((ref, signal) => readHistory(ref, signal, "throughput"), render);
  let groups = new Map(), folderOrders = loadValue(storage, folderOrderKey, {});
  function readFolderOrders() {
    folderOrders = loadValue(storage, folderOrderKey, {});
    return folderOrders;
  }
  const unpins = folderUnpinOrders(readFolderOrders, next => {
    storage.setItem(folderOrderKey, JSON.stringify(next));
    folderOrders = next;
  });
  const drag = rowDrag(page, sidebar, sortableGroup, reorder, { canPin, pinAt, unpinFolder, unpinAt, extendUnpinOrder,
    wrongFolder(row, folder) {
      const message = t(document, "文件夹不对，请拖回「{project}」。").replace("{project}", () => folder.label);
      if (!showWrongFolderNotice(page, row, message)) notify(message);
    }
  });
  const right = subagentNavigation(page, notify);
  let pendingSideAction, replyView;
  const relations = createRelations(document, { rightOpen: right.open, sideChatAction, canAddSideChat, readHistory, readSideReply, openSource, openRun, generationFor: connectionGeneration,
    canLocateRun: (ref, runId) => !!checkpointNode(ref, runId), onRead: render });
  function syncClock() {
    const tail = flags.tps && meter && Date.now() < meter.lastOutputAt + (hud.isOpen() ? tpsHistoryMs + tpsWindowMs : tpsWindowMs + 1000);
    clock(!disposed && !flags.powerSave && !document.hidden && ((flags.hud && tail) ||
      [...threads].some(([key, thread]) => (flags.hud || key === sideView?.key || relations.wantsReply(key)) && isRunning(thread))));
  }
  const tools = rowTools(document, act, drag.start);
  const syncMenu = extendRowMenus(page, sidebar, (side, row) => realRows(side).includes(row), row => {
    if (!flags.extendMenu) return [];
    const model = rowModel(row);
    const ids = [...model.extras];
    if (model.allowUnread) ids.push("unread");
    return ids.map(id => [id, model.labels[id] ?? commandNames[id]]);
  }, act, value => t(document, value), subscriptions.signal);

  function allowNativeUnread(thread) {
    return thread?.latestRunQuiet !== true && thread?.needsUserAction !== true;
  }
  function rowModel(row) {
    const key = row.dataset.threadItem, ref = splitKey(key), thread = threads.get(key);
    const state = row.dataset.irisrailState, running = isRunning(thread) || state === "running" || state === "thread-wait";
    const paired = !!connection(ref?.environmentId);
    const stopped = thread?.status === "interrupted" || thread?.status === "cancelled";
    const unread = !running && !stopped && (paired ? canMarkUnread(thread, state) : allowNativeUnread(thread));
    const extras = ref ? ["branch"] : [], labels = {}, tips = {};
    const target = row.querySelector(slots.button);
    if (thread?.pinnedAt || (!thread && (target?.dataset.sidebarParent === "pinned" ||
        target?.querySelector("button .lucide-pin, button .lucide-pin-off")))) labels.pin = "取消置顶";
    if (thread?.settledAt) labels.settle = "取消会话收尾";
    if (timeMs(thread?.snoozedUntil) > Date.now()) labels.snooze = "唤醒会话";
    if (running) tips.unread = "会话运行中，完成后可标为未读";
    else if (!unread) tips.unread = state === "completed-unread" ? "当前已是未读状态" : "当前会话暂无可标未读的完成回合";
    if (flags.subagents) {
      const group = related.get(key);
      if (group?.jobs.length) extras.push("tasks");
      if (group?.chats.length) extras.push("chats");
      if (relationSource(key, threads)) extras.push("origin");
    }
    if (flags.context && flags.hud && sameRef(ref, current()) && visibleFrame(ref)?.detail?.context) extras.push("context");
    extras.push("export");
    const busyRow = busy.has(key), canConnect = desktopWindow && !paired;
    const group = sortableGroup(row), index = group?.rows.indexOf(row);
    function applicable(id) {
      if (extensionChoices.includes(id)) return extras.includes(id);
      if (id === "up") return !!group && index > 0;
      if (id === "down") return !!group && index < group.rows.length - 1;
      return true;
    }
    return { extras, labels, tips, applicable, allowUnread: paired && unread, shortcuts: flags.menuActions,
      draggable: !!group, sortable: !!group && group.rows.length > 1,
      disabled: { archive: busyRow || running || (!thread && !canConnect), unread: busyRow || !unread,
        branch: busyRow, pin: busyRow, rename: busyRow, export: busyRow } };
  }
  async function readHistory(ref, lifetime, summary) {
    const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(15000)].filter(Boolean));
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
    if (!link?.history || link.environmentId !== ref.environmentId) throw new Error("无法读取此会话的消息");
    if (summary === "reply-usage" && link.replyUsage) {
      const result = await link.replyUsage(ref.threadId, signal);
      // Older daemons serve the original snapshot for an unrecognized summary.
      return Array.isArray(result) ? result : replyUsage(result, ref);
    }
    if (summary === "throughput" && link.sessionOutput) return link.sessionOutput(ref.threadId, signal);
    const snapshot = await link.history(ref.threadId, signal);
    if (summary === "reply-usage") return replyUsage(snapshot, ref);
    if (!summary) return snapshot;
    return snapshot?.projection?.thread?.id === ref.threadId && (!snapshot.environmentId || snapshot.environmentId === ref.environmentId) &&
      !snapshot.hasMoreHistory ? sessionOutput(snapshot.projection) : null;
  }
  async function openSource(ref) {
    try { await navigateChecked(`${ref.environmentId}:${ref.threadId}`, page, subscriptions.signal); return true; }
    catch { if (!disposed) notify("T3 未能打开来源会话"); return false; }
  }
  function checkpointNode(ref, runId, messageId) {
    if (!sameRef(ref, current())) return;
    const selector = messageId ? `[data-message-id="${page.CSS.escape(messageId)}"]` : `[data-run-id="${page.CSS.escape(runId)}"]`;
    return mainTimelines().flatMap(node => [...node.querySelectorAll(selector)]).find(node => !node.closest(excludedChat));
  }
  async function openRun(ref, runId, messageId) {
    if (!await openSource(ref) || !sameRef(ref, current())) return;
    const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(1800)]);
    function locate() {
      if (disposed || !sameRef(ref, current())) return true;
      const node = checkpointNode(ref, runId, messageId);
      if (!node) return false;
      node.scrollIntoView({ block: "center", behavior: "instant" });
      node.dataset.irisrailCheckpoint = "true";
      page.setTimeout(() => node.removeAttribute("data-irisrail-checkpoint"), 2200);
      return true;
    }
    if (locate()) return;
    const observer = new page.MutationObserver(() => { if (locate()) { observer.disconnect(); signal.removeEventListener("abort", stop); } });
    function stop() {
      observer.disconnect();
      if (!disposed && sameRef(ref, current()) && !locate()) notify("已打开来源会话，该回合尚未载入时间线");
    }
    signal.addEventListener("abort", stop, { once: true });
    observer.observe(document.body, { subtree: true, childList: true });
  }
  function layout() {
    const prefs = preferences(), side = sidebar();
    return { boring: prefs.boring || !!side?.querySelector(slots.folder), working: prefs.working || !!side?.querySelector(slots.working) };
  }
  function renderOrdering(side = sidebar()) {
    // T3 passes through the home route with the same sidebar while moving to a new draft.
    const supported = flags.order && (composerRoute(page.location.href) || appLocation().pathname === "/");
    const view = folderUnpinView(supported ? side : null, threads, unpins.withLocalOrders(folderOrders), unpins.pending);
    groups = ordering.render(supported ? side : null, view.threads, layout(), view.orders, pendingOrder);
  }
  function sortableGroup(row) {
    const group = groups.get(row);
    if (!flags.order || !row.isConnected || !group) return null;
    if (group.name.startsWith("folder:")) return group.rows.length >= 2 || canPin(row) ? group : null;
    const pending = optimistic.get(group.name);
    if (pending && !pending.confirmed) return null;
    if (group.rows.length >= 2 && group.rows.every(item => connection(splitKey(item.dataset.threadItem)?.environmentId))) return group;
    if (!unpinFolder(row)) return null;
    return { ...group, rows: [row], slots: [group.slots[group.rows.indexOf(row)]] };
  }
  function unpinFolder(row) {
    const key = row.dataset.threadItem, ref = splitKey(key), thread = threads.get(key);
    if (disposed || !flags.order || !ref || !row.isConnected || row.closest("[inert]") || groups.get(row)?.name !== "pinned" ||
        !thread?.pinnedAt || thread.archivedAt || busy.has(key) || unpins.pending.has(key) ||
        (optimistic.has("pinned") && !optimistic.get("pinned").confirmed) ||
        !connection(ref.environmentId)) return null;
    const list = row.parentElement;
    const header = list.querySelector(':scope > [data-testid="sidebar-pinned-header"]:not([inert])');
    const divider = list.querySelector(':scope > [data-testid="sidebar-pinned-divider"]:not([inert])');
    if (!header || !divider || !(header.compareDocumentPosition(row) & page.Node.DOCUMENT_POSITION_FOLLOWING) ||
        !(row.compareDocumentPosition(divider) & page.Node.DOCUMENT_POSITION_FOLLOWING)) return null;
    const project = frames.get(ref.environmentId)?.shell?.projects?.find(item => item.id === thread.projectId);
    return resolveUnpinFolder(page, row, ref, thread.projectId, project, threads);
  }
  async function unpinAt(row, folder, placement, isCurrent, onDispatch) {
    const key = row.dataset.threadItem, ref = splitKey(key), name = folder?.name;
    if (!name) return false;
    let job;
    const validDrop = () => {
      if (!isCurrent() || row.dataset.threadItem !== key || name !== unpinFolder(row)?.name) return false;
      if (placement === null) return true;
      if (!placement || !insertFolderThread([], key, placement)) return false;
      const peers = realRows(row.parentElement).filter(peer => peer.parentElement === row.parentElement &&
        peer.querySelector(slots.button)?.dataset.sidebarParent === name && peer.checkVisibility({ visibilityProperty: true }));
      peers.sort((left, right) => Number(page.getComputedStyle(left).order) - Number(page.getComputedStyle(right).order));
      return peers.length === placement.ids.length && peers.every((peer, i) => placement.ids[i] === peer.dataset.threadItem);
    };
    try {
      if (!validDrop()) return false;
      if (!await confirmRowUnpin(page, row, threads.get(key).title, locale(document, flags.lang), subscriptions.signal) || !validDrop()) return false;
      job = unpins.begin(key, name, placement, threads.get(key).pinnedAt);
      busy.add(key);
      tools.rememberReorderFocus(row);
      onDispatch?.();
      await dispatchReliable(ref, "thread.unpin", undefined, isCurrent);
      unpins.commit(job);
      clearNotice();
      return true;
    } catch (error) {
      if (job?.confirmed) {
        notifyUnpinOrderError(error);
        return true;
      }
      notify(error.message);
      return false;
    } finally {
      if (job) {
        busy.delete(key);
        if (!job.confirmed) unpins.cancel(job);
        else if (threads.get(key)?.pinnedAt !== job.pinnedAt) unpins.pending.delete(key);
        refresh(true);
        render();
      }
    }
  }
  function extendUnpinOrder(key, folder, placement, extraIds) {
    if (disposed) return false;
    try { return unpins.extend(key, folder?.name, placement, extraIds); }
    catch (error) { notifyUnpinOrderError(error); return true; }
  }
  function notifyUnpinOrderError(error) {
    const message = locale(document, flags.lang) === "en" ?
      "Thread unpinned. Could not save the folder order." : "已取消置顶，但未能保存项目排序。";
    notify(`${message} ${error.message}`);
  }
  function canPin(row) {
    const group = groups.get(row), key = row.dataset.threadItem, thread = threads.get(key);
    return flags.order && group?.name.startsWith("folder:") && thread && !thread.pinnedAt && !thread.archivedAt &&
      !busy.has(key) && !optimistic.has("pinned") && !!connection(splitKey(key)?.environmentId) &&
      !!group.list.querySelector(':scope > [data-testid="sidebar-pinned-header"]:not([inert])') &&
      !!group.list.querySelector(':scope > [data-testid="sidebar-pinned-divider"]:not([inert])');
  }
  async function pinAt(row, pinnedRows, to) {
    if (!canPin(row)) return false;
    const key = row.dataset.threadItem, ids = pinnedRows.map(item => item.dataset.threadItem);
    if (ids.some(id => !threads.get(id)?.pinnedAt)) return false;
    const keys = new Map([...threads].filter(([, thread]) => thread.pinnedAt).map(([id, thread]) => [id, thread.pinOrderKey]));
    const changes = planPin(ids, key, to, keys);
    const move = changes.find(change => change.id === key);
    if (!move || changes.some(change => !connection(splitKey(change.id)?.environmentId))) return false;
    busy.add(key);
    tools.rememberReorderFocus(row);
    try {
      // Resolve legacy ties before the host mounts the card in its destination slot.
      for (const change of changes) {
        if (change !== move) await dispatchReliable(splitKey(change.id), "thread.pin.reorder", change.orderKey);
      }
      await dispatchReliable(splitKey(key), "thread.pin", move.orderKey);
      clearNotice();
      return true;
    } catch (error) {
      notify(error.message);
      return false;
    } finally {
      busy.delete(key);
      refresh(true);
      render();
    }
  }
  async function reorder(row, to) {
    const group = sortableGroup(row);
    if (!group) return;
    const ids = group.rows.map(item => item.dataset.threadItem), from = group.rows.indexOf(row);
    const ordered = reorderItems(ids, from, to);
    if (ordered === ids) return;
    const showOrder = () => ordering.recordMove(group.rows.slice(Math.min(from, to), Math.max(from, to) + 1), render);
    const name = group.name;
    if (name.startsWith("folder:")) {
      try {
        const saved = loadValue(storage, folderOrderKey, {});
        const next = { ...saved, [name]: saveFolderOrder(ids, unpins.withLocalOrders(saved)[name] ?? [], ordered) };
        storage.setItem(folderOrderKey, JSON.stringify(next));
        folderOrders = next;
        clearNotice();
        showOrder();
      } catch (error) { notify(error.message); }
      return;
    }
    const pinned = name === "pinned";
    const keys = new Map([...threads].filter(([, thread]) => pinned ? thread.pinnedAt : !thread.pinnedAt)
      .map(([key, thread]) => [key, pinned ? thread.pinOrderKey : activeOrderKey(thread)]));
    const changes = planReorder(ids, from, to, keys);
    const confirmed = changes.length === 0;
    const expected = confirmed ? ordered.map(id => ({ id, orderKey: keys.get(id) })) : changes;
    const environments = new Set(expected.map(({ id }) => splitKey(id).environmentId));
    const job = { ids: ordered, list: group.list, expected, environments, running: !confirmed, confirmed };
    tools.rememberReorderFocus(row);
    optimistic.set(name, job);
    showOrder();
    if (confirmed) return;
    try {
      const type = pinned ? "thread.pin.reorder" : "thread.active.reorder";
      for (const change of changes) await dispatchReliable(splitKey(change.id), type, change.orderKey);
      clearNotice();
    } catch (error) {
      job.failed = true;
      notify(error.message);
    } finally {
      job.running = false;
      refresh(true);
      render();
    }
  }
  function reconcileOrder(frame) {
    if (frame.shellSource !== "live") return;
    for (const [name, job] of optimistic) {
      if (job.running || !job.environments.has(frame.ref.environmentId)) continue;
      if (job.failed) {
        job.environments.delete(frame.ref.environmentId);
        if (!job.environments.size) optimistic.delete(name);
      } else if (job.expected.some(({ id }) => splitKey(id).environmentId === frame.ref.environmentId &&
        (!threads.has(id) || !!threads.get(id).pinnedAt !== (name === "pinned")))) {
        optimistic.delete(name);
      } else if (job.expected.every(({ id, orderKey }) => {
        const thread = threads.get(id);
        return thread && (name === "pinned" ? thread.pinOrderKey : activeOrderKey(thread)) === orderKey;
      })) {
        job.confirmed = true;
      } else if (job.confirmed) {
        optimistic.delete(name);
      }
    }
  }
  function pendingOrder(list, name, ids) {
    const job = optimistic.get(name);
    if (!job || (job.list !== list && (job.list.isConnected || !ids.some(id => job.ids.includes(id))))) return;
    job.list = list;
    if (job.confirmed) {
      const visible = ids.filter(id => job.ids.includes(id)), current = new Set(visible);
      const ordered = job.ids.filter(id => current.has(id));
      if (visible.every((id, index) => id === ordered[index])) { optimistic.delete(name); return; }
    }
    return job;
  }
  async function nativeAction(row, match, label) {
    const revision = routeRevision, key = row.dataset.threadItem;
    const stillCurrent = () => !disposed && revision === routeRevision && row.isConnected &&
      row.dataset.threadItem === key && !row.closest("[inert]");
    if (await nativeRowAction(page, row.querySelector(slots.button), match, stillCurrent)) clearNotice();
    else if (stillCurrent()) {
      notify(`T3 会话菜单中暂时没有「${label}」`);
    }
  }
  function depart(ref, projectId, frame, allowNeighbor = true) {
    const start = page.location.href, revision = routeRevision, listeners = new AbortController();
    return new Promise(resolve => {
      const finish = value => { listeners.abort(); clearTimeout(timer); resolve(value); };
      const arrived = () => {
        if (page.location.href === start) return;
        const route = composerRoute(page.location.href), meta = route?.draftId && composerState(storage)?.draftThreadsByThreadKey?.[route.draftId];
        finish(route?.draftId && (!meta || (meta.environmentId === ref.environmentId && meta.projectId === projectId)) ?
          { href: page.location.href, revision: routeRevision } : null);
      };
      const timer = setTimeout(() => finish(null), 900);
      for (const type of ["popstate", "hashchange"]) page.addEventListener(type, arrived, { signal: listeners.signal });
      page.navigation?.addEventListener("currententrychange", arrived, { signal: listeners.signal });
      const project = frame?.shell?.projects.find(item => item.id === projectId);
      const fallback = () => {
        if (page.location.href === start && routeRevision === revision &&
            openProjectDraft(ref, projectId, page, project, allowNeighbor ? frame?.shell?.threads : [])) arrived();
        else finish(null);
      };
      const detail = JSON.stringify({ ...ref, projectId });
      document.addEventListener("irisrail:draft-failed:v1", event => { if (event.detail === detail) fallback(); }, { signal: listeners.signal });
      if (!projectId || document.dispatchEvent(new page.CustomEvent("irisrail:open-draft:v1", { detail, cancelable: true }))) fallback();
      else arrived();
    });
  }
  function waitConnection(environmentId, pendingCommand = false) {
    if (disposed) return Promise.resolve(null);
    const ready = connection(environmentId);
    if (ready || !desktop) return Promise.resolve(ready ?? null);
    const timeoutMs = pendingCommand && desktop.status().environmentId === environmentId ? 60000 : 2000;
    return new Promise((resolve, reject) => {
      const listeners = new AbortController(), { signal } = listeners;
      let recoveryNotice;
      const done = (value, error) => {
        listeners.abort(); page.clearTimeout(timer);
        if (recoveryNotice === pulse) clearNotice();
        if (error) reject(error);
        else resolve(value ?? null);
      };
      const check = () => {
        if (signal.aborted) return;
        const link = connection(environmentId);
        if (link) done(link);
        else {
          const status = desktop.status();
          if (status.daemon === "ready" && ((status.environmentId && status.environmentId !== environmentId) ||
              ["disconnected", "reconnect"].includes(status.connection))) done(null);
        }
      };
      const timer = page.setTimeout(() => done(connection(environmentId)), timeoutMs);
      root.addEventListener("irisrail:state", check, { signal });
      subscriptions.signal.addEventListener("abort", () => done(null), { once: true, signal });
      const routeEnvironment = pendingCommand && current()?.environmentId;
      if (routeEnvironment) {
        const routeChanged = () => {
          const next = current()?.environmentId;
          if (next && next !== routeEnvironment) done(null, new Error("已切换环境，已取消此次操作"));
        };
        for (const event of ["popstate", "hashchange"]) page.addEventListener(event, routeChanged, { signal });
        page.navigation?.addEventListener("currententrychange", routeChanged, { signal });
      }
      check();
      if (signal.aborted) return;
      if (pendingCommand && !undoAction) {
        notify("正在恢复本机连接，恢复后会继续操作", undefined, undefined, timeoutMs);
        recoveryNotice = pulse;
      }
      Promise.resolve(desktop.wake?.()).then(check);
    });
  }
  async function dispatchReliable(ref, type, options, isCurrent) {
    const commandId = page.crypto.randomUUID();
    try { return await dispatch(ref, type, options, commandId); }
    catch (error) {
      if (!desktop || (error?.status !== 401 && (error?.status || connection(ref.environmentId)))) throw error;
      if (!await waitConnection(ref.environmentId, true)) throw new Error(desktopUnavailable(ref.environmentId));
      if (isCurrent && !isCurrent()) throw new Error(t(document, "已取消"));
      return dispatch(ref, type, options, commandId);
    }
  }
  function desktopUnavailable(environmentId) {
    const status = desktop?.status();
    if (status?.environmentId && status.environmentId !== environmentId) return "请先在 IrisRail 中配对此环境";
    return status && (status.daemon !== "ready" || ["connecting", "connected"].includes(status.connection)) ?
      "正在重连本机 T3，请稍候再试" : "请先在 IrisRail 设置中连接本机 T3";
  }
  async function forkChat(ref, options, stillWanted) {
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, subscriptions.signal);
    if (!stillWanted()) return false;
    if (!link) throw new Error("请先连接此会话所在的 T3 环境");
    if (link.dispatch) await dispatchReliable(ref, "thread.fork", options);
    else await link.fork(buildCommand("thread.fork", ref.threadId, options));
    return true;
  }
  async function act(action, row, key = row?.dataset.threadItem, anchor) {
    const move = action === "up" || action === "down";
    if ((move ? !flags.order : !flags.actions && !flags.extendMenu) ||
        (!["branch", "export"].includes(action) && (!row?.isConnected || row.dataset.threadItem !== key || row.closest("[inert]")))) return;
    const ref = splitKey(key), thread = threads.get(key);
    if (!ref || busy.has(key)) return;
    if (action === "customize") { center.open(anchor, "会话栏"); return; }
    if (flags.subagents && ["tasks", "chats"].includes(action)) { relations.openList(key, action === "tasks" ? "jobs" : "chats", anchor); return; }
    if (flags.subagents && action === "origin") { relations.openOrigin(key, anchor); return; }
    if (action === "context") { if (flags.hud && flags.context && sameRef(ref, current())) hud.show(); return; }
    if (action === "export") { await exportThread(ref); return; }
    if (Object.hasOwn(shortcutIds, action)) {
      const revision = routeRevision;
      const valid = () => !disposed && revision === routeRevision && row.isConnected && row.dataset.threadItem === key && !row.closest("[inert]");
      if (!await nativeRowShortcut(page, row.querySelector(slots.button), action, anchor, valid) && valid()) {
        notify(`T3 会话菜单中暂时没有「${commandNames[action]}」`);
      }
      return;
    }
    if (move) {
      const index = groups.get(row)?.rows.indexOf(row);
      if (index !== undefined) await reorder(row, index + (action === "up" ? -1 : 1));
      return;
    }
    busy.add(key);
    render();
    try {
      if (action === "branch") {
        const revision = routeRevision, target = page.crypto.randomUUID();
        if (desktopWindow && !await waitConnection(ref.environmentId)) { notify(desktopUnavailable(ref.environmentId)); return; }
        if (!await forkChat(ref, { targetThreadId: target }, () => (flags.actions || flags.extendMenu) && !disposed)) return;
        clearNotice();
        if (!disposed && revision === routeRevision) {
          try { await navigateChecked(`${ref.environmentId}:${target}`, page, subscriptions.signal); }
          catch { if (!disposed) notify("聊天分支已创建，可从侧栏打开"); }
        }
        return;
      }
      if (action === "unread") {
        if (await waitConnection(ref.environmentId, true)) {
          const latest = threads.get(key) ?? thread;
          if (!canMarkUnread(latest, row.dataset.irisrailState)) return;
          if (sameRef(ref, current())) await depart(ref, latest?.projectId, frames.get(ref.environmentId), false);
          await dispatchReliable(ref, "thread.mark-unread");
          clearNotice();
          const completed = Date.parse(latest?.latestRunCompletedAt ?? "");
          const unreadAt = Number.isFinite(completed) ? new Date(completed - 1).toISOString() :
            typeof latest?.latestRunCompletedAt === "number" ? latest.latestRunCompletedAt - 1 : null;
          rowFeedback.delete(key);
          watches.get(ref.environmentId)?.tracker.patchThread?.(ref.threadId, { lastVisitedAt: unreadAt });
          if (latest?.latestRunCompletedAt != null && document.documentElement) {
            document.documentElement.dataset.irisrailMarkUnread = JSON.stringify({ key, completedAt: latest.latestRunCompletedAt });
            document.dispatchEvent(new page.Event("irisrail:mark-unread:v1"));
          }
        } else if (desktopWindow) notify(desktopUnavailable(ref.environmentId));
        else if (allowNativeUnread(threads.get(key) ?? thread)) await nativeAction(row, unreadLabel, "标为未读");
      }
      if (action === "archive") {
        if (desktopWindow && !(await waitConnection(ref.environmentId))) { notify(desktopUnavailable(ref.environmentId)); return; }
        const latest = threads.get(key) ?? thread;
        if (!latest || isRunning(latest)) return;
        const frame = frames.get(ref.environmentId);
        if (!connection(ref.environmentId)) {
          if (!sameRef(ref, current())) { await nativeAction(row, archiveLabel, "归档会话"); return; }
          const revision = routeRevision, outcome = await archiveInPalette(page, frame?.config?.paletteBinding, () =>
            revision === routeRevision && sameRef(ref, current()) && !isRunning(threads.get(key)));
          if (outcome === "unavailable" && row.isConnected) await nativeAction(row, archiveLabel, "归档会话");
          else if (outcome === "menu") notify("请在 T3 命令面板中选择归档会话");
          else if (outcome === "chosen") clearNotice();
          return;
        }
        await archiveThread(ref, {
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive,
          guardScheduledArchive: flags.scheduledArchiveGuard === true,
          isScheduled: async currentThread => {
            if (currentThread?.creationSource === "scheduled_task") return true;
            const detail = sameRef(frame?.ref, ref) ? frame?.detail : null;
            if (detail?.scheduledRuns?.length) return true;
            if (Array.isArray(detail?.scheduledRuns) && detail.sequence >= (frame?.shell?.sequence ?? 0)) return false;
            try {
              const snapshot = await readHistory(ref, subscriptions.signal);
              return snapshot?.projection?.messages?.some(item => item.threadId === ref.threadId && item.role === "user" && item.scheduledTaskId) === true;
            } catch { return false; }
          },
          confirmScheduled: title => confirmHostDialog(page,
            t(document, `归档会话“${title}”？\n此会话绑定了定时任务。归档会阻断定时投递，建议改用「暂缓」保持静默。`),
            subscriptions.signal),
          routeRevision: () => routeRevision,
          confirm: title => confirmHostDialog(page, t(document, `归档会话“${title}”？`), subscriptions.signal), href: () => page.location.href, current,
          dispatch: dispatchReliable, undo: undo => { clearNotice(); notify("已归档会话", undo); },
          draft: (target, projectId) => depart(target, projectId, frame), back: () => navigateThread(key, page)
        });
      }
    } catch (error) { notify(error.code === "fork_no_checkpoint" ? "此会话还没有可分支的检查点，请等一轮完成后再试" : error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function mount() { hud.mount(); center.mount(page); recovery.mount(); }
  function visibleFrame(ref) {
    const frame = ref && frames.get(ref.environmentId);
    return frame?.ref.threadId === ref?.threadId ? frame : frame && { ...frame, detail: null };
  }
  function selectedModel(ref, frame = visibleFrame(ref)) {
    return selection(composerRoute(page.location.href), frame?.detail, ref && threads.get(`${ref.environmentId}:${ref.threadId}`));
  }
  function refreshSelection() {
    const ref = current(), selected = selectedModel(ref), id = selected?.instanceId;
    if (!ref || disposed) return;
    const watch = watches.get(ref.environmentId);
    if (!watch) { refresh(true); return; }
    if (!id) return;
    if (watch.threadId !== ref.threadId || watch.draftId !== ref.draftId || watch.instanceId !== id || watch.model !== selected.model) refresh(true);
  }
  function mainTimelines() {
    return [...document.querySelectorAll(timelineSelector)].filter(node => !node.closest(excludedChat) && boxOf(node));
  }
  const exportThread = markdownExport(page, async (ref, signal) => {
    const title = threads.get(ref.environmentId + ":" + ref.threadId)?.title;
    try {
      const history = historyMessages(await readHistory(ref, signal), ref.threadId);
      if (history) return { ...history, title: history.title ?? title };
    } catch (error) { if (signal.aborted) throw error; }
    if (sameRef(ref, current()) && !signal.aborted) {
      const messages = visibleMessages(mainTimelines());
      if (messages.length) return { title, messages, visible: true };
    }
    throw new Error("无法读取此会话的消息");
  }, notify, subscriptions.signal);
  function sidePane(target) {
    return [...document.querySelectorAll("[data-side-chat-pane]")].find(node =>
      node.dataset.sideChatPane === target && !node.closest("[inert]") && boxOf(node));
  }
  function sideHeaderButton(pane, action) {
    const header = pane?.querySelector(":scope > div > h2")?.parentElement;
    if (action === "delete") return header?.querySelector(':scope > button:is([aria-label="Delete side chat"],[aria-label="删除侧聊"],:has(svg.lucide-trash-2),:has(svg.lucide-trash))');
    return [...header?.querySelectorAll(":scope > button") ?? []].find(button => addToChatLabels.has(button.textContent.trim()));
  }
  function canAddSideChat(parentKey, key) {
    const parent = splitKey(parentKey);
    if (sameRef(parent, current()) && right.active(parent) === key) {
      const button = sideHeaderButton(sidePane(splitKey(key).threadId), "add");
      if (button) return !button.matches(':disabled, [aria-disabled="true"]');
    }
    // Older shell snapshots omit this field. The native button checks again when selected.
    return threads.get(key)?.latestUserMessageAt !== null;
  }
  async function sideChatAction(parentKey, key, action) {
    const child = splitKey(key), group = splitKey(parentKey);
    const parent = { environmentId: child.environmentId, threadId: threads.get(key)?.parentThreadId ?? group.threadId };
    const eligible = () => !disposed && flags.subagents && group.environmentId === child.environmentId &&
      related.get(parentKey)?.chats.some(item => item.key === key && item.thread.relationshipToParent === "side_chat" &&
        (item.thread.parentThreadId ?? group.threadId) === parent.threadId);
    if (!eligible()) return;
    pendingSideAction?.abort();
    const request = new AbortController();
    pendingSideAction = request;
    const atTarget = () => sameRef(parent, current()) && right.active(parent) === key;
    let arrived = atTarget();
    document.addEventListener(rightThreadEvents.change, () => {
      if (atTarget()) arrived = true;
      else if (arrived) request.abort();
    }, { signal: request.signal });
    try {
      const { status, hostConfirms } = await right.open(parent.environmentId, parent.threadId, child.threadId, false, action);
      if (status !== "opened") return;
      const currentTarget = () => !request.signal.aborted && eligible() && atTarget();
      const deadline = Date.now() + 2500;
      while (currentTarget() && Date.now() < deadline) {
        const pane = sidePane(child.threadId);
        const button = sideHeaderButton(pane, action);
        if (boxOf(button) && !button.matches(':disabled, [aria-disabled="true"]')) {
          if (action === "delete" && !hostConfirms &&
              !page.confirm(`${t(document, "删除侧聊")}「${threads.get(key).title}」？\n${t(document, "这会永久清除它的对话记录。")}`)) return;
          if (currentTarget() && button.isConnected && sidePane(child.threadId) === pane) button.click();
          return;
        }
        await new Promise(resolve => page.setTimeout(resolve, 50));
      }
      if (currentTarget()) notify(action === "delete" ? "此侧聊的原生删除按钮暂不可用" : "此侧聊暂时无法添加到对话");
    } finally {
      request.abort();
      if (pendingSideAction === request) pendingSideAction = null;
    }
  }
  const childQueue = [];
  let childInFlight = 0, sideView;
  function wantsChild(key, ref) {
    return relations.wantsReply(key) || (sameRef(current(), ref) && (hud.isOpen() || sideView?.key === key || (flags.replyUsage && right.active(ref) === key)));
  }
  function pumpChildren() {
    while (childInFlight < 4 && childQueue.length) {
      const { childKey, entry, parent, ref, generation } = childQueue.shift();
      if (disposed || document.hidden || childDetails.get(childKey) !== entry || !wantsChild(childKey, parent) ||
          connectionGeneration(ref.environmentId) !== generation) {
        if (childDetails.get(childKey) === entry) childDetails.delete(childKey);
        continue;
      }
      childInFlight++;
      const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(10000)]);
      Promise.resolve(connection(ref.environmentId) ?? sameOrigin(ref.environmentId, signal)).then(link => {
        if (link?.environmentId === ref.environmentId) return readLiveDetail(link, ref, signal);
      }).then(detail => {
        if (detail) {
          if (!entry.detail || detail.sequence >= entry.detail.sequence) entry.detail = detail;
          entry.loadedAt = Date.now();
        }
        else entry.retryAt = Date.now() + 1500;
      }, () => { entry.retryAt = Date.now() + 1500; }).finally(() => {
        childInFlight--; entry.pending = false;
        pumpChildren();
        if (!disposed && childDetails.get(childKey) === entry && wantsChild(childKey, parent)) render();
      });
    }
  }
  function childReading(parent, childKey, thread, force = false) {
    const ref = splitKey(childKey);
    const generation = connectionGeneration(ref.environmentId), now = Date.now();
    const running = isRunning(thread);
    const signature = JSON.stringify([thread?.activeRunId, thread?.latestRunId, thread?.latestRunCompletedAt, thread?.model,
      thread?.providerInstanceId, running]);
    let entry = childDetails.get(childKey);
    const sameConnection = entry && entry.generation === generation;
    if (force && sameConnection && entry.pending) entry.refreshAfterRead = true;
    const changedReply = thread?.relationshipToParent === "side_chat" && entry?.updatedAt !== thread.updatedAt;
    const due = running ? entry?.loadedAt + 5000 <= now &&
      (sideView?.key === childKey || relations.wantsReply(childKey) || entry.updatedAt !== thread.updatedAt) : changedReply;
    if (!sameConnection || (!entry.pending && (force || entry.refreshAfterRead || entry.signature !== signature || entry.retryAt <= now || due))) {
      entry = { signature, generation, updatedAt: thread?.updatedAt, pending: true, detail: sameConnection ? entry.detail : null };
      childDetails.set(childKey, entry);
      childQueue.push({ childKey, entry, parent, ref, generation });
    }
    return entry;
  }
  function readSideReply(key, thread) {
    const ref = splitKey(key);
    if (sameRef(ref, current())) return visibleFrame(ref)?.detail?.sideReply;
    const entry = childReading(ref, key, thread);
    pumpChildren();
    return entry.detail?.sideReply;
  }
  function syncChildDetails(ref) {
    const key = ref?.threadId && ref.environmentId + ":" + ref.threadId;
    if (!key || !hud.isOpen() || document.hidden) return null;
    const children = usageChildren.get(key);
    if (!children?.length) return null;
    let input = 0, cached = 0, total = 0, reported = 0, knownTotal = false, syncing = false;
    for (const { key: childKey, thread } of children) {
      const entry = childReading(ref, childKey, thread);
      syncing ||= entry.pending;
      const usage = entry.detail?.breakdown;
      if (!usage) continue;
      reported++; input += usage.input; cached += usage.cached;
      if (usage.total != null) { total += usage.total; knownTotal = true; }
    }
    pumpChildren();
    return { count: children.length, reported, syncing, total: knownTotal ? total : null, cacheRate: input ? 100 * cached / input : null };
  }
  function usageFrame(visible, env, selected) {
    if (!isLocalQuotaEnv(env)) return visible ? { ...visible, custom: currentSources(visible), canRefreshQuota: false, canRetryQuota: false } : visible;
    const sameConnection = visible?.connectionGeneration === connectionGeneration(env);
    const quotas = sameConnection ? visible?.quotas : staleQuotas(visible?.quotas, !connectionGeneration(env));
    const refreshKey = JSON.stringify([env, selected?.instanceId]), account = quotas?.[selected?.instanceId];
    const failure = refreshFailures.get(refreshKey);
    if (failure && (!account || failure.quotaScope !== account.quotaScope || failure.checkedAt !== account.checkedAt)) refreshFailures.delete(refreshKey);
    return desktop ? { ...visible, custom: currentSources(visible), quotas: account && refreshFailures.has(refreshKey) ?
      { ...quotas, [selected.instanceId]: { ...account, refreshFailed: true, stale: true } } : quotas,
      quotaState: quotaState(env, selected), canRefreshQuota: !!connection(env), canRetryQuota: !!desktop } : visible;
  }
  function syncSideUsage(parent) {
    const key = flags.sideUsage && right.active(parent), ref = key && splitKey(key);
    const pane = ref && sidePane(ref.threadId);
    if (sideView && (!pane || key !== sideView.key || parent.threadId !== sideView.parentId)) {
      sideView.hud.dispose(); sideView = null;
    }
    if (!pane || document.hidden) return;
    const thread = threads.get(key);
    if (!sideView) {
      const childHud = createComposer(document, { notify, lang:usageLanguage,
        inspect:(target, options) => inspectComposer(ref, options, () => sameRef(target, ref) && sameRef(parent, current()) && right.active(parent) === key && !!sidePane(ref.threadId)),
        settings: (button, tab) => center.open(button, tab),
        onOpen: render,
        refreshQuota(instanceId) {
          if (sideView?.key !== key || !sameRef(current(), parent)) return;
          childReading(parent, key, threads.get(key), true); pumpChildren(); render();
          if (!desktop) { refresh(true); return; }
          const account = frames.get(ref.environmentId)?.quotas?.[instanceId];
          if (connection(ref.environmentId) && account && !["proxy", "disabled", "unauthenticated", "externalUsage", "unverified", "interactionRequired"].includes(account.status)) {
            return refreshQuota(instanceId, false, ref.environmentId);
          }
        }
      }, true);
      sideView = { key, parentId: parent.threadId, hud: childHud };
    }
    const entry = childReading(parent, key, thread); pumpChildren();
    const model = selection(ref, entry.detail, thread, true);
    const env = ref.environmentId, frame = usageFrame(frames.get(env), env, model);
    const generation = connectionGeneration(env), account = frame?.quotas?.[model?.instanceId];
    const accountKey = JSON.stringify([generation, model?.instanceId, account?.quotaScope, account?.checkedAt]);
    if (generation && frame?.connectionGeneration === generation && account && !account.refreshing &&
        (account.status === "idle" || (account.status === "ready" && quotaFreshUntil(account) <= Date.now())) &&
        sideView.probed !== accountKey) {
      sideView.probed = accountKey;
      void refreshQuota(model.instanceId, true, env);
    }
    const childFrame = { ...frame, ref, detail: entry.detail, detailSource: entry.retryAt ? "cached" : "live",
      canRefreshDetail: !!generation || (!desktop && sameOrigin.verified(env)), detailPending: entry.pending };
    sideView.hud.mount(pane);
    sideView.hud.render(childFrame, model, null, { ...flags, hud: true, quota: true, cache: true, context: true, tps: false },
      isLocalQuotaEnv(env), refreshing.has(JSON.stringify([env, model?.instanceId])), thread, null);
  }
  function measureOutput(ref, key, thread, detail, now) {
    const enabled = flags.hud && flags.tps && !document.hidden && !!ref?.threadId;
    if (!enabled) {
      firstTurnSince = undefined;
      stream.select(null); meter = textTurn = measuredDetail = sampledSecond = tps = chart = undefined;
      return;
    }
    if (!meter) {
      for (const [other, entry] of meters) if (other !== key && entry.lastOutputAt + tpsHistoryMs + tpsWindowMs < now) meters.delete(other);
      meter = meters.get(key) ?? createTpsMeter(); meters.set(key, meter);
    }
    const turn = detail?.turn, start = timeMs(turn?.startedAt);
    const runStart = timeMs(thread?.activityRunStartedAt ?? thread?.latestRunStartedAt);
    const runId = thread?.activeRunId ?? thread?.latestRunId;
    const provisional = runId || Number.isFinite(runStart) ? "run:" + (runId ?? runStart) : null;
    const currentTurn = turn?.id && Number.isFinite(start) && (!turn.runId || !runId || turn.runId === runId) &&
      !(timeMs(turn.completedAt) < runStart);
    const running = !flags.powerSave && isRunning(thread) && (!currentTurn || (turn.status === "running" && (!turn.scope || turn.scope === "main_agent")));
    const nextTurn = running ? (currentTurn ? turn.id : provisional) : null;
    const second = Math.floor(now / 1000), tick = second !== sampledSecond;
    const revision = meter.revision;
    if (textTurn && (tick || !tps?.value || textTurn !== nextTurn || measuredDetail !== detail)) {
      stream.flush((tokens, at) => meter.addText(textTurn, textStart, tokens, at));
    }
    if (currentTurn && provisional) meter.identify(provisional, turn.id);
    if (currentTurn) textStart = start;
    else if (Number.isFinite(runStart)) textStart = runStart;
    else if (nextTurn !== textTurn) textStart = now;
    // A draft can render its first answer before the desktop reports the new
    // thread. Attribute those observed changes only after confirming its age and run.
    if (firstTurnSince !== undefined && thread) {
      const fresh = timeMs(thread.createdAt) >= firstTurnSince;
      if (fresh && nextTurn) stream.flush((tokens, at) => meter.addText(nextTurn, textStart, tokens, at));
      if (!fresh || nextTurn || thread.latestRunCompletedAt != null) firstTurnSince = undefined;
    }
    textTurn = nextTurn;
    stream.select(nextTurn || (firstTurnSince !== undefined && !flags.powerSave) ? ref : null, nextTurn);
    if (detail !== measuredDetail) {
      measuredDetail = detail;
      const responseAt = timeMs(turn?.responseAt);
      if (turn?.id && (!turn.scope || turn.scope === "main_agent") && turn.responseTokens != null && responseAt > start &&
          responseAt >= now - tpsHistoryMs - tpsWindowMs) meter.response(turn.id, start, responseAt, turn.responseTokens);
      for (const point of detail?.recentOutput ?? []) meter.complete(point.id, point.start, point.end, point.tokens);
    }
    if (tick || !tps || running !== !!tps.running || meter.revision !== revision) {
      sampledSecond = second;
      if (tick) meter.prune(now, nextTurn);
      tps = running ? { ...meter.rate(now), running: true } : idleRate;
    }
    chart = hud.isOpen() ? meter.chart(now) : null;
  }
  function syncReplyFooters(parent, detail) {
    if (flags.replyUsage !== true || !parent?.threadId) {
      replyView?.dispose(); replyView = null; return;
    }
    if (document.hidden) return;
    replyView ??= replyFooters(page, root, (ref, signal) => readHistory(ref, signal, "reply-usage"), render);
    const contexts = [];
    function add(ref, pane, detail, refresh) {
      if (!detail) return;
      const key = `${ref.environmentId}:${ref.threadId}`;
      contexts.push({ key, pane, ref, refresh, revision: JSON.stringify([connectionGeneration(ref.environmentId),
        detail.replyUsageRevision ?? detail.sessionHistoryKey, threads.get(key)?.latestRunCompletedAt]) });
    }
    add(parent, null, detail, () => {
      void watches.get(parent.environmentId)?.tracker.refreshDetail(parent, connectionGeneration(parent.environmentId), { afterPending: true });
    });
    const childKey = right.active(parent), child = childKey && splitKey(childKey), pane = child && sidePane(child.threadId);
    if (pane && pane.querySelector(timelineSelector)) {
      const entry = childReading(parent, childKey, threads.get(childKey)); pumpChildren();
      add(child, pane, entry.detail, () => { childReading(parent, childKey, threads.get(childKey), true); pumpChildren(); });
    }
    replyView.sync(contexts, locale(document, flags.lang));
  }
  function recoveryEnvironment() {
    if (flags.batchRecovery !== true || flags.powerSave) return null;
    const id = desktop?.status().environmentId;
    if (!id || !connection(id)?.recoverBatch) return null;
    const visible = new page.CustomEvent("irisrail:sidebar-visible:v1", { detail: id, cancelable: true });
    return document.dispatchEvent(visible) ? null : id;
  }
  const recovery = createRecovery(page, {
    sidebar,
    openThread: key => navigateThread(key, page),
    readDetail: (environmentId, threadId, signal) => {
      const link = connection(environmentId);
      return link ? readLiveDetail(link, { environmentId, threadId }, signal) : Promise.resolve(null);
    },
    dispatchBatch: (environmentId, items, text, signal) => {
      if (environmentId !== recoveryEnvironment()) throw new Error("当前环境暂不支持批量恢复");
      return connection(environmentId).recoverBatch(items, text, signal);
    },
    afterDispatch: () => refresh(true)
  });
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    const thread = threads.get(key);
    if (key !== previousRoute?.key) {
      if (textTurn) stream.flush((tokens, at) => meter.addText(textTurn, textStart, tokens, at));
      stream.select(null);
      firstTurnSince = ref?.threadId && ref.environmentId === previousRoute?.environmentId ? previousRoute.draftAt : undefined;
      previousRoute = { key, environmentId: ref?.environmentId, draftAt: ref?.draftId ? Date.now() : undefined };
      meter = textTurn = measuredDetail = sampledSecond = tps = chart = undefined;
      detailRefreshAt = -Infinity;
    }
    const visible = visibleFrame(ref), selected = selectedModel(ref, visible);
    const now = Date.now(), side = sidebar();
    measureOutput(ref, key, thread, visible?.detail, now);
    const waiting = attentionRows(threads, now, relations.seenResult);
    decorateRows(side, threads, flags, promptDurations, rowFeedback, (key, thread, entry) => {
      const frame = frames.get(splitKey(key)?.environmentId);
      return frame?.shellSource === "live" ? JSON.stringify([frame.connectionGeneration, rowStatus(thread), thread?.status,
        thread?.activeRunId, thread?.latestRunCompletedAt, thread?.lastVisitedAt, thread?.pendingRuntimeRequest,
        entry?.status, entry?.childKey, entry?.request]) : rowFeedback.get(key)?.authority;
    }, new Map(waiting.map(entry => [entry.key, entry])));
    renderOrdering(side);
    drag.validate();
    const hudEnv = ref?.environmentId ?? accountEnvironment();
    const hudFrame = usageFrame(visible, hudEnv, selected);
    let session = visible?.detail?.sessionOutput;
    if (ref?.threadId && flags.hud && flags.tps && hud.isOpen() && !document.hidden && visible?.detail?.sessionHistoryKey) {
      const revision = JSON.stringify([connectionGeneration(ref.environmentId), visible.detail.sessionHistoryKey]);
      session = fullSession.select(key, revision, value => value)?.value;
    } else fullSession.clear();
    hud.render({ ...hudFrame, ref },
      selected, tps, flags, isLocalQuotaEnv(hudEnv),
      refreshing.has(JSON.stringify([ref?.environmentId, selected?.instanceId])), thread, syncChildDetails(ref),
      chart ?? (hud.isOpen() && selected?.isDraft && flags.tps ? zeroMeter.chart(0) : null), session);
    syncSideUsage(ref);
    inspector.sync();
    syncReplyFooters(ref, visible?.detail);
    center.sync();
    syncMenu();
    const rows = realRows(side);
    relations.render(rows, { threads, groups: related, routeKey: key, flags,
      activeChild: right.active(ref), providers: id => frames.get(id)?.config?.providers, environmentLabel });
    tools.render(rows, flags, rowModel);
    const recoveryEnv = recoveryEnvironment();
    recovery.render({
      threads,
      environmentId: recoveryEnv,
      generation: recoveryEnv ? connectionGeneration(recoveryEnv) : null,
      providers: recoveryEnv ? frames.get(recoveryEnv)?.config?.providers ?? [] : [],
      lang: locale(document, flags.lang),
      canRecover: !!recoveryEnv,
      now
    });
    syncClock();
  }
  function collectThreads() {
    const complete = new Map();
    threads = new Map();
    for (const item of frames.values()) {
      for (const thread of item.shell?.threads ?? []) {
        const key = `${item.ref.environmentId}:${thread.id}`;
        threads.set(key, thread);
        if (!item.shellOmitsIdleSubagents) complete.set(key, thread);
      }
    }
    related = groupRelations(complete);
    usageChildren = groupUsageChildren(complete);
    const executionChildren = groupExecutionChildren(complete);
    for (const child of childDetails.keys()) if (!threads.has(child) && child !== sideView?.key) childDetails.delete(child);
    promptDurations = new Map();
    for (const [key, thread] of complete) {
      const span = promptDuration(thread, executionChildren.get(key));
      if (span) promptDurations.set(key, span);
    }
  }
  function accept(frame) {
    const environmentId = frame.ref.environmentId;
    if (disposed || frame.connectionGeneration !== connectionGeneration(environmentId)) return;
    const previous = frames.get(environmentId);
    if (frame.connectionGeneration === previous?.connectionGeneration && !Object.hasOwn(frame, "quotas") &&
        Object.hasOwn(previous, "quotas")) frame = { ...frame, quotas: previous.quotas };
    frames.set(environmentId, frame);
    if (frame.connectionGeneration && frame.viewStatus === "ready" && Object.hasOwn(frame, "quotas")) {
      recentQuotas.save(environmentId, frame.quotas);
    }
    collectThreads();
    if (frame.shellSource === "live") {
      for (const [key, job] of unpins.pending) if (job.confirmed && splitKey(key).environmentId === environmentId &&
        threads.get(key)?.pinnedAt !== job.pinnedAt) unpins.pending.delete(key);
    }
    const background = () => document.hidden || !document.hasFocus();
    notifications.accept(frame, { enabled: flags.notify, background: background(), nativeMode: preferences().notificationMode,
      canDeliver: () => !disposed && flags.notify && background() && frame.connectionGeneration === connectionGeneration(environmentId) &&
        !["notifications", "notifications-and-sound"].includes(preferences().notificationMode),
      readDetail: async ref => {
        const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(8000)]);
        const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
        if (link?.environmentId === ref.environmentId) return readLiveDetail(link, ref, signal);
      } });
    reconcileOrder(frame);
    render();
    refreshSelection();
  }
  function refresh(force = false) {
    if (disposed || (!force && document.hidden && (!flags.notify || desktop))) return;
    const changed = page.location.href !== lastHref;
    if (changed) {
      routeRevision++; lastHref = page.location.href; drag.cancel(); tools.closeMenu();
      document.dispatchEvent(new page.Event("irisrail:read-selection:v1")); render();
    }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), selected = selectedModel(ref), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    if (desktop?.status().environmentId) environments.add(desktop.status().environmentId);
    if (!desktop && !ref && sameOrigin.environmentId()) environments.add(sameOrigin.environmentId());
    for (const row of realRows(sidebar())) {
      const id = splitKey(row.dataset.threadItem)?.environmentId;
      if (id) environments.add(id);
    }
    let removed = false;
    for (const [id, watch] of watches) {
      if (!environments.has(id)) {
        watch.tracker.stop(); watches.delete(id); notifications.forget(id);
        removed = frames.delete(id) || removed;
      }
    }
    if (removed) { collectThreads(); render(); }
    for (const id of environments) {
      if (!watches.has(id)) watches.set(id, {
        tracker: createSnapshotTracker({ cachedQuotas: desktop && recentQuotas.read, connectionFor: (env, signal) => connection(env) ?? sameOrigin(env, signal), publish: accept })
      });
      const watch = watches.get(id);
      const threadId = ref?.environmentId === id ? ref.threadId : null;
      const active = ref?.environmentId === id ? selected : null;
      const draftId = active?.isDraft ? ref.draftId : undefined;
      const instanceId = active?.instanceId, model = active?.model, generation = connectionGeneration(id);
      const sameConversation = threadId === watch.threadId && draftId === watch.draftId && generation === watch.generation;
      const same = sameConversation && instanceId === watch.instanceId && model === watch.model;
      const shellRevision = desktop?.status().environmentId === id ? desktop.status().shellRevision : null;
      const readShell = generation && shellRevision && (generation !== watch.generation || shellRevision !== watch.shellRevision);
      watch.shellRevision = shellRevision;
      if (watch.pending && same) {
        watch.dirty ||= force;
        if (generation && (force || readShell)) void watch.tracker.refreshShell(id, generation);
      } else {
        const previousInstance = watch.instanceId;
        Object.assign(watch, { threadId, draftId, instanceId, model, generation });
        readWatch(watch, { environmentId: id, threadId, instanceId, model }, generation);
        if (sameConversation && generation && flags.hud && flags.quota && instanceId !== previousInstance) {
          const accounts = frames.get(id)?.quotas, destination = accounts?.[instanceId];
          if (isAntigravity(accounts?.[previousInstance]?.driver) && isAntigravity(destination?.driver) && !destination.refreshing) {
            const fresh = destination.status === "ready" && !destination.stale && quotaFreshUntil(destination) > Date.now();
            const failed = destination.refreshFailed || ["unavailable", "failed"].includes(destination.status);
            if (fresh || failed) void refreshQuota(instanceId);
          }
        }
      }
    }
  }
  function readWatch(watch, ref, generation) {
    watch.dirty = false;
    const pending = watch.tracker.select(ref, generation);
    watch.pending = pending;
    pending.finally(() => {
      if (disposed || watches.get(ref.environmentId) !== watch || watch.pending !== pending) return;
      watch.pending = null;
      if (watch.dirty) readWatch(watch, ref, generation);
    });
  }
  function hostChanged(mutations) {
    drag.settle(mutations, renderOrdering, relations.transferRow);
    ordering.settleMoves(mutations);
    stream.observe(mutations, Date.now());
    if (pendingFrame || mutations?.every(record => root.contains(record.target) || record.target.closest?.("[data-irisrail-host], [data-irisrail-menu]") || (record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.dataset?.irisrailHost)))) return;
    pendingFrame = page.requestAnimationFrame(() => {
      pendingFrame = 0;
      if (disposed) return;
      visibleSettings(document, observedPreferences); mount(); render();
      if (page.location.href !== lastHref) refresh(true);
      else if (!desktop && !flags.powerSave && lastRefresh + 15000 <= Date.now()) refresh(false);
    });
  }
  const observer = new page.MutationObserver(hostChanged);
  let lastAppearance;
  function rememberAppearance() {
    if (desktop?.status().enabled !== true || document.hidden) return;
    const next = activationAppearance(page, flags.lang);
    if (lastAppearance?.language === next.language && lastAppearance.appearance === next.appearance) return;
    lastAppearance = next;
    void desktop.request("activation", next).catch(() => { if (lastAppearance === next) lastAppearance = null; });
  }
  const localeObserver = new page.MutationObserver(() => {
    syncRootSettings();
    rememberAppearance();
    render();
  });
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang", "class"] });
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["data-state", "data-streaming", "class", "inert", "data-thread-item", "data-message-id", "data-timeline-row-kind", "data-sidebar-row", "data-sidebar-parent", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  on(document, "irisrail:external-browser-failed:v1", () => notify("未能在外部浏览器中打开"));
  on(document, "scroll", () => { hud.layout(); recovery.layout(); }, true);
  on(page, "resize", () => { mount(); render(); });
  settings.listen(next => {
    flags = next;
    syncRootSettings();
    rememberAppearance();
    right.enable(flags.subagents || flags.composerSubtasks || flags.sideUsage || flags.replyUsage, render);
    center.sync();
    render();
    if (!flags.powerSave) refresh(false);
  });
  on(page, "storage", event => {
    if (event.key === "t3code:client-settings:v1" || event.key === null) {
      for (const field of Object.keys(observedPreferences)) delete observedPreferences[field];
      visibleSettings(document, observedPreferences);
    }
    if (event.key === folderOrderKey || event.key === null) folderOrders = loadValue(storage, folderOrderKey, {});
    settings.reload(); if (event.key === composerKey) { render(); refreshSelection(); }
  });
  on(document, "irisrail:selection:v1", () => { render(); page.queueMicrotask(refreshSelection); });
  on(document, "irisrail:host-environment:v1", () => { render(); refreshSelection(); });
  on(document, "irisrail:sidebar-filter:v1", render);
  on(document, "irisrail:notification-error:v1", () => notify("系统提醒暂时无法投递或打开会话"));
  on(document, "irisrail:access-failed:v1", () => notify("未能打开 T3 的授权列表"));
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { mount(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => { mount(); refresh(true); });
  on(document, "visibilitychange", () => {
    if (document.hidden) { inspector.sync(); center.sync(); stream.select(null); textTurn = sampledSecond = undefined; clock(false); }
    else { render(); refresh(true); }
  });
  function dispose(event) {
    if (activeRoot === root) activeRoot = null;
    delete root.dataset.turnView;
    document.dispatchEvent(new page.Event(turnViewEvent));
    disposed = true; clock(false); hideNotice(); observer.disconnect(); localeObserver.disconnect(); stopTranslations(document); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame);
    for (const watch of watches.values()) watch.tracker.stop();
    replyView?.dispose();
    inspector.dispose();
    pluginUpdates.close();
    if (event?.type !== "irisrail:mode-change") desktop?.close();
    sameOrigin.close?.();
    decorateRows(sidebar(), new Map(), {});
    right.enable(false);
    drag.cancel(); ordering.dispose(); tools.dispose(); relations.dispose(); recovery.dispose(); fullSession.clear(); sideView?.hud.dispose(); hud.dispose(); center.dispose(); root.remove();
  }
  on(root, "irisrail:dispose", dispose);
  on(root, "irisrail:mode-change", dispose);
  on(root, "irisrail:state", () => { render(); refresh(true); });
  on(page, "pagehide", event => { if (event.persisted) clock(false); else dispose(); });
  on(page, "pageshow", () => refresh(true));
  // The standalone userscript shares T3's page. New drafts can exist only in its live store.
  if (document.documentElement.dataset.irisrailSelection === undefined && !page[Symbol.for("irisrail.isolated.v2")] && !page.chrome?.runtime?.id) {
    const readDraftStore = async () => {
      const store = await hostComposerStore(page);
      if (disposed || !store || store === draftStore) return;
      draftStore = store;
      render(); refreshSelection();
    };
    void readDraftStore();
    if (document.readyState !== "complete") on(page, "load", readDraftStore);
  }
  visibleSettings(document, observedPreferences);
  right.enable(flags.subagents || flags.composerSubtasks || flags.sideUsage || flags.replyUsage, render);
  mount(); render(); refresh(true); pluginUpdates.start();
  rememberAppearance();
  if (resumeUpdates) center.resumeUpdate(resumeUpdates);
  if (changingMode) center.showConnection(wasModal ? "modal" : "settings");
  // The daemon confirms a hot update using this mounted window version.
  root.dataset.version = version;
  return true;
}

function boot(page = window) {
  if (page.top !== page || page.opener) return;
  const key = Symbol.for("irisrail.boot.v3");
  if (page[key]) return;
  page[key] = true;
  const desktop = page[Symbol.for("irisrail.isolated.v2")] && desktopClient(page, () => {
    if (mount()) page.document.getElementById("irisrail-root")?.dispatchEvent(new page.Event("irisrail:state"));
  });
  function mount() {
    if (desktop && desktop.status().daemon === "waiting") return false;
    return install(page, desktop);
  }
  if (mount()) return;
  const observer = new page.MutationObserver(() => { if (mount()) observer.disconnect(); });
  observer.observe(page.document, { childList: true, subtree: true });
  page.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}

return { install, boot };
})();
modules["src/runtime/index.js"].boot();
})();
