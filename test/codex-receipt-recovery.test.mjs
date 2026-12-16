import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { codexReceiptRecovery, readCodexRolloutReceipts } from "../src/desktop/codex-receipt-recovery.mjs";
import { combineReceiptTotals, projectUsage, readThreadUsage, receiptTotals } from "../src/adapters/usage-analysis.mjs";
import { temporary } from "./fixtures.mjs";

const SESSION_A = "019a0000-0001-7000-8000-000000000001";
const SESSION_CHILD = "019a0000-0002-7000-8000-000000000002";
const SESSION_FOREIGN = "019a0000-0003-7000-8000-000000000003";
const TURN_1 = "019a0000-1001-7000-8000-000000000011";
const TURN_2 = "019a0000-1002-7000-8000-000000000012";
const TURN_3 = "019a0000-1003-7000-8000-000000000013";
const TURN_4 = "019a0000-1004-7000-8000-000000000014";
const TURN_CHILD = "019a0000-1005-7000-8000-000000000015";

function rolloutLine(obj) {
  return JSON.stringify(obj) + "\n";
}

function usageRecord({
  threadId = SESSION_A,
  sessionId = SESSION_A,
  turnId,
  responseId,
  model = "codex/gpt-test",
  input,
  cached = 0,
  written = 0,
  output,
  turnInput,
  turnCached,
  turnWritten,
  turnOutput,
  timestamp = "2026-12-15T08:00:00.000Z"
}) {
  const usage = {
    input_tokens: input,
    ...(cached != null && { cached_input_tokens: cached }),
    ...(written != null && { cache_write_input_tokens: written }),
    output_tokens: output
  };
  const payload = {
    thread_id: threadId,
    session_id: sessionId,
    turn_id: turnId,
    ...(responseId != null && { response_id: responseId }),
    model,
    usage
  };
  if (turnInput != null) {
    payload.turn_token_usage = {
      input_tokens: turnInput,
      ...(turnCached != null && { cached_input_tokens: turnCached }),
      ...(turnWritten != null && { cache_write_input_tokens: turnWritten }),
      output_tokens: turnOutput ?? output
    };
  }
  return rolloutLine({ timestamp, type: "token_usage_record", payload });
}

function byteStreamResponse(text, chunkSize = 64) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    }
  }), { status: 200, headers: { "content-type": "application/json" } });
}

async function writeSessionRollout(home, sessionId, content, { dir = "sessions/2026/12/15", stamp = "2026-12-15T08-00-00" } = {}) {
  const folder = join(home, dir);
  await mkdir(folder, { recursive: true });
  const filePath = join(folder, `rollout-${stamp}-${sessionId}.jsonl`);
  await writeFile(filePath, content, "utf8");
  return filePath;
}

function makeSnapshot({
  threadId = "thread-1",
  sessionId = SESSION_A,
  instanceId = "codex-local",
  relationshipToParent = null,
  turns = []
}) {
  const ptId = "pt-1";
  return {
    environmentId: "env-local",
    snapshotSequence: 10,
    hasMoreHistory: false,
    projection: {
      thread: {
        id: threadId,
        title: "Test Session",
        activeProviderThreadId: ptId,
        ...(relationshipToParent && { lineage: { relationshipToParent } })
      },
      providerThreads: [{
        id: ptId,
        appThreadId: threadId,
        driver: "codex",
        providerInstanceId: instanceId,
        nativeThreadRef: { driver: "codex", nativeId: sessionId, strength: "strong" }
      }],
      runs: turns.filter(t => !t.childTurn).map((t, i) => ({
        id: `run-${i + 1}`,
        threadId,
        ordinal: i + 1,
        startedAt: t.startedAt,
        providerThreadId: ptId,
        modelSelection: { model: "codex/gpt-test" }
      })),
      attempts: turns.filter(t => !t.childTurn).map((t, i) => ({
        id: `att-${i + 1}`,
        runId: `run-${i + 1}`,
        providerThreadId: ptId,
        providerTurnId: t.id,
        startedAt: t.startedAt,
        completedAt: t.completedAt ?? null
      })),
      nodes: turns.map((t, i) => t.childTurn
        ? { id: `node-${i + 1}`, threadId, runId: null, kind: "root_turn", providerThreadId: ptId, providerTurnId: t.id }
        : { id: `node-${i + 1}`, threadId, runId: `run-${i + 1}`, kind: "turn", providerThreadId: ptId, providerTurnId: t.id }),
      providerTurns: turns.map((t, i) => ({
        id: t.id,
        nodeId: `node-${i + 1}`,
        runId: t.childTurn ? null : `run-${i + 1}`,
        runAttemptId: t.childTurn ? null : `att-${i + 1}`,
        providerThreadId: ptId,
        ordinal: i + 1,
        status: t.status,
        model: t.model ?? null,
        startedAt: t.startedAt,
        completedAt: t.completedAt ?? null,
        nativeThreadRef: t.nativeThreadRef ?? { driver: "codex", nativeId: sessionId, strength: "strong" },
        nativeTurnRef: t.nativeTurnRef ?? (t.turnId ? { driver: "codex", nativeId: t.turnId, strength: "strong" } : null),
        ...(t.turnTokenUsage && { turnTokenUsage: t.turnTokenUsage })
      })),
      messages: [{ id: "m-1", threadId, role: "assistant", text: "SECRET_PROMPT_BODY" }],
      turnItems: [],
      visibleTurnItems: []
    }
  };
}

