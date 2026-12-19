import { isRunning } from "./native-actions.mjs";
import { timeMs } from "./metrics.mjs";
import { splitKey } from "./selectors.js";

export const RECOVERY_MAX_BATCH = 20;
export const RECOVERY_MAX_PROMPT = 1000;
export const RECOVERY_WAVE_GAP_MS = 120000;
export const RECOVERY_WAVE_SPAN_MS = 600000;
export const RECOVERY_RECENT_MS = 86400000;

const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);
const toolItemTypes = new Set(["command_execution", "mcp_tool_call", "dynamic_tool"]);

function cleanErrorText(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/gu, " ").trim();
  if (!cleaned) return null;
  const chars = [...cleaned];
  return chars.length > 120 ? chars.slice(0, 120).join("") + "…" : cleaned;
}

function providerName(instanceId, providers = []) {
  if (!instanceId) return "";
  const provider = providers.find(item => item?.instanceId === instanceId);
  const label = typeof provider?.displayName === "string" ? provider.displayName.trim() : "";
  if (label && !label.includes("@")) return label;
  return typeof instanceId === "string" && !instanceId.includes("@") ? instanceId : "";
}

export function recoveryPresets(lang = "zh") {
  if (lang === "en") {
    return {
      safe: {
        id: "safe",
        label: "Safe resume",
        text: "The previous run stopped due to an error. First check existing progress and any external receipts to avoid duplicating committed or irreversible actions, then continue the remaining steps."
      },
      short: {
        id: "short",
        label: "Quick continue",
        text: "Continue"
      },
      custom: {
        id: "custom",
        label: "Custom"
      }
    };
  }
  return {
    safe: {
      id: "safe",
      label: "安全续跑",
      text: "上一轮因运行异常中断。请先核对已有进展与外部回执，避免重复执行已提交或不可逆操作，再继续完成剩余步骤。"
    },
    short: {
      id: "short",
      label: "简短继续",
      text: "继续吧"
    },
    custom: {
      id: "custom",
      label: "自定义"
    }
  };
}

function needsUserAction(thread) {
  return thread.needsUserAction === true || thread.pendingBackgroundTasks?.some(task => task.needsUserAction === true);
}

export function hasPendingRequest({ thread, runtimeRequests, providerThreads }) {
  // Detail snapshots keep background work on the provider thread, unlike shell rows.
  return Boolean(thread.pendingRuntimeRequest) || needsUserAction(thread) ||
    (runtimeRequests ?? []).some(request => request?.status === "pending") ||
    (providerThreads ?? []).some(provider => (!thread.activeProviderThreadId || provider.id === thread.activeProviderThreadId) &&
      (!provider.appThreadId || provider.appThreadId === thread.id) && needsUserAction(provider));
}

