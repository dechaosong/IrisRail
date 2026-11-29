import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { splitKey } from "../adapters/selectors.js";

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
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.interactionMode === "plan" && thread.hasActionableProposedPlan === true &&
      (thread.latestRunId || thread.latestRunCompletedAt || thread.status === "completed")) return "waiting-input";
  return isUnread(thread) ? "completed-unread" : "idle";
}

const visible = (thread, now) => !thread.archivedAt && !thread.deletedAt && !thread.settledAt && !(timeMs(thread.snoozedUntil) > now);
const compare = (a, b) => attentionOrder.indexOf(a.status) - attentionOrder.indexOf(b.status) || b.at - a.at ||
  (a.key < b.key ? -1 : Number(a.key !== b.key));

export function attentionRows(threads, now = Date.now()) {
  const parents = new Map(), hidden = new Set(), candidates = new Map();
  for (const [key, thread] of threads) {
    const { environmentId } = splitKey(key);
    const lineage = childKinds.has(thread.relationshipToParent);
    const delegated = thread.delegatedFrom;
    const owner = delegated && threads.get(`${delegated.environmentId}:${delegated.threadId}`);
    if (lineage || (owner && !owner.archivedAt && !owner.deletedAt)) hidden.add(key);
    if (lineage && thread.parentThreadId) parents.set(key, `${environmentId}:${thread.parentThreadId}`);
    else if (owner && delegated.environmentId === environmentId) parents.set(key, `${environmentId}:${delegated.threadId}`);
  }
  for (const [key, thread] of threads) {
    if (!visible(thread, now)) continue;
    const status = hidden.has(key) ? requestStatus(thread.pendingRuntimeRequest) : rowStatus(thread);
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
