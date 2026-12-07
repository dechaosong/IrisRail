const stopped = new Set(["failed", "interrupted", "cancelled"]);
const tools = new Set(["reasoning", "command_execution", "file_change", "file_search", "web_search", "dynamic_tool", "todo_list"]);

function normalWork(entry) {
  return tools.has(entry.itemType) && !entry.questionAnswer && !entry.requestKind;
}

// Work rows can represent multiple items. Never assign mixed, interactive or
// unknown rows to a fold just because they happen to follow the same prompt.
function processOwner(row, entries) {
  if (row.kind === "work" && row.groupedEntries?.length) {
    const id = row.groupedEntries[0].runId;
    if (row.groupedEntries.every(entry => entry.runId === id && entry.projectedItem?.visibility === "local" && normalWork(entry))) return id;
  }
  if (row.kind === "work-toggle") {
    const first = entries.get(row.groupId?.slice("work-group:".length))?.entry;
    if (first?.projectedItem?.visibility === "local" && normalWork(first)) return row.runId;
  }
  if (row.kind === "context-compaction" && !row.active && !row.failed) return entries.get(row.id)?.entry?.runId;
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

export function turnProcessRows(props, source, flags, choices) {
  const controls = new Map(), scope = props.displayThreadKey ?? props.routeThreadKey, groups = new Map();
  if ((!flags.fold && !flags.progress) || !scope || props.syncing || props.detailBehindShell || props.findExpanded) return { rows: source, controls };
  for (const run of props.runs) {
    if ((!stopped.has(run.status) && (run.status !== "completed" || !flags.progress)) || run.id === props.runningRunId ||
        (props.latestRun?.runId === run.id && (props.isWorking || props.latestRun.status !== run.status)) ||
        !run.threadId || scope !== `${props.activeThreadEnvironmentId}:${run.threadId}`) continue;
    groups.set(run.id, { run, updates: [], ids: new Set(), hasAnswer: false });
  }
  const citedId = props.citationRequest?.citation?.messageId;
  if (citedId) {
    const cited = props.timelineEntries.find(entry => entry.id === citedId || entry.message?.id === citedId);
    if (cited) groups.delete(cited.message?.runId ?? cited.runId ?? cited.proposedPlan?.runId);
  }
  if (!groups.size) return { rows: source, controls };
  const entries = new Map(), segments = new Map(), segmentUpdates = new Map();
  for (const entry of props.timelineEntries) {
    entries.set(entry.id, entry);
    const group = groups.get(entry.message?.runId);
    if (!group || entry.projectedItem?.visibility !== "local" || entry.projectedItem.item?.threadId !== group.run.threadId) continue;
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
    if (row.kind === "message" && row.message.role === "user" && group && row.projectedItem?.visibility === "local" &&
        (row.message.id === group.run.userMessageId || (!group.prompt && row.message.inputIntent === "turn_start"))) {
      group.prompt = row;
    }
    const owner = groups.get(processOwner(row, entries));
    if (owner) owner.ids.add(row.id);
  }
  for (const group of groups.values()) {
    const { run, updates, ids } = group;
    if (group.native || !flags.fold || !stopped.has(run.status) || !group.prompt) continue;
    const choiceKey = JSON.stringify([scope, run.id]), choice = choices.get(choiceKey);
    const collapsed = choice?.folded === true;
    const last = group.hasAnswer ? null : updates.findLast(entry => present.has(entry.id))?.id;
    const available = updates.filter(entry => entry.id !== last && present.has(entry.id));
    for (const entry of available) ids.add(entry.id);
    if (!ids.size) continue;
    const count = collapsed && flags.progress ? available.length : 0;
    const showUpdates = count > 0 && choice?.progress === true;
    controls.set(group.prompt.id, { run, choiceKey, native: false, collapsed, showUpdates, last: collapsed ? last : null, count });
    if (!collapsed) continue;
    for (const id of ids) omit.add(id);
    if (showUpdates) for (const entry of available) omit.delete(entry.id);
  }
  if (!omit.size && !pendingInsert.size) return { rows: source, controls };
  if (!pendingInsert.size) return { rows: source.filter(row => !omit.has(row.id)), controls };
  const order = new Map(props.timelineEntries.map((entry, index) => [entry.id, index]));
  const rows = [];
  let pending = [];
  for (const row of source) {
    const position = order.get(row.id) ?? order.get(row.groupedEntries?.[0]?.id);
    // T3 can retain individual responses or resource cards inside a native
    // fold. Interleave revealed progress with those rows in transcript order.
    if (pending.length && (position !== undefined || row.kind === "turn-fold")) {
      const boundary = row.kind === "turn-fold" ? Infinity : position;
      const split = pending.findIndex(update => order.get(update.id) >= boundary);
      rows.push(...pending.splice(0, split < 0 ? pending.length : split));
    }
    if (!omit.has(row.id)) rows.push(row);
    const insert = pendingInsert.get(row.id);
    if (insert) pending = insert;
  }
  rows.push(...pending);
  return { rows, controls };
}
