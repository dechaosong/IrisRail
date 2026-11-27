import { realRows } from "../adapters/selectors.js";
import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";

const approvals = new Set(["command", "file-read", "file-change", "permission", "mcp-elicitation", "dynamic_tool_call"]);

export function rowStatus(thread) {
  if (!thread) return "idle";
  const request = thread.pendingRuntimeRequest;
  if (request && request.blocking !== false) {
    if (approvals.has(request.kind)) return "waiting-approval";
    if (request.kind === "user_input") return "waiting-input";
  }
  if (isRunning(thread)) return "running";
  if (thread.status === "failed") return "failed";
  if (thread.status === "completed" && timeMs(thread.latestRunCompletedAt) > (timeMs(thread.lastVisitedAt) || 0)) return "completed-unread";
  return "idle";
}

export function duration(thread, now = Date.now()) {
  if (!thread) return "";
  const running = isRunning(thread);
  const start = timeMs((running && thread.activityRunStartedAt) || thread.latestRunStartedAt);
  const end = running ? now : timeMs(thread.latestRunCompletedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const seconds = Math.floor((end - start) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` :
    `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function setRowAttribute(row, name, value) {
  if (!value) {
    if (row.hasAttribute(name)) row.removeAttribute(name);
  } else if (row.getAttribute(name) !== value) row.setAttribute(name, value);
}

export function decorateRows(sidebar, threads, flags, now = Date.now()) {
  for (const row of realRows(sidebar)) {
    const thread = threads.get(row.dataset.threadItem);
    setRowAttribute(row, "data-irisrail-status", flags.status && thread && rowStatus(thread));
    setRowAttribute(row, "data-irisrail-duration", flags.duration && duration(thread, now));
  }
}

export function sharedClock(tick, timers = globalThis) {
  let interval = null;
  return active => {
    if (active && interval === null) interval = timers.setInterval(tick, 1000);
    if (!active && interval !== null) { timers.clearInterval(interval); interval = null; }
  };
}
