export const compact = value => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}k` : String(value);

const creditNumber = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

export function formatCredits(balance) {
  return balance > 0 && balance < 0.01 ? "<0.01" : creditNumber.format(balance);
}

export function compactDuration(milliseconds) {
  if (milliseconds < 60000) return `${milliseconds / 1000} s`;
  const minutes = Number((milliseconds / 60000).toFixed(1));
  return minutes < 60 ? `${minutes} min` : `${Number((milliseconds / 3600000).toFixed(1))} h`;
}

const count = value => Number.isSafeInteger(value) && value >= 0;

export function tokenBreakdown(values) {
  if (!values.length) return null;
  let input = 0, cached = 0, written = 0, uncached = 0, output = 0;
  let knowWrites = true, knowUncached = true, knowOutput = true;
  for (const value of values) {
    if (!count(value?.cachedInputTokens)) return null;
    const parts = count(value.uncachedInputTokens) && count(value.cacheCreationTokens);
    const denominator = parts ? value.uncachedInputTokens + value.cachedInputTokens + value.cacheCreationTokens : value.inputTokens;
    if (!count(denominator) || value.cachedInputTokens > denominator) return null;
    input += denominator;
    cached += value.cachedInputTokens;
    knowWrites &&= count(value.cacheCreationTokens);
    knowUncached &&= parts;
    knowOutput &&= count(value.outputTokens);
    if (knowWrites) written += value.cacheCreationTokens;
    if (knowUncached) uncached += value.uncachedInputTokens;
    if (knowOutput) output += value.outputTokens;
  }
  return { input, cached, written: knowWrites ? written : null, uncached: knowUncached ? uncached : null,
    output: knowOutput ? output : null, total: knowOutput ? input + output : null, cacheRate: input ? 100 * cached / input : null };
}

export function windowKind(item) {
  if (["week", "weekly"].includes(item.kind) || item.windowDurationMins === 10080) return "week";
  if (item.kind === "five" || item.windowDurationMins === 300 || (item.kind === "session" && /5\s*(?:h|hour|小时)/i.test(`${item.id} ${item.label}`))) return "five";
  return null;
}

export function observed(at, stale) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  if (!Number.isFinite(minutes)) return stale ? "上次读数" : "";
  const stamp = minutes ? `${minutes} 分钟前更新` : "刚刚更新";
  return stale ? `上次读数 · ${stamp}` : stamp;
}

export function resetTime(at, now) {
  const reset = new Date(at ?? NaN).getTime();
  const minutes = Math.ceil((reset - now) / 60000);
  if (!Number.isFinite(minutes) || reset <= 0) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}d` : ""}${hours ? `${hours}h` : ""}${days || !(minutes % 60) ? "" : `${minutes % 60}m`}`;
}

function localTime(at, now, date) {
  const value = new Date(at), today = new Date(now);
  const clock = `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
  return date || value.toDateString() !== today.toDateString() ? `${value.getMonth() + 1}月${value.getDate()}日 ${clock}` : clock;
}

export function quotaPace(window, now, quotaMode = "remaining", stale = false, checkedAt = window.checkedAt) {
  const resetAt = new Date(window.resetsAt ?? NaN).getTime();
  if (!Number.isFinite(resetAt) || resetAt <= 0) return { text: "" };
  const kind = windowKind(window);
  const reset = `重置于 ${localTime(resetAt, now, kind === "week")}`;
  const mins = window.windowDurationMins;
  const durationMs = (Number.isFinite(mins) && mins > 0 ? mins : { week: 10080, five: 300 }[kind]) * 60000;
  const remainingMs = resetAt - now, elapsedMs = durationMs - remainingMs;
  const elapsedRatio = elapsedMs / durationMs;
  const used = quotaMode === "used";
  const progress = 100 * (used ? elapsedRatio : 1 - elapsedRatio);
  const tick = elapsedRatio >= 0 && elapsedRatio <= 1 ?
    { position: progress, title: `本周期时间${used ? "已过" : "剩余"} ${Math.round(progress)}%` } : undefined;
  const result = { text: reset, tick };
  const percent = window.usedPercent ?? 100 - window.remainingPercent;
  const remaining = window.remainingPercent ?? 100 - percent;
  const startAt = resetAt - durationMs;
  const sampledAt = Math.min(now, checkedAt == null ? now : new Date(checkedAt).getTime());
  if (stale || remainingMs <= 0 || !Number.isFinite(sampledAt) || sampledAt < startAt) return result;
  if (percent >= 100 || remaining <= 0) {
    return { ...result, text: `${reset} · 本周期额度已用尽`, tone: "critical" };
  }
  if (!Number.isFinite(durationMs) || !Number.isFinite(percent)) return result;
  const forecastFrom = startAt + durationMs * 0.05;
  if (sampledAt < forecastFrom) {
    const note = now < forecastFrom ? `观察至 ${localTime(forecastFrom, now)}` : "等待读数更新";
    return { ...result, text: `${reset} · ${note}` };
  }
  const observedMs = sampledAt - startAt;
  const projectedUsed = percent * (durationMs / observedMs);
  if (projectedUsed >= 100) {
    const exhaustAt = startAt + observedMs * (100 / percent);
    const tone = exhaustAt - now < durationMs * 0.1 || remaining <= 5 ? "critical" : "low";
    return { ...result, text: `${reset} · 按此速度，预计 ${localTime(exhaustAt, now)} 用完`, tone };
  }
  const prediction = percent === 0 ? "节奏充裕" : `预计本周期用不完，重置时约余 ${Math.round(100 - projectedUsed)}%`;
  return { ...result, text: `${reset} · ${prediction}` };
}
