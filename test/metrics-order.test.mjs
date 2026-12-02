import test from "node:test";
import assert from "node:assert/strict";
import { accountOverview, projectionMetrics, createTpsMeter, createTextTpsMeter, textTokenEstimate, formatTps, quotaWindows, subscriptionView } from "../src/adapters/metrics.mjs";
import { orderKeyBetween, activeOrderKey, planMove, planReorder, folderVisualOrder, saveFolderOrder, validOrderKey, manualSection } from "../src/adapters/order.mjs";
import { sample, bounded } from "./fixtures.mjs";

test("overview keeps Antigravity pool boundaries when incomplete sources overlap", () => {
  const stamp = "2026-01-01T00:00:00Z", now = Date.parse(stamp);
  const used = (id, percent) => ({ id, kind: id.endsWith("5h") ? "session" : "weekly", usedPercent: percent });
  const frame = { config: { providers: [{ instanceId: "daily", driver: "antigravity" }] },
    quotas: { daily: { instanceId: "daily", driver: "antigravity", status: "ready", quotaScope: "fixture", checkedAt: stamp,
      pools: { gemini: { windows: [used("gemini-5h", 7)] } } } },
    custom: [{ id: "irisrail-http", checkedAt: stamp, quotaAccounts: [{ providerInstanceId: "daily",
      windows: [used("gemini-5h", 80), used("3p-5h", 17), used("weekly", 41)] }] }] };
  const [account] = accountOverview(frame, true, now);
  assert.deepEqual(account.pools.map(pool => [pool.id, pool.five?.remaining, pool.week?.remaining]),
    [["gemini", 93, undefined], ["claude-gpt", 83, undefined], ["default", undefined, 59]]);
  assert.ok(!account.pools[0].five.supplemental && account.pools[1].five.supplemental);
  for (const model of ["gemini-test", "claude-test"]) assert.equal(subscriptionView(frame, { instanceId: "daily", model }, true).week, undefined);
  assert.equal(subscriptionView(frame, { instanceId: "daily", model: "claude-test" }, true).five.remainingPercent, 83);
  frame.config.providers[0].enabled = false;
  assert.deepEqual(accountOverview(frame, true, now).map(item => [item.other, item.status, item.pools]), [[true, "disabled", undefined]]);
});

test("custom-only account quotas use the source observation time and have no failed local refresh", () => {
  const checkedAt = "2026-12-01T12:00:00Z";
  const frame = { quotas: { tools: { instanceId: "tools", driver: "claude", status: "unavailable" } },
    custom: [{ id: "irisrail-http", checkedAt, quotaAccounts: [{ providerInstanceId: "tools",
      windows: [{ id: "week", kind: "weekly", usedPercent: 47 }] }] }] };
  const [account] = accountOverview(frame, true, Date.parse(checkedAt));
  assert.equal(account.pools[0].week.remaining, 53);
  assert.equal(account.refreshable, false);
  assert.equal(account.refreshFailed, false);
  assert.equal(account.checkedAt, checkedAt);
  assert.equal(account.stale, false);
});

test("context uses active provider, newest usage, and strictly newer completed compaction", () => {
  const { projection } = bounded();
  const at = "2026-10-01T00:00:10Z", before = "2026-10-01T00:00:09Z", after = "2026-10-01T00:00:11Z";
  projection.providerThreads = [{ id: "provider-thread", contextUsage: { usedTokens: 50, cachedInputTokens: 10 }, updatedAt: before }];
  assert.equal(projectionMetrics(projection).context.usedPercent, null);
  projection.providerTurns = [
    { id: "retired", ordinal: 8, providerThreadId: "old", tokenUsage: { usedTokens: 100, updatedAt: after } },
    { id: "current", ordinal: 2, providerThreadId: "provider-thread", tokenUsage: { usedTokens: 95, maxTokens: 100, cachedInputTokens: 20, updatedAt: at } }
  ];
  const item = { type: "compaction", providerThreadId: "provider-thread", status: "completed", completedAt: at, afterTokenCount: 12 };
  projection.visibleTurnItems = [{ item }];
  assert.deepEqual(projectionMetrics(projection).context, { usedTokens: 95, maxTokens: 100, cachedInputTokens: 20, usedPercent: 95, compacted: false,
    segments: [{ kind: "cached", tokens: 20 }, { kind: "input", tokens: 75 }] });
  item.completedAt = after;
  assert.deepEqual(projectionMetrics(projection).context, { usedTokens: 12, maxTokens: 100, cachedInputTokens: null, usedPercent: 12, compacted: true,
    segments: [{ kind: "compacted", tokens: 12 }] });
  item.afterTokenCount = 0;
  assert.equal(projectionMetrics(projection).context.usedTokens, 0);
  delete item.afterTokenCount;
  assert.equal(projectionMetrics(projection).context, null);
  item.providerThreadId = "old";
  assert.equal(projectionMetrics(projection).context.usedTokens, 95);
  assert.equal(projectionMetrics(projection).turn.id, "current");
});

