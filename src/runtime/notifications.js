import { attentionRows } from "./attention.js";
import { statusLabel } from "./controls.js";
import { timeMs } from "../adapters/metrics.mjs";
import { hostHandlesAlert } from "../adapters/notifications.mjs";

const childRuntime = new Set(["preparing", "starting", "running", "waiting"]);

function coveredByHost(entry) {
  const { thread, child, request, status } = entry;
  if (status === "failed" || status === "completed-unread" || status === "waiting-action") return true;
  if (!request || request.kind === "auth_refresh") return false;
  if (!child) return true;
  const active = child.activityRunStatus === undefined ? childRuntime.has(child.status) : child.activityRunStatus !== null;
  // The host bubbles side chats and running child approvals. Ordinary child input stays on the child.
  return child.relationshipToParent === "side_chat" ||
    (child.relationshipToParent === "subagent" && active && (request.kind !== "user_input" || request.userOnly === true)) ||
    (status === "waiting-approval" && thread.pendingRuntimeRequest && !["user_input", "auth_refresh"].includes(thread.pendingRuntimeRequest.kind));
}

function completionToken(thread) {
  return [thread.latestRunId ?? null, timeMs(thread.latestRunCompletedAt)];
}

function eventToken({ thread, status, request, childKey, child }) {
  if (request) return JSON.stringify([childKey, request.id ?? request.kind, request.id ? null : request.createdAt]);
  if (status === "waiting-action") {
    const source = child ?? thread;
    return [childKey, source.needsUserActionAt ?? source.latestRunId ?? source.latestRunCompletedAt];
  }
  if (status === "completed-unread") return completionToken(thread);
  return thread.latestRunId ?? thread.latestRunCompletedAt ?? status;
}

function isScheduled(detail, runId) {
  return detail?.scheduledRuns?.some(run => run.runId === runId && run.scheduledTaskId);
}

export function notificationTracker(deliver) {
  const environments = new Map();
  async function complete(frame, state, thread, value, event) {
    const { readDetail } = state.options;
    const runId = thread.latestRunId, environmentId = frame.ref.environmentId;
    const detail = frame.ref.threadId === thread.id ? frame.detail : null;
    if (runId && isScheduled(detail, runId)) return;
    if (!runId || !readDetail || (Array.isArray(detail?.scheduledRuns) && detail.sequence >= frame.shell.sequence)) {
      deliver(value);
      return;
    }
    try {
      if (isScheduled(await readDetail({ environmentId, threadId: thread.id }), runId)) return;
    } catch { /* Keep ordinary completion alerts available when the bounded detail cannot be read. */ }
    const policy = state.options;
    if (environments.get(environmentId) === state && state.completions.get(value.key) === event &&
        policy.enabled && policy.background && !hostHandlesAlert(policy.nativeMode, policy.onlyWhenNeeded) &&
        (policy.canDeliver?.() ?? true)) deliver(value);
  }
  return {
    forget: id => environments.delete(id),
    accept(frame, options) {
      const { enabled, background, now } = options;
      const id = frame.ref.environmentId, generation = frame.connectionGeneration;
      let state = environments.get(id);
      if (frame.shellSource !== "live" || !frame.shell) {
        if (state && state.generation !== generation) environments.delete(id);
        return;
      }
      const baseline = !state || state.generation !== generation;
      if (baseline) {
        state = { generation, seen: new Map(), sequence: -1 };
        environments.set(id, state);
      }
      state.options = options;
      if (frame.shell.sequence <= state.sequence) return;
      state.sequence = frame.shell.sequence;
      const threads = new Map(frame.shell.threads.map(thread => [`${id}:${thread.id}`, thread]));
      const pending = [];
      state.completions = new Map();
      for (const entry of attentionRows(threads, now)) {
        const { key, status, request, thread } = entry;
        const event = JSON.stringify([status, eventToken(entry)]);
        const completion = status === "completed-unread";
        if (completion && thread.completionHeld) continue;
        if (!entry.childKey && (completion || status === "failed") && thread.delegatedFrom?.environmentId &&
            thread.delegatedFrom.environmentId !== id) continue;
        if (completion && !thread.latestRunStopRequested) state.completions.set(key, event);
        const seen = state.seen.get(key) ?? new Set();
        state.seen.set(key, seen);
        const covered = coveredByHost(entry);
        if (!seen.has(event) && !baseline && enabled && background &&
            !(covered && hostHandlesAlert(options.nativeMode, completion && options.onlyWhenNeeded)) &&
            (!completion || !thread.latestRunStopRequested)) {
          const title = completion ? "会话已完成" : status === "failed" ? "会话失败" : statusLabel(status, request);
          const body = thread.title?.replace(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[邮箱]") || "打开会话";
          const value = { key, title, body };
          if (covered) value.hostAlert = completion ? "completion" : "attention";
          if (completion) pending.push(complete(frame, state, thread, value, event));
          else deliver(value);
        }
        seen.add(event);
      }
      for (const [key, thread] of threads) {
        if (!thread.latestRunCompletedAt || (!baseline && thread.completionHeld)) continue;
        const seen = state.seen.get(key) ?? new Set();
        seen.add(JSON.stringify(["completed-unread", completionToken(thread)]));
        state.seen.set(key, seen);
      }
      if (pending.length) return Promise.all(pending);
    }
  };
}
