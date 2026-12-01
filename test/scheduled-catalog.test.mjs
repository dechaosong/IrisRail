import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { sameOriginConnection } from "../src/adapters/connections.mjs";
import { scheduledTasksForThread } from "../src/adapters/scheduled-tasks.mjs";
import { controlApi, windowCredentials } from "../src/desktop/control.mjs";
import { createSession } from "../src/desktop/session.mjs";
import { desktopClient } from "../src/runtime/desktop-client.js";
import { next } from "./fixtures.mjs";

const environmentId = "test:env", threadId = "shared";
const rows = [
  { id: "first", title: "Not run yet", threadId: null, lastRunStatus: "never", prompt: "fixture prompt" },
  { id: "second", title: "Nightly", threadId }, { id: "third", title: "Nightly", threadId },
  { id: "fourth", title: "New thread per run", threadId: null, webhook: { url: "fixture URL" } }
];
const expected = rows.map(({ id, title, threadId }) => ({ environmentId, taskId: id, label: title, threadId }));

function host() {
  const frames = [], directory = { tasks: rows };
  let peer;
  class Socket {
    constructor() {
      peer = this;
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(text) {
      const frame = JSON.parse(text);
      frames.push(frame);
      if (frame.tag === "subscribeServerConfig") queueMicrotask(() => this.chunk(frame, { type: "snapshot", config: { providers: [] } }));
    }
    chunk(frame, value) { this.onmessage({ data: JSON.stringify({ _tag: "Chunk", requestId: frame.id, values: [value] }) }); }
    close() { this.readyState = 3; this.onclose(); }
  }
  async function fetcher(url) {
    if (url.pathname === "/.well-known/t3/environment") return Response.json({ environmentId, orchestrationProtocolVersion: 2 });
    assert.equal(url.pathname, "/api/auth/websocket-ticket");
    return Response.json({ ticket: "fixture" });
  }
  const subscriptions = () => frames.filter(frame => frame.tag === "scheduledTasks.subscribe");
  return { Socket, fetcher, frames, subscriptions, reply(value = directory) { peer.chunk(subscriptions().at(-1), value); } };
}

test("same-origin catalogue reads a fresh whole snapshot per opening and interrupts only its own stream", async t => {
  const fixture = host();
  const resolve = sameOriginConnection({ location: new URL("https://fixture.invalid"), WebSocket: fixture.Socket }, fixture.fetcher, () => {});
  t.after(resolve.close);
  const signal = new AbortController().signal;
  assert.equal(await resolve("foreign", signal), null);
  const link = await resolve(environmentId, signal);
  const first = link.listScheduledTasks(signal);
  await next();
  assert.deepEqual(fixture.subscriptions()[0].payload, {});
  fixture.reply();
  assert.deepEqual(await first, expected);
  assert.deepEqual(fixture.frames.filter(frame => frame._tag === "Interrupt").map(frame => frame.requestId), [fixture.subscriptions()[0].id]);

  const updated = link.listScheduledTasks(signal);
  await next();
  fixture.reply({ tasks: [] });
  assert.deepEqual(await updated, []);
  const abort = new AbortController();
  const cancelled = assert.rejects(link.listScheduledTasks(abort.signal), { name: "AbortError" });
  await next();
  abort.abort();
  await cancelled;
  assert.equal(fixture.frames.at(-1).requestId, fixture.subscriptions().at(-1).id);
  assert.equal(fixture.frames.at(-1)._tag, "Interrupt");
  fixture.reply();
  const invalid = assert.rejects(link.listScheduledTasks(signal), /未返回自动任务目录/);
  await next();
  fixture.reply({});
  await invalid;
});

test("related thread menu combines all matching bindings and this environment's active detail with current catalogue labels", () => {
  const ref = { environmentId, threadId };
  const frame = { ref, detail: { scheduledRuns: [
    { runId: "run", scheduledTaskId: "fourth" }, { runId: "old", scheduledTaskId: "deleted" }
  ] } };
  const tasks = [...expected, { ...expected[1], environmentId: "foreign" }];
  assert.deepEqual(scheduledTasksForThread(tasks, ref), expected.slice(1, 3));
  assert.deepEqual(scheduledTasksForThread(tasks, ref, frame), expected.slice(1));
  for (const other of [{ ...ref, environmentId: "foreign" }, { ...ref, threadId: "other" }]) {
    assert.deepEqual(scheduledTasksForThread(tasks, ref, { ...frame, ref: other }), expected.slice(1, 3));
  }
});

test("paired desktop window reads normalized tasks through its controller and session using the existing authenticated socket", async t => {
  const fixture = host();
  const session = createSession({ ...fixture, now: () => 0, stateDir: "/unused-fixture", settingsReader: async () => ({}),
    store: { get: () => ({ origin: "http://127.0.0.1:8765", environmentId, token: "fixture", expiresAt: 60000 }) } });
  t.after(session.close);
  await session.restore();
  await next();
  const keys = windowCredentials(), controller = controlApi({ keys, session });
  t.after(keys.clear);
  const status = { daemon: "ready", revision: 1, ...session.status() };
  const page = { location: { protocol: "t3code:" }, setTimeout, clearTimeout, async fetch(url, { headers, method, signal }) {
    const target = new URL(url);
    if (target.pathname === "/v1/changes") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    assert.equal(target.pathname, "/v1/scheduled-tasks");
    assert.equal(target.searchParams.get("environmentId"), environmentId);
    assert.equal(method, "GET");
    return controller({ url, method, headers: { ...headers, origin: "t3code://app" } },
      Object.assign(new EventEmitter(), { setHeader() {} }), (status, body) => new Response(body, { status }));
  } };
  const client = desktopClient(page, () => {});
  t.after(client.close);
  page[Symbol.for("irisrail.desktop.v2")]("http://127.0.0.1:8123", keys.issue("test-window"), status);
  assert.equal(client.connection("foreign"), null);
  await assert.rejects(session.listScheduledTasks("foreign"), /本机环境/);
  const result = client.connection(environmentId).listScheduledTasks();
  await next();
  fixture.reply();
  assert.deepEqual(await result, expected);
  assert.equal(fixture.subscriptions().length, 1);
  assert.equal(fixture.frames.at(-1)._tag, "Interrupt");
  const revoked = assert.rejects(client.connection(environmentId).listScheduledTasks(), { status: 401 });
  await next();
  keys.revoke("test-window");
  await revoked;
  assert.equal(fixture.frames.at(-1)._tag, "Interrupt");
  assert.equal(fixture.frames.at(-1).requestId, fixture.subscriptions().at(-1).id);
});
