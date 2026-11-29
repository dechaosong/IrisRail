import { realRows, slots, splitKey } from "../adapters/selectors.js";
import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { folderVisualOrder, manualSection } from "../adapters/order.mjs";
import { subagentBadge } from "../adapters/subagents.mjs";
import { shadowHost, element, icon, iconButton, statusLabel, tooltip } from "./controls.js";
import { canMarkUnread, isUnread, rowStatus } from "./attention.js";

function formatDuration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` :
    `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function duration(thread, now = Date.now()) {
  if (!thread) return "";
  const running = isRunning(thread);
  const start = timeMs((running && thread.activityRunStartedAt) || thread.latestRunStartedAt);
  const end = running ? now : timeMs(thread.latestRunCompletedAt);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? formatDuration(end - start) : "";
}

export function promptDuration(thread, children = []) {
  if (!thread || isRunning(thread)) return "";
  const parentEnd = timeMs(thread.latestRunCompletedAt);
  if (!Number.isFinite(parentEnd)) return "";
  const authored = timeMs(thread.latestUserAuthoredMessageAt);
  const runStart = Math.min(...[thread.latestRunRequestedAt, thread.latestRunStartedAt].map(timeMs).filter(Number.isFinite));
  const start = Number.isFinite(authored) && authored <= parentEnd ? Math.min(authored, runStart) : runStart;
  if (!Number.isFinite(start) || parentEnd < start) return "";
  let end = parentEnd;
  for (const { thread: child } of children) {
    if (!(timeMs(child.createdAt) >= start || timeMs(child.latestRunStartedAt) >= start)) continue;
    if (isRunning(child)) return "";
    const completed = timeMs(child.latestRunCompletedAt);
    if (Number.isFinite(completed)) end = Math.max(end, completed);
  }
  return formatDuration(end - start);
}

function setRowAttribute(row, name, value) {
  if (!value) {
    if (row.hasAttribute(name)) row.removeAttribute(name);
  } else if (row.getAttribute(name) !== value) row.setAttribute(name, value);
}

function statusSlot(button) {
  if (!button) return null;
  if (button.matches(cardKind)) return button.querySelector('[class~="group/sidebar-status-slot"]');
  if (!button.matches(`${folderKind}, ${slimKind}`)) return null;
  return button.querySelector(":scope > span.ml-auto.shrink-0:not(.mt-0\\.5, .mt-0\\.5 *), " +
    ":scope > :first-child:not(.mt-0\\.5) > span.ml-auto.shrink-0, :scope > div.contents > span.ml-auto.shrink-0");
}

export function relativeTimestamp(text) {
  return /^(?:刚刚|(?:just )?now|\d+\s*(?:s|sec(?:ond)?s?|m|min(?:ute)?s?|h|hr?s?|hours?|d|days?|w|weeks?|mo|months?|y|years?)(?:\s+ago)?|\d+\s*(?:秒钟?|分钟?|小时|天|周|个?月|年)(?:前)?)$/i.test(text.trim());
}

const cardKind = '[data-testid="sidebar-row-card"]';
const folderKind = '[data-testid="sidebar-row-folder"]';
const slimKind = '[data-testid="sidebar-row-slim"]';
const machineIcon = 'svg.text-icon-muted:first-child:has(+ span.flex-1.truncate)';
const machineName = 'svg.text-icon-muted:first-child + span.flex-1.truncate';
const footerSelector = "div.mt-0\\.5";

export function rowSection(parent, thread, prefs) {
  if (parent.startsWith("folder:")) return thread?.pinnedAt || thread?.archivedAt ? null : parent;
  return manualSection(thread, { ...prefs, shelf: parent.replace(/^shelf:/, "") });
}

