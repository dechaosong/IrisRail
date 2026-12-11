import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
  const rejectedClean = await request({ clean: true });
  assert.equal(rejectedClean.status, 400);
  assert.equal((await rejectedClean.json()).error, "invalid_privacy_action");
  assert.equal(toggles.length, 0);
  assert.equal((await request()).status, 200);
  const enabled = await (await request({ blockTelemetry: true })).json();
  assert.equal(enabled.blockTelemetry, true);
  assert.equal(enabled.loopbackOnly, true);
  assert.equal(enabled.linkedEnvironmentsEnabled, true);
  assert.equal(Object.hasOwn(enabled, "databaseBytes"), false);
  assert.equal(Object.hasOwn(enabled, "deletedThreads"), false);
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

test("hostDatabase counts only active non-loopback external access grants read-only", async t => {
  const dir = await temporary(t), stateDir = await temporary(t);
  const file = join(stateDir, "statev2.sqlite");
  await sqlite(file, `
    CREATE TABLE auth_sessions (client_ip_address TEXT, expires_at TEXT, revoked_at TEXT);
    INSERT INTO auth_sessions VALUES ('127.0.0.1','2099-01-01',NULL),('::ffff:127.0.0.1','2099-01-01',NULL),
      ('192.0.2.44','2099-01-01',NULL),('192.0.2.45','2001-01-01',NULL),('192.0.2.46','2099-01-01','2001-01-01');
  `);
  const db = hostDatabase({ stateDir, exec: (program, args, options) => {
    assert.equal(program, "/usr/bin/sqlite3");
    assert.ok(args.includes("-readonly"));
    assert.equal(args.at(-2), file);
    return execute(program, args, options);
  } });
  assert.equal("clean" in db, false);
  assert.deepEqual(await db.inspect(), { externalPairs: 1 });
  const host = await createHostPrivacy({ dir, stateDir, origin: () => null, telemetry: async () => assert.fail(), changed: () => {},
    exec: (program, args, options) => { assert.equal(program, "/usr/bin/sqlite3"); assert.equal(args.at(-2), file); return execute(program, args, options); } });
  const stats = await host.status();
  assert.equal(stats.externalPairs, 1);
  assert.equal(Object.hasOwn(stats, "databaseBytes"), false);
  assert.equal(Object.hasOwn(stats, "deletedThreads"), false);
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
