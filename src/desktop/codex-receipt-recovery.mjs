import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { resolveCodexRolloutPath } from "./codex-input-composition.mjs";
import { readRoutes } from "./quota-probes.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLLBACK_TYPE_RE = /(?:^|_)rolled_back$|(?:^|_)rollback$/i;
const TERMINAL_TURN_STATUSES = new Set(["interrupted", "cancelled", "failed", "completed"]);
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_LINE_BYTES = 32 * 1024 * 1024;
const MAX_CACHED_FILES = 64;
const NEEDLE_USAGE_RECORD = Buffer.from('"token_usage_record"');
const NEEDLE_SESSION_META = Buffer.from('"session_meta"');
const NEEDLE_ROLLED_BACK = Buffer.from("rolled_back");
const NEEDLE_ROLLBACK = Buffer.from("rollback");

const isPlainObject = value => value != null && typeof value === "object" && !Array.isArray(value);
const isNonNegInt = value => Number.isSafeInteger(value) && value >= 0;
const isUuid = value => typeof value === "string" && UUID_RE.test(value);
const hasTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const modelName = value => typeof value === "string" ? value.trim() || null : null;

function isRelevantLine(buf) {
  return buf.includes(NEEDLE_USAGE_RECORD) || buf.includes(NEEDLE_SESSION_META) ||
    buf.includes(NEEDLE_ROLLED_BACK) || buf.includes(NEEDLE_ROLLBACK);
}

function sameUsageCounts(a, b) {
  return a.input === b.input && a.output === b.output && a.cached === b.cached && a.written === b.written;
}