function domStatus(row, surface, time, status, feedback, authority) {
  const key = row.dataset.threadItem, previous = feedback.get(key);
  const badge = surface?.querySelector('svg.lucide-shield-question-mark') ? "waiting-approval" :
    surface?.querySelector('svg.lucide-message-circle-question-mark, .bg-indigo-500, .bg-violet-500') ? "waiting-input" :
    surface?.querySelector('svg.text-success-foreground, .text-success-foreground svg, .bg-emerald-500') ? "completed-unread" : null;
  const next = { authority, badge, override: previous?.override };
  if (previous && authority !== previous.authority) next.override = undefined;
  else if (badge && badge !== previous?.badge) next.override = badge;
  else if (!badge && previous?.badge) next.override = time && previous.badge === "completed-unread" ? "idle" : undefined;
  if (["waiting-approval", "waiting-input", "failed"].includes(status) ||
      (status === "running" && !["waiting-approval", "waiting-input"].includes(next.override))) next.override = undefined;
  feedback.set(key, next);
  return next.override ?? (status !== "idle" || authority ? status : null);
}

export function decorateRows(sidebar, threads, flags, promptDurations, localEnvironment, paired = false, feedback, authorityFor, attention) {
  for (const row of sidebar?.querySelectorAll('li:is([data-irisrail-duration], [data-irisrail-hide-timestamp]):is([inert], [inert] *)') ?? []) {
    row.removeAttribute("data-irisrail-duration");
    row.removeAttribute("data-irisrail-hide-timestamp");
    const slot = row.querySelector("[data-irisrail-timestamp-slot]");
    slot?.removeAttribute("data-irisrail-timestamp-slot");
    slot?.removeAttribute("data-irisrail-run-time");
  }
  const observed = new Set();
  for (const row of realRows(sidebar)) {
    const key = row.dataset.threadItem, thread = threads.get(key), button = row.querySelector(slots.button);
    const slot = statusSlot(button), stamp = slot?.firstElementChild;
    const time = stamp && !stamp.matches('svg, button, [aria-hidden="true"].tabular-nums') &&
      !stamp.querySelector('svg, button, .inline-flex, [aria-hidden="true"] .tabular-nums') &&
      relativeTimestamp(stamp.textContent);
    const event = attention?.get(key);
    let status = event?.status ?? (thread && rowStatus(thread));
    if (feedback) {
      observed.add(key);
      const authority = authorityFor(key, thread, event);
      status = domStatus(row, slot ?? button, time, status ?? "idle", feedback, authority) ?? status;
    }
    setRowAttribute(row, "data-irisrail-state", flags.status && status);
    const card = button?.matches(cardKind), folder = button?.matches(folderKind);
    const hideMachine = flags.hideLocalMachine && localEnvironment && (card || folder || button?.matches(slimKind)) &&
      splitKey(row.dataset.threadItem)?.environmentId === localEnvironment;
    setRowAttribute(row, "data-irisrail-hide-machine", hideMachine && "true");

    const parent = button?.dataset.sidebarParent ?? "";
    const body = card && button.querySelector(":scope > div:has(> " + footerSelector + ")");
    const bottom = body && body.lastElementChild;
    const pinned = thread?.pinnedAt || parent === "pinned" || (!thread && !paired && button?.querySelector('svg.lucide-pin, [class~="group/unpin"]'));
    const compact = hideMachine && !parent.startsWith("shelf:") && !parent.startsWith("folder:") && pinned && body?.children?.length === 3 &&
      bottom.matches(footerSelector) && [...bottom.childNodes].every(node =>
        node.nodeType !== 1 ? !node.textContent?.trim() || node.nodeType === 8 : node.matches(`${machineIcon}, ${machineName}`) ||
        (node.matches(".ml-auto:last-child") && (thread || (!node.textContent.trim() && !node.childElementCount))) ||
        !node.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    setRowAttribute(row, "data-irisrail-compact-card", compact && "true");
    setRowAttribute(row, "data-irisrail-folder-footer", hideMachine && folder && button.querySelector(footerSelector) && "true");

    const span = time && flags.duration && promptDurations?.get(key);
    const hideTimestamp = !span && flags.hideNativeTimestamp && !isRunning(thread) && time;
    setRowAttribute(row, "data-irisrail-duration", span);
    setRowAttribute(row, "data-irisrail-hide-timestamp", hideTimestamp && "true");
    const marked = row.querySelector("[data-irisrail-timestamp-slot]");
    if (marked && marked !== slot) {
      marked.removeAttribute("data-irisrail-timestamp-slot");
      marked.removeAttribute("data-irisrail-run-time");
    }
    if (slot) {
      setRowAttribute(slot, "data-irisrail-timestamp-slot", (span || hideTimestamp) && "true");
      setRowAttribute(slot, "data-irisrail-run-time", span);
    }
  }
  if (feedback) for (const key of feedback.keys()) if (!observed.has(key)) feedback.delete(key);
}

export function sidebarOrdering() {
  const applied = new Map(), marked = new Set();
  function sync(styles) {
    for (const [item, original] of applied) if (!styles.has(item)) {
      if (item.style.order === original.applied) item.style.setProperty("order", original.value, original.priority);
      applied.delete(item);
    }
    const lists = new Set();
    for (const [item, order] of styles) {
      lists.add(item.parentElement);
      const previous = applied.get(item);
      if (!previous || item.style.order !== previous.applied) {
        applied.set(item, { value: item.style.order, priority: item.style.getPropertyPriority("order"), applied: order });
      } else previous.applied = order;
      if (item.style.order !== order) item.style.order = order;
    }
    for (const list of marked) if (!lists.has(list)) { list.removeAttribute("data-irisrail-ordered"); marked.delete(list); }
    for (const list of lists) if (!marked.has(list)) { list.dataset.irisrailOrdered = "true"; marked.add(list); }
  }
  return {
    render(sidebar, threads, prefs, saved, optimistic) {
      const groups = new Map(), lists = new Map(), styles = new Map();
      for (const row of realRows(sidebar)) {
        if (!row.parentElement.matches("ul")) continue;
        const link = row.querySelector(slots.button);
        const name = link && rowSection(link.dataset.sidebarParent ?? "", threads.get(row.dataset.threadItem), prefs);
        if (!name) continue;
        if (!lists.has(row.parentElement)) lists.set(row.parentElement, new Map());
        lists.get(row.parentElement).set(row, name);
      }
      for (const [list, eligible] of lists) {
        const children = [...list.children], ordered = children.slice();
        const sections = [];
        let group;
        for (const [index, row] of children.entries()) {
          const name = eligible.get(row);
          if (!name) { group = null; continue; }
          if (group?.name !== name) {
            group = { list, name, rows: [], slots: [] };
            sections.push(group);
          }
          if (!row.checkVisibility({ visibilityProperty: true })) continue;
          group.rows.push(row);
          group.slots.push(index);
          groups.set(row, group);
        }
        for (const group of sections) {
          const byId = new Map(group.rows.map(row => [row.dataset.threadItem, row]));
          const ids = [...byId.keys()], desired = group.name.startsWith("folder:") ? saved[group.name] :
            optimistic(list, group.name)?.ids;
          if (!desired?.length) continue;
          const sorted = folderVisualOrder(ids, desired).map(id => byId.get(id));
          group.slots.forEach((slot, index) => { ordered[slot] = sorted[index]; });
          group.rows = sorted;
        }
        if (ordered.some((row, index) => row !== children[index])) ordered.forEach((row, index) => styles.set(row, String(index)));
      }
      sync(styles);
      return groups;
    },
    dispose() { sync(new Map()); }
  };
}

export function rowDrag(page, sidebar, currentGroup, commit) {
  const line = element(page.document, "div", "ir-row-drop");
  let drag;
  function cancel() {
    if (!drag) return;
    const { events, handle, pointer, row, animation } = drag;
    page.cancelAnimationFrame(animation);
    delete row.dataset.irisrailDragging;
    drag = null;
    events.abort();
    line.remove();
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }
  function validate() {
    if (!drag) return;
    const current = currentGroup(drag.row);
    if (sidebar() === drag.side && current?.list === drag.group.list && current.name === drag.group.name &&
        current.list.isConnected && current.list.children.length === drag.children.length &&
        drag.children.every((row, index) => row === current.list.children[index]) &&
        current.rows.length === drag.group.rows.length && current.rows.every((row, index) =>
          row === drag.group.rows[index] && row.dataset.threadItem === drag.ids[index] &&
          row.querySelector(slots.button)?.dataset.sidebarParent === drag.parents[index] &&
          row.checkVisibility({ visibilityProperty: true }))) return true;
    cancel();
  }
  function place(event) {
    if (!validate()) return;
    const area = drag.side.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    const { scroll } = drag;
    if (x < area.left - 120 || x > area.right + 160) { drag.to = drag.from; line.remove(); return; }
    const boxes = drag.group.rows.map(row => row.getBoundingClientRect());
    const last = boxes.at(-1);
    const pointedRow = page.document.elementFromPoint(x, y)?.closest("li[data-thread-item]");
    const otherGroup = pointedRow && !drag.group.rows.includes(pointedRow) && currentGroup(pointedRow);
    if (otherGroup || y < boxes[0].top - 96 || y > last.bottom + 96) { drag.to = drag.from; line.remove(); }
    else {
      const before = drag.group.rows.findIndex((row, index) => {
        const head = row.querySelector(slots.button)?.getBoundingClientRect() ?? boxes[index];
        return y < (head.top + head.bottom) / 2;
      });
      const slot = before < 0 ? boxes.length : before;
      drag.to = slot - Number(slot > drag.from);
      if (drag.to === drag.from) line.remove();
      else {
        const box = boxes[slot] ?? last;
        const edge = before < 0 ? box.bottom : box.top;
        Object.assign(line.style, { left: `${box.left + 4}px`, width: `${box.width - 8}px`, top: `${edge}px` });
        if (!line.isConnected) drag.side.append(line);
      }
    }
    if (!scroll || event.type === "pointerup") return;
    const bounds = scroll.getBoundingClientRect(), edge = 28;
    if (x < bounds.left || x >= bounds.right) return;
    const speed = y < bounds.top + edge ? -Math.min(edge, bounds.top + edge - y) :
      Math.min(edge, Math.max(0, y - bounds.bottom + edge));
    if (!speed || y < bounds.top - 96 || y > bounds.bottom + 96) return;
    drag.animation = page.requestAnimationFrame(() => {
      const previous = scroll.scrollTop;
      scroll.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 3);
      if (scroll.scrollTop !== previous) place(event);
    });
  }
  return {
    start(event, row) {
      event.stopPropagation();
      event.preventDefault();
      if (drag || event.button !== 0 || !event.isPrimary) return;
      const group = currentGroup(row);
      if (!group || group.rows.length < 2) return;
      const handle = event.currentTarget, pointer = event.pointerId, events = new AbortController();
      const from = group.rows.indexOf(row);
      drag = { handle, pointer, events, row, group, side: sidebar(), from, to: from, children: [...group.list.children],
        ids: group.rows.map(item => item.dataset.threadItem), parents: group.rows.map(item => item.querySelector(slots.button)?.dataset.sidebarParent) };
      for (let node = group.list; node && drag.side.contains(node); node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(page.getComputedStyle(node).overflowY)) {
          drag.scroll = node; break;
        }
      }
      row.dataset.irisrailDragging = "true";
      handle.setPointerCapture(pointer);
      const on = (type, run) => page.addEventListener(type, run, { capture: true, signal: events.signal });
      on("pointermove", move => { if (move.pointerId === pointer) { move.stopPropagation(); page.cancelAnimationFrame(drag.animation); place(move); } });
      on("pointerup", up => {
        if (up.pointerId !== pointer) return;
        up.stopPropagation();
        place(up);
        const finished = drag;
        cancel();
        if (finished && finished.to !== from) void commit(row, finished.to);
      });
      on("pointercancel", event => { if (event.pointerId === pointer) cancel(); });
      on("keydown", event => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); cancel(); } });
      on("blur", event => { if (event.target === page) cancel(); });
      handle.addEventListener("lostpointercapture", cancel, { signal: events.signal });
    },
    validate, cancel
  };
}

