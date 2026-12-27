import { collaborationRounds } from "./collaboration.mjs";
import { timeMs } from "./metrics.mjs";

function chronology(a, b) {
  const at = timeMs(a.at), bt = timeMs(b.at);
  return (Number.isFinite(at) ? at : Infinity) - (Number.isFinite(bt) ? bt : Infinity);
}

function partial(snapshot) {
  return !!(snapshot.hasMoreHistory || snapshot.historyCursor || snapshot.truncated);
}

function matches(snapshot, ref) {
  return !!ref.threadId && snapshot?.projection?.thread?.id === ref.threadId &&
    (!snapshot.environmentId || snapshot.environmentId === ref.environmentId);
}

// An execution belongs to a member by thread, never by its title or requested model.
// Provider-native tasks without a local thread must retain their own identities.
export function collaborationMembers(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    const key = task.childId ? "thread:" + task.childId : "task:" + task.id;
    if (!groups.has(key)) groups.set(key, { key, childId: task.childId, tasks: [] });
    const group = groups.get(key);
    group.title ||= task.title;
    group.tasks.push(task);
  }
  return [...groups.values()];
}

// This runs before crossing the desktop bridge and on older hosts returning raw
// snapshots. Only the lead's local final answer and the actual parent receipts
// may leave the projection. Never take the latest answer in a reused child.
export function collaborationRecord(snapshot, ref) {
  if (!matches(snapshot, ref)) throw Error("invalid_collaboration_source");
  const p = snapshot.projection;
  const jobs = new Map(), messages = new Map();
  for (const job of p.subagents ?? []) {
    if (job.threadId === ref.threadId && job.id && job.runId && !jobs.has(job.id)) jobs.set(job.id, job);
  }
  const localFinal = new Set();
  for (const row of p.visibleTurnItems ?? []) {
    if (row.visibility === "local" && row.sourceThreadId === ref.threadId && row.item?.type === "assistant_message" &&
        row.item.phase === "final_answer" && !row.item.streaming) localFinal.add(row.item.messageId);
  }
  for (const message of p.messages ?? []) {
    if (message.threadId === ref.threadId && message.id && message.role === "assistant" && !message.streaming &&
        localFinal.has(message.id)) messages.set(message.id, message);
  }
  const runs = new Map((p.runs ?? []).filter(run => run.threadId === ref.threadId).map(run => [run.id, run]));
  const rounds = [];
  for (const round of collaborationRounds({ ...p, subagents: [...jobs.values()] })) {
    if (!round.tasks.length) continue;
    const tasks = round.tasks.map(task => {
      const job = jobs.get(task.id);
      return { ...task, result: typeof job.result === "string" ? job.result : "" };
    });
    tasks.sort((a, b) => chronology({ at: a.startedAt }, { at: b.startedAt }));
    const message = messages.get(round.messageId), run = runs.get(message?.runId);
    const lead = message && run?.status === "completed" && round.runIds.includes(run.id) && message.text ?
      { text: message.text, messageId: message.id, runId: run.id, at: run.completedAt } : null;
    rounds.push({ id: round.id, runIds: round.runIds, tasks, lead, at: runs.get(round.id)?.startedAt ?? tasks[0].startedAt });
  }
  return { threadId: ref.threadId, environmentId: ref.environmentId, partial: partial(snapshot), rounds: rounds.sort(chronology) };
}

