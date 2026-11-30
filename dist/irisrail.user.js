// ==UserScript==
// @name         IrisRail
// @namespace    io.github.dechaosong.irisrail
// @version      0.8.0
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
  return { environmentId: route.environmentId ?? meta?.environmentId, projectId: meta?.projectId, isDraft,
    instanceId: explicit && active ? choice?.instanceId ?? active : detail?.providerInstanceId ?? thread?.providerInstanceId,
    model: modelSlug(explicit && active ? choice?.model : detail?.model ?? thread?.model), ...(effort && { effort }) };
}

return { composerKey, composerRoute, composerState, reasoningEffort, modelSlug, modelDisplay, composerSelection };
})();
modules["src/adapters/right-panel.mjs"] = (() => {
const { composerRoute } = modules["src/adapters/selection.mjs"];

const assetPattern = /\/assets\/rightPanelStore-[\w-]+\.js$/;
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
      ...[...document.querySelectorAll(moduleSelector)].map(node => node.src ?? node.href)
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
  return { discover, observe };
}

function rightThreadRequests({ discover, navigate, current }) {
  let latest = 0, tail = Promise.resolve();
  return {
    cancel() { latest++; },
    open({ environmentId, parentThreadId, childThreadId, fullWidth }) {
      const request = ++latest;
      const stale = () => request !== latest;
      // Let an in-flight native navigation settle before another request can change its destination.
      tail = tail.then(async () => {
        if (stale()) return "superseded";
        try {
          const store = fullWidth ? null : await discover();
          if (stale()) return "superseded";
          if (!store) {
            await navigate({ environmentId, threadId: childThreadId }, false);
            return stale() ? "superseded" : fullWidth ? "main" : "fallback";
          }
          const parent = { environmentId, threadId: parentThreadId };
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
modules["src/adapters/navigation.js"] = (() => {
const { slots, splitKey, realRows } = modules["src/adapters/selectors.js"];
const { composerRoute } = modules["src/adapters/selection.mjs"];
const { rightPanelAccess, rightThreadEvents, rightThreadRequests } = modules["src/adapters/right-panel.mjs"];

function routeRef(href) {
  const route = composerRoute(href);
  return route?.threadId ? route : null;
}

function sameRef(left, right) {
  return !!left && !!right && left.environmentId === right.environmentId && left.threadId === right.threadId;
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

function navigateRightThread(ref, parent, page, signal) {
  const key = `${ref.environmentId}:${ref.threadId}`;
  if (!parent) return navigateThread(key, page);
  if (page.__TSR_ROUTER__?.navigate) return page.__TSR_ROUTER__.navigate({ to: "/$environmentId/$threadId", params: ref });
  return navigateChecked(key, page, signal);
}

let rightRequestId = 0;

function subagentNavigation(page, notify) {
  const document = page.document, access = rightPanelAccess(page);
  let listeners, stopDirect, bridged, latest;
  const requests = rightThreadRequests({
    discover: access.discover, current: () => routeRef(page.location.href),
    navigate: (ref, parent) => navigateRightThread(ref, parent, page, listeners?.signal)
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
  function complete(requestId, status) {
    if (!listeners || requestId !== latest) return;
    if (status === "failed") notify("T3 未能打开子任务");
  }
  return {
    enable(enabled, render) {
      if (!!enabled === !!listeners) return;
      if (!enabled) {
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
        try { const { requestId, status } = JSON.parse(event.detail); complete(requestId, status); } catch {}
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
    open(environmentId, parentThreadId, childThreadId, fullWidth) {
      if (!listeners) return;
      latest = ++rightRequestId;
      const request = { requestId: latest, environmentId, parentThreadId, childThreadId, fullWidth };
      if (bridged && !document.dispatchEvent(new page.CustomEvent(rightThreadEvents.open, {
        detail: JSON.stringify(request), cancelable: true
      }))) return;
      void requests.open(request).then(status => complete(request.requestId, status));
    }
  };
}

function projectDraftButton(ref, projectId, page, project) {
  const sidebar = page.document.querySelector(slots.sidebar);
  let path = project?.id === projectId ? project?.workspaceRoot?.trim() : null;
  if (path && !/^(?:\/|\\|[A-Za-z]:[\\/])$/.test(path)) path = path.replace(/[\\/]+$/, "");
  if (path && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)) path = path.replaceAll("/", "\\").toLowerCase();
  return path && Array.from(sidebar?.querySelectorAll("button[data-sidebar-action-for]") ?? [])
    .find(item => item.dataset.sidebarActionFor === `folder:${ref.environmentId}:${path}`);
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

return { routeRef, sameRef, navigateThread, navigateChecked, navigateRightThread, subagentNavigation, projectDraftButton, openProjectDraft };
})();
modules["src/adapters/usage.mjs"] = (() => {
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

function localTime(at, now, date) {
  const value = new Date(at), today = new Date(now);
  const clock = `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
  return date || value.toDateString() !== today.toDateString() ? `${value.getMonth() + 1}月${value.getDate()}日 ${clock}` : clock;
}

function quotaPace(window, now, quotaMode = "remaining", stale = false) {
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
  if (!stale && (percent >= 100 || remaining <= 0)) {
    return { ...result, text: `${reset} · 本周期额度已用尽`, tone: "critical" };
  }
  if (stale || !Number.isFinite(durationMs) || remainingMs <= 0 || elapsedRatio < 0.05 || !Number.isFinite(percent)) return result;
  const projectedUsed = percent * (durationMs / elapsedMs);
  if (projectedUsed > 100) {
    const exhaustAt = resetAt - durationMs + elapsedMs * (100 / percent);
    const tone = exhaustAt - now < durationMs * 0.1 || remaining <= 5 ? "critical" : "low";
    return { ...result, text: `${reset} · 按此速度，预计 ${localTime(exhaustAt, now)} 用完`, tone };
  }
  const prediction = percent === 0 ? "节奏充裕" : `按此速度，重置前预计余 ${Math.max(0, Math.round(100 - projectedUsed))}%`;
  return { ...result, text: `${reset} · ${prediction}` };
}

return { tokenBreakdown, windowKind, quotaPace };
})();
modules["src/adapters/metrics.mjs"] = (() => {
const { tokenBreakdown, windowKind } = modules["src/adapters/usage.mjs"];

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function timeMs(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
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

function projectionMetrics(projection) {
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
    streamTokens: count(latestTurn.tokenUsage?.outputTokens), sampleAt: latestTurn.tokenUsage?.updatedAt, reportAt: latestTurn.turnTokenUsage?.updatedAt
  };
  const reports = turns.filter(item => !item.promptDropped && item.turnTokenUsage?.usageScope === "main_agent" &&
    item.turnTokenUsage?.usageStatus === "complete").map(item => item.turnTokenUsage);
  const breakdown = tokenBreakdown(reports) ?? (!compacted && usage ? tokenBreakdown([usage]) : null);
  const tpsHistory = (projection.providerTurns ?? []).flatMap(item => {
    const report = item.turnTokenUsage, outputTokens = count(report?.outputTokens);
    const seconds = (timeMs(item.completedAt) - timeMs(item.startedAt)) / 1000;
    return !item.promptDropped && report?.usageScope === "main_agent" && report.usageStatus === "complete" &&
      outputTokens > 0 && seconds > 0 ?
      [{ ordinal: item.ordinal, value: outputTokens / seconds, outputTokens, completedAt: item.completedAt }] : [];
  }).sort((a, b) => timeMs(a.completedAt) - timeMs(b.completedAt) || (a.ordinal ?? 0) - (b.ordinal ?? 0)).slice(-12);
  const peakTps = tpsHistory.length ? Math.max(...tpsHistory.map(item => item.value)) : null;
  const avgTps = tpsHistory.length ? tpsHistory.reduce((sum, item) => sum + item.value, 0) / tpsHistory.length : null;
  return { context, turn, breakdown, tpsHistory, peakTps, avgTps };
}

function createTpsMeter() {
  let baseline = null, previous = null, estimate = null;
  function reset() { baseline = previous = estimate = null; }
  return {
    reset,
    sample(key, turn, now = Date.now()) {
      if (!turn?.id) { reset(); return null; }
      const identity = JSON.stringify([key, turn.id]);
      if (previous?.identity !== identity) reset();
      const seconds = (timeMs(turn.completedAt) - timeMs(turn.startedAt)) / 1000;
      if (turn.scope === "main_agent" && turn.usageStatus === "complete" && count(turn.outputTokens) !== null && Number.isFinite(seconds) && seconds > 0) {
        reset();
        return { value: turn.outputTokens / seconds, estimated: false };
      }
      if (turn.status !== "running" || (turn.scope && turn.scope !== "main_agent")) { reset(); return null; }
      const stream = count(turn.streamTokens), tokens = stream ?? count(turn.outputTokens);
      const timestamp = timeMs(stream !== null ? turn.sampleAt : turn.reportAt);
      const at = Number.isFinite(timestamp) ? timestamp : now;
      if (tokens === null || !Number.isFinite(at)) { reset(); return null; }
      const next = { identity, tokens, at };
      if (!previous || tokens < previous.tokens || at < previous.at) {
        baseline = previous = next;
        estimate = null;
      } else if (tokens > previous.tokens) {
        previous = next;
        if (at - baseline.at >= 250) {
          estimate = { value: (tokens - baseline.tokens) * 1000 / (at - baseline.at), estimated: true };
          baseline = next;
        }
      }
      return estimate;
    }
  };
}

function textTokenEstimate(text) {
  let tokens = 0;
  for (const char of text) {
    if (/\s/u.test(char)) continue;
    tokens += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char) ? 0.6 : 0.26;
  }
  return tokens;
}

function createTextTpsMeter() {
  let previous, samples = [];
  function reset() { previous = undefined; samples = []; }
  return { reset, sample(tokens, at, official = false) {
    const oldest = at - 2000;
    samples = samples.filter(sample => sample.at > oldest);
    if (official || (previous && tokens < previous.tokens)) reset();
    if (previous && tokens > previous.tokens) samples.push({ at, from: previous.at, delta: tokens - previous.tokens });
    previous = { at, tokens };
    if (!samples.length) return null;
    const seconds = (at - Math.max(oldest, samples[0].from)) / 1000;
    return seconds > 0 ? { value: samples.reduce((sum, sample) => sum + sample.delta, 0) / seconds, estimated: true } : null;
  } };
}

function formatTps(sample) {
  return `${sample.estimated ? "≈" : ""}${sample.value < 10 ? sample.value.toFixed(1) : Math.round(sample.value)} tok/s`;
}

function quotaWindows(config, providerInstanceId, model, custom = [], hostWindows = true) {
  if (!providerInstanceId) return [];
  const provider = config?.providers?.find(item => item.instanceId === providerInstanceId);
  const local = (provider?.usageLimits?.windows ?? []).map(item => ({ ...item, source: "官方额度", sourceId: providerInstanceId, checkedAt: provider.usageLimits.checkedAt }));
  const external = [...(config?.usageLimitSources ?? []), ...custom].flatMap(source => (source.quotaAccounts ?? [])
    .filter(account => account.providerInstanceId === providerInstanceId)
    .flatMap(account => account.windows.map(item => ({ ...item, source: source.label ?? "外部额度", sourceId: source.id,
      account: account.label, accountId: account.id, checkedAt: source.checkedAt }))));
  const seen = new Set();
  return [...(hostWindows ? local : []), ...external].filter(item => {
    if ((!Number.isFinite(item.usedPercent) || item.usedPercent < 0 || item.usedPercent > 100) ||
        (item.modelIds?.length && !item.modelIds.includes(model))) return false;
    const identity = JSON.stringify([item.sourceId, item.accountId, item.id ?? item.label]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function subscriptionView(frame, selection, managed = false, selectedPool) {
  const id = selection?.instanceId, model = selection?.model, account = frame?.quotas?.[id];
  const provider = frame?.config?.providers?.find(item => item.instanceId === id);
  const label = account?.label ?? provider?.displayName ?? id;
  const proxy = provider?.proxy || provider?.driver === "magpie";
  const status = managed ? account?.status ?? (proxy ? "proxy" : frame?.quotaState) : proxy ? "proxy" : account?.status;
  if (!id || (managed && !account) || ["proxy", "unverified", "externalUsage", "unauthenticated", "interactionRequired"].includes(status)) {
    return { account, label, status, windows: [] };
  }
  const preferred = /^(?:claude|gpt)/i.test(model ?? "") ? "claude-gpt" : "gemini";
  const pools = account?.pools;
  const dual = pools?.gemini && pools?.["claude-gpt"];
  const poolKey = dual && selectedPool ? selectedPool : preferred;
  const pool = pools?.[poolKey] ?? pools?.default ?? pools?.gemini ?? pools?.["claude-gpt"];
  const otherPool = dual ? pools[poolKey === "gemini" ? "claude-gpt" : "gemini"] : undefined;
  const own = (pool?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = selectedPool && selectedPool !== preferred ? [] : quotaWindows(frame?.config, id, model, frame?.custom, !managed && !account);
  const windows = [], kinds = new Set();
  for (const item of [...own, ...external]) {
    const kind = windowKind(item);
    if (kind && kinds.has(kind)) continue;
    if (kind) kinds.add(kind);
    windows.push({ ...item, remainingPercent: item.remainingPercent ?? 100 - item.usedPercent });
  }
  return { account, label, status, pool, poolKey, otherPool, windows,
    five: windows.find(item => windowKind(item) === "five"), week: windows.find(item => windowKind(item) === "week") };
}

return { timeMs, projectionMetrics, createTpsMeter, textTokenEstimate, createTextTpsMeter, formatTps, quotaWindows, subscriptionView };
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

function parentOf(thread, environmentId, threads) {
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

function groupChildren(threads, includes) {
  const groups = new Map();
  for (const [key, thread] of threads) {
    if (!includes(thread) || thread.archivedAt || thread.deletedAt) continue;
    const { environmentId } = splitKey(key);
    if (foreign(thread, environmentId)) continue;
    const parent = parentOf(thread, environmentId, threads);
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

const abbreviations = {
  "sample-proxy": "MC", demo_secondary: "AP", fixture_pro_1m: "AP",
  antigravity: "AU", fixture_ultra: "AU", codex: "CD"
};

function subagentBadge(instanceId, providers = []) {
  if (!instanceId) return null;
  const provider = providers.find(item => item.instanceId === instanceId);
  const label = provider?.displayName?.trim();
  const name = label && /^[\p{L}\p{N} _().,:/·+-]{1,80}$/u.test(label) ? label :
    /^[\w.-]{1,80}$/.test(instanceId) ? instanceId : null;
  if (!name) return null;
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const id = instanceId.toLowerCase();
  const text = Object.hasOwn(abbreviations, id) ? abbreviations[id] : (words.length > 1 ?
    words.slice(0, 3).map(word => [...word][0]).join("") : [...(words[0] ?? "")].slice(0, 3).join("")).toUpperCase();
  return text ? { text, name } : null;
}

return { groupSubagents, groupExecutionChildren, subagentBadge };
})();
modules["src/adapters/quota-cache.mjs"] = (() => {
const quotaCacheKey = "irisrail.quotas.cache.v1";

const hasQuota = account => Object.values(account?.pools ?? {}).some(pool => pool.windows?.length);

function staleQuotas(quotas, refreshFailed = false) {
  return Object.fromEntries(Object.entries(quotas ?? {}).filter(([, account]) => hasQuota(account)).map(([id, account]) =>
    [id, { ...account, status: "ready", stale: true, refreshFailed: refreshFailed || account.refreshFailed }]));
}

function retainQuotas(previous, next) {
  let result = next;
  for (const [id, account] of Object.entries(next)) {
    const old = previous?.[id];
    if (!hasQuota(old) || !["idle", "loading", "unavailable", "failed"].includes(account.status)) continue;
    if (result === next) result = { ...next };
    result[id] = { ...account, ...old, status: "ready", stale: true,
      refreshFailed: ["unavailable", "failed"].includes(account.status) };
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
      const accounts = Object.fromEntries(Object.entries(quotas).filter(([, account]) => hasQuota(account)).map(([id, account]) => [
        id, { plan: safe(account.plan), checkedAt: account.checkedAt, creditsBalance: account.creditsBalance, resetCredits: account.resetCredits,
          pools: Object.fromEntries(Object.entries(account.pools).map(([key, pool]) => [key, {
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

return { quotaCacheKey, hasQuota, staleQuotas, retainQuotas, quotaCache };
})();
modules["src/adapters/host-menu.mjs"] = (() => {
const rowMenuEvents = {
  prepare: "irisrail:prepare-row-menu:v1", result: "irisrail:row-menu-result:v1"
};

function findHostAsset(page, pattern, candidates = [
  ...page.performance.getEntriesByType("resource").map(entry => entry.name),
  ...Array.from(page.document.querySelectorAll("script[src], link[href]"), node => node.src || node.href)
]) {
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const url = new URL(raw, page.location.href);
      if (url.protocol === page.location.protocol && url.host === page.location.host && pattern.test(url.pathname)) return url.href;
    } catch {}
  }
  return null;
}

function bindHostRowMenu(page, signal) {
  const document = page.document, icons = { branch: "git-branch", unread: "mail-open", export: "message-square" };
  const assetPattern = /\/assets\/toast-[\w-]+\.js$/;
  let preparing, restore, pending, expiry, resources;
  async function connect(candidates) {
    if (preparing || restore || signal.aborted) return;
    const asset = findHostAsset(page, assetPattern, candidates);
    if (!asset) return;
    preparing = true;
    try {
      const menu = (await import(asset)).S?.()?.contextMenu;
      if (!menu || typeof menu.show !== "function" || signal.aborted) return;
      const original = menu.show;
      async function show(items, ...args) {
        const request = pending;
        pending = null;
        if (!request) return original.call(this, items, ...args);
        const single = items.some(item => item.id === "rename") && items.some(item => item.id === "archive");
        const readOnly = items.some(item => item.id === "delete" && item.disabled);
        const additions = (single ? request.choices : []).filter(([name]) => Object.hasOwn(icons, name) &&
          (name !== "unread" || !items.some(item => item.id === "mark-unread")))
          .map(([name, label]) => ({ id: `irisrail-${name}`, label, icon: icons[name], ...(name === "branch" && readOnly && { disabled: true }) }));
        const result = await original.call(this, additions.length ? [...additions, ...items] : items, ...args);
        const selected = additions.find(item => item.id === result && !item.disabled);
        if (!signal.aborted) document.dispatchEvent(new page.CustomEvent(rowMenuEvents.result, {
          detail: JSON.stringify({ requestId: request.requestId, action: selected?.id.slice("irisrail-".length) })
        }));
        return selected ? null : result;
      }
      menu.show = show;
      restore = () => { if (menu.show === show) menu.show = original; };
      resources?.disconnect();
    } catch {} finally { preparing = false; }
  }
  document.addEventListener(rowMenuEvents.prepare, event => {
    if (!restore || event.defaultPrevented) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    if (!Array.isArray(request?.choices)) return;
    event.preventDefault();
    pending = request;
    page.clearTimeout(expiry);
    expiry = page.setTimeout(() => { pending = null; }, 0);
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

return { rowMenuEvents, findHostAsset, bindHostRowMenu };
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
  const doc = page.document, menuSelector = '[data-context-menu="true"][role="menu"]';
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
  if (!item?.isConnected || !stillCurrent()) return false;
  item.click();
  return true;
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
    if (result.action === "branch" || (row.dataset.threadItem === key && realRow(sidebar(), row) &&
        options(row).some(([name]) => name === result.action))) {
      void act(result.action, row, key);
    }
  }, { signal });
  document.addEventListener("contextmenu", event => {
    if (!event.isTrusted) return;
    cancel(); clear(); hostRequest = null;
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

return { archiveLabel, unreadLabel, paletteBinding, nativeRowAction, archiveInPalette, extendRowMenus };
})();
modules["src/adapters/snapshots.mjs"] = (() => {
const { retainQuotas, staleQuotas } = modules["src/adapters/quota-cache.mjs"];
const { modelSlug, reasoningEffort } = modules["src/adapters/selection.mjs"];
const { projectionMetrics } = modules["src/adapters/metrics.mjs"];
const { paletteBinding } = modules["src/adapters/native-menu.mjs"];

const databaseName = "t3code:connection-runtime";
const protocolHeader = { "x-t3-orchestration-protocol": "2" };
const versions = { shell: 3, thread: 5, "server-config": 1 };
const threadFields = ["id", "projectId", "title", "providerInstanceId", "status", "activeRunId", "activityRunStatus", "activityRunStartedAt",
  "latestUserAuthoredMessageAt", "latestRunId", "latestRunRequestedAt", "latestRunStartedAt", "latestRunCompletedAt", "latestRunStopRequested",
  "lastVisitedAt", "createdAt", "updatedAt", "archivedAt",
  "deletedAt", "pinnedAt", "pinOrderKey", "activeOrderKey", "settledAt", "unsettledAt", "snoozedUntil", "interactionMode", "hasActionableProposedPlan"];

function modelData(thread) {
  const effort = reasoningEffort(thread.modelSelection?.options);
  return { model: modelSlug(thread.modelSelection?.model), ...(effort && { effort }) };
}

function rowData(thread) {
  const { lineage, delegatedFrom, pendingRuntimeRequest: request } = thread;
  return {
    ...Object.fromEntries(threadFields.map(field => [field, thread[field]])),
    providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId, ...modelData(thread),
    creationSource: thread.creationSource,
    rootThreadId: lineage?.rootThreadId ?? thread.rootThreadId ?? null,
    parentThreadId: lineage?.parentThreadId ?? thread.parentThreadId,
    relationshipToParent: lineage?.sideChat ? "side_chat" : lineage?.workflowStep ? "workflow_step" :
      lineage?.relationshipToParent ?? thread.relationshipToParent,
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

function threadData(snapshot, threadId) {
  if (!threadId || snapshot?.projection?.thread?.id !== threadId) return null;
  const thread = snapshot.projection.thread;
  return {
    sequence: snapshot.snapshotSequence, providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId,
    ...modelData(thread), ...projectionMetrics(snapshot.projection)
  };
}

function configData(config) {
  const labelOf = label => typeof label === "string" && !label.includes("@") ? label : undefined;
  const windows = values => (values ?? []).map(({ id, kind, label, usedPercent, resetsAt, modelIds, windowDurationMins }) =>
    ({ id, kind, label: labelOf(label), usedPercent, resetsAt, modelIds, windowDurationMins }));
  return {
    paletteBinding: paletteBinding(config?.keybindings),
    providers: (config?.providers ?? []).map(provider => {
      const displayName = labelOf(provider.displayName ?? provider.name);
      return {
        instanceId: provider.instanceId, ...(provider.driver && { driver: provider.driver }),
        ...(displayName && { displayName }),
        ...(Array.isArray(provider.models) && { models: provider.models.flatMap(model => {
          const slug = modelSlug(model?.slug), name = labelOf(model?.name);
          const limits = Object.fromEntries(["contextWindowTokens", "maxContextTokens"].flatMap(key =>
            Number.isSafeInteger(model?.[key]) && model[key] > 0 ? [[key, model[key]]] : []));
          return slug && name ? [{ slug, name, ...limits }] : [];
        }) }),
        ...(["apiKey", "customEndpoint"].includes(provider.auth?.type) && { proxy: true }),
        usageLimits: { windows: windows(provider.usageLimits?.windows),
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
      if (record?.schemaVersion !== versions[store] || record.environmentId !== ref.environmentId) return [];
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
  async function get(path, signal) {
    const response = await fetcher(new URL(path, origin), {
      headers: { ...protocolHeader, ...authorize.headers }, credentials: authorize.credentials ?? "same-origin",
      redirect: "error", cache: "no-store", signal
    });
    if (!response.ok) throw Object.assign(new Error(`T3 HTTP ${response.status}`), { status: response.status });
    return response.json();
  }
  return {
    descriptor: signal => get("/.well-known/t3/environment", signal),
    shell: (query, signal) => get(`/api/orchestration/shell${query.size ? "?" + query : ""}`, signal),
    async history(id, signal) {
      const suffix = `/threads/${encodeURIComponent(id)}`;
      try { return await get("/api/orchestration/v2" + suffix, signal); }
      catch (error) {
        if (error.status !== 404) throw error;
        return get("/api/orchestration" + suffix, signal);
      }
    },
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
  if (Object.hasOwn(frame, "quotas")) state.quotas = retainQuotas(state.quotas, frame.quotas);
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
      if (sameConnection && Object.hasOwn(previous, "quotas")) state.quotas = previous.quotas;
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
  async function refreshDetail(ref, connectionGeneration) {
    if (!ref.threadId || active?.ref.environmentId !== ref.environmentId || active.ref.threadId !== ref.threadId ||
        active.connectionGeneration !== connectionGeneration) return;
    if (detailRequest) return detailRequest;
    const state = active, { signal } = controller;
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
  async function request(tag, payload, chunk) {
    const peer = await ready();
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      const item = { chunk, finish(error, value) {
        pending.delete(id);
        clearTimeout(item.timeout);
        if (error) reject(error); else resolve(value);
      } };
      item.timeout = setTimeout(() => {
        item.finish(new Error("等待 T3 响应超时"));
        if (peer.readyState === 1) peer.send(JSON.stringify({ _tag: "Interrupt", requestId: id, interruptors: [] }));
      }, 15000);
      pending.set(id, item);
      try { peer.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] })); }
      catch (error) { item.finish(error); }
    });
  }
  return { ready, request, close() { closed = true; socket?.close(); } };
}

return { applyConfig, createRpc };
})();
modules["src/adapters/connections.mjs"] = (() => {
const { httpReader } = modules["src/adapters/snapshots.mjs"];
const { applyConfig, createRpc } = modules["src/adapters/rpc.mjs"];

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
  const resolve = async (environmentId, signal) => {
    if (!["https:", "http:"].includes(page.location.protocol)) return null;
    const reader = httpReader(page.location.origin, fetcher);
    if (identity === undefined) {
      const descriptor = await reader.descriptor(signal);
      if (signal.aborted) return null;
      identity = descriptor.orchestrationProtocolVersion === 2 ? descriptor.environmentId : null;
    }
    if (identity !== environmentId) return null;
    subscribe();
    return { ...reader, environmentId, fork: command => transport().request("orchestration.dispatchCommand", command), limits: (detail, cached) => ({ config: live ?? cached }) };
  };
  resolve.verified = environmentId => identity === environmentId && !closed;
  resolve.close = () => { closed = true; rpc?.close(); };
  resolve.localEnvironment = () => ["localhost", "127.0.0.1", "[::1]"].includes(page.location.hostname) ? identity : null;
  return resolve;
}

return { sameOriginConnection };
})();
modules["src/adapters/order.mjs"] = (() => {
const { timeMs } = modules["src/adapters/metrics.mjs"];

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

function planReorder(ids, from, to, keys) {
  const ordered = reorderItems(ids, from, to);
  if (ordered === ids) return [];
  const visible = new Set(ids);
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

return { validOrderKey, orderKeyBetween, activeOrderKey, manualSection, reorderItems, planReorder, planMove, folderVisualOrder, saveFolderOrder };
})();
modules["src/adapters/native-actions.mjs"] = (() => {
const { validOrderKey } = modules["src/adapters/order.mjs"];
const { sameRef } = modules["src/adapters/navigation.js"];

const reorderTypes = new Set(["thread.pin.reorder", "thread.active.reorder"]);
const actions = new Set(["thread.archive", "thread.unarchive", "thread.mark-unread", "thread.pin", "thread.fork", ...reorderTypes]);
const liveStates = new Set(["queued", "preparing", "starting", "running", "waiting"]);

function isRunning(thread) {
  return !!thread && (!!thread.activeRunId || liveStates.has(thread.status) || liveStates.has(thread.activityRunStatus));
}

function buildCommand(type, threadId, orderKey, commandId = crypto.randomUUID()) {
  if (!actions.has(type) || typeof threadId !== "string" || !threadId.trim() || typeof commandId !== "string" || !commandId.trim()) throw new Error("不支持的会话操作");
  if (type === "thread.fork") {
    const { sideChat, targetThreadId, title } = orderKey ?? {};
    if ((sideChat !== undefined && sideChat !== true) || typeof targetThreadId !== "string" || !targetThreadId.trim() ||
        (title !== undefined && typeof title !== "string")) throw new Error("无效的聊天分支参数");
    return { type, commandId, createdBy: "user", creationSource: "web", sourceThreadId: threadId,
      targetThreadId, sourcePoint: { type: "latest_stable" }, ...(sideChat && { sideChat }), ...(title ? { title } : {}) };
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
  if (options.confirmArchive && !await options.confirm(thread.title)) return "cancelled";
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
  "IrisRail 设置": "IrisRail settings", "IrisRail 设置分类": "IrisRail settings categories", "展开或折叠 IrisRail 设置": "Toggle IrisRail settings",
  "关闭设置": "Close settings", "打开设置": "Open settings", "语言": "Language",
  "完整增强": "Full", "专注极简": "Focus", "静默省电": "Power saver", "自定义": "Custom", "场景预设": "Preset",
  "输入框底部": "Composer HUD", "选择要看的指标": "Choose which metrics to show",
  "会话侧栏": "Sidebar", "调整会话列表": "Customize the conversation list",
  "套餐配额": "Subscription quota", "查看账号与限额": "View accounts and limits",
  "本机连接": "Local connection", "连接桌面环境": "Connect the desktop environment",
  "显示底部仪表栏": "Show HUD", "在模型选择器旁查看当前会话的用量。": "Show current conversation usage next to the model picker.",
  "显示套餐配额": "Show subscription quota", "跟随当前账号与模型，显示套餐的可用额度。": "Show the limits for the current account and model.",
  "显示上下文占用": "Show context usage", "圆环表示本轮上下文已占用的比例。": "The ring shows how much of this turn’s context window is used.",
  "显示输出速度 (TPS)": "Show output speed (TPS)", "显示每秒输出的 token 数，流式估算带有 ≈。": "Show output tokens per second. Live estimates are marked ≈.",
  "显示缓存命中率": "Show cache hit rate", "显示累计输入中从缓存读取的比例。": "Show the share of input tokens read from cache.",
  "显示关联子任务": "Show related subtasks", "在父会话旁收起显示正式委派的子任务，点击默认在右侧分栏查看。": "Group delegated subtasks under their parent and open them in the right panel.",
  "会话状态色条": "Conversation status colors", "用每行左侧的颜色区分运行、等待和完成。": "Distinguish running, waiting and completed conversations by color.",
  "更多会话操作 (⋯)": "More conversation actions (⋯)",
  "指向或聚焦会话时在右侧显示 ⋯ 按钮，展开可执行勾选的会话操作。": "Hover or focus a conversation to reveal ⋯ on the right. Open it to use the enabled actions.",
  "显示拖动手柄，支持在分区内手动排序。": "Show the drag handle for manual ordering within a section.",
  "在 ⋯ 菜单中显示归档按钮。": "Show Archive in the ⋯ menu.",
  "在 ⋯ 和原生右键菜单中显示标为未读操作。": "Show Mark unread in the ⋯ and native context menus.",
  "在 ⋯ 和原生右键菜单中显示 Markdown 下载操作。": "Show Export Markdown in the ⋯ and native context menus.",
  "后台待处理与完成提醒": "Background alerts", "窗口在后台时，会话需要审批、提问回复或刚完成时发送系统通知。": "Send system notifications for approvals, replies and completion when the window is in the background.",
  "隐藏本机设备名": "Hide the local device name", "收起本机会话的设备图标与名称，远端设备名照常显示。": "Hide the device icon and name for local conversations.",
  "静息会话时间": "Idle conversation time", "上次运行总耗时": "Last run duration", "默认相对时间": "Relative time", "隐藏": "Hide",
  "运行中计时与未读徽章始终由 T3 显示；子任务抽屉内始终显示各子任务耗时。": "T3 shows running timers and unread badges. The drawer shows subtask durations.",
  "子任务展开方式": "Subtask expansion", "运行中自动预览": "Preview when running", "始终手动展开": "Always manual",
  "有活跃子任务时预览最新一条。": "Preview the newest active subtask.",
  "百分比显示方式": "Percentage display", "剩余百分比": "Percent remaining", "已用百分比": "Percent used", "同时应用到底栏和明细。": "Applies to the HUD and usage details.",
  "底栏限额周期": "HUD Quota Period", "5h + 周": "5h + Weekly", "仅周限额": "Weekly Only", "自动预警": "Auto Alert",
  "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。": "Weekly Only falls back to 5h. Auto Alert shows the period with the least remaining quota.",
  "当前环境账号状态": "Current environment accounts", "按账号查看订阅状态与最近一次额度。": "See subscription status and the latest reading per account.",
  "自定义 HTTP 配额源 URL": "Custom HTTP quota source URL", "自定义 HTTP 配额源（高级）": "Custom HTTP quota source (advanced)",
  "保存": "Save", "已保存": "Saved", "立即刷新": "Refresh now",
  "后台守护": "Background daemon", "负责本机配对和订阅额度读取。": "Handles local pairing and subscription quota.",
  "T3 主窗口": "T3 main window", "显示桌面主窗口接入情况。": "Shows whether the desktop window is attached.",
  "当前环境连接": "Environment connection", "连接后可读取账号额度、归档会话和标为未读。": "Connect to read quotas, archive conversations and mark them unread.",
  "自定义配额源": "Custom quota source", "显示已配置 HTTP 源的读取状态。": "Shows the status of the configured HTTP source.",
  "一键连接本机 T3 环境": "Connect to local T3", "已完成本机配对": "Local pairing complete",
  "已就绪": "Ready", "已连接": "Connected", "连接中": "Connecting", "需重新连接": "Reconnect required",
  "未启动": "Offline", "待连接": "Disconnected", "等待窗口": "Waiting for a window", "等待主窗口": "Waiting for the main window",
  "等待启用": "Waiting to be enabled", "未配置": "Not configured", "已配置": "Configured", "读取失败": "Read failed",
  "暂不可用": "Unavailable", "提示未显示": "Prompt unavailable", "自定义网关": "Custom gateway", "等待账号设置": "Waiting for account setup",
  "未登录": "Signed out", "需登录验证": "Sign-in verification required", "等待读取": "Waiting to read", "正在读取": "Loading",
  "请查看官方用量": "See official usage", "当前来源未提供额度": "No quota from this source", "等待数据": "Waiting for data",
  "通过代理网关接入，不计入官方订阅限额": "This gateway is separate from official subscription quota.",
  "查看 ChatGPT 用量": "View ChatGPT usage", "外部额度": "External quota", "Gemini 模型": "Gemini models", "Claude / GPT 模型": "Claude / GPT models",
  "打开用量明细": "Open usage details", "用量明细": "Usage details", "刷新配额": "Refresh quota",
  "上下文窗口": "Context window", "填入 /compact": "Insert /compact", "缓存快照": "Cached snapshot",
  "会话快照": "Conversation snapshot", "已压缩": "Compacted", "压缩参考": "Compaction guide", "自动压缩阈值": "Auto-compaction threshold",
  "系统与规则": "System and rules", "对话": "Conversation", "工具输出": "Tool output", "推理": "Reasoning",
  "缓存读取": "Cache read", "其余输入": "Other input", "输出": "Output", "压缩后上下文": "Compacted context", "当前上下文": "Current context",
  "总输入": "Total input", "未缓存输入": "Uncached input", "缓存写入": "Cache write", "按可见会话结构估算": "Estimated from visible messages",
  "会话概览": "Conversation overview", "当前模型": "Current model", "缓存命中": "Cache hit rate", "缓存命中暂无数据": "Cache hit rate unavailable",
  "吞吐速率": "Throughput", "输出速度暂无数据": "Output speed unavailable", "当前流式": "Live stream", "近期吞吐趋势": "Recent throughput",
  "正在汇总…": "Syncing…", "模型额度池": "Model quota pool", "可用点数": "Available credits",
  "充裕": "Healthy", "适中": "Moderate", "偏紧": "Low", "告急": "Critical", "等待重置": "Awaiting reset",
  "5h 窗口": "5h window", "周额度": "Weekly quota", "周": "Week", "剩余": "Remaining", "已用": "Used", "缓存": "Cache",
  "上次读数": "Last reading", "刚刚更新": "Just updated", "刚刚": "just now", "重试": "Retry", "过期配额": "Expired quota",
  "会话操作": "Conversation actions", "更多会话操作": "More conversation actions", "归档会话": "Archive conversation",
  "创建聊天分支": "Create chat branch", "请先连接此会话所在的 T3 环境": "Connect to this conversation’s T3 environment first.",
  "聊天分支已创建，可从侧栏打开": "Chat branch created. Open it from the sidebar.",
  "此会话还没有可分支的检查点，请等一轮完成后再试": "This conversation has no checkpoint yet. Try again after a turn completes.",
  "标为未读": "Mark unread", "拖动调整顺序": "Drag to reorder", "当前已是未读状态": "Already unread",
  "当前会话暂无可标未读的完成回合": "No completed turn to mark unread", "会话运行中，完成后可标为未读": "Mark unread after the current run completes",
  "运行中": "Running", "等待审批": "Approval needed", "等待输入": "Input needed", "需刷新鉴权": "Authentication required",
  "完成未读": "Completed and unread", "失败": "Failed", "空闲": "Idle",
  "未命名子任务": "Untitled subtask", "收起较早项": "Hide older items", "侧聊": "Side", "侧边聊天": "Side chat",
  "在侧边聊天中提问": "Ask in side chat", "无法将引用填入侧栏输入框": "Could not insert the quote in the side chat",
  "T3 未能打开子任务": "T3 could not open the subtask", "T3 未能打开提醒中的会话": "T3 could not open the conversation from the notification",
  "已导出当前可见消息": "Exported the visible messages", "无法读取此会话的消息": "Could not read messages for this conversation",
  "关闭提示": "Dismiss", "撤销": "Undo", "撤销归档": "Undo archive", "已归档会话": "Conversation archived", "已恢复会话": "Conversation restored",
  "正在重连本机 T3，请稍候再试": "Reconnecting to local T3. Try again shortly.", "请先在 IrisRail 设置中连接本机 T3": "Connect to local T3 in IrisRail settings.",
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
  "关闭后台 CLI 更新检查": "Disable background CLI update checks", "更新 T3 设置中的 CLI 自动检查开关。": "Update the automatic CLI check in T3 settings.",
  "连接安全": "Connection security", "检查监听地址、外部中继开关和活跃的非本机配对。": "Check the listen address, relay setting and active external pairings.",
  "仅本机回环": "Loopback only", "存在非回环监听": "Non-loopback listener", "监听地址待核实": "Listener unverified",
  "外部中继已开启": "External relay enabled", "未开启外部中继": "External relay disabled", "配对状态待核实": "Pairings unverified", "无活跃外部配对": "No active external pairings",
  "需要连接 IrisRail 本机守护": "Connect the IrisRail local daemon to use host controls.",
  "历史残留清理与空间压缩": "Purge deleted data & compact storage",
  "自动备份后清除已删除会话的本地缓存明细，并压缩回收磁盘空间。": "Back up the database, clear local data from deleted conversations, and reclaim disk space.",
  "立即清理并压缩": "Clean & compact", "正在备份并清理…": "Backing up and cleaning…",
  "正在安全备份数据库并清理软删除残留，请稍候…": "Backing up the database and clearing data from deleted conversations…",
  "数据库正忙，请在空闲时再次压缩回收空间。": "The database is busy. Run compaction again when it is idle to reclaim space.",
  "数据库压缩失败，请重试。": "Database compaction failed. Try again.",
  "仍有已删会话正在运行，待会话结束后可清理其残留。": "Some deleted conversations are still running. Clean up their data after they finish.",
  "当前无已删会话残留，数据库已是紧凑状态": "No deleted conversation data remains. The database is already compact.",
  "清理未完成，请重试。": "Cleanup did not complete. Try again.",
  "宿主设置刚刚发生变化，请重试": "Host settings changed. Try again.",
  "宿主状态暂不可用": "Host status is temporarily unavailable.",
  "导出 Markdown": "Export Markdown"
};

const patterns = [
  [/⚠ 本次刷新失败 · 沿用 (.+?)缓存（已失效）/g, "⚠ Refresh failed · Cached from $1 (expired)"],
  [/正在同步最新额度 · 当前显示 (.+?)读数/g, "Syncing latest quota · Reading from $1"],
  [/关联子任务（(\d+)）/g, "Related subtasks ($1)"],
  [/其中 (\d+) 个已产生用量/g, "$1 with usage data"],
  [/(展开|收起) (\d+) 个关联子任务/g, (_, action, count) => (action === "展开" ? "Show " : "Hide ") + count + " related subtasks"],
  [/，有运行中或待处理任务/g, ", active or pending"], [/，当前有选中项/g, ", contains the selected subtask"],
  [/展开更早 (\d+) 条/g, "Show $1 older"], [/最近 (\d+) 个完成回合/g, "Last $1 completed turns"],
  [/第 (\d+) 轮/g, "Turn $1"], [/ 输出 tokens/g, " output tokens"], [/峰值 /g, "Peak "], [/均值 /g, "Avg "],
  [/\b(Pro|Plus|Team|Business|Enterprise|Free) 套餐/g, "$1 plan"],
  [/可重置 (\d+) 次/g, "$1 resets available"], [/(\d+)分前/g, "$1m ago"],
  [/本周期时间已过 (\d+%)/g, "$1 of period elapsed"], [/本周期时间剩余 (\d+%)/g, "$1 of period remaining"],
  [/(\d+)月(\d+)日 /g, "$1/$2 "], [/重置于 /g, "Resets "],
  [/本周期额度已用尽/g, "Period quota exhausted"],
  [/按此速度，预计 (.+?) 用完/g, "Runs out around $1 at this pace"],
  [/按此速度，重置前预计余 (\d+%)/g, "About $1 left at reset at this pace"],
  [/已过 (\d+%)/g, "$1 elapsed"], [/节奏充裕/g, "On pace"],
  [/预计提前耗尽/g, "Expected to run out early"], [/距重置 /g, "Until reset "], [/额度已耗尽/g, "Quota exhausted"],
  [/立即刷新 /g, "Refresh "], [/上下文已用 /g, "Context used "],
  [/归档「(.+?)」？/g, "Archive “$1”?"], [/(\d+) 个活跃外部配对/g, "$1 active external pairings"],
  [/(\d+) 个待清理会话/g, (_, count) => `${count} conversation${count === "1" ? "" : "s"} pending cleanup`],
  [/清理完成：已清除 (\d+) 个已删会话的 (\d+) 条明细，释放 ([\d.]+ MB)/g,
    (_, threads, records, space) => `Removed ${records} record${records === "1" ? "" : "s"} from ${threads} deleted conversation${threads === "1" ? "" : "s"} and reclaimed ${space}`],
  [/压缩完成：已回收 ([\d.]+ MB) 空闲空间/g, "Compaction reclaimed $1"],
  [/已清除 (\d+) 条已删会话残留记录。/g, (_, count) => `Removed ${count} record${count === "1" ? "" : "s"} from deleted conversations. `]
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
const attributes = ["title", "aria-label", "data-ir-tip"];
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
    sheet.replaceSync(":host {\n  color: var(--foreground); font: 400 13px/1.45 var(--font-sans, system-ui, sans-serif);\n  --ir-line: color-mix(in srgb, var(--border) 78%, transparent); --ir-dim: var(--muted-foreground);\n  --ir-soft: color-mix(in srgb, var(--foreground) 6%, transparent);\n  --ir-glass: color-mix(in srgb, var(--popover) 88%, transparent);\n  --ir-shadow: color-mix(in srgb, var(--foreground) 15%, transparent);\n  --ir-highlight: inset 0 1px 0 color-mix(in srgb, var(--foreground) 7%, transparent);\n  --ir-surface-shadow: var(--ir-highlight), 0 3px 8px var(--ir-shadow), 0 14px 36px color-mix(in srgb, var(--foreground) 9%, transparent);\n  --ir-ease: 150ms cubic-bezier(.22, 1, .36, 1);\n}\n*, *::before, *::after { box-sizing: border-box; }\n[hidden], :host([hidden]) { display: none !important; }\nbutton, input { font: inherit; color: inherit; }\nbutton { cursor: pointer; background: transparent; border: 0; padding: 0; }\nbutton:disabled { cursor: default; opacity: .42; }\nbutton:focus-visible, input:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }\nbutton:not(:disabled):hover { background: var(--sidebar-row-hover, var(--ir-soft)); }\n.ir-button { border-radius: 6px; }\n.ir-icon { display: inline-grid; place-items: center; height: 22px; width: 22px; flex: 0 0 22px; color: var(--ir-dim); }\n.ir-icon:not(:disabled):hover { color: var(--foreground); }\nsvg { display: block; flex: none; }\n:host([data-irisrail-host=hud]) { flex: 0 0 auto; display: inline-flex; align-items: center; min-width: 0; }\n:host([data-collapsed=true]) { display: contents; }\n.ir-hud { display: inline-flex; height: 28px; align-items: center; gap: 6px; padding: 0 6px; border: 0; border-radius: 999px; white-space: nowrap; font-size: 12px; line-height: 1; transition: background var(--ir-ease); }\n.ir-hud:hover, .ir-hud[aria-expanded=true] { background: var(--ir-soft); }\n.ir-probe { position: fixed; inset: 0 auto auto 0; width: max-content; visibility: hidden; pointer-events: none; }\n.ir-part { display: inline-flex; align-items: center; gap: 3px; }\n.ir-part[data-part=context] { gap: 4px; }\n.ir-label { font-weight: 450; color: color-mix(in srgb, var(--foreground) 52%, transparent); }\n.ir-part b { font-weight: 600; font-variant-numeric: tabular-nums; color: color-mix(in srgb, var(--foreground) 92%, transparent); }\n[data-warning=low] b { color: #f59e0b; }\n[data-warning=critical] b { color: #ef4444; }\n.ir-part:is([data-part=tps], [data-part=quota-status]) .ir-label { display: none; }\n.ir-dot-sep { margin-inline: 2px; opacity: .27; }\n.ir-track { stroke: color-mix(in srgb, var(--foreground) 16%, transparent); }\n.ir-detail, .ir-modal, .ir-row-menu {\n  margin: 0; inset: auto; position: fixed; border: 1px solid var(--ir-line); color: var(--foreground);\n  background: var(--ir-glass); backdrop-filter: blur(18px); box-shadow: var(--ir-surface-shadow); border-radius: 14px;\n}\n.ir-detail { width: min(440px, calc(100vw - 20px)); max-height: min(86dvh, 700px); padding: 15px 18px; overflow: auto; }\n.ir-detail-head, .ir-metric-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n.ir-metric-title strong, .ir-kv-value { font-size: 12.5px; font-weight: 600; color: var(--foreground); }\n.ir-metric-title > .ir-source { margin-inline-start: auto; }\n.ir-detail-head { font-size: 15px; }\n.ir-detail-head .ir-icon { border-radius: 8px; transition: background var(--ir-ease), color var(--ir-ease); }\n.ir-detail-head strong { margin-inline-end: auto; }\n.ir-detail-head [aria-busy=true] svg { animation: ir-refresh .8s linear infinite; }\n@keyframes ir-refresh { to { transform: rotate(360deg); } }\n.ir-metric-title .ir-button, .ir-account button { padding: 2px 6px; border-radius: 4px; background: var(--ir-soft); font-size: 11px; }\n.ir-quota-line { display: flex; justify-content: space-between; gap: 8px; margin-top: 10px; font-variant-numeric: tabular-nums; }\n.ir-quota-body > .ir-quota-line:first-child { margin-top: 8px; }\n.ir-metric-section { padding: 11px 0; border-top: 1px solid var(--ir-line); }\n.ir-detail-head + div { margin-top: 6px; }\n.ir-metric-section:last-child { padding-bottom: 0; }\n.ir-source, .ir-version { border-radius: 100px; padding: 1px 7px; color: var(--ir-dim); background: var(--ir-soft); font-size: 10px; font-weight: 500; }\n.ir-source[data-tone=rich] { color: #10b981; background: color-mix(in srgb, #10b981 15%, transparent); }\n.ir-source[data-tone=ok] { color: #3b82f6; background: color-mix(in srgb, #3b82f6 15%, transparent); }\n.ir-source[data-tone=low] { color: #f59e0b; background: color-mix(in srgb, #f59e0b 16%, transparent); }\n.ir-source[data-tone=critical] { color: #ef4444; background: color-mix(in srgb, #ef4444 16%, transparent); }\n.ir-context-totals { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 2px 8px; margin-top: 4px; font-variant-numeric: tabular-nums; }\n.ir-context-percent { font-size: 16px; font-weight: 650; letter-spacing: -.02em; }\n.ir-metric-value { color: var(--ir-dim); font-size: 12px; font-weight: 500; }\n.ir-bar { display: flex; height: 7px; position: relative; overflow: hidden; background: var(--ir-soft);\n  border-radius: 99px; margin: 5px 0 4px; box-shadow: inset 0 1px 3px var(--ir-shadow); }\n.ir-time-tick { position: absolute; inset-block: 0; width: 2px; z-index: 1; transform: translateX(-50%);\n  background: var(--foreground); box-shadow: 0 0 0 1px color-mix(in srgb, var(--popover) 65%, transparent); }\n.ir-context-bar { height: 9px; margin: 5px 0; overflow: visible; }\n.ir-bar i { display: block; flex: none; background: var(--ir-segment, var(--primary)); }\n.ir-context-bar i[data-active=true] { box-shadow: inset -1px 0 0 color-mix(in srgb, var(--popover) 60%, transparent); }\n.ir-context-bar i:nth-child(1 of [data-active=true]) { border-start-start-radius: 99px; border-end-start-radius: 99px; }\n.ir-thresholds { position: absolute; inset: 0; z-index: 3; pointer-events: none; }\n.ir-threshold { position: absolute; inset-block: -2px; width: 7px; transform: translateX(-50%); pointer-events: auto; }\n.ir-threshold::before { content: \"\"; position: absolute; inset-block: 1px; inset-inline-start: 50%;\n  border-inline-start: 1.5px dashed color-mix(in srgb, var(--foreground) 42%, transparent); }\n.ir-threshold[data-kind=auto]::before { border-inline-start-style: solid; border-inline-start-color: #f43f5e; }\n[data-tone=system] { --ir-segment: #6366f1; }\n[data-tone=dialogue], [data-tone=input] { --ir-segment: #3b82f6; }\n[data-tone=tools] { --ir-segment: #06b6d4; }\n[data-tone=reasoning], [data-tone=output] { --ir-segment: #f59e0b; }\n[data-tone=cached] { --ir-segment: #38bdf8; }\n[data-tone=compacted] { --ir-segment: #10b981; }\n[data-focus-tone] .ir-context-bar i[data-active=true]:not([data-focused]) { opacity: .15; filter: saturate(.2); }\n[data-focus-tone] .ir-legend-item:not([data-focused]) { opacity: .35; }\n.ir-context-bar i[data-active=true][data-focused] { opacity: 1; filter: brightness(1.2) saturate(1.15);\n  box-shadow: 0 0 8px var(--ir-segment, var(--primary)), inset 0 0 0 1px rgb(255 255 255 / .55);\n  position: relative; z-index: 2; min-width: 3px; }\n.ir-bar [data-tone=low] { --ir-segment: #f59e0b; }\n.ir-bar [data-tone=critical] { --ir-segment: #ef4444; }\n.ir-context-legend { display: flex; flex-wrap: wrap; gap: 4px; color: var(--ir-dim); font-size: 11px; }\n.ir-context-hints { display: grid; color: var(--ir-dim); font-size: 11px; line-height: 1.35; overflow-wrap: anywhere; }\n.ir-context-hints > span { grid-area: 1 / 1; visibility: hidden; }\n.ir-context-hints > [data-active] { visibility: visible; }\n.ir-context-hints:not([hidden]) + .ir-token-grid { margin-top: 2px; }\n.ir-legend-item { display: inline-flex; align-items: center; gap: 4px; padding: 1px 5px; border-radius: 999px;\n  cursor: default; transition: opacity 120ms ease; }\n.ir-legend-item[data-focused] { background: color-mix(in srgb, var(--ir-segment, var(--primary)) 16%, transparent); color: var(--foreground); }\n.ir-legend-item:focus-visible, .ir-threshold:focus-visible { outline: 1px solid var(--ring); outline-offset: 1px; }\n.ir-legend-item i { width: 7px; height: 7px; border-radius: 50%; background: var(--ir-segment, var(--primary)); }\n.ir-kv-list { display: grid; gap: 6px; margin: 6px 0 0; }\n.ir-kv-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }\n.ir-kv-label { color: var(--ir-dim); font-size: 12.5px; font-weight: 450; flex: none; }\n.ir-kv-value { min-width: 0; margin: 0; text-align: end; font-variant-numeric: tabular-nums; }\n.ir-kv-sub { color: var(--ir-dim); font-size: 11px; font-weight: 450; }\n.ir-quota-card .ir-metric-title { flex-wrap: nowrap; gap: 6px; }\n.ir-quota-card .ir-metric-title strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ir-quota-card .ir-metric-title .ir-source { flex-shrink: 0; margin-left: auto; }\n.ir-quota-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; }\n.ir-quota-meta .ir-note { text-align: end; }\n.ir-quota-card .ir-pool-tabs { display: flex; width: max-content; flex-wrap: nowrap; padding: 2px; }\n.ir-quota-pace { display: block; color: var(--ir-dim); font-size: 11px; line-height: 1.35; font-variant-numeric: tabular-nums; }\n.ir-quota-pace[data-tone=low] { color: color-mix(in srgb, #f59e0b 55%, var(--foreground)); }\n.ir-quota-pace[data-tone=critical] { color: color-mix(in srgb, #ef4444 74%, var(--foreground)); }\n.ir-quota-card .ir-pool-tabs button { padding: 2px 6px; font-size: 11px; white-space: nowrap; }\n.ir-quota-body > .ir-note, .ir-quota-card > .ir-note { display: block; margin-top: 4px; }\n.ir-note, .ir-feedback { color: var(--ir-dim); font-size: 11px; }\n.ir-token-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin: 6px 0 0; font-size: 11px; }\n.ir-token-grid > div { background: var(--ir-soft); padding: 5px 10px; border-radius: 8px; }\n.ir-token-grid dt { color: var(--ir-dim); line-height: 1.2; }\n.ir-token-grid dd { margin: 0; font-variant-numeric: tabular-nums; }\n:host([data-irisrail-host=settings]) { display: block; margin-block: 16px; }\n:host([data-irisrail-host=modal]), :host([data-irisrail-host=notices]) { display: contents; }\n.ir-settings { overflow: hidden; border: 1px solid var(--ir-line); border-radius: 14px;\n  background: var(--ir-glass); box-shadow: var(--ir-highlight), 0 4px 18px var(--ir-shadow); backdrop-filter: blur(12px); }\n.ir-settings-head { width: 100%; min-height: 54px; display: flex; align-items: center; gap: 9px; text-align: start; padding: 12px 16px; }\n.ir-settings-head > strong { font-size: 17px; font-weight: 700; letter-spacing: -.035em; }\n.ir-settings-head > svg:first-child { height: 26px; width: 26px; stroke: var(--primary); }\n.ir-prism-edge { stroke: color-mix(in srgb, var(--ring) 62%, var(--background)); }\n.ir-preset-name { margin-inline-start: auto; color: var(--ir-dim); font-size: 11px; padding: 2px 8px;\n  border-radius: 999px; border: 1px solid var(--ir-line); background: var(--ir-soft); }\n.ir-settings-head[aria-expanded=false] > svg:last-child { transform: rotate(-90deg); }\n.ir-settings-body { display: grid; gap: 13px; padding: 0 14px 14px; }\n.ir-pills, .ir-tabs { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 100px; background: var(--ir-soft); }\n.ir-pills button, .ir-tabs button { padding: 4px 9px; border-radius: 100px; font-size: 12px; color: var(--ir-dim); }\n.ir-pills [aria-checked=true], .ir-tabs [aria-selected=true] { color: var(--foreground); background: var(--popover); box-shadow: 0 1px 3px var(--ir-shadow); font-weight: 600; }\n.ir-presets { background: transparent; padding: 0; gap: 6px; }\n.ir-presets button { padding: 4px 11px; border: 1px solid var(--border); }\n.ir-presets [aria-checked=true] { border-color: color-mix(in srgb, var(--primary) 52%, var(--border)); box-shadow: inset 0 0 0 2px var(--ir-soft); }\n.ir-tabs { display: grid; grid-template-columns: repeat(5,minmax(0,1fr)); border-radius: 9px; }\n@media (max-width: 520px) { .ir-tabs { grid-template-columns: repeat(3,minmax(0,1fr)); } }\n.ir-tabs button { border-radius: 7px; padding: 6px 3px; transition: background var(--ir-ease), color var(--ir-ease); }\n.ir-tabs [aria-selected=true] { box-shadow: var(--ir-highlight), 0 1px 4px var(--ir-shadow); }\n.ir-group { border: 1px solid var(--ir-line); border-radius: 12px; overflow: hidden; }\n.ir-setting-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 13px 16px; }\n.ir-setting-row + .ir-setting-row { border-top: 1px solid color-mix(in srgb, var(--foreground) 7%, transparent); }\n.ir-sub-settings { margin: -4px 16px 8px 22px; border-inline-start: 1px solid var(--ir-line); }\n.ir-sub-settings .ir-setting-row { padding: 8px 0 8px 12px; }\n.ir-sub-settings[data-enabled=false] { opacity: .55; }\n.ir-sub-settings + .ir-setting-row { border-top: 1px solid var(--ir-line); }\n.ir-setting-label { font-size: 13px; font-weight: 500; }\n.ir-setting-copy { display: grid; flex: 1 1 160px; gap: 2px; }\n.ir-setting-hint { color: var(--ir-dim); font-size: 11px; }\n.ir-accounts { display: grid; flex: 1 1 100%; gap: 5px; font-size: 12px; }\n.ir-account { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 8px;\n  background: var(--ir-soft); border-radius: 8px; }\n.ir-advanced { border-top: 1px solid var(--ir-line); padding: 10px 16px; }\n.ir-advanced summary { cursor: pointer; }\n.ir-advanced .ir-source-form { margin-top: 8px; }\n.ir-switch { width: 34px; height: 19px; border-radius: 100px; background: color-mix(in srgb, var(--foreground) 20%, var(--background)); padding: 2px; transition: background var(--ir-ease); }\n.ir-switch span { display: block; width: 15px; height: 15px; border-radius: 50%; background: var(--background); box-shadow: 0 1px 3px var(--ir-shadow); transition: transform var(--ir-ease); }\n.ir-switch[aria-checked=true] { background: var(--primary); }\n.ir-switch[aria-checked=true] span { background: var(--primary-foreground,var(--background)); transform: translateX(15px); }\n.ir-source-form input { border: 1px solid var(--border); border-radius: 6px; background: var(--background); padding: 5px 8px; min-width: 0; max-width: 100%; }\n.ir-source-form { display: flex; align-items: center; gap: 6px; flex: 1 1 170px; }\n.ir-source-form input { width: 0; flex: 1; }\n.ir-source-form button, .ir-connect { background: var(--ir-soft); padding: 5px 8px; }\n.ir-feedback:not(:empty) { display: block; padding: 4px 16px 10px; }\n.ir-service-state { color: var(--ir-dim); font-size: 12px; overflow-wrap: anywhere; }\n.ir-service-state::before { content: \"\"; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: var(--ir-dim); opacity: .55; }\n.ir-service-state:is([data-state=ready],[data-state=connected])::before { background: #10b981; opacity: 1; }\n.ir-service-state:is([data-state=connecting],[data-state=loading],[data-state=waiting],[data-state=waiting-window],[data-state=dock])::before { background: #f59e0b; opacity: 1; }\n.ir-service-state:is([data-state=failed],[data-state=offline],[data-state=reconnect],[data-state=unavailable],[data-state=prompt-failed])::before { background: #ef4444; opacity: 1; }\n.ir-connect { display: inline-flex; align-items: center; gap: 5px; margin: 0 16px 12px; }\n.ir-modal { inset: 0; margin: auto; padding: 0; width: min(580px, calc(100vw - 24px)); max-height: min(82dvh, 700px); overflow: auto; }\n.ir-modal::backdrop { background: color-mix(in srgb, var(--foreground) 18%, transparent); backdrop-filter: blur(3px); }\n.ir-modal > .ir-icon { position: absolute; inset: 15px 12px auto auto; }\n.ir-modal .ir-settings { border: 0; background: transparent; box-shadow: none; backdrop-filter: none; }\n.ir-modal .ir-settings-head { padding-right: 44px; }\n.ir-elapsed { font-size: 10px; color: var(--ir-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }\n:host([data-irisrail-host=row]) { display: inline-flex; position: relative; align-items: center; flex: 0 0 auto; }\n:host([data-irisrail-host=row]:not([data-has-pill])) { width: 0; min-height: 18px; margin-inline-start: calc(-1 * var(--ir-row-gap, 0px)); }\n.ir-subagent-pill {\n  display: inline-flex; align-items: center; gap: 3px; padding: 0 4px; margin-inline-end: 3px;\n  min-height: 17px; font-size: 10px; white-space: nowrap; color: var(--ir-dim); background: var(--ir-soft);\n}\n.ir-subagent-pill svg { width: 11px; height: 11px; }\n.ir-subagent-pill[data-running=true] { color: var(--primary); background: color-mix(in srgb, var(--primary) 10%, transparent);\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary) 30%, transparent); }\n.ir-subagent-pill[data-active=true] { color: var(--primary); box-shadow: inset 0 0 0 1px var(--primary); }\n:host([data-irisrail-host=subagents]) { display: block; min-width: 0; }\n.ir-subagents { margin: 1px 4px 4px 12px; padding: 1px 0 1px 5px; border-inline-start: 1px solid var(--ir-line); }\n.ir-subagent {\n  width: 100%; display: flex; align-items: center; gap: 5px; min-height: 22px; padding: 2px 4px; border-radius: 5px;\n  font-size: 11px; text-align: start;\n}\n.ir-subagent:focus-visible { outline-offset: -2px; }\n.ir-subagent[aria-current=true] { background: color-mix(in srgb, var(--primary) 12%, transparent); }\n.ir-subagent-status { flex: 0 0 6px; height: 6px; border-radius: 50%; background: var(--ir-state); }\n.ir-subagent[data-status=idle] .ir-subagent-status { opacity: .45; }\n.ir-subagent-badge { flex: none; color: var(--ir-dim); border: 1px solid var(--ir-line); border-radius: 4px; padding-inline: 2px; font-size: 9px; }\n.ir-subagent-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ir-subagent-more { border-radius: 4px; padding: 2px 5px; font-size: 10px; color: var(--ir-dim); }\n.ir-row-actions { display: none; position: absolute; z-index: 12; inset-inline-end: 100%; top: 50%; transform: translateY(-50%);\n  align-items: center; border-radius: 999px; background: var(--ir-glass); backdrop-filter: blur(12px);\n  box-shadow: inset 0 0 0 1px var(--ir-line), 0 2px 6px var(--ir-shadow);\n}\n:host-context([data-sidebar-row]:is(:hover,:focus-within)):host([data-actions=true]) .ir-row-actions,\n:host-context([data-irisrail-dragging=true]):host([data-actions=true]) .ir-row-actions,\n:host([data-actions=true][data-restore-focus]) .ir-row-actions { display: inline-flex; }\n.ir-row-actions .ir-icon { border-radius: 6px; width: 20px; height: 20px; flex-basis: 20px; }\n.ir-row-actions [data-action=more] { order: 1; border-radius: 999px; }\n.ir-action-strip { display: flex; align-items: center; gap: 1px; max-width: 0; visibility: hidden; overflow: clip;\n  transition: max-width 140ms cubic-bezier(.22, 1, .36, 1), visibility 0s linear 140ms; }\n.ir-action-strip > button { flex: none; }\n.ir-row-actions[data-open=true] .ir-action-strip, .ir-action-strip:focus-within,\n.ir-row-actions:has([data-action=more]:focus-visible) .ir-action-strip,\n:host-context([data-irisrail-alt]) .ir-action-strip,\n:host-context([data-irisrail-dragging=true]) .ir-action-strip,\n:host([data-restore-focus]) .ir-action-strip {\n  max-width: 96px; padding-inline-start: 2px; visibility: visible; transition-delay: 0s;\n}\n.ir-row-actions [data-action=grip]:not(:disabled) { cursor: grab; touch-action: none; }\n.ir-row-actions [data-action=grip]:active:not(:disabled) { cursor: grabbing; }\n@container irisrail-row (max-width: 139px) {\n  .ir-subagent-pill { gap: 2px; padding-inline: 2px; margin-inline-end: 1px; }\n}\n.ir-notice { position: fixed; z-index: 901; inset: 52px auto auto 50%; transform: translateX(-50%); margin: 0; padding: 8px 12px;\n  max-width: calc(100vw - 24px); border: 1px solid var(--ir-line); border-radius: 10px; color: var(--foreground); background: var(--ir-glass);\n  backdrop-filter: blur(14px); box-shadow: var(--ir-surface-shadow); }\n.ir-notice button { padding: 2px 5px; }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; } }\n\n.ir-notice[data-pulse=\"0\"] { animation: ir-notice-in 180ms ease-out; }\n.ir-notice[data-pulse=\"1\"] { animation: ir-notice-repeat 180ms ease-out; }\n@keyframes ir-notice-in { from { opacity: .67; translate: 0 -3px; } }\n@keyframes ir-notice-repeat { from { opacity: .67; translate: 0 -3px; } }\n.ir-tooltip { position: fixed; inset: auto; margin: 0; width: max-content; max-width: calc(100vw - 8px);\n  padding: 3px 7px; border: 1px solid var(--ir-line); border-radius: 6px; pointer-events: none;\n  background: color-mix(in srgb, #171717 92%, var(--popover)); color: #fff; box-shadow: 0 2px 8px #0005; font-size: 11px; }\n.ir-followup { position: fixed; z-index: 900; padding: 5px 9px; border: 1px solid var(--ir-line);\n  border-radius: 8px; background: var(--popover); box-shadow: var(--ir-surface-shadow); white-space: nowrap; }\n.ir-followup:hover { background: color-mix(in srgb, var(--primary) 12%, var(--popover)); }\n\n.ir-spark-card { position: relative; }\n.ir-spark-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; }\n.ir-spark-card .ir-kv-value { flex: none; }\n.ir-spark { width: 100%; height: 40px; margin-top: 2px; color: var(--primary); }\n.ir-spark-line, .ir-spark-mean { fill: none; stroke: currentColor; vector-effect: non-scaling-stroke; }\n.ir-spark-line { stroke-width: 1.6; }\n.ir-spark-mean { stroke-dasharray: 3 3; opacity: .45; }\n.ir-spark-caption { position: absolute; inset: auto 0 12px auto; padding-inline: 4px; border-radius: 3px; color: var(--ir-dim);\n  background: var(--ir-glass); font-size: 10px; pointer-events: none; }\n\n.ir-quota-windows { display: grid; gap: 10px; margin-block: 6px 2px; }\n.ir-quota-windows[data-dual=true] { grid-template-columns: repeat(2, minmax(0, 1fr)); }\n.ir-quota-window { min-width: 0; padding: 7px 12px; border-radius: 8px; background: var(--ir-soft); }\n.ir-quota-window .ir-quota-line { margin-top: 0; }\n.ir-quota-window .ir-note { display: block; }\n.ir-quota-window .ir-bar { margin-block: 4px; }\n.ir-quota-banner { display: flex; justify-content: space-between; align-items: center; gap: 6px;\n  margin-block: 8px; padding: 5px 8px; border-radius: 6px; background: var(--ir-soft); font-size: 11px; color: var(--ir-dim); }\n.ir-quota-banner[data-failed=true] { background: color-mix(in srgb, #f59e0b 15%, transparent);\n  color: color-mix(in srgb, #b46a04 65%, var(--foreground)); }\n.ir-quota-banner button { flex: none; padding: 2px 5px; color: inherit; text-decoration: underline; }\n.ir-stale-dot { width: 5px; height: 5px; margin-inline-start: 2px; border-radius: 50%; background: #f59e0b; }\n.ir-settings-top { display: flex; align-items: center; padding-inline-end: 14px; }\n.ir-settings-top .ir-settings-head { flex: 1; width: auto; }\n.ir-settings-top > .ir-pills { flex: none; }\n.ir-settings-top > .ir-pills button { padding-inline: 5px; }\n.ir-modal .ir-settings-top { padding-inline-end: 42px; }\n.ir-modal .ir-settings-top .ir-settings-head { padding-inline-end: 8px; }\n.ir-host-maintenance { display: grid; gap: 4px; justify-items: end; margin-inline-start: auto; text-align: end; }\n.ir-host-maintenance button { display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; background: var(--ir-soft); }\n.ir-host-maintenance button[aria-busy=true] { opacity: .82; }\n.ir-host-maintenance button[aria-busy=true] svg { animation: ir-refresh .8s linear infinite; }\n.ir-host-callout { flex: 1 0 100%; min-width: 0; padding: 8px 10px; border-radius: 7px; font-size: 12px;\n  overflow-wrap: anywhere; color: var(--foreground); background: var(--ir-soft); }\n.ir-host-callout[data-tone=success] { background: color-mix(in srgb, #10b981 16%, var(--popover)); }\n.ir-host-callout[data-tone=warning] { background: color-mix(in srgb, #f59e0b 18%, var(--popover)); }\n.ir-followup { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }\n:is([data-irisrail-state=\"waiting-approval\"],[data-status=\"waiting-approval\"]) { --ir-state: var(--color-amber-500, #f59e0b); }\n:is([data-irisrail-state=\"waiting-input\"],[data-status=\"waiting-input\"]) { --ir-state: var(--color-violet-500, #a855f7); }\n:is([data-irisrail-state=\"running\"],[data-status=\"running\"]) { --ir-state: var(--color-blue-500, #3b82f6); }\n:is([data-irisrail-state=\"failed\"],[data-status=\"failed\"]) { --ir-state: var(--color-red-500, #ef4444); }\n:is([data-irisrail-state=\"completed-unread\"],[data-status=\"completed-unread\"]) { --ir-state: var(--color-emerald-500, #10b981); }\n:is([data-irisrail-state=\"idle\"],[data-status=\"idle\"]) { --ir-state: var(--muted-foreground); }\n");
    sheets.set(document, sheet);
  }
  shadow.adoptedStyleSheets = [sheets.get(document)];
  observeTranslations(document, shadow);
  return { host, shadow };
}

const paths = {
  branch: "M6 5v14m12-13v2a5 5 0 0 1-5 5H6 M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4m0 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4m12-14a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  export: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
  chat: "M20 11a7 7 0 0 1-7 7H8l-4 3v-6a7 7 0 0 1 6-11h3a7 7 0 0 1 7 7ZM9 11h.01m4 0h.01m4 0h.01",
  archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4",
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

const featureLabels = {
  hud: "显示底部仪表栏", quota: "显示套餐配额", context: "显示上下文占用", tps: "显示输出速度 (TPS)", cache: "显示缓存命中率",
  status: "会话状态色条", actions: "更多会话操作 (⋯)",
  subagents: "显示关联子任务", notify: "后台待处理与完成提醒",
  hideLocalMachine: "隐藏本机设备名"
};
const rowActionLabels = {
  order: "拖动调整顺序", rowArchive: "归档会话", rowUnread: "标为未读", exportMarkdown: "导出 Markdown"
};

const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲"
};

function statusLabel(status, request) {
  return status === "waiting-approval" && request?.kind === "auth_refresh" ? "需刷新鉴权" : statusLabels[status];
}

return { element, control, shadowHost, svgNode, icon, tooltip, iconButton, loadValue, boxOf, featureLabels, rowActionLabels, statusLabels, statusLabel };
})();
modules["src/runtime/attention.js"] = (() => {
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { splitKey } = modules["src/adapters/selectors.js"];

const approvals = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission", "dynamic_tool_call", "auth_refresh"]);
const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);
const attentionOrder = ["waiting-approval", "waiting-input", "failed", "completed-unread"];

function requestStatus(request) {
  if (request?.kind === "user_input") return "waiting-input";
  if (approvals.has(request?.kind)) return "waiting-approval";
}

function isCompletedRun(thread) {
  return (thread?.status === "completed" || (thread?.status === "idle" && !!thread.latestRunId)) &&
    Number.isFinite(timeMs(thread?.latestRunCompletedAt)) && !isRunning(thread);
}

function isUnread(thread) {
  return isCompletedRun(thread) && timeMs(thread.latestRunCompletedAt) > (timeMs(thread?.lastVisitedAt) || 0);
}

function canMarkUnread(thread, renderedState) {
  if (!isCompletedRun(thread)) return false;
  if (renderedState && renderedState !== "idle") return false;
  return renderedState === "idle" || !isUnread(thread);
}

function rowStatus(thread) {
  if (!thread) return "idle";
  const status = requestStatus(thread.pendingRuntimeRequest);
  if (status) return status;
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan === true &&
      (thread.latestRunId || thread.latestRunCompletedAt || thread.status === "completed")) return "waiting-input";
  return isUnread(thread) ? "completed-unread" : "idle";
}

const visible = (thread, now) => !thread.archivedAt && !thread.deletedAt && !thread.settledAt && !(timeMs(thread.snoozedUntil) > now);
const compare = (a, b) => attentionOrder.indexOf(a.status) - attentionOrder.indexOf(b.status) || b.at - a.at ||
  (a.key < b.key ? -1 : Number(a.key !== b.key));

function attentionRows(threads, now = Date.now()) {
  const parents = new Map(), hidden = new Set(), candidates = new Map();
  for (const [key, thread] of threads) {
    const { environmentId } = splitKey(key);
    const lineage = childKinds.has(thread.relationshipToParent);
    const delegated = thread.delegatedFrom;
    const owner = delegated && threads.get(`${delegated.environmentId}:${delegated.threadId}`);
    if (lineage || (owner && !owner.archivedAt && !owner.deletedAt)) hidden.add(key);
    if (lineage && thread.parentThreadId) parents.set(key, `${environmentId}:${thread.parentThreadId}`);
    else if (owner && delegated.environmentId === environmentId) parents.set(key, `${environmentId}:${delegated.threadId}`);
  }
  for (const [key, thread] of threads) {
    if (!visible(thread, now)) continue;
    const status = hidden.has(key) ? requestStatus(thread.pendingRuntimeRequest) : rowStatus(thread);
    if (!attentionOrder.includes(status)) continue;
    const request = requestStatus(thread.pendingRuntimeRequest) === status ? thread.pendingRuntimeRequest : undefined;
    const at = timeMs(request?.createdAt) || timeMs(status === "completed-unread" ? thread.latestRunCompletedAt : thread.updatedAt) ||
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

return { attentionOrder, isCompletedRun, isUnread, canMarkUnread, rowStatus, attentionRows };
})();
modules["src/runtime/rows.js"] = (() => {
const { realRows, slots, splitKey } = modules["src/adapters/selectors.js"];
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { folderVisualOrder, manualSection } = modules["src/adapters/order.mjs"];
const { subagentBadge } = modules["src/adapters/subagents.mjs"];
const { shadowHost, element, icon, iconButton, statusLabel, tooltip } = modules["src/runtime/controls.js"];
const { canMarkUnread, isUnread, rowStatus } = modules["src/runtime/attention.js"];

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
const machineIcon = 'svg.text-icon-muted:first-child:has(+ span.flex-1.truncate)';
const machineName = 'svg.text-icon-muted:first-child + span.flex-1.truncate';
const footerSelector = "div.mt-0\\.5";

function rowSection(parent, thread, prefs) {
  if (parent.startsWith("folder:")) return thread?.pinnedAt || thread?.archivedAt ? null : parent;
  return manualSection(thread, { ...prefs, shelf: parent.replace(/^shelf:/, "") });
}

function domStatus(row, surface, time, status, feedback, authority) {
  const key = row.dataset.threadItem, previous = feedback.get(key);
  const badge = surface?.querySelector('svg.lucide-shield-question-mark') ? "waiting-approval" :
    surface?.querySelector('svg.lucide-message-circle-question-mark, .bg-indigo-500, .bg-violet-500') ? "waiting-input" :
    surface?.querySelector('svg.text-success-foreground, .text-success-foreground svg, .bg-emerald-500') ? "completed-unread" : null;
  const next = { authority, badge, override: previous?.override };
  if (previous && authority !== previous.authority) next.override = undefined;
  else if (badge && badge !== previous?.badge) next.override = badge;
  else if (!badge && previous?.badge) next.override = time && previous.badge === "completed-unread" ? "idle" : undefined;
  if (["waiting-approval", "waiting-input", "failed"].includes(status) ||
      (status === "running" && !["waiting-approval", "waiting-input"].includes(next.override))) next.override = undefined;
  feedback.set(key, next);
  return next.override ?? (status !== "idle" || authority ? status : null);
}

function decorateRows(sidebar, threads, flags, promptDurations, localEnvironment, paired = false, feedback, authorityFor, attention) {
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
    const slot = statusSlot(button), stamp = slot?.firstElementChild;
    const time = stamp && !stamp.matches('svg, button, [aria-hidden="true"].tabular-nums') &&
      !stamp.querySelector('svg, button, .inline-flex, [aria-hidden="true"] .tabular-nums') &&
      relativeTimestamp(stamp.textContent);
    const event = attention?.get(key);
    let status = event?.status ?? (thread && rowStatus(thread));
    if (feedback) {
      observed.add(key);
      const authority = authorityFor(key, thread, event);
      status = domStatus(row, slot ?? button, time, status ?? "idle", feedback, authority) ?? status;
    }
    setRowAttribute(row, "data-irisrail-state", flags.status && status);
    const card = button?.matches(cardKind), folder = button?.matches(folderKind);
    const hideMachine = flags.hideLocalMachine && localEnvironment && (card || folder || button?.matches(slimKind)) &&
      splitKey(row.dataset.threadItem)?.environmentId === localEnvironment;
    setRowAttribute(row, "data-irisrail-hide-machine", hideMachine && "true");

    const parent = button?.dataset.sidebarParent ?? "";
    const body = card && button.querySelector(":scope > div:has(> " + footerSelector + ")");
    const bottom = body && body.lastElementChild;
    const pinned = thread?.pinnedAt || parent === "pinned" || (!thread && !paired && button?.querySelector('svg.lucide-pin, [class~="group/unpin"]'));
    const compact = hideMachine && !parent.startsWith("shelf:") && !parent.startsWith("folder:") && pinned && body?.children?.length === 3 &&
      bottom.matches(footerSelector) && [...bottom.childNodes].every(node =>
        node.nodeType !== 1 ? !node.textContent?.trim() || node.nodeType === 8 : node.matches(`${machineIcon}, ${machineName}`) ||
        (node.matches(".ml-auto:last-child") && (thread || (!node.textContent.trim() && !node.childElementCount))) ||
        !node.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    setRowAttribute(row, "data-irisrail-compact-card", compact && "true");
    setRowAttribute(row, "data-irisrail-folder-footer", hideMachine && folder && button.querySelector(footerSelector) && "true");

    const span = time && flags.duration && promptDurations?.get(key);
    const hideTimestamp = !span && flags.hideNativeTimestamp && !isRunning(thread) && time;
    setRowAttribute(row, "data-irisrail-duration", span);
    setRowAttribute(row, "data-irisrail-hide-timestamp", hideTimestamp && "true");
    const marked = row.querySelector("[data-irisrail-timestamp-slot]");
    if (marked && marked !== slot) {
      marked.removeAttribute("data-irisrail-timestamp-slot");
      marked.removeAttribute("data-irisrail-run-time");
    }
    if (slot) {
      setRowAttribute(slot, "data-irisrail-timestamp-slot", (span || hideTimestamp) && "true");
      setRowAttribute(slot, "data-irisrail-run-time", span);
    }
  }
  if (feedback) for (const key of feedback.keys()) if (!observed.has(key)) feedback.delete(key);
}

function sidebarOrdering() {
  const applied = new Map(), marked = new Set();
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
    render(sidebar, threads, prefs, saved, optimistic) {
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
            optimistic(list, group.name)?.ids;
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
    dispose() { sync(new Map()); }
  };
}

function rowDrag(page, sidebar, currentGroup, commit) {
  const line = element(page.document, "div", "ir-row-drop");
  let drag;
  function cancel() {
    if (!drag) return;
    const { events, handle, pointer, row, animation } = drag;
    page.cancelAnimationFrame(animation);
    delete row.dataset.irisrailDragging;
    drag = null;
    events.abort();
    line.remove();
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }
  function validate() {
    if (!drag) return;
    const current = currentGroup(drag.row);
    if (sidebar() === drag.side && current?.list === drag.group.list && current.name === drag.group.name &&
        current.list.isConnected && current.list.children.length === drag.children.length &&
        drag.children.every((row, index) => row === current.list.children[index]) &&
        current.rows.length === drag.group.rows.length && current.rows.every((row, index) =>
          row === drag.group.rows[index] && row.dataset.threadItem === drag.ids[index] &&
          row.querySelector(slots.button)?.dataset.sidebarParent === drag.parents[index] &&
          row.checkVisibility({ visibilityProperty: true }))) return true;
    cancel();
  }
  function place(event) {
    if (!validate()) return;
    const area = drag.side.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    const { scroll } = drag;
    if (x < area.left - 120 || x > area.right + 160) { drag.to = drag.from; line.remove(); return; }
    const boxes = drag.group.rows.map(row => row.getBoundingClientRect());
    const last = boxes.at(-1);
    const pointedRow = page.document.elementFromPoint(x, y)?.closest("li[data-thread-item]");
    const otherGroup = pointedRow && !drag.group.rows.includes(pointedRow) && currentGroup(pointedRow);
    if (otherGroup || y < boxes[0].top - 96 || y > last.bottom + 96) { drag.to = drag.from; line.remove(); }
    else {
      const before = drag.group.rows.findIndex((row, index) => {
        const head = row.querySelector(slots.button)?.getBoundingClientRect() ?? boxes[index];
        return y < (head.top + head.bottom) / 2;
      });
      const slot = before < 0 ? boxes.length : before;
      drag.to = slot - Number(slot > drag.from);
      if (drag.to === drag.from) line.remove();
      else {
        const box = boxes[slot] ?? last;
        const edge = before < 0 ? box.bottom : box.top;
        Object.assign(line.style, { left: `${box.left + 4}px`, width: `${box.width - 8}px`, top: `${edge}px` });
        if (!line.isConnected) drag.side.append(line);
      }
    }
    if (!scroll || event.type === "pointerup") return;
    const bounds = scroll.getBoundingClientRect(), edge = 28;
    if (x < bounds.left || x >= bounds.right) return;
    const speed = y < bounds.top + edge ? -Math.min(edge, bounds.top + edge - y) :
      Math.min(edge, Math.max(0, y - bounds.bottom + edge));
    if (!speed || y < bounds.top - 96 || y > bounds.bottom + 96) return;
    drag.animation = page.requestAnimationFrame(() => {
      const previous = scroll.scrollTop;
      scroll.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 3);
      if (scroll.scrollTop !== previous) place(event);
    });
  }
  return {
    start(event, row) {
      event.stopPropagation();
      event.preventDefault();
      if (drag || event.button !== 0 || !event.isPrimary) return;
      const group = currentGroup(row);
      if (!group || group.rows.length < 2) return;
      const handle = event.currentTarget, pointer = event.pointerId, events = new AbortController();
      const from = group.rows.indexOf(row);
      drag = { handle, pointer, events, row, group, side: sidebar(), from, to: from, children: [...group.list.children],
        ids: group.rows.map(item => item.dataset.threadItem), parents: group.rows.map(item => item.querySelector(slots.button)?.dataset.sidebarParent) };
      for (let node = group.list; node && drag.side.contains(node); node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(page.getComputedStyle(node).overflowY)) {
          drag.scroll = node; break;
        }
      }
      row.dataset.irisrailDragging = "true";
      handle.setPointerCapture(pointer);
      const on = (type, run) => page.addEventListener(type, run, { capture: true, signal: events.signal });
      on("pointermove", move => { if (move.pointerId === pointer) { move.stopPropagation(); page.cancelAnimationFrame(drag.animation); place(move); } });
      on("pointerup", up => {
        if (up.pointerId !== pointer) return;
        up.stopPropagation();
        place(up);
        const finished = drag;
        cancel();
        if (finished && finished.to !== from) void commit(row, finished.to);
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

const newestSubagents = 6;

function subagentDrawers(document, open, redraw) {
  const expandedParents = new Set(), showAll = new Set(), entries = new Map(), suppressed = new Set();
  let groups = new Map(), previews = new Map(), activeChild;
  const active = thread => ["running", "waiting-input", "waiting-approval"].includes(rowStatus(thread));
  function remove(row, entry) {
    entry.listeners.abort();
    entry.host.remove();
    entries.delete(row);
  }
  function make(row, parentKey) {
    const { host, shadow } = shadowHost(document, "subagents");
    const listeners = new AbortController(), { signal } = listeners;
    for (const type of ["click", "auxclick", "dblclick", "pointerdown", "keydown", "contextmenu"]) {
      host.addEventListener(type, event => event.stopPropagation(), { signal });
    }
    const list = element(document, "div", "ir-subagents");
    const { environmentId, threadId } = splitKey(parentKey);
    const activate = event => {
      if (event.type === "auxclick" && event.button !== 1) return;
      const button = event.target.closest(".ir-subagent");
      if (!button) return;
      event.preventDefault();
      open(environmentId, threadId, button.dataset.childThread, event.type === "auxclick" || event.metaKey || event.ctrlKey);
    };
    for (const type of ["click", "auxclick"]) list.addEventListener(type, activate, { signal });
    const more = element(document, "button", "ir-subagent-more");
    more.type = "button";
    more.addEventListener("click", () => {
      if (showAll.has(parentKey)) showAll.delete(parentKey); else showAll.add(parentKey);
      redraw();
    }, { signal });
    shadow.append(list);
    list.append(more);
    row.append(host);
    return { host, list, more, listeners, children: new Map(), parentKey };
  }
  function childButton(threadId) {
    const button = element(document, "button", "ir-subagent");
    button.type = "button";
    button.dataset.childThread = threadId;
    const dot = element(document, "span", "ir-subagent-status");
    const badge = element(document, "span", "ir-subagent-badge");
    const title = element(document, "span", "ir-subagent-title");
    title.translate = false;
    const elapsed = element(document, "span", "ir-elapsed");
    button.append(dot, badge, title, elapsed);
    return { button, dot, badge, title, elapsed };
  }
  function setText(node, value) { if (node.textContent !== value) node.textContent = value; }
  return {
    toggle(row) {
      const key = row.dataset.threadItem;
      const children = groups.get(key);
      if (!children?.length || !row.isConnected || row.closest("[inert]")) return;
      const opening = !expandedParents.delete(key);
      const revealEarlier = opening && children.findIndex(child => child.key === activeChild) >= newestSubagents;
      if (opening) expandedParents.add(key);
      else if (children.some(({ thread }) => active(thread))) suppressed.add(key);
      if (revealEarlier) showAll.add(key); else showAll.delete(key);
      redraw();
      if (revealEarlier) entries.get(row)?.children.get(activeChild)?.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    pill(key) {
      const children = groups.get(key);
      if (!children?.length) return null;
      return {
        count: children.length, expanded: expandedParents.has(key),
        running: children.some(({ thread }) => active(thread)),
        active: !expandedParents.has(key) && children.some(child => child.key === activeChild)
      };
    },
    render(rows, nextGroups, currentChild, providers, now, expand) {
      groups = nextGroups;
      activeChild = currentChild;
      previews = new Map();
      for (const [key, children] of groups) {
        const latest = children.find(({ thread }) => active(thread));
        if (expand === "running" && latest && !suppressed.has(key)) previews.set(key, latest);
      }
      for (const key of suppressed) if (!groups.get(key)?.some(({ thread }) => active(thread))) suppressed.delete(key);
      const open = key => expandedParents.has(key) || previews.has(key);
      const visible = new Set(rows), parents = new Set(rows.map(row => row.dataset.threadItem));
      for (const key of expandedParents) if (!groups.has(key) || !parents.has(key)) {
        expandedParents.delete(key); showAll.delete(key);
      }
      for (const [row, entry] of entries) {
        if (!visible.has(row) || entry.parentKey !== row.dataset.threadItem || !open(entry.parentKey)) remove(row, entry);
      }
      let running = false;
      for (const row of rows) {
        const key = row.dataset.threadItem;
        if (!open(key)) continue;
        const entry = entries.get(row) ?? make(row, key);
        entries.set(row, entry);
        if (entry.host.parentNode !== row) row.append(entry.host);
        const children = groups.get(key), all = showAll.has(key), overflow = children.length - newestSubagents;
        const preview = !expandedParents.has(key);
        setRowAttribute(entry.host, "data-preview", preview && "true");
        const shown = preview ? [previews.get(key)] : all ? children : children.slice(0, newestSubagents);
        const keys = new Set(shown.map(child => child.key));
        for (const [id, ui] of entry.children) if (!keys.has(id)) {
          ui.button.remove();
          entry.children.delete(id);
        }
        let next = entry.list.firstElementChild;
        const catalog = providers(splitKey(key).environmentId);
        for (const { key: id, thread } of shown) {
          const ui = entry.children.get(id) ?? childButton(thread.id);
          entry.children.set(id, ui);
          if (ui.button !== next) entry.list.insertBefore(ui.button, next);
          next = ui.button.nextElementSibling;
          const state = rowStatus(thread), label = statusLabel(state, thread.pendingRuntimeRequest);
          ui.button.dataset.status = state;
          setRowAttribute(ui.button, "aria-current", id === activeChild && "true");
          ui.dot.title = label;
          ui.dot.setAttribute("aria-label", label);
          const badge = thread.relationshipToParent === "side_chat" ? { text: "侧聊", name: "侧边聊天" } : subagentBadge(thread.providerInstanceId, catalog);
          ui.badge.hidden = !badge;
          setText(ui.badge, badge?.text ?? "");
          ui.badge.title = badge?.name ?? "";
          const title = thread.title?.trim() || "未命名子任务";
          setText(ui.title, title);
          ui.title.title = title;
          setText(ui.elapsed, duration(thread, now));
          ui.elapsed.hidden = !ui.elapsed.textContent;
        }
        entry.more.hidden = preview || overflow <= 0;
        entry.more.setAttribute("aria-expanded", String(all));
        setText(entry.more, all ? "收起较早项" : `展开更早 ${overflow} 条`);
        if (!running && shown.some(({ thread }) => active(thread)) &&
            entry.host.checkVisibility({ visibilityProperty: true })) running = true;
      }
      return running;
    },
    dispose() {
      for (const [row, entry] of entries) remove(row, entry);
      expandedParents.clear();
      showAll.clear();
    }
  };
}

function rowTools(document, act, startDrag, toggleSubagents) {
  const entries = new Map();
  let pendingFocus;
  function make(row) {
    const { host, shadow } = shadowHost(document, "row");
    const tools = element(document, "div", "ir-row-actions");
    tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", "会话操作");
    const strip = element(document, "div", "ir-action-strip");
    const page = document.defaultView;
    let timer, pinned = false;
    const setOpen = open => {
      page.clearTimeout(timer);
      setRowAttribute(tools, "data-open", open && "true");
      more.setAttribute("aria-expanded", String(open));
    };
    const more = iconButton(document, "more", "更多会话操作", event => {
      pinned = !pinned;
      setOpen(pinned);
      if (event.detail === 0 && pinned) strip.querySelector("button:not([hidden]):not(:disabled)")?.focus();
    });
    more.dataset.action = "more";
    more.setAttribute("aria-expanded", "false");
    tools.addEventListener("pointerenter", () => setOpen(true));
    tools.addEventListener("pointerleave", () => {
      if (!pinned) timer = page.setTimeout(() => setOpen(strip.matches(":focus-within")), 120);
    });
    tools.addEventListener("focusout", () => page.queueMicrotask(() => {
      if (!pinned && !tools.matches(":hover, :focus-within")) setOpen(false);
    }));
    tools.addEventListener("keydown", event => {
      if (event.key === "Escape" && !row.dataset.irisrailDragging) {
        event.preventDefault(); more.focus(); pinned = false; setOpen(false);
      }
    });
    const listeners = new AbortController(), { signal } = listeners;
    row.addEventListener("pointerleave", () => { pinned = false; setOpen(false); }, { signal });
    const buttons = new Map();
    for (const [name, label] of [["archive", "归档会话"], ["unread", "标为未读"], ["export", "导出 Markdown"]]) {
      const button = iconButton(document, name, label, () => { pinned = false; setOpen(false); void act(name, row); });
      button.dataset.action = name;
      strip.append(button); buttons.set(name, button);
    }
    for (const type of ["click", "dblclick", "pointerdown", "keydown", "contextmenu"]) host.addEventListener(type, event => event.stopPropagation());
    const grip = iconButton(document, "grip", "拖动调整顺序", event => event.preventDefault());
    grip.addEventListener("pointerdown", event => startDrag(event, row));
    grip.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
    grip.addEventListener("keydown", event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      host.dataset.restoreFocus = "";
      pendingFocus = { key: row.dataset.threadItem, host };
      void Promise.resolve(act(event.key === "ArrowUp" ? "up" : "down", row)).then(() => {
        if (pendingFocus?.host === host && !grip.disabled && grip.matches(":focus")) {
          delete host.dataset.restoreFocus;
          pendingFocus = undefined;
        }
      });
    });
    grip.dataset.action = "grip";
    grip.tabIndex = -1;
    strip.prepend(grip);
    tools.append(more, strip);
    shadow.append(tools);
    return { host, tools, buttons, grip, setAvailable(available) {
      host.dataset.actions = String(available);
      tools.hidden = !available;
      if (!available && (pinned || tools.dataset.open)) { pinned = false; setOpen(false); }
    }, close() { listeners.abort(); page.clearTimeout(timer); host.remove(); } };
  }
  function removePill(entry) {
    entry?.pillListeners?.abort();
    entry?.pill?.remove();
    if (entry) { entry.pill = null; entry.pillListeners = null; }
  }
  return {
    render(rows, threads, flags, options, subagents) {
      if (pendingFocus && (!flags.actions || !flags.order)) {
        delete pendingFocus.host.dataset.restoreFocus;
        pendingFocus = undefined;
      }
      const visible = new Set(rows);
      for (const [row, entry] of entries) if (!visible.has(row)) {
        removePill(entry);
        entry.close();
        entries.delete(row);
      }
      for (const row of rows) {
        const button = row.querySelector(slots.button);
        const slot = statusSlot(button);
        const entry = entries.get(row);
        const first = button?.firstElementChild;
        const fallback = button?.matches(folderKind + ", " + slimKind) &&
          (first?.matches("div.flex, div.items-center, div.contents") ? first : button);
        const children = flags.subagents && subagents(row.dataset.threadItem);
        if ((!slot && !fallback) || (!flags.actions && !children)) {
          removePill(entry);
          entry?.close();
          entries.delete(row);
          continue;
        }
        const ui = entry ?? make(row);
        if (!entry) entries.set(row, ui);
        if (slot ? slot.previousElementSibling !== ui.host : fallback.lastElementChild !== ui.host) {
          if (slot) slot.before(ui.host); else fallback.append(ui.host);
          const wrapper = ui.host.parentElement, page = document.defaultView;
          const layout = page.getComputedStyle(wrapper).display === "contents" ? wrapper.parentElement : wrapper;
          ui.host.style.setProperty("--ir-row-gap", page.getComputedStyle(layout).columnGap);
        }
        const key = row.dataset.threadItem, thread = threads.get(key);
        if (children) {
          if (!ui.pill) {
            ui.pillListeners = new AbortController();
            ui.pill = element(document, "button", "ir-button ir-subagent-pill");
            ui.pill.type = "button";
            ui.pill.addEventListener("click", event => { event.preventDefault(); toggleSubagents(row); }, { signal: ui.pillListeners.signal });
            ui.tools.before(ui.pill);
          }
          const { count, expanded, running, active } = children;
          const label = `${expanded ? "收起" : "展开"} ${count} 个关联子任务${running ? "，有运行中或待处理任务" : ""}${active ? "，当前有选中项" : ""}`;
          if (ui.pill.textContent !== String(count)) {
            ui.pill.replaceChildren(icon(document, "branch"), document.createTextNode(count));
          }
          tooltip(ui.pill, label);
          ui.pill.setAttribute("aria-label", label);
          ui.pill.setAttribute("aria-expanded", String(expanded));
          setRowAttribute(ui.pill, "data-running", running && "true");
          setRowAttribute(ui.pill, "data-active", active && "true");
        } else removePill(ui);
        setRowAttribute(ui.host, "data-has-pill", children && "true");
        const settings = options(row, thread);
        ui.grip.hidden = !flags.actions || !flags.order || !settings.order;
        ui.grip.disabled = !settings.canMove("up") && !settings.canMove("down");
        ui.grip.tabIndex = ui.grip.disabled ? -1 : 0;
        const renderedState = row.dataset.irisrailState;
        const alreadyUnread = renderedState ? renderedState === "completed-unread" : isUnread(thread);
        const running = isRunning(thread) || renderedState === "running";
        const enabled = { archive: flags.rowArchive, unread: flags.rowUnread, export: flags.exportMarkdown };
        for (const [name, item] of ui.buttons) {
          item.hidden = !flags.actions || !enabled[name];
          if (name === "export") { item.disabled = settings.busy; continue; }
          item.disabled = settings.busy || (name === "archive" ? (!thread && !settings.connectFirst) || running :
            running || (settings.paired && !canMarkUnread(thread, renderedState)));
          if (name === "unread") {
            tooltip(item, running ? "会话运行中，完成后可标为未读" : settings.paired && alreadyUnread ? "当前已是未读状态" :
              settings.paired && !canMarkUnread(thread, renderedState) ? "当前会话暂无可标未读的完成回合" : "标为未读");
          }
        }
        ui.setAvailable([ui.grip, ...ui.buttons.values()].some(button => !button.hidden && !button.disabled));
        if (pendingFocus?.key === key) {
          const focused = document.activeElement;
          if (focused && ![document.body, ui.host, pendingFocus.host].includes(focused)) {
            delete pendingFocus.host.dataset.restoreFocus;
            pendingFocus = undefined;
          } else if (!ui.grip.hidden && !ui.grip.disabled) {
            ui.host.dataset.restoreFocus = "";
            ui.grip.focus({ preventScroll: true });
            delete ui.host.dataset.restoreFocus;
            delete pendingFocus.host.dataset.restoreFocus;
            pendingFocus = undefined;
          }
        }
      }
    },
    dispose() {
      for (const entry of entries.values()) { removePill(entry); entry.close(); }
      entries.clear();
    }
  };
}

return { duration, promptDuration, relativeTimestamp, rowSection, decorateRows, sidebarOrdering, rowDrag, sharedClock, subagentDrawers, rowTools };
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
  if (status === "failed" || status === "completed-unread") return true;
  if (!request || request.kind === "auth_refresh") return false;
  if (!child) return true;
  const active = child.activityRunStatus === undefined ? childRuntime.has(child.status) : child.activityRunStatus !== null;
  // The host bubbles side chats and running child approvals. Ordinary child input stays on the child.
  return child.relationshipToParent === "side_chat" ||
    (child.relationshipToParent === "subagent" && active && (request.kind !== "user_input" || request.userOnly === true)) ||
    (status === "waiting-approval" && thread.pendingRuntimeRequest && !["user_input", "auth_refresh"].includes(thread.pendingRuntimeRequest.kind));
}

function eventToken({ thread, status, request, childKey }) {
  if (request) return JSON.stringify([childKey, request.id ?? request.kind, request.id ? null : request.createdAt]);
  if (status === "completed-unread") return timeMs(thread.latestRunCompletedAt);
  return thread.latestRunId ?? thread.latestRunCompletedAt ?? status;
}

function notificationTracker(deliver) {
  const environments = new Map();
  return {
    forget: id => environments.delete(id),
    accept(frame, { enabled, background, nativeMode, now }) {
      if (frame.shellSource !== "live" || !frame.shell) return;
      const id = frame.ref.environmentId, generation = frame.connectionGeneration;
      let state = environments.get(id);
      const baseline = !state || state.generation !== generation;
      if (baseline) {
        state = { generation, seen: new Map(), sequence: -1 };
        environments.set(id, state);
      }
      if (frame.shell.sequence <= state.sequence) return;
      state.sequence = frame.shell.sequence;
      const threads = new Map(frame.shell.threads.map(thread => [`${id}:${thread.id}`, thread]));
      for (const entry of attentionRows(threads, now)) {
        const { key, status, request, thread } = entry;
        const event = JSON.stringify([status, eventToken(entry)]);
        const seen = state.seen.get(key) ?? new Set();
        state.seen.set(key, seen);
        if (!seen.has(event) && !baseline && enabled && background && !coveredByHost(entry, nativeMode) &&
            (status !== "completed-unread" || !thread.latestRunStopRequested)) {
          const title = status === "completed-unread" ? "会话已完成" : status === "failed" ? "会话失败" : statusLabel(status, request);
          const body = thread.title?.replace(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[邮箱]") || "打开会话";
          deliver({ key, title, body });
        }
        seen.add(event);
      }
      for (const [key, thread] of threads) {
        if (!thread.latestRunCompletedAt) continue;
        const seen = state.seen.get(key) ?? new Set();
        seen.add(JSON.stringify(["completed-unread", timeMs(thread.latestRunCompletedAt)]));
        state.seen.set(key, seen);
      }
    }
  };
}

return { notificationTracker };
})();
modules["src/version.mjs"] = (() => {
const version = "0.8.0";
return { version };
})();
modules["src/runtime/settings.js"] = (() => {
const { element, control, icon, iconButton, shadowHost, featureLabels, rowActionLabels, loadValue } = modules["src/runtime/controls.js"];
const { translateSurface } = modules["src/runtime/i18n.js"];
const { version } = modules["src/version.mjs"];

const storageKey = "irisrail.settings.v1";
const rowActionDefaults = { order: true, rowArchive: true, rowUnread: true, exportMarkdown: false };
const basic = { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, true])), ...rowActionDefaults, notify: false };
const withIdleFlags = flags => ({ ...flags, duration: flags.idleTime === "duration", hideNativeTimestamp: flags.idleTime === "hidden" });
const presets = {
  "完整增强": { ...basic, idleTime: "duration", powerSave: false },
  "专注极简": { ...basic, actions: false, order: false, idleTime: "relative", cache: false, tps: false, powerSave: false },
  "静默省电": { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, false])),
    ...rowActionDefaults, order: false, idleTime: "relative", powerSave: true }
};
function settingsStore(storage) {
  const read = () => {
    const stored = loadValue(storage, storageKey, null), saved = stored ?? {};
    const preset = presets[saved.preset] ?? presets["完整增强"];
    const result = { ...preset, quotaMode: "remaining", quotaWindow: "primary", lang: "auto", subagentExpand: "running" };
    for (const key of [...Object.keys(result), "preset"]) if (Object.hasOwn(saved, key)) result[key] = saved[key];
    if (stored && !Object.hasOwn(saved, "idleTime")) {
      result.idleTime = saved.duration === true ? "duration" : saved.hideNativeTimestamp === true ? "hidden" : "relative";
    }
    const legacyExport = stored && !Object.hasOwn(saved, "rowArchive") && saved.exportMarkdown === true;
    if (legacyExport) result.exportMarkdown = false;
    if (legacyExport || ["fiveBudget", "weekBudget", "tpm", "inbox"].some(key => Object.hasOwn(saved, key))) {
      storage.setItem(storageKey, JSON.stringify(result));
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
    const { duration: derivedDuration, hideNativeTimestamp: derivedHidden, ...saved } = withIdleFlags(next);
    storage.setItem(storageKey, JSON.stringify(saved));
    publish({ ...saved, duration: derivedDuration, hideNativeTimestamp: derivedHidden });
  }
  return { get: () => value, set, reload: () => publish(read()), listen: callback => listeners.add(callback),
    preset(name) { set({ ...presets[name], preset: name }); },
    label() {
      if (value.preset === "自定义") return value.preset;
      return Object.keys(presets).find(name => Object.entries(presets[name]).every(([key, flag]) => value[key] === flag)) ?? "自定义";
    }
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
const tabs = ["输入框底部", "会话侧栏", "套餐配额", "本机连接", "隐私与宿主"];
const hints = {
  hud: "在模型选择器旁查看当前会话的用量。", quota: "跟随当前账号与模型，显示套餐的可用额度。", context: "圆环表示本轮上下文已占用的比例。",
  tps: "显示每秒输出的 token 数，流式估算带有 ≈。", cache: "显示累计输入中从缓存读取的比例。",
  subagents: "在父会话旁收起显示正式委派的子任务，点击默认在右侧分栏查看。",
  status: "用每行左侧的颜色区分运行、等待和完成。",
  actions: "指向或聚焦会话时在右侧显示 ⋯ 按钮，展开可执行勾选的会话操作。",
  order: "显示拖动手柄，支持在分区内手动排序。",
  rowArchive: "在 ⋯ 菜单中显示归档按钮。",
  rowUnread: "在 ⋯ 和原生右键菜单中显示标为未读操作。",
  exportMarkdown: "在 ⋯ 和原生右键菜单中显示 Markdown 下载操作。",
  notify: "窗口在后台时，会话需要审批、提问回复或刚完成时发送系统通知。",
  hideLocalMachine: "收起本机会话的设备图标与名称，远端设备名照常显示。"
};
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "未配置",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示",
  proxy: "自定义网关", unverified: "等待账号设置", unauthenticated: "未登录", interactionRequired: "需登录验证",
  idle: "等待读取", loading: "正在读取", externalUsage: "请查看官方用量", noSource: "当前来源未提供额度" };

const proxyQuotaNote = "通过代理网关接入，不计入官方订阅限额";
function quotaStatusText(status) { return stateText[status] ?? stateText.noSource; }

function settingsCard(document, store, actions, prefix) {
  const card = element(document, "section", "ir-settings"), body = element(document, "div", "ir-settings-body");
  const head = control(document, "", "展开或折叠 IrisRail 设置", () => { body.hidden = !body.hidden; head.setAttribute("aria-expanded", String(!body.hidden)); });
  head.className = "ir-settings-head";
  const summary = element(document, "span", "ir-preset-name");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"), element(document, "span", "ir-version", `v${version}`), summary, icon(document, "chevron"));
  const language = choiceGroup(document, "语言", [["auto", "Auto"], ["zh", "中文"], ["en", "EN"]], lang => store.set({ lang }));
  const top = element(document, "header", "ir-settings-top");
  top.append(head, language.group);
  head.setAttribute("aria-expanded", "true"); body.id = prefix + "-body"; head.setAttribute("aria-controls", body.id);
  const names = Object.keys(presets);
  const preset = choiceGroup(document, "场景预设", names.map(name => [name, name]), name => store.preset(name));
  preset.group.classList.add("ir-presets");
  const use = (key, value) => store.set({ [key]: value, preset: "自定义" });
  const panels = tabs.map((tab, index) => {
    const panel = element(document, "div", "ir-group");
    panel.id = `${prefix}-panel-${index}`; panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", `${prefix}-tab-${index}`);
    return panel;
  });
  const tabBar = choiceGroup(document, "IrisRail 设置分类", tabs.map((name, index) => [index, name]), select, "tablist");
  const descriptions = ["选择要看的指标", "调整会话列表", "查看账号与限额", "连接桌面环境", "本机隐私与会话维护"];
  tabBar.buttons.forEach((button, index) => {
    button.id = `${prefix}-tab-${index}`; button.setAttribute("aria-controls", panels[index].id);
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", tabs[index]), element(document, "small", "ir-setting-hint", descriptions[index]));
    button.replaceChildren(copy);
  });
  function select(index) {
    tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; });
    if (index === 4) void inspectHost();
  }
  select(0);
  const syncers = [];
  function settingRow(parent, label, hint, widget) {
    const line = element(document, "div", "ir-setting-row");
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", label), element(document, "span", "ir-setting-hint", hint));
    line.append(copy, widget); parent.append(line);
    return line;
  }
  const row = (index, label, hint, widget) => settingRow(panels[index], label, hint, widget);
  function feature(parent, key, label, nested = false) {
    const toggle = control(document, "", label, () => {
      const value = !store.get()[key];
      use(key, value);
      if (key === "notify" && value) actions.enableNotifications();
    });
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); settingRow(parent, label, hints[key], toggle);
    syncers.push(flags => {
      toggle.setAttribute("aria-checked", String(flags[key]));
      if (nested) toggle.disabled = !flags.actions;
    });
  }
  for (const [key, label] of Object.entries(featureLabels)) {
    const parent = panels[["hud", "quota", "context", "tps", "cache"].includes(key) ? 0 : 1];
    feature(parent, key, label);
    if (key === "actions") {
      const sub = element(document, "div", "ir-sub-settings");
      parent.append(sub);
      for (const [name, text] of Object.entries(rowActionLabels)) feature(sub, name, text, true);
      syncers.push(flags => { sub.dataset.enabled = String(!!flags.actions); });
    }
  }
  const idleTime = choiceGroup(document, "静息会话时间", [
    ["duration", "上次运行总耗时"], ["relative", "默认相对时间"], ["hidden", "隐藏"]
  ], value => use("idleTime", value));
  row(1, "静息会话时间", "运行中计时与未读徽章始终由 T3 显示；子任务抽屉内始终显示各子任务耗时。", idleTime.group);
  syncers.push(flags => idleTime.sync(flags.idleTime));
  const mode = choiceGroup(document, "百分比显示方式", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  row(2, "百分比显示方式", "同时应用到底栏和明细。", mode.group); syncers.push(flags => mode.sync(flags.quotaMode));
  const expand = choiceGroup(document, "子任务展开方式", [["running", "运行中自动预览"], ["manual", "始终手动展开"]], value => use("subagentExpand", value));
  row(1, "子任务展开方式", "有活跃子任务时预览最新一条。", expand.group);
  const windows = choiceGroup(document, "底栏限额周期", [["both", "5h + 周"], ["primary", "仅周限额"],
    ["urgent", "自动预警"]], value => use("quotaWindow", value));
  row(2, "底栏限额周期", "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。", windows.group);
  syncers.push(flags => { windows.sync(flags.quotaWindow); expand.sync(flags.subagentExpand); language.sync(flags.lang); });
  const accounts = element(document, "div", "ir-accounts");
  row(2, "当前环境账号状态", "按账号查看订阅状态与最近一次额度。", accounts);
  let accountSignature;
  syncers.push(() => {
    const { state, list } = actions.accounts();
    const signature = JSON.stringify([state, list.map(item => [item.instanceId, item.label, item.status, item.stale, item.refreshing, item.refreshable])]);
    if (signature === accountSignature) return;
    accountSignature = signature; accounts.replaceChildren();
    if (!list.length) accounts.textContent = quotaStatusText(state);
    for (const account of list) {
      const line = element(document, "div", "ir-account");
      const copy = element(document, "span", "ir-setting-copy");
      copy.append(element(document, "span", "", account.label));
      if (account.status === "proxy") copy.append(element(document, "small", "ir-note", proxyQuotaNote));
      line.append(copy, element(document, "span", "ir-source", account.stale ? "上次读数" : quotaStatusText(account.status)));
      if (account.status !== "proxy" && account.refreshable !== false) {
        const button = control(document, "立即刷新", `立即刷新 ${account.label}`, () => actions.refreshQuota(account.instanceId));
        button.disabled = account.refreshing; line.append(button);
      }
      accounts.append(line);
    }
  });
  const url = element(document, "input");
  url.type = "url"; url.placeholder = "https://…"; url.setAttribute("aria-label", "自定义 HTTP 配额源 URL");
  const form = element(document, "form", "ir-source-form");
  const save = element(document, "button", "ir-button", "保存"); save.type = "submit";
  form.append(url, save);
  const advanced = element(document, "details", "ir-advanced");
  advanced.append(element(document, "summary", "", "自定义 HTTP 配额源（高级）"), form); panels[2].append(advanced);
  const result = element(document, "output", "ir-feedback"); result.setAttribute("aria-live", "polite");
  panels[2].append(result);
  form.addEventListener("submit", async event => {
    event.preventDefault(); save.disabled = true;
    try { await actions.source(url.value.trim()); url.value = ""; result.textContent = "已保存"; }
    catch (error) { result.textContent = error.message; } finally { save.disabled = false; }
  });
  const statusNodes = [["后台守护", "负责本机配对和订阅额度读取。"], ["T3 主窗口", "显示桌面主窗口接入情况。"],
    ["当前环境连接", "连接后可读取账号额度、归档会话和标为未读。"], ["自定义配额源", "显示已配置 HTTP 源的读取状态。"]].map(([label, hint]) => {
    const text = element(document, "span", "ir-service-state"); row(3, label, hint, text); return text;
  });
  const message = element(document, "output", "ir-feedback"); message.setAttribute("aria-live", "polite");
  let pairing = false;
  const pair = control(document, "一键连接本机 T3 环境", "一键连接本机 T3 环境", async () => {
    pairing = pair.disabled = true;
    try { await actions.pair(); message.textContent = "已完成本机配对"; } catch (error) { message.textContent = error.message; }
    finally { pairing = false; sync(); }
  });
  pair.prepend(icon(document, "bolt")); pair.classList.add("ir-connect"); panels[3].append(pair, message);
  const hostStatus = element(document, "span", "ir-service-state");
  const diskStatus = element(document, "small", "ir-note");
  const hostMessage = element(document, "output", "ir-host-callout");
  hostMessage.setAttribute("aria-live", "polite");
  hostMessage.hidden = true;
  let host, hostBusy = false, cleaning = false, connected;
  const mb = size => (size / 1048576).toFixed(1) + " MB";
  function showHostMessage(message, tone) {
    hostMessage.hidden = false;
    hostMessage.dataset.tone = tone;
    hostMessage.textContent = message;
  }
  function cleanupMessage({ removed, removedThreads, releasedBytes, deferredCompaction, compactionFailed }) {
    if (deferredCompaction) return [removed
      ? `✓ 已清除 ${removed} 条已删会话残留记录。数据库正忙，请在空闲时再次压缩回收空间。`
      : "数据库正忙，请在空闲时再次压缩回收空间。", "warning"];
    if (compactionFailed) return [removed ? `✓ 已清除 ${removed} 条已删会话残留记录。数据库压缩失败，请重试。`
      : "数据库压缩失败，请重试。", "warning"];
    if (removed) return [`✓ 清理完成：已清除 ${removedThreads} 个已删会话的 ${removed} 条明细，释放 ${mb(releasedBytes)}`, "success"];
    if (releasedBytes) return [`✓ 压缩完成：已回收 ${mb(releasedBytes)} 空闲空间`, "success"];
    if (host.deletedThreads) return ["仍有已删会话正在运行，待会话结束后可清理其残留。", "warning"];
    return ["✓ 当前无已删会话残留，数据库已是紧凑状态", "success"];
  }
  async function inspectHost(body) {
    if (hostBusy || !actions.hostConnected()) return;
    hostBusy = true;
    cleaning = body?.clean === true;
    if (cleaning) showHostMessage("正在安全备份数据库并清理软删除残留，请稍候…", "busy");
    sync();
    try {
      host = await actions.hostPrivacy(body);
      if (cleaning) {
        const [message, tone] = cleanupMessage(host.cleanup);
        showHostMessage(message, tone);
        actions.notify(message, null, card.closest("dialog[open]"));
      }
    } catch (error) {
      const message = cleaning ? "清理未完成，请重试。" : error.code === "host_settings_changed"
        ? "宿主设置刚刚发生变化，请重试" : "宿主状态暂不可用";
      showHostMessage(message, "warning");
      if (cleaning) actions.notify(message, null, card.closest("dialog[open]"));
    } finally { hostBusy = cleaning = false; sync(); }
  }
  function hostSwitch(key, label, hint) {
    const toggle = control(document, "", label, () => inspectHost({ [key]: !host?.[key] }));
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); row(4, label, hint, toggle);
    syncers.push(() => {
      toggle.disabled = hostBusy || !actions.hostConnected() || !host;
      toggle.setAttribute("aria-checked", String(host?.[key] === true));
    });
  }
  hostSwitch("blockTelemetry", "拦截 T3 遥测", "拦截当前桌面窗口的遥测请求，并为后续启动设置退出遥测环境变量。");
  hostSwitch("disableProviderUpdateChecks", "关闭后台 CLI 更新检查", "更新 T3 设置中的 CLI 自动检查开关。");
  row(4, "连接安全", "检查监听地址、外部中继开关和活跃的非本机配对。", hostStatus);
  const cleanLabel = "立即清理并压缩", busyLabel = "正在备份并清理…";
  const clean = control(document, "", cleanLabel, () => inspectHost({ clean: true }));
  const cleanText = element(document, "span", "", cleanLabel), spinner = icon(document, "refresh");
  spinner.setAttribute("hidden", "");
  clean.removeAttribute("title");
  clean.append(spinner, cleanText);
  const maintenance = element(document, "div", "ir-host-maintenance");
  maintenance.append(clean, diskStatus);
  row(4, "历史残留清理与空间压缩", "自动备份后清除已删除会话的本地缓存明细，并压缩回收磁盘空间。", maintenance).append(hostMessage);
  syncers.push(() => {
    const next = actions.hostConnected();
    if (connected !== next) {
      connected = next;
      host = null;
      if (connected && !panels[4].hidden && card.isConnected) document.defaultView.queueMicrotask(() => inspectHost());
    }
    const status = !connected ? "需要连接 IrisRail 本机守护" : !host ? "等待数据" :
      [host.loopbackOnly === true ? "仅本机回环" : host.loopbackOnly === false ? "存在非回环监听" : "监听地址待核实",
        host.linkedEnvironmentsEnabled ? "外部中继已开启" : "未开启外部中继",
        host.externalPairs == null ? "配对状态待核实" : host.externalPairs ? `${host.externalPairs} 个活跃外部配对` : "无活跃外部配对"].join(" · ");
    hostStatus.textContent = status;
    clean.disabled = hostBusy || !connected || host?.deletedThreads == null;
    clean.setAttribute("aria-busy", String(cleaning));
    clean.setAttribute("aria-label", cleaning ? busyLabel : cleanLabel);
    cleanText.textContent = cleaning ? busyLabel : cleanLabel;
    spinner.toggleAttribute("hidden", !cleaning);
    diskStatus.textContent = host?.databaseBytes != null && host.deletedThreads != null
      ? `${mb(host.databaseBytes)} · ${host.deletedThreads} 个待清理会话` : "";
  });
  body.append(preset.group, tabBar.group, ...panels); card.append(top, body);
  function sync() {
    const flags = store.get(), status = actions.status();
    summary.textContent = store.label(); preset.sync(store.label());
    for (const callback of syncers) callback(flags);
    const states = [status.daemon, status.desktop, status.connection, status.source?.state ?? "disabled"];
    states.forEach((value, index) => { statusNodes[index].textContent = stateText[value] ?? "等待数据"; statusNodes[index].dataset.state = value; });
    if (status.source?.origin) statusNodes[3].textContent += ` · ${status.source.origin}`;
    pair.disabled = pairing || status.daemon !== "ready";
    save.disabled = status.daemon !== "ready";
  }
  sync();
  return { card, sync, inspect: () => { if (!panels[4].hidden) void inspectHost(); } };
}

function createSettings(document, store, actions) {
  const embed = shadowHost(document, "settings"), overlay = shadowHost(document, "modal");
  const inline = settingsCard(document, store, actions, "ir-inline");
  embed.shadow.append(inline.card);
  const dialog = element(document, "dialog", "ir-modal");
  dialog.setAttribute("aria-label", "IrisRail 设置");
  const modal = settingsCard(document, store, actions, "ir-modal");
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
  dialog.addEventListener("close", () => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  function sync() { inline.sync(); modal.sync(); }
  return { sync, mount(page) {
    const route = page.location.hash.startsWith("#/") ? page.location.hash.slice(1).split(/[?#]/)[0] : page.location.pathname;
    const column = /^\/settings\/appearance\/?$/.test(route) && document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement;
    if (column && column.lastElementChild !== embed.host) {
      column.append(embed.host);
      translateSurface(document, embed.shadow);
    }
    else if (!column && embed.host.isConnected) embed.host.remove();
  }, open(button) { trigger = button; sync(); if (!dialog.open) { dialog.showModal(); modal.inspect(); } close.focus(); },
  dispose() { if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); } };
}

return { settingsStore, choiceGroup, proxyQuotaNote, quotaStatusText, createSettings };
})();
modules["src/runtime/composer.js"] = (() => {
const { translateSurface } = modules["src/runtime/i18n.js"];
const { element, control, icon, iconButton, svgNode, shadowHost, boxOf } = modules["src/runtime/controls.js"];
const { modelDisplay } = modules["src/adapters/selection.mjs"];
const { choiceGroup, proxyQuotaNote, quotaStatusText } = modules["src/runtime/settings.js"];
const { formatTps, subscriptionView } = modules["src/adapters/metrics.mjs"];
const { quotaPace, windowKind } = modules["src/adapters/usage.mjs"];

const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const compact = value => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}k` : String(value);
const contextCount = value => value < 1000 ? tokens(value) : `${tokens(Math.round(value / 1000))}k`;
const warning = value => value <= 5 ? "critical" : value <= 20 ? "low" : "";
const percentOf = (window, flags) => flags.quotaMode === "used" ? window.usedPercent : window.remainingPercent;
const observed = (at, stale) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  if (!Number.isFinite(minutes)) return stale ? "上次读数" : "";
  return `${stale ? "上次读数 · " : ""}${minutes ? `${minutes}分前` : "刚刚更新"}`;
};
function resetTime(at, now) {
  const reset = new Date(at ?? NaN).getTime();
  const minutes = Math.ceil((reset - now) / 60000);
  if (!Number.isFinite(minutes) || reset <= 0) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}d` : ""}${hours ? `${hours}h` : ""}${days || !(minutes % 60) ? "" : `${minutes % 60}m`}`;
}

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
  if ((textarea ? input.value : input.textContent).replaceAll("\u200b", "").trim() ||
      input.querySelector('[contenteditable="false"],img')) return "输入框已有草稿，请先清空或发送";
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

function sparkline(document, points, average) {
  const width = 320, height = 40, edge = 4;
  const svg = svgNode(document, "svg", { viewBox: `0 0 ${width} ${height}`, height, class: "ir-spark", role: "img",
    "aria-label": "近期吞吐趋势" });
  const max = Math.max(1e-6, ...points.map(point => point.value));
  const coordinates = points.map((point, index) => [edge + (width - edge * 2) * index / (points.length - 1),
    height - edge - (height - edge * 2) * point.value / max]);
  const [startX, startY] = coordinates[0], [endX, endY] = coordinates.at(-1);
  let path = "M " + startX + " " + startY;
  for (let i = 1; i < coordinates.length; i++) {
    const [x, y] = coordinates[i], [previousX, previousY] = coordinates[i - 1], mid = (x + previousX) / 2;
    path += " C " + [mid, previousY, mid, y, x, y].join(" ");
  }
  const defs = svgNode(document, "defs", {}), gradient = svgNode(document, "linearGradient", { id: "ir-spark-fill", x2: 0, y2: 1 });
  for (const [offset, opacity] of [[0, .25], [1, 0]]) gradient.append(svgNode(document, "stop", { offset, "stop-color": "currentColor", "stop-opacity": opacity }));
  defs.append(gradient); svg.append(defs, svgNode(document, "path", { d: path + " L " + endX + ` ${height} L ${startX} ${height} Z`, fill: "url(#ir-spark-fill)" }));
  if (average != null) {
    const y = height - edge - (height - edge * 2) * average / max;
    svg.append(svgNode(document, "line", { x1: edge, y1: y, x2: width - edge, y2: y, class: "ir-spark-mean" }));
  }
  svg.append(svgNode(document, "path", { d: path, class: "ir-spark-line" }),
    svgNode(document, "circle", { cx: endX, cy: endY, r: 3, fill: "currentColor" }));
  const caption = element(document, "small", "ir-spark-caption"), step = (width - edge * 2) / (points.length - 1);
  const resting = "最近 " + points.filter(point => !point.estimated).length + " 个完成回合";
  caption.textContent = resting;
  for (const [index, [x]] of coordinates.entries()) {
    const point = points[index], left = index === 0 ? 0 : x - step / 2;
    const target = svgNode(document, "rect", { x: left, y: 0, width: index === 0 || index === points.length - 1 ? step / 2 + edge : step,
      height, fill: "transparent", "data-spark-point": index });
    target.addEventListener("pointerenter", () => {
      caption.textContent = [point.estimated ? "当前流式" : "第 " + (point.ordinal ?? index + 1) + " 轮",
        formatTps(point), point.outputTokens != null ? tokens(point.outputTokens) + " 输出 tokens" : ""].filter(Boolean).join(" · ");
    });
    target.addEventListener("pointerleave", () => { caption.textContent = resting; });
    svg.append(target);
  }
  return [svg, caption];
}

function createComposer(document, actions) {
  const page = document.defaultView, { host, shadow } = shadowHost(document, "hud");
  const signal = new AbortController();
  const summary = control(document, "", "打开用量明细", () => open(!panel.matches(":popover-open")));
  summary.className = "ir-hud"; summary.setAttribute("aria-haspopup", "dialog"); summary.setAttribute("aria-expanded", "false");
  const probe = element(document, "div", "ir-hud ir-probe"); probe.setAttribute("aria-hidden", "true"); probe.inert = true;
  const panel = element(document, "section", "ir-detail"); panel.popover = "manual";
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "用量明细");
  const heading = element(document, "header", "ir-detail-head"), content = element(document, "div");
  const gear = iconButton(document, "gear", "打开设置", event => actions.settings(event.currentTarget));
  const reload = iconButton(document, "refresh", "刷新配额", () => actions.refreshQuota(model.selection?.instanceId));
  heading.append(element(document, "strong", "", "用量明细"), reload, gear); panel.append(heading, content);
  shadow.append(summary, probe, panel);
  let footer, group, controls, model = {}, parts = [], signature, displayed, timer, manualPool, poolSelection;
  function section(label) {
    const node = element(document, "section", "ir-metric-section");
    const title = element(document, "div", "ir-metric-title");
    const name = element(document, "strong", "", label);
    const badge = element(document, "small", "ir-source");
    title.append(name, badge); node.append(title); content.append(node);
    return { node, title, name, badge };
  }
  const contextSection = section("上下文窗口");
  const compactButton = control(document, "填入 /compact", "填入 /compact", () => {
    const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
    if (result) actions.notify(result); else open(false);
  });
  contextSection.title.append(compactButton);
  const contextTotals = element(document, "div", "ir-context-totals");
  const contextPercent = element(document, "span", "ir-context-percent");
  const contextCounts = element(document, "span", "ir-metric-value");
  contextTotals.append(contextPercent, contextCounts);
  const contextBar = element(document, "div", "ir-bar ir-context-bar");
  contextBar.setAttribute("role", "group");
  const legend = element(document, "div", "ir-context-legend");
  const contextHints = element(document, "div", "ir-context-hints");
  let activeHint;
  function describeContext(nodes, kind) {
    const hint = element(document, "span");
    hint.id = `ir-context-hint-${kind}`;
    contextHints.append(hint);
    for (const node of nodes) {
      node.setAttribute("aria-describedby", hint.id);
      const show = () => focusContext(node.dataset.tone, hint);
      const hide = () => { if (activeHint === hint) focusContext(); };
      node.addEventListener("pointerenter", show);
      node.addEventListener("pointerleave", hide);
      node.addEventListener("focus", show);
      node.addEventListener("blur", hide);
    }
    return hint;
  }
  const segments = new Map(Object.keys(segmentLabels).map(kind => {
    const fill = element(document, "i"), item = element(document, "span", "ir-legend-item");
    const label = document.createTextNode("");
    const dot = element(document, "i");
    item.append(dot, label);
    item.dataset.tone = kind;
    item.tabIndex = 0;
    fill.dataset.tone = kind;
    fill.setAttribute("aria-hidden", "true");
    fill.style.width = "0%";
    contextBar.append(fill);
    legend.append(item);
    return [kind, { fill, item, label, hint: describeContext([fill, item], kind) }];
  }));
  function focusContext(kind, hint) {
    activeHint?.removeAttribute("data-active");
    activeHint = hint;
    if (hint) hint.dataset.active = "";
    const section = contextSection.node, previous = segments.get(section.dataset.focusTone);
    previous?.fill.removeAttribute("data-focused");
    previous?.item.removeAttribute("data-focused");
    if (kind) {
      const { fill, item } = segments.get(kind);
      section.dataset.focusTone = kind;
      fill.dataset.focused = item.dataset.focused = "true";
    } else delete section.dataset.focusTone;
  }
  const thresholds = element(document, "div", "ir-thresholds");
  const ticks = ["guide", "auto"].map(kind => {
    const tick = element(document, "span", "ir-threshold");
    tick.dataset.kind = kind;
    tick.tabIndex = 0;
    thresholds.append(tick);
    return { tick, hint: describeContext([tick], kind) };
  });
  contextBar.append(thresholds);
  const tokenGrid = element(document, "dl", "ir-token-grid");
  contextSection.node.append(contextTotals, contextBar, legend, contextHints, tokenGrid);
  const overview = section("会话概览");
  overview.badge.hidden = true;
  const metrics = element(document, "dl", "ir-kv-list");
  overview.node.append(metrics);
  const spark = element(document, "section", "ir-metric-section ir-spark-card");
  content.append(spark);
  let sparkSignature, overviewSignature;
  const quotaSection = section("");
  quotaSection.node.classList.add("ir-quota-card");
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
  quotaBanner.append(quotaNotice, retry);
  const quotaBody = element(document, "div", "ir-quota-body"), quotaStamp = element(document, "small", "ir-note");
  const quotaMeta = element(document, "div", "ir-quota-meta");
  quotaBody.id = "ir-quota-pools";
  poolTabs.buttons.forEach((button, index) => {
    button.id = `ir-quota-pool-${index}`;
    button.setAttribute("aria-controls", quotaBody.id);
  });
  quotaMeta.append(poolTabs.group);
  quotaSection.node.append(quotaBanner, quotaMeta, quotaBody, quotaStamp);
  const watched = new Set();
  const resize = new page.ResizeObserver(() => layout());
  resize.observe(panel);
  function watch(nodes) {
    for (const node of watched) if (!nodes.includes(node)) { resize.unobserve(node); watched.delete(node); }
    for (const node of nodes) if (!watched.has(node)) { watched.add(node); resize.observe(node); }
  }
  function positionPanel() {
    if (!panel.matches(":popover-open")) return;
    const box = summary.getBoundingClientRect(), area = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(page.innerWidth - area.width - 8, box.right - area.width))}px`;
    const above = box.top - area.height - 6;
    panel.style.top = `${above >= 8 ? above : Math.max(8, Math.min(box.bottom + 6, page.innerHeight - area.height - 8))}px`;
  }
  function open(yes) {
    if (yes && host.isConnected) {
      const opening = !panel.matches(":popover-open");
      if (opening) panel.showPopover();
      detail(); positionPanel(); gear.focus({ preventScroll: true });
      if (opening) actions.onOpen?.();
      clearInterval(timer); timer = page.setInterval(() => { detail(); positionPanel(); }, 30000);
    } else {
      if (panel.matches(":popover-open")) panel.hidePopover();
      focusContext();
      clearInterval(timer);
    }
    summary.setAttribute("aria-expanded", String(yes));
  }
  document.addEventListener("pointerdown", event => {
    if (!panel.matches(":popover-open") || event.composedPath().includes(host) ||
        event.composedPath().some(node => node.dataset?.irisrailHost === "modal")) return;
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
    const { context, breakdown, frame } = model;
    contextSection.node.hidden = !context && !breakdown;
    if (!context && !breakdown) return;
    contextSection.badge.textContent = context?.compacted ? "已压缩" : frame?.detailSource === "cached" ? "缓存快照" : "会话快照";
    compactButton.hidden = !(context?.usedPercent != null &&
      (context.usedPercent >= 65 || context.usedPercent >= (context.autoCompactThreshold ?? Infinity)));
    contextTotals.hidden = !context;
    contextBar.hidden = context?.usedPercent == null;
    legend.hidden = !context?.segments?.length;
    contextHints.hidden = contextBar.hidden && legend.hidden;
    if (context) {
      const text = format => `${format(context.usedTokens)}${context.maxTokens ? ` / ${format(context.maxTokens)}` : ""} tokens`;
      contextCounts.textContent = text(contextCount);
      contextCounts.title = text(tokens);
      const percent = context.usedPercent;
      contextPercent.textContent = percent == null ? "" : `${percent.toFixed(1)}% 已用`;
      if (percent != null) {
        contextBar.setAttribute("aria-label", `上下文已用 ${pct(percent)}`);
        const auto = context.autoCompactThreshold ?? 80;
        for (const [index, mark] of [65, auto].entries()) {
          const { tick, hint } = ticks[index];
          tick.style.left = `${mark}%`;
          tick.hidden = index === 0 && mark === auto;
          const label = `${index === 0 ? "压缩参考" : "自动压缩阈值"} ${pct(mark)}`;
          tick.setAttribute("aria-label", label);
          if (hint.textContent !== label) hint.textContent = label;
        }
      }
      const segmentTokens = new Map(context.segments?.map(({ kind, tokens }) => [kind, tokens]));
      for (const [kind, { fill, item, label, hint }] of segments) {
        const amount = segmentTokens.get(kind) ?? 0;
        const width = percent != null && context.usedTokens ? percent * amount / context.usedTokens : 0;
        fill.style.width = `${width}%`;
        fill.dataset.active = String(width > 0);
        item.hidden = !amount;
        if (!amount && contextSection.node.dataset.focusTone === kind) focusContext();
        const prefix = `${segmentLabels[kind]} ${context.estimated ? "≈" : ""}`;
        const share = context.maxTokens ? ` (${pct(amount * 100 / context.maxTokens)})` : "";
        const text = amount ? prefix + compact(amount) : "";
        if (label.data !== text) label.data = text;
        const description = amount ? `${prefix}${tokens(amount)} tokens${share}${context.estimated ? " · 按可见会话结构估算" : ""}` : "";
        if (hint.textContent !== description) hint.textContent = description;
      }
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
    quotaStamp.textContent = "";
    quotaMeta.hidden = !otherPool;
    const stampParent = otherPool ? quotaMeta : quotaSection.node;
    if (quotaStamp.parentNode !== stampParent) stampParent.append(quotaStamp);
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
    const [healthText, healthTone] = quotaHealth(windows);
    quotaSection.badge.textContent = healthText;
    quotaSection.badge.dataset.tone = healthTone;
    const checkedAt = account?.checkedAt ?? windows[0]?.checkedAt;
    const pending = refreshing || account?.refreshing;
    const failed = !pending && account?.refreshFailed;
    quotaBanner.hidden = !windows.length || (!failed && !pending);
    quotaBanner.dataset.failed = String(!!failed);
    retry.hidden = !failed;
    retry.disabled = !frame?.canRetryQuota;
    if (!quotaBanner.hidden) {
      const age = observed(checkedAt).replace("刚刚更新", "刚刚") || "上次读数";
      quotaNotice.textContent = failed ? `⚠ 本次刷新失败 · 沿用 ${age}缓存（已失效）` :
        `正在同步最新额度 · 当前显示 ${age}读数`;
    } else if (account?.stale || windows.length) quotaStamp.textContent = observed(checkedAt, account?.stale);
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    const ordered = [...windows].sort((a, b) => Number(windowKind(b) === "five") - Number(windowKind(a) === "five"));
    const now = Date.now(), cards = element(document, "div", "ir-quota-windows");
    cards.dataset.dual = String(ordered.length > 1);
    if (ordered.length) quotaBody.append(cards);
    for (const item of ordered) {
      const percent = percentOf(item, flags), kind = windowKind(item), reset = resetTime(item.resetsAt, now);
      const pace = quotaPace(item, now, flags.quotaMode, account?.stale || item.stale);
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
    if (account?.creditsBalance != null) {
      const line = element(document, "div", "ir-quota-line");
      const amount = element(document, "b", "", tokens(Math.round(account.creditsBalance))); amount.title = tokens(account.creditsBalance);
      line.append(document.createTextNode("可用点数"), amount); quotaBody.append(line);
    }
    if (account?.resetCredits != null) quotaBody.append(element(document, "small", "ir-note", `可重置 ${account.resetCredits} 次`));
    if (status === "proxy") {
      quotaSection.badge.textContent = quotaStatusText(status);
      quotaSection.badge.dataset.tone = "";
      quotaBody.append(element(document, "small", "ir-note", proxyQuotaNote));
    } else if (account?.externalUsage) {
      const link = element(document, "a", "", account.externalUsage.label);
      link.href = account.externalUsage.url; link.target = "_blank"; link.rel = "noreferrer"; quotaBody.append(link);
    } else if (!quotaBody.childElementCount) {
      quotaBody.append(element(document, "small", "ir-note", quotaStatusText(status)));
    }
    quotaSection.badge.hidden = !quotaSection.badge.textContent;
    quotaStamp.hidden = !quotaStamp.textContent;
  }
  function detail() {
    renderContext();
    const { frame, selection, breakdown, tps, flags, children } = model;
    const draft = selection?.isDraft;
    const rows = [
      ["当前模型", modelDisplay(selection, frame?.config)],
      ["缓存命中", flags?.cache && (breakdown?.cacheRate == null ? (draft ? "" : "—") : pct(breakdown.cacheRate))]
    ];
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
    spark.hidden = !flags?.tps || draft;
    if (!spark.hidden) {
      const history = frame?.detail?.tpsHistory ?? [];
      const points = tps?.estimated ? [...history, { ...tps, outputTokens: frame?.detail?.turn?.streamTokens }] : history;
      const { peakTps, avgTps } = frame?.detail ?? {}, displayedTps = tps ?? history.at(-1);
      const signature = JSON.stringify([points, peakTps, avgTps, displayedTps]);
      if (sparkSignature !== signature) {
        sparkSignature = signature;
        const head = element(document, "div", "ir-metric-title");
        const copy = element(document, "div", "ir-spark-heading");
        copy.append(element(document, "strong", "", "吞吐速率"));
        if (peakTps != null) copy.append(element(document, "small", "ir-note",
          "峰值 " + formatTps({ value: peakTps }) + " · 均值 " + formatTps({ value: avgTps })));
        head.append(copy, element(document, "b", "ir-kv-value", displayedTps ? formatTps(displayedTps) : "—"));
        spark.replaceChildren(head);
        if (points.length >= 2) spark.append(...sparkline(document, points, avgTps));
      }
    }
    renderQuota();
  }
  function mount() {
    const match = [...document.querySelectorAll('[data-chat-composer-footer="true"]')].find(node => !node.closest("[inert], [data-side-chat-pane]") && boxOf(node));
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
    if (!host.isConnected || !controls || !group) return;
    const style = page.getComputedStyle(group), native = page.getComputedStyle(controls);
    const widths = nodes => nodes.reduce((sum, node) => sum + node.getBoundingClientRect().width, 0);
    const shown = nodes => [...nodes].filter(node => node !== host && node !== controls && boxOf(node) && !["absolute", "fixed"].includes(page.getComputedStyle(node).position));
    const others = shown(group.children), items = shown(controls.children);
    const px = value => parseFloat(value) || 0;
    const reserved = Math.max(44, widths(items) + Math.max(0, items.length - 1) * px(native.columnGap) + px(native.paddingLeft) + px(native.paddingRight));
    const available = group.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - widths(others) -
      (others.length + 1) * px(style.columnGap) - reserved;
    const hidden = native.display === "none" || !boxOf(footer) || page.matchMedia("(max-width: 479px)").matches;
    const sizes = new Map([...probe.querySelectorAll(".ir-part")].map(node => [node.dataset.part, node.getBoundingClientRect().width]));
    const gap = px(page.getComputedStyle(probe).columnGap), dot = probe.querySelector(".ir-dot-sep")?.getBoundingClientRect().width ?? 0;
    const fits = list => 12 + list.reduce((sum, node) => sum + (sizes.get(node.dataset.part) ?? 0), 0) + Math.max(0, list.length - 1) * (2 * gap + dot + 4) <= available;
    const withoutTps = parts.filter(node => node.dataset.part !== "tps");
    const withoutCache = withoutTps.filter(node => node.dataset.part !== "cache");
    const primary = withoutCache.filter(node => node.dataset.part !== "five" || !model.subscription?.week);
    const context = primary.filter(node => node.dataset.part === "context");
    const selected = hidden ? [] : [parts, withoutTps, withoutCache, primary, context.length ? context : primary.slice(0, 1)]
      .find(list => list.length && fits(list)) ?? [];
    const key = signature + "/" + selected.map(node => node.dataset.part).join(",");
    if (displayed !== key) { displayed = key; fill(summary, selected); }
    host.dataset.collapsed = String(!selected.length);
    summary.hidden = !selected.length;
    if (summary.hidden && panel.matches(":popover-open")) open(false); else positionPanel();
  }
  function render(frame, selection, tps, flags, managed, refreshing, thread, children) {
    const draftModel = selection?.isDraft && frame?.config?.providers?.find(item => item.instanceId === selection.instanceId)
      ?.models?.find(item => item.slug === selection.model);
    const context = frame?.detail?.context ?? (selection?.isDraft ? { usedTokens: 0, usedPercent: 0,
      maxTokens: draftModel?.contextWindowTokens ?? draftModel?.maxContextTokens } : null);
    const breakdown = frame?.detail?.breakdown;
    const subscription = subscriptionView(frame, selection, managed), { five, week, account, status } = subscription;
    const poolKey = JSON.stringify([selection?.environmentId, selection?.instanceId, selection?.model]);
    if (poolKey !== poolSelection) { poolSelection = poolKey; manualPool = undefined; }
    const canRefresh = !!account && status !== "proxy" && !refreshing && !!frame?.canRefreshQuota;
    model = { frame, selection, context, breakdown, subscription, tps, flags, managed, children, refreshing };
    reload.disabled = !canRefresh;
    reload.setAttribute("aria-busy", String(!!refreshing));
    const urgent = five && week ? five.remainingPercent < week.remainingPercent ? five : week : week ?? five;
    const quotas = (flags.quotaWindow === "primary" ? [week ?? five] : flags.quotaWindow === "urgent" ? [urgent] : [five, week])
      .filter(item => flags.quota && item);
    const quotaLabel = flags.quota && managed && !quotas.length &&
      ["loading", "failed", "unavailable", "reconnect", "noSource", "proxy"].includes(status) ? quotaStatusText(status) : "";
    const realSession = !selection?.isDraft && Boolean(frame?.detail || thread);
    const cacheRate = breakdown?.cacheRate, tpsText = tps && formatTps(tps);
    const cache = flags.cache && (cacheRate != null ? pct(cacheRate) : realSession ? "—" : "");
    const speed = flags.tps && (tpsText || (realSession ? "— tok/s" : ""));
    const percent = flags.context ? context?.usedPercent : null;
    const stale = account?.refreshFailed && !refreshing;
    const next = JSON.stringify([flags.hud, quotas, quotaLabel, speed, cache, percent, flags.quotaMode, stale]);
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
        if (speed) parts.push(part("tps", "", speed));
        if (percent != null) parts.push(part("context", "", pct(percent), percent));
      }
      if (!parts.length) {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", quotaLabel, ...quotas.map(item => `${windowKind(item) === "week" ? "周" : "5h"} ${flags.quotaMode === "used" ? "已用" : "剩余"} ${pct(percentOf(item, flags))}`), flags.hud && speed ? tpsText || "输出速度暂无数据" : "",
        flags.hud && cache ? cacheRate == null ? "缓存命中暂无数据" : `缓存 ${cache}` : "", flags.hud && percent != null ? `上下文已用 ${pct(percent)}` : ""].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
  }
  return { mount, render, layout, isOpen: () => panel.matches(":popover-open"), dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}

return { createComposer };
})();
modules["src/runtime/desktop-client.js"] = (() => {
function desktopClient(page, changed) {
  let key, endpoint, polling, wakePoll, longPoll, probe, stopped = false;
  const waiting = { daemon: "waiting", desktop: "waiting", connection: "disconnected" };
  let state = waiting;
  const abort = new AbortController();
  async function request(path, body, signal) {
    if (!key) throw new Error("请先启用 IrisRail 本机守护");
    const usedKey = key, address = endpoint;
    const method = body === undefined ? "GET" : "POST";
    const lifetime = signal ? AbortSignal.any([abort.signal, signal]) : abort.signal;
    async function send(credential) {
      const reply = await page.fetch(address + "/v1/" + path, { method,
        credentials: "omit", cache: "no-store", redirect: "error", signal: lifetime,
        headers: { "x-irisrail-window": credential, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!reply.ok) {
        const code = (path === "host-privacy" || path === "command") && (await reply.json().catch(() => null))?.error;
        throw Object.assign(new Error(reply.status === 401 ? "窗口授权已过期，正在等待守护续期" :
          "守护请求未完成，请检查本机连接或配额源"), { status: reply.status, code });
      }
      return reply.json();
    }
    try { return await send(usedKey); }
    catch (error) {
      if (!lifetime.aborted && endpoint === address && key && key !== usedKey &&
          (method === "GET" || (path === "view" && error.status === 401))) return send(key);
      throw error;
    }
  }
  function publish(next, currentRequest = false) {
    if (!currentRequest && state.daemon === "ready" && next.revision < state.revision) return;
    const update = ["daemon", "desktop", "revision", "connection", "environmentId", "connectionGeneration", "shellRevision"]
      .some(field => state[field] !== next[field]);
    state = next;
    if (update) changed();
  }
  function waitForPoll() {
    return new Promise(resolve => {
      wakePoll = () => { page.clearTimeout(timer); wakePoll = null; resolve(); };
      const timer = page.setTimeout(wakePoll, 1500);
    });
  }
  async function poll() {
    let rejectedKey;
    while (!stopped) {
      const usedKey = key, address = endpoint, activeProbe = probe;
      longPoll = !activeProbe && state.daemon === "ready" ? new AbortController() : null;
      try {
        const next = await request(longPoll ? `changes?after=${state.revision}` : "status", undefined, longPoll?.signal);
        rejectedKey = null;
        if (!stopped && address === endpoint) publish(next, usedKey === key);
        if (activeProbe) { probe = null; activeProbe.resolve(address === endpoint ? next : null); }
      } catch (error) {
        if (stopped) return;
        if (longPoll?.signal.aborted || (key && key !== usedKey) || (probe && !activeProbe)) continue;
        if (activeProbe) { probe = null; activeProbe.resolve(null); }
        if (error.status === 401 && state.daemon === "ready" && rejectedKey !== usedKey) {
          // A rotation can invalidate admission just before CDP delivers the new key.
          rejectedKey = usedKey;
          await waitForPoll();
          continue;
        }
        if (state.daemon !== "offline") { state = { ...state, daemon: "offline", connection: "disconnected" }; changed(); }
        await waitForPoll();
      }
    }
  }
  function wake() {
    if (!key || stopped) return Promise.resolve(null);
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
    if (rotated) wakePoll?.();
    polling ??= poll();
    return true;
  };
  const symbol = Symbol.for("irisrail.desktop.v2");
  if (page.location.protocol === "t3code:") page[symbol] = receive;
  return {
    status: () => state, request, wake,
    connection(environmentId) {
      if (!key || state.connection !== "connected" || state.environmentId !== environmentId) return null;
      return { environmentId, generation: state.connectionGeneration, view: (ref, signal) => request("view", ref, signal),
        history: (threadId, signal) => request("thread-history", { environmentId, threadId }, signal),
        dispatch: command => request("command", { environmentId, command }) };
    },
    close() { stopped = true; key = null; probe?.resolve(null); abort.abort(); wakePoll?.(); if (page[symbol] === receive) delete page[symbol]; }
  };
}

return { desktopClient };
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

function downloadMarkdown(page, title, messages) {
  const url = page.URL.createObjectURL(new page.Blob([conversationMarkdown(title, messages)], { type: "text/markdown;charset=utf-8" }));
  const link = page.document.createElement("a");
  link.download = titleText(title).replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 100) + ".md";
  link.href = url;
  link.click();
  page.setTimeout(() => page.URL.revokeObjectURL(url), 1000);
}

return { historyMessages, conversationMarkdown, visibleMessages, downloadMarkdown };
})();
modules["src/runtime/index.js"] = (() => {
const { slots, realRows, splitKey, nativeSettings, visibleSettings } = modules["src/adapters/selectors.js"];
const { sameRef, navigateChecked, navigateThread, openProjectDraft, subagentNavigation } = modules["src/adapters/navigation.js"];
const { composerKey, composerRoute, composerSelection, composerState, modelSlug, reasoningEffort } = modules["src/adapters/selection.mjs"];
const { groupExecutionChildren, groupSubagents } = modules["src/adapters/subagents.mjs"];
const { createSnapshotTracker, readLiveDetail } = modules["src/adapters/snapshots.mjs"];
const { sameOriginConnection } = modules["src/adapters/connections.mjs"];
const { activeOrderKey, planReorder, reorderItems, saveFolderOrder } = modules["src/adapters/order.mjs"];
const { isRunning, actionClient, archiveThread, buildCommand } = modules["src/adapters/native-actions.mjs"];
const { archiveInPalette, archiveLabel, extendRowMenus, nativeRowAction, unreadLabel } = modules["src/adapters/native-menu.mjs"];
const { bindHostRowMenu } = modules["src/adapters/host-menu.mjs"];
const { deliverNotification, requestNotificationPermission } = modules["src/adapters/notifications.mjs"];
const { createTpsMeter, createTextTpsMeter, textTokenEstimate, timeMs } = modules["src/adapters/metrics.mjs"];
const { decorateRows, promptDuration, rowDrag, rowTools, sharedClock, sidebarOrdering, subagentDrawers } = modules["src/runtime/rows.js"];
const { element, control, icon, loadValue, shadowHost, boxOf } = modules["src/runtime/controls.js"];
const { attentionRows, canMarkUnread, rowStatus } = modules["src/runtime/attention.js"];
const { notificationTracker } = modules["src/runtime/notifications.js"];
const { createComposer } = modules["src/runtime/composer.js"];
const { createSettings, settingsStore } = modules["src/runtime/settings.js"];
const { localizeShadow, stopTranslations, t } = modules["src/runtime/i18n.js"];
const { desktopClient } = modules["src/runtime/desktop-client.js"];

const { version } = modules["src/version.mjs"];

const { quotaCache, staleQuotas } = modules["src/adapters/quota-cache.mjs"];
const { downloadMarkdown, historyMessages, visibleMessages } = modules["src/adapters/markdown.mjs"];

const rowCss = "li[data-thread-item]:not([inert]):not([inert] *) { container: irisrail-row / inline-size; }\n[inert] [data-irisrail-host=\"subagents\"], [inert] [data-irisrail-host=\"row\"] { display: none; }\nli[data-irisrail-state]:not([inert], [inert] *) > [data-sidebar-row] { position: relative; }\nli[data-irisrail-state]:not([data-irisrail-state=\"idle\"], [inert], [inert] *) > [data-sidebar-row],\nli[data-irisrail-state]:not([data-irisrail-state=\"idle\"], [inert], [inert] *) [data-testid=\"sidebar-row-card\"] {\n  background-image: linear-gradient(90deg, color-mix(in srgb, var(--ir-state) var(--ir-row-tint, 8%), transparent), transparent 72%);\n}\nli[data-irisrail-state]:not([inert], [inert] *) > [data-sidebar-row]::before {\n  content: \"\"; position: absolute; pointer-events: none; z-index: 11; inset: 16% auto 16% 1px;\n  width: 3px; border-radius: 3px; background: var(--ir-state); opacity: .85;\n}\nli:is([data-irisrail-state=\"waiting-approval\"], [data-irisrail-state=\"waiting-input\"]) { --ir-row-tint: 16%; }\nli:is([data-irisrail-state=\"waiting-approval\"], [data-irisrail-state=\"waiting-input\"]):not([inert], [inert] *) > [data-sidebar-row]::before {\n  opacity: 1; box-shadow: 0 0 6px color-mix(in srgb, var(--ir-state) 36%, transparent);\n}\nli[data-irisrail-state=\"idle\"]:not([inert], [inert] *) > [data-sidebar-row]::before { opacity: .25; }\nli[data-irisrail-hide-machine=\"true\"]:not([inert], [inert] *) :is([data-testid=\"sidebar-row-card\"], [data-testid=\"sidebar-row-folder\"], [data-testid=\"sidebar-row-slim\"]) div.mt-0\\.5 > svg.text-icon-muted:first-child:has(+ span.flex-1.truncate) { display: none; }\nli[data-irisrail-hide-machine=\"true\"]:not([inert], [inert] *) :is([data-testid=\"sidebar-row-card\"], [data-testid=\"sidebar-row-folder\"], [data-testid=\"sidebar-row-slim\"]) div.mt-0\\.5 > svg.text-icon-muted:first-child + span.flex-1.truncate { display: none; }\nli[data-irisrail-hide-machine=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] > div:has(> div.mt-0\\.5) { height: auto; }\nli[data-irisrail-compact-card=\"true\"]:not([inert], [inert] *) { contain-intrinsic-size: auto 56px; }\nli[data-irisrail-compact-card=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] > div:has(> div.mt-0\\.5) {\n  display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 6px;\n}\nli[data-irisrail-compact-card=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] > div > :first-child { grid-column: 1 / -1; grid-row: 1; }\nli[data-irisrail-compact-card=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] > div > :nth-child(2) { grid-column: 1; grid-row: 2; min-width: 0; overflow: hidden; }\nli[data-irisrail-compact-card=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] > div > :nth-child(2) .truncate {\n  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;\n}\nli[data-irisrail-compact-card=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] > div > div.mt-0\\.5 {\n  grid-column: 2; grid-row: 2; margin-top: .25rem; align-self: center;\n}\nli[data-irisrail-folder-footer=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-folder\"] { padding-block: 4px; }\nli[data-irisrail-folder-footer=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-folder\"] div.mt-0\\.5 { margin-top: 1px; }\nli:is([data-irisrail-duration], [data-irisrail-hide-timestamp=\"true\"]):not([inert], [inert] *) [data-irisrail-timestamp-slot] > :first-child { display: none; }\nli[data-irisrail-duration]:not([inert], [inert] *) [data-irisrail-timestamp-slot]::before {\n  content: attr(data-irisrail-run-time); font-size: .75rem; line-height: 1; font-variant-numeric: tabular-nums;\n  white-space: nowrap; color: var(--secondary-label, var(--muted-foreground)); align-self: center; pointer-events: none;\n}\nli[data-irisrail-duration]:not([inert], [inert] *) > [data-sidebar-row]:is(:hover, :focus-within) [data-irisrail-timestamp-slot]::before { visibility: hidden; }\nli[data-irisrail-hide-timestamp=\"true\"]:not([inert], [inert] *) > [data-sidebar-row]:not(:hover, :focus-visible, :has(:focus-visible)) [data-irisrail-timestamp-slot] { min-width: 0; }\nul[data-irisrail-ordered] { display: flex; flex-direction: column; }\n.ir-row-drop { position: fixed; z-index: 30; height: 2px; background: var(--primary); border-radius: 2px; pointer-events: none; }\n[data-testid=\"sidebar-row-folder\"] > .contents > .truncate { min-width: 0; flex: 1 1 0%; }\nli[data-thread-item]:not([inert], [inert] *) > [data-sidebar-row] { position: relative; }\n\n:is([data-testid=\"sidebar-row-folder\"], [data-testid=\"sidebar-row-slim\"]) [data-irisrail-host=\"row\"] + span.ml-auto.shrink-0:has(> button:not(:first-child)) { position: relative; }\n:is([data-testid=\"sidebar-row-folder\"], [data-testid=\"sidebar-row-slim\"]) [data-irisrail-host=\"row\"] + span.ml-auto.shrink-0 > button:not(:first-child) {\n  position: absolute; inset-inline-end: 0; inset-block: 0; align-content: center;\n}\n:is([data-testid=\"sidebar-row-folder\"], [data-testid=\"sidebar-row-slim\"]) [data-irisrail-host=\"row\"] + span.ml-auto.shrink-0:has(> button[class~=\"group-any-hover/sidebar-row:static\"]) {\n  padding-inline-end: 28px;\n}\n\nli[data-irisrail-dragging=true] > [data-sidebar-row] { background-color: color-mix(in srgb, var(--primary) 12%, transparent); }\n[data-irisrail-menu] { border-top: 1px solid var(--border, #80808044); padding-top: 3px; margin-top: 3px; }\n[data-irisrail-menu] > button:not([hidden]) { display: block; width: 100%; padding: 5px 8px; border-radius: 5px; font-size: 13px; line-height: 1.4; cursor: pointer; text-align: start; }\n[data-irisrail-menu] > button:is(:hover,:focus-visible) { background: var(--accent, #80808022); }\n:is([data-irisrail-state=\"waiting-approval\"]) { --ir-state: var(--color-amber-500, #f59e0b); }\n:is([data-irisrail-state=\"waiting-input\"]) { --ir-state: var(--color-violet-500, #a855f7); }\n:is([data-irisrail-state=\"running\"]) { --ir-state: var(--color-blue-500, #3b82f6); }\n:is([data-irisrail-state=\"failed\"]) { --ir-state: var(--color-red-500, #ef4444); }\n:is([data-irisrail-state=\"completed-unread\"]) { --ir-state: var(--color-emerald-500, #10b981); }\n:is([data-irisrail-state=\"idle\"]) { --ir-state: var(--muted-foreground); }\n";
const excludedChat = '[data-slot="sidebar-inner"], [data-slot="composer-host"], [data-side-chat-pane], [data-settings-page-scroll], [data-irisrail-host], [inert], input, textarea, [contenteditable]';
const timelineSelector = "[data-timeline-root], [data-chat-message-timeline]";
const folderOrderKey = "irisrail.folderOrder.v1";

let activeRoot = null;

function install(page = window, desktop) {
  const document = page.document;
  if (page.top !== page || page.opener || !document.body) return false;
  const existing = document.getElementById("irisrail-root");
  if (existing && existing === activeRoot && existing.dataset.version === version && (!desktop || existing.dataset.channel === "daemon")) return true;
  if (!document.querySelector("#root") || !document.querySelector(`${slots.sidebar},${slots.composer},${slots.header},[data-settings-page-scroll]`)) return false;
  if (existing) { existing.dispatchEvent(new page.Event("irisrail:dispose")); existing.remove(); }
  const storage = page.localStorage;
  const root = element(document, "div");
  activeRoot = root;
  root.id = "irisrail-root";
  root.dataset.version = version;
  root.dataset.channel = desktop ? "daemon" : "web";
  root.append(element(document, "style", "", rowCss));
  document.body.append(root);
  const frames = new Map(), watches = new Map(), rowFeedback = new Map();
  const connection = id => desktop?.connection(id);
  const connectionGeneration = id => { const link = connection(id); return link ? link.generation ?? true : null; };
  const desktopWindow = !!desktop || page.location.protocol === "t3code:";
  const sameOrigin = sameOriginConnection(page, page.fetch.bind(page), () => { if (!flags.powerSave) refresh(true); }), meter = createTpsMeter();
  const busy = new Set(), textMeter = createTextTpsMeter(), childDetails = new Map();
  const settings = settingsStore(storage), recentQuotas = quotaCache(storage);
  let flags = settings.get();
  localizeShadow(document, flags.lang);
  let threads = new Map(), subagents = new Map(), executionChildren = new Map(), promptDurations = new Map(), childKeys = new Set();
  let lastHref, previousKey, lastRefresh = -Infinity, detailRefreshAt = -Infinity;
  let tps, textTps, officialTurn, officialAt = -Infinity, sampledAt = -Infinity, wheelAt = -Infinity;
  let pendingFrame = 0, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences);
  const subscriptions = new AbortController();
  if (!desktopWindow && !globalThis.chrome?.runtime?.id && !page[Symbol.for("irisrail.navigation.dispose")]) {
    bindHostRowMenu(page, subscriptions.signal);
  }
  const clock = sharedClock(() => {
    render();
    const ref = current(), now = Date.now();
    if (flags.hud && ref?.threadId && !childKeys.has(previousKey) && isRunning(threads.get(previousKey)) && now - detailRefreshAt >= 1500) {
      detailRefreshAt = now;
      void watches.get(ref.environmentId)?.tracker.refreshDetail(ref, connectionGeneration(ref.environmentId));
    }
    if (flags.hud) refresh(false);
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
  function notify(message, undo, dialog) {
    page.clearTimeout(noticeTimer); noticeTimer = undefined;
    undoAction = undo ?? null;
    noticeRemaining = undoAction ? 8000 : 4000;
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
  function selection(route, detail, thread) {
    const data = document.documentElement.dataset.irisrailSelection;
    if (data !== undefined) {
      try {
        const selected = JSON.parse(data), resolved = composerSelection(route, null, detail, thread);
        const matches = route && (route.draftId ? route.draftId === selected?.draftId && !selected?.threadId :
          sameRef(route, selected) && !selected?.draftId);
        if (resolved && matches && typeof selected.environmentId === "string") {
          resolved.environmentId = selected.environmentId;
          if (typeof selected.instanceId === "string") {
            resolved.instanceId = selected.instanceId; resolved.model = modelSlug(selected.model);
            resolved.effort = reasoningEffort({ effort: selected.effort });
          }
          return resolved;
        }
      } catch {}
    }
    return composerSelection(route, composerState(storage), detail, thread);
  }
  const localEnvironment = () => document.documentElement.dataset.irisrailHostEnv || desktop?.status().environmentId || sameOrigin.localEnvironment();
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
  const refreshing = new Set(), refreshFailures = new Set();
  const accountEnvironment = () => current()?.environmentId ?? desktop?.status().environmentId;
  function quotaState(id, selected = selectedModel(current())) {
    if (!desktop) return;
    const status = desktop.status(), frame = frames.get(id), generation = connectionGeneration(id);
    const provider = frame?.config?.providers?.find(item => item.instanceId === selected?.instanceId);
    if (provider?.proxy || provider?.driver === "magpie" || frame?.quotas?.[selected?.instanceId]?.status === "proxy") return "proxy";
    if (status.connection === "reconnect") return "reconnect";
    if (status.daemon === "waiting" || (status.connection === "connecting" && status.environmentId === id)) return "loading";
    if (generation) {
      if (frame?.connectionGeneration !== generation) return "loading";
      if (!Object.hasOwn(frame, "quotas")) return frame.viewStatus === "failed" ? "failed" : "loading";
    } else if (status.daemon === "offline" && status.environmentId === id && id) return "failed";
    return "noSource";
  }
  async function refreshQuota(instanceId) {
    const environmentId = accountEnvironment(), key = JSON.stringify([environmentId, instanceId]);
    if (!instanceId || !desktop || refreshing.has(key)) return;
    refreshing.add(key); refreshFailures.delete(key); render();
    try {
      if (!connection(environmentId)) {
        await desktop.wake?.();
        if (!connection(environmentId)) {
          refreshFailures.add(key); notifyDesktopUnavailable(); return;
        }
      }
      await desktop.request("refresh-quota", { environmentId, instanceId });
      refresh(true);
    } catch (error) { refreshFailures.add(key); notify(error.message); }
    finally { refreshing.delete(key); render(); }
  }
  const center = createSettings(document, settings, {
    status: () => desktop?.status() ?? { daemon: "offline", desktop: "waiting", connection: "disconnected" },
    accounts: () => {
      const id = accountEnvironment();
      const frame = frames.get(id);
      if (desktop) return { state: quotaState(id), list: Object.values(connection(id) && frame?.connectionGeneration === connectionGeneration(id) ?
        frame.quotas ?? {} : {}).map(account => ({ ...account, refreshing: refreshing.has(JSON.stringify([id, account.instanceId])) })) };
      return { state: "noSource", list: (frame?.config?.providers ?? []).map(provider => ({ instanceId: provider.instanceId,
        label: provider.displayName ?? provider.instanceId, refreshable: false,
        status: provider.proxy || provider.driver === "magpie" ? "proxy" : provider.usageLimits?.windows?.length ? "ready" : "noSource" })) };
    },
    refreshQuota, enableNotifications, notify,
    hostConnected: () => desktop?.status().daemon === "ready",
    hostPrivacy: body => desktop.request("host-privacy", body),
    pair: () => desktop.request("pair", { environmentId: current()?.environmentId }),
    source: url => desktop.request("source", { url })
  });
  const hud = createComposer(document, { refreshQuota, notify,
    onOpen: () => render(), settings: button => center.open(button) });
  const ordering = sidebarOrdering(), optimistic = new Map();
  let groups = new Map(), folderOrders = loadValue(storage, folderOrderKey, {});
  const drag = rowDrag(page, sidebar, sortableGroup, reorder);
  const right = subagentNavigation(page, notify);
  const drawers = subagentDrawers(document, right.open, render);
  const tools = rowTools(document, act, drag.start, drawers.toggle);
  const syncMenu = extendRowMenus(page, sidebar, (side, row) => realRows(side).includes(row), row => {
    if (!flags.actions) return [];
    const key = row.dataset.threadItem, thread = threads.get(key), ref = splitKey(key);
    const canUnread = flags.rowUnread && !isRunning(thread) &&
      (connection(ref?.environmentId) ? canMarkUnread(thread, row.dataset.irisrailState) : !desktopWindow);
    return [...(ref ? [["branch", "创建聊天分支"]] : []), ...(canUnread ? [["unread", "标为未读"]] : []),
      ...(flags.exportMarkdown ? [["export", "导出 Markdown"]] : [])];
  }, act, value => t(document, value), subscriptions.signal);

  function layout() {
    const prefs = preferences(), side = sidebar();
    return { boring: prefs.boring || !!side?.querySelector(slots.folder), working: prefs.working || !!side?.querySelector(slots.working) };
  }
  function sortableGroup(row) {
    const group = groups.get(row);
    if (!flags.actions || !flags.order || !row.isConnected || !group || group.rows.length < 2) return null;
    if (group.name.startsWith("folder:")) return group;
    return !optimistic.has(group.name) && group.rows.every(item => connection(splitKey(item.dataset.threadItem)?.environmentId)) ? group : null;
  }
  async function reorder(row, to) {
    const group = sortableGroup(row);
    if (!group) return;
    const ids = group.rows.map(item => item.dataset.threadItem), from = group.rows.indexOf(row);
    const ordered = reorderItems(ids, from, to);
    if (ordered === ids) return;
    const name = group.name;
    if (name.startsWith("folder:")) {
      try {
        const saved = loadValue(storage, folderOrderKey, {});
        const next = { ...saved, [name]: saveFolderOrder(ids, saved[name] ?? [], ordered) };
        storage.setItem(folderOrderKey, JSON.stringify(next));
        folderOrders = next;
        clearNotice();
        render();
      } catch (error) { notify(error.message); }
      return;
    }
    const pinned = name === "pinned";
    const keys = new Map([...threads].filter(([, thread]) => pinned ? thread.pinnedAt : !thread.pinnedAt)
      .map(([key, thread]) => [key, pinned ? thread.pinOrderKey : activeOrderKey(thread)]));
    const changes = planReorder(ids, from, to, keys);
    if (!changes.length) return;
    const environments = new Set(changes.map(change => splitKey(change.id).environmentId));
    const job = { ids: ordered, list: group.list, changes, environments, running: true };
    optimistic.set(name, job);
    render();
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
      } else if (job.changes.some(({ id }) => splitKey(id).environmentId === frame.ref.environmentId &&
        (!threads.has(id) || !!threads.get(id).pinnedAt !== (name === "pinned")))) {
        optimistic.delete(name);
      } else if (job.changes.every(({ id, orderKey }) =>
        threads.get(id)?.[name === "pinned" ? "pinOrderKey" : "activeOrderKey"] === orderKey)) {
        optimistic.delete(name);
      }
    }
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
  function waitConnection(environmentId, timeoutMs = 2000) {
    const ready = connection(environmentId);
    if (ready || !desktop) return Promise.resolve(ready ?? null);
    return new Promise(resolve => {
      const listeners = new AbortController(), { signal } = listeners;
      const done = value => { listeners.abort(); page.clearTimeout(timer); resolve(value ?? null); };
      const check = () => {
        const link = connection(environmentId);
        if (link) done(link);
      };
      const timer = page.setTimeout(() => done(connection(environmentId)), timeoutMs);
      root.addEventListener("irisrail:state", check, { signal });
      subscriptions.signal.addEventListener("abort", () => done(null), { once: true, signal });
      Promise.resolve(desktop.wake?.()).then(status => {
        if (signal.aborted) return;
        if (status?.connection === "disconnected" && status.daemon === "ready" && status.environmentId !== environmentId) done(null);
        else check();
      });
    });
  }
  async function dispatchReliable(ref, type, options) {
    const commandId = page.crypto.randomUUID();
    try { return await dispatch(ref, type, options, commandId); }
    catch (error) {
      if (!desktop || (error?.status !== 401 && connection(ref.environmentId))) throw error;
      if (error?.status === 401 && connection(ref.environmentId)) {
        // Give a rotated credential time to arrive while probing the daemon.
        void desktop.wake?.();
        await new Promise(resolve => {
          const listeners = new AbortController(), { signal } = listeners;
          const done = () => { listeners.abort(); page.clearTimeout(timer); resolve(); };
          const timer = page.setTimeout(done, 600);
          root.addEventListener("irisrail:state", done, { once: true, signal });
          subscriptions.signal.addEventListener("abort", done, { once: true, signal });
        });
      }
      if (!await waitConnection(ref.environmentId)) throw error;
      return dispatch(ref, type, options, commandId);
    }
  }
  function notifyDesktopUnavailable() {
    const status = desktop?.status();
    notify(status?.daemon === "waiting" || status?.connection === "connecting" ?
      "正在重连本机 T3，请稍候再试" : "请先在 IrisRail 设置中连接本机 T3");
  }
  async function forkChat(ref, options, stillWanted) {
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, subscriptions.signal);
    if (!stillWanted()) return false;
    if (!link) throw new Error("请先连接此会话所在的 T3 环境");
    if (link.dispatch) await dispatchReliable(ref, "thread.fork", options);
    else await link.fork(buildCommand("thread.fork", ref.threadId, options));
    return true;
  }
  async function act(action, row, key = row?.dataset.threadItem) {
    if (!flags.actions || (action !== "branch" && (!row?.isConnected || row.closest("[inert]"))) ||
      (action === "archive" && !flags.rowArchive) || (action === "unread" && !flags.rowUnread)) return;
    const ref = splitKey(key), thread = threads.get(key);
    if (!ref || busy.has(key)) return;
    if (action === "export") { await exportThread(ref); return; }
    if (action === "up" || action === "down") {
      const index = groups.get(row)?.rows.indexOf(row);
      if (index !== undefined) await reorder(row, index + (action === "up" ? -1 : 1));
      return;
    }
    busy.add(key);
    render();
    try {
      if (action === "branch") {
        const revision = routeRevision, target = page.crypto.randomUUID();
        if (desktopWindow && !await waitConnection(ref.environmentId)) { notifyDesktopUnavailable(); return; }
        if (!await forkChat(ref, { targetThreadId: target }, () => flags.actions && !disposed)) return;
        clearNotice();
        if (!disposed && revision === routeRevision) {
          try { await navigateChecked(`${ref.environmentId}:${target}`, page, subscriptions.signal); }
          catch { if (!disposed) notify("聊天分支已创建，可从侧栏打开"); }
        }
        return;
      }
      if (action === "unread") {
        if (await waitConnection(ref.environmentId)) {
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
        } else if (desktopWindow) notifyDesktopUnavailable();
        else await nativeAction(row, unreadLabel, "标为未读");
      }
      if (action === "archive") {
        if (desktopWindow && !(await waitConnection(ref.environmentId))) { notifyDesktopUnavailable(); return; }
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
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive, routeRevision: () => routeRevision,
          confirm: title => page.confirm(t(document, `归档「${title}」？`)), href: () => page.location.href, current,
          dispatch: dispatchReliable, undo: undo => { clearNotice(); notify("已归档会话", undo); },
          draft: (target, projectId) => depart(target, projectId, frame), back: () => navigateThread(key, page)
        });
      }
    } catch (error) { notify(error.code === "fork_no_checkpoint" ? "此会话还没有可分支的检查点，请等一轮完成后再试" : error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function mount() { hud.mount(); center.mount(page); }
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
    if (watch.threadId === ref.threadId && watch.instanceId === id && watch.model === selected.model) return;
    const account = visibleFrame(ref)?.quotas?.[id];
    if (watch.pending || !account || ["idle", "unavailable", "unauthenticated", "interactionRequired"].includes(account.status) || account.stale) refresh(true);
  }
  const followup = shadowHost(document, "followup");
  const followupLabel = "在侧边聊天中提问";
  const followupButton = control(document, followupLabel, followupLabel, openFollowup);
  followupButton.prepend(icon(document, "chat"));
  followupButton.classList.add("ir-followup");
  followup.host.hidden = true;
  followup.shadow.append(followupButton); root.append(followup.host);
  let quote, quoteNative, followupBusy, requestedSide, quoteFrame = 0, selectingPointer = false, selectingWithShift = false;
  const quoteMutation = new page.MutationObserver(() => { if (quote) positionQuote(); });
  const quoteResize = new page.ResizeObserver(() => { if (quote) positionQuote(); });
  function mainTimelines() {
    return [...document.querySelectorAll(timelineSelector)].filter(node => !node.closest(excludedChat) && boxOf(node));
  }
  async function exportThread(ref) {
    if (!flags.exportMarkdown || !ref?.threadId || !ref.environmentId) return;
    const title = threads.get(ref.environmentId + ":" + ref.threadId)?.title;
    let history, unavailable;
    try {
      const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(15000)]);
      const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
      if (link?.history) history = historyMessages(await link.history(ref.threadId, signal), ref.threadId);
    } catch (error) { unavailable = error; }
    if (disposed) return;
    if (!history && sameRef(ref, current())) {
      const messages = visibleMessages(mainTimelines());
      if (messages.length) {
        history = { title, messages };
        notify("已导出当前可见消息");
      }
    }
    if (history) downloadMarkdown(page, history.title ?? title, history.messages);
    else notify(unavailable?.message ?? "无法读取此会话的消息");
  }
  function hideFollowup() {
    page.cancelAnimationFrame(quoteFrame); quoteFrame = 0;
    quote = null; quoteResize.disconnect(); quoteMutation.disconnect(); quoteNative = null;
    if (!followup.host.hidden) {
      followup.host.hidden = true;
      followupButton.removeAttribute("style");
    }
  }
  function positionQuote() {
    if (!quote) return;
    const rect = quote.range.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= page.innerHeight) { hideFollowup(); return; }
    const native = [...document.querySelectorAll('button.fixed:has(svg.lucide-quote), button[aria-label*="Cite" i], button[aria-label*="引用"]')]
      .find(node => !node.closest(excludedChat) && boxOf(node) && node.checkVisibility({ checkOpacity: true, visibilityProperty: true }));
    if (native !== quoteNative) {
      quoteResize.disconnect(); quoteMutation.disconnect();
      if (native) {
        quoteResize.observe(native);
        quoteMutation.observe(native, { attributes: true, attributeFilter: ["style"] });
      } else followupButton.removeAttribute("style");
      quoteNative = native;
    }
    if (!native && quote.waitForCite) {
      if (!followup.host.hidden) followup.host.hidden = true;
      return;
    }
    if (followup.host.hidden) followup.host.hidden = false;
    const style = followupButton.style;
    if (native) {
      const box = native.getBoundingClientRect(), css = page.getComputedStyle(native);
      Object.assign(style, { height: box.height + "px", borderRadius: css.borderRadius, zIndex: css.zIndex,
        backdropFilter: css.backdropFilter, background: css.backgroundColor, borderColor: css.borderColor, color: css.color });
      const width = followupButton.offsetWidth;
      style.left = Math.max(4, box.right + width + 8 <= page.innerWidth ? box.right + 4 : box.left - width - 4) + "px";
      style.top = box.top + "px";
    } else {
      const { offsetHeight: height, offsetWidth: width } = followupButton;
      style.left = Math.max(6, Math.min(page.innerWidth - width - 6, (rect.left + rect.right - width) / 2)) + "px";
      style.top = (rect.top >= height + 12 ? rect.top - height - 6 : Math.min(page.innerHeight - height - 6, rect.bottom + 6)) + "px";
    }
  }
  function quoteAllowed(ref) {
    const key = ref?.threadId && ref.environmentId + ":" + ref.threadId, thread = threads.get(key);
    return flags.subagents && thread && !childKeys.has(key) &&
      !["subagent", "side_chat", "workflow_step"].includes(thread.relationshipToParent) && (!!connection(ref.environmentId) || sameOrigin.verified(ref.environmentId));
  }
  function updateFollowup() {
    const ref = current(), selected = page.getSelection();
    if (document.hidden || !quoteAllowed(ref) || !selected?.rangeCount || selected.isCollapsed) { hideFollowup(); return; }
    const range = selected.getRangeAt(0);
    const nodeOf = node => node.nodeType === 1 ? node : node.parentElement;
    const start = nodeOf(range.startContainer), end = nodeOf(range.endContainer);
    const timeline = start?.closest(timelineSelector), thread = threads.get(ref.environmentId + ":" + ref.threadId);
    const hasConversation = thread.latestRunId || thread.latestRunStartedAt || thread.latestUserAuthoredMessageAt ||
      timeline?.querySelector("[data-message-id]");
    if (!hasConversation || !timeline || !timeline.contains(end) || start.closest(excludedChat) || end?.closest(excludedChat) ||
        [...timeline.querySelectorAll(excludedChat)].some(node => range.intersectsNode(node)) || !boxOf(timeline)) { hideFollowup(); return; }
    const text = selected.toString().trim(), length = [...text].length;
    if (length < 2 || length > 1600) { hideFollowup(); return; }
    const box = range.getBoundingClientRect();
    if (!box.width || !box.height || box.bottom <= 0 || box.top >= page.innerHeight) { hideFollowup(); return; }
    const citeSource = start.closest("[data-assistant-citation-source]");
    quote = { text, ref, range: range.cloneRange(), waitForCite: !!citeSource?.contains(end) };
    positionQuote();
  }
  function scheduleFollowup() {
    if (selectingPointer || selectingWithShift || quoteFrame) return;
    quoteFrame = page.requestAnimationFrame(() => { quoteFrame = 0; updateFollowup(); });
  }
  function cancelSelection() {
    selectingPointer = selectingWithShift = false;
    hideFollowup();
  }
  function sidePane(target) {
    return [...document.querySelectorAll("[data-side-chat-pane]")].find(node =>
      node.dataset.sideChatPane === target && !node.closest("[inert]") && boxOf(node));
  }
  async function fillFollowup(ref, target, text) {
    const deadline = Date.now() + 2500;
    while (!disposed && flags.subagents && Date.now() <= deadline && sameRef(ref, current())) {
      const pane = sidePane(target);
      const composer = pane?.querySelector(`[data-workspace-area="composer"], ${slots.composer}`) ?? pane;
      const input = [...(composer?.querySelectorAll('textarea, [contenteditable="true"]') ?? [])].find(node =>
        boxOf(node) && !node.closest("[inert]") && !node.disabled && !node.readOnly);
      if (input) {
        const textarea = input.tagName === "TEXTAREA";
        const existing = (textarea ? input.value : input.textContent).replaceAll("\u200b", "");
        const separator = existing.trim() || input.querySelector('[contenteditable="false"],img')
          ? existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n" : "";
        input.focus();
        const content = text.split(/\r?\n/).map(line => "> " + line).join("\n") + "\n\n";
        if (textarea) {
          const next = existing + separator + content;
          Object.getOwnPropertyDescriptor(page.HTMLTextAreaElement.prototype, "value").set.call(input, next);
          input.setSelectionRange(next.length, next.length);
          input.dispatchEvent(new page.InputEvent("input", { bubbles: true, inputType: "insertText", data: content }));
        } else {
          page.getSelection().selectAllChildren(input);
          page.getSelection().collapseToEnd();
          if (!document.execCommand("insertText", false, separator + content)) notify("无法将引用填入侧栏输入框");
        }
        return;
      }
      await new Promise(resolve => page.setTimeout(resolve, 50));
    }
    if (!disposed && flags.subagents && sameRef(ref, current())) notify("无法将引用填入侧栏输入框");
  }
  async function openFollowup() {
    if (followupBusy || !quote || !sameRef(quote.ref, current()) || !quoteAllowed(quote.ref)) return;
    const { ref, text } = quote;
    hideFollowup();
    page.getSelection().removeAllRanges();
    followupBusy = true;
    try {
      const children = subagents.get(ref.environmentId + ":" + ref.threadId);
      const existing = children?.find(child => child.thread.relationshipToParent === "side_chat" && sidePane(child.thread.id));
      const resumed = existing?.thread.id ?? (requestedSide && sameRef(requestedSide.ref, ref) &&
        sidePane(requestedSide.target) ? requestedSide.target : undefined);
      if (resumed) { await fillFollowup(ref, resumed, text); return; }
      const target = page.crypto.randomUUID();
      const options = { sideChat: true, targetThreadId: target,
        title: [...text.replace(/\s+/gu, " ")].slice(0, 28).join("") };
      if (!await forkChat(ref, options, () => !disposed && flags.subagents && sameRef(ref, current()))) return;
      clearNotice(); refresh(true);
      if (sameRef(ref, current()) && flags.subagents) {
        requestedSide = { ref, target };
        right.open(ref.environmentId, ref.threadId, target, false);
        await fillFollowup(ref, target, text);
      }
    } catch (error) { notify(error.message); }
    finally { followupBusy = false; }
  }
  const childQueue = [];
  let childInFlight = 0;
  function pumpChildren() {
    while (childInFlight < 4 && childQueue.length) {
      const { childKey, entry, ref, threadId, generation } = childQueue.shift();
      if (disposed || childDetails.get(childKey) !== entry || !hud.isOpen() || !sameRef(current(), ref) ||
          connectionGeneration(ref.environmentId) !== generation) {
        if (childDetails.get(childKey) === entry) childDetails.delete(childKey);
        continue;
      }
      childInFlight++;
      const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(10000)]);
      Promise.resolve(connection(ref.environmentId) ?? sameOrigin(ref.environmentId, signal)).then(link => {
        if (link?.environmentId === ref.environmentId) return readLiveDetail(link, { environmentId: ref.environmentId, threadId }, signal);
      }).then(detail => {
        if (detail) { entry.breakdown = detail.breakdown; entry.complete = true; }
        else entry.retryAt = Date.now() + 1500;
      }, () => { entry.retryAt = Date.now() + 1500; }).finally(() => {
        childInFlight--; entry.pending = false;
        pumpChildren();
        if (!disposed && childDetails.get(childKey) === entry && hud.isOpen() && sameRef(current(), ref)) render();
      });
    }
  }
  function syncChildDetails(ref) {
    const key = ref?.threadId && ref.environmentId + ":" + ref.threadId;
    if (!key || !hud.isOpen()) return null;
    const children = executionChildren.get(key);
    if (!children?.length) return null;
    const generation = connectionGeneration(ref.environmentId), now = Date.now();
    let input = 0, cached = 0, total = 0, reported = 0, knownTotal = false, syncing = false;
    for (const { key: childKey, thread } of children) {
      const running = isRunning(thread);
      const signature = JSON.stringify([generation, thread.latestRunId, thread.latestRunCompletedAt, thread.updatedAt]);
      let entry = childDetails.get(childKey);
      if (!entry?.pending && (entry?.signature !== signature || entry.retryAt <= now) &&
          !(entry?.complete && !running && !entry.running && entry.runId === thread.latestRunId &&
            entry.completedAt === thread.latestRunCompletedAt)) {
        entry = { signature, pending: true, running, runId: thread.latestRunId, completedAt: thread.latestRunCompletedAt,
          breakdown: entry?.breakdown };
        childDetails.set(childKey, entry);
        childQueue.push({ childKey, entry, ref, threadId: thread.id, generation });
      }
      syncing ||= entry.pending;
      const usage = entry.breakdown;
      if (!usage) continue;
      reported++; input += usage.input; cached += usage.cached;
      if (usage.total != null) { total += usage.total; knownTotal = true; }
    }
    pumpChildren();
    return { count: children.length, reported, syncing, total: knownTotal ? total : null, cacheRate: input ? 100 * cached / input : null };
  }
  function isCurrentTurn(thread) {
    if (!officialTurn || !thread || !isRunning(thread)) return true;
    const runId = thread.activeRunId ?? thread.latestRunId;
    if (runId && officialTurn.runId) return runId === officialTurn.runId;
    const newer = timeMs(thread.activityRunStartedAt ?? thread.latestRunStartedAt) > timeMs(officialTurn.completedAt);
    return !newer;
  }
  function measureText(ref, key, thread, now) {
    const liveTurn = isCurrentTurn(thread);
    if (!flags.hud || !flags.tps || flags.powerSave || document.hidden || !ref?.threadId || childKeys.has(key) ||
        !isRunning(thread) || (liveTurn && officialTurn?.status && officialTurn.status !== "running")) {
      textMeter.reset(); textTps = null; sampledAt = -Infinity;
      return;
    }
    if (now - sampledAt < 300) return;
    sampledAt = now;
    const timeline = mainTimelines()[0];
    if (!timeline) { textMeter.reset(); textTps = null; return; }
    const walker = document.createTreeWalker(timeline, page.NodeFilter.SHOW_ELEMENT | page.NodeFilter.SHOW_TEXT, node => {
      if (node.nodeType === 3) return page.NodeFilter.FILTER_ACCEPT;
      return node.matches(excludedChat + ", [hidden], [aria-hidden=true], style, script") ?
        page.NodeFilter.FILTER_REJECT : page.NodeFilter.FILTER_SKIP;
    });
    let tokens = 0, node;
    while ((node = walker.nextNode())) tokens += textTokenEstimate(node.data);
    textTps = textMeter.sample(tokens, now, (liveTurn && now - officialAt < 2000) || now - wheelAt < 400);
  }
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    const thread = threads.get(key);
    if (key !== previousKey) {
      hideFollowup();
      previousKey = key; meter.reset(); textMeter.reset();
      tps = textTps = officialTurn = null;
      sampledAt = detailRefreshAt = officialAt = -Infinity;
    }
    if (quote && (!sameRef(quote.ref, ref) || !quoteAllowed(ref))) hideFollowup();
    const visible = visibleFrame(ref), selected = selectedModel(ref, visible);
    const now = Date.now(), side = sidebar();
    measureText(ref, key, thread, now);
    const local = localEnvironment(), waiting = attentionRows(threads, now);
    decorateRows(side, threads, flags, promptDurations, local, !!connection(local), rowFeedback, (key, thread, entry) => {
      const frame = frames.get(splitKey(key)?.environmentId);
      return frame?.shellSource === "live" ? JSON.stringify([frame.connectionGeneration, rowStatus(thread), thread?.status,
        thread?.activeRunId, thread?.latestRunCompletedAt, thread?.lastVisitedAt, thread?.pendingRuntimeRequest,
        entry?.status, entry?.childKey, entry?.request]) : rowFeedback.get(key)?.authority;
    }, new Map(waiting.map(entry => [entry.key, entry])));
    groups = ordering.render(flags.actions && flags.order && composerRoute(page.location.href) ? side : null, threads, layout(), folderOrders,
      (list, name) => optimistic.get(name)?.list === list ? optimistic.get(name) : null);
    drag.validate();
    const env = ref?.environmentId ?? accountEnvironment(), sameConnection = visible?.connectionGeneration === connectionGeneration(env);
    const quotas = sameConnection ? visible?.quotas : staleQuotas(visible?.quotas, !connectionGeneration(env));
    const refreshKey = JSON.stringify([env, selected?.instanceId]), account = quotas?.[selected?.instanceId];
    const hudFrame = desktop ? { ...visible, quotas: account && refreshFailures.has(refreshKey) ?
      { ...quotas, [selected.instanceId]: { ...account, refreshFailed: true, stale: true } } : quotas,
      quotaState: quotaState(env, selected), canRefreshQuota: !!connection(env), canRetryQuota: !!desktop } : visible;
    hud.render(hudFrame,
      selected, isCurrentTurn(thread) && tps && (!tps.estimated || now - officialAt < 2000) ? tps : textTps, flags, !!desktop,
      refreshing.has(JSON.stringify([ref?.environmentId, selected?.instanceId])), thread, syncChildDetails(ref));
    center.sync();
    syncMenu();
    const rows = realRows(side), activeChild = childKeys.has(key) ? key : right.active(ref);
    const childRunning = drawers.render(rows, flags.subagents ? subagents : new Map(), activeChild,
      id => frames.get(id)?.config?.providers, now, flags.subagentExpand);
    tools.render(rows, threads, flags, row => {
      const id = row.dataset.threadItem, paired = connection(splitKey(id)?.environmentId);
      const group = groups.get(row), sortable = sortableGroup(row), index = group?.rows.indexOf(row);
      return { busy: busy.has(id), paired: !!paired, connectFirst: desktopWindow && !paired,
        order: group?.rows.length > 1 && (group.name.startsWith("folder:") ||
          group.rows.every(item => connection(splitKey(item.dataset.threadItem)?.environmentId))),
        canMove: direction => !!sortable && !busy.has(id) && (direction === "up" ? index > 0 : index < group.rows.length - 1) };
    }, drawers.pill);
    clock(!flags.powerSave && !document.hidden && (childRunning ||
      (flags.hud && [...threads.values()].some(isRunning))));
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
    subagents = groupSubagents(complete);
    childKeys = new Set([...subagents.values()].flatMap(children => children.map(child => child.key)));
    executionChildren = groupExecutionChildren(complete);
    for (const child of childDetails.keys()) if (!threads.has(child)) childDetails.delete(child);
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
    notifications.accept(frame, { enabled: flags.notify, background: document.hidden || !document.hasFocus(), nativeMode: preferences().notificationMode });
    reconcileOrder(frame);
    const ref = current();
    if (ref && ref.environmentId === frame.ref.environmentId && ref.threadId === frame.ref.threadId) {
      const key = `${ref.environmentId}:${ref.threadId}`;
      const turn = frame.detail?.turn;
      if (turn?.id !== officialTurn?.id || key !== previousKey) {
        textMeter.reset(); textTps = null; sampledAt = officialAt = -Infinity;
      }
      if (turn?.streamTokens > (officialTurn?.streamTokens ?? 0) && turn.id === officialTurn?.id) officialAt = Date.now();
      officialTurn = turn;
      tps = meter.sample(key, turn);
      if (key !== previousKey) { previousKey = key; detailRefreshAt = -Infinity; }
    }
    render();
    refreshSelection();
  }
  function refresh(force = false) {
    if (disposed || (!force && document.hidden && (!flags.notify || desktop))) return;
    const changed = page.location.href !== lastHref;
    if (changed) {
      routeRevision++; lastHref = page.location.href; drag.cancel();
      document.dispatchEvent(new page.Event("irisrail:read-selection:v1")); render();
    }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), selected = selectedModel(ref), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    if (desktop?.status().environmentId) environments.add(desktop.status().environmentId);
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
      const instanceId = active?.instanceId, model = active?.model, generation = connectionGeneration(id);
      const same = threadId === watch.threadId && instanceId === watch.instanceId && model === watch.model && generation === watch.generation;
      const shellRevision = desktop?.status().environmentId === id ? desktop.status().shellRevision : null;
      const readShell = generation && shellRevision && (generation !== watch.generation || shellRevision !== watch.shellRevision);
      watch.shellRevision = shellRevision;
      if (watch.pending && same) {
        watch.dirty ||= force;
        if (generation && (force || readShell)) void watch.tracker.refreshShell(id, generation);
      } else {
        Object.assign(watch, { threadId, instanceId, model, generation });
        readWatch(watch, { environmentId: id, threadId, instanceId, model }, generation);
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
    if (pendingFrame || mutations?.every(record => root.contains(record.target) || record.target.closest?.("[data-irisrail-host], [data-irisrail-menu]") || (record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.dataset?.irisrailHost)))) return;
    pendingFrame = page.requestAnimationFrame(() => {
      pendingFrame = 0;
      if (disposed) return;
      visibleSettings(document, observedPreferences); mount(); render(); if (quote) positionQuote();
      if (page.location.href !== lastHref) refresh(true);
      else if (!desktop && !flags.powerSave && lastRefresh + 15000 <= Date.now()) refresh(false);
    });
  }
  const observer = new page.MutationObserver(hostChanged);
  const localeObserver = new page.MutationObserver(() => {
    localizeShadow(document, flags.lang);
    if (quote) page.queueMicrotask(positionQuote);
  });
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["data-state", "class", "inert", "data-thread-item", "data-sidebar-row", "data-sidebar-parent", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  const alt = event => setAlt(event.altKey);
  function setAlt(active) { document.documentElement.toggleAttribute("data-irisrail-alt", active); }
  on(page, "keydown", alt, true); on(page, "keyup", alt, true); on(page, "blur", () => setAlt(false));
  on(document, "scroll", hud.layout, true);
  on(document, "wheel", () => { wheelAt = Date.now(); }, true);
  on(page, "pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.composedPath().includes(followup.host)) {
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (quoteNative?.contains(event.target)) return;
    selectingPointer = true;
    hideFollowup();
  }, true);
  on(page, "pointerup", event => {
    if (!event.isPrimary || event.button !== 0 || !selectingPointer) return;
    selectingPointer = false; scheduleFollowup();
  }, true);
  on(page, "pointercancel", cancelSelection, true);
  on(page, "blur", cancelSelection);
  on(page, "keydown", event => {
    if (event.key === "Escape") cancelSelection();
    else if (event.shiftKey && /^(Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down))$/.test(event.key)) {
      selectingWithShift = true; hideFollowup();
    }
  }, true);
  on(page, "keyup", event => {
    if (selectingWithShift && (event.key === "Shift" || !event.shiftKey)) {
      selectingWithShift = false; scheduleFollowup();
    } else if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey)) {
      scheduleFollowup();
    }
  }, true);
  on(document, "selectionchange", () => {
    if (!quote) return;
    const selection = page.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
    if (!range || range.startContainer !== quote.range.startContainer || range.startOffset !== quote.range.startOffset ||
        range.endContainer !== quote.range.endContainer || range.endOffset !== quote.range.endOffset) hideFollowup();
  });
  on(document, "scroll", positionQuote, true);
  on(page, "resize", positionQuote);
  on(page, "resize", () => { mount(); render(); });
  settings.listen(next => {
    flags = next;
    localizeShadow(document, flags.lang);
    if (quote) page.queueMicrotask(positionQuote);
    right.enable(flags.subagents, render);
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
  on(document, "irisrail:notification-error:v1", () => notify("系统提醒暂时无法投递或打开会话"));
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { mount(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => { mount(); refresh(true); });
  on(document, "visibilitychange", () => { if (document.hidden) clock(false); else refresh(true); });
  function dispose() {
    if (activeRoot === root) activeRoot = null;
    disposed = true; clock(false); hideNotice(); observer.disconnect(); localeObserver.disconnect(); stopTranslations(document); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame);
    for (const watch of watches.values()) watch.tracker.stop();
    desktop?.close(); sameOrigin.close?.();
    decorateRows(sidebar(), new Map(), {});
    right.enable(false);
    hideFollowup(); setAlt(false); drag.cancel(); ordering.dispose(); tools.dispose(); drawers.dispose(); hud.dispose(); center.dispose(); root.remove();
  }
  on(root, "irisrail:dispose", dispose);
  on(root, "irisrail:state", () => { render(); refresh(true); });
  on(page, "pagehide", event => { if (event.persisted) clock(false); else dispose(); });
  on(page, "pageshow", () => refresh(true));
  visibleSettings(document, observedPreferences);
  right.enable(flags.subagents, render);
  mount(); render(); refresh(true);
  return true;
}

function boot(page = window) {
  if (page.top !== page || page.opener) return;
  const key = Symbol.for("irisrail.boot.v3");
  if (page[key]) return;
  page[key] = true;
  const desktop = page[Symbol.for("irisrail.isolated.v2")] && desktopClient(page, () =>
    page.document.getElementById("irisrail-root")?.dispatchEvent(new page.Event("irisrail:state")));
  if (install(page, desktop)) return;
  const observer = new page.MutationObserver(() => { if (install(page, desktop)) observer.disconnect(); });
  observer.observe(page.document, { childList: true, subtree: true });
  page.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}

return { install, boot };
})();
modules["src/runtime/index.js"].boot();
})();
