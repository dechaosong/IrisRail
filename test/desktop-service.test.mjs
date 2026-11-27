import test from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { localRequest, startDaemon } from "../src/desktop/daemon.mjs";
import { windowHeader } from "../src/desktop/control.mjs";
import { createSession, parseLocalPair, scopes } from "../src/desktop/session.mjs";
import { bounded, next, quota, shell, temporary } from "./fixtures.mjs";

const origin = "http://127.0.0.1:31234";
const pairOutput = `Pairing URL: ${origin}/pair#token=fixture-bootstrap\n`;

function environment(t) {
  const descriptor = { environmentId: "a", orchestrationProtocolVersion: 2 };
  const grant = { token_type: "Bearer", access_token: "fixture-access", expires_in: 900,
    scope: "orchestration:read orchestration:operate diagnostics:read" };
  const store = { value: null, get() { return this.value; }, set(value) { this.value = structuredClone(value); } };
  const runPair = t.mock.fn(async () => pairOutput);
  const requests = [], frames = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    requests.push(url.pathname);
    if (url.pathname === "/.well-known/t3/environment") return Response.json(descriptor);
    if (url.pathname === "/oauth/token") {
      assert.equal(options.method, "POST");
      assert.equal(options.body.get("subject_token"), "fixture-bootstrap");
      assert.equal(options.body.get("scope"), "orchestration:read orchestration:operate diagnostics:read");
      return Response.json(grant);
    }
    assert.equal(options.headers.Authorization, `Bearer ${grant.access_token}`);
    assert.equal(options.headers["x-t3-orchestration-protocol"], "2");
    if (url.pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture-ticket" });
    if (url.pathname === "/api/orchestration/shell") return Response.json(shell());
    if (url.pathname === "/api/orchestration/threads/thread%3A1/bounded") return Response.json(bounded());
    assert.fail(`unexpected fixture path ${url.pathname}`);
  };
  class Socket {
    constructor(address) {
      const url = new URL(address);
      assert.equal(url.origin, origin.replace("http:", "ws:"));
      assert.equal(url.pathname, "/ws");
      assert.equal(url.searchParams.get("wsTicket"), "fixture-ticket");
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(text) {
      const frame = JSON.parse(text);
      if (frame._tag === "Ack") return;
      frames.push(frame);
      const subscription = frame.tag === "subscribeServerConfig";
      if (subscription) assert.deepEqual(frame.payload, { usageLimitSources: true });
      else assert.equal(frame.tag, "orchestration.dispatchCommand");
      const reply = subscription ? { _tag: "Chunk", values: [{ type: "snapshot", config: { providers: [{ instanceId: "demo-primary" }] } }] } :
        { _tag: "Exit", exit: { _tag: "Success", value: {} } };
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ requestId: frame.id, ...reply }) }));
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  let time = 0;
  return { options: { store, runPair, fetcher, Socket, now: () => time }, descriptor, grant, store, runPair, requests, frames,
    advance: ms => { time += ms; } };
}

