import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { inspectFailureDetail, RECOVERY_MAX_BATCH, RECOVERY_MAX_PROMPT, recoveryCandidates, recoveryPresets } from "../src/adapters/recovery.mjs";
import { shellData, threadData } from "../src/adapters/snapshots.mjs";
import { controlApi, revisions, windowCredentials, windowHeader } from "../src/desktop/control.mjs";
import { createSession } from "../src/desktop/session.mjs";
import { listenQuota } from "../src/quota/server.mjs";
import { bounded, sample, shell } from "./fixtures.mjs";

const origin = "http://127.0.0.1:31235";
const pairOutput = `Pairing URL: ${origin}/pair#token=fixture-recovery\n`;

function failedRow(id, patch = {}) {
  return {
    id,
    projectId: "project",
    title: `Task ${id}`,
    providerInstanceId: "demo-primary",
    model: "m1",
    status: "failed",
    latestRunId: `run-${id}`,
    latestRunCompletedAt: "2026-12-16T07:50:39.000Z",
    updatedAt: "2026-12-16T07:50:39.000Z",
    ...patch
  };
}

test("recoveryCandidates filters hidden/non-recoverable rows, clusters burst waves, and sets conservative defaults", () => {
  const now = Date.parse("2026-12-16T07:55:00.000Z");
  const parentLive = { id: "parent", status: "completed", latestRunId: "run-p" };
  const threads = new Map([
    ["a:parent", parentLive],
    ["a:w1", failedRow("w1", { latestRunCompletedAt: "2026-12-16T07:50:39.003Z" })],
    ["a:w2", failedRow("w2", { latestRunCompletedAt: "2026-12-16T07:50:39.001Z", lastVisitedAt: "2026-12-16T07:51:00.000Z" })],
    ["a:w3", failedRow("w3", { latestRunCompletedAt: "2026-12-16T07:50:00.000Z", completionHeld: true })],
    ["a:earlier", failedRow("earlier", { latestRunCompletedAt: "2026-12-16T07:46:00.000Z", providerInstanceId: "alt" })],
    ["a:sub", failedRow("sub", { relationshipToParent: "subagent", parentThreadId: "parent" })],
    ["a:side", failedRow("side", { relationshipToParent: "side_chat", parentThreadId: "parent" })],
    ["a:wf", failedRow("wf", { relationshipToParent: "workflow_step", parentThreadId: "parent" })],
    ["a:delegated-local", failedRow("delegated-local", { delegatedFrom: { environmentId: "a", threadId: "parent" } })],
    ["a:delegated-remote", failedRow("delegated-remote", { delegatedFrom: { environmentId: "remote", threadId: "parent" } })],
    ["a:archived", failedRow("archived", { archivedAt: "2026-12-16T07:51:00.000Z" })],
    ["a:deleted", failedRow("deleted", { deletedAt: "2026-12-16T07:51:00.000Z" })],
    ["a:settled", failedRow("settled", { settledAt: "2026-12-16T07:51:00.000Z" })],
    ["a:snoozed", failedRow("snoozed", { snoozedUntil: "2026-12-16T09:00:00.000Z" })],
    ["a:running", failedRow("running", { activeRunId: "run-active" })],
    ["a:pending", failedRow("pending", { pendingRuntimeRequest: { id: "r1", kind: "command", blocking: true } })],
    ["a:no-run", failedRow("no-run", { latestRunId: null })],
    ["b:other-env", failedRow("other-env")]
  ]);
  const providers = [{ instanceId: "demo-primary", displayName: "Demo Codex" }, { instanceId: "alt", displayName: "Alt" }];
  const result = recoveryCandidates(threads, "a", { now, providers });
  assert.equal(result.isBurst, true);
  assert.equal(result.commonProvider, "Demo Codex");
  assert.deepEqual(result.primary.map(item => item.threadId), ["w1", "w2", "w3"]);
  assert.deepEqual(result.earlier.map(item => item.threadId), ["earlier"]);
  assert.equal(result.primary[0].defaultChecked, true);
  assert.equal(result.primary[1].viewed, true);
  assert.equal(result.primary[1].defaultChecked, false);
  assert.equal(result.primary[2].hasActiveChild, true);
  assert.equal(result.primary[2].defaultChecked, false);
  assert.equal(result.earlier[0].defaultChecked, false);
});

