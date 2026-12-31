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
const { tabSelector, fileLinkSelector, fileTargetSelector, localRequest, localResult, webUrl } = modules["src/adapters/local-html-client.mjs"];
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
  const link = node.closest?.(fileLinkSelector);
  if (link) {
    const props = componentProps(link);
    const file = props.find(p => typeof p.resolveDragPath === "function" && p.threadRef);
    if (!file || !htmlPath(file.iconPath)) return null;
    return { kind: "chip", ref: file.threadRef, resolvePath: file.resolveDragPath, cwd: props.find(p => typeof p.cwd === "string")?.cwd };
  }
  return null;
}

// Stable desktop builds assign different public chunk names and export aliases.
// The released-host regression exercises each binding against the actual client.
const assetBindings = {
  "ownerWindow-yERPV0Qm.js": {
    runtime: "ownerWindow-yERPV0Qm.js", execute: "sN", registry: "pj", environment: "Er", connection: "Ti", absoluteGrant: true,
    media: "PierreEntryIcon-DWjsIoyw.js", fileReference: "Wy"
  },
  "ownerWindow-C16ireSR.js": {
    runtime: "ownerWindow-C16ireSR.js", execute: "qO", registry: "sD", environment: "Xr", connection: "Ji", absoluteGrant: true,
    media: "PierreEntryIcon-CBgEP0BP.js", fileReference: "Xv"
  },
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
  },
  "diffRendering-C4CKImKg.js": {
    runtime: "diffRendering-C4CKImKg.js", execute: "vE", registry: "bw", environment: "Yr", connection: "Ii", absoluteGrant: true,
    media: "collapsible-W_gtMjcM.js", fileReference: "$_"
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
      notificationsOnlyWhenNeeded: settings.notificationsOnlyWhenNeeded === true,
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
modules["src/adapters/host-menu.mjs"] = (() => {
const { hostComponents } = modules["src/adapters/host-components.mjs"];

const rowMenuEvents = {
  prepare: "irisrail:prepare-row-menu:v1", result: "irisrail:row-menu-result:v1"
};
const shortcutIds = { rename: ["rename"], pin: ["pin", "unpin"], "copy-thread": ["copy-thread"], copy: ["copy"],
  snooze: ["snooze", "unsnooze"], settle: ["settle", "unsettle"], "regenerate-title": ["regenerate-title"], delete: ["delete"] };
// Stable releases rename the shared host API chunk and its minified getter alias.
// Keep each alias tied to its audited release asset instead of invoking arbitrary exports.
const hostApiAsset = /\/assets\/(?:(?:toast|presentation)-[\w-]+|diffRendering-(?:DymrpUg7|C4CKImKg)|ownerWindow-(?:C16ireSR|yERPV0Qm))\.js$/;
const localApiExport = { toast: "S", presentation: "L", "diffRendering-DymrpUg7.js": "BC", "diffRendering-C4CKImKg.js": "Cw", "ownerWindow-C16ireSR.js": "wD", "ownerWindow-yERPV0Qm.js": "Pj" };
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

function hostHandlesAlert(mode, quietCompletion = false) {
  return mode === "notifications" || mode === "notifications-and-sound" || (mode === "sound" && quietCompletion);
}

function deliverNotification(page, value, onError) {
  const event = new page.CustomEvent(deliveryEvent, { detail: JSON.stringify(value), cancelable: true });
  if (!page.document.dispatchEvent(event)) return;
  // The isolated desktop runtime cannot read T3 preferences without its bridge.
  if (page.location.protocol === "t3code:" && value.hostAlert) return;
  showNotification(page, value, onError);
}

function bindNotifications(page, signal, reveal, readSettings) {
  const doc = page.document;
  doc.addEventListener(permissionEvent, event => {
    event.preventDefault();
    const reply = detail => {
      if (!signal.aborted) doc.dispatchEvent(new page.CustomEvent(permissionResult, { detail }));
    };
    void notificationPermission(page).then(reply, () => reply("unavailable"));
  }, { signal });
  doc.addEventListener(deliveryEvent, async event => {
    event.preventDefault();
    const unavailable = () => doc.dispatchEvent(new page.Event("irisrail:notification-error:v1"));
    try {
      const value = JSON.parse(event.detail);
      if (typeof value?.title !== "string" || typeof value.body !== "string") return;
      // Electron stores settings outside localStorage. Read them only for new
      // background events that T3 can deliver. Keep the settings in this world.
      if (value.hostAlert && readSettings) {
        let settings;
        try { settings = await readSettings(); }
        catch { return; }
        const quiet = value.hostAlert === "completion" && settings?.notificationsOnlyWhenNeeded === true;
        if (signal.aborted || (!doc.hidden && doc.hasFocus()) || hostHandlesAlert(settings?.notificationMode, quiet)) return;
      }
      showNotification(page, value, unavailable, reveal);
    } catch { unavailable(); }
  }, { signal });
}

return { notificationPermission, requestNotificationPermission, showNotification, hostHandlesAlert, deliverNotification, bindNotifications };
})();
modules["src/adapters/linked-threads.mjs"] = (() => {
const linkedEvents = {
  watch: "irisrail:watch-families:v1", rows: "irisrail:family-rows:v1",
  fork: "irisrail:fork-linked:v1", result: "irisrail:fork-linked-result:v1"
};

function request(page, root, type, detail) {
  return !root.dispatchEvent(new page.CustomEvent(type, { bubbles: true, cancelable: true, detail: JSON.stringify(detail) }));
}

// Only request families in the viewport or open in the main pane. A sidebar
// may contain hundreds of mounted rows, even when the project is collapsed.
function linkedFamilies(page, root, signal, publish) {
  let current, selection = "[]", revision = 0;
  const observed = new Map(), visible = new Set();
  function sync() {
    const keys = new Set(current ? [current] : []);
    for (const row of visible) if (observed.has(row)) keys.add(observed.get(row));
    const next = JSON.stringify([...keys].sort());
    if (next === selection) return;
    if (request(page, root, linkedEvents.watch, { revision: ++revision, keys: [...keys] })) selection = next;
  }
  const observer = new page.IntersectionObserver(entries => {
    if (signal.aborted) return;
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && observed.has(target)) visible.add(target);
      else visible.delete(target);
    }
    sync();
  });
  root.addEventListener(linkedEvents.rows, event => {
    let reply;
    try { reply = JSON.parse(event.detail); } catch { return; }
    if (reply?.revision === revision && Array.isArray(reply.families)) publish(reply.families);
  }, { signal });
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (selection !== "[]") request(page, root, linkedEvents.watch, { revision: ++revision, keys: [] });
  }, { once: true });
  return (rows, active, eligible) => {
    current = active && eligible(active) ? active : null;
    const wanted = new Set(rows.filter(row => eligible(row.dataset.threadItem)));
    for (const row of observed.keys()) if (!wanted.has(row)) {
      observer.unobserve(row); observed.delete(row); visible.delete(row);
    }
    for (const row of wanted) {
      if (!observed.has(row)) observer.observe(row);
      observed.set(row, row.dataset.threadItem);
    }
    sync();
  };
}

