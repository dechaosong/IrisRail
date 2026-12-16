import { commandRecords, commandOutputs, readCommandOutputs } from "./usage-command-output.mjs";
import { streamUsageHistorySnapshot } from "./usage-history-stream.mjs";
import { addTurnEvidence, readToolSizes } from "./usage-turn-evidence.mjs";

// T3 v2 thread projection. A provider turn can have usage even when
// its run failed or never produced a final assistant message.
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
// Provider-reported names may contain spaces. They are display text here.
const modelName = value => typeof value === "string" ? value.trim() || null : null;
const toolKinds = new Set(["command_execution", "mcp_tool_call", "dynamic_tool", "file_change", "file_search", "web_search"]);
const maxRows = 200;

export function receiptTotals(rows) {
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
export function combineReceiptTotals(parts) {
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

export function adjacentUsageTurns(prev, next) {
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

export function snapshotReceiptTotals(snapshot, threadId) {
  return analyzeSnapshot(snapshot, { threadId }, true);
}

export function projectUsage(snapshot, ref, options = {}) {
  return ref?.environmentId ? analyzeSnapshot(snapshot, ref, false, options) : null;
}

export async function readUsageProjection(snapshot, ref, options, readItem, signal) {
  if (!options.outputFor || options.statistics) return projectUsage(snapshot, ref, options);
  const records = analyzeSnapshot(snapshot, ref, false, options, true);
  const evidence = await readCommandOutputs(records, readItem, signal);
  return { environmentId:ref.environmentId, threadId:ref.threadId, outputFor:options.outputFor, evidence };
}

export async function readUsageHistoryStatistics(response, ref, options = {}, signal) {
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

export async function readThreadUsage(reader, ref, options = {}, readItem, signal) {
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