// Read only session_meta and token_usage_record lines from a validated Codex
// rollout JSONL without decoding prompt, message or tool-output bodies.
export async function readCodexRolloutReceipts(filePath, sessionId, signal) {
  signal?.throwIfAborted();
  if (typeof filePath !== "string" || !filePath || !isUuid(sessionId)) return null;
  const info = await lstat(filePath).catch(() => null);
  signal?.throwIfAborted();
  if (!info?.isFile() || info.size > MAX_FILE_BYTES) return null;

  let metaSeen = false;
  let metaId = null;
  let parentThreadId = null;
  let rejected = false;
  let activeTurnId = null;
  const closedTurns = new Set();
  const turns = new Map();

  function getTurn(turnId) {
    let entry = turns.get(turnId);
    if (!entry) {
      entry = {
        input: 0,
        output: 0,
        cached: 0,
        written: 0,
        hasCached: true,
        hasWritten: true,
        models: new Set(),
        seenResponses: new Map(),
        missingResponseId: false,
        lastTurnUsage: null,
        records: 0,
        invalid: false
      };
      turns.set(turnId, entry);
    }
    return entry;
  }

  function processLine(lineBuf) {
    if (!lineBuf.length || !isRelevantLine(lineBuf)) return true;
    let obj;
    try { obj = JSON.parse(lineBuf.toString("utf8")); } catch { return true; }
    if (!isPlainObject(obj)) return true;
    const type = obj.type, payload = obj.payload;

    if (type === "session_meta") {
      if (!isPlainObject(payload) || !isUuid(payload.id)) { rejected = true; return false; }
      if (metaSeen && metaId !== payload.id) { rejected = true; return false; }
      metaSeen = true;
      metaId = payload.id;
      if (metaId !== sessionId) { rejected = true; return false; }
      const parent = payload.source?.subagent?.thread_spawn?.parent_thread_id;
      if (parent != null) {
        if (!isUuid(parent) || (parentThreadId != null && parentThreadId !== parent)) {
          rejected = true;
          return false;
        }
        parentThreadId = parent;
      }
      return true;
    }

    if (ROLLBACK_TYPE_RE.test(type || "") || (type === "event_msg" && isPlainObject(payload) && ROLLBACK_TYPE_RE.test(payload.type || ""))) {
      const targetTurn = isPlainObject(payload) && typeof payload.turn_id === "string" ? payload.turn_id : activeTurnId;
      if (targetTurn) getTurn(targetTurn).invalid = true;
      return true;
    }

    if (type !== "token_usage_record") return true;
    if (!isPlainObject(payload)) { rejected = true; return false; }

    const recThreadId = payload.thread_id;
    const recSessionId = payload.session_id;
    const ownsThread = recThreadId != null ? recThreadId === sessionId : recSessionId === sessionId;
    const ownsSession = recSessionId == null || recSessionId === sessionId ||
      (parentThreadId != null && recSessionId === parentThreadId && recThreadId === sessionId);
    if (!ownsThread || !ownsSession) {
      rejected = true;
      return false;
    }

    const recTurnId = typeof payload.turn_id === "string" && payload.turn_id.trim() ? payload.turn_id.trim() : null;
    if (!recTurnId) {
      if (activeTurnId) getTurn(activeTurnId).invalid = true;
      return true;
    }

    if (recTurnId !== activeTurnId) {
      if (activeTurnId != null) closedTurns.add(activeTurnId);
      activeTurnId = recTurnId;
    }
    const turn = getTurn(recTurnId);
    if (closedTurns.has(recTurnId)) {
      turn.invalid = true;
      return true;
    }

    const usage = payload.usage;
    if (!isPlainObject(usage) || !isNonNegInt(usage.input_tokens) || !isNonNegInt(usage.output_tokens)) {
      turn.invalid = true;
      return true;
    }
    const input = usage.input_tokens;
    const output = usage.output_tokens;
    const cached = isNonNegInt(usage.cached_input_tokens) && usage.cached_input_tokens <= input ? usage.cached_input_tokens : null;
    const rawWritten = usage.cache_write_input_tokens;
    const written = isNonNegInt(rawWritten) && rawWritten + (cached ?? 0) <= input ? rawWritten : null;
    const counts = { input, output, cached, written };

    const responseId = typeof payload.response_id === "string" && payload.response_id.trim() ? payload.response_id.trim() : null;
    if (responseId) {
      const prior = turn.seenResponses.get(responseId);
      if (prior) {
        if (!sameUsageCounts(prior, counts)) turn.invalid = true;
      } else {
        turn.seenResponses.set(responseId, counts);
        turn.input += input;
        turn.output += output;
        if (cached != null) turn.cached += cached;
        else turn.hasCached = false;
        if (written != null) turn.written += written;
        else turn.hasWritten = false;
        turn.records++;
      }
    } else {
      turn.missingResponseId = true;
      turn.input += input;
      turn.output += output;
      if (cached != null) turn.cached += cached;
      else turn.hasCached = false;
      if (written != null) turn.written += written;
      else turn.hasWritten = false;
      turn.records++;
    }

    const model = modelName(payload.model);
    if (model) turn.models.add(model);
    if (isPlainObject(payload.turn_token_usage)) turn.lastTurnUsage = payload.turn_token_usage;
    return true;
  }

  const stream = createReadStream(filePath, { highWaterMark: 256 * 1024, signal });
  let pendingParts = [];
  let pendingBytes = 0;
  let skippingOversized = false;
  let linesSeen = 0;
  let totalBytes = 0;

  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      totalBytes += chunk.length;
      if (totalBytes > MAX_FILE_BYTES) { rejected = true; break; }
      let start = 0;
      while (start < chunk.length) {
        const nl = chunk.indexOf(0x0a, start);
        if (nl === -1) {
          const tail = chunk.subarray(start);
          if (!skippingOversized) {
            if (pendingBytes + tail.length > MAX_LINE_BYTES) {
              pendingParts = [];
              pendingBytes = 0;
              skippingOversized = true;
            } else {
              pendingParts.push(tail);
              pendingBytes += tail.length;
            }
          }
          break;
        }
        const piece = chunk.subarray(start, nl);
        start = nl + 1;
        if (skippingOversized) {
          skippingOversized = false;
          continue;
        }
        let lineBuf;
        if (pendingParts.length) {
          if (pendingBytes + piece.length > MAX_LINE_BYTES) {
            pendingParts = [];
            pendingBytes = 0;
            continue;
          }
          pendingParts.push(piece);
          lineBuf = Buffer.concat(pendingParts, pendingBytes + piece.length);
          pendingParts = [];
          pendingBytes = 0;
        } else {
          lineBuf = piece;
        }
        if (lineBuf.length && lineBuf[lineBuf.length - 1] === 0x0d) {
          lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
        }
        if (!processLine(lineBuf)) break;
        if (++linesSeen % 512 === 0) await yieldTurn(undefined, { signal });
      }
      if (rejected) break;
    }
    if (!rejected && !skippingOversized && pendingParts.length) {
      let lineBuf = Buffer.concat(pendingParts, pendingBytes);
      if (lineBuf.length && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      processLine(lineBuf);
    }
  } finally {
    stream.destroy();
  }

  signal?.throwIfAborted();
  if (rejected || !metaSeen || metaId !== sessionId) return null;

  const verified = new Map();
  for (const [turnId, turn] of turns) {
    if (turn.invalid || turn.records === 0) continue;
    const summary = turn.lastTurnUsage;
    if (summary) {
      if (summary.input_tokens !== turn.input || summary.output_tokens !== turn.output) continue;
      if (turn.hasCached && isNonNegInt(summary.cached_input_tokens) && summary.cached_input_tokens !== turn.cached) continue;
      if (turn.hasWritten && isNonNegInt(summary.cache_write_input_tokens) && summary.cache_write_input_tokens !== turn.written) continue;
    } else if (turn.missingResponseId) {
      continue;
    }
    verified.set(turnId, {
      input: turn.input,
      output: turn.output,
      cached: turn.hasCached ? turn.cached : null,
      written: turn.hasWritten ? turn.written : null,
      models: [...turn.models],
      source: "local_codex"
    });
  }
  return verified;
}

