import { composerRoute } from "./selection.mjs";

const assetPattern = /\/assets\/rightPanelStore-[\w-]+\.js$/;
const moduleSelector = 'script[type="module"][src], link[rel="modulepreload"][href], link[rel="preload"][as="script"][href]';
export const rightThreadEvents = {
  observe: "irisrail:observe-right-thread:v1", open: "irisrail:open-right-thread:v1",
  result: "irisrail:open-right-thread-result:v1", change: "irisrail:right-thread:v1", ready: "irisrail:right-thread-bridge:v1"
};

function isStore(candidate) {
  try {
    if (typeof candidate?.subscribe !== "function") return false;
    const state = candidate.getState?.();
    return typeof state?.openThread === "function" && !!state.byThreadKey;
  } catch { return false; }
}

export function rightPanelAccess(page, load = url => import(url)) {
  const document = page.document;
  let store, pending;
  function discover() {
    if (store) return Promise.resolve(store);
    if (pending) return pending;
    const names = [
      ...page.performance.getEntriesByType("resource").map(entry => entry.name),
      ...[...document.querySelectorAll(moduleSelector)].map(node => node.src ?? node.href)
    ];
    const assets = new Set();
    for (const name of names) {
      const url = new URL(name, page.location.href);
      if (url.protocol === page.location.protocol && url.host === page.location.host && assetPattern.test(url.pathname)) assets.add(url.href);
    }
    pending = Promise.allSettled([...assets].map(url => load(url))).then(results => {
      store = results.filter(result => result.status === "fulfilled").flatMap(result => Object.values(result.value)).find(isStore);
      return store;
    }).finally(() => { pending = null; });
    return pending;
  }
  function observe() {
    const listeners = new AbortController(), { signal } = listeners;
    let unsubscribe, resourceObserver, published;
    function publish(active) {
      const dataset = document.documentElement.dataset, value = active && JSON.stringify(active);
      published = value;
      if (dataset.irisrailRightThread === value) return;
      if (value === undefined) delete dataset.irisrailRightThread;
      else dataset.irisrailRightThread = value;
      document.dispatchEvent(new page.Event(rightThreadEvents.change));
    }
    function sync() {
      const route = composerRoute(page.location.href);
      const panel = route?.threadId && store?.getState().byThreadKey[`${route.environmentId}:${route.threadId}`];
      const surface = panel?.isOpen === true && panel.surfaces.find(item => item.id === panel.activeSurfaceId);
      publish(surface?.kind === "thread" ? {
        environmentId: route.environmentId, parentThreadId: route.threadId, childThreadId: surface.threadId
      } : undefined);
    }
    async function bind() {
      const found = await discover();
      if (signal.aborted || !found || unsubscribe) return;
      resourceObserver?.disconnect();
      unsubscribe = found.subscribe(sync);
      sync();
    }
    function routeChanged() { sync(); if (!unsubscribe) void bind(); }
    for (const type of ["popstate", "hashchange", "pageshow", "load"]) page.addEventListener(type, routeChanged, { signal });
    page.navigation?.addEventListener("currententrychange", routeChanged, { signal });
    if (page.PerformanceObserver) {
      resourceObserver = new page.PerformanceObserver(list => {
        if (list.getEntries().some(entry => assetPattern.test(new URL(entry.name).pathname))) void bind();
      });
      resourceObserver.observe({ type: "resource" });
    }
    routeChanged();
    return () => {
      listeners.abort();
      resourceObserver?.disconnect();
      unsubscribe?.();
      if (published !== undefined && document.documentElement.dataset.irisrailRightThread === published) publish(undefined);
    };
  }
  return { discover, observe };
}

export function rightThreadRequests({ discover, navigate, current }) {
  let latest = 0, tail = Promise.resolve();
  return {
    cancel() { latest++; },
    open({ environmentId, parentThreadId, childThreadId, fullWidth, panelOnly }) {
      const request = ++latest;
      const stale = () => request !== latest;
      // Let an in-flight native navigation settle before another request can change its destination.
      tail = tail.then(async () => {
        if (stale()) return "superseded";
        try {
          const store = fullWidth ? null : await discover();
          if (stale()) return "superseded";
          if (!store) {
            if (panelOnly) return "failed";
            await navigate({ environmentId, threadId: childThreadId }, false);
            return stale() ? "superseded" : fullWidth ? "main" : "fallback";
          }
          const parent = { environmentId, threadId: parentThreadId };
          const atParent = () => {
            const route = current();
            return route?.environmentId === environmentId && route?.threadId === parentThreadId;
          };
          if (!atParent()) await navigate(parent, true);
          if (stale()) return "superseded";
          if (!atParent()) return "failed";
          store.getState().openThread(parent, childThreadId);
          return "opened";
        } catch { return stale() ? "superseded" : "failed"; }
      });
      return tail;
    }
  };
}
