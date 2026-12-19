import assert from "node:assert/strict";
import test from "node:test";
import { applyShellEvent, shellData } from "../src/adapters/snapshots.mjs";
import { groupRelations, groupUsageChildren, relationSource } from "../src/adapters/subagents.mjs";
import { attentionRows, resultToken, rowStatus, taskGroup } from "../src/runtime/attention.js";
import { forkPoint, runProviderInstance, selectedRelationHistory, taskLabel } from "../src/runtime/relations.js";
import { next, shell } from "./fixtures.mjs";

const job = (id, parentThreadId, extra) => ({ id, parentThreadId, creationSource: "mcp", relationshipToParent: "subagent", ...extra });
const fork = (id, parentThreadId, extra) => ({ id, parentThreadId, relationshipToParent: "fork", ...extra });
const rows = (environment, ...threads) => threads.map(thread => [`${environment}:${thread.id}`, thread]);
const ref = { environmentId: "local", threadId: "thread" }, runId = "run";
const snapshot = projection => ({ environmentId: "local", projection: { thread: { id: "thread" }, ...projection } });
const complete = { status: "completed", latestRunId: runId, latestRunCompletedAt: 200 };

test("shell and updates carry just the confirmed fork point and this run's real wait targets", () => {
  const raw = { id: "thread", activeRunId: runId, blockedOnThreadWait: true, status: "running", lastError: "diagnostic",
    forkedFrom: { type: "run", threadId: "parent", runId, text: "private" },
    pendingBackgroundTasks: [
      { kind: "subagent", childThreadId: "child", runId, description: "private" },
      { kind: "subagent", childThreadId: "child" }, { kind: "command", childThreadId: "not-a-child" },
      { kind: "subagent", childThreadId: "old", runId: "old" }, { kind: "subagent" }
    ] };
  const projected = shellData(shell(raw)), row = projected.threads[0];
  assert.deepEqual(row.forkedFrom, { type: "run", threadId: "parent", runId });
  assert.deepEqual(row.waitingChildIds, ["child"]);
  assert.equal(row.blockedOnThreadWait, true);
  assert.equal(row.lastError, undefined);
  assert.equal(row.pendingBackgroundTasks, undefined);
  const update = applyShellEvent(projected, { kind: "thread.updated", sequence: 4, location: "active",
    thread: { ...raw, blockedOnThreadWait: false, forkedFrom: { type: "node", nodeId: runId } } }).threads[0];
  assert.equal(rowStatus(update), "running");
  assert.equal(update.waitingChildIds, undefined);
  assert.equal(update.forkedFrom, undefined);
  assert.deepEqual(shellData(shell({ ...raw, pendingBackgroundTasks: [] })).threads[0].waitingChildIds, []);
});

test("delegated jobs belong to the nearest independent conversation and ordinary forks keep their own children", () => {
  const threads = new Map([...rows("local", { id: "parent" }, fork("branch", "parent"),
    job("child", "branch", { rootThreadId: "parent" }), job("nested", "child"), job("provider", "branch", { creationSource: "provider" }),
    fork("side", "branch", { relationshipToParent: "side_chat" }), fork("grandchild", "branch"),
    job("step", "branch", { relationshipToParent: "workflow_step" }),
    job("deleted", "parent", { deletedAt: 8 }), job("foreign", "branch", { delegatedFrom: { environmentId: "remote", threadId: "branch" } }),
    job("orphan", "unknown"), job("root-only", undefined, { rootThreadId: "parent" }), job("loop1", "loop2"), job("loop2", "loop1")),
    ...rows("remote", { id: "branch" }, job("child", "branch"))]);
  const groups = groupRelations(threads);
  assert.deepEqual(groups.get("local:parent").jobs.map(entry => entry.key), ["local:root-only"]);
  assert.deepEqual(groups.get("local:parent").chats.map(entry => entry.key), ["local:branch"]);
  assert.deepEqual(groups.get("local:branch").jobs.map(entry => entry.key), ["local:child", "local:nested"]);
  assert.deepEqual(groups.get("local:branch").chats.map(entry => entry.key), ["local:grandchild", "local:side"]);
  assert.deepEqual(groups.get("remote:branch").jobs.map(entry => entry.key), ["local:foreign", "remote:child"]);
  assert.equal(groups.size, 3);
  const usage = groupUsageChildren(threads);
  assert.deepEqual(usage.get("local:branch").map(entry => entry.key).sort(), ["local:child", "local:nested", "local:provider", "local:step"]);
  assert.deepEqual(usage.get("local:parent").map(entry => entry.key), ["local:root-only"]);
  assert.deepEqual(usage.get("remote:branch").map(entry => entry.key), ["local:foreign", "remote:child"]);
  assert.equal(usage.size, 3);
});

