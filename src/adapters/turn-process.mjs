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

// Older pages contain items without their run record. A root failure can carry
// retry counts too; the item's status distinguishes an exhausted retry from a
// recovered one. A later final reply or a superseded attempt owns no failure.
function stoppedRuns(props, source, threadId) {
  const known = new Map(props.runs.filter(run => run.threadId === threadId).map(run => [run.id, run]));
  const latest = props.latestRun;
  if (latest?.runId && !known.has(latest.runId)) known.set(latest.runId, { ...latest, threadId, id: latest.runId });
  const unavailable = new Set(source.filter(row => row.kind === "turn-fold").map(row => row.runId));
  const historical = new Map();
  for (const entry of props.timelineEntries) {
    const item = entryItem(entry, threadId);
    if (!item?.runId || entry.attempt?.status === "superseded") continue;
    if (entry.message?.streaming) unavailable.add(item.runId);
    if (known.has(item.runId)) continue;
    if (item.type === "error" && item.parentItemId === null && item.status === "failed") historical.set(item.runId, "failed");
    else if (item.type === "run_interrupt_result" && ["completed", "interrupted", "cancelled"].includes(item.status)) historical.set(item.runId, "interrupted");
    else if (item.type === "assistant_message" && item.phase === "final_answer" && item.delivery !== "async" &&
        item.status === "completed") historical.delete(item.runId);
  }
  for (const [id, status] of historical) known.set(id, { id, threadId, status });
  const groups = new Map();
  for (const run of known.values()) {
    if (stopped.has(run.status) && !unavailable.has(run.id) && run.id !== props.runningRunId &&
        !(run.id === latest?.runId && (props.isWorking || latest.status !== run.status))) {
      groups.set(run.id, { run, hide: new Set(), partial: new Map() });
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
  for (const { run, prompt, hide, partial } of groups.values()) {
    if (!prompt || (!hide.size && !partial.size)) continue;
    const choiceKey = JSON.stringify([scope, run.id]), collapsed = choices.has(choiceKey);
    controls.set(prompt.id, { run, choiceKey, collapsed });
    if (collapsed) {
      for (const id of hide) hidden.add(id);
      for (const [id, row] of partial) replacements.set(id, row);
    }
  }
  if (hidden.size || replacements.size) result.rows = source.filter(row => !hidden.has(row.id)).map(row => replacements.get(row.id) ?? row);
  return result;
}
