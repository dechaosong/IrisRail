import assert from "node:assert/strict";
import test from "node:test";
import { readLiveDetail, shellData, threadData } from "../src/adapters/snapshots.mjs";
import { bindNotifications, deliverNotification } from "../src/adapters/notifications.mjs";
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
  const policy = { enabled: true, background: true, ...options };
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

test("successful scheduled runs stay quiet across tasks, threads and environments while manual runs still notify", async () => {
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
  send([completed("resumed", 600)], { detail });
  send([], { ref: { ...ref, environmentId: "another" } });
  send([completed("first", 700)], { ref: { ...ref, environmentId: "another" }, detail });
  assert.deepEqual(reads, [ref, { ...ref, threadId: "new-thread" }, ref]);
  assert.deepEqual(events.map(item => item.key), ["env:shared"]);
});

test("quiet completions never need detail and cannot deliver a pending completion alert", async () => {
  const lookup = Promise.withResolvers();
  let reads = 0;
  const { send, events } = harness({ readDetail: () => { reads++; return lookup.promise; } });
  const row = completed("auto", 100);
  const pending = send([row]);
  send([{ ...row, latestRunQuiet: true }]);
  lookup.reject(new Error("offline"));
  await pending;
  await send([{ ...completed("next", 200), latestRunQuiet: true }]);
  assert.equal(reads, 1);
  assert.deepEqual(events, []);
  send([{ ...row, latestRunQuiet: true, pendingRuntimeRequest: { kind: "command", id: "approval" } }]);
  send([{ ...row, latestRunQuiet: true, status: "failed" }]);
  assert.deepEqual(events.map(event => event.title), ["等待审批", "会话失败"]);
});

test("external actions alert once per mark, respect native delivery and keep real questions distinct", () => {
  const { send, events } = harness();
  const row = { ...completed("run", 100), needsUserAction: true, needsUserActionAt: 110, completionHeld: true };
  send([row]);
  send([{ ...row, latestRunId: "unrelated", updatedAt: 120 }]);
  send([{ ...row, pendingRuntimeRequest: { kind: "user_input", id: "question" } }]);
  send([row]);
  send([{ ...row, needsUserActionAt: 130 }], {}, { nativeMode: "notifications" });
  send([{ ...row, needsUserActionAt: 140 }]);
  assert.deepEqual(events.map(event => event.title), ["需要我处理", "等待输入", "需要我处理"]);
});

