import { streamHistorySummary } from "./usage-history-stream.mjs";
import { collaborationRounds } from "./collaboration.mjs";
import { hostResetCards, retainQuotas, staleQuotas } from "./quota-cache.mjs";
import { modelSlug, reasoningEffort } from "./selection.mjs";
import { snapshotReceiptTotals } from "./usage-analysis.mjs";
import { replyUsageRevision } from "./reply-usage.mjs";
import { projectionMetrics, sessionOutput, timeMs } from "./metrics.mjs";
import { inspectFailureDetail } from "./recovery.mjs";
import { paletteBinding } from "./native-menu.mjs";

export const databaseName = "t3code:connection-runtime";
export const protocolHeader = { "x-t3-orchestration-protocol": "2" };
// T3 0.1.18 writes v4 sidebar snapshots in the same v5 IndexedDB.
const versions = { shell: [3, 4], thread: [5, 7], "server-config": [1] };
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

export function shellData(snapshot) {
  if (!Array.isArray(snapshot?.threads) || !Number.isSafeInteger(snapshot.snapshotSequence)) return null;
  return { sequence: snapshot.snapshotSequence, threads: snapshot.threads.filter(row => row?.id).map(rowData),
    projects: (snapshot.projects ?? []).map(({ id, workspaceRoot }) => ({ id, workspaceRoot })) };
}

export function applyShellEvent(shell, event, after = shell?.sequence) {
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

export function threadData(snapshot, threadId, includeCollaboration = true) {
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
    ...(includeCollaboration && { collaboration: collaborationRounds(projection) }),
    ...modelData(thread), ...projectionMetrics(projection), scheduledRuns: scheduledRuns(projection),
    ...(latestFailure && { latestFailure }),
    ...(side && { sideReply: latestSideReply(projection) }),
    ...(cropped ? { sessionHistoryKey: historyKey } : { sessionOutput: sessionOutput(projection) })
  };
}

// Keep only the model choices used in a collaboration draft. Access modes,
// endpoints, provider credentials and free-form option descriptions stay out.
function modelOptions(model) {
  const descriptors = model?.capabilities?.optionDescriptors;
  if (!Array.isArray(descriptors)) return [];
  return descriptors.flatMap(option => {
    if (option?.type !== "select" || !["reasoningEffort", "thought_level", "effort", "serviceTier"].includes(option.id) ||
        !Array.isArray(option.options)) return [];
    const values = option.options.map(v => v?.id).filter(value => typeof value === "string" && /^[\w-]{1,32}$/.test(value));
    const preferred = option.options.find(v => v?.isDefault)?.id ?? option.currentValue;
    return values.length ? [{ id: option.id, values, ...(values.includes(preferred) && { preferred }) }] : [];
  });
}

export function modelPreferences(settings, instances) {
  const favorites = Array.isArray(settings.favorites) ? settings.favorites.flatMap(item =>
    typeof item?.provider === "string" && modelSlug(item.model) ? [JSON.stringify([item.provider, item.model])] : []) : [];
  const slugs = values => Array.isArray(values) ? values.filter(modelSlug) : [];
  const providers = Object.fromEntries(instances.flatMap(({ instanceId }) => {
    const options = settings.providerModelPreferences?.[instanceId];
    return options ? [[instanceId, { hidden: slugs(options.hiddenModels), order: slugs(options.modelOrder) }]] : [];
  }));
  return { favorites, providers };
}

