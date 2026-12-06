import { tabSelector, chipSelector, fileTargetSelector, localRequest, localResult, webUrl } from "./local-html-client.mjs";

const externalId = "irisrail-open-external";
const nativeMenuIds = {
  link: ["copy-link"], browser: ["duplicate", "close"], fileTab: ["copy-path", "close"], chip: ["copy-full"]
};
const htmlPath = value => typeof value === "string" && /\.html?$/i.test(value) &&
  (!/^[a-z][\w+.-]*:/i.test(value) || /^[a-z]:[\\/]/i.test(value));

// T3 exposes the tab's surface, URL and file-chip resolver as React props.
// The DOM pointer can still reference the previous render. Follow the committed
// tree back down to the clicked element so a background tab uses its latest URL.
function componentProps(node) {
  const key = Object.keys(node).find(key => key.startsWith("__reactFiber$"));
  let fiber = node[key];
  const path = [], props = [];
  while (fiber?.return) { path.push(fiber); fiber = fiber.return; }
  let current = fiber?.stateNode?.current;
  if (!current) return [];
  for (const child of path.reverse()) {
    current = current.child;
    while (current && current !== child && current !== child.alternate) current = current.sibling;
    if (!current) return [];
    if (current.memoizedProps) props.push(current.memoizedProps);
  }
  return props.reverse();
}

function targetOf(node) {
  const tab = node.closest?.(tabSelector);
  if (tab) {
    const props = componentProps(tab);
    const item = props.find(p => p.surface && Object.hasOwn(p, "previewUrl"));
    if (item?.surface.kind === "preview") {
      const url = webUrl(item.previewUrl);
      return url ? { kind: "browser", url, environmentId: item.environmentId } : null;
    }
    if (item?.surface.kind !== "file" || item.surface.attachment || !htmlPath(item.surface.relativePath)) return null;
    const content = props.find(p => Array.isArray(p.surfaces) && p.children?.props?.threadRef)?.children.props;
    if (content?.threadRef.environmentId !== item.environmentId || !content?.threadRef.threadId) return null;
    return { kind: "fileTab", path: item.surface.relativePath, ref: content.threadRef, cwd: content.files?.workspaceRoot };
  }
  const chip = node.closest?.(chipSelector);
  if (chip) {
    const props = componentProps(chip);
    const file = props.find(p => typeof p.resolveDragPath === "function" && p.threadRef);
    if (!file || !htmlPath(file.iconPath)) return null;
    return { kind: "chip", ref: file.threadRef, resolvePath: file.resolveDragPath, cwd: props.find(p => typeof p.cwd === "string")?.cwd };
  }
  const href = node.closest?.(".chat-markdown a[href]")?.getAttribute("href");
  const url = webUrl(href?.startsWith("//") ? `https:${href}` : href);
  return url ? { kind: "link", url } : null;
}

// Stable desktop builds assign different public chunk names and export aliases.
// The released-host regression exercises each binding against the actual client.
const assetBindings = {
  "toast-CuwWVZD5.js": {
    runtime: "utils-BRWZdN09.js", execute: "Ff", registry: "Lu", assets: "themePalette-DTJWzGRC.js", environment: "Y",
    session: "session-D7Do7xzi.js", media: "mediaReference-DyPqma_R.js", fileReference: "t"
  },
  "presentation-q1oCasyZ.js": {
    runtime: "button-Dbe1jNP_.js", execute: "Op", registry: "Vd", assets: "themePalette-DE4vnCrk.js", environment: "Q",
    session: "session-CdZ1Dp8V.js", media: "issuePresentation-B5GmOMfm.js", fileReference: "Uu"
  }
};

