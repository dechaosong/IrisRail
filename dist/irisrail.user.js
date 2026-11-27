// ==UserScript==
// @name         IrisRail
// @namespace    io.github.dechaosong.irisrail
// @version      0.3.0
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

function composerSelection(route, state, detail, thread) {
  if (!route) return null;
  const isDraft = !!route.draftId, key = route.draftId ?? `${route.environmentId}:${route.threadId}`;
  const meta = isDraft && state?.draftThreadsByThreadKey?.[key], draft = state?.draftsByThreadKey?.[key];
  const active = draft?.activeProvider ?? (isDraft ? state?.stickyActiveProvider : null);
  const choice = active && (draft?.modelSelectionByProvider?.[active] ?? (isDraft && state?.stickyModelSelectionByProvider?.[active]));
  const explicit = isDraft || draft?.modelSelectionExplicit === true;
  return { environmentId: route.environmentId ?? meta?.environmentId, projectId: meta?.projectId, isDraft,
    instanceId: explicit && active ? choice?.instanceId ?? active : detail?.providerInstanceId ?? thread?.providerInstanceId,
    model: explicit && active ? choice?.model : detail?.model ?? thread?.model };
}

return { composerKey, composerRoute, composerState, composerSelection };
})();
modules["src/adapters/navigation.js"] = (() => {
const { slots, splitKey, realRows } = modules["src/adapters/selectors.js"];
const { composerRoute } = modules["src/adapters/selection.mjs"];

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
  const row = realRows(page.document.querySelector(slots.sidebar)).find(item => item.dataset.threadItem === key);
  const button = row?.querySelector(slots.button);
  if (button) return button.click();
  if (page.__TSR_ROUTER__?.navigate) {
    return page.__TSR_ROUTER__.navigate({ to: "/$environmentId/$threadId", params: ref });
  }
  const request = new page.CustomEvent("irisrail:navigate:v1", { detail: JSON.stringify(ref), cancelable: true });
  if (page.document.dispatchEvent(request)) throw new Error("T3 路由尚未就绪，请展开会话所在分区");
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

return { routeRef, sameRef, navigateThread, projectDraftButton, openProjectDraft };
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
  if (item.kind === "weekly" || item.windowDurationMins === 10080) return "week";
  if (item.windowDurationMins === 300 || (item.kind === "session" && /5\s*(?:h|hour|小时)/i.test(`${item.id} ${item.label}`))) return "five";
  return null;
}

return { tokenBreakdown, windowKind };
})();
modules["src/adapters/metrics.mjs"] = (() => {
const { tokenBreakdown, windowKind } = modules["src/adapters/usage.mjs"];

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function timeMs(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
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
  const usage = latestUsage ?? provider?.contextUsage;
  const usageTime = timeMs(latestUsage?.updatedAt ?? provider?.updatedAt);
  let compactedAt = -Infinity, compacted = false;
  let usedTokens = count(usage?.usedTokens), cachedInputTokens = count(usage?.cachedInputTokens);
  const maxTokens = count(usage?.maxTokens) || null;
  for (const entry of [...(projection.turnItems ?? []), ...(projection.visibleTurnItems ?? [])]) {
    const item = entry.item ?? entry;
    if (item.type !== "compaction" || item.status !== "completed" || (activeId && item.providerThreadId && item.providerThreadId !== activeId)) continue;
    const at = timeMs(item.completedAt ?? item.updatedAt);
    if (at > compactedAt && (!Number.isFinite(usageTime) || at > usageTime)) {
      compactedAt = at;
      compacted = true;
      usedTokens = count(item.afterTokenCount);
      cachedInputTokens = null;
    }
  }
  const context = usedTokens === null ? null : {
    usedTokens, maxTokens, cachedInputTokens, compacted,
    usedPercent: maxTokens ? Math.min(100, usedTokens * 100 / maxTokens) : null
  };
  const turn = latestTurn && {
    id: latestTurn.id, status: latestTurn.status, startedAt: latestTurn.startedAt, completedAt: latestTurn.completedAt,
    scope: latestTurn.turnTokenUsage?.usageScope, usageStatus: latestTurn.turnTokenUsage?.usageStatus,
    outputTokens: count(latestTurn.turnTokenUsage?.outputTokens),
    streamTokens: count(latestTurn.tokenUsage?.outputTokens), sampleAt: latestTurn.tokenUsage?.updatedAt, reportAt: latestTurn.turnTokenUsage?.updatedAt
  };
  const reports = turns.filter(item => !item.promptDropped && item.turnTokenUsage?.usageScope === "main_agent" &&
    item.turnTokenUsage?.usageStatus === "complete").map(item => item.turnTokenUsage);
  const breakdown = tokenBreakdown(reports) ?? (!compacted && usage ? tokenBreakdown([usage]) : null);
  return { context, turn, breakdown };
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

function subscriptionView(frame, selection, managed = false) {
  const id = selection?.instanceId, model = selection?.model, account = frame?.quotas?.[id];
  const provider = frame?.config?.providers?.find(item => item.instanceId === id);
  if (!id || provider?.proxy || provider?.driver === "magpie" || (managed && !account) ||
      ["proxy", "unverified", "externalUsage", "unauthenticated"].includes(account?.status)) return { account, windows: [] };
  const poolKey = model && (/^(?:claude|gpt)/i.test(model) ? "claude-gpt" : "gemini");
  const pool = account?.pools?.[poolKey] ?? account?.pools?.default;
  const otherPool = poolKey && account?.pools?.[poolKey === "gemini" ? "claude-gpt" : "gemini"];
  const own = (pool?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = quotaWindows(frame?.config, id, model, frame?.custom, !managed && !account);
  const windows = [], kinds = new Set();
  for (const item of [...own, ...external]) {
    const kind = windowKind(item);
    if (kind && kinds.has(kind)) continue;
    if (kind) kinds.add(kind);
    windows.push({ ...item, remainingPercent: item.remainingPercent ?? 100 - item.usedPercent });
  }
  return { account, label: account?.label ?? provider?.displayName ?? id, pool, otherPool, windows,
    five: windows.find(item => windowKind(item) === "five"), week: windows.find(item => windowKind(item) === "week") };
}

return { timeMs, projectionMetrics, createTpsMeter, formatTps, quotaWindows, subscriptionView };
})();
modules["src/adapters/native-menu.mjs"] = (() => {
const { slots } = modules["src/adapters/selectors.js"];

const labels = {
  en: "Archive thread", zh: "归档会话", de: "Thread archivieren", es: "Archivar hilo", fr: "Archiver le fil",
  ja: "スレッドをアーカイブ", ko: "스레드 보관", pt: "Arquivar thread", ru: "Архивировать тред", sv: "Arkivera tråd"
};

function archiveLabel(value) {
  return Object.values(labels).includes(value.trim());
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
    observer.observe(container, { childList: true, subtree: true, characterData: true });
  });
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

return { archiveLabel, paletteBinding, archiveInPalette };
})();
modules["src/adapters/snapshots.mjs"] = (() => {
const { projectionMetrics } = modules["src/adapters/metrics.mjs"];
const { paletteBinding } = modules["src/adapters/native-menu.mjs"];

const databaseName = "t3code:connection-runtime";
const protocolHeader = { "x-t3-orchestration-protocol": "2" };
const versions = { shell: 3, thread: 5, "server-config": 1 };
const threadFields = ["id", "projectId", "title", "providerInstanceId", "status", "activeRunId", "activityRunStatus", "activityRunStartedAt", "latestRunStartedAt", "latestRunCompletedAt", "lastVisitedAt", "createdAt", "archivedAt", "pinnedAt", "pinOrderKey", "activeOrderKey", "settledAt", "unsettledAt", "snoozedUntil"];

function rowData(thread) {
  return {
    ...Object.fromEntries(threadFields.map(field => [field, thread[field]])),
    providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId, model: thread.modelSelection?.model,
    pendingRuntimeRequest: thread.pendingRuntimeRequest && { kind: thread.pendingRuntimeRequest.kind, blocking: thread.pendingRuntimeRequest.blocking }
  };
}

function shellData(snapshot) {
  if (!Array.isArray(snapshot?.threads) || !Number.isSafeInteger(snapshot.snapshotSequence)) return null;
  return { sequence: snapshot.snapshotSequence, threads: snapshot.threads.filter(row => row?.id).map(rowData),
    projects: (snapshot.projects ?? []).map(({ id, workspaceRoot }) => ({ id, workspaceRoot })) };
}

function threadData(snapshot, threadId) {
  if (!threadId || snapshot?.projection?.thread?.id !== threadId) return null;
  const thread = snapshot.projection.thread;
  return {
    sequence: snapshot.snapshotSequence, providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId,
    model: thread.modelSelection?.model, ...projectionMetrics(snapshot.projection)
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
        ...(["apiKey", "customEndpoint"].includes(provider.auth?.type) && { proxy: true }),
        usageLimits: { windows: windows(provider.usageLimits?.windows),
          ...(provider.usageLimits?.checkedAt && { checkedAt: provider.usageLimits.checkedAt }),
          ...(provider.usageLimits?.unavailable && { unavailable: { reason: provider.usageLimits.unavailable.reason } }) }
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
    if (!response.ok) throw new Error(`T3 HTTP ${response.status}`);
    return response.json();
  }
  return {
    descriptor: signal => get("/.well-known/t3/environment", signal),
    shell: (query, signal) => get(`/api/orchestration/shell${query.size ? "?" + query : ""}`, signal),
    detail: (id, signal) => get(`/api/orchestration/threads/${encodeURIComponent(id)}/bounded`, signal)
  };
}

function createSnapshotTracker({ cache = readCache, connectionFor, publish }) {
  let active, controller, stopStream;
  function stop() {
    controller?.abort();
    stopStream?.();
    stopStream = null;
  }
  async function select(ref) {
    stop();
    const previous = active;
    const same = previous?.ref.environmentId === ref.environmentId && previous.ref.threadId === ref.threadId;
    const state = same ? { ...previous, error: null } : { ref, shell: null, detail: null, config: null, shellSource: null, detailSource: null, error: null };
    active = state;
    controller = new AbortController();
    const { signal } = controller;
    const emit = () => { if (!signal.aborted) publish({ ...state }); };
    const fail = (error, field) => {
      if (signal.aborted) return;
      if (field && state[field]) state[`${field}Source`] = "cached";
      state.error = error.message;
      emit();
    };
    if (!same && previous?.ref.environmentId === ref.environmentId && previous.shell) {
      state.shell = previous.shell;
      state.shellSource = "cached";
      state.config = previous.config;
      state.quotas = previous.quotas;
      state.custom = previous.custom;
    }
    let cached = {};
    try { cached = await cache(ref); } catch (error) { fail(error); }
    if (signal.aborted) return;
    for (const field of ["shell", "detail"]) {
      if (cached[field] && (!state[field] || cached[field].sequence >= state[field].sequence)) {
        state[field] = cached[field];
        state[`${field}Source`] = "cached";
      }
    }
    if (cached.config) state.config = cached.config;
    emit();
    try {
      const connection = await connectionFor(ref.environmentId, signal);
      if (signal.aborted || !connection || connection.environmentId !== ref.environmentId) return;
      if (connection.view) {
        const frame = await connection.view(ref, signal);
        if (signal.aborted) return;
        if (frame.shell) { state.shell = frame.shell; state.shellSource = "live"; }
        if (frame.detail) { state.detail = frame.detail; state.detailSource = "live"; }
        if (frame.config) state.config = frame.config;
        state.quotas = frame.quotas;
        state.custom = frame.custom;
        state.error = frame.error ?? null;
        emit();
        return;
      }
      async function shellTask() {
        const query = new URLSearchParams();
        const origin = cached.origin;
        const omissions = {};
        const cacheAge = Date.now() - origin?.snapshotAt;
        if (connection.subscribe && state.shell && cached.shell?.sequence === state.shell.sequence && origin?.serverVersion === connection.version &&
            origin.databaseMigration === connection.migration && cacheAge >= 0 && cacheAge < 12 * 3600000) {
          for (const name of ["omitIdleSubagents", "omitOlderSettled"]) {
            if (origin[name] === true) { query.set(name, "1"); omissions[name] = true; }
          }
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
            emit();
          }
          if (connection.subscribe && state.shell) startStream();
        }
        let generation = 0;
        function startStream() {
          const current = ++generation;
          stopStream = connection.subscribe(state.shell.sequence, event => {
            if (signal.aborted || generation !== current) return;
            if (event.kind === "snapshot-required") {
              generation++;
              stopStream?.();
              stopStream = null;
              state.shellSource = "cached";
              emit();
              const fresh = new URLSearchParams(Object.keys(omissions).map(name => [name, "1"]));
              void load(fresh).catch(error => fail(error, "shell"));
              return;
            }
            if (event.kind === "synchronized") state.shellSource = "live";
            else if (event.kind === "snapshot") {
              const shell = shellData(event.snapshot);
              if (!shell) return;
              state.shell = shell;
            } else if (Number.isSafeInteger(event.sequence) && event.sequence > state.shell.sequence) {
              const threads = state.shell.threads;
              const id = event.thread?.id ?? event.threadId;
              let next = threads;
              if (event.kind === "thread.updated" || event.kind === "thread.removed") {
                next = threads.filter(thread => thread.id !== id);
                if (event.kind === "thread.updated" && event.location === "active") next.push(rowData(event.thread));
              }
              let projects = state.shell.projects;
              if (event.kind === "project.updated" || event.kind === "project.removed") {
                projects = projects.filter(project => project.id !== (event.project?.id ?? event.projectId));
                if (event.project) projects.push({ id: event.project.id, workspaceRoot: event.project.workspaceRoot });
              }
              state.shell = { ...state.shell, sequence: event.sequence, threads: next, projects };
            } else return;
            emit();
          }, error => { if (generation === current) fail(error, "shell"); }, signal, omissions);
        }
        await load(query);
      }
      const tasks = [shellTask().catch(error => fail(error, "shell"))];
      if (ref.threadId) tasks.push(connection.detail(ref.threadId, signal).then(snapshot => {
        if (signal.aborted) return;
        const detail = threadData(snapshot, ref.threadId);
        if (!detail) throw new Error("会话快照与当前路由不匹配");
        state.detail = detail;
        state.detailSource = "live";
        emit();
      }).catch(error => fail(error, "detail")));
      if (connection.config) tasks.push(connection.config(signal).then(config => {
        if (!signal.aborted) { state.config = configData(config); emit(); }
      }));
      await Promise.all(tasks.map(task => task.catch(fail)));
      if (!signal.aborted && connection.limits) {
        const limits = await connection.limits(state.detail, state.config);
        if (!signal.aborted) { Object.assign(state, limits); emit(); }
      }
    } catch (error) { fail(error); }
  }
  return { select, stop };
}

return { databaseName, protocolHeader, shellData, threadData, configData, readCache, httpReader, createSnapshotTracker };
})();
modules["src/adapters/rpc.mjs"] = (() => {
const { configData, protocolHeader } = modules["src/adapters/snapshots.mjs"];
const { paletteBinding } = modules["src/adapters/native-menu.mjs"];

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
            if (frame._tag === "Exit") request.finish(frame.exit?._tag === "Success" ? null : new Error("T3 请求被拒绝"), frame.exit?.value);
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
  function subscribe() {
    if (!changed || closed || stream || Date.now() - lastAttempt < 10000) return;
    lastAttempt = Date.now();
    rpc ??= createRpc({ origin: page.location.origin, fetcher, Socket: page.WebSocket, credentials: "same-origin" });
    stream = rpc.request("subscribeServerConfig", { usageLimitSources: true }, event => {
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
    return { ...reader, environmentId, limits: (detail, cached) => ({ config: live ?? cached }) };
  };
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

function planMove(ids, moved, direction, keys) {
  const from = ids.indexOf(moved);
  const to = from + direction;
  if (Math.abs(direction) !== 1 || from < 0 || to < 0 || to >= ids.length) return [];
  const ordered = ids.slice();
  [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
  const visible = new Set(ordered);
  const reserved = new Set([...keys].filter(([id, key]) => !visible.has(id) && key).map(([, key]) => key));
  const before = ordered[to - 1], after = ordered[to + 1];
  if ((!before || keys.get(before)) && (!after || keys.get(after))) {
    let key = orderKeyBetween(keys.get(before), keys.get(after));
    while (key && reserved.has(key)) key = orderKeyBetween(key, keys.get(after));
    if (key) return [{ id: moved, orderKey: key }];
  }
  const count = ordered.length + reserved.size;
  let width = 2;
  while (26 ** width <= (count + 1) * 2) width++;
  const step = 26 ** width / (count + 1);
  const spread = [];
  for (let index = 1; spread.length < ordered.length; index++) {
    const value = Math.round(index * step);
    const key = digits(value + Number(value % 26 === 0), width);
    if (!reserved.has(key)) spread.push(key);
  }
  return ordered.flatMap((id, index) => keys.get(id) === spread[index] ? [] : [{ id, orderKey: spread[index] }]);
}

return { validOrderKey, orderKeyBetween, activeOrderKey, manualSection, planMove };
})();
modules["src/adapters/native-actions.mjs"] = (() => {
const { validOrderKey } = modules["src/adapters/order.mjs"];
const { sameRef } = modules["src/adapters/navigation.js"];

const reorderTypes = new Set(["thread.pin.reorder", "thread.active.reorder"]);
const actions = new Set(["thread.archive", "thread.unarchive", "thread.pin", ...reorderTypes]);
const liveStates = new Set(["queued", "preparing", "starting", "running", "waiting"]);

function isRunning(thread) {
  return !!thread && (!!thread.activeRunId || liveStates.has(thread.status) || liveStates.has(thread.activityRunStatus));
}

function buildCommand(type, threadId, orderKey, commandId = crypto.randomUUID()) {
  if (!actions.has(type) || typeof threadId !== "string" || !threadId.trim() || typeof commandId !== "string" || !commandId.trim()) throw new Error("不支持的会话操作");
  if ((reorderTypes.has(type) || orderKey !== undefined) && !validOrderKey(orderKey)) throw new Error("无效的 orderKey");
  if (orderKey !== undefined && !reorderTypes.has(type) && type !== "thread.pin") throw new Error("此操作不接受 orderKey");
  return { type, commandId, threadId, ...(orderKey === undefined ? {} : { orderKey }) };
}

function actionClient(connectionFor) {
  return async (ref, type, key) => {
    const connection = connectionFor(ref.environmentId);
    if (!connection?.dispatch || connection.environmentId !== ref.environmentId) throw new Error("请先在 IrisRail 中配对此环境");
    return connection.dispatch(buildCommand(type, ref.threadId, key));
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
modules["src/runtime/controls.js"] = (() => {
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
    sheet.replaceSync(":host {\n  color: var(--foreground); font: 400 13px/1.45 var(--font-sans, system-ui, sans-serif);\n  --ir-line: var(--border); --ir-dim: var(--muted-foreground);\n  --ir-soft: color-mix(in srgb, var(--foreground) 6%, transparent);\n  --ir-glass: color-mix(in srgb, var(--popover) 88%, transparent);\n  --ir-accent: var(--primary); --ir-shadow: color-mix(in srgb, var(--foreground) 15%, transparent);\n}\n*, *::before, *::after { box-sizing: border-box; }\n[hidden], :host([hidden]) { display: none !important; }\nbutton, input { font: inherit; color: inherit; }\nbutton { cursor: pointer; background: transparent; border: 0; padding: 0; }\nbutton:disabled { cursor: default; opacity: .42; }\nbutton:focus-visible, input:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }\nbutton:not(:disabled):hover { background: var(--sidebar-row-hover, var(--ir-soft)); }\n.ir-button { border-radius: 6px; }\n.ir-icon { display: inline-grid; place-items: center; height: 22px; width: 22px; flex: 0 0 22px; color: var(--ir-dim); }\n.ir-icon:hover, .ir-icon[aria-pressed=true] { color: var(--foreground); }\n.ir-icon[aria-pressed=true] svg { fill: currentColor; }\nsvg { display: block; flex: none; }\n:host([data-irisrail-host=hud]) { flex: 0 0 auto; display: inline-flex; align-items: center; min-width: 0; }\n:host([data-collapsed=true]) { display: contents; }\n.ir-hud { display: inline-flex; height: 28px; align-items: center; gap: 6px; padding: 0 6px; border: 0; border-radius: 6px; white-space: nowrap; font-size: 12px; line-height: 1; }\n.ir-hud:hover, .ir-hud[aria-expanded=true] { background: var(--ir-soft); }\n.ir-probe { position: fixed; inset: 0 auto auto 0; width: max-content; visibility: hidden; pointer-events: none; }\n.ir-part { display: inline-flex; align-items: center; gap: 3px; }\n.ir-part[data-part=context] { gap: 4px; }\n.ir-label { font-weight: 450; color: color-mix(in srgb, var(--foreground) 52%, transparent); }\n.ir-part b { font-weight: 600; font-variant-numeric: tabular-nums; color: color-mix(in srgb, var(--foreground) 92%, transparent); }\n[data-warning=low] b { color: #f59e0b; }\n[data-warning=critical] b { color: #ef4444; }\n.ir-part[data-part=tps] .ir-label { display: none; }\n.ir-dot-sep { margin-inline: 2px; opacity: .32; }\n.ir-track { stroke: color-mix(in srgb, var(--foreground) 16%, transparent); }\n.ir-detail, .ir-modal, .ir-row-menu {\n  margin: 0; inset: auto; position: fixed; border: 1px solid var(--ir-line); color: var(--foreground);\n  background: var(--ir-glass); backdrop-filter: blur(18px); box-shadow: 0 10px 36px var(--ir-shadow); border-radius: 14px;\n}\n.ir-detail { width: min(332px, calc(100vw - 16px)); max-height: min(70vh, 560px); padding: 14px; overflow: auto; }\n.ir-detail-head, .ir-metric-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n.ir-detail-head { font-size: 15px; }\n.ir-detail-head strong { margin-inline-end: auto; }\n.ir-detail-head [aria-busy=true] svg { animation: ir-refresh .8s linear infinite; }\n@keyframes ir-refresh { to { transform: rotate(360deg); } }\n.ir-metric-title .ir-button, .ir-account button { padding: 2px 6px; border-radius: 4px; background: var(--ir-soft); font-size: 11px; }\n.ir-quota-line { display: flex; justify-content: space-between; margin-top: 8px; font-variant-numeric: tabular-nums; }\n.ir-other-pool { margin-top: 8px; color: var(--ir-dim); font-size: 11px; }\n.ir-metric-section { padding: 10px 0; border-top: 1px solid var(--ir-line); }\n.ir-detail-head + div { margin-top: 8px; }\n.ir-metric-section:last-child { padding-bottom: 0; }\n.ir-source, .ir-version { border-radius: 100px; padding: 1px 7px; color: var(--ir-dim); background: var(--ir-soft); font-size: 10px; }\n.ir-metric-value { margin-top: 5px; font-weight: 600; font-variant-numeric: tabular-nums; }\n.ir-bar { display: flex; height: 5px; overflow: hidden; background: var(--ir-soft); border-radius: 5px; margin: 6px 0; }\n.ir-bar i { display: block; background: var(--primary); }\n.ir-bar [data-tone=cached] { background: color-mix(in srgb, var(--primary) 45%, var(--background)); }\n.ir-bar [data-tone=low] { background: #f59e0b; }\n.ir-bar [data-tone=critical] { background: #ef4444; }\n.ir-note, .ir-feedback { color: var(--ir-dim); font-size: 11px; }\n.ir-token-grid { display: grid; grid-template-columns: max-content 1fr max-content 1fr; gap: 3px 6px; margin: 8px 0 0; font-size: 11px; }\n.ir-token-grid dt { color: var(--ir-dim); }\n.ir-token-grid dd { text-align: end; margin: 0; font-variant-numeric: tabular-nums; }\n:host([data-irisrail-host=settings]) { display: block; margin-block: 16px; }\n:host([data-irisrail-host=modal]), :host([data-irisrail-host=notices]) { display: contents; }\n.ir-settings { overflow: hidden; border: 1px solid var(--border); border-radius: 14px; background: var(--background); }\n.ir-settings-head { width: 100%; min-height: 54px; display: flex; align-items: center; gap: 9px; text-align: start; padding: 12px 16px; }\n.ir-settings-head > strong { font-size: 17px; font-weight: 700; letter-spacing: -.035em; }\n.ir-settings-head > svg:first-child { height: 26px; width: 26px; stroke: var(--primary); }\n.ir-prism-edge { stroke: color-mix(in srgb, var(--ring) 62%, var(--background)); }\n.ir-preset-name { margin-inline-start: auto; color: var(--ir-dim); font-size: 12px; }\n.ir-settings-head[aria-expanded=false] > svg:last-child, .ir-rail-toggle[aria-expanded=false] > svg:last-child { transform: rotate(-90deg); }\n.ir-settings-body { display: grid; gap: 13px; padding: 0 14px 14px; }\n.ir-pills, .ir-tabs { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 100px; background: var(--ir-soft); }\n.ir-pills button, .ir-tabs button { padding: 4px 9px; border-radius: 100px; font-size: 12px; color: var(--ir-dim); }\n.ir-pills [aria-checked=true], .ir-tabs [aria-selected=true] { color: var(--foreground); background: var(--popover); box-shadow: 0 1px 3px var(--ir-shadow); font-weight: 600; }\n.ir-presets { background: transparent; padding: 0; gap: 6px; }\n.ir-presets button { padding: 4px 11px; border: 1px solid var(--border); }\n.ir-presets [aria-checked=true] { border-color: color-mix(in srgb, var(--primary) 52%, var(--border)); box-shadow: inset 0 0 0 2px var(--ir-soft); }\n.ir-tabs { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); border-radius: 9px; }\n.ir-tabs button { border-radius: 7px; padding: 6px 3px; }\n.ir-group { border: 1px solid var(--ir-line); border-radius: 12px; overflow: hidden; }\n.ir-setting-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 13px 16px; }\n.ir-setting-row + .ir-setting-row { border-top: 1px solid color-mix(in srgb, var(--foreground) 7%, transparent); }\n.ir-setting-label { font-size: 13px; font-weight: 500; }\n.ir-setting-copy { display: grid; flex: 1 1 160px; gap: 2px; }\n.ir-setting-hint { color: var(--ir-dim); font-size: 11px; }\n.ir-accounts { display: grid; flex: 1 1 100%; gap: 5px; font-size: 12px; }\n.ir-account { display: flex; align-items: center; justify-content: space-between; }\n.ir-advanced { border-top: 1px solid var(--ir-line); padding: 10px 16px; }\n.ir-advanced summary { cursor: pointer; }\n.ir-advanced .ir-source-form { margin-top: 8px; }\n.ir-switch { width: 34px; height: 19px; border-radius: 100px; background: color-mix(in srgb, var(--foreground) 20%, var(--background)); padding: 2px; }\n.ir-switch span { display: block; width: 15px; height: 15px; border-radius: 50%; background: var(--background); box-shadow: 0 1px 3px var(--ir-shadow); transition: transform .15s; }\n.ir-switch[aria-checked=true] { background: var(--primary); }\n.ir-switch[aria-checked=true] span { background: var(--primary-foreground,var(--background)); transform: translateX(15px); }\n.ir-source-form input { border: 1px solid var(--border); border-radius: 6px; background: var(--background); padding: 5px 8px; min-width: 0; max-width: 100%; }\n.ir-source-form { display: flex; align-items: center; gap: 6px; flex: 1 1 170px; }\n.ir-source-form input { width: 0; flex: 1; }\n.ir-source-form button, .ir-connect { background: var(--ir-soft); padding: 5px 8px; }\n.ir-feedback:not(:empty) { display: block; padding: 4px 16px 10px; }\n.ir-service-state { color: var(--ir-dim); font-size: 12px; overflow-wrap: anywhere; }\n.ir-service-state::before { content: \"\"; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; background: var(--ir-dim); opacity: .55; }\n.ir-service-state:is([data-state=ready],[data-state=connected])::before { background: var(--primary); opacity: 1; }\n.ir-connect { display: inline-flex; align-items: center; gap: 5px; margin: 0 16px 12px; }\n.ir-modal { inset: 0; margin: auto; padding: 0; width: min(550px, calc(100vw - 24px)); max-height: min(80dvh, 680px); overflow: auto; }\n.ir-modal::backdrop { background: color-mix(in srgb, var(--foreground) 18%, transparent); backdrop-filter: blur(3px); }\n.ir-modal > .ir-icon { position: absolute; inset: 15px 12px auto auto; }\n.ir-modal .ir-settings { border: 0; background: transparent; }\n.ir-modal .ir-settings-head { padding-right: 44px; }\n:host([data-irisrail-host=rail]) { display: block; flex: 0 0 auto; min-height: 0; max-height: 35%; overflow: auto; }\n.ir-rail { margin: 0 8px 4px; padding-block: 2px; border-bottom: 1px solid var(--border); }\n.ir-rail-toggle { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px; }\n.ir-rail-toggle small { color: var(--ir-dim); font-variant-numeric: tabular-nums; }\n.ir-rail-toggle > :last-child { margin-inline-start: auto; color: var(--ir-dim); }\n.ir-stars { margin: 0; padding: 0; list-style: none; }\n.ir-star, .ir-star > :first-child { display: flex; align-items: center; gap: 5px; min-width: 0; }\n.ir-star > :first-child { flex: 1; padding: 4px 6px; text-align: start; }\n.ir-star > .ir-icon { display: none; }\n.ir-star:is(:hover,:focus-within) > .ir-icon { display: inline-grid; }\n.ir-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.ir-time, .ir-elapsed { font-size: 10px; color: var(--ir-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }\n.ir-time { margin-inline-start: auto; }\n.ir-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--ir-state,var(--muted-foreground)); }\n:host([data-irisrail-host=row]) { display: inline-flex; align-items: center; flex: 0 0 auto; }\n.ir-row-actions { display: none; align-items: center; }\n:host-context(li:is(:hover,:focus-within)):host([data-actions=true]) .ir-row-actions { display: inline-flex; }\n:host-context(li:is(:hover,:focus-within)):host([data-actions=true]) .ir-elapsed { display: none; }\n.ir-row-actions [aria-label=\"更多会话操作\"] { display: none; }\n.ir-row-menu { padding: 3px; border-radius: 7px; }\n.ir-row-menu:popover-open { display: flex; }\n@container irisrail-row (max-width: 245px) {\n  .ir-row-actions :is([data-action=up],[data-action=down]) { display: none; }\n  .ir-row-actions:has(:is([data-action=up],[data-action=down]):not([hidden])) [aria-label=\"更多会话操作\"] { display: inline-grid; }\n  .ir-row-menu :is([data-action=star],[data-action=archive]) { display: none; }\n}\n@container irisrail-row (max-width: 170px) {\n  .ir-row-actions [data-action] { display: none; }\n  .ir-row-actions [aria-label=\"更多会话操作\"], .ir-row-menu :is([data-action=star],[data-action=archive]) { display: inline-grid; }\n}\n.ir-notice { position: fixed; z-index: 901; bottom: 16px; left: 50%; transform: translateX(-50%); padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--popover); box-shadow: 0 3px 12px var(--ir-shadow); }\n.ir-notice button { padding: 2px 5px; }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; } }\n:is([data-irisrail-state=\"waiting-approval\"],[data-status=\"waiting-approval\"]) { --ir-state: var(--warning,var(--color-amber-500,var(--primary))); }\n:is([data-irisrail-state=\"waiting-input\"],[data-status=\"waiting-input\"]) { --ir-state: var(--color-violet-500,var(--ring)); }\n:is([data-irisrail-state=\"running\"],[data-status=\"running\"]) { --ir-state: var(--info,var(--color-blue-500,var(--primary))); }\n:is([data-irisrail-state=\"failed\"],[data-status=\"failed\"]) { --ir-state: var(--destructive); }\n:is([data-irisrail-state=\"completed-unread\"],[data-status=\"completed-unread\"]) { --ir-state: var(--success,var(--color-emerald-500,var(--primary))); }\n:is([data-irisrail-state=\"idle\"],[data-status=\"idle\"]) { --ir-state: var(--muted-foreground); }\n");
    sheets.set(document, sheet);
  }
  shadow.adoptedStyleSheets = [sheets.get(document)];
  return { host, shadow };
}

const paths = {
  archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4",
  star: "m12 2.8 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z",
  up: "m6 11 6-6 6 6 M12 5v14", down: "m6 13 6 6 6-6 M12 19V5",
  close: "m6 6 12 12 M18 6 6 18", chevron: "m6 9 6 6 6-6",
  gear: "m9 3 .6-1h4.8l.6 2 2 .9 2-.5 2.3 4-1.4 1.5v2.4l1.4 1.5-2.3 4-2-.5-2 .9-.6 2H9.6l-.6-2-2-.9-2 .5-2.3-4 1.4-1.5v-2.4L2.7 9.4l2.3-4 2 .5 2-.9z M15.2 11.7a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0z",
  more: "M4 12h1 M11.5 12h1 M19 12h1", bolt: "m13 2-9 12h7l-1 8 10-13h-7z",
  refresh: "M20 7v5h-5 M19.4 10a7.5 7.5 0 1 0-.8 6",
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
  if (name === "prism") svg.append(svgNode(document, "path", { d: "m11 17 4-7 6 1-6 10H5", class: "ir-prism-edge" }));
  return svg;
}
function iconButton(document, name, label, run) {
  const button = control(document, "", label, run);
  button.classList.add("ir-icon");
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
  status: "会话状态色条", duration: "显示会话耗时", actions: "悬停快捷归档与收藏", order: "允许上下调整顺序",
  rail: "显示顶部收藏栏", hideLocalMachine: "隐藏本机设备名"
};

const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲"
};

return { element, control, shadowHost, svgNode, icon, iconButton, loadValue, boxOf, featureLabels, statusLabels };
})();
modules["src/runtime/rows.js"] = (() => {
const { realRows, slots } = modules["src/adapters/selectors.js"];
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];
const { shadowHost, element, iconButton } = modules["src/runtime/controls.js"];

const approvals = new Set(["command", "file-read", "file-change", "permission", "mcp-elicitation", "dynamic_tool_call"]);

function rowStatus(thread) {
  if (!thread) return "idle";
  const request = thread.pendingRuntimeRequest;
  if (request && request.blocking !== false) {
    if (approvals.has(request.kind)) return "waiting-approval";
    if (request.kind === "user_input") return "waiting-input";
  }
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.status === "completed" && timeMs(thread.latestRunCompletedAt) > (timeMs(thread.lastVisitedAt) || 0)) return "completed-unread";
  return "idle";
}

function duration(thread, now = Date.now()) {
  if (!thread) return "";
  const running = isRunning(thread);
  const start = timeMs((running && thread.activityRunStartedAt) || thread.latestRunStartedAt);
  const end = running ? now : timeMs(thread.latestRunCompletedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const seconds = Math.floor((end - start) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` :
    `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function setRowAttribute(row, name, value) {
  if (!value) {
    if (row.hasAttribute(name)) row.removeAttribute(name);
  } else if (row.getAttribute(name) !== value) row.setAttribute(name, value);
}

function statusSlot(button) {
  return button?.querySelector(button.dataset.testid === "sidebar-row-card" ? '[class~="group/sidebar-status-slot"]' : "span.ml-auto.shrink-0");
}

function nativeDuration(slot) {
  if (!slot?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const visible = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const elapsed = slot.querySelector('[aria-hidden="true"] .tabular-nums');
  if (elapsed?.textContent.trim() && visible(elapsed)) return true;
  const timed = /\d+\s*(?:分钟|小时|秒钟?|分|[hms]\b|hours?\b|minutes?\b|seconds?\b|mins?\b|secs?\b)/i;
  return [slot, ...slot.querySelectorAll("span")].some(node => visible(node) &&
    [...node.childNodes].some(child => child.nodeType === 3 && timed.test(child.textContent)));
}

function decorateRows(sidebar, threads, flags, now = Date.now(), localEnvironment) {
  for (const row of realRows(sidebar)) {
    const thread = threads.get(row.dataset.threadItem);
    setRowAttribute(row, "data-irisrail-state", flags.status && thread && rowStatus(thread));
    const button = row.querySelector(slots.button);
    const showDuration = flags.duration && (!isRunning(thread) || !nativeDuration(statusSlot(button)));
    setRowAttribute(row, "data-irisrail-duration", showDuration && duration(thread, now));
    setRowAttribute(row, "data-irisrail-hide-machine", flags.hideLocalMachine && localEnvironment &&
      row.dataset.threadItem.startsWith(`${localEnvironment}:`) && button?.dataset.testid === "sidebar-row-card" && "true");
  }
}

function sharedClock(tick, timers = globalThis) {
  let interval = null;
  return active => {
    if (active && interval === null) interval = timers.setInterval(tick, 1000);
    if (!active && interval !== null) { timers.clearInterval(interval); interval = null; }
  };
}

function rowTools(document, act) {
  const entries = new Map();
  function make(row) {
    const { host, shadow } = shadowHost(document, "row");
    const elapsed = element(document, "span", "ir-elapsed"), tools = element(document, "div", "ir-row-actions");
    tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", "会话操作");
    const overflow = element(document, "div", "ir-row-menu"); overflow.popover = "auto"; overflow.setAttribute("role", "group");
    const more = iconButton(document, "more", "更多会话操作", () => {
      if (overflow.matches(":popover-open")) { overflow.hidePopover(); return; }
      overflow.showPopover();
      const box = more.getBoundingClientRect();
      overflow.style.left = `${Math.max(4, box.right - overflow.offsetWidth)}px`; overflow.style.top = `${box.bottom + 2}px`;
      overflow.querySelector("button:not([hidden]):not(:disabled)")?.focus();
    });
    more.setAttribute("aria-haspopup", "true");
    overflow.addEventListener("toggle", () => more.setAttribute("aria-expanded", String(overflow.matches(":popover-open"))));
    const buttons = new Map();
    for (const [name, label] of [["archive", "归档会话"], ["star", "收藏到导轨"], ["up", "原生分区上移"], ["down", "原生分区下移"]]) {
      const makeButton = () => iconButton(document, name, label, () => {
        if (overflow.matches(":popover-open")) overflow.hidePopover();
        void act(name, row);
      });
      const button = makeButton(), compact = makeButton();
      button.dataset.action = compact.dataset.action = name;
      tools.append(button); overflow.append(compact); buttons.set(name, [button, compact]);
    }
    for (const type of ["click", "dblclick", "pointerdown", "keydown", "contextmenu"]) host.addEventListener(type, event => event.stopPropagation());
    tools.append(more);
    shadow.append(elapsed, tools, overflow);
    return { host, elapsed, tools, more, buttons };
  }
  return {
    render(sidebar, threads, flags, options) {
      const rows = realRows(sidebar), visible = new Set(rows);
      for (const [row, entry] of entries) if (!visible.has(row)) { entry.host.remove(); entries.delete(row); }
      for (const row of rows) {
        const button = row.querySelector(slots.button);
        const slot = statusSlot(button);
        const entry = entries.get(row);
        if (!slot || (!flags.duration && !flags.actions)) { entry?.host.remove(); continue; }
        const ui = entry ?? make(row);
        if (!entry) entries.set(row, ui);
        if (slot.previousElementSibling !== ui.host) slot.before(ui.host);
        const key = row.dataset.threadItem, thread = threads.get(key);
        ui.elapsed.textContent = row.dataset.irisrailDuration ?? "";
        ui.host.dataset.actions = String(!!flags.actions);
        const settings = options(row, thread);
        for (const [name, pair] of ui.buttons) for (const item of pair) {
          item.hidden = name === "star" ? !flags.rail : ["up", "down"].includes(name) ? !settings.order : false;
          item.disabled = name === "archive" ? (!thread && !settings.connectFirst) || isRunning(thread) || settings.busy :
            ["up", "down"].includes(name) ? !settings.canMove(name) : false;
          if (name === "star") item.setAttribute("aria-pressed", String(settings.starred));
        }
      }
    },
    dispose() { for (const entry of entries.values()) entry.host.remove(); entries.clear(); }
  };
}

return { rowStatus, duration, decorateRows, sharedClock, rowTools };
})();
modules["src/runtime/rail.js"] = (() => {
const { splitKey } = modules["src/adapters/selectors.js"];
const { duration, rowStatus } = modules["src/runtime/rows.js"];
const { element, control, icon, iconButton, shadowHost, loadValue, statusLabels } = modules["src/runtime/controls.js"];

const starredKey = "irisrail.starred.v1";

function starStore(storage) {
  const read = () => {
    const list = loadValue(storage, starredKey, []);
    return Array.isArray(list) ? list.filter(item => item && splitKey(item.key) && typeof item.title === "string") : [];
  };
  const write = list => storage.setItem(starredKey, JSON.stringify(list));
  return {
    read,
    toggle(key, title) {
      if (!splitKey(key)) return;
      const list = read();
      write(list.some(item => item.key === key) ? list.filter(item => item.key !== key) : [...list, { key, title }]);
    },
    move(key, target) {
      const list = read(), from = list.findIndex(item => item.key === key);
      if (from < 0 || !Number.isInteger(target) || target < 0 || target >= list.length || from === target) return;
      const [entry] = list.splice(from, 1);
      list.splice(target, 0, entry);
      write(list);
    }
  };
}

function createRail(document, { storage, store, jump, update }) {
  const { host, shadow } = shadowHost(document, "rail");
  host.className = "shrink-0";
  const panel = element(document, "section", "ir-rail");
  panel.setAttribute("aria-label", "收藏导轨");
  let expanded;
  const toggle = control(document, "", "展开或折叠收藏导轨", () => {
    expanded = !expanded;
    storage.setItem("irisrail.rail.open.v1", JSON.stringify(expanded));
    update();
  });
  const label = element(document, "strong"), count = element(document, "small");
  toggle.classList.add("ir-rail-toggle");
  toggle.append(icon(document, "star"), label, count, icon(document, "chevron"));
  label.textContent = "收藏";
  const list = element(document, "ol", "ir-stars");
  panel.append(toggle, list);
  shadow.append(panel);
  let signature, dragged;
  const entries = new Map();
  function reorder(key, to) { store.move(key, to); update(); }
  function render(threads, flags, now) {
    const stars = store.read();
    host.hidden = !flags.rail || !stars.length;
    if (host.hidden) return;
    expanded = loadValue(storage, "irisrail.rail.open.v1", false) === true;
    count.textContent = String(stars.length);
    toggle.setAttribute("aria-expanded", String(expanded));
    list.hidden = !expanded;
    const next = JSON.stringify(stars.map(star => star.key));
    if (next !== signature) {
      signature = next;
      const focus = shadow.activeElement;
      const focusKey = focus?.closest?.("[data-star]")?.dataset.star;
      const focusIndex = focusKey ? Array.from(focus.parentElement.children).indexOf(focus) : -1;
      list.replaceChildren();
      entries.clear();
      stars.forEach((star, index) => {
        const item = element(document, "li", "ir-star");
        item.dataset.star = star.key;
        item.draggable = true;
        const open = control(document, "", star.title, () => jump(star.key));
        const dot = element(document, "span", "ir-dot"), title = element(document, "span", "ir-title");
        const elapsed = element(document, "small", "ir-time");
        open.append(dot, title, elapsed);
        const up = iconButton(document, "up", "收藏上移", () => reorder(star.key, index - 1));
        const down = iconButton(document, "down", "收藏下移", () => reorder(star.key, index + 1));
        up.disabled = index === 0;
        down.disabled = index === stars.length - 1;
        const remove = iconButton(document, "close", "移出收藏", () => { store.toggle(star.key, star.title); update(); });
        item.append(open, up, down, remove);
        item.addEventListener("dragstart", event => {
          dragged = star.key;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", "IrisRail");
        });
        item.addEventListener("dragend", () => { dragged = null; });
        item.addEventListener("dragover", event => { if (dragged) event.preventDefault(); });
        item.addEventListener("drop", event => {
          event.preventDefault();
          if (dragged) reorder(dragged, index);
          dragged = null;
        });
        entries.set(star.key, { item, open, dot, title, elapsed });
        list.append(item);
      });
      if (focusKey) entries.get(focusKey)?.item.children[focusIndex]?.focus();
    }
    for (const star of stars) {
      const thread = threads.get(star.key);
      const { open, dot, title, elapsed } = entries.get(star.key);
      const status = rowStatus(thread);
      dot.dataset.status = flags.status && thread ? status : "idle";
      dot.title = thread ? statusLabels[status] : "尚无快照";
      title.textContent = thread?.title ?? star.title;
      open.setAttribute("aria-label", `${title.textContent} · ${dot.title}`);
      elapsed.textContent = flags.duration ? duration(thread, now) : "";
    }
  }
  return {
    render,
    mount(sidebar) {
      const content = sidebar?.querySelector('[data-slot="sidebar-content"]');
      const viewport = content?.closest('[data-slot="scroll-area-viewport"]') ?? content?.querySelector('[data-slot="scroll-area-viewport"]');
      const area = viewport?.parentElement;
      if (!area) { host.remove(); return; }
      if (area.previousElementSibling !== host) area.before(host);
    }, dispose: () => host.remove()
  };
}

return { starredKey, starStore, createRail };
})();
modules["src/runtime/composer.js"] = (() => {
const { element, control, icon, iconButton, svgNode, shadowHost, boxOf } = modules["src/runtime/controls.js"];
const { formatTps, subscriptionView } = modules["src/adapters/metrics.mjs"];
const { windowKind } = modules["src/adapters/usage.mjs"];

const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const compact = value => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}k` : String(value);
const contextCount = value => value < 1000 ? tokens(value) : `${tokens(Math.round(value / 1000))}k`;
const warning = value => value <= 5 ? "critical" : value <= 20 ? "low" : "";
const percentOf = (window, flags) => flags.quotaMode === "used" ? window.usedPercent : window.remainingPercent;
const observed = (at, stale) => {
  if (!at) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  return `${stale ? "上次读数 · " : ""}${minutes ? `${minutes}分前` : "刚刚更新"}`;
};
function resetTime(at, now) {
  const minutes = Math.ceil((Date.parse(at) - now) / 60000);
  if (!Number.isFinite(minutes) || Date.parse(at) <= 0) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}天` : ""}${hours ? `${hours}时` : ""}${days || !(minutes % 60) ? "" : `${minutes % 60}分`}后重置`;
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
  let footer, group, controls, model = {}, parts = [], signature, displayed, timer;
  const watched = new Set();
  const resize = new page.ResizeObserver(() => layout());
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
      if (!panel.matches(":popover-open")) panel.showPopover();
      detail(); positionPanel(); actions.refresh(); gear.focus({ preventScroll: true });
      clearInterval(timer); timer = page.setInterval(() => { detail(); positionPanel(); }, 30000);
    } else {
      if (panel.matches(":popover-open")) panel.hidePopover();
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
  function detail() {
    const { frame, context, breakdown, subscription = {}, tps, flags = {} } = model;
    const { account, windows = [], five, week, pool, otherPool } = subscription;
    content.replaceChildren();
    function section(label, source) {
      const group = element(document, "section", "ir-metric-section");
      const title = element(document, "div", "ir-metric-title"); title.append(element(document, "strong", "", label));
      if (source) title.append(element(document, "small", "ir-source", source));
      group.append(title); content.append(group); return group;
    }
    function bars(group, label, segments) {
      const track = element(document, "div", "ir-bar");
      track.setAttribute("role", "img"); track.setAttribute("aria-label", label);
      for (const [name, width] of segments) {
        if (!(width > 0)) continue;
        const fill = element(document, "i"); fill.dataset.tone = name; fill.style.width = `${Math.min(100, width)}%`; track.append(fill);
      }
      group.append(track);
    }
    if (context || breakdown) {
      const group = section("上下文", frame?.detailSource === "cached" ? "缓存快照" : "会话快照");
      if (context) {
        if (context.usedPercent >= 65) group.firstElementChild.append(control(document, "填入 /compact", "填入 /compact", () => {
          const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
          if (result) actions.notify(result); else open(false);
        }));
        const text = format => `${format(context.usedTokens)}${context.maxTokens ? ` / ${format(context.maxTokens)}` : ""} tokens`;
        const counts = element(document, "div", "ir-metric-value", text(contextCount)); counts.title = text(tokens); group.append(counts);
        if (context.usedPercent != null) {
          const cached = Math.min(context.usedTokens, context.cachedInputTokens ?? 0) * 100 / context.maxTokens;
          bars(group, `上下文已用 ${pct(context.usedPercent)}`, [["input", context.usedPercent - cached], ["cached", cached]]);
        }
      }
      if (breakdown) {
        const grid = element(document, "dl", "ir-token-grid");
        for (const [name, value] of [[breakdown.uncached == null ? "总输入" : "未缓存输入", breakdown.uncached ?? breakdown.input],
          ["缓存读取", breakdown.cached], ["缓存写入", breakdown.written], ["输出", breakdown.output]]) {
          if (value != null) {
            const amount = element(document, "dd", "", compact(value)); amount.title = tokens(value);
            grid.append(element(document, "dt", "", name), amount);
          }
        }
        group.append(grid);
      }
    }
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    if (windows.length || account?.creditsBalance != null || otherPool) {
      const group = section([subscription.label, pool?.label || account?.plan || windows[0]?.source].filter(Boolean).join(" · "),
        observed(account?.checkedAt ?? windows[0]?.checkedAt, account?.stale));
      for (const item of [week, five, ...windows.filter(item => item !== week && item !== five)]) {
        if (!item) continue;
        const percent = percentOf(item, flags), kind = windowKind(item);
        const line = element(document, "div", "ir-quota-line");
        line.dataset.warning = warning(item.remainingPercent);
        line.append(element(document, "span", "", kind === "week" ? "每周限额" : kind === "five" ? "5h 限额" : item.label),
          element(document, "b", "", `${mode} ${pct(percent)}`));
        group.append(line); bars(group, `${mode} ${pct(percent)}`, [[warning(item.remainingPercent) || "quota", percent]]);
        const note = [item.account, item.source, resetTime(item.resetsAt, Date.now())].filter(Boolean).join(" · ");
        if (note) group.append(element(document, "small", "ir-note", note));
      }
      if (account?.creditsBalance != null) {
        const line = element(document, "div", "ir-quota-line");
        const amount = element(document, "b", "", tokens(Math.round(account.creditsBalance))); amount.title = tokens(account.creditsBalance);
        line.append(document.createTextNode("可用点数"), amount); group.append(line);
      }
      if (account?.resetCredits) group.append(element(document, "small", "ir-note", `可重置 ${account.resetCredits} 次`));
      if (otherPool) {
        const items = ["week", "five"].map(key => otherPool.windows.find(item => windowKind(item) === key)).filter(Boolean);
        group.append(element(document, "div", "ir-other-pool", `同账号 · ${otherPool.label}　${items.map(item =>
          `${item.label} ${mode} ${pct(percentOf(item, flags))}`).join(" · ")}`));
      }
    } else if (account?.externalUsage) {
      const group = section(account.label), link = element(document, "a", "", account.externalUsage.label);
      link.href = account.externalUsage.url; link.target = "_blank"; link.rel = "noreferrer"; group.append(link);
    } else if (account && account.status !== "proxy") {
      section(account.label, { loading: "正在读取配额", unauthenticated: "未登录" }[account.status] ?? "额度暂不可用");
    }
    if (flags.tps && tps) section("输出速度", formatTps(tps));
    if (!content.childElementCount) section("用量", frame?.error ?? "等待数据");
  }
  function mount() {
    const match = [...document.querySelectorAll('[data-chat-composer-footer="true"]')].find(node => boxOf(node) && !node.closest("[inert]"));
    group = match?.querySelector('[data-chat-composer-actions="right"]');
    controls = group?.querySelector(':scope > [data-chat-composer-footer-controls="true"]');
    footer = match;
    if (!controls) { open(false); host.remove(); watch([]); return; }
    if (controls.nextElementSibling !== host) controls.after(host);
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
  function render(frame, selection, tps, flags, managed, refreshing) {
    const context = frame?.detail?.context, breakdown = frame?.detail?.breakdown;
    const subscription = subscriptionView(frame, selection, managed), { five, week, account } = subscription;
    model = { frame, selection, context, breakdown, subscription, tps, flags };
    reload.disabled = !account || account.status === "proxy" || refreshing;
    reload.setAttribute("aria-busy", String(!!refreshing));
    const quotas = (flags.quotaWindow === "primary" ? [week ?? five] : [five, week]).filter(item => flags.quota && item);
    const cache = flags.cache && breakdown?.cacheRate != null, speed = flags.tps && tps && formatTps(tps);
    const percent = flags.context ? context?.usedPercent : null;
    const next = JSON.stringify([flags.hud, quotas, speed, cache && pct(breakdown.cacheRate), percent, flags.quotaMode]);
    if (signature !== next) {
      signature = next; parts = [];
      if (flags.hud) {
        for (const item of quotas) {
          const key = windowKind(item), node = part(key, key === "week" ? "周" : "5h", pct(percentOf(item, flags)));
          node.dataset.warning = warning(item.remainingPercent); parts.push(node);
        }
        if (cache) parts.push(part("cache", "缓存", pct(breakdown.cacheRate)));
        if (speed) parts.push(part("tps", "", speed));
        if (percent != null) parts.push(part("context", "", pct(percent), percent));
      }
      if (!parts.length) {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", ...quotas.map(item => `${windowKind(item) === "week" ? "周" : "5h"} ${flags.quotaMode === "used" ? "已用" : "剩余"} ${pct(percentOf(item, flags))}`), speed,
        flags.hud && cache ? `缓存 ${pct(breakdown.cacheRate)}` : "", flags.hud && percent != null ? `上下文已用 ${pct(percent)}` : ""].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
  }
  return { mount, render, layout, dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}

return { createComposer };
})();
modules["src/runtime/settings.js"] = (() => {
const { element, control, icon, iconButton, shadowHost, featureLabels, loadValue } = modules["src/runtime/controls.js"];

const storageKey = "irisrail.settings.v1";
const basic = Object.fromEntries(Object.keys(featureLabels).map(key => [key, true]));
const presets = {
  "完整增强": { ...basic, powerSave: false },
  "专注极简": { ...basic, actions: false, order: false, duration: false, cache: false, tps: false, powerSave: false },
  "静默省电": { ...Object.fromEntries(Object.keys(basic).map(key => [key, false])), rail: true, powerSave: true }
};
function settingsStore(storage) {
  const read = () => {
    const saved = loadValue(storage, storageKey, {}), preset = presets[saved.preset] ?? presets["完整增强"];
    const result = { ...preset, quotaMode: "remaining", quotaWindow: "both" };
    for (const key of [...Object.keys(result), "preset"]) if (Object.hasOwn(saved, key)) result[key] = saved[key];
    if (["fiveBudget", "weekBudget", "tpm"].some(key => Object.hasOwn(saved, key))) storage.setItem(storageKey, JSON.stringify(result));
    return result;
  };
  let value = read();
  const listeners = new Set();
  function publish(next) { value = next; for (const callback of listeners) callback(value); }
  function set(patch) { const next = { ...read(), ...patch }; storage.setItem(storageKey, JSON.stringify(next)); publish(next); }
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
const tabs = ["输入框底部", "会话侧栏", "套餐配额", "本机连接"];
const hints = {
  hud: "在模型选择器旁查看当前会话的用量。", quota: "跟随当前账号与模型，显示套餐的可用额度。", context: "圆环表示本轮上下文已占用的比例。",
  tps: "显示每秒输出的 token 数，流式估算带有 ≈。", cache: "显示累计输入中从缓存读取的比例。",
  status: "用每行左侧的颜色区分运行、等待和完成。", duration: "补充运行计时，完成后显示本轮总耗时。",
  actions: "指向或聚焦会话时显示操作按钮。", order: "在支持手动排序的分区内移动会话。",
  rail: "在侧栏滚动区上方集中查看收藏的会话。", hideLocalMachine: "收起本机卡片的设备图标与名称，远端设备名照常显示。"
};
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "未配置",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示",
  proxy: "代理账号", unverified: "等待账号设置", unauthenticated: "未登录", loading: "正在读取", externalUsage: "请查看官方用量" };

function settingsCard(document, store, actions, prefix) {
  const card = element(document, "section", "ir-settings"), body = element(document, "div", "ir-settings-body");
  const head = control(document, "", "展开或折叠 IrisRail 设置", () => { body.hidden = !body.hidden; head.setAttribute("aria-expanded", String(!body.hidden)); });
  head.className = "ir-settings-head";
  const summary = element(document, "span", "ir-preset-name");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"), element(document, "span", "ir-version", "v0.3.0"), summary, icon(document, "chevron"));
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
  const descriptions = ["选择要看的指标", "调整会话列表", "查看账号与限额", "连接桌面环境"];
  tabBar.buttons.forEach((button, index) => {
    button.id = `${prefix}-tab-${index}`; button.setAttribute("aria-controls", panels[index].id);
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", tabs[index]), element(document, "small", "ir-setting-hint", descriptions[index]));
    button.replaceChildren(copy);
  });
  function select(index) { tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; }); }
  select(0);
  const syncers = [];
  function row(index, label, hint, widget) {
    const line = element(document, "div", "ir-setting-row");
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", label), element(document, "span", "ir-setting-hint", hint));
    line.append(copy, widget); panels[index].append(line);
  }
  for (const [key, label] of Object.entries(featureLabels)) {
    const toggle = control(document, "", label, () => use(key, !store.get()[key]));
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); row(["hud", "quota", "context", "tps", "cache"].includes(key) ? 0 : 1, label, hints[key], toggle);
    syncers.push(flags => toggle.setAttribute("aria-checked", String(flags[key])));
  }
  const mode = choiceGroup(document, "百分比显示方式", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  row(2, "百分比显示方式", "同时应用到底栏和明细。", mode.group); syncers.push(flags => mode.sync(flags.quotaMode));
  const windows = choiceGroup(document, "底部配额窗口", [["both", "5h + 周双显"], ["primary", "仅主窗口"]], value => use("quotaWindow", value));
  row(2, "底部配额窗口", "主窗口优先显示周限额。", windows.group); syncers.push(flags => windows.sync(flags.quotaWindow));
  const accounts = element(document, "div", "ir-accounts");
  row(2, "当前环境账号状态", "按账号查看订阅状态与最近一次额度。", accounts);
  let accountSignature;
  syncers.push(() => {
    const list = actions.accounts(), signature = JSON.stringify(list.map(item => [item.instanceId, item.label, item.status, item.stale, item.refreshing]));
    if (signature === accountSignature) return;
    accountSignature = signature; accounts.replaceChildren();
    if (!list.length) accounts.textContent = "等待本机环境的账号信息";
    for (const account of list) {
      const line = element(document, "div", "ir-account");
      line.append(element(document, "span", "", `${account.label} · ${account.stale ? "上次读数" : stateText[account.status] ?? "等待数据"}`));
      if (account.status !== "proxy") {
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
    ["当前环境连接", "连接后可读取账号额度和执行快捷归档。"], ["自定义配额源", "显示已配置 HTTP 源的读取状态。"]].map(([label, hint]) => {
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
  body.append(preset.group, tabBar.group, ...panels); card.append(head, body);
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
  return { card, sync };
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
    if (column && column.lastElementChild !== embed.host) column.append(embed.host);
    else if (!column && embed.host.isConnected) embed.host.remove();
  }, open(button) { trigger = button; sync(); if (!dialog.open) dialog.showModal(); close.focus(); },
  dispose() { if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); } };
}

return { settingsStore, createSettings };
})();
modules["src/runtime/desktop-client.js"] = (() => {
function desktopClient(page, changed) {
  let key, endpoint, polling, stopped = false;
  let state = { daemon: "offline", desktop: "waiting", connection: "disconnected" };
  const abort = new AbortController();
  async function request(path, body, signal) {
    if (!key) throw new Error("请先启用 IrisRail 本机守护");
    const reply = await page.fetch(endpoint + "/v1/" + path, { method: body === undefined ? "GET" : "POST",
      credentials: "omit", cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([abort.signal, signal]) : abort.signal,
      headers: { "x-irisrail-window": key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!reply.ok) throw new Error(reply.status === 401 ? "窗口授权已过期，正在等待守护续期" : "守护请求未完成，请检查本机连接或配额源");
    return reply.json();
  }
  async function poll() {
    while (!stopped) {
      try {
        const next = await request(state.daemon === "ready" ? `changes?after=${state.revision}` : "status");
        const update = state.daemon !== next.daemon || state.revision !== next.revision;
        state = next;
        if (update) changed();
      } catch {
        if (stopped) return;
        if (state.daemon !== "offline") { state = { ...state, daemon: "offline", connection: "disconnected" }; changed(); }
        await new Promise(resolve => page.setTimeout(resolve, 1500));
      }
    }
  }
  const receive = (address, credential) => {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(address) || typeof credential !== "string") return false;
    endpoint = address; key = credential;
    polling ??= poll();
    return true;
  };
  const symbol = Symbol.for("irisrail.desktop.v2");
  if (page.location.protocol === "t3code:") page[symbol] = receive;
  return {
    status: () => state, request,
    connection(environmentId) {
      if (!key || state.connection !== "connected" || state.environmentId !== environmentId) return null;
      return { environmentId, view: (ref, signal) => request("view", ref, signal),
        dispatch: command => request("command", { environmentId, command }) };
    },
    close() { stopped = true; key = null; abort.abort(); if (page[symbol] === receive) delete page[symbol]; }
  };
}

return { desktopClient };
})();
modules["src/runtime/index.js"] = (() => {
const { slots, realRows, realRow, splitKey, nativeSettings, visibleSettings } = modules["src/adapters/selectors.js"];
const { sameRef, navigateThread, openProjectDraft } = modules["src/adapters/navigation.js"];
const { composerKey, composerRoute, composerSelection, composerState } = modules["src/adapters/selection.mjs"];
const { createSnapshotTracker } = modules["src/adapters/snapshots.mjs"];
const { sameOriginConnection } = modules["src/adapters/connections.mjs"];
const { activeOrderKey, manualSection, planMove } = modules["src/adapters/order.mjs"];
const { isRunning, actionClient, archiveThread } = modules["src/adapters/native-actions.mjs"];
const { archiveInPalette, archiveLabel } = modules["src/adapters/native-menu.mjs"];
const { createTpsMeter } = modules["src/adapters/metrics.mjs"];
const { decorateRows, rowTools, sharedClock } = modules["src/runtime/rows.js"];
const { element, control, shadowHost } = modules["src/runtime/controls.js"];
const { createRail, starStore } = modules["src/runtime/rail.js"];
const { createComposer } = modules["src/runtime/composer.js"];
const { createSettings, settingsStore } = modules["src/runtime/settings.js"];
const { desktopClient } = modules["src/runtime/desktop-client.js"];

const rowCss = "li[data-thread-item]:not([inert]):not([inert] *) { container: irisrail-row / inline-size; }\n[inert] [data-irisrail-host=\"row\"] { display: none; }\nli[data-irisrail-state]:not([inert], [inert] *) { position: relative; }\nli[data-irisrail-state]:not([inert], [inert] *) > [data-sidebar-row],\nli[data-irisrail-state]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] {\n  background-image: linear-gradient(90deg, color-mix(in srgb, var(--ir-state) 8%, transparent), transparent 70%);\n}\nli[data-irisrail-state]:not([inert]):not([inert] *)::before {\n  content: \"\"; position: absolute; pointer-events: none; z-index: 11; inset: 16% auto 16% 1px;\n  width: 2.5px; border-radius: 3px; background: var(--ir-state); opacity: .85;\n}\nli[data-irisrail-state=\"idle\"]::before { opacity: .25; }\nli[data-irisrail-hide-machine=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] div.mt-0\\.5 > svg.text-icon-muted:first-child:has(+ span.flex-1.truncate) { display: none; }\nli[data-irisrail-hide-machine=\"true\"]:not([inert], [inert] *) [data-testid=\"sidebar-row-card\"] div.mt-0\\.5 > svg.text-icon-muted:first-child + span.flex-1.truncate { visibility: hidden; }\n:is([data-irisrail-state=\"waiting-approval\"]) { --ir-state: var(--warning,var(--color-amber-500,var(--primary))); }\n:is([data-irisrail-state=\"waiting-input\"]) { --ir-state: var(--color-violet-500,var(--ring)); }\n:is([data-irisrail-state=\"running\"]) { --ir-state: var(--info,var(--color-blue-500,var(--primary))); }\n:is([data-irisrail-state=\"failed\"]) { --ir-state: var(--destructive); }\n:is([data-irisrail-state=\"completed-unread\"]) { --ir-state: var(--success,var(--color-emerald-500,var(--primary))); }\n:is([data-irisrail-state=\"idle\"]) { --ir-state: var(--muted-foreground); }\n";
const version = "0.3.0";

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
  const frames = new Map(), watches = new Map();
  const connection = id => desktop?.connection(id);
  const desktopWindow = !!desktop || page.location.protocol === "t3code:";
  const sameOrigin = sameOriginConnection(page, page.fetch.bind(page), () => { if (!flags.powerSave) refresh(true); }), meter = createTpsMeter();
  const store = starStore(storage), busy = new Set();
  const settings = settingsStore(storage);
  let flags = settings.get();
  let threads = new Map(), hovered, lastHref, previousKey, tps, lastRefresh = -Infinity;
  let pendingFrame = 0, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences);
  const subscriptions = new AbortController();
  const clock = sharedClock(() => {
    render();
    refresh(false);
  }, page);
  const notices = shadowHost(document, "notices");
  const notice = element(document, "div", "ir-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  notices.shadow.append(notice); root.append(notices.host);
  let undoAction = null;
  function notify(message, undo) {
    if (undo) undoAction = undo;
    const revert = undoAction;
    notice.replaceChildren(document.createTextNode(message));
    if (revert) notice.append(control(document, "撤销", "撤销归档", async event => {
      event.currentTarget.disabled = true;
      try { await revert(); if (undoAction === revert) undoAction = null; notify("已恢复会话"); refresh(true); }
      catch (error) { notify(error.message); }
    }));
    notice.append(control(document, "×", "关闭提示", () => { notice.hidden = true; undoAction = null; }));
    notice.hidden = false;
  }
  const sidebar = () => document.querySelector(slots.sidebar);
  function selection(route, detail, thread) {
    const data = document.documentElement.dataset.irisrailSelection;
    if (data !== undefined) {
      try {
        const selected = JSON.parse(data), resolved = composerSelection(route, null, detail, thread);
        if (resolved && typeof selected?.environmentId === "string" && (route.draftId || selected.environmentId === route.environmentId)) {
          resolved.environmentId = selected.environmentId;
          if (typeof selected.instanceId === "string") {
            resolved.instanceId = selected.instanceId; resolved.model = typeof selected.model === "string" ? selected.model : undefined;
          }
          return resolved;
        }
      } catch {}
    }
    return composerSelection(route, composerState(storage), detail, thread);
  }
  function current() {
    const route = composerRoute(page.location.href);
    if (!route?.draftId) return route;
    const environmentId = selection(route)?.environmentId ?? desktop?.status().environmentId;
    return environmentId ? { environmentId, threadId: null, draftId: route.draftId } : null;
  }
  const dispatch = actionClient(connection);
  const rail = createRail(document, {
    storage, store, update: render,
    jump: key => navigateThread(key, page).catch(error => notify(error.message))
  });
  const refreshing = new Set();
  const accountEnvironment = () => current()?.environmentId ?? desktop?.status().environmentId;
  async function refreshQuota(instanceId) {
    const environmentId = accountEnvironment(), key = JSON.stringify([environmentId, instanceId]);
    if (!instanceId || !connection(environmentId) || refreshing.has(key)) return;
    refreshing.add(key); render();
    try {
      const account = await desktop.request("refresh-quota", { environmentId, instanceId });
      const frame = frames.get(environmentId);
      if (frame && account.instanceId === instanceId) frame.quotas = { ...frame.quotas, [instanceId]: account };
    } catch (error) { notify(error.message); }
    finally { refreshing.delete(key); render(); }
  }
  const center = createSettings(document, settings, {
    status: () => desktop?.status() ?? { daemon: "offline", desktop: "waiting", connection: "disconnected" },
    accounts: () => {
      const id = accountEnvironment();
      return connection(id) ? Object.values(frames.get(id)?.quotas ?? {}).map(account =>
        ({ ...account, refreshing: refreshing.has(JSON.stringify([id, account.instanceId])) })) : [];
    },
    refreshQuota, pair: () => desktop.request("pair", { environmentId: current()?.environmentId }),
    source: url => desktop.request("source", { url })
  });
  const hud = createComposer(document, { refresh: () => refresh(true), refreshQuota, notify, settings: button => center.open(button) });
  const tools = rowTools(document, act);

  function layout() {
    const prefs = preferences(), side = sidebar();
    return { boring: prefs.boring || !!side?.querySelector(slots.folder), working: prefs.working || !!side?.querySelector(slots.working) };
  }
  function section(row, layout) {
    const link = row.querySelector(slots.button);
    const parent = link?.dataset.sidebarParent ?? "";
    if (!link || parent.startsWith("folder:") || link.matches('[data-testid="sidebar-row-folder"]')) return null;
    return manualSection(threads.get(row.dataset.threadItem), { ...layout, shelf: parent.replace(/^shelf:/, "") });
  }
  function movePlan(row, direction) {
    const prefs = layout(), group = section(row, prefs);
    if (!group || !flags.order) return [];
    const ids = realRows(sidebar()).filter(item => section(item, prefs) === group).map(item => item.dataset.threadItem);
    const keys = new Map([...threads].filter(([, thread]) => group === "pinned" ? thread.pinnedAt : !thread.pinnedAt)
      .map(([key, thread]) => [key, group === "pinned" ? thread.pinOrderKey : activeOrderKey(thread)]));
    const changes = planMove(ids, row.dataset.threadItem, direction, keys);
    return changes.map(change => ({ ...change, type: group === "pinned" ? "thread.pin.reorder" : "thread.active.reorder" }));
  }
  function nativeArchive(row) {
    if (desktopWindow) { notify("请先在 IrisRail 设置中连接本机 T3"); return; }
    const button = row.querySelector(slots.button);
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const menuSelector = '[data-context-menu="true"][role="menu"]';
    const old = new Set(document.querySelectorAll(menuSelector));
    button.dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 8 }));
    page.requestAnimationFrame(() => {
      for (const menu of document.querySelectorAll(menuSelector)) {
        if (old.has(menu)) continue;
        const entry = [...menu.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])')]
          .find(item => archiveLabel(item.textContent));
        if (entry) { entry.click(); break; }
      }
    });
  }
  function depart(ref, projectId, frame) {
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
        if (page.location.href === start && routeRevision === revision && openProjectDraft(ref, projectId, page, project, frame?.shell?.threads)) arrived();
        else finish(null);
      };
      const detail = JSON.stringify({ ...ref, projectId });
      document.addEventListener("irisrail:draft-failed:v1", event => { if (event.detail === detail) fallback(); }, { signal: listeners.signal });
      if (!projectId || document.dispatchEvent(new page.CustomEvent("irisrail:open-draft:v1", { detail, cancelable: true }))) fallback();
      else arrived();
    });
  }
  async function act(action, row) {
    if (!row?.isConnected || row.closest("[inert]")) return;
    const key = row.dataset.threadItem, ref = splitKey(key), thread = threads.get(key);
    if (!ref || busy.has(key)) return;
    if (action === "star") {
      store.toggle(key, thread?.title ?? row.querySelector(slots.button)?.getAttribute("aria-label") ?? ref.threadId);
      render();
      return;
    }
    busy.add(key);
    render();
    try {
      if (action === "archive") {
        if (desktopWindow && !connection(ref.environmentId)) { notify("请先在 IrisRail 设置中连接本机 T3"); return; }
        if (!thread || isRunning(thread)) return;
        const frame = frames.get(ref.environmentId);
        if (!connection(ref.environmentId)) {
          if (!sameRef(ref, current())) { nativeArchive(row); return; }
          const revision = routeRevision, outcome = await archiveInPalette(page, frame?.config?.paletteBinding, () =>
            revision === routeRevision && sameRef(ref, current()) && !isRunning(threads.get(key)));
          if (outcome === "unavailable" && row.isConnected) nativeArchive(row);
          else if (outcome === "menu") notify("请在 T3 命令面板中选择归档会话");
          return;
        }
        await archiveThread(ref, {
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive, routeRevision: () => routeRevision,
          confirm: title => page.confirm(`归档「${title}」？`), href: () => page.location.href, current,
          dispatch, undo: undo => notify("已归档会话", undo),
          draft: (target, projectId) => depart(target, projectId, frame), back: () => navigateThread(key, page)
        });
      } else {
        const changes = movePlan(row, action === "up" ? -1 : 1);
        if (changes.some(change => !connection(splitKey(change.id).environmentId))) throw new Error("请先配对本次排序涉及的环境");
        for (const change of changes) await dispatch(splitKey(change.id), change.type, change.orderKey);
      }
    } catch (error) { notify(error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function mount() { rail.mount(sidebar()); hud.mount(); center.mount(page); }
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    if (key !== previousKey) { previousKey = key; meter.reset(); tps = null; }
    const frame = ref && frames.get(ref.environmentId);
    const visible = frame?.ref.threadId === ref?.threadId ? frame : frame && { ...frame, detail: null };
    const selected = selection(composerRoute(page.location.href), visible?.detail, threads.get(key));
    const now = Date.now(), side = sidebar();
    const localId = desktop?.status().connection === "connected" ? desktop.status().environmentId : sameOrigin.localEnvironment();
    decorateRows(side, threads, flags, now, localId);
    rail.render(threads, flags, now);
    hud.render(desktop && !connection(ref?.environmentId) && visible ? { ...visible, quotas: {} } : visible,
      selected, tps, flags, !!desktop, refreshing.has(JSON.stringify([ref?.environmentId, selected?.instanceId])));
    center.sync();
    const starred = new Set(store.read().map(item => item.key)), prefs = layout();
    tools.render(side, threads, flags, row => {
      const id = row.dataset.threadItem, paired = connection(splitKey(id)?.environmentId);
      return { starred: starred.has(id), busy: busy.has(id), connectFirst: desktopWindow && !paired, order: flags.order && section(row, prefs),
        canMove: direction => row === hovered && paired && !busy.has(id) && movePlan(row, direction === "up" ? -1 : 1).length > 0 };
    }, now);
    clock(!flags.powerSave && !document.hidden && [...threads.values()].some(isRunning) && (flags.duration || flags.hud));
  }
  function accept(frame) {
    if (disposed) return;
    frames.set(frame.ref.environmentId, frame);
    threads = new Map([...frames.values()].flatMap(item => (item.shell?.threads ?? []).map(thread => [`${item.ref.environmentId}:${thread.id}`, thread])));
    const ref = current();
    if (ref && ref.environmentId === frame.ref.environmentId && ref.threadId === frame.ref.threadId) {
      const key = `${ref.environmentId}:${ref.threadId}`;
      if (key !== previousKey) { previousKey = key; meter.reset(); }
      tps = meter.sample(key, frame.detail?.turn);
    }
    render();
  }
  function refresh(force = false) {
    if (disposed || (!force && document.hidden)) return;
    const changed = page.location.href !== lastHref;
    if (changed) {
      routeRevision++; lastHref = page.location.href; hovered = null;
      document.dispatchEvent(new page.Event("irisrail:read-selection:v1")); render();
    }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    if (desktop?.status().environmentId) environments.add(desktop.status().environmentId);
    for (const row of realRows(sidebar())) {
      const id = splitKey(row.dataset.threadItem)?.environmentId;
      if (id) environments.add(id);
    }
    for (const star of store.read()) environments.add(splitKey(star.key).environmentId);
    for (const [id, watch] of watches) {
      if (!environments.has(id)) { watch.tracker.stop(); watches.delete(id); frames.delete(id); }
    }
    for (const id of environments) {
      if (!watches.has(id)) watches.set(id, {
        tracker: createSnapshotTracker({ connectionFor: (env, signal) => connection(env) ?? sameOrigin(env, signal), publish: accept })
      });
      const watch = watches.get(id);
      const threadId = ref?.environmentId === id ? ref.threadId : null;
      if (!force && watch.pending && threadId === watch.threadId) continue;
      watch.threadId = threadId;
      const pending = watch.tracker.select({ environmentId: id, threadId });
      watch.pending = pending;
      pending.finally(() => { if (watch.pending === pending) watch.pending = null; });
    }
  }
  function hostChanged(mutations) {
    if (pendingFrame || mutations?.every(record => root.contains(record.target) || record.target.closest?.("[data-irisrail-host]") || (record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.dataset?.irisrailHost)))) return;
    pendingFrame = page.requestAnimationFrame(() => {
      pendingFrame = 0;
      if (disposed) return;
      visibleSettings(document, observedPreferences); mount(); render();
      if (page.location.href !== lastHref) refresh(true);
    });
  }
  const observer = new page.MutationObserver(hostChanged);
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["class", "inert", "data-thread-item", "data-sidebar-row", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  function target(event) {
    const row = realRow(event.target);
    const next = row && sidebar()?.contains(row) ? row : null;
    if (hovered !== next) { hovered = next; render(); }
  }
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  on(document, "pointerover", target);
  on(document, "focusin", target);
  on(document, "pointerout", event => { if (!event.relatedTarget) { hovered = null; render(); } });
  on(document, "scroll", hud.layout, true);
  on(page, "resize", () => { mount(); hud.layout(); });
  settings.listen(next => { flags = next; center.sync(); render(); if (!flags.powerSave) refresh(false); });
  on(page, "storage", event => {
    if (event.key === "t3code:client-settings:v1" || event.key === null) {
      for (const field of Object.keys(observedPreferences)) delete observedPreferences[field];
      visibleSettings(document, observedPreferences);
    }
    settings.reload(); if (event.key === composerKey) { render(); refresh(false); }
  });
  on(document, "irisrail:selection:v1", () => { render(); if (current()?.environmentId && !watches.has(current().environmentId)) refresh(true); });
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { mount(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => { mount(); refresh(true); });
  on(document, "visibilitychange", () => { if (document.hidden) clock(false); else refresh(true); });
  const poll = page.setInterval(() => { if (!flags.powerSave) refresh(false); }, 15000);
  function dispose() {
    if (activeRoot === root) activeRoot = null;
    disposed = true; clock(false); observer.disconnect(); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame); page.clearInterval(poll);
    for (const watch of watches.values()) watch.tracker.stop();
    desktop?.close(); sameOrigin.close?.();
    decorateRows(sidebar(), new Map(), {});
    tools.dispose(); rail.dispose(); hud.dispose(); center.dispose(); root.remove();
  }
  on(root, "irisrail:dispose", dispose);
  on(root, "irisrail:state", () => { center.sync(); refresh(true); });
  on(page, "pagehide", event => { if (event.persisted) clock(false); else dispose(); });
  on(page, "pageshow", () => refresh(true));
  visibleSettings(document, observedPreferences);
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