export function sharedClock(tick, timers = globalThis) {
  let interval = null;
  return active => {
    if (active && interval === null) interval = timers.setInterval(tick, 1000);
    if (!active && interval !== null) { timers.clearInterval(interval); interval = null; }
  };
}

const newestSubagents = 6;

export function subagentDrawers(document, open, redraw) {
  const expandedParents = new Set(), showAll = new Set(), entries = new Map(), suppressed = new Set();
  let groups = new Map(), previews = new Map(), activeChild;
  const active = thread => ["running", "waiting-input", "waiting-approval"].includes(rowStatus(thread));
  function remove(row, entry) {
    entry.listeners.abort();
    entry.host.remove();
    entries.delete(row);
  }
  function make(row, parentKey) {
    const { host, shadow } = shadowHost(document, "subagents");
    const listeners = new AbortController(), { signal } = listeners;
    for (const type of ["click", "auxclick", "dblclick", "pointerdown", "keydown", "contextmenu"]) {
      host.addEventListener(type, event => event.stopPropagation(), { signal });
    }
    const list = element(document, "div", "ir-subagents");
    const { environmentId, threadId } = splitKey(parentKey);
    const activate = event => {
      if (event.type === "auxclick" && event.button !== 1) return;
      const button = event.target.closest(".ir-subagent");
      if (!button) return;
      event.preventDefault();
      open(environmentId, threadId, button.dataset.childThread, event.type === "auxclick" || event.metaKey || event.ctrlKey);
    };
    for (const type of ["click", "auxclick"]) list.addEventListener(type, activate, { signal });
    const more = element(document, "button", "ir-subagent-more");
    more.type = "button";
    more.addEventListener("click", () => {
      if (showAll.has(parentKey)) showAll.delete(parentKey); else showAll.add(parentKey);
      redraw();
    }, { signal });
    shadow.append(list);
    list.append(more);
    row.append(host);
    return { host, list, more, listeners, children: new Map(), parentKey };
  }
  function childButton(threadId) {
    const button = element(document, "button", "ir-subagent");
    button.type = "button";
    button.dataset.childThread = threadId;
    const dot = element(document, "span", "ir-subagent-status");
    const badge = element(document, "span", "ir-subagent-badge");
    const title = element(document, "span", "ir-subagent-title");
    title.translate = false;
    const elapsed = element(document, "span", "ir-elapsed");
    button.append(dot, badge, title, elapsed);
    return { button, dot, badge, title, elapsed };
  }
  function setText(node, value) { if (node.textContent !== value) node.textContent = value; }
  return {
    toggle(row) {
      const key = row.dataset.threadItem;
      const children = groups.get(key);
      if (!children?.length || !row.isConnected || row.closest("[inert]")) return;
      const opening = !expandedParents.delete(key);
      const revealEarlier = opening && children.findIndex(child => child.key === activeChild) >= newestSubagents;
      if (opening) expandedParents.add(key);
      else if (children.some(({ thread }) => active(thread))) suppressed.add(key);
      if (revealEarlier) showAll.add(key); else showAll.delete(key);
      redraw();
      if (revealEarlier) entries.get(row)?.children.get(activeChild)?.button.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    pill(key) {
      const children = groups.get(key);
      if (!children?.length) return null;
      return {
        count: children.length, expanded: expandedParents.has(key),
        running: children.some(({ thread }) => active(thread)),
        active: !expandedParents.has(key) && children.some(child => child.key === activeChild)
      };
    },
    render(rows, nextGroups, currentChild, providers, now, expand) {
      groups = nextGroups;
      activeChild = currentChild;
      previews = new Map();
      for (const [key, children] of groups) {
        const latest = children.find(({ thread }) => active(thread));
        if (expand === "running" && latest && !suppressed.has(key)) previews.set(key, latest);
      }
      for (const key of suppressed) if (!groups.get(key)?.some(({ thread }) => active(thread))) suppressed.delete(key);
      const open = key => expandedParents.has(key) || previews.has(key);
      const visible = new Set(rows), parents = new Set(rows.map(row => row.dataset.threadItem));
      for (const key of expandedParents) if (!groups.has(key) || !parents.has(key)) {
        expandedParents.delete(key); showAll.delete(key);
      }
      for (const [row, entry] of entries) {
        if (!visible.has(row) || entry.parentKey !== row.dataset.threadItem || !open(entry.parentKey)) remove(row, entry);
      }
      let running = false;
      for (const row of rows) {
        const key = row.dataset.threadItem;
        if (!open(key)) continue;
        const entry = entries.get(row) ?? make(row, key);
        entries.set(row, entry);
        if (entry.host.parentNode !== row) row.append(entry.host);
        const children = groups.get(key), all = showAll.has(key), overflow = children.length - newestSubagents;
        const preview = !expandedParents.has(key);
        setRowAttribute(entry.host, "data-preview", preview && "true");
        const shown = preview ? [previews.get(key)] : all ? children : children.slice(0, newestSubagents);
        const keys = new Set(shown.map(child => child.key));
        for (const [id, ui] of entry.children) if (!keys.has(id)) {
          ui.button.remove();
          entry.children.delete(id);
        }
        let next = entry.list.firstElementChild;
        const catalog = providers(splitKey(key).environmentId);
        for (const { key: id, thread } of shown) {
          const ui = entry.children.get(id) ?? childButton(thread.id);
          entry.children.set(id, ui);
          if (ui.button !== next) entry.list.insertBefore(ui.button, next);
          next = ui.button.nextElementSibling;
          const state = rowStatus(thread), label = statusLabel(state, thread.pendingRuntimeRequest);
          ui.button.dataset.status = state;
          setRowAttribute(ui.button, "aria-current", id === activeChild && "true");
          ui.dot.title = label;
          ui.dot.setAttribute("aria-label", label);
          const badge = thread.relationshipToParent === "side_chat" ? { text: "侧聊", name: "侧边聊天" } : subagentBadge(thread.providerInstanceId, catalog);
          ui.badge.hidden = !badge;
          setText(ui.badge, badge?.text ?? "");
          ui.badge.title = badge?.name ?? "";
          const title = thread.title?.trim() || "未命名子任务";
          setText(ui.title, title);
          ui.title.title = title;
          setText(ui.elapsed, duration(thread, now));
          ui.elapsed.hidden = !ui.elapsed.textContent;
        }
        entry.more.hidden = preview || overflow <= 0;
        entry.more.setAttribute("aria-expanded", String(all));
        setText(entry.more, all ? "收起较早项" : `展开更早 ${overflow} 条`);
        if (!running && shown.some(({ thread }) => active(thread)) &&
            entry.host.checkVisibility({ visibilityProperty: true })) running = true;
      }
      return running;
    },
    dispose() {
      for (const [row, entry] of entries) remove(row, entry);
      expandedParents.clear();
      showAll.clear();
    }
  };
}

export function rowTools(document, act, startDrag, toggleSubagents) {
  const entries = new Map();
  let pendingFocus;
  function make(row) {
    const { host, shadow } = shadowHost(document, "row");
    const tools = element(document, "div", "ir-row-actions");
    tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", "会话操作");
    const strip = element(document, "div", "ir-action-strip");
    const page = document.defaultView;
    let timer, pinned = false;
    const setOpen = open => {
      page.clearTimeout(timer);
      setRowAttribute(tools, "data-open", open && "true");
      more.setAttribute("aria-expanded", String(open));
    };
    const more = iconButton(document, "more", "更多会话操作", event => {
      pinned = !pinned;
      setOpen(pinned);
      if (event.detail === 0 && pinned) strip.querySelector("button:not([hidden]):not(:disabled)")?.focus();
    });
    more.dataset.action = "more";
    more.setAttribute("aria-expanded", "false");
    tools.addEventListener("pointerenter", () => setOpen(true));
    tools.addEventListener("pointerleave", () => {
      if (!pinned) timer = page.setTimeout(() => setOpen(strip.matches(":focus-within")), 120);
    });
    tools.addEventListener("focusout", () => page.queueMicrotask(() => {
      if (!pinned && !tools.matches(":hover, :focus-within")) setOpen(false);
    }));
    tools.addEventListener("keydown", event => {
      if (event.key === "Escape" && !row.dataset.irisrailDragging) {
        event.preventDefault(); more.focus(); pinned = false; setOpen(false);
      }
    });
    const listeners = new AbortController(), { signal } = listeners;
    row.addEventListener("pointerleave", () => { pinned = false; setOpen(false); }, { signal });
    const buttons = new Map();
    for (const [name, label] of [["archive", "归档会话"], ["unread", "标为未读"], ["export", "导出 Markdown"]]) {
      const button = iconButton(document, name, label, () => { pinned = false; setOpen(false); void act(name, row); });
      button.dataset.action = name;
      strip.append(button); buttons.set(name, button);
    }
    for (const type of ["click", "dblclick", "pointerdown", "keydown", "contextmenu"]) host.addEventListener(type, event => event.stopPropagation());
    const grip = iconButton(document, "grip", "拖动调整顺序", event => event.preventDefault());
    grip.addEventListener("pointerdown", event => startDrag(event, row));
    grip.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
    grip.addEventListener("keydown", event => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      host.dataset.restoreFocus = "";
      pendingFocus = { key: row.dataset.threadItem, host };
      void Promise.resolve(act(event.key === "ArrowUp" ? "up" : "down", row)).then(() => {
        if (pendingFocus?.host === host && !grip.disabled && grip.matches(":focus")) {
          delete host.dataset.restoreFocus;
          pendingFocus = undefined;
        }
      });
    });
    grip.dataset.action = "grip";
    grip.tabIndex = -1;
    strip.prepend(grip);
    tools.append(more, strip);
    shadow.append(tools);
    return { host, tools, buttons, grip, setAvailable(available) {
      host.dataset.actions = String(available);
      tools.hidden = !available;
      if (!available && (pinned || tools.dataset.open)) { pinned = false; setOpen(false); }
    }, close() { listeners.abort(); page.clearTimeout(timer); host.remove(); } };
  }
  function removePill(entry) {
    entry?.pillListeners?.abort();
    entry?.pill?.remove();
    if (entry) { entry.pill = null; entry.pillListeners = null; }
  }
  return {
    render(rows, threads, flags, options, subagents) {
      if (pendingFocus && (!flags.actions || !flags.order)) {
        delete pendingFocus.host.dataset.restoreFocus;
        pendingFocus = undefined;
      }
      const visible = new Set(rows);
      for (const [row, entry] of entries) if (!visible.has(row)) {
        removePill(entry);
        entry.close();
        entries.delete(row);
      }
      for (const row of rows) {
        const button = row.querySelector(slots.button);
        const slot = statusSlot(button);
        const entry = entries.get(row);
        const first = button?.firstElementChild;
        const fallback = button?.matches(folderKind + ", " + slimKind) &&
          (first?.matches("div.flex, div.items-center, div.contents") ? first : button);
        const children = flags.subagents && subagents(row.dataset.threadItem);
        if ((!slot && !fallback) || (!flags.actions && !children)) {
          removePill(entry);
          entry?.close();
          entries.delete(row);
          continue;
        }
        const ui = entry ?? make(row);
        if (!entry) entries.set(row, ui);
        if (slot ? slot.previousElementSibling !== ui.host : fallback.lastElementChild !== ui.host) {
          if (slot) slot.before(ui.host); else fallback.append(ui.host);
          const wrapper = ui.host.parentElement, page = document.defaultView;
          const layout = page.getComputedStyle(wrapper).display === "contents" ? wrapper.parentElement : wrapper;
          ui.host.style.setProperty("--ir-row-gap", page.getComputedStyle(layout).columnGap);
        }
        const key = row.dataset.threadItem, thread = threads.get(key);
        if (children) {
          if (!ui.pill) {
            ui.pillListeners = new AbortController();
            ui.pill = element(document, "button", "ir-button ir-subagent-pill");
            ui.pill.type = "button";
            ui.pill.addEventListener("click", event => { event.preventDefault(); toggleSubagents(row); }, { signal: ui.pillListeners.signal });
            ui.tools.before(ui.pill);
          }
          const { count, expanded, running, active } = children;
          const label = `${expanded ? "收起" : "展开"} ${count} 个关联子任务${running ? "，有运行中或待处理任务" : ""}${active ? "，当前有选中项" : ""}`;
          if (ui.pill.textContent !== String(count)) {
            ui.pill.replaceChildren(icon(document, "branch"), document.createTextNode(count));
          }
          tooltip(ui.pill, label);
          ui.pill.setAttribute("aria-label", label);
          ui.pill.setAttribute("aria-expanded", String(expanded));
          setRowAttribute(ui.pill, "data-running", running && "true");
          setRowAttribute(ui.pill, "data-active", active && "true");
        } else removePill(ui);
        setRowAttribute(ui.host, "data-has-pill", children && "true");
        const settings = options(row, thread);
        ui.grip.hidden = !flags.actions || !flags.order || !settings.order;
        ui.grip.disabled = !settings.canMove("up") && !settings.canMove("down");
        ui.grip.tabIndex = ui.grip.disabled ? -1 : 0;
        const renderedState = row.dataset.irisrailState;
        const alreadyUnread = renderedState ? renderedState === "completed-unread" : isUnread(thread);
        const running = isRunning(thread) || renderedState === "running";
        const enabled = { archive: flags.rowArchive, unread: flags.rowUnread, export: flags.exportMarkdown };
        for (const [name, item] of ui.buttons) {
          item.hidden = !flags.actions || !enabled[name];
          if (name === "export") { item.disabled = settings.busy; continue; }
          item.disabled = settings.busy || (name === "archive" ? (!thread && !settings.connectFirst) || running :
            running || (settings.paired && !canMarkUnread(thread, renderedState)));
          if (name === "unread") {
            tooltip(item, running ? "会话运行中，完成后可标为未读" : settings.paired && alreadyUnread ? "当前已是未读状态" :
              settings.paired && !canMarkUnread(thread, renderedState) ? "当前会话暂无可标未读的完成回合" : "标为未读");
          }
        }
        ui.setAvailable([ui.grip, ...ui.buttons.values()].some(button => !button.hidden && !button.disabled));
        if (pendingFocus?.key === key) {
          const focused = document.activeElement;
          if (focused && ![document.body, ui.host, pendingFocus.host].includes(focused)) {
            delete pendingFocus.host.dataset.restoreFocus;
            pendingFocus = undefined;
          } else if (!ui.grip.hidden && !ui.grip.disabled) {
            ui.host.dataset.restoreFocus = "";
            ui.grip.focus({ preventScroll: true });
            delete ui.host.dataset.restoreFocus;
            delete pendingFocus.host.dataset.restoreFocus;
            pendingFocus = undefined;
          }
        }
      }
    },
    dispose() {
      for (const entry of entries.values()) { removePill(entry); entry.close(); }
      entries.clear();
    }
  };
}
