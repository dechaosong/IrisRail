import test from "node:test";
import assert from "node:assert/strict";
import { accountOverview, projectionMetrics, sessionOutput, quotaWindows, subscriptionView } from "../src/adapters/metrics.mjs";
import { createTpsMeter, formatTps, textTokenEstimate } from "../src/adapters/throughput.mjs";
import { orderKeyBetween, activeOrderKey, planMove, planPin, planReorder, folderVisualOrder, saveFolderOrder, validOrderKey, manualSection } from "../src/adapters/order.mjs";
import { sample, bounded } from "./fixtures.mjs";

test("session throughput weights fully measured runs and reports their share of finished runs", () => {
  const thread = { id: "session", activeProviderThreadId: "new" };
  const run = (id, providerThreadId, startedAt, completedAt) => ({
    id, threadId: thread.id, providerThreadId, startedAt, completedAt, status: completedAt ? "completed" : "running"
  });
  const runs = [run("first", "old", 0, 8000), run("second", "new", 300000, 302000), run("still-live", "new", 310000, null)];
  const turn = (id, runId, providerThreadId, outputTokens) => ({ id, runId, providerThreadId, status: "completed",
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens } });
  const providerTurns = [turn("one", undefined, "old", 160), turn("two", "second", "new", 20), turn("three", "second", "new", 50),
    turn("nested", "second", "child", 1000), turn("unfinished", "still-live", "new", 5000)];
  providerTurns[0].runAttemptId = "first-attempt";
  const attempts = [{ id: "first-attempt", runId: "first", providerTurnId: "one", providerThreadId: "old" }];
  const projection = { thread, runs, attempts, providerTurns };
  assert.deepEqual(sessionOutput(projection), { tokens: 230, turns: 2, totalTurns: 2, durationMs: 10000, value: 23 });
  const secondOnly = { tokens: 70, turns: 1, totalTurns: 2, durationMs: 2000, value: 35 };
  for (const change of [{ usageStatus: "partial" }, { outputTokens: null }]) {
    assert.deepEqual(sessionOutput({ ...projection, providerTurns: providerTurns.map((item, index) => index ? item :
      { ...item, turnTokenUsage: { ...item.turnTokenUsage, ...change } }) }), secondOnly);
  }
  assert.deepEqual(sessionOutput({ ...projection, providerTurns: providerTurns.slice(1) }), secondOnly);
  assert.deepEqual(sessionOutput({ ...projection, providerTurns: providerTurns.map(item => item.id === "three" ?
    { ...item, turnTokenUsage: null } : item) }), { tokens: 160, turns: 1, totalTurns: 2, durationMs: 8000, value: 20 });
  assert.deepEqual(sessionOutput({ ...projection, runs: [...runs,
    { ...runs[1], id: "interrupted", status: "failed" }, { ...runs[1], id: "queued", status: "cancelled", startedAt: null }] }),
    { tokens: 230, turns: 2, totalTurns: 3, durationMs: 10000, value: 23 });
  assert.equal(sessionOutput({ ...projection, providerTurns: [] }), null);
  assert.equal(sessionOutput({ ...projection, runs: runs.map(item => ({ ...item, status: "running" })) }), null);
  assert.equal(sessionOutput({ ...projection, providerTurns: providerTurns.map(item => ({ ...item,
    turnTokenUsage: { ...item.turnTokenUsage, outputTokens: 0 } })) }).value, 0);
});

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

test("Codex reports individual responses and repeated reads do not double-count them", () => {
  const meter = createTpsMeter();
  for (const [at, tokens, speed] of [[10000, 100, 10], [20000, 140, 14], [30000, 60, 6]]) {
    meter.response("turn", 0, at, tokens);
    meter.response("turn", 0, at, tokens);
    assert.deepEqual(meter.rate(at), { value: speed, estimated: true });
  }
  meter.response("turn", 0, 10000, 100);
  meter.complete("turn", 0, 30000, 300);
  meter.complete("turn", 0, 30000, 300);
  assert.equal(meter.chart(30000).average.value, 300 / 180);
  assert.deepEqual(meter.rate(35000), { value: 0, estimated: false });
  assert.equal(formatTps(meter.rate(35000)), "0 tok/s");
  assert.equal(formatTps({ value: 8.51, estimated: false }), "8.5 tok/s");
  assert.equal(formatTps({ value: 57.6, estimated: true }), "58 tok/s");
});

test("a final receipt calibrates missed responses and replaces text estimates without replaying them", () => {
  const meter = createTpsMeter();
  meter.response("partial", 0, 10000, 100);
  meter.response("partial", 0, 30000, 60);
  meter.complete("partial", 0, 30000, 300);
  const sum = () => meter.chart(35000).points.reduce((total, point) => total + point.value * 5, 0);
  assert.ok(Math.abs(sum() - 300) < 1e-9);
  meter.complete("partial", 0, 30000, 310);
  assert.ok(Math.abs(sum() - 310) < 1e-9);
  assert.deepEqual(meter.rate(35000), { value: 0, estimated: false });
  const separate = createTpsMeter();
  separate.addText("run:one", 1000, 30, 4000);
  assert.deepEqual(separate.rate(4000), { value: 6, estimated: true });
  separate.identify("run:one", "provider-turn");
  separate.complete("provider-turn", 1000, 5000, 50);
  assert.equal(separate.rate(5000).value, 10);
  assert.equal(separate.chart(5000).points.length, 36);
  assert.equal(separate.chart(185000).average.value, 0);
  assert.equal(meter.rate(35000).value, 0);
  assert.ok(Math.abs(textTokenEstimate("中 あ 한 ABC ") - 2.58) < 1e-12);
});

