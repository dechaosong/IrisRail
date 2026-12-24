import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createReleaseTracker, findPluginRelease, newerVersion, releaseVersion } from "../adapters/plugin-releases.mjs";
import { version } from "../version.mjs";
import { startDaemon } from "./daemon.mjs";
import { stateDir } from "./macos.mjs";

const exec = promisify(execFile);
const repository = "https://github.com/dechaosong/IrisRail.git";

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}
async function writeJson(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temp, JSON.stringify(value), { mode: 0o600 }); await rename(temp, path); }
  finally { await rm(temp, { force: true }); }
}
export async function desktopReleaseTracker(dir, changed, lookup = () => findPluginRelease({ publicRedirect: true })) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "plugin-updates.json");
  return createReleaseTracker({ saved: await readJson(file), save: value => writeJson(file, value), lookup, changed });
}

// Work in a new private directory. A published tag can update both the daemon
// and its prebuilt UI without touching the user's clone or invoking build hooks.
export async function stageRelease(directory, release, git = exec) {
  const { tag, version } = release;
  if (!releaseVersion(tag) || releaseVersion(tag) !== version) throw new Error("invalid_release");
  const stage = await mkdtemp(join(directory, "stage-"));
  const run = args => git("git", ["-c", "core.hooksPath=/dev/null", "-c", "transfer.fsckObjects=true", ...args], {
    cwd: stage, timeout: 90000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: stage, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https",
      ...Object.fromEntries(["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"].filter(key => process.env[key]).map(key => [key, process.env[key]])) }
  });
  try {
    await run(["init", "--quiet", "--template="]);
    await run(["fetch", "--quiet", "--depth=1", "--no-tags", repository, `refs/tags/${tag}`]);
    // Only this staging directory runs the desktop daemon. Other delivery channels,
    // screenshots and test fixtures stay in the source checkout.
    await run(["checkout", "--quiet", "FETCH_HEAD", "--", "package.json", "LICENSE", "bin", "src",
      "dist/ui-runtime.js", "dist/edge-mv3/navigation-bridge.js", "packaging/macos", "packaging/scriptable"]);
    const manifest = await readJson(join(stage, "package.json"));
    if (manifest?.name !== "irisrail" || manifest.version !== version) throw new Error("invalid_package");
    await rm(join(stage, ".git"), { recursive: true });
    return stage;
  } catch (error) { await rm(stage, { recursive: true, force: true }); throw error; }
}

export async function startManagedDaemon({ dir = stateDir, prepare = stageRelease, lookup, start = startDaemon, confirmMs = 15000, ...options } = {}) {
  const directory = join(dir, "releases"), activeFile = join(directory, "active.json");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const listeners = new Set(), changed = () => { for (const listener of listeners) listener(); };
  const tracker = await desktopReleaseTracker(dir, changed, lookup);
  const saved = await readJson(activeFile);
  let active = saved && newerVersion(saved.version, version) ? saved : null;
  let daemon, operation, install = null, stopped = false;
  const status = () => ({ ...tracker.status(), install });
  async function startVersion(record) {
    let run = start;
    if (record) {
      if (!/^stage-[\w-]+$/.test(record.folder) || !releaseVersion(record.version)) throw new Error("invalid_package");
      const root = join(directory, record.folder);
      const manifest = await readJson(join(root, "package.json"));
      if (manifest?.version !== record.version || manifest.name !== "irisrail") throw new Error("invalid_package");
      run = (await import(pathToFileURL(join(root, "src/desktop/daemon.mjs")))).startDaemon;
    }
    return run({ ...options, dir, updates });
  }
  async function apply(release, windowId) {
    let stage, switched = false;
    try {
      stage = await prepare(directory, release);
      if (stopped) return;
      const next = { version: release.version, folder: basename(stage) };
      install = { phase: "loading", version: next.version }; changed();
      await daemon.close(); switched = true;
      daemon = await startVersion(next);
      install = { phase: "verifying", version: next.version }; changed();
      const deadline = Date.now() + confirmMs;
      while (!stopped) {
        // The target may be between documents while its renderer reconnects.
        const loaded = await Promise.resolve().then(() => daemon.windowVersion(windowId)).catch(() => null);
        if (loaded === next.version) break;
        if (Date.now() >= deadline) throw new Error("window_version");
        await delay(200);
      }
      if (stopped) return;
      await writeJson(activeFile, next);
      const previous = active;
      active = next; stage = null;
      if (previous) await rm(join(directory, previous.folder), { recursive: true, force: true })
        .catch(error => console.error("Iris previous release cleanup:", error.code));
      return { phase: "done", version: next.version };
    } catch {
      if (switched && !stopped) { await daemon.close(); daemon = await startVersion(active); }
      return { phase: "failed", version: release.version, error: switched ? "activation" : "download" };
    } finally {
      if (stage) await rm(stage, { recursive: true, force: true });
    }
  }
  const updates = {
    status, listen(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async act(body, windowId) {
      if (body.action !== "apply") { await tracker.act(body); return status(); }
      const { release, error, checking } = tracker.status();
      if (!windowId || !release || checking || error || body.version !== release.version || !newerVersion(release.version, active?.version ?? version)) throw new Error("invalid_update_action");
      if (!operation) {
        install = { phase: "downloading", version: release.version }; changed();
        operation = apply(release, windowId).then(result => { if (result) install = result; }, error => {
          install = { phase: "failed", version: release.version, error: "recovery" };
          console.error("Iris could not restore the desktop service:", error.code ?? error.name);
        }).finally(() => { operation = null; changed(); });
      }
      return status();
    }
  };
  daemon = await startVersion(active);
  const due = () => daemon.status().enabled !== false && tracker.act({ action: "due" }).catch(error => console.error("Iris update check:", error.message));
  void due();
  const dailyTimer = setInterval(due, 60 * 60 * 1000); dailyTimer.unref();
  return { status: () => daemon.status(), async close() { stopped = true; clearInterval(dailyTimer); try { await operation; } finally { await daemon.close(); } } };
}