test("concurrent session pair calls share one official exchange and keep commands scoped to the environment", async t => {
  const env = environment(t), gate = Promise.withResolvers();
  env.runPair.mock.mockImplementation(() => gate.promise);
  const session = createSession(env.options);
  t.after(session.close);
  const same = [session.pair(), session.pair("a")], different = assert.rejects(session.pair("other"), /不匹配/);
  assert.equal(env.runPair.mock.callCount(), 1);
  gate.resolve(pairOutput);
  assert.deepEqual(await Promise.all(same), ["a", "a"]);
  await different;
  await next();
  assert.deepEqual(session.status(), { connection: "connected", environmentId: "a" });
  assert.equal(await session.pair("a"), "a");
  assert.equal(env.requests.filter(path => path === "/oauth/token").length, 1);
  assert.equal(env.runPair.mock.callCount(), 1);
  const ref = { environmentId: "a", threadId: "thread:1" };
  const [first, second] = await Promise.all([session.view(ref), session.view(ref)]);
  assert.deepEqual(first, second);
  assert.equal(first.shell.threads[0].id, ref.threadId);
  assert.equal(first.detail.providerInstanceId, "demo-primary");
  assert.equal(env.requests.filter(path => path === "/api/orchestration/shell").length, 1);
  const command = { type: "thread.pin", threadId: ref.threadId, commandId: "fixture-command" };
  await assert.rejects(session.command({ environmentId: "other", command }), /本机环境/);
  await assert.rejects(session.view({ ...ref, environmentId: "other" }), /本机环境/);
  assert.deepEqual(await session.command({ environmentId: "a", command }), { ok: true });
  assert.deepEqual(env.frames.filter(frame => frame.tag === "orchestration.dispatchCommand").map(frame => frame.payload), [command]);
  await session.view(ref);
  assert.equal(env.requests.filter(path => path === "/api/orchestration/shell").length, 2);
  env.advance(900000);
  await assert.rejects(session.command({ environmentId: "a", command }), /本机环境/);
  const restarted = createSession(env.options);
  t.after(restarted.close);
  const count = env.requests.length;
  await restarted.restore();
  assert.deepEqual(restarted.status(), { connection: "reconnect", environmentId: null });
  assert.equal(env.requests.length, count);
});

test("pair accepts loopback bootstrap URLs and checks identity, protocol, scopes and expiry before saving", async t => {
  for (const host of ["localhost:1234", "127.0.0.1:1234", "[::1]:1234"]) {
    assert.deepEqual(parseLocalPair(`Pairing URL: http://${host}/pair#token=fixture`), { origin: `http://${host}`, code: "fixture" });
  }
  assert.deepEqual(
    parseLocalPair("Pairing with Demo Host (http://127.0.0.1:3773).\n\nPairing URL: http://192.0.2.15:3773/pair#token=lan-fixture\n"),
    { origin: "http://127.0.0.1:3773", code: "lan-fixture" }
  );
  assert.throws(() => parseLocalPair("Pairing with Demo Host (http://127.0.0.1:9999).\nPairing URL: http://192.0.2.15:3773/pair#token=lan-fixture\n"));
  for (const url of ["https://site.example/pair#token=test", "file:///pair#token=test", `${origin}/pair`, `${origin}/pair?token=test`,
    `${origin}/other#token=test`, "http://user@localhost/pair#token=test"]) assert.throws(() => parseLocalPair(`Pairing URL: ${url}`));
  for (const [field, value] of [["environmentId", "other"], ["orchestrationProtocolVersion", 1], ["token_type", "Other"],
    ["access_token", ""], ["scope", scopes.slice(0, 2).join(" ")], ["scope", `${scopes.join(" ")} extra`], ["expires_in", 0]]) {
    const env = environment(t), session = createSession(env.options);
    t.after(session.close);
    (Object.hasOwn(env.descriptor, field) ? env.descriptor : env.grant)[field] = value;
    await assert.rejects(session.pair("a"), /不匹配|无效/);
    assert.equal(env.store.value, null);
    assert.ok(!env.requests.includes("/api/auth/websocket-ticket"));
    assert.deepEqual(session.status(), { connection: "disconnected", environmentId: null });
  }
  const env = environment(t), session = createSession(env.options);
  t.after(session.close);
  env.runPair.mock.mockImplementationOnce(() => { throw new Error("fixture pair failed"); });
  await assert.rejects(session.pair(), /fixture pair failed/);
  assert.equal(await session.pair(), "a");
  assert.equal(env.runPair.mock.callCount(), 2);
});

function daemonOptions(dir, sessionOptions) {
  const unexpected = () => assert.fail("unexpected desktop operation");
  return { dir, port: 0, pollMs: 60000, sessionOptions, discover: async () => ({ targets: [] }), identity: unexpected,
    prompt: unexpected, reopen: unexpected, observeTargets: unexpected, follow: unexpected, fetchSource: unexpected };
}

