import { slots, splitKey, realRows } from "./selectors.js";
import { composerRoute } from "./selection.mjs";
import { rightPanelAccess, rightThreadEvents, rightThreadRequests } from "./right-panel.mjs";
import { hostConfirmsSideChatDelete, hostUnpinFolder } from "./host-menu.mjs";

export function routeRef(href) {
  const route = composerRoute(href);
  return route?.threadId ? route : null;
}

export function sameRef(left, right) {
  return !!left && !!right && left.environmentId === right.environmentId && left.threadId === right.threadId;
}

export function hostAccessRoute(environmentId) {
  return { to: "/settings/access", hash: "authorized-clients", hashScrollIntoView: false,
    state: { settingsTargetHighlight: true }, ...(environmentId && { search: { machine: environmentId } }) };
}

export function openHostAccess(page, environmentId) {
  const route = hostAccessRoute(environmentId);
  if (page.__TSR_ROUTER__?.navigate) return page.__TSR_ROUTER__.navigate(route);
  const request = new page.CustomEvent("irisrail:open-access:v1", { cancelable: true, detail: environmentId });
  if (!page.document.dispatchEvent(request)) return;
  const query = environmentId ? `?${new URLSearchParams({ machine: environmentId })}` : "";
  const path = route.to + query + "#" + route.hash;
  page.location.assign(page.location.hash.startsWith("#/") ? "#" + path : path);
}

export async function navigateThread(key, page = window) {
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

export function navigateChecked(key, page, lifetime) {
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

export function navigateRightThread(ref, direct, page, signal) {
  const key = `${ref.environmentId}:${ref.threadId}`;
  if (!direct) return navigateThread(key, page);
  if (page.__TSR_ROUTER__?.navigate) return page.__TSR_ROUTER__.navigate({ to: "/$environmentId/$threadId", params: ref });
  return navigateChecked(key, page, signal);
}

let rightRequestId = 0;

export function subagentNavigation(page, notify) {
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

export function projectDraftButton(ref, projectId, page, project) {
  const sidebar = page.document.querySelector(slots.sidebar), name = workspaceFolderName(ref, projectId, project);
  return name && Array.from(sidebar?.querySelectorAll("button[data-sidebar-action-for]") ?? [])
    .find(item => item.dataset.sidebarActionFor === name);
}

export function resolveUnpinFolder(page, row, ref, projectId, project, threads) {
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

export function openProjectDraft(ref, projectId, page = window, project, threads = []) {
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
