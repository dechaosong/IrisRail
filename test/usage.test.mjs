import test from "node:test";
import assert from "node:assert/strict";
import { tokenBreakdown } from "../src/adapters/usage.mjs";
import { subscriptionView } from "../src/adapters/metrics.mjs";
import { composerRoute, composerSelection, composerState } from "../src/adapters/selection.mjs";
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
