import { randomBytes, createHash } from "node:crypto";

import { openLocalHtml } from "./external-html.mjs";
import { RECOVERY_MAX_BATCH, RECOVERY_MAX_PROMPT } from "../adapters/recovery.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
export const windowHeader = "x-irisrail-window";

export function windowCredentials({ now = Date.now, ttl = 90000, graceMs = 15000 } = {}) {
  const byKey = new Map(), byWindow = new Map();
  function remove(entry) {
    clearTimeout(entry.timer);
    byKey.delete(entry.key);
    entry.window.entries.delete(entry);
    if (!entry.window.entries.size) {
      byWindow.delete(entry.windowId);
      entry.window.lifetime.abort();
    }
  }
  function expireAt(entry, expires) {
    clearTimeout(entry.timer);
    entry.expires = expires;
    entry.timer = setTimeout(() => remove(entry), Math.max(0, expires - now()));
    entry.timer.unref?.();
  }
  function revoke(windowId) {
    const window = byWindow.get(windowId);
    if (!window) return;
    for (const entry of window.entries) remove(entry);
  }
  function admit(value) {
    if (typeof value !== "string" || value.length !== 43) return null;
    const entry = byKey.get(digest(value));
    if (!entry) return null;
    if (entry.expires <= now()) { remove(entry); return null; }
    const { signal } = entry.window.lifetime;
    return { windowId: entry.windowId, signal, valid: () => !signal.aborted && entry.expires > now() };
  }
  return {
    issue(windowId) {
      const at = now();
      const window = byWindow.get(windowId) ?? { entries: new Set(), lifetime: new AbortController() };
      const value = randomBytes(32).toString("base64url"), key = digest(value);
      const entry = { key, window, windowId };
      byWindow.set(windowId, window);
      byKey.set(key, entry);
      window.entries.add(entry);
      expireAt(entry, at + ttl);
      return value;
    },
    confirm(value) {
      const entry = byKey.get(digest(value)), at = now();
      if (!entry || entry.expires <= at) return false;
      // Start the overlap only after the main document acknowledges delivery.
      for (const other of entry.window.entries) {
        if (other !== entry && other.expires > at + graceMs) expireAt(other, at + graceMs);
      }
      return true;
    },
    admit,
    valid: value => !!admit(value),
    revoke,
    clear() { for (const id of byWindow.keys()) revoke(id); }
  };
}

export function revisions() {
  let value = 0;
  const listeners = new Set();
  return {
    value: () => value,
    change() { value++; for (const wake of listeners) wake(); },
    wait(after, response, signal) {
      if (after !== value || signal?.aborted) return Promise.resolve();
      return new Promise(resolve => {
        const wake = () => {
          clearTimeout(timer); listeners.delete(wake); response.off("close", wake);
          signal?.removeEventListener("abort", wake);
          resolve();
        };
        const timer = setTimeout(wake, 20000);
        listeners.add(wake);
        response.once("close", wake);
        signal?.addEventListener("abort", wake, { once: true });
      });
    }
  };
}

