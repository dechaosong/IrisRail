(() => {
"use strict";
const modules = Object.create(null);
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
modules["src/adapters/local-html-client.mjs"] = (() => {
const tabSelector = "[data-right-panel-tab-list] [data-active-tab]";
const chipSelector = ".chat-markdown-file-link";
const fileTargetSelector = `${tabSelector}, ${chipSelector}`;
const localRequest = "irisrail:local-html:v1";
const localResult = "irisrail:local-html-result:v1";

function webUrl(value) {
  if (typeof value !== "string") return null;
  const url = URL.parse(value);
  return url && ["https:", "http:"].includes(url.protocol) ? url.href : null;
}

// The desktop credential stays in the isolated world. Accept one request for
// the exact chip/tab that received a physical context click, while enabled.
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

return { tabSelector, chipSelector, fileTargetSelector, localRequest, localResult, webUrl, bindLocalHtmlClient };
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
modules["src/adapters/external-browser.mjs"] = (() => {
const { tabSelector, chipSelector, fileTargetSelector, localRequest, localResult, webUrl } = modules["src/adapters/local-html-client.mjs"];
const { hostComponents } = modules["src/adapters/host-components.mjs"];

const externalId = "irisrail-open-external";
const nativeMenuIds = {
  browser: ["duplicate", "close"], fileTab: ["copy-path", "close"], chip: ["copy-full"]
};
const htmlPath = value => typeof value === "string" && /\.html?$/i.test(value) &&
  (!/^[a-z][\w+.-]*:/i.test(value) || /^[a-z]:[\\/]/i.test(value));

function componentProps(node) {
  return hostComponents(node).map(component => component.memoizedProps);
}

function targetOf(node) {
  const tab = node.closest?.(tabSelector);
  if (tab) {
    const props = componentProps(tab);
    const item = props.find(p => p.surface && Object.hasOwn(p, "previewUrl"));
    if (item?.surface.kind === "preview") {
      const url = webUrl(item.previewUrl);
      return url ? { kind: "browser", url, environmentId: item.environmentId } : null;
    }
    if (item?.surface.kind !== "file" || item.surface.attachment || !htmlPath(item.surface.relativePath)) return null;
    const content = props.find(p => Array.isArray(p.surfaces) && p.children?.props?.threadRef)?.children.props;
    if (content?.threadRef.environmentId !== item.environmentId || !content?.threadRef.threadId) return null;
    return { kind: "fileTab", path: item.surface.relativePath, ref: content.threadRef, cwd: content.files?.workspaceRoot };
  }
  const chip = node.closest?.(chipSelector);
  if (chip) {
    const props = componentProps(chip);
    const file = props.find(p => typeof p.resolveDragPath === "function" && p.threadRef);
    if (!file || !htmlPath(file.iconPath)) return null;
    return { kind: "chip", ref: file.threadRef, resolvePath: file.resolveDragPath, cwd: props.find(p => typeof p.cwd === "string")?.cwd };
  }
  return null;
}

// Stable desktop builds assign different public chunk names and export aliases.
// The released-host regression exercises each binding against the actual client.
const assetBindings = {
  "toast-CuwWVZD5.js": {
    runtime: "utils-BRWZdN09.js", execute: "Ff", registry: "Lu", assets: "themePalette-DTJWzGRC.js", environment: "Y",
    session: "session-D7Do7xzi.js", media: "mediaReference-DyPqma_R.js", fileReference: "t"
  },
  "presentation-q1oCasyZ.js": {
    runtime: "button-Dbe1jNP_.js", execute: "Op", registry: "Vd", assets: "themePalette-DE4vnCrk.js", environment: "Q",
    session: "session-CdZ1Dp8V.js", media: "issuePresentation-B5GmOMfm.js", fileReference: "Uu"
  },
  "diffRendering-DymrpUg7.js": {
    runtime: "diffRendering-DymrpUg7.js", execute: "sT", registry: "AC", environment: "Xr", connection: "Li", absoluteGrant: true,
    media: "collapsible-DDFZ63O2.js", fileReference: "b_"
  }
};

async function htmlAssetUrl(target, hostAsset, load = url => import(url)) {
  const path = target.resolvePath ? await target.resolvePath() : target.path;
  if (!htmlPath(path) || !target.ref?.environmentId || !target.ref.threadId) throw Error("Invalid HTML target");
  const binding = assetBindings[new URL(hostAsset).pathname.split("/").at(-1)];
  if (!binding) throw Error("Unsupported T3 file interface");
  const loadAsset = name => load(new URL(name, hostAsset).href);
  const [runtime, media, assets, session] = await Promise.all([loadAsset(binding.runtime), loadAsset(binding.media),
    binding.assets && loadAsset(binding.assets), binding.session && loadAsset(binding.session)]);
  const { environmentId, threadId } = target.ref;
  const connection = binding.connection ? runtime[binding.connection] : session.s;
  const base = webUrl(connection(environmentId)?.httpBaseUrl);
  if (!base) throw Error("Environment is unavailable");
  const absolute = /^(?:[\/~]|[a-z]:[\\/])/i.test(path);
  const workspace = !absolute || media[binding.fileReference](path, target.cwd).relativePath !== undefined;
  const resource = { _tag: workspace ? "workspace-file" : "media-file", threadId, path };
  const atom = (assets ?? runtime)[binding.environment].createUrl({ environmentId, input: { resource } });
  const result = await runtime[binding.execute](runtime[binding.registry], atom, { label: "Open HTML in external browser", refresh: true });
  const grant = result?._tag === "Success" && result.value?.relativeUrl;
  // 0.1.15 resolves the grant against the environment before returning it.
  const url = typeof grant === "string" && (grant.startsWith("/api/assets/") ? URL.parse(grant, base) : binding.absoluteGrant && URL.parse(grant));
  if (!url || url.username || url.password || url.origin !== new URL(base).origin || !url.pathname.startsWith("/api/assets/")) throw Error("Invalid asset URL");
  return url.href;
}

async function tryLocalHtml(page, element, url, environmentId, signal) {
  const address = new URL(url);
  if (!environmentId || !/^\/api\/assets\/[^/]+\/[^/]+\.html?$/i.test(address.pathname) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname) || signal.aborted) return false;
  let hostId;
  try { hostId = await page.desktopBridge.getHostEnvironmentId?.(); } catch { return false; }
  if (hostId !== environmentId) return false;
  const id = page.crypto.randomUUID();
  const listeners = new AbortController(), timeout = AbortSignal.timeout(20000);
  const lifetime = AbortSignal.any([signal, timeout]);
  try {
    return await new Promise((resolve, reject) => {
      const failed = () => reject(Error("Local HTML open failed"));
      if (lifetime.aborted) return failed();
      lifetime.addEventListener("abort", failed, { signal: listeners.signal });
      page.document.addEventListener(localResult, event => {
        let result;
        try { result = JSON.parse(event.detail); } catch { return; }
        if (result?.id !== id) return;
        if (result.status === "failed") failed(); else resolve(result.status === "opened");
      }, { signal: listeners.signal });
      if (element.dispatchEvent(new page.CustomEvent(localRequest, { bubbles: true, cancelable: true,
        detail: JSON.stringify({ id, url, environmentId }) }))) resolve(false);
    });
  } finally { listeners.abort(); }
}

function externalBrowserMenus(page, signal, hostAsset, resolveAsset = htmlAssetUrl) {
  const document = page.document;
  const label = () => document.querySelector("body > #irisrail-root:not([data-paused])")?.dataset.externalBrowserLabel;
  let pending;
  document.addEventListener("contextmenu", event => {
    pending = null;
    if (!event.isTrusted || !label() || typeof page.desktopBridge?.openExternal !== "function") return;
    const target = targetOf(event.target);
    if (!target) return;
    target.element = event.target.closest(fileTargetSelector);
    pending = target;
    // All three native handlers call contextMenu.show during this event dispatch.
    page.setTimeout(() => { if (pending === target) pending = null; }, 0);
  }, { capture: true, signal });
  return function extend(items) {
    const target = pending;
    pending = null;
    if (!target || !Array.isArray(items)) return null;
    const text = label();
    if (!text) return null;
    const has = id => items.some(item => item.id === id);
    if (has("open-external") || !nativeMenuIds[target.kind].every(has)) return null;
    const anchor = items.findIndex(item => ["open-in-browser", "open-in-preview", "copy-path", "duplicate"].includes(item.id));
    const choices = items.toSpliced(anchor + 1, 0, { id: externalId, label: text });
    async function open() {
      if (signal.aborted || !label()) return;
      try {
        const url = webUrl(target.url ?? await resolveAsset(target, hostAsset));
        if (!url) throw Error("Invalid URL");
        if (signal.aborted || !label()) return;
        if (target.element && await tryLocalHtml(page, target.element, url, target.ref?.environmentId ?? target.environmentId, signal)) return;
        if (signal.aborted || !label()) return;
        if (!await page.desktopBridge.openExternal(url)) throw Error("External open failed");
      } catch {
        if (!signal.aborted) document.dispatchEvent(new page.Event("irisrail:external-browser-failed:v1"));
      }
    }
    return { id: externalId, items: choices, open };
  };
}

return { htmlAssetUrl, externalBrowserMenus };
})();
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
modules["src/adapters/right-panel.mjs"] = (() => {
const { composerRoute } = modules["src/adapters/selection.mjs"];

const assetPattern = /\/assets\/(?:(?:rightPanelStore|issuePresentation)-[\w-]+|collapsible-DDFZ63O2)\.js$/;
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
modules["src/adapters/host-menu.mjs"] = (() => {
const { hostComponents } = modules["src/adapters/host-components.mjs"];

const rowMenuEvents = {
  prepare: "irisrail:prepare-row-menu:v1", result: "irisrail:row-menu-result:v1"
};
const shortcutIds = { rename: ["rename"], pin: ["pin", "unpin"], copy: ["copy"], snooze: ["snooze", "unsnooze"],
  settle: ["settle", "unsettle"], "regenerate-title": ["regenerate-title"], "filter-by-project": ["filter-by-project"],
  "project-settings": ["project-settings"], delete: ["delete"] };
// 0.1.15 main-BhaM5q58 imports BC from this exact chunk. Keep the minified
// alias tied to its release asset instead of invoking arbitrary module exports.
const hostApiAsset = /\/assets\/(?:(?:toast|presentation)-[\w-]+|diffRendering-DymrpUg7)\.js$/;
const localApiExport = { toast: "S", presentation: "L", diffRendering: "BC" };
const hostShortcutIds = { ...shortcutIds, archive: ["archive"], unread: ["mark-unread"] };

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
  return hostStore(page, /\/assets\/(?:(?:button|utils)-[\w-]+|diffRendering-DymrpUg7)\.js$/,
    state => state?.draftsByThreadKey && state.draftThreadsByThreadKey);
}

async function readHostApi(page, candidates) {
  for (const asset of findHostAssets(page, hostApiAsset, candidates)) {
    try {
      const bundle = await import(asset);
      const chunk = new URL(asset).pathname.split("/").pop().split("-")[0];
      const read = bundle[localApiExport[chunk]];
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
            const native = items.find(item => (Object.hasOwn(shortcutIds, id) && shortcutIds[id].includes(item.id)) ||
              (id === "archive" && item.id === "archive") || (id === "unread" && item.id === "mark-unread"));
            if (Object.hasOwn(shortcutIds, id)) {
              if (native) menuItems.push({ ...native, separatorBefore: false, disabled: !!(native.disabled || disabled) });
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
          const item = single && items.find(item => hostShortcutIds[request.shortcut].includes(item.id) && !item.disabled);
          report({ available: !!item });
          if (!item) return null;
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
modules["src/adapters/turn-process.mjs"] = (() => {
const stopped = new Set(["failed", "interrupted", "cancelled"]);
const tools = new Set(["reasoning", "command_execution", "file_change", "file_search", "web_search", "dynamic_tool", "todo_list"]);
const steer = new Set(["steer", "promoted_queued_to_steer"]);

function localItem(projected, threadId) {
  if (projected?.visibility === "local" && projected.item?.threadId === threadId &&
      (!projected.sourceThreadId || projected.sourceThreadId === threadId)) return projected.item;
}

function completedChild(item) {
  return item?.status === "completed" && (item.type === "subagent" || (item.type === "notification" &&
    item.outcome === "completed" && ["delegated_task", "subagent"].includes(item.source?.kind)));
}

function workOwner(entry, threadId) {
  const item = localItem(entry?.projectedItem, threadId);
  if (!item?.runId || item.runId !== entry.runId || entry.questionAnswer || entry.requestKind) return;
  if (tools.has(item.type) || completedChild(item) ||
      (item.type === "error" && item.retry && item.status === "completed")) return item.runId;
}

function workGroupOwner(row, timeline, indexById, threadId) {
  const start = indexById.get(row.groupId?.slice("work-group:".length));
  if (start === undefined || !row.runId) return;
  // T3 can filter entries out of a work group. Check every member up to its
  // recorded end, including when the user has already opened the details.
  for (let i = start; i < timeline.length; i++) {
    const entry = timeline[i].entry;
    if (workOwner(entry, threadId) !== row.runId) return;
    if (row.historyEndOrdinal == null) return row.hiddenCount === 1 ? row.runId : undefined;
    const ordinal = entry.projectedItem.item.ordinal;
    if (ordinal === row.historyEndOrdinal) return row.runId;
    if (ordinal == null || ordinal > row.historyEndOrdinal) return;
  }
}

function isProcessMessage(message, item, threadId) {
  if (message.streaming || item.streaming || message.attachments?.length || item.attachments?.length) return false;
  if (item.type === "assistant_message") return message.role === "assistant" &&
    item.phase === "commentary" && item.delivery !== "async";
  return item.type === "user_message" && message.role === "user" && item.createdBy === "agent" && !item.context?.records?.length &&
    !!item.senderThreadId && item.senderThreadId !== threadId && steer.has(item.inputIntent);
}

function entryItem(entry, threadId) {
  return localItem(entry?.projectedItem ?? entry?.entry?.projectedItem, threadId);
}

// T3 supplies Effect DateTime.Utc on projected items/runs and ISO strings on summaries/messages.
function timestamp(value) {
  if (typeof value === "string") {
    // Date.parse silently rolls February 30 into March, and accepts local dates.
    const day = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
    if (!day) return;
    const ms = Date.parse(value), midnight = Date.parse(`${day}T00:00:00Z`);
    if (Number.isFinite(ms) && Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day)) return ms;
  } else {
    const ms = value?.epochMilliseconds;
    if (Number.isSafeInteger(ms) && Math.abs(ms) <= 8.64e15) return ms;
  }
}

function terminalStatus(item) {
  if (item.type === "error" && item.parentItemId === null && item.status === "failed" &&
      !item.id?.startsWith("turn-item:runtime-request-delivery-failure:")) return "failed";
  if (item.type === "run_interrupt_result" && ["completed", "interrupted", "cancelled"].includes(item.status)) return "interrupted";
}

// With no attempt/node metadata after paging, T3's provider failure ID still identifies
// its terminal row (including numbered Codex retry episodes). Other parentless errors
// can be ordinary request delivery failures on the same run.
function providerFailureItem(item) {
  if (!item.providerTurnId || typeof item.id !== "string") return false;
  const native = /^turn-item:provider:[^:]+:native-item:([^:]+)$/.exec(item.id)?.[1];
  const key = encodeURIComponent(`terminal-failure:${item.providerTurnId}`);
  return native === key || (native?.startsWith(key) && /^%3A\d+$/.test(native.slice(key.length)));
}

function matchesStop(status, eventStatus) {
  return status === eventStatus || (status === "cancelled" && eventStatus === "interrupted");
}

// Older pages contain items without their run record. A root failure can carry
// retry counts too; the item's status distinguishes an exhausted retry from a
// recovered one. A later final reply or a superseded attempt owns no failure.
function stoppedRuns(props, source, threadId) {
  const known = new Map(props.runs.filter(run => run.threadId === threadId).map(run => [run.id, run]));
  const latest = props.latestRun;
  if (latest?.runId && !known.has(latest.runId)) known.set(latest.runId, { ...latest, threadId, id: latest.runId });
  const unavailable = new Set(source.filter(row => row.kind === "turn-fold").map(row => row.runId));
  const attempts = new Map(), historical = new Map(), terminal = new Map(), visibleStarts = new Map();
  for (const entry of props.timelineEntries) {
    const { attempt } = entry, item = entryItem(entry, threadId);
    if (attempt && item?.runId && item.runId === attempt.runId && attempt.attemptOrdinal > (attempts.get(item.runId)?.attemptOrdinal ?? 0)) {
      attempts.set(item.runId, attempt);
    }
  }
  for (const entry of props.timelineEntries) {
    const item = entryItem(entry, threadId);
    if (!item?.runId) continue;
    const id = item.runId, run = known.get(id), attempt = attempts.get(id);
    if (entry.attempt && (entry.attempt.status === "superseded" || entry.attempt.runId !== id ||
        (attempt && entry.attempt.id !== attempt.id) || (run?.activeAttemptId && entry.attempt.id !== run.activeAttemptId))) continue;
    if (entry.message?.streaming) unavailable.add(id);
    if (run && !stopped.has(run.status)) continue;
    if (!visibleStarts.has(id) && (tools.has(item.type) ||
        (item.type === "assistant_message" && item.phase === "commentary" && item.delivery !== "async"))) {
      const start = timestamp(item.startedAt) ?? timestamp(entry.createdAt);
      if (start !== undefined) visibleStarts.set(id, start);
    }
    const status = terminalStatus(item);
    if (status) {
      if (attempt && !matchesStop(attempt.status, status)) continue;
      const linkedAttempt = entry.attempt ?? (item.nodeId && item.nodeId === attempt?.rootNodeId ? attempt : undefined);
      if (run?.activeAttemptId && linkedAttempt && run.activeAttemptId !== linkedAttempt.id) continue;
      const rootNode = linkedAttempt?.rootNodeId ?? run?.rootNodeId;
      if (rootNode && item.nodeId !== rootNode) continue;
      historical.set(id, status);
      if (item.type === "run_interrupt_result" || providerFailureItem(item) ||
          (item.nodeId && item.nodeId === rootNode)) {
        terminal.set(id, { status, at: timestamp(linkedAttempt?.completedAt) ?? timestamp(item.completedAt) });
      }
    } else if (item.type === "assistant_message" && item.phase === "final_answer" && item.delivery !== "async" && item.status === "completed") {
      historical.delete(id);
      terminal.delete(id);
    }
  }
  for (const [id, status] of historical) if (!known.has(id)) known.set(id, { id, threadId, status });
  const groups = new Map();
  for (const run of known.values()) {
    if (stopped.has(run.status) && !unavailable.has(run.id) && run.id !== props.runningRunId &&
        !(run.id === latest?.runId && (props.isWorking || latest.status !== run.status))) {
      const summary = latest?.runId === run.id ? latest : undefined;
      const started = timestamp(run.startedAt) ?? timestamp(summary?.startedAt);
      const completed = timestamp(run.completedAt) ?? timestamp(summary?.completedAt);
      const attempt = attempts.get(run.id), marker = terminal.get(run.id);
      const attemptEnd = attempt && run.activeAttemptId === attempt.id && matchesStop(run.status, attempt.status)
        ? timestamp(attempt.completedAt) : undefined;
      const end = completed ?? attemptEnd ?? (marker && matchesStop(run.status, marker.status) ? marker.at : undefined);
      groups.set(run.id, { run, started, end, exact: started !== undefined && completed !== undefined,
        visibleStart: visibleStarts.get(run.id), hide: new Set(), partial: new Map() });
    }
  }
  return groups;
}

function turnProcessRows(props, source, choices) {
  const controls = new Map(), result = { rows: source, controls };
  const scope = props.displayThreadKey ?? props.routeThreadKey, prefix = `${props.activeThreadEnvironmentId}:`;
  if (!scope?.startsWith(prefix) || props.syncing || props.detailBehindShell || props.findExpanded) return result;
  const threadId = scope.slice(prefix.length), timeline = props.timelineEntries;
  const groups = stoppedRuns(props, source, threadId);
  const citedId = props.citationRequest?.citation?.messageId;
  if (citedId) {
    const cited = timeline.find(entry => entry.id === citedId || entry.message?.id === citedId);
    if (cited) groups.delete(cited.message?.runId ?? cited.runId ?? cited.proposedPlan?.runId ?? entryItem(cited, threadId)?.runId);
  }
  if (!groups.size) return result;
  const indexById = new Map(timeline.map((entry, i) => [entry.id, i]));
  for (const row of source) {
    if (row.kind === "message" || row.kind === "assistant-meta") {
      const item = localItem(row.projectedItem ?? timeline[indexById.get(row.message.id)]?.projectedItem, threadId);
      const group = groups.get(item?.runId);
      if (!group || row.message.runId !== item.runId) continue;
      if (row.kind === "message" && row.message.role === "user" &&
          (group.run.userMessageId ? row.message.id === group.run.userMessageId :
            !group.prompt && ["turn_start", "queued_turn"].includes(row.message.inputIntent))) group.prompt = row;
      else if (isProcessMessage(row.message, item, threadId)) group.hide.add(row.id);
    } else if (row.kind === "work" && row.groupedEntries?.length) {
      const group = groups.get(workOwner(row.groupedEntries[0], threadId));
      if (group && row.groupedEntries.every(entry => workOwner(entry, threadId) === group.run.id)) group.hide.add(row.id);
    } else if (row.kind === "work-toggle") {
      groups.get(workGroupOwner(row, timeline, indexById, threadId))?.hide.add(row.id);
    } else if (row.kind === "context-compaction" && !row.active && !row.failed) {
      groups.get(entryItem(timeline[indexById.get(row.id)], threadId)?.runId)?.hide.add(row.id);
    } else if (row.kind === "event" && ["subagent", "notification"].includes(row.projectedItem.item.type)) {
      const group = groups.get(localItem(row.projectedItem, threadId)?.runId);
      if (!group) continue;
      const members = row.subagents ?? [row.projectedItem];
      const remaining = members.filter(member => {
        const item = localItem(member, threadId);
        return item?.runId !== group.run.id || !completedChild(item);
      });
      if (!remaining.length) group.hide.add(row.id);
      else if (remaining.length < members.length) group.partial.set(row.id, { ...row, projectedItem: remaining[0], subagents: remaining });
    }
  }
  const hidden = new Set(), replacements = new Map();
  for (const { run, prompt, hide, partial, started, end, exact, visibleStart } of groups.values()) {
    if (!prompt || (!hide.size && !partial.size)) continue;
    const choiceKey = JSON.stringify([scope, run.id]), collapsed = choices.has(choiceKey);
    // A queued prompt can predate all work. Only a regular turn-start message can
    // bound a visible interval in the absence of a run start or visible activity.
    const promptStart = prompt.message.inputIntent === "turn_start" ? timestamp(prompt.message.createdAt) : undefined;
    const start = started ?? visibleStart ?? promptStart;
    const elapsed = end !== undefined && start !== undefined && end >= start ? end - start : undefined;
    controls.set(prompt.id, { run, choiceKey, collapsed, elapsed, exact, end });
    if (collapsed) {
      for (const id of hide) hidden.add(id);
      for (const [id, row] of partial) replacements.set(id, row);
    }
  }
  if (hidden.size || replacements.size) result.rows = source.filter(row => !hidden.has(row.id)).map(row => replacements.get(row.id) ?? row);
  return result;
}

return { turnProcessRows };
})();
modules["src/adapters/turn-fold-view.mjs"] = (() => {
const { hostComponents } = modules["src/adapters/host-components.mjs"];
const { findHostAssets } = modules["src/adapters/host-menu.mjs"];
const { turnProcessRows } = modules["src/adapters/turn-process.mjs"];

const turnViewEvent = "irisrail:turn-view:v1";
const rowSelector = "[data-timeline-row-id]";
const styleText = `
.ir-turn-controls{display:flex;align-items:center;border-bottom:1px solid var(--border);padding:.25rem 0 .5rem;color:var(--muted-foreground);font:inherit}
.ir-turn-controls button{background:none;border:0;border-radius:var(--radius-md,5px);color:var(--muted-foreground);cursor:pointer;display:inline-flex;align-items:center;gap:.25rem;padding:0 .25rem;font:inherit;font-size:var(--text-sm,.875rem);line-height:1.625;font-variant-numeric:tabular-nums}
.ir-turn-controls button:hover{color:var(--foreground)}
.ir-turn-controls button:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
.ir-turn-controls button::after{content:"";width:.38rem;height:.38rem;margin-inline:.18rem;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
.ir-turn-controls button[aria-expanded=true]::after{transform:rotate(45deg)}`;

// T3 0.1.14 passes useStableRows' result to LegendList, Find and the minimap.
// Project at that boundary so offscreen rows also stop taking up scroll space.
// The source and host map stay intact. A changed source first rebuilds native
// stable rows, including when an active run finishes or history pages arrive.
function timelineBinding(scroll) {
  for (const component of hostComponents(scroll)) {
    const props = component.memoizedProps;
    if (!Array.isArray(props.timelineEntries) || !Array.isArray(props.runs)) continue;
    const list = props.listRef?.current;
    if (list?.getScrollableNode?.() !== scroll) continue;
    const data = list.getState?.().data;
    for (let hook = component.memoizedState; hook; hook = hook.next) {
      const state = hook.memoizedState;
      if (state?.identity === (props.displayThreadKey ?? props.routeThreadKey) && Array.isArray(state.source) &&
          Array.isArray(data) && state.stable?.result === data && state.stable.byId instanceof Map && typeof hook.queue?.dispatch === "function") {
        return { props, state, dispatch: hook.queue.dispatch, list };
      }
    }
  }
  return null;
}

const sameRows = (a, b) => a === b || (a.length === b.length && a.every((row, i) => row === b[i]));
function duration(elapsed, en) {
  const seconds = Math.round(elapsed / 1000);
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, rest = seconds % 60;
  return [hours && (en ? `${hours}h` : `${hours} 小时`), minutes && (en ? `${minutes}m` : `${minutes} 分`),
    (rest || seconds === 0) && (en ? `${rest}s` : `${rest} 秒`)].filter(Boolean).join(" ");
}

const clockOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
const clocks = new Map();
function foldLabel({ run, elapsed, exact, end }, en) {
  const failed = run.status === "failed", label = en ? (failed ? "Failed" : "Stopped") : (failed ? "本轮失败" : "本轮已停止");
  if (elapsed !== undefined) {
    const span = duration(elapsed, en);
    if (exact) return en ? `${label} after ${span}` : `${label} · 工作了 ${span}`;
    return en ? `${label} · visible interval ≈ ${span}` : `${label} · 可见区间约 ${span}`;
  }
  if (end === undefined) return `${label} · ${en ? "duration unknown" : "耗时未知"}`;
  const locale = en ? "en-US" : "zh-CN";
  if (!clocks.has(locale)) clocks.set(locale, new Intl.DateTimeFormat(locale, clockOptions));
  return `${label}${en ? " at " : "于 "}${clocks.get(locale).format(end)}`;
}

function bindTurnView(page, signal) {
  const doc = page.document, choices = new Set(), panes = new Map(), mounted = new Map();
  const style = doc.createElement("style");
  style.textContent = styleText;
  let frame, observer, fold = false, en = false, revision = 0;
  let flushSync;
  async function prepareCollapsedUpdates() {
    // This audited T3 0.1.14 chunk exports the host's ReactDOM factory as i.
    // Other builds keep the existing frame-based reconciliation.
    const [url] = findHostAssets(page, /\/assets\/with-selector-CCfo26Df\.js$/);
    if (!url) return;
    try { flushSync = (await import(url)).i().flushSync; } catch {}
  }
  function schedule() {
    if (!frame && !signal.aborted && fold) frame = page.requestAnimationFrame(render);
  }
  function onMutations() {
    // New host data temporarily includes the hidden rows. Waiting another
    // frame lets the virtual list paint and scroll through those rows.
    if (flushSync && choices.size) {
      for (const [scroll, pane] of panes) {
        const list = pane.listRef.current;
        if (pane.projected && scroll.isConnected && list?.getScrollableNode() === scroll && list.getState().data !== pane.rows) {
          flushSync(render);
          return;
        }
      }
    }
    schedule();
  }
  function restore(binding) {
    if (!binding) return;
    const { state, dispatch } = binding;
    dispatch(current => {
      if (current.identity !== state.identity) return current;
      const result = current.source.map(row => current.stable.byId.get(row.id) ?? row);
      return sameRows(current.stable.result, result) ? current : { ...current, stable: { ...current.stable, result } };
    });
  }
  function mount(row, info, binding) {
    const label = foldLabel(info, en);
    const signature = JSON.stringify([info.choiceKey, info.collapsed, label]);
    const old = mounted.get(row);
    if (old?.signature === signature && row.nextElementSibling === old.el) return;
    const hadFocus = old?.el.contains(doc.activeElement);
    old?.el.remove();
    const el = doc.createElement("div"), button = doc.createElement("button");
    el.className = "ir-turn-controls"; el.dataset.irisrailHost = "turn-process";
    button.type = "button"; button.dataset.irTurnAction = "fold"; button.dataset.scrollAnchorIgnore = "";
    button.setAttribute("aria-expanded", String(!info.collapsed)); button.textContent = label;
    const action = en ? (info.collapsed ? "Expand activity" : "Collapse activity") : (info.collapsed ? "展开过程" : "收起过程");
    button.title = `${label} · ${action}`; button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => {
      if (!info.collapsed && !flushSync) void prepareCollapsedUpdates();
      if (info.collapsed) choices.delete(info.choiceKey); else choices.add(info.choiceKey);
      if (!binding.props.isWorking || !binding.list.getState().isFollowingEnd) {
        binding.list.cancelScroll?.();
        binding.list.anchorVisibleContent?.({ key: row.dataset.timelineRowId });
      }
      revision++; render();
    });
    el.append(button); row.after(el);
    mounted.set(row, { signature, el });
    if (hadFocus) button.focus({ preventScroll: true });
  }
  function render() {
    page.cancelAnimationFrame(frame); frame = 0;
    const keep = new Set(), visiblePanes = new Set();
    for (const scroll of fold ? doc.querySelectorAll(".messages-timeline-scroll") : []) {
      const binding = timelineBinding(scroll);
      if (!binding) continue;
      const { state, props, dispatch } = binding;
      visiblePanes.add(scroll);
      let pane = panes.get(scroll);
      if (pane?.dispatch !== dispatch || pane.identity !== state.identity) {
        pane = { dispatch, identity: state.identity, listRef: props.listRef }; panes.set(scroll, pane);
      }
      const inputs = [state.source, state.stable.byId, props.runs, props.timelineEntries, props.runningRunId,
        props.latestRun?.runId, props.latestRun?.status, props.latestRun?.startedAt, props.latestRun?.completedAt, props.isWorking, props.syncing, props.detailBehindShell,
        props.findExpanded, props.citationRequest, revision];
      if (!pane.inputs || inputs.some((v, i) => v !== pane.inputs[i])) {
        const source = state.source.map(row => state.stable.byId.get(row.id) ?? row);
        const projection = turnProcessRows(props, source, choices);
        const actual = sameRows(state.stable.result, projection.rows) ? state.stable.result : projection.rows;
        pane.projected = projection.rows !== source;
        pane.inputs = inputs; pane.rows = actual; pane.controls = projection.controls;
      }
      if (state.stable.result !== pane.rows) {
        const desired = pane.rows;
        dispatch(current => current === state ? { ...current, stable: { ...current.stable, result: desired } } : current);
      }
      for (const row of scroll.querySelectorAll(rowSelector)) {
        const control = pane.controls.get(row.dataset.timelineRowId);
        if (control) { mount(row, control, binding); keep.add(row); }
      }
    }
    for (const [row, entry] of mounted) if (!keep.has(row)) { entry.el.remove(); mounted.delete(row); }
    for (const scroll of panes.keys()) if (!visiblePanes.has(scroll)) {
      if (scroll.isConnected && !fold) restore(timelineBinding(scroll));
      panes.delete(scroll);
    }
  }
  function configure() {
    const root = doc.querySelector("body > #irisrail-root:not([data-paused])");
    const value = root?.dataset.turnView ?? "";
    fold = value.includes("f"); en = root?.dataset.turnLanguage === "en";
    revision++;
    if (fold) {
      if (!observer) {
        observer = new page.MutationObserver(onMutations);
        observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true,
          attributeFilter: ["data-timeline-row-id", "aria-expanded", "data-streaming", "hidden"] });
        root.append(style);
      }
      schedule();
    } else {
      observer?.disconnect(); observer = null;
      render(); style.remove();
    }
  }
  doc.addEventListener(turnViewEvent, configure, { signal });
  signal.addEventListener("abort", () => {
    observer?.disconnect(); fold = false; render(); choices.clear(); style.remove();
  }, { once: true });
  configure();
}

return { turnViewEvent, foldLabel, bindTurnView };
})();
modules["src/adapters/turn-history.mjs"] = (() => {
const { hostComponents } = modules["src/adapters/host-components.mjs"];
const { turnViewEvent } = modules["src/adapters/turn-fold-view.mjs"];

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

return { bindAutoHistory };
})();
modules["packaging/edge/navigation-bridge.js"] = (() => {
const { composerKey, composerRoute, composerSelection, composerState } = modules["src/adapters/selection.mjs"];
const { externalBrowserMenus } = modules["src/adapters/external-browser.mjs"];
const { bindNotifications } = modules["src/adapters/notifications.mjs"];
const { bindHostRowMenu, hostComposerStore, hostConfirmsSideChatDelete, hostStore } = modules["src/adapters/host-menu.mjs"];
const { hostAccessRoute, navigateRightThread, routeRef } = modules["src/adapters/navigation.js"];
const { rightPanelAccess, rightThreadEvents, rightThreadRequests } = modules["src/adapters/right-panel.mjs"];
const { bindTurnView } = modules["src/adapters/turn-fold-view.mjs"];
const { bindAutoHistory } = modules["src/adapters/turn-history.mjs"];

function startBridge() {
  if (self !== top || self.opener) return;
  const key = Symbol.for("irisrail.navigation.dispose");
  globalThis[key]?.();
  let dispose;
  const sync = () => {
    const active = location.protocol !== "t3code:" || !!document.querySelector("body > #irisrail-root:not([data-paused])");
    if (active && !dispose) dispose = bindBridge();
    else if (!active && dispose) { dispose(); dispose = null; }
  };
  document.addEventListener("irisrail:activation:v1", sync);
  globalThis[key] = () => {
    document.removeEventListener("irisrail:activation:v1", sync);
    dispose?.(); delete globalThis[key];
  };
  sync();
}

function bindBridge() {
  const listeners = new AbortController(), { signal } = listeners;
  const on = (target, type, listener, options) => target.addEventListener(type, listener, { ...options, signal });
  bindHostRowMenu(self, signal, externalBrowserMenus);
  bindTurnView(self, signal);
  bindAutoHistory(self, signal);
  let store, uiStore, unsubscribe, scheduled, animation, readingHost;
  const restore = [], rightPanel = rightPanelAccess(self);
  const rightRequests = rightThreadRequests({
    discover: rightPanel.discover, closeThreadSurface: rightPanel.closeThreadSurface, current: () => routeRef(location.href),
    navigate: (ref, direct) => navigateRightThread(ref, direct, self, signal)
  });
  let stopRightPanel;
  const irisrailMounted = () => document.querySelector("body > #irisrail-root");
  on(document, "irisrail:open-access:v1", event => {
    if (event.defaultPrevented || !irisrailMounted() || !self.__TSR_ROUTER__?.navigate) return;
    event.preventDefault();
    const machine = typeof event.detail === "string" ? event.detail : undefined;
    void Promise.resolve().then(() => self.__TSR_ROUTER__.navigate(hostAccessRoute(machine))).catch(() => {
      if (!signal.aborted) document.dispatchEvent(new Event("irisrail:access-failed:v1"));
    });
  });
  on(document, rightThreadEvents.observe, event => {
    if (event.defaultPrevented || !irisrailMounted()) return;
    if (event.detail === "start") stopRightPanel ??= rightPanel.observe();
    else if (event.detail === "stop") {
      rightRequests.cancel();
      stopRightPanel?.();
      stopRightPanel = null;
    } else return;
    event.preventDefault();
  });
  on(document, rightThreadEvents.open, event => {
    if (event.defaultPrevented || !stopRightPanel || !irisrailMounted()) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    const { requestId, environmentId, parentThreadId, childThreadId, fullWidth } = request ?? {};
    if (!Number.isSafeInteger(requestId) || typeof fullWidth !== "boolean" || parentThreadId === childThreadId ||
        ![environmentId, parentThreadId, childThreadId].every(id => typeof id === "string" && id.length)) return;
    event.preventDefault();
    void rightRequests.open(request).then(async status => {
      const hostConfirms = request.panelOnly === true && request.confirmDelete !== false && status === "opened" && await hostConfirmsSideChatDelete(self);
      if (!signal.aborted) document.dispatchEvent(new CustomEvent(rightThreadEvents.result, {
        detail: JSON.stringify({ requestId, status, hostConfirms })
      }));
    });
  });
  const dispose = () => {
    listeners.abort();
    clearTimeout(scheduled);
    cancelAnimationFrame(animation);
    unsubscribe?.();
    rightRequests.cancel();
    stopRightPanel?.();
    for (const undo of restore.splice(0)) undo();
  };
  function publishHost() {
    if (readingHost || !document.documentElement || document.documentElement.dataset.irisrailHostEnv) return;
    readingHost = Promise.resolve().then(() => self.desktopBridge?.getHostEnvironmentId?.()).then(id => {
      if (signal.aborted || typeof id !== "string" || !/^[\w.-]+$/.test(id)) return;
      document.documentElement.dataset.irisrailHostEnv = id;
      document.dispatchEvent(new Event("irisrail:host-environment:v1"));
    }).catch(() => {}).finally(() => { readingHost = null; });
  }
  const state = () => store?.getState() ?? composerState(localStorage);
  function publish() {
    publishHost();
    if (signal.aborted || !document.documentElement) return;
    const route = composerRoute(location.href), data = document.documentElement.dataset, draft = state();
    function describe(ref) {
      const selection = composerSelection(ref, draft);
      return JSON.stringify(ref ? { ...ref, ...Object.fromEntries(["environmentId", "instanceId", "model", "effort", "draftThreadKey"]
        .filter(field => typeof selection?.[field] === "string").map(field => [field, selection[field]])) } : {});
    }
    let child;
    if (route?.threadId && data.irisrailRightThread) {
      try {
        const panel = JSON.parse(data.irisrailRightThread);
        if (panel.environmentId === route.environmentId && panel.parentThreadId === route.threadId && typeof panel.childThreadId === "string") {
          child = describe({ environmentId: route.environmentId, threadId: panel.childThreadId });
        }
      } catch {}
    }
    const value = describe(route);
    if (value === data.irisrailSelection && child === data.irisrailSideSelection) return;
    data.irisrailSelection = value;
    if (child) data.irisrailSideSelection = child; else delete data.irisrailSideSelection;
    document.dispatchEvent(new Event("irisrail:selection:v1"));
  }
  function afterInteraction() {
    if (store) return;
    cancelAnimationFrame(animation);
    animation = requestAnimationFrame(publish);
    clearTimeout(scheduled); scheduled = setTimeout(publish, 350);
  }
  for (const method of ["setItem", "removeItem", "clear"]) {
    const original = Storage.prototype[method];
    function observe(...args) {
      const result = Reflect.apply(original, this, args);
      if (this === localStorage && (method === "clear" || args[0] === composerKey)) publish();
      return result;
    }
    Storage.prototype[method] = observe;
    restore.push(() => { if (Storage.prototype[method] === observe) Storage.prototype[method] = original; });
  }
  async function observeStore() {
    try {
      const candidate = await hostComposerStore(self);
      if (signal.aborted || !candidate?.subscribe || candidate === store) return;
      store = candidate;
      for (const undo of restore.splice(0)) undo();
      const cancel = store.subscribe(() => { if (!signal.aborted) publish(); });
      if (typeof cancel === "function") unsubscribe = cancel;
      publish();
    } catch {}
  }
  on(document, "irisrail:read-selection:v1", publish);
  on(document, rightThreadEvents.change, publish);
  for (const type of ["click", "keyup"]) on(document, type, afterInteraction, { capture: true });
  on(self, "storage", event => { if (event.key === composerKey || event.key === null) publish(); });
  for (const type of ["popstate", "hashchange", "pageshow"]) on(self, type, publish);
  if (self.navigation) on(self.navigation, "currententrychange", publish);
  publish();
  void observeStore();
  if (document.readyState !== "complete") on(self, "load", () => { publish(); void observeStore(); }, { once: true });
  bindNotifications(self, signal, () => self.desktopBridge?.revealWindow?.());
  on(document, "irisrail:open-draft:v1", event => {
    if (event.defaultPrevented || !document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    const route = composerRoute(location.href);
    if (!request?.projectId || route?.threadId !== request.threadId || route?.environmentId !== request.environmentId) return;
    const draft = Object.entries(state()?.draftThreadsByThreadKey ?? {}).find(([, item]) =>
      !item.promotedTo && item.projectId === request.projectId && item.environmentId === route.environmentId);
    if (!draft) return;
    event.preventDefault();
    const failed = () => !signal.aborted && document.dispatchEvent(new CustomEvent("irisrail:draft-failed:v1", { detail: event.detail }));
    try { Promise.resolve(self.__TSR_ROUTER__.navigate({ to: "/draft/$draftId", params: { draftId: draft[0] } })).catch(failed); }
    catch { failed(); }
  }, { capture: true });
  async function syncUnread(key, completedAt) {
    const stamp = typeof completedAt === "number" ? new Date(completedAt).toISOString() : String(completedAt ?? "");
    const completed = Date.parse(stamp);
    if (!key || !Number.isFinite(completed)) return;
    if (!uiStore) {
      uiStore = await hostStore(self, /\/assets\/(?:(?:issuePresentation|uiStateStore)-[\w-]+|collapsible-DDFZ63O2)\.js$/, state => typeof state?.markThreadUnread === "function");
    }
    if (signal.aborted) return;
    uiStore?.getState?.().markThreadUnread?.(key, stamp);
    try {
      const raw = localStorage.getItem("t3code:ui-state:v1");
      if (!raw) return;
      const parsed = JSON.parse(raw), map = parsed?.threadLastVisitedAtById;
      if (map && Object.hasOwn(map, key)) {
        map[key] = new Date(completed - 1).toISOString();
        localStorage.setItem("t3code:ui-state:v1", JSON.stringify(parsed));
      }
    } catch {}
  }
  on(document, "irisrail:mark-unread:v1", () => {
    const raw = document.documentElement?.dataset.irisrailMarkUnread;
    delete document.documentElement?.dataset.irisrailMarkUnread;
    if (!raw || !document.querySelector("body > #irisrail-root")) return;
    try { const { key, completedAt } = JSON.parse(raw); void syncUnread(key, completedAt); } catch {}
  });
  on(document, "irisrail:navigate:v1", event => {
    if (event.defaultPrevented || !document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let ref;
    try { ref = JSON.parse(event.detail); } catch { return; }
    if (!ref || ![ref.environmentId, ref.threadId].every(value => typeof value === "string" && value.length > 0)) return;
    event.preventDefault();
    void Promise.resolve().then(() => self.__TSR_ROUTER__.navigate({
      to: "/$environmentId/$threadId", params: { environmentId: ref.environmentId, threadId: ref.threadId }
    })).catch(() => {
      if (!signal.aborted) document.dispatchEvent(new CustomEvent("irisrail:navigate-failed:v1", { detail: event.detail }));
    });
  }, { capture: true });
  document.dispatchEvent(new Event(rightThreadEvents.ready));
  return dispose;
}

return { startBridge };
})();
modules["packaging/edge/navigation-bridge.js"].startBridge();
})();