export function recoveryCandidates(threads, environmentId, { now = Date.now(), providers = [] } = {}) {
  const empty = { all: [], primary: [], earlier: [], wave: [], isBurst: false, waveAt: null, commonProvider: null };
  if (!environmentId || !threads) return empty;
  const map = threads instanceof Map ? threads : new Map(threads);
  const hidden = new Set();
  for (const [key, thread] of map) {
    const ref = splitKey(key);
    if (!ref || ref.environmentId !== environmentId || !thread) continue;
    const lineage = childKinds.has(thread.relationshipToParent);
    const delegated = thread.delegatedFrom;
    const owner = delegated && map.get(`${delegated.environmentId}:${delegated.threadId}`);
    if (lineage || (thread.relationshipToParent !== "fork" && owner && !owner.archivedAt && !owner.deletedAt)) {
      hidden.add(key);
    }
  }
  const all = [];
  for (const [key, thread] of map) {
    const ref = splitKey(key);
    if (!ref || ref.environmentId !== environmentId || !thread?.id || hidden.has(key)) continue;
    if (thread.delegatedFrom?.environmentId && thread.delegatedFrom.environmentId !== environmentId) continue;
    if (thread.archivedAt || thread.deletedAt || thread.settledAt || timeMs(thread.snoozedUntil) > now) continue;
    if (isRunning(thread) || thread.status !== "failed" || thread.pendingRuntimeRequest || needsUserAction(thread)) continue;
    if (typeof thread.latestRunId !== "string" || !thread.latestRunId) continue;
    const completedAt = timeMs(thread.latestRunCompletedAt);
    const updatedAt = timeMs(thread.updatedAt);
    const failedAt = Number.isFinite(completedAt) ? completedAt : Number.isFinite(updatedAt) ? updatedAt : 0;
    const visitedAt = timeMs(thread.lastVisitedAt);
    const viewed = Number.isFinite(visitedAt) && Number.isFinite(completedAt) && visitedAt >= completedAt;
    const hasActiveChild = Boolean(thread.completionHeld || thread.blockedOnThreadWait || thread.waitingChildIds?.length);
    const providerInstanceId = thread.providerInstanceId || null;
    all.push({
      key,
      token: `${key}:${thread.latestRunId}`,
      threadId: thread.id,
      expectedRunId: thread.latestRunId,
      title: thread.title?.trim() || thread.id,
      providerInstanceId,
      providerLabel: providerName(providerInstanceId, providers),
      model: thread.model || null,
      failedAt,
      viewed,
      hasActiveChild,
      inWave: false,
      defaultChecked: false
    });
  }
  if (!all.length) return empty;
  all.sort((a, b) => b.failedAt - a.failedAt || (a.threadId < b.threadId ? -1 : Number(a.threadId !== b.threadId)));
  const wave = [all[0]];
  const newestAt = all[0].failedAt;
  if (newestAt > 0) {
    for (let index = 1; index < all.length; index++) {
      const item = all[index];
      const previous = wave[wave.length - 1];
      if (item.failedAt > 0 && previous.failedAt - item.failedAt <= RECOVERY_WAVE_GAP_MS &&
          newestAt - item.failedAt <= RECOVERY_WAVE_SPAN_MS) {
        wave.push(item);
      } else {
        break;
      }
    }
  }
  const isBurst = wave.length >= 2;
  let primary, earlier;
  if (isBurst) {
    primary = wave;
    earlier = all.slice(wave.length);
    for (const item of primary) {
      item.inWave = true;
      item.defaultChecked = !item.viewed && !item.hasActiveChild;
    }
  } else {
    const recent = all.filter(item => item.failedAt > 0 && now - item.failedAt <= RECOVERY_RECENT_MS);
    const older = all.filter(item => !(item.failedAt > 0 && now - item.failedAt <= RECOVERY_RECENT_MS));
    if (recent.length) {
      primary = recent;
      earlier = older;
      for (const item of primary) item.defaultChecked = !item.viewed && !item.hasActiveChild;
    } else {
      primary = all;
      earlier = [];
    }
  }
  const distinctProviders = new Set(primary.map(item => item.providerLabel).filter(Boolean));
  const commonProvider = distinctProviders.size === 1 ? [...distinctProviders][0] : null;
  return { all, primary, earlier, wave: isBurst ? wave : [], isBurst, waveAt: isBurst ? primary[0].failedAt : null, commonProvider };
}

export function inspectFailureDetail(snapshot, threadId, expectedRunId) {
  const projection = snapshot?.projection, thread = projection?.thread;
  if (!projection || !thread || (threadId && thread.id !== threadId)) return null;
  const runs = Array.isArray(projection.runs) ? projection.runs.filter(run => run && (!run.threadId || run.threadId === thread.id)) : [];
  const latestRun = runs.length ? runs.reduce((best, item) => ((item.ordinal ?? 0) >= (best.ordinal ?? 0) ? item : best), runs[0]) : null;
  const runId = expectedRunId ?? thread.latestRunId ?? latestRun?.id ?? null;
  if (!runId) return null;
  const run = runs.find(item => item.id === runId) ?? null;
  if (run ? run.status !== "failed" : thread.status !== "failed") return null;
  const seen = new Set(), items = [];
  for (const entry of [...(projection.turnItems ?? []), ...(projection.visibleTurnItems ?? [])]) {
    const item = entry?.item ?? entry;
    if (!item || typeof item !== "object") continue;
    if (item.threadId && item.threadId !== thread.id) continue;
    if (item.runId !== runId) continue;
    if (item.id && seen.has(item.id)) continue;
    if (item.id) seen.add(item.id);
    items.push(item);
  }
  let hasFileChange = false, hasCommandOrTool = false, error = null, errorOrdinal = -Infinity;
  for (const item of items) {
    if (item.type === "file_change") hasFileChange = true;
    else if (toolItemTypes.has(item.type)) hasCommandOrTool = true;
    else if (item.type === "error") {
      const ordinal = Number.isFinite(item.ordinal) ? item.ordinal : errorOrdinal + 1;
      const text = cleanErrorText(item.failure?.message ?? item.message ?? item.title);
      if (text && ordinal >= errorOrdinal) {
        error = text;
        errorOrdinal = ordinal;
      }
    }
  }
  if (!error) error = cleanErrorText(run?.failure?.message ?? run?.error ?? null);
  return { runId, error, hasFileChange, hasCommandOrTool, hasPendingRequest: hasPendingRequest(projection) };
}
