import { compactThreshold } from "./metrics.mjs";
import { readRecordedItem } from "./usage-command-output.mjs";
import { isFileReadCommand, isFileReadTool } from "./usage-file-reads.mjs";

const nonnegative = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const date = value => typeof value === "string" ? Date.parse(value) : NaN;
const bytes = new TextEncoder();
const truncationMarker = "\n… output truncated for transport";
const unfinishedStatuses = new Set(["idle", "pending", "running", "waiting"]);
const passiveTypes = new Set(["checkpoint", "fork", "system_notice", "handoff", "feedback_request", "thread_created"]);
const appliedOutputs = new WeakMap();
export const toolSizeBatch = 16;

const isFinished = item => !unfinishedStatuses.has(item.status);
const nativeKeyOf = turn => turn?.nativeThreadRef?.nativeId ? JSON.stringify([turn.nativeThreadRef.driver, turn.nativeThreadRef.nativeId]) : null;

function stripTruncation(text) {
  return text.endsWith(truncationMarker)
    ? { text:text.slice(0, -truncationMarker.length), truncated:true }
    : { text, truncated:false };
}

function fileChangeOutput(item) {
  if (typeof item.diffStr === "string" && item.diffStr.trim()) return stripTruncation(item.diffStr);
  const parts = [item.oldStr, item.newStr].filter(value => typeof value === "string" && value.length);
  if (parts.length) {
    let truncated = false;
    const clean = parts.map(part => {
      const stripped = stripTruncation(part);
      truncated ||= stripped.truncated;
      return stripped.text;
    });
    return { text:clean.join("\n"), truncated };
  }
  return typeof item.diffStr === "string" ? { text:item.diffStr, truncated:false } : null;
}

function toolOutput(item) {
  let output, label, fileChange = null;
  switch (item.type) {
    case "command_execution": output = item.output; label = item.input; break;
    case "dynamic_tool":
    case "mcp_tool_call": output = item.output ?? item.result; label = item.toolName ?? item.name; break;
    case "file_change": fileChange = fileChangeOutput(item); label = item.fileName; break;
    case "file_search": output = item.results; label = item.pattern; break;
    case "web_search": output = item.results; label = item.patterns?.join(" "); break;
    default: return null;
  }
  const labelText = String(label || item.title || item.type).slice(0, 160);
  if (item.outputOmitted) return { text:null, truncated:false, label:labelText };
  if (item.type === "file_change") {
    return { text:fileChange?.text ?? null, truncated:fileChange?.truncated ?? false, label:labelText };
  }
  if (output == null) return { text:null, truncated:false, label:labelText };
  if (typeof output === "string") {
    const stripped = stripTruncation(output);
    return { text:stripped.text, truncated:stripped.truncated, label:labelText };
  }
  return { text:JSON.stringify(output), truncated:false, label:labelText };
}

function returnsFileText(item) {
  return item.type === "command_execution" ? isFileReadCommand(item.input) :
    (item.type === "dynamic_tool" || item.type === "mcp_tool_call") && isFileReadTool(item.toolName ?? item.name);
}

// The wire snapshot omits bodies. Return only their measured sizes, display
// labels and non-body ordering metadata, keeping originals out of UI and index.
export async function readToolSizes(ref, candidates, readItem, signal) {
  const sizes = [], failed = [], seen = new Set();
  for (const candidate of candidates.slice(0, toolSizeBatch)) {
    const { id, turnId, runId, type } = candidate ?? {};
    if (!id || !turnId || (runId !== null && !runId) || !type || seen.has(id)) continue;
    seen.add(id);
    try {
      const item = await readRecordedItem({ id, threadId:ref.threadId, providerTurnId:turnId, runId, type }, readItem, signal);
      const output = item && toolOutput(item);
      if (output?.text != null) {
        const at = date(item.completedAt ?? item.updatedAt);
        const ordinal = nonnegative(item.ordinal);
        sizes.push({
          id,
          label:output.label,
          bytes:bytes.encode(output.text).byteLength,
          characters:output.text.length,
          fileOutput:returnsFileText(item),
          ...(Number.isFinite(at) && { at }),
          ...(ordinal != null && { ordinal }),
          ...(output.truncated && { truncated:true })
        });
      }
    } catch {
      signal?.throwIfAborted();
      failed.push(id);
    }
  }
  return { threadId:ref.threadId, environmentId:ref.environmentId, sizes, failed };
}

