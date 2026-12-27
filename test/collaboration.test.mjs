import assert from "node:assert/strict";
import test from "node:test";
import { collaborationDraft, collaborationModels, collaborationRequests, collaborationRounds, projectPlan, resumeBlock, validPlan } from "../src/adapters/collaboration.mjs";
import { shellData, threadData } from "../src/adapters/snapshots.mjs";

const thread = { id: "parent", projectId: "p", runtimeMode: "auto", worktreePath: null };
const models = { providers: [{ instanceId: "provider", models: [{ slug: "model-a", name: "A" }, { slug: "model-b", name: "B" }] }] };
const choice = JSON.stringify(["provider", "model-a"]);

test("discussion budgets apply to fresh workers only and old saved plans stay mediated", () => {
  const role = { role: "调研", model: "" };
  const base = { roles: [role, role], verify: true, reviewer: "" };
  const draft = plan => collaborationDraft(plan, "local", new Map());
  for (const discussion of [0, 1, 2]) {
    const plan = projectPlan({ ...base, discussion });
    assert.ok(validPlan(plan));
    assert.equal(plan.discussion, discussion);
    if (!discussion) assert.doesNotMatch(draft(plan), /t3_thread_send/);
    else {
      assert.ok(draft(plan).includes("全组最多 " + discussion + " 轮"));
      assert.match(draft(plan), /t3_thread_send.*不联系引用、续用会话或独立验证者.*达成一致即停/);
    }
  }
  assert.equal(validPlan({ ...base, discussion: 3 }), false);
  assert.match(draft(projectPlan(base)), /负责人转交/);
  assert.doesNotMatch(draft({ ...base, roles: [role, { ...role, resume: "old" }], discussion: 1 }), /t3_thread_send/);
  assert.match(draft({ ...base, roles: [], discussion: 2 }), /t3_thread_send/);
});

test("a project plan never retains references, destinations, prompts or history", () => {
  const plan = { roles: [{ role: " Implementation ", model: choice, resume: "other" }], verify: true,
    reviewer: "", reference: "reference", messages: ["sensitive"] };
  const saved = projectPlan(plan);
  assert.ok(validPlan(saved));
  assert.equal(validPlan({ ...saved, roles: [null] }), false);
  assert.deepEqual(saved, { roles: [{ role: "Implementation", model: choice }], verify: true, reviewer: "" });
  const available = collaborationModels({ config: models });
  const draft = collaborationDraft(saved, "local", available);
  assert.match(draft, /model-a（provider）/);
  assert.match(draft, /独立会话只读验证/);
  assert.doesNotMatch(draft, /sensitive|reference|other/);
  const withSession = collaborationDraft(plan, "local", available);
  assert.match(withSession, /原会话继续 t3-thread:\/\/v2\/local\/other/);
  assert.match(withSession, /仅供参考.*local\/reference/);
  assert.throws(() => collaborationDraft(saved, "local", new Map()), /不可用/);
  assert.doesNotMatch(collaborationDraft({ ...saved, verify: false }, "local", available), /独立会话/);
});

test("only fresh scoped limits block the matching model, stopped providers remain visible", () => {
  const now = Date.now();
  const account = { status: "ready", checkedAt: new Date(now).toISOString(), pools: { default: {
    windows: [{ id: "5h", usedPercent: 100, modelIds: ["model-a"], resetsAt: new Date(now + 600000).toISOString() }] } } };
  const frame = { config: models, quotas: { provider: account } };
  assert.equal(collaborationModels(frame, now).get(choice).reason, "额度已用完");
  assert.equal([...collaborationModels(frame, now).values()][1].reason, "");
  assert.equal(collaborationModels(frame, now + 300001).get(choice).reason, "");
  const disabled = { ...models.providers[0], enabled: false };
  assert.equal(collaborationModels({ config: { providers: [disabled] } }).get(choice).reason, "已停用");
});

test("a continuation needs an idle, compatible, writable, distinct project conversation", () => {
  const other = { ...thread, id: "other", status: "completed" };
  assert.equal(resumeBlock(thread, other), "");
  for (const patch of [{ id: thread.id }, { status: "running" }, { status: "queued" }, { activeRunId: "active" },
    { pendingRuntimeRequest: { id: "one" } }, { readOnly: true }, { creationSource: "provider" }, { archivedAt: "then" },
    { deletedAt: "then" }, { runtimeMode: "full-access" }, { projectId: "another" }, { worktreePath: "/another" }]) {
    assert.ok(resumeBlock(thread, { ...other, ...patch }), JSON.stringify(patch));
  }
});

