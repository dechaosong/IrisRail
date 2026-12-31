import test from "node:test";
import assert from "node:assert/strict";
import { forkHostThread, watchHostFamilies } from "../src/adapters/host-threads.mjs";
import { linkedFamilies, linkedEvents } from "../src/adapters/linked-threads.mjs";
import { noForkCheckpoint } from "../src/adapters/fork.mjs";
import { groupExecutionChildren, groupRelations } from "../src/adapters/subagents.mjs";
import { promptDuration } from "../src/runtime/rows.js";

function host() {
  const data = new Map(), listeners = new Map(), mounts = new Set();
  const registry = {
    get: key => data.get(key),
    subscribe(key, callback) { listeners.set(key, callback); return () => listeners.delete(key); }
  };
  const families = {
    snapshotAtom: id => id + ":snapshot", familyAtom: (id, thread) => id + ":" + thread,
    mount(r, id, thread) {
      assert.equal(r, registry);
      const key = id + ":" + thread;
      assert.ok(!mounts.has(key));
      mounts.add(key);
      return () => mounts.delete(key);
    }
  };
  const set = (key, value) => { data.set(key, value); listeners.get(key)?.(); };
  const api = { registry, families, shell: { stateValueAtom: id => id + ":state" } };
  return { set, mounts, listeners, api };
}
const parent = { id: "same:id", status: "completed", latestRunStartedAt: 1000, latestRunCompletedAt: 11000 };
const child = { id: "child", creationSource: "mcp", status: "completed", createdAt: 3000, latestRunCompletedAt: 14000,
  lineage: { rootThreadId: parent.id, parentThreadId: parent.id, relationshipToParent: "subagent" }, latestVisibleMessage: "private" };
const success = threads => ({ _tag: "Success", waiting: false, value: { threads } });

test("only a settled linked family contributes counts and elapsed time, using live rows through removal and reconnect", async () => {
  const { api, mounts, listeners, set } = host();
  const results = [];
  const watch = watchHostFamilies(api, value => results.push(value));
  const key = "mini:" + parent.id;
  set("mini:state", { status: "live" });
  set("mini:snapshot", { threads: [parent, child, { id: "other" }] });
  set("mini:other", { _tag: "Failure" });
  set(key, { ...success([parent]), waiting: true });
  watch([key, key, "mini:other"]);
  await Promise.resolve();
  assert.deepEqual(results.at(-1), []);
  assert.deepEqual([...mounts], [key, "mini:other"]);
  set(key, success([{ id: "different" }]));
  await Promise.resolve();
  assert.deepEqual(results.at(-1), []);
  set(key, success([parent, { ...child, status: "running", activeRunId: "old" }]));
  await Promise.resolve();
  const [{ environmentId, rows }] = results.at(-1);
  assert.equal(environmentId, "mini");
  assert.deepEqual(rows.map(row => row.id), [parent.id, child.id]);
  assert.ok(!JSON.stringify(rows).includes("private"));
  const threads = new Map(rows.map(row => [environmentId + ":" + row.id, row]));
  assert.equal(groupRelations(threads).get(key).jobs.length, 1);
  assert.equal(promptDuration(threads.get(key), groupExecutionChildren(threads).get(key)), "13s");
  const count = results.length;
  set("mini:snapshot", { threads: [parent, child, { id: "unrelated" }] });
  await Promise.resolve();
  assert.equal(results.length, count);
  set("mini:snapshot", { threads: [parent] });
  await Promise.resolve();
  assert.deepEqual(results.at(-1)[0].rows.map(t => t.id), [parent.id]);
  set("mini:state", { status: "disconnected" });
  await Promise.resolve();
  assert.deepEqual(results.at(-1), []);
  set("mini:state", { status: "live" });
  set(key, { _tag: "Initial", waiting: true });
  await Promise.resolve();
  assert.deepEqual(results.at(-1), []);
  set(key, success([parent]));
  await Promise.resolve();
  assert.equal(results.at(-1)[0].rows.length, 1);
  watch(["mini:other"]);
  await Promise.resolve();
  assert.deepEqual(results.at(-1), []);
  assert.deepEqual([...mounts], ["mini:other"]);
  watch([]);
  assert.equal(mounts.size, 0);
  assert.equal(listeners.size, 0);
});

