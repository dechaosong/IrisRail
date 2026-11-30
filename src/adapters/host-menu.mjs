export const rowMenuEvents = {
  prepare: "irisrail:prepare-row-menu:v1", result: "irisrail:row-menu-result:v1"
};

export function findHostAsset(page, pattern, candidates = [
  ...page.performance.getEntriesByType("resource").map(entry => entry.name),
  ...Array.from(page.document.querySelectorAll("script[src], link[href]"), node => node.src || node.href)
]) {
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const url = new URL(raw, page.location.href);
      if (url.protocol === page.location.protocol && url.host === page.location.host && pattern.test(url.pathname)) return url.href;
    } catch {}
  }
  return null;
}

export function bindHostRowMenu(page, signal) {
  const document = page.document, icons = { branch: "git-branch", unread: "mail-open", export: "message-square" };
  const assetPattern = /\/assets\/toast-[\w-]+\.js$/;
  let preparing, restore, pending, expiry, resources;
  async function connect(candidates) {
    if (preparing || restore || signal.aborted) return;
    const asset = findHostAsset(page, assetPattern, candidates);
    if (!asset) return;
    preparing = true;
    try {
      const menu = (await import(asset)).S?.()?.contextMenu;
      if (!menu || typeof menu.show !== "function" || signal.aborted) return;
      const original = menu.show;
      async function show(items, ...args) {
        const request = pending;
        pending = null;
        if (!request) return original.call(this, items, ...args);
        const single = items.some(item => item.id === "rename") && items.some(item => item.id === "archive");
        const readOnly = items.some(item => item.id === "delete" && item.disabled);
        const additions = (single ? request.choices : []).filter(([name]) => Object.hasOwn(icons, name) &&
          (name !== "unread" || !items.some(item => item.id === "mark-unread")))
          .map(([name, label]) => ({ id: `irisrail-${name}`, label, icon: icons[name], ...(name === "branch" && readOnly && { disabled: true }) }));
        const result = await original.call(this, additions.length ? [...additions, ...items] : items, ...args);
        const selected = additions.find(item => item.id === result && !item.disabled);
        if (!signal.aborted) document.dispatchEvent(new page.CustomEvent(rowMenuEvents.result, {
          detail: JSON.stringify({ requestId: request.requestId, action: selected?.id.slice("irisrail-".length) })
        }));
        return selected ? null : result;
      }
      menu.show = show;
      restore = () => { if (menu.show === show) menu.show = original; };
      resources?.disconnect();
    } catch {} finally { preparing = false; }
  }
  document.addEventListener(rowMenuEvents.prepare, event => {
    if (!restore || event.defaultPrevented) return;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    if (!Array.isArray(request?.choices)) return;
    event.preventDefault();
    pending = request;
    page.clearTimeout(expiry);
    expiry = page.setTimeout(() => { pending = null; }, 0);
  }, { signal });
  if (page.PerformanceObserver) {
    resources = new page.PerformanceObserver(list => { void connect(list.getEntries().map(entry => entry.name)); });
    resources.observe({ type: "resource" });
  }
  signal.addEventListener("abort", () => {
    pending = null; page.clearTimeout(expiry); resources?.disconnect(); restore?.();
  }, { once: true });
  void connect();
}
