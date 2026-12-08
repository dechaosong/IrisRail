const stopped = new Set(["failed", "interrupted", "cancelled"]);
const tools = new Set(["reasoning", "command_execution", "file_change", "file_search", "web_search", "dynamic_tool", "todo_list"]);
const steer = new Set(["steer", "promoted_queued_to_steer"]);

function localItem(projected, threadId) {
  if (projected?.visibility === "local" && projected.item?.threadId === threadId &&
      (!projected.sourceThreadId || projected.sourceThreadId === threadId)) return projected.item;
}

function completedChild(item) {
  return item?.status === "completed" && (item.type === "subagent" || (item.type === "notification" &&
    item.outcome === "completed" && ["delegated_task", "subagent"].includes(item.source?.kind)));
}

function workOwner(entry, threadId) {
  const item = localItem(entry?.projectedItem, threadId);
  if (!item?.runId || item.runId !== entry.runId || entry.questionAnswer || entry.requestKind) return;
  if (tools.has(item.type) || completedChild(item) ||
      (item.type === "error" && item.retry && item.status === "completed")) return item.runId;
}

function workGroupOwner(row, timeline, indexById, threadId) {
  const start = indexById.get(row.groupId?.slice("work-group:".length));
  if (start === undefined || !row.runId) return;
  // T3 can filter entries out of a work group. Check every member up to its
  // recorded end, including when the user has already opened the details.
  for (let i = start; i < timeline.length; i++) {
    const entry = timeline[i].entry;
    if (workOwner(entry, threadId) !== row.runId) return;
    if (row.historyEndOrdinal == null) return row.hiddenCount === 1 ? row.runId : undefined;
    const ordinal = entry.projectedItem.item.ordinal;
    if (ordinal === row.historyEndOrdinal) return row.runId;
    if (ordinal == null || ordinal > row.historyEndOrdinal) return;
  }
}

function isProcessMessage(message, item, threadId) {
  if (message.streaming || item.streaming || message.attachments?.length || item.attachments?.length) return false;
  if (item.type === "assistant_message") return message.role === "assistant" &&
    item.phase === "commentary" && item.delivery !== "async";
  return item.type === "user_message" && message.role === "user" && item.createdBy === "agent" && !item.context?.records?.length &&
    !!item.senderThreadId && item.senderThreadId !== threadId && steer.has(item.inputIntent);
}

function entryItem(entry, threadId) {
  return localItem(entry?.projectedItem ?? entry?.entry?.projectedItem, threadId);
}

// T3 supplies Effect DateTime.Utc on projected items/runs and ISO strings on summaries/messages.
function timestamp(value) {
  if (typeof value === "string") {
    // Date.parse silently rolls February 30 into March, and accepts local dates.
    const day = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
    if (!day) return;
    const ms = Date.parse(value), midnight = Date.parse(`${day}T00:00:00Z`);
    if (Number.isFinite(ms) && Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(day)) return ms;
  } else {
    const ms = value?.epochMilliseconds;
    if (Number.isSafeInteger(ms) && Math.abs(ms) <= 8.64e15) return ms;
  }
}

function terminalStatus(item) {
  if (item.type === "error" && item.parentItemId === null && item.status === "failed" &&
      !item.id?.startsWith("turn-item:runtime-request-delivery-failure:")) return "failed";
  if (item.type === "run_interrupt_result" && ["completed", "interrupted", "cancelled"].includes(item.status)) return "interrupted";
}

// With no attempt/node metadata after paging, T3's provider failure ID still identifies
// its terminal row (including numbered Codex retry episodes). Other parentless errors
// can be ordinary request delivery failures on the same run.
function providerFailureItem(item) {
  if (!item.providerTurnId || typeof item.id !== "string") return false;
  const native = /^turn-item:provider:[^:]+:native-item:([^:]+)$/.exec(item.id)?.[1];
  const key = encodeURIComponent(`terminal-failure:${item.providerTurnId}`);
  return native === key || (native?.startsWith(key) && /^%3A\d+$/.test(native.slice(key.length)));
}