test("an action wait belongs to its child even when siblings share one parent and mark time", () => {
  const { send, events } = harness();
  const parent = { id: threadId, status: "running" };
  const child = id => ({ id, parentThreadId: threadId, relationshipToParent: "subagent", creationSource: "mcp",
    status: "completed", needsUserAction: true, needsUserActionAt: 120 });
  send([parent, child("first")]);
  send([parent, child("second")]);
  send([parent, child("first")]);
  send([parent, child("third")], {}, { nativeMode: "notifications-and-sound" });
  assert.deepEqual(events.map(({ key, title }) => [key, title]), [
    ["env:shared", "需要我处理"], ["env:shared", "需要我处理"]
  ]);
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
    const { send, events, tracker } = harness({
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

test("a scheduled and a manual run with identical completion timestamps remain separate events", async () => {
  const detail = threadData(detailFor(["auto", "manual"].map(run), [message("auto", scheduledTaskId), message("manual")]), threadId);
  let reads = 0;
  const { send, events } = harness({ readDetail: () => { reads++; return detail; } });
  await send([completed("auto", 100)], { detail: { sequence: 0, scheduledRuns: [] } });
  await send([completed("manual", 100)], { detail });
  send([completed("manual", 100)], { detail });
  assert.equal(events.length, 1);
  assert.equal(reads, 1);
});

test("a completed parent waits for pending delegated delivery, then notifies only once", async () => {
  const { send, events } = harness();
  const project = tasks => shellData({ snapshotSequence: 2, threads: [{ ...completed("r1", 200), pendingBackgroundTasks: tasks }] }).threads;
  await send(project([{ taskId: "job-1", kind: "subagent", childThreadId: "child" }]));
  assert.equal(events.length, 0);
  await send(project([]));
  await send(project([]));
  assert.deepEqual(events.map(event => event.key), ["env:shared"]);
});

test("a linked environment's child outcome stays with the parent while input still notifies", async () => {
  const { send, events } = harness();
  const child = { ...completed("child-run", 200), creationSource: "mcp", delegatedFrom: { environmentId: "parent-host", threadId: "parent" } };
  await send([child]);
  await send([{ ...child, status: "failed" }]);
  await send([{ ...child, status: "waiting", pendingRuntimeRequest: { kind: "user_input", id: "question" } }]);
  await send([{ ...completed("own-run", 400), delegatedFrom: null }]);
  assert.deepEqual(events.map(event => event.title), ["等待输入", "会话已完成"]);
});

test("desktop notifications follow current host settings and supplement uncovered requests", async () => {
  const notices = [], lifetime = new AbortController();
  const document = Object.assign(new EventTarget(), { hidden: true, hasFocus: () => !document.hidden });
  let settings = { notificationMode: "notifications" }, reads = 0;
  const page = {
    document, Event, CustomEvent, location: new URL("t3code://app/"),
    desktopBridge: { async getClientSettings() { reads++; return settings; } },
    Notification: class extends EventTarget {
      static permission = "granted";
      constructor(title) { super(); notices.push(title); }
    }
  };
  bindNotifications(page, lifetime.signal, undefined, () => page.desktopBridge.getClientSettings());
  const tracker = notificationTracker(value => deliverNotification(page, value, assert.fail));
  let sequence = 0;
  const send = (...threads) => tracker.accept({ ref, connectionGeneration: "one", shellSource: "live",
    shell: { sequence: ++sequence, threads } }, { enabled: true, background: true });
  const parent = { id: threadId, status: "running" };
  const request = (id, kind) => ({ ...parent, pendingRuntimeRequest: { id, kind } });
  send(parent);
  send(request("approve", "command"));
  send(request("question", "user_input"));
  send({ ...parent, status: "failed", latestRunId: "failed" });
  await send(completed("done", 100));
  assert.equal(reads, 4);
  assert.deepEqual(notices, []);
  send(request("refresh", "auth_refresh"));
  const child = { ...request("child", "user_input"), id: "child", parentThreadId: threadId };
  send(parent, { ...child, relationshipToParent: "subagent" });
  assert.equal(reads, 4);
  settings = { notificationMode: "notifications-and-sound" };
  await send(parent, { ...child, id: "side", relationshipToParent: "side_chat" });
  assert.equal(reads, 5);
  assert.deepEqual(notices, ["需刷新鉴权", "等待输入"]);
  settings = { notificationMode: "sound", notificationsOnlyWhenNeeded: true };
  await send(completed("quiet", 200));
  await send(request("sound", "command"));
  settings = { notificationMode: "off" };
  await send(completed("manual", 300));
  assert.deepEqual(notices, ["需刷新鉴权", "等待输入", "等待审批", "会话已完成"]);
  send(request("foreground", "command"));
  document.hidden = false;
  await Promise.resolve();
  document.hidden = true;
  page.desktopBridge.getClientSettings = async () => { throw Error("unavailable"); };
  await send(request("unavailable", "command"));
  page.desktopBridge.getClientSettings = async () => settings;
  send(request("switch", "command"));
  lifetime.abort();
  await send(request("no bridge", "command"));
  assert.equal(notices.length, 4);
});

test("only-when-needed also quiets web completions in sound-only mode", async () => {
  const { send, events } = harness({ nativeMode: "sound", onlyWhenNeeded: true });
  await send([completed("quiet", 100)]);
  await send([completed("normal", 200)], {}, { onlyWhenNeeded: false });
  assert.deepEqual(events.map(item => item.title), ["会话已完成"]);
});
