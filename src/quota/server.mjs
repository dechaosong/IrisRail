import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { quotaLimit, validateQuota } from "./schema.mjs";

function sizeCheck(length) {
  if (length >= quotaLimit) throw new RangeError("配额响应必须小于 1 MiB");
}

async function localJson(path) {
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new TypeError("配额来源必须是普通文件");
    sizeCheck(info.size);
    const chunks = [];
    let total = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      total += chunk.length;
      sizeCheck(total);
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks, total));
  } finally { await handle.close(); }
}

export async function fetchQuotaJson(url, options = {}, fetcher = fetch) {
  const response = await fetcher(url, { ...options, redirect: "error" });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`配额来源 HTTP ${response.status}`); }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    sizeCheck(total);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, total));
}

export function fileSource(config) {
  if (!config) return async () => ({ version: 1, accounts: [] });
  const path = resolve(config);
  return async () => {
    const value = await localJson(path);
    if (value?.version === 1) return value;
    const keys = Object.keys(value ?? {});
    if (keys.length !== 1 || !["stateFile", "provider"].includes(keys[0]) || typeof value[keys[0]] !== "string") {
      throw new TypeError("配置需指定 stateFile 或 provider");
    }
    const target = resolve(dirname(path), value[keys[0]]);
    if (keys[0] === "stateFile") return localJson(target);
    const url = pathToFileURL(target);
    url.searchParams.set("mtime", String((await stat(target, { bigint: true })).mtimeNs));
    const plugin = await import(url.href);
    if (typeof plugin.collect !== "function") throw new TypeError("provider 需导出 collect 函数");
    return plugin.collect({ fetchQuotaJson });
  };
}

const digest = value => createHash("sha256").update(value).digest();

export function createQuotaServer({ source = fileSource(), managementKey, controller } = {}) {
  if (managementKey !== undefined && (typeof managementKey !== "string" || !managementKey.trim())) throw new Error("management key 不能为空");
  const expected = managementKey === undefined ? null : digest(`Bearer ${managementKey}`);
  const server = createServer(async (request, response) => {
    function send(status, body, extra = {}) {
      response.writeHead(status, {
        "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
        "x-content-type-options": "nosniff", "x-irisrail-quota": "1", "content-length": Buffer.byteLength(body), ...extra
      });
      response.end(body);
    }
    if (request.headers.host !== `127.0.0.1:${server.address()?.port}`) return send(403, '{"error":"host"}');
    if (controller && request.url?.startsWith("/v1/")) {
      try { await controller(request, response, send); }
      catch { if (!response.headersSent && !response.destroyed) send(503, '{"error":"operation_unavailable"}'); }
      return;
    }
    if (!["/quota.json", "/healthz"].includes(request.url)) return send(404, '{"error":"not_found"}');
    if (request.method !== "GET") return send(405, '{"error":"method"}', { allow: "GET" });
    if (expected && !timingSafeEqual(expected, digest(request.headers.authorization ?? ""))) {
      return send(401, '{"error":"unauthorized"}', { "www-authenticate": "Bearer" });
    }
    if (request.url === "/healthz") return send(200, '{"service":"irisrail","version":1}');
    try {
      const body = JSON.stringify(validateQuota(await source()));
      sizeCheck(Buffer.byteLength(body));
      send(200, body);
    } catch {
      send(503, '{"error":"invalid_or_unavailable_quota_source"}');
    }
  });
  return server;
}

export async function listenQuota({ port = 47331, config, managementKey, source = fileSource(config), controller } = {}) {
  const server = createQuotaServer({ source, managementKey, controller });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
  });
  return server;
}
