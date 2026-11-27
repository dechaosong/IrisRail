import test from "node:test";
import assert from "node:assert/strict";
import { createSnapshotTracker, databaseName, readCache, httpReader } from "../src/adapters/snapshots.mjs";
import { pairOrigin, pairConnection, sameOriginConnection } from "../src/adapters/connections.mjs";
import { bounded, shell, sample, next } from "./fixtures.mjs";

const ref = { environmentId: "a", threadId: "thread:1" };
const records = {
  shell: { schemaVersion: 3, environmentId: "a", snapshot: shell() },
  thread: { schemaVersion: 5, ...ref, snapshot: bounded() },
  "server-config": { schemaVersion: 1, environmentId: "a", config: { providers: [{ instanceId: "one", unrelated: "discard" }] } }
};

function factory(values = records, options = {}) {
  const reads = [], opens = [];
  let closed = false, aborted = false;
  const resultRequest = result => {
    const request = { result };
    queueMicrotask(() => request.onsuccess());
    return request;
  };
  const db = {
    version: options.version ?? 5, objectStoreNames: { contains: key => Object.hasOwn(values, key) },
    transaction(stores, mode) {
      assert.equal(mode, "readonly");
      assert.ok(stores.every(name => Object.hasOwn(records, name)));
      return { objectStore: store => ({ get(key) {
        reads.push([store, key]);
        return resultRequest(JSON.stringify(values[store]));
      } }) };
    },
    close() { closed = true; }
  };
  return {
    reads, opens, closed: () => closed, aborted: () => aborted,
    databases: async () => options.databases ?? [{ name: databaseName, version: db.version }],
    open(name) {
      opens.push(name);
      if (options.lost) {
        const request = { error: new Error("deleted"), transaction: { abort() { aborted = true; queueMicrotask(() => request.onerror()); } } };
        queueMicrotask(() => request.onupgradeneeded());
        return request;
      }
      return resultRequest(db);
    }
  };
}

test("IDB only opens an existing v5 and never creates a database after a race", async () => {
  for (const options of [{ databases: [] }, { version: 4 }, { version: 6 }]) {
    const db = factory(records, options);
    assert.deepEqual(await readCache(ref, db), {});
    assert.deepEqual(db.opens, []);
  }
  const db = factory(records, { lost: true });
  await assert.rejects(readCache(ref, db));
  assert.ok(db.aborted());
  assert.deepEqual(await readCache(ref, {}), {});
});

test("IDB v5 reads precisely scoped keys, enforces record versions and discards unrelated data", async () => {
  const good = factory();
  const frame = await readCache(ref, good);
  assert.equal(frame.shell.threads[0].id, ref.threadId);
  assert.equal(frame.detail.providerInstanceId, "demo-primary");
  assert.deepEqual(frame.config.providers[0], { instanceId: "one", usageLimits: { windows: [] } });
  assert.deepEqual(good.reads, [["shell", "a"], ["thread", "a:thread:1"], ["server-config", "a"]]);
  assert.ok(good.closed());
  for (const store of Object.keys(records)) {
    const result = await readCache(ref, factory({ [store]: { ...records[store], schemaVersion: 99 } }));
    assert.deepEqual(result, {});
  }
  assert.deepEqual(await readCache(ref, factory({ thread: { ...records.thread, threadId: "another" } })), {});
  assert.deepEqual(await readCache(ref, factory({ shell: { ...records.shell, environmentId: "other" } })), {});
});

test("hot attachment publishes a cached baseline before independent live shell and bounded responses", async () => {
  const frames = [], shellGate = Promise.withResolvers(), detailGate = Promise.withResolvers();
  const tracker = createSnapshotTracker({ cache: () => readCache(ref, factory()), publish: state => frames.push(state),
    connectionFor: () => ({ environmentId: "a", shell: () => shellGate.promise, detail: () => detailGate.promise }) });
  const pending = tracker.select(ref);
  await next();
  assert.equal(frames[0].shellSource, "cached");
  assert.equal(frames.at(-1).detailSource, "cached");
  assert.equal(frames.at(-1).shellSource, "cached");
  detailGate.resolve(bounded());
  await next();
  assert.equal(frames.at(-1).detailSource, "live");
  assert.equal(frames.at(-1).shellSource, "cached");
  shellGate.resolve(shell(sample("new")));
  await pending;
  assert.equal(frames.at(-1).shell.threads[0].id, "new");
  assert.equal(frames.at(-1).shellSource, "live");
  tracker.stop();
});

