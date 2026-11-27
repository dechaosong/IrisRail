import { slots, realRows, realRow, splitKey, nativeSettings, visibleSettings } from "../adapters/selectors.js";
import { routeRef, sameRef, navigateThread, openProjectDraft, projectDraftButton } from "../adapters/navigation.js";
import { createSnapshotTracker } from "../adapters/snapshots.mjs";
import { pairConnection, sameOriginConnection } from "../adapters/connections.mjs";
import { activeOrderKey, manualSection, planMove } from "../adapters/order.mjs";
import { isRunning, actionClient, archiveThread } from "../adapters/native-actions.mjs";
import { archiveInPalette, archiveLabel } from "../adapters/native-menu.mjs";
import { createTpmMeter } from "../adapters/metrics.mjs";
import { decorateRows, sharedClock } from "./rows.js";
import { element, control, boxOf, featureLabels, loadValue } from "./controls.js";
import { createRail, starStore } from "./rail.js";
import { createComposer } from "./composer.js";

const css = "__IRISRAIL_CSS__";
const flagsKey = "irisrail.settings.v1";

export function install(page = window) {
  const document = page.document;
  if (page.top !== page || page.opener || !document.body) return false;
  if (document.getElementById("irisrail-root")) return true;
  if (!document.querySelector("#root") || !document.querySelector(`${slots.sidebar} ${slots.button},${slots.composer},${slots.header}`)) return false;
  const storage = page.localStorage;
  const root = element(document, "div");
  root.id = "irisrail-root";
  root.dataset.version = "0.1.0";
  root.append(element(document, "style", "", css));
  document.body.append(root);
  const paired = new Map(), frames = new Map(), watches = new Map();
  const sameOrigin = sameOriginConnection(page), meter = createTpmMeter();
  const store = starStore(storage), busy = new Set();
  const defaults = Object.fromEntries(Object.keys(featureLabels).map(key => [key, key !== "tpm"]));
  let flags = { ...defaults, ...loadValue(storage, flagsKey, {}) };
  let threads = new Map(), hovered, lastHref, previousKey, tpm, lastRefresh = -Infinity;
  let pendingFrame = 0, motionUntil = 0, queuedRefresh = null, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences, page.location.protocol === "t3code:");
  const subscriptions = new AbortController();
  const clock = sharedClock(() => {
    render();
    refresh(false);
  }, page);
  const notice = element(document, "div", "ir-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  root.append(notice);
  let undoAction = null;
  function notify(message, undo) {
    if (undo) undoAction = undo;
    const revert = undoAction;
    notice.replaceChildren(document.createTextNode(message));
    if (revert) notice.append(control(document, "撤销", "撤销归档", async event => {
      event.currentTarget.disabled = true;
      try { await revert(); if (undoAction === revert) undoAction = null; notify("已恢复会话"); refresh(true); }
      catch (error) { notify(error.message); }
    }));
    notice.append(control(document, "×", "关闭提示", () => { notice.hidden = true; undoAction = null; }));
    notice.hidden = false;
  }
  const sidebar = () => document.querySelector(slots.sidebar);
  const current = () => routeRef(page.location.href);
  const dispatch = actionClient(id => paired.get(id));
  const rail = createRail(document, root, {
    storage, store, update: render,
    jump: key => navigateThread(key, page).catch(error => notify(error.message))
  });
  const hud = createComposer(document, root, {
    notify, refresh: () => refresh(true),
    set(key, value) { flags[key] = value; storage.setItem(flagsKey, JSON.stringify(flags)); render(); },
    async pair(origin, code, environmentId) {
      const connection = await pairConnection({ origin, code, environmentId });
      paired.set(environmentId, connection);
      notify(`已配对环境 ${environmentId}`);
      refresh(true);
    },
    disconnect() {
      const ref = current();
      if (ref) paired.delete(ref.environmentId);
      refresh(true);
      notify("本窗口的配对连接已断开");
    }
  });
  const capsule = element(document, "div", "ir-capsule");
  capsule.setAttribute("role", "toolbar");
  capsule.setAttribute("aria-label", "会话操作");
  root.append(capsule);
  const archive = control(document, "归档", "归档会话", () => act("archive"));
  const star = control(document, "☆", "收藏到导轨", () => act("star"));
  const up = control(document, "↑", "原生分区上移", () => act("up"));
  const down = control(document, "↓", "原生分区下移", () => act("down"));
  capsule.append(archive, star, up, down);

  function layout() {
    const prefs = preferences(), side = sidebar();
    return { boring: prefs.boring || !!side?.querySelector(slots.folder), working: prefs.working || !!side?.querySelector(slots.working) };
  }
  function section(row, layout) {
    const link = row.querySelector(slots.button);
    const parent = link?.dataset.sidebarParent ?? "";
    if (!link || parent.startsWith("folder:") || link.matches('[data-testid="sidebar-row-folder"]')) return null;
    return manualSection(threads.get(row.dataset.threadItem), { ...layout, shelf: parent.replace(/^shelf:/, "") });
  }
  function movePlan(row, direction) {
    const prefs = layout(), group = section(row, prefs);
    if (!group || !flags.order) return [];
    const ids = realRows(sidebar()).filter(item => section(item, prefs) === group).map(item => item.dataset.threadItem);
    const keys = new Map([...threads].filter(([, thread]) => group === "pinned" ? thread.pinnedAt : !thread.pinnedAt)
      .map(([key, thread]) => [key, group === "pinned" ? thread.pinOrderKey : activeOrderKey(thread)]));
    const changes = planMove(ids, row.dataset.threadItem, direction, keys);
    return changes.map(change => ({ ...change, type: group === "pinned" ? "thread.pin.reorder" : "thread.active.reorder" }));
  }
  function nativeArchive(row) {
    const button = row.querySelector(slots.button);
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const menuSelector = '[data-context-menu="true"][role="menu"]';
    const old = new Set(document.querySelectorAll(menuSelector));
    button.dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 8 }));
    page.requestAnimationFrame(() => {
      for (const menu of document.querySelectorAll(menuSelector)) {
        if (old.has(menu)) continue;
        const entry = [...menu.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])')]
          .find(item => archiveLabel(item.textContent));
        if (entry) { entry.click(); break; }
      }
    });
  }
  async function act(action) {
    const row = hovered;
    if (!row?.isConnected || row.closest("[inert]")) return;
    const key = row.dataset.threadItem, ref = splitKey(key), thread = threads.get(key);
    if (!ref || busy.has(key)) return;
    if (action === "star") {
      store.toggle(key, thread?.title ?? row.querySelector(slots.button)?.getAttribute("aria-label") ?? ref.threadId);
      render();
      return;
    }
    busy.add(key);
    render();
    try {
      if (action === "archive") {
        if (!thread || isRunning(thread)) return;
        const frame = frames.get(ref.environmentId);
        const project = frame?.shell?.projects.find(item => item.id === thread.projectId);
        if (sameRef(current(), ref) && !projectDraftButton(ref, thread.projectId, page, project)) {
          const revision = routeRevision;
          const outcome = await archiveInPalette(page, frame?.config?.paletteBinding, () =>
            routeRevision === revision && sameRef(ref, current()) && !isRunning(threads.get(key)));
          if (outcome === "unavailable" && row.isConnected) nativeArchive(row);
          if (outcome === "menu") notify("请在 T3 命令面板中选择归档会话");
          return;
        }
        if (!paired.has(ref.environmentId)) { nativeArchive(row); return; }
        await archiveThread(ref, {
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive, routeRevision: () => routeRevision,
          confirm: title => page.confirm(`归档「${title}」？`), href: () => page.location.href, current,
          dispatch, undo: undo => notify("已归档会话", undo),
          draft: (target, projectId) => openProjectDraft(target, projectId, page, project)
        });
      } else {
        const changes = movePlan(row, action === "up" ? -1 : 1);
        if (changes.some(change => !paired.has(splitKey(change.id).environmentId))) throw new Error("请先配对本次排序涉及的环境");
        for (const change of changes) await dispatch(splitKey(change.id), change.type, change.orderKey);
      }
    } catch (error) { notify(error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function position() {
    const sideBox = boxOf(sidebar());
    rail.position(sideBox, flags.rail, page);
    const host = document.querySelector(slots.composer);
    hud.position(boxOf(host?.querySelector(slots.surface)) ?? boxOf(host), boxOf(document.querySelector(slots.header)), page);
    const rect = boxOf(hovered);
    capsule.hidden = !flags.actions || !sideBox || !rect || hovered.closest("[inert]") ||
      rect.bottom <= sideBox.top || rect.top >= sideBox.bottom || rect.right <= 0;
    if (!capsule.hidden) {
      capsule.style.top = `${Math.max(sideBox.top, rect.top + 2)}px`;
      capsule.style.left = `${Math.max(0, sideBox.left, rect.right - capsule.offsetWidth - 5)}px`;
    }
  }
  function follow() {
    pendingFrame = 0;
    if (disposed) return;
    position();
    if (page.performance.now() < motionUntil) pendingFrame = page.requestAnimationFrame(follow);
  }
  function schedulePosition(motion = false) {
    if (motion) motionUntil = page.performance.now() + 450;
    if (!pendingFrame) pendingFrame = page.requestAnimationFrame(follow);
  }
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    if (key !== previousKey) { previousKey = key; meter.reset(); tpm = null; }
    const frame = ref && frames.get(ref.environmentId);
    const visible = frame?.ref.threadId === ref?.threadId ? frame : null;
    const now = Date.now(), side = sidebar();
    decorateRows(side, threads, flags, now);
    rail.render(threads, flags, now);
    hud.render(visible, threads.get(key), tpm, flags, now, ref && paired.has(ref.environmentId));
    if (hovered?.isConnected && !hovered.closest("[inert]")) {
      const id = hovered.dataset.threadItem, thread = threads.get(id);
      archive.disabled = !thread || isRunning(thread) || busy.has(id);
      const hasPair = paired.has(splitKey(id)?.environmentId);
      archive.title = !hasPair ? "通过 T3 原生菜单归档" : "归档会话";
      const starred = store.read().some(item => item.key === id);
      star.textContent = starred ? "★" : "☆";
      star.setAttribute("aria-pressed", String(starred));
      star.hidden = !flags.rail;
      for (const [button, direction] of [[up, -1], [down, 1]]) {
        button.hidden = !flags.order || !section(hovered, layout());
        if (!button.hidden) button.disabled = !hasPair || busy.has(id) || !movePlan(hovered, direction).length;
      }
    }
    clock(!document.hidden && [...threads.values()].some(isRunning) && (flags.duration || flags.hud || flags.status || flags.actions));
    position();
  }
  function accept(frame) {
    if (disposed) return;
    frames.set(frame.ref.environmentId, frame);
    threads = new Map([...frames.values()].flatMap(item => (item.shell?.threads ?? []).map(thread => [`${item.ref.environmentId}:${thread.id}`, thread])));
    const ref = current();
    if (ref && ref.environmentId === frame.ref.environmentId && ref.threadId === frame.ref.threadId) {
      const key = `${ref.environmentId}:${ref.threadId}`;
      if (key !== previousKey) { previousKey = key; meter.reset(); }
      tpm = meter.sample(key, frame.detail?.turn);
    }
    render();
  }
  function refresh(force = false) {
    if (disposed || document.hidden) return;
    const changed = page.location.href !== lastHref;
    if (changed) { routeRevision++; lastHref = page.location.href; hovered = null; render(); }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    for (const row of realRows(sidebar())) {
      const id = splitKey(row.dataset.threadItem)?.environmentId;
      if (id) environments.add(id);
    }
    for (const star of store.read()) environments.add(splitKey(star.key).environmentId);
    for (const [id, watch] of watches) {
      if (!environments.has(id)) { watch.tracker.stop(); watches.delete(id); frames.delete(id); }
    }
    for (const id of environments) {
      if (!watches.has(id)) watches.set(id, {
        tracker: createSnapshotTracker({ connectionFor: (env, signal) => paired.get(env) ?? sameOrigin(env, signal), publish: accept })
      });
      const watch = watches.get(id);
      const threadId = ref?.environmentId === id ? ref.threadId : null;
      if (!force && watch.pending && threadId === watch.threadId) continue;
      watch.threadId = threadId;
      const pending = watch.tracker.select({ environmentId: id, threadId });
      watch.pending = pending;
      pending.finally(() => { if (watch.pending === pending) watch.pending = null; });
    }
  }
  function hostChanged(mutations) {
    if (mutations.every(mutation => root.contains(mutation.target))) return;
    visibleSettings(document, observedPreferences);
    anchors();
    if (page.location.href !== lastHref) refresh(true);
    render();
    schedulePosition(true);
    if (!queuedRefresh) queuedRefresh = page.setTimeout(() => {
      queuedRefresh = null; refresh(false);
    }, Math.max(100, 5000 - (Date.now() - lastRefresh)));
  }
  const observer = new page.MutationObserver(hostChanged);
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["inert", "data-thread-item", "data-sidebar-row", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  const resize = new page.ResizeObserver(() => schedulePosition(true));
  const observed = new Set();
  function anchors() {
    const next = new Set([document.body, sidebar(), document.querySelector(slots.composer), hovered].filter(Boolean));
    for (const node of observed) if (!next.has(node)) { resize.unobserve(node); observed.delete(node); }
    for (const node of next) if (!observed.has(node)) { observed.add(node); resize.observe(node); }
  }
  function target(event) {
    if (capsule.contains(event.target)) return;
    const row = realRow(event.target);
    const next = row && sidebar()?.contains(row) ? row : null;
    if (hovered !== next) { hovered = next; anchors(); render(); }
  }
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  on(document, "pointerover", target);
  on(document, "focusin", target);
  on(document, "pointerout", event => { if (!event.relatedTarget) { hovered = null; render(); } });
  on(document, "scroll", () => schedulePosition(), true);
  for (const type of ["transitionrun", "transitionend", "animationstart", "animationend"]) on(document, type, () => schedulePosition(true), true);
  on(page, "resize", () => schedulePosition(true));
  on(page, "storage", () => { flags = { ...defaults, ...loadValue(storage, flagsKey, {}) }; render(); });
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { anchors(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => refresh(true));
  on(document, "visibilitychange", () => { if (document.hidden) clock(false); else refresh(true); });
  on(page, "pagehide", event => {
    if (event.persisted) { clock(false); return; }
    disposed = true; clock(false); observer.disconnect(); resize.disconnect(); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame); page.clearTimeout(queuedRefresh);
    for (const watch of watches.values()) watch.tracker.stop();
    paired.clear();
    decorateRows(sidebar(), new Map(), {});
    root.remove();
  });
  on(page, "pageshow", () => refresh(true));
  visibleSettings(document, observedPreferences);
  anchors(); render(); refresh(true);
  return true;
}

export function boot(page = window) {
  if (page.top !== page || page.opener || install(page)) return;
  const observer = new page.MutationObserver(() => { if (install(page)) observer.disconnect(); });
  observer.observe(page.document.documentElement, { childList: true, subtree: true });
  page.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}
