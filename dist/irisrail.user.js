// ==UserScript==
// @name         IrisRail
// @namespace    io.github.dechaosong.irisrail
// @version      0.1.0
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

function nativeSettings(storage, observed = {}, desktop = false) {
  try {
    const settings = JSON.parse(storage.getItem("t3code:client-settings:v1")) ?? {};
    return {
      confirmArchive: observed.confirmArchive ?? settings.confirmThreadArchive ?? desktop,
      working: observed.working ?? settings.sidebarWorkingShelfEnabled ?? true,
      boring: observed.boring ?? settings.boringSidebarEnabled ?? false
    };
  } catch {
    return { confirmArchive: true, working: true, boring: false };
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
modules["src/adapters/navigation.js"] = (() => {
const { slots, splitKey, realRows } = modules["src/adapters/selectors.js"];

function routeRef(href) {
  const url = new URL(href);
  const path = url.hash.startsWith("#/") ? url.hash.slice(1).split(/[?#]/)[0] : url.pathname;
  const parts = path.split("/").filter(Boolean);
  if (parts.length !== 2 || ["draft", "settings", "projects", "threads", "linked"].includes(parts[0])) return null;
  try {
    return { environmentId: decodeURIComponent(parts[0]), threadId: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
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
  let path = project?.id === projectId ? project.workspaceRoot?.trim() : null;
  if (path && !/^(?:\/|\\|[A-Za-z]:[\\/])$/.test(path)) path = path.replace(/[\\/]+$/, "");
  if (path && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)) path = path.replaceAll("/", "\\").toLowerCase();
  return path && Array.from(sidebar?.querySelectorAll("button[data-sidebar-action-for]") ?? [])
    .find(item => item.dataset.sidebarActionFor === `folder:${ref.environmentId}:${path}`);
}

function openProjectDraft(ref, projectId, page = window, project) {
  if (!projectId || !sameRef(ref, routeRef(page.location.href))) return false;
  const sidebar = page.document.querySelector(slots.sidebar);
  const projectButton = projectDraftButton(ref, projectId, page, project);
  if (projectButton && !projectButton.disabled) { projectButton.click(); return true; }
  const button = sidebar?.querySelector(slots.newThread);
  const currentRow = realRows(sidebar).find(row => row.dataset.threadItem === `${ref.environmentId}:${ref.threadId}`);
  if (!button || button.disabled || currentRow?.querySelector(slots.button)?.getAttribute("aria-current") !== "page" ||
      !page.document.querySelector(slots.composer)) throw new Error("已归档。当前窗口缺少可核实的原项目草稿入口。");
  button.dispatchEvent(new page.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
  return true;
}

return { routeRef, sameRef, navigateThread, projectDraftButton, openProjectDraft };
})();
modules["src/adapters/metrics.mjs"] = (() => {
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
    streamTokens: count(latestTurn.tokenUsage?.outputTokens), sampleAt: latestTurn.tokenUsage?.updatedAt
  };
  return { context, turn };
}

function createTpmMeter() {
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
        return { value: turn.outputTokens * 60 / seconds, estimated: false };
      }
      if (turn.status !== "running" || (turn.scope && turn.scope !== "main_agent")) { reset(); return null; }
      const tokens = count(turn.outputTokens) ?? count(turn.streamTokens);
      const at = turn.outputTokens != null ? now : timeMs(turn.sampleAt);
      if (tokens === null || !Number.isFinite(at)) { reset(); return null; }
      const next = { identity, tokens, at };
      if (!previous || tokens < previous.tokens || at < previous.at) {
        baseline = previous = next;
        estimate = null;
      } else if (tokens > previous.tokens && at > previous.at) {
        previous = next;
        estimate = { value: (tokens - baseline.tokens) * 60000 / (at - baseline.at), estimated: true };
      }
      return estimate;
    }
  };
}

function quotaWindows(config, providerInstanceId, model) {
  if (!providerInstanceId) return [];
  const provider = config?.providers?.find(item => item.instanceId === providerInstanceId);
  const local = (provider?.usageLimits?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = (config?.usageLimitSources ?? []).flatMap(source => (source.quotaAccounts ?? [])
    .filter(account => account.providerInstanceId === providerInstanceId)
    .flatMap(account => account.windows.map(item => ({ ...item, account: account.label }))));
  return [...local, ...external].filter(item => Number.isFinite(item.usedPercent) && item.usedPercent >= 0 && item.usedPercent <= 100);
}

return { timeMs, projectionMetrics, createTpmMeter, quotaWindows };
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
  doc.activeElement.dispatchEvent(new page.KeyboardEvent("keydown", {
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
    model: thread.modelSelection?.model,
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
  const windows = values => (values ?? []).map(({ id, kind, label, usedPercent, resetsAt, modelIds, windowDurationMins }) =>
    ({ id, kind, label, usedPercent, resetsAt, modelIds, windowDurationMins }));
  return {
    paletteBinding: paletteBinding(config?.keybindings),
    providers: (config?.providers ?? []).map(provider => ({
      instanceId: provider.instanceId, usageLimits: { windows: windows(provider.usageLimits?.windows) }
    })),
    usageLimitSources: (config?.usageLimitSources ?? []).map(source => ({
      quotaAccounts: (source.quotaAccounts ?? []).map(account => ({
        providerInstanceId: account.providerInstanceId, label: account.label, windows: windows(account.windows)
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
    } catch (error) { fail(error); }
  }
  return { select, stop };
}

return { databaseName, protocolHeader, configData, readCache, httpReader, createSnapshotTracker };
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
  options.undo(() => options.dispatch(ref, "thread.unarchive"));
  if (wasOpen && options.href() === href && options.routeRevision?.() === revision) await options.draft(ref, thread.projectId);
  return "archived";
}

return { isRunning, buildCommand, actionClient, archiveThread };
})();
modules["src/adapters/connections.mjs"] = (() => {
const { httpReader, protocolHeader } = modules["src/adapters/snapshots.mjs"];
const { buildCommand } = modules["src/adapters/native-actions.mjs"];

const scopes = ["orchestration:read", "orchestration:operate"];

function pairOrigin(value) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("请输入环境的 HTTPS 源地址；本机回环地址也支持 HTTP");
  }
  return url.origin;
}

function sameOriginConnection(page, fetcher = page.fetch.bind(page)) {
  let identity;
  return async (environmentId, signal) => {
    if (!["https:", "http:"].includes(page.location.protocol)) return null;
    const reader = httpReader(page.location.origin, fetcher);
    if (identity === undefined) {
      const descriptor = await reader.descriptor(signal);
      if (signal.aborted) return null;
      identity = descriptor.environmentId ?? null;
      if (descriptor.orchestrationProtocolVersion !== 2) identity = null;
    }
    return identity === environmentId ? { ...reader, environmentId } : null;
  };
}

async function pairConnection({ origin: input, environmentId, code, fetcher = fetch, Socket = WebSocket }) {
  const origin = pairOrigin(input);
  const descriptor = await httpReader(origin, fetcher, { credentials: "omit" }).descriptor();
  if (!environmentId || descriptor.environmentId !== environmentId || descriptor.orchestrationProtocolVersion !== 2) {
    throw new Error("环境标识或协议版本不匹配");
  }
  const exchange = await fetcher(`${origin}/oauth/token`, {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      subject_token: code, scope: scopes.join(" "), client_label: "IrisRail"
    })
  });
  if (!exchange.ok) throw new Error(`配对失败（HTTP ${exchange.status}）`);
  const grant = await exchange.json();
  const granted = new Set(grant.scope?.split(/\s+/));
  if (grant.token_type !== "Bearer" || !grant.access_token || granted.size !== scopes.length || !scopes.every(scope => granted.has(scope))) {
    throw new Error("配对返回的凭据类型或权限与请求不符");
  }
  const headers = { ...protocolHeader, Authorization: `Bearer ${grant.access_token}` };
  const reader = httpReader(origin, fetcher, { headers, credentials: "omit" });

  async function rpc(tag, payload, signal, onChunk) {
    const response = await fetcher(`${origin}/api/auth/websocket-ticket`, {
      method: "POST", headers, credentials: "omit", redirect: "error", cache: "no-store", signal
    });
    if (!response.ok) throw new Error(`请求独立连接失败（HTTP ${response.status}）`);
    const { ticket } = await response.json();
    if (!ticket) throw new Error("环境未返回连接票据");
    signal?.throwIfAborted();
    const address = new URL("/ws", origin);
    address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
    address.search = new URLSearchParams({ orchestrationProtocol: "2", wsTicket: ticket });
    return new Promise((resolve, reject) => {
      const socket = new Socket(address.href);
      socket.binaryType = "arraybuffer";
      const abort = () => finish(signal.reason ?? new Error("连接已取消"));
      let done = false;
      const deadline = setTimeout(() => finish(new Error("等待 T3 响应超时，请先核对会话状态")), 15000);
      function finish(error, value) {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        signal?.removeEventListener("abort", abort);
        if (socket.readyState < 2) socket.close();
        if (error) reject(error);
        else resolve(value);
      }
      signal?.addEventListener("abort", abort, { once: true });
      socket.onopen = () => socket.send(JSON.stringify({ _tag: "Request", id: 1, tag, payload, headers: [] }));
      socket.onerror = () => finish(new Error("独立连接失败"));
      socket.onclose = () => finish(new Error("连接已关闭，请核对会话状态"));
      socket.onmessage = message => {
        try {
          const frame = JSON.parse(typeof message.data === "string" ? message.data : new TextDecoder().decode(message.data));
          for (const item of Array.isArray(frame) ? frame : [frame]) {
            if (Number(item.requestId) !== 1) continue;
            if (item._tag === "Exit") {
              if (item.exit?._tag !== "Success") finish(new Error("T3 拒绝了请求，请核对权限和当前会话状态"));
              else finish(null, item.exit.value);
            }
            if (item._tag === "Chunk" && onChunk) {
              clearTimeout(deadline);
              for (const value of item.values) onChunk(value);
              if (!done) socket.send(JSON.stringify({ _tag: "Ack", requestId: 1 }));
            }
          }
        } catch { finish(new Error("无法解析 T3 RPC 响应")); }
      };
    });
  }
  return {
    ...reader, environmentId, version: descriptor.serverVersion, migration: descriptor.databaseMigration ?? null,
    config: signal => rpc("server.getConfig", {}, signal),
    dispatch: command => rpc("orchestration.dispatchCommand", buildCommand(command.type, command.threadId, command.orderKey, command.commandId)),
    subscribe(sequence, receive, fail, signal, omissions) {
      const stop = new AbortController();
      const combined = AbortSignal.any([signal, stop.signal]);
      void rpc("orchestration.subscribeShell", { afterSequence: sequence, httpSnapshotFallback: true, ...omissions }, combined, receive)
        .catch(error => { if (!combined.aborted) fail(error); });
      return () => stop.abort();
    }
  };
}

return { pairOrigin, sameOriginConnection, pairConnection };
})();
modules["src/runtime/rows.js"] = (() => {
const { realRows } = modules["src/adapters/selectors.js"];
const { isRunning } = modules["src/adapters/native-actions.mjs"];
const { timeMs } = modules["src/adapters/metrics.mjs"];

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

function decorateRows(sidebar, threads, flags, now = Date.now()) {
  for (const row of realRows(sidebar)) {
    const thread = threads.get(row.dataset.threadItem);
    setRowAttribute(row, "data-irisrail-status", flags.status && thread && rowStatus(thread));
    setRowAttribute(row, "data-irisrail-duration", flags.duration && duration(thread, now));
  }
}

function sharedClock(tick, timers = globalThis) {
  let interval = null;
  return active => {
    if (active && interval === null) interval = timers.setInterval(tick, 1000);
    if (!active && interval !== null) { timers.clearInterval(interval); interval = null; }
  };
}

return { rowStatus, duration, decorateRows, sharedClock };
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

function loadValue(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}

function boxOf(node) {
  if (!node?.isConnected) return null;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? box : null;
}

const featureLabels = {
  status: "侧栏状态色", duration: "会话耗时", actions: "行内操作", order: "原生分区排序",
  rail: "收藏导轨", hud: "输入框仪表条", context: "上下文占用", quota: "额度窗口", tpm: "输出 TPM"
};

const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲"
};

return { element, control, loadValue, boxOf, featureLabels, statusLabels };
})();
modules["src/runtime/rail.js"] = (() => {
const { splitKey } = modules["src/adapters/selectors.js"];
const { duration, rowStatus } = modules["src/runtime/rows.js"];
const { element, control, loadValue, statusLabels } = modules["src/runtime/controls.js"];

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

function createRail(document, root, { storage, store, jump, update }) {
  const panel = element(document, "section", "ir-rail");
  panel.setAttribute("aria-label", "收藏导轨");
  let expanded = loadValue(storage, "irisrail.rail.open.v1", false) === true;
  const toggle = control(document, "", "展开或折叠收藏导轨", () => {
    expanded = !expanded;
    storage.setItem("irisrail.rail.open.v1", JSON.stringify(expanded));
    update();
  });
  const list = element(document, "ol", "ir-stars");
  panel.append(toggle, list);
  root.append(panel);
  let signature, dragged;
  const entries = new Map();
  function reorder(key, to) { store.move(key, to); update(); }
  function render(threads, flags, now) {
    if (!flags.rail) { panel.hidden = true; return; }
    const stars = store.read();
    toggle.textContent = `${expanded ? "▾" : "▸"}  ★  收藏  ${stars.length}`;
    toggle.setAttribute("aria-expanded", String(expanded));
    list.hidden = !expanded;
    const next = JSON.stringify(stars.map(star => star.key));
    if (next !== signature) {
      signature = next;
      const focus = document.activeElement;
      const focusKey = focus?.closest?.("[data-star]")?.dataset.star;
      const focusIndex = focusKey ? Array.from(focus.parentElement.children).indexOf(focus) : -1;
      list.replaceChildren();
      entries.clear();
      if (!stars.length) list.append(element(document, "li", "ir-empty", "在会话行上点 ★ 即可收藏"));
      stars.forEach((star, index) => {
        const item = element(document, "li", "ir-star");
        item.dataset.star = star.key;
        item.draggable = true;
        const open = control(document, "", star.title, () => jump(star.key));
        const dot = element(document, "span", "ir-dot"), title = element(document, "span", "ir-title");
        const elapsed = element(document, "small", "ir-time");
        open.append(dot, title, elapsed);
        const up = control(document, "↑", "收藏上移", () => reorder(star.key, index - 1));
        const down = control(document, "↓", "收藏下移", () => reorder(star.key, index + 1));
        up.disabled = index === 0;
        down.disabled = index === stars.length - 1;
        const remove = control(document, "×", "移出收藏", () => { store.toggle(star.key, star.title); update(); });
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
    position(box, enabled, page) {
      panel.hidden = !box || !enabled || box.right <= 0 || box.left >= page.innerWidth;
      if (panel.hidden) return;
      panel.style.left = `${Math.max(0, box.left) + 8}px`;
      panel.style.width = `${Math.max(0, Math.min(box.width, page.innerWidth) - 16)}px`;
      panel.style.bottom = `${Math.max(0, page.innerHeight - box.bottom) + 6}px`;
    }
  };
}

return { starredKey, starStore, createRail };
})();
modules["src/runtime/composer.js"] = (() => {
const { element, control, featureLabels } = modules["src/runtime/controls.js"];
const { quotaWindows } = modules["src/adapters/metrics.mjs"];

function resetIn(value, now) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.ceil((time - now) / 60000));
  if (!minutes) return "待刷新";
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}天${Math.floor(minutes % 1440 / 60)}时`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}时${minutes % 60}分` : `${minutes}分`;
}

const tokenText = value => value == null ? "—" : value.toLocaleString("zh-CN");
const percentText = value => value == null ? "—" : `${Number(value.toFixed(1))}%`;
const fiveHours = item => item.kind === "session" && (item.windowDurationMins === 300 || /5\s*(?:h|hour|小时)/i.test(`${item.id} ${item.label}`));

function countdown(document, value, now) {
  const remaining = Date.parse(value) - now;
  if (!Number.isFinite(remaining)) return null;
  const time = element(document, "time", "ir-reset", resetIn(value, now));
  time.dateTime = value;
  time.title = `重置时间 ${value}`;
  time.setAttribute("aria-label", time.title);
  const minutes = Math.ceil(remaining / 60000);
  if (minutes > 0) {
    time.dataset.countdown = "";
    time.style.setProperty("--ir-start", String(minutes));
    time.style.animationDuration = `${minutes * 60}s`;
    time.style.animationDelay = `${remaining - minutes * 60000}ms`;
    time.style.animationTimingFunction = `steps(${minutes}, end)`;
  }
  return time;
}

function createComposer(document, root, actions) {
  const bar = element(document, "section", "ir-hud");
  bar.setAttribute("aria-label", "IrisRail 输入框仪表条");
  const summary = control(document, "", "打开用量明细", () => expand(panel.hidden));
  const tube = element(document, "span", "ir-tube"), fill = element(document, "i");
  tube.append(fill);
  const context = element(document, "span"), quota = element(document, "span"), rate = element(document, "span");
  summary.append(tube, context, quota, rate);
  const gear = control(document, "⚙", "IrisRail 设置", () => expand(panel.hidden));
  const panel = element(document, "section", "ir-panel");
  panel.setAttribute("aria-label", "用量明细与设置");
  panel.hidden = true;
  function expand(open) {
    panel.hidden = !open;
    gear.setAttribute("aria-expanded", String(open));
    summary.setAttribute("aria-expanded", String(open));
    if (open) actions.refresh();
  }
  const heading = element(document, "header");
  heading.append(element(document, "strong", "", "IrisRail"), control(document, "×", "关闭设置", () => expand(false)));
  const details = element(document, "div", "ir-details");
  const settings = element(document, "fieldset");
  settings.append(element(document, "legend", "", "显示与操作"));
  const checkboxes = new Map();
  for (const [key, label] of Object.entries(featureLabels)) {
    const text = element(document, "label");
    const input = element(document, "input");
    input.type = "checkbox";
    input.addEventListener("change", () => actions.set(key, input.checked));
    text.append(input, document.createTextNode(label));
    settings.append(text);
    checkboxes.set(key, input);
  }
  const pairing = element(document, "details", "ir-pair");
  pairing.append(element(document, "summary", "", "环境配对"));
  const form = element(document, "form");
  const environment = element(document, "output");
  const origin = element(document, "input"), code = element(document, "input");
  origin.type = "url"; origin.required = true; origin.placeholder = "https://example.com";
  code.type = "password"; code.required = true; code.autocomplete = "off";
  const originLabel = element(document, "label", "", "T3 服务地址"), codeLabel = element(document, "label", "", "IrisRail 专用配对码");
  originLabel.append(origin);
  codeLabel.append(code);
  const submit = element(document, "button", "ir-button", "连接当前环境");
  submit.type = "submit";
  const disconnect = control(document, "断开配对", "断开当前环境的 IrisRail 连接", actions.disconnect);
  form.append(environment, originLabel, codeLabel, submit, disconnect);
  pairing.append(form);
  let selectedEnvironment, quotaSignature, connecting = false;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const secret = code.value;
    code.value = "";
    connecting = submit.disabled = true;
    try { await actions.pair(origin.value, secret, selectedEnvironment); }
    catch (error) { actions.notify(error.message); }
    finally { connecting = false; submit.disabled = !selectedEnvironment; }
  });
  panel.append(heading, details, settings, pairing);
  bar.append(summary, gear, panel);
  root.append(bar);
  return {
    render(frame, thread, tpm, flags, now, isPaired) {
      const detail = frame?.detail, value = detail?.context;
      const provider = detail?.providerInstanceId ?? thread?.providerInstanceId;
      const windows = quotaWindows(frame?.config, provider, detail?.model ?? thread?.model);
      const windowLabel = item => {
        if (fiveHours(item)) return "5h";
        return item.kind === "weekly" ? "Weekly" : item.label;
      };
      const windowText = item => `${windowLabel(item)} ${percentText(item.usedPercent)}${item.resetsAt ? ` · ${resetIn(item.resetsAt, now)}` : ""}`;
      const short = [windows.find(fiveHours) ?? windows.find(item => item.kind === "session"), windows.find(item => item.kind === "weekly")].filter(Boolean);
      const source = frame?.detailSource ?? frame?.shellSource;
      context.textContent = `上下文 ${percentText(value?.usedPercent)}`;
      tube.dataset.known = String(value?.usedPercent != null);
      fill.style.width = `${value?.usedPercent ?? 0}%`;
      const signature = JSON.stringify(short);
      if (quotaSignature !== signature) {
        quotaSignature = signature;
        quota.replaceChildren();
        if (!short.length) quota.textContent = "额度 —";
        short.forEach((item, index) => {
          quota.append(`${index ? "  /  " : ""}${windowLabel(item)} ${percentText(item.usedPercent)}`);
          const time = countdown(document, item.resetsAt, now);
          if (time) quota.append(" · ", time);
        });
      }
      rate.textContent = tpm ? `${tpm.estimated ? "≈" : ""}${Math.round(tpm.value).toLocaleString()} TPM` : "TPM —";
      tube.hidden = context.hidden = !flags.context;
      quota.hidden = !flags.quota;
      rate.hidden = !flags.tpm;
      summary.hidden = !flags.hud || !(flags.context || flags.quota || flags.tpm);
      bar.dataset.source = source ?? "unavailable";
      summary.title = source === "cached" ? "缓存快照，点开查看明细" : "查看用量明细";
      const lines = [provider ? `Provider  ${provider}` : "尚无当前会话的 Provider",
        `会话数据  ${source === "cached" ? "缓存（cached）" : source === "live" ? "已同步" : "等待快照"}`];
      if (flags.context) lines.push(`上下文  ${tokenText(value?.usedTokens)} / ${tokenText(value?.maxTokens)} tokens${value?.compacted ? "（压缩后）" : ""}`,
        `缓存输入  ${tokenText(value?.cachedInputTokens)} tokens`);
      if (flags.quota) lines.push(...windows.map(item => `${item.account ? item.account + " · " : ""}${windowText(item)}${item.resetsAt ? `  ${item.resetsAt}` : ""}`));
      if (flags.tpm && tpm) lines.push(`${tpm.estimated ? "流式估算" : "本轮主 Agent 平均输出"}  ${rate.textContent}`);
      if (frame?.error) lines.push(frame.error);
      details.textContent = lines.join("\n");
      for (const [key, checkbox] of checkboxes) checkbox.checked = flags[key];
      const environmentId = frame?.ref.environmentId;
      if (selectedEnvironment !== environmentId) { origin.value = ""; code.value = ""; }
      selectedEnvironment = environmentId;
      environment.textContent = environmentId ? `环境 ${environmentId}${isPaired ? "（已配对）" : ""}` : "请先打开目标环境的会话";
      submit.disabled = connecting || !environmentId;
      disconnect.hidden = !isPaired;
    },
    position(box, fallback, page) {
      const anchor = box ?? fallback;
      bar.hidden = !anchor;
      if (!anchor) return;
      bar.style.right = `${Math.max(6, page.innerWidth - Math.min(page.innerWidth, anchor.right) + 6)}px`;
      bar.style.maxWidth = `${Math.max(40, Math.min(anchor.width - 12, page.innerWidth - 16))}px`;
      if (box && box.top > 42) {
        bar.style.top = "auto";
        bar.style.bottom = `${Math.max(0, page.innerHeight - box.top + 3)}px`;
        panel.dataset.side = "above";
      } else {
        bar.style.bottom = "auto";
        bar.style.top = `${Math.max(4, Math.min(page.innerHeight - 36, anchor.bottom + 2))}px`;
        panel.dataset.side = "below";
      }
    }
  };
}

return { createComposer };
})();
modules["src/runtime/index.js"] = (() => {
const { slots, realRows, realRow, splitKey, nativeSettings, visibleSettings } = modules["src/adapters/selectors.js"];
const { routeRef, sameRef, navigateThread, openProjectDraft, projectDraftButton } = modules["src/adapters/navigation.js"];
const { createSnapshotTracker } = modules["src/adapters/snapshots.mjs"];
const { pairConnection, sameOriginConnection } = modules["src/adapters/connections.mjs"];
const { activeOrderKey, manualSection, planMove } = modules["src/adapters/order.mjs"];
const { isRunning, actionClient, archiveThread } = modules["src/adapters/native-actions.mjs"];
const { archiveInPalette, archiveLabel } = modules["src/adapters/native-menu.mjs"];
const { createTpmMeter } = modules["src/adapters/metrics.mjs"];
const { decorateRows, sharedClock } = modules["src/runtime/rows.js"];
const { element, control, boxOf, featureLabels, loadValue } = modules["src/runtime/controls.js"];
const { createRail, starStore } = modules["src/runtime/rail.js"];
const { createComposer } = modules["src/runtime/composer.js"];

const css = "#irisrail-root {\n  --ir-ink: var(--foreground, #243245);\n  --ir-paper: var(--popover, #f8fbfd);\n  --ir-line: color-mix(in srgb, var(--ir-ink) 18%, transparent);\n  --ir-accent: var(--primary, #337796);\n  position: fixed; inset: 0; z-index: 850; pointer-events: none;\n  color: var(--ir-ink); font: 12px/1.45 var(--font-sans, system-ui, sans-serif);\n}\n#irisrail-root *, #irisrail-root *::before, #irisrail-root *::after { box-sizing: border-box; }\n#irisrail-root [hidden] { display: none !important; }\n#irisrail-root :is(.ir-hud, .ir-rail, .ir-capsule, .ir-notice) {\n  position: fixed; pointer-events: auto; background: var(--ir-paper); color: var(--ir-ink);\n  border: 1px solid var(--ir-line); box-shadow: 0 2px 8px #1a34531a;\n}\n#irisrail-root .ir-button {\n  font: inherit; line-height: 1.4; color: inherit; background: transparent; border: 0;\n  padding: 3px 6px; border-radius: 4px; cursor: pointer; white-space: nowrap;\n}\n#irisrail-root .ir-button:hover:not(:disabled) { background: color-mix(in srgb, var(--ir-accent) 13%, transparent); }\n#irisrail-root :is(button, input, summary):focus-visible { outline: 2px solid var(--ir-accent); outline-offset: 1px; }\n#irisrail-root button:disabled { opacity: .38; cursor: default; }\n#irisrail-root .ir-capsule, #irisrail-root .ir-hud { display: flex; align-items: center; padding: 2px; border-radius: 8px; }\n#irisrail-root .ir-capsule { z-index: 2; }\n#irisrail-root .ir-hud { font-variant-numeric: tabular-nums; }\n#irisrail-root .ir-hud > button:first-child { display: flex; align-items: center; gap: 7px; overflow: hidden; }\n#irisrail-root .ir-hud > button:first-child > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n#irisrail-root .ir-hud[data-source=\"cached\"] .ir-tube { border-style: dashed; }\n#irisrail-root .ir-tube { display: inline-flex; width: 34px; height: 9px; flex-shrink: 0; border: 1px solid var(--ir-accent); border-radius: 5px; padding: 1px; }\n#irisrail-root .ir-tube > i { display: block; height: 100%; border-radius: 4px; background: var(--ir-accent); }\n@property --irisrail-minutes { syntax: \"<integer>\"; inherits: true; initial-value: 0; }\n@keyframes irisrail-reset { from { --irisrail-minutes: var(--ir-start); } to { --irisrail-minutes: 0; } }\n@supports (width: round(down, 5px, 2px)) {\n  #irisrail-root .ir-reset[data-countdown] { font-size: 0; animation-name: irisrail-reset; animation-fill-mode: both; }\n  #irisrail-root .ir-reset[data-countdown]::after {\n    counter-reset: ir-hour max(0, round(down, calc(var(--irisrail-minutes) / 60), 1)) ir-minute mod(var(--irisrail-minutes), 60);\n    font-size: 12px; content: counter(ir-hour) \"h \" counter(ir-minute) \"m\";\n  }\n}\n#irisrail-root .ir-panel {\n  position: absolute; right: 0; width: min(320px, calc(100vw - 20px)); max-height: min(52vh, 470px);\n  overflow: auto; padding: 12px; background: var(--ir-paper); border: 1px solid var(--ir-line); border-radius: 9px;\n}\n#irisrail-root .ir-panel[data-side=\"above\"] { bottom: calc(100% + 4px); }\n#irisrail-root .ir-panel[data-side=\"below\"] { top: calc(100% + 4px); }\n#irisrail-root .ir-panel header { display: flex; align-items: center; justify-content: space-between; }\n#irisrail-root .ir-details { white-space: pre-line; margin: 8px 0; overflow-wrap: anywhere; }\n#irisrail-root fieldset { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin: 0; border: 0; border-top: 1px solid var(--ir-line); padding: 6px 0; }\n#irisrail-root legend { font-weight: 600; padding: 0 6px 0 0; }\n#irisrail-root label { display: flex; gap: 5px; align-items: center; }\n#irisrail-root input[type=\"checkbox\"] { accent-color: var(--ir-accent); }\n#irisrail-root .ir-pair summary { cursor: pointer; }\n#irisrail-root .ir-pair form { display: grid; gap: 6px; margin-top: 6px; }\n#irisrail-root .ir-pair label { display: grid; }\n#irisrail-root .ir-pair input { font: inherit; background: transparent; color: inherit; padding: 4px; border: 1px solid var(--ir-line); border-radius: 4px; }\n#irisrail-root .ir-rail { padding: 3px 5px; border-radius: 7px; }\n#irisrail-root .ir-stars { margin: 2px 0; padding: 0; max-height: 30vh; overflow: auto; list-style: none; }\n#irisrail-root .ir-star { display: flex; gap: 1px; align-items: center; }\n#irisrail-root .ir-star > :first-child { display: flex; gap: 5px; align-items: center; min-width: 0; flex: 1; }\n#irisrail-root .ir-title { overflow: hidden; text-overflow: ellipsis; }\n#irisrail-root .ir-time { margin-left: auto; font-variant-numeric: tabular-nums; }\n#irisrail-root .ir-empty { padding: 8px 5px; opacity: .75; }\n#irisrail-root .ir-notice { bottom: 16px; left: 50%; transform: translateX(-50%); max-width: 90vw; border-radius: 6px; padding: 5px 8px; z-index: 3; }\n:is(li[data-irisrail-status=\"waiting-approval\"], #irisrail-root [data-status=\"waiting-approval\"]) { --ir-state: #c68113; }\n:is(li[data-irisrail-status=\"waiting-input\"], #irisrail-root [data-status=\"waiting-input\"]) { --ir-state: #9a6ace; }\n:is(li[data-irisrail-status=\"running\"], #irisrail-root [data-status=\"running\"]) { --ir-state: #2496ad; }\n:is(li[data-irisrail-status=\"failed\"], #irisrail-root [data-status=\"failed\"]) { --ir-state: #cd575b; }\n:is(li[data-irisrail-status=\"completed-unread\"], #irisrail-root [data-status=\"completed-unread\"]) { --ir-state: #398967; }\n#irisrail-root .ir-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: var(--ir-state, #87939e); }\nli[data-thread-item]:not([inert]):not([inert] *):is([data-irisrail-status], [data-irisrail-duration]) { position: relative; }\nli[data-thread-item]:not([inert]):not([inert] *)[data-irisrail-status]:not([data-irisrail-status=\"idle\"]) {\n  background: linear-gradient(90deg, color-mix(in srgb, var(--ir-state) 11%, transparent), transparent 72%);\n}\nli[data-thread-item]:not([inert]):not([inert] *)[data-irisrail-status]:not([data-irisrail-status=\"idle\"])::before {\n  content: \"\"; position: absolute; inset: 18% auto 18% 1px; width: 3px; border-radius: 3px; z-index: 12;\n  background: var(--ir-state); pointer-events: none;\n}\nli[data-thread-item]:not([inert]):not([inert] *)[data-irisrail-duration]::after {\n  content: attr(data-irisrail-duration); position: absolute; bottom: 2px; right: 6px; z-index: 12; pointer-events: none;\n  color: var(--sidebar-foreground, currentColor); background: var(--sidebar, Canvas);\n  border-radius: 3px; padding: 0 3px; font: 10px/1.2 ui-monospace, monospace; font-variant-numeric: tabular-nums;\n}\n";
const flagsKey = "irisrail.settings.v1";

function install(page = window) {
  const document = page.document;
  if (page.top !== page || page.opener || !document.body) return false;
  if (document.getElementById("irisrail-root")) return true;
  if (!document.querySelector("#root") || !document.querySelector(`${slots.sidebar} ${slots.button},${slots.composer},${slots.header}`)) return false;
  const storage = page.localStorage;
  const root = element(document, "div");
  root.id = "irisrail-root";
  root.dataset.version = "0.1.0";
  root.append(element(document, "style", "", css));
  document.body.append(root);
  const paired = new Map(), frames = new Map(), watches = new Map();
  const sameOrigin = sameOriginConnection(page), meter = createTpmMeter();
  const store = starStore(storage), busy = new Set();
  const defaults = Object.fromEntries(Object.keys(featureLabels).map(key => [key, key !== "tpm"]));
  let flags = { ...defaults, ...loadValue(storage, flagsKey, {}) };
  let threads = new Map(), hovered, lastHref, previousKey, tpm, lastRefresh = -Infinity;
  let pendingFrame = 0, motionUntil = 0, queuedRefresh = null, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences, page.location.protocol === "t3code:");
  const subscriptions = new AbortController();
  const clock = sharedClock(() => {
    render();
    refresh(false);
  }, page);
  const notice = element(document, "div", "ir-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  root.append(notice);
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
  const current = () => routeRef(page.location.href);
  const dispatch = actionClient(id => paired.get(id));
  const rail = createRail(document, root, {
    storage, store, update: render,
    jump: key => navigateThread(key, page).catch(error => notify(error.message))
  });
  const hud = createComposer(document, root, {
    notify, refresh: () => refresh(true),
    set(key, value) { flags[key] = value; storage.setItem(flagsKey, JSON.stringify(flags)); render(); },
    async pair(origin, code, environmentId) {
      const connection = await pairConnection({ origin, code, environmentId });
      paired.set(environmentId, connection);
      notify(`已配对环境 ${environmentId}`);
      refresh(true);
    },
    disconnect() {
      const ref = current();
      if (ref) paired.delete(ref.environmentId);
      refresh(true);
      notify("本窗口的配对连接已断开");
    }
  });
  const capsule = element(document, "div", "ir-capsule");
  capsule.setAttribute("role", "toolbar");
  capsule.setAttribute("aria-label", "会话操作");
  root.append(capsule);
  const archive = control(document, "归档", "归档会话", () => act("archive"));
  const star = control(document, "☆", "收藏到导轨", () => act("star"));
  const up = control(document, "↑", "原生分区上移", () => act("up"));
  const down = control(document, "↓", "原生分区下移", () => act("down"));
  capsule.append(archive, star, up, down);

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
  async function act(action) {
    const row = hovered;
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
        if (!thread || isRunning(thread)) return;
        const frame = frames.get(ref.environmentId);
        const project = frame?.shell?.projects.find(item => item.id === thread.projectId);
        if (sameRef(current(), ref) && !projectDraftButton(ref, thread.projectId, page, project)) {
          const revision = routeRevision;
          const outcome = await archiveInPalette(page, frame?.config?.paletteBinding, () =>
            routeRevision === revision && sameRef(ref, current()) && !isRunning(threads.get(key)));
          if (outcome === "unavailable" && row.isConnected) nativeArchive(row);
          if (outcome === "menu") notify("请在 T3 命令面板中选择归档会话");
          return;
        }
        if (!paired.has(ref.environmentId)) { nativeArchive(row); return; }
        await archiveThread(ref, {
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive, routeRevision: () => routeRevision,
          confirm: title => page.confirm(`归档「${title}」？`), href: () => page.location.href, current,
          dispatch, undo: undo => notify("已归档会话", undo),
          draft: (target, projectId) => openProjectDraft(target, projectId, page, project)
        });
      } else {
        const changes = movePlan(row, action === "up" ? -1 : 1);
        if (changes.some(change => !paired.has(splitKey(change.id).environmentId))) throw new Error("请先配对本次排序涉及的环境");
        for (const change of changes) await dispatch(splitKey(change.id), change.type, change.orderKey);
      }
    } catch (error) { notify(error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function position() {
    const sideBox = boxOf(sidebar());
    rail.position(sideBox, flags.rail, page);
    const host = document.querySelector(slots.composer);
    hud.position(boxOf(host?.querySelector(slots.surface)) ?? boxOf(host), boxOf(document.querySelector(slots.header)), page);
    const rect = boxOf(hovered);
    capsule.hidden = !flags.actions || !sideBox || !rect || hovered.closest("[inert]") ||
      rect.bottom <= sideBox.top || rect.top >= sideBox.bottom || rect.right <= 0;
    if (!capsule.hidden) {
      capsule.style.top = `${Math.max(sideBox.top, rect.top + 2)}px`;
      capsule.style.left = `${Math.max(0, sideBox.left, rect.right - capsule.offsetWidth - 5)}px`;
    }
  }
  function follow() {
    pendingFrame = 0;
    if (disposed) return;
    position();
    if (page.performance.now() < motionUntil) pendingFrame = page.requestAnimationFrame(follow);
  }
  function schedulePosition(motion = false) {
    if (motion) motionUntil = page.performance.now() + 450;
    if (!pendingFrame) pendingFrame = page.requestAnimationFrame(follow);
  }
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    if (key !== previousKey) { previousKey = key; meter.reset(); tpm = null; }
    const frame = ref && frames.get(ref.environmentId);
    const visible = frame?.ref.threadId === ref?.threadId ? frame : null;
    const now = Date.now(), side = sidebar();
    decorateRows(side, threads, flags, now);
    rail.render(threads, flags, now);
    hud.render(visible, threads.get(key), tpm, flags, now, ref && paired.has(ref.environmentId));
    if (hovered?.isConnected && !hovered.closest("[inert]")) {
      const id = hovered.dataset.threadItem, thread = threads.get(id);
      archive.disabled = !thread || isRunning(thread) || busy.has(id);
      const hasPair = paired.has(splitKey(id)?.environmentId);
      archive.title = !hasPair ? "通过 T3 原生菜单归档" : "归档会话";
      const starred = store.read().some(item => item.key === id);
      star.textContent = starred ? "★" : "☆";
      star.setAttribute("aria-pressed", String(starred));
      star.hidden = !flags.rail;
      for (const [button, direction] of [[up, -1], [down, 1]]) {
        button.hidden = !flags.order || !section(hovered, layout());
        if (!button.hidden) button.disabled = !hasPair || busy.has(id) || !movePlan(hovered, direction).length;
      }
    }
    clock(!document.hidden && [...threads.values()].some(isRunning) && (flags.duration || flags.hud || flags.status || flags.actions));
    position();
  }
  function accept(frame) {
    if (disposed) return;
    frames.set(frame.ref.environmentId, frame);
    threads = new Map([...frames.values()].flatMap(item => (item.shell?.threads ?? []).map(thread => [`${item.ref.environmentId}:${thread.id}`, thread])));
    const ref = current();
    if (ref && ref.environmentId === frame.ref.environmentId && ref.threadId === frame.ref.threadId) {
      const key = `${ref.environmentId}:${ref.threadId}`;
      if (key !== previousKey) { previousKey = key; meter.reset(); }
      tpm = meter.sample(key, frame.detail?.turn);
    }
    render();
  }
  function refresh(force = false) {
    if (disposed || document.hidden) return;
    const changed = page.location.href !== lastHref;
    if (changed) { routeRevision++; lastHref = page.location.href; hovered = null; render(); }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), environments = new Set();
    if (ref) environments.add(ref.environmentId);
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
        tracker: createSnapshotTracker({ connectionFor: (env, signal) => paired.get(env) ?? sameOrigin(env, signal), publish: accept })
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
    if (mutations.every(mutation => root.contains(mutation.target))) return;
    visibleSettings(document, observedPreferences);
    anchors();
    if (page.location.href !== lastHref) refresh(true);
    render();
    schedulePosition(true);
    if (!queuedRefresh) queuedRefresh = page.setTimeout(() => {
      queuedRefresh = null; refresh(false);
    }, Math.max(100, 5000 - (Date.now() - lastRefresh)));
  }
  const observer = new page.MutationObserver(hostChanged);
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["inert", "data-thread-item", "data-sidebar-row", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  const resize = new page.ResizeObserver(() => schedulePosition(true));
  const observed = new Set();
  function anchors() {
    const next = new Set([document.body, sidebar(), document.querySelector(slots.composer), hovered].filter(Boolean));
    for (const node of observed) if (!next.has(node)) { resize.unobserve(node); observed.delete(node); }
    for (const node of next) if (!observed.has(node)) { observed.add(node); resize.observe(node); }
  }
  function target(event) {
    if (capsule.contains(event.target)) return;
    const row = realRow(event.target);
    const next = row && sidebar()?.contains(row) ? row : null;
    if (hovered !== next) { hovered = next; anchors(); render(); }
  }
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  on(document, "pointerover", target);
  on(document, "focusin", target);
  on(document, "pointerout", event => { if (!event.relatedTarget) { hovered = null; render(); } });
  on(document, "scroll", () => schedulePosition(), true);
  for (const type of ["transitionrun", "transitionend", "animationstart", "animationend"]) on(document, type, () => schedulePosition(true), true);
  on(page, "resize", () => schedulePosition(true));
  on(page, "storage", () => { flags = { ...defaults, ...loadValue(storage, flagsKey, {}) }; render(); });
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { anchors(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => refresh(true));
  on(document, "visibilitychange", () => { if (document.hidden) clock(false); else refresh(true); });
  on(page, "pagehide", event => {
    if (event.persisted) { clock(false); return; }
    disposed = true; clock(false); observer.disconnect(); resize.disconnect(); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame); page.clearTimeout(queuedRefresh);
    for (const watch of watches.values()) watch.tracker.stop();
    paired.clear();
    decorateRows(sidebar(), new Map(), {});
    root.remove();
  });
  on(page, "pageshow", () => refresh(true));
  visibleSettings(document, observedPreferences);
  anchors(); render(); refresh(true);
  return true;
}

function boot(page = window) {
  if (page.top !== page || page.opener || install(page)) return;
  const observer = new page.MutationObserver(() => { if (install(page)) observer.disconnect(); });
  observer.observe(page.document.documentElement, { childList: true, subtree: true });
  page.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}

return { install, boot };
})();
modules["src/runtime/index.js"].boot();
})();