function matchesStop(status, eventStatus) {
  return status === eventStatus || (status === "cancelled" && eventStatus === "interrupted");
}

// Older pages contain items without their run record. A root failure can carry
// retry counts too; the item's status distinguishes an exhausted retry from a
// recovered one. A later final reply or a superseded attempt owns no failure.
function stoppedRuns(props, source, threadId) {
  const known = new Map(props.runs.filter(run => run.threadId === threadId).map(run => [run.id, run]));
  const latest = props.latestRun;
  if (latest?.runId && !known.has(latest.runId)) known.set(latest.runId, { ...latest, threadId, id: latest.runId });
  const unavailable = new Set(source.filter(row => row.kind === "turn-fold").map(row => row.runId));
  const attempts = new Map(), historical = new Map(), terminal = new Map(), visibleStarts = new Map();
  for (const entry of props.timelineEntries) {
    const { attempt } = entry, item = entryItem(entry, threadId);
    if (attempt && item?.runId && item.runId === attempt.runId && attempt.attemptOrdinal > (attempts.get(item.runId)?.attemptOrdinal ?? 0)) {
      attempts.set(item.runId, attempt);
    }
  }
  for (const entry of props.timelineEntries) {
    const item = entryItem(entry, threadId);
    if (!item?.runId) continue;
    const id = item.runId, run = known.get(id), attempt = attempts.get(id);
    if (entry.attempt && (entry.attempt.status === "superseded" || entry.attempt.runId !== id ||
        (attempt && entry.attempt.id !== attempt.id) || (run?.activeAttemptId && entry.attempt.id !== run.activeAttemptId))) continue;
    if (entry.message?.streaming) unavailable.add(id);
    if (run && !stopped.has(run.status)) continue;
    if (!visibleStarts.has(id) && (tools.has(item.type) ||
        (item.type === "assistant_message" && item.phase === "commentary" && item.delivery !== "async"))) {
      const start = timestamp(item.startedAt) ?? timestamp(entry.createdAt);
      if (start !== undefined) visibleStarts.set(id, start);
    }
    const status = terminalStatus(item);
    if (status) {
      if (attempt && !matchesStop(attempt.status, status)) continue;
      const linkedAttempt = entry.attempt ?? (item.nodeId && item.nodeId === attempt?.rootNodeId ? attempt : undefined);
      if (run?.activeAttemptId && linkedAttempt && run.activeAttemptId !== linkedAttempt.id) continue;
      const rootNode = linkedAttempt?.rootNodeId ?? run?.rootNodeId;
      if (rootNode && item.nodeId !== rootNode) continue;
      historical.set(id, status);
      if (item.type === "run_interrupt_result" || providerFailureItem(item) ||
          (item.nodeId && item.nodeId === rootNode)) {
        terminal.set(id, { status, at: timestamp(linkedAttempt?.completedAt) ?? timestamp(item.completedAt) });
      }
    } else if (item.type === "assistant_message" && item.phase === "final_answer" && item.delivery !== "async" && item.status === "completed") {
      historical.delete(id);
      terminal.delete(id);
    }
  }
  for (const [id, status] of historical) if (!known.has(id)) known.set(id, { id, threadId, status });
  const groups = new Map();
  for (const run of known.values()) {
    if (stopped.has(run.status) && !unavailable.has(run.id) && run.id !== props.runningRunId &&
        !(run.id === latest?.runId && (props.isWorking || latest.status !== run.status))) {
      const summary = latest?.runId === run.id ? latest : undefined;
      const started = timestamp(run.startedAt) ?? timestamp(summary?.startedAt);
      const completed = timestamp(run.completedAt) ?? timestamp(summary?.completedAt);
      const attempt = attempts.get(run.id), marker = terminal.get(run.id);
      const attemptEnd = attempt && run.activeAttemptId === attempt.id && matchesStop(run.status, attempt.status)
        ? timestamp(attempt.completedAt) : undefined;
      const end = completed ?? attemptEnd ?? (marker && matchesStop(run.status, marker.status) ? marker.at : undefined);
      groups.set(run.id, { run, started, end, exact: started !== undefined && completed !== undefined,
        visibleStart: visibleStarts.get(run.id), hide: new Set(), partial: new Map() });
    }
  }
  return groups;
}

