import { composerKey, composerRoute, composerSelection, composerState } from "../../src/adapters/selection.mjs";
import { externalBrowserMenus } from "../../src/adapters/external-browser.mjs";
import { bindNotifications } from "../../src/adapters/notifications.mjs";
import { bindHostRowMenu, hostComposerStore, hostConfirmsSideChatDelete, hostStore } from "../../src/adapters/host-menu.mjs";
import { hostAccessRoute, navigateRightThread, routeRef } from "../../src/adapters/navigation.js";
import { rightPanelAccess, rightThreadEvents, rightThreadRequests } from "../../src/adapters/right-panel.mjs";
import { bindLinkedThreads } from "../../src/adapters/host-threads.mjs";
import { bindAutoHistory } from "../../src/adapters/turn-history.mjs";

export function startBridge() {
  if (self !== top || self.opener) return;
  const key = Symbol.for("irisrail.navigation.dispose");
  globalThis[key]?.();
  let dispose;
  const sync = () => {
    const active = location.protocol !== "t3code:" || !!document.querySelector("body > #irisrail-root:not([data-paused])");
    if (active && !dispose) dispose = bindBridge();
    else if (!active && dispose) { dispose(); dispose = null; }
  };
  document.addEventListener("irisrail:activation:v1", sync);
  globalThis[key] = () => {
    document.removeEventListener("irisrail:activation:v1", sync);
    dispose?.(); delete globalThis[key];
  };
  sync();
}

