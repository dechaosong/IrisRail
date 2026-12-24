import { tpsHistoryMs, tpsWindowMs } from "./throughput.mjs";
import { tokenBreakdown, windowKind } from "./usage.mjs";
import { hasQuota, isAntigravity, quotaFreshUntil } from "./quota-cache.mjs";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function timeMs(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
}

const ended = new Set(["completed", "interrupted", "cancelled", "failed", "rolled_back"]);

// A T3 run can span several provider turns or attempts. Count its running time once.
export function sessionOutput(projection) {
  if (!projection?.thread || !Array.isArray(projection.runs) || !Array.isArray(projection.providerTurns)) return null;
  const runs = new Map();
  for (const run of projection.runs) {
    if (run.threadId !== projection.thread.id || !ended.has(run.status)) continue;
    if (run.startedAt == null && ["cancelled", "failed"].includes(run.status)) continue;
    runs.set(run.id, { providerThreadId: run.providerThreadId, durationMs: timeMs(run.completedAt) - timeMs(run.startedAt),
      tokens: null, incomplete: false });
  }
  if (!runs.size) return null;
  const attempts = new Map((projection.attempts ?? []).map(item => [item.id, item]));
  const nodes = new Map((projection.nodes ?? []).map(item => [item.id, item.runId]));
  const measuredTurns = new Set();
  let itemRuns;
  for (const turn of projection.providerTurns) {
    if (turn.promptDropped) { measuredTurns.add(turn.id); continue; }
    const attempt = attempts.get(turn.runAttemptId);
    let runId = attempt?.runId ?? nodes.get(turn.nodeId) ?? turn.runId;
    if (!runId) {
      itemRuns ??= new Map((projection.turnItems ?? []).filter(item => item.providerTurnId && item.runId)
        .map(item => [item.providerTurnId, item.runId]));
      runId = itemRuns.get(turn.id);
    }
    const run = runs.get(runId);
    if (!run) {
      if (!runId && ended.has(turn.status)) return null;
      continue;
    }
    const provider = attempt?.providerThreadId ?? run.providerThreadId;
    if (provider && provider !== turn.providerThreadId) continue;
    const report = turn.turnTokenUsage;
    if (report?.usageScope && report.usageScope !== "main_agent") continue;
    if (report?.usageScope !== "main_agent" || report.usageStatus !== "complete" || count(report.outputTokens) === null) {
      run.incomplete = true;
      continue;
    }
    run.tokens = (run.tokens ?? 0) + report.outputTokens;
    measuredTurns.add(turn.id);
  }
  for (const attempt of attempts.values()) {
    const run = runs.get(attempt.runId);
    if (run && attempt.providerTurnId && !measuredTurns.has(attempt.providerTurnId)) run.incomplete = true;
  }
  // Omit both the tokens and time of a run if any of its main-agent receipts are missing.
  let tokens = 0, durationMs = 0, turns = 0;
  for (const run of runs.values()) {
    if (run.incomplete || run.tokens === null || !(run.durationMs > 0)) continue;
    tokens += run.tokens;
    durationMs += run.durationMs;
    turns++;
  }
  return turns ? { tokens, durationMs, turns, totalTurns: runs.size, value: tokens * 1000 / durationMs } : null;
}

const dialogueTypes = new Set(["user_message", "assistant_message", "plan", "todo_list", "handoff"]);
const toolTypes = new Set(["command_execution", "dynamic_tool", "mcp_tool_call", "file_change", "file_search", "web_search", "subagent"]);
const textFields = ["text", "content", "body", "parts", "message", "output", "stdout", "stderr", "aggregatedOutput",
  "result", "summary", "diff", "changes", "reasoning", "command", "input", "arguments", "query", "items"];

function textSize(value, depth = 0) {
  if (typeof value === "string") return value.length;
  if (depth >= 4 || !value || typeof value !== "object") return 0;
  const children = Array.isArray(value) ? value : textFields.map(key => value[key]);
  return children.reduce((sum, child) => sum + textSize(child, depth + 1), 0);
}

