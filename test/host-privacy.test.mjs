import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { temporary } from "./fixtures.mjs";
import { createHostPrivacy, telemetryEnvironment } from "../src/desktop/host-privacy.mjs";
import { setPageTelemetryBlocked } from "../src/adapters/telemetry.mjs";
import { controlApi, revisions, windowCredentials, windowHeader } from "../src/desktop/control.mjs";
import { listenQuota } from "../src/quota/server.mjs";
import { launch } from "../src/desktop/macos.mjs";
import { hostDatabase } from "../src/desktop/host-database.mjs";

const execute = promisify(execFile);
const sqlite = async (path, sql) => (await execute("/usr/bin/sqlite3", ["-batch", "-bail", "-init", "/dev/null", path, sql])).stdout.trim();
const v2 = "orchestration_v2_";
const tables = ["projection_messages", "projection_turn_items", "turn_item_positions", "projection_run_attempts", "projection_nodes",
  "projection_plans", "projection_checkpoints", "projection_checkpoint_scopes", "projection_runtime_requests", "projection_subagents"]
  .map(table => v2 + table).concat("mcp_app_model_context", "projection_thread_messages", "projection_thread_sessions", "projection_thread_pull_requests");
const runs = v2 + "projection_runs", outbox = v2 + "effect_outbox", projection = v2 + "projection_threads";
const metadata = v2 + "projection_metadata";

