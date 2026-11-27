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
    streamTokens: count(latestTurn.tokenUsage?.outputTokens), sampleAt: latestTurn.tokenUsage?.updatedAt
  };
  return { context, turn };
}

export function createTpmMeter() {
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
        return { value: turn.outputTokens * 60 / seconds, estimated: false };
      }
      if (turn.status !== "running" || (turn.scope && turn.scope !== "main_agent")) { reset(); return null; }
      const tokens = count(turn.outputTokens) ?? count(turn.streamTokens);
      const at = turn.outputTokens != null ? now : timeMs(turn.sampleAt);
      if (tokens === null || !Number.isFinite(at)) { reset(); return null; }
      const next = { identity, tokens, at };
      if (!previous || tokens < previous.tokens || at < previous.at) {
        baseline = previous = next;
        estimate = null;
      } else if (tokens > previous.tokens && at > previous.at) {
        previous = next;
        estimate = { value: (tokens - baseline.tokens) * 60000 / (at - baseline.at), estimated: true };
      }
      return estimate;
    }
  };
}

export function quotaWindows(config, providerInstanceId, model) {
  if (!providerInstanceId) return [];
  const provider = config?.providers?.find(item => item.instanceId === providerInstanceId);
  const local = (provider?.usageLimits?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = (config?.usageLimitSources ?? []).flatMap(source => (source.quotaAccounts ?? [])
    .filter(account => account.providerInstanceId === providerInstanceId)
    .flatMap(account => account.windows.map(item => ({ ...item, account: account.label }))));
  return [...local, ...external].filter(item => Number.isFinite(item.usedPercent) && item.usedPercent >= 0 && item.usedPercent <= 100);
}
