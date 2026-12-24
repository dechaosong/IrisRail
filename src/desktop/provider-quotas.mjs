import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { accountKey, antigravityProfile, antigravityProbe, codexBinary, codexProbe, quotaAccountKeys, readRoutes, t3StateDir, withAntigravityWakeup } from "./quota-probes.mjs";
import { createQuotaWakeup } from "./quota-wakeup.mjs";
import { windowKind } from "../adapters/usage.mjs";
import { hostResetCards, isAntigravity, quotaFreshUntil } from "../adapters/quota-cache.mjs";

const failureTtl = 60000, probeTtl = 5000;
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
  if (!name) return "";
  return `${name === "promax" ? "Pro" : name[0].toUpperCase() + name.slice(1)} 套餐`;
}

function creditsOf(limits) {
  const credits = limits?.credits;
  if (typeof credits?.balance === "string" && !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(credits.balance.trim())) return {};
  const balance = number(credits?.balance);
  if (balance == null || balance < 0 || credits.unlimited === true) return {};
  if (credits.hasCredits !== true && !(credits.hasCredits === false && balance === 0)) return {};
  return { creditsBalance: balance };
}

function codexResetCards(summary) {
  if (!Number.isSafeInteger(summary?.availableCount) || summary.availableCount < 0) return {};
  const cards = Array.isArray(summary.credits) ? summary.credits : [];
  const dates = cards.flatMap(credit => {
    if (credit?.status !== "available") return [];
    if (credit.expiresAt === null) return [null];
    const expiry = typeof credit.expiresAt === "number" && resetAt(credit.expiresAt);
    return expiry ? [expiry] : [];
  }).sort((a, b) => {
    if (a === b) return 0;
    if (a === null) return 1;
    return b === null ? -1 : a.localeCompare(b);
  });
  return { resetCredits: summary.availableCount, resetCreditExpiries: dates.slice(0, summary.availableCount) };
}

export function codexQuota(provider, response, loopbackBridge = false, now = Date.now(), bridgeNoAuth = false) {
  if (response?.unauthenticated) return { status: "unauthenticated" };
  if (response?.interactionRequired) return { status: "interactionRequired" };
  if (loopbackBridge && ((!bridgeNoAuth && !provider.account) || !response?.account?.key)) return { status: "unverified" };
  if (provider.account && response?.account?.key && provider.account !== response.account.key) {
    return { status: "externalUsage", externalUsage };
  }
  const result = response?.limits;
  if (provider.workspace && result?.accountId && provider.workspace !== result.accountId) {
    return { status: "externalUsage", externalUsage };
  }
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  const probed = [limits?.primary, limits?.secondary].flatMap(item => {
    const key = item && windowKind(item);
    return key && number(item.usedPercent) != null ? [quotaWindow(key, Number(item.usedPercent), item.resetsAt)] : [];
  });
  const nativeFresh = !loopbackBridge && quotaFreshUntil({ checkedAt: provider.checkedAt, ...provider.credits }) > now;
  const windows = nativeFresh && provider.windows.length ? provider.windows : probed;
  const plan = planLabel(provider.plan === "ChatGPT" ? "" : provider.plan) || planLabel(limits?.planType ?? response?.account?.planType);
  const summary = result && Object.hasOwn(result, "rateLimitResetCredits")
    ? result.rateLimitResetCredits : limits?.rateLimitResetCredits ?? limits?.resetCredits;
  const cards = codexResetCards(summary);
  if (nativeFresh && cards.resetCredits === provider.credits?.resetCredits && cards.resetCreditExpiries?.length === 0 &&
      provider.credits?.resetCreditExpiries?.length) cards.resetCreditExpiries = provider.credits.resetCreditExpiries;
  const sameAccount = provider.workspace ? provider.workspace === result?.accountId :
    provider.account ? provider.account === response?.account?.key :
    Boolean(bridgeNoAuth && response?.account?.key);
  // A legacy single-bucket response may omit limitId. In a multi-bucket
  // response, require the Codex map key or an explicit Codex limitId.
  const codexBucket = result?.rateLimitsByLimitId?.codex;
  const single = result?.rateLimits;
  const singleIsCodex = single?.limitId === "codex" || (!result?.rateLimitsByLimitId && single?.limitId == null);
  const balanceLimits = codexBucket?.credits != null ? codexBucket : singleIsCodex ? single : undefined;
  const verifiedBalance = sameAccount && (!balanceLimits?.limitId || balanceLimits.limitId === "codex") && creditsOf(balanceLimits);
  const credits = { ...verifiedBalance, ...(nativeFresh && provider.credits), ...cards };
  if (windows.length || credits.creditsBalance != null || credits.resetCredits != null) return { status: "ready", plan, pools: { default: { windows } }, ...credits };
  return !loopbackBridge && provider.windows.length ? { status: "unavailable" } : { status: "externalUsage", externalUsage };
}