test("delegation-only MCP jobs resolve the exact local or linked owner even when parent and child IDs collide", () => {
  const delegated = (id, environmentId, threadId, extra) => ({ id, creationSource: "mcp",
    delegatedFrom: { environmentId, threadId }, ...extra });
  const threads = new Map([...rows("local", { id: "main" }, delegated("local-job", "local", "main"),
    delegated("child", "remote", "main", { ...complete, status: "failed" }), delegated("orphan", "gone", "main"),
    delegated("incomplete", undefined, "main"), delegated("corrupt", "remote", "mismatch")),
    ...rows("remote", { id: "main" }, { id: "child" })]);
  threads.set("remote:mismatch", { id: "another" });
  const groups = groupRelations(threads);
  assert.deepEqual(groups.get("local:main").jobs.map(item => item.key), ["local:local-job"]);
  assert.deepEqual(groups.get("remote:main").jobs.map(item => item.key), ["local:child"]);
  const usage = groupUsageChildren(threads);
  assert.deepEqual([...usage].map(([parent, items]) => [parent, items.map(item => item.key)]),
    [["local:main", ["local:local-job"]], ["remote:main", ["local:child"]]]);
  assert.deepEqual(relationSource("local:child", threads).ref, { environmentId: "remote", threadId: "main" });
  assert.deepEqual(attentionRows(threads).map(item => [item.key, item.childKey]), [["remote:main", "local:child"]]);
  assert.equal(relationSource("local:corrupt", threads), null);
  assert.equal(relationSource("local:orphan", threads), null);
});

test("source uses the direct parent and only names a run on that source", () => {
  const origin = { type: "run", threadId: "branch", runId };
  const threads = new Map(rows("local", { id: "parent" }, fork("branch", "parent"),
    fork("chat", "branch", { rootThreadId: "parent", forkedFrom: origin }),
    fork("conflict", "parent", { forkedFrom: origin }), fork("no-point", "branch"),
    fork("linked", "branch", { delegatedFrom: { threadId: "branch", environmentId: "remote" } })));
  assert.deepEqual(relationSource("local:chat", threads), { ref: { environmentId: "local", threadId: "branch" },
    thread: threads.get("local:branch"), key: "local:branch", runId });
  assert.equal(relationSource("local:conflict", threads).runId, null);
  assert.equal(relationSource("local:no-point", threads).runId, null);
  assert.equal(relationSource("local:linked", threads), null);
});

test("requests outrank failures, seen terminal runs move to history and host-confirmed waits stay distinct", () => {
  const failed = { ...complete, status: "failed" };
  assert.equal(taskGroup(failed), "failure");
  assert.equal(taskGroup(failed, true), "history");
  assert.equal(taskGroup({ ...failed, lastVisitedAt: 200 }), "history");
  assert.equal(taskGroup({ ...failed, lastVisitedAt: 199 }), "failure");
  assert.notEqual(resultToken(failed), resultToken({ ...failed, latestRunId: "retry" }));
  assert.notEqual(resultToken(failed), resultToken(complete));
  assert.equal(taskGroup({ ...failed, pendingRuntimeRequest: { kind: "user_input" } }, true), "me");
  for (const [kind, expected] of [["command", "待审批"], ["user_input", "待我答复"], ["auth_refresh", "需刷新鉴权"]]) {
    const ask = { ...failed, pendingRuntimeRequest: { kind } };
    assert.equal(taskLabel(ask, taskGroup(ask, true)), expected);
  }
  const plan = { ...complete, interactionMode: "plan", hasActionableProposedPlan: true };
  assert.equal(taskLabel(plan, taskGroup(plan)), "待我审查");
  assert.equal(taskGroup(complete), "results");
  assert.equal(taskGroup(complete, true), "history");
  assert.equal(taskGroup({ ...complete, latestRunCompletedAt: null }), "results");
  assert.equal(resultToken({ ...complete, latestRunCompletedAt: null }), resultToken(complete));
  assert.equal(taskGroup({ status: "waiting" }), "blocked");
  assert.equal(taskGroup({ status: "running", blockedOnThreadWait: true }), "other");
  assert.equal(taskGroup({ status: "running", waitingChildIds: ["candidate"] }), "running");
  assert.equal(rowStatus({ status: "idle", blockedOnThreadWait: true }), "idle");
  assert.equal(rowStatus({ status: "running", blockedOnThreadWait: true }), "thread-wait");
});

