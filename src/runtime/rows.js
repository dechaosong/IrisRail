import { realRows, slots } from "../adapters/selectors.js";
import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { shadowHost, element, iconButton } from "./controls.js";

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

function statusSlot(button) {
  return button?.querySelector(button.dataset.testid === "sidebar-row-card" ? '[class~="group/sidebar-status-slot"]' : "span.ml-auto.shrink-0");
}

function nativeDuration(slot) {
  if (!slot?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const visible = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const elapsed = slot.querySelector('[aria-hidden="true"] .tabular-nums');
  if (elapsed?.textContent.trim() && visible(elapsed)) return true;
  const timed = /\d+\s*(?:分钟|小时|秒钟?|分|[hms]\b|hours?\b|minutes?\b|seconds?\b|mins?\b|secs?\b)/i;
  return [slot, ...slot.querySelectorAll("span")].some(node => visible(node) &&
    [...node.childNodes].some(child => child.nodeType === 3 && timed.test(child.textContent)));
}

export function decorateRows(sidebar, threads, flags, now = Date.now(), localEnvironment) {
  for (const row of realRows(sidebar)) {
    const thread = threads.get(row.dataset.threadItem);
    setRowAttribute(row, "data-irisrail-state", flags.status && thread && rowStatus(thread));
    const button = row.querySelector(slots.button);
    const showDuration = flags.duration && (!isRunning(thread) || !nativeDuration(statusSlot(button)));
    setRowAttribute(row, "data-irisrail-duration", showDuration && duration(thread, now));
    setRowAttribute(row, "data-irisrail-hide-machine", flags.hideLocalMachine && localEnvironment &&
      row.dataset.threadItem.startsWith(`${localEnvironment}:`) && button?.dataset.testid === "sidebar-row-card" && "true");
  }
}

export function sharedClock(tick, timers = globalThis) {
  let interval = null;
  return active => {
    if (active && interval === null) interval = timers.setInterval(tick, 1000);
    if (!active && interval !== null) { timers.clearInterval(interval); interval = null; }
  };
}

export function rowTools(document, act) {
  const entries = new Map();
  function make(row) {
    const { host, shadow } = shadowHost(document, "row");
    const elapsed = element(document, "span", "ir-elapsed"), tools = element(document, "div", "ir-row-actions");
    tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", "会话操作");
    const overflow = element(document, "div", "ir-row-menu"); overflow.popover = "auto"; overflow.setAttribute("role", "group");
    const more = iconButton(document, "more", "更多会话操作", () => {
      if (overflow.matches(":popover-open")) { overflow.hidePopover(); return; }
      overflow.showPopover();
      const box = more.getBoundingClientRect();
      overflow.style.left = `${Math.max(4, box.right - overflow.offsetWidth)}px`; overflow.style.top = `${box.bottom + 2}px`;
      overflow.querySelector("button:not([hidden]):not(:disabled)")?.focus();
    });
    more.setAttribute("aria-haspopup", "true");
    overflow.addEventListener("toggle", () => more.setAttribute("aria-expanded", String(overflow.matches(":popover-open"))));
    const buttons = new Map();
    for (const [name, label] of [["archive", "归档会话"], ["star", "收藏到导轨"], ["up", "原生分区上移"], ["down", "原生分区下移"]]) {
      const makeButton = () => iconButton(document, name, label, () => {
        if (overflow.matches(":popover-open")) overflow.hidePopover();
        void act(name, row);
      });
      const button = makeButton(), compact = makeButton();
      button.dataset.action = compact.dataset.action = name;
      tools.append(button); overflow.append(compact); buttons.set(name, [button, compact]);
    }
    for (const type of ["click", "dblclick", "pointerdown", "keydown", "contextmenu"]) host.addEventListener(type, event => event.stopPropagation());
    tools.append(more);
    shadow.append(elapsed, tools, overflow);
    return { host, elapsed, tools, more, buttons };
  }
  return {
    render(sidebar, threads, flags, options) {
      const rows = realRows(sidebar), visible = new Set(rows);
      for (const [row, entry] of entries) if (!visible.has(row)) { entry.host.remove(); entries.delete(row); }
      for (const row of rows) {
        const button = row.querySelector(slots.button);
        const slot = statusSlot(button);
        const entry = entries.get(row);
        if (!slot || (!flags.duration && !flags.actions)) { entry?.host.remove(); continue; }
        const ui = entry ?? make(row);
        if (!entry) entries.set(row, ui);
        if (slot.previousElementSibling !== ui.host) slot.before(ui.host);
        const key = row.dataset.threadItem, thread = threads.get(key);
        ui.elapsed.textContent = row.dataset.irisrailDuration ?? "";
        ui.host.dataset.actions = String(!!flags.actions);
        const settings = options(row, thread);
        for (const [name, pair] of ui.buttons) for (const item of pair) {
          item.hidden = name === "star" ? !flags.rail : ["up", "down"].includes(name) ? !settings.order : false;
          item.disabled = name === "archive" ? (!thread && !settings.connectFirst) || isRunning(thread) || settings.busy :
            ["up", "down"].includes(name) ? !settings.canMove(name) : false;
          if (name === "star") item.setAttribute("aria-pressed", String(settings.starred));
        }
      }
    },
    dispose() { for (const entry of entries.values()) entry.host.remove(); entries.clear(); }
  };
}