test("context estimates active post-compaction categories and reconciles to the sampled total", () => {
  const { projection } = bounded();
  projection.providerThreads = [{ id: "provider-thread", updatedAt: 100, contextUsage: {
    usedTokens: 122400, maxTokens: 512000, cachedInputTokens: 30000, autoCompactThreshold: 409600 } }, { id: "other" }];
  const turn = { id: "active-turn", providerThreadId: "provider-thread", startedAt: 21 };
  projection.providerTurns = [turn];
  const item = (id, type, createdAt, text, extra) => ({ id, type, providerTurnId: turn.id, createdAt, text, ...extra });
  const omitted = item("tool", "command_execution", 26, "fixture".repeat(100), { outputOmitted: true });
  projection.visibleTurnItems = [
    { item: { type: "compaction", status: "completed", providerThreadId: "provider-thread", completedAt: 20, afterTokenCount: 15 } },
    { item: item("old", "assistant_message", 10, "x".repeat(800000)) },
    { item: item("foreign", "dynamic_tool", 25, "x".repeat(800000), { providerThreadId: "other" }) },
    { item: omitted }, { item: item("reason", "reasoning", 27, "fixture".repeat(10)) }
  ];
  projection.turnItems = [omitted];
  projection.messages = [{ id: "message", role: "user", providerTurnId: turn.id, createdAt: 24, content: "fixture".repeat(200) }];
  const { context } = projectionMetrics(projection);
  assert.equal(context.usedPercent, 122400 * 100 / 512000);
  assert.equal(context.autoCompactThreshold, 80);
  assert.equal(context.estimated, true);
  const parts = Object.fromEntries(context.segments.map(part => [part.kind, part.tokens]));
  assert.deepEqual(parts, { system: 32768, dialogue: 350, tools: 89264, reasoning: 18 });
  assert.equal(Object.values(parts).reduce((sum, value) => sum + value, 0), 122400);
  assert.doesNotMatch(JSON.stringify(context), /fixture|provider-thread/);
  projection.visibleTurnItems = projection.turnItems = projection.messages = [];
  const usage = projection.providerThreads[0].contextUsage;
  Object.assign(usage, { inputTokens: 100000, outputTokens: 22400 });
  assert.deepEqual(projectionMetrics(projection).context.segments, [
    { kind: "cached", tokens: 30000 }, { kind: "input", tokens: 70000 }, { kind: "output", tokens: 22400 }
  ]);
  delete usage.cachedInputTokens;
  assert.deepEqual(projectionMetrics(projection).context.segments, [{ kind: "context", tokens: 122400 }]);
});

test("TPS measures completed main-agent output per second and formats exact and estimated rates", () => {
  const meter = createTpsMeter();
  const turn = { id: "t", scope: "main_agent", usageStatus: "complete", status: "completed",
    outputTokens: 2400, startedAt: "2026-11-01T00:00:00Z", completedAt: "2026-11-01T00:00:30Z" };
  assert.deepEqual(meter.sample("environment:thread", turn), { value: 80, estimated: false });
  assert.equal(formatTps({ value: 8.51, estimated: false }), "8.5 tok/s");
  assert.equal(formatTps({ value: 57.6, estimated: true }), "≈58 tok/s");
  for (const patch of [{ scope: "subagent" }, { usageStatus: "partial" }, { completedAt: turn.startedAt },
    { completedAt: "?" }, { startedAt: null }, { outputTokens: null, usedTokens: 360, durationMs: 120 }]) {
    assert.equal(meter.sample("env:thread", { ...turn, ...patch }), null);
  }
  assert.equal(meter.sample("env:thread", { ...turn, outputTokens: 0 }).value, 0);
});

test("stream estimate resets on turn, environment, time or counter rollback", () => {
  const meter = createTpsMeter();
  const turn = { id: "one", scope: "main_agent", usageStatus: "partial", status: "running" };
  const sampleRate = (outputTokens, now, key = "a:one", id = "one") => meter.sample(key, { ...turn, id, outputTokens }, now);
  assert.equal(sampleRate(4, 1000), null);
  assert.equal(sampleRate(6, 1200), null);
  assert.deepEqual(sampleRate(14, 2000), { value: 10, estimated: true });
  assert.deepEqual(sampleRate(34, 3000), { value: 20, estimated: true });
  assert.equal(sampleRate(2, 4000), null);
  assert.equal(sampleRate(5, 5000).value, 3);
  assert.equal(sampleRate(999, 6000, "a:one", "two"), null);
  assert.equal(sampleRate(1000, 7000, "b:one", "two"), null);
  assert.equal(sampleRate(1001, 6500, "b:one", "two"), null);
  const stream = (streamTokens, sampleAt) => meter.sample("stream", { ...turn, outputTokens: 1, streamTokens, sampleAt });
  assert.equal(stream(2, 1000), null);
  assert.deepEqual(stream(31, 1500), { value: 58, estimated: true });
});