test("recovers missing and unavailable finished Codex turns, deduplicates response_id, skips running turns, and never double counts official receipts", async t => {
  const home = await temporary(t);
  const content = [
    rolloutLine({ type: "session_meta", payload: { id: SESSION_A } }),
    rolloutLine({ type: "response_item", payload: { type: "message", text: "SECRET_USER_PROMPT" } }),
    // Turn 1: has official T3 receipt (1000/100) — rollout deliberately has different numbers to prove official wins
    usageRecord({ turnId: TURN_1, responseId: "resp-1", input: 9999, cached: 5000, written: 0, output: 999, turnInput: 9999, turnCached: 5000, turnWritten: 0, turnOutput: 999 }),
    // Turn 2: interrupted in T3, 2 distinct requests + 1 exact duplicate response_id
    usageRecord({ turnId: TURN_2, responseId: "resp-2a", input: 10000, cached: 8000, written: 0, output: 120, turnInput: 10000, turnCached: 8000, turnWritten: 0, turnOutput: 120 }),
    usageRecord({ turnId: TURN_2, responseId: "resp-2a", input: 10000, cached: 8000, written: 0, output: 120, turnInput: 10000, turnCached: 8000, turnWritten: 0, turnOutput: 120 }),
    usageRecord({ turnId: TURN_2, responseId: "resp-2b", input: 15000, cached: 12000, written: 0, output: 180, turnInput: 25000, turnCached: 20000, turnWritten: 0, turnOutput: 300 }),
    // Turn 3: cancelled in T3 with usageStatus=unavailable, recovers model from rollout
    usageRecord({ turnId: TURN_3, responseId: "resp-3", model: "codex/gpt-recovered", input: 6000, cached: 3000, written: 500, output: 60, turnInput: 6000, turnCached: 3000, turnWritten: 500, turnOutput: 60 }),
    // Turn 4: still running in T3 -> must NOT be recovered yet
    usageRecord({ turnId: TURN_4, responseId: "resp-4", input: 4000, cached: 2000, written: 0, output: 40, turnInput: 4000, turnCached: 2000, turnWritten: 0, turnOutput: 40 })
  ].join("");

  const filePath = await writeSessionRollout(home, SESSION_A, content);
  const recovery = codexReceiptRecovery({
    settingsReader: async () => ({ "codex-local": { home } }),
    resolveRollout: async () => filePath
  });

  const snapshot = makeSnapshot({
    turns: [
      {
        id: "t-1", turnId: TURN_1, status: "completed", model: "codex/gpt-test",
        startedAt: "2026-12-15T08:00:00Z", completedAt: "2026-12-15T08:01:00Z",
        turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", inputTokens: 1000, cachedInputTokens: 600, cacheCreationTokens: 0, outputTokens: 100, models: ["codex/gpt-test"] }
      },
      {
        id: "t-2", turnId: TURN_2, status: "interrupted",
        startedAt: "2026-12-15T08:02:00Z", completedAt: "2026-12-15T08:05:00Z"
      },
      {
        id: "t-3", turnId: TURN_3, status: "cancelled",
        startedAt: "2026-12-15T08:06:00Z", completedAt: "2026-12-15T08:07:00Z",
        turnTokenUsage: { usageScope: "main_agent", usageStatus: "unavailable" }
      },
      {
        id: "t-4", turnId: TURN_4, status: "running",
        startedAt: "2026-12-15T08:08:00Z"
      }
    ]
  });

  const ref = { environmentId: "env-local", threadId: "thread-1" };
  const reader = {
    detail: async () => snapshot,
    history: async () => snapshot,
    historyResponse: async () => byteStreamResponse(JSON.stringify(snapshot), 37),
    recoverReceipts: recovery.recover
  };

  // 1. Streaming full-history statistics path
  const stats = await readThreadUsage(reader, ref, { statistics: true, history: true, timeZone: "Asia/Shanghai" });
  const combined = combineReceiptTotals(stats.buckets);
  assert.equal(combined.calls, 4);
  assert.equal(combined.full, 1);
  assert.equal(combined.partial, 0);
  assert.equal(combined.recovered, 2);
  assert.equal(combined.input, 1000 + 25000 + 6000);
  assert.equal(combined.output, 100 + 300 + 60);
  assert.equal(combined.cached, 600 + 20000 + 3000);
  assert.equal(combined.written, 500);
  assert.equal(combined.cacheCalls, 3);
  assert.doesNotMatch(JSON.stringify(stats), /SECRET_/);

  // 2. Single-session detail path must match overview totals identically
  const detail = await readThreadUsage(reader, ref, { history: true, timeZone: "Asia/Shanghai" });
  assert.deepEqual(detail.totals, combined);
  assert.equal(detail.rows.find(r => r.id === "t-1").complete, true);
  assert.equal(detail.rows.find(r => r.id === "t-1").recovered, undefined);
  assert.equal(detail.rows.find(r => r.id === "t-2").recovered, true);
  assert.equal(detail.rows.find(r => r.id === "t-2").recoverySource, "local_codex");
  assert.equal(detail.rows.find(r => r.id === "t-2").input, 25000);
  assert.equal(detail.rows.find(r => r.id === "t-3").model, "codex/gpt-recovered");
  assert.equal(detail.rows.find(r => r.id === "t-4").input, null);
  assert.equal(detail.rows.find(r => r.id === "t-4").recovered, undefined);

  // 3. When a late official T3 receipt arrives for Turn 2, official T3 receipt replaces local recovery
  const updated = structuredClone(snapshot);
  updated.snapshotSequence = 11;
  updated.projection.providerTurns[1].status = "completed";
  updated.projection.providerTurns[1].turnTokenUsage = {
    usageScope: "main_agent", usageStatus: "complete",
    inputTokens: 25500, cachedInputTokens: 20500, cacheCreationTokens: 0, outputTokens: 310,
    models: ["codex/gpt-test"]
  };
  const afterLate = await readThreadUsage({ ...reader, historyResponse: async () => byteStreamResponse(JSON.stringify(updated), 48) },
    ref, { statistics: true, history: true, timeZone: "Asia/Shanghai" });
  const afterTotals = combineReceiptTotals(afterLate.buckets);
  assert.equal(afterTotals.full, 2);
  assert.equal(afterTotals.recovered, 1);
  assert.equal(afterTotals.input, 1000 + 25500 + 6000);
  assert.equal(afterTotals.output, 100 + 310 + 60);

  // 4. Browser/remote reader without recoverReceipts stays strictly on T3 receipts
  const webStats = await readThreadUsage({ historyResponse: async () => byteStreamResponse(JSON.stringify(snapshot), 64) },
    ref, { statistics: true, history: true, timeZone: "Asia/Shanghai" });
  const webTotals = combineReceiptTotals(webStats.buckets);
  assert.equal(webTotals.full, 1);
  assert.equal(webTotals.recovered, undefined);
  assert.equal(webTotals.input, 1000);
});

