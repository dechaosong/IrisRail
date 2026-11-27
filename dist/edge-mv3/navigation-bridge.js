(() => {
"use strict";
const modules = Object.create(null);
modules["src/adapters/selection.mjs"] = (() => {
const composerKey = "t3code:composer-drafts:v1";

function composerRoute(href) {
  const url = new URL(href);
  const path = url.hash.startsWith("#/") ? url.hash.slice(1).split(/[?#]/)[0] : url.pathname;
  const parts = path.split("/").filter(Boolean);
  if (parts.length !== 2 || ["settings", "projects", "threads", "linked"].includes(parts[0])) return null;
  try {
    const id = decodeURIComponent(parts[1]);
    return parts[0] === "draft" ? { draftId: id } : { environmentId: decodeURIComponent(parts[0]), threadId: id };
  } catch { return null; }
}

function composerState(storage) {
  try { const saved = JSON.parse(storage.getItem(composerKey)); return saved?.state ?? saved; } catch { return null; }
}

function composerSelection(route, state, detail, thread) {
  if (!route) return null;
  const isDraft = !!route.draftId, key = route.draftId ?? `${route.environmentId}:${route.threadId}`;
  const meta = isDraft && state?.draftThreadsByThreadKey?.[key], draft = state?.draftsByThreadKey?.[key];
  const active = draft?.activeProvider ?? (isDraft ? state?.stickyActiveProvider : null);
  const choice = active && (draft?.modelSelectionByProvider?.[active] ?? (isDraft && state?.stickyModelSelectionByProvider?.[active]));
  const explicit = isDraft || draft?.modelSelectionExplicit === true;
  return { environmentId: route.environmentId ?? meta?.environmentId, projectId: meta?.projectId, isDraft,
    instanceId: explicit && active ? choice?.instanceId ?? active : detail?.providerInstanceId ?? thread?.providerInstanceId,
    model: explicit && active ? choice?.model : detail?.model ?? thread?.model };
}

return { composerKey, composerRoute, composerState, composerSelection };
})();
modules["packaging/edge/navigation-bridge.js"] = (() => {
const { composerKey, composerRoute, composerSelection, composerState } = modules["src/adapters/selection.mjs"];

function startBridge() {
  if (self !== top || self.opener) return;
  const key = Symbol.for("irisrail.navigation.v3");
  if (globalThis[key]) return;
  globalThis[key] = true;
  let store, scheduled, lastRoute, lastValue;
  const state = () => store?.getState() ?? composerState(localStorage);
  function publish() {
    const selection = composerSelection(composerRoute(location.href), state());
    const value = JSON.stringify(Object.fromEntries(["environmentId", "instanceId", "model"]
      .filter(field => typeof selection?.[field] === "string").map(field => [field, selection[field]])));
    if (!document.documentElement || (value === lastValue && location.href === lastRoute)) return;
    lastRoute = location.href; lastValue = value;
    document.documentElement.dataset.irisrailSelection = value;
    document.dispatchEvent(new Event("irisrail:selection:v1"));
  }
  function afterInteraction() {
    if (store) return;
    requestAnimationFrame(publish);
    clearTimeout(scheduled); scheduled = setTimeout(publish, 350);
  }
  const restore = [];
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
    const asset = performance.getEntriesByType("resource").find(entry => {
      const url = new URL(entry.name);
      return url.protocol === location.protocol && url.host === location.host && url.pathname.endsWith("/assets/utils-BRWZdN09.js");
    });
    if (!asset) return;
    try {
      const candidate = (await import(asset.name)).F;
      if (candidate === store || !candidate?.getState?.().draftsByThreadKey || !candidate.subscribe) return;
      store = candidate;
      for (const undo of restore.splice(0)) undo();
      store.subscribe(publish); publish();
    } catch {}
  }
  document.addEventListener("irisrail:read-selection:v1", publish);
  for (const type of ["click", "keyup"]) document.addEventListener(type, afterInteraction, true);
  addEventListener("storage", event => { if (event.key === composerKey || event.key === null) publish(); });
  for (const type of ["popstate", "hashchange", "pageshow"]) addEventListener(type, publish);
  self.navigation?.addEventListener("currententrychange", publish);
  publish();
  void observeStore();
  if (document.readyState !== "complete") addEventListener("load", observeStore, { once: true });
  document.addEventListener("irisrail:open-draft:v1", event => {
    if (!document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    const route = composerRoute(location.href);
    if (!request?.projectId || route?.threadId !== request.threadId || route?.environmentId !== request.environmentId) return;
    const draft = Object.entries(state()?.draftThreadsByThreadKey ?? {}).find(([, item]) =>
      !item.promotedTo && item.projectId === request.projectId && item.environmentId === route.environmentId);
    if (!draft) return;
    event.preventDefault();
    const failed = () => document.dispatchEvent(new CustomEvent("irisrail:draft-failed:v1", { detail: event.detail }));
    try { Promise.resolve(self.__TSR_ROUTER__.navigate({ to: "/draft/$draftId", params: { draftId: draft[0] } })).catch(failed); }
    catch { failed(); }
  });
  document.addEventListener("irisrail:navigate:v1", event => {
    if (event.defaultPrevented || !document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let ref;
    try { ref = JSON.parse(event.detail); } catch { return; }
    if (!ref || ![ref.environmentId, ref.threadId].every(value => typeof value === "string" && value.length > 0)) return;
    event.preventDefault();
    void self.__TSR_ROUTER__.navigate({
      to: "/$environmentId/$threadId", params: { environmentId: ref.environmentId, threadId: ref.threadId }
    });
  });
}

return { startBridge };
})();
modules["packaging/edge/navigation-bridge.js"].startBridge();
})();
