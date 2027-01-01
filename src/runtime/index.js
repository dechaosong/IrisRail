import { slots, realRows, splitKey, nativeSettings, visibleSettings } from "../adapters/selectors.js";
import { sameRef, navigateChecked, navigateThread, openHostAccess, openProjectDraft, resolveUnpinFolder, subagentNavigation } from "../adapters/navigation.js";
import { forkLinked, linkedFamilies } from "../adapters/linked-threads.mjs";
import { rightThreadEvents } from "../adapters/right-panel.mjs";
import { composerKey, composerRoute, composerSelection, composerState, modelSlug, reasoningEffort } from "../adapters/selection.mjs";
import { groupExecutionChildren, groupRelations, groupUsageChildren, relationSource } from "../adapters/subagents.mjs";
import { createSnapshotTracker, readLiveDetail } from "../adapters/snapshots.mjs";
import { sameOriginConnection } from "../adapters/connections.mjs";
import { activeOrderKey, folderUnpinOrders, folderUnpinView, insertFolderThread, planPin, planReorder, reorderItems, saveFolderOrder } from "../adapters/order.mjs";
import { isRunning, actionClient, archiveThread } from "../adapters/native-actions.mjs";
import { forkCommand } from "../adapters/fork.mjs";
import { forkAttempts } from "./fork-attempts.js";
import { archiveInPalette, archiveLabel, extendRowMenus, nativeRowAction, nativeRowShortcut, unreadLabel } from "../adapters/native-menu.mjs";
import { bindLocalHtmlClient } from "../adapters/local-html-client.mjs";
import { bindAutoHistory, turnViewEvent } from "../adapters/turn-history.mjs";
import { bindHostRowMenu, confirmHostDialog, confirmRowUnpin, hostComposerStore, shortcutIds, showWrongFolderNotice } from "../adapters/host-menu.mjs";
import { deliverNotification, hostHandlesAlert, requestNotificationPermission } from "../adapters/notifications.mjs";
import { accountOverview, sessionOutput, timeMs } from "../adapters/metrics.mjs";
import { createTpsMeter, tpsHistoryMs, tpsWindowMs } from "../adapters/throughput.mjs";
import { replyUsage } from "../adapters/reply-usage.mjs";
import { replyFooters } from "./reply-usage.js";
import { paintSidebar } from "./sidebar-appearance.js";
import { createStreamTextSampler } from "./stream-text.js";
import { decorateRows, promptDuration, rowDrag, rowTools, sharedClock, sidebarOrdering } from "./rows.js";
import { commandNames, extensionChoices } from "./row-commands.js";
import { createRelations, selectedRelationHistory } from "./relations.js";
import { element, control, loadValue, shadowHost, boxOf } from "./controls.js";
import { attentionRows, canMarkUnread, rowStatus } from "./attention.js";
import { notificationTracker } from "./notifications.js";
import { usageInspector } from "./usage-analysis.js";
import { usageIndex } from "./usage-index.js";
import { collaborationPicker } from "./collaboration.js";
import { collaborationInbox, collaborationRecord } from "../adapters/collaboration-history.mjs";
import { collaborationProgress } from "./collaboration-progress.js";
import { menuBarPublisher, upgradeMenuSources } from "./menu-bar.js";
import { createComposer } from "./composer.js";
import { createSettings, settingsStore } from "./settings.js";
import { locale, localizeShadow, stopTranslations, t } from "./i18n.js";
import { desktopClient } from "./desktop-client.js";
import { activationAppearance, changeActivation, mountPausedSettings } from "./activation.js";

import { pluginUpdateClient, updateOffer } from "./update-client.js";
import { version } from "../version.mjs";

import { isAntigravity, quotaCache, quotaFreshUntil, staleQuotas } from "../adapters/quota-cache.mjs";
import { historyMessages, visibleMessages } from "../adapters/markdown.mjs";
import { markdownExport } from "./export.js";
import { createRecovery } from "./recovery.js";

const rowCss = "__IRISRAIL_ROWS_CSS__";
const excludedChat = '[data-slot="sidebar-inner"], [data-slot="composer-host"], [data-side-chat-pane], [data-settings-page-scroll], [data-irisrail-host], [inert], input, textarea, [contenteditable]';
const timelineSelector = "[data-timeline-root], [data-chat-message-timeline]";
const folderOrderKey = "irisrail.folderOrder.v1";
const addToChatLabels = new Set(["Add to chat", "添加到对话", "Zum Chat hinzufügen", "Añadir al chat", "Ajouter à la discussion",
  "チャットに追加", "채팅에 추가", "Adicionar ao chat", "Добавить в чат", "Lägg till i chatten"]);

let activeRoot = null;