test("A → B late cache, HTTP and stream messages cannot cross environments or threads", async () => {
  const delayedA = Promise.withResolvers(), delayedCache = Promise.withResolvers(), states = [];
  let oldEvent;
  const tracker = createSnapshotTracker({
    cache: target => target.threadId === "slow-cache" ? delayedCache.promise : {},
    connectionFor: id => ({
      environmentId: id, shell: async () => shell(), detail: name => id === "a" ? delayedA.promise : bounded(name),
      subscribe(sequence, onEvent) { if (id === "a") oldEvent = onEvent; return () => {}; }
    }),
    publish: frame => states.push(frame)
  });
  const first = tracker.select(ref);
  await next();
  const second = tracker.select({ environmentId: "a", threadId: "slow-cache" });
  await tracker.select({ environmentId: "b", threadId: "thread:1" });
  const count = states.length;
  delayedCache.resolve({ detail: { providerInstanceId: "wrong" } });
  delayedA.resolve(bounded());
  oldEvent({ kind: "snapshot", snapshot: shell(sample("wrong")) });
  await Promise.all([first, second]);
  assert.equal(states.length, count);
  assert.deepEqual(states.at(-1).ref, { environmentId: "b", threadId: "thread:1" });
  tracker.stop();
});

test("resumable waits for synchronization; replay applies only newer rows; gaps force full reload and resubscription", async () => {
  const callbacks = [], queries = [], frames = [];
  const cached = { ...await readCache(ref, factory()), origin: { serverVersion: "1", databaseMigration: 9, snapshotAt: Date.now(), omitIdleSubagents: false, omitOlderSettled: false } };
  const tracker = createSnapshotTracker({
    cache: () => cached, publish: frame => frames.push(frame),
    connectionFor: () => ({
      environmentId: "a", version: "1", migration: 9, detail: async () => bounded(),
      shell: async query => { queries.push(query.toString()); return query.has("resumeFrom") ? { resumable: true } : shell(sample("restored"), 20); },
      subscribe(sequence, receive) { callbacks.push({ sequence, receive }); return () => {}; }
    })
  });
  await tracker.select(ref);
  assert.equal(frames.at(-1).shellSource, "cached");
  assert.equal(callbacks[0].sequence, 3);
  const send = callbacks[0].receive;
  send({ kind: "thread.updated", location: "active", sequence: 4, thread: sample("other") });
  send({ kind: "thread.removed", sequence: 3, threadId: "other" });
  assert.equal(frames.at(-1).shell.threads.length, 2);
  send({ kind: "synchronized" });
  assert.equal(frames.at(-1).shellSource, "live");
  send({ kind: "thread.updated", location: "archive", sequence: 5, thread: sample("other") });
  assert.equal(frames.at(-1).shell.threads.length, 1);
  send({ kind: "snapshot-required" });
  await next();
  assert.deepEqual(queries, ["resumeFrom=3", ""]);
  assert.equal(callbacks[1].sequence, 20);
  send({ kind: "snapshot", snapshot: shell(sample("too late"), 2) });
  assert.equal(frames.at(-1).shell.threads[0].id, "restored");
  tracker.stop();
});