test("supports native Codex subagent rollouts where thread_id is child and session_id is parent, and rejects foreign rollouts", async t => {
  const home = await temporary(t);
  const subContent = [
    rolloutLine({
      type: "session_meta",
      payload: { id: SESSION_CHILD, source: { subagent: { thread_spawn: { parent_thread_id: SESSION_A } } } }
    }),
    usageRecord({
      threadId: SESSION_CHILD,
      sessionId: SESSION_A,
      turnId: TURN_CHILD,
      responseId: "resp-sub-1",
      input: 45000, cached: 40000, written: 0, output: 500,
      turnInput: 45000, turnCached: 40000, turnWritten: 0, turnOutput: 500
    })
  ].join("");
  const subPath = await writeSessionRollout(home, SESSION_CHILD, subContent);

  const recovery = codexReceiptRecovery({
    settingsReader: async () => ({ "codex-local": { home } }),
    resolveRollout: async () => subPath
  });

  const subSnap = makeSnapshot({
    threadId: "thread-child",
    sessionId: SESSION_CHILD,
    relationshipToParent: "subagent",
    turns: [{
      id: "t-child", turnId: TURN_CHILD, status: "interrupted", childTurn: true,
      startedAt: "2026-12-15T09:00:00Z", completedAt: "2026-12-15T09:05:00Z"
    }]
  });

  const recovered = await recovery.recover(subSnap, { environmentId: "env-local", threadId: "thread-child" });
  assert.equal(recovered?.get("t-child")?.input, 45000);
  assert.equal(recovered?.get("t-child")?.cached, 40000);

  // Foreign session_id not declared as parent_thread_id must fail closed
  const badSub = [
    rolloutLine({
      type: "session_meta",
      payload: { id: SESSION_CHILD, source: { subagent: { thread_spawn: { parent_thread_id: SESSION_A } } } }
    }),
    usageRecord({
      threadId: SESSION_CHILD,
      sessionId: SESSION_FOREIGN,
      turnId: TURN_CHILD,
      responseId: "resp-bad",
      input: 1000, output: 10, turnInput: 1000, turnOutput: 10
    })
  ].join("");
  const badPath = await writeSessionRollout(home, SESSION_FOREIGN, badSub);
  assert.equal(await readCodexRolloutReceipts(badPath, SESSION_CHILD), null);
});