test("hidden child action waits roll up without counting as approvals or unread results", () => {
  const child = job("child", "main", { ...complete, needsUserAction: true });
  const threads = new Map(rows("local", { id: "main", status: "running" }, child));
  assert.equal(taskGroup(child), "me");
  assert.equal(taskLabel(child, taskGroup(child)), "需要我处理");
  assert.equal(resultToken(child), null);
  assert.deepEqual(attentionRows(threads).map(({ key, childKey, status }) => [key, childKey, status]),
    [["local:main", "local:child", "waiting-action"]]);
  child.pendingRuntimeRequest = { kind: "user_input" };
  assert.equal(taskLabel(child, taskGroup(child)), "待我答复");
  child.pendingRuntimeRequest = { kind: "command" };
  assert.equal(taskLabel(child, taskGroup(child)), "待审批");
  delete child.pendingRuntimeRequest;
  child.creationSource = "provider";
  assert.deepEqual(attentionRows(threads), []);
  const quiet = { ...complete, latestRunQuiet: true };
  assert.equal(resultToken(quiet), null);
  assert.equal(taskGroup(quiet), "history");
});

test("only unread delegated failures roll up to their owning row and never cross environments", () => {
  const failed = { ...complete, status: "failed" };
  const threads = new Map(rows("local", { id: "main", status: "running" }, job("child", "main", failed),
    job("linked", "main", { ...failed, pendingRuntimeRequest: { kind: "command" }, delegatedFrom: { environmentId: "elsewhere", threadId: "main" } }),
    job("provider", "main", { ...failed, creationSource: "provider" })));
  assert.deepEqual(attentionRows(threads).map(entry => [entry.key, entry.childKey, entry.status]), [["local:main", "local:child", "failed"]]);
  assert.deepEqual(attentionRows(threads, 300, key => key === "local:child"), []);
  threads.get("local:child").pendingRuntimeRequest = { kind: "user_input" };
  assert.equal(attentionRows(threads, 300, () => true)[0].status, "waiting-input");
});

test("source prompt maps run to initiating message, preserving ordinal and rejecting inherited or unrelated messages", () => {
  const runs = [{ threadId: "thread", id: runId, ordinal: 4, userMessageId: "start" }];
  const message = { threadId: "thread", runId, id: "start", role: "user", text: "  How\n was it measured? " };
  const header = snapshot({ runs, messages: [{ ...message, id: "steer" }, { ...message, role: "assistant" },
    { ...message, threadId: "parent" }, { ...message, runId: "other" }, message] });
  assert.deepEqual(forkPoint(header, ref, runId), { messageId: "start", excerpt: "How was it measured?", ordinal: 4 });
  assert.deepEqual(forkPoint(snapshot({ runs, messages: [{ ...message, runId: "another" }] }), ref, runId),
    { messageId: null, excerpt: "", ordinal: 4 });
  assert.equal(forkPoint(snapshot({ runs, messages: [{ ...message, runId: null }] }), ref, runId).messageId, "start");
  assert.equal(forkPoint(header, { ...ref, environmentId: "remote" }, runId), null);
  assert.equal(forkPoint(header, ref, "missing"), null);
});

test("only the opened child's exact run can refine its provider badge", () => {
  const data = snapshot({ runs: [
    { id: runId, threadId: "parent", providerInstanceId: "foreign" },
    { id: "older", threadId: "thread", providerInstanceId: "previous" },
    { id: runId, threadId: "thread", providerInstanceId: "current" }
  ] });
  assert.equal(runProviderInstance(data, ref, runId), "current");
  assert.equal(runProviderInstance(data, { ...ref, environmentId: "remote" }, runId), undefined);
  assert.equal(runProviderInstance(data, { ...ref, threadId: "parent" }, runId), undefined);
  assert.equal(runProviderInstance(data, ref, "missing"), undefined);
});

test("selection reads are lazy and superseded, closed or reconnected views cannot publish stale text", async () => {
  const calls = [], completed = [];
  const history = selectedRelationHistory((ref, signal) => {
    const completion = Promise.withResolvers();
    calls.push({ ref, signal, completion });
    return completion.promise;
  }, () => completed.push("ready"));
  const project = value => value;
  assert.equal(history.select("local:child", null, project), null);
  const first = history.select("local:child", "first", project);
  assert.equal(first, history.select("local:child", "first", project));
  await next();
  assert.equal(first, history.select("local:child", "first", project));
  assert.equal(calls[0].signal.aborted, false);
  const second = history.select("remote:child", "first", project);
  await next();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(calls[1].ref, { environmentId: "remote", threadId: "child" });
  calls[0].completion.resolve("old");
  calls[1].completion.resolve("correct");
  await next();
  assert.equal(first.value, undefined);
  assert.equal(second.value, "correct");
  assert.deepEqual(completed, ["ready"]);
  history.select("remote:child", "retry", project);
  await next();
  history.clear();
  calls[2].completion.resolve("late");
  await next();
  assert.deepEqual(completed, ["ready"]);
});