test("HTTP readers send protocol 2, escape IDs and do not use another environment's cookie session", async () => {
  const calls = [];
  const get = async (url, init) => {
    calls.push([new URL(url), init]);
    return Response.json({ environmentId: "a", orchestrationProtocolVersion: 2 });
  };
  const resolve = sameOriginConnection({ location: new URL("https://t3.example") }, get);
  assert.equal(await resolve("b", new AbortController().signal), null);
  const reader = await resolve("a", new AbortController().signal);
  await reader.shell(new URLSearchParams());
  await reader.detail("a:b/c");
  assert.equal(calls.at(-1)[0].pathname, "/api/orchestration/threads/a%3Ab%2Fc/bounded");
  assert.ok(calls.every(([, init]) => init.redirect === "error" && init.credentials === "same-origin" && init.headers["x-t3-orchestration-protocol"] === "2"));
  const local = sameOriginConnection({ location: new URL("t3code://app/") }, get);
  assert.equal(await local("a"), null);
  await assert.rejects(httpReader("https://t3.example", async () => new Response("", { status: 403 })).detail("a"), /403/);
});

test("a resumable-only HTTP response cannot replace a full snapshot without a replay stream", async () => {
  let count = 0;
  const frames = [];
  const tracker = createSnapshotTracker({ cache: () => ({}), publish: frame => frames.push(frame),
    connectionFor: () => ({ environmentId: "a", detail: async () => bounded(), shell: async () => {
      count++;
      return count === 1 ? { resumable: true } : shell();
    } }) });
  await tracker.select(ref);
  assert.equal(count, 2);
  assert.equal(frames.at(-1).shellSource, "live");
  tracker.stop();
});

test("incompatible bounded snapshots and a failed refresh retain the correctly scoped cached frame", async () => {
  const frames = [];
  const tracker = createSnapshotTracker({ cache: () => readCache(ref, factory()), publish: frame => frames.push(frame),
    connectionFor: () => ({ environmentId: "a", shell: async () => shell(), detail: async () => bounded("not-the-open-thread") }) });
  await tracker.select(ref);
  assert.equal(frames.at(-1).detailSource, "cached");
  assert.match(frames.at(-1).error, /不匹配/);
  tracker.stop();
});

test("pairing checks the exact environment and scopes and opens its own ticketed RPC connection", async () => {
  const calls = [], messages = [];
  class Socket {
    readyState = 1;
    constructor(url) { this.url = new URL(url); queueMicrotask(() => this.onopen()); }
    send(text) { const item = JSON.parse(text); messages.push([this.url, item]); queueMicrotask(() => this.onmessage({
      data: JSON.stringify({ _tag: "Exit", requestId: item.id, exit: { _tag: "Success", value: { sequence: 12 } } })
    })); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const fetcher = async (address, init) => {
    const url = new URL(address);
    calls.push([url.pathname, init]);
    if (url.pathname.includes(".well-known")) return Response.json({ environmentId: "a", orchestrationProtocolVersion: 2 });
    if (url.pathname === "/oauth/token") return Response.json({ token_type: "Bearer", access_token: "synthetic", scope: "orchestration:read orchestration:operate" });
    if (url.pathname.includes("ticket")) return Response.json({ ticket: "synthetic-ticket" });
    return Response.json(shell());
  };
  const options = { origin: "https://t3.example", environmentId: "a", code: "synthetic-code", fetcher, Socket };
  await assert.rejects(pairConnection({ ...options, environmentId: "b" }), /不匹配/);
  assert.equal(calls.length, 1);
  const connection = await pairConnection(options);
  await connection.shell(new URLSearchParams());
  assert.deepEqual(await connection.dispatch({ type: "thread.archive", commandId: "demo", threadId: "1" }), { sequence: 12 });
  const [address, envelope] = messages[0];
  assert.equal(address.protocol, "wss:");
  assert.equal(address.searchParams.get("wsTicket"), "synthetic-ticket");
  assert.equal(envelope.tag, "orchestration.dispatchCommand");
  assert.equal(calls.find(([path]) => path === "/oauth/token")[1].body.get("scope"), "orchestration:read orchestration:operate");
  assert.ok(calls.every(([, init]) => init.credentials === "omit" && init.redirect === "error"));
  for (const url of ["http://remote.example", "https://a:b@example.com", "https://example.com/?next=bad", "file:///tmp/q"]) assert.throws(() => pairOrigin(url));
});
