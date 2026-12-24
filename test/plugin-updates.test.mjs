import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createReleaseTracker, dayMs, findPluginRelease, newerVersion, releaseApi, releasePage } from "../src/adapters/plugin-releases.mjs";
import { stageRelease, startManagedDaemon } from "../src/desktop/plugin-updates.mjs";
import { version } from "../src/version.mjs";
import { temporary } from "./fixtures.mjs";

const target = "25.10.0", tag = `v${target}`, release = { tag, version: target, notes: "A fixture release" };
test("stable release discovery fixes the repository, rejects previews and distinguishes empty, unavailable and limited", async () => {
  const data = { tag_name: tag, body: release.notes, draft: false, prerelease: false };
  const lookup = (reply, publicRedirect = false) => findPluginRelease({ publicRedirect, fetcher: async (url, options) => {
    assert.equal(options.credentials, "omit"); assert.equal(options.referrerPolicy, "no-referrer");
    return reply(url, options);
  } });
  assert.deepEqual(await lookup(url => { assert.equal(url, releaseApi); return Response.json(data); }), { source: releaseApi, release });
  for (const patch of [{ tag_name: "v1.0.0-rc.1" }, { draft: true }, { prerelease: true }, { tag_name: "main" }]) {
    await assert.rejects(lookup(() => Response.json({ ...data, ...patch })), /invalid_release/);
  }
  const limited = () => new Response(null, { status: 403, headers: { "x-ratelimit-remaining": "0" } });
  await assert.rejects(lookup(limited), /rate_limit/);
  await assert.rejects(lookup(() => new Response(null, { status: 403 }), true), /HTTP 403/);
  await assert.rejects(lookup(() => new Response(null, { status: 404 })), /HTTP 404/);
  assert.equal((await lookup(url => url === releaseApi ? new Response(null, { status: 404 }) : Response.json([]))).release, null);
  const redirect = location => lookup((url, options) => {
    if (url === releaseApi) return limited();
    assert.equal(url, releasePage + "/latest"); assert.equal(options.redirect, "manual");
    return new Response(null, { status: 302, headers: { location } });
  }, true);
  assert.equal((await redirect(releasePage)).release, null);
  assert.deepEqual((await redirect(releasePage + "/tag/" + tag)).release, { ...release, notes: "" });
  await assert.rejects(redirect("https://example.com/tag/" + tag), /invalid_release/);
  assert.ok(newerVersion("v1.10.2", "1.9.23")); assert.ok(!newerVersion("1.9.23", "1.10.2"));
});

test("daily checks, manual retry and skip preferences share one result across concurrent calls and restarts", async () => {
  let now = dayMs, calls = 0, fail = false, saved;
  const gate = Promise.withResolvers();
  const build = () => createReleaseTracker({ saved, now: () => now, save: value => { saved = value; }, lookup: async () => {
    calls++; await gate.promise; if (fail) throw new Error("HTTP 503"); return { release, source: releaseApi };
  } });
  const tracker = build(), action = (action, fields) => tracker.act({ action, ...fields });
  const first = action("due"), second = action("check"); await action("daily", { enabled: false });
  gate.resolve(); await Promise.all([first, second]); assert.equal(calls, 1); assert.equal(saved.daily, false);
  await action("skip", { version: target, skipped: true }); now += 2 * dayMs;
  await build().act({ action: "due" }); assert.equal(calls, 1); assert.equal(saved.skipped, target);
  fail = true; await action("check"); assert.equal(saved.error, "HTTP 503"); assert.equal(saved.checkedAt, now);
  fail = false; await action("check"); assert.equal(saved.error, null);
  await action("daily", { enabled: true }); await action("due"); assert.equal(calls, 3);
  now += dayMs; await action("due"); assert.equal(calls, 4);
  const redirectFallback = createReleaseTracker({ saved, now: () => now + dayMs, save: value => { saved = value; },
    lookup: async () => ({ release: { tag, version: target, notes: "" }, source: releasePage + "/latest" }) });
  await redirectFallback.act({ action: "check" });
  assert.equal(saved.release.notes, release.notes);
});

