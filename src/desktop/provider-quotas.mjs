import { dirname, join } from "node:path";
import { accountKey, antigravityProbe, codexProbe, readRoutes, t3StateDir } from "./quota-probes.mjs";
import { windowKind } from "../adapters/usage.mjs";

const successTtl = 90000, failureTtl = 20000;
const clamp = value => Math.min(100, Math.max(0, value));
const number = value => (typeof value === "number" || (typeof value === "string" && value.trim())) && Number.isFinite(Number(value)) ? Number(value) : null;
const safeLabel = value => typeof value === "string" && !value.includes("@") ? value.trim() : "";
const externalUsage = { label: "查看 ChatGPT 用量", url: "https://chatgpt.com/#settings/Usage" };

function resetAt(value) {
  const at = typeof value === "number" ? value * 1000 : Date.parse(value);
  return at > 0 && Number.isFinite(new Date(at).getTime()) ? new Date(at).toISOString() : undefined;
}

function quotaWindow(key, used, reset) {
  const usedPercent = clamp(used);
  return { id: key, kind: key === "week" ? "weekly" : "session", label: key === "week" ? "周" : "5h",
    usedPercent, remainingPercent: 100 - usedPercent, resetsAt: resetAt(reset) };
}

function planLabel(value) {
  const name = /\b(pro(?:max)?|plus|team|business|enterprise|free)\b/i.exec(safeLabel(value))?.[1].toLowerCase();
  if (!name) return safeLabel(value);
  return `${name === "promax" ? "Pro" : name[0].toUpperCase() + name.slice(1)} 套餐`;
}

function creditsOf(limits) {
  const credits = limits?.credits;
  const balance = credits?.hasCredits ? number(credits.balance) : null;
  const resets = (limits?.rateLimitResetCredits ?? limits?.resetCredits)?.availableCount;
  return { ...(balance != null && { creditsBalance: Math.round(balance * 100) / 100 }),
    ...(Number.isSafeInteger(resets) && resets > 0 && { resetCredits: resets }) };
}

export function codexQuota(provider, response) {
  if (response?.unauthenticated || (provider.account && response?.account?.key && provider.account !== response.account.key)) {
    return { status: "externalUsage", externalUsage };
  }
  const limits = response?.limits?.rateLimitsByLimitId?.codex ?? response?.limits?.rateLimits;
  const probed = [limits?.primary, limits?.secondary].flatMap(item => {
    const key = item && windowKind(item);
    return key && number(item.usedPercent) != null ? [quotaWindow(key, Number(item.usedPercent), item.resetsAt)] : [];
  });
  const windows = provider.windows.length ? provider.windows : probed;
  const plan = planLabel(provider.plan === "ChatGPT" ? "" : provider.plan) || planLabel(limits?.planType ?? response?.account?.planType);
  const credits = { ...creditsOf(limits), ...provider.credits };
  return windows.length || credits.creditsBalance != null ? { status: "ready", plan, pools: { default: { windows } }, ...credits } :
    { status: "externalUsage", externalUsage };
}

export function antigravityQuota(packet) {
  if (packet?.unauthenticated) return { status: "unauthenticated" };
  let usage = packet?.command?.data ?? packet?.structured_output ?? packet?.result ?? packet;
  if (typeof usage === "string") usage = JSON.parse(usage);
  const report = usage?.data ?? usage, quota = report?.quota ?? report?.quotas ?? report;
  const buckets = quota?.groups?.flatMap(group => group.buckets ?? []) ?? quota?.buckets ?? quota?.quotaBuckets ?? quota?.quota_buckets;
  const pools = {};
  for (const [name, bucket] of Object.entries(buckets ?? {})) {
    const match = /^(gemini|3p)-(weekly|5h)$/.exec(bucket?.id ?? bucket?.bucket_id ?? bucket?.bucket ?? name);
    if (!match || bucket.disabled) continue;
    const fraction = number(bucket.remaining_fraction ?? bucket.remainingFraction);
    const remaining = fraction != null ? fraction * 100 : number(bucket.remaining_percentage ?? bucket.remainingPercent);
    if (remaining == null) continue;
    const key = match[1] === "gemini" ? "gemini" : "claude-gpt";
    const pool = pools[key] ??= { label: key === "gemini" ? "Gemini 模型" : "Claude / GPT 模型", windows: [] };
    pool.windows.push(quotaWindow(match[2] === "weekly" ? "week" : "five", 100 - remaining, bucket.reset_time ?? bucket.resetTime));
  }
  if (!Object.keys(pools).length) throw new Error("Antigravity 未提供配额桶");
  return { status: "ready", pools };
}

function providerInfo(raw) {
  const driver = raw.driver;
  const windows = (raw.usageLimits?.windows ?? []).filter(item => Number.isFinite(item.usedPercent) && item.usedPercent >= 0 && item.usedPercent <= 100)
    .map(({ id, label, kind, windowDurationMins, usedPercent, resetsAt, modelIds }) =>
      ({ id, label: safeLabel(label), kind, windowDurationMins, usedPercent, remainingPercent: 100 - usedPercent, resetsAt: resetAt(resetsAt), modelIds }));
  return { instanceId: raw.instanceId, driver, label: safeLabel(raw.displayName ?? raw.name) || (raw.instanceId === "codex" ? "Codex" : raw.instanceId),
    account: accountKey(raw.auth?.email), plan: safeLabel(raw.auth?.label), auth: raw.auth?.status, type: raw.auth?.type,
    enabled: raw.enabled !== false, home: raw.runtimePaths?.homePath, shadowHome: raw.runtimePaths?.shadowHomePath,
    windows, credits: creditsOf(raw.usageLimits), checkedAt: raw.usageLimits?.checkedAt };
}

