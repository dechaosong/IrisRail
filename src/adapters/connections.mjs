import { httpReader, shellData } from "./snapshots.mjs";
import { applyConfig, createRpc } from "./rpc.mjs";
import { readThreadUsage } from "./usage-analysis.mjs";

export function sameOriginConnection(page, fetcher = page.fetch.bind(page), changed) {
  let identity, rpc, live, stream, lastAttempt = -Infinity, closed = false;
  const transport = () => rpc ??= createRpc({ origin: page.location.origin, fetcher, Socket: page.WebSocket, credentials: "same-origin" });
  function subscribe() {
    if (!changed || closed || stream || Date.now() - lastAttempt < 10000) return;
    lastAttempt = Date.now();
    stream = transport().request("subscribeServerConfig", { usageLimitSources: true }, event => {
      const next = applyConfig(live, event);
      if (next !== live) { live = next; changed(); }
    }).catch(() => {}).finally(() => { stream = null; });
  }
  async function siteEnvironment(signal) {
    if (!["https:", "http:"].includes(page.location.protocol)) return null;
    if (identity === undefined) {
      const descriptor = await httpReader(page.location.origin, fetcher).descriptor(signal);
      if (signal.aborted) return null;
      identity = descriptor.orchestrationProtocolVersion === 2 ? descriptor.environmentId : null;
    }
    return identity;
  }
  const resolve = async (environmentId, signal) => {
    await siteEnvironment(signal);
    if (identity !== environmentId) return null;
    subscribe();
    const reader = httpReader(page.location.origin, fetcher);
    const turnItem = (threadId, itemId, signal) => transport().request("orchestration.getTurnItem", { threadId, itemId }, null, false, signal);
    return { ...reader, environmentId, turnItem,
      archivedShell: signal => transport().request("orchestration.getArchivedShellSnapshot", {}, null, false, signal).then(snapshot => {
        const parsed = shellData(snapshot);
        if (!parsed) throw new Error("invalid_archived_shell");
        return parsed;
      }),
      usage: (ref, options, signal) => ref?.environmentId === environmentId && ref?.threadId
        ? readThreadUsage(reader, ref, options, turnItem, signal) : Promise.resolve(null),
      fork: command => transport().request("orchestration.dispatchCommand", command), limits: (detail, cached) => ({ config: live ?? cached }) };
  };
  resolve.verified = environmentId => identity === environmentId && !closed;
  resolve.siteEnvironment = siteEnvironment;
  resolve.environmentId = () => identity;
  resolve.close = () => { closed = true; rpc?.close(); };
  resolve.localEnvironment = () => ["localhost", "127.0.0.1", "[::1]"].includes(page.location.hostname) ? identity : null;
  return resolve;
}