function bindBridge() {
  const listeners = new AbortController(), { signal } = listeners;
  const on = (target, type, listener, options) => target.addEventListener(type, listener, { ...options, signal });
  bindHostRowMenu(self, signal, externalBrowserMenus);
  bindAutoHistory(self, signal);
  bindLinkedThreads(self, signal);
  let store, uiStore, unsubscribe, unsubscribeUi, scheduled, animation, readingHost;
  const restore = [], rightPanel = rightPanelAccess(self);
  const rightRequests = rightThreadRequests({
    discover: rightPanel.discover, closeThreadSurface: rightPanel.closeThreadSurface, current: () => routeRef(location.href),
    navigate: (ref, direct) => navigateRightThread(ref, direct, self, signal)
  });
  let stopRightPanel;
  const irisrailMounted = () => document.querySelector("body > #irisrail-root");
  on(document, "irisrail:open-access:v1", event => {
    if (event.defaultPrevented || !irisrailMounted() || !self.__TSR_ROUTER__?.navigate) return;
    event.preventDefault();
    const machine = typeof event.detail === "string" ? event.detail : undefined;
    void Promise.resolve().then(() => self.__TSR_ROUTER__.navigate(hostAccessRoute(machine))).catch(() => {
      if (!signal.aborted) document.dispatchEvent(new Event("irisrail:access-failed:v1"));
    });
  });
  on(document, rightThreadEvents.observe, event => {
    if (event.defaultPrevented || !irisrailMounted()) return;
    if (event.detail === "start") stopRightPanel ??= rightPanel.observe();
    else if (event.detail === "stop") {
      rightRequests.cancel();
      stopRightPanel?.();
      stopRightPanel = null;
    } else return;
    event.preventDefault();
  });
  on(document, rightThreadEvents.open, event => {
    if (event.defaultPrevented || !stopRightPanel || !irisrailMounted()) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    const { requestId, environmentId, parentThreadId, childThreadId, fullWidth } = request ?? {};
    if (!Number.isSafeInteger(requestId) || typeof fullWidth !== "boolean" || parentThreadId === childThreadId ||
        ![environmentId, parentThreadId, childThreadId].every(id => typeof id === "string" && id.length)) return;
    event.preventDefault();
    void rightRequests.open(request).then(async status => {
      const hostConfirms = request.panelOnly === true && request.confirmDelete !== false && status === "opened" && await hostConfirmsSideChatDelete(self);
      if (!signal.aborted) document.dispatchEvent(new CustomEvent(rightThreadEvents.result, {
        detail: JSON.stringify({ requestId, status, hostConfirms })
      }));
    });
  });
  const dispose = () => {
    listeners.abort();
    clearTimeout(scheduled);
    cancelAnimationFrame(animation);
    unsubscribe?.();
    unsubscribeUi?.();
    rightRequests.cancel();
    stopRightPanel?.();
    for (const undo of restore.splice(0)) undo();
  };
  function publishHost() {
    if (readingHost || !document.documentElement || document.documentElement.dataset.irisrailHostEnv) return;
    readingHost = Promise.resolve().then(() => self.desktopBridge?.getHostEnvironmentId?.()).then(id => {
      if (signal.aborted || typeof id !== "string" || !/^[\w.-]+$/.test(id)) return;
      document.documentElement.dataset.irisrailHostEnv = id;
      document.dispatchEvent(new Event("irisrail:host-environment:v1"));
    }).catch(() => {}).finally(() => { readingHost = null; });
  }
  const state = () => store?.getState() ?? composerState(localStorage);
  function publish() {
    publishHost();
    if (signal.aborted || !document.documentElement) return;
    const route = composerRoute(location.href), data = document.documentElement.dataset, draft = state();
    function describe(ref) {
      const selection = composerSelection(ref, draft);
      return JSON.stringify(ref ? { ...ref, ...Object.fromEntries(["environmentId", "projectId", "instanceId", "model", "effort", "draftThreadKey"]
        .filter(field => typeof selection?.[field] === "string").map(field => [field, selection[field]])) } : {});
    }
    let child;
    if (route?.threadId && data.irisrailRightThread) {
      try {
        const panel = JSON.parse(data.irisrailRightThread);
        if (panel.environmentId === route.environmentId && panel.parentThreadId === route.threadId && typeof panel.childThreadId === "string") {
          child = describe({ environmentId: route.environmentId, threadId: panel.childThreadId });
        }
      } catch {}
    }
    const value = describe(route);
    if (value === data.irisrailSelection && child === data.irisrailSideSelection) return;
    data.irisrailSelection = value;
    if (child) data.irisrailSideSelection = child; else delete data.irisrailSideSelection;
    document.dispatchEvent(new Event("irisrail:selection:v1"));
  }
  function afterInteraction() {
    if (store) return;
    cancelAnimationFrame(animation);
    animation = requestAnimationFrame(publish);
    clearTimeout(scheduled); scheduled = setTimeout(publish, 350);
  }
  for (const method of ["setItem", "removeItem", "clear"]) {
    const original = Storage.prototype[method];
    function observe(...args) {
      const result = Reflect.apply(original, this, args);
      if (this === localStorage && (method === "clear" || args[0] === composerKey)) publish();
      return result;
    }
    Storage.prototype[method] = observe;
    restore.push(() => { if (Storage.prototype[method] === observe) Storage.prototype[method] = original; });
  }
  async function observeStore() {
    try {
      const candidate = await hostComposerStore(self);
      if (signal.aborted || !candidate?.subscribe || candidate === store) return;
      store = candidate;
      for (const undo of restore.splice(0)) undo();
      const cancel = store.subscribe(() => { if (!signal.aborted) publish(); });
      if (typeof cancel === "function") unsubscribe = cancel;
      publish();
    } catch {}
  }
  on(document, "irisrail:read-selection:v1", publish);
  on(document, rightThreadEvents.change, publish);
  for (const type of ["click", "keyup"]) on(document, type, afterInteraction, { capture: true });
  on(self, "storage", event => { if (event.key === composerKey || event.key === null) publish(); });
  for (const type of ["popstate", "hashchange", "pageshow"]) on(self, type, publish);
  if (self.navigation) on(self.navigation, "currententrychange", publish);
  publish();
  void observeStore();
  if (document.readyState !== "complete") on(self, "load", () => { publish(); void observeStore(); }, { once: true });
  bindNotifications(self, signal, () => self.desktopBridge?.revealWindow?.(),
    location.protocol === "t3code:" ? () => self.desktopBridge.getClientSettings() : undefined);
  on(document, "irisrail:open-draft:v1", event => {
    if (event.defaultPrevented || !document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    const route = composerRoute(location.href);
    if (!request?.projectId || route?.threadId !== request.threadId || route?.environmentId !== request.environmentId) return;
    const draft = Object.entries(state()?.draftThreadsByThreadKey ?? {}).find(([, item]) =>
      !item.promotedTo && item.projectId === request.projectId && item.environmentId === route.environmentId);
    if (!draft) return;
    event.preventDefault();
    const failed = () => !signal.aborted && document.dispatchEvent(new CustomEvent("irisrail:draft-failed:v1", { detail: event.detail }));
    try { Promise.resolve(self.__TSR_ROUTER__.navigate({ to: "/draft/$draftId", params: { draftId: draft[0] } })).catch(failed); }
    catch { failed(); }
  }, { capture: true });
  async function observeUiStore() {
    if (uiStore || signal.aborted) return;
    const candidate = await hostStore(self, /\/assets\/(?:issuePresentation|uiStateStore|collapsible|PierreEntryIcon)-[\w-]+\.js$/,
      state => typeof state?.markThreadUnread === "function");
    if (!candidate || signal.aborted || uiStore) return;
    uiStore = candidate;
    const changed = () => document.dispatchEvent(new Event("irisrail:sidebar-filter:v1"));
    let excluded = uiStore.getState().sidebarExcludedEnvironmentIds;
    unsubscribeUi = uiStore.subscribe?.(state => {
      if (excluded === state.sidebarExcludedEnvironmentIds) return;
      excluded = state.sidebarExcludedEnvironmentIds;
      changed();
    });
    changed();
  }
  // T3 persists filters after a delay. Check its live state synchronously, including at dispatch.
  on(document, "irisrail:sidebar-visible:v1", event => {
    if (!uiStore || !event.detail || typeof event.detail !== "string") return;
    const excluded = uiStore.getState().sidebarExcludedEnvironmentIds;
    if (!excluded?.includes(event.detail)) event.preventDefault();
  });
  void observeUiStore();
  if (document.readyState !== "complete") on(self, "load", observeUiStore, { once: true });
  async function syncUnread(key, completedAt) {
    const stamp = typeof completedAt === "number" ? new Date(completedAt).toISOString() : String(completedAt ?? "");
    const completed = Date.parse(stamp);
    if (!key || !Number.isFinite(completed)) return;
    if (!uiStore) await observeUiStore();
    if (signal.aborted) return;
    uiStore?.getState?.().markThreadUnread?.(key, stamp);
    try {
      const raw = localStorage.getItem("t3code:ui-state:v1");
      if (!raw) return;
      const parsed = JSON.parse(raw), map = parsed?.threadLastVisitedAtById;
      if (map && Object.hasOwn(map, key)) {
        map[key] = new Date(completed - 1).toISOString();
        localStorage.setItem("t3code:ui-state:v1", JSON.stringify(parsed));
      }
    } catch {}
  }
  on(document, "irisrail:mark-unread:v1", () => {
    const raw = document.documentElement?.dataset.irisrailMarkUnread;
    delete document.documentElement?.dataset.irisrailMarkUnread;
    if (!raw || !document.querySelector("body > #irisrail-root")) return;
    try { const { key, completedAt } = JSON.parse(raw); void syncUnread(key, completedAt); } catch {}
  });
  on(document, "irisrail:navigate:v1", event => {
    if (event.defaultPrevented || !document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let ref;
    try { ref = JSON.parse(event.detail); } catch { return; }
    if (!ref || ![ref.environmentId, ref.threadId].every(value => typeof value === "string" && value.length > 0)) return;
    event.preventDefault();
    void Promise.resolve().then(() => self.__TSR_ROUTER__.navigate({
      to: "/$environmentId/$threadId", params: { environmentId: ref.environmentId, threadId: ref.threadId }
    })).catch(() => {
      if (!signal.aborted) document.dispatchEvent(new CustomEvent("irisrail:navigate-failed:v1", { detail: event.detail }));
    });
  }, { capture: true });
  document.dispatchEvent(new Event(rightThreadEvents.ready));
  return dispose;
}