export function createProviderQuotas({ environmentId, stateDir = t3StateDir, toolsDir = join(dirname(stateDir), "tools"), settingsReader = readRoutes,
  codexProbe: probeCodex = codexProbe, antigravityProbe: probeAntigravity = antigravityProbe, now = Date.now, changed = () => {} }) {
  const providers = new Map(), entries = new Map(), refreshes = new Map();
  let reading, closed = false;
  function discard(id) { entries.get(id)?.controller?.abort(); entries.delete(id); }
  function update(event) {
    const raw = event.type === "snapshot" ? event.config?.providers : event.payload?.providers;
    if (!Array.isArray(raw)) return;
    let modified = false;
    if (event.type !== "providerStatusDeltas") {
      const ids = new Set(raw.map(item => item.instanceId));
      for (const id of providers.keys()) if (!ids.has(id)) { discard(id); providers.delete(id); modified = true; }
    }
    for (const item of raw) {
      const next = providerInfo(item), id = next.instanceId;
      if (JSON.stringify(providers.get(id)) !== JSON.stringify(next)) { discard(id); providers.set(id, next); modified = true; }
    }
    return modified;
  }
  async function routes() {
    const ids = [...providers.values()].filter(provider => provider.driver === "codex").map(provider => provider.instanceId);
    if (!ids.length) return {};
    reading ??= Promise.resolve().then(() => settingsReader(ids, stateDir)).catch(() => null).finally(() => { reading = null; });
    return reading;
  }
  function prepare(provider, route, force) {
    const { instanceId, driver, label } = provider;
    const base = { instanceId, driver, label };
    let entry = entries.get(instanceId);
    const signature = JSON.stringify(route);
    if (entry?.signature !== signature) { discard(instanceId); entry = null; }
    const restricted = route?.proxy || ["apiKey", "customEndpoint"].includes(provider.type) || driver === "magpie" ? "proxy" :
      !provider.enabled || provider.auth === "unauthenticated" ? "unauthenticated" :
      driver === "codex" && (!route || provider.auth !== "authenticated" || provider.type !== "chatgpt") ? "unverified" : null;
    if (restricted) { discard(instanceId); return { value: { ...base, status: restricted } }; }
    if (!entry) {
      const native = provider.windows.length ? { ...base, status: "ready", plan: planLabel(provider.plan),
        checkedAt: provider.checkedAt ?? new Date(now()).toISOString(), pools: { default: { windows: provider.windows } }, ...provider.credits } : null;
      entry = { signature, value: native ?? { ...base, status: "loading" }, expires: 0 };
      entries.set(instanceId, entry);
      const codex = driver === "codex" && provider.auth === "authenticated" && provider.type === "chatgpt";
      const agy = driver === "antigravity" || driver === "antigravity-acp";
      if (codex && (!native || native.creditsBalance == null)) {
        entry.load = async signal => codexQuota(provider, await probeCodex({ environmentId, instanceId, toolsDir, signal,
          binary: route.binary, home: route.shadowHome || provider.shadowHome || route.home || provider.home }));
      } else if (agy) {
        entry.load = async signal => antigravityQuota(await probeAntigravity({ environmentId, instanceId, toolsDir, stateDir, signal }));
      } else if (!native) entry.value = { ...base, status: "unavailable" };
    }
    if (!entry.load || entry.pending || (!force && entry.expires > now())) return entry;
    if (entry.value.status === "ready" && entry.expires) entry.value = { ...entry.value, stale: true };
    entry.controller = new AbortController();
    const signal = entry.controller.signal;
    entry.pending = Promise.resolve().then(() => entry.load(signal)).then(result => {
      if (signal.aborted) return;
      entry.value = { ...base, ...result, checkedAt: new Date(now()).toISOString() };
      entry.expires = now() + (result.status === "ready" ? successTtl : failureTtl);
    }, () => {
      if (signal.aborted) return;
      entry.value = entry.value.status === "ready" ? { ...entry.value, stale: true } : { ...base, status: "unavailable" };
      entry.expires = now() + failureTtl;
    }).finally(() => { entry.pending = null; if (!signal.aborted) changed(); });
    return entry;
  }
  const routeFor = (provider, routes) => provider.driver === "codex" ? routes?.[provider.instanceId] : {};
  async function refresh(id) {
    const current = entries.get(id), running = current?.pending;
    const settings = await routes(), provider = providers.get(id);
    if (closed || !provider) throw new Error("当前环境没有此账号");
    const entry = prepare(provider, routeFor(provider, settings), !running || entries.get(id) !== current);
    await entry.pending;
    if (closed || providers.get(id) !== provider || entry.controller?.signal.aborted) throw new Error("账号配置已更换");
    return entry.value;
  }
  return { update, async view() {
    const settings = await routes();
    return closed ? {} : Object.fromEntries([...providers.values()].map(provider =>
      [provider.instanceId, prepare(provider, routeFor(provider, settings), false).value]));
  }, refresh(id) {
    if (!refreshes.has(id)) refreshes.set(id, refresh(id).finally(() => refreshes.delete(id)));
    return refreshes.get(id);
  }, close() { closed = true; for (const id of entries.keys()) discard(id); providers.clear(); } };
}
