import { realRows, slots, splitKey } from "../adapters/selectors.js";
import { isRunning } from "../adapters/native-actions.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { folderVisualOrder, manualSection } from "../adapters/order.mjs";
import { shadowHost, element, iconButton, tooltip } from "./controls.js";
import { rowStatus } from "./attention.js";
import { commandNames } from "./row-commands.js";
import { showRowShortcuts } from "../adapters/native-menu.mjs";
import { t } from "./i18n.js";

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
  if (["waiting-approval", "waiting-input", "failed", "thread-wait"].includes(status) ||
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
    for (const item of drag.offsets.keys()) {
      item.removeAttribute("data-irisrail-moving");
      item.style.removeProperty("--ir-drag-x"); item.style.removeProperty("--ir-drag-y");
    }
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
    const { scroll, group, from, offsets } = drag;
    const boxes = group.rows.map(row => {
      const box = row.getBoundingClientRect(), offset = offsets.get(row) ?? 0;
      const head = row.querySelector(slots.button).getBoundingClientRect();
      return { left: box.left - (row === drag.row ? drag.dx : 0), width: box.width, top: box.top - offset,
        bottom: box.bottom - offset, height: box.height, mid: (head.top + head.bottom) / 2 - offset };
    });
    const last = boxes.at(-1);
    const pointedRow = page.document.elementFromPoint(x, y)?.closest("li[data-thread-item]");
    const inside = x >= area.left && x < area.right && y >= boxes[0].top - 16 && y <= last.bottom + 16 &&
      (!pointedRow || group.rows.includes(pointedRow));
    const before = boxes.findIndex(box => y < box.mid);
    const slot = before < 0 ? boxes.length : before;
    drag.to = inside ? slot - Number(slot > from) : from;
    const origin = boxes[from];
    drag.dx = x - drag.startX;
    const stepDown = (boxes[from + 1]?.top ?? origin.bottom) - origin.top;
    const stepUp = origin.bottom - (boxes[from - 1]?.bottom ?? origin.top);
    for (const [index, row] of group.rows.entries()) {
      const dy = row === drag.row ? y - drag.grabY - origin.top : index > from && index <= drag.to ? -stepDown :
        index < from && index >= drag.to ? stepUp : 0;
      if (dy !== (offsets.get(row) ?? 0) || row === drag.row) {
        offsets.set(row, dy);
        row.dataset.irisrailMoving = "true";
        row.style.setProperty("--ir-drag-y", `${dy}px`);
        if (row === drag.row) row.style.setProperty("--ir-drag-x", `${drag.dx}px`);
      }
    }
    if (drag.to === from) line.remove();
    else {
      const box = boxes[slot] ?? last, edge = before < 0 ? box.bottom : box.top;
      Object.assign(line.style, { left: `${box.left + 4}px`, width: `${box.width - 8}px`, top: `${edge}px` });
      if (!line.isConnected) drag.side.append(line);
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
    start(event, row, lifted) {
      if (drag || event.button !== 0 || !event.isPrimary) return;
      const group = currentGroup(row);
      if (!group || group.rows.length < 2) return;
      event.stopPropagation();
      const handle = event.currentTarget, pointer = event.pointerId, events = new AbortController();
      const from = group.rows.indexOf(row);
      drag = { handle, pointer, events, row, group, side: sidebar(), from, to: from, offsets: new Map(), dx: 0,
        startX: event.clientX, startY: event.clientY, grabY: event.clientY - row.getBoundingClientRect().top, children: [...group.list.children],
        ids: group.rows.map(item => item.dataset.threadItem), parents: group.rows.map(item => item.querySelector(slots.button)?.dataset.sidebarParent) };
      for (let node = group.list; node && drag.side.contains(node); node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(page.getComputedStyle(node).overflowY)) {
          drag.scroll = node; break;
        }
      }
      const on = (type, run) => page.addEventListener(type, run, { capture: true, signal: events.signal });
      on("pointermove", move => {
        if (move.pointerId !== pointer) return;
        if (!drag.active) {
          if (Math.hypot(move.clientX - drag.startX, move.clientY - drag.startY) < 5) return;
          drag.active = true;
          lifted();
          handle.setPointerCapture(pointer);
          row.dataset.irisrailDragging = "true";
        }
        move.stopPropagation(); move.preventDefault();
        page.cancelAnimationFrame(drag.animation); place(move);
      });
      on("pointerup", up => {
        if (up.pointerId !== pointer) return;
        if (!drag.active) { cancel(); return; }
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

export function rowTools(document, act, startDrag, onMenuOpen) {
  const entries = new Map();
  const page = document.defaultView;
  let openEntry, pendingFocus;
  function closeMenu(focus = false, hidePopover = true) {
    if (!openEntry) return;
    const { menu, more, host, menuEvents } = openEntry;
    openEntry = null;
    menuEvents?.abort(); host.removeAttribute("data-open");
    if (hidePopover && menu.matches(":popover-open")) menu.hidePopover();
    more.setAttribute("aria-expanded", "false");
    if (focus && more.isConnected) more.focus({ preventScroll: true });
  }
  function fit(entry) {
    const { host, target, slot, more, buttons, model } = entry;
    if (!host.isConnected || !host.getClientRects().length) return;
    const siblings = host.parentElement, head = siblings.matches(".contents") ? siblings.parentElement : siblings;
    const style = page.getComputedStyle(head), px = value => parseFloat(value) || 0;
    const nativeActions = slot?.querySelector(":scope > .items-stretch:has(> button)");
    const controls = [...target.querySelectorAll("button")].filter(node => node.offsetWidth &&
      (nativeActions?.contains(node) || page.getComputedStyle(node).pointerEvents !== "none"));
    const native = new Set();
    for (const button of controls) {
      if (button.querySelector(".lucide-pin,.lucide-pin-off")) native.add("pin");
      else if (slot?.contains(button)) {
        if (button.querySelector(".lucide-check,.lucide-undo2")) native.add("settle");
        if (button.querySelector(".lucide-clock,.lucide-alarm-clock-off")) native.add("snooze");
      }
    }
    const bounds = slot?.getBoundingClientRect();
    const overhang = bounds ? Math.max(0, (nativeActions?.offsetWidth ?? 0) - bounds.width,
      ...controls.filter(node => slot.contains(node)).map(node => bounds.left - node.getBoundingClientRect().left)) : 0;
    const peers = [...siblings.children].filter(node => node !== slot && node !== host && node.offsetWidth &&
      !["absolute", "fixed"].includes(page.getComputedStyle(node).position));
    const title = peers.find(node => node.matches(".truncate,.flex-1")) ?? peers.find(node => node.tagName === "SPAN" && !node.querySelector("svg"));
    const fixed = peers.filter(node => node !== title).reduce((width, node) => width + node.getBoundingClientRect().width, 0);
    const space = head.clientWidth - px(style.paddingInlineStart) - px(style.paddingInlineEnd) - (bounds?.width ?? 0) - overhang -
      fixed - px(style.columnGap) * (peers.length + Number(!!slot));
    const titleBelow = target.matches(cardKind) && siblings !== target && siblings.nextElementSibling?.querySelector(".truncate");
    const iconWidth = 21, minimumTitle = 64, preferredTitle = titleBelow ? 80 : 104;
    host.style.marginInlineEnd = overhang ? `${overhang}px` : "";
    more.hidden = space < minimumTitle + iconWidth;
    let remaining = Math.max(0, Math.floor((space - preferredTitle - iconWidth) / (iconWidth + 1)));
    entry.direct = native;
    for (const [id, button] of buttons) {
      button.hidden = !model.applicable(id) || native.has(id) || remaining === 0;
      if (!button.hidden) { remaining--; entry.direct.add(id); }
    }
  }
  function menuChoices(entry) {
    const { model, buttons } = entry;
    return [...new Set([...buttons.keys(), ...model.shortcuts, "customize"])].filter(id => !entry.openDirect.has(id) && model.applicable(id))
      .map(id => [id, model.labels[id] ?? commandNames[id], !!model.disabled[id]]);
  }
  function syncMenu(entry) {
    const { menu, model } = entry, menuItems = menuChoices(entry);
    const signature = JSON.stringify(menuItems);
    if (entry.menuSignature !== signature) {
      const focus = menu.querySelector(":focus")?.dataset.command;
      menu.replaceChildren(...menuItems.map(([id, label, disabled]) => {
        const button = element(document, "button", "", label);
        button.type = "button"; button.dataset.command = id; button.disabled = disabled;
        button.setAttribute("role", "menuitem");
        if (id === "copy" || (id === "snooze" && !model.labels.snooze)) button.setAttribute("aria-haspopup", "menu");
        return button;
      }));
      entry.menuSignature = signature;
      if (focus) (menu.querySelector(`[data-command="${focus}"]:enabled`) ?? menu.querySelector("button:enabled"))?.focus();
    }
  }
  function make(row, target) {
    const { host, shadow } = shadowHost(document, "row");
    const listeners = new AbortController(), { signal } = listeners;
    const entry = { row, key: row.dataset.threadItem, host, target, listeners, buttons: new Map() };
    const tools = element(document, "div", "ir-row-actions");
    tools.setAttribute("role", "toolbar"); tools.setAttribute("aria-label", "会话操作");
    const strip = element(document, "div", "ir-action-strip");
    const menu = element(document, "div", "ir-row-menu");
    menu.popover = "auto"; menu.setAttribute("role", "menu"); menu.setAttribute("aria-label", "更多会话操作");
    const more = iconButton(document, "more", "更多会话操作", () => {
      if (openEntry === entry) { closeMenu(true); return; }
      closeMenu(); fit(entry);
      const anchor = more.getBoundingClientRect();
      entry.openDirect = new Set(entry.direct);
      openEntry = entry; host.dataset.open = ""; more.setAttribute("aria-expanded", "true");
      onMenuOpen(row);
      entry.menuEvents = new AbortController();
      const choices = menuChoices(entry).map(([id, label, disabled]) => [id, t(document, label), disabled]);
      if (showRowShortcuts(page, target, anchor, choices, entry.menuEvents.signal, id => {
        closeMenu(); if (id && entry.model.applicable(id)) void act(id, row, entry.key, more);
      })) return;
      syncMenu(entry); menu.showPopover();
      menu.style.left = Math.max(4, Math.min(page.innerWidth - menu.offsetWidth - 4, anchor.right - menu.offsetWidth)) + "px";
      menu.style.top = Math.max(4, anchor.bottom + menu.offsetHeight + 4 <= page.innerHeight ? anchor.bottom + 3 : anchor.top - menu.offsetHeight - 3) + "px";
      menu.querySelector("button:enabled")?.focus({ preventScroll: true });
    });
    more.dataset.action = "more";
    more.setAttribute("aria-expanded", "false"); more.setAttribute("aria-haspopup", "menu");
    menu.addEventListener("beforetoggle", event => {
      if (event.newState === "closed" && openEntry === entry) closeMenu(false, false);
    });
    menu.addEventListener("click", event => {
      const button = event.target.closest("button:enabled");
      if (button) { closeMenu(true); void act(button.dataset.command, row, entry.key, more); }
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); closeMenu(true); return; }
      if (event.key === "Tab") { closeMenu(true); return; }
      const items = [...menu.querySelectorAll("button:enabled")], index = items.indexOf(event.target);
      const next = { Home: 0, End: items.length - 1, ArrowDown: (index + 1) % items.length,
        ArrowUp: (index + items.length - 1) % items.length }[event.key];
      if (next !== undefined) { event.preventDefault(); items[next]?.focus(); }
    });
    for (const type of ["click", "dblclick", "pointerdown", "keydown"]) host.addEventListener(type, event => event.stopPropagation());
    menu.addEventListener("contextmenu", event => event.stopPropagation());
    const grip = target.querySelector(":scope > .ir-row-grip") ?? element(document, "span", "ir-row-grip");
    grip.setAttribute("aria-hidden", "true");
    let suppressClick = false;
    target.addEventListener("pointerdown", () => { suppressClick = false; }, { capture: true, signal });
    grip.addEventListener("pointerdown", event => startDrag(event, row, () => { suppressClick = true; }), { signal });
    target.addEventListener("click", event => {
      if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopImmediatePropagation(); }
    }, { capture: true, signal });
    target.addEventListener("keydown", event => {
      if (!entry.model.sortable || event.target !== target) return;
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      pendingFocus = { key: entry.key, target, previous: row.previousElementSibling };
      void act(event.key === "ArrowUp" ? "up" : "down", row);
    }, { capture: true, signal });
    for (const type of ["pointerenter", "focusin"]) target.addEventListener(type, () => fit(entry), { signal });
    tools.append(strip, more); shadow.append(tools, menu);
    return Object.assign(entry, { tools, strip, more, menu, grip, originalKeys: target.getAttribute("aria-keyshortcuts") });
  }
  function remove(entry) {
    if (openEntry === entry) closeMenu();
    setRowAttribute(entry.target, "aria-keyshortcuts", entry.originalKeys);
    entry.row.removeAttribute("data-irisrail-sortable");
    entry.listeners.abort(); entry.grip.remove(); entry.host.remove(); entries.delete(entry.row);
    resize.unobserve(entry.row);
    if (entry.slot) resize.unobserve(entry.slot);
  }
  const resize = new page.ResizeObserver(records => {
    const rows = new Set(records.map(({ target }) => target.closest("li[data-thread-item]")));
    for (const row of rows) if (entries.has(row)) fit(entries.get(row));
  });
  return {
    render(rows, flags, options) {
      const visible = new Set(rows);
      for (const [row, entry] of entries) if (!visible.has(row) || entry.key !== row.dataset.threadItem ||
          entry.target !== row.querySelector(slots.button)) remove(entry);
      for (const row of rows) {
        const target = row.querySelector(slots.button);
        if (!target?.matches(`${cardKind},${slimKind},${folderKind}`)) continue;
        const model = options(row), slot = statusSlot(target);
        const first = target.firstElementChild, fallback = first?.matches("div.flex, div.items-center, div.contents") ? first : target;
        let ui = entries.get(row);
        if (!flags.actions && !model.sortable) { if (ui) remove(ui); continue; }
        if (!ui) { ui = make(row, target); entries.set(row, ui); resize.observe(row); }
        ui.model = model;
        if (ui.slot !== slot) {
          if (ui.slot) resize.unobserve(ui.slot);
          ui.slot = slot;
          if (slot) resize.observe(slot);
        }
        if (model.sortable && ui.grip.parentNode !== target) target.append(ui.grip);
        if (!model.sortable && ui.grip.isConnected) ui.grip.remove();
        if (flags.actions && (slot ? slot.previousElementSibling !== ui.host : ui.host.parentElement !== fallback)) {
          if (slot) slot.before(ui.host); else fallback.append(ui.host);
        }
        if (!flags.actions && ui.host.isConnected) { if (openEntry === ui) closeMenu(); ui.host.remove(); }
        setRowAttribute(row, "data-irisrail-sortable", model.sortable && "true");
        setRowAttribute(target, "aria-keyshortcuts", model.sortable ?
          [ui.originalKeys, "Alt+ArrowUp Alt+ArrowDown"].filter(Boolean).join(" ") : ui.originalKeys);
        if (ui.iconOrder !== flags.rowIcons.join(",")) {
          ui.buttons.clear(); ui.strip.replaceChildren();
          for (const id of flags.rowIcons) {
            const item = iconButton(document, id, commandNames[id], () => { void act(id, row, ui.key, item); });
            item.dataset.action = id; ui.strip.append(item); ui.buttons.set(id, item);
          }
          ui.iconOrder = flags.rowIcons.join(",");
        }
        for (const [id, item] of ui.buttons) {
          item.disabled = !!model.disabled[id];
          const label = model.labels[id] ?? commandNames[id];
          setRowAttribute(item, "aria-label", label);
          tooltip(item, model.tips[id] ?? label);
        }
        fit(ui);
        if (openEntry === ui && ui.menu.matches(":popover-open")) syncMenu(ui);
        if (pendingFocus?.key === ui.key && (pendingFocus.target !== target || pendingFocus.previous !== row.previousElementSibling)) {
          if (document.activeElement === document.body) target.focus({ preventScroll: true });
          pendingFocus = null;
        }
      }
      if (pendingFocus && ![document.body, pendingFocus.target].includes(document.activeElement)) pendingFocus = null;
    },
    closeMenu,
    dispose() { resize.disconnect(); for (const entry of entries.values()) remove(entry); pendingFocus = null; }
  };
}
