const hour = 3600000;
const day = 24 * hour;
const iso = instant => new Date(instant).toISOString();
const date = instant => iso(instant).slice(0, 10);
const count = value => Number.isSafeInteger(value) && value >= 0;

export function rollingQueries(hours, end) {
  const start = end - hours * hour;
  const hourly = (from, to) => ({
    sinceDay: date(from), untilDay: date(to - 1), timeZone: "UTC", resolution: "hour",
    sinceTime: iso(from), untilTime: iso(to), provisional: true
  });
  if (hours === 5) return [hourly(start, end)];
  if (hours !== 168) throw new RangeError("仅支持 5h 和 168h 窗口");
  const first = Math.ceil(start / day) * day, last = Math.floor(end / day) * day;
  const queries = [];
  if (start < first) queries.push(hourly(start, first));
  queries.push({ sinceDay: date(first), untilDay: date(last - 1), timeZone: "UTC", resolution: "day", provisional: true });
  if (last < end) queries.push(hourly(last, end));
  return queries;
}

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

const zeroTotals = { uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 };

export function summarizeUsage(responses, driver) {
  if (!responses.length || responses.some(value => !Array.isArray(value?.sources) || !Array.isArray(value.buckets))) {
    return { state: "failed" };
  }
  const sources = responses.flatMap(value => value.sources.filter(source => source.fingerprint?.provider === driver));
  if (!sources.length || sources.every(source => source.status === "missing")) return { state: "missing" };
  if (sources.every(source => source.status === "failed")) return { state: "failed" };
  const complete = responses.every(value => {
    const matches = value.sources.filter(source => source.fingerprint?.provider === driver);
    return matches.some(source => source.status === "ok") && !matches.some(source => ["partial", "failed"].includes(source.status));
  });
  const buckets = responses.flatMap(value => value.buckets.filter(bucket => bucket.provider === driver).map(bucket => bucket.totals));
  const totals = tokenBreakdown(buckets.length ? buckets : [zeroTotals]);
  if (totals?.total == null) return { state: "partial" };
  return { state: complete ? (sources.some(source => source.refreshing) ? "cached" : "ok") : "partial",
    totals, driver, readAt: responses.map(value => value.readAt).filter(Boolean).sort()[0] };
}

export function createUsageReader(query, changed = () => {}, now = Date.now) {
  const cache = new Map();
  return async (driver, keys = ["five", "week"]) => {
    const end = now();
    async function load(key) {
      const id = `${driver}:${key}`;
      const current = cache.get(id);
      if (current && (current.pending || end - current.end < 60000)) return current.pending ?? current.value;
      const entry = { end };
      cache.set(id, entry);
      const queries = rollingQueries(key === "week" ? 168 : 5, end);
      const read = async exact => {
        const replies = await Promise.all(queries.map(input => query(exact ? { ...input, provisional: false, awaitRefresh: true } : input)));
        return { ...summarizeUsage(replies, driver), end: iso(end) };
      };
      entry.pending = read(false).catch(() => ({ state: "failed" })).then(value => {
        entry.value = value;
        entry.pending = null;
        if (value.state === "cached") {
          void read(true).then(fresh => { entry.value = fresh; changed(); }, () => {});
        }
        return value;
      });
      return entry.pending;
    }
    return Object.fromEntries(await Promise.all(keys.map(async key => [key, await load(key)])));
  };
}

export function windowKind(item) {
  if (item.kind === "weekly" || item.windowDurationMins === 10080) return "week";
  if (item.windowDurationMins === 300 || (item.kind === "session" && /5\s*(?:h|hour|小时)/i.test(`${item.id} ${item.label}`))) return "five";
  return null;
}

export function missingWindows(provider, windows) {
  if (!provider?.driver || (provider.usageLimits?.unavailable && provider.usageLimits.unavailable.reason !== "unsupported")) return [];
  return ["five", "week"].filter(key => !windows.some(item => windowKind(item) === key));
}

export function displayWindow(key, windows, local, flags) {
  const limit = windows.find(item => windowKind(item) === key);
  const label = key === "week" ? "周" : "5h";
  const percent = used => flags.quotaMode === "used" ? used : Math.max(0, 100 - used);
  if (limit) return { ...limit, label, percent: percent(limit.usedPercent) };
  const sample = local?.[key];
  if (!["ok", "cached"].includes(sample?.state)) return null;
  const used = sample.totals.total, budget = key === "week" ? flags.weekBudget : flags.fiveBudget;
  if (!budget) return { label: key === "week" ? "7d" : "5h", tokens: used, source: "本地用量", sample };
  const usedPercent = used * 100 / budget;
  return { label, usedPercent, percent: percent(usedPercent), tokens: used, budget, source: "本地预算", sample };
}
