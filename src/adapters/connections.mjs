import { httpReader } from "./snapshots.mjs";
import { applyConfig, createRpc } from "./rpc.mjs";
import { createUsageReader, missingWindows } from "./usage.mjs";
import { quotaWindows } from "./metrics.mjs";

export function sameOriginConnection(page, fetcher = page.fetch.bind(page), changed) {
  let identity, rpc, live, stream, lastAttempt = -Infinity, closed = false;
  const usage = createUsageReader(input => rpc.request("server.getUsageSummary", input), changed);
  function subscribe() {
    if (!changed || closed || stream || Date.now() - lastAttempt < 10000) return;
    lastAttempt = Date.now();
    rpc ??= createRpc({ origin: page.location.origin, fetcher, Socket: page.WebSocket, credentials: "same-origin" });
    stream = rpc.request("subscribeServerConfig", { usageLimitSources: true }, event => {
      const next = applyConfig(live, event);
      if (next !== live) { live = next; changed(); }
    }).catch(() => {}).finally(() => { stream = null; });
  }
  const resolve = async (environmentId, signal) => {
    if (!["https:", "http:"].includes(page.location.protocol)) return null;
    const reader = httpReader(page.location.origin, fetcher);
    if (identity === undefined) {
      const descriptor = await reader.descriptor(signal);
      if (signal.aborted) return null;
      identity = descriptor.orchestrationProtocolVersion === 2 ? descriptor.environmentId : null;
    }
    if (identity !== environmentId) return null;
    subscribe();
    return { ...reader, environmentId, async limits(detail, cached) {
      const config = live ?? cached;
      const provider = config?.providers?.find(item => item.instanceId === detail?.providerInstanceId);
      const missing = missingWindows(provider, quotaWindows(config, provider?.instanceId, detail?.model));
      return { config, local: missing.length && rpc ? await usage(provider.driver, missing) : {} };
    } };
  };
  resolve.close = () => { closed = true; rpc?.close(); };
  return resolve;
}
