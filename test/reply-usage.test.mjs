import test from "node:test";
import assert from "node:assert/strict";
import { replyUsage, replyUsageRevision } from "../src/adapters/reply-usage.mjs";
import { settingsStore } from "../src/runtime/settings.js";
import { replySnapshot } from "./reply-usage-fixture.mjs";

const ref = { environmentId: "a", threadId: "main" };
test("all presets and existing settings start without reply history", () => {
  for (const preset of [undefined, "完整增强", "专注极简", "静默省电"]) {
    const values = new Map([["irisrail.settings.v1", JSON.stringify({ preset })]]);
    const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
    const store = settingsStore(storage);
    assert.equal(store.get().replyUsage, false);
    store.set({ replyUsage: true }); assert.equal(settingsStore(storage).get().replyUsage, true);
  }
});

test("full run counts each root provider turn once across attempts and continuation turns", () => {
  const snapshot = replySnapshot(), p = snapshot.projection, first = p.providerTurns[0], u = first.turnTokenUsage;
  const second = { ...first, id: "continued", turnTokenUsage: { ...u, inputTokens: 100, cachedInputTokens: 50, outputTokens: 10 } };
  const retried = { ...second, id: "retry", runAttemptId: "recovered", providerThreadId: "provider-new" };
  p.attempts.push({ id: "recovered", providerTurnId: "retry", providerThreadId: "provider-new", runId: p.runs[0].id });
  p.providerTurns.push(second, structuredClone(second), retried, { ...first, id: "child", providerThreadId: "native-child" },
    { ...first, id: "dropped", promptDropped: true }, { ...first, id: "local", turnTokenUsage: { ...u, localCommand: true } });
  u.hasSubagents = true; u.otherUsage = { inputTokens: 50000, outputTokens: 8000 };
  p.visibleTurnItems.unshift({ ...p.visibleTurnItems[0], item: { ...p.turnItems[0], messageId: "interim" } });
  p.visibleTurnItems.push({ ...p.visibleTurnItems[0], visibility: "inherited", sourceThreadId: "other" });
  assert.deepEqual(replyUsage(snapshot, ref), [{ messageId: "answer", runId: "run-main", status: "complete", calls: 3, missing: 0,
    input: 10200, cached: 6500, output: 4220, total: 14420, durationMs: 52000 }]);
});

test("partial receipts show only reported counts, unavailable or mismatched data yields no footer", () => {
  const snapshot = replySnapshot(), p = snapshot.projection, turn = p.providerTurns[0];
  p.attempts.push({ id: "missing", runId: "run-main", providerTurnId: "lost" });
  turn.turnTokenUsage = { usageStatus: "partial", usageScope: "main_agent", outputTokens: 0 };
  p.runs[0].startedAt = null;
  assert.deepEqual(replyUsage(snapshot, ref), [{ messageId: "answer", runId: "run-main", status: "partial", calls: 2, missing: 2,
    input: null, cached: null, output: 0, total: null, durationMs: null }]);
  for (const invalid of [{ ...ref, threadId: "other" }, { ...ref, environmentId: "other" }]) {
    assert.deepEqual(replyUsage({ ...snapshot, environmentId: "a" }, invalid), []);
  }
  assert.deepEqual(replyUsage({ ...snapshot, hasMoreHistory: true }, ref), []);
  delete turn.turnTokenUsage; turn.tokenUsage = { inputTokens: 9999, outputTokens: 234 };
  assert.deepEqual(replyUsage(snapshot, ref), []);
  turn.turnTokenUsage = { usageStatus: "unavailable", usageScope: "main_agent" };
  assert.deepEqual(replyUsage(snapshot, ref), []);
});

test("optional cache count can be absent while an explicit zero total stays valid", () => {
  const snapshot = replySnapshot(), p = snapshot.projection, receipt = p.providerTurns[0].turnTokenUsage;
  receipt.inputTokens = 0; receipt.outputTokens = 0; delete receipt.cachedInputTokens;
  const before = replyUsageRevision(p);
  assert.equal(replyUsage(snapshot, ref)[0].total, 0);
  assert.equal(replyUsage(snapshot, ref)[0].cached, null);
  receipt.cachedInputTokens = 0;
  assert.notEqual(replyUsageRevision(p), before);
  p.runs[0].status = "running"; assert.deepEqual(replyUsage(snapshot, ref), []);
  p.runs[0].status = "completed"; p.turnItems[0].phase = "commentary"; assert.deepEqual(replyUsage(snapshot, ref), []);
});
