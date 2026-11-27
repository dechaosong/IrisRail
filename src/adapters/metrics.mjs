import { tokenBreakdown, windowKind } from "./usage.mjs";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function timeMs(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
}

export function projectionMetrics(projection) {
  const thread = projection?.thread;
  if (!thread) return { context: null, turn: null };
  const activeId = thread.activeProviderThreadId;
  const provider = projection.providerThreads?.find(entry => entry.id === activeId);
  const turns = (projection.providerTurns ?? []).filter(turn => !activeId || turn.providerThreadId === activeId);
  let latestUsage = null, latestTurn = null;
  for (const turn of turns) {
    if (turn.promptDropped) continue;
    if (!latestTurn || (turn.ordinal ?? 0) >= (latestTurn.ordinal ?? 0)) latestTurn = turn;
    if (turn.tokenUsage && (!latestUsage || timeMs(turn.tokenUsage.updatedAt) >= timeMs(latestUsage.updatedAt))) {
      latestUsage = turn.tokenUsage;
    }
  }
  const usage = latestUsage ?? provider?.contextUsage;
  const usageTime = timeMs(latestUsage?.updatedAt ?? provider?.updatedAt);
  let compactedAt = -Infinity, compacted = false;
  let usedTokens = count(usage?.usedTokens), cachedInputTokens = count(usage?.cachedInputTokens);
  const maxTokens = count(usage?.maxTokens) || null;
  for (const entry of [...(projection.turnItems ?? []), ...(projection.visibleTurnItems ?? [])]) {
    const item = entry.item ?? entry;
    if (item.type !== "compaction" || item.status !== "completed" || (activeId && item.providerThreadId && item.providerThreadId !== activeId)) continue;
    const at = timeMs(item.completedAt ?? item.updatedAt);
    if (at > compactedAt && (!Number.isFinite(usageTime) || at > usageTime)) {
      compactedAt = at;
      compacted = true;
      usedTokens = count(item.afterTokenCount);
      cachedInputTokens = null;
    }
  }
  const context = usedTokens === null ? null : {
    usedTokens, maxTokens, cachedInputTokens, compacted,
    usedPercent: maxTokens ? Math.min(100, usedTokens * 100 / maxTokens) : null
  };
  const turn = latestTurn && {
    id: latestTurn.id, status: latestTurn.status, startedAt: latestTurn.startedAt, completedAt: latestTurn.completedAt,
    scope: latestTurn.turnTokenUsage?.usageScope, usageStatus: latestTurn.turnTokenUsage?.usageStatus,
    outputTokens: count(latestTurn.turnTokenUsage?.outputTokens),
    streamTokens: count(latestTurn.tokenUsage?.outputTokens), sampleAt: latestTurn.tokenUsage?.updatedAt, reportAt: latestTurn.turnTokenUsage?.updatedAt
  };
  const reports = turns.filter(item => !item.promptDropped && item.turnTokenUsage?.usageScope === "main_agent" &&
    item.turnTokenUsage?.usageStatus === "complete").map(item => item.turnTokenUsage);
  const breakdown = tokenBreakdown(reports) ?? (!compacted && usage ? tokenBreakdown([usage]) : null);
  return { context, turn, breakdown };
}

export function createTpsMeter() {
  let baseline = null, previous = null, estimate = null;
  function reset() { baseline = previous = estimate = null; }
  return {
    reset,
    sample(key, turn, now = Date.now()) {
      if (!turn?.id) { reset(); return null; }
      const identity = JSON.stringify([key, turn.id]);
      if (previous?.identity !== identity) reset();
      const seconds = (timeMs(turn.completedAt) - timeMs(turn.startedAt)) / 1000;
      if (turn.scope === "main_agent" && turn.usageStatus === "complete" && count(turn.outputTokens) !== null && Number.isFinite(seconds) && seconds > 0) {
        reset();
        return { value: turn.outputTokens / seconds, estimated: false };
      }
      if (turn.status !== "running" || (turn.scope && turn.scope !== "main_agent")) { reset(); return null; }
      const stream = count(turn.streamTokens), tokens = stream ?? count(turn.outputTokens);
      const timestamp = timeMs(stream !== null ? turn.sampleAt : turn.reportAt);
      const at = Number.isFinite(timestamp) ? timestamp : now;
      if (tokens === null || !Number.isFinite(at)) { reset(); return null; }
      const next = { identity, tokens, at };
      if (!previous || tokens < previous.tokens || at < previous.at) {
        baseline = previous = next;
        estimate = null;
      } else if (tokens > previous.tokens) {
        previous = next;
        if (at - baseline.at >= 250) {
          estimate = { value: (tokens - baseline.tokens) * 1000 / (at - baseline.at), estimated: true };
          baseline = next;
        }
      }
      return estimate;
    }
  };
}

export function formatTps(sample) {
  return `${sample.estimated ? "≈" : ""}${sample.value < 10 ? sample.value.toFixed(1) : Math.round(sample.value)} tok/s`;
}

export function quotaWindows(config, providerInstanceId, model, custom = [], hostWindows = true) {
  if (!providerInstanceId) return [];
  const provider = config?.providers?.find(item => item.instanceId === providerInstanceId);
  const local = (provider?.usageLimits?.windows ?? []).map(item => ({ ...item, source: "官方额度", sourceId: providerInstanceId, checkedAt: provider.usageLimits.checkedAt }));
  const external = [...(config?.usageLimitSources ?? []), ...custom].flatMap(source => (source.quotaAccounts ?? [])
    .filter(account => account.providerInstanceId === providerInstanceId)
    .flatMap(account => account.windows.map(item => ({ ...item, source: source.label ?? "外部额度", sourceId: source.id,
      account: account.label, accountId: account.id, checkedAt: source.checkedAt }))));
  const seen = new Set();
  return [...(hostWindows ? local : []), ...external].filter(item => {
    if ((!Number.isFinite(item.usedPercent) || item.usedPercent < 0 || item.usedPercent > 100) ||
        (item.modelIds?.length && !item.modelIds.includes(model))) return false;
    const identity = JSON.stringify([item.sourceId, item.accountId, item.id ?? item.label]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function subscriptionView(frame, selection, managed = false) {
  const id = selection?.instanceId, model = selection?.model, account = frame?.quotas?.[id];
  const provider = frame?.config?.providers?.find(item => item.instanceId === id);
  if (!id || provider?.proxy || provider?.driver === "magpie" || (managed && !account) ||
      ["proxy", "unverified", "externalUsage", "unauthenticated"].includes(account?.status)) return { account, windows: [] };
  const poolKey = model && (/^(?:claude|gpt)/i.test(model) ? "claude-gpt" : "gemini");
  const pool = account?.pools?.[poolKey] ?? account?.pools?.default;
  const otherPool = poolKey && account?.pools?.[poolKey === "gemini" ? "claude-gpt" : "gemini"];
  const own = (pool?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = quotaWindows(frame?.config, id, model, frame?.custom, !managed && !account);
  const windows = [], kinds = new Set();
  for (const item of [...own, ...external]) {
    const kind = windowKind(item);
    if (kind && kinds.has(kind)) continue;
    if (kind) kinds.add(kind);
    windows.push({ ...item, remainingPercent: item.remainingPercent ?? 100 - item.usedPercent });
  }
  return { account, label: account?.label ?? provider?.displayName ?? id, pool, otherPool, windows,
    five: windows.find(item => windowKind(item) === "five"), week: windows.find(item => windowKind(item) === "week") };
}