test("different work from the same child, a completion wake and two approvals remain distinct", () => {
  const task = { id: "A", runId: "r1", threadId: "parent", childThreadId: "child", status: "completed", result: "test failed" };
  const projection = { thread, runs: [{ id: "r1", completedAt: 1 }, { id: "r2" }, { id: "wake" }],
    subagents: [task, { ...task, id: "B", runId: "r2", status: "waiting", result: null },
      { ...task, id: "native", origin: "provider_native", runId: "wake", childThreadId: null },
      { ...task, id: "wrong", threadId: "unrelated" }, { ...task, id: "unknown", runId: null }, task],
    messages: [{ id: "a1", role: "assistant", runId: "r1" }, { id: "a2", role: "assistant", runId: "r1" },
      { role: "user", text: "【IrisRail 协作】", runId: "r2" },
      { role: "user", runId: "wake", delegatedCompletion: { parentRunId: "r2", taskIds: ["B"] } }],
    visibleTurnItems: [{ item: { messageId: "a2", phase: "commentary", type: "assistant_message" } }],
    runtimeRequests: [{ id: "r", runId: "wake", status: "pending", kind: "command" }] };
  const rounds = threadData({ projection }, thread.id).collaboration.sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].messageId, "a1");
  assert.deepEqual(rounds[1].tasks.map(t => t.id), ["B", "native"]);
  assert.deepEqual(rounds[1].runIds, ["r2", "wake"]);
  assert.ok(rounds[1].requested);
  assert.doesNotMatch(JSON.stringify(rounds), /test failed|IrisRail 协作/);
  const child = { id: "child", pendingRuntimeRequest: { kind: "user_input", id: "r" } };
  const parent = { ...thread, pendingRuntimeRequest: { kind: "command", id: "r" } };
  const rows = collaborationRequests(rounds[1], parent, new Map([["local:child", child]]), "local");
  assert.deepEqual(rows.map(r => r.kind), ["command", "user_input"]);
  assert.equal(shellData({ snapshotSequence: 1, threads: [thread] }).threads[0].runtimeMode, "auto");
  assert.deepEqual(collaborationRounds({ thread, messages: [{ role: "user", text: "hello", runId: "x" }] }), []);
});

test("only supported reasoning and tier options survive model projection, saving and revalidation", async () => {
  const { configData } = await import("../src/adapters/snapshots.mjs");
  const model = { slug: "a", name: "A", capabilities: { optionDescriptors: [
    { id: "thought_level", type: "select", options: [{ id: "high" }, { id: "low", isDefault: true }] },
    { id: "permissions", type: "select", options: [{ id: "full-access" }] }] } };
  const config = configData({ providers: [{ instanceId: "p", driver: "antigravity", models: [
    { slug: "b", name: "B" }, model, { slug: "c", name: "C" }] }],
    settings: { favorites: [{ provider: "p", model: "a" }], providerModelPreferences: { p: { hiddenModels: ["c"], modelOrder: ["a", "b"] } } } });
  assert.doesNotMatch(JSON.stringify(config), /permissions|full-access/);
  const list = collaborationModels({ config });
  assert.deepEqual([...list.values()].map(m => m.model), ["a", "b"]);
  assert.equal([...list.values()][0].favorite, 0);
  const row = { role: "验证", model: JSON.stringify(["p", "a", { thought_level: "high" }]) };
  const saved = projectPlan({ roles: [row], verify: false, reviewer: "" });
  assert.match(collaborationDraft(saved, "a", list), /thought_level=high/);
  config.providers[0].models[1].options[0].values = ["low"];
  assert.throws(() => collaborationDraft(saved, "a", collaborationModels({ config })), /不可用/);
});

test("live favorite, hidden-model and reset events update the next picker without copying provider settings", async () => {
  const { applyConfig } = await import("../src/adapters/rpc.mjs");
  const providers = ["z", "a"].map(instanceId => ({
    instanceId, displayName: "Codex", driver: "codex", models: [{ slug: "m", name: "Model" }]
  }));
  let config = applyConfig(null, { type: "snapshot", config: { providers } });
  const available = () => [...collaborationModels({ config }).values()];
  assert.deepEqual(available().map(m => m.badge), ["2", "1"]);
  const patch = (set, reset) => { config = applyConfig(config, { type: "settingsPatched", payload: { set, reset } }); };
  patch({ favorites: [{ provider: "a", model: "m" }], providerInstances: { private: true } });
  patch({ providerModelPreferences: { z: { hiddenModels: ["m"] } } });
  assert.deepEqual(available().map(m => m.favorite), [0]);
  assert.doesNotMatch(JSON.stringify(config), /private/);
  patch({}, ["providerModelPreferences"]);
  assert.deepEqual(available().map(m => m.favorite), [undefined, 0]);
  config = applyConfig(config, { type: "settingsUpdated", payload: { settings: {} } });
  assert.ok(available().every(m => m.favorite == null));
});
