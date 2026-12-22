const widgetProviders = new Set(["codex", "antigravity"]);

// T3 allows custom aliases. Project only known, exact model or service labels.
// A service label such as codex-auto-review does not identify a backend model.
const models = new Set([
  "codex-auto-review", "deepseek-flash", "deepseek-v4.1-flash-1214",
  "o3", "o4-mini", "gpt-4o", "gpt-4.1", "gpt-5", "gpt-5-mini", "gpt-5-codex",
  "gpt-5.1", "gpt-5.1-codex", "gpt-5.1-codex-mini", "gpt-5.1-codex-max", "gpt-5.2", "gpt-5.2-codex",
  "gpt-5.3-codex", "gpt-5.3-codex-spark", "gpt-5.4", "gpt-5.4-mini", "gpt-5.5", "gpt-5.6-sol", "gpt-5.6-terra",
  "gpt-6", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-astra", "gpt-6-luna", "gpt-6.3-astra", "gpt-oss-120b-medium",
  "claude-haiku-4-5", "claude-sonnet-4", "claude-sonnet-4-5", "claude-sonnet-4-6", "claude-sonnet-4-6-thinking",
  "claude-opus-4", "claude-opus-4-5", "claude-opus-4-6", "claude-opus-4-6-thinking", "claude-opus-5-5",
  "gemini-2.5-flash", "gemini-2.5-pro", "gemini-3-pro", "gemini-3-pro-preview", "gemini-3-flash", "gemini-3-flash-preview",
  "gemini-3.1-pro", "gemini-3.1-pro-high", "gemini-3.1-pro-low", "gemini-3.1-pro-preview", "gemini-3.1-flash-lite",
  "gemini-4-argon", "gemini-4-carbon", "gemini-4-helium", "gemini-4-hydrogen", "gemini-4-neon",
  ...["3.5", "3.6", "3.7", "3.8"].flatMap(version =>
    ["", "-extra-low", "-low", "-medium", "-high", "-tiered"].map(level => `gemini-${version}-flash${level}`))
]);

export function publicModel(provider, model) {
  const name = model.startsWith(provider + "/") ? model.slice(provider.length + 1) : model;
  return models.has(name) ? name : "其他";
}

const count = value => Number.isSafeInteger(value) && value >= 0;
const text = value => typeof value === "string" && value.trim() !== "";

function check(valid) {
  if (!valid) throw new Error("Invalid T3 usage summary");
}

function seconds(value) {
  check(text(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value));
  const ms = Date.parse(value);
  check(Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value.slice(0, 19)));
  return ms / 1000;
}

function sourcesFor(response, selected) {
  const paths = new Map([...selected].map(provider => [provider, new Map()]));
  const issues = new Set();
  for (const source of response.sources) {
    const fingerprint = source?.fingerprint;
    check(text(fingerprint?.provider));
    const index = paths.get(fingerprint.provider);
    if (!index) continue;
    const { resolvedHomePath: path, physicalSourceId, hostId, volumeId } = fingerprint;
    check(text(path) && (physicalSourceId === undefined || text(physicalSourceId)));
    check(["ok", "partial", "missing", "failed"].includes(source.status) &&
      count(source.scannedFiles) && count(source.skippedFiles) && count(source.malformedRecords));
    if (source.status !== "ok") issues.add(source.status);
    if (source.refreshing) issues.add("refreshing");
    if (source.skippedFiles) issues.add("skipped");
    if (source.malformedRecords) issues.add("malformed");
    // 0.1.17 resolves real paths before scanning. On macOS volumeId is dev:ino
    // for this directory, not just a disk ID. An unavailable stat yields "".
    const id = physicalSourceId ? `physical:${physicalSourceId}` :
      text(hostId) && text(volumeId) && /^\d+:\d+$/.test(volumeId) ? `inode:${volumeId}:${hostId}` : `path:${path}`;
    check(!index.has(path) || index.get(path) === id);
    index.set(path, id);
  }
  for (const request of response.accessRequests ?? []) {
    check(text(request?.provider));
    if (selected.has(request.provider)) issues.add("access");
  }
  for (const index of paths.values()) if (!index.size) issues.add("missing");
  return { paths, issues };
}