export function controlApi({ keys, revision, status, session, sources, privacy, updates, setActivation, launchHtml, setUsage, widgets, menuBar }) {
  const routes = new Map([["/v1/status", "GET"], ["/v1/changes", "GET"], ["/v1/pair", "POST"],
    ["/v1/menu-bar","POST"], ["/v1/usage-options","POST"], ["/v1/widget-sync","POST"], ["/v1/account-alias", "POST"], ["/v1/view", "POST"], ["/v1/refresh-quota", "POST"], ["/v1/quota-wakeup", "POST"], ["/v1/command", "POST"], ["/v1/recover-batch", "POST"], ["/v1/source", "POST"], ["/v1/plugin-updates", "POST"], ["/v1/open-local-html", "POST"], ["/v1/thread-history", "POST"], ["/v1/host-privacy", "GET, POST"], ["/v1/activation", "POST"]]);
  return async (request, response, send) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const method = routes.get(url.pathname), headers = request.headers;
    if (!method) return send(404, '{"error":"not_found"}');
    if (headers.origin !== undefined && headers.origin !== "t3code://app") return send(403, '{"error":"origin"}');
    response.setHeader("access-control-allow-origin", "t3code://app");
    response.setHeader("vary", "Origin");
    if (request.method === "OPTIONS") {
      const allowed = (headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map(item => item.trim());
      if (!method.split(", ").includes(headers["access-control-request-method"]) || !allowed.includes(windowHeader) ||
          !allowed.every(item => [windowHeader, "content-type"].includes(item))) return send(403, '{"error":"preflight"}');
      return send(204, "", { "access-control-allow-methods": method, "access-control-allow-headers": `${windowHeader}, content-type` });
    }
    const unauthorized = () => send(401, '{"error":"window"}');
    const admission = keys.admit(headers[windowHeader]);
    if (!admission) return unauthorized();
    const { valid, signal } = admission;
    if (!method.split(", ").includes(request.method)) return send(405, '{"error":"method"}');
    let body;
    if (request.method === "POST") {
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
      if (!valid()) return unauthorized();
    }
    let result;
    if (setActivation && status().enabled === false && !["/v1/status", "/v1/changes", "/v1/activation"].includes(url.pathname)) {
      return send(409, '{"error":"plugin_paused"}');
    }
    switch (url.pathname) {
      case "/v1/open-local-html":
        try { result = await openLocalHtml(body, session, admission, launchHtml); }
        catch { return send(409, '{"error":"local_html_unavailable"}'); }
        break;
      case "/v1/activation":
        if (!setActivation || ["enabled", "autoActivate"].some(key => Object.hasOwn(body, key) && typeof body[key] !== "boolean") ||
            !["en", "zh", "auto"].includes(body.language) ||
            !["light", "dark", "system"].includes(body.appearance)) return send(400, '{"error":"invalid_activation"}');
        result = await setActivation(body);
        break;
      case "/v1/status": result = status(); break;
      case "/v1/changes":
        await revision.wait(Number(url.searchParams.get("after")), response, signal);
        if (response.destroyed) return;
        result = status();
        break;
      case "/v1/pair":
        result = { environmentId: await session.pair(body.environmentId) };
        break;
      case "/v1/view": {
        if ((body.detailOnly === true && (body.usageAnalysis === true || body.localUsage === true || body.accountUsage === true)) || body.archivedOnly === true) {
          const disconnected = new AbortController();
          const cancel = () => disconnected.abort();
          response.once("close", cancel);
          try { result = await session.view(body, undefined, AbortSignal.any([signal, disconnected.signal])); }
          catch (error) {
            if (response.destroyed || disconnected.signal.aborted) return;
            if (!valid()) return unauthorized();
            if (error.message === "usage_disabled") return send(403, '{"error":"usage_disabled"}');
            throw error;
          } finally { response.off("close", cancel); }
          if (response.destroyed || disconnected.signal.aborted) return;
          break;
        }
        const revoked = Promise.withResolvers();
        signal.addEventListener("abort", revoked.resolve, { once: true });
        const view = async () => {
          const custom = body.shellOnly === true || body.detailOnly === true ? undefined : await sources.forWindow();
          if (valid()) return session.view(body, custom);
        };
        try { result = await Promise.race([view(), revoked.promise]); }
        finally { signal.removeEventListener("abort", revoked.resolve); }
        break;
      }
      case "/v1/command":
        try { result = await session.command(body); }
        catch (error) {
          if (error.code === "fork_no_checkpoint" || error.code === "fork_rejected") return send(409, JSON.stringify({ error: error.code }));
          throw error;
        }
        break;
      case "/v1/recover-batch": {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (typeof body.environmentId !== "string" || !body.environmentId ||
            !Array.isArray(body.items) || body.items.length === 0 || body.items.length > RECOVERY_MAX_BATCH ||
            !text || text.length > RECOVERY_MAX_PROMPT ||
            !body.items.every(item => item && typeof item === "object" && !Array.isArray(item) &&
              typeof item.threadId === "string" && item.threadId.length > 0 &&
              typeof item.expectedRunId === "string" && item.expectedRunId.length > 0)) {
          return send(400, '{"error":"invalid_recovery_batch"}');
        }
        const disconnected = new AbortController();
        const cancel = () => disconnected.abort();
        response.once("close", cancel);
        try { result = await session.recoverBatch(body, AbortSignal.any([signal, disconnected.signal])); }
        catch (error) {
          if (response.destroyed || disconnected.signal.aborted) return;
          if (!valid()) return unauthorized();
          if (error.code === "invalid_recovery_batch") return send(400, JSON.stringify({ error: error.code }));
          throw error;
        } finally { response.off("close", cancel); }
        if (response.destroyed || disconnected.signal.aborted) return;
        break;
      }
      case "/v1/menu-bar":
        if (!menuBar) return send(503, '{"error":"menu_unavailable"}');
        try { result = await menuBar.update(body, admission); }
        catch (error) {
          if (error.message === "invalid_menu_bar") return send(400, '{"error":"invalid_menu_bar"}');
          if (!valid()) return unauthorized();
          return send(503, '{"error":"menu_unavailable"}');
        }
        break;
      case "/v1/usage-options":
        try { result = await setUsage(body,valid); }
        catch { return send(409, '{"error":"usage_scope_changed"}'); }
        break;
      case "/v1/widget-sync":
        if (!widgets) return send(503, '{"error":"widget_unavailable"}');
        try {
          result = await widgets.act(body, { ...admission, valid:() => valid() && !response.destroyed });
        } catch (error) {
          return send(409,JSON.stringify({error:error.widgetCode ?? "widget_unavailable"}));
        }
        break;
      case "/v1/account-alias":
        try { result = session.setAccountAlias(body); }
        catch (error) {
          if (error.message === "invalid_account_alias") return send(400, '{"error":"invalid_account_alias"}');
          if (error.message === "usage_scope_changed") return send(409, '{"error":"usage_scope_changed"}');
          return send(503, '{"error":"account_alias_unavailable"}');
        }
        break;
      case "/v1/refresh-quota":
        result = await session.refreshQuota(body);
        break;
      case "/v1/quota-wakeup":
        if (typeof body.enabled !== "boolean" || !["five", "week"].includes(body.window) || !["gemini", "claude-gpt"].includes(body.pool) ||
            ![body.instanceId, body.environmentId, body.quotaScope, body.generation].every(id => typeof id === "string" && id.length > 0)) {
          return send(400, '{"error":"invalid_wakeup_setting"}');
        }
        try { result = await session.configureWakeup(body); }
        catch { return send(409, '{"error":"quota_wakeup_unavailable"}'); }
        break;
      case "/v1/thread-history":
        result = await session.history(body);
        break;
      case "/v1/host-privacy":
        if (!privacy) return send(503, '{"error":"host_unavailable"}');
        try {
          if (request.method === "POST") result = await privacy.update(body, valid);
          else result = url.searchParams.get("scope") === "network" ? await privacy.network() : await privacy.status();
        }
        catch (error) {
          if (error.message === "window") return unauthorized();
          if (error.message === "invalid_privacy_action") return send(400, JSON.stringify({ error: error.message }));
          if (error.message === "host_settings_changed") return send(409, JSON.stringify({ error: error.message }));
          return send(503, '{"error":"host_unavailable"}');
        }
        break;
      case "/v1/plugin-updates":
        if (!updates) return send(503, '{"error":"updates_unavailable"}');
        try { result = await updates.act(body, admission.windowId); }
        catch (error) {
          if (error.message === "invalid_update_action") return send(409, '{"error":"invalid_update_action"}');
          throw error;
        }
        break;
      case "/v1/source":
        try {
          if (Object.keys(body).length !== 1) return send(400, '{"error":"invalid_source"}');
          if (body.retry === true) await sources.retry();
          else if (body.url === "") await sources.remove();
          else return send(400, '{"error":"invalid_source"}');
        } catch (error) {
          if (!valid()) return unauthorized();
          if (error.code === "source_read_failed") return send(502, '{"error":"source_read_failed"}');
          throw error;
        }
        result = status();
        break;
    }
    if (!valid()) return unauthorized();
    return send(200, JSON.stringify(result));
  };
}