test("a linked fork uses the selected environment once and keeps T3 checkpoint and permission failures", async () => {
  const { api, set } = host();
  const calls = [], ref = { environmentId: "mini", threadId: parent.id };
  const target = crypto.randomUUID(), signal = new AbortController().signal;
  api.dispatch = {};
  api.failure = result => result.message;
  let reply = { _tag: "Success" };
  api.run = async (...args) => { calls.push(args); return reply; };
  set("local:state", { status: "live" });
  set("local:snapshot", { threads: [parent] });
  await assert.rejects(forkHostThread(api, ref, target, signal), /请先连接/);
  set("mini:state", { status: "live" });
  set("mini:snapshot", { threads: [{ ...parent, archivedAt: "yesterday" }] });
  await assert.rejects(forkHostThread(api, ref, target, signal), /活动列表/);
  assert.equal(calls.length, 0);
  set("mini:snapshot", { threads: [parent] });
  await forkHostThread(api, ref, target, signal);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [api.registry, api.dispatch, { environmentId: "mini", input: {
    type: "thread.fork", commandId: calls[0][2].input.commandId, createdBy: "user", creationSource: "web",
    sourceThreadId: parent.id, targetThreadId: target, sourcePoint: { type: "latest_stable" }
  } }, { reportFailure: false, signal }]);
  reply = { _tag: "Failure", message: noForkCheckpoint };
  await assert.rejects(forkHostThread(api, ref, target, signal), { code: "fork_no_checkpoint" });
  reply.message = "The authenticated token is missing required scope: orchestration:operate.";
  await assert.rejects(forkHostThread(api, ref, target, signal), /操作权限.*orchestration:operate/);
  reply.message = "T3 rejected the command";
  reply.cause = { reasons: [{ _tag: "Fail", error: { _tag: "OrchestrationV2DispatchCommandError", commandType: "thread.fork" } }] };
  await assert.rejects(forkHostThread(api, ref, target, signal), { message: reply.message, code: "fork_rejected" });
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls.map(call => call[2].input.commandId)).size, 1);
});

test("only visible or open linked rows request data, ignoring late replies after a row changes", () => {
  const root = new EventTarget(), controller = new AbortController(), requests = [], results = [];
  let intersect, disconnected;
  const page = { CustomEvent, IntersectionObserver: class {
    constructor(cb) { intersect = cb; }
    observe() {} unobserve() {} disconnect() { disconnected = true; }
  } };
  root.addEventListener(linkedEvents.watch, event => { requests.push(JSON.parse(event.detail)); event.preventDefault(); });
  const sync = linkedFamilies(page, root, controller.signal, families => results.push(families));
  const row = { dataset: { threadItem: "mini:first" } };
  const rows = [row, { dataset: { threadItem: "mini:hidden" } }, { dataset: { threadItem: "local:first" } }];
  const eligible = key => key.startsWith("mini:");
  sync(rows, null, eligible);
  assert.equal(requests.length, 0);
  intersect([{ target: row, isIntersecting: true }]);
  sync(rows, "mini:first", eligible);
  assert.deepEqual(requests, [{ revision: 1, keys: ["mini:first"] }]);
  row.dataset.threadItem = "mini:second";
  sync(rows, "mini:open", eligible);
  assert.deepEqual(requests.at(-1).keys, ["mini:open", "mini:second"]);
  for (const revision of [1, 2]) root.dispatchEvent(new CustomEvent(linkedEvents.rows, { detail: JSON.stringify({ revision, families: [revision] }) }));
  assert.deepEqual(results, [[2]]);
  sync(rows, "mini:open", () => false);
  assert.deepEqual(requests.at(-1).keys, []);
  sync(rows, "mini:open", eligible);
  controller.abort();
  assert.equal(disconnected, true);
  assert.deepEqual(requests.at(-1).keys, []);
});