test("recovery excludes action waits on shell rows and checks the active provider in detail", () => {
  const pendingBackgroundTasks = [{ taskId: "login", kind: "command", awaited: true, needsUserAction: true }];
  const thread = failedRow("login", { pendingBackgroundTasks });
  const [row] = shellData(shell(thread)).threads;
  for (const item of [thread, row]) {
    assert.deepEqual(recoveryCandidates(new Map([["a:login", item]]), "a").all, []);
    assert.equal(inspectFailureDetail({ projection: { thread: item } }, "login").hasPendingRequest, true);
  }
  const projection = {
    thread: failedRow("login", { activeProviderThreadId: "current" }),
    providerThreads: [
      { id: "previous", pendingBackgroundTasks },
      { id: "current", pendingBackgroundTasks: [{ taskId: "build", kind: "command", awaited: true }] }
    ]
  };
  assert.equal(threadData({ projection }, "login").latestFailure.hasPendingRequest, false);
  projection.providerThreads[1].pendingBackgroundTasks = pendingBackgroundTasks;
  assert.equal(threadData({ projection }, "login").latestFailure.hasPendingRequest, true);
});

test("recoveryCandidates distinguishes scattered failures and avoids auto-checking stale >24h failures", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  const scattered = recoveryCandidates(new Map([
    ["a:t1", failedRow("t1", { latestRunCompletedAt: "2026-12-16T11:30:00.000Z" })],
    ["a:t2", failedRow("t2", { latestRunCompletedAt: "2026-12-16T10:00:00.000Z", providerInstanceId: "alt" })],
    ["a:old", failedRow("old", { latestRunCompletedAt: "2026-12-14T10:00:00.000Z" })]
  ]), "a", { now });
  assert.equal(scattered.isBurst, false);
  assert.equal(scattered.waveAt, null);
  assert.equal(scattered.commonProvider, null);
  assert.deepEqual(scattered.primary.map(item => item.threadId), ["t1", "t2"]);
  assert.deepEqual(scattered.earlier.map(item => item.threadId), ["old"]);
  assert.deepEqual(scattered.primary.map(item => item.defaultChecked), [true, true]);
  assert.equal(scattered.earlier[0].defaultChecked, false);

  const allStale = recoveryCandidates(new Map([
    ["a:old1", failedRow("old1", { latestRunCompletedAt: "2026-12-10T11:00:00.000Z" })],
    ["a:old2", failedRow("old2", { latestRunCompletedAt: "2026-12-09T11:00:00.000Z" })]
  ]), "a", { now });
  assert.equal(allStale.isBurst, false);
  assert.deepEqual(allStale.primary.map(item => item.threadId), ["old1", "old2"]);
  assert.deepEqual(allStale.earlier, []);
  assert.deepEqual(allStale.primary.map(item => item.defaultChecked), [false, false]);
});