export function configData(config) {
  const labelOf = label => typeof label === "string" && !label.includes("@") ? label : undefined;
  const windows = values => (values ?? []).map(({ id, kind, label, usedPercent, resetsAt, modelIds, windowDurationMins }) =>
    ({ id, kind, label: labelOf(label), usedPercent, resetsAt, modelIds, windowDurationMins }));
  const environmentName = labelOf(config?.environmentName ?? config?.environment?.name ?? config?.machineName);
  return {
    ...(environmentName && { environmentName }),
    paletteBinding: paletteBinding(config?.keybindings),
    ...(config?.settings?.favorites || config?.settings?.providerModelPreferences ?
      { modelPreferences: modelPreferences(config.settings, config.providers ?? []) } : {}),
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
          const options = modelOptions(model);
          return slug && name ? [{ slug, name, ...limits, ...(options.length && { options }) }] : [];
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

async function unpackThread(gzip) {
  const stream = new Blob([gzip]).stream().pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TextDecoderStream("utf-8", { fatal: true }));
  let json = "";
  for await (const chunk of stream) {
    // Match T3 0.1.18's limit of 4,194,304 UTF-16 code units before compression.
    if (json.length + chunk.length > 4 * 1024 * 1024) return null;
    json += chunk;
  }
  return JSON.parse(json);
}

export async function readCache(ref, factory = globalThis.indexedDB, only) {
  if (!factory?.databases || !(await factory.databases()).some(db => db.name === databaseName && db.version === 5)) return {};
  const request = factory.open(databaseName);
  request.onupgradeneeded = () => request.transaction.abort();
  const database = await requestValue(request);
  try {
    if (database.version !== 5) return {};
    const stores = Object.keys(versions).filter(store => (!only || only === store) && database.objectStoreNames.contains(store) && (store !== "thread" || ref.threadId));
    if (!stores.length) return {};
    const transaction = database.transaction(stores, "readonly");
    const records = await Promise.all(stores.map(async store => {
      const key = store === "thread" ? `${ref.environmentId}:${ref.threadId}` : ref.environmentId;
      const raw = await requestValue(transaction.objectStore(store).get(key));
      let record;
      try {
        if (store === "thread" && typeof raw?.head === "string" && raw.gzip instanceof Uint8Array) record = await unpackThread(raw.gzip);
        else record = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch { return []; }
      if (!versions[store].includes(record?.schemaVersion) || record.environmentId !== ref.environmentId) return [];
      if (store === "shell") return [["shell", shellData(record.snapshot)], ["origin", record.origin]];
      if (store === "server-config") return [["config", configData(record.config)]];
      if (record.threadId !== ref.threadId) return [];
      if (only === "thread") {
        const projection = record.snapshot?.projection;
        return projection?.thread?.id === ref.threadId ? [["collaboration", collaborationRounds(projection)]] : [];
      }
      return [["detail", threadData(record.snapshot, ref.threadId, ref.includeCollaboration === true)]];
    }));
    return Object.fromEntries(records.flat());
  } finally {
    database.close();
  }
}

export function httpReader(origin, fetcher, authorize = {}) {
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
    summary: async (ref, kind, signal) => streamHistorySummary(await historyResponse(ref.threadId, signal), ref, kind, signal),
    history: async (id, signal) => (await historyResponse(id, signal)).json(),
    detail: (id, signal) => get(`/api/orchestration/threads/${encodeURIComponent(id)}/bounded?deferWork=1`, signal)
  };
}

// Only the exact live shell returned by this connection can be reused. An
// optimistic patch, a cached snapshot or a new connection needs a full read.
function overviewRequest(state) {
  return { ...state.ref, includeDetail: false,
    ...(state.shellSource === "live" && state.shellVersion && { shellVersion: state.shellVersion }) };
}

function applyOverview(state, frame) {
  if (frame.shell) {
    state.shell = frame.shell;
    state.shellVersion = frame.shellVersion;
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

export async function readLiveDetail(connection, ref, signal, collaboration = false) {
  if (connection.view) {
    const detail = (await connection.view({ environmentId: ref.environmentId, threadId: ref.threadId,
      detailOnly: true, ...(collaboration && { includeCollaboration: true }) }, signal)).detail;
    // A UI-only preview may be paired with a daemon predating per-run task summaries.
    if (collaboration && detail && !detail.collaboration && globalThis.indexedDB) {
      const cached = await readCache(ref, globalThis.indexedDB, "thread").catch(() => null);
      if (cached?.collaboration) return { ...detail, collaboration: cached.collaboration };
    }
    return detail;
  }
  return threadData(await connection.detail(ref.threadId, signal), ref.threadId, collaboration);
}

export function createSnapshotTracker({ cache = readCache, cachedQuotas, connectionFor, publish, collaboration }) {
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
      // Desktop refreshes retain the live view while the service responds.
      // Rereading the same IndexedDB records would discard all three results.
      if (same && state.viewStatus === "ready" && state.config && state.shellSource === "live" &&
          (!ref.threadId || state.detailSource === "live")) return;
      try { cached = await cache({ ...ref, includeCollaboration: !!collaboration?.() }); } catch { fail(); }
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
        const overview = Promise.resolve().then(() => connection.view(overviewRequest(state), signal)).then(frame => {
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
    const task = readLiveDetail(connection, state.ref, signal, collaboration?.()).then(detail => {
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
          const frame = await connection.view(overviewRequest(active), signal);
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
    active.shellVersion = undefined;
    active.shell = { ...active.shell, threads: active.shell.threads.map(item => item.id === threadId ? { ...item, ...patch } : item) };
    publish({ ...active });
  }
  return { select, stop, refreshShell, refreshDetail, patchThread };
}
