const stopped = new Set(["failed", "interrupted", "cancelled"]);
const tools = new Set(["reasoning", "command_execution", "file_change", "file_search", "web_search", "dynamic_tool", "todo_list"]);

function localItem(projected, threadId) {
  if (projected?.visibility === "local" && projected.item?.threadId === threadId &&
      (!projected.sourceThreadId || projected.sourceThreadId === threadId)) return projected.item;
}

function completedChild(item) {
  return item?.status === "completed" && (item.type === "subagent" || (item.type === "notification" &&
    item.outcome === "completed" && ["delegated_task", "subagent"].includes(item.source?.kind)));
}

function foldableWork(entry, threadId) {
  const item = localItem(entry?.projectedItem, threadId);
  return item && item.runId === entry.runId && !entry.questionAnswer && !entry.requestKind &&
    (tools.has(entry.itemType) || completedChild(item));
}

function processOwner(row, entries, threadId) {
  if (row.kind === "work" && row.groupedEntries?.length) {
    const id = row.groupedEntries[0].runId;
    if (row.groupedEntries.every(entry => entry.runId === id && foldableWork(entry, threadId))) return id;
  }
  if (row.kind === "work-toggle") {
    const first = entries.get(row.groupId?.slice("work-group:".length))?.entry;
    if (first?.runId === row.runId && foldableWork(first, threadId)) return row.runId;
  }
  if (row.kind === "context-compaction" && !row.active && !row.failed) {
    return localItem(entries.get(row.id)?.entry?.projectedItem, threadId)?.runId;
  }
  return null;
}

function commentary(entry) {
  const item = entry.projectedItem?.item;
  return entry.kind === "message" && entry.message.role === "assistant" && !entry.message.streaming &&
    !entry.message.attachments?.length && item?.type === "assistant_message" && item.phase === "commentary" &&
    item.delivery !== "async" && !!entry.message.text?.trim();
}

function projectProgress(entry) {
  return { kind: "message", id: entry.id, createdAt: entry.createdAt, message: entry.message,
    projectedItem: entry.projectedItem, showAssistantMeta: false, suppressEmptyResponse: true,
    showAssistantCopyButton: false, assistantCopyStreaming: false };
}

// Earlier-history pages add projected items, but not their run records. Use
// the same root failure / confirmed stop that T3 displays, or T3's own fold.
// Never infer failure from a failed tool, child, retry or interruption request.
function turnGroups(props, source, threadId, flags) {
  const known = new Map(props.runs.filter(run => run.threadId === threadId).map(run => [run.id, run]));
  const native = new Set(source.filter(row => row.kind === "turn-fold").map(row => row.runId));
  const historical = new Map();
  for (const entry of props.timelineEntries) {
    const item = localItem(entry.projectedItem ?? entry.entry?.projectedItem, threadId);
    if (!item?.runId || known.has(item.runId) || item.runId === props.runningRunId || item.runId === props.latestRun?.runId ||
        entry.attempt?.status === "superseded") continue;
    let status;
    if (item.type === "error" && item.parentItemId === null && item.status === "failed" && !item.retry) status = "failed";
    else if (item.type === "run_interrupt_result" && ["completed", "interrupted", "cancelled"].includes(item.status)) status = "interrupted";
    else if (item.type === "assistant_message" && item.phase === "final_answer" && item.delivery !== "async" &&
        !entry.message?.streaming && item.status === "completed") status = "completed";
    else if (!historical.has(item.runId) && native.has(item.runId)) status = "settled";
    if (status) historical.set(item.runId, { id: item.runId, threadId, status });
  }
  const groups = new Map();
  for (const run of [...known.values(), ...historical.values()]) {
    if ((!stopped.has(run.status) && !(flags.progress && ["completed", "settled"].includes(run.status))) || run.id === props.runningRunId ||
        (props.latestRun?.runId === run.id && (props.isWorking || props.latestRun.status !== run.status))) continue;
    groups.set(run.id, { run, updates: [], ids: new Set(), childRows: new Map(), hasAnswer: false });
  }
  return groups;
}

