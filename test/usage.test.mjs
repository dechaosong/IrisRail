import test from "node:test";
import assert from "node:assert/strict";
import { quotaPace, tokenBreakdown } from "../src/adapters/usage.mjs";
import { subscriptionView } from "../src/adapters/metrics.mjs";
import { composerRoute, composerSelection, composerState, modelDisplay, reasoningEffort } from "../src/adapters/selection.mjs";
import { nativeSettings } from "../src/adapters/selectors.js";
import { settingsStore } from "../src/runtime/settings.js";

test("cached, uncached, cache creation and output counts retain their original denominators", () => {
  const totals = { uncachedInputTokens: 56, cachedInputTokens: 844, cacheCreationTokens: 100, outputTokens: 400 };
  assert.deepEqual(tokenBreakdown([totals]), { input: 1000, cached: 844, written: 100, uncached: 56, output: 400, total: 1400, cacheRate: 84.4 });
  const full = tokenBreakdown([{ cachedInputTokens: 90, inputTokens: 100, outputTokens: 20 }, { cachedInputTokens: 10, inputTokens: 900, outputTokens: 50 }]);
  assert.equal(full.cacheRate, 10); assert.equal(full.total, 1070); assert.equal(full.written, null);
  assert.equal(tokenBreakdown([{ cachedInputTokens: 5 }]), null);
  assert.equal(tokenBreakdown([{ cachedInputTokens: 0, inputTokens: 0 }]).cacheRate, null);
});

test("draft, sticky and explicitly changed thread selections follow the routed environment", () => {
  const existing = composerRoute("https://fixture.example/a/thread%3A1"), fresh = composerRoute("t3code://app/#/draft/new");
  const detail = { providerInstanceId: "codex", model: "gpt" };
  const draft = { activeProvider: "agy", modelSelectionByProvider: { agy: { instanceId: "agy", model: "gemini" } } };
  const state = { draftsByThreadKey: { "a:thread:1": draft, new: draft }, draftThreadsByThreadKey: { new: { environmentId: "a", projectId: "p" } },
    stickyActiveProvider: "sticky", stickyModelSelectionByProvider: { sticky: { model: "claude" } } };
  assert.deepEqual(composerState({ getItem: () => JSON.stringify({ version: 9, state }) }), state);
  assert.equal(composerSelection(existing, state, detail).instanceId, "codex");
  draft.modelSelectionExplicit = true;
  assert.equal(composerSelection(existing, state, detail).instanceId, "agy");
  assert.equal(composerSelection({ ...existing, environmentId: "b" }, state, detail).instanceId, "codex");
  assert.deepEqual(composerSelection(fresh, state), { environmentId: "a", projectId: "p", instanceId: "agy", model: "gemini", isDraft: true });
  delete state.draftsByThreadKey.new;
  assert.equal(composerSelection(fresh, state).model, "claude");
});

test("managed selections reject unclassified, proxy and mismatched accounts even with matching cached or external windows", () => {
  const window = { id: "w", kind: "weekly", label: "week", usedPercent: 99 };
  const frame = { config: { providers: [{ instanceId: "p", usageLimits: { windows: [window] } }], usageLimitSources: [
    { label: "external", quotaAccounts: [{ providerInstanceId: "p", windows: [window] }] }] } };
  for (const status of [null, "proxy", "externalUsage", "unauthenticated"]) {
    frame.quotas = status ? { p: { status } } : {};
    assert.deepEqual(subscriptionView(frame, { instanceId: "p" }, true).windows, []);
  }
  frame.quotas = { p: { status: "unavailable" } };
  assert.equal(subscriptionView(frame, { instanceId: "p" }, true).week.source, "external");
});

test("legacy settings migrate by preset and preserve explicit TPS and native archive choices", () => {
  for (const [preset, expected] of [["完整增强", true], ["专注极简", false], ["静默省电", false]]) {
    let raw = JSON.stringify({ preset, fiveBudget: 20, weekBudget: 100, tpm: false, context: false });
    const storage = { getItem: () => raw, setItem: (key, value) => { raw = value; } };
    const store = settingsStore(storage);
    assert.equal(store.get().tps, expected); assert.equal(store.get().context, false);
    assert.equal(store.get().hideLocalMachine, preset !== "静默省电");
    assert.doesNotMatch(raw, /Budget|tpm/);
    store.set({ tps: !expected }); assert.equal(settingsStore(storage).get().tps, !expected);
  }
  assert.equal(nativeSettings({ getItem: () => null }).confirmArchive, false);
  assert.equal(nativeSettings({ getItem: () => "{" }).confirmArchive, false);
  assert.equal(nativeSettings({ getItem: () => '{"confirmThreadArchive":true}' }).confirmArchive, true);
  assert.equal(nativeSettings({ getItem: () => '{"confirmThreadArchive":true}' }, { confirmArchive: false }).confirmArchive, false);
});

