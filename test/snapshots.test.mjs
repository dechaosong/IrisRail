import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { createSnapshotTracker, databaseName, readCache, httpReader, shellData, applyShellEvent, threadData, configData } from "../src/adapters/snapshots.mjs";
import { sameOriginConnection } from "../src/adapters/connections.mjs";
import { bounded, shell, sample, next } from "./fixtures.mjs";

const ref = { environmentId: "a", threadId: "thread:1" };
test("a side reply is scoped to the local visible assistant revision and carries no message body", () => {
  const snapshot = bounded("side"), p = snapshot.projection;
  p.thread.lineage = { sideChat: true };
  const msg = (id, updatedAt) => ({ id, threadId: "side", updatedAt, role: "assistant", text: "sample response" });
  p.messages = [msg("first", 20), msg("aside", 42), { ...msg("user", 50), role: "user" }, { ...msg("foreign", 60), threadId: "parent" }];
  const visible = (sourceThreadId, messageId, updatedAt, phase) => ({ sourceThreadId, item: {
    type: "assistant_message", messageId, updatedAt, phase, text: "sample response" } });
  p.visibleTurnItems = [visible("parent", "foreign-visible", 99), visible("side", "new", 40), visible("side", "aside", 42, "commentary")];
  assert.deepEqual(threadData(snapshot, "side").sideReply, { id: "aside", updatedAt: 42 });
  p.visibleTurnItems.push(visible("side", "final", 48, "final_answer"),
    { sourceThreadId: "side", item: { type: "reasoning", text: "private sample", messageId: "thought", updatedAt: 51 } });
  assert.deepEqual(threadData(snapshot, "side").sideReply, { id: "final", updatedAt: 48 });
  assert.equal(threadData(snapshot, "parent"), null);
  p.visibleTurnItems = [];
  assert.deepEqual(threadData(snapshot, "side").sideReply, { id: "aside", updatedAt: 42 });
  delete p.thread.lineage;
  assert.equal(threadData(snapshot, "side").sideReply, undefined);
});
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
        return resultRequest(options.structured ? structuredClone(values[store]) : JSON.stringify(values[store]));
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

test("T3 0.1.18 v4 shell rows retain their environment and omission flags without a live connection", async () => {
  const target = { environmentId: "linked" };
  const origin = { omitIdleSubagents: true, omitOlderSettled: true };
  const row = { ...sample(), status: "running", activeRunId: "active" };
  const record = { ...target, schemaVersion: 4, snapshot: shell(row), origin };
  const db = factory({ shell: record });
  const frames = [];
  const tracker = createSnapshotTracker({ cache: request => readCache(request, db), connectionFor: () => null,
    publish: frame => frames.push(frame) });
  await tracker.select(target, null);
  tracker.stop();
  const frame = frames.at(-1);
  assert.equal(frame.shellSource, "cached");
  assert.equal(frame.shell.threads[0].status, "running");
  assert.equal(frame.shellOmitsIdleSubagents, true);
  assert.equal(frame.shellCropped, true);
  assert.deepEqual(db.reads, [["shell", "linked"]]);
  assert.deepEqual(await readCache(ref, factory({ shell: record })), {});
  assert.deepEqual(await readCache(target, factory({ shell: { ...record, schemaVersion: 5 } })), {});
});

test("T3 0.1.15 full thread caches restore recent output before the live detail arrives", async () => {
  const snapshot = bounded(), end = Date.now() - 1000, start = end - 5000;
  const providerThreadId = snapshot.projection.thread.activeProviderThreadId;
  snapshot.projection.providerThreads = [{ id: providerThreadId, driver: "codex" }];
  snapshot.projection.providerTurns = [{ id: "recent", providerThreadId, status: "completed", startedAt: start, completedAt: end,
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens: 100 } }];
  const frame = await readCache(ref, factory({ thread: { ...records.thread, schemaVersion: 7, snapshot } }));
  assert.deepEqual(frame.detail?.recentOutput, [{ id: "recent", start, end, tokens: 100 }]);
});