test("inspectFailureDetail and threadData extract error details and positively observed risk signals only for failed runs", () => {
  const completedSnap = bounded("thread:ok");
  assert.equal(inspectFailureDetail(completedSnap, "thread:ok"), null);
  assert.equal("latestFailure" in threadData(completedSnap, "thread:ok"), false);

  const longErr = "Provider event stream closed unexpectedly: " + "detail ".repeat(30);
  const failedSnap = {
    snapshotSequence: 9,
    hasMoreHistory: true,
    projection: {
      thread: { ...sample("thread:fail"), status: "failed", latestRunId: "run-2" },
      runs: [
        { id: "run-1", threadId: "thread:fail", ordinal: 1, status: "completed" },
        { id: "run-2", threadId: "thread:fail", ordinal: 2, status: "failed" }
      ],
      turnItems: [
        { id: "old-edit", threadId: "thread:fail", runId: "run-1", type: "file_change" },
        { id: "cmd-1", threadId: "thread:fail", runId: "run-2", type: "command_execution" },
        { id: "err-1", threadId: "thread:fail", runId: "run-2", ordinal: 1, type: "error", title: "Provider error", failure: { message: "early error" } },
        { id: "err-2", threadId: "thread:fail", runId: "run-2", ordinal: 2, type: "error", title: "Provider error", failure: { message: longErr } }
      ],
      visibleTurnItems: [
        { item: { id: "edit-2", threadId: "thread:fail", runId: "run-2", type: "file_change" } }
      ],
      runtimeRequests: [{ id: "req-1", status: "pending", kind: "command" }]
    }
  };
  const detail = inspectFailureDetail(failedSnap, "thread:fail");
  assert.equal(detail.runId, "run-2");
  assert.equal(detail.hasFileChange, true);
  assert.equal(detail.hasCommandOrTool, true);
  assert.equal(detail.hasPendingRequest, true);
  assert.ok(detail.error.endsWith("…"));
  assert.ok([...detail.error].length <= 121);

  const projected = threadData(failedSnap, "thread:fail");
  assert.deepEqual(projected.latestFailure, detail);
  assert.equal(recoveryPresets("zh").short.text, "继续吧");
  assert.equal(recoveryPresets("en").short.text, "Continue");
});

function createRecoveryEnv(t, detailMap, { dispatchErrorFor = new Set(), staggerMs = 0 } = {}) {
  const descriptor = { environmentId: "a", orchestrationProtocolVersion: 2 };
  const grant = { token_type: "Bearer", access_token: "fixture-access", expires_in: 900,
    scope: "orchestration:read orchestration:operate diagnostics:read" };
  const store = { value: null, get() { return this.value; }, set(value) { this.value = structuredClone(value); } };
  const dispatches = [], dispatchTimes = [];
  const fetcher = async url => {
    if (url.pathname === "/.well-known/t3/environment") return Response.json(descriptor);
    if (url.pathname === "/oauth/token") return Response.json(grant);
    if (url.pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture-ticket" });
    if (url.pathname === "/api/orchestration/shell") return Response.json(shell());
    const match = /^\/api\/orchestration\/threads\/([^/]+)\/bounded$/.exec(url.pathname);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const entry = detailMap.get(id);
      if (typeof entry === "function") return Response.json(await entry());
      return Response.json(entry ?? bounded(id));
    }
    assert.fail(`unexpected path ${url.pathname}`);
  };
  let publishShell;
  class Socket {
    constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen(); }); }
    send(text) {
      const frame = JSON.parse(text);
      if (frame._tag === "Ack") return;
      if (frame.tag === "orchestration.subscribeShell") {
        publishShell = (...values) => this.onmessage({ data: JSON.stringify({ requestId: frame.id, _tag: "Chunk", values }) });
        return;
      }
      if (frame.tag === "subscribeServerConfig") {
        queueMicrotask(() => this.onmessage({ data: JSON.stringify({ requestId: frame.id, _tag: "Chunk", values: [{ type: "snapshot", config: { providers: [] } }] }) }));
        return;
      }
      if (frame.tag === "orchestration.dispatchCommand") {
        dispatches.push(frame.payload);
        dispatchTimes.push(Date.now());
        const failed = dispatchErrorFor.has(frame.payload.threadId);
        const reply = { _tag: "Exit", exit: failed ? { _tag: "Failure", cause: [{ _tag: "Fail", error: { message: "provider_down" } }] } : { _tag: "Success", value: { sequence: 10 } } };
        queueMicrotask(() => this.onmessage({ data: JSON.stringify({ requestId: frame.id, ...reply }) }));
      }
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const session = createSession({
    store, runPair: async () => pairOutput, fetcher, Socket,
    settingsReader: async () => ({}),
    codexProbe: () => assert.fail("unexpected probe"),
    antigravityProbe: () => assert.fail("unexpected probe"),
    recoveryStaggerMs: staggerMs
  });
  t.after(session.close);
  return { session, dispatches, dispatchTimes, publishShell: (...values) => publishShell(...values) };
}

