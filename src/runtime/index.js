import { slots, realRows, splitKey, nativeSettings, visibleSettings } from "../adapters/selectors.js";
import { sameRef, navigateChecked, navigateThread, openProjectDraft, subagentNavigation } from "../adapters/navigation.js";
import { composerKey, composerRoute, composerSelection, composerState, modelSlug, reasoningEffort } from "../adapters/selection.mjs";
import { groupExecutionChildren, groupSubagents } from "../adapters/subagents.mjs";
import { createSnapshotTracker, readLiveDetail } from "../adapters/snapshots.mjs";
import { sameOriginConnection } from "../adapters/connections.mjs";
import { activeOrderKey, planReorder, reorderItems, saveFolderOrder } from "../adapters/order.mjs";
import { isRunning, actionClient, archiveThread, buildCommand } from "../adapters/native-actions.mjs";
import { archiveInPalette, archiveLabel, extendRowMenus, nativeRowAction, unreadLabel } from "../adapters/native-menu.mjs";
import { bindHostRowMenu } from "../adapters/host-menu.mjs";
import { deliverNotification, requestNotificationPermission } from "../adapters/notifications.mjs";
import { createTpsMeter, createTextTpsMeter, textTokenEstimate, timeMs } from "../adapters/metrics.mjs";
import { decorateRows, promptDuration, rowDrag, rowTools, sharedClock, sidebarOrdering, subagentDrawers } from "./rows.js";
import { element, control, icon, loadValue, shadowHost, boxOf } from "./controls.js";
import { attentionRows, canMarkUnread, rowStatus } from "./attention.js";
import { notificationTracker } from "./notifications.js";
import { createComposer } from "./composer.js";
import { createSettings, settingsStore } from "./settings.js";
import { localizeShadow, stopTranslations, t } from "./i18n.js";
import { desktopClient } from "./desktop-client.js";

import { version } from "../version.mjs";

import { quotaCache, staleQuotas } from "../adapters/quota-cache.mjs";
import { downloadMarkdown, historyMessages, visibleMessages } from "../adapters/markdown.mjs";