// Collect finished, owned Codex turns in a T3 projection that lack a T3 receipt.
function missingCodexTurns(snapshot, ref) {
  const p = snapshot?.projection, thread = p?.thread;
  if (!ref?.threadId || thread?.id !== ref.threadId ||
      (ref.environmentId && snapshot.environmentId && snapshot.environmentId !== ref.environmentId) ||
      !Array.isArray(p.providerTurns) || !Array.isArray(p.runs)) return [];

  const runs = new Map(p.runs.filter(r => r.threadId === ref.threadId).map(r => [r.id, r]));
  const nodes = new Map((p.nodes ?? []).filter(n => n.threadId === ref.threadId).map(n => [n.id, n]));
  const attempts = (p.attempts ?? []).filter(a => runs.has(a.runId));
  const byAttempt = new Map(attempts.map(a => [a.id, a]));
  const byTurn = new Map(attempts.map(a => [a.providerTurnId, a]));
  const providers = new Map((p.providerThreads ?? []).filter(v => !v.appThreadId || v.appThreadId === ref.threadId).map(v => [v.id, v]));

  const owned = new Set();
  const nativeTurnCounts = new Map();
  const measuredNativeTurns = new Set();
  const rawCandidates = [];

  for (const turn of p.providerTurns) {
    const attempt = byAttempt.get(turn.runAttemptId) ?? byTurn.get(turn.id);
    const node = nodes.get(turn.nodeId);
    const run = runs.get(attempt?.runId ?? node?.runId ?? turn.runId);
    const childTurn = !run && !attempt && turn.runAttemptId == null && turn.runId == null &&
      thread.lineage?.relationshipToParent === "subagent" && node?.kind === "root_turn" && node.runId === null &&
      node.providerTurnId === turn.id && node.providerThreadId === turn.providerThreadId;
    if (!turn.providerThreadId || owned.has(turn.id) ||
        !(childTurn || (run && turn.providerThreadId === (attempt?.providerThreadId ?? run.providerThreadId)))) continue;
    owned.add(turn.id);
    if (turn.promptDropped || turn.turnTokenUsage?.localCommand ||
        (turn.turnTokenUsage?.usageScope && turn.turnTokenUsage.usageScope !== "main_agent")) continue;

    const provider = providers.get(turn.providerThreadId);
    const threadRef = turn.nativeThreadRef ?? provider?.nativeThreadRef;
    const turnRef = turn.nativeTurnRef;
    const key = provider?.driver === "codex" && threadRef?.driver === "codex" && turnRef?.driver === "codex" &&
      threadRef.strength === "strong" && turnRef.strength === "strong" &&
      isUuid(threadRef.nativeId) && isUuid(turnRef.nativeId)
      ? `${threadRef.nativeId}:${turnRef.nativeId}` : null;

    const r = turn.turnTokenUsage;
    const measured = r?.usageScope === "main_agent" && ["complete", "partial"].includes(r.usageStatus);
    if (key) {
      nativeTurnCounts.set(key, (nativeTurnCounts.get(key) ?? 0) + 1);
      if (measured) measuredNativeTurns.add(key);
    }
    if (measured || !key || !provider?.providerInstanceId) continue;

    const terminal = turn.status != null ? TERMINAL_TURN_STATUSES.has(turn.status) : hasTimestamp(turn.completedAt);
    if (!terminal) continue;

    rawCandidates.push({
      rowId: turn.id,
      instanceId: provider.providerInstanceId,
      sessionId: threadRef.nativeId,
      turnId: turnRef.nativeId,
      nativeKey: key
    });
  }

  return rawCandidates.filter(c => !measuredNativeTurns.has(c.nativeKey) && nativeTurnCounts.get(c.nativeKey) === 1);
}

