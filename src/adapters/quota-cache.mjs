export const quotaCacheKey = "irisrail.quotas.cache.v1";

export const hasQuota = account => Object.values(account?.pools ?? {}).some(pool => pool.windows?.length);

export function staleQuotas(quotas, refreshFailed = false) {
  return Object.fromEntries(Object.entries(quotas ?? {}).filter(([, account]) => hasQuota(account)).map(([id, account]) =>
    [id, { ...account, status: "ready", stale: true, refreshFailed: refreshFailed || account.refreshFailed }]));
}

export function retainQuotas(previous, next) {
  let result = next;
  for (const [id, account] of Object.entries(next)) {
    const old = previous?.[id];
    if (!hasQuota(old) || !["idle", "loading", "unavailable", "failed"].includes(account.status)) continue;
    if (result === next) result = { ...next };
    result[id] = { ...account, ...old, status: "ready", stale: true,
      refreshFailed: ["unavailable", "failed"].includes(account.status) };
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
      const accounts = Object.fromEntries(Object.entries(quotas).filter(([, account]) => hasQuota(account)).map(([id, account]) => [
        id, { plan: safe(account.plan), checkedAt: account.checkedAt, creditsBalance: account.creditsBalance, resetCredits: account.resetCredits,
          pools: Object.fromEntries(Object.entries(account.pools).map(([key, pool]) => [key, {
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
