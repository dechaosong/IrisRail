import test from "node:test";
import assert from "node:assert/strict";
import { aggregateUsage, publicModel } from "../src/desktop/widget-usage.mjs";

const day = "2026-12-22", timeZone = "Asia/Shanghai";
const options = { day, timeZone, providers: ["codex"] };
const readAt = "2026-12-22T06:32:12.345Z";
const privateValue = "synthetic@example.invalid";
test("observed model and auto-review labels remain distinct without passing through private namespaces", () => {
  for (const name of ["deepseek-flash","deepseek-v4.1-flash-1214","codex-auto-review"]) {
    assert.equal(publicModel("codex", name), name);
    assert.equal(publicModel("codex","private/"+name), "其他");
  }
  assert.equal(publicModel("antigravity","gemini-4-helium"), "gemini-4-helium");
  assert.equal(publicModel("antigravity","gemini-4-helium-custom"), "其他");
});

const path = `/fixture/${privateValue}/sessions`;
const request = { instanceId: privateValue, driver: "codex", provider: "codex", paths: [path] };

function source(resolvedHomePath = path, fingerprint = {}) {
  return {
    fingerprint: { provider: "codex", hostId: privateValue, resolvedHomePath, volumeId: "", ...fingerprint },
    status: "ok", scannedFiles: 1, skippedFiles: 0, malformedRecords: 0, distinctSessions: 1, message: null
  };
}

function totals(uncachedInputTokens = 100, cachedInputTokens = 800, cacheCreationTokens = 100, outputTokens = 200, reasoningTokens = 50) {
  return { uncachedInputTokens, cachedInputTokens, cacheCreationTokens, outputTokens, reasoningTokens };
}

function bucket(values = {}) {
  return { day, provider: "codex", sourcePath: path, model: "gpt-5.4", totals: totals(), costUsd: 0.25,
    cacheSavingsUsd: 0.05, costSource: "modelPriced", records: 2, unpricedRecords: 0, sessions: 1, ...values };
}

function summary(values = {}) {
  return { contractVersion: 6, readAt, timeZone, sinceDay: day, untilDay: day, scanDurationMs: 18,
    buckets: [bucket()], sources: [source()], accessRequests: [], revision: privateValue,
    pricing: { status: "fresh", source: privateValue, fetchedAt: readAt, knownModels: 45 }, ...values };
}

