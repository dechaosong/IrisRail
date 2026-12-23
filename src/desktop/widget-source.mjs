import { createHash, randomUUID } from "node:crypto";
import { isAntigravity, hostResetCards } from "../adapters/quota-cache.mjs";
import { windowKind } from "../adapters/usage.mjs";
import { historyRoots } from "./local-usage/roots.mjs";
import { aggregateUsage } from "./widget-usage.mjs";
import { accountKey, instanceRoute } from "./quota-probes.mjs";
import { accountActivity, quotaHistory, sharedUsageRead } from "./account-usage.mjs";

const drivers = ["codex", "antigravity"];
const providerOf = driver => isAntigravity(driver) ? "antigravity" : driver;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = parts => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const seconds = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) / 1000 : undefined;

// Only the local helper sees these selection keys. CloudKit gets unrelated random IDs.
function project(item, environment) {
  const { instanceId, auth, usageLimits } = item;
  const provider = providerOf(item.driver);
  const identity = auth?.email?.trim().toLowerCase() || auth?.profileId;
  const supported = provider === "codex" ? auth?.type === "chatgpt" :
    !auth?.type || ["oauth-personal", "oauth-business"].includes(auth.type);
  const unavailable = auth?.status === "unauthenticated" ? "signedOut" : auth?.status !== "authenticated" ?
    "unverified" : !supported ? "unsupported" :
    !identity ? "unverified" : undefined;
  const scope = [environment, provider, identity, auth?.workspaceId];
  return { instanceId, provider, identity: identity && digest(scope), key: digest([...scope, instanceId]),
    expectedAccount:accountKey(auth?.email), workspaceId:auth?.workspaceId,
    home:item.runtimePaths?.homePath, shadowHome:item.runtimePaths?.shadowHomePath,
    unavailable, enabled: item.enabled !== false, needsAccess: usageLimits?.needsUsageAccess === true,
    checkedAt: seconds(usageLimits?.checkedAt), windows: usageLimits?.windows ?? [],
    reason: usageLimits?.unavailable?.reason,
    ...hostResetCards(usageLimits?.resetCredits ?? usageLimits?.rateLimitResetCredits) };
}

function reading({ id, ordinal, provider }, item, now) {
  const base = { id, ordinal, provider, pools: [] };
  if (!item?.eligible) return { ...base, status: "revoked" };
  if (item.reason === "unsupported") return { ...base, status: "unsupported" };
  if (!item.checkedAt || item.reason) return { ...base, status: "unavailable" };
  const pools = new Map();
  for (const window of item.windows) {
    if (!Number.isFinite(window.usedPercent) || window.usedPercent < 0 || window.usedPercent > 100) continue;
    const match = /^(gemini|3p)-(5h|weekly)$/.exec(window.id);
    if (provider === "antigravity" && !match) continue;
    const period = match ? match[2] : windowKind(window);
    if (!period) continue;
    const key = match?.[1] ?? "default", windows = pools.get(key) ?? [];
    const kind = period === "week" || period === "weekly" ? "week" : "5h";
    // Do not silently combine two distinct pools with the same duration.
    if (windows.some(w => w.id === kind)) return { ...base, status: "unsupported" };
    windows.push({ id: kind, remaining: 100 - window.usedPercent, resetsAt: seconds(window.resetsAt) });
    pools.set(key, windows);
  }
  if (!pools.size) return { ...base, status: item.windows.length ? "unsupported" : "unavailable" };
  const expired = item.resetCreditExpiries?.some(value => Date.parse(value) <= now);
  return { ...base, status: "ready", checkedAt: item.checkedAt,
    resetCredits: expired ? undefined : item.resetCredits, pools: [...pools].map(([id, windows]) => ({ id, windows })) };
}

function validate({ selections, usageProviders }) {
  if (!Array.isArray(selections) || selections.length > 16 ||
      !Array.isArray(usageProviders) || usageProviders.length > 2 || usageProviders.some(p => !drivers.includes(p)) ||
      !selections.every(s => typeof s?.key === "string" && /^[a-f0-9]{64}$/.test(s.key) &&
        typeof s.id === "string" && uuid.test(s.id) && drivers.includes(s.provider) &&
        Number.isSafeInteger(s.ordinal) && s.ordinal >= 1 && s.ordinal <= 100) ||
      ["id", "key"].some(field => new Set(selections.map(s => s[field])).size !== selections.length)) {
    throw new Error("小组件账号配置无效");
  }
}