test("host controls are window-authorized, preserve settings mode and restore only telemetry keys owned by IrisRail", async t => {
  const dir = await temporary(t), stateDir = await temporary(t);
  const path = join(stateDir, "settings.json");
  const original = { linkedEnvironmentsEnabled: true, enableProviderUpdateChecks: true, other: { retained: ["fixture"] } };
  await writeFile(path, JSON.stringify(original));
  await chmod(path, 0o640);
  const environment = new Map([["DO_NOT_TRACK", "0"], ["T3CODE_TELEMETRY_ENABLED", "true"]]);
  const toggles = [];
  const exec = async (file, args) => {
    assert.equal(file, "/bin/launchctl");
    const [operation, key, value] = args;
    if (operation === "getenv") return { stdout: environment.has(key) ? environment.get(key) + "\n" : "" };
    if (operation === "setenv") environment.set(key, value);
    else { assert.equal(operation, "unsetenv"); environment.delete(key); }
  };
  const revision = revisions(), keys = windowCredentials();
  t.after(keys.clear);
  const privacy = await createHostPrivacy({ dir, stateDir, origin: () => "http://127.0.0.1:4004",
    telemetry: async blocked => toggles.push(blocked), changed: revision.change, bind: async origin => new URL(origin).hostname === "127.0.0.1", exec });
  const controller = controlApi({ keys, revision, privacy });
  const http = await listenQuota({ port: 0, controller });
  t.after(() => { http.closeAllConnections(); return new Promise(resolve => http.close(resolve)); });
  const url = `http://127.0.0.1:${http.address().port}/v1/host-privacy`, key = keys.issue("main");
  const request = (body, headers = { [windowHeader]: key }) => fetch(url, { method: body ? "POST" : "GET", headers: {
    ...headers, ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
  assert.equal((await request({ blockTelemetry: true }, {})).status, 401);
  assert.equal((await request({ blockTelemetry: true }, { [windowHeader]: key, origin: "https://fixture.invalid" })).status, 403);
  assert.equal((await request({ blockTelemetry: true, clean: true })).status, 400);
  assert.equal(toggles.length, 0);
  assert.equal((await request()).status, 200);
  const enabled = await (await request({ blockTelemetry: true })).json();
  assert.equal(enabled.blockTelemetry, true);
  assert.equal(enabled.loopbackOnly, true);
  assert.equal(enabled.linkedEnvironmentsEnabled, true);
  assert.deepEqual(Object.fromEntries(environment), telemetryEnvironment);
  assert.equal(Object.hasOwn(enabled, "disableProviderUpdateChecks"), false);
  for (const previous of [false, true]) {
    const rejected = await request({ disableProviderUpdateChecks: previous });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, "invalid_privacy_action");
  }
  assert.equal(await readFile(path, "utf8"), JSON.stringify(original));
  assert.equal((await stat(path)).mode & 0o777, 0o640);
  const privacyFile = join(dir, "host-privacy.json");
  assert.equal((await stat(privacyFile)).mode & 0o777, 0o600);
  const resumed = await createHostPrivacy({ dir, stateDir, origin: () => null,
    telemetry: async blocked => toggles.push(blocked), changed: revision.change, exec });
  assert.equal(resumed.telemetry(), true);
  environment.set("T3CODE_TELEMETRY_ENABLED", "fixture externally changed");
  await resumed.update({ blockTelemetry: false }, () => true);
  assert.deepEqual(Object.fromEntries(environment), { DO_NOT_TRACK: "0", T3CODE_TELEMETRY_ENABLED: "fixture externally changed" });
  assert.deepEqual(toggles, [true, false]);
  await launch({ blockTelemetry: true, exec: async (program, args) => {
    assert.equal(program, "/usr/bin/open");
    const flags = Object.entries(telemetryEnvironment).flatMap(([key, value]) => ["--env", key + "=" + value]);
    assert.deepEqual(args.slice(2), [...flags, "--args", "--remote-debugging-port=0"]);
  } });
});

test("purge excludes live and running targets, counts residual conversations and backs up before compaction", async t => {
  const dir = await temporary(t), stateDir = await temporary(t);
  const file = join(stateDir, "statev2.sqlite");
  await sqlite(file, `
    PRAGMA journal_mode=WAL;
    CREATE TABLE ${projection} (thread_id TEXT PRIMARY KEY, deleted_at TEXT);
    CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT);
    INSERT INTO ${projection} VALUES ('dead','2026-01-01'),('live',NULL),('conflict',NULL),('own-active','2026-01-01'),('empty','2026-01-01');
    INSERT INTO projection_threads VALUES ('dead','2026-01-01'),('legacy','2026-01-01'),('live',NULL),('conflict','2026-01-01');
    CREATE TABLE ${metadata} (sequence INTEGER);
    INSERT INTO ${metadata} VALUES (991);
    CREATE TABLE ${runs} (thread_id TEXT, status TEXT);
    INSERT INTO ${runs} VALUES ('live','waiting'),('dead','completed'),('own-active','running');
    CREATE TABLE ${outbox} (thread_id TEXT, status TEXT);
    INSERT INTO ${outbox} VALUES ('dead','succeeded'),('dead','cancelled'),('dead','failed'),('live','succeeded');
    CREATE TABLE auth_sessions (client_ip_address TEXT, expires_at TEXT, revoked_at TEXT);
    INSERT INTO auth_sessions VALUES ('127.0.0.1','2099-01-01',NULL),('::ffff:127.0.0.1','2099-01-01',NULL),
      ('192.0.2.44','2099-01-01',NULL),('192.0.2.45','2001-01-01',NULL),('192.0.2.46','2099-01-01','2001-01-01');
    ${tables.map(table => `CREATE TABLE ${table} (thread_id TEXT, payload BLOB);
      INSERT INTO ${table} VALUES ('dead',randomblob(40000)),('legacy',randomblob(40000)),('live',randomblob(40)),
        ('own-active',randomblob(40)),('conflict',randomblob(40));`).join("\n")}
  `);
  const host = await createHostPrivacy({ dir, stateDir, origin: () => null, telemetry: async () => assert.fail(), changed: () => {},
    exec: (program, args, options) => { assert.equal(program, "/usr/bin/sqlite3"); assert.equal(args.at(-2), file); return execute(program, args, options); } });
  const stats = await host.status();
  assert.equal(stats.deletedThreads, 3);
  assert.equal(stats.externalPairs, 1);
  assert.ok(stats.databaseBytes > 1_000_000);
  const { cleanup, deletedThreads } = await host.update({ clean: true }, () => true);
  assert.ok(cleanup.compacted && cleanup.releasedBytes > 1_000_000);
  assert.equal(cleanup.removedThreads, 2);
  assert.equal(cleanup.removed, tables.length * 2 + 3);
  assert.equal(deletedThreads, 1);
  for (const table of tables) assert.equal(await sqlite(file, `SELECT thread_id FROM ${table} ORDER BY thread_id;`),
    "conflict\nlive\nown-active", table);
  assert.equal(await sqlite(file, `SELECT status FROM ${runs} ORDER BY thread_id;`), "waiting\nrunning");
  assert.equal(await sqlite(file, `SELECT status FROM ${outbox} ORDER BY thread_id;`), "failed\nsucceeded");
  assert.equal(await sqlite(file, `SELECT sequence FROM ${metadata};`), "991");
  assert.equal(await sqlite(file, "SELECT count(*) FROM projection_threads WHERE deleted_at IS NOT NULL;"), "3");
  const folder = join(dir, "backups"), [name] = await readdir(folder);
  assert.equal((await stat(join(folder, name))).mode & 0o777, 0o600);
  assert.equal(await sqlite("file:" + join(folder, name) + "?immutable=1", `SELECT count(*) FROM ${tables[0]};`), "5");
  await sqlite(file, `UPDATE ${runs} SET status='completed' WHERE thread_id='own-active';`);
  const retry = await host.update({ clean: true }, () => true);
  assert.equal(retry.deletedThreads, 0);
  assert.equal(retry.cleanup.removedThreads, 1);
  const empty = await host.update({ clean: true }, () => true);
  assert.equal(empty.deletedThreads, 0);
  assert.equal(empty.cleanup.removed, 0);
  const kept = await readdir(folder);
  assert.equal(kept.length, 2);
  assert.ok(!kept.includes(name));
});

test("a held WAL reader defers compaction after purge commits, and an idle retry reclaims space", async t => {
  const dir = await temporary(t), stateDir = await temporary(t), file = join(stateDir, "statev2.sqlite");
  await sqlite(file, `
    PRAGMA journal_mode=WAL;
    CREATE TABLE ${projection} (thread_id TEXT, deleted_at TEXT);
    INSERT INTO ${projection} VALUES ('dead','2026-01-01'),('live',NULL);
    CREATE TABLE ${runs} (thread_id TEXT, status TEXT);
    INSERT INTO ${runs} VALUES ('live','running');
    CREATE TABLE ${tables[0]} (thread_id TEXT, content BLOB);
    INSERT INTO ${tables[0]} VALUES ('dead',randomblob(520000)),('live','keep');
  `);
  const db = hostDatabase({ dir, stateDir, async exec(program, args, options) {
    assert.equal(program, "/usr/bin/sqlite3");
    assert.equal(args.at(-2), file);
    if (args.at(-1).includes("BEGIN IMMEDIATE")) assert.match(args.at(-1), /^PRAGMA secure_delete = ON;\s+BEGIN IMMEDIATE;/);
    // Exercise the real busy response without waiting for the production timeout.
    return execute(program, args.map(arg => arg === ".timeout 5000" ? ".timeout 50" : arg), options);
  } });
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    reader.exec("BEGIN;");
    const query = reader.prepare(`SELECT count(*) AS total FROM ${tables[0]};`);
    assert.equal(query.get().total, 2);
    const result = await db.clean();
    assert.equal(result.removed, 1);
    assert.equal(result.removedThreads, 1);
    assert.equal(result.compacted, false);
    assert.equal(result.deferredCompaction, true);
    assert.equal(result.compactionFailed, undefined);
    assert.equal((await db.inspect()).deletedThreads, 0);
    assert.equal(query.get().total, 2);
    assert.equal(await sqlite(file, `SELECT content FROM ${tables[0]};`), "keep");
  } finally {
    reader.close();
  }
  const retry = await db.clean();
  assert.equal(retry.removed, 0);
  assert.equal(retry.compacted, true);
  assert.equal(retry.deferredCompaction, false);
  assert.ok((await db.inspect()).databaseBytes < 520000);
});

test("page telemetry guard filters exact hosts, preserves other traffic and restores original functions", async () => {
  const requests = [];
  const fetch = async input => { requests.push(input); return "ok"; }, sendBeacon = url => { requests.push(url); return true; };
  const page = { fetch, navigator: { sendBeacon }, location: { href: "https://app.t3.codes/" } };
  setPageTelemetryBlocked(true, page);
  await assert.rejects(page.fetch(new Request("https://ingest.t3.codes/a")), /blocked/);
  assert.equal(page.navigator.sendBeacon("https://sub.ingest.t3.codes/b"), false);
  assert.equal(await page.fetch("https://not-ingest.t3.codes/a"), "ok");
  assert.equal(page.navigator.sendBeacon("https://ingest.t3.codes.fixture.invalid/a"), true);
  assert.equal(requests.length, 2);
  setPageTelemetryBlocked(false, page);
  assert.equal(page.fetch, fetch);
  assert.equal(page.navigator.sendBeacon, sendBeacon);
});
