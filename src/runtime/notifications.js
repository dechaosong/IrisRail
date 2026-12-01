import { attentionRows } from "./attention.js";
import { statusLabel } from "./controls.js";
import { timeMs } from "../adapters/metrics.mjs";

const nativeModes = new Set(["notifications", "notifications-and-sound"]);
const childRuntime = new Set(["preparing", "starting", "running", "waiting"]);

function coveredByHost(entry, mode) {
  if (!nativeModes.has(mode)) return false;
  const { thread, child, request, status } = entry;
  if (status === "failed" || status === "completed-unread") return true;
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

function eventToken({ thread, status, request, childKey }) {
  if (request) return JSON.stringify([childKey, request.id ?? request.kind, request.id ? null : request.createdAt]);
  if (status === "completed-unread") return completionToken(thread);
  return thread.latestRunId ?? thread.latestRunCompletedAt ?? status;
}

function taskForRun(detail, runId) {
  return detail?.scheduledRuns?.find(run => run.runId === runId)?.scheduledTaskId;
}

function hasMutedTask(ids, taskId) {
  return ids instanceof Set ? ids.has(taskId) : ids?.includes(taskId);
}

export function notificationTracker(deliver) {
  const environments = new Map();
  async function complete(frame, state, thread, value, event) {
    const { mutedScheduledTaskIds: muted, readDetail } = state.options;
    const runId = thread.latestRunId, environmentId = frame.ref.environmentId;
    if (!runId || !(muted?.size || muted?.length)) {
      deliver(value);
      return;
    }
    const knownTask = frame.ref.threadId === thread.id ? taskForRun(frame.detail, runId) : undefined;
    if (knownTask || !readDetail) {
      if (!hasMutedTask(muted, knownTask)) deliver(value);
      return;
    }
    let taskId;
    try { taskId = taskForRun(await readDetail({ environmentId, threadId: thread.id }), runId); }
    catch { taskId = undefined; }
    const policy = state.options;
    if (environments.get(environmentId) === state && state.completions.get(value.key) === event &&
        policy.enabled && policy.background && !nativeModes.has(policy.nativeMode) &&
        (policy.canDeliver?.() ?? true) && !hasMutedTask(policy.mutedScheduledTaskIds, taskId)) deliver(value);
  }
  return {
    forget: id => environments.delete(id),
    accept(frame, options) {
      const { enabled, background, nativeMode, now } = options;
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
        if (completion && !thread.latestRunStopRequested) state.completions.set(key, event);
        const seen = state.seen.get(key) ?? new Set();
        state.seen.set(key, seen);
        if (!seen.has(event) && !baseline && enabled && background && !coveredByHost(entry, nativeMode) &&
            (!completion || !thread.latestRunStopRequested)) {
          const title = completion ? "会话已完成" : status === "failed" ? "会话失败" : statusLabel(status, request);
          const body = thread.title?.replace(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[邮箱]") || "打开会话";
          const value = { key, title, body };
          if (completion) pending.push(complete(frame, state, thread, value, event));
          else deliver(value);
        }
        seen.add(event);
      }
      for (const [key, thread] of threads) {
        if (!thread.latestRunCompletedAt) continue;
        const seen = state.seen.get(key) ?? new Set();
        seen.add(JSON.stringify(["completed-unread", completionToken(thread)]));
        state.seen.set(key, seen);
      }
      if (pending.length) return Promise.all(pending);
    }
  };
}