test("quota matches instance, model and bound accounts without mixing same-driver identities", () => {
  const window = (label, usedPercent = 20) => ({ label, kind: "weekly", usedPercent });
  const config = {
    providers: [{ instanceId: "alpha", driver: "codex", usageLimits: { windows: [window("one"), { ...window("model"), modelIds: ["other"] }] } },
      { instanceId: "beta", driver: "codex", usageLimits: { windows: [window("wrong")] } }],
    usageLimitSources: [{ quotaAccounts: [{ providerInstanceId: "alpha", windows: [window("two"), window("invalid", Infinity)] },
      { providerInstanceId: "beta", windows: [window("wrong")] }, { windows: [window("unbound")] }] }]
  };
  assert.deepEqual(quotaWindows(config, "alpha", "m1").map(item => item.label), ["one", "two"]);
  assert.deepEqual(quotaWindows(config, "codex"), []);
  assert.deepEqual(quotaWindows(config, null), []);
});

test("fractional keys preserve native midpoint results, zero tier and open bounds", () => {
  for (const [before, after, expected] of [[null, null, "n"], ["", "", "n"], [null, "b", "an"], ["b", "c", "bn"],
    ["z", null, "zn"], ["0b", "0c", "0bn"], ["0b", "b", "0o"], ["aab", "aac", "aabn"]]) {
    assert.equal(orderKeyBetween(before, after), expected);
  }
  for (const args of [["b", "b"], ["c", "b"], ["a", "b"], [null, "00b"], ["X", null], ["0", null]]) assert.equal(orderKeyBetween(...args), null);
  const newer = activeOrderKey(sample()), older = activeOrderKey({ createdAt: "2020-01-01" });
  assert.ok(newer < older && newer.startsWith("0") && validOrderKey(newer));
  assert.equal(activeOrderKey({ createdAt: Date.parse(sample().createdAt) }), newer);
  let lower = newer;
  for (let index = 0; index < 100; index++) {
    const key = orderKeyBetween(lower, older);
    assert.ok(validOrderKey(key) && lower < key && key < older);
    lower = key;
  }
});

test("native moves rekey ties and keyless neighbors, reserve hidden rows and respect shelf rules", () => {
  const keys = new Map([["first", "b"], ["second", "b"], ["moved", "n"], ["hidden", "q"]]);
  const updates = planMove(["first", "second", "moved"], "moved", -1, keys);
  for (const change of updates) keys.set(change.id, change.orderKey);
  assert.ok(keys.get("first") < keys.get("moved") && keys.get("moved") < keys.get("second"));
  assert.ok(updates.every(item => validOrderKey(item.orderKey) && item.id !== "hidden" && item.orderKey !== "q"));
  assert.deepEqual(planMove(["first", "second"], "first", -1, keys), []);
  assert.deepEqual(planMove(["first", "keyless", "second"], "first", 1, keys).map(item => item.id), ["keyless"]);
  assert.equal(manualSection({}, {}), "active");
  for (const layout of [{ working: true }, { boring: true }, { shelf: "working" }, { shelf: "snoozed" }]) assert.equal(manualSection({}, layout), null);
  assert.equal(manualSection({ pinnedAt: 1 }, { working: true, boring: true }), "pinned");
});

test("arbitrary reorder keeps valid neighboring keys and only rewrites a minimal set", () => {
  const keys = new Map([["a", "b"], ["b", "d"], ["c", "f"], ["d", "h"], ["unseen", "g"]]);
  assert.deepEqual(planReorder(["a", "b", "c", "d"], 0, 3, keys), [{ id: "a", orderKey: "r" }]);
  const backwards = planReorder(["a", "b", "c", "d"], 3, 2, keys);
  assert.equal(backwards.length, 1);
  assert.equal(backwards[0].id, "d");
  assert.ok(backwards[0].orderKey > "d" && backwards[0].orderKey < "f");
  assert.deepEqual(planReorder(["a", "b"], 0, 2, keys), []);
});

test("folder ordering keeps filtered threads and puts new arrivals before known items", () => {
  const saved = ["a:one", "a:hidden", "a:two"];
  assert.deepEqual(folderVisualOrder(["a:two", "a:one", "a:new"], saved), ["a:new", "a:one", "a:two"]);
  const next = saveFolderOrder(["a:new", "a:one", "a:two"], saved, ["a:two", "a:one", "a:new"]);
  assert.deepEqual(next, ["a:two", "a:one", "a:hidden", "a:new"]);
  assert.deepEqual(folderVisualOrder(["a:one", "a:new", "a:hidden", "a:two"], next), next);
});