const rowCss = "__IRISRAIL_ROWS_CSS__";
const excludedChat = '[data-slot="sidebar-inner"], [data-slot="composer-host"], [data-side-chat-pane], [data-settings-page-scroll], [data-irisrail-host], [inert], input, textarea, [contenteditable]';
const timelineSelector = "[data-timeline-root], [data-chat-message-timeline]";
const folderOrderKey = "irisrail.folderOrder.v1";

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
  const frames = new Map(), watches = new Map(), rowFeedback = new Map();
  const connection = id => desktop?.connection(id);
  const connectionGeneration = id => { const link = connection(id); return link ? link.generation ?? true : null; };
  const desktopWindow = !!desktop || page.location.protocol === "t3code:";
  const sameOrigin = sameOriginConnection(page, page.fetch.bind(page), () => { if (!flags.powerSave) refresh(true); }), meter = createTpsMeter();
  const busy = new Set(), textMeter = createTextTpsMeter(), childDetails = new Map();
  const settings = settingsStore(storage), recentQuotas = quotaCache(storage);
  let flags = settings.get();
  localizeShadow(document, flags.lang);
  let threads = new Map(), subagents = new Map(), executionChildren = new Map(), promptDurations = new Map(), childKeys = new Set();
  let lastHref, previousKey, lastRefresh = -Infinity, detailRefreshAt = -Infinity;
  let tps, textTps, officialTurn, officialAt = -Infinity, sampledAt = -Infinity, wheelAt = -Infinity;
  let pendingFrame = 0, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences);
  const subscriptions = new AbortController();
  if (!desktopWindow && !globalThis.chrome?.runtime?.id && !page[Symbol.for("irisrail.navigation.dispose")]) {
    bindHostRowMenu(page, subscriptions.signal);
  }
  const clock = sharedClock(() => {
    render();
    const ref = current(), now = Date.now();
    if (flags.hud && ref?.threadId && !childKeys.has(previousKey) && isRunning(threads.get(previousKey)) && now - detailRefreshAt >= 1500) {
      detailRefreshAt = now;
      void watches.get(ref.environmentId)?.tracker.refreshDetail(ref, connectionGeneration(ref.environmentId));
    }
    if (flags.hud) refresh(false);
  }, page);
  const notices = shadowHost(document, "notices");
  const notice = element(document, "div", "ir-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  notices.shadow.append(notice); root.append(notices.host);
  let undoAction = null, noticeTimer, noticeEnd, noticeRemaining, pulse = 0;
  function hideNotice() {
    page.clearTimeout(noticeTimer);
    noticeTimer = undefined;
    notice.hidden = true;
    if (notice.hasAttribute("popover")) {
      notice.hidePopover();
      notice.removeAttribute("popover");
      notices.shadow.append(notice);
    }
    undoAction = null;
  }
  function clearNotice() { if (!undoAction) hideNotice(); }
  function resumeNotice() {
    if (notice.hidden || noticeTimer !== undefined || notice.matches(":hover, :focus-within")) return;
    noticeEnd = Date.now() + noticeRemaining;
    noticeTimer = page.setTimeout(hideNotice, noticeRemaining);
  }
  function pauseNotice() {
    if (noticeTimer === undefined) return;
    page.clearTimeout(noticeTimer); noticeTimer = undefined;
    noticeRemaining = Math.max(0, noticeEnd - Date.now());
  }
  for (const event of ["pointerenter", "focusin"]) notice.addEventListener(event, pauseNotice);
  for (const event of ["pointerleave", "focusout"]) notice.addEventListener(event, () => page.queueMicrotask(resumeNotice));
  function notify(message, undo, dialog) {
    page.clearTimeout(noticeTimer); noticeTimer = undefined;
    undoAction = undo ?? null;
    noticeRemaining = undoAction ? 8000 : 4000;
    notice.replaceChildren(document.createTextNode(message));
    if (undo) notice.append(control(document, "撤销", "撤销归档", async event => {
      event.currentTarget.disabled = true;
      try { await undo(); if (undoAction === undo) notify("已恢复会话"); refresh(true); }
      catch (error) { notify(error.message); }
    }));
    notice.append(control(document, "×", "关闭提示", hideNotice));
    notice.dataset.pulse = String(++pulse % 2);
    notice.hidden = false;
    if (dialog) {
      if (notice.parentNode !== dialog) dialog.append(notice);
      notice.popover = "manual";
      if (!notice.matches(":popover-open")) notice.showPopover();
    } else if (notice.hasAttribute("popover")) {
      notice.hidePopover();
      notice.removeAttribute("popover");
      notices.shadow.append(notice);
    }
    resumeNotice();
  }
  const sidebar = () => document.querySelector(slots.sidebar);
  function selection(route, detail, thread) {
    const data = document.documentElement.dataset.irisrailSelection;
    if (data !== undefined) {
      try {
        const selected = JSON.parse(data), resolved = composerSelection(route, null, detail, thread);
        const matches = route && (route.draftId ? route.draftId === selected?.draftId && !selected?.threadId :
          sameRef(route, selected) && !selected?.draftId);
        if (resolved && matches && typeof selected.environmentId === "string") {
          resolved.environmentId = selected.environmentId;
          if (typeof selected.instanceId === "string") {
            resolved.instanceId = selected.instanceId; resolved.model = modelSlug(selected.model);
            resolved.effort = reasoningEffort({ effort: selected.effort });
          }
          return resolved;
        }
      } catch {}
    }
    return composerSelection(route, composerState(storage), detail, thread);
  }
  const localEnvironment = () => document.documentElement.dataset.irisrailHostEnv || desktop?.status().environmentId || sameOrigin.localEnvironment();
  function current() {
    const route = composerRoute(page.location.href);
    if (!route?.draftId) return route;
    const environmentId = selection(route)?.environmentId ?? localEnvironment();
    return environmentId ? { environmentId, threadId: null, draftId: route.draftId } : null;
  }
  const dispatch = actionClient(connection);
  const notifications = notificationTracker(value => {
    try { deliverNotification(page, value, () => notify("T3 未能打开提醒中的会话")); }
    catch { notify("系统通知暂时无法投递"); }
  });
  function enableNotifications() {
    requestNotificationPermission(page, permission => {
      if (disposed || !flags.notify) return;
      if (permission === "denied") notify("系统通知权限已关闭，可在系统或浏览器设置中开启");
      if (permission === "unavailable") notify("此窗口暂时无法发送系统通知");
    }, subscriptions.signal);
  }
  const refreshing = new Set(), refreshFailures = new Set();
  const accountEnvironment = () => current()?.environmentId ?? desktop?.status().environmentId;
  function quotaState(id, selected = selectedModel(current())) {
    if (!desktop) return;
    const status = desktop.status(), frame = frames.get(id), generation = connectionGeneration(id);
    const provider = frame?.config?.providers?.find(item => item.instanceId === selected?.instanceId);
    if (provider?.proxy || provider?.driver === "magpie" || frame?.quotas?.[selected?.instanceId]?.status === "proxy") return "proxy";
    if (status.connection === "reconnect") return "reconnect";
    if (status.daemon === "waiting" || (status.connection === "connecting" && status.environmentId === id)) return "loading";
    if (generation) {
      if (frame?.connectionGeneration !== generation) return "loading";
      if (!Object.hasOwn(frame, "quotas")) return frame.viewStatus === "failed" ? "failed" : "loading";
    } else if (status.daemon === "offline" && status.environmentId === id && id) return "failed";
    return "noSource";
  }
  async function refreshQuota(instanceId) {
    const environmentId = accountEnvironment(), key = JSON.stringify([environmentId, instanceId]);
    if (!instanceId || !desktop || refreshing.has(key)) return;
    refreshing.add(key); refreshFailures.delete(key); render();
    try {
      if (!connection(environmentId)) {
        await desktop.wake?.();
        if (!connection(environmentId)) {
          refreshFailures.add(key); notifyDesktopUnavailable(); return;
        }
      }
      await desktop.request("refresh-quota", { environmentId, instanceId });
      refresh(true);
    } catch (error) { refreshFailures.add(key); notify(error.message); }
    finally { refreshing.delete(key); render(); }
  }
  const center = createSettings(document, settings, {
    status: () => desktop?.status() ?? { daemon: "offline", desktop: "waiting", connection: "disconnected" },
    accounts: () => {
      const id = accountEnvironment();
      const frame = frames.get(id);
      if (desktop) return { state: quotaState(id), list: Object.values(connection(id) && frame?.connectionGeneration === connectionGeneration(id) ?
        frame.quotas ?? {} : {}).map(account => ({ ...account, refreshing: refreshing.has(JSON.stringify([id, account.instanceId])) })) };
      return { state: "noSource", list: (frame?.config?.providers ?? []).map(provider => ({ instanceId: provider.instanceId,
        label: provider.displayName ?? provider.instanceId, refreshable: false,
        status: provider.proxy || provider.driver === "magpie" ? "proxy" : provider.usageLimits?.windows?.length ? "ready" : "noSource" })) };
    },
    refreshQuota, enableNotifications, notify,
    hostConnected: () => desktop?.status().daemon === "ready",
    hostPrivacy: body => desktop.request("host-privacy", body),
    pair: () => desktop.request("pair", { environmentId: current()?.environmentId }),
    source: url => desktop.request("source", { url })
  });
  const hud = createComposer(document, { refreshQuota, notify,
    onOpen: () => render(), settings: button => center.open(button) });
  const ordering = sidebarOrdering(), optimistic = new Map();
  let groups = new Map(), folderOrders = loadValue(storage, folderOrderKey, {});
  const drag = rowDrag(page, sidebar, sortableGroup, reorder);
  const right = subagentNavigation(page, notify);
  const drawers = subagentDrawers(document, right.open, render);
  const tools = rowTools(document, act, drag.start, drawers.toggle);
  const syncMenu = extendRowMenus(page, sidebar, (side, row) => realRows(side).includes(row), row => {
    if (!flags.actions) return [];
    const key = row.dataset.threadItem, thread = threads.get(key), ref = splitKey(key);
    const canUnread = flags.rowUnread && !isRunning(thread) &&
      (connection(ref?.environmentId) ? canMarkUnread(thread, row.dataset.irisrailState) : !desktopWindow);
    return [...(ref ? [["branch", "创建聊天分支"]] : []), ...(canUnread ? [["unread", "标为未读"]] : []),
      ...(flags.exportMarkdown ? [["export", "导出 Markdown"]] : [])];
  }, act, value => t(document, value), subscriptions.signal);

  function layout() {
    const prefs = preferences(), side = sidebar();
    return { boring: prefs.boring || !!side?.querySelector(slots.folder), working: prefs.working || !!side?.querySelector(slots.working) };
  }
  function sortableGroup(row) {
    const group = groups.get(row);
    if (!flags.actions || !flags.order || !row.isConnected || !group || group.rows.length < 2) return null;
    if (group.name.startsWith("folder:")) return group;
    return !optimistic.has(group.name) && group.rows.every(item => connection(splitKey(item.dataset.threadItem)?.environmentId)) ? group : null;
  }
  async function reorder(row, to) {
    const group = sortableGroup(row);
    if (!group) return;
    const ids = group.rows.map(item => item.dataset.threadItem), from = group.rows.indexOf(row);
    const ordered = reorderItems(ids, from, to);
    if (ordered === ids) return;
    const name = group.name;
    if (name.startsWith("folder:")) {
      try {
        const saved = loadValue(storage, folderOrderKey, {});
        const next = { ...saved, [name]: saveFolderOrder(ids, saved[name] ?? [], ordered) };
        storage.setItem(folderOrderKey, JSON.stringify(next));
        folderOrders = next;
        clearNotice();
        render();
      } catch (error) { notify(error.message); }
      return;
    }
    const pinned = name === "pinned";
    const keys = new Map([...threads].filter(([, thread]) => pinned ? thread.pinnedAt : !thread.pinnedAt)
      .map(([key, thread]) => [key, pinned ? thread.pinOrderKey : activeOrderKey(thread)]));
    const changes = planReorder(ids, from, to, keys);
    if (!changes.length) return;
    const environments = new Set(changes.map(change => splitKey(change.id).environmentId));
    const job = { ids: ordered, list: group.list, changes, environments, running: true };
    optimistic.set(name, job);
    render();
    try {
      const type = pinned ? "thread.pin.reorder" : "thread.active.reorder";
      for (const change of changes) await dispatchReliable(splitKey(change.id), type, change.orderKey);
      clearNotice();
    } catch (error) {
      job.failed = true;
      notify(error.message);
    } finally {
      job.running = false;
      refresh(true);
      render();
    }
  }
  function reconcileOrder(frame) {
    if (frame.shellSource !== "live") return;
    for (const [name, job] of optimistic) {
      if (job.running || !job.environments.has(frame.ref.environmentId)) continue;
      if (job.failed) {
        job.environments.delete(frame.ref.environmentId);
        if (!job.environments.size) optimistic.delete(name);
      } else if (job.changes.some(({ id }) => splitKey(id).environmentId === frame.ref.environmentId &&
        (!threads.has(id) || !!threads.get(id).pinnedAt !== (name === "pinned")))) {
        optimistic.delete(name);
      } else if (job.changes.every(({ id, orderKey }) =>
        threads.get(id)?.[name === "pinned" ? "pinOrderKey" : "activeOrderKey"] === orderKey)) {
        optimistic.delete(name);
      }
    }
  }
  async function nativeAction(row, match, label) {
    const revision = routeRevision, key = row.dataset.threadItem;
    const stillCurrent = () => !disposed && revision === routeRevision && row.isConnected &&
      row.dataset.threadItem === key && !row.closest("[inert]");
    if (await nativeRowAction(page, row.querySelector(slots.button), match, stillCurrent)) clearNotice();
    else if (stillCurrent()) {
      notify(`T3 会话菜单中暂时没有「${label}」`);
    }
  }
  function depart(ref, projectId, frame, allowNeighbor = true) {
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
        if (page.location.href === start && routeRevision === revision &&
            openProjectDraft(ref, projectId, page, project, allowNeighbor ? frame?.shell?.threads : [])) arrived();
        else finish(null);
      };
      const detail = JSON.stringify({ ...ref, projectId });
      document.addEventListener("irisrail:draft-failed:v1", event => { if (event.detail === detail) fallback(); }, { signal: listeners.signal });
      if (!projectId || document.dispatchEvent(new page.CustomEvent("irisrail:open-draft:v1", { detail, cancelable: true }))) fallback();
      else arrived();
    });
  }
  function waitConnection(environmentId, timeoutMs = 2000) {
    const ready = connection(environmentId);
    if (ready || !desktop) return Promise.resolve(ready ?? null);
    return new Promise(resolve => {
      const listeners = new AbortController(), { signal } = listeners;
      const done = value => { listeners.abort(); page.clearTimeout(timer); resolve(value ?? null); };
      const check = () => {
        const link = connection(environmentId);
        if (link) done(link);
      };
      const timer = page.setTimeout(() => done(connection(environmentId)), timeoutMs);
      root.addEventListener("irisrail:state", check, { signal });
      subscriptions.signal.addEventListener("abort", () => done(null), { once: true, signal });
      Promise.resolve(desktop.wake?.()).then(status => {
        if (signal.aborted) return;
        if (status?.connection === "disconnected" && status.daemon === "ready" && status.environmentId !== environmentId) done(null);
        else check();
      });
    });
  }
  async function dispatchReliable(ref, type, options) {
    const commandId = page.crypto.randomUUID();
    try { return await dispatch(ref, type, options, commandId); }
    catch (error) {
      if (!desktop || (error?.status !== 401 && connection(ref.environmentId))) throw error;
      if (error?.status === 401 && connection(ref.environmentId)) {
        // Give a rotated credential time to arrive while probing the daemon.
        void desktop.wake?.();
        await new Promise(resolve => {
          const listeners = new AbortController(), { signal } = listeners;
          const done = () => { listeners.abort(); page.clearTimeout(timer); resolve(); };
          const timer = page.setTimeout(done, 600);
          root.addEventListener("irisrail:state", done, { once: true, signal });
          subscriptions.signal.addEventListener("abort", done, { once: true, signal });
        });
      }
      if (!await waitConnection(ref.environmentId)) throw error;
      return dispatch(ref, type, options, commandId);
    }
  }
  function notifyDesktopUnavailable() {
    const status = desktop?.status();
    notify(status?.daemon === "waiting" || status?.connection === "connecting" ?
      "正在重连本机 T3，请稍候再试" : "请先在 IrisRail 设置中连接本机 T3");
  }
  async function forkChat(ref, options, stillWanted) {
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, subscriptions.signal);
    if (!stillWanted()) return false;
    if (!link) throw new Error("请先连接此会话所在的 T3 环境");
    if (link.dispatch) await dispatchReliable(ref, "thread.fork", options);
    else await link.fork(buildCommand("thread.fork", ref.threadId, options));
    return true;
  }
  async function act(action, row, key = row?.dataset.threadItem) {
    if (!flags.actions || (action !== "branch" && (!row?.isConnected || row.closest("[inert]"))) ||
      (action === "archive" && !flags.rowArchive) || (action === "unread" && !flags.rowUnread)) return;
    const ref = splitKey(key), thread = threads.get(key);
    if (!ref || busy.has(key)) return;
    if (action === "export") { await exportThread(ref); return; }
    if (action === "up" || action === "down") {
      const index = groups.get(row)?.rows.indexOf(row);
      if (index !== undefined) await reorder(row, index + (action === "up" ? -1 : 1));
      return;
    }
    busy.add(key);
    render();
    try {
      if (action === "branch") {
        const revision = routeRevision, target = page.crypto.randomUUID();
        if (desktopWindow && !await waitConnection(ref.environmentId)) { notifyDesktopUnavailable(); return; }
        if (!await forkChat(ref, { targetThreadId: target }, () => flags.actions && !disposed)) return;
        clearNotice();
        if (!disposed && revision === routeRevision) {
          try { await navigateChecked(`${ref.environmentId}:${target}`, page, subscriptions.signal); }
          catch { if (!disposed) notify("聊天分支已创建，可从侧栏打开"); }
        }
        return;
      }
      if (action === "unread") {
        if (await waitConnection(ref.environmentId)) {
          const latest = threads.get(key) ?? thread;
          if (!canMarkUnread(latest, row.dataset.irisrailState)) return;
          if (sameRef(ref, current())) await depart(ref, latest?.projectId, frames.get(ref.environmentId), false);
          await dispatchReliable(ref, "thread.mark-unread");
          clearNotice();
          const completed = Date.parse(latest?.latestRunCompletedAt ?? "");
          const unreadAt = Number.isFinite(completed) ? new Date(completed - 1).toISOString() :
            typeof latest?.latestRunCompletedAt === "number" ? latest.latestRunCompletedAt - 1 : null;
          rowFeedback.delete(key);
          watches.get(ref.environmentId)?.tracker.patchThread?.(ref.threadId, { lastVisitedAt: unreadAt });
          if (latest?.latestRunCompletedAt != null && document.documentElement) {
            document.documentElement.dataset.irisrailMarkUnread = JSON.stringify({ key, completedAt: latest.latestRunCompletedAt });
            document.dispatchEvent(new page.Event("irisrail:mark-unread:v1"));
          }
        } else if (desktopWindow) notifyDesktopUnavailable();
        else await nativeAction(row, unreadLabel, "标为未读");
      }
      if (action === "archive") {
        if (desktopWindow && !(await waitConnection(ref.environmentId))) { notifyDesktopUnavailable(); return; }
        const latest = threads.get(key) ?? thread;
        if (!latest || isRunning(latest)) return;
        const frame = frames.get(ref.environmentId);
        if (!connection(ref.environmentId)) {
          if (!sameRef(ref, current())) { await nativeAction(row, archiveLabel, "归档会话"); return; }
          const revision = routeRevision, outcome = await archiveInPalette(page, frame?.config?.paletteBinding, () =>
            revision === routeRevision && sameRef(ref, current()) && !isRunning(threads.get(key)));
          if (outcome === "unavailable" && row.isConnected) await nativeAction(row, archiveLabel, "归档会话");
          else if (outcome === "menu") notify("请在 T3 命令面板中选择归档会话");
          else if (outcome === "chosen") clearNotice();
          return;
        }
        await archiveThread(ref, {
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive, routeRevision: () => routeRevision,
          confirm: title => page.confirm(t(document, `归档「${title}」？`)), href: () => page.location.href, current,
          dispatch: dispatchReliable, undo: undo => { clearNotice(); notify("已归档会话", undo); },
          draft: (target, projectId) => depart(target, projectId, frame), back: () => navigateThread(key, page)
        });
      }
    } catch (error) { notify(error.code === "fork_no_checkpoint" ? "此会话还没有可分支的检查点，请等一轮完成后再试" : error.message); }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function mount() { hud.mount(); center.mount(page); }
  function visibleFrame(ref) {
    const frame = ref && frames.get(ref.environmentId);
    return frame?.ref.threadId === ref?.threadId ? frame : frame && { ...frame, detail: null };
  }
  function selectedModel(ref, frame = visibleFrame(ref)) {
    return selection(composerRoute(page.location.href), frame?.detail, ref && threads.get(`${ref.environmentId}:${ref.threadId}`));
  }
  function refreshSelection() {
    const ref = current(), selected = selectedModel(ref), id = selected?.instanceId;
    if (!ref || disposed) return;
    const watch = watches.get(ref.environmentId);
    if (!watch) { refresh(true); return; }
    if (!id) return;
    if (watch.threadId === ref.threadId && watch.instanceId === id && watch.model === selected.model) return;
    const account = visibleFrame(ref)?.quotas?.[id];
    if (watch.pending || !account || ["idle", "unavailable", "unauthenticated", "interactionRequired"].includes(account.status) || account.stale) refresh(true);
  }
  const followup = shadowHost(document, "followup");
  const followupLabel = "在侧边聊天中提问";
  const followupButton = control(document, followupLabel, followupLabel, openFollowup);
  followupButton.prepend(icon(document, "chat"));
  followupButton.classList.add("ir-followup");
  followup.host.hidden = true;
  followup.shadow.append(followupButton); root.append(followup.host);
  let quote, quoteNative, followupBusy, requestedSide, quoteFrame = 0, selectingPointer = false, selectingWithShift = false;
  const quoteMutation = new page.MutationObserver(() => { if (quote) positionQuote(); });
  const quoteResize = new page.ResizeObserver(() => { if (quote) positionQuote(); });
  function mainTimelines() {
    return [...document.querySelectorAll(timelineSelector)].filter(node => !node.closest(excludedChat) && boxOf(node));
  }
  async function exportThread(ref) {
    if (!flags.exportMarkdown || !ref?.threadId || !ref.environmentId) return;
    const title = threads.get(ref.environmentId + ":" + ref.threadId)?.title;
    let history, unavailable;
    try {
      const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(15000)]);
      const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
      if (link?.history) history = historyMessages(await link.history(ref.threadId, signal), ref.threadId);
    } catch (error) { unavailable = error; }
    if (disposed) return;
    if (!history && sameRef(ref, current())) {
      const messages = visibleMessages(mainTimelines());
      if (messages.length) {
        history = { title, messages };
        notify("已导出当前可见消息");
      }
    }
    if (history) downloadMarkdown(page, history.title ?? title, history.messages);
    else notify(unavailable?.message ?? "无法读取此会话的消息");
  }
  function hideFollowup() {
    page.cancelAnimationFrame(quoteFrame); quoteFrame = 0;
    quote = null; quoteResize.disconnect(); quoteMutation.disconnect(); quoteNative = null;
    if (!followup.host.hidden) {
      followup.host.hidden = true;
      followupButton.removeAttribute("style");
    }
  }
  function positionQuote() {
    if (!quote) return;
    const rect = quote.range.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= page.innerHeight) { hideFollowup(); return; }
    const native = [...document.querySelectorAll('button.fixed:has(svg.lucide-quote), button[aria-label*="Cite" i], button[aria-label*="引用"]')]
      .find(node => !node.closest(excludedChat) && boxOf(node) && node.checkVisibility({ checkOpacity: true, visibilityProperty: true }));
    if (native !== quoteNative) {
      quoteResize.disconnect(); quoteMutation.disconnect();
      if (native) {
        quoteResize.observe(native);
        quoteMutation.observe(native, { attributes: true, attributeFilter: ["style"] });
      } else followupButton.removeAttribute("style");
      quoteNative = native;
    }
    if (!native && quote.waitForCite) {
      if (!followup.host.hidden) followup.host.hidden = true;
      return;
    }
    if (followup.host.hidden) followup.host.hidden = false;
    const style = followupButton.style;
    if (native) {
      const box = native.getBoundingClientRect(), css = page.getComputedStyle(native);
      Object.assign(style, { height: box.height + "px", borderRadius: css.borderRadius, zIndex: css.zIndex,
        backdropFilter: css.backdropFilter, background: css.backgroundColor, borderColor: css.borderColor, color: css.color });
      const width = followupButton.offsetWidth;
      style.left = Math.max(4, box.right + width + 8 <= page.innerWidth ? box.right + 4 : box.left - width - 4) + "px";
      style.top = box.top + "px";
    } else {
      const { offsetHeight: height, offsetWidth: width } = followupButton;
      style.left = Math.max(6, Math.min(page.innerWidth - width - 6, (rect.left + rect.right - width) / 2)) + "px";
      style.top = (rect.top >= height + 12 ? rect.top - height - 6 : Math.min(page.innerHeight - height - 6, rect.bottom + 6)) + "px";
    }
  }
  function quoteAllowed(ref) {
    const key = ref?.threadId && ref.environmentId + ":" + ref.threadId, thread = threads.get(key);
    return flags.subagents && thread && !childKeys.has(key) &&
      !["subagent", "side_chat", "workflow_step"].includes(thread.relationshipToParent) && (!!connection(ref.environmentId) || sameOrigin.verified(ref.environmentId));
  }
  function updateFollowup() {
    const ref = current(), selected = page.getSelection();
    if (document.hidden || !quoteAllowed(ref) || !selected?.rangeCount || selected.isCollapsed) { hideFollowup(); return; }
    const range = selected.getRangeAt(0);
    const nodeOf = node => node.nodeType === 1 ? node : node.parentElement;
    const start = nodeOf(range.startContainer), end = nodeOf(range.endContainer);
    const timeline = start?.closest(timelineSelector), thread = threads.get(ref.environmentId + ":" + ref.threadId);
    const hasConversation = thread.latestRunId || thread.latestRunStartedAt || thread.latestUserAuthoredMessageAt ||
      timeline?.querySelector("[data-message-id]");
    if (!hasConversation || !timeline || !timeline.contains(end) || start.closest(excludedChat) || end?.closest(excludedChat) ||
        [...timeline.querySelectorAll(excludedChat)].some(node => range.intersectsNode(node)) || !boxOf(timeline)) { hideFollowup(); return; }
    const text = selected.toString().trim(), length = [...text].length;
    if (length < 2 || length > 1600) { hideFollowup(); return; }
    const box = range.getBoundingClientRect();
    if (!box.width || !box.height || box.bottom <= 0 || box.top >= page.innerHeight) { hideFollowup(); return; }
    const citeSource = start.closest("[data-assistant-citation-source]");
    quote = { text, ref, range: range.cloneRange(), waitForCite: !!citeSource?.contains(end) };
    positionQuote();
  }
  function scheduleFollowup() {
    if (selectingPointer || selectingWithShift || quoteFrame) return;
    quoteFrame = page.requestAnimationFrame(() => { quoteFrame = 0; updateFollowup(); });
  }
  function cancelSelection() {
    selectingPointer = selectingWithShift = false;
    hideFollowup();
  }
  function sidePane(target) {
    return [...document.querySelectorAll("[data-side-chat-pane]")].find(node =>
      node.dataset.sideChatPane === target && !node.closest("[inert]") && boxOf(node));
  }
  async function fillFollowup(ref, target, text) {
    const deadline = Date.now() + 2500;
    while (!disposed && flags.subagents && Date.now() <= deadline && sameRef(ref, current())) {
      const pane = sidePane(target);
      const composer = pane?.querySelector(`[data-workspace-area="composer"], ${slots.composer}`) ?? pane;
      const input = [...(composer?.querySelectorAll('textarea, [contenteditable="true"]') ?? [])].find(node =>
        boxOf(node) && !node.closest("[inert]") && !node.disabled && !node.readOnly);
      if (input) {
        const textarea = input.tagName === "TEXTAREA";
        const existing = (textarea ? input.value : input.textContent).replaceAll("\u200b", "");
        const separator = existing.trim() || input.querySelector('[contenteditable="false"],img')
          ? existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n" : "";
        input.focus();
        const content = text.split(/\r?\n/).map(line => "> " + line).join("\n") + "\n\n";
        if (textarea) {
          const next = existing + separator + content;
          Object.getOwnPropertyDescriptor(page.HTMLTextAreaElement.prototype, "value").set.call(input, next);
          input.setSelectionRange(next.length, next.length);
          input.dispatchEvent(new page.InputEvent("input", { bubbles: true, inputType: "insertText", data: content }));
        } else {
          page.getSelection().selectAllChildren(input);
          page.getSelection().collapseToEnd();
          if (!document.execCommand("insertText", false, separator + content)) notify("无法将引用填入侧栏输入框");
        }
        return;
      }
      await new Promise(resolve => page.setTimeout(resolve, 50));
    }
    if (!disposed && flags.subagents && sameRef(ref, current())) notify("无法将引用填入侧栏输入框");
  }
  async function openFollowup() {
    if (followupBusy || !quote || !sameRef(quote.ref, current()) || !quoteAllowed(quote.ref)) return;
    const { ref, text } = quote;
    hideFollowup();
    page.getSelection().removeAllRanges();
    followupBusy = true;
    try {
      const children = subagents.get(ref.environmentId + ":" + ref.threadId);
      const existing = children?.find(child => child.thread.relationshipToParent === "side_chat" && sidePane(child.thread.id));
      const resumed = existing?.thread.id ?? (requestedSide && sameRef(requestedSide.ref, ref) &&
        sidePane(requestedSide.target) ? requestedSide.target : undefined);
      if (resumed) { await fillFollowup(ref, resumed, text); return; }
      const target = page.crypto.randomUUID();
      const options = { sideChat: true, targetThreadId: target,
        title: [...text.replace(/\s+/gu, " ")].slice(0, 28).join("") };
      if (!await forkChat(ref, options, () => !disposed && flags.subagents && sameRef(ref, current()))) return;
      clearNotice(); refresh(true);
      if (sameRef(ref, current()) && flags.subagents) {
        requestedSide = { ref, target };
        right.open(ref.environmentId, ref.threadId, target, false);
        await fillFollowup(ref, target, text);
      }
    } catch (error) { notify(error.message); }
    finally { followupBusy = false; }
  }
  const childQueue = [];
  let childInFlight = 0;
  function pumpChildren() {
    while (childInFlight < 4 && childQueue.length) {
      const { childKey, entry, ref, threadId, generation } = childQueue.shift();
      if (disposed || childDetails.get(childKey) !== entry || !hud.isOpen() || !sameRef(current(), ref) ||
          connectionGeneration(ref.environmentId) !== generation) {
        if (childDetails.get(childKey) === entry) childDetails.delete(childKey);
        continue;
      }
      childInFlight++;
      const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(10000)]);
      Promise.resolve(connection(ref.environmentId) ?? sameOrigin(ref.environmentId, signal)).then(link => {
        if (link?.environmentId === ref.environmentId) return readLiveDetail(link, { environmentId: ref.environmentId, threadId }, signal);
      }).then(detail => {
        if (detail) { entry.breakdown = detail.breakdown; entry.complete = true; }
        else entry.retryAt = Date.now() + 1500;
      }, () => { entry.retryAt = Date.now() + 1500; }).finally(() => {
        childInFlight--; entry.pending = false;
        pumpChildren();
        if (!disposed && childDetails.get(childKey) === entry && hud.isOpen() && sameRef(current(), ref)) render();
      });
    }
  }
  function syncChildDetails(ref) {
    const key = ref?.threadId && ref.environmentId + ":" + ref.threadId;
    if (!key || !hud.isOpen()) return null;
    const children = executionChildren.get(key);
    if (!children?.length) return null;
    const generation = connectionGeneration(ref.environmentId), now = Date.now();
    let input = 0, cached = 0, total = 0, reported = 0, knownTotal = false, syncing = false;
    for (const { key: childKey, thread } of children) {
      const running = isRunning(thread);
      const signature = JSON.stringify([generation, thread.latestRunId, thread.latestRunCompletedAt, thread.updatedAt]);
      let entry = childDetails.get(childKey);
      if (!entry?.pending && (entry?.signature !== signature || entry.retryAt <= now) &&
          !(entry?.complete && !running && !entry.running && entry.runId === thread.latestRunId &&
            entry.completedAt === thread.latestRunCompletedAt)) {
        entry = { signature, pending: true, running, runId: thread.latestRunId, completedAt: thread.latestRunCompletedAt,
          breakdown: entry?.breakdown };
        childDetails.set(childKey, entry);
        childQueue.push({ childKey, entry, ref, threadId: thread.id, generation });
      }
      syncing ||= entry.pending;
      const usage = entry.breakdown;
      if (!usage) continue;
      reported++; input += usage.input; cached += usage.cached;
      if (usage.total != null) { total += usage.total; knownTotal = true; }
    }
    pumpChildren();
    return { count: children.length, reported, syncing, total: knownTotal ? total : null, cacheRate: input ? 100 * cached / input : null };
  }
  function isCurrentTurn(thread) {
    if (!officialTurn || !thread || !isRunning(thread)) return true;
    const runId = thread.activeRunId ?? thread.latestRunId;
    if (runId && officialTurn.runId) return runId === officialTurn.runId;
    const newer = timeMs(thread.activityRunStartedAt ?? thread.latestRunStartedAt) > timeMs(officialTurn.completedAt);
    return !newer;
  }
  function measureText(ref, key, thread, now) {
    const liveTurn = isCurrentTurn(thread);
    if (!flags.hud || !flags.tps || flags.powerSave || document.hidden || !ref?.threadId || childKeys.has(key) ||
        !isRunning(thread) || (liveTurn && officialTurn?.status && officialTurn.status !== "running")) {
      textMeter.reset(); textTps = null; sampledAt = -Infinity;
      return;
    }
    if (now - sampledAt < 300) return;
    sampledAt = now;
    const timeline = mainTimelines()[0];
    if (!timeline) { textMeter.reset(); textTps = null; return; }
    const walker = document.createTreeWalker(timeline, page.NodeFilter.SHOW_ELEMENT | page.NodeFilter.SHOW_TEXT, node => {
      if (node.nodeType === 3) return page.NodeFilter.FILTER_ACCEPT;
      return node.matches(excludedChat + ", [hidden], [aria-hidden=true], style, script") ?
        page.NodeFilter.FILTER_REJECT : page.NodeFilter.FILTER_SKIP;
    });
    let tokens = 0, node;
    while ((node = walker.nextNode())) tokens += textTokenEstimate(node.data);
    textTps = textMeter.sample(tokens, now, (liveTurn && now - officialAt < 2000) || now - wheelAt < 400);
  }
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    const thread = threads.get(key);
    if (key !== previousKey) {
      hideFollowup();
      previousKey = key; meter.reset(); textMeter.reset();
      tps = textTps = officialTurn = null;
      sampledAt = detailRefreshAt = officialAt = -Infinity;
    }
    if (quote && (!sameRef(quote.ref, ref) || !quoteAllowed(ref))) hideFollowup();
    const visible = visibleFrame(ref), selected = selectedModel(ref, visible);
    const now = Date.now(), side = sidebar();
    measureText(ref, key, thread, now);
    const local = localEnvironment(), waiting = attentionRows(threads, now);
    decorateRows(side, threads, flags, promptDurations, local, !!connection(local), rowFeedback, (key, thread, entry) => {
      const frame = frames.get(splitKey(key)?.environmentId);
      return frame?.shellSource === "live" ? JSON.stringify([frame.connectionGeneration, rowStatus(thread), thread?.status,
        thread?.activeRunId, thread?.latestRunCompletedAt, thread?.lastVisitedAt, thread?.pendingRuntimeRequest,
        entry?.status, entry?.childKey, entry?.request]) : rowFeedback.get(key)?.authority;
    }, new Map(waiting.map(entry => [entry.key, entry])));
    groups = ordering.render(flags.actions && flags.order && composerRoute(page.location.href) ? side : null, threads, layout(), folderOrders,
      (list, name) => optimistic.get(name)?.list === list ? optimistic.get(name) : null);
    drag.validate();
    const env = ref?.environmentId ?? accountEnvironment(), sameConnection = visible?.connectionGeneration === connectionGeneration(env);
    const quotas = sameConnection ? visible?.quotas : staleQuotas(visible?.quotas, !connectionGeneration(env));
    const refreshKey = JSON.stringify([env, selected?.instanceId]), account = quotas?.[selected?.instanceId];
    const hudFrame = desktop ? { ...visible, quotas: account && refreshFailures.has(refreshKey) ?
      { ...quotas, [selected.instanceId]: { ...account, refreshFailed: true, stale: true } } : quotas,
      quotaState: quotaState(env, selected), canRefreshQuota: !!connection(env), canRetryQuota: !!desktop } : visible;
    hud.render(hudFrame,
      selected, isCurrentTurn(thread) && tps && (!tps.estimated || now - officialAt < 2000) ? tps : textTps, flags, !!desktop,
      refreshing.has(JSON.stringify([ref?.environmentId, selected?.instanceId])), thread, syncChildDetails(ref));
    center.sync();
    syncMenu();
    const rows = realRows(side), activeChild = childKeys.has(key) ? key : right.active(ref);
    const childRunning = drawers.render(rows, flags.subagents ? subagents : new Map(), activeChild,
      id => frames.get(id)?.config?.providers, now, flags.subagentExpand);
    tools.render(rows, threads, flags, row => {
      const id = row.dataset.threadItem, paired = connection(splitKey(id)?.environmentId);
      const group = groups.get(row), sortable = sortableGroup(row), index = group?.rows.indexOf(row);
      return { busy: busy.has(id), paired: !!paired, connectFirst: desktopWindow && !paired,
        order: group?.rows.length > 1 && (group.name.startsWith("folder:") ||
          group.rows.every(item => connection(splitKey(item.dataset.threadItem)?.environmentId))),
        canMove: direction => !!sortable && !busy.has(id) && (direction === "up" ? index > 0 : index < group.rows.length - 1) };
    }, drawers.pill);
    clock(!flags.powerSave && !document.hidden && (childRunning ||
      (flags.hud && [...threads.values()].some(isRunning))));
  }
  function collectThreads() {
    const complete = new Map();
    threads = new Map();
    for (const item of frames.values()) {
      for (const thread of item.shell?.threads ?? []) {
        const key = `${item.ref.environmentId}:${thread.id}`;
        threads.set(key, thread);
        if (!item.shellOmitsIdleSubagents) complete.set(key, thread);
      }
    }
    subagents = groupSubagents(complete);
    childKeys = new Set([...subagents.values()].flatMap(children => children.map(child => child.key)));
    executionChildren = groupExecutionChildren(complete);
    for (const child of childDetails.keys()) if (!threads.has(child)) childDetails.delete(child);
    promptDurations = new Map();
    for (const [key, thread] of complete) {
      const span = promptDuration(thread, executionChildren.get(key));
      if (span) promptDurations.set(key, span);
    }
  }
  function accept(frame) {
    const environmentId = frame.ref.environmentId;
    if (disposed || frame.connectionGeneration !== connectionGeneration(environmentId)) return;
    const previous = frames.get(environmentId);
    if (frame.connectionGeneration === previous?.connectionGeneration && !Object.hasOwn(frame, "quotas") &&
        Object.hasOwn(previous, "quotas")) frame = { ...frame, quotas: previous.quotas };
    frames.set(environmentId, frame);
    if (frame.connectionGeneration && frame.viewStatus === "ready" && Object.hasOwn(frame, "quotas")) {
      recentQuotas.save(environmentId, frame.quotas);
    }
    collectThreads();
    notifications.accept(frame, { enabled: flags.notify, background: document.hidden || !document.hasFocus(), nativeMode: preferences().notificationMode });
    reconcileOrder(frame);
    const ref = current();
    if (ref && ref.environmentId === frame.ref.environmentId && ref.threadId === frame.ref.threadId) {
      const key = `${ref.environmentId}:${ref.threadId}`;
      const turn = frame.detail?.turn;
      if (turn?.id !== officialTurn?.id || key !== previousKey) {
        textMeter.reset(); textTps = null; sampledAt = officialAt = -Infinity;
      }
      if (turn?.streamTokens > (officialTurn?.streamTokens ?? 0) && turn.id === officialTurn?.id) officialAt = Date.now();
      officialTurn = turn;
      tps = meter.sample(key, turn);
      if (key !== previousKey) { previousKey = key; detailRefreshAt = -Infinity; }
    }
    render();
    refreshSelection();
  }
  function refresh(force = false) {
    if (disposed || (!force && document.hidden && (!flags.notify || desktop))) return;
    const changed = page.location.href !== lastHref;
    if (changed) {
      routeRevision++; lastHref = page.location.href; drag.cancel();
      document.dispatchEvent(new page.Event("irisrail:read-selection:v1")); render();
    }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), selected = selectedModel(ref), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    if (desktop?.status().environmentId) environments.add(desktop.status().environmentId);
    for (const row of realRows(sidebar())) {
      const id = splitKey(row.dataset.threadItem)?.environmentId;
      if (id) environments.add(id);
    }
    let removed = false;
    for (const [id, watch] of watches) {
      if (!environments.has(id)) {
        watch.tracker.stop(); watches.delete(id); notifications.forget(id);
        removed = frames.delete(id) || removed;
      }
    }
    if (removed) { collectThreads(); render(); }
    for (const id of environments) {
      if (!watches.has(id)) watches.set(id, {
        tracker: createSnapshotTracker({ cachedQuotas: desktop && recentQuotas.read, connectionFor: (env, signal) => connection(env) ?? sameOrigin(env, signal), publish: accept })
      });
      const watch = watches.get(id);
      const threadId = ref?.environmentId === id ? ref.threadId : null;
      const active = ref?.environmentId === id ? selected : null;
      const instanceId = active?.instanceId, model = active?.model, generation = connectionGeneration(id);
      const same = threadId === watch.threadId && instanceId === watch.instanceId && model === watch.model && generation === watch.generation;
      const shellRevision = desktop?.status().environmentId === id ? desktop.status().shellRevision : null;
      const readShell = generation && shellRevision && (generation !== watch.generation || shellRevision !== watch.shellRevision);
      watch.shellRevision = shellRevision;
      if (watch.pending && same) {
        watch.dirty ||= force;
        if (generation && (force || readShell)) void watch.tracker.refreshShell(id, generation);
      } else {
        Object.assign(watch, { threadId, instanceId, model, generation });
        readWatch(watch, { environmentId: id, threadId, instanceId, model }, generation);
      }
    }
  }
  function readWatch(watch, ref, generation) {
    watch.dirty = false;
    const pending = watch.tracker.select(ref, generation);
    watch.pending = pending;
    pending.finally(() => {
      if (disposed || watches.get(ref.environmentId) !== watch || watch.pending !== pending) return;
      watch.pending = null;
      if (watch.dirty) readWatch(watch, ref, generation);
    });
  }
  function hostChanged(mutations) {
    if (pendingFrame || mutations?.every(record => root.contains(record.target) || record.target.closest?.("[data-irisrail-host], [data-irisrail-menu]") || (record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.dataset?.irisrailHost)))) return;
    pendingFrame = page.requestAnimationFrame(() => {
      pendingFrame = 0;
      if (disposed) return;
      visibleSettings(document, observedPreferences); mount(); render(); if (quote) positionQuote();
      if (page.location.href !== lastHref) refresh(true);
      else if (!desktop && !flags.powerSave && lastRefresh + 15000 <= Date.now()) refresh(false);
    });
  }
  const observer = new page.MutationObserver(hostChanged);
  const localeObserver = new page.MutationObserver(() => {
    localizeShadow(document, flags.lang);
    if (quote) page.queueMicrotask(positionQuote);
  });
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["data-state", "class", "inert", "data-thread-item", "data-sidebar-row", "data-sidebar-parent", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  const alt = event => setAlt(event.altKey);
  function setAlt(active) { document.documentElement.toggleAttribute("data-irisrail-alt", active); }
  on(page, "keydown", alt, true); on(page, "keyup", alt, true); on(page, "blur", () => setAlt(false));
  on(document, "scroll", hud.layout, true);
  on(document, "wheel", () => { wheelAt = Date.now(); }, true);
  on(page, "pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    if (event.composedPath().includes(followup.host)) {
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (quoteNative?.contains(event.target)) return;
    selectingPointer = true;
    hideFollowup();
  }, true);
  on(page, "pointerup", event => {
    if (!event.isPrimary || event.button !== 0 || !selectingPointer) return;
    selectingPointer = false; scheduleFollowup();
  }, true);
  on(page, "pointercancel", cancelSelection, true);
  on(page, "blur", cancelSelection);
  on(page, "keydown", event => {
    if (event.key === "Escape") cancelSelection();
    else if (event.shiftKey && /^(Arrow(Left|Right|Up|Down)|Home|End|Page(Up|Down))$/.test(event.key)) {
      selectingWithShift = true; hideFollowup();
    }
  }, true);
  on(page, "keyup", event => {
    if (selectingWithShift && (event.key === "Shift" || !event.shiftKey)) {
      selectingWithShift = false; scheduleFollowup();
    } else if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey)) {
      scheduleFollowup();
    }
  }, true);
  on(document, "selectionchange", () => {
    if (!quote) return;
    const selection = page.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
    if (!range || range.startContainer !== quote.range.startContainer || range.startOffset !== quote.range.startOffset ||
        range.endContainer !== quote.range.endContainer || range.endOffset !== quote.range.endOffset) hideFollowup();
  });
  on(document, "scroll", positionQuote, true);
  on(page, "resize", positionQuote);
  on(page, "resize", () => { mount(); render(); });
  settings.listen(next => {
    flags = next;
    localizeShadow(document, flags.lang);
    if (quote) page.queueMicrotask(positionQuote);
    right.enable(flags.subagents, render);
    center.sync();
    render();
    if (!flags.powerSave) refresh(false);
  });
  on(page, "storage", event => {
    if (event.key === "t3code:client-settings:v1" || event.key === null) {
      for (const field of Object.keys(observedPreferences)) delete observedPreferences[field];
      visibleSettings(document, observedPreferences);
    }
    if (event.key === folderOrderKey || event.key === null) folderOrders = loadValue(storage, folderOrderKey, {});
    settings.reload(); if (event.key === composerKey) { render(); refreshSelection(); }
  });
  on(document, "irisrail:selection:v1", () => { render(); page.queueMicrotask(refreshSelection); });
  on(document, "irisrail:host-environment:v1", () => { render(); refreshSelection(); });
  on(document, "irisrail:notification-error:v1", () => notify("系统提醒暂时无法投递或打开会话"));
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { mount(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => { mount(); refresh(true); });
  on(document, "visibilitychange", () => { if (document.hidden) clock(false); else refresh(true); });
  function dispose() {
    if (activeRoot === root) activeRoot = null;
    disposed = true; clock(false); hideNotice(); observer.disconnect(); localeObserver.disconnect(); stopTranslations(document); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame);
    for (const watch of watches.values()) watch.tracker.stop();
    desktop?.close(); sameOrigin.close?.();
    decorateRows(sidebar(), new Map(), {});
    right.enable(false);
    hideFollowup(); setAlt(false); drag.cancel(); ordering.dispose(); tools.dispose(); drawers.dispose(); hud.dispose(); center.dispose(); root.remove();
  }
  on(root, "irisrail:dispose", dispose);
  on(root, "irisrail:state", () => { render(); refresh(true); });
  on(page, "pagehide", event => { if (event.persisted) clock(false); else dispose(); });
  on(page, "pageshow", () => refresh(true));
  visibleSettings(document, observedPreferences);
  right.enable(flags.subagents, render);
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