function visibleComposition(projection, activeId, items, turnsById, compactedAt) {
  const weights = { dialogue: 0, tools: 0, reasoning: 0 };
  const seen = new Set();
  const ambiguous = projection.providerThreads?.some(provider => provider.id !== activeId);
  let omitted = 0, tools = 0;
  for (const entry of items) {
    const item = entry?.item ?? entry;
    if (!item) continue;
    const turn = turnsById.get(item.providerTurnId ?? entry.providerTurnId ?? item.turnId ?? entry.turnId);
    const providerId = item.providerThreadId ?? entry.providerThreadId ?? turn?.providerThreadId;
    if (activeId && (providerId ? providerId !== activeId : ambiguous)) continue;
    const at = timeMs(item.createdAt ?? entry.createdAt ?? item.startedAt ?? item.completedAt ?? item.updatedAt ?? turn?.startedAt);
    if (compactedAt !== -Infinity && !(at > compactedAt)) continue;
    const type = item.type ?? (item.role && `${item.role}_message`);
    const kind = dialogueTypes.has(type) ? "dialogue" : toolTypes.has(type) ? "tools" : type === "reasoning" ? "reasoning" : null;
    if (!kind) continue;
    const id = item.messageId ?? item.id;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const data = item.payload?.data ?? item.payload ?? item.data ?? item;
    weights[kind] += Math.max(8, Math.ceil(textSize(data) / 4));
    if (kind === "tools") {
      tools++;
      if (item.outputOmitted || data.outputOmitted || entry.outputOmitted) omitted++;
    }
  }
  return { weights, omitted, tools };
}

function segmentsOf(used, cached, usage, compacted, composition) {
  const segment = (kind, tokens) => ({ kind, tokens });
  if (compacted) return { segments: [segment("compacted", used)] };
  const { weights, omitted, tools } = composition;
  const visible = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  if (visible > 0 && used > 0) {
    const residual = Math.max(0, used - visible);
    const hiddenTools = omitted ? Math.round(Math.max(0, residual - 32768) * omitted / tools) : 0;
    const system = Math.min(32768, residual - hiddenTools);
    const distributable = used - system - hiddenTools;
    let running = 0, assigned = 0;
    const segments = [segment("system", system), ...Object.entries(weights).map(([kind, weight]) => {
      running += weight;
      const next = Math.round(distributable * running / visible);
      const amount = next - assigned + (kind === "tools" ? hiddenTools : 0);
      assigned = next;
      return segment(kind, amount);
    })];
    return { segments: segments.filter(part => part.tokens > 0), estimated: true };
  }
  if (cached != null && cached <= used) {
    const input = count(usage?.inputTokens), output = count(usage?.outputTokens);
    const reconciledOutput = input != null && output != null && input >= cached && input + output === used ? output : 0;
    return { segments: [segment("cached", cached), segment("input", used - cached - reconciledOutput),
      segment("output", reconciledOutput)].filter(part => part.tokens > 0) };
  }
  return { segments: [segment("context", used)] };
}

export function compactThreshold(value, maxTokens) {
  if (!Number.isFinite(value) || value <= 0) return null;
  const percent = value <= 1 ? value * 100 : value <= 100 ? value : maxTokens ? value * 100 / maxTokens : NaN;
  return percent <= 100 ? percent : null;
}