function forkLinked(page, root, key, targetThreadId, signal) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      page.clearTimeout(timer);
      root.removeEventListener(linkedEvents.result, receive);
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(!signal.aborted);
    }
    function receive(event) {
      let reply;
      try { reply = JSON.parse(event.detail); } catch { return; }
      if (reply?.targetThreadId !== targetThreadId) return;
      if (reply.ok === true) finish();
      else finish(Object.assign(new Error(reply.error), { code: reply.code }));
    }
    const cancel = () => finish();
    const timer = page.setTimeout(() => finish(new Error("未确认聊天分支是否创建，请先查看侧栏")), 15000);
    signal.addEventListener("abort", cancel, { once: true });
    root.addEventListener(linkedEvents.result, receive);
    if (signal.aborted) return cancel();
    if (!request(page, root, linkedEvents.fork, { key, targetThreadId })) finish(new Error("此版本的 T3 暂不支持远程聊天分支"));
  });
}

return { linkedEvents, linkedFamilies, forkLinked };
})();
modules["src/adapters/fork.mjs"] = (() => {
const noForkCheckpoint = "No stable source run was found for fork source latest_stable.";

// T3 records a rejected command too. A transport error alone says nothing about acceptance.
function forkRejection(cause) {
  const reasons = cause?.reasons ?? cause;
  if (!Array.isArray(reasons)) return;
  const reason = reasons.find(item => item._tag === "Fail" && item.error?._tag === "OrchestrationV2DispatchCommandError" &&
    item.error.commandType === "thread.fork");
  if (reason) return reason.error.message === noForkCheckpoint ? "fork_no_checkpoint" : "fork_rejected";
}

function forkCommand(threadId, options, commandId) {
  const { targetThreadId, title, sideChat } = options ?? {};
  if (sideChat !== undefined || typeof targetThreadId !== "string" || !targetThreadId.trim() ||
      (title !== undefined && typeof title !== "string")) throw new Error("无效的聊天分支参数");
  const name = title?.trim();
  // T3 replays the receipt by command ID. The same target must also work across the linked-machine bridge.
  return { type: "thread.fork", commandId: commandId ?? `irisrail:fork:${targetThreadId}`, createdBy: "user", creationSource: "web", sourceThreadId: threadId,
    targetThreadId, sourcePoint: { type: "latest_stable" }, ...(name && { title: name }) };
}

return { noForkCheckpoint, forkRejection, forkCommand };
})();
modules["src/adapters/shell-rows.mjs"] = (() => {
const { modelSlug, reasoningEffort } = modules["src/adapters/selection.mjs"];

const threadFields = ["id", "projectId", "title", "runtimeMode", "worktreePath", "readOnly", "providerInstanceId", "status", "activeRunId", "activityRunStatus", "activityRunStartedAt",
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

return { modelData, rowData };
})();
modules["src/adapters/host-threads.mjs"] = (() => {
const { findHostAssets } = modules["src/adapters/host-menu.mjs"];
const { linkedEvents } = modules["src/adapters/linked-threads.mjs"];
const { forkCommand, forkRejection, noForkCheckpoint } = modules["src/adapters/fork.mjs"];
const { rowData } = modules["src/adapters/shell-rows.mjs"];
const { realRows, slots, splitKey } = modules["src/adapters/selectors.js"];
const { composerRoute } = modules["src/adapters/selection.mjs"];

// T3 0.1.18. These aliases are private to this pair of release assets. Never
// guess a command export or open a second connection to the linked machine.
async function linkedHost(page) {
  const [core] = findHostAssets(page, /\/assets\/ownerWindow-yERPV0Qm\.js$/);
  const [threads] = findHostAssets(page, /\/assets\/PierreEntryIcon-DWjsIoyw\.js$/);
  if (!core || !threads) return;
  const [{ pj: registry, Lt: shell, mN: run, QM: failure }, { Vx: families, Wx: commands }] =
    await Promise.all([import(core), import(threads)]);
  const dispatch = commands?.v2?.dispatchCommand;
  if (dispatch?.label !== "environment-data:orchestration-v2:dispatch-command") return;
  return { registry, shell, families, run, dispatch, failure };
}

async function forkHostThread(api, ref, targetThreadId, signal) {
  const { environmentId, threadId } = ref;
  const { registry, families, shell, run, dispatch, failure } = api;
  if (registry.get(shell.stateValueAtom(environmentId))?.status !== "live") throw new Error("请先连接此会话所在的 T3 环境");
  const source = registry.get(families.snapshotAtom(environmentId))?.threads.find(row => row.id === threadId);
  if (!source || source.archivedAt || source.deletedAt) throw new Error("此会话已不在活动列表中");
  if (source.readOnly) throw new Error("创建聊天分支需要此环境的会话操作权限（orchestration:operate）");
  const input = forkCommand(threadId, { targetThreadId });
  const result = await run(registry, dispatch, { environmentId, input }, { reportFailure: false, signal });
  if (result._tag === "Success") return;
  const error = new Error(failure(result));
  if (error.message === "The authenticated token is missing required scope: orchestration:operate.") {
    throw new Error("创建聊天分支需要此环境的会话操作权限（orchestration:operate）");
  }
  error.code = error.message === noForkCheckpoint ? "fork_no_checkpoint" : forkRejection(result.cause);
  throw error;
}

// The host owns generation changes, removals and the merge of family reads
// with live updates. A successful family read only proves its own root complete.
function watchHostFamilies({ registry, shell, families }, publish) {
  const mounted = new Map(), environments = new Map();
  let pending = false, previous;
  function changed() {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      const complete = [];
      for (const [environmentId, { state, snapshot }] of environments) {
        if (registry.get(state)?.status !== "live") continue;
        const roots = new Set();
        for (const item of mounted.values()) {
          if (item.environmentId !== environmentId) continue;
          const result = registry.get(item.atom);
          if (result?._tag !== "Success" || result.waiting) continue;
          const source = result.value.threads.find(row => row.id === item.threadId);
          if (source) roots.add(source.lineage?.rootThreadId ?? source.id);
        }
        if (!roots.size) continue;
        const rows = registry.get(snapshot).threads.filter(row => roots.has(row.lineage?.rootThreadId ?? row.id));
        if (rows.length) complete.push({ environmentId, rows });
      }
      // Unrelated shell changes preserve row identities. Avoid serializing
      // every completed child again for activity elsewhere on that machine.
      if (previous?.size === complete.length && complete.every(({ environmentId, rows }) => {
        const before = previous.get(environmentId);
        return before?.length === rows.length && rows.every((row, i) => row === before[i]);
      })) return;
      previous = new Map(complete.map(({ environmentId, rows }) => [environmentId, rows]));
      publish(complete.map(({ environmentId, rows }) => ({ environmentId, rows: rows.map(rowData) })));
    });
  }
  return keys => {
    previous = null;
    const wanted = new Set(keys), ids = new Set();
    for (const [key, item] of mounted) if (!wanted.has(key)) {
      item.unsubscribe(); item.release(); mounted.delete(key);
    }
    for (const key of wanted) {
      const { environmentId, threadId } = splitKey(key);
      ids.add(environmentId);
      if (mounted.has(key)) continue;
      if (!environments.has(environmentId)) {
        const state = shell.stateValueAtom(environmentId), snapshot = families.snapshotAtom(environmentId);
        environments.set(environmentId, { state, snapshot,
          stopState: registry.subscribe(state, changed), stopSnapshot: registry.subscribe(snapshot, changed) });
      }
      const release = families.mount(registry, environmentId, threadId);
      const atom = families.familyAtom(environmentId, threadId);
      mounted.set(key, { environmentId, threadId, atom, release, unsubscribe: registry.subscribe(atom, changed) });
    }
    for (const [id, item] of environments) if (!ids.has(id)) {
      item.stopState(); item.stopSnapshot(); environments.delete(id);
    }
    changed();
  };
}

function bindLinkedThreads(page, signal) {
  const { document } = page;
  let host, watch, sendRows, latest;
  const api = () => host ??= linkedHost(page).catch(() => null);
  const mounted = () => document.querySelector('body > #irisrail-root[data-channel="daemon"]:not([data-paused])');
  function listen(type, handle) {
    document.addEventListener(type, event => {
      const root = mounted(), local = document.documentElement.dataset.irisrailHostEnv;
      if (!local || !root || event.target !== root || event.defaultPrevented) return;
      let data;
      try { data = JSON.parse(event.detail); } catch { return; }
      const keys = new Set(realRows(document.querySelector(slots.sidebar)).map(row => row.dataset.threadItem));
      const route = composerRoute(page.location.href);
      if (route?.threadId) keys.add(route.environmentId + ":" + route.threadId);
      const linked = key => {
        const ref = splitKey(key);
        return ref && ref.environmentId !== local && keys.has(key);
      };
      const send = (name, detail) => {
        if (!signal.aborted && root === mounted()) root.dispatchEvent(new page.CustomEvent(name, { detail: JSON.stringify(detail) }));
      };
      handle(event, data, linked, send, root);
    }, { signal });
  }
  listen(linkedEvents.watch, async (event, data, linked, send) => {
    if (!Number.isSafeInteger(data?.revision) || !Array.isArray(data.keys)) return;
    event.preventDefault();
    const keys = data.keys.filter(linked);
    latest = data;
    const client = await api();
    if (signal.aborted || latest !== data) return;
    sendRows = families => send(linkedEvents.rows, { revision: data.revision, families });
    if (!client) return sendRows([]);
    watch ??= watchHostFamilies(client, families => sendRows(families));
    watch(keys);
  });
  listen(linkedEvents.fork, async (event, data, linked, send, root) => {
    if (!linked(data?.key) || typeof data.targetThreadId !== "string" ||
        !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(data.targetThreadId)) return;
    event.preventDefault();
    const { targetThreadId } = data;
    try {
      const client = await api();
      if (signal.aborted || root !== mounted()) return;
      if (!client) throw new Error("此版本的 T3 暂不支持远程聊天分支");
      await forkHostThread(client, splitKey(data.key), targetThreadId, signal);
      send(linkedEvents.result, { targetThreadId, ok: true });
    } catch (error) {
      send(linkedEvents.result, { targetThreadId, error: error.message, code: error.code });
    }
  });
  signal.addEventListener("abort", () => watch?.([]), { once: true });
}

return { forkHostThread, watchHostFamilies, bindLinkedThreads };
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
modules["packaging/edge/navigation-bridge.js"] = (() => {
const { composerKey, composerRoute, composerSelection, composerState } = modules["src/adapters/selection.mjs"];
const { externalBrowserMenus } = modules["src/adapters/external-browser.mjs"];
const { bindNotifications } = modules["src/adapters/notifications.mjs"];
const { bindHostRowMenu, hostComposerStore, hostConfirmsSideChatDelete, hostStore } = modules["src/adapters/host-menu.mjs"];
const { hostAccessRoute, navigateRightThread, routeRef } = modules["src/adapters/navigation.js"];
const { rightPanelAccess, rightThreadEvents, rightThreadRequests } = modules["src/adapters/right-panel.mjs"];
const { bindLinkedThreads } = modules["src/adapters/host-threads.mjs"];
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
  bindAutoHistory(self, signal);
  bindLinkedThreads(self, signal);
  let store, uiStore, unsubscribe, unsubscribeUi, scheduled, animation, readingHost;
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
    unsubscribeUi?.();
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
      return JSON.stringify(ref ? { ...ref, ...Object.fromEntries(["environmentId", "projectId", "instanceId", "model", "effort", "draftThreadKey"]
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
  bindNotifications(self, signal, () => self.desktopBridge?.revealWindow?.(),
    location.protocol === "t3code:" ? () => self.desktopBridge.getClientSettings() : undefined);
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
  async function observeUiStore() {
    if (uiStore || signal.aborted) return;
    const candidate = await hostStore(self, /\/assets\/(?:issuePresentation|uiStateStore|collapsible|PierreEntryIcon)-[\w-]+\.js$/,
      state => typeof state?.markThreadUnread === "function");
    if (!candidate || signal.aborted || uiStore) return;
    uiStore = candidate;
    const changed = () => document.dispatchEvent(new Event("irisrail:sidebar-filter:v1"));
    let excluded = uiStore.getState().sidebarExcludedEnvironmentIds;
    unsubscribeUi = uiStore.subscribe?.(state => {
      if (excluded === state.sidebarExcludedEnvironmentIds) return;
      excluded = state.sidebarExcludedEnvironmentIds;
      changed();
    });
    changed();
  }
  // T3 persists filters after a delay. Check its live state synchronously, including at dispatch.
  on(document, "irisrail:sidebar-visible:v1", event => {
    if (!uiStore || !event.detail || typeof event.detail !== "string") return;
    const excluded = uiStore.getState().sidebarExcludedEnvironmentIds;
    if (!excluded?.includes(event.detail)) event.preventDefault();
  });
  void observeUiStore();
  if (document.readyState !== "complete") on(self, "load", observeUiStore, { once: true });
  async function syncUnread(key, completedAt) {
    const stamp = typeof completedAt === "number" ? new Date(completedAt).toISOString() : String(completedAt ?? "");
    const completed = Date.parse(stamp);
    if (!key || !Number.isFinite(completed)) return;
    if (!uiStore) await observeUiStore();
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
