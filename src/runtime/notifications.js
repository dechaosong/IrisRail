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

function eventToken({ thread, status, request, childKey }) {
  if (request) return JSON.stringify([childKey, request.id ?? request.kind, request.id ? null : request.createdAt]);
  if (status === "completed-unread") return timeMs(thread.latestRunCompletedAt);
  return thread.latestRunId ?? thread.latestRunCompletedAt ?? status;
}

export function notificationTracker(deliver) {
  const environments = new Map();
  return {
    forget: id => environments.delete(id),
    accept(frame, { enabled, background, nativeMode, now }) {
      if (frame.shellSource !== "live" || !frame.shell) return;
      const id = frame.ref.environmentId, generation = frame.connectionGeneration;
      let state = environments.get(id);
      const baseline = !state || state.generation !== generation;
      if (baseline) {
        state = { generation, seen: new Map(), sequence: -1 };
        environments.set(id, state);
      }
      if (frame.shell.sequence <= state.sequence) return;
      state.sequence = frame.shell.sequence;
      const threads = new Map(frame.shell.threads.map(thread => [`${id}:${thread.id}`, thread]));
      for (const entry of attentionRows(threads, now)) {
        const { key, status, request, thread } = entry;
        const event = JSON.stringify([status, eventToken(entry)]);
        const seen = state.seen.get(key) ?? new Set();
        state.seen.set(key, seen);
        if (!seen.has(event) && !baseline && enabled && background && !coveredByHost(entry, nativeMode) &&
            (status !== "completed-unread" || !thread.latestRunStopRequested)) {
          const title = status === "completed-unread" ? "会话已完成" : status === "failed" ? "会话失败" : statusLabel(status, request);
          const body = thread.title?.replace(/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[邮箱]") || "打开会话";
          deliver({ key, title, body });
        }
        seen.add(event);
      }
      for (const [key, thread] of threads) {
        if (!thread.latestRunCompletedAt) continue;
        const seen = state.seen.get(key) ?? new Set();
        seen.add(JSON.stringify(["completed-unread", timeMs(thread.latestRunCompletedAt)]));
        state.seen.set(key, seen);
      }
    }
  };
}