export function codexReceiptRecovery({
  stateDir,
  settingsReader = readRoutes,
  resolveRollout = resolveCodexRolloutPath,
  readRollout = readCodexRolloutReceipts
} = {}) {
  const fileCache = new Map();

  function cacheGet(key) {
    if (!fileCache.has(key)) return undefined;
    const value = fileCache.get(key);
    fileCache.delete(key);
    fileCache.set(key, value);
    return value;
  }

  function cacheSet(key, value) {
    fileCache.delete(key);
    fileCache.set(key, value);
    if (fileCache.size > MAX_CACHED_FILES) fileCache.delete(fileCache.keys().next().value);
  }

  async function readSession(homes, sessionId, signal) {
    for (const home of homes) {
      signal?.throwIfAborted();
      const filePath = await resolveRollout(home, sessionId, signal).catch(error => {
        if (signal?.aborted) throw error;
        return null;
      });
      if (!filePath) continue;
      const info = await lstat(filePath).catch(() => null);
      signal?.throwIfAborted();
      if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
      const cacheKey = `${filePath}:${info.mtimeMs}:${info.size}`;
      const cached = cacheGet(cacheKey);
      if (cached !== undefined) return cached;
      const parsed = await readRollout(filePath, sessionId, signal).catch(error => {
        if (signal?.aborted) throw error;
        return null;
      });
      signal?.throwIfAborted();
      cacheSet(cacheKey, parsed);
      if (parsed) return parsed;
    }
    return null;
  }

  async function recover(snapshot, ref, signal) {
    signal?.throwIfAborted();
    const candidates = missingCodexTurns(snapshot, ref);
    if (!candidates.length) return null;

    const instanceIds = [...new Set(candidates.map(c => c.instanceId))];
    let routes;
    try { routes = await settingsReader(instanceIds, stateDir); }
    catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
    signal?.throwIfAborted();

    const groups = new Map();
    for (const c of candidates) {
      const k = `${c.instanceId}:${c.sessionId}`;
      let list = groups.get(k);
      if (!list) { list = []; groups.set(k, list); }
      list.push(c);
    }

    const recovered = new Map();
    for (const list of groups.values()) {
      signal?.throwIfAborted();
      const { instanceId, sessionId } = list[0];
      const route = routes?.[instanceId];
      if (!route) continue;
      const home = route.home || process.env.CODEX_HOME || join(homedir(), ".codex");
      const homes = [...new Set([route.shadowHome, home].filter(p => typeof p === "string" && isAbsolute(p)))];
      if (!homes.length) continue;
      const receipts = await readSession(homes, sessionId, signal);
      if (!receipts) continue;
      for (const item of list) {
        const match = receipts.get(item.turnId);
        if (match) recovered.set(item.rowId, match);
      }
    }
    return recovered.size ? recovered : null;
  }

  return { recover, clear: () => fileCache.clear() };
}