export function antigravityQuota(packet, strict = false) {
  if (strict && (packet?.is_error || (packet?.status && packet.status !== "SUCCESS"))) throw new Error("Antigravity 配额读取失败");
  if (packet?.unauthenticated) return { status: "unauthenticated" };
  if (packet?.interactionRequired) return { status: "interactionRequired" };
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
    const reset = bucket.reset_time ?? bucket.resetTime;
    if (strict && (remaining < 0 || remaining > 100 ||
        (reset != null && reset !== "" && !(typeof reset === "string" && Date.parse(reset) >= 0)))) continue;
    const key = match[1] === "gemini" ? "gemini" : "claude-gpt";
    const pool = pools[key] ??= { label: key === "gemini" ? "Gemini 模型" : "Claude / GPT 模型", windows: [] };
    pool.windows.push(quotaWindow(match[2] === "weekly" ? "week" : "five", 100 - remaining, reset));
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
    account: accountKey(raw.auth?.email), workspace: (driver === "codex" || isAntigravity(driver)) && raw.auth?.workspaceId,
    plan: safeLabel(raw.auth?.label), auth: raw.auth?.status, type: raw.auth?.type,
    enabled: raw.enabled !== false, home: raw.runtimePaths?.homePath, shadowHome: raw.runtimePaths?.shadowHomePath,
    windows, poolModelIds: isAntigravity(driver) ? nativePoolModelIds(windows) : undefined,
    credits: { ...creditsOf(raw.usageLimits), ...hostResetCards(raw.usageLimits?.resetCredits ?? raw.usageLimits?.rateLimitResetCredits) },
    checkedAt: raw.usageLimits?.checkedAt };
}

const blocked = status => status === "unauthenticated" || status === "interactionRequired";
const authentication = provider => [provider.driver, provider.auth, provider.type, provider.account, provider.enabled, provider.home, provider.shadowHome,
  ...(provider.workspace ? [provider.workspace] : []), ...(provider.profile ? [provider.profile] : [])];

function wakeupContext(provider, environmentId, stateDir) {
  const file = join(antigravityProfile(provider.instanceId, stateDir), "antigravity-oauth-token");
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  // File metadata only pins the displayed login across the click. ACP verifies the actual Google account.
  if (!info?.isFile() || (process.platform !== "win32" && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n)))) return;
  const stamp = [info.dev, info.ino, info.ctimeNs, info.size].map(String);
  const scope = createHash("sha256").update(JSON.stringify([environmentId, provider.instanceId, authentication(provider), stamp])).digest("hex");
  return { scope, expectedAccount: provider.account, poolModelIds: provider.poolModelIds };
}

function nativePoolModelIds(windows) {
  const poolModelIds = {};
  for (const item of windows) {
    const match = /^(gemini|3p)-(weekly|5h)$/.exec(item.id);
    if (!match || !Array.isArray(item.modelIds)) continue;
    const pool = match[1] === "gemini" ? "gemini" : "claude-gpt";
    const ids = item.modelIds.filter(id => typeof id === "string" && /^[a-z0-9][a-z0-9.-]{1,100}$/i.test(id));
    poolModelIds[pool] = [...new Set([...(poolModelIds[pool] ?? []), ...ids])];
  }
  return poolModelIds;
}

const maxDiskAge = 7 * 86400000;
const diskWrites = new Map();

