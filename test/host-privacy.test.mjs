import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { temporary } from "./fixtures.mjs";
import { createHostPrivacy } from "../src/desktop/host-privacy.mjs";
import { controlApi, revisions, windowCredentials, windowHeader } from "../src/desktop/control.mjs";
import { listenQuota } from "../src/quota/server.mjs";
import { launch } from "../src/desktop/macos.mjs";
import { hostDatabase } from "../src/desktop/host-database.mjs";

const execute = promisify(execFile);
const sqlite = async (path, sql) => (await execute("/usr/bin/sqlite3", ["-batch", "-bail", "-init", "/dev/null", path, sql])).stdout.trim();

test("host controls only allow authorized reads and leave new installations alone", async t => {
  const dir = await temporary(t), stateDir = await temporary(t);
  const path = join(stateDir, "settings.json");
  const original = { linkedEnvironmentsEnabled: true, enableProviderUpdateChecks: true, other: { retained: ["fixture"] } };
  await writeFile(path, JSON.stringify(original));
  await chmod(path, 0o640);
  const revision = revisions(), keys = windowCredentials();
  t.after(keys.clear);
  const privacy = await createHostPrivacy({ dir, stateDir, origin: () => "http://127.0.0.1:4004",
    bind: async origin => new URL(origin).hostname === "127.0.0.1" });
  const controller = controlApi({ keys, revision, privacy });
  const http = await listenQuota({ port: 0, controller });
  t.after(() => { http.closeAllConnections(); return new Promise(resolve => http.close(resolve)); });
  const url = `http://127.0.0.1:${http.address().port}/v1/host-privacy`, key = keys.issue("main");
  const request = (body, headers = { [windowHeader]: key }) => fetch(url, { method: body ? "POST" : "GET", headers: {
    ...headers, ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
  assert.equal((await request({ blockTelemetry: true }, {})).status, 401);
  assert.equal((await request({ blockTelemetry: true }, { [windowHeader]: key, origin: "https://fixture.invalid" })).status, 403);
  assert.equal((await request({ blockTelemetry: true })).status, 405);
  assert.equal((await request({ clean: true })).status, 405);
  const enabled = await (await request()).json();
  assert.equal("blockTelemetry" in enabled, false);
  assert.equal(enabled.loopbackOnly, true);
  assert.equal(enabled.linkedEnvironmentsEnabled, true);
  assert.equal(Object.hasOwn(enabled, "databaseBytes"), false);
  assert.equal(Object.hasOwn(enabled, "deletedThreads"), false);
  assert.equal(Object.hasOwn(enabled, "disableProviderUpdateChecks"), false);
  assert.equal((await request({ disableProviderUpdateChecks: true })).status, 405);
  assert.equal(await readFile(path, "utf8"), JSON.stringify(original));
  assert.equal((await stat(path)).mode & 0o777, 0o640);
  await assert.rejects(stat(join(dir, "host-privacy.json")), { code: "ENOENT" });
  await launch({ exec: async (program, args) => {
    assert.equal(program, "/usr/bin/open");
    assert.deepEqual(args.slice(2), ["--args", "--remote-debugging-port=0"]);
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
  const host = await createHostPrivacy({ dir, stateDir, origin: () => null,
    exec: (program, args, options) => { assert.equal(program, "/usr/bin/sqlite3"); assert.equal(args.at(-2), file); return execute(program, args, options); } });
  const stats = await host.status();
  assert.equal(stats.externalPairs, 1);
  assert.equal(Object.hasOwn(stats, "databaseBytes"), false);
  assert.equal(Object.hasOwn(stats, "deletedThreads"), false);
});

async function legacyProfile(t) {
  const dir = await temporary(t), stateDir = await temporary(t);
  const legacy = join(dir, "host-privacy.json"), server = join(stateDir, "settings.json"), client = join(stateDir, "client-settings.json");
  const previous = { DO_NOT_TRACK: "0", T3CODE_TELEMETRY_ENABLED: null, T3CODE_OTEL_SDK_DISABLED: null };
  await writeFile(legacy, JSON.stringify({ blockTelemetry: true, previous }));
  const environment = new Map([["DO_NOT_TRACK", "1"], ["T3CODE_TELEMETRY_ENABLED", "false"], ["T3CODE_OTEL_SDK_DISABLED", "external"]]);
  const read = async path => JSON.parse(await readFile(path, "utf8"));
  async function exec(file, [op, key, value]) {
    if (file === "/usr/bin/plutil") return { stdout: "0.1.18\n" };
    assert.equal(file, "/bin/launchctl");
    const document = await read(client);
    assert.equal((document.settings ?? document).telemetryTier, "off");
    assert.equal((await read(server)).telemetryTier, "off");
    if (op === "getenv") return { stdout: environment.has(key) ? environment.get(key) + "\n" : "" };
    if (op === "setenv") environment.set(key, value);
    else { assert.equal(op, "unsetenv"); environment.delete(key); }
  }
  const start = (run = exec) => createHostPrivacy({ dir, stateDir, exec: run, origin: () => null });
  return { legacy, server, client, environment, read, start, exec };
}

test("migrate once, preserve explicit Off and unrelated settings, restore only unchanged overrides", async t => {
  const { legacy, server, client, environment, read, start } = await legacyProfile(t);
  const clientData = JSON.stringify({ telemetryTier: "off", telemetryTierUpdatedAt: "2026-11-30T10:00:00Z", language: "zh" });
  await writeFile(client, clientData);
  await writeFile(server, JSON.stringify({ telemetryTier: "full", telemetryTierUpdatedAt: "2026-10-30T10:00:00Z", other: [1] }));
  await chmod(server, 0o640);
  assert.equal((await start()).migrated, true);
  assert.equal(await readFile(client, "utf8"), clientData);
  assert.deepEqual(await read(server), { telemetryTier: "off", other: [1] });
  assert.equal((await stat(server)).mode & 0o777, 0o640);
  assert.deepEqual(Object.fromEntries(environment), { DO_NOT_TRACK: "0", T3CODE_OTEL_SDK_DISABLED: "external" });
  assert.deepEqual(await read(legacy), { blockTelemetry: false });
  await writeFile(server, '{"telemetryTier":"minimal"}');
  assert.equal((await start(() => assert.fail())).migrated, false);
  assert.equal((await read(server)).telemetryTier, "minimal");
});

test("old T3 or unreadable settings stop migration before touching launch overrides", async t => {
  const { legacy, server, client, read, start, environment } = await legacyProfile(t);
  await assert.rejects(start(async file => {
    assert.equal(file, "/usr/bin/plutil");
    return { stdout: "0.1.17" };
  }), /Update T3 Code/);
  await writeFile(client, "{bad");
  await assert.rejects(start(), SyntaxError);
  await assert.rejects(stat(server), { code: "ENOENT" });
  assert.equal(await readFile(client, "utf8"), "{bad");
  assert.equal((await read(legacy)).blockTelemetry, true);
  assert.equal(environment.get("DO_NOT_TRACK"), "1");
});

test("retry after partial launchctl cleanup without overriding an external edit", async t => {
  const { legacy, server, client, environment, read, start, exec } = await legacyProfile(t);
  await assert.rejects(start(async (file, args) => {
    if (args[0] === "unsetenv") throw Error("launchctl failed");
    return exec(file, args);
  }), /launchctl failed/);
  assert.equal((await read(legacy)).blockTelemetry, true);
  assert.equal(environment.get("DO_NOT_TRACK"), "0");
  environment.set("DO_NOT_TRACK", "custom");
  assert.equal((await start()).migrated, true);
  assert.deepEqual(Object.fromEntries(environment), { DO_NOT_TRACK: "custom", T3CODE_OTEL_SDK_DISABLED: "external" });
  for (const file of [server, client]) {
    assert.deepEqual(await read(file), { telemetryTier: "off" });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  }
});

test("older desktop settings keep their wrapper and migrate the tier T3 actually reads", async t => {
  const { server, client, read, start } = await legacyProfile(t);
  await writeFile(client, '{"settings":null}');
  await assert.rejects(start(), /host_file_unavailable/);
  await assert.rejects(stat(server), { code: "ENOENT" });
  await writeFile(client, '{"settings":{"timestampFormat":"12-hour"},"other":1}');
  await start();
  assert.deepEqual(await read(client), { settings: { timestampFormat: "12-hour", telemetryTier: "off" }, other: 1 });
});
