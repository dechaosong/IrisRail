import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { readAntigravityInput } from "./antigravity-input.mjs";
import { readCodexInputComposition } from "./codex-input-composition.mjs";
import { readRoutes } from "./quota-probes.mjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const count = n => Number.isSafeInteger(n) && n >= 0;
const magpieParts = new Map(Object.entries({ system:"system", tools:"definitions", skills:"skills",
  memory:"memory", files:"files", results:"tool", chat:"dialogue" }));

function routingDirectory() {
  const base = process.env.XDG_CONFIG_HOME;
  return join(base && isAbsolute(base) ? base : join(homedir(), ".config"), "magpie", "routing");
}

function localDay(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function countedParts(route, request) {
  const prompt = route.prompt;
  if (route.done !== true || !(route.status >= 200 && route.status < 300) || prompt?.counted !== true ||
      prompt.held || prompt.tokens !== request.input || !Array.isArray(prompt.parts) ||
      (route.out != null && route.out !== request.output)) return null;
  const result = { source:"magpie", other:0 };
  let sum = 0;
  for (const part of prompt.parts) {
    if (!count(part?.tokens)) return null;
    const key = magpieParts.get(part.kind) ?? "other";
    result[key] = (result[key] ?? 0) + part.tokens;
    sum += part.tokens;
  }
  return sum === request.input && sum > result.other ? result : null;
}

// Magpie stores a request in the local day of its start, including numbered
// shards and gzipped past days. Only inspect rows containing the response ID.
export async function readMagpieInputComposition(directory, request, signal) {
  if (!request.responseId || !Number.isFinite(request.at)) return null;
  const today = localDay(request.at), days = new Set([today]);
  const midnight = new Date(request.at);
  midnight.setHours(0, 0, 0, 0);
  if (request.startedAt < midnight.getTime()) days.add(localDay(midnight.getTime() - 1));
  let match, bytes = 0;
  const names = await readdir(directory, { withFileTypes:true }).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  // Routing records have no per-response disk index. Bound interactive work
  // even for very large compressed days and keep the native fallback available.
  for (const file of names) {
    if (!file.isFile() || !days.has(file.name.slice(0,10)) || !/^\d{4}-\d\d-\d\d(?:\.\d+)?\.jsonl(?:\.gz)?$/.test(file.name)) continue;
    signal?.throwIfAborted();
    const raw = createReadStream(join(directory, file.name), { signal });
    const input = file.name.endsWith(".gz") ? raw.pipe(createGunzip()) : raw;
    if (input !== raw) raw.on("error", error => input.destroy(error));
    const lines = createInterface({ input, crlfDelay:Infinity });
    try {
      for await (const line of lines) {
        bytes += Buffer.byteLength(line) + 1;
        if (bytes > 64 * 1024 * 1024) return null;
        if (!line.includes(request.responseId)) continue;
        let route;
        try { route = JSON.parse(line); } catch { continue; }
        if (route.responseId !== request.responseId || route.session !== request.sessionId) continue;
        if (match !== undefined) return null;
        match = countedParts(route, request);
      }
    } finally {
      lines.close();
      input.destroy();
      raw.destroy();
    }
  }
  signal?.throwIfAborted();
  return match ?? null;
}

// Keep only verified receipt identities and numeric estimates in memory.
// Reopening the inspector may reuse a result. The all-session index never
// registers receipts or reads native files.
export function requestInputSources({ stateDir, settingsReader = readRoutes, codex = readCodexInputComposition,
  magpie = readMagpieInputComposition, antigravity = readAntigravityInput, now = Date.now } = {}) {
  const entries = new Map();
  function register(row, request) {
    const key = createHash("sha256").update(JSON.stringify(request)).digest("base64url");
    const entry = entries.get(key) ?? { request };
    entries.delete(key);
    entries.set(key, entry);
    if (entries.size > 1024) entries.delete(entries.keys().next().value);
    row.localInputKey = key;
  }
  function remember(snapshot, ref, data) {
    const p = snapshot?.projection;
    if (!data?.rows || p?.thread?.id !== ref.threadId || data.environmentId !== ref.environmentId) return;
    const turns = new Map(p.providerTurns.map(t => [t.id, t]));
    const providers = new Map((p.providerThreads ?? []).filter(t => t.appThreadId === ref.threadId).map(t => [t.id, t]));
    for (const row of data.rows) {
      const turn = turns.get(row.id), provider = providers.get(turn?.providerThreadId);
      const thread = turn?.nativeThreadRef ?? provider?.nativeThreadRef, native = turn?.nativeTurnRef;
      if (!provider?.providerInstanceId) continue;
      const owner = { environmentId:ref.environmentId, threadId:ref.threadId, rowId:row.id, instanceId:provider.providerInstanceId };
      if (provider.driver === "antigravity") {
        const receipt = turn.turnTokenUsage, startedAt = Date.parse(turn.startedAt), at = Date.parse(turn.completedAt);
        if (turn.status !== "completed" || thread?.driver !== provider.driver || thread.strength !== "strong" ||
            !uuid.test(thread.nativeId) || !count(startedAt) || !count(at) || at < startedAt ||
            native && (native.driver !== provider.driver ||
              native.strength === "weak" && native.nativeId !== `${thread.nativeId}:turn:${turn.ordinal}`) ||
            receipt?.usageScope !== "main_agent" || receipt.usageStatus !== "complete" ||
            ![receipt.inputTokens, receipt.cachedInputTokens, receipt.outputTokens].every(count) ||
            receipt.cachedInputTokens > receipt.inputTokens) continue;
        register(row, { ...owner, driver:provider.driver, sessionId:thread.nativeId, startedAt, at,
          input:receipt.inputTokens, cached:receipt.cachedInputTokens, output:receipt.outputTokens });
        continue;
      }
      const usage = turn?.tokenUsage, at = Date.parse(usage?.updatedAt);
      if (provider.driver !== "codex" || thread?.driver !== "codex" || native?.driver !== "codex" ||
          thread.strength !== "strong" || native.strength !== "strong" || !uuid.test(thread.nativeId) || !uuid.test(native.nativeId) ||
          !Number.isFinite(at) || !count(usage.inputTokens) || !usage.inputTokens || !count(usage.outputTokens)) continue;
      register(row, { ...owner,
        sessionId:thread.nativeId, turnId:native.nativeId, at, startedAt:Date.parse(turn.startedAt),
        input:usage.inputTokens, output:usage.outputTokens, cached:count(usage.cachedInputTokens) ? usage.cachedInputTokens : null });
    }
  }
  async function codexDetails(r, signal) {
    const routes = await settingsReader([r.instanceId], stateDir);
    const route = routes?.[r.instanceId];
    if (!route) return null;
    const home = route.home || process.env.CODEX_HOME || join(homedir(), ".codex");
    const homes = [...new Set([route.shadowHome, home].filter(path => path && isAbsolute(path)))];
    let native;
    for (const path of homes) {
      signal?.throwIfAborted();
      native = await codex({ ...r, home:path }, signal);
      if (native) break;
    }
    let result = native?.composition ?? null;
    if (native?.responseId) {
      try {
        result = await magpie(routingDirectory(), { ...r, responseId:native.responseId, at:native.at }, signal) ?? result;
      } catch { signal?.throwIfAborted(); }
    }
    return result && { composition:result };
  }
  async function readDetails(ref, rowId, key, signal) {
    const entry = entries.get(key), r = entry?.request;
    if (!r || r.environmentId !== ref.environmentId || r.threadId !== ref.threadId || r.rowId !== rowId) return null;
    signal?.throwIfAborted();
    if (entry.until > now()) return entry.result;
    const result = r.driver === "antigravity" ? await antigravity({ ...r, stateDir }, signal) : await codexDetails(r, signal);
    signal?.throwIfAborted();
    entry.result = result;
    entry.until = result?.composition?.source === "magpie" ? Infinity : now() + 60_000;
    return result;
  }
  return { remember, readDetails, read:async (...args) => (await readDetails(...args))?.composition ?? null, clear:() => entries.clear() };
}
