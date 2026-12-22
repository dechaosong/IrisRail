import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { atomicJson, fileState } from "./host-privacy.mjs";
import { publicModel } from "./widget-usage.mjs";
import { validAccountAlias } from "../adapters/account-alias.mjs";

export const summaryName = "IrisRail-usage.json";
export const scriptName = "IrisRail.js";
const known = ["codex", "antigravity"];
const check = ok => { if (!ok) throw Error("无效的账号选择或用量摘要"); };
const count = n => Number.isSafeInteger(n) && n >= 0;
const time = n => Number.isFinite(n) && n > 0;

export function selectSources(catalog, { accounts, usage, accountUsage = false, includeDisabled = false, compare = false }) {
  const ids = accounts ? accounts.split(",") : [], usageProviders = usage ? usage.split(",") : [];
  check(ids.length <= 4 && new Set(ids).size === ids.length && new Set(usageProviders).size === usageProviders.length);
  const permitted = includeDisabled ? catalog.historyWithDisabled : catalog.history;
  check(usageProviders.every(p => known.includes(p) && permitted?.includes(p)));
  check(ids.length || usageProviders.length);
  const selections = ids.map(id => {
    const entry = catalog.accounts.find(a => id === a.provider + ":" + a.ordinal);
    check(entry?.eligible && known.includes(entry.provider));
    return { key:entry.key, ordinal:entry.ordinal, provider:entry.provider, id:randomUUID() };
  });
  if (accountUsage === true && !selections.some(s => s.provider === "codex")) throw Error("--account-usage 需要在 --accounts 中选择 Codex 账号");
  return { selections, usageProviders, includeDisabled, compare, trend:true, ...(accountUsage === true && { accountUsage:true }) };
}

// Provider dates are calendar labels. Do not shift them into the Mac's time zone
// or backfill missing dates with earlier reports.
function activity(report) {
  const unavailable = { status:"unavailable" };
  if (report?.status === "unsupported" || report?.status === "mismatch") return { status:report.status };
  if (report?.status !== "ready" || !time(report.readAt) || !Array.isArray(report.days) ||
      !report.days.length || report.days.length > 90) return unavailable;
  const days = [];
  let previous = "";
  for (const row of report.days) {
    const day = row?.day;
    if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || day <= previous || !count(row.tokens) ||
        !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day) return unavailable;
    days.push({ day, tokens:row.tokens });
    previous = day;
  }
  const start = Date.parse(previous) - 6 * 86400000;
  return { status:"ready", readAt:report.readAt, ...(report.stale === true && { stale:true }),
    days:days.filter(r => Date.parse(r.day) >= start) };
}

function quota(account, selection) {
  const { provider, ordinal } = selection;
  check(known.includes(provider) && count(ordinal) && account?.id === selection.id &&
    account.provider === provider && account.ordinal === ordinal);
  if (account.status !== "ready") return { provider, ordinal, status:account.status === "revoked" ? "revoked" : "unavailable", pools:[] };
  check(time(account.checkedAt) && account.pools.length > 0);
  const pools = account.pools.map(pool => {
    check((provider === "codex" ? ["default"] : ["gemini","3p"]).includes(pool.id));
    return { id:pool.id, windows:pool.windows.map(w => {
      check(["5h","week"].includes(w.id) && Number.isFinite(w.remaining) && w.remaining >= 0 && w.remaining <= 100);
      return { id:w.id, remaining:w.remaining, ...(time(w.resetsAt) && { resetsAt:w.resetsAt }) };
    }) };
  });
  return { provider, ordinal, status:"ready", checkedAt:account.checkedAt, pools };
}

// Only the explicit widget name may cross this boundary. Ignore provider
// labels, local aliases, selection hashes, IDs, project names and paths.
export function projectSnapshot(data, config, now = Date.now()) {
  const snapshot = { schema:"irisrail/1", writtenAt:now/1000,
    accounts:config.selections.map(s => {
      const account = data.accounts.find(a => a.id === s.id);
      const result = quota(account, s);
      if (result.status !== "revoked" && account.widgetAlias && validAccountAlias(account.widgetAlias,true)) {
        result.alias = account.widgetAlias;
      }
      if (config.accountUsage === true && s.provider === "codex" && result.status !== "revoked") {
        result.activity = activity(account.activity);
      }
      return result;
    }) };
  if (!config.usageProviders.length) return snapshot;
  const u = data.usage;
  if (data.excluded?.length || !u || data.usageFailed) {
    snapshot.usageState = data.excluded?.length ? "revoked" : "unavailable";
    return snapshot;
  }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone, year:"numeric", month:"2-digit", day:"2-digit" }).format(now);
  check(u.timeZone === timeZone && time(u.readAt) && u.day === today && !u.excluded.length);
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const rows = u.rows.map(r => {
    check(known.includes(r.provider) && config.usageProviders.includes(r.provider) &&
      [r.input, r.output, r.input + r.output, r.inferred, r.conflicts].every(count));
    const model = ["模型待确认","未知模型"].includes(r.model) ? r.model : publicModel(r.provider, r.model);
    return { provider:r.provider, model, tokens:r.input + r.output, inferred:r.inferred, conflicts:r.conflicts };
  });
  const tokens = rows.reduce((n, row) => n + row.tokens, 0);
  const trend = (data.trend ?? []).map((r, index) => {
    const expected = new Date(Date.parse(today) - (6 - index) * 86400000).toISOString().slice(0,10);
    check(r.day === expected && count(r.tokens));
    return { day:r.day, tokens:r.tokens };
  });
  check(count(tokens) && trend.length === 7 && trend.at(-1).day === today && trend.at(-1).tokens === tokens);
  snapshot.usage = { day:today, timeZone, expiresAt:midnight.getTime()/1000, readAt:u.readAt, partial:!!u.partial,
    includeDisabled:!!config.includeDisabled, compared:!!config.compare, providers:config.usageProviders.filter(p => known.includes(p)),
    tokens, rows, trend };
  return snapshot;
}

export async function publishSummary(config, request, now = Date.now, beforeWrite = () => {}) {
  const path = join(config.folder, summaryName);
  const previous = await fileState(path);
  if (previous.info && previous.value.schema !== "irisrail/1") throw Error("目标目录已有其他同名文件");
  const { accountUsage, selections, usageProviders, includeDisabled, compare, trend } = config;
  const options = { selections, usageProviders, includeDisabled, compare, trend };
  if (options.selections.length) options.widgetAliases = true;
  if (accountUsage === true && options.selections.some(s => s.provider === "codex")) options.accountUsage = true;
  const data = await request("widgets-read " + JSON.stringify(options));
  const snapshot = projectSnapshot(data, config, now());
  const latest = await request("widgets");
  if (!latest.revision || latest.revision !== data.revision || latest.aliasRevision !== data.aliasRevision) {
    throw Error("授权已变化，或账号名称已更新，已取消这次写入");
  }
  await beforeWrite(snapshot);
  await atomicJson(path, snapshot, 0o600, previous.info);
  return { accounts:snapshot.accounts.length,
    ...(options.accountUsage && { accountReports:snapshot.accounts.filter(a => a.activity?.status === "ready").length }),
    usage:!!snapshot.usage, partial:snapshot.usage?.partial,
    unavailable:snapshot.accounts.filter(a => a.status !== "ready").length, usageState:snapshot.usageState };
}
