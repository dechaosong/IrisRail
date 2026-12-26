import { hostComponents } from "./host-components.mjs";

export const rowMenuEvents = {
  prepare: "irisrail:prepare-row-menu:v1", result: "irisrail:row-menu-result:v1"
};
export const shortcutIds = { rename: ["rename"], pin: ["pin", "unpin"], "copy-thread": ["copy-thread"], copy: ["copy"],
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

export function findHostAssets(page, pattern, candidates = [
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

export async function hostStore(page, pattern, accepts) {
  for (const asset of findHostAssets(page, pattern)) {
    try {
      const module = await import(asset);
      const store = Object.values(module).find(candidate => typeof candidate?.getState === "function" && accepts(candidate.getState()));
      if (store) return store;
    } catch {}
  }
}

export function hostComposerStore(page) {
  return hostStore(page, /\/assets\/(?:button|utils|diffRendering|ownerWindow)-[\w-]+\.js$/,
    state => state?.draftsByThreadKey && state.draftThreadsByThreadKey);
}

export async function readHostApi(page, candidates) {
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

export async function hostConfirmsSideChatDelete(page) {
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

export function showWrongFolderNotice(page, row, message) {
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

export function hostUnpinFolder(page, row, projectId) {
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

export function confirmRowUnpin(page, row, title, language, signal) {
  const message = language === "en" ?
    `Unpin thread "${title ?? "this thread"}"?\nThis will move the thread out of your pinned section.` :
    `取消置顶会话“${title ?? "此会话"}”？\n这会将会话移出置顶区域。`;
  return requestHostConfirm(page, row, message, signal, false);
}

export function confirmHostDialog(page, message, signal) {
  const target = page.document?.documentElement ?? page.document;
  return requestHostConfirm(page, target, message, signal, true);
}

export function bindHostRowMenu(page, signal, externalBrowserMenus) {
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