test("model options expose only supported effort values and names resolve within the selected instance", () => {
  const detail = { providerInstanceId: "codex", model: "m1", effort: "xhigh" };
  const route = composerRoute("https://fixture.example/a/thread");
  const providers = [{ instanceId: "codex", models: [{ slug: "m1", name: "GPT-6.2 Sol" }] },
    { instanceId: "agy", models: [{ slug: "m1", name: "Gemini 4 Carbon" }] }];
  assert.equal(modelDisplay(composerSelection(route, null, detail), { providers }), "GPT-6.2 Sol (Extra High)");
  const draft = { modelSelectionExplicit: true, activeProvider: "agy", modelSelectionByProvider: {
    agy: { instanceId: "agy", model: "m1", options: [{ id: "thought_level", value: "high" }, { id: "token", value: "fixture-secret" }] }
  } };
  const selection = composerSelection(route, { draftsByThreadKey: { "a:thread": draft } }, detail);
  assert.equal(modelDisplay(selection, { providers }), "Gemini 4 Carbon (High)");
  assert.doesNotMatch(JSON.stringify(selection), /fixture-secret|options/);
  assert.equal(reasoningEffort({ reasoningEffort: "ultra", effort: "low" }), "ultra");
  assert.equal(reasoningEffort({ thought_level: "secret@fixture.invalid" }), undefined);
  const store = settingsStore({ getItem: () => null });
  assert.equal(store.get().quotaWindow, "primary");
  assert.equal(settingsStore({ getItem: () => '{"quotaWindow":"both"}' }).get().quotaWindow, "both");
});

test("quota pace predicts from unrounded use and aligns time with both fill directions", () => {
  const now = new Date(2026, 10, 29, 12).getTime();
  const hour = 3600000, reset = new Date(now + 3 * hour).toISOString();
  const window = { kind: "five", resetsAt: reset, usedPercent: 72 };
  const low = quotaPace(window, now, "used");
  assert.deepEqual(low, { text: "重置于 15:00 · 按此速度，预计 12:46 用完", tick: { position: 40, title: "本周期时间已过 40%" }, tone: "low" });
  const healthy = quotaPace({ ...window, usedPercent: 10 }, now);
  assert.deepEqual(healthy, { text: "重置于 15:00 · 按此速度，重置前预计余 75%", tick: { position: 60, title: "本周期时间剩余 60%" } });
  assert.match(quotaPace({ ...window, usedPercent: 0 }, now).text, /节奏充裕$/);
  assert.match(quotaPace({ ...window, usedPercent: 40 }, now).text, /预计余 0%$/);
  assert.equal(quotaPace({ ...window, usedPercent: 40.01 }, now).tone, "low");
  assert.equal(quotaPace({ ...window, usedPercent: 96 }, now).tone, "critical");
  assert.match(quotaPace({ ...window, kind: "unknown", windowDurationMins: 420 }, now).text, /预计/);
});

test("quota pace shows reset only for stale, unopened, expired and unknown windows, with early depletion as a fact", () => {
  const now = new Date(2026, 10, 29, 22, 3).getTime();
  const hour = 3600000, resetAt = now + 5 * hour - 5 * 60000;
  const window = { kind: "five", resetsAt: resetAt, usedPercent: 75 };
  const reset = "重置于 11月30日 02:58";
  assert.equal(quotaPace(window, now).text, reset);
  assert.equal(quotaPace(window, now - hour).text, reset);
  assert.equal(quotaPace(window, resetAt).text, "重置于 02:58");
  assert.equal(quotaPace(window, now + hour, "remaining", true).text, reset);
  assert.equal(quotaPace({ ...window, kind: "custom" }, now + hour).text, reset);
  assert.equal(quotaPace({ ...window, usedPercent: 100 }, now).text, reset + " · 本周期额度已用尽");
  assert.equal(quotaPace({ ...window, usedPercent: 100 }, now, "used", true).text, reset);
  assert.equal(quotaPace({ kind: "week", resetsAt: now + hour, usedPercent: 0 }, now).text, "重置于 11月29日 23:03 · 节奏充裕");
  assert.equal(quotaPace({ kind: "five", resetsAt: "invalid", usedPercent: 100 }, now).text, "");
});
