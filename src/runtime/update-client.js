import { createReleaseTracker, newerVersion } from "../adapters/plugin-releases.mjs";
import { version } from "../version.mjs";

const key = "irisrail.pluginUpdates.v1";
export function updateOffer(state) {
  const target = state?.release?.version;
  return !state?.error && newerVersion(target, version) && target !== state.skipped &&
    !["downloading", "loading", "verifying"].includes(state.install?.phase) ? target : null;
}

export function pluginUpdateClient(page, desktop, changed) {
  if (desktop || page.location.protocol === "t3code:") return {
    channel: "desktop", status: () => desktop?.status().daemon === "ready" ? desktop.status().pluginUpdates : null,
    async act(body) { const result = await desktop.request("plugin-updates", body); await desktop.wake?.(); return result; },
    start() {}, close() {}
  };
  const extension = globalThis.chrome?.runtime?.id && globalThis.chrome;
  let state, timer, closed = false;
  function publish(next) { if (!closed) { state = next; changed(); } }
  function read() { try { return JSON.parse(page.localStorage.getItem(key)); } catch { return null; } }
  function storage(event) { if (event.key === key || event.key === null) publish(read()); }
  function stored(changes, area) { if (area === "local" && changes[key]) publish(changes[key].newValue); }
  async function act(body) {
    let next;
    if (extension) {
      const reply = await extension.runtime.sendMessage({ ...body, type: key });
      if (!reply?.value) throw new Error("updates_unavailable");
      next = reply.value;
    } else {
      const run = () => createReleaseTracker({ saved: read(), save: value => page.localStorage.setItem(key, JSON.stringify(value)) }).act(body);
      next = page.navigator.locks ? await page.navigator.locks.request(key, run) : await run();
    }
    publish(next); return next;
  }
  const due = () => { void act({ action: "due" }).catch(() => publish({ ...state, error: "network" })); };
  const wake = () => { if (!page.document.hidden) due(); };
  return { channel: extension ? "edge" : "userscript", status: () => state, act,
    start() {
      if (extension) extension.storage.onChanged.addListener(stored);
      else { state = read(); page.addEventListener("storage", storage); }
      due(); timer = page.setInterval(due, 60 * 60 * 1000);
      page.document.addEventListener("visibilitychange", wake);
    }, close() {
      closed = true; page.clearInterval(timer); page.document.removeEventListener("visibilitychange", wake);
      if (extension) extension.storage.onChanged.removeListener(stored); else page.removeEventListener("storage", storage);
    } };
}