function comparePosition(a, b) {
  const aFinite = Number.isFinite(a.at), bFinite = Number.isFinite(b.at);
  if (aFinite && bFinite && a.at !== b.at) return a.at - b.at;
  if (a.turnId != null && b.turnId != null && a.turnId === b.turnId) {
    if (a.ordinal != null && b.ordinal != null && a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    return 0;
  }
  if (a.turnOrder != null && b.turnOrder != null && a.turnOrder !== b.turnOrder) return a.turnOrder - b.turnOrder;
  return 0;
}

function isAfterReset(entry, reset) {
  if (!reset) return true;
  if (!Number.isFinite(reset.at)) {
    if (entry.turnOrder != null && reset.turnOrder != null) return entry.turnOrder > reset.turnOrder;
    return false;
  }
  if (entry.at > reset.at) return true;
  if (entry.at < reset.at) return false;
  if (entry.turnId != null && reset.turnId != null && entry.turnId === reset.turnId) {
    return entry.ordinal != null && reset.ordinal != null && entry.ordinal > reset.ordinal;
  }
  if (entry.turnOrder != null && reset.turnOrder != null && entry.turnOrder !== reset.turnOrder) {
    return entry.turnOrder > reset.turnOrder;
  }
  return false;
}

function isBeforeBoundary(entry, bound, targetItemId = null, targetMessageId = null) {
  if (targetItemId != null && entry.itemId === targetItemId) return false;
  if (targetMessageId != null && entry.messageId === targetMessageId) return false;
  if (entry.turnOrder != null && bound.turnOrder != null && entry.turnOrder > bound.turnOrder) return false;
  if (entry.at > bound.at) return false;
  if (bound.basis === "turn_start") {
    if (entry.turnId != null && entry.turnId === bound.turnId) return entry.kind === "dialogue" && entry.role === "user";
    return true;
  }
  if (entry.at < bound.at) {
    if (entry.turnId != null && entry.turnId === bound.turnId && entry.ordinal != null && bound.ordinal != null) {
      return entry.ordinal < bound.ordinal;
    }
    return true;
  }
  if (entry.turnId != null && entry.turnId === bound.turnId) {
    if (entry.ordinal != null && bound.ordinal != null) return entry.ordinal < bound.ordinal;
    return entry.kind === "dialogue" && entry.role === "user" && entry.starter === true;
  }
  if (entry.turnOrder != null && bound.turnOrder != null) return entry.turnOrder < bound.turnOrder;
  return false;
}

function estimateComposition(row) {
  const { dialogue, tool, fileCharacters = 0 } = row.visibleInput;
  const known = Math.ceil((dialogue + tool) / 4);
  if (!known || !row.lastInput) return;
  const used = Math.min(known, row.lastInput), chat = Math.round(used * dialogue / (dialogue + tool));
  const toolTokens = used - chat;
  const files = tool && fileCharacters ? Math.round(toolTokens * fileCharacters / tool) : 0;
  row.composition = { system:null, dialogue:chat, ...(files > 0 && {files}), tool:toolTokens-files, other:row.lastInput-used };
}

function toolWindowEntry(item, measured) {
  const at = Number.isFinite(measured?.at) ? measured.at : (Number.isFinite(item?.at) ? item.at : NaN);
  const ordinal = nonnegative(measured?.ordinal) ?? nonnegative(item?.ordinal);
  return {
    kind:"tool",
    itemId:item?.id ?? null,
    messageId:null,
    turnId:item?.turnId ?? null,
    turnOrder:nonnegative(item?.turn),
    ordinal,
    at
  };
}

function rowResetOf(input) {
  const hasAt = Number.isFinite(input.since);
  const sinceTurn = nonnegative(input.sinceTurn);
  if (!hasAt && sinceTurn == null) return null;
  return {
    at:hasAt ? input.since : NaN,
    turnId:input.sinceTurnId ?? null,
    turnOrder:sinceTurn,
    ordinal:nonnegative(input.sinceOrdinal)
  };
}

function rowBoundOf(input) {
  return {
    basis:input.basis ?? "turn_start",
    at:input.at,
    turnId:input.turnId ?? null,
    turnOrder:nonnegative(input.turn),
    ordinal:nonnegative(input.ordinal)
  };
}

export function toolMatchesRowInput(row, item, measured) {
  const input = row?.visibleInput;
  if (!input || !item || input.group !== item.group) return false;
  const entry = toolWindowEntry(item, measured);
  if (!Number.isFinite(entry.at)) return false;
  if (item.id != null && appliedOutputs.get(input)?.has(item.id)) return false;
  return isAfterReset(entry, rowResetOf(input)) && isBeforeBoundary(entry, rowBoundOf(input));
}

export function pendingToolsForRow(row, ...lists) {
  const result = [], seen = new Set();
  for (const list of lists) {
    for (const item of list ?? []) {
      if (!item?.id || seen.has(item.id)) continue;
      if (toolMatchesRowInput(row, item)) {
        seen.add(item.id);
        result.push(item);
      }
    }
  }
  return result;
}

// A fetched output may help explain a later request (or this turn's confirmed
// final request). Apply its length once only to matching stream windows after
// the preceding compaction and strictly before the target request boundary.
export function includeReadToolOutput(rows, item, characters, measured) {
  if (!item || !Number.isSafeInteger(characters) || characters < 0) return;
  const entry = toolWindowEntry(item, measured);
  const initialEntry = Number.isFinite(item.at) ? toolWindowEntry(item) : null;
  if (!Number.isFinite(entry.at) && !initialEntry) return;
  for (const row of rows) {
    const input = row?.visibleInput;
    if (!input || input.group !== item.group) continue;
    let applied = appliedOutputs.get(input);
    if (item.id != null && applied?.has(item.id)) continue;
    const reset = rowResetOf(input), bound = rowBoundOf(input);
    const matchedInitially = !!initialEntry && isAfterReset(initialEntry, reset) && isBeforeBoundary(initialEntry, bound);
    const matches = Number.isFinite(entry.at) && isAfterReset(entry, reset) && isBeforeBoundary(entry, bound);
    if (!matches && !matchedInitially) continue;
    if (item.id != null) {
      if (!applied) { applied = new Set(); appliedOutputs.set(input, applied); }
      applied.add(item.id);
    }
    if (matchedInitially && Number.isSafeInteger(input.omittedTools) && input.omittedTools > 0) {
      input.omittedTools--;
      if (row.inputBoundary && Number.isSafeInteger(row.inputBoundary.omittedTools) && row.inputBoundary.omittedTools > 0) {
        row.inputBoundary.omittedTools--;
      }
    }
    if (!matches) continue;
    if (characters > 0) input.tool += characters;
    if (characters > 0 && (measured?.fileOutput ?? item.fileOutput)) input.fileCharacters = (input.fileCharacters ?? 0) + characters;
    if (measured?.truncated || item.truncated) {
      input.truncatedTools = (input.truncatedTools ?? 0) + 1;
      if (row.inputBoundary) row.inputBoundary.truncatedTools = input.truncatedTools;
    }
    if (characters > 0) estimateComposition(row);
  }
}

function classifyResetAgainstTarget(reset, target) {
  if (reset.turnOrder != null && target.turnOrder != null && reset.turnOrder > target.turnOrder) return "later_turn";
  if (!Number.isFinite(reset.at)) {
    if (reset.turnId != null && reset.turnId === target.turnId) return "ambiguous";
    if (reset.turnOrder != null && target.turnOrder != null && reset.turnOrder < target.turnOrder) return "before";
    return "ambiguous";
  }
  if (reset.at < target.at) {
    if (reset.turnId != null && reset.turnId === target.turnId && reset.ordinal != null && target.ordinal != null && reset.ordinal > target.ordinal) {
      return "after";
    }
    return "before";
  }
  if (reset.at > target.at) return "after";
  if (reset.turnId != null && reset.turnId === target.turnId) {
    if (reset.ordinal != null && target.ordinal != null) return reset.ordinal < target.ordinal ? "before" : "after";
    return "ambiguous";
  }
  if (reset.turnOrder != null && target.turnOrder != null && reset.turnOrder !== target.turnOrder) {
    return reset.turnOrder < target.turnOrder ? "before" : "later_turn";
  }
  return "ambiguous";
}

function hasActivityAfterTarget(turnItems, runSteers, target, boundaryAt, usageAt) {
  if (target.ordinal != null && target.deferredLastOrdinal != null && target.deferredLastOrdinal > target.ordinal) return true;
  for (const other of turnItems) {
    if (other.id === target.id) continue;
    if (target.ordinal != null && other.deferredLastOrdinal != null && other.deferredLastOrdinal > target.ordinal) return true;
    if (passiveTypes.has(other.type) || other.type === "compaction") continue;
    if (other.type === "assistant_message" && other.delivery === "async") continue;
    if (other.type === "user_message" && other.status === "cancelled") continue;
    if (target.ordinal != null && other.ordinal != null && other.ordinal > target.ordinal) return true;
    if (Number.isFinite(other.startedAt) && other.startedAt > boundaryAt && other.startedAt <= usageAt) return true;
    if (other.type === "reasoning") {
      if (other.ordinal == null && !Number.isFinite(other.startedAt) &&
          Number.isFinite(other.at) && other.at > boundaryAt && other.at <= usageAt) return true;
      continue;
    }
    if (!isFinished(other) && other.type !== "subagent") {
      const provedEarlier = (other.ordinal != null && target.ordinal != null && other.ordinal < target.ordinal) ||
        (Number.isFinite(other.startedAt) && other.startedAt < boundaryAt);
      if (!provedEarlier) return true;
    }
    if (Number.isFinite(other.at) && other.at > boundaryAt && other.at <= usageAt) return true;
  }
  for (const steer of runSteers) {
    if (steer.status === "cancelled") continue;
    if (Number.isFinite(steer.at) && steer.at > boundaryAt && steer.at <= usageAt) return true;
  }
  return false;
}

function assistantOrderTime(item, messageById) {
  if (Number.isFinite(item.startedAt)) return item.startedAt;
  const created = item.messageId ? date(messageById.get(item.messageId)?.createdAt) : NaN;
  if (Number.isFinite(created)) return created;
  return item.at;
}

function resolveTargetBoundary(row, turn, turnStart, usageAt, streamResets, turnItems, runSteers, messageById) {
  if (!Number.isFinite(usageAt)) return { ok:false, reason:"missing_receipt_time" };
  const assistants = turnItems.filter(item => item.type === "assistant_message" && item.delivery !== "async");
  if (!assistants.length) return { ok:false, reason:"no_final_answer" };
  const allOrdinal = assistants.every(item => item.ordinal != null);
  const rank = item => {
    const orderAt = assistantOrderTime(item, messageById);
    return {
      item,
      orderAt,
      t1:Number.isFinite(orderAt) ? orderAt : Infinity,
      t2:Number.isFinite(item.at) ? item.at : Infinity,
      isFinal:item.phase === "final_answer" ? 1 : 0
    };
  };
  const ranked = assistants.map(rank).sort((a, b) =>
    (allOrdinal && a.item.ordinal !== b.item.ordinal ? a.item.ordinal - b.item.ordinal : 0) ||
    (a.t1 !== b.t1 ? a.t1 - b.t1 : 0) ||
    (a.t2 !== b.t2 ? a.t2 - b.t2 : 0) ||
    (a.isFinal - b.isFinal) ||
    String(a.item.id).localeCompare(String(b.item.id))
  );
  const last = ranked.at(-1), target = last.item;
  const earlier = ranked.slice(0, -1);
  const hasEarlierFinal = earlier.some(({ item }) => item.phase === "final_answer" && item.status === "completed" && !item.streaming);
  if (target.status !== "completed" || target.streaming) {
    return { ok:false, reason:hasEarlierFinal ? "activity_after_final" : "no_final_answer" };
  }
  if (target.phase === "commentary" || target.phase === "partial_answer") {
    return { ok:false, reason:hasEarlierFinal ? "activity_after_final" : "no_final_answer" };
  }
  if (target.phase !== "final_answer" && turn.status !== "completed") {
    return { ok:false, reason:"no_final_answer" };
  }
  for (const prev of earlier) {
    const other = prev.item;
    if (other.streaming || !isFinished(other)) return { ok:false, reason:"activity_after_final" };
    if (other.ordinal != null && target.ordinal != null) {
      if (other.ordinal >= target.ordinal) return { ok:false, reason:"activity_after_final" };
      continue;
    }
    if (!Number.isFinite(prev.orderAt) || !Number.isFinite(last.orderAt) || prev.orderAt > last.orderAt) {
      return { ok:false, reason:"activity_after_final" };
    }
    if (prev.orderAt === last.orderAt) {
      const commentaryBeforeFinal = target.phase === "final_answer" &&
        (other.phase === "commentary" || other.phase === "partial_answer") &&
        other.status === "completed" && (!Number.isFinite(other.at) || other.at <= last.orderAt);
      if (!commentaryBeforeFinal) return { ok:false, reason:"activity_after_final" };
    }
  }
  const message = target.messageId ? messageById.get(target.messageId) : undefined;
  if (message && (message.role !== "assistant" || message.streaming === true || message.runId !== row.runId ||
      (message.nodeId && target.nodeId && message.nodeId !== target.nodeId))) {
    return { ok:false, reason:"no_final_answer" };
  }
  const hasItemStart = Number.isFinite(target.startedAt);
  const msgCreatedAt = message ? date(message.createdAt) : NaN;
  const hasMsgCreate = Number.isFinite(msgCreatedAt);
  if (!hasItemStart && !hasMsgCreate) return { ok:false, reason:"missing_boundary_time" };
  const boundaryAt = hasItemStart ? target.startedAt : msgCreatedAt;
  const source = hasItemStart
    ? (target.phase === "final_answer" ? "final_answer_started_at" : "final_message_started_at")
    : "final_message_created_at";
  if (boundaryAt > usageAt) return { ok:false, reason:"boundary_after_receipt" };
  if ((Number.isFinite(turnStart) && boundaryAt < turnStart) ||
      (Number.isFinite(target.completedAt) && boundaryAt > target.completedAt)) {
    return { ok:false, reason:"invalid_boundary_time" };
  }
  const targetPos = { at:boundaryAt, turnId:row.id, turnOrder:row.turn, ordinal:target.ordinal };
  let latestReset = null;
  for (const ev of streamResets) {
    if (Number.isFinite(ev.at) && ev.at > usageAt) continue;
    const rel = classifyResetAgainstTarget(ev, targetPos);
    if (rel === "later_turn") continue;
    if (rel === "after" || rel === "ambiguous") return { ok:false, reason:"compaction_after_boundary" };
    if (!latestReset || comparePosition(ev, latestReset) >= 0) latestReset = ev;
  }
  if (hasActivityAfterTarget(turnItems, runSteers, target, boundaryAt, usageAt)) {
    return { ok:false, reason:"activity_after_final" };
  }
  return {
    ok:true,
    basis:"final_request",
    source,
    at:boundaryAt,
    ordinal:target.ordinal,
    targetItemId:target.id,
    targetMessageId:target.messageId,
    reset:latestReset
  };
}

// Inspected-session evidence only. No command text, tool output or prompt is
// needed to populate the all-session statistics index.
export function addTurnEvidence(projection, data, owned, selected) {
  const threadId = projection.thread.id, turns = new Map(projection.providerTurns.map(t => [t.id, t]));
  const groups = new Map(), resets = new Map(), turnItemsByRow = new Map(), runSteersByRun = new Map();
  const ranking = [], pending = [], pendingById = new Map();
  let total = 0, measured = 0;
  const messageById = new Map((projection.messages ?? []).filter(m => m.threadId === threadId).map(m => [m.id, m]));
  const nodeById = new Map((projection.nodes ?? []).filter(n => n.threadId === threadId).map(n => [n.id, n]));
  const runById = new Map(projection.runs.filter(r => r.threadId === threadId).map(r => [r.id, r]));
  const firstAttemptTurnByRun = new Map();
  for (const attempt of projection.attempts ?? []) {
    if (attempt?.runId && !firstAttemptTurnByRun.has(attempt.runId)) firstAttemptTurnByRun.set(attempt.runId, attempt.providerTurnId);
  }
  const rowsByRun = new Map();
  for (const row of owned.values()) {
    if (!row?.runId) continue;
    if (!rowsByRun.has(row.runId)) rowsByRun.set(row.runId, []);
    rowsByRun.get(row.runId).push(row);
  }
  for (const list of rowsByRun.values()) {
    list.sort((a, b) => (a.turn ?? Infinity) - (b.turn ?? Infinity) || (a.at ?? 0) - (b.at ?? 0));
  }
  function groupOf(row) {
    const key = JSON.stringify([row.stream, row.nativeStream, row.model]);
    if (!groups.has(key)) {
      groups.set(key, { id:groups.size, provider:turns.get(row.id)?.providerThreadId, nativeStream:row.nativeStream ?? null, records:[], omitted:[] });
    }
    return groups.get(key);
  }
  const itemIds = new Set(), messageIds = new Set();
  function resolveTurnlessUserRow(item, when) {
    const candidates = (rowsByRun.get(item.runId) ?? []).filter(row =>
      !item.providerThreadId || turns.get(row.id)?.providerThreadId === item.providerThreadId);
    if (!candidates.length) return null;
    const isSteer = item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer";
    if (isSteer && Number.isFinite(when)) {
      let best = null;
      for (const row of candidates) {
        const start = date(turns.get(row.id)?.startedAt);
        if (Number.isFinite(start) && start <= when) best = row;
      }
      return best ?? candidates[0];
    }
    const firstId = firstAttemptTurnByRun.get(item.runId);
    return candidates.find(row => row.id === firstId) ?? candidates[0];
  }
  function visit(item) {
    if (!item?.id || item.threadId !== threadId || itemIds.has(item.id)) return;
    itemIds.add(item.id);
    const at = date(item.completedAt ?? item.updatedAt);
    const ordinal = nonnegative(item.ordinal);
    if (item.type === "compaction") {
      if (item.status === "completed") {
        const turn = turns.get(item.providerTurnId);
        const provider = item.providerThreadId ?? turn?.providerThreadId;
        const sameTurn = !!(turn && (!item.providerThreadId || turn.providerThreadId === item.providerThreadId));
        if (provider && (Number.isFinite(at) || sameTurn)) {
          if (!resets.has(provider)) resets.set(provider, []);
          resets.get(provider).push({
            id:item.id,
            at,
            turnId:sameTurn ? item.providerTurnId : null,
            turnOrder:sameTurn ? nonnegative(turn.ordinal) : null,
            ordinal,
            nativeKey:sameTurn ? nativeKeyOf(turn) : null
          });
        }
      }
      return;
    }
    const message = item.messageId ? messageById.get(item.messageId) : undefined;
    const isSteer = item.type === "user_message" && (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer");
    const userWhen = item.type === "user_message" ? date(message?.createdAt ?? item.startedAt ?? item.updatedAt) : NaN;
    let row = owned.get(item.providerTurnId);
    let turnlessUser = false;
    if (!row && item.type === "user_message" && item.providerTurnId == null && item.runId != null) {
      row = resolveTurnlessUserRow(item, userWhen);
      turnlessUser = !!row;
      if (isSteer && item.status !== "cancelled" && Number.isFinite(userWhen)) {
        if (!runSteersByRun.has(item.runId)) runSteersByRun.set(item.runId, []);
        runSteersByRun.get(item.runId).push({
          id:item.id,
          at:userWhen,
          providerThreadId:item.providerThreadId ?? null,
          status:item.status
        });
      }
    }
    if (!row || row.runId !== item.runId || (item.providerThreadId && item.providerThreadId !== turns.get(row.id)?.providerThreadId)) return;
    if (!turnlessUser) {
      if (!turnItemsByRow.has(row.id)) turnItemsByRow.set(row.id, []);
      turnItemsByRow.get(row.id).push({
        id:item.id,
        type:item.type,
        status:item.status,
        ordinal,
        startedAt:date(item.startedAt),
        completedAt:date(item.completedAt),
        at:item.type === "user_message" ? userWhen : at,
        deferredLastOrdinal:nonnegative(item.deferredWork?.lastOrdinal),
        phase:item.phase ?? null,
        delivery:item.delivery ?? null,
        streaming:item.streaming === true,
        messageId:item.messageId ?? null,
        nodeId:item.nodeId ?? null
      });
    }
    const group = groupOf(row);
    if (item.type === "user_message" || item.type === "assistant_message") {
      if (item.type === "user_message" && item.status === "cancelled") return;
      const text = item.text || message?.text;
      const dedupeId = item.messageId ?? item.id;
      if (messageIds.has(dedupeId)) return;
      const when = item.type === "user_message" ? userWhen : date(item.completedAt ?? item.updatedAt ?? item.startedAt);
      if (typeof text === "string" && text.length && Number.isFinite(when)) {
        messageIds.add(dedupeId);
        const starter = item.type === "user_message" && !isSteer;
        group.records.push({
          kind:"dialogue",
          role:item.type === "user_message" ? "user" : "assistant",
          starter,
          itemId:item.id,
          messageId:item.messageId ?? null,
          turnId:row.id,
          turnOrder:row.turn,
          ordinal:turnlessUser ? null : ordinal,
          at:when,
          size:text.length
        });
      }
      return;
    }
    const output = toolOutput(item);
    if (!output) return;
    const { text, truncated, label } = output;
    const finished = isFinished(item);
    const fileOutput = returnsFileText(item);
    const needsBody = text == null || (item.type === "file_change" && truncated);
    if (!needsBody && text && Number.isFinite(at) && finished) {
      group.records.push({
        kind:"tool", fileOutput,
        itemId:item.id,
        messageId:null,
        turnId:row.id,
        turnOrder:row.turn,
        ordinal,
        at,
        size:text.length
      });
    }
    const point = { turnId:row.id, runId:row.runId, run:row.run, turn:row.turn };
    const canFetchBody = needsBody && finished && (item.outputOmitted || item.type === "file_change");
    const candidate = canFetchBody
      ? { id:item.id, type:item.type, group:group.id, at:Number.isFinite(at) ? at : null, ordinal, ...(fileOutput && {fileOutput}), ...point }
      : null;
    if (candidate) group.omitted.push(candidate);
    if (selected && !selected.has(row.id)) return;
    total++;
    if (needsBody) {
      if (candidate) {
        pending.push(candidate);
        pendingById.set(candidate.id, candidate);
      }
      return;
    }
    measured++;
    if (!text) return;
    const length = bytes.encode(text).byteLength;
    if (ranking.length === 3 && length <= ranking[2].bytes) return;
    ranking.push({ ...point, label, bytes:length });
    ranking.sort((a, b) => b.bytes - a.bytes);
    ranking.length = Math.min(3, ranking.length);
  }
  // Full objects, when present, precede reduced visible overlays for the same item.
  for (const item of projection.turnItems ?? []) visit(item);
  for (const entry of projection.visibleTurnItems ?? []) {
    if (entry.visibility === "local" && entry.sourceThreadId === threadId) visit(entry.item);
  }
  for (const message of messageById.values()) {
    if (message.role !== "assistant" || !message.nodeId) continue;
    const node = nodeById.get(message.nodeId);
    if (!node || node.kind !== "assistant_message") continue;
    const row = owned.get(node.providerTurnId);
    if (!row || node.runId !== row.runId || message.runId !== row.runId ||
        node.providerThreadId !== turns.get(row.id)?.providerThreadId) continue;
    const list = turnItemsByRow.get(row.id);
    if (list?.some(item => item.type === "assistant_message" && (item.messageId === message.id || item.nodeId === message.nodeId))) continue;
    const targetList = list ?? [];
    if (!list) turnItemsByRow.set(row.id, targetList);
    targetList.push({
      id:`msg:${message.id}`,
      type:"assistant_message",
      status:node.status === "completed" && message.streaming !== true ? "completed" : (message.streaming === true ? "running" : node.status),
      ordinal:null,
      startedAt:NaN,
      completedAt:date(node.completedAt),
      at:date(node.completedAt ?? message.updatedAt ?? message.createdAt),
      deferredLastOrdinal:null,
      phase:null,
      delivery:null,
      streaming:message.streaming === true,
      messageId:message.id,
      nodeId:message.nodeId
    });
  }
  for (const row of owned.values()) {
    if (!row) continue;
    const run = runById.get(row.runId);
    const starter = messageById.get(run?.userMessageId);
    if (starter && !messageIds.has(starter.id) && starter.role === "user" && starter.text && starter.runId === row.runId) {
      const at = date(starter.createdAt);
      const firstId = firstAttemptTurnByRun.get(run.id);
      const starterRowId = firstId && owned.get(firstId)?.runId === run.id ? firstId : rowsByRun.get(run.id)?.[0]?.id;
      if (Number.isFinite(at) && row.id === starterRowId) {
        groupOf(row).records.push({
          kind:"dialogue",
          role:"user",
          starter:true,
          itemId:null,
          messageId:starter.id,
          turnId:row.id,
          turnOrder:row.turn,
          ordinal:null,
          at,
          size:starter.text.length
        });
        messageIds.add(starter.id);
      }
    }
  }
  const requested = new Set(data.rows.map(r => r.id));
  const earlierPending = [], earlierPendingIds = new Set();
  for (const row of owned.values()) {
    if (!row || !requested.has(row.id)) continue;
    const turn = turns.get(row.id), last = turn.tokenUsage;
    row.lastInput = nonnegative(last?.inputTokens);
    row.lastCached = nonnegative(last?.cachedInputTokens);
    if (row.lastCached > row.lastInput || row.lastInput == null) row.lastCached = null;
    const limit = compactThreshold(last?.autoCompactThreshold, row.max);
    if (limit != null) row.autoCompactThreshold = limit;
    if (row.lastInput == null) continue;

    // A model turn can contain multiple API requests. Use the confirmed final
    // request boundary when available, falling back to turn start only when no
    // compaction occurred during the turn.
    const turnStart = date(turn.startedAt), usageAt = date(last?.updatedAt), completedAt = date(turn.completedAt);
    const readAt = Number.isFinite(usageAt) ? usageAt : completedAt;
    const rowNativeKey = nativeKeyOf(turn);
    const streamResets = (resets.get(turn.providerThreadId) ?? []).filter(ev =>
      ev.nativeKey == null || rowNativeKey == null || ev.nativeKey === rowNativeKey);
    const resetDuringTurn = streamResets.some(ev => {
      if (ev.turnOrder != null && row.turn != null && ev.turnOrder > row.turn) return false;
      if (ev.turnId === row.id) return !Number.isFinite(ev.at) || !Number.isFinite(readAt) || ev.at <= readAt;
      return Number.isFinite(ev.at) && Number.isFinite(turnStart) && Number.isFinite(readAt) && turnStart < ev.at && ev.at <= readAt;
    });
    const runSteers = (runSteersByRun.get(row.runId) ?? []).filter(steer =>
      !steer.providerThreadId || steer.providerThreadId === turn.providerThreadId);
    const resolved = resolveTargetBoundary(row, turn, turnStart, usageAt, streamResets, turnItemsByRow.get(row.id) ?? [], runSteers, messageById);
    const compactedDuringTurn = resetDuringTurn || resolved.reason === "compaction_after_boundary";

    let window = null;
    if (resolved.ok) {
      window = { ...resolved, compactedDuringTurn, fallbackReason:null };
    } else if (!compactedDuringTurn && Number.isFinite(turnStart)) {
      let latestReset = null;
      for (const ev of streamResets) {
        if (ev.turnId === row.id) continue;
        if (ev.turnOrder != null && row.turn != null && ev.turnOrder >= row.turn) continue;
        if (Number.isFinite(ev.at) && ev.at > turnStart) continue;
        if (!Number.isFinite(ev.at) && !(ev.turnOrder != null && row.turn != null && ev.turnOrder < row.turn)) continue;
        if (!latestReset || comparePosition(ev, latestReset) >= 0) latestReset = ev;
      }
      window = {
        basis:"turn_start",
        source:"turn_started_at",
        at:turnStart,
        ordinal:null,
        targetItemId:null,
        targetMessageId:null,
        reset:latestReset,
        compactedDuringTurn:false,
        fallbackReason:resolved.reason
      };
    } else {
      row.inputBoundary = {
        status:"unavailable",
        basis:null,
        compactedDuringTurn,
        reason:compactedDuringTurn ? "compacted_during_turn" : "missing_turn_start",
        detail:resolved.reason
      };
      continue;
    }

    const group = groupOf(row);
    const bound = { basis:window.basis, at:window.at, turnId:row.id, turnOrder:row.turn, ordinal:window.ordinal };
    let dialogue = 0, tool = 0, fileCharacters = 0, omittedTools = 0;
    for (const entry of group.records) {
      if (!isAfterReset(entry, window.reset) || !isBeforeBoundary(entry, bound, window.targetItemId, window.targetMessageId)) continue;
      if (entry.kind === "dialogue") dialogue += entry.size;
      else if (entry.kind === "tool") {
        tool += entry.size;
        if (entry.fileOutput) fileCharacters += entry.size;
      }
    }
    for (const candidate of group.omitted) {
      if (!Number.isFinite(candidate.at)) continue;
      const entry = toolWindowEntry(candidate);
      if (!isAfterReset(entry, window.reset) || !isBeforeBoundary(entry, bound)) continue;
      omittedTools++;
      if (!pendingById.has(candidate.id) && !earlierPendingIds.has(candidate.id)) {
        earlierPendingIds.add(candidate.id);
        earlierPending.push(candidate);
      }
    }
    const sinceAt = Number.isFinite(window.reset?.at) ? window.reset.at : null;
    row.visibleInput = {
      group:group.id,
      basis:window.basis,
      boundarySource:window.source,
      compactedDuringTurn:window.compactedDuringTurn,
      at:window.at,
      since:sinceAt,
      turnId:row.id,
      turn:row.turn,
      ordinal:window.ordinal,
      sinceTurnId:window.reset?.turnId ?? null,
      sinceTurn:window.reset?.turnOrder ?? null,
      sinceOrdinal:window.reset?.ordinal ?? null,
      dialogue,
      tool,
      ...(fileCharacters && {fileCharacters}),
      omittedTools,
      ...(window.fallbackReason && { fallbackReason:window.fallbackReason })
    };
    row.inputBoundary = {
      status:"ready",
      basis:window.basis,
      source:window.source,
      at:window.at,
      since:sinceAt,
      compactedDuringTurn:window.compactedDuringTurn,
      omittedTools,
      ...(window.fallbackReason && { fallbackReason:window.fallbackReason })
    };
    estimateComposition(row);
  }
  const active = projection.thread.activeProviderThreadId;
  const context = projection.providerThreads?.find(p => p.id === active)?.contextUsage;
  if (data.current) {
    const last = data.rows.findLast(row => turns.get(row.id)?.providerThreadId === active && row.autoCompactThreshold != null);
    const threshold = last?.autoCompactThreshold ?? compactThreshold(context?.autoCompactThreshold, data.current.max);
    if (threshold != null) data.current.autoCompactThreshold = threshold;
  }
  data.topTools = ranking;
  data.topToolCoverage = { measured, total };
  data.pendingToolOutputs = pending.reverse();
  if (earlierPending.length) data.earlierPendingToolOutputs = earlierPending.reverse();
  data.topToolsPartial = !!(data.cropped || data.deferred || measured < total);
  return data;
}
