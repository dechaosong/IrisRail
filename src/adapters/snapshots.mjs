import { projectionMetrics } from "./metrics.mjs";
import { paletteBinding } from "./native-menu.mjs";

export const databaseName = "t3code:connection-runtime";
export const protocolHeader = { "x-t3-orchestration-protocol": "2" };
const versions = { shell: 3, thread: 5, "server-config": 1 };
const threadFields = ["id", "projectId", "title", "providerInstanceId", "status", "activeRunId", "activityRunStatus", "activityRunStartedAt", "latestRunStartedAt", "latestRunCompletedAt", "lastVisitedAt", "createdAt", "archivedAt", "pinnedAt", "pinOrderKey", "activeOrderKey", "settledAt", "unsettledAt", "snoozedUntil"];

function rowData(thread) {
  return {
    ...Object.fromEntries(threadFields.map(field => [field, thread[field]])),
    providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId, model: thread.modelSelection?.model,
    pendingRuntimeRequest: thread.pendingRuntimeRequest && { kind: thread.pendingRuntimeRequest.kind, blocking: thread.pendingRuntimeRequest.blocking }
  };
}

export function shellData(snapshot) {
  if (!Array.isArray(snapshot?.threads) || !Number.isSafeInteger(snapshot.snapshotSequence)) return null;
  return { sequence: snapshot.snapshotSequence, threads: snapshot.threads.filter(row => row?.id).map(rowData),
    projects: (snapshot.projects ?? []).map(({ id, workspaceRoot }) => ({ id, workspaceRoot })) };
}

export function threadData(snapshot, threadId) {
  if (!threadId || snapshot?.projection?.thread?.id !== threadId) return null;
  const thread = snapshot.projection.thread;
  return {
    sequence: snapshot.snapshotSequence, providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId,
    model: thread.modelSelection?.model, ...projectionMetrics(snapshot.projection)
  };
}

export function configData(config) {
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

export async function readCache(ref, factory = globalThis.indexedDB) {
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

export function httpReader(origin, fetcher, authorize = {}) {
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

export function createSnapshotTracker({ cache = readCache, connectionFor, publish }) {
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