function usageOf(bucket) {
  const { totals, costUsd, costSource, records, unpricedRecords: unpriced } = bucket;
  const { uncachedInputTokens: uncached, cachedInputTokens: cached, cacheCreationTokens: created,
    outputTokens: output, reasoningTokens: reasoning } = totals ?? {};
  check([uncached, cached, created, output, reasoning, records, unpriced].every(count) &&
    records > 0 && unpriced <= records && reasoning <= output);
  check(Number.isFinite(costUsd) && costUsd >= 0 &&
    ["modelPriced", "providerReported", "unpriced"].includes(costSource) &&
    (costSource === "unpriced" ? unpriced === records && costUsd === 0 : unpriced < records));
  // v6 already includes reasoning in output and sums only priced records in costUsd.
  const input = uncached + cached + created;
  return { input, cached, created, output, records, unpriced, ...(unpriced < records ? { costUSD: costUsd } : {}) };
}

export function aggregateUsage(response, { day, timeZone, providers, excluded = [] }) {
  check(response?.contractVersion === 6 && !response.notModified && response.modelFilter === undefined &&
    response.sinceDay === day && response.untilDay === day && response.timeZone === timeZone &&
    Array.isArray(response.buckets) && Array.isArray(response.sources) &&
    (response.accessRequests === undefined || Array.isArray(response.accessRequests)) &&
    ["fresh", "cached", "unavailable"].includes(response.pricing?.status));
  check(text(day) && /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day) && text(timeZone) && /^[a-z]/i.test(timeZone));
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    throw new Error("Invalid usage time zone");
  }
  check([providers, excluded].every(list => Array.isArray(list) && list.every(key => widgetProviders.has(key))));
  const readAt = seconds(response.readAt);
  const selected = new Set(providers.filter(key => !excluded.includes(key)));
  const coverage = sourcesFor(response, selected);
  const seen = new Map(), rows = new Map();
  const { issues } = coverage;
  let hourly;
  for (const bucket of response.buckets) {
    check(text(bucket?.provider));
    const { provider, model, sourcePath, hourStart } = bucket;
    if (!selected.has(provider)) continue;
    check(bucket.day === day && text(model) && (sourcePath === undefined || text(sourcePath)));
    hourly ??= hourStart !== undefined;
    check(hourly === (hourStart !== undefined));
    const paths = coverage.paths.get(provider);
    const source = sourcePath === undefined && paths.size === 1 ? paths.values().next().value : paths.get(sourcePath);
    if (!source) issues.add("unmapped");

    // Deduplicate before redacting: unrelated private aliases must still add up.
    const key = JSON.stringify([provider, model, hourly ? seconds(hourStart) : null]);
    const sources = seen.get(key) ?? new Map();
    seen.set(key, sources);
    const id = source ?? (sourcePath ? `path:${sourcePath}` : null);
    // A pathless total cannot safely be added to per-directory buckets.
    if (sources.size) check(sources.has(null) === (id === null));
    const usage = usageOf(bucket);
    const signature = JSON.stringify(usage);
    if (sources.has(id)) {
      check(sources.get(id) === signature);
      continue;
    }
    sources.set(id, signature);
    // T3 may qualify a public model with its own provider, e.g. codex/gpt-5.4.
    const label = publicModel(provider, model);
    const group = `${provider}:${label}`;
    const row = rows.get(group) ?? { provider, model: label };
    for (const [field, value] of Object.entries(usage)) {
      row[field] = (row[field] ?? 0) + value;
      check(field === "costUSD" ? Number.isFinite(row[field]) : count(row[field]));
    }
    check(count(row.input + row.output));
    rows.set(group, row);
  }
  if (!rows.size && (issues.size || !selected.size)) throw new Error("Incomplete T3 usage scan");
  if (response.pricing.status === "unavailable") issues.add("pricing");
  return { day, timeZone, readAt, partial: issues.size > 0 || excluded.length > 0,
    ...(issues.size && { issues: [...issues].sort() }), excluded: [...new Set(excluded)],
    rows: [...rows.values()].sort((a, b) => (b.input + b.output) - (a.input + a.output)) };
}