test("fails closed on mismatched turn_token_usage, interleaved turns, conflicting duplicate response_id, rollbacks, and symlinks", async t => {
  const home = await temporary(t);
  const content = [
    rolloutLine({ type: "session_meta", payload: { id: SESSION_A } }),
    // Valid turn 1
    usageRecord({ turnId: TURN_1, responseId: "r1", input: 5000, cached: 2000, written: 0, output: 50, turnInput: 5000, turnCached: 2000, turnWritten: 0, turnOutput: 50 }),
    // Turn 2: summary disagrees with sum (expected fail closed)
    usageRecord({ turnId: TURN_2, responseId: "r2", input: 3000, cached: 1000, written: 0, output: 30, turnInput: 9999, turnCached: 1000, turnWritten: 0, turnOutput: 30 }),
    // Turn 3: conflicting duplicate response_id
    usageRecord({ turnId: TURN_3, responseId: "r3", input: 2000, cached: 1000, written: 0, output: 20 }),
    usageRecord({ turnId: TURN_3, responseId: "r3", input: 2500, cached: 1000, written: 0, output: 20 }),
    // Turn 4: rolled back
    usageRecord({ turnId: TURN_4, responseId: "r4", input: 7000, cached: 4000, written: 0, output: 70, turnInput: 7000, turnCached: 4000, turnWritten: 0, turnOutput: 70 }),
    rolloutLine({ type: "event_msg", payload: { type: "turn_rolled_back", turn_id: TURN_4 } }),
    // Interleaved Turn 1 reappears after Turn 4 -> invalidates Turn 1
    usageRecord({ turnId: TURN_1, responseId: "r1-late", input: 100, cached: 0, written: 0, output: 5 })
  ].join("");
  const filePath = await writeSessionRollout(home, SESSION_A, content);
  const map = await readCodexRolloutReceipts(filePath, SESSION_A);
  assert.ok(map instanceof Map);
  assert.equal(map.size, 0);

  // Valid Turn 1 alone + rolled-back Turn 4 does NOT invalidate Turn 1
  const partialClean = [
    rolloutLine({ type: "session_meta", payload: { id: SESSION_A } }),
    usageRecord({ turnId: TURN_1, responseId: "r1", input: 5000, cached: 2000, written: 0, output: 50, turnInput: 5000, turnCached: 2000, turnWritten: 0, turnOutput: 50 }),
    usageRecord({ turnId: TURN_4, responseId: "r4", input: 7000, cached: 4000, written: 0, output: 70, turnInput: 7000, turnCached: 4000, turnWritten: 0, turnOutput: 70 }),
    rolloutLine({ type: "event_msg", payload: { type: "turn_rolled_back", turn_id: TURN_4 } })
  ].join("");
  const cleanPath = await writeSessionRollout(home, SESSION_A, partialClean, { stamp: "2026-12-15T09-00-00" });
  const cleanMap = await readCodexRolloutReceipts(cleanPath, SESSION_A);
  assert.equal(cleanMap?.get(TURN_1)?.input, 5000);
  assert.equal(cleanMap?.has(TURN_4), false);

  // Symlinked file outside sessions root must be rejected by resolveCodexRolloutPath via codexReceiptRecovery
  const outside = await temporary(t);
  const externalFile = join(outside, `rollout-2026-12-15T08-00-00-${SESSION_FOREIGN}.jsonl`);
  await writeFile(externalFile, rolloutLine({ type: "session_meta", payload: { id: SESSION_FOREIGN } }), "utf8");
  const symDir = join(home, "sessions", "2026", "12", "15");
  await mkdir(symDir, { recursive: true });
  await symlink(externalFile, join(symDir, `rollout-2026-12-15T08-00-00-${SESSION_FOREIGN}.jsonl`));
  const symRecovery = codexReceiptRecovery({ settingsReader: async () => ({ "codex-local": { home } }) });
  const symSnap = makeSnapshot({
    sessionId: SESSION_FOREIGN,
    turns: [{ id: "t-sym", turnId: TURN_1, status: "interrupted", startedAt: "2026-12-15T08:00:00Z", completedAt: "2026-12-15T08:01:00Z" }]
  });
  assert.equal(await symRecovery.recover(symSnap, { environmentId: "env-local", threadId: "thread-1" }), null);
});

