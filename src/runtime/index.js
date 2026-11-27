import { slots, realRows, realRow, splitKey, nativeSettings, visibleSettings } from "../adapters/selectors.js";
import { sameRef, navigateThread, openProjectDraft } from "../adapters/navigation.js";
import { composerKey, composerRoute, composerSelection, composerState } from "../adapters/selection.mjs";
import { createSnapshotTracker } from "../adapters/snapshots.mjs";
import { sameOriginConnection } from "../adapters/connections.mjs";
import { activeOrderKey, manualSection, planMove } from "../adapters/order.mjs";
import { isRunning, actionClient, archiveThread } from "../adapters/native-actions.mjs";
import { archiveInPalette, archiveLabel } from "../adapters/native-menu.mjs";
import { createTpsMeter } from "../adapters/metrics.mjs";
import { decorateRows, rowTools, sharedClock } from "./rows.js";
import { element, control, shadowHost } from "./controls.js";
import { createRail, starStore } from "./rail.js";
import { createComposer } from "./composer.js";
import { createSettings, settingsStore } from "./settings.js";
import { desktopClient } from "./desktop-client.js";

const rowCss = "__IRISRAIL_ROWS_CSS__";
const version = "0.3.0";

let activeRoot = null;

export function install(page = window, desktop) {
  const document = page.document;
  if (page.top !== page || page.opener || !document.body) return false;
  const existing = document.getElementById("irisrail-root");
  if (existing && existing === activeRoot && existing.dataset.version === version && (!desktop || existing.dataset.channel === "daemon")) return true;
  if (!document.querySelector("#root") || !document.querySelector(`${slots.sidebar},${slots.composer},${slots.header},[data-settings-page-scroll]`)) return false;
  if (existing) { existing.dispatchEvent(new page.Event("irisrail:dispose")); existing.remove(); }
  const storage = page.localStorage;
  const root = element(document, "div");
  activeRoot = root;
  root.id = "irisrail-root";
  root.dataset.version = version;
  root.dataset.channel = desktop ? "daemon" : "web";
  root.append(element(document, "style", "", rowCss));
  document.body.append(root);
  const frames = new Map(), watches = new Map();
  const connection = id => desktop?.connection(id);
  const desktopWindow = !!desktop || page.location.protocol === "t3code:";
  const sameOrigin = sameOriginConnection(page, page.fetch.bind(page), () => { if (!flags.powerSave) refresh(true); }), meter = createTpsMeter();
  const store = starStore(storage), busy = new Set();
  const settings = settingsStore(storage);
  let flags = settings.get();
  let threads = new Map(), hovered, lastHref, previousKey, tps, lastRefresh = -Infinity;
  let pendingFrame = 0, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences);
  const subscriptions = new AbortController();
  const clock = sharedClock(() => {
    render();
    refresh(false);
  }, page);
  const notices = shadowHost(document, "notices");
  const notice = element(document, "div", "ir-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  notices.shadow.append(notice); root.append(notices.host);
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
  function selection(route, detail, thread) {
    const data = document.documentElement.dataset.irisrailSelection;
    if (data !== undefined) {
      try {
        const selected = JSON.parse(data), resolved = composerSelection(route, null, detail, thread);
        if (resolved && typeof selected?.environmentId === "string" && (route.draftId || selected.environmentId === route.environmentId)) {
          resolved.environmentId = selected.environmentId;
          if (typeof selected.instanceId === "string") {
            resolved.instanceId = selected.instanceId; resolved.model = typeof selected.model === "string" ? selected.model : undefined;
          }
          return resolved;
        }
      } catch {}
    }
    return composerSelection(route, composerState(storage), detail, thread);
  }
  function current() {
    const route = composerRoute(page.location.href);
    if (!route?.draftId) return route;
    const environmentId = selection(route)?.environmentId ?? desktop?.status().environmentId;
    return environmentId ? { environmentId, threadId: null, draftId: route.draftId } : null;
  }
  const dispatch = actionClient(connection);
  const rail = createRail(document, {
    storage, store, update: render,
    jump: key => navigateThread(key, page).catch(error => notify(error.message))
  });
  const refreshing = new Set();
  const accountEnvironment = () => current()?.environmentId ?? desktop?.status().environmentId;
  async function refreshQuota(instanceId) {
    const environmentId = accountEnvironment(), key = JSON.stringify([environmentId, instanceId]);
    if (!instanceId || !connection(environmentId) || refreshing.has(key)) return;
    refreshing.add(key); render();
    try {
      const account = await desktop.request("refresh-quota", { environmentId, instanceId });
      const frame = frames.get(environmentId);
      if (frame && account.instanceId === instanceId) frame.quotas = { ...frame.quotas, [instanceId]: account };
    } catch (error) { notify(error.message); }
    finally { refreshing.delete(key); render(); }
  }
  const center = createSettings(document, settings, {
    status: () => desktop?.status() ?? { daemon: "offline", desktop: "waiting", connection: "disconnected" },
    accounts: () => {
      const id = accountEnvironment();
      return connection(id) ? Object.values(frames.get(id)?.quotas ?? {}).map(account =>
        ({ ...account, refreshing: refreshing.has(JSON.stringify([id, account.instanceId])) })) : [];
    },
    refreshQuota, pair: () => desktop.request("pair", { environmentId: current()?.environmentId }),
    source: url => desktop.request("source", { url })
  });
  const hud = createComposer(document, { refresh: () => refresh(true), refreshQuota, notify, settings: button => center.open(button) });
  const tools = rowTools(document, act);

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
    if (desktopWindow) { notify("请先在 IrisRail 设置中连接本机 T3"); return; }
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
  function depart(ref, projectId, frame) {
    const start = page.location.href, revision = routeRevision, listeners = new AbortController();
    return new Promise(resolve => {
      const finish = value => { listeners.abort(); clearTimeout(timer); resolve(value); };
      const arrived = () => {
        if (page.location.href === start) return;
        const route = composerRoute(page.location.href), meta = route?.draftId && composerState(storage)?.draftThreadsByThreadKey?.[route.draftId];
        finish(route?.draftId && (!meta || (meta.environmentId === ref.environmentId && meta.projectId === projectId)) ?
          { href: page.location.href, revision: routeRevision } : null);
      };
      const timer = setTimeout(() => finish(null), 900);
      for (const type of ["popstate", "hashchange"]) page.addEventListener(type, arrived, { signal: listeners.signal });
      page.navigation?.addEventListener("currententrychange", arrived, { signal: listeners.signal });
      const project = frame?.shell?.projects.find(item => item.id === projectId);
      const fallback = () => {
        if (page.location.href === start && routeRevision === revision && openProjectDraft(ref, projectId, page, project, frame?.shell?.threads)) arrived();
        else finish(null);
      };
      const detail = JSON.stringify({ ...ref, projectId });
      document.addEventListener("irisrail:draft-failed:v1", event => { if (event.detail === detail) fallback(); }, { signal: listeners.signal });
      if (!projectId || document.dispatchEvent(new page.CustomEvent("irisrail:open-draft:v1", { detail, cancelable: true }))) fallback();
      else arrived();
    });
  }
  async function act(action, row) {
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
        if (desktopWindow && !connection(ref.environmentId)) { notify("请先在 IrisRail 设置中连接本机 T3"); return; }
        if (!thread || isRunning(thread)) return;
        const frame = frames.get(ref.environmentId);
        if (!connection(ref.environmentId)) {
          if (!sameRef(ref, current())) { nativeArchive(row); return; }
          const revision = routeRevision, outcome = await archiveInPalette(page, frame?.config?.paletteBinding, () =>
            revision === routeRevision && sameRef(ref, current()) && !isRunning(threads.get(key)));
          if (outcome === "unavailable" && row.isConnected) nativeArchive(row);
          else if (outcome === "menu") notify("请在 T3 命令面板中选择归档会话");
          return;
        }
        await archiveThread(ref, {
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive, routeRevision: () => routeRevision,
          confirm: title => page.confirm(`归档「${title}」？`), href: () => page.location.href, current,
          dispatch, undo: undo => notify("已归档会话", undo),
          draft: (target, projectId) => depart(target, projectId, frame), back: () => navigateThread(key, page)
        });
      } else {
        const changes = movePlan(row, action === "up" ? -1 : 1);
        if (changes.some(change => !connection(splitKey(change.id).environmentId))) throw new Error("请先配对本次排序涉及的环境");
        for (const change of changes) await dispatch(splitKey(change.id), change.type, change.orderKey);
      }
    } catch (error) { notify(error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function mount() { rail.mount(sidebar()); hud.mount(); center.mount(page); }
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    if (key !== previousKey) { previousKey = key; meter.reset(); tps = null; }
    const frame = ref && frames.get(ref.environmentId);
    const visible = frame?.ref.threadId === ref?.threadId ? frame : frame && { ...frame, detail: null };
    const selected = selection(composerRoute(page.location.href), visible?.detail, threads.get(key));
    const now = Date.now(), side = sidebar();
    const localId = desktop?.status().connection === "connected" ? desktop.status().environmentId : sameOrigin.localEnvironment();
    decorateRows(side, threads, flags, now, localId);
    rail.render(threads, flags, now);
    hud.render(desktop && !connection(ref?.environmentId) && visible ? { ...visible, quotas: {} } : visible,
      selected, tps, flags, !!desktop, refreshing.has(JSON.stringify([ref?.environmentId, selected?.instanceId])));
    center.sync();
    const starred = new Set(store.read().map(item => item.key)), prefs = layout();
    tools.render(side, threads, flags, row => {
      const id = row.dataset.threadItem, paired = connection(splitKey(id)?.environmentId);
      return { starred: starred.has(id), busy: busy.has(id), connectFirst: desktopWindow && !paired, order: flags.order && section(row, prefs),
        canMove: direction => row === hovered && paired && !busy.has(id) && movePlan(row, direction === "up" ? -1 : 1).length > 0 };
    }, now);
    clock(!flags.powerSave && !document.hidden && [...threads.values()].some(isRunning) && (flags.duration || flags.hud));
  }
  function accept(frame) {
    if (disposed) return;
    frames.set(frame.ref.environmentId, frame);
    threads = new Map([...frames.values()].flatMap(item => (item.shell?.threads ?? []).map(thread => [`${item.ref.environmentId}:${thread.id}`, thread])));
    const ref = current();
    if (ref && ref.environmentId === frame.ref.environmentId && ref.threadId === frame.ref.threadId) {
      const key = `${ref.environmentId}:${ref.threadId}`;
      if (key !== previousKey) { previousKey = key; meter.reset(); }
      tps = meter.sample(key, frame.detail?.turn);
    }
    render();
  }
  function refresh(force = false) {
    if (disposed || (!force && document.hidden)) return;
    const changed = page.location.href !== lastHref;
    if (changed) {
      routeRevision++; lastHref = page.location.href; hovered = null;
      document.dispatchEvent(new page.Event("irisrail:read-selection:v1")); render();
    }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    if (desktop?.status().environmentId) environments.add(desktop.status().environmentId);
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
        tracker: createSnapshotTracker({ connectionFor: (env, signal) => connection(env) ?? sameOrigin(env, signal), publish: accept })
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
    if (pendingFrame || mutations?.every(record => root.contains(record.target) || record.target.closest?.("[data-irisrail-host]") || (record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.dataset?.irisrailHost)))) return;
    pendingFrame = page.requestAnimationFrame(() => {
      pendingFrame = 0;
      if (disposed) return;
      visibleSettings(document, observedPreferences); mount(); render();
      if (page.location.href !== lastHref) refresh(true);
    });
  }
  const observer = new page.MutationObserver(hostChanged);
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["class", "inert", "data-thread-item", "data-sidebar-row", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  function target(event) {
    const row = realRow(event.target);
    const next = row && sidebar()?.contains(row) ? row : null;
    if (hovered !== next) { hovered = next; render(); }
  }
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  on(document, "pointerover", target);
  on(document, "focusin", target);
  on(document, "pointerout", event => { if (!event.relatedTarget) { hovered = null; render(); } });
  on(document, "scroll", hud.layout, true);
  on(page, "resize", () => { mount(); hud.layout(); });
  settings.listen(next => { flags = next; center.sync(); render(); if (!flags.powerSave) refresh(false); });
  on(page, "storage", event => {
    if (event.key === "t3code:client-settings:v1" || event.key === null) {
      for (const field of Object.keys(observedPreferences)) delete observedPreferences[field];
      visibleSettings(document, observedPreferences);
    }
    settings.reload(); if (event.key === composerKey) { render(); refresh(false); }
  });
  on(document, "irisrail:selection:v1", () => { render(); if (current()?.environmentId && !watches.has(current().environmentId)) refresh(true); });
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { mount(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => { mount(); refresh(true); });
  on(document, "visibilitychange", () => { if (document.hidden) clock(false); else refresh(true); });
  const poll = page.setInterval(() => { if (!flags.powerSave) refresh(false); }, 15000);
  function dispose() {
    if (activeRoot === root) activeRoot = null;
    disposed = true; clock(false); observer.disconnect(); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame); page.clearInterval(poll);
    for (const watch of watches.values()) watch.tracker.stop();
    desktop?.close(); sameOrigin.close?.();
    decorateRows(sidebar(), new Map(), {});
    tools.dispose(); rail.dispose(); hud.dispose(); center.dispose(); root.remove();
  }
  on(root, "irisrail:dispose", dispose);
  on(root, "irisrail:state", () => { center.sync(); refresh(true); });
  on(page, "pagehide", event => { if (event.persisted) clock(false); else dispose(); });
  on(page, "pageshow", () => refresh(true));
  visibleSettings(document, observedPreferences);
  mount(); render(); refresh(true);
  return true;
}

export function boot(page = window) {
  if (page.top !== page || page.opener) return;
  const key = Symbol.for("irisrail.boot.v3");
  if (page[key]) return;
  page[key] = true;
  const desktop = page[Symbol.for("irisrail.isolated.v2")] && desktopClient(page, () =>
    page.document.getElementById("irisrail-root")?.dispatchEvent(new page.Event("irisrail:state")));
  if (install(page, desktop)) return;
  const observer = new page.MutationObserver(() => { if (install(page, desktop)) observer.disconnect(); });
  observer.observe(page.document, { childList: true, subtree: true });
  page.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}