test("managed quota status wins over cached proxy metadata and terminal accounts expose no windows", () => {
  const config = { providers: [{ instanceId: "sample-proxy", proxy: true }] };
  const selection = { instanceId: "sample-proxy" };
  const pools = { default: { windows: [{ kind: "weekly", usedPercent: 84 }] } };
  const managed = status => subscriptionView({ config, quotas: { "sample-proxy": { status, pools } } }, selection, true);
  assert.equal(managed("ready").week.remainingPercent, 16);
  for (const status of ["unauthenticated", "proxy", "interactionRequired", "unverified", "externalUsage"]) {
    assert.deepEqual(managed(status).windows, []);
    assert.equal(managed(status).status, status);
  }
  assert.equal(subscriptionView({ config }, selection).status, "proxy");
});

test("native forks inherit only a matching run transfer until the new provider reports usage", () => {
  const { projection } = bounded();
  const thread = projection.thread, sourceTokenUsage = { usedTokens: 42, maxTokens: 100 };
  thread.forkedFrom = { type: "run", threadId: "source", runId: "run" };
  const transfer = { type: "fork", targetThreadId: thread.id, sourceThreadId: "source", sourcePoint: { runId: "run" },
    sourceProviderInstanceId: "demo-primary", status: "pending", sourceTokenUsage };
  projection.contextTransfers = [
    { ...transfer, targetThreadId: "other" }, { ...transfer, sourceThreadId: "other" },
    { ...transfer, sourcePoint: { runId: "wrong" } }, { ...transfer, sourceProviderInstanceId: "other" },
    { ...transfer, status: "resolved", resolution: { strategy: "fresh" } }, transfer
  ];
  for (const invalid of projection.contextTransfers.slice(0, -1)) {
    assert.equal(projectionMetrics({ ...projection, contextTransfers: [invalid] }).context, null);
  }
  assert.equal(projectionMetrics(projection).context.usedPercent, 42);
  Object.assign(transfer, { status: "resolved", resolution: { strategy: "native_fork" } });
  assert.equal(projectionMetrics(projection).context.usedPercent, 42);
  projection.providerThreads = [{ id: thread.activeProviderThreadId, contextUsage: { usedTokens: 9, maxTokens: 100 } }];
  assert.equal(projectionMetrics(projection).context.usedPercent, 9);
});

test("TPS history uses the latest twelve valid completed main-agent turns and text estimates decay", () => {
  const { projection } = bounded();
  const turn = ordinal => ({ ordinal, startedAt: ordinal * 2000, completedAt: ordinal * 2000 + 1000,
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens: ordinal * 10 } });
  projection.providerTurns = [...Array.from({ length: 15 }, (_, i) => turn(15 - i)), { ...turn(16), completedAt: 0 },
    { ...turn(17), turnTokenUsage: { usageScope: "subagent", usageStatus: "complete", outputTokens: 1000 } }];
  const { tpsHistory, peakTps, avgTps } = projectionMetrics(projection);
  assert.deepEqual(tpsHistory.map(point => point.ordinal), Array.from({ length: 12 }, (_, i) => i + 4));
  assert.deepEqual(tpsHistory.at(-1), { ordinal: 15, outputTokens: 150, value: 150, completedAt: 31000 });
  assert.equal(peakTps, 150); assert.equal(avgTps, 95);
  assert.ok(Math.abs(textTokenEstimate("中 あ 한 ABC ") - 2.58) < 1e-12);
  const meter = createTextTpsMeter();
  assert.equal(meter.sample(5, 1000), null);
  assert.deepEqual(meter.sample(10, 1500), { value: 10, estimated: true });
  assert.deepEqual(meter.sample(10, 2000), { value: 5, estimated: true });
  assert.equal(meter.sample(10, 3500), null);
  assert.deepEqual(meter.sample(15, 4000), { value: 10, estimated: true });
  assert.equal(meter.sample(8, 4500), null);
  assert.equal(meter.sample(20, 5000, true), null);
  assert.deepEqual(meter.sample(25, 5500), { value: 10, estimated: true });
});

test("a known gateway remains a proxy while managed quota is offline or failing", () => {
  for (const provider of [{ driver: "magpie" }, { proxy: true }]) {
    const config = { providers: [{ instanceId: "gateway", ...provider }] };
    assert.equal(subscriptionView({ config, quotaState: "failed" }, { instanceId: "gateway" }, true).status, "proxy");
  }
});