export function projectionMetrics(projection, now = Date.now()) {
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
  const origin = thread.forkedFrom;
  const instanceId = thread.modelSelection?.instanceId ?? thread.providerInstanceId;
  const inherited = latestUsage == null && provider?.contextUsage == null && origin?.type === "run" ?
    projection.contextTransfers?.find(item => item.type === "fork" && item.targetThreadId === thread.id &&
      item.sourceThreadId === origin.threadId && item.sourcePoint?.runId === origin.runId &&
      (!item.sourceProviderInstanceId || item.sourceProviderInstanceId === instanceId) &&
      (item.status === "pending" || item.resolution?.strategy === "native_fork"))?.sourceTokenUsage : null;
  const usage = latestUsage ?? provider?.contextUsage ?? inherited;
  const usageTime = timeMs(latestUsage?.updatedAt ?? provider?.updatedAt ?? inherited?.updatedAt);
  let compactedAt = -Infinity, compacted = false;
  const items = [...(projection.visibleTurnItems ?? []), ...(projection.turnItems ?? []), ...(projection.messages ?? [])];
  const turnsById = new Map((projection.providerTurns ?? []).map(turn => [turn.id, turn]));
  let usedTokens = count(usage?.usedTokens), cachedInputTokens = count(usage?.cachedInputTokens);
  const maxTokens = count(usage?.maxTokens) || null;
  for (const entry of items) {
    const item = entry?.item ?? entry;
    const turn = turnsById.get(item?.providerTurnId ?? entry?.providerTurnId ?? item?.turnId ?? entry?.turnId);
    const providerId = item?.providerThreadId ?? entry?.providerThreadId ?? turn?.providerThreadId;
    if (item?.type !== "compaction" || item.status !== "completed" ||
        (activeId && (providerId ? providerId !== activeId : projection.providerThreads?.some(provider => provider.id !== activeId)))) continue;
    const at = timeMs(item.completedAt ?? item.updatedAt);
    if (at <= compactedAt || !Number.isFinite(at)) continue;
    compactedAt = at;
    compacted = !Number.isFinite(usageTime) || at > usageTime;
    if (compacted) {
      usedTokens = count(item.afterTokenCount);
      cachedInputTokens = null;
    }
  }
  const threshold = compactThreshold(usage?.autoCompactThreshold ?? provider?.contextUsage?.autoCompactThreshold, maxTokens);
  const context = usedTokens === null ? null : {
    usedTokens, maxTokens, cachedInputTokens, compacted,
    usedPercent: maxTokens ? Math.min(100, usedTokens * 100 / maxTokens) : null,
    ...(threshold != null && { autoCompactThreshold: threshold }),
    ...segmentsOf(usedTokens, cachedInputTokens, usage, compacted,
      visibleComposition(projection, activeId, items, turnsById, compactedAt))
  };
  const turn = latestTurn && {
    id: latestTurn.id, ...(latestTurn.runId && { runId: latestTurn.runId }), status: latestTurn.status, startedAt: latestTurn.startedAt, completedAt: latestTurn.completedAt,
    scope: latestTurn.turnTokenUsage?.usageScope, usageStatus: latestTurn.turnTokenUsage?.usageStatus,
    outputTokens: count(latestTurn.turnTokenUsage?.outputTokens),
    ...(provider?.driver === "codex" && { responseTokens: count(latestTurn.tokenUsage?.outputTokens), responseAt: latestTurn.tokenUsage?.updatedAt })
  };
  const reports = turns.filter(item => !item.promptDropped && item.turnTokenUsage?.usageScope === "main_agent" &&
    item.turnTokenUsage?.usageStatus === "complete").map(item => item.turnTokenUsage);
  const breakdown = tokenBreakdown(reports) ?? (!compacted && usage ? tokenBreakdown([usage]) : null);
  const recentOutput = turns.flatMap(item => {
    const report = item.turnTokenUsage, tokens = count(report?.outputTokens);
    const start = timeMs(item.startedAt), end = timeMs(item.completedAt);
    return item.id && !item.promptDropped && report?.usageScope === "main_agent" && report.usageStatus === "complete" &&
      tokens !== null && end > start && end >= now - tpsHistoryMs - tpsWindowMs ? [{ id: item.id, start, end, tokens }] : [];
  });
  return { context, turn, breakdown, recentOutput };
}

