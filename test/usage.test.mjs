import test from "node:test";
import assert from "node:assert/strict";
import { compact, compactDuration, quotaPace, tokenBreakdown } from "../src/adapters/usage.mjs";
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
  state.draftThreadsByThreadKey.new.threadId = "reserved";
  assert.equal(composerSelection(fresh, state).draftThreadKey, "a:reserved");
  state.draftThreadsByThreadKey.new.promotedTo = { environmentId: "b", threadId: "assigned" };
  assert.equal(composerSelection(fresh, state).draftThreadKey, "b:assigned");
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

test("collaboration is opt-in for fresh installs, old preferences and all presets", () => {
  for (const initial of [null, '{"preset":"自定义","notify":true}', '{"preset":"完整增强"}']) {
    let raw = initial;
    const storage = { getItem: () => raw, setItem: (_, text) => { raw = text; } };
    const store = settingsStore(storage);
    assert.equal(store.get().collaboration, false);
    for (const preset of ["完整增强", "专注极简", "静默省电"]) {
      store.set({ collaboration: true });
      assert.equal(settingsStore(storage).get().collaboration, true);
      store.preset(preset);
      assert.equal(store.get().collaboration, false);
    }
  }
});

test("legacy settings migrate by preset and preserve explicit TPS and native archive choices", () => {
  for (const [preset, expected] of [["完整增强", true], ["专注极简", false], ["静默省电", false]]) {
    let raw = JSON.stringify({ preset, fiveBudget: 20, weekBudget: 100, tpm: false, context: false, hideLocalMachine: true });
    const storage = { getItem: () => raw, setItem: (key, value) => { raw = value; } };
    const store = settingsStore(storage);
    assert.equal(store.get().tps, expected); assert.equal(store.get().context, false);
    assert.equal(Object.hasOwn(store.get(), "hideLocalMachine"), false);
    assert.doesNotMatch(raw, /Budget|tpm|hideLocalMachine/);
    store.set({ tps: !expected }); assert.equal(settingsStore(storage).get().tps, !expected);
  }
  assert.equal(nativeSettings({ getItem: () => null }).confirmArchive, false);
  assert.equal(nativeSettings({ getItem: () => "{" }).confirmArchive, false);
  assert.equal(nativeSettings({ getItem: () => '{"confirmThreadArchive":true}' }).confirmArchive, true);
  assert.equal(nativeSettings({ getItem: () => '{"confirmThreadArchive":true}' }, { confirmArchive: false }).confirmArchive, false);
});

test("removing either value of hideLocalMachine preserves IrisRail preferences and the native T3 layout", () => {
  const key = "irisrail.settings.v1", nativeKey = "t3code:client-settings:v1";
  const preferences = { idleTime: "hidden", tps: false, quotaWindow: "both", rowIcons: ["branch", "pin"] };
  const native = JSON.stringify({ sidebarRowLayout: { bottom: ["environment:wide"] }, confirmThreadArchive: true });
  for (const hideLocalMachine of [true, false]) {
    const values = new Map([[key, JSON.stringify({ ...preferences, hideLocalMachine })], [nativeKey, native]]);
    const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
    const restored = settingsStore(storage).get();
    assert.equal(Object.hasOwn(restored, "hideLocalMachine"), false);
    for (const [setting, expected] of Object.entries(preferences)) assert.deepEqual(restored[setting], expected, setting);
    assert.deepEqual(JSON.parse(values.get(key)), preferences);
    assert.deepEqual(settingsStore(storage).get(), restored);
    assert.equal(values.get(nativeKey), native);
  }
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
  assert.deepEqual(healthy, { text: "重置于 15:00 · 预计本周期用不完，重置时约余 75%", tick: { position: 60, title: "本周期时间剩余 60%" } });
  assert.match(quotaPace({ ...window, usedPercent: 0 }, now).text, /节奏充裕$/);
  assert.match(quotaPace({ ...window, usedPercent: 40 }, now).text, /预计 15:00 用完$/);
  assert.equal(quotaPace({ ...window, usedPercent: 40.01 }, now).tone, "low");
  assert.equal(quotaPace({ ...window, usedPercent: 96 }, now).tone, "critical");
  assert.match(quotaPace({ ...window, kind: "unknown", windowDurationMins: 420 }, now).text, /预计/);
});

test("each quota window starts forecasting with a reading taken at or after its first five percent", () => {
  const start = new Date(2026, 10, 29, 21).getTime(), minute = 60000;
  for (const [kind, duration, wait, observation] of [
    ["five", 300, 15, "观察至 21:15"],
    ["week", 10080, 504, "观察至 11月30日 05:24"]
  ]) {
    const window = { kind, usedPercent: 10, resetsAt: start + duration * minute };
    const threshold = start + wait * minute;
    assert.ok(quotaPace(window, start).text.endsWith(observation));
    assert.match(quotaPace(window, threshold - 1).text, /观察至/);
    assert.match(quotaPace(window, threshold, "remaining", false, threshold - 1).text, /等待读数更新$/);
    const firstForecast = quotaPace(window, threshold);
    assert.match(firstForecast.text, /按此速度，预计 .* 用完$/);
    assert.equal(quotaPace(window, threshold + minute, "remaining", false, threshold).text, firstForecast.text);
  }
});

test("quota pace distinguishes confirmed exhaustion from stale, unopened, expired and unknown windows", () => {
  const now = new Date(2026, 10, 29, 22, 3).getTime();
  const hour = 3600000, resetAt = now + 5 * hour - 5 * 60000;
  const window = { kind: "five", resetsAt: resetAt, usedPercent: 75 };
  const reset = "重置于 11月30日 02:58";
  assert.equal(quotaPace(window, now - hour).text, reset);
  assert.equal(quotaPace(window, resetAt).text, "重置于 02:58");
  assert.equal(quotaPace({ ...window, usedPercent: 100 }, resetAt).text, "重置于 02:58");
  assert.equal(quotaPace(window, now + hour, "remaining", true).text, reset);
  assert.equal(quotaPace({ ...window, kind: "custom" }, now + hour).text, reset);
  assert.equal(quotaPace({ ...window, usedPercent: 100 }, now).text, reset + " · 本周期额度已用尽");
  assert.equal(quotaPace({ ...window, usedPercent: 100 }, now, "used", true).text, reset);
  assert.equal(quotaPace({ kind: "week", resetsAt: now + hour, usedPercent: 0 }, now).text, "重置于 11月29日 23:03 · 节奏充裕");
  assert.equal(quotaPace({ kind: "five", resetsAt: "invalid", usedPercent: 100 }, now).text, "");
});

test("reply readings use compact token counts and readable units up through hours", () => {
  for (const [count, text] of [[0, "0"], [999, "999"], [1000, "1k"], [54321, "54.3k"], [1e6, "1M"], [2345678, "2.3M"]]) {
    assert.equal(compact(count), text);
  }
  for (const [ms, text] of [[0, "0 s"], [125, "0.125 s"], [59999, "59.999 s"], [60000, "1 min"],
    [139000, "2.3 min"], [3540000, "59 min"], [3600000, "1 h"], [5400000, "1.5 h"]]) {
    assert.equal(compactDuration(ms), text);
  }
});