export function turnProcessRows(props, source, flags, choices) {
  const controls = new Map(), progress = new Map(), result = { rows: source, controls, progress };
  const scope = props.displayThreadKey ?? props.routeThreadKey, prefix = `${props.activeThreadEnvironmentId}:`;
  if ((!flags.fold && !flags.progress) || !scope?.startsWith(prefix) || props.syncing || props.detailBehindShell || props.findExpanded) return result;
  const threadId = scope.slice(prefix.length), groups = turnGroups(props, source, threadId, flags);
  const citedId = props.citationRequest?.citation?.messageId;
  if (citedId) {
    const cited = props.timelineEntries.find(entry => entry.id === citedId || entry.message?.id === citedId);
    if (cited) groups.delete(cited.message?.runId ?? cited.runId ?? cited.proposedPlan?.runId ?? cited.entry?.runId ?? cited.projectedItem?.item?.runId);
  }
  if (!groups.size) return result;
  const entries = new Map(), segments = new Map(), segmentUpdates = new Map();
  for (const entry of props.timelineEntries) {
    entries.set(entry.id, entry);
    const group = groups.get(entry.message?.runId);
    if (!group || localItem(entry.projectedItem, threadId)?.runId !== group.run.id) continue;
    if (entry.message.streaming) { groups.delete(group.run.id); continue; }
    if (entry.message.role === "user" && ["steer", "promoted_queued_to_steer"].includes(entry.message.inputIntent)) {
      const segment = `${group.run.id}:steer:${entry.id}`;
      segments.set(segment, group); group.segment = segment;
    }
    if (commentary(entry)) {
      group.updates.push(entry);
      const segment = group.segment ?? group.run.id;
      if (!segmentUpdates.has(segment)) segmentUpdates.set(segment, []);
      segmentUpdates.get(segment).push(entry);
    } else if (entry.message.role === "assistant" && (entry.message.text?.trim() || entry.message.attachments?.length)) group.hasAnswer = true;
  }
  const pendingInsert = new Map(), omit = new Set();
  const present = new Set(source.map(row => row.id));
  for (const row of source) {
    const group = groups.get(row.runId ?? row.message?.runId) ?? segments.get(row.runId);
    if (row.kind === "turn-fold" && group && groups.has(group.run.id)) {
      group.native = true;
      if (!flags.progress || row.expanded) continue;
      const available = (segmentUpdates.get(row.runId) ?? []).filter(entry => !present.has(entry.id));
      if (!available.length) continue;
      const choiceKey = JSON.stringify([scope, row.runId]);
      const showUpdates = choices.get(choiceKey)?.progress === true;
      controls.set(row.id, { run: group.run, choiceKey, native: true, collapsed: true, showUpdates, count: available.length });
      if (showUpdates) pendingInsert.set(row.id, available.map(projectProgress));
      continue;
    }
    if (row.kind === "message" && row.message.role === "user" && group && localItem(row.projectedItem, threadId)?.runId === group.run.id &&
        (row.message.id === group.run.userMessageId || (!group.prompt && ["turn_start", "queued_turn"].includes(row.message.inputIntent)))) {
      group.prompt = row;
    }
    if (row.kind === "event" && ["subagent", "notification"].includes(row.projectedItem?.item?.type)) {
      const owner = groups.get(localItem(row.projectedItem, threadId)?.runId);
      if (!owner) continue;
      const members = row.subagents ?? [row.projectedItem];
      const remaining = members.filter(member => {
        const item = localItem(member, threadId);
        return item?.runId !== owner.run.id || !completedChild(item);
      });
      if (!remaining.length) owner.ids.add(row.id);
      else if (remaining.length < members.length) {
        // T3 uses projectedItem for a single row and subagents for a group.
        // Preserve its list key and native links when only part of a group folds.
        owner.childRows.set(row.id, { ...row, projectedItem: remaining[0], subagents: remaining });
      }
      continue;
    }
    const owner = groups.get(processOwner(row, entries, threadId));
    if (owner) owner.ids.add(row.id);
  }
  const replacements = new Map();
  for (const group of groups.values()) {
    const { run, updates, ids } = group;
    if (flags.progress) for (const entry of updates) progress.set(entry.id, "update");
    if (group.native || !flags.fold || !stopped.has(run.status) || !group.prompt) continue;
    const choiceKey = JSON.stringify([scope, run.id]), choice = choices.get(choiceKey);
    const collapsed = choice?.folded === true;
    const last = group.hasAnswer ? null : updates.findLast(entry => present.has(entry.id))?.id;
    const available = updates.filter(entry => entry.id !== last && present.has(entry.id));
    for (const entry of available) ids.add(entry.id);
    if (!ids.size && !group.childRows.size) continue;
    const count = collapsed && flags.progress ? available.length : 0;
    const showUpdates = count > 0 && choice?.progress === true;
    controls.set(group.prompt.id, { run, choiceKey, native: false, collapsed, showUpdates, last: collapsed ? last : null, count });
    if (!collapsed) continue;
    if (last) progress.set(last, "last");
    for (const [id, row] of group.childRows) replacements.set(id, row);
    for (const id of ids) omit.add(id);
    if (showUpdates) for (const entry of available) omit.delete(entry.id);
  }
  if (!pendingInsert.size && !replacements.size && !omit.size) return result;
  const order = pendingInsert.size ? new Map(props.timelineEntries.map((entry, index) => [entry.id, index])) : null;
  const rows = [];
  let pending = [];
  for (const row of source) {
    // T3 can retain individual responses or resource cards inside a native
    // fold. Interleave revealed progress with those rows in transcript order.
    if (pending.length) {
      const position = order.get(row.id) ?? order.get(row.groupedEntries?.[0]?.id);
      const boundary = row.kind === "turn-fold" ? Infinity : position;
      if (boundary !== undefined) {
        const split = pending.findIndex(update => order.get(update.id) >= boundary);
        rows.push(...pending.splice(0, split < 0 ? pending.length : split));
      }
    }
    if (!omit.has(row.id)) rows.push(replacements.get(row.id) ?? row);
    const insert = pendingInsert.get(row.id);
    if (insert) pending = insert;
  }
  rows.push(...pending);
  result.rows = rows;
  return result;
}
