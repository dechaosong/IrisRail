import { timeMs } from "./metrics.mjs";

const terminal = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
const count = value => Number.isSafeInteger(value) && value >= 0;

// A bounded projection may omit an earlier turn of the very same attempt.
// Use it only to invalidate a reading, never to certify a run's totals.
export function replyUsageRevision(projection) {
  const ended = (projection.runs ?? []).filter(run => terminal.has(run.status));
  const ids = new Set(ended.map(run => run.id));
  const answers = (projection.visibleTurnItems ?? []).filter(({ item, visibility }) => visibility === "local" &&
    item?.type === "assistant_message" && !item.streaming && ids.has(item.runId));
  return JSON.stringify([ended.map(run => [run.id, run.startedAt, run.completedAt]),
    answers.map(({ item }) => [item.messageId, item.phase]),
    (projection.providerTurns ?? []).filter(turn => terminal.has(turn.status)).map(turn => {
      const usage = turn.turnTokenUsage;
      return [turn.id, turn.promptDropped, usage?.localCommand, usage?.usageStatus, usage?.inputTokens, usage?.cachedInputTokens, usage?.outputTokens];
    })]);
}

function summarize(run, receipts) {
  let complete = 0, measured = false;
  const sums = { input: 0, cached: 0, output: 0 }, known = { input: false, cached: false, output: false };
  let allCached = true;
  for (const receipt of receipts.values()) {
    const input = receipt?.inputTokens, output = receipt?.outputTokens, cached = receipt?.cachedInputTokens;
    if (receipt?.usageStatus === "complete" && count(input) && count(output)) complete++;
    allCached &&= count(cached) && (!count(input) || cached <= input);
    for (const [key, value] of [["input", input], ["output", output], ["cached", count(input) && cached > input ? null : cached]]) {
      if (count(value)) { known[key] = measured = true; sums[key] += value; }
    }
  }
  if (!measured) return null;
  const full = complete === receipts.size, duration = timeMs(run.completedAt) - timeMs(run.startedAt);
  return { status: full ? "complete" : "partial", calls: receipts.size, missing: receipts.size - complete,
    input: known.input && count(sums.input) ? sums.input : null, output: known.output && count(sums.output) ? sums.output : null,
    cached: allCached && count(sums.cached) ? sums.cached : null,
    total: full && count(sums.input + sums.output) ? sums.input + sums.output : null,
    durationMs: count(duration) ? duration : null };
}

export function replyUsage(snapshot, ref) {
  const projection = snapshot?.projection;
  if (!ref?.threadId || projection?.thread?.id !== ref.threadId || snapshot.hasMoreHistory ||
      (snapshot.environmentId && snapshot.environmentId !== ref.environmentId)) return [];
  const runs = new Map((projection.runs ?? []).filter(run => run.threadId === ref.threadId && terminal.has(run.status))
    .map(run => [run.id, { run, receipts: new Map() }]));
  const nodes = new Map((projection.nodes ?? []).filter(node => node.threadId === ref.threadId).map(node => [node.id, node]));
  const attempts = new Map((projection.attempts ?? []).filter(attempt => runs.has(attempt.runId)).map(attempt => [attempt.id, attempt]));
  const attemptByTurn = new Map(), seenAttempts = new Set();
  for (const attempt of attempts.values()) if (attempt.providerTurnId) attemptByTurn.set(attempt.providerTurnId, attempt);
  const turns = new Map((projection.providerTurns ?? []).map(turn => [turn.id, turn]));
  const itemRun = new Map((projection.turnItems ?? []).filter(item => item.threadId === ref.threadId && item.providerTurnId && item.runId)
    .map(item => [item.providerTurnId, item.runId]));
  for (const turn of turns.values()) {
    const attempt = attempts.get(turn.runAttemptId) ?? attemptByTurn.get(turn.id);
    const entry = runs.get(attempt?.runId ?? nodes.get(turn.nodeId)?.runId ?? itemRun.get(turn.id));
    if (!entry || !turn.providerThreadId || turn.providerThreadId !== (attempt?.providerThreadId ?? entry.run.providerThreadId)) continue;
    if (attempt) seenAttempts.add(attempt.id);
    const receipt = turn.turnTokenUsage;
    if (turn.promptDropped || receipt?.localCommand || (receipt?.usageScope && receipt.usageScope !== "main_agent")) continue;
    entry.receipts.set(turn.id, terminal.has(turn.status) && receipt?.usageScope === "main_agent" &&
      ["complete", "partial"].includes(receipt.usageStatus) ? receipt : null);
  }
  for (const attempt of attempts.values()) {
    if (attempt.providerTurnId ? !turns.has(attempt.providerTurnId) : attempt.startedAt != null && !seenAttempts.has(attempt.id)) {
      runs.get(attempt.runId).receipts.set(attempt.providerTurnId ?? attempt.id, null);
    }
  }
  // T3's terminal message is the last assistant message in timeline order for a run.
  // The native footer additionally confirms that it is visible and has finished streaming.
  const finalIds = new Map();
  for (const { visibility, sourceThreadId, item } of projection.visibleTurnItems ?? []) {
    if (visibility !== "local" || sourceThreadId !== ref.threadId || item?.threadId !== ref.threadId ||
        item.type !== "assistant_message" || item.delivery === "async" || item.streaming || !runs.has(item.runId)) continue;
    const turn = turns.get(item.providerTurnId);
    const owner = attempts.get(turn?.runAttemptId) ?? attemptByTurn.get(item.providerTurnId);
    if (item.providerThreadId && item.providerThreadId !== (owner?.providerThreadId ?? runs.get(item.runId).run.providerThreadId)) continue;
    finalIds.set(item.runId, item.phase && item.phase !== "final_answer" ? null : item.messageId);
  }
  const results = [];
  for (const [runId, messageId] of finalIds) {
    if (!messageId) continue;
    const { run, receipts } = runs.get(runId), usage = summarize(run, receipts);
    if (usage) results.push({ messageId, runId, ...usage });
  }
  return results;
}