export function createWidgetSource({ environment, request, local, stateDir, toolsDir, historyFile, activityProbe,
  recordHistory = false, now = Date.now, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }) {
  const status = new Map();
  const activity = accountActivity({ now, toolsDir, probe:activityProbe });
  const history = quotaHistory(historyFile, now);
  const reports = new Map(), scans = new Map(), refreshes = new Map();
  let settings = new Map(), revision = randomUUID(), access = new AbortController(), aliasRevision = 0;

  function permitted() {
    const seen = new Set();
    return [...status.values()].map(item => {
      const rule = settings.get(item.instanceId);
      const accessAllowed = rule?.provider === item.provider && rule.allowed && !item.needsAccess;
      const reason = !item.enabled ? "disabled" : item.unavailable ?? (!accessAllowed ? "permission" :
        seen.has(item.identity) ? "duplicate" : undefined);
      const eligible = !reason;
      if (eligible) seen.add(item.identity);
      return { ...item, eligible, accessAllowed, reasonCode: reason };
    });
  }
  function fingerprint() {
    return JSON.stringify([[...settings], permitted().map(p => [p.key, p.reasonCode, p.accessAllowed, p.needsAccess, p.enabled, p.home, p.shadowHome])]);
  }
  function invalidate() {
    revision = randomUUID();
    access.abort();
    local?.stop();
    reports.clear();
    activity.invalidate();
    access = new AbortController();
  }
  function update(event) {
    if (!["snapshot", "providerStatuses", "providerStatusDeltas", "settingsPatched", "settingsUpdated"].includes(event.type)) return;
    const before = fingerprint();
    const snapshot = event.type === "snapshot", payload = snapshot ? event.config : event.payload;
    const patch = event.type === "settingsPatched";
    if (snapshot || event.type === "settingsUpdated" ||
        (patch && (Object.hasOwn(payload.set, "providerInstances") || payload.reset?.includes("providerInstances")))) {
      const entries = patch ? payload.set.providerInstances : payload?.settings?.providerInstances;
      settings = new Map(Object.entries(entries ?? {}).filter(([, info]) => drivers.includes(providerOf(info.driver)))
        .map(([id, info]) => [id, { provider: providerOf(info.driver),
          route:info.driver === "codex" ? instanceRoute(info) : undefined,
          roots:historyRoots(info, id, stateDir), granted:info.usageAccess === "allowed",
          disabled: info.enabled === false || info.config?.enabled === false, denied: info.usageAccess === "denied",
          allowed: info.enabled !== false && info.config?.enabled !== false && info.usageAccess === "allowed" }]));
    }
    if (snapshot || event.type === "providerStatuses" || event.type === "providerStatusDeltas") {
      if (event.type !== "providerStatusDeltas") status.clear();
      for (const item of payload?.providers ?? []) {
        if (drivers.includes(providerOf(item.driver))) status.set(item.instanceId, project(item, environment));
        else status.delete(item.instanceId);
      }
    }
    const scopeChanged = fingerprint() !== before;
    if (scopeChanged) invalidate();
    observe(scopeChanged);
  }
  function observe(scopeChanged) {
    if (historyFile && recordHistory) history.observe(permitted().filter(item => item.eligible).map(item =>
      ({ key:item.key, ...reading(item, item, now()) })), scopeChanged);
  }
  function disabledGrant(id, rule) {
    const item = status.get(id);
    return rule.granted && (rule.disabled || item?.enabled === false) &&
      (!item || (item.provider === rule.provider && !item.needsAccess));
  }
  // T3 skips disabled instances. An explicit denial still blocks the driver
  // because on-disk history can be shared across several logins.
  function allowedHistory(authorized, includeDisabled = false) {
    return drivers.filter(p =>
      (authorized.some(a => a.provider === p && a.enabled && a.accessAllowed) ||
        (includeDisabled && [...settings].some(([id, rule]) => rule.provider === p && disabledGrant(id, rule)))) &&
      authorized.every(a => a.provider !== p || !a.enabled || a.accessAllowed || (includeDisabled && settings.get(a.instanceId)?.disabled && disabledGrant(a.instanceId, settings.get(a.instanceId)))) &&
      [...settings].every(([id, rule]) => rule.provider !== p || (!rule.denied &&
        (rule.disabled || status.get(id)?.provider === p))));
  }
  function catalog(withNames = false) {
    const ordinal = new Map();
    const authorized = permitted();
    const accounts = authorized.map(({ provider, key, eligible, reasonCode, accessAllowed }) => {
      ordinal.set(provider, (ordinal.get(provider) ?? 0) + 1);
      return { key, provider, eligible, accessAllowed, reason: reasonCode, ordinal: ordinal.get(provider),
        ...(withNames && eligible && history.alias(key)) };
    });
    return { revision, aliasRevision, accounts, history: allowedHistory(authorized), historyWithDisabled:allowedHistory(authorized, true) };
  }
  function setAlias(input) {
    const { provider, ordinal, alias, showInWidget } = input;
    if (input.revision !== revision || input.aliasRevision !== aliasRevision) throw Error("usage_scope_changed");
    const account = catalog().accounts.find(a => a.eligible && a.provider === provider && a.ordinal === ordinal);
    if (!account) throw Error("usage_scope_changed");
    history.setAlias(account.key,alias,showInWidget);
    aliasRevision++;
    return { revision, aliasRevision, provider, ordinal, alias, showInWidget:!!alias && showInWidget };
  }

  const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone, year:"numeric", month:"2-digit", day:"2-digit" }).format(now());
  async function localReport(options, signal) {
    const { includeDisabled = false, compare = false, days = 7, usageProviders = drivers } = options;
    const lastDay = options.completed === true ? new Date(Date.parse(today()) - 86400000).toISOString().slice(0,10) :
      options.lastDay ?? today();
    if (!local || !Array.isArray(usageProviders) || usageProviders.length > 2 || usageProviders.some(p => !drivers.includes(p)) ||
        ![1, 7, 30].includes(days) || typeof compare !== "boolean" || typeof includeDisabled !== "boolean" ||
        typeof lastDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(lastDay) || lastDay > today()) throw Error("invalid_usage_request");
    const lifetime = AbortSignal.any([access.signal, signal, AbortSignal.timeout(60000)]);
    const allowed = allowedHistory(permitted(), includeDisabled);
    const providers = allowed.filter(p => usageProviders.includes(p));
    const excluded = usageProviders.filter(p => !allowed.includes(p) && [...settings.values()].some(s => s.provider === p));
    const codexHomes = [], agyDirs = [];
    let disabled = 0;
    for (const [id, rule] of settings) {
      if (!usageProviders.includes(rule.provider) || !rule.granted) continue;
      if (rule.disabled || status.get(id)?.enabled === false) {
        if (!disabledGrant(id, rule)) continue;
        disabled++;
        if (!includeDisabled) continue;
      }
      if (!providers.includes(rule.provider)) continue;
      (rule.provider === "codex" ? codexHomes : agyDirs).push(...rule.roots);
    }
    const args = { providers, excluded, codexHomes, agyDirs, lastDay, days, timeZone, compare, includeDisabled };
    const key = JSON.stringify([providers, excluded, lastDay, days, compare, includeDisabled]);
    lifetime.throwIfAborted();
    const saved = reports.get(key);
    if (!options.force && saved && now() >= saved.at && now() - saved.at < 300000) {
      await Promise.resolve();
      lifetime.throwIfAborted();
      return saved.report;
    }
    const result = await sharedUsageRead(scans, key, lifetime, async signal => local.read(args,signal));
    lifetime.throwIfAborted();
    const report = { ...result, revision, disabled };
    if (report.partial === false && Number.isFinite(report.readAt)) {
      if (reports.size >= 12 && !reports.has(key)) reports.delete(reports.keys().next().value);
      reports.set(key, { report, at:Math.min(now(),report.readAt*1000) });
    } else reports.delete(key);
    return report;
  }

  async function refreshQuotas(selected, signal, force = false) {
    const current = now()/1000;
    const queue = selected.filter(item => force || !item.checkedAt || current - item.checkedAt >= 300 ||
      item.windows.some(w => {
        const reset = seconds(w.resetsAt);
        return reset <= current && reset > item.checkedAt;
      }));
    async function worker() {
      while (queue.length) {
        signal.throwIfAborted();
        const { instanceId } = queue.shift();
        await sharedUsageRead(refreshes,instanceId,signal,async lifetime =>
          request("server.refreshProviders", { instanceId, limitsOnly:true, fresh:true }, lifetime))
          .catch(() => {}); // Keep the native timestamp on a transient error.
      }
    }
    await Promise.all([worker(),worker()]);
  }
  // The first paint uses the existing T3 snapshot. Read token history for
  // just the selected account, not every installed instance.
  async function accountReport(options, signal, dailyAllowed = true) {
    // Collapsed desktop reports must not start an activity probe, even on a quota refresh.
    const daily = dailyAllowed && options.includeDaily !== false;
    const lifetime = AbortSignal.any([access.signal, signal, AbortSignal.timeout(25000)]);
    const entries = catalog().accounts.filter(a => a.eligible);
    const items = permitted().filter(a => a.eligible);
    const selected = entries.find(a => a.provider === "codex" &&
      (options.ordinal == null || options.ordinal === a.ordinal));
    const login = selected && items.find(a => a.key === selected.key);
    const force = options.force === true;
    if (!options.cachedOnly) {
      await Promise.all([
        options.activityOnly ? null : refreshQuotas(items, lifetime, force),
        daily && login && activity.read(login, settings.get(login.instanceId)?.route, lifetime, force)
      ]);
    }
    lifetime.throwIfAborted();
    const latest = permitted();
    const accounts = entries.map(entry => {
      const account = reading(entry, latest.find(item => item.key === entry.key), now());
      if (recordHistory) history.attach(entry.key, account.pools);
      Object.assign(account,history.alias(entry.key));
      if (daily && entry.provider === "codex") account.activity = activity.current(entry.key) ??
        (entry === selected && !options.cachedOnly ? { status:"unsupported" } : undefined);
      return account;
    });
    return { revision, accounts, readAt:now()/1000, historyFailed:history.failed(),
      ...(historyFile && !history.failed() && { aliasRevision }) };
  }

  async function collect(input, refreshLimits = true) {
    validate(input);
    const { selections, usageProviders } = input;
    const signal = AbortSignal.any([access.signal, AbortSignal.timeout(18000)]);
    const authorized = permitted();
    const selected = authorized.filter(a => a.eligible && selections.some(s => s.key === a.key && s.provider === a.provider));
    const providers = allowedHistory(authorized, !!local && input.includeDisabled === true).filter(p => usageProviders.includes(p));
    const excluded = usageProviders.filter(p => !providers.includes(p));
    const day = today();
    let usage, trend, usageFailed = false;
    async function summary() {
      if (!providers.length) return;
      try {
        if (local) {
          const result = await localReport({ usageProviders:providers, lastDay:day, days:7,
            includeDisabled:input.includeDisabled === true, compare:input.compare === true }, signal);
          if (input.trend === true) trend = result.days.map(d => ({ day:d.day, tokens:d.input+d.output }));
          usage = { day, timeZone, readAt:result.readAt, partial:result.partial || !!excluded.length,
            issues:result.issues, excluded, rows:result.days.at(-1).rows };
          return;
        }
        const response = await request("server.getUsageSummary", { sinceDay: day, untilDay: day, timeZone, resolution: "day" }, signal);
        usage = aggregateUsage(response, { day, timeZone, providers, excluded });
      } catch { usageFailed = true; }
    }
    const activities = new Map();
    async function loadActivities() {
      if (input.accountUsage !== true) return;
      const budget = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      for (const item of selected) {
        if (item.provider !== "codex") continue;
        const value = await activity.read(item, settings.get(item.instanceId)?.route, budget)
          .catch(() => ({ status:"unavailable" }));
        activities.set(item.key, value);
      }
    }
    await Promise.all([summary(), refreshLimits && refreshQuotas(selected,signal), loadActivities()]);
    signal.throwIfAborted();
    const latest = permitted();
    const accounts = selections.map(s => {
      const item = latest.find(a => a.key === s.key && a.provider === s.provider);
      const account = reading(s, item, now());
      if (item?.eligible && input.widgetAliases === true) {
        const preference = history.alias(item.key);
        if (preference?.showInWidget) account.widgetAlias = preference.alias;
      }
      if (item?.eligible && activities.has(item.key)) account.activity = activities.get(item.key);
      return account;
    });
    return { revision, aliasRevision, accounts, usage, usageFailed, excluded, ...(trend && { trend }) };
  }

  function configure(historyEnabled) {
    invalidate();
    if (recordHistory !== historyEnabled) {
      recordHistory = historyEnabled;
      if (recordHistory) observe(true);
      else history.close();
    }
  }
  return { update, invalidate, configure, catalog, collect, localReport, accountReport, setAlias, aliasRevision:() => aliasRevision, revision:() => revision,
    close() { invalidate(); history.close(); } };
}