// A thread can predate this delegation or be reused many times. Project only
// messages addressed to this round, including steering within an existing run.
export function collaborationInbox(snapshot, ref) {
  if (!matches(snapshot, ref)) throw Error("invalid_collaboration_source");
  const scope = ref.collaboration;
  if (!scope?.parentId || !Array.isArray(scope.taskIds) || !Array.isArray(scope.senders)) throw Error("missing_collaboration_scope");
  const tasks = new Set(scope.taskIds), senders = new Set(scope.senders);
  const p = snapshot.projection, runs = new Map(), seen = new Set(), events = [];
  const fork = p.thread.forkedFrom;
  for (const run of p.runs ?? []) {
    if (run.threadId !== ref.threadId || !run.id || run.status === "rolled_back") continue;
    // Older initial spawns may only have the original parent node on the fork.
    const taskId = run.delegatedTaskId ?? (run.ordinal === 1 && fork?.type === "node" ? fork.nodeId : null);
    if (taskId && tasks.has(taskId)) runs.set(run.id, { taskId, initial: run.userMessageId });
  }
  const initial = new Set(), sources = [];
  let incomplete = partial(snapshot);
  for (const msg of p.messages ?? []) {
    const run = runs.get(msg.runId);
    if (!run || !msg.id || msg.threadId !== ref.threadId || seen.has(msg.id) || msg.streaming) continue;
    seen.add(msg.id);
    if (msg.role !== "user" || !msg.senderThreadId || msg.linkedSender || !senders.has(msg.senderThreadId)) continue;
    if (!msg.text) { incomplete = true; continue; }
    const first = msg.id === run.initial;
    if (first) initial.add(run.taskId);
    events.push({ kind: first ? "request" : run.initial ? "supplement" : "message", taskId: run.taskId,
      from: msg.senderThreadId, to: ref.threadId, runId: msg.runId, messageId: msg.id, at: msg.createdAt, text: msg.text });
  }
  for (const [runId, run] of runs) sources.push({ taskId: run.taskId, runId });
  return { threadId: ref.threadId, environmentId: ref.environmentId, events, sources,
    partial: incomplete || [...tasks].some(id => !initial.has(id)) };
}

export function collaborationExchange(round, parentId, inboxes) {
  const events = [], missing = new Set();
  const members = collaborationMembers(round.tasks);
  const known = new Set([parentId, ...members.map(m => m.childId).filter(Boolean)]);
  for (const member of members) {
    const candidate = member.childId && inboxes.get(member.childId);
    const inbox = candidate?.threadId === member.childId ? candidate : null;
    if (!inbox || inbox.partial) missing.add(member.key);
    const tasks = new Set(member.tasks.map(task => task.id));
    if (inbox) {
      for (const event of inbox.events) {
        if (tasks.has(event.taskId) && known.has(event.from) && event.to === member.childId && event.from !== event.to) {
          // The start of a run describes delivery, not what a peer said.
          const kind = event.from === parentId ? event.kind : "peer";
          events.push({ ...event, kind, member: member.key });
        }
      }
    }
    for (const task of member.tasks) {
      if (!task.result?.trim()) continue;
      const runs = inbox && inbox.sources.filter(source => source.taskId === task.id);
      events.push({ kind: "answer", member: member.key, taskId: task.id, from: member.childId, to: parentId,
        runId: runs?.length === 1 ? runs[0].runId : null, text: task.result, at: task.completedAt, omitted: task.omitted });
    }
  }
  return { events: events.sort(chronology), missing };
}

function* proseLines(text) {
  let fence;
  for (const line of text.split(/\r?\n/)) {
    const block = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
    if (block) {
      if (!fence) fence = block[1];
      else if (block[1].startsWith(fence) && !line.slice(block[0].length).trim()) fence = null;
      continue;
    }
    if (!fence && !/^(?:    |\t)/.test(line)) yield line;
  }
}

// These are attributed statements, not an inferred verdict. Only explicit
// standalone lines outside quotes and code count. A child cannot sign for the lead.
export function collaborationNotes(text, lead = false) {
  const notes = [];
  for (const line of proseLines(text)) {
    const match = /^ {0,3}【协作[｜|]([^｜|【】]{1,80})[｜|]([^｜|【】]{1,80})[｜|](提交|质疑|回应|退回|修订|撤回|复验通过|验收通过|待确认)】\s*(.+)$/.exec(line);
    if (!match) continue;
    const [, issue, version, action, detail] = match.map(value => value.trim());
    if (!issue || !version || !detail || lead !== ["验收通过", "待确认"].includes(action)) continue;
    notes.push({ issue, version, action, detail });
  }
  return notes;
}

// Descriptive labels only. A peer can respond and raise another issue in the
// same message. Never attach a reply to a question just because it came next.
export function peerLabel(text, notes = collaborationNotes(text)) {
  const actions = new Set(notes.map(note => note.action));
  if (/^(?:接受|同意|不接受|不同意|回应)你(?:对|的)/.test(text.trimStart())) actions.add("回应");
  if (actions.size === 2 && actions.has("回应") && actions.has("质疑")) return "回应并质疑";
  return actions.size === 1 ? [...actions][0] : "成员互发";
}

