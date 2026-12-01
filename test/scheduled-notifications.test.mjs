import assert from "node:assert/strict";
import test from "node:test";
import { readLiveDetail, threadData } from "../src/adapters/snapshots.mjs";
import { notificationTracker } from "../src/runtime/notifications.js";

const environmentId = "env", threadId = "shared", scheduledTaskId = "scheduled-task:nightly";
const ref = { environmentId, threadId };
const run = id => ({ id, threadId, userMessageId: `start-${id}` });
const message = (id, task) => ({ threadId, runId: id, id: `start-${id}`, role: "user", scheduledTaskId: task });
const completed = (latestRunId, latestRunCompletedAt) => ({ id: threadId, status: "completed", latestRunId, latestRunCompletedAt });
function detailFor(runs, messages) {
  return { snapshotSequence: 99, projection: { thread: { id: threadId }, runs, messages } };
}

function harness(options = {}) {
  const events = [], tracker = notificationTracker(value => events.push(value));
  const policy = { enabled: true, background: true, mutedScheduledTaskIds: new Set([scheduledTaskId]), ...options };
  let sequence = 0;
  const send = (threads, frame = {}, settings = {}) => tracker.accept({
    ref, connectionGeneration: "first", shellSource: "live", shell: { sequence: ++sequence, threads }, ...frame
  }, { ...policy, ...settings });
  send([]);
  return { send, events, tracker };
}

test("bounded detail exposes only schedule IDs joined through this thread's initiating message", async () => {
  const runs = ["auto", "manual", "other", "foreign", "wrong-run", "queued", "missing"].map(run);
  const messages = [
    message("auto", scheduledTaskId), message("manual"), message("other", "another"),
    { ...message("manual", scheduledTaskId), id: "steer" },
    { ...message("manual", scheduledTaskId), role: "assistant" },
    { ...message("foreign", scheduledTaskId), threadId: "parent" },
    { ...message("wrong-run", scheduledTaskId), runId: "auto" },
    { ...message("queued", scheduledTaskId), runId: null, text: "synthetic prompt", attachments: ["private"] }
  ];
  const raw = detailFor([...runs, { ...run("auto"), threadId: "parent" }], messages);
  const projected = await readLiveDetail({ detail: id => { assert.equal(id, threadId); return raw; } }, ref);
  assert.deepEqual(projected.scheduledRuns, [
    { runId: "auto", scheduledTaskId }, { runId: "other", scheduledTaskId: "another" }, { runId: "queued", scheduledTaskId }
  ]);
  const desktop = await readLiveDetail({ view: request => {
    assert.deepEqual(request, { ...ref, detailOnly: true });
    return { detail: projected };
  } }, ref);
  assert.deepEqual(desktop.scheduledRuns, projected.scheduledRuns);
  assert.equal(threadData(raw, "foreign"), null);
  assert.deepEqual(threadData(detailFor([], []), threadId).scheduledRuns, []);
});

test("repeat runs and new threads share one schedule preference while manual runs in a reused thread still notify", async () => {
  const reads = [];
  const detail = threadData(detailFor(["first", "second", "manual", "other", "resumed"].map(run),
    [message("first", scheduledTaskId), message("second", scheduledTaskId), message("manual"), message("other", "weekly"),
      message("resumed", scheduledTaskId)]), threadId);
  const { send, events } = harness({ readDetail: async target => {
    reads.push(target);
    return target.threadId === "new-thread" ? { scheduledRuns: [{ runId: "new", scheduledTaskId }] } : detail;
  } });
  send([completed("first", 100)], { detail });
  await send([completed("second", 200)], { ref: { ...ref, threadId: "elsewhere" } });
  await send([{ ...completed("new", 300), id: "new-thread" }]);
  await send([completed("manual", 400)], { ref: { ...ref, threadId: "elsewhere" },
    detail: { scheduledRuns: [{ runId: "manual", scheduledTaskId }] } });
  send([completed("other", 500)], { detail });
  send([completed("other", 500)], { detail });
  send([completed("resumed", 600)], { detail }, { mutedScheduledTaskIds: [] });
  send([], { ref: { ...ref, environmentId: "another" } });
  send([completed("first", 700)], { ref: { ...ref, environmentId: "another" }, detail }, { mutedScheduledTaskIds: [] });
  assert.deepEqual(reads, [ref, { ...ref, threadId: "new-thread" }, ref]);
  assert.deepEqual(events.map(item => item.key), ["env:shared", "env:shared", "env:shared", "another:shared"]);
});

test("attention requests and failures retain their own delivery rules, including native coverage and stops", async () => {
  let reads = 0;
  const { send, events } = harness({ readDetail: () => { reads++; } });
  const row = completed("auto", 100);
  const request = (id, kind) => ({ ...row, pendingRuntimeRequest: { id, kind } });
  send([request("approve", "command")]);
  send([request("input", "user_input")]);
  send([{ ...row, status: "failed" }]);
  for (const [index, nativeMode] of ["notifications", "notifications-and-sound"].entries()) {
    const policy = { nativeMode };
    send([completed(`covered-${index}`, 200 + index)], {}, policy);
    send([request(`covered-${index}`, "command")], {}, policy);
    send([{ ...row, status: "failed", latestRunId: `covered-${index}` }], {}, policy);
  }
  send([{ ...completed("stopped", 300), latestRunStopRequested: true }]);
  assert.equal(reads, 0);
  assert.deepEqual(events.map(item => item.title), ["等待审批", "等待输入", "会话失败"]);
});

test("unknown origins fail open once, and stale reads cannot deliver after a newer event, mode or connection", async () => {
  for (const reason of ["unavailable", "missing", "next-run", "read", "stopped", "native", "focus", "generation", "cached-generation", "forget"]) {
    const lookup = Promise.withResolvers();
    let reads = 0, allowed = true;
    const { send, events, tracker } = harness({ mutedScheduledTaskIds: [scheduledTaskId],
      readDetail: () => { reads++; return lookup.promise; }, canDeliver: () => allowed });
    const row = completed("manual", 200);
    const pending = send([row]);
    send([row]);
    if (reason === "next-run") send([{ ...row, status: "running", latestRunId: "new" }]);
    if (reason === "read") send([{ ...row, lastVisitedAt: 201 }]);
    if (reason === "stopped") send([{ ...row, latestRunStopRequested: true }]);
    if (reason === "native") send([row], {}, { nativeMode: "notifications" });
    if (reason === "focus") allowed = false;
    if (reason === "generation") send([row], { connectionGeneration: "second" });
    if (reason === "cached-generation") send([row], { connectionGeneration: "second", shellSource: "cached" });
    if (reason === "forget") tracker.forget(environmentId);
    if (reason === "unavailable") lookup.reject(new Error("offline"));
    else lookup.resolve({ scheduledRuns: [{ runId: "old", scheduledTaskId }] });
    await pending;
    assert.equal(reads, 1, reason);
    assert.equal(events.length, Number(["unavailable", "missing"].includes(reason)), reason);
  }
});

test("a muted and a manual run with identical completion timestamps remain separate events", async () => {
  const detail = threadData(detailFor(["auto", "manual"].map(run), [message("auto", scheduledTaskId), message("manual")]), threadId);
  const { send, events } = harness({ readDetail: () => detail });
  send([completed("auto", 100)], { detail });
  await send([completed("manual", 100)], { detail });
  send([completed("manual", 100)], { detail });
  assert.equal(events.length, 1);
});
