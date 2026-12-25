export const quotaCacheKey = "irisrail.quotas.cache.v1";

// T3 exposes the total and at most the earliest expiry. Keep only display fields.
export function hostResetCards(summary) {
  if (!Number.isSafeInteger(summary?.availableCount) || summary.availableCount < 0) return {};
  const expires = Date.parse(summary.nextExpiresAt);
  return { resetCredits: summary.availableCount, resetCreditExpiries: summary.availableCount && Number.isFinite(expires) ? [new Date(expires).toISOString()] : [] };
}

export const hasQuota = account => Number.isFinite(account?.resetCredits) || Number.isFinite(account?.creditsBalance) || Object.values(account?.pools ?? {}).some(pool => pool.windows?.length);
export const isAntigravity = driver => driver === "antigravity" || driver === "antigravity-acp";
export function quotaFreshUntil(account) {
  const checked = Date.parse(account.checkedAt);
  let expires = checked + 300000;
  for (const expiry of account.resetCreditExpiries ?? []) {
    const at = Date.parse(expiry);
    if (at > checked) expires = Math.min(expires, at);
  }
  if (isAntigravity(account.driver)) {
    for (const pool of Object.values(account.pools ?? {})) for (const window of pool.windows) {
      const reset = Date.parse(window.resetsAt);
      if (reset > checked) expires = Math.min(expires, reset);
    }
  }
  return expires;
}
const missingScope = account => !account?.quotaScope && (isAntigravity(account?.driver) || account?.pools?.gemini || account?.pools?.["claude-gpt"]);
const verifiedReading = account => hasQuota(account) && !missingScope(account);
const unconfirmed = (id, account) => ({ instanceId: id, driver: account.driver ?? "antigravity", label: account.label, status: "pendingVerification" });

export function staleQuotas(quotas, refreshFailed = false) {
  const result = [];
  for (const [id, account] of Object.entries(quotas ?? {})) {
    if (refreshFailed && account?.status === "proxy") result.push([id, { instanceId: id, label: account.label, status: "proxy" }]);
    else if (verifiedReading(account)) result.push([id, { ...account, status: "ready", stale: true, refreshFailed: refreshFailed || account.refreshFailed }]);
    else if (hasQuota(account) || account?.status === "pendingVerification") result.push([id, unconfirmed(id, account)]);
  }
  return Object.fromEntries(result);
}

export function retainQuotas(previous, next, providers = []) {
  let result = next;
  for (const [id, account] of Object.entries(next)) {
    const old = previous?.[id];
    let value;
    if (hasQuota(account) && missingScope(account)) value = unconfirmed(id, account);
    else if (verifiedReading(old) && !missingScope(account) && old.quotaScope === account.quotaScope &&
        ["idle", "loading", "unavailable", "failed"].includes(account.status) &&
        !providers.some(provider => provider.instanceId === id && provider.needsUsageAccess)) {
      value = { ...account, ...old, status: "ready", stale: true, refreshFailed: ["unavailable", "failed"].includes(account.status) };
    } else continue;
    if (result === next) result = { ...next };
    result[id] = value;
  }
  return result;
}

const safe = value => typeof value === "string" && !value.includes("@") ? value : undefined;
export function quotaCache(storage) {
  let environments;
  try { environments = JSON.parse(storage.getItem(quotaCacheKey)) ?? {}; }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; environments = {}; }
  return {
    read(environmentId) { return staleQuotas(environments[environmentId], true); },
    save(environmentId, quotas) {
      const accounts = Object.fromEntries(Object.entries(quotas).filter(([, account]) => verifiedReading(account)).map(([id, account]) => [
        id, { ...(account.quotaScope && { quotaScope: account.quotaScope, driver: account.driver,
            ...(account.menuScope && { menuScope: account.menuScope }) }),
          plan: safe(account.plan), checkedAt: account.checkedAt, creditsBalance: account.creditsBalance, resetCredits: account.resetCredits, resetCreditExpiries: account.resetCreditExpiries,
          pools: Object.fromEntries(Object.entries(account.pools ?? {}).map(([key, pool]) => [key, {
            label: safe(pool.label), windows: pool.windows.map(({ id, kind, label, usedPercent, remainingPercent, checkedAt, resetsAt,
              windowDurationMins, modelIds }) => ({ id, kind, label: safe(label), usedPercent, remainingPercent, checkedAt, resetsAt,
              windowDurationMins, modelIds }))
          }])) }
      ]));
      if (JSON.stringify(environments[environmentId]) === JSON.stringify(accounts)) return;
      environments = { ...environments, [environmentId]: accounts };
      try { storage.setItem(quotaCacheKey, JSON.stringify(environments)); }
      catch (error) { if (!["QuotaExceededError", "SecurityError"].includes(error.name)) throw error; }
    }
  };
}
