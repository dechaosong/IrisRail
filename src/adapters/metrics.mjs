import { tokenBreakdown, windowKind } from "./usage.mjs";
import { isAntigravity } from "./quota-cache.mjs";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function timeMs(value) {
  return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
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

function compactThreshold(value, maxTokens) {
  if (!Number.isFinite(value) || value <= 0) return null;
  const percent = value <= 1 ? value * 100 : value <= 100 ? value : maxTokens ? value * 100 / maxTokens : NaN;
  return percent <= 100 ? percent : null;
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
    streamTokens: count(latestTurn.tokenUsage?.outputTokens), sampleAt: latestTurn.tokenUsage?.updatedAt, reportAt: latestTurn.turnTokenUsage?.updatedAt
  };
  const reports = turns.filter(item => !item.promptDropped && item.turnTokenUsage?.usageScope === "main_agent" &&
    item.turnTokenUsage?.usageStatus === "complete").map(item => item.turnTokenUsage);
  const breakdown = tokenBreakdown(reports) ?? (!compacted && usage ? tokenBreakdown([usage]) : null);
  const tpsHistory = (projection.providerTurns ?? []).flatMap(item => {
    const report = item.turnTokenUsage, outputTokens = count(report?.outputTokens);
    const seconds = (timeMs(item.completedAt) - timeMs(item.startedAt)) / 1000;
    return !item.promptDropped && report?.usageScope === "main_agent" && report.usageStatus === "complete" &&
      outputTokens > 0 && seconds > 0 ?
      [{ ordinal: item.ordinal, value: outputTokens / seconds, outputTokens, completedAt: item.completedAt }] : [];
  }).sort((a, b) => timeMs(a.completedAt) - timeMs(b.completedAt) || (a.ordinal ?? 0) - (b.ordinal ?? 0)).slice(-12);
  const peakTps = tpsHistory.length ? Math.max(...tpsHistory.map(item => item.value)) : null;
  const avgTps = tpsHistory.length ? tpsHistory.reduce((sum, item) => sum + item.value, 0) / tpsHistory.length : null;
  return { context, turn, breakdown, tpsHistory, peakTps, avgTps };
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

export function textTokenEstimate(text) {
  let tokens = 0;
  for (const char of text) {
    if (/\s/u.test(char)) continue;
    tokens += /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char) ? 0.6 : 0.26;
  }
  return tokens;
}

export function createTextTpsMeter() {
  let previous, samples = [];
  function reset() { previous = undefined; samples = []; }
  return { reset, sample(tokens, at, official = false) {
    const oldest = at - 2000;
    samples = samples.filter(sample => sample.at > oldest);
    if (official || (previous && tokens < previous.tokens)) reset();
    if (previous && tokens > previous.tokens) samples.push({ at, from: previous.at, delta: tokens - previous.tokens });
    previous = { at, tokens };
    if (!samples.length) return null;
    const seconds = (at - Math.max(oldest, samples[0].from)) / 1000;
    return seconds > 0 ? { value: samples.reduce((sum, sample) => sum + sample.delta, 0) / seconds, estimated: true } : null;
  } };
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

export function subscriptionView(frame, selection, managed = false, selectedPool) {
  const id = selection?.instanceId, model = selection?.model, account = frame?.quotas?.[id];
  const provider = frame?.config?.providers?.find(item => item.instanceId === id);
  const label = account?.label ?? provider?.displayName ?? id;
  const proxy = provider?.proxy || provider?.driver === "magpie";
  const status = managed ? account?.status ?? (proxy ? "proxy" : frame?.quotaState) : proxy ? "proxy" : account?.status;
  const needsReading = managed && isAntigravity(account?.driver ?? provider?.driver) &&
    ["idle", "loading", "failed", "unavailable", "noSource", "reconnecting"].includes(status);
  if (!id || (managed && !account) || ["proxy", "unverified", "pendingVerification", "externalUsage", "unauthenticated", "interactionRequired"].includes(status)) {
    return { account, label, status: needsReading ? "pendingVerification" : status, windows: [] };
  }
  const preferred = /^(?:claude|gpt)/i.test(model ?? "") ? "claude-gpt" : "gemini";
  const pools = account?.pools;
  const dual = pools?.gemini && pools?.["claude-gpt"];
  const poolKey = dual && selectedPool ? selectedPool : preferred;
  const pool = pools?.[poolKey] ?? pools?.default ?? pools?.gemini ?? pools?.["claude-gpt"];
  const otherPool = dual ? pools[poolKey === "gemini" ? "claude-gpt" : "gemini"] : undefined;
  const own = (pool?.windows ?? []).filter(item => !item.modelIds?.length || item.modelIds.includes(model));
  const external = selectedPool && selectedPool !== preferred ? [] : quotaWindows(frame?.config, id, model, frame?.custom, !managed && !account);
  const windows = [], kinds = new Set();
  for (const item of [...own, ...external]) {
    const kind = windowKind(item);
    if (kind && kinds.has(kind)) continue;
    if (kind) kinds.add(kind);
    windows.push({ ...item, remainingPercent: item.remainingPercent ?? 100 - item.usedPercent });
  }
  return { account, label, status: needsReading && !windows.length ? "pendingVerification" : status, pool, poolKey, otherPool, windows,
    five: windows.find(item => windowKind(item) === "five"), week: windows.find(item => windowKind(item) === "week") };
}