export function install(page = window, desktop) {
  const document = page.document;
  if (page.top !== page || page.opener || !document.body) return false;
  const existing = document.getElementById("irisrail-root");
  const paused = desktop?.status().enabled === false;
  if (existing && existing === activeRoot && existing.dataset.version === version && (!desktop || existing.dataset.channel === "daemon") &&
      paused === existing.hasAttribute("data-paused")) return true;
  if (!document.querySelector("#root") || !document.querySelector(`${slots.sidebar},${slots.composer},${slots.header},[data-settings-page-scroll]`)) return false;
  const oldUpdate = existing && ["modal", "settings"].map(surface => {
    const shadow = document.querySelector(`[data-irisrail-host="${surface}"]`)?.shadowRoot;
    return shadow?.querySelector(`${surface === "modal" ? "dialog[open] " : ""}[role=tabpanel]:not([hidden]) .ir-updates[data-applying]`);
  }).find(Boolean);
  const resumeUpdates = oldUpdate && { surface: oldUpdate.getRootNode().host.dataset.irisrailHost, target: oldUpdate.dataset.applying };
  const changingMode = existing && existing === activeRoot && paused !== existing.hasAttribute("data-paused");
  const wasModal = changingMode && !!document.querySelector('[data-irisrail-host="modal"]')?.shadowRoot?.querySelector("dialog[open]");
  if (existing) { existing.dispatchEvent(new page.Event(changingMode ? "irisrail:mode-change" : "irisrail:dispose")); existing.remove(); }
  const storage = page.localStorage;
  const root = element(document, "div");
  activeRoot = root;
  root.id = "irisrail-root";
  root.dataset.channel = desktop ? "daemon" : "web";
  root.toggleAttribute("data-paused", paused);
  document.body.append(root);
  if (desktop) document.dispatchEvent(new page.Event("irisrail:activation:v1"));
  const settings = settingsStore(storage);
  if (paused) {
    mountPausedSettings(page, root, desktop, settings.get().lang, wasModal);
    root.dataset.version = version;
    return true;
  }
  root.append(element(document, "style", "", rowCss));
  const frames = new Map(), watches = new Map(), rowFeedback = new Map();
  const connection = id => desktop?.connection(id);
  const connectionGeneration = id => { const link = connection(id); return link ? link.generation ?? true : null; };
  const desktopWindow = !!desktop || page.location.protocol === "t3code:";
  const sameOrigin = sameOriginConnection(page, page.fetch.bind(page), () => { if (!flags.powerSave) refresh(true); });
  const busy = new Set(), childDetails = new Map();
  const meters = new Map(), stream = createStreamTextSampler(document, timelineSelector, excludedChat);
  const zeroMeter = createTpsMeter();
  const idleRate = { value: 0, estimated: false };
  const recentQuotas = quotaCache(storage);
  let flags = settings.get();
  const appearanceStyle = element(document, "style");
  root.append(appearanceStyle);
  function syncRootSettings() {
    localizeShadow(document, flags.lang);
    paintSidebar(appearanceStyle, flags);
    root.toggleAttribute("data-project-header-highlight", flags.projectHeaderHighlight === true);
    root.dataset.externalBrowserLabel = flags.externalBrowser ? t(document, "在系统浏览器中打开") : "";
    const value = flags.autoHistory === true ? "h" : "";
    const language = locale(document, flags.lang);
    if (root.dataset.turnView !== value || root.dataset.turnLanguage !== language) {
      root.dataset.turnView = value; root.dataset.turnLanguage = language;
      document.dispatchEvent(new page.Event(turnViewEvent));
    }
  }
  syncRootSettings();
  let threads = new Map(), related = new Map(), usageChildren = new Map(), promptDurations = new Map();
  const createBranch = forkAttempts(page, key => threads.get(key));
  let lastHref, previousRoute, lastRefresh = -Infinity, detailRefreshAt = -Infinity;
  let meter, sampledSecond, measuredDetail, textTurn, textStart, firstTurnSince, tps, chart;
  let pendingFrame = 0, disposed = false, routeRevision = 0;
  const observedPreferences = {};
  const preferences = () => nativeSettings(storage, observedPreferences);
  const subscriptions = new AbortController();
  bindLocalHtmlClient(page, desktop, () => flags.externalBrowser, subscriptions.signal);
  if (!desktopWindow && !globalThis.chrome?.runtime?.id && !page[Symbol.for("irisrail.navigation.dispose")]) {
    bindHostRowMenu(page, subscriptions.signal);
    bindAutoHistory(page, subscriptions.signal);
  }
  const clock = sharedClock(() => {
    render();
    const ref = current(), key = previousRoute?.key, now = Date.now();
    if ((flags.hud || relations.wantsReply(key) || flags.collaboration) && ref?.threadId && isRunning(threads.get(key)) && now - detailRefreshAt >= 1500) {
      detailRefreshAt = now;
      void watches.get(ref.environmentId)?.tracker.refreshDetail(ref, connectionGeneration(ref.environmentId));
    }
    if (flags.hud && hasRunningThread()) refresh(false);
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
  function notify(message, undo, dialog, duration = undo ? 8000 : 4000) {
    if (disposed) return;
    page.clearTimeout(noticeTimer); noticeTimer = undefined;
    undoAction = undo ?? null;
    noticeRemaining = duration;
    notice.replaceChildren(message);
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
  let draftStore;
  function selection(route, detail, thread, side = false) {
    const data = document.documentElement.dataset[side ? "irisrailSideSelection" : "irisrailSelection"];
    if (data !== undefined) {
      try {
        const selected = JSON.parse(data), resolved = composerSelection(route, null, detail, thread);
        const matches = route && (route.draftId ? route.draftId === selected?.draftId && !selected?.threadId :
          sameRef(route, selected) && !selected?.draftId);
        if (resolved && matches && typeof selected.environmentId === "string") {
          resolved.environmentId = selected.environmentId;
          if (resolved.isDraft && typeof selected.projectId === "string") resolved.projectId = selected.projectId;
          if (resolved.isDraft && typeof selected.draftThreadKey === "string") resolved.draftThreadKey = selected.draftThreadKey;
          if (typeof selected.instanceId === "string") {
            resolved.instanceId = selected.instanceId; resolved.model = modelSlug(selected.model);
            resolved.effort = reasoningEffort({ effort: selected.effort });
          }
          return resolved;
        }
      } catch {}
    }
    const state = route?.draftId && draftStore ? draftStore.getState() : composerState(storage);
    return composerSelection(route, state, detail, thread);
  }
  const localEnvironment = () => document.documentElement.dataset.irisrailHostEnv || desktop?.status().environmentId || sameOrigin.localEnvironment();
  const linked = id => {
    const host = desktopWindow && localEnvironment();
    return !!host && host !== id && !connection(id);
  };
  let supplemental = [];
  const syncFamilies = desktop ? linkedFamilies(page, root, subscriptions.signal, families => {
    supplemental = families;
    collectThreads();
    render();
  }) : null;
  const needsFamily = id => frames.get(id)?.shellOmitsIdleSubagents && linked(id);
  const isLocalQuotaEnv = env => {
    if (!desktop) return false;
    if (!flags.multiEnvSupport || !env) return true;
    const hostEnv = desktop.status().environmentId || localEnvironment();
    return !hostEnv || env === hostEnv;
  };
  const environmentLabel = (key, parentKey) => {
    const childEnv = splitKey(key)?.environmentId, parentEnv = splitKey(parentKey)?.environmentId;
    if (!childEnv) return null;
    const hostEnv = localEnvironment();
    if (childEnv === parentEnv && (!hostEnv || childEnv === hostEnv)) return null;
    const name = frames.get(childEnv)?.config?.environmentName;
    if (name) return name;
    if (hostEnv && childEnv === hostEnv) return "本机";
    return childEnv.length > 14 ? childEnv.slice(0, 12) + "…" : childEnv;
  };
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
  const refreshing = new Set(), refreshFailures = new Map();
  function appLocation() {
    return page.location.hash.startsWith("#/") ? new URL(page.location.hash.slice(1), page.location.href) : page.location;
  }
  function accountEnvironment() {
    const route = appLocation();
    const machine = route.pathname.startsWith("/settings/") && new URLSearchParams(route.search).get("machine");
    return current()?.environmentId ?? (machine || (desktop ? localEnvironment() : sameOrigin.environmentId()));
  }
  function quotaState(id, selected = selectedModel(current())) {
    if (!desktop) return;
    const status = desktop.status(), frame = frames.get(id), generation = connectionGeneration(id);
    const provider = frame?.config?.providers?.find(item => item.instanceId === selected?.instanceId);
    if (provider?.proxy || provider?.driver === "magpie" || frame?.quotas?.[selected?.instanceId]?.status === "proxy") return "proxy";
    if (status.connection === "reconnect") return "reconnect";
    if (status.daemon === "offline" || (id && status.environmentId === id && ["connecting", "disconnected"].includes(status.connection))) return "reconnecting";
    if (status.daemon === "waiting") return "loading";
    if (status.daemon === "ready" && status.connection === "disconnected" && !status.environmentId) return "pairingRequired";
    if (generation) {
      if (frame?.connectionGeneration !== generation) return "loading";
      if (!Object.hasOwn(frame, "quotas")) return frame.viewStatus === "failed" ? "failed" : "loading";
    }
    return "noSource";
  }
  async function refreshQuota(instanceId, ifStale = false, environmentId = accountEnvironment()) {
    const key = JSON.stringify([environmentId, instanceId]);
    if (!instanceId || !desktop || refreshing.has(key)) return;
    const previous = frames.get(environmentId)?.quotas?.[instanceId];
    refreshing.add(key); refreshFailures.delete(key); render();
    try {
      if (!await waitConnection(environmentId)) return;
      await desktop.request("refresh-quota", { environmentId, instanceId, ...(ifStale && { ifStale: true }) });
      refresh(true);
    } catch { refreshFailures.set(key, { checkedAt: previous?.checkedAt, quotaScope: previous?.quotaScope }); }
    finally { refreshing.delete(key); render(); }
  }
  function currentSources(frame) {
    const source = desktop?.status().source;
    return source ? (frame?.custom ?? []).filter(item => source.state === "ready" && item.revision === source.revision) : frame?.custom;
  }
  const pluginUpdates = pluginUpdateClient(page, desktop, render);
  const usageLanguage = () => locale(document, flags.lang);
  async function readUsage(ref, lifetime, options = {}) {
    const usageOptions = { timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(!options.statistics && !options.outputFor && !options.toolItems && !options.compositionFor && { visuals:true }), ...options };
    const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(options.history || options.compositionFor ? 30000 : 12000)]);
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
    if (!ref.threadId || link?.environmentId !== ref.environmentId || (options.compositionFor && !link.view)) throw new Error("usage_unavailable");
    const result = link.view ? (await link.view({ ...ref, detailOnly:true, usageAnalysis:true, usageOptions }, signal)).usageAnalysis :
      await link.usage(ref, usageOptions, signal);
    signal.throwIfAborted();
    const usable = options.statistics ? Array.isArray(result?.buckets) : options.compositionFor ? result?.compositionFor === options.compositionFor :
      options.toolItems ? Array.isArray(result?.sizes) : options.outputFor ?
      result?.outputFor === options.outputFor && Array.isArray(result.evidence?.commands) : result?.scopeTotals;
    if (!sameRef(ref, result) || !usable) throw new Error("usage_unavailable");
    return result;
  }
  async function readArchived(environmentId, lifetime) {
    if (!environmentId) return null;
    const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(12000)].filter(Boolean));
    const link = connection(environmentId) ?? await sameOrigin(environmentId, signal);
    if (!link || link.environmentId !== environmentId) return null;
    const result = link.view ? (await link.view({ environmentId, archivedOnly: true }, signal))?.archivedShell :
      link.archivedShell ? await link.archivedShell(signal) : null;
    signal.throwIfAborted();
    return Array.isArray(result?.threads) ? result : null;
  }
  const inspector = usageInspector(document, { read:readUsage, lang:usageLanguage });
  function inspectComposer(ref, options, valid) {
    const generation = connectionGeneration(ref.environmentId);
    const thread = threads.get(`${ref.environmentId}:${ref.threadId}`);
    const project = frames.get(ref.environmentId)?.shell?.projects.find(p => p.id === thread?.projectId);
    inspector.open({ ...options, ref, locate:runId => {
      if (sameRef(current(), ref)) return checkpointNode(ref, runId);
      const pane = sidePane(ref.threadId);
      return pane?.querySelector(`[data-timeline-root] [data-run-id="${page.CSS.escape(runId)}"]`);
    }, title:thread?.title, project:project?.workspaceRoot?.split(/[\\/]/).filter(Boolean).at(-1),
      valid:() => valid() && connectionGeneration(ref.environmentId) === generation });
  }
  const usage = { read:readUsage, readArchived, inspect:inspector.open, lang:usageLanguage, index:usageIndex(page),
    reportCache:{ entries:new Map() },
    localRevision() {
      const environmentId = accountEnvironment(), status = desktop?.status();
      return status?.environmentId === environmentId && desktop?.connection(environmentId) ? status.localUsageRevision : null;
    },
    aliasRevision: () => desktop?.status().accountAliasRevision,
    usageOptions: () => desktop?.status().usageOptions,
    async configureUsage(feature, enabled, revision) {
      const result = await desktop.request("usage-options", { feature, enabled, revision, environmentId:accountEnvironment() }, subscriptions.signal);
      await desktop.wake();
      return result;
    },
    widgetRevision: () => desktop?.status().widgetRevision,
    widgetAction: (options,signal) => desktop.request("widget-sync", options,
      signal ? AbortSignal.any([signal,subscriptions.signal]) : subscriptions.signal),
    async saveAccountAlias(change) {
      if (!change.revision || change.revision !== usage.localRevision()) throw Error("usage_scope_changed");
      return desktop.request("account-alias", { ...change, environmentId:accountEnvironment() }, subscriptions.signal);
    },
    async readReport(kind, revision, usageOptions, lifetime) {
      const environmentId = accountEnvironment(), link = desktop?.connection(environmentId);
      if (!link || !revision || revision !== usage.localRevision()) throw Error("usage_scope_changed");
      const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(65000)]);
      const result = await link.view({ environmentId, detailOnly:true, [kind]:true, revision, usageOptions }, signal);
      if (revision !== usage.localRevision()) throw Error("usage_scope_changed");
      return result[kind];
    },
    scope() {
    const environmentId = accountEnvironment(), frame = frames.get(environmentId);
    const generation = connectionGeneration(environmentId);
    const shell = frame?.connectionGeneration === generation ? frame?.shell : null;
    const localRecovery = Boolean(desktop && connection(environmentId));
    return { generation, environmentId, localRecovery, sequence:shell?.sequence, partial:!shell || frame.shellSource !== "live" || frame.shellCropped || frame.shellOmitsIdleSubagents,
      threads:shell?.threads ?? [], projects:shell?.projects ?? [] };
  } };
  // Streaming text can trigger a render on every frame. Keep the verified
  // menu projection tied to the source frame and recheck its age once a second.
  const menuAccounts = new WeakMap();
  function accounts({ menu = false, pinned = false } = {}) {
    const id = accountEnvironment(), generation = connectionGeneration(id), candidate = frames.get(id);
    const supportedId = desktop ? desktop.status().environmentId || localEnvironment() : sameOrigin.environmentId();
    const differentEnvironment = !!(id && supportedId && id !== supportedId && !generation);
    const localManaged = isLocalQuotaEnv(id);
    const verified = localManaged ? generation && candidate?.connectionGeneration === generation && candidate.quotaConfirmed :
      (candidate?.config?.providers?.length ? true : sameOrigin.verified(id));
    // Only pinned display values can use the last local snapshot while reconnecting.
    // Keep the picker and probes on the confirmed frame.
    if (pinned && !verified && localManaged && id && !differentEnvironment) {
      const quotas = recentQuotas.read(id);
      const list = accountOverview({ quotas }, true)
        .filter(item => item.quotaScope && !candidate?.config?.providers?.some(p =>
          p.instanceId === item.instanceId && (p.enabled === false || p.proxy || p.needsUsageAccess || p.authStatus)));
      return { id, list };
    }
    const frame = verified ? candidate : null;
    const second = Math.floor(Date.now() / 1000);
    const cached = menu && frame && menuAccounts.get(frame);
    if (cached && cached.second === second && cached.localManaged === localManaged &&
        cached.config === frame.config && cached.quotas === frame.quotas && cached.data.generation === generation) return cached.data;
    const custom = menu ? [] : currentSources(frame) ?? [];
    const list = accountOverview(frame && { ...frame, custom }, localManaged).map(account => {
      const key = JSON.stringify([id, account.instanceId]), failure = refreshFailures.get(key);
      return { ...account, refreshing: account.refreshing || refreshing.has(key),
        refreshFailed: account.refreshFailed || !!(failure && failure.quotaScope === account.quotaScope && failure.checkedAt === account.checkedAt) };
    });
    if (menu) {
      const blocked = new Set(frame?.config?.providers?.filter(p => p.proxy || p.needsUsageAccess || p.authStatus).map(p => p.instanceId));
      const data = { id, generation, list: list.filter(item => !blocked.has(item.instanceId)) };
      if (frame) menuAccounts.set(frame, { second, localManaged, config: frame.config, quotas: frame.quotas, data });
      return data;
    }
    const state = desktop && generation && !verified ? candidate?.viewStatus === "failed" ? "failed" : "loading" : quotaState(id, null) ?? "noSource";
    return { id, generation, differentEnvironment, current: selectedModel(current())?.instanceId, state,
      list, sourceRead: custom.length > 0, matched: [...new Set(custom.flatMap(item => item.quotaAccounts.map(account => account.providerInstanceId)))] };
  }
  const menuBar = desktop ? menuBarPublisher(page, desktop, usage, () => {
    notify(t(document, "菜单栏更新失败，将在下次更新时重试。请检查本机服务和 Xcode 命令行工具。"));
  }, { accounts, refreshQuota }) : null;
  const center = createSettings(document, settings, {
    previewAppearance: patch => paintSidebar(appearanceStyle, { ...flags, ...patch }),
    usage,
    status: () => ({ desktopWindow, ...desktop?.status() }),
    accounts,
    async checkAccounts() {
      if (!desktop && !current()?.environmentId && !sameOrigin.environmentId()) {
        await sameOrigin.siteEnvironment(subscriptions.signal);
      }
      refresh(true);
      const watch = watches.get(accountEnvironment());
      // readWatch starts the queued refresh as soon as the in-flight read settles.
      if (watch?.dirty) await watch.pending;
      await watch?.pending;
    },
    refreshQuota, enableNotifications, notify,
    async configureWakeup(target) {
      if (!desktop || target.environmentId !== accountEnvironment() || target.generation !== connectionGeneration(target.environmentId)) {
        throw new Error("quota_scope_changed");
      }
      try { return await desktop.request("quota-wakeup", target); }
      finally {
        refresh(true);
        const watch = watches.get(target.environmentId);
        if (watch?.dirty) await watch.pending;
        await watch?.pending;
      }
    },
    pluginUpdates,
    setAutoActivate: autoActivate => desktop.request("activation", { autoActivate, ...activationAppearance(page, flags.lang) }),
    setActivation: enabled => changeActivation(page, desktop, enabled, flags.lang),
    hostConnected: () => desktop?.status().daemon === "ready",
    hostPrivacy: body => desktop.request("host-privacy", body),
    hostNetwork: () => desktop.request("host-privacy?scope=network"),
    openAccess: () => openHostAccess(page, localEnvironment()),
    pair: () => desktop.request("pair", { environmentId: current()?.environmentId }),
    async source(body) {
      try { return await desktop.request("source", body); }
      finally { await desktop.wake?.(); refresh(true); }
    }
  });
  const hud = createComposer(document, { refreshQuota, notify, lang:usageLanguage,
    inspect:(ref, options) => inspectComposer(ref, options, () => sameRef(current(), ref)), updateVersion: () => updateOffer(pluginUpdates.status()),
    onOpen() {
      render();
      const ref = current(), generation = connectionGeneration(ref?.environmentId);
      if (!flags.quota || !generation) return;
      const frame = frames.get(ref.environmentId);
      const account = frame?.quotas?.[selectedModel(ref, frame)?.instanceId];
      if (frame?.connectionGeneration === generation && account?.status === "ready" &&
          !account.refreshing && quotaFreshUntil(account) <= Date.now()) refresh(true);
    }, settings: (button, tab) => center.open(button, tab) });
  const ordering = sidebarOrdering(), optimistic = new Map();
  const fullSession = selectedRelationHistory((ref, signal) => readHistory(ref, signal, "throughput"), render);
  let groups = new Map(), folderOrders = loadValue(storage, folderOrderKey, {});
  function readFolderOrders() {
    folderOrders = loadValue(storage, folderOrderKey, {});
    return folderOrders;
  }
  const unpins = folderUnpinOrders(readFolderOrders, next => {
    storage.setItem(folderOrderKey, JSON.stringify(next));
    folderOrders = next;
  });
  const drag = rowDrag(page, sidebar, sortableGroup, reorder, { canPin, pinAt, unpinFolder, unpinAt, extendUnpinOrder,
    wrongFolder(row, folder) {
      const message = t(document, "文件夹不对，请拖回「{project}」。").replace("{project}", () => folder.label);
      if (!showWrongFolderNotice(page, row, message)) notify(message);
    }
  });
  const right = subagentNavigation(page, notify);
  let picker, progress;
  const rightEnabled = () => flags.subagents || flags.composerSubtasks || flags.sideUsage || flags.replyUsage;
  function closeCollaboration() {
    picker?.dispose(); progress?.dispose();
    picker = progress = null;
  }
  function syncCollaboration(data) {
    progress ??= collaborationProgress(page, { readHistory, openRun,
      rightOpen: (environmentId, parentId, threadId) => rightEnabled() ?
        right.open(environmentId, parentId, threadId, false) : openSource({ environmentId, threadId }) });
    picker ??= collaborationPicker(page, progress.openHistory);
    picker.sync(data);
    return progress.sync(data);
  }
  let pendingSideAction, replyView;
  const relations = createRelations(document, { rightOpen: right.open, sideChatAction, canAddSideChat, readHistory, readSideReply, openSource, openRun, generationFor: connectionGeneration,
    canLocateRun: (ref, runId) => !!checkpointNode(ref, runId), onRead: render });
  function hasRunningThread() {
    for (const [key, thread] of threads) {
      if (isRunning(thread) && (flags.hud || key === sideView?.key || relations.wantsReply(key) ||
          (flags.collaboration && key === previousRoute?.key))) return true;
    }
    return false;
  }
  function syncClock() {
    const tail = flags.tps && meter && Date.now() < meter.lastOutputAt + (hud.isOpen() ? tpsHistoryMs + tpsWindowMs : tpsWindowMs + 1000);
    clock(!disposed && !flags.powerSave && !document.hidden && ((flags.hud && tail) || hasRunningThread()));
  }
  const tools = rowTools(document, act, drag.start);
  const syncMenu = extendRowMenus(page, sidebar, (side, row) => realRows(side).includes(row), row => {
    if (!flags.extendMenu) return [];
    const model = rowModel(row);
    const ids = [...model.extras];
    if (model.allowUnread) ids.push("unread");
    return ids.map(id => [id, model.labels[id] ?? commandNames[id]]);
  }, act, value => t(document, value), subscriptions.signal);

  function allowNativeUnread(thread) {
    return thread?.latestRunQuiet !== true && thread?.needsUserAction !== true;
  }
  function rowModel(row) {
    const key = row.dataset.threadItem, ref = splitKey(key), thread = threads.get(key);
    const state = row.dataset.irisrailState, running = isRunning(thread) || state === "running" || state === "thread-wait";
    const paired = !!connection(ref?.environmentId);
    const stopped = thread?.status === "interrupted" || thread?.status === "cancelled";
    const unread = !running && !stopped && (paired ? canMarkUnread(thread, state) : allowNativeUnread(thread));
    const extras = ref ? ["branch"] : [], labels = {}, tips = {};
    const target = row.querySelector(slots.button);
    if (thread?.pinnedAt || (!thread && (target?.dataset.sidebarParent === "pinned" ||
        target?.querySelector("button .lucide-pin, button .lucide-pin-off")))) labels.pin = "取消置顶";
    if (thread?.settledAt) labels.settle = "取消会话收尾";
    if (timeMs(thread?.snoozedUntil) > Date.now()) labels.snooze = "唤醒会话";
    if (running) tips.unread = "会话运行中，完成后可标为未读";
    else if (!unread) tips.unread = state === "completed-unread" ? "当前已是未读状态" : "当前会话暂无可标未读的完成回合";
    const source = flags.subagents && relationSource(key, threads);
    if (flags.subagents) {
      const group = related.get(key);
      if (group?.jobs.length) extras.push("tasks");
      if (group?.chats.length) extras.push("chats");
      // T3 links back to the parent. Extend its menu only for a specific fork point.
      if (source?.runId) extras.push("origin");
    }
    if (flags.context && flags.hud && sameRef(ref, current()) && visibleFrame(ref)?.detail?.context) extras.push("context");
    extras.push("export");
    const busyRow = busy.has(key), canConnect = desktopWindow && !paired;
    const group = sortableGroup(row), index = group?.rows.indexOf(row);
    function applicable(id) {
      if (id === "origin") return !!source;
      if (extensionChoices.includes(id)) return extras.includes(id);
      if (id === "up") return !!group && index > 0;
      if (id === "down") return !!group && index < group.rows.length - 1;
      return true;
    }
    return { extras, labels, tips, applicable, allowUnread: paired && unread, shortcuts: flags.menuActions,
      draggable: !!group, sortable: !!group && group.rows.length > 1,
      disabled: { archive: busyRow || running || (!thread && !canConnect), unread: busyRow || !unread,
        branch: busyRow, pin: busyRow, rename: busyRow, export: busyRow } };
  }
  async function readHistory(ref, lifetime, summary) {
    const signal = AbortSignal.any([subscriptions.signal, lifetime, AbortSignal.timeout(15000)].filter(Boolean));
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
    if (!link?.history || link.environmentId !== ref.environmentId) throw new Error("无法读取此会话的消息");
    if (summary === "reply-usage" && link.replyUsage) {
      const result = await link.replyUsage(ref.threadId, signal);
      // Older daemons serve the original snapshot for an unrecognized summary.
      return Array.isArray(result) ? result : replyUsage(result, ref);
    }
    if (summary === "throughput" && link.sessionOutput) return link.sessionOutput(ref.threadId, signal);
    const snapshot = summary && link.summary ? await link.summary(ref, summary, signal) : await link.history(ref.threadId, signal);
    if (summary === "collaboration-inbox" || summary === "collaboration-record") {
      // Older desktop bridges return the T3 snapshot instead of a filtered summary.
      const project = summary === "collaboration-inbox" ? collaborationInbox : collaborationRecord;
      const result = snapshot?.projection ? project(snapshot, ref) : snapshot;
      if (result?.threadId !== ref.threadId || result.environmentId !== ref.environmentId) throw Error("invalid_collaboration_source");
      return result;
    }
    if (summary === "reply-usage") return replyUsage(snapshot, ref);
    if (!summary || summary === "collaboration") return snapshot;
    return snapshot?.projection?.thread?.id === ref.threadId && (!snapshot.environmentId || snapshot.environmentId === ref.environmentId) &&
      !snapshot.hasMoreHistory ? sessionOutput(snapshot.projection) : null;
  }
  async function openSource(ref) {
    try { await navigateChecked(`${ref.environmentId}:${ref.threadId}`, page, subscriptions.signal); return true; }
    catch { if (!disposed) notify("T3 未能打开来源会话"); return false; }
  }
  function checkpointNode(ref, runId, messageId) {
    if (!sameRef(ref, current())) return;
    const selector = messageId ? `[data-message-id="${page.CSS.escape(messageId)}"]` : `[data-run-id="${page.CSS.escape(runId)}"]`;
    return mainTimelines().flatMap(node => [...node.querySelectorAll(selector)]).find(node => !node.closest(excludedChat));
  }
  async function openRun(ref, runId, messageId) {
    if (!await openSource(ref) || !sameRef(ref, current())) return;
    const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(1800)]);
    function locate() {
      if (disposed || !sameRef(ref, current())) return true;
      const node = checkpointNode(ref, runId, messageId);
      if (!node) return false;
      node.scrollIntoView({ block: "center", behavior: "instant" });
      node.dataset.irisrailCheckpoint = "true";
      page.setTimeout(() => node.removeAttribute("data-irisrail-checkpoint"), 2200);
      return true;
    }
    if (locate()) return;
    const observer = new page.MutationObserver(() => { if (locate()) { observer.disconnect(); signal.removeEventListener("abort", stop); } });
    function stop() {
      observer.disconnect();
      if (!disposed && sameRef(ref, current()) && !locate()) notify("已打开来源会话，该回合尚未载入时间线");
    }
    signal.addEventListener("abort", stop, { once: true });
    observer.observe(document.body, { subtree: true, childList: true });
  }
  function layout() {
    const prefs = preferences(), side = sidebar();
    return { boring: prefs.boring || !!side?.querySelector(slots.folder), working: prefs.working || !!side?.querySelector(slots.working) };
  }
  function renderOrdering(side = sidebar()) {
    // T3 passes through the home route with the same sidebar while moving to a new draft.
    const supported = flags.order && (composerRoute(page.location.href) || appLocation().pathname === "/");
    const view = folderUnpinView(supported ? side : null, threads, unpins.withLocalOrders(folderOrders), unpins.pending);
    groups = ordering.render(supported ? side : null, view.threads, layout(), view.orders, pendingOrder);
  }
  function sortableGroup(row) {
    const group = groups.get(row);
    if (!flags.order || !row.isConnected || !group) return null;
    if (group.name.startsWith("folder:")) return group.rows.length >= 2 || canPin(row) ? group : null;
    const pending = optimistic.get(group.name);
    if (pending && !pending.confirmed) return null;
    if (group.rows.length >= 2 && group.rows.every(item => connection(splitKey(item.dataset.threadItem)?.environmentId))) return group;
    if (!unpinFolder(row)) return null;
    return { ...group, rows: [row], slots: [group.slots[group.rows.indexOf(row)]] };
  }
  function unpinFolder(row) {
    const key = row.dataset.threadItem, ref = splitKey(key), thread = threads.get(key);
    if (disposed || !flags.order || !ref || !row.isConnected || row.closest("[inert]") || groups.get(row)?.name !== "pinned" ||
        !thread?.pinnedAt || thread.archivedAt || busy.has(key) || unpins.pending.has(key) ||
        (optimistic.has("pinned") && !optimistic.get("pinned").confirmed) ||
        !connection(ref.environmentId)) return null;
    const list = row.parentElement;
    const header = list.querySelector(':scope > [data-testid="sidebar-pinned-header"]:not([inert])');
    const divider = list.querySelector(':scope > [data-testid="sidebar-pinned-divider"]:not([inert])');
    if (!header || !divider || !(header.compareDocumentPosition(row) & page.Node.DOCUMENT_POSITION_FOLLOWING) ||
        !(row.compareDocumentPosition(divider) & page.Node.DOCUMENT_POSITION_FOLLOWING)) return null;
    const project = frames.get(ref.environmentId)?.shell?.projects?.find(item => item.id === thread.projectId);
    return resolveUnpinFolder(page, row, ref, thread.projectId, project, threads);
  }
  async function unpinAt(row, folder, placement, isCurrent, onDispatch) {
    const key = row.dataset.threadItem, ref = splitKey(key), name = folder?.name;
    if (!name) return false;
    let job;
    const validDrop = () => {
      if (!isCurrent() || row.dataset.threadItem !== key || name !== unpinFolder(row)?.name) return false;
      if (placement === null) return true;
      if (!placement || !insertFolderThread([], key, placement)) return false;
      const peers = realRows(row.parentElement).filter(peer => peer.parentElement === row.parentElement &&
        peer.querySelector(slots.button)?.dataset.sidebarParent === name && peer.checkVisibility({ visibilityProperty: true }));
      peers.sort((left, right) => Number(page.getComputedStyle(left).order) - Number(page.getComputedStyle(right).order));
      return peers.length === placement.ids.length && peers.every((peer, i) => placement.ids[i] === peer.dataset.threadItem);
    };
    try {
      if (!validDrop()) return false;
      if (!await confirmRowUnpin(page, row, threads.get(key).title, locale(document, flags.lang), subscriptions.signal) || !validDrop()) return false;
      job = unpins.begin(key, name, placement, threads.get(key).pinnedAt);
      busy.add(key);
      tools.rememberReorderFocus(row);
      onDispatch?.();
      await dispatchReliable(ref, "thread.unpin", undefined, isCurrent);
      unpins.commit(job);
      clearNotice();
      return true;
    } catch (error) {
      if (job?.confirmed) {
        notifyUnpinOrderError(error);
        return true;
      }
      notify(error.message);
      return false;
    } finally {
      if (job) {
        busy.delete(key);
        if (!job.confirmed) unpins.cancel(job);
        else if (threads.get(key)?.pinnedAt !== job.pinnedAt) unpins.pending.delete(key);
        refresh(true);
        render();
      }
    }
  }
  function extendUnpinOrder(key, folder, placement, extraIds) {
    if (disposed) return false;
    try { return unpins.extend(key, folder?.name, placement, extraIds); }
    catch (error) { notifyUnpinOrderError(error); return true; }
  }
  function notifyUnpinOrderError(error) {
    const message = locale(document, flags.lang) === "en" ?
      "Thread unpinned. Could not save the folder order." : "已取消置顶，但未能保存项目排序。";
    notify(`${message} ${error.message}`);
  }
  function canPin(row) {
    const group = groups.get(row), key = row.dataset.threadItem, thread = threads.get(key);
    return flags.order && group?.name.startsWith("folder:") && thread && !thread.pinnedAt && !thread.archivedAt &&
      !busy.has(key) && !optimistic.has("pinned") && !!connection(splitKey(key)?.environmentId) &&
      !!group.list.querySelector(':scope > [data-testid="sidebar-pinned-header"]:not([inert])') &&
      !!group.list.querySelector(':scope > [data-testid="sidebar-pinned-divider"]:not([inert])');
  }
  async function pinAt(row, pinnedRows, to) {
    if (!canPin(row)) return false;
    const key = row.dataset.threadItem, ids = pinnedRows.map(item => item.dataset.threadItem);
    if (ids.some(id => !threads.get(id)?.pinnedAt)) return false;
    const keys = new Map([...threads].filter(([, thread]) => thread.pinnedAt).map(([id, thread]) => [id, thread.pinOrderKey]));
    const changes = planPin(ids, key, to, keys);
    const move = changes.find(change => change.id === key);
    if (!move || changes.some(change => !connection(splitKey(change.id)?.environmentId))) return false;
    busy.add(key);
    tools.rememberReorderFocus(row);
    try {
      // Resolve legacy ties before the host mounts the card in its destination slot.
      for (const change of changes) {
        if (change !== move) await dispatchReliable(splitKey(change.id), "thread.pin.reorder", change.orderKey);
      }
      await dispatchReliable(splitKey(key), "thread.pin", move.orderKey);
      clearNotice();
      return true;
    } catch (error) {
      notify(error.message);
      return false;
    } finally {
      busy.delete(key);
      refresh(true);
      render();
    }
  }
  async function reorder(row, to) {
    const group = sortableGroup(row);
    if (!group) return;
    const ids = group.rows.map(item => item.dataset.threadItem), from = group.rows.indexOf(row);
    const ordered = reorderItems(ids, from, to);
    if (ordered === ids) return;
    const showOrder = () => ordering.recordMove(group.rows.slice(Math.min(from, to), Math.max(from, to) + 1), render);
    const name = group.name;
    if (name.startsWith("folder:")) {
      try {
        const saved = loadValue(storage, folderOrderKey, {});
        const next = { ...saved, [name]: saveFolderOrder(ids, unpins.withLocalOrders(saved)[name] ?? [], ordered) };
        storage.setItem(folderOrderKey, JSON.stringify(next));
        folderOrders = next;
        clearNotice();
        showOrder();
      } catch (error) { notify(error.message); }
      return;
    }
    const pinned = name === "pinned";
    const keys = new Map([...threads].filter(([, thread]) => pinned ? thread.pinnedAt : !thread.pinnedAt)
      .map(([key, thread]) => [key, pinned ? thread.pinOrderKey : activeOrderKey(thread)]));
    const changes = planReorder(ids, from, to, keys);
    const confirmed = changes.length === 0;
    const expected = confirmed ? ordered.map(id => ({ id, orderKey: keys.get(id) })) : changes;
    const environments = new Set(expected.map(({ id }) => splitKey(id).environmentId));
    const job = { ids: ordered, list: group.list, expected, environments, running: !confirmed, confirmed };
    tools.rememberReorderFocus(row);
    optimistic.set(name, job);
    showOrder();
    if (confirmed) return;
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
      } else if (job.expected.some(({ id }) => splitKey(id).environmentId === frame.ref.environmentId &&
        (!threads.has(id) || !!threads.get(id).pinnedAt !== (name === "pinned")))) {
        optimistic.delete(name);
      } else if (job.expected.every(({ id, orderKey }) => {
        const thread = threads.get(id);
        return thread && (name === "pinned" ? thread.pinOrderKey : activeOrderKey(thread)) === orderKey;
      })) {
        job.confirmed = true;
      } else if (job.confirmed) {
        optimistic.delete(name);
      }
    }
  }
  function pendingOrder(list, name, ids) {
    const job = optimistic.get(name);
    if (!job || (job.list !== list && (job.list.isConnected || !ids.some(id => job.ids.includes(id))))) return;
    job.list = list;
    if (job.confirmed) {
      const visible = ids.filter(id => job.ids.includes(id)), current = new Set(visible);
      const ordered = job.ids.filter(id => current.has(id));
      if (visible.every((id, index) => id === ordered[index])) { optimistic.delete(name); return; }
    }
    return job;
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
  function waitConnection(environmentId, pendingCommand = false) {
    if (disposed) return Promise.resolve(null);
    const ready = connection(environmentId);
    if (ready || !desktop) return Promise.resolve(ready ?? null);
    const timeoutMs = pendingCommand && desktop.status().environmentId === environmentId ? 60000 : 2000;
    return new Promise((resolve, reject) => {
      const listeners = new AbortController(), { signal } = listeners;
      let recoveryNotice;
      const done = (value, error) => {
        listeners.abort(); page.clearTimeout(timer);
        if (recoveryNotice === pulse) clearNotice();
        if (error) reject(error);
        else resolve(value ?? null);
      };
      const check = () => {
        if (signal.aborted) return;
        const link = connection(environmentId);
        if (link) done(link);
        else {
          const status = desktop.status();
          if (status.daemon === "ready" && ((status.environmentId && status.environmentId !== environmentId) ||
              ["disconnected", "reconnect"].includes(status.connection))) done(null);
        }
      };
      const timer = page.setTimeout(() => done(connection(environmentId)), timeoutMs);
      root.addEventListener("irisrail:state", check, { signal });
      subscriptions.signal.addEventListener("abort", () => done(null), { once: true, signal });
      const routeEnvironment = pendingCommand && current()?.environmentId;
      if (routeEnvironment) {
        const routeChanged = () => {
          const next = current()?.environmentId;
          if (next && next !== routeEnvironment) done(null, new Error("已切换环境，已取消此次操作"));
        };
        for (const event of ["popstate", "hashchange"]) page.addEventListener(event, routeChanged, { signal });
        page.navigation?.addEventListener("currententrychange", routeChanged, { signal });
      }
      check();
      if (signal.aborted) return;
      if (pendingCommand && !undoAction) {
        notify("正在恢复本机连接，恢复后会继续操作", undefined, undefined, timeoutMs);
        recoveryNotice = pulse;
      }
      Promise.resolve(desktop.wake?.()).then(check);
    });
  }
  async function dispatchReliable(ref, type, options, isCurrent, commandId = page.crypto.randomUUID()) {
    try { return await dispatch(ref, type, options, commandId); }
    catch (error) {
      if (!desktop || (error?.status !== 401 && (error?.status || connection(ref.environmentId)))) throw error;
      if (!await waitConnection(ref.environmentId, true)) throw new Error(desktopUnavailable(ref.environmentId));
      if (isCurrent && !isCurrent()) throw new Error(t(document, "已取消"));
      return dispatch(ref, type, options, commandId);
    }
  }
  function desktopUnavailable(environmentId) {
    const status = desktop?.status();
    if (status?.environmentId && status.environmentId !== environmentId) return "请先在 Iris 中配对此环境";
    return status && (status.daemon !== "ready" || ["connecting", "connected"].includes(status.connection)) ?
      "正在重连本机 T3，请稍候再试" : "请先在 Iris 设置中连接本机 T3";
  }
  async function forkChat(ref, options, stillWanted) {
    const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, subscriptions.signal);
    if (!stillWanted()) return false;
    if (!link) throw new Error("请先连接此会话所在的 T3 环境");
    const command = forkCommand(ref.threadId, options);
    if (link.dispatch) await dispatchReliable(ref, command.type, options, stillWanted, command.commandId);
    else await link.fork(command);
    return true;
  }
  function branchReady(target, title) {
    const name = title?.trim().replace(/\s+/g, " ");
    const message = name ? t(document, "已从「{title}」创建聊天分支").replace("{title}", () => name) : t(document, "聊天分支已创建");
    const label = element(document, "span", "ir-branch-title", message);
    label.translate = false;
    label.title = message;
    const result = element(document, "span", "ir-branch-result");
    result.append(label, control(document, "打开分支", "打开分支", async () => {
      if (undoAction) result.remove(); else hideNotice();
      try { await navigateChecked(target, page, subscriptions.signal); }
      catch { if (!disposed) notify("聊天分支已创建，可从侧栏打开"); }
    }));
    if (undoAction) notice.append(result);
    else notify(result, undefined, undefined, 8000);
  }
  async function act(action, row, key = row?.dataset.threadItem, anchor) {
    const move = action === "up" || action === "down";
    if ((move ? !flags.order : !flags.actions && !flags.extendMenu) ||
        (!["branch", "export"].includes(action) && (!row?.isConnected || row.dataset.threadItem !== key || row.closest("[inert]")))) return;
    const ref = splitKey(key), thread = threads.get(key);
    if (!ref || busy.has(key)) return;
    if (action === "customize") { center.open(anchor, "会话栏"); return; }
    if (flags.subagents && ["tasks", "chats"].includes(action)) { relations.openList(key, action === "tasks" ? "jobs" : "chats", anchor); return; }
    if (flags.subagents && action === "origin") { relations.openOrigin(key, anchor); return; }
    if (action === "context") { if (flags.hud && flags.context && sameRef(ref, current())) hud.show(); return; }
    if (action === "export") { await exportThread(ref); return; }
    if (Object.hasOwn(shortcutIds, action)) {
      const revision = routeRevision;
      const valid = () => !disposed && revision === routeRevision && row.isConnected && row.dataset.threadItem === key && !row.closest("[inert]");
      if (!await nativeRowShortcut(page, row.querySelector(slots.button), action, anchor, valid) && valid()) {
        notify(`T3 会话菜单中暂时没有「${commandNames[action]}」`);
      }
      return;
    }
    if (move) {
      const index = groups.get(row)?.rows.indexOf(row);
      if (index !== undefined) await reorder(row, index + (action === "up" ? -1 : 1));
      return;
    }
    busy.add(key);
    render();
    try {
      if (action === "branch") {
        const revision = routeRevision, href = page.location.href, title = thread?.title;
        const target = await createBranch(key, async targetThreadId => {
          if (linked(ref.environmentId)) return forkLinked(page, root, key, targetThreadId, subscriptions.signal);
          if (desktopWindow && !await waitConnection(ref.environmentId)) throw new Error(desktopUnavailable(ref.environmentId));
          return forkChat(ref, { targetThreadId }, () => (flags.actions || flags.extendMenu) && !disposed);
        });
        if (!target || disposed) return;
        if (revision !== routeRevision || page.location.href !== href) return branchReady(target, title);
        clearNotice();
        try { await navigateChecked(target, page, subscriptions.signal); }
        catch { if (!disposed) notify("聊天分支已创建，可从侧栏打开"); }
        return;
      }
      if (action === "archive" || action === "unread") {
        // The desktop connection serves only this machine. Let T3 check the
        // linked row's native action even when its snapshot is unavailable.
        if (linked(ref.environmentId)) {
          if (isRunning(thread)) return;
          if (action === "archive") await nativeAction(row, archiveLabel, "归档会话");
          else if (allowNativeUnread(thread)) await nativeAction(row, unreadLabel, "标为未读");
          return;
        }
      }
      if (action === "unread") {
        if (await waitConnection(ref.environmentId, true)) {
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
        } else if (desktopWindow) notify(desktopUnavailable(ref.environmentId));
        else if (allowNativeUnread(threads.get(key) ?? thread)) await nativeAction(row, unreadLabel, "标为未读");
      }
      if (action === "archive") {
        if (desktopWindow && !(await waitConnection(ref.environmentId))) { notify(desktopUnavailable(ref.environmentId)); return; }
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
          thread: () => threads.get(key), confirmArchive: preferences().confirmArchive,
          guardScheduledArchive: flags.scheduledArchiveGuard === true,
          isScheduled: async currentThread => {
            if (currentThread?.creationSource === "scheduled_task") return true;
            const detail = sameRef(frame?.ref, ref) ? frame?.detail : null;
            if (detail?.scheduledRuns?.length) return true;
            if (Array.isArray(detail?.scheduledRuns) && detail.sequence >= (frame?.shell?.sequence ?? 0)) return false;
            try {
              const snapshot = await readHistory(ref, subscriptions.signal);
              return snapshot?.projection?.messages?.some(item => item.threadId === ref.threadId && item.role === "user" && item.scheduledTaskId) === true;
            } catch { return false; }
          },
          confirmScheduled: title => confirmHostDialog(page,
            t(document, `归档会话“${title}”？\n此会话绑定了定时任务。归档会阻断定时投递，建议改用「暂缓」保持静默。`),
            subscriptions.signal),
          routeRevision: () => routeRevision,
          confirm: title => confirmHostDialog(page, t(document, `归档会话“${title}”？`), subscriptions.signal), href: () => page.location.href, current,
          dispatch: dispatchReliable, undo: undo => { clearNotice(); notify("已归档会话", undo); },
          draft: (target, projectId) => depart(target, projectId, frame), back: () => navigateThread(key, page)
        });
      }
    } catch (error) {
      if (error.code === "fork_no_checkpoint") notify("此会话还没有可分支的检查点，请等一轮完成后再试");
      else if (action === "branch" && (error.status >= 500 || error instanceof TypeError || error instanceof SyntaxError)) {
        const hint = element(document, "span", "", "未能确认分支是否创建。再次点击「创建聊天分支」可重试同一请求。");
        hint.title = error.message;
        notify(hint);
      } else notify(error.message);
    }
    finally { busy.delete(key); refresh(true); render(); }
  }

  function mount() { hud.mount(); center.mount(page); recovery.mount(); }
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
    if (watch.threadId !== ref.threadId || watch.draftId !== ref.draftId || watch.instanceId !== id || watch.model !== selected.model) refresh(true);
  }
  function mainTimelines() {
    return [...document.querySelectorAll(timelineSelector)].filter(node => !node.closest(excludedChat) && boxOf(node));
  }
  const exportThread = markdownExport(page, async (ref, signal) => {
    const title = threads.get(ref.environmentId + ":" + ref.threadId)?.title;
    try {
      const history = historyMessages(await readHistory(ref, signal), ref.threadId);
      if (history) return { ...history, title: history.title ?? title };
    } catch (error) { if (signal.aborted) throw error; }
    if (sameRef(ref, current()) && !signal.aborted) {
      const messages = visibleMessages(mainTimelines());
      if (messages.length) return { title, messages, visible: true };
    }
    throw new Error("无法读取此会话的消息");
  }, notify, subscriptions.signal);
  function sidePane(target) {
    return [...document.querySelectorAll("[data-side-chat-pane]")].find(node =>
      node.dataset.sideChatPane === target && !node.closest("[inert]") && boxOf(node));
  }
  function sideHeaderButton(pane, action) {
    const header = pane?.querySelector(":scope > div > h2")?.parentElement;
    if (action === "delete") return header?.querySelector(':scope > button:is([aria-label="Delete side chat"],[aria-label="删除侧聊"],:has(svg.lucide-trash-2),:has(svg.lucide-trash))');
    return [...header?.querySelectorAll(":scope > button") ?? []].find(button => addToChatLabels.has(button.textContent.trim()));
  }
  function canAddSideChat(parentKey, key) {
    const parent = splitKey(parentKey);
    if (sameRef(parent, current()) && right.active(parent) === key) {
      const button = sideHeaderButton(sidePane(splitKey(key).threadId), "add");
      if (button) return !button.matches(':disabled, [aria-disabled="true"]');
    }
    // Older shell snapshots omit this field. The native button checks again when selected.
    return threads.get(key)?.latestUserMessageAt !== null;
  }
  async function sideChatAction(parentKey, key, action) {
    const child = splitKey(key), group = splitKey(parentKey);
    const parent = { environmentId: child.environmentId, threadId: threads.get(key)?.parentThreadId ?? group.threadId };
    const eligible = () => !disposed && flags.subagents && group.environmentId === child.environmentId &&
      related.get(parentKey)?.chats.some(item => item.key === key && item.thread.relationshipToParent === "side_chat" &&
        (item.thread.parentThreadId ?? group.threadId) === parent.threadId);
    if (!eligible()) return;
    pendingSideAction?.abort();
    const request = new AbortController();
    pendingSideAction = request;
    const atTarget = () => sameRef(parent, current()) && right.active(parent) === key;
    let arrived = atTarget();
    document.addEventListener(rightThreadEvents.change, () => {
      if (atTarget()) arrived = true;
      else if (arrived) request.abort();
    }, { signal: request.signal });
    try {
      const { status, hostConfirms } = await right.open(parent.environmentId, parent.threadId, child.threadId, false, action);
      if (status !== "opened") return;
      const currentTarget = () => !request.signal.aborted && eligible() && atTarget();
      const deadline = Date.now() + 2500;
      while (currentTarget() && Date.now() < deadline) {
        const pane = sidePane(child.threadId);
        const button = sideHeaderButton(pane, action);
        if (boxOf(button) && !button.matches(':disabled, [aria-disabled="true"]')) {
          if (action === "delete" && !hostConfirms &&
              !page.confirm(`${t(document, "删除侧聊")}「${threads.get(key).title}」？\n${t(document, "这会永久清除它的对话记录。")}`)) return;
          if (currentTarget() && button.isConnected && sidePane(child.threadId) === pane) button.click();
          return;
        }
        await new Promise(resolve => page.setTimeout(resolve, 50));
      }
      if (currentTarget()) notify(action === "delete" ? "此侧聊的原生删除按钮暂不可用" : "此侧聊暂时无法添加到对话");
    } finally {
      request.abort();
      if (pendingSideAction === request) pendingSideAction = null;
    }
  }
  const childQueue = [];
  let childInFlight = 0, sideView;
  function wantsChild(key, ref) {
    return relations.wantsReply(key) || (sameRef(current(), ref) && (hud.isOpen() || sideView?.key === key || (flags.replyUsage && right.active(ref) === key)));
  }
  function pumpChildren() {
    while (childInFlight < 4 && childQueue.length) {
      const { childKey, entry, parent, ref, generation } = childQueue.shift();
      if (disposed || document.hidden || childDetails.get(childKey) !== entry || !wantsChild(childKey, parent) ||
          connectionGeneration(ref.environmentId) !== generation) {
        if (childDetails.get(childKey) === entry) childDetails.delete(childKey);
        continue;
      }
      childInFlight++;
      const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(10000)]);
      Promise.resolve(connection(ref.environmentId) ?? sameOrigin(ref.environmentId, signal)).then(link => {
        if (link?.environmentId === ref.environmentId) return readLiveDetail(link, ref, signal);
      }).then(detail => {
        if (detail) {
          if (!entry.detail || detail.sequence >= entry.detail.sequence) entry.detail = detail;
          entry.loadedAt = Date.now();
        }
        else entry.retryAt = Date.now() + 1500;
      }, () => { entry.retryAt = Date.now() + 1500; }).finally(() => {
        childInFlight--; entry.pending = false;
        pumpChildren();
        if (!disposed && childDetails.get(childKey) === entry && wantsChild(childKey, parent)) render();
      });
    }
  }
  function childReading(parent, childKey, thread, force = false) {
    const ref = splitKey(childKey);
    const generation = connectionGeneration(ref.environmentId), now = Date.now();
    const running = isRunning(thread);
    const signature = JSON.stringify([thread?.activeRunId, thread?.latestRunId, thread?.latestRunCompletedAt, thread?.model,
      thread?.providerInstanceId, running]);
    let entry = childDetails.get(childKey);
    const sameConnection = entry && entry.generation === generation;
    if (force && sameConnection && entry.pending) entry.refreshAfterRead = true;
    const changedReply = thread?.relationshipToParent === "side_chat" && entry?.updatedAt !== thread.updatedAt;
    const due = running ? entry?.loadedAt + 5000 <= now &&
      (sideView?.key === childKey || relations.wantsReply(childKey) || entry.updatedAt !== thread.updatedAt) : changedReply;
    if (!sameConnection || (!entry.pending && (force || entry.refreshAfterRead || entry.signature !== signature || entry.retryAt <= now || due))) {
      entry = { signature, generation, updatedAt: thread?.updatedAt, pending: true, detail: sameConnection ? entry.detail : null };
      childDetails.set(childKey, entry);
      childQueue.push({ childKey, entry, parent, ref, generation });
    }
    return entry;
  }
  function readSideReply(key, thread) {
    const ref = splitKey(key);
    if (sameRef(ref, current())) return visibleFrame(ref)?.detail?.sideReply;
    const entry = childReading(ref, key, thread);
    pumpChildren();
    return entry.detail?.sideReply;
  }
  function syncChildDetails(ref) {
    const key = ref?.threadId && ref.environmentId + ":" + ref.threadId;
    if (!key || !hud.isOpen() || document.hidden) return null;
    const children = usageChildren.get(key);
    if (!children?.length) return null;
    let input = 0, cached = 0, total = 0, reported = 0, knownTotal = false, syncing = false;
    for (const { key: childKey, thread } of children) {
      const entry = childReading(ref, childKey, thread);
      syncing ||= entry.pending;
      const usage = entry.detail?.breakdown;
      if (!usage) continue;
      reported++; input += usage.input; cached += usage.cached;
      if (usage.total != null) { total += usage.total; knownTotal = true; }
    }
    pumpChildren();
    return { count: children.length, reported, syncing, total: knownTotal ? total : null, cacheRate: input ? 100 * cached / input : null };
  }
  function usageFrame(visible, env, selected) {
    if (!isLocalQuotaEnv(env)) return visible ? { ...visible, custom: currentSources(visible), canRefreshQuota: false, canRetryQuota: false } : visible;
    const sameConnection = visible?.connectionGeneration === connectionGeneration(env);
    const quotas = sameConnection ? visible?.quotas : staleQuotas(visible?.quotas, !connectionGeneration(env));
    const refreshKey = JSON.stringify([env, selected?.instanceId]), account = quotas?.[selected?.instanceId];
    const failure = refreshFailures.get(refreshKey);
    if (failure && (!account || failure.quotaScope !== account.quotaScope || failure.checkedAt !== account.checkedAt)) refreshFailures.delete(refreshKey);
    return desktop ? { ...visible, custom: currentSources(visible), quotas: account && refreshFailures.has(refreshKey) ?
      { ...quotas, [selected.instanceId]: { ...account, refreshFailed: true, stale: true } } : quotas,
      quotaState: quotaState(env, selected), canRefreshQuota: !!connection(env), canRetryQuota: !!desktop } : visible;
  }
  function syncSideUsage(parent) {
    const key = flags.sideUsage && right.active(parent), ref = key && splitKey(key);
    const pane = ref && sidePane(ref.threadId);
    if (sideView && (!pane || key !== sideView.key || parent.threadId !== sideView.parentId)) {
      sideView.hud.dispose(); sideView = null;
    }
    if (!pane || document.hidden) return;
    const thread = threads.get(key);
    if (!sideView) {
      const childHud = createComposer(document, { notify, lang:usageLanguage,
        inspect:(target, options) => inspectComposer(ref, options, () => sameRef(target, ref) && sameRef(parent, current()) && right.active(parent) === key && !!sidePane(ref.threadId)),
        settings: (button, tab) => center.open(button, tab),
        onOpen: render,
        refreshQuota(instanceId) {
          if (sideView?.key !== key || !sameRef(current(), parent)) return;
          childReading(parent, key, threads.get(key), true); pumpChildren(); render();
          if (!desktop) { refresh(true); return; }
          const account = frames.get(ref.environmentId)?.quotas?.[instanceId];
          if (connection(ref.environmentId) && account && !["proxy", "disabled", "unauthenticated", "externalUsage", "unverified", "interactionRequired"].includes(account.status)) {
            return refreshQuota(instanceId, false, ref.environmentId);
          }
        }
      }, true);
      sideView = { key, parentId: parent.threadId, hud: childHud };
    }
    const entry = childReading(parent, key, thread); pumpChildren();
    const model = selection(ref, entry.detail, thread, true);
    const env = ref.environmentId, frame = usageFrame(frames.get(env), env, model);
    const generation = connectionGeneration(env), account = frame?.quotas?.[model?.instanceId];
    const accountKey = JSON.stringify([generation, model?.instanceId, account?.quotaScope, account?.checkedAt]);
    if (generation && frame?.connectionGeneration === generation && account && !account.refreshing &&
        (account.status === "idle" || (account.status === "ready" && quotaFreshUntil(account) <= Date.now())) &&
        sideView.probed !== accountKey) {
      sideView.probed = accountKey;
      void refreshQuota(model.instanceId, true, env);
    }
    const childFrame = { ...frame, ref, detail: entry.detail, detailSource: entry.retryAt ? "cached" : "live",
      canRefreshDetail: !!generation || (!desktop && sameOrigin.verified(env)), detailPending: entry.pending };
    sideView.hud.mount(pane);
    sideView.hud.render(childFrame, model, null, { ...flags, hud: true, quota: true, cache: true, context: true, tps: false },
      isLocalQuotaEnv(env), refreshing.has(JSON.stringify([env, model?.instanceId])), thread, null);
  }
  function measureOutput(ref, key, thread, detail, now) {
    const enabled = flags.hud && flags.tps && !document.hidden && !!ref?.threadId;
    if (!enabled) {
      firstTurnSince = undefined;
      stream.select(null); meter = textTurn = measuredDetail = sampledSecond = tps = chart = undefined;
      return;
    }
    if (!meter) {
      for (const [other, entry] of meters) if (other !== key && entry.lastOutputAt + tpsHistoryMs + tpsWindowMs < now) meters.delete(other);
      meter = meters.get(key) ?? createTpsMeter(); meters.set(key, meter);
    }
    const turn = detail?.turn, start = timeMs(turn?.startedAt);
    const runStart = timeMs(thread?.activityRunStartedAt ?? thread?.latestRunStartedAt);
    const runId = thread?.activeRunId ?? thread?.latestRunId;
    const provisional = runId || Number.isFinite(runStart) ? "run:" + (runId ?? runStart) : null;
    const currentTurn = turn?.id && Number.isFinite(start) && (!turn.runId || !runId || turn.runId === runId) &&
      !(timeMs(turn.completedAt) < runStart);
    const running = !flags.powerSave && isRunning(thread) && (!currentTurn || (turn.status === "running" && (!turn.scope || turn.scope === "main_agent")));
    const nextTurn = running ? (currentTurn ? turn.id : provisional) : null;
    const second = Math.floor(now / 1000), tick = second !== sampledSecond;
    const revision = meter.revision;
    if (textTurn && (tick || !tps?.value || textTurn !== nextTurn || measuredDetail !== detail)) {
      stream.flush((tokens, at) => meter.addText(textTurn, textStart, tokens, at));
    }
    if (currentTurn && provisional) meter.identify(provisional, turn.id);
    if (currentTurn) textStart = start;
    else if (Number.isFinite(runStart)) textStart = runStart;
    else if (nextTurn !== textTurn) textStart = now;
    // A draft can render its first answer before the desktop reports the new
    // thread. Attribute those observed changes only after confirming its age and run.
    if (firstTurnSince !== undefined && thread) {
      const fresh = timeMs(thread.createdAt) >= firstTurnSince;
      if (fresh && nextTurn) stream.flush((tokens, at) => meter.addText(nextTurn, textStart, tokens, at));
      if (!fresh || nextTurn || thread.latestRunCompletedAt != null) firstTurnSince = undefined;
    }
    textTurn = nextTurn;
    stream.select(nextTurn || (firstTurnSince !== undefined && !flags.powerSave) ? ref : null, nextTurn);
    if (detail !== measuredDetail) {
      measuredDetail = detail;
      const responseAt = timeMs(turn?.responseAt);
      if (turn?.id && (!turn.scope || turn.scope === "main_agent") && turn.responseTokens != null && responseAt > start &&
          responseAt >= now - tpsHistoryMs - tpsWindowMs) meter.response(turn.id, start, responseAt, turn.responseTokens);
      for (const point of detail?.recentOutput ?? []) meter.complete(point.id, point.start, point.end, point.tokens);
    }
    if (tick || !tps || running !== !!tps.running || meter.revision !== revision) {
      sampledSecond = second;
      if (tick) meter.prune(now, nextTurn);
      tps = running ? { ...meter.rate(now), running: true } : idleRate;
    }
    chart = hud.isOpen() ? meter.chart(now) : null;
  }
  function syncReplyFooters(parent, detail) {
    if (flags.replyUsage !== true || !parent?.threadId) {
      replyView?.dispose(); replyView = null; return;
    }
    if (document.hidden) return;
    replyView ??= replyFooters(page, root, (ref, signal) => readHistory(ref, signal, "reply-usage"), render);
    const contexts = [];
    function add(ref, pane, detail, refresh) {
      if (!detail) return;
      const key = `${ref.environmentId}:${ref.threadId}`;
      contexts.push({ key, pane, ref, refresh, revision: JSON.stringify([connectionGeneration(ref.environmentId),
        detail.replyUsageRevision ?? detail.sessionHistoryKey, threads.get(key)?.latestRunCompletedAt]) });
    }
    add(parent, null, detail, () => {
      void watches.get(parent.environmentId)?.tracker.refreshDetail(parent, connectionGeneration(parent.environmentId), { afterPending: true });
    });
    const childKey = right.active(parent), child = childKey && splitKey(childKey), pane = child && sidePane(child.threadId);
    if (pane && pane.querySelector(timelineSelector)) {
      const entry = childReading(parent, childKey, threads.get(childKey)); pumpChildren();
      add(child, pane, entry.detail, () => { childReading(parent, childKey, threads.get(childKey), true); pumpChildren(); });
    }
    replyView.sync(contexts, locale(document, flags.lang));
  }
  function recoveryEnvironment() {
    if (flags.batchRecovery !== true || flags.powerSave) return null;
    const id = desktop?.status().environmentId;
    if (!id || !connection(id)?.recoverBatch) return null;
    const visible = new page.CustomEvent("irisrail:sidebar-visible:v1", { detail: id, cancelable: true });
    return document.dispatchEvent(visible) ? null : id;
  }
  const recovery = createRecovery(page, {
    sidebar,
    openThread: key => navigateThread(key, page),
    readDetail: (environmentId, threadId, signal) => {
      const link = connection(environmentId);
      return link ? readLiveDetail(link, { environmentId, threadId }, signal) : Promise.resolve(null);
    },
    dispatchBatch: (environmentId, items, text, signal) => {
      if (environmentId !== recoveryEnvironment()) throw new Error("当前环境暂不支持批量恢复");
      return connection(environmentId).recoverBatch(items, text, signal);
    },
    afterDispatch: () => refresh(true)
  });
  function render() {
    if (disposed) return;
    const ref = current(), key = ref && `${ref.environmentId}:${ref.threadId}`;
    const thread = threads.get(key);
    if (key !== previousRoute?.key) {
      if (textTurn) stream.flush((tokens, at) => meter.addText(textTurn, textStart, tokens, at));
      stream.select(null);
      firstTurnSince = ref?.threadId && ref.environmentId === previousRoute?.environmentId ? previousRoute.draftAt : undefined;
      previousRoute = { key, environmentId: ref?.environmentId, draftAt: ref?.draftId ? Date.now() : undefined };
      meter = textTurn = measuredDetail = sampledSecond = tps = chart = undefined;
      detailRefreshAt = -Infinity;
    }
    const visible = visibleFrame(ref), selected = selectedModel(ref, visible);
    const now = Date.now(), side = sidebar();
    measureOutput(ref, key, thread, visible?.detail, now);
    const waiting = attentionRows(threads, now, relations.seenResult);
    decorateRows(side, threads, flags, promptDurations, rowFeedback, (key, thread, entry) => {
      const frame = frames.get(splitKey(key)?.environmentId);
      return frame?.shellSource === "live" ? JSON.stringify([frame.connectionGeneration, rowStatus(thread), thread?.status,
        thread?.activeRunId, thread?.latestRunCompletedAt, thread?.lastVisitedAt, thread?.pendingRuntimeRequest,
        entry?.status, entry?.childKey, entry?.request]) : rowFeedback.get(key)?.authority;
    }, new Map(waiting.map(entry => [entry.key, entry])));
    renderOrdering(side);
    drag.validate();
    const hudEnv = ref?.environmentId ?? accountEnvironment();
    const hudFrame = usageFrame(visible, hudEnv, selected);
    let session = visible?.detail?.sessionOutput;
    if (ref?.threadId && flags.hud && flags.tps && hud.isOpen() && !document.hidden && visible?.detail?.sessionHistoryKey) {
      const revision = JSON.stringify([connectionGeneration(ref.environmentId), visible.detail.sessionHistoryKey]);
      session = fullSession.select(key, revision, value => value)?.value;
    } else fullSession.clear();
    const subscription = hud.render({ ...hudFrame, ref },
      selected, tps, flags, isLocalQuotaEnv(hudEnv),
      refreshing.has(JSON.stringify([ref?.environmentId, selected?.instanceId])), thread, syncChildDetails(ref),
      chart ?? (hud.isOpen() && selected?.isDraft && flags.tps ? zeroMeter.chart(0) : null), session);
    menuBar?.sync(flags, subscription, visible?.shellSource === "live" && isRunning(thread) &&
      !thread.pendingRuntimeRequest && !thread.needsUserAction);
    syncSideUsage(ref);
    inspector.sync();
    syncReplyFooters(ref, visible?.detail);
    center.sync();
    syncMenu();
    const rows = realRows(side);
    if (syncFamilies) {
      const sidebarFamilies = flags.duration || flags.subagents;
      const activeFamily = sidebarFamilies || flags.composerSubtasks || flags.sideUsage || hud.isOpen();
      syncFamilies(sidebarFamilies ? rows : [], activeFamily && ref?.threadId && key,
        rowKey => needsFamily(splitKey(rowKey)?.environmentId));
    }
    const activeRound = flags.collaboration && syncCollaboration({ key, ref, thread, threads, selected, frame: visible, lang: flags.lang });
    relations.render(rows, { threads, groups: related, routeKey: key, flags: activeRound ? { ...flags, composerSubtasks: false } : flags,
      activeChild: right.active(ref), providers: id => frames.get(id)?.config?.providers, environmentLabel });
    tools.render(rows, flags, rowModel);
    const recoveryEnv = recoveryEnvironment();
    recovery.render({
      threads,
      environmentId: recoveryEnv,
      generation: recoveryEnv ? connectionGeneration(recoveryEnv) : null,
      providers: recoveryEnv ? frames.get(recoveryEnv)?.config?.providers ?? [] : [],
      lang: locale(document, flags.lang),
      canRecover: !!recoveryEnv,
      now
    });
    syncClock();
    return rows;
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
    for (const { environmentId, rows } of supplemental) {
      if (!needsFamily(environmentId)) continue;
      for (const thread of rows) {
        const key = environmentId + ":" + thread.id;
        threads.set(key, thread);
        complete.set(key, thread);
      }
    }
    related = groupRelations(complete);
    usageChildren = groupUsageChildren(complete);
    const executionChildren = groupExecutionChildren(complete);
    for (const child of childDetails.keys()) if (!threads.has(child) && child !== sideView?.key) childDetails.delete(child);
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
    if (frame.connectionGeneration && frame.viewStatus === "ready" && Object.hasOwn(frame, "quotas") &&
        (previous?.quotas !== frame.quotas || previous?.quotaConfirmed !== frame.quotaConfirmed || previous?.viewStatus !== "ready")) {
      recentQuotas.save(environmentId, frame.quotas);
      if (menuBar && frame.quotaConfirmed && flags.menuSources.length) {
        const menuSources = upgradeMenuSources(flags.menuSources, environmentId, frame.quotas);
        if (menuSources !== flags.menuSources) settings.set({ menuSources });
      }
    }
    // Detail and quota refreshes keep the same immutable sidebar rows.
    if (previous?.shell?.threads !== frame.shell?.threads || previous?.shellOmitsIdleSubagents !== frame.shellOmitsIdleSubagents) collectThreads();
    if (frame.shellSource === "live") {
      for (const [key, job] of unpins.pending) if (job.confirmed && splitKey(key).environmentId === environmentId &&
        threads.get(key)?.pinnedAt !== job.pinnedAt) unpins.pending.delete(key);
    }
    const background = () => document.hidden || !document.hasFocus();
    const webAlerts = () => page.location.protocol === "t3code:" ? null : preferences();
    const alerts = webAlerts();
    notifications.accept(frame, { enabled: flags.notify, background: background(),
      nativeMode: alerts?.notificationMode, onlyWhenNeeded: alerts?.notificationsOnlyWhenNeeded,
      canDeliver: () => {
        const current = webAlerts();
        return !disposed && flags.notify && background() && frame.connectionGeneration === connectionGeneration(environmentId) &&
          !hostHandlesAlert(current?.notificationMode, current?.notificationsOnlyWhenNeeded);
      },
      readDetail: async ref => {
        const signal = AbortSignal.any([subscriptions.signal, AbortSignal.timeout(8000)]);
        const link = connection(ref.environmentId) ?? await sameOrigin(ref.environmentId, signal);
        if (link?.environmentId === ref.environmentId) return readLiveDetail(link, ref, signal);
      } });
    reconcileOrder(frame);
    render();
    refreshSelection();
  }
  function refresh(force = false) {
    if (disposed || (!force && document.hidden && (!flags.notify || desktop))) return;
    const changed = page.location.href !== lastHref;
    if (changed) {
      routeRevision++; lastHref = page.location.href; drag.cancel(); tools.closeMenu();
      document.dispatchEvent(new page.Event("irisrail:read-selection:v1")); render();
    }
    if (!changed && !force && Date.now() - lastRefresh < 5000) return;
    lastRefresh = Date.now();
    const ref = current(), selected = selectedModel(ref), environments = new Set();
    if (ref) environments.add(ref.environmentId);
    if (desktop?.status().environmentId) environments.add(desktop.status().environmentId);
    if (!desktop && !ref && sameOrigin.environmentId()) environments.add(sameOrigin.environmentId());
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
        tracker: createSnapshotTracker({ collaboration: () => flags.collaboration, cachedQuotas: desktop && recentQuotas.read, connectionFor: (env, signal) => connection(env) ?? sameOrigin(env, signal), publish: accept })
      });
      const watch = watches.get(id);
      const threadId = ref?.environmentId === id ? ref.threadId : null;
      const active = ref?.environmentId === id ? selected : null;
      const draftId = active?.isDraft ? ref.draftId : undefined;
      const instanceId = active?.instanceId, model = active?.model, generation = connectionGeneration(id);
      const sameConversation = threadId === watch.threadId && draftId === watch.draftId && generation === watch.generation;
      const same = sameConversation && instanceId === watch.instanceId && model === watch.model;
      const shellRevision = desktop?.status().environmentId === id ? desktop.status().shellRevision : null;
      const readShell = generation && shellRevision && (generation !== watch.generation || shellRevision !== watch.shellRevision);
      watch.shellRevision = shellRevision;
      if (watch.pending && same) {
        watch.dirty ||= force;
        if (generation && (force || readShell)) void watch.tracker.refreshShell(id, generation);
      } else {
        const previousInstance = watch.instanceId;
        Object.assign(watch, { threadId, draftId, instanceId, model, generation });
        readWatch(watch, { environmentId: id, threadId, instanceId, model }, generation);
        if (sameConversation && generation && flags.hud && flags.quota && instanceId !== previousInstance) {
          const accounts = frames.get(id)?.quotas, destination = accounts?.[instanceId];
          if (isAntigravity(accounts?.[previousInstance]?.driver) && isAntigravity(destination?.driver) && !destination.refreshing) {
            const fresh = destination.status === "ready" && !destination.stale && quotaFreshUntil(destination) > Date.now();
            const failed = destination.refreshFailed || ["unavailable", "failed"].includes(destination.status);
            if (fresh || failed) void refreshQuota(instanceId);
          }
        }
      }
    }
  }
  function readWatch(watch, ref, generation) {
    watch.dirty = false;
    const pending = watch.tracker.select(ref, generation);
    watch.pending = pending;
    pending.finally(() => {
      const id = ref.environmentId;
      if (disposed || watches.get(id) !== watch || watch.pending !== pending) return;
      watch.pending = null;
      if (watch.dirty) return readWatch(watch, ref, generation);
      // T3 waits 500 ms before persisting its first shell. A linked desktop
      // has no live feed, so give an empty cache one more read after that write.
      const host = desktopWindow && localEnvironment();
      if (!host || id === host || generation || watch.retried || frames.get(id)?.shell || flags.powerSave) return;
      watch.retried = true;
      page.setTimeout(() => {
        const frame = frames.get(id);
        if (disposed || document.hidden || flags.powerSave || watches.get(id) !== watch || watch.pending ||
            !frame || frame.shell || connection(id)) return;
        readWatch(watch, frame.ref, null);
      }, 1000);
    });
  }
  function hostChanged(mutations) {
    drag.settle(mutations, renderOrdering, relations.transferRow);
    ordering.settleMoves(mutations);
    stream.observe(mutations, Date.now());
    if (pendingFrame || mutations?.every(record => root.contains(record.target) || record.target.closest?.("[data-irisrail-host], [data-irisrail-menu]") || (record.type === "childList" &&
      [...record.addedNodes, ...record.removedNodes].every(node => node.dataset?.irisrailHost)))) return;
    pendingFrame = page.requestAnimationFrame(() => {
      pendingFrame = 0;
      if (disposed) return;
      visibleSettings(document, observedPreferences); mount();
      const rows = render();
      // Expanding a linked project can reveal a new environment without changing routes.
      if (page.location.href !== lastHref || rows?.some(row => {
        const id = splitKey(row.dataset.threadItem)?.environmentId;
        return id && !watches.has(id);
      })) refresh(true);
      else if (!desktop && !flags.powerSave && lastRefresh + 15000 <= Date.now()) refresh(false);
    });
  }
  const observer = new page.MutationObserver(hostChanged);
  let lastAppearance;
  function rememberAppearance() {
    if (desktop?.status().enabled !== true || document.hidden) return;
    const next = activationAppearance(page, flags.lang);
    if (lastAppearance?.language === next.language && lastAppearance.appearance === next.appearance) return;
    lastAppearance = next;
    void desktop.request("activation", next).catch(() => { if (lastAppearance === next) lastAppearance = null; });
  }
  const localeObserver = new page.MutationObserver(() => {
    syncRootSettings();
    rememberAppearance();
    render();
  });
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang", "class"] });
  observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["data-state", "data-streaming", "class", "inert", "data-thread-item", "data-message-id", "data-timeline-row-kind", "data-sidebar-row", "data-sidebar-parent", "aria-current", "aria-expanded", "aria-checked", "hidden"]
  });
  const on = (target, type, callback, capture = false) => target.addEventListener(type, callback, { capture, signal: subscriptions.signal });
  on(document, "irisrail:external-browser-failed:v1", () => notify("未能在外部浏览器中打开"));
  on(document, "scroll", () => { hud.layout(); recovery.layout(); }, true);
  on(page, "resize", () => { mount(); render(); });
  settings.listen(next => {
    const collaborationChanged = next.collaboration !== flags.collaboration;
    if (collaborationChanged && !next.collaboration) closeCollaboration();
    flags = next;
    syncRootSettings();
    rememberAppearance();
    right.enable(rightEnabled(), render);
    center.sync();
    render();
    if (!flags.powerSave) refresh(collaborationChanged);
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
  on(document, "irisrail:sidebar-filter:v1", render);
  on(document, "irisrail:notification-error:v1", () => notify("系统提醒暂时无法投递或打开会话"));
  on(document, "irisrail:access-failed:v1", () => notify("未能打开 T3 的授权列表"));
  for (const type of ["hashchange", "popstate", "focus"]) on(page, type, () => { mount(); refresh(true); });
  if (page.navigation) on(page.navigation, "currententrychange", () => { mount(); refresh(true); });
  on(document, "visibilitychange", () => {
    if (document.hidden) { inspector.sync(); center.sync(); stream.select(null); textTurn = sampledSecond = undefined; clock(false); }
    else { render(); refresh(true); }
  });
  function dispose(event) {
    if (activeRoot === root) activeRoot = null;
    delete root.dataset.turnView;
    document.dispatchEvent(new page.Event(turnViewEvent));
    disposed = true; clock(false); hideNotice(); observer.disconnect(); localeObserver.disconnect(); stopTranslations(document); subscriptions.abort();
    page.cancelAnimationFrame(pendingFrame);
    for (const watch of watches.values()) watch.tracker.stop();
    replyView?.dispose();
    inspector.dispose();
    menuBar?.close();
    pluginUpdates.close();
    if (event?.type !== "irisrail:mode-change") desktop?.close();
    sameOrigin.close?.();
    decorateRows(sidebar(), new Map(), {});
    right.enable(false);
    closeCollaboration();
    drag.cancel(); ordering.dispose(); tools.dispose(); relations.dispose(); recovery.dispose(); fullSession.clear(); sideView?.hud.dispose(); hud.dispose(); center.dispose(); root.remove();
  }
  on(root, "irisrail:dispose", dispose);
  on(root, "irisrail:mode-change", dispose);
  on(root, "irisrail:state", () => { render(); refresh(true); });
  on(page, "pagehide", event => { if (event.persisted) clock(false); else dispose(); });
  on(page, "pageshow", () => refresh(true));
  // The standalone userscript shares T3's page. New drafts can exist only in its live store.
  if (document.documentElement.dataset.irisrailSelection === undefined && !page[Symbol.for("irisrail.isolated.v2")] && !page.chrome?.runtime?.id) {
    const readDraftStore = async () => {
      const store = await hostComposerStore(page);
      if (disposed || !store || store === draftStore) return;
      draftStore = store;
      render(); refreshSelection();
    };
    void readDraftStore();
    if (document.readyState !== "complete") on(page, "load", readDraftStore);
  }
  visibleSettings(document, observedPreferences);
  right.enable(rightEnabled(), render);
  mount(); render(); refresh(true); pluginUpdates.start();
  rememberAppearance();
  if (resumeUpdates) center.resumeUpdate(resumeUpdates);
  if (changingMode) center.showConnection(wasModal ? "modal" : "settings");
  // The daemon confirms a hot update using this mounted window version.
  root.dataset.version = version;
  return true;
}

export function boot(page = window) {
  if (page.top !== page || page.opener) return;
  const key = Symbol.for("irisrail.boot.v3");
  if (page[key]) return;
  page[key] = true;
  const desktop = page[Symbol.for("irisrail.isolated.v2")] && desktopClient(page, () => {
    if (mount()) page.document.getElementById("irisrail-root")?.dispatchEvent(new page.Event("irisrail:state"));
  });
  function mount() {
    if (desktop && desktop.status().daemon === "waiting") return false;
    return install(page, desktop);
  }
  if (mount()) return;
  const observer = new page.MutationObserver(() => { if (mount()) observer.disconnect(); });
  observer.observe(page.document, { childList: true, subtree: true });
  page.addEventListener("pagehide", () => observer.disconnect(), { once: true });
}