test("two desktop windows and the CLI share pairing, then a restarted daemon restores the grant and source", { timeout: 10000 }, async t => {
  const dir = await temporary(t), env = environment(t), credentials = new Map();
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  env.runPair.mock.mockImplementation(() => { entered.resolve(); return gate.promise; });
  const source = "https://quota.example/work?account=fixture";
  const options = { ...daemonOptions(dir, env.options),
    discover: async () => ({ port: 1234, targets: [{ id: "left" }, { id: "right" }] }),
    follow: async ({ target, keys }) => {
      credentials.set(target.id, keys.issue(target.id));
      return { close() { keys.revoke(target.id); } };
    },
    fetchSource: async url => { assert.equal(url, source); return Response.json(quota()); } };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  function post(route, credential, body) {
    return fetch(`http://127.0.0.1:${daemon.port}/v1/${route}`, { method: "POST",
      headers: { origin: "t3code://app", [windowHeader]: credential, "content-type": "application/json" }, body: JSON.stringify(body) });
  }
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dir, "control.sock"))).mode & 0o777, 0o600);
  const left = credentials.get("left"), right = credentials.get("right");
  const paired = Promise.all([post("pair", left, { environmentId: "a" }), post("pair", right, { environmentId: "a" }), localRequest(dir, "pair")]);
  await entered.promise;
  assert.equal((await localRequest(dir, "status")).windows, 2);
  gate.resolve(pairOutput);
  const [first, second, local] = await paired;
  for (const reply of [first, second]) { assert.equal(reply.status, 200); assert.deepEqual(await reply.json(), { environmentId: "a" }); }
  assert.equal(local.environmentId, "a");
  assert.equal(env.runPair.mock.callCount(), 1);
  const saved = await post("source", right, { url: source });
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).source, { state: "ready", origin: "https://quota.example" });
  await assert.rejects(startDaemon(options), /已在运行/);
  await assert.rejects(localRequest(dir, "other"), /未知本机操作/);
  await daemon.close();
  daemon = await startDaemon(options);
  await next();
  const status = await localRequest(dir, "status");
  assert.deepEqual([status.version, status.desktop, status.connection, status.environmentId, status.windows], ["0.2.0", "connected", "connected", "a", 2]);
  assert.deepEqual(status.source, { state: "configured", origin: "https://quota.example" });
  assert.doesNotMatch(JSON.stringify(status), /fixture-access|fixture-bootstrap|account=fixture/);
  assert.equal((await post("pair", left, {})).status, 401);
  assert.equal((await post("source", right, { url: "" })).status, 401);
  const restored = await post("view", credentials.get("right"), { environmentId: "a", threadId: "thread:1" });
  assert.equal(restored.status, 200);
  assert.deepEqual((await restored.json()).custom[0].quotaAccounts, quota().accounts);
  assert.equal(env.runPair.mock.callCount(), 1);
  assert.equal(env.requests.filter(path => path === "/oauth/token").length, 1);
});

test("daemon remembers a declined Dock prompt across restart and recognizes a new process", async t => {
  const dir = await temporary(t), env = environment(t);
  let processId = "7|first";
  const prompt = t.mock.fn(async () => false), reopen = t.mock.fn(async () => {});
  const options = { ...daemonOptions(dir, env.options), discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); },
    identity: () => processId, prompt, reopen };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  assert.equal(daemon.status().desktop, "dock");
  await daemon.tick();
  assert.equal(prompt.mock.callCount(), 1);
  assert.equal(reopen.mock.callCount(), 0);
  await daemon.close();
  daemon = await startDaemon(options);
  assert.equal(prompt.mock.callCount(), 1);
  processId = "7|new-start";
  prompt.mock.mockImplementation(async () => true);
  await daemon.tick();
  await next();
  assert.equal(prompt.mock.callCount(), 2);
  assert.deepEqual(reopen.mock.calls[0].arguments, [processId]);
  assert.equal(env.runPair.mock.callCount(), 0);
});