function quotaDisk(file, now) {
  const report = error => console.warn("Iris：额度缓存不可用", error.code ?? error.name);
  const recent = entry => Date.parse(entry?.checkedAt) > now() - maxDiskAge && Date.parse(entry.checkedAt) <= now();
  async function read() {
    try { return Object.fromEntries(Object.entries(JSON.parse(await readFile(file, "utf8"))).filter(([, value]) => recent(value))); }
    catch (error) { if (error.code !== "ENOENT") report(error); return {}; }
  }
  let records = {};
  const ready = read().then(value => { records = value; });
  function persist(key, value) {
    const update = entries => { if (value) entries[key] = value; else delete entries[key]; };
    update(records);
    const task = (diskWrites.get(file) ?? Promise.resolve()).then(async () => {
      const next = await read(), temp = file + "." + randomUUID();
      update(next);
      try {
        await writeFile(temp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
        await rename(temp, file);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      }
    }).catch(report).finally(() => { if (diskWrites.get(file) === task) diskWrites.delete(file); });
    diskWrites.set(file, task);
  }
  return { ready, get(key, scope, driver) {
    const cached = records[key];
    if (!recent(cached)) return;
    if (cached.quotaScope === scope) return cached;
    // Older Codex entries already used the account and route in their on-disk key.
    if (driver === "codex" && !cached.quotaScope) return { ...cached, quotaScope: scope };
  }, forget(key) {
    if (records[key]) persist(key, null);
  }, save(key, result) {
    const { pools, plan, creditsBalance, resetCredits, resetCreditExpiries, checkedAt, quotaScope } = result;
    const safePools = Object.fromEntries(Object.entries(pools).map(([id, { label, windows }]) => [id, {
      label, windows: windows.map(({ id, kind, label, usedPercent, remainingPercent, resetsAt, windowDurationMins, modelIds }) =>
        ({ id, kind, label, usedPercent, remainingPercent, resetsAt, windowDurationMins, modelIds }))
    }]));
    persist(key, { pools: safePools, plan, creditsBalance, resetCredits, resetCreditExpiries, checkedAt, quotaScope });
  }, flush: () => diskWrites.get(file) };
}

export function createProviderQuotas({ environmentId, stateDir = t3StateDir, toolsDir = join(dirname(stateDir), "tools"), settingsReader = readRoutes,
  codexProbe: probeCodex = codexProbe, antigravityProbe: probeAntigravity, now = Date.now, changed = () => {}, quotaCacheFile,
  wakeupFile, launchWakeupTask, wakeupProbe = !probeAntigravity && launchWakeupTask ? withAntigravityWakeup : undefined, setWakeupTimer, clearWakeupTimer }) {
  const providers = new Map(), entries = new Map(), refreshes = new Map(), probes = new Map();
  const lifetime = new AbortController();
  const routes = new Map();
  let reading, closed = false;
  const disk = quotaCacheFile && quotaDisk(quotaCacheFile, now);
  const wake = wakeupFile && wakeupProbe && createQuotaWakeup({ file: wakeupFile, environmentId, now, changed, parse: packet => antigravityQuota(packet, true),
    context: id => {
      const provider = providers.get(id);
      if (!provider) return;
      try { return wakeupContext(provider, environmentId, stateDir); } catch { return; }
    },
    readQuota: (instanceId, signal) => antigravityProbe({ environmentId, instanceId, toolsDir, stateDir, signal,
      validate: packet => antigravityQuota(packet, true) }, probeAntigravity),
    inspect: (options, visit) => wakeupProbe({ ...options, environmentId, stateDir, toolsDir, launchTask: launchWakeupTask }, visit),
    setTimer: setWakeupTimer, clearTimer: clearWakeupTimer });
  async function sharedCodex(provider, route, signal) {
    const instanceId = provider.instanceId;
    const home = resolve(route.shadowHome || provider.shadowHome || route.home || provider.home || join(homedir(), ".codex"));
    const binary = probeCodex === codexProbe ? await codexBinary(route.binary, toolsDir) : route.binary;
    signal.throwIfAborted();
    const key = JSON.stringify([binary, home]);
    for (const [id, probe] of probes) if (probe.expires <= now()) probes.delete(id);
    if (!probes.has(key)) {
      const probe = { expires: Infinity };
      probe.promise = Promise.resolve().then(() => probeCodex({ environmentId, instanceId, toolsDir, binary, home,
        signal: lifetime.signal })).then(value => { probe.expires = now() + probeTtl; return value; }, error => {
        probes.delete(key);
        throw error;
      });
      probes.set(key, probe);
    }
    return probes.get(key).promise;
  }
  function discard(id) {
    if (!entries.has(id)) return;
    entries.get(id).controller?.abort();
    entries.delete(id);
    refreshes.delete(id);
  }
  function update(event) {
    const raw = event.type === "snapshot" ? event.config?.providers : event.payload?.providers;
    if (!Array.isArray(raw)) return;
    let modified = false;
    if (event.type !== "providerStatusDeltas") {
      const ids = new Set(raw.map(item => item.instanceId));
      for (const id of providers.keys()) if (!ids.has(id)) { wake?.sync(id, false); discard(id); providers.delete(id); routes.delete(id); modified = true; }
    }
    for (const item of raw) {
      const next = providerInfo(item), id = next.instanceId;
      const eligible = isAntigravity(next.driver) && next.enabled && next.auth === "authenticated" &&
        (!next.type || ["oauth-personal", "oauth-business"].includes(next.type));
      if (eligible) {
        // Pin the verified T3 login across credential renewals. Keep the local
        // history key private and use a separate opaque ID for display.
        const { identity, key } = quotaAccountKeys(environmentId, "antigravity", id, item.auth);
        if (identity) next.menuScope = "agy:" + createHash("sha256").update("menu:" + key).digest("hex");
        // A profile-only sign-in must also invalidate cached reads when it changes.
        if (!next.account) next.profile = identity;
      }
      const previous = providers.get(id);
      if (JSON.stringify(previous) === JSON.stringify(next)) continue;
      const authChanged = !previous || JSON.stringify(authentication(previous)) !== JSON.stringify(authentication(next));
      if (authChanged) discard(id);
      const modelsChanged = JSON.stringify(previous?.poolModelIds) !== JSON.stringify(next.poolModelIds);
      wake?.sync(id, eligible, authChanged || modelsChanged, next.account);
      if (previous?.driver !== next.driver) routes.delete(id);
      providers.set(id, next);
      modified = true;
    }
    if (event.type === "snapshot") wake?.live(true);
    return modified;
  }
  function readRouting() {
    const codexIds = () => [...providers.values()].filter(provider => provider.driver === "codex").map(provider => provider.instanceId);
    if (reading) return reading;
    const ids = codexIds();
    if (!ids.length || closed) return Promise.resolve();
    reading = Promise.resolve().then(() => settingsReader(ids, stateDir)).then(next => {
      if (!next || closed) return;
      const current = new Set(codexIds());
      let modified = false;
      for (const id of ids) {
        if (!current.has(id)) continue;
        const route = next[id];
        if (JSON.stringify(routes.get(id)) === JSON.stringify(route)) continue;
        if (routes.has(id)) discard(id);
        if (route) routes.set(id, route); else routes.delete(id);
        modified = true;
      }
      if (modified) changed();
    }, () => {}).finally(() => { reading = null; });
    return reading;
  }
  function prepare(provider, route, demand, force = false) {
    const { instanceId, driver, label } = provider;
    const agy = isAntigravity(driver);
    const scoped = agy || driver === "codex";
    const wakeScope = agy ? wake?.scope(instanceId) : undefined;
    const diskKey = wakeScope || (disk || scoped) && createHash("sha256").update(JSON.stringify([environmentId, instanceId, authentication(provider), route])).digest("hex");
    const base = { instanceId, driver, label, ...(scoped && { quotaScope: diskKey }),
      ...(provider.menuScope && { menuScope: provider.menuScope }) };
    const bridgeCodex = driver === "codex" && provider.enabled && Boolean(route?.loopbackBridge && route?.bridgeNoAuth) &&
      (!provider.auth || provider.auth === "unknown") && !provider.type;
    const codex = driver === "codex" && provider.enabled && ((provider.auth === "authenticated" && provider.type === "chatgpt") || bridgeCodex);
    let entry = entries.get(instanceId);
    const signature = JSON.stringify([route, wakeScope]);
    if (entry && entry.signature !== signature) { discard(instanceId); entry = null; }
    const restricted = route?.proxy || ["apiKey", "customEndpoint"].includes(provider.type) || driver === "magpie" ? "proxy" :
      !provider.enabled || (provider.auth === "unauthenticated" && !agy) ? "unauthenticated" :
      provider.auth === "interactionRequired" ? "interactionRequired" :
      driver === "codex" && (!route || !codex || (route.loopbackBridge && !route.bridgeNoAuth && !provider.account)) ? "unverified" : null;
    if (restricted) { discard(instanceId); return { value: { ...base, status: restricted } }; }
    const native = !route?.loopbackBridge && (provider.windows.length || provider.credits.resetCredits != null || provider.credits.creditsBalance != null) ? { ...base, status: "ready", plan: planLabel(provider.plan),
      checkedAt: provider.checkedAt, pools: { default: { windows: provider.windows } }, ...provider.credits } : null;
    // Providers without an Iris probe get their entire reading from the latest T3 snapshot.
    if (!scoped) return { value: native ?? { ...base, status: "unavailable" } };
    const nativeCardsComplete = native?.resetCredits != null && native.resetCreditExpiries.length === native.resetCredits;
    const nativeUntil = codex && provider.windows.length && native?.creditsBalance != null && nativeCardsComplete ? quotaFreshUntil(native) : 0;
    const nativeFresh = nativeUntil > now();
    const currentNative = native && (!entry?.value.checkedAt || Date.parse(native.checkedAt) > Date.parse(entry.value.checkedAt));
    const load = agy ? signal => antigravityProbe({ environmentId, instanceId, toolsDir, stateDir, signal, validate(packet) {
      const result = antigravityQuota(packet);
      if (wakeScope && !signal.aborted && result.status === "ready") {
        try { wake.observe(instanceId, wakeScope, packet); } catch { /* Ordinary quota display is independent of wakeup evidence. */ }
      }
      return result;
    } }, probeAntigravity) :
      codex && (!nativeFresh || entry?.pending || force) ?
        async signal => {
          const response = await sharedCodex(provider, route, signal);
          return codexQuota(providers.get(instanceId) ?? provider, response, route.loopbackBridge, now(), route.bridgeNoAuth);
        } : null;
    const loggedOut = provider.auth === "unauthenticated";
    const fallback = loggedOut ? { ...base, status: "unauthenticated" } :
      native ?? { ...base, status: load ? "idle" : "unavailable" };
    if (!entry) {
      const cached = !loggedOut && load && disk?.get(diskKey, base.quotaScope, driver);
      entry = { signature, wakeScope, value: cached ? { ...base, ...cached, status: "ready", stale: true } : fallback, expires: 0 };
      entries.set(instanceId, entry);
    } else if (!entry.pending && (!entry.expires || !load) &&
        (entry.value.status === "idle" || (entry.value.status === "ready" && fallback.status === "ready" && (!codex || currentNative)))) {
      entry.value = fallback;
    } else if (native && ["idle", "loading"].includes(entry.value.status)) {
      entry.value = { ...native, ...(entry.pending && { stale: true }) };
    } else if (codex && currentNative && entry.value.status === "ready") {
      const next = { ...entry.value, ...base, ...(native.checkedAt && { checkedAt: native.checkedAt }) };
      if (provider.windows.length) next.pools = native.pools;
      if (native.creditsBalance != null) next.creditsBalance = native.creditsBalance;
      if (native.resetCredits != null && (native.resetCredits !== next.resetCredits ||
          (native.resetCreditExpiries.length && native.resetCreditExpiries[0] !== next.resetCreditExpiries?.[0]))) {
        Object.assign(next, { resetCredits: native.resetCredits, resetCreditExpiries: native.resetCreditExpiries });
        entry.expires = 0;
      }
      entry.value = next;
    } else if (entry.value.label !== label) {
      entry.value = { ...entry.value, label };
    }
    if (nativeFresh && entry.value.status === "ready" && entry.value.checkedAt === native.checkedAt && !entry.value.refreshFailed) {
      entry.expires = nativeUntil;
    }
    const expired = entry.expires && entry.expires <= now();
    if (expired && entry.value.status === "ready" && !entry.value.stale) entry.value = { ...entry.value, stale: true };
    if (!demand || !load || entry.pending || (!force && (loggedOut || entry.expires > now()))) return entry;
    if (entry.value.status === "ready" && !entry.value.stale) entry.value = { ...entry.value, stale: true };
    else if (entry.value.status === "idle") entry.value = { ...base, status: "loading" };
    entry.controller = new AbortController();
    const signal = entry.controller.signal;
    entry.pending = Promise.resolve().then(() => { signal.throwIfAborted(); return load(signal); }).then(result => {
      if (signal.aborted) return;
      if (result.status === "unavailable" && entry.value.status === "ready") {
        entry.value = { ...entry.value, stale: true, refreshFailed: true };
      } else {
        entry.value = { ...base, ...result, checkedAt: new Date(now()).toISOString() };
      }
      entry.expires = result.status === "ready" ? quotaFreshUntil(entry.value) : now() + failureTtl;
      if (result.status === "ready") disk?.save(diskKey, entry.value);
      else if ((agy || route?.bridgeNoAuth) && blocked(result.status)) disk?.forget(diskKey);
    }, () => {
      if (signal.aborted) return;
      if (entry.value.status === "ready") entry.value = { ...entry.value, stale: true, refreshFailed: true };
      else if (!blocked(entry.value.status)) entry.value = { ...base, status: "unavailable" };
      entry.expires = now() + failureTtl;
    }).finally(() => { entry.pending = null; if (!signal.aborted) changed(); });
    return entry;
  }
  const routeFor = provider => provider.driver === "codex" ? routes.get(provider.instanceId) : {};
  async function refresh(id, ifStale) {
    const current = entries.get(id), running = current?.pending;
    await Promise.all([readRouting(), disk?.ready]);
    const provider = providers.get(id);
    if (closed || !provider) throw new Error("当前环境没有此账号");
    const entry = prepare(provider, routeFor(provider), true, !ifStale && (!running || entries.get(id) !== current));
    await entry.pending;
    if (closed || (providers.get(id) !== provider && entries.get(id) !== entry) || entry.controller?.signal.aborted) throw new Error("账号配置已更换");
    if (wake?.scope(id) !== entry.wakeScope) throw new Error("账号配置已更换");
    if (entry.wakeScope) {
      await wake.rebind?.(id, entry.wakeScope);
      if (closed || wake?.scope(id) !== entry.wakeScope) throw new Error("账号配置已更换");
      return wake.present(id, entry.value);
    }
    return entry.value;
  }
  function snapshot(activeInstanceId, stale = false) {
    return closed ? {} : Object.fromEntries([...providers.values()].map(provider => {
      const { value: raw, pending, expires, wakeScope } = prepare(provider, routeFor(provider), provider.instanceId === activeInstanceId);
      const value = wakeScope ? wake.present(provider.instanceId, raw) : raw;
      if (value.status !== "ready") return [provider.instanceId, value];
      const canReadCodex = provider.driver === "codex" && !pending && expires <= now();
      const needsCreditsRead = canReadCodex && value.creditsBalance == null;
      const needsResetCardRead = canReadCodex &&
        (value.resetCredits == null || (value.resetCreditExpiries?.length ?? 0) < value.resetCredits);
      if (!stale && !pending && !needsResetCardRead && !needsCreditsRead) return [provider.instanceId, value];
      return [provider.instanceId, { ...value, ...(stale || pending ? { stale: true } : {}),
        ...(needsCreditsRead && { needsCreditsRead: true }),
        ...(pending && { refreshing: true }), ...(needsResetCardRead && { needsResetCardRead: true }) }];
    }));
  }
  return { update, snapshot, readRouting, setWakeupLive(live) { wake?.live(live === true); },
    async configureWakeup(options) {
      if (!wake) throw new Error("当前账号或模型池无法安全激活");
      await wake.configure(options);
      return snapshot()[options.instanceId];
    }, cacheReady: () => disk?.ready, flushCache: () => disk?.flush(), async view(activeInstanceId) {
    await Promise.all([readRouting(), disk?.ready]);
    return snapshot(activeInstanceId);
  }, refresh(id, ifStale = false) {
    if (!refreshes.has(id)) {
      const task = refresh(id, ifStale).finally(() => { if (refreshes.get(id) === task) refreshes.delete(id); });
      refreshes.set(id, task);
    }
    return refreshes.get(id);
  }, close() { closed = true; wake?.close(); lifetime.abort(); probes.clear(); for (const id of entries.keys()) discard(id); providers.clear(); } };
}