test("skips all disk access when a thread has no missing Codex turns, and caches rollout parses until file size/mtime changes", async t => {
  const home = await temporary(t);
  let resolveCalls = 0, readCalls = 0;
  const content = [
    rolloutLine({ type: "session_meta", payload: { id: SESSION_A } }),
    usageRecord({ turnId: TURN_2, responseId: "r2", input: 8000, cached: 6000, written: 0, output: 80, turnInput: 8000, turnCached: 6000, turnWritten: 0, turnOutput: 80 })
  ].join("");
  const filePath = await writeSessionRollout(home, SESSION_A, content);

  const recovery = codexReceiptRecovery({
    settingsReader: async () => ({ "codex-local": { home } }),
    resolveRollout: async () => { resolveCalls++; return filePath; },
    readRollout: async (...args) => { readCalls++; return readCodexRolloutReceipts(...args); }
  });

  // Thread with complete T3 receipt -> 0 disk calls
  const completeSnap = makeSnapshot({
    turns: [{
      id: "t-1", turnId: TURN_1, status: "completed",
      startedAt: "2026-12-15T08:00:00Z", completedAt: "2026-12-15T08:01:00Z",
      turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", inputTokens: 1000, cachedInputTokens: 500, cacheCreationTokens: 0, outputTokens: 100 }
    }]
  });
  assert.equal(await recovery.recover(completeSnap, { environmentId: "env-local", threadId: "thread-1" }), null);
  assert.equal(resolveCalls, 0);
  assert.equal(readCalls, 0);

  // Thread with missing turn -> parses once, second call hits cache
  const missingSnap = makeSnapshot({
    turns: [{ id: "t-2", turnId: TURN_2, status: "interrupted", startedAt: "2026-12-15T08:02:00Z", completedAt: "2026-12-15T08:03:00Z" }]
  });
  const first = await recovery.recover(missingSnap, { environmentId: "env-local", threadId: "thread-1" });
  const second = await recovery.recover(missingSnap, { environmentId: "env-local", threadId: "thread-1" });
  assert.equal(first?.get("t-2")?.input, 8000);
  assert.equal(second?.get("t-2")?.input, 8000);
  assert.equal(readCalls, 1);

  // Appending a new turn invalidates cache by file size/mtime
  await writeFile(filePath, content + usageRecord({
    turnId: TURN_3, responseId: "r3", input: 9000, cached: 7000, written: 0, output: 90,
    turnInput: 9000, turnCached: 7000, turnWritten: 0, turnOutput: 90
  }), "utf8");
  const missingBoth = makeSnapshot({
    turns: [
      { id: "t-2", turnId: TURN_2, status: "interrupted", startedAt: "2026-12-15T08:02:00Z", completedAt: "2026-12-15T08:03:00Z" },
      { id: "t-3", turnId: TURN_3, status: "cancelled", startedAt: "2026-12-15T08:04:00Z", completedAt: "2026-12-15T08:05:00Z" }
    ]
  });
  const third = await recovery.recover(missingBoth, { environmentId: "env-local", threadId: "thread-1" });
  assert.equal(third?.get("t-3")?.input, 9000);
  assert.equal(readCalls, 2);

  // receiptTotals keeps shape backwards-compatible when recovered === 0
  const plain = projectUsage(completeSnap, { environmentId: "env-local", threadId: "thread-1" });
  assert.equal(Object.hasOwn(plain.totals, "recovered"), false);
  assert.equal(Object.hasOwn(receiptTotals([]), "recovered"), false);
});
