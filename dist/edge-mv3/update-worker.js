(() => {
"use strict";
const modules = Object.create(null);
modules["src/adapters/plugin-releases.mjs"] = (() => {
const releasePage = "https://github.com/dechaosong/IrisRail/releases";
const releaseApi = "https://api.github.com/repos/dechaosong/IrisRail/releases/latest";
const dayMs = 24 * 60 * 60 * 1000;
const stableTag = /^v?((?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8}))$/;

function releaseVersion(tag) {
  return typeof tag === "string" ? stableTag.exec(tag)?.[1] : undefined;
}

function newerVersion(candidate, installed) {
  if (!releaseVersion(candidate) || !releaseVersion(installed)) return false;
  const left = releaseVersion(candidate).split(".").map(Number), right = releaseVersion(installed).split(".").map(Number);
  const index = left.findIndex((part, i) => part !== right[i]);
  return index !== -1 && left[index] > right[index];
}

async function findPluginRelease({ fetcher = fetch, publicRedirect = false } = {}) {
  const options = { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000) };
  const response = await fetcher(releaseApi, { ...options, headers: { accept: "application/vnd.github+json" } });
  if (response.ok) {
    const data = await response.json(), version = releaseVersion(data.tag_name);
    if (!version || data.draft !== false || data.prerelease !== false) throw new Error("invalid_release");
    return { release: { tag: data.tag_name, version, notes: String(data.body ?? "").slice(0, 12000) }, source: releaseApi };
  }
  const limited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
  if (response.status !== 404 && !limited) throw new Error(`HTTP ${response.status}`);
  if (!publicRedirect) {
    if (limited) throw new Error("rate_limit");
    // The latest endpoint also returns 404 for a missing repository. The list
    // distinguishes a public repository with no stable release from that case.
    const list = await fetcher(releaseApi.replace("/latest", "?per_page=1"), options);
    if (!list.ok) throw new Error(`HTTP ${list.status}`);
    if (!Array.isArray(await list.json())) throw new Error("invalid_release");
    return { release: null, source: releaseApi };
  }
  const source = releasePage + "/latest";
  const web = await fetcher(source, { ...options, method: "HEAD", redirect: "manual" });
  const location = web.headers.get("location");
  if (![301, 302, 303, 307, 308].includes(web.status) || !location) throw new Error(`HTTP ${web.status}`);
  const target = new URL(location, source).href;
  if (target === releasePage) return { release: null, source };
  const tag = target.startsWith(releasePage + "/tag/") && target.slice((releasePage + "/tag/").length);
  const version = releaseVersion(tag);
  if (!version) throw new Error("invalid_release");
  return { release: { tag, version, notes: "" }, source };
}

function createReleaseTracker({ saved, save, lookup = findPluginRelease, now = Date.now, changed = () => {} }) {
  let state = { daily: true, skipped: null, checkedAt: null, release: null, error: null, ...saved };
  let checking, writes = Promise.resolve();
  const status = () => ({ ...state, checking: !!checking });
  function patch(fields) {
    const work = writes.then(async () => {
      const next = { ...state, ...fields };
      await save(next); state = next; changed();
    });
    writes = work.catch(() => {});
    return work;
  }
  async function check(due = false) {
    if (due && (!state.daily || (state.checkedAt !== null && now() - state.checkedAt < dayMs))) return status();
    if (!checking) {
      checking = Promise.resolve().then(async () => {
        let fields;
        try {
          const found = await lookup();
          const release = found.release && !found.release.notes && state.release?.tag === found.release.tag && state.release.notes
            ? { ...found.release, notes: state.release.notes } : found.release;
          fields = { ...found, release, error: null };
        }
        catch (error) { fields = { error: /^(?:rate_limit|invalid_release|HTTP \d{3})$/.test(error.message) ? error.message : "network" }; }
        await patch({ ...fields, checkedAt: now() });
      }).finally(() => { checking = null; changed(); });
      changed();
    }
    await checking; return status();
  }
  async function act(body) {
    if (body.action === "check" || body.action === "due") return check(body.action === "due");
    if (body.action === "daily" && typeof body.enabled === "boolean") await patch({ daily: body.enabled });
    else if (body.action === "skip" && state.release && body.version === state.release.version && typeof body.skipped === "boolean") {
      await patch({ skipped: body.skipped ? body.version : null });
    } else throw new Error("invalid_update_action");
    return status();
  }
  return { status, act };
}

return { releasePage, releaseApi, dayMs, releaseVersion, newerVersion, findPluginRelease, createReleaseTracker };
})();
modules["packaging/edge/update-worker.js"] = (() => {
const { createReleaseTracker } = modules["src/adapters/plugin-releases.mjs"];

function startUpdates() {
  const key = "irisrail.pluginUpdates.v1";
  let ready;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== key) return;
    ready ??= chrome.storage.local.get(key).then(data => createReleaseTracker({ saved: data[key], save: state => chrome.storage.local.set({ [key]: state }) }));
    ready.then(tracker => message.action === "status" ? tracker.status() : tracker.act(message))
      .then(value => reply({ value }), () => reply({ error: true }));
    return true;
  });
}

return { startUpdates };
})();
modules["packaging/edge/update-worker.js"].startUpdates();
})();
