import { httpReader } from "./snapshots.mjs";
import { applyConfig, createRpc } from "./rpc.mjs";

export function sameOriginConnection(page, fetcher = page.fetch.bind(page), changed) {
  let identity, rpc, live, stream, lastAttempt = -Infinity, closed = false;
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
    return { ...reader, environmentId, limits: (detail, cached) => ({ config: live ?? cached }) };
  };
  resolve.close = () => { closed = true; rpc?.close(); };
  resolve.localEnvironment = () => ["localhost", "127.0.0.1", "[::1]"].includes(page.location.hostname) ? identity : null;
  return resolve;
}