test("recoverBatch blocks an action wait reported by either live detail or a newer shell update", async t => {
  const pendingBackgroundTasks = [{ kind: "command", taskId: "login", needsUserAction: true }];
  const detail = id => ({ snapshotSequence: 10, projection: { thread: { ...sample(id), ...failedRow(id) } } });
  const waiting = detail("detail");
  waiting.projection.providerThreads = [{ id: "provider-thread", pendingBackgroundTasks }];
  const { session, dispatches, publishShell } = createRecoveryEnv(t, new Map([
    ["detail", waiting], ["shell", detail("shell")]
  ]));
  await session.pair("a");
  publishShell({ kind: "snapshot", snapshot: shell(failedRow("shell"), 10) }, { kind: "synchronized" },
    { kind: "thread.updated", sequence: 11, location: "active", thread: failedRow("shell", { pendingBackgroundTasks }) });
  const items = ["detail", "shell"].map(threadId => ({ threadId, expectedRunId: `run-${threadId}` }));
  const { results } = await session.recoverBatch({ environmentId: "a", items, text: "继续吧" });
  assert.deepEqual(results, items.map(item => ({ ...item, outcome: "skipped_blocked" })));
  assert.deepEqual(dispatches, []);
  waiting.projection.providerThreads[0].pendingBackgroundTasks = [];
  publishShell({ kind: "thread.updated", sequence: 12, location: "active", thread: failedRow("shell") });
  const retried = await session.recoverBatch({ environmentId: "a", items, text: "继续吧" });
  assert.deepEqual(retried.results, items.map(item => ({ ...item, outcome: "dispatched" })));
  assert.deepEqual(dispatches.map(item => item.threadId), ["detail", "shell"]);
});

test("session.recoverBatch verifies live state before dispatch, guards duplicates, staggers dispatches, and isolates item failures", async t => {
  const makeDetail = (id, runId, patch = {}) => ({
    snapshotSequence: 10,
    hasMoreHistory: false,
    projection: {
      thread: {
        ...sample(id),
        status: "failed",
        latestRunId: runId,
        modelSelection: { instanceId: "demo-primary", model: "codex/gpt-6", options: [{ id: "reasoningEffort", value: "high" }] },
        ...patch.thread
      },
      runs: patch.runs ?? [{ id: runId, threadId: id, ordinal: 2, status: "failed" }],
      runtimeRequests: patch.runtimeRequests ?? []
    }
  });
  const detailMap = new Map([
    ["t-ok1", makeDetail("t-ok1", "run-1")],
    ["t-ok2", makeDetail("t-ok2", "run-2")],
    ["t-running", makeDetail("t-running", "run-r", { thread: { status: "running", activeRunId: "run-active" } })],
    ["t-changed", makeDetail("t-changed", "run-newer", { runs: [{ id: "run-newer", threadId: "t-changed", ordinal: 3, status: "completed" }] })],
    ["t-blocked", makeDetail("t-blocked", "run-b", { runtimeRequests: [{ id: "req", status: "pending", kind: "command" }] })],
    ["t-fail-rpc", makeDetail("t-fail-rpc", "run-f")]
  ]);
  const { session, dispatches, dispatchTimes } = createRecoveryEnv(t, detailMap, {
    dispatchErrorFor: new Set(["t-fail-rpc"]),
    staggerMs: 40
  });
  await session.pair("a");

  const first = await session.recoverBatch({
    environmentId: "a",
    text: "  继续吧  ",
    items: [
      { threadId: "t-ok1", expectedRunId: "run-1" },
      { threadId: "t-running", expectedRunId: "run-r" },
      { threadId: "t-changed", expectedRunId: "run-old" },
      { threadId: "t-blocked", expectedRunId: "run-b" },
      { threadId: "t-fail-rpc", expectedRunId: "run-f" },
      { threadId: "t-ok2", expectedRunId: "run-2" }
    ]
  });
  assert.deepEqual(first.results.map(({ threadId, outcome }) => [threadId, outcome]), [
    ["t-ok1", "dispatched"],
    ["t-running", "skipped_running"],
    ["t-changed", "skipped_changed"],
    ["t-blocked", "skipped_blocked"],
    ["t-fail-rpc", "failed"],
    ["t-ok2", "dispatched"]
  ]);
  assert.equal(dispatches.length, 3);
  assert.equal(dispatches[0].type, "message.dispatch");
  assert.equal(dispatches[0].threadId, "t-ok1");
  assert.equal(dispatches[0].text, "继续吧");
  assert.deepEqual(dispatches[0].dispatchMode, { type: "start_immediately" });
  assert.deepEqual(dispatches[0].modelSelection, { instanceId: "demo-primary", model: "codex/gpt-6", options: [{ id: "reasoningEffort", value: "high" }] });
  assert.ok(dispatchTimes[2] - dispatchTimes[0] >= 30, "second dispatch should be staggered");

  const dup = await session.recoverBatch({
    environmentId: "a",
    text: "继续吧",
    items: [{ threadId: "t-ok1", expectedRunId: "run-1" }]
  });
  assert.deepEqual(dup.results, [{ threadId: "t-ok1", expectedRunId: "run-1", outcome: "skipped_duplicate" }]);
  assert.equal(dispatches.length, 3);
});