test("desktop activation waits for the requesting window, rolls back on mismatch and persists a successful retry", async t => {
  const dir = await temporary(t), pointer = join(dir, "releases/active.json");
  let updates, prepares = 0, started = 0, closes = 0, loaded = "wrong", requested;
  const start = async options => { updates = options.updates; started++; return { close: async () => { closes++; }, status: () => ({ version }) }; };
  const prepare = async directory => {
    prepares++;
    const path = await mkdtemp(join(directory, "stage-")); await mkdir(join(path, "src/desktop"), { recursive: true });
    await writeFile(join(path, "package.json"), JSON.stringify({ name: "irisrail", version: target, type: "module" }));
    await writeFile(join(path, "src/desktop/daemon.mjs"), `export async function startDaemon(options) { return { close: async () => {}, status: () => ({ version: '${target}' }), windowVersion: options.readWindow }; }`);
    return path;
  };
  const options = { dir, start, prepare, lookup: async () => ({ release, source: releaseApi }), confirmMs: 40,
    readWindow: id => { requested = id; return loaded; } };
  let managed = await startManagedDaemon(options); t.after(() => managed.close());
  await updates.act({ action: "check" });
  const apply = value => updates.act({ action: "apply", version: value }, "fixture-window");
  await assert.rejects(apply("stale"), /invalid_update_action/);
  await assert.rejects(updates.act({ action: "apply", version: target }), /invalid_update_action/);
  await Promise.all([apply(target), apply(target)]);
  async function waitFor(phase) {
    for (let i = 0; i < 300 && updates.status().install?.phase !== phase; i++) await delay(10);
    assert.equal(updates.status().install?.phase, phase);
  }
  await waitFor("failed"); assert.equal(prepares, 1); assert.equal(started, 2); assert.equal(closes, 1);
  assert.equal(requested, "fixture-window"); await assert.rejects(readFile(pointer), { code: "ENOENT" });
  loaded = target; await apply(target); await waitFor("done");
  assert.equal(managed.status().version, target); assert.equal(JSON.parse(await readFile(pointer)).version, target);
  await managed.close(); managed = await startManagedDaemon(options); assert.equal(managed.status().version, target);
});

test("downloads accept only the discovered numeric tag and remove incomplete staging directories", async t => {
  const dir = await temporary(t);
  await assert.rejects(stageRelease(dir, { tag: "main", version: target }, assert.fail), /invalid_release/);
  const calls = [];
  await assert.rejects(stageRelease(dir, release, async (bin, args, options) => {
    calls.push(args); assert.equal(bin, "git"); assert.equal(options.env.GIT_ALLOW_PROTOCOL, "https");
    if (args.includes("fetch")) throw new Error("offline");
  }), /offline/);
  assert.deepEqual(calls[1].slice(-2), ["https://github.com/dechaosong/IrisRail.git", `refs/tags/${tag}`]);
  assert.deepEqual(await readdir(dir), []);
});

test("desktop staging checks out the service and its runtime assets only", async t => {
  const dir = await temporary(t);
  const stage = await stageRelease(dir, release, async (bin, args, { cwd }) => {
    if (args.includes("init")) await mkdir(join(cwd, ".git"));
    if (!args.includes("checkout")) return;
    const paths = args.slice(args.indexOf("--") + 1);
    for (const file of ["src", "bin", "package.json", "dist/ui-runtime.js", "dist/edge-mv3/navigation-bridge.js", "packaging/macos", "packaging/scriptable"]) {
      assert.ok(paths.includes(file));
    }
    assert.equal(paths.some(path => /^(docs|test|dist|dist\/edge-mv3|dist\/irisrail.user.js)$/.test(path)), false);
    await writeFile(join(cwd,"package.json"),JSON.stringify({name:"irisrail", version:target}));
  });
  assert.deepEqual(await readdir(stage), ["package.json"]);
});
