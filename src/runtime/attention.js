import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { splitKey } from "../adapters/selectors.js";
import { isDelegatedJob, relationSource } from "../adapters/subagents.mjs";

const approvals = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission", "dynamic_tool_call", "auth_refresh"]);
const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);
export const attentionOrder = ["waiting-approval", "waiting-input", "failed", "waiting-action", "completed-unread"];

function requestStatus(request) {
  if (request?.kind === "user_input") return "waiting-input";
  if (approvals.has(request?.kind)) return "waiting-approval";
}

function hasCompletedResult(thread) {
  if (!thread || thread.latestRunQuiet === true || thread.needsUserAction === true || isRunning(thread)) return false;
  return thread.status === "completed" ||
    (thread.status === "idle" && !!thread.latestRunId && Number.isFinite(timeMs(thread.latestRunCompletedAt)));
}

export function isCompletedRun(thread) {
  return hasCompletedResult(thread) && Number.isFinite(timeMs(thread.latestRunCompletedAt));
}

export function isUnread(thread) {
  return isCompletedRun(thread) && timeMs(thread.latestRunCompletedAt) > (timeMs(thread?.lastVisitedAt) || 0);
}

export function canMarkUnread(thread, renderedState) {
  if (!isCompletedRun(thread)) return false;
  if (renderedState) return renderedState === "idle" || renderedState === "draft";
  return !isUnread(thread);
}

export function rowStatus(thread) {
  if (!thread) return "idle";
  const status = requestStatus(thread.pendingRuntimeRequest);
  if (status) return status;
  if (thread.needsUserAction === true && thread.status !== "failed") return "waiting-action";
  if (thread.blockedOnThreadWait === true && isRunning(thread)) return "thread-wait";
  if (thread.status === "waiting" || thread.activityRunStatus === "waiting") return "blocked";
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan === true &&
      (thread.latestRunId || thread.latestRunCompletedAt || thread.status === "completed")) return "waiting-input";
  return isUnread(thread) ? "completed-unread" : "idle";
}

export function resultToken(thread) {
  const failed = thread?.status === "failed" && !isRunning(thread);
  if (!failed && !hasCompletedResult(thread)) return null;
  const run = thread.latestRunId ?? thread.latestRunCompletedAt;
  return run == null ? null : JSON.stringify([failed ? "failed" : "completed", run]);
}

export function taskGroup(thread, seen = false, status = rowStatus(thread)) {
  if (status === "waiting-approval" || status === "waiting-input" || status === "waiting-action") return "me";
  if (status === "failed") return seen || timeMs(thread.lastVisitedAt) >= timeMs(thread.latestRunCompletedAt) ? "history" : "failure";
  if (status === "thread-wait") return "other";
  if (status === "blocked") return "blocked";
  if (status === "running") return "running";
  if (thread.latestRunQuiet === true && (thread.status === "completed" || thread.status === "idle")) return "history";
  if (hasCompletedResult(thread)) {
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
    const status = rowStatus(thread);
    if (!attentionOrder.includes(status)) continue;
    const request = requestStatus(thread.pendingRuntimeRequest) === status ? thread.pendingRuntimeRequest : undefined;
    if (hidden.has(key) && !request) {
      if (status === "waiting-action") {
        if (thread.relationshipToParent === "subagent" && thread.creationSource === "provider") continue;
      } else if (!isDelegatedJob(thread) || !["failure", "me"].includes(taskGroup(thread, seenResult(key, thread), status))) continue;
    }
    const requestedAt = status === "waiting-action" ? thread.needsUserActionAt : request?.createdAt;
    const at = timeMs(requestedAt) || timeMs(status === "completed-unread" ? thread.latestRunCompletedAt : thread.updatedAt) ||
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