export async function htmlAssetUrl(target, hostAsset, load = url => import(url)) {
  const path = target.resolvePath ? await target.resolvePath() : target.path;
  if (!htmlPath(path) || !target.ref?.environmentId || !target.ref.threadId) throw Error("Invalid HTML target");
  const binding = assetBindings[new URL(hostAsset).pathname.split("/").at(-1)];
  if (!binding) throw Error("Unsupported T3 file interface");
  const [runtime, assets, session, media] = await Promise.all([
    binding.runtime, binding.assets, binding.session, binding.media
  ].map(name => load(new URL(name, hostAsset).href)));
  const { environmentId, threadId } = target.ref;
  const base = webUrl(session.s(environmentId)?.httpBaseUrl);
  if (!base) throw Error("Environment is unavailable");
  const absolute = /^(?:[\/~]|[a-z]:[\\/])/i.test(path);
  const workspace = !absolute || media[binding.fileReference](path, target.cwd).relativePath !== undefined;
  const resource = { _tag: workspace ? "workspace-file" : "media-file", threadId, path };
  const atom = assets[binding.environment].createUrl({ environmentId, input: { resource } });
  const result = await runtime[binding.execute](runtime[binding.registry], atom, { label: "Open HTML in external browser", refresh: true });
  const relative = result?._tag === "Success" && result.value.relativeUrl;
  const url = typeof relative === "string" && relative.startsWith("/api/assets/") && URL.parse(relative, base);
  if (!url || url.origin !== new URL(base).origin || !url.pathname.startsWith("/api/assets/")) throw Error("Invalid asset URL");
  return url.href;
}

async function tryLocalHtml(page, element, url, environmentId, signal) {
  const address = new URL(url);
  if (!environmentId || !/^\/api\/assets\/[^/]+\/[^/]+\.html?$/i.test(address.pathname) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname) || signal.aborted) return false;
  let hostId;
  try { hostId = await page.desktopBridge.getHostEnvironmentId?.(); } catch { return false; }
  if (hostId !== environmentId) return false;
  const id = page.crypto.randomUUID();
  const listeners = new AbortController(), timeout = AbortSignal.timeout(20000);
  const lifetime = AbortSignal.any([signal, timeout]);
  try {
    return await new Promise((resolve, reject) => {
      const failed = () => reject(Error("Local HTML open failed"));
      if (lifetime.aborted) return failed();
      lifetime.addEventListener("abort", failed, { signal: listeners.signal });
      page.document.addEventListener(localResult, event => {
        let result;
        try { result = JSON.parse(event.detail); } catch { return; }
        if (result?.id !== id) return;
        if (result.status === "failed") failed(); else resolve(result.status === "opened");
      }, { signal: listeners.signal });
      if (element.dispatchEvent(new page.CustomEvent(localRequest, { bubbles: true, cancelable: true,
        detail: JSON.stringify({ id, url, environmentId }) }))) resolve(false);
    });
  } finally { listeners.abort(); }
}

export function externalBrowserMenus(page, signal, hostAsset, resolveAsset = htmlAssetUrl) {
  const document = page.document;
  const label = () => document.querySelector("body > #irisrail-root:not([data-paused])")?.dataset.externalBrowserLabel;
  let pending;
  document.addEventListener("contextmenu", event => {
    pending = null;
    if (!event.isTrusted || !label() || typeof page.desktopBridge?.openExternal !== "function") return;
    const target = targetOf(event.target);
    if (!target) return;
    target.element = event.target.closest(fileTargetSelector);
    pending = target;
    // All three native handlers call contextMenu.show during this event dispatch.
    page.setTimeout(() => { if (pending === target) pending = null; }, 0);
  }, { capture: true, signal });
  return function extend(items) {
    const target = pending;
    pending = null;
    if (!target || !Array.isArray(items)) return null;
    const text = label();
    if (!text) return null;
    const has = id => items.some(item => item.id === id);
    const nativeLink = target.kind === "link" && has("open-external");
    const required = nativeMenuIds[target.kind];
    if (!required.every(has)) return null;
    const id = nativeLink ? "open-external" : externalId;
    const anchor = items.findIndex(item => ["open-in-browser", "open-in-preview", "copy-path", "duplicate"].includes(item.id));
    const choices = nativeLink ? items.map(item => item.id === id ? { ...item, label: text } : item) :
      items.toSpliced(anchor + 1, 0, { id, label: text });
    async function open() {
      if (signal.aborted || !label()) return;
      try {
        const url = webUrl(target.url ?? await resolveAsset(target, hostAsset));
        if (!url) throw Error("Invalid URL");
        if (signal.aborted || !label()) return;
        if (target.element && await tryLocalHtml(page, target.element, url, target.ref?.environmentId ?? target.environmentId, signal)) return;
        if (signal.aborted || !label()) return;
        if (!await page.desktopBridge.openExternal(url)) throw Error("External open failed");
      } catch {
        if (!signal.aborted) document.dispatchEvent(new page.Event("irisrail:external-browser-failed:v1"));
      }
    }
    return { id, items: choices, open };
  };
}
