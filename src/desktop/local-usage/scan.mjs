import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { readCodex, readMagpie, reconcileCodex } from "./codex.mjs";
import { readAntigravity, reconcileAntigravity } from "./antigravity.mjs";
import { publicModel } from "../widget-usage.mjs";

const fields = ["input", "output", "cached", "created", "reasoning"];
const sort = (a, b) => b.input + b.output - a.input - a.output || a.model.localeCompare(b.model);
const total = r => r.input + r.output;
const empty = () => ({ records:0, input:0, output:0, cached:0, created:0, reasoning:0,
  inferred:0, conflicts:0, unknown:0, unpriced:0 });
function add(row, r) {
  for (const k of fields) {
    row[k] += r[k];
    if (!Number.isSafeInteger(row[k])) throw Error("invalid_usage_total");
  }
  row.records++;
  row.unpriced++;
  if (r.conflict) row.conflicts += total(r);
  else if (!r.model) row.unknown += total(r);
  else if (r.inferred) row.inferred += total(r);
}

export function dayRange(lastDay, count) {
  const end = Date.parse(lastDay + "T00:00:00Z");
  if (!Number.isSafeInteger(count) || count < 1 || count > 31 ||
      !Number.isFinite(end) || new Date(end).toISOString().slice(0, 10) !== lastDay) throw Error("invalid_usage_range");
  return Array.from({ length:count }, (_, i) => new Date(end - (count - 1 - i) * 86400000).toISOString().slice(0, 10));
}

function checkKaboo(home, daily, providers, dayOf) {
  const file = join(home, ".local/share/kaboo/ingest-bucket-snapshot.json");
  const result = {};
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    for (const day of daily.keys()) result[day] = {};
    for (const [key, str] of Object.entries(data)) {
      if (key === "target") continue;
      const r = typeof str === "string" ? JSON.parse(str) : str;
      const source = r.source?.split("@")[0];
      const provider = source === "codex" ? source :
        ["antigravity","antigravity-acp","antigravity-cli"].includes(source) ? "antigravity" : null;
      if (!providers.includes(provider)) continue;
      const item = result[dayOf(Date.parse(r.bucketStart))];
      if (!item) continue;
      const parts = ["inputTokens","outputTokens","cachedInputTokens","cacheCreationInputTokens","reasoningOutputTokens"]
        .map(k => r[k] ?? 0);
      if (!parts.every(n => Number.isSafeInteger(n) && n >= 0)) return;
      item[provider] = parts.reduce((n, part) => n + part, item[provider] ?? 0);
    }
    return { days:result, updatedAt:statSync(file).mtimeMs };
  } catch { return; }
}