test("T3 gzip thread records keep scope checks and bad details leave the sidebar intact", async () => {
  const record = { ...records.thread, schemaVersion: 7 };
  const json = JSON.stringify(record), head = json.slice(0, json.indexOf('"projection":'));
  const read = value => readCache(ref, factory({ ...records, thread: { head, gzip: gzipSync(value) } }, { structured: true }));
  const frame = await read(json);
  assert.equal(frame.detail?.providerInstanceId, "demo-primary");
  for (const invalid of [
    JSON.stringify({ ...record, environmentId: "other" }), JSON.stringify({ ...record, threadId: "other" }),
    JSON.stringify({ ...record, schemaVersion: 8 }), " ".repeat(4 * 1024 * 1024) + json, "{"
  ]) {
    const result = await read(invalid);
    assert.equal(result.detail, undefined);
    assert.equal(result.shell.threads[0].id, ref.threadId);
  }
  const broken = await readCache(ref, factory({ ...records, thread: { head, gzip: new Uint8Array([1, 2]) } }, { structured: true }));
  assert.equal(broken.detail, undefined);
  assert.deepEqual(broken.shell, frame.shell);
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
  assert.equal(calls.at(-1)[0].search, "?deferWork=1");
  assert.ok(calls.every(([, init]) => init.redirect === "error" && init.credentials === "same-origin" && init.headers["x-t3-orchestration-protocol"] === "2"));
  const local = sameOriginConnection({ location: new URL("t3code://app/") }, get);
  assert.equal(await local("a"), null);
  await assert.rejects(httpReader("https://t3.example", async () => new Response("", { status: 403 })).detail("a"), /403/);
});

