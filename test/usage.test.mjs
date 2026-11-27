import test from "node:test";
import assert from "node:assert/strict";
import { rollingQueries, summarizeUsage, tokenBreakdown, missingWindows, displayWindow, createUsageReader } from "../src/adapters/usage.mjs";
import { quotaWindows } from "../src/adapters/metrics.mjs";
import { applyConfig } from "../src/adapters/rpc.mjs";
import { next } from "./fixtures.mjs";

const hour = 3600000, day = 24 * hour;
const totals = { uncachedInputTokens: 56, cachedInputTokens: 844, cacheCreationTokens: 100, outputTokens: 400, reasoningTokens: 150 };
const source = (provider, status = "ok", refreshing = false) => ({ fingerprint: { provider, resolvedHomePath: "/synthetic/private" }, status, refreshing });
const reply = (buckets, sources = [source("codex")]) => ({ buckets, sources, readAt: "2026-11-27T04:30:00Z" });
const bounds = query => query.resolution === "day" ? [Date.parse(query.sinceDay), Date.parse(query.untilDay) + day] :
  [Date.parse(query.sinceTime), Date.parse(query.untilTime)];

test("5h and rolling 168h cover every millisecond once, across midnight, month, year and DST", () => {
  for (const end of ["2026-11-27T04:30:00.123Z", "2026-11-27T00:00:00.000Z", "2027-01-01T00:00:00.001Z",
    "2026-03-08T10:30:00Z", "2026-11-01T09:05:00Z", "2028-03-01T00:00:00Z"].map(Date.parse)) {
    for (const hours of [5, 168]) {
      const requests = rollingQueries(hours, end), ranges = requests.map(bounds);
      assert.ok(requests.length <= (hours === 5 ? 1 : 3));
      assert.equal(ranges[0][0], end - hours * hour);
      assert.equal(ranges.at(-1)[1], end);
      ranges.forEach(([start, stop], index) => {
        if (index) assert.equal(start, ranges[index - 1][1]);
        assert.ok(start < stop);
        const request = requests[index];
        assert.equal(request.timeZone, "UTC");
        if (request.resolution === "hour") assert.ok(stop - start <= day);
        assert.equal(request.sinceDay, new Date(start).toISOString().slice(0, 10));
        assert.equal(request.untilDay, new Date(stop - 1).toISOString().slice(0, 10));
      });
    }
    if (end % day === 0) assert.equal(rollingQueries(168, end).length, 1);
  }
});

test("cache ratios use summed input and budget totals count output once", () => {
  assert.equal(tokenBreakdown([totals]).cacheRate, 84.4);
  assert.equal(tokenBreakdown([totals]).total, 1400);
  const full = tokenBreakdown([{ cachedInputTokens: 90, inputTokens: 100, outputTokens: 20 },
    { cachedInputTokens: 10, inputTokens: 900, outputTokens: 50 }]);
  assert.equal(full.cacheRate, 10);
  assert.equal(full.total, 1070);
  assert.equal(full.written, null);
  assert.equal(tokenBreakdown([{ cachedInputTokens: 5 }]), null);
  assert.equal(tokenBreakdown([{ cachedInputTokens: 0, inputTokens: 0 }]).cacheRate, null);
});

test("true zero, provisional, partial and failed sources remain distinguishable by driver", () => {
  const bucket = { provider: "codex", totals };
  const ok = summarizeUsage([reply([bucket, { provider: "other", totals }]), reply([bucket])], "codex");
  assert.equal(ok.state, "ok"); assert.equal(ok.totals.total, 2800);
  assert.equal(summarizeUsage([reply([])], "codex").totals.total, 0);
  assert.equal(summarizeUsage([reply([bucket], [source("codex", "ok", true)])], "codex").state, "cached");
  assert.equal(summarizeUsage([reply([]), reply([], [])], "codex").state, "partial");
  for (const status of ["missing", "partial", "failed"]) {
    const local = summarizeUsage([reply([], [source("codex", status)])], "codex");
    assert.equal(local.state, status);
    assert.equal(displayWindow("week", [], { week: local }, {}), null);
  }
  assert.equal(summarizeUsage([reply([bucket])], "antigravity").state, "missing");
  assert.doesNotMatch(JSON.stringify(ok), /private|resolvedHomePath/);
});

test("unsupported accounts select each window independently and external removal restores driver usage", () => {
  const provider = { instanceId: "sample-proxy", driver: "codex", usageLimits: { unavailable: { reason: "unsupported" }, windows: [] } };
  const other = { ...provider, instanceId: "other-codex" };
  const official = { id: "week", label: "Week", kind: "weekly", usedPercent: 41 };
  let config = applyConfig(null, { type: "snapshot", config: { providers: [provider, other], keybindings: [] } });
  const windows = custom => quotaWindows(config, provider.instanceId, "m1", custom);
  assert.deepEqual(missingWindows(provider, windows()), ["five", "week"]);
  const sample = { state: "ok", driver: "codex", totals: { total: 2400000 } };
  assert.equal(displayWindow("week", [], { week: sample }, {}).tokens, 2400000);
  assert.equal(displayWindow("week", [], { week: sample }, { weekBudget: 20000000 }).percent, 88);
  assert.equal(displayWindow("week", [], { week: sample }, { weekBudget: 1000000, quotaMode: "used" }).percent, 240);
  const account = { id: "self", label: "Account", providerInstanceId: provider.instanceId, windows: [official, official] };
  const external = { id: "ext", label: "Hub", quotaAccounts: [account, { ...account, providerInstanceId: other.instanceId, label: "Other" }] };
  config = applyConfig(config, { type: "usageLimitSourcesUpdated", payload: { sources: [external, external] } });
  assert.equal(windows().length, 1);
  assert.equal(displayWindow("week", windows(), { week: sample }, {}).percent, 59);
  assert.deepEqual(missingWindows(provider, windows()), ["five"]);
  config = applyConfig(config, { type: "providerStatuses", payload: { providers: [{ ...provider, usageLimits: { ...provider.usageLimits, windows: [{ ...official, usedPercent: 60 }] } }] } });
  assert.equal(displayWindow("week", windows([external]), {}, {}).percent, 40);
  config = applyConfig(config, { type: "snapshot", config: { providers: [provider] } });
  assert.equal(windows().length, 1);
  config = applyConfig(config, { type: "usageLimitSourcesUpdated", payload: { sources: [] } });
  assert.equal(windows().length, 0);
  assert.equal(windows([external])[0].source, "Hub");
});

test("two windows share queries and a provisional window requests one complete rescan", async () => {
  const calls = [], end = Date.parse("2026-11-27T04:30:00Z");
  let updates = 0;
  const read = createUsageReader(async query => {
    calls.push(query);
    return reply([{ provider: "antigravity", totals }], [source("antigravity", "ok", !query.awaitRefresh)]);
  }, () => updates++, () => end);
  const [first, second] = await Promise.all([read("antigravity", ["week"]), read("antigravity", ["week"])]);
  assert.equal(first.week.state, "cached"); assert.deepEqual(second, first);
  await next();
  assert.equal((await read("antigravity", ["week"])).week.state, "ok");
  assert.equal(calls.filter(item => item.provisional).length, 3);
  assert.equal(calls.filter(item => item.awaitRefresh).length, 3);
  assert.equal(updates, 1);
});