// A recognizable phrase in an old report is only a shortcut to its source.
// Keep the full line (including qualifications) and don't attribute quotes.
export function correctionClue(text) {
  let quote;
  for (const line of proseLines(text)) {
    if (!/质疑|撤回|退回|修订|纠正|更正|修正|复验|复核|仍需修改|不成立|\b(?:retract\w*|corrected|revised|recheck\w*)\b/i.test(line)) continue;
    if (/^\s*(?:>|[“「"])/.test(line)) quote ??= { text: line.trim(), quoted: true };
    else return { text: line.trim(), quoted: false };
  }
  return quote;
}

export function collaborationIssues(round) {
  const issues = new Map(), entries = [];
  for (const task of round.tasks) {
    if (task.status !== "completed" || task.omitted || !task.result) continue;
    for (const note of collaborationNotes(task.result)) entries.push({ ...note, task, at: task.completedAt });
  }
  if (round.lead) {
    for (const note of collaborationNotes(round.lead.text, true)) entries.push({ ...note, lead: round.lead, at: round.lead.at });
  }
  const incomplete = round.tasks.some(task => task.omitted);
  for (const entry of entries.sort(chronology)) {
    if (incomplete) entry.incomplete = true;
    if (!issues.has(entry.issue)) issues.set(entry.issue, []);
    issues.get(entry.issue).push(entry);
  }
  return issues;
}

export function repeatedSubmission(entries, version) {
  return entries.filter(e => e.version === version && ["提交", "修订"].includes(e.action)).length > 1;
}

// A later revision cannot inherit a sign-off for an earlier artifact. Keep
// every statement in the trail even if its version or ordering is unresolved.
export function collaborationDecision(entries) {
  const latest = entries.findLast(e => e.action === "提交" || e.action === "修订");
  const decision = entries.findLast(e => e.lead);
  const version = (latest ?? decision ?? entries.at(-1)).version;
  const confirmed = !!latest && decision?.action === "验收通过" && decision.version === version &&
    entries.at(-1) === decision && entries.every(e => !e.incomplete && Number.isFinite(timeMs(e.at))) &&
    !repeatedSubmission(entries, version) &&
    timeMs(decision.at) > timeMs(latest.at) &&
    !entries.slice(entries.indexOf(latest)).some(e => e.version === version && e.action === "撤回");
  return { version, confirmed };
}

// Keep the order in which version labels appear. A review of an old version
// never becomes a comment on its successor, even when it arrives later.
export function collaborationRevisions(entries) {
  const revisions = new Map();
  const timed = entries.every(entry => Number.isFinite(timeMs(entry.at)));
  let prior;
  for (const entry of entries) {
    if (!revisions.has(entry.version)) revisions.set(entry.version, { version: entry.version, notes: [] });
    const revision = revisions.get(entry.version);
    if (["提交", "修订"].includes(entry.action)) {
      revision.previous = timed && prior && timeMs(prior.at) < timeMs(entry.at) ? prior : null;
      revision.objection = revision.previous && revisions.get(prior.version).notes.findLast(note =>
        ["退回", "质疑"].includes(note.action) && timeMs(note.at) > timeMs(prior.at) && timeMs(note.at) < timeMs(entry.at));
      revision.author = prior = entry;
      revision.notes = [];
    } else revision.notes.push(entry);
  }
  return [...revisions.values()];
}

// Only draw durations when both endpoints are known. The order-only view
// remains usable for old records, running jobs and overlapping runs on a row.
export function collaborationTimeline(members) {
  let start = Infinity, end = -Infinity;
  for (const member of members) {
    let last = -Infinity;
    for (const task of member.tasks) {
      const a = timeMs(task.startedAt), b = timeMs(task.completedAt);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || a < last) return null;
      start = Math.min(start, a);
      end = Math.max(end, b);
      last = b;
    }
  }
  return start < end ? { start, end } : null;
}