test("full history reads the release route and falls back only when the route is missing", async () => {
  const path = "/api/orchestration/threads/sample%3A1", legacy = "/api/orchestration/v2/threads/sample%3A1";
  async function read(reply, expectedPaths, error) {
    const paths = [];
    const reader = httpReader("https://t3.example", async url => {
      paths.push(url.pathname);
      return paths.length === 1 ? reply : Response.json({ sample: true });
    });
    if (error) await assert.rejects(reader.history("sample:1"), error);
    else assert.deepEqual(await reader.history("sample:1"), { sample: true });
    assert.deepEqual(paths, expectedPaths);
  }
  await read(Response.json({ sample: true }), [path]);
  await read(new Response(null, { status: 404 }), [path, legacy]);
  await read(new Response("<!doctype html>", { headers: { "Content-Type": "text/html; charset=utf-8" } }), [path, legacy]);
  await read(new Response(null, { status: 403 }), [path], /403/);
  await read(new Response("{", { headers: { "Content-Type": "application/json" } }), [path], SyntaxError);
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

test("snapshots whitelist model metadata and pass the active instance with same-thread view requests", async () => {
  const row = sample(), detail = bounded();
  row.modelSelection.options = { thought_level: "high", launchArgs: "--token fixture-secret" };
  detail.projection.thread.modelSelection.options = [{ id: "effort", value: "xhigh" }, { id: "token", value: "fixture-secret" }];
  const summary = shellData(shell(row)).threads[0], conversation = threadData(detail, ref.threadId);
  const config = configData({ providers: [{ instanceId: "demo-primary", models: [{ slug: "m1", name: "GPT-6.2 Sol", endpoint: "fixture-secret" },
    { slug: "other", name: "person@fixture.invalid" }], auth: { email: "person@fixture.invalid" } }] });
  assert.equal(summary.effort, "high"); assert.equal(conversation.effort, "xhigh");
  assert.deepEqual(config.providers[0].models, [{ slug: "m1", name: "GPT-6.2 Sol" }]);
  assert.doesNotMatch(JSON.stringify([summary, conversation, config]), /fixture-secret|fixture.invalid|launchArgs/);
  const requests = [], frames = [];
  const tracker = createSnapshotTracker({ cache: () => ({}), publish: state => frames.push(state),
    connectionFor: () => ({ environmentId: "a", view: target => { requests.push(target); return target.detailOnly ? { detail: conversation } : {}; } }) });
  for (const instanceId of ["codex", "agy"]) await tracker.select({ ...ref, instanceId });
  assert.deepEqual(requests.filter(target => target.includeDetail === false).map(target => target.instanceId), ["codex", "agy"]);
  assert.equal(frames.at(-1).ref.instanceId, "agy");
  tracker.stop();
});

test("a new connection keeps stale quotas through preload until an authoritative account result", async () => {
  const frames = [];
  const ready = { codex: { status: "ready", pools: { default: { windows: [{ usedPercent: 10 }] } } } };
  let managed = { quotas: ready };
  const tracker = createSnapshotTracker({ cache: () => ({ config: { providers: [] } }), publish: frame => frames.push(frame),
    connectionFor: environmentId => ({ environmentId, view: target => target.detailOnly ? { detail: {} } : managed }) });
  await tracker.select(ref, "first");
  assert.equal(Object.hasOwn(frames[0], "quotas"), false);
  assert.equal(frames.at(-1).quotas, ready);
  managed = {};
  await tracker.select({ ...ref, threadId: "second" }, "first");
  assert.equal(frames.at(-1).quotas, ready);
  managed = { quotas: {} };
  let preload = frames.length;
  await tracker.select(ref, "first");
  assert.equal(frames[preload].quotas, ready);
  assert.deepEqual(frames.at(-1).quotas, {});
  managed = { quotas: ready };
  await tracker.select(ref, "first");
  managed = { quotas: { codex: { status: "externalUsage" } } };
  preload = frames.length;
  await tracker.select(ref, "reconnected");
  assert.equal(frames[preload].quotas.codex.stale, true);
  assert.equal(frames[preload].quotas.codex.pools, ready.codex.pools);
  assert.deepEqual(frames.at(-1).quotas, managed.quotas);
  tracker.stop();
});

test("an overlapping shell refresh cannot undo a newer quota read in settings", async t => {
  for (const newerFirst of [false, true]) {
    const requests = [], frames = [];
    const tracker = createSnapshotTracker({
      cache: () => ({}), publish: frame => frames.push(frame),
      connectionFor: environmentId => ({ environmentId, view() {
        const request = Promise.withResolvers();
        requests.push(request);
        return request.promise;
      } })
    });
    t.after(tracker.stop);
    const settings = { environmentId: "a", threadId: null };
    const initial = tracker.select(settings, "first");
    await next();
    const overview = resetCredits => ({ quotas: { codex: { status: "ready", creditsBalance: 12, resetCredits } } });
    requests[0].resolve(overview(4));
    await initial;
    const older = tracker.refreshShell("a", "first");
    await next();
    const newer = tracker.select(settings, "first");
    await next();
    assert.equal(requests.length, 3);
    if (newerFirst) { requests[2].resolve(overview(0)); await newer; }
    requests[1].resolve(overview(4));
    await older;
    if (!newerFirst) { requests[2].resolve(overview(0)); await newer; }
    assert.equal(frames.at(-1).quotas.codex.resetCredits, 0, newerFirst ? "old reply arrived last" : "old reply arrived first");
  }
});

test("paired overview recovers quotas and cached detail independently of a stalled detail request", async () => {
  const frames = [], detail = Promise.withResolvers(), started = Promise.withResolvers();
  const ready = { "demo-primary": { status: "ready" } };
  let overview = { config: { providers: [] }, custom: [], quotas: ready, shellError: true };
  const tracker = createSnapshotTracker({
    cache: () => readCache(ref, factory()), publish: frame => frames.push(frame),
    connectionFor: environmentId => ({ environmentId, view(target) {
      if (!target.detailOnly) return overview;
      started.resolve();
      return detail.promise;
    } })
  });
  const pending = tracker.select(ref, "first");
  await started.promise;
  await next();
  assert.equal(frames.at(-1).shellSource, "cached");
  assert.equal(frames.at(-1).detailSource, "cached");
  assert.equal(frames.at(-1).viewStatus, "ready");
  assert.equal(frames.at(-1).quotas, ready);
  assert.deepEqual(frames.at(-1).custom, []);
  overview = { shell: shellData(shell(sample(), 9)), quotas: { "demo-primary": { status: "loading" } } };
  await tracker.refreshShell("a", "first");
  assert.equal(frames.at(-1).shell.sequence, 9);
  assert.equal(frames.at(-1).quotas, overview.quotas);
  detail.reject(new DOMException("Fixture timeout", "TimeoutError"));
  await pending;
  assert.equal(frames.at(-1).detailSource, "cached");
  assert.equal(frames.at(-1).detail.sequence, 7);
  assert.equal(frames.at(-1).viewStatus, "ready");
  tracker.stop();
});

test("shell retains only the ownership and request fields needed for a child attention rollup", () => {
  const row = shellData(shell({ ...sample("child"),
    lineage: { relationshipToParent: "fork", parentThreadId: "root", workflowStep: true },
    delegatedFrom: { environmentId: "a", threadId: "root", title: "private parent title" },
    interactionMode: "plan", hasActionableProposedPlan: true, updatedAt: 500, itemCount: 17, activeProviderThreadId: "pt-9",
    pendingRuntimeRequest: { id: "request", kind: "user_input", blocking: false, userOnly: true, createdAt: 400, text: "private question" }
  })).threads[0];
  assert.equal(row.relationshipToParent, "workflow_step");
  assert.equal(row.parentThreadId, "root");
  assert.equal(row.updatedAt, 500);
  assert.equal(row.itemCount, 17);
  assert.equal(row.activeProviderThreadId, "pt-9");
  assert.equal(row.interactionMode, "plan");
  assert.equal(row.hasActionableProposedPlan, true);
  assert.deepEqual(row.delegatedFrom, { environmentId: "a", threadId: "root" });
  assert.deepEqual(row.pendingRuntimeRequest, { id: "request", kind: "user_input", blocking: false, userOnly: true, createdAt: 400 });
  const badCount = shellData(shell({ ...sample("bad"), itemCount: -1, activeProviderThreadId: null })).threads[0];
  assert.equal(Object.hasOwn(badCount, "itemCount"), false);
  assert.equal(badCount.activeProviderThreadId, null);
});

test("a delayed IndexedDB cache cannot delay a paired overview or replace newer live details", async () => {
  const frames = [], cached = Promise.withResolvers();
  const live = threadData(bounded(), ref.threadId), config = { providers: [{ instanceId: "live" }] };
  const tracker = createSnapshotTracker({ cache: () => cached.promise, publish: frame => frames.push(frame),
    connectionFor: environmentId => ({ environmentId, view: target => target.detailOnly ? { detail: live } :
      { shell: shellData(shell()), config, quotas: {} } }) });
  const active = tracker.select(ref, "first");
  await next();
  assert.equal(frames.at(-1).shellSource, "live");
  assert.equal(frames.at(-1).detailSource, "live");
  assert.deepEqual(frames.at(-1).quotas, {});
  cached.resolve({ detail: { ...live, sequence: 100 }, config: { providers: [{ instanceId: "cache" }] } });
  await active;
  assert.equal(frames.at(-1).detail, live);
  assert.equal(frames.at(-1).config, config);
  tracker.stop();
});

test("HTTP, IDB and stream events retain prompt timing and child lineage with native kind precedence", async () => {
  const root = sample("root");
  const prompt = { latestUserAuthoredMessageAt: "2026-10-31T23:59:00Z", latestRunRequestedAt: "2026-10-31T23:59:59Z" };
  const child = { ...sample("child"), ...prompt, creationSource: "mcp", rootThreadId: "old-root", relationshipToParent: "fork",
    lineage: { rootThreadId: "root", parentThreadId: "parent", relationshipToParent: "subagent" } };
  const missing = { ...sample("missing"), relationshipToParent: "subagent", parentThreadId: "root" };
  const side = { ...child, id: "side", lineage: { ...child.lineage, sideChat: true, workflowStep: true } };
  const step = { ...child, id: "step", lineage: { ...child.lineage, workflowStep: true } };
  const snapshot = { ...shell(root), threads: [root, child, missing, side, step] };
  const http = httpReader("https://example.test", async () => Response.json(snapshot));
  const live = shellData(await http.shell(new URLSearchParams()));
  const cached = await readCache(ref, factory({ ...records, shell: { ...records.shell, snapshot } }));
  assert.deepEqual(cached.shell, live);
  assert.equal(live.threads[1].latestUserAuthoredMessageAt, prompt.latestUserAuthoredMessageAt);
  assert.equal(live.threads[1].latestRunRequestedAt, prompt.latestRunRequestedAt);
  let streamed = shellData(shell(root));
  for (const [index, thread] of snapshot.threads.slice(1).entries()) {
    streamed = applyShellEvent(streamed, { kind: "thread.updated", location: "active", sequence: streamed.sequence + 1, thread });
    assert.deepEqual(streamed.threads.at(-1), live.threads[index + 1]);
  }
  assert.deepEqual(live.threads.map(({ id, creationSource, rootThreadId, relationshipToParent }) =>
    [id, creationSource, rootThreadId, relationshipToParent]), [
    ["root", undefined, null, undefined], ["child", "mcp", "root", "subagent"],
    ["missing", undefined, null, "subagent"], ["side", "mcp", "root", "side_chat"], ["step", "mcp", "root", "workflow_step"]
  ]);
});

test("omitted idle children use cached preview and uncropped snapshots and subscriptions for initial and gap recovery", async () => {
  const callbacks = [], queries = [], frames = [], root = sample("root");
  const child = { ...sample("completed-mcp"), relationshipToParent: "subagent", creationSource: "mcp", parentThreadId: root.id };
  const origin = { serverVersion: "1", databaseMigration: 9, snapshotAt: Date.now(), omitIdleSubagents: true, omitOlderSettled: true };
  const snapshotGate = Promise.withResolvers();
  const tracker = createSnapshotTracker({
    cache: () => readCache(ref, factory({ ...records, shell: { ...records.shell, snapshot: shell(root), origin } })),
    publish: frame => frames.push(frame),
    connectionFor: () => ({
      environmentId: "a", version: "1", migration: 9, detail: async () => bounded(),
      async shell(query) {
        queries.push(query.toString());
        if (queries.length === 1) await snapshotGate.promise;
        return { ...shell(root, 20 + queries.length), threads: [root, child] };
      },
      subscribe(sequence, receive, fail, signal, omissions) {
        callbacks.push({ sequence, receive, omissions });
        return () => {};
      }
    })
  });
  const pending = tracker.select(ref);
  await next();
  assert.deepEqual(frames.at(-1).shell.threads.map(thread => thread.id), ["root"]);
  assert.equal(frames.at(-1).shellSource, "cached");
  snapshotGate.resolve();
  await pending;
  assert.deepEqual(frames.at(-1).shell.threads.map(thread => thread.id), ["root", "completed-mcp"]);
  callbacks[0].receive({ kind: "snapshot-required" });
  await next();
  assert.deepEqual(queries, ["", ""]);
  assert.deepEqual(callbacks.map(({ sequence, omissions }) => [sequence, omissions]), [[21, {}], [22, {}]]);
  assert.equal(frames.at(-1).shellSource, "live");
  assert.equal(frames.at(-1).shell.threads[1].creationSource, "mcp");
  tracker.stop();
});

test("full idle-child cache preserves resumeFrom and the existing older-settled omission", async () => {
  const calls = [], subscriptions = [];
  const tracker = createSnapshotTracker({
    cache: () => readCache(ref, factory({ ...records, shell: { ...records.shell, origin: {
      serverVersion: "1", databaseMigration: 9, snapshotAt: Date.now(), omitOlderSettled: true
    } } })),
    publish() {},
    connectionFor: () => ({
      environmentId: "a", version: "1", migration: 9, detail: async () => bounded(),
      async shell(query) {
        calls.push(query.toString());
        return query.has("resumeFrom") ? { resumable: true } : shell(sample(), 10);
      },
      subscribe(sequence, receive, fail, signal, omissions) {
        subscriptions.push({ sequence, receive, omissions });
        return () => {};
      }
    })
  });
  await tracker.select(ref);
  subscriptions[0].receive({ kind: "snapshot-required" });
  await next();
  assert.deepEqual(calls, ["omitOlderSettled=1&resumeFrom=3", "omitOlderSettled=1"]);
  assert.deepEqual(subscriptions.map(({ sequence, omissions }) => [sequence, omissions]),
    [[3, { omitOlderSettled: true }], [10, { omitOlderSettled: true }]]);
  tracker.stop();
});

test("a legacy cache without origin metadata loads a full shell on a subscribable connection", async () => {
  const queries = [], subscriptions = [];
  const tracker = createSnapshotTracker({
    cache: () => readCache(ref, factory()),
    publish() {},
    connectionFor: () => ({
      environmentId: "a", detail: async () => bounded(),
      async shell(query) { queries.push(query.toString()); return shell(sample(), 10); },
      subscribe(sequence, receive, fail, signal, omissions) {
        subscriptions.push([sequence, omissions]);
        return () => {};
      }
    })
  });
  await tracker.select(ref);
  assert.deepEqual(queries, [""]);
  assert.deepEqual(subscriptions, [[10, {}]]);
  tracker.stop();
});

test("uncropped live shell survives thread switches, transient errors and reconnects when IndexedDB omits idle subagents", async () => {
  const root = sample("garden-journal"), other = sample("other");
  const children = Array.from({ length: 6 }, (_, index) => ({
    ...sample(`sub-${index + 1}`), creationSource: "mcp", relationshipToParent: "subagent",
    rootThreadId: root.id, parentThreadId: root.id, status: index === 0 ? "failed" : "completed"
  }));
  const fullShell = shellData({ ...shell(root, 40), threads: [root, other, ...children] });
  let cachedSequence = 50;
  const origin = { serverVersion: "0.1.13", databaseMigration: 119, snapshotAt: Date.now(), omitIdleSubagents: true, omitOlderSettled: true };
  const frames = [];
  let viewGate = Promise.withResolvers(), failView = false, connected = true;
  const subagentCounts = list => list.map(frame =>
    frame.shell?.threads.filter(thread => thread.relationshipToParent === "subagent").length);
  const tracker = createSnapshotTracker({
    cache: target => readCache(target, factory({
      ...records,
      shell: { ...records.shell, origin, snapshot: { ...shell(root, cachedSequence), threads: [root, other, children[0]] } },
      thread: { ...records.thread, threadId: target.threadId ?? "garden-journal", snapshot: bounded(target.threadId ?? "garden-journal") }
    })),
    publish: frame => frames.push(frame),
    connectionFor: environmentId => connected ? {
      environmentId,
      async view(target) {
        if (target.detailOnly) return { detail: threadData(bounded(target.threadId), target.threadId) };
        await viewGate.promise;
        if (failView) throw new Error("transient failure");
        return { shell: fullShell, config: { providers: [] }, quotas: {} };
      }
    } : null
  });

  const initial = tracker.select({ environmentId: "a", threadId: "garden-journal" }, "gen-1");
  await next();
  assert.equal(frames.at(-1).shellOmitsIdleSubagents, true);
  assert.equal(frames.at(-1).shellSource, "cached");
  viewGate.resolve();
  await initial;
  assert.equal(frames.at(-1).shellOmitsIdleSubagents, false);
  assert.equal(subagentCounts([frames.at(-1)])[0], 6);

  frames.length = 0;
  cachedSequence = 65;
  viewGate = Promise.withResolvers();
  const switched = tracker.select({ environmentId: "a", threadId: "other" }, "gen-1");
  await next();
  assert.equal(frames.at(-1).shellOmitsIdleSubagents, false);
  assert.equal(subagentCounts([frames.at(-1)])[0], 6);
  viewGate.resolve();
  await switched;
  assert.ok(subagentCounts(frames).every(count => count === 6));

  frames.length = 0;
  cachedSequence = 80;
  connected = false;
  await tracker.select({ environmentId: "a", threadId: null }, null);
  assert.ok(frames.every(frame => !frame.shellOmitsIdleSubagents));
  assert.ok(subagentCounts(frames).every(count => count === 6));

  frames.length = 0;
  connected = true;
  failView = true;
  viewGate = Promise.withResolvers();
  viewGate.resolve();
  await tracker.select({ environmentId: "a", threadId: "garden-journal" }, "gen-2");
  failView = false;
  viewGate = Promise.withResolvers();
  const reconnected = tracker.select({ environmentId: "a", threadId: "garden-journal" }, "gen-2");
  await next();
  assert.equal(subagentCounts([frames.at(-1)])[0], 6);
  viewGate.resolve();
  await reconnected;
  assert.ok(frames.every(frame => !frame.shellOmitsIdleSubagents));
  assert.ok(subagentCounts(frames).every(count => count === 6));
  tracker.stop();
});

test("a ready desktop avoids duplicate cache and shell reads, then reloads after patch or reconnection", async () => {
  const requests = [], frames = [], cacheReads = [];
  let sequence = 3, failed = false;
  const tracker = createSnapshotTracker({ cache: target => { cacheReads.push(target); return {}; },
    publish: frame => frames.push(frame),
    connectionFor: environmentId => ({ environmentId, view: async target => {
      if (target.detailOnly) return { detail: threadData(bounded(), target.threadId) };
      requests.push(target.shellVersion);
      if (failed) throw Error("temporary outage");
      const version = "revision-" + sequence;
      return { ...(target.shellVersion === version ? {} : { shell: shellData(shell(sample(), sequence)) }),
        shellVersion: version, config: { providers: [] }, quotas: { current: { checkedAt: requests.length } } };
    } }) });
  await tracker.select(ref, "first");
  const first = frames.at(-1).shell;
  await tracker.select(ref, "first");
  assert.equal(frames.at(-1).shell, first);
  assert.equal(cacheReads.length, 1);
  assert.equal(frames.at(-1).quotas.current.checkedAt, 2);
  tracker.patchThread(ref.threadId, { title: "pending" });
  await tracker.refreshShell(ref.environmentId, "first");
  assert.equal(frames.at(-1).shell.threads[0].title, sample().title);
  sequence++;
  await tracker.select(ref, "first");
  assert.equal(frames.at(-1).shell.sequence, sequence);
  await tracker.select(ref, "second");
  assert.equal(cacheReads.length, 2);
  assert.deepEqual(requests, [undefined, "revision-3", undefined, "revision-3", undefined]);
  failed = true;
  await tracker.select(ref, "second");
  assert.equal(frames.at(-1).shellSource, "cached");
  failed = false;
  await tracker.select(ref, "second");
  assert.equal(cacheReads.length, 3);
  assert.equal(requests.at(-1), undefined);
  assert.equal(frames.at(-1).shellSource, "live");
  tracker.stop();
});

test("detail ticks coalesce and use only bounded detail on desktop and Web", async () => {
  for (const mode of ["desktop", "web"]) {
    const reads = { cache: 0, shell: 0, detail: 0 }, frames = [];
    let detail = bounded(), delayed;
    const request = () => { reads.detail++; return delayed?.promise ?? Promise.resolve(detail); };
    const link = mode === "desktop" ? { environmentId: "a", async view(view) {
      if (view.detailOnly) return { detail: threadData(await request(), view.threadId) };
      reads.shell++; return { shell: shellData(shell()) };
    } } : { environmentId: "a", async shell() { reads.shell++; return shell(); }, detail: request };
    const tracker = createSnapshotTracker({ cache: async () => { reads.cache++; return {}; }, connectionFor: () => link,
      publish: frame => frames.push(frame) });
    await tracker.select(ref, "generation");
    detail = { ...bounded(), snapshotSequence: 8 };
    delayed = Promise.withResolvers();
    const one = tracker.refreshDetail(ref, "generation"), two = tracker.refreshDetail(ref, "generation");
    await next();
    assert.deepEqual(reads, { cache: 1, shell: 1, detail: 2 });
    delayed.resolve(detail);
    await Promise.all([one, two]);
    assert.equal(frames.at(-1).detail.sequence, 8);
    assert.equal(frames.at(-1).detailSource, "live");
    delayed = Promise.withResolvers();
    const stale = tracker.refreshDetail(ref, "generation");
    await next();
    const queued = tracker.refreshDetail(ref, "generation", { afterPending: true });
    tracker.stop();
    delayed.resolve({ ...detail, snapshotSequence: 9 });
    await Promise.all([stale, queued]);
    assert.equal(reads.detail, 3);
    assert.equal(frames.at(-1).detail.sequence, 8);
  }
});

test("model config retains only positive integer context capacities", () => {
  const { providers } = configData({ providers: [{ instanceId: "one", models: [
    { slug: "m1", name: "One", contextWindowTokens: 1048576, maxContextTokens: 500000, extra: 1 },
    { slug: "m2", name: "Two", contextWindowTokens: 0, maxContextTokens: 5.75 }
  ] }] });
  assert.deepEqual(providers[0].models, [
    { slug: "m1", name: "One", contextWindowTokens: 1048576, maxContextTokens: 500000 }, { slug: "m2", name: "Two" }
  ]);
});