// This object lives in a disposable worker. Cache only projected counters, IDs
// and model metadata, never raw lines, prompt bytes or account details.
export function createUsageScanner(home = homedir()) {
  const cache = new Map();
  return async function scan({ lastDay, days, timeZone, codexHomes = [], agyDirs = [], providers,
    compare = false, excluded = [], includeDisabled = false }) {
    const dates = dayRange(lastDay, days);
    const first = Date.parse(dates[0]) - 36 * 3600000, last = Date.parse(lastDay) + 60 * 3600000;
    const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone, year:"numeric", month:"2-digit", day:"2-digit" });
    const dayOf = t => fmt.format(t);
    const daily = new Map(dates.map(day => [day, { day, ...empty(), byModel:new Map() }]));
    const inRange = t => t >= first && daily.has(dayOf(t));
    const issues = new Set(), seen = new Set(), visited = new Set();
    const counters = { codex:0, antigravity:0, magpie:0 };
    const native = [], gateway = [], agy = new Map();
    let hits = 0;
    const optionalGateway = provider => provider === "magpie" ? "gateway" : "unreadable";
    async function collect(path, provider, root) {
      try {
        const stat = statSync(path, { bigint:true });
        const wal = provider === "antigravity" && statSync(path + "-wal", { bigint:true, throwIfNoEntry:false });
        if (!stat.isFile() || (Number(stat.mtimeMs) < first && !(wal?.size && Number(wal.mtimeMs) >= first))) return;
        const id = provider + ":" + stat.dev + ":" + stat.ino;
        if (seen.has(id)) return;
        seen.add(id);
        const version = String(stat.size) + ":" + stat.mtimeNs + ":" + stat.ctimeNs + ":" + (wal?.mtimeNs ?? "") + ":" + (wal?.size ?? "") +
          (provider === "magpie" ? ":" + first + ":" + last : "");
        let data = cache.get(id);
        if (data?.version === version) hits++;
        else {
          const read = provider === "codex" ? readCodex : provider === "magpie" ? readMagpie : readAntigravity;
          data = { ...await read(path, first, last), version };
          if (!data.issues.length) cache.set(id, data);
        }
        counters[provider]++;
        for (const issue of data.issues) issues.add(issue);
        if (data.legacy?.some(inRange)) issues.add("legacy");
        if (provider === "antigravity") {
          if (!agy.has(root)) agy.set(root, []);
          for (const row of data.rows) agy.get(root).push(row);
        } else {
          const target = provider === "codex" ? native : gateway;
          for (const row of data.rows) if (row.time >= first) target.push(row);
        }
      } catch (error) {
        issues.add(path.endsWith(".zst") ? "compression" : optionalGateway(provider));
      }
    }
    async function walk(dir, provider, pattern, depth = 0) {
      if (visited.has(dir)) return true;
      visited.add(dir);
      let files;
      try { files = readdirSync(dir, { withFileTypes:true }); }
      catch (error) { if (error.code !== "ENOENT") issues.add(optionalGateway(provider)); return false; }
      for (const f of files) {
        const path = join(dir, f.name);
        if (f.isDirectory() && depth > 0) await walk(path, provider, pattern, depth - 1);
        else if (f.isFile() && pattern.test(f.name)) await collect(path, provider, dir);
      }
      return true;
    }
    if (providers.includes("codex")) {
      for (const dir of new Set(codexHomes)) {
        const pattern = /^rollout-.*\.jsonl(?:\.zst)?$/;
        const active = await walk(join(dir, "sessions"), "codex", pattern, 4);
        const archived = await walk(join(dir, "archived_sessions"), "codex", pattern);
        if (!active && !archived) issues.add("missing");
      }
      if (!codexHomes.length) issues.add("missing");
      if (compare) {
        const dir = join(home, ".config/magpie");
        await walk(dir, "magpie", /^usage\.jsonl$/);
        await walk(join(dir, "usage-archive"), "magpie", /^usage-.*\.jsonl\.gz$/);
      }
    }
    if (providers.includes("antigravity")) {
      let available = false;
      for (const dir of new Set(agyDirs)) {
        if (await walk(dir, "antigravity", /\.db$/)) available = true;
      }
      if (!available) issues.add("missing");
    }
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
    const allModels = new Map();
    function record(provider, r) {
      if (!inRange(r.time)) return;
      const day = daily.get(dayOf(r.time));
      const model = r.conflict ? "模型待确认" : !r.model ? "未知模型" : publicModel(provider, r.model);
      const key = provider + ":" + model;
      for (const map of [day.byModel, allModels]) {
        if (!map.has(key)) map.set(key, { provider, model, ...empty() });
        add(map.get(key), r);
      }
      add(day, r);
    }
    const cx = reconcileCodex(native, gateway, issues);
    const magpie = { available:counters.magpie > 0, matched:0, extra:0, tokens:0 };
    for (const row of cx.rows) {
      record("codex", row);
      if (row.matched && inRange(row.time)) magpie.matched++;
    }
    for (const row of cx.unmatched) if (inRange(row.time)) {
      magpie.extra++;
      magpie.tokens += total(row);
    }
    for (const row of reconcileAntigravity(agy, inRange, issues)) record("antigravity", row);
    const kaboo = compare && providers.length ? checkKaboo(home, daily, providers, dayOf) : undefined;
    return {
      days:[...daily.values()].map(({ byModel, ...d }) => ({ ...d, rows:[...byModel.values()].sort(sort) })),
      rows:[...allModels.values()].sort(sort), timeZone, readAt:Date.now()/1000,
      partial:Boolean(issues.size || excluded.length || !providers.length), issues:[...issues], excluded,
      providers, includeDisabled, counters, hits,
      ...(compare && { magpie, kaboo })
    };
  };
}
