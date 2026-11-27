import test from "node:test";
import assert from "node:assert/strict";
import { projectionMetrics, createTpsMeter, formatTps, quotaWindows } from "../src/adapters/metrics.mjs";
import { orderKeyBetween, activeOrderKey, planMove, validOrderKey, manualSection } from "../src/adapters/order.mjs";
import { sample, bounded } from "./fixtures.mjs";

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
  assert.deepEqual(projectionMetrics(projection).context, { usedTokens: 95, maxTokens: 100, cachedInputTokens: 20, usedPercent: 95, compacted: false });
  item.completedAt = after;
  assert.deepEqual(projectionMetrics(projection).context, { usedTokens: 12, maxTokens: 100, cachedInputTokens: null, usedPercent: 12, compacted: true });
  item.afterTokenCount = 0;
  assert.equal(projectionMetrics(projection).context.usedTokens, 0);
  delete item.afterTokenCount;
  assert.equal(projectionMetrics(projection).context, null);
  item.providerThreadId = "old";
  assert.equal(projectionMetrics(projection).context.usedTokens, 95);
  assert.equal(projectionMetrics(projection).turn.id, "current");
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
  assert.ok(planMove(["first", "keyless", "second"], "first", 1, keys).length > 1);
  assert.equal(manualSection({}, {}), "active");
  for (const layout of [{ working: true }, { boring: true }, { shelf: "working" }, { shelf: "snoozed" }]) assert.equal(manualSection({}, layout), null);
  assert.equal(manualSection({ pinnedAt: 1 }, { working: true, boring: true }), "pinned");
});