function instanceWindows(config, providerInstanceId, custom, hostWindows) {
  if (!providerInstanceId) return [];
  const provider = config?.providers?.find(item => item.instanceId === providerInstanceId);
  const local = (provider?.usageLimits?.windows ?? []).map(item => ({ ...item, source: "官方额度", sourceId: providerInstanceId, checkedAt: provider.usageLimits.checkedAt }));
  const from = (sources, supplemental) => sources.flatMap(source => (source.quotaAccounts ?? [])
    .filter(account => account.providerInstanceId === providerInstanceId)
    .flatMap(account => account.windows.map(item => ({ ...item, source: source.label ?? "外部额度", sourceId: source.id,
      account: account.label, accountId: account.id, checkedAt: source.checkedAt, supplemental }))));
  const seen = new Set();
  return [...(hostWindows ? local : []), ...from(config?.usageLimitSources ?? [], false), ...from(custom, true)].filter(item => {
    if (!Number.isFinite(item.usedPercent) || item.usedPercent < 0 || item.usedPercent > 100) return false;
    const identity = JSON.stringify([item.supplemental, item.sourceId, item.accountId, item.id ?? item.label, item.modelIds]);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function quotaWindows(config, providerInstanceId, model, custom = [], hostWindows = true) {
  return instanceWindows(config, providerInstanceId, custom, hostWindows).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
}

const agyPool = model => /^(?:claude|gpt)/i.test(model ?? "") ? "claude-gpt" : "gemini";
const restrictedQuota = ["proxy", "unverified", "externalUsage", "unauthenticated", "interactionRequired", "disabled"];
const supportsQuotaProbe = driver => driver === "codex" || isAntigravity(driver);
export function quotaReadFailed(account, driver = account?.driver) {
  return !!account?.refreshFailed || (supportsQuotaProbe(driver) && ["unavailable", "failed"].includes(account?.status));
}
function windowPools(item) {
  const explicit = /^(gemini|3p)-(?:5h|weekly)$/.exec(item.id);
  if (explicit) return [explicit[1] === "3p" ? "claude-gpt" : "gemini"];
  return item.modelIds?.length ? [...new Set(item.modelIds.map(agyPool))] : [];
}

function overviewPools(account, windows, agy, now) {
  const rows = new Map();
  const row = id => {
    if (!rows.has(id)) rows.set(id, { id });
    return rows.get(id);
  };
  if (agy) { row("gemini"); row("claude-gpt"); }
  else row("default");
  function insert(pool, item, checkedAt, stale) {
    const kind = windowKind(item);
    if (!kind || row(pool)[kind]) return;
    const remaining = item.remainingPercent ?? 100 - item.usedPercent;
    const expires = Date.parse(item.resetsAt);
    row(pool)[kind] = { remaining, resetsAt: item.resetsAt, checkedAt, stale: !!stale || expires <= now,
      ...(item.supplemental && { supplemental: true }) };
  }
  function fill(item, id, checkedAt, stale) {
    const kind = windowKind(item);
    if (!kind) return;
    const pools = agy && id === "default" ? windowPools(item) : [id];
    if (pools.length) for (const pool of pools) insert(pool, item, checkedAt, stale);
    else if (!row("gemini")[kind] || !row("claude-gpt")[kind]) insert("default", item, checkedAt, stale);
  }
  for (const [pool, data] of Object.entries(account?.pools ?? {})) {
    for (const item of data.windows) fill(item, pool, account.checkedAt, account.stale || quotaFreshUntil(account) <= now);
  }
  for (const item of windows) {
    fill(item, "default", item.checkedAt, Date.parse(item.checkedAt) + 300000 <= now);
  }
  return [...rows.values()];
}

export function accountOverview(frame, managed, now = Date.now()) {
  const providers = new Map((frame?.config?.providers ?? []).map(provider => [provider.instanceId, provider]));
  const quotas = frame?.quotas ?? {};
  const ids = managed ? Object.keys(quotas) : [...providers.keys()];
  return ids.map(instanceId => {
    const provider = providers.get(instanceId);
    const account = managed ? quotas[instanceId] : provider?.usageLimits;
    const driver = account?.driver ?? provider?.driver, agy = isAntigravity(driver);
    const status = provider?.enabled === false ? "disabled" : account?.status ??
      (provider?.proxy || driver === "magpie" ? "proxy" : provider?.authStatus);
    const label = account?.label ?? provider?.displayName ?? instanceId;
    const group = agy ? "Antigravity" : driver === "codex" ? "Codex" : driver ?? label;
    const base = { instanceId, label, group, brand: agy ? "antigravity" : driver, status };
    if (restrictedQuota.includes(status)) return { ...base, other: true };
    const windows = instanceWindows(frame?.config, instanceId, frame?.custom ?? [], !managed);
    const pools = overviewPools(account, windows, agy, now);
    const readings = pools.flatMap(pool => [pool.five, pool.week]).filter(Boolean);
    const refreshable = managed && supportsQuotaProbe(driver);
    const hasCredits = account?.creditsBalance != null || account?.resetCredits != null;
    if (provider?.needsUsageAccess && !windows.length && !hasQuota(account)) {
      return { ...base, status: "needsUsageAccess", pools: [], refreshable: false };
    }
    const checkedAt = (readings.length || hasCredits) ?
      account?.checkedAt ?? readings.find(item => item.checkedAt)?.checkedAt : undefined;
    if (!readings.length && !refreshable && !hasCredits) return { ...base, status: status ?? "noSource", other: true };
    return { ...base, pools, checkedAt, plan: account?.plan, creditsBalance: account?.creditsBalance,
      resetCredits: account?.resetCredits, resetCreditExpiries: account?.resetCreditExpiries,
      status: status ?? "ready", refreshable, quotaScope: account?.quotaScope,
      ...(managed && agy && account?.menuScope && { menuScope: account.menuScope }),
      ...(managed && agy && account?.wakeup && { wakeup: account.wakeup }),
      stale: !!account?.stale || readings.some(item => item.stale), refreshFailed: quotaReadFailed(account, driver),
      refreshing: !!account?.refreshing || status === "loading",
      needsRefresh: refreshable && (status !== "ready" || account.stale || account.needsResetCardRead || account.needsCreditsRead ||
        !Number.isFinite(Date.parse(checkedAt)) || quotaFreshUntil(account) <= now) };
  });
}

export function subscriptionView(frame, selection, managed = false, selectedPool) {
  const id = selection?.instanceId, model = selection?.model, account = frame?.quotas?.[id];
  const provider = frame?.config?.providers?.find(item => item.instanceId === id);
  const label = account?.label ?? provider?.displayName ?? id;
  const proxy = provider?.proxy || provider?.driver === "magpie";
  const status = provider?.enabled === false ? "disabled" : managed ? account?.status ?? (proxy ? "proxy" : frame?.quotaState) :
    proxy ? "proxy" : provider?.authStatus ?? account?.status;
  const needsReading = managed && isAntigravity(account?.driver ?? provider?.driver) &&
    ["idle", "loading", "failed", "unavailable", "noSource", "reconnecting"].includes(status);
  if (!id || (managed && !account) || restrictedQuota.includes(status) || status === "pendingVerification") {
    return { account: status === "disabled" ? undefined : account, label, status: needsReading ? "pendingVerification" : status, windows: [] };
  }
  const preferred = agyPool(model);
  let pools = account?.pools;
  const agy = isAntigravity(account?.driver ?? provider?.driver);
  if (agy && pools?.default && !pools.gemini && !pools["claude-gpt"]) {
    // Native T3 limits keep both model groups in a single array. Older cached frames do too.
    const grouped = {};
    for (const item of pools.default.windows) {
      const ids = windowPools(item);
      for (const id of ids.length ? ids : ["default"]) {
        const bucket = grouped[id] ??= { windows: [] };
        bucket.windows.push(item);
      }
    }
    pools = grouped;
  }
  const dual = pools?.gemini && pools?.["claude-gpt"];
  const poolKey = dual && selectedPool ? selectedPool : preferred;
  const pool = pools?.[poolKey] ?? pools?.default ?? (!agy ? pools?.gemini ?? pools?.["claude-gpt"] : undefined);
  const otherPool = dual ? pools[poolKey === "gemini" ? "claude-gpt" : "gemini"] : undefined;
  const own = (pool?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = instanceWindows(frame?.config, id, frame?.custom ?? [], !managed && !account).filter(item => {
    if (agy) {
      const bound = windowPools(item);
      if (bound.length) return bound.includes(poolKey);
      if (item.supplemental) return false;
    }
    return (!selectedPool || selectedPool === preferred) && (!item.modelIds?.length || item.modelIds.includes(model));
  });
  const windows = [], kinds = new Set();
  for (const item of [...own, ...external]) {
    const kind = windowKind(item);
    if (kind && kinds.has(kind)) continue;
    if (kind) kinds.add(kind);
    windows.push({ ...item, remainingPercent: item.remainingPercent ?? 100 - item.usedPercent });
  }
  const balance = account ?? (!managed && provider?.usageLimits?.resetCredits != null ? provider.usageLimits : undefined);
  let displayStatus = status;
  if (!windows.length && balance?.creditsBalance == null && balance?.resetCredits == null) {
    if (provider?.needsUsageAccess) displayStatus = "needsUsageAccess";
    else if (needsReading) displayStatus = "pendingVerification";
  }
  return { account: balance, label, status: displayStatus, pool, poolKey, otherPool, windows,
    five: windows.find(item => windowKind(item) === "five"), week: windows.find(item => windowKind(item) === "week") };
}