test("v6 day serializes only public fields with UNIX seconds and inclusive input and output", () => {
  const result = aggregateUsage(summary(), options);
  assert.deepEqual(result, { day, timeZone, readAt: Date.parse(readAt) / 1000, partial: false, excluded: [],
    rows: [{ provider: "codex", model: "gpt-5.4", input: 1000, cached: 800, created: 100,
      output: 200, costUSD: 0.25, records: 2, unpriced: 0 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test("independent directories add 700 + 500, while physical aliases and repeated buckets count once", () => {
  const first = bucket({ totals: totals(100, 400, 100, 100), unpricedRecords: 1 });
  const second = bucket({ sourcePath: "/second", totals: totals(100, 200, 100, 100), costUsd: 0.5, costSource: "providerReported" });
  for (const identity of [{ physicalSourceId: "same" }, { volumeId: "23:456" }]) {
    const result = aggregateUsage(summary({
      sources: [source(path, identity), source("/alias", identity), source("/second", { volumeId: "23:457" })],
      buckets: [first, { ...first, sourcePath: "/alias" }, second, second]
    }), options);
    assert.deepEqual(result.rows, [{ provider: "codex", model: "gpt-5.4", input: 1000, cached: 600, created: 200,
      output: 200, costUSD: 0.75, records: 4, unpriced: 1 }]);
  }
});

test("hourly buckets add across hours, never across providers or models", () => {
  const first = bucket({ hourStart: "2026-12-21T16:00:00Z" });
  const second = bucket({ hourStart: "2026-12-21T17:00:00Z" });
  const result = aggregateUsage(summary({
    sources: [source(), source(path, { provider: "antigravity" })],
    buckets: [first, first, second, { ...first, provider: "antigravity" },
      { ...first, provider: "antigravity", model: "gemini-3.1-pro" }]
  }), { ...options, providers: ["codex", "antigravity"] });
  assert.deepEqual(result.rows.map(row => [row.provider, row.model, row.input + row.output]),
    [["codex", "gpt-5.4", 2400], ["antigravity", "gpt-5.4", 1200], ["antigravity", "gemini-3.1-pro", 1200]]);
});

test("optional paths use a unique source, ambiguous coverage is marked and conflicting totals fail", () => {
  const pathless = bucket({ sourcePath: undefined });
  assert.deepEqual(aggregateUsage(summary({ buckets: [pathless, bucket()] }), options), aggregateUsage(summary(), options));
  const sources = [source(), source("/second")];
  assert.equal(aggregateUsage(summary({ sources, buckets: [pathless] }), options).partial, true);
  for (const other of [pathless, bucket({ costUsd: 1 }), bucket({ hourStart: readAt })]) {
    assert.throws(() => aggregateUsage(summary({ sources, buckets: [bucket(), other] }), options), /Invalid T3 usage/);
  }
});

test("unpriced records keep their tokens, omit unknown costs and preserve genuine zero prices", () => {
  const unknown = bucket({ costSource: "unpriced", unpricedRecords: 2, costUsd: 0 });
  const free = bucket({ sourcePath: "/free", costUsd: 0 });
  const sources = [source(), source("/free")];
  const { rows: [row], partial } = aggregateUsage(summary({ buckets: [unknown], pricing: { ...summary().pricing, status: "unavailable" } }), options);
  assert.equal(partial, true);
  assert.equal("costUSD" in row, false);
  assert.equal(row.unpriced, 2);
  assert.equal(row.input + row.output, 1200);
  for (const buckets of [[free, unknown], [unknown, free]]) {
    const { rows: [mixed] } = aggregateUsage(summary({ buckets, sources }), options);
    assert.equal(mixed.costUSD, 0);
    assert.equal(mixed.unpriced, 2);
    assert.equal(mixed.records, 4);
  }
});

test("selection applies to buckets, scan coverage and requests, and explicit exclusions take precedence", () => {
  const response = summary({
    sources: [source(), { ...source(path, { provider: "antigravity" }), status: "failed" }],
    buckets: [bucket(), bucket({ provider: "antigravity" }), bucket({ provider: "claude" })],
    accessRequests: [{ ...request, provider: "antigravity" }]
  });
  assert.deepEqual(aggregateUsage(response, options), aggregateUsage(summary(), options));
  const result = aggregateUsage(response, { ...options, providers: ["codex", "antigravity"], excluded: ["antigravity"] });
  assert.equal(result.partial, true);
  assert.deepEqual(result.excluded, ["antigravity"]);
  assert.deepEqual(result.rows, aggregateUsage(summary(), options).rows);
  assert.throws(() => aggregateUsage(response, { ...options, excluded: [privateValue] }), /Invalid T3 usage/);
});

test("T3 provider-qualified public models group with bare names without inventing a price", () => {
  const qualified = bucket({ model: "codex/gpt-6.3-astra", costSource: "unpriced", unpricedRecords: 2, costUsd: 0 });
  const result = aggregateUsage(summary({ buckets: [qualified, qualified] }), options);
  assert.equal(result.rows[0].model, "gpt-6.3-astra");
  assert.equal(result.rows[0].unpriced, 2);
  assert.equal(result.rows[0].costUSD, undefined);
  const mixed = aggregateUsage(summary({ buckets: [qualified, bucket({ model: "gpt-6.3-astra" })] }), options);
  assert.equal(mixed.rows.length, 1);
  assert.equal(mixed.rows[0].records, 4);
  assert.equal(mixed.rows[0].costUSD, 0.25);
  assert.equal(mixed.rows[0].unpriced, 2);
  for (const model of ["private/gpt-5.4", "antigravity/gpt-5.4", "codex/private/gpt-5.4", "codex/" + privateValue]) {
    assert.equal(aggregateUsage(summary({ buckets: [bucket({ model })] }), options).rows[0].model, "其他");
  }
});

test("custom names merge only after counting each bucket and no local details survive encoding", () => {
  const response = summary({
    sources: [{ ...source(), status: "partial", message: privateValue }],
    accessRequests: [request],
    buckets: [privateValue, "private-model", "gpt-5.4-secret", "gemini-3.1-pro/project"].map(model => bucket({ model }))
  });
  const result = aggregateUsage(response, options);
  assert.deepEqual(result.issues, ["access", "partial"]);
  assert.deepEqual(result.rows, [{ provider: "codex", model: "其他", input: 4000, cached: 3200, created: 400,
    output: 800, costUSD: 1, unpriced: 0, records: 8 }]);
  assert.doesNotMatch(JSON.stringify(result), /synthetic|fixture|private|secret|project/);
});

test("incomplete scans signal gaps and cannot replace a prior reading with zero", () => {
  for (const issue of [{ status: "failed" }, { status: "missing" }, { status: "partial" }, { refreshing: true },
    { skippedFiles: 1 }, { malformedRecords: 1 }]) {
    const sources = [{ ...source(), ...issue }];
    assert.equal(aggregateUsage(summary({ sources }), options).partial, true);
    assert.throws(() => aggregateUsage(summary({ sources, buckets: [] }), options), /Incomplete/);
  }
  assert.equal(aggregateUsage(summary({ accessRequests: [request] }), options).partial, true);
  assert.equal(aggregateUsage(summary(), { ...options, providers: ["codex", "antigravity"] }).partial, true);
  assert.throws(() => aggregateUsage(summary({ sources: [], buckets: [] }), options), /Incomplete/);
  assert.throws(() => aggregateUsage(summary(), { ...options, providers: [] }), /Incomplete/);
  const empty = aggregateUsage(summary({ buckets: [], sources: [{ ...source(), scannedFiles: 0, distinctSessions: 0 }] }), options);
  assert.equal(empty.partial, false);
  assert.deepEqual(empty.rows, []);
});

test("wrong window, conditional responses, malformed and overflowing values fail before JSON encoding", () => {
  for (const invalid of [{ contractVersion: 7 }, { notModified: true, buckets: [] }, { buckets: null }, { sources: null },
    { sinceDay: "2026-12-21" }, { untilDay: "2026-12-23" }, { timeZone: "UTC" }, { readAt: privateValue },
    { modelFilter: {} }, { pricing: null }, { accessRequests: [null] }, { sources: [{}] }]) {
    assert.throws(() => aggregateUsage(summary(invalid), options), /^Error: Invalid T3 usage summary$/);
  }
  for (const invalid of [{ totals: {} }, { day: "2026-12-21" }, { records: -1 }, { unpricedRecords: 3 },
    { totals: totals(1.2) }, { totals: totals(Number.MAX_SAFE_INTEGER) }, { costUsd: NaN }, { costUsd: Infinity },
    { model: privateValue, totals: totals(privateValue) }]) {
    assert.throws(() => aggregateUsage(summary({ buckets: [bucket(invalid)] }), options), /^Error: Invalid T3 usage summary$/);
  }
});
