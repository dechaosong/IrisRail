import { randomBytes, createHash } from "node:crypto";

const digest = value => createHash("sha256").update(value).digest("hex");
export const windowHeader = "x-irisrail-window";

export function windowCredentials({ now = Date.now, ttl = 90000 } = {}) {
  const byKey = new Map(), byWindow = new Map();
  function revoke(windowId) {
    const previous = byWindow.get(windowId);
    byKey.delete(previous);
    byWindow.delete(windowId);
  }
  return {
    issue(windowId) {
      revoke(windowId);
      const value = randomBytes(32).toString("base64url"), key = digest(value);
      byKey.set(key, { windowId, expires: now() + ttl });
      byWindow.set(windowId, key);
      return value;
    },
    valid(value) {
      if (typeof value !== "string" || value.length !== 43) return false;
      const entry = byKey.get(digest(value));
      return !!entry && entry.expires > now();
    },
    revoke
  };
}

export function revisions() {
  let value = 0;
  const listeners = new Set();
  return {
    value: () => value,
    change() { value++; for (const wake of listeners) wake(); },
    wait(after, response) {
      if (after !== value) return Promise.resolve();
      return new Promise(resolve => {
        const wake = () => { clearTimeout(timer); listeners.delete(wake); response.off("close", wake); resolve(); };
        const timer = setTimeout(wake, 20000);
        listeners.add(wake);
        response.once("close", wake);
      });
    }
  };
}

export function controlApi({ keys, revision, status, session, sources }) {
  const routes = new Map([["/v1/status", "GET"], ["/v1/changes", "GET"], ["/v1/pair", "POST"],
    ["/v1/view", "POST"], ["/v1/refresh-quota", "POST"], ["/v1/command", "POST"], ["/v1/source", "POST"]]);
  return async (request, response, send) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const method = routes.get(url.pathname), headers = request.headers;
    if (!method) return send(404, '{"error":"not_found"}');
    if (headers.origin !== undefined && headers.origin !== "t3code://app") return send(403, '{"error":"origin"}');
    response.setHeader("access-control-allow-origin", "t3code://app");
    response.setHeader("vary", "Origin");
    if (request.method === "OPTIONS") {
      const allowed = (headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map(item => item.trim());
      if (headers["access-control-request-method"] !== method || !allowed.includes(windowHeader) ||
          !allowed.every(item => [windowHeader, "content-type"].includes(item))) return send(403, '{"error":"preflight"}');
      return send(204, "", { "access-control-allow-methods": method, "access-control-allow-headers": `${windowHeader}, content-type` });
    }
    const valid = () => keys.valid(headers[windowHeader]);
    if (!valid()) return send(401, '{"error":"window"}');
    if (request.method !== method) return send(405, '{"error":"method"}');
    let body;
    if (method === "POST") {
      if (headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return send(415, '{"error":"json_required"}');
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 8192) return send(413, '{"error":"size"}');
        chunks.push(chunk);
      }
      try { body = JSON.parse(Buffer.concat(chunks)); } catch { return send(400, '{"error":"json"}'); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return send(400, '{"error":"object"}');
      if (!valid()) return send(401, '{"error":"window"}');
    }
    let result;
    switch (url.pathname) {
      case "/v1/status": result = status(); break;
      case "/v1/changes":
        await revision.wait(Number(url.searchParams.get("after")), response);
        if (response.destroyed) return;
        result = status();
        break;
      case "/v1/pair":
        result = { environmentId: await session.pair(body.environmentId) };
        break;
      case "/v1/view":
        result = await session.view(body, await sources.forWindow());
        break;
      case "/v1/command":
        result = await session.command(body);
        break;
      case "/v1/refresh-quota":
        result = await session.refreshQuota(body);
        break;
      case "/v1/source":
        await sources.set(body.url);
        result = status();
        break;
    }
    if (!valid()) return send(401, '{"error":"window"}');
    send(200, JSON.stringify(result));
  };
}