test("controlApi /v1/recover-batch validates input bounds, auth, and plugin pause state", async t => {
  const keys = windowCredentials({ now: () => 0 });
  const active = keys.issue("main");
  const calls = [];
  let paused = false;
  const controller = controlApi({
    keys,
    revision: revisions(),
    status: () => ({ daemon: "ready", enabled: !paused }),
    setActivation: () => ({}),
    session: {
      recoverBatch: async body => {
        calls.push(body);
        return { results: body.items.map(item => ({ ...item, outcome: "dispatched" })) };
      }
    },
    sources: { forWindow: () => [] }
  });
  const server = await listenQuota({ port: 0, controller });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const validHeaders = { host: `127.0.0.1:${port}`, origin: "t3code://app", [windowHeader]: active, "content-type": "application/json" };
  const post = (body, headers = validHeaders) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path: "/v1/recover-batch", method: "POST", headers }, response => {
      let text = "";
      response.setEncoding("utf8").on("data", part => { text += part; });
      response.on("end", () => resolve({ status: response.statusCode, body: text && JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(typeof body === "string" ? body : JSON.stringify(body));
  });

  assert.equal((await post({ environmentId: "a", items: [], text: "ok" })).status, 400);
  assert.equal((await post({ environmentId: "a", items: [{ threadId: "t1", expectedRunId: "r1" }], text: "   " })).status, 400);
  assert.equal((await post({ environmentId: "a", items: [{ threadId: "t1", expectedRunId: "r1" }], text: "a".repeat(RECOVERY_MAX_PROMPT + 1) })).status, 400);
  assert.equal((await post({
    environmentId: "a",
    items: Array.from({ length: RECOVERY_MAX_BATCH + 1 }, (_, i) => ({ threadId: `t${i}`, expectedRunId: `r${i}` })),
    text: "ok"
  })).status, 400);
  assert.equal((await post({ environmentId: "a", items: [{ threadId: "t1", expectedRunId: "r1" }], text: "ok" },
    { ...validHeaders, origin: "https://evil.example" })).status, 403);

  paused = true;
  assert.deepEqual(await post({ environmentId: "a", items: [{ threadId: "t1", expectedRunId: "r1" }], text: "ok" }),
    { status: 409, body: { error: "plugin_paused" } });
  paused = false;

  const ok = await post({ environmentId: "a", items: [{ threadId: "t1", expectedRunId: "r1" }], text: "继续吧" });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { results: [{ threadId: "t1", expectedRunId: "r1", outcome: "dispatched" }] });
  assert.equal(calls.length, 1);
});