export function turnProcessRows(props, source, choices) {
  const controls = new Map(), result = { rows: source, controls };
  const scope = props.displayThreadKey ?? props.routeThreadKey, prefix = `${props.activeThreadEnvironmentId}:`;
  if (!scope?.startsWith(prefix) || props.syncing || props.detailBehindShell || props.findExpanded) return result;
  const threadId = scope.slice(prefix.length), timeline = props.timelineEntries;
  const groups = stoppedRuns(props, source, threadId);
  const citedId = props.citationRequest?.citation?.messageId;
  if (citedId) {
    const cited = timeline.find(entry => entry.id === citedId || entry.message?.id === citedId);
    if (cited) groups.delete(cited.message?.runId ?? cited.runId ?? cited.proposedPlan?.runId ?? entryItem(cited, threadId)?.runId);
  }
  if (!groups.size) return result;
  const indexById = new Map(timeline.map((entry, i) => [entry.id, i]));
  for (const row of source) {
    if (row.kind === "message" || row.kind === "assistant-meta") {
      const item = localItem(row.projectedItem ?? timeline[indexById.get(row.message.id)]?.projectedItem, threadId);
      const group = groups.get(item?.runId);
      if (!group || row.message.runId !== item.runId) continue;
      if (row.kind === "message" && row.message.role === "user" &&
          (group.run.userMessageId ? row.message.id === group.run.userMessageId :
            !group.prompt && ["turn_start", "queued_turn"].includes(row.message.inputIntent))) group.prompt = row;
      else if (isProcessMessage(row.message, item, threadId)) group.hide.add(row.id);
    } else if (row.kind === "work" && row.groupedEntries?.length) {
      const group = groups.get(workOwner(row.groupedEntries[0], threadId));
      if (group && row.groupedEntries.every(entry => workOwner(entry, threadId) === group.run.id)) group.hide.add(row.id);
    } else if (row.kind === "work-toggle") {
      groups.get(workGroupOwner(row, timeline, indexById, threadId))?.hide.add(row.id);
    } else if (row.kind === "context-compaction" && !row.active && !row.failed) {
      groups.get(entryItem(timeline[indexById.get(row.id)], threadId)?.runId)?.hide.add(row.id);
    } else if (row.kind === "event" && ["subagent", "notification"].includes(row.projectedItem.item.type)) {
      const group = groups.get(localItem(row.projectedItem, threadId)?.runId);
      if (!group) continue;
      const members = row.subagents ?? [row.projectedItem];
      const remaining = members.filter(member => {
        const item = localItem(member, threadId);
        return item?.runId !== group.run.id || !completedChild(item);
      });
      if (!remaining.length) group.hide.add(row.id);
      else if (remaining.length < members.length) group.partial.set(row.id, { ...row, projectedItem: remaining[0], subagents: remaining });
    }
  }
  const hidden = new Set(), replacements = new Map();
  for (const { run, prompt, hide, partial, started, end, exact, visibleStart } of groups.values()) {
    if (!prompt || (!hide.size && !partial.size)) continue;
    const choiceKey = JSON.stringify([scope, run.id]), collapsed = choices.has(choiceKey);
    // A queued prompt can predate all work. Only a regular turn-start message can
    // bound a visible interval in the absence of a run start or visible activity.
    const promptStart = prompt.message.inputIntent === "turn_start" ? timestamp(prompt.message.createdAt) : undefined;
    const start = started ?? visibleStart ?? promptStart;
    const elapsed = end !== undefined && start !== undefined && end >= start ? end - start : undefined;
    controls.set(prompt.id, { run, choiceKey, collapsed, elapsed, exact, end });
    if (collapsed) {
      for (const id of hide) hidden.add(id);
      for (const [id, row] of partial) replacements.set(id, row);
    }
  }
  if (hidden.size || replacements.size) result.rows = source.filter(row => !hidden.has(row.id)).map(row => replacements.get(row.id) ?? row);
  return result;
}
