import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { splitKey } from "../adapters/selectors.js";
import { isDelegatedJob, relationSource } from "../adapters/subagents.mjs";

const approvals = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission", "dynamic_tool_call", "auth_refresh"]);
const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);
export const attentionOrder = ["waiting-approval", "waiting-input", "failed", "completed-unread"];

function requestStatus(request) {
  if (request?.kind === "user_input") return "waiting-input";
  if (approvals.has(request?.kind)) return "waiting-approval";
}

export function isCompletedRun(thread) {
  return (thread?.status === "completed" || (thread?.status === "idle" && !!thread.latestRunId)) &&
    Number.isFinite(timeMs(thread?.latestRunCompletedAt)) && !isRunning(thread);
}

export function isUnread(thread) {
  return isCompletedRun(thread) && timeMs(thread.latestRunCompletedAt) > (timeMs(thread?.lastVisitedAt) || 0);
}

export function canMarkUnread(thread, renderedState) {
  if (!isCompletedRun(thread)) return false;
  if (renderedState && renderedState !== "idle") return false;
  return renderedState === "idle" || !isUnread(thread);
}

export function rowStatus(thread) {
  if (!thread) return "idle";
  const status = requestStatus(thread.pendingRuntimeRequest);
  if (status) return status;
  if (thread.blockedOnThreadWait === true && isRunning(thread)) return "thread-wait";
  if (thread.status === "waiting" || thread.activityRunStatus === "waiting") return "blocked";
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan === true &&
      (thread.latestRunId || thread.latestRunCompletedAt || thread.status === "completed")) return "waiting-input";
  return isUnread(thread) ? "completed-unread" : "idle";
}

export function resultToken(thread) {
  if (!thread || isRunning(thread) || (thread.status !== "failed" && thread.status !== "completed" && !isCompletedRun(thread))) return null;
  const run = thread.latestRunId ?? thread.latestRunCompletedAt;
  return run == null ? null : JSON.stringify([thread.status === "failed" ? "failed" : "completed", run]);
}

export function taskGroup(thread, seen = false) {
  const status = rowStatus(thread);
  if (status === "waiting-approval" || status === "waiting-input") return "me";
  if (status === "failed") return seen || timeMs(thread.lastVisitedAt) >= timeMs(thread.latestRunCompletedAt) ? "history" : "failure";
  if (status === "thread-wait") return "other";
  if (status === "blocked") return "blocked";
  if (status === "running") return "running";
  if (thread.status === "completed" || isCompletedRun(thread)) {
    return seen || timeMs(thread.lastVisitedAt) >= timeMs(thread.latestRunCompletedAt) ? "history" : "results";
  }
  return "inactive";
}

const visible = (thread, now) => !thread.archivedAt && !thread.deletedAt && !thread.settledAt && !(timeMs(thread.snoozedUntil) > now);
const compare = (a, b) => attentionOrder.indexOf(a.status) - attentionOrder.indexOf(b.status) || b.at - a.at ||
  (a.key < b.key ? -1 : Number(a.key !== b.key));

export function attentionRows(threads, now = Date.now(), seenResult = () => false) {
  const parents = new Map(), hidden = new Set(), candidates = new Map();
  for (const [key, thread] of threads) {
    const { environmentId } = splitKey(key);
    const lineage = childKinds.has(thread.relationshipToParent);
    const delegated = thread.delegatedFrom;
    const owner = delegated && threads.get(`${delegated.environmentId}:${delegated.threadId}`);
    if (lineage || (thread.relationshipToParent !== "fork" && owner && !owner.archivedAt && !owner.deletedAt)) hidden.add(key);
    if (isDelegatedJob(thread) && delegated?.threadId) {
      const source = relationSource(key, threads);
      if (source) parents.set(key, source.key);
      continue;
    }
    if (delegated?.environmentId && delegated.environmentId !== environmentId) continue;
    if (lineage && thread.parentThreadId) parents.set(key, `${environmentId}:${thread.parentThreadId}`);
    else if (owner && delegated.environmentId === environmentId) parents.set(key, `${environmentId}:${delegated.threadId}`);
    else if (lineage && thread.rootThreadId) parents.set(key, `${environmentId}:${thread.rootThreadId}`);
  }
  for (const [key, thread] of threads) {
    if (!visible(thread, now)) continue;
    const childStatus = hidden.has(key) && isDelegatedJob(thread) ?
      taskGroup(thread, seenResult(key, thread)) : null;
    const status = hidden.has(key) ? requestStatus(thread.pendingRuntimeRequest) ??
      (childStatus === "failure" ? "failed" : childStatus === "me" ? rowStatus(thread) : undefined) : rowStatus(thread);
    if (!attentionOrder.includes(status)) continue;
    const request = requestStatus(thread.pendingRuntimeRequest) === status ? thread.pendingRuntimeRequest : undefined;
    const at = timeMs(request?.createdAt) || timeMs(status === "completed-unread" ? thread.latestRunCompletedAt : thread.updatedAt) ||
      timeMs(thread.latestRunCompletedAt) || 0;
    const candidate = { key, thread, status, request, at };
    if (!hidden.has(key)) {
      const previous = candidates.get(key);
      if (!previous || attentionOrder.indexOf(status) <= attentionOrder.indexOf(previous.status)) candidates.set(key, candidate);
      continue;
    }
    let parent = parents.get(key);
    const seen = new Set([key]);
    while (parent && hidden.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      const ancestor = threads.get(parent);
      parent = ancestor && visible(ancestor, now) ? parents.get(parent) : undefined;
    }
    const main = threads.get(parent);
    if (!main || hidden.has(parent) || !visible(main, now)) continue;
    const rollup = { ...candidate, key: parent, thread: main, childKey: key, child: thread };
    const previous = candidates.get(parent);
    if (!previous || attentionOrder.indexOf(status) < attentionOrder.indexOf(previous.status) ||
        (previous.childKey && compare(rollup, previous) < 0)) candidates.set(parent, rollup);
  }
  return [...candidates.values()].sort(compare);
}
