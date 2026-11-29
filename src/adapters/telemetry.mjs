export const telemetryUrls = ["*://ingest.t3.codes/*", "*://*.ingest.t3.codes/*"];

// Serialized by the daemon into the verified T3 main world.
export function setPageTelemetryBlocked(blocked, page = globalThis) {
  const key = Symbol.for("irisrail.telemetry.v1"), active = page[key];
  if (active) {
    if (!blocked) active();
    return;
  }
  if (!blocked) return;
  const blockedUrl = value => {
    try {
      const { hostname } = new URL(value?.url ?? value, page.location.href);
      return hostname === "ingest.t3.codes" || hostname.endsWith(".ingest.t3.codes");
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return false;
    }
  };
  const fetch = page.fetch, beacon = page.navigator.sendBeacon;
  const guardedFetch = function(input, ...args) {
    if (blockedUrl(input)) return Promise.reject(new TypeError("IrisRail blocked T3 telemetry"));
    return fetch.call(this, input, ...args);
  };
  const guardedBeacon = function(url, ...args) {
    return blockedUrl(url) ? false : beacon.call(this, url, ...args);
  };
  page.fetch = guardedFetch;
  page.navigator.sendBeacon = guardedBeacon;
  page[key] = () => {
    if (page.fetch === guardedFetch) page.fetch = fetch;
    if (page.navigator.sendBeacon === guardedBeacon) page.navigator.sendBeacon = beacon;
    delete page[key];
  };
}