test("calibration preserves estimated timing and a late final total cannot create a spike at completion", () => {
  const meter = createTpsMeter();
  meter.addText("turn", 0, 10, 1000);
  meter.addText("turn", 0, 30, 7000);
  meter.response("turn", 0, 8000, 200);
  assert.deepEqual(meter.rate(8000), { value: 30, estimated: true });
  meter.complete("turn", 0, 30000, 320);
  assert.deepEqual(meter.rate(30000), { value: 4, estimated: true });
  assert.deepEqual(meter.rate(35000), { value: 0, estimated: false });
  assert.equal(meter.chart(30000).average.value, 320 / 180);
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

test("pinning into an empty or occupied slot preserves distinct keys and reserves hidden pins", () => {
  assert.deepEqual(planPin([], "new", 0, new Map()), [{ id: "new", orderKey: "n" }]);
  for (const existing of [["b", "n"], ["d", "d"], [null, null]]) {
    for (const to of [0, 1, 2]) {
      const ids = ["first", "last"], keys = new Map([["first", existing[0]], ["last", existing[1]], ["hidden", "h"]]);
      const changes = planPin(ids, "new", to, keys);
      assert.ok(changes.every(({ id, orderKey }) => id !== "hidden" && orderKey !== "h" && validOrderKey(orderKey)));
      if (existing[0] === "b") assert.deepEqual(changes.map(change => change.id), ["new"]);
      for (const { id, orderKey } of changes) keys.set(id, orderKey);
      const ordered = ids.toSpliced(to, 0, "new").map(id => keys.get(id));
      assert.ok(ordered[0] < ordered[1] && ordered[1] < ordered[2]);
    }
  }
  assert.deepEqual(planPin(["a"], "a", 1, new Map()), []);
  assert.deepEqual(planPin(["a"], "b", -1, new Map()), []);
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

test("projection emits only recent complete main-agent output and identifies Codex response receipts", () => {
  const { projection } = bounded(), now = 500000;
  projection.providerThreads = [{ id: "provider-thread", driver: "codex" }];
  const turn = (id, startedAt, completedAt, ordinal) => ({ id, startedAt, completedAt, ordinal, providerThreadId: "provider-thread",
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", outputTokens: 60 } });
  projection.providerTurns = [turn("old", 1, 1001, 1), turn("visible", 480000, 490000, 2),
    { ...turn("partial", 481000, 482000, 3), turnTokenUsage: { usageScope: "main_agent", usageStatus: "partial", outputTokens: 999 } },
    { ...turn("child", 491000, 492000, 4), turnTokenUsage: { usageScope: "subagent", usageStatus: "complete", outputTokens: 999 } },
    { ...turn("dropped", 492000, 493000, 5), promptDropped: true },
    { ...turn("other-provider", 493000, 494000, 6), providerThreadId: "elsewhere" },
    { id: "live", ordinal: 7, providerThreadId: "provider-thread", status: "running", startedAt: 495000,
      tokenUsage: { outputTokens: 140, updatedAt: 500000 } }];
  const metrics = projectionMetrics(projection, now);
  assert.deepEqual(metrics.recentOutput, [{ id: "visible", start: 480000, end: 490000, tokens: 60 }]);
  assert.equal(metrics.turn.responseTokens, 140);
  assert.equal(metrics.turn.responseAt, now);
  projection.providerThreads[0].driver = "antigravity";
  assert.equal(projectionMetrics(projection, now).turn.responseTokens, undefined);
});

test("a known gateway remains a proxy while managed quota is offline or failing", () => {
  for (const provider of [{ driver: "magpie" }, { proxy: true }]) {
    const config = { providers: [{ instanceId: "gateway", ...provider }] };
    assert.equal(subscriptionView({ config, quotaState: "failed" }, { instanceId: "gateway" }, true).status, "proxy");
  }
});


test("site Codex totals and earliest expiry are visible without a paired Mac, scoped to the selected account", async () => {
  const { configData } = await import("../src/adapters/snapshots.mjs");
  const next = "2031-01-02T00:00:00.000Z";
  const config = configData({ providers: [{ instanceId: "a", driver: "codex", usageLimits: {
    resetCredits: { availableCount: 2, nextExpiresAt: next, nextCreditId: "fixture-private-id" } } },
    { instanceId: "b", driver: "codex", usageLimits: { resetCredits: { availableCount: 0 } } }] });
  assert.ok(!JSON.stringify(config).includes("fixture-private-id"));
  const [a, b] = accountOverview({ config }, false); assert.equal(a.resetCredits, 2); assert.deepEqual(a.resetCreditExpiries, [next]);
  assert.equal(b.resetCredits, 0); assert.deepEqual(b.resetCreditExpiries, []);
  assert.equal(subscriptionView({ config }, { instanceId: "a" }).account.resetCredits, 2);
  assert.equal(subscriptionView({ config }, { instanceId: "b" }).account.resetCredits, 0);
});

test("the site shows T3's usage access hint only for an instance with no usable reading", async () => {
  const { configData } = await import("../src/adapters/snapshots.mjs");
  const provider = { instanceId: "sample", driver: "codex", usageLimits: { needsUsageAccess: true, windows: [] } };
  const frame = { config: configData({ providers: [provider] }) }, selection = { instanceId: "sample" };
  assert.equal(subscriptionView(frame, selection).status, "needsUsageAccess");
  assert.equal(accountOverview(frame, false)[0].status, "needsUsageAccess");
  provider.usageLimits.resetCredits = { availableCount: 0 };
  frame.config = configData({ providers: [provider] });
  assert.equal(subscriptionView(frame, selection).account.resetCredits, 0);
  assert.notEqual(subscriptionView(frame, selection).status, "needsUsageAccess");
  assert.equal(accountOverview(frame, false)[0].status, "ready");
});
