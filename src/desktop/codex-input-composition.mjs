import { createReadStream } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isFileReadCommand, isFileReadTool } from "../adapters/usage-file-reads.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLLOUT_STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:[._-]\d+)?Z?$/;
const ROLLBACK_TYPE_RE = /(?:^|_)rolled_back$|(?:^|_)rollback$/i;
const DATA_URI_BASE64_RE = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[^,\s"'<>]*)?;base64,[A-Za-z0-9+/=_-]+/gi;

const CATEGORIES = ["system", "definitions", "skills", "memory", "files", "tool", "dialogue"];
const TEXT_PART_TYPES = new Set(["input_text", "output_text", "text"]);
const OPAQUE_PART_TYPES = new Set(["input_image", "image", "image_url", "input_audio", "audio", "input_file", "file"]);
const MODEL_OUTPUT_ITEM_TYPES = new Set([
  "reasoning",
  "function_call",
  "custom_tool_call",
  "tool_search_call",
  "web_search_call",
  "local_shell_call",
  "mcp_call",
  "computer_call",
  "code_interpreter_call",
  "image_generation_call",
  "file_search_call"
]);
const MAX_AT_DRIFT_MS = 5 * 60 * 1000;
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_LINE_CHARS = 32 * 1024 * 1024;
const MAX_TRACKED_CALLS = 20000;
const SQLITE_TIMEOUT_MS = 1000;
const UUIDV7_SECOND_OFFSETS = [0, 1, -1, 2, -2];

const isPlainObject = value => value != null && typeof value === "object" && !Array.isArray(value);
const isNonNegInt = value => Number.isSafeInteger(value) && value >= 0;
const isUuid = value => typeof value === "string" && UUID_RE.test(value);
const zeroBuckets = () => ({ system: 0, definitions: 0, skills: 0, memory: 0, files: 0, tool: 0, dialogue: 0 });
const copyBuckets = source => ({ ...source });

function isInsideDir(root, target) {
  if (!root || !target) return false;
  const rel = relative(root, target);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

function matchesSessionFilename(filename, sessionId) {
  const suffix = `-${sessionId}.jsonl`;
  if (!filename.startsWith("rollout-") || !filename.endsWith(suffix)) return false;
  const stamp = filename.slice("rollout-".length, -suffix.length);
  return ROLLOUT_STAMP_RE.test(stamp);
}

function decodeUuidV7Ms(uuid) {
  const hex = uuid.replaceAll("-", "");
  if (hex.length !== 32 || hex[12] !== "7" || !/^[89ab]$/i.test(hex[16])) return null;
  const ms = Number(BigInt("0x" + hex.slice(0, 12)));
  if (!Number.isSafeInteger(ms) || ms <= 0) return null;
  const year = new Date(ms).getUTCFullYear();
  return year >= 2020 && year <= 2100 ? ms : null;
}

function dateParts(ms, utc) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, "0");
  return utc
    ? {
        year: String(d.getUTCFullYear()),
        month: pad(d.getUTCMonth() + 1),
        day: pad(d.getUTCDate()),
        hour: pad(d.getUTCHours()),
        minute: pad(d.getUTCMinutes()),
        second: pad(d.getUTCSeconds())
      }
    : {
        year: String(d.getFullYear()),
        month: pad(d.getMonth() + 1),
        day: pad(d.getDate()),
        hour: pad(d.getHours()),
        minute: pad(d.getMinutes()),
        second: pad(d.getSeconds())
      };
}

async function resolveContainedRoot(realHome, subdir) {
  const candidate = join(realHome, subdir);
  const realDir = await realpath(candidate).catch(() => null);
  if (!realDir || !isInsideDir(realHome, realDir)) return null;
  const info = await lstat(realDir).catch(() => null);
  return info?.isDirectory() ? realDir : null;
}

async function validateRolloutPath(candidatePath, realSessions, realArchived, sessionId) {
  if (typeof candidatePath !== "string" || !candidatePath.trim()) return null;
  const info = await lstat(candidatePath).catch(() => null);
  if (!info?.isFile()) return null;
  if (info.size > MAX_FILE_BYTES) return null;
  const realFile = await realpath(candidatePath).catch(() => null);
  if (!realFile) return null;
  if (!isInsideDir(realSessions, realFile) && !isInsideDir(realArchived, realFile)) return null;
  if (!matchesSessionFilename(basename(candidatePath), sessionId)) return null;
  if (!matchesSessionFilename(basename(realFile), sessionId)) return null;
  return realFile;
}

let sqliteModulePromise;
function loadSqlite() {
  sqliteModulePromise ??= import("node:sqlite").catch(() => null);
  return sqliteModulePromise;
}

async function lookupRolloutInSqlite(realHome, sessionId, signal) {
  signal?.throwIfAborted();
  const dbPath = join(realHome, "state_5.sqlite");
  const info = await lstat(dbPath).catch(() => null);
  if (!info?.isFile()) return { state: "missing", path: null };
  const realDb = await realpath(dbPath).catch(() => null);
  if (!realDb || !isInsideDir(realHome, realDb)) return { state: "missing", path: null };
  const sqlite = await loadSqlite();
  signal?.throwIfAborted();
  if (!sqlite?.DatabaseSync) return { state: "missing", path: null };
  let db;
  try {
    db = new sqlite.DatabaseSync(realDb, { readOnly: true, timeout: SQLITE_TIMEOUT_MS });
    const row = db.prepare("SELECT id, rollout_path FROM threads WHERE id = ?").get(sessionId);
    if (!row) return { state: "not_found", path: null };
    if (row.id !== sessionId || typeof row.rollout_path !== "string" || !row.rollout_path.trim()) {
      return { state: "invalid", path: null };
    }
    return { state: "found", path: row.rollout_path };
  } catch {
    return { state: "missing", path: null };
  } finally {
    try { db?.close(); } catch {}
  }
}

async function locateRolloutFile(realHome, realSessions, realArchived, sessionId, signal) {
  const dbResult = await lookupRolloutInSqlite(realHome, sessionId, signal);
  signal?.throwIfAborted();
  if (dbResult.state === "invalid") return null;
  if (dbResult.state === "found") {
    const validated = await validateRolloutPath(dbResult.path, realSessions, realArchived, sessionId);
    if (validated) return validated;
    // Only allow an archived-move fallback when the DB path itself was a clean
    // in-root sessions path that disappeared with ENOENT.
    const rawInfo = await lstat(dbResult.path).catch(error => (error?.code === "ENOENT" ? null : false));
    if (rawInfo === null && realSessions && realArchived) {
      const rawName = basename(dbResult.path);
      const realParent = await realpath(dirname(dbResult.path)).catch(() => null);
      if (realParent && (realParent === realSessions || isInsideDir(realSessions, realParent)) && matchesSessionFilename(rawName, sessionId)) {
        return validateRolloutPath(join(realArchived, rawName), realSessions, realArchived, sessionId);
      }
    }
    return null;
  }

  // Index missing or unindexed session: bounded direct single-file lookup via UUIDv7 timestamp.
  const createdMs = decodeUuidV7Ms(sessionId);
  if (createdMs == null) return null;

  const directCandidates = new Set();
  const dateDirs = new Set();
  for (const utc of [false, true]) {
    const baseParts = dateParts(createdMs, utc);
    if (realSessions) dateDirs.add(join(realSessions, baseParts.year, baseParts.month, baseParts.day));
    for (const offset of UUIDV7_SECOND_OFFSETS) {
      const p = dateParts(createdMs + offset * 1000, utc);
      const filename = `rollout-${p.year}-${p.month}-${p.day}T${p.hour}-${p.minute}-${p.second}-${sessionId}.jsonl`;
      if (realSessions) directCandidates.add(join(realSessions, p.year, p.month, p.day, filename));
      if (realArchived) {
        directCandidates.add(join(realArchived, filename));
        directCandidates.add(join(realArchived, p.year, p.month, p.day, filename));
      }
    }
  }

  const hits = new Set();
  for (const candidate of directCandidates) {
    signal?.throwIfAborted();
    const valid = await validateRolloutPath(candidate, realSessions, realArchived, sessionId);
    if (valid) hits.add(valid);
  }
  if (hits.size === 1) return [...hits][0];
  if (hits.size > 1) return null;

  // Bounded leaf-day lookup (at most 1-2 UUIDv7 date folders, never traversing all sessions).
  for (const dir of dateDirs) {
    signal?.throwIfAborted();
    const entries = await readdir(dir).catch(() => null);
    if (!entries) continue;
    for (const name of entries) {
      if (!matchesSessionFilename(name, sessionId)) continue;
      signal?.throwIfAborted();
      const valid = await validateRolloutPath(join(dir, name), realSessions, realArchived, sessionId);
      if (valid) hits.add(valid);
      if (hits.size > 1) return null;
    }
  }
  return hits.size === 1 ? [...hits][0] : null;
}

function outputCategory(name, rawArgs) {
  if (isFileReadTool(name)) return "files";
  const tool = name.toLowerCase().split(/__|\./).at(-1);
  if (tool !== "exec_command" && tool !== "shell_command" && tool !== "shell") return "tool";
  let args = rawArgs;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return "tool"; }
  }
  const command = args?.cmd ?? args?.command;
  return isFileReadCommand(command) ? "files" : "tool";
}

function attributableUtf8Bytes(text) {
  if (typeof text !== "string" || !text.length) return 0;
  const cleaned = text.includes(";base64,") ? text.replace(DATA_URI_BASE64_RE, "") : text;
  return cleaned.length ? Buffer.byteLength(cleaned, "utf8") : 0;
}

function addText(buckets, category, text) {
  if (!category) return;
  const bytes = attributableUtf8Bytes(text);
  if (bytes > 0) buckets[category] += bytes;
}

function isOpaquePart(part) {
  if (!isPlainObject(part)) return true;
  if (typeof part.type === "string" && OPAQUE_PART_TYPES.has(part.type)) return true;
  if (part.image_url != null || part.file_data != null || part.audio != null || part.encrypted_content != null) return true;
  return false;
}

function extractPartText(part) {
  if (typeof part === "string") return part;
  if (isOpaquePart(part)) return null;
  if (part.type != null && !TEXT_PART_TYPES.has(part.type)) return null;
  return typeof part.text === "string" ? part.text : null;
}

function classifyMessagePart(role, kind, provenance, text) {
  const k = typeof kind === "string" ? kind : "";
  const provType = isPlainObject(provenance) && typeof provenance.type === "string" ? provenance.type : "";
  const provNs = isPlainObject(provenance) && typeof provenance.namespace === "string" ? provenance.namespace : "";

  if (k === "compaction.summary") return null;
  if (k.startsWith("memories.") || k.startsWith("memory.") || k === "agents_md.instructions" ||
      provType === "agents_md" || provType === "memory" || provType === "memories") return "memory";
  if (k.startsWith("host_skills.") || k.startsWith("skills.") || provType === "skills") return "skills";
  if (k.startsWith("tools.") || (provType === "tool" && provNs === "tool_search")) return "definitions";
  if (k.startsWith("multi_agent.") || provType === "tool") return "tool";
  if (
    k.startsWith("environments.") ||
    k.startsWith("permissions.") ||
    k.startsWith("apps.") ||
    k.startsWith("plugins.") ||
    k.startsWith("additional_content.") ||
    k.startsWith("collaboration_mode.") ||
    k.startsWith("system.") ||
    k.startsWith("developer.")
  ) {
    return "system";
  }
  if (k === "user.text" || provType === "user") return "dialogue";
  if (k === "user.image") return null;

  const head = text.trimStart().slice(0, 256);
  if (["user", "developer", "system"].includes(role) && /^#\s*AGENTS\.md instructions\b/i.test(head)) return "memory";
  if (role === "developer" || role === "system") {
    if (/^(?:##?\s*Memory\b|<memor(?:y|ies|y_instructions|y_context)\b)/i.test(head)) return "memory";
    if (/^(?:<(?:skills_instructions|available_skills|skills|skill)\b|##?#?\s*(?:Available\s+)?Skills\b)/i.test(head)) return "skills";
    if (/^<(?:tools|tool_definitions|mcp_tools)\b/i.test(head)) return "definitions";
    return "system";
  }
  if (role === "user") {
    if (/^<(?:skills_instructions|available_skills|skills)\b/i.test(head)) return "skills";
    if (/^<memor(?:y|ies|y_instructions|y_context)\b/i.test(head)) return "memory";
    if (/^<(?:tools|tool_definitions|mcp_tools)\b/i.test(head)) return "definitions";
    if (/^<subagent_notification\b/i.test(head)) return "tool";
    if (/^<turn_aborted\b/i.test(head)) return null;
    if (/^<(?:INSTRUCTIONS|user_instructions|environment_context|permissions|collaboration_mode|apps_instructions|recommended_plugins)\b/i.test(head)) {
      return "system";
    }
    if (provType === "harness") return null;
    return "dialogue";
  }
  if (role === "assistant") return "dialogue";
  return null;
}

function addOutputPayload(buckets, category, output) {
  if (typeof output === "string") {
    addText(buckets, category, output);
    return;
  }
  if (Array.isArray(output)) {
    for (const part of output) {
      const text = extractPartText(part);
      if (text != null) addText(buckets, category, text);
    }
    return;
  }
  if (isPlainObject(output) && !isOpaquePart(output) && typeof output.text === "string") {
    addText(buckets, category, output.text);
  }
}

function addResponseItem(buckets, item, callTools) {
  if (!isPlainObject(item) || typeof item.type !== "string") return;
  switch (item.type) {
    case "message": {
      const meta = isPlainObject(item.internal_chat_message_metadata_passthrough) ? item.internal_chat_message_metadata_passthrough : null;
      const kinds = Array.isArray(meta?.content_item_kinds) ? meta.content_item_kinds : [];
      const metas = Array.isArray(meta?.content_item_metadata) ? meta.content_item_metadata : [];
      const parts = Array.isArray(item.content) ? item.content : typeof item.content === "string" ? [item.content] : [];
      for (let i = 0; i < parts.length; i++) {
        const text = extractPartText(parts[i]);
        if (text == null || !text.length) continue;
        const prov = isPlainObject(metas[i]) ? metas[i].provenance : null;
        addText(buckets, classifyMessagePart(item.role, kinds[i], prov, text), text);
      }
      return;
    }
    case "function_call":
    case "custom_tool_call": {
      const name = typeof item.name === "string" ? item.name : "";
      const rawArgs = item.type === "function_call" ? item.arguments : item.input;
      if (typeof item.call_id === "string" && item.call_id && name) {
        if (callTools.size >= MAX_TRACKED_CALLS && !callTools.has(item.call_id)) {
          const oldest = callTools.keys().next().value;
          if (oldest !== undefined) callTools.delete(oldest);
        }
        callTools.set(item.call_id, outputCategory(name, rawArgs));
      }
      addText(buckets, "dialogue", name);
      if (typeof rawArgs === "string") addText(buckets, "dialogue", rawArgs);
      else if (isPlainObject(rawArgs) || Array.isArray(rawArgs)) addText(buckets, "dialogue", JSON.stringify(rawArgs));
      return;
    }
    case "function_call_output":
    case "custom_tool_call_output": {
      addOutputPayload(buckets, callTools.get(item.call_id) ?? "tool", item.output);
      return;
    }
    case "tool_search_call": {
      const rawArgs = item.arguments;
      if (typeof rawArgs === "string") addText(buckets, "dialogue", rawArgs);
      else if (isPlainObject(rawArgs) || Array.isArray(rawArgs)) addText(buckets, "dialogue", JSON.stringify(rawArgs));
      return;
    }
    case "tool_search_output": {
      if (Array.isArray(item.tools) && item.tools.length) {
        addText(buckets, "definitions", JSON.stringify(item.tools));
      }
      return;
    }
    case "web_search_call":
    case "local_shell_call": {
      if (isPlainObject(item.action)) addText(buckets, "dialogue", JSON.stringify(item.action));
      return;
    }
    case "local_shell_call_output": {
      addOutputPayload(buckets, "tool", item.output);
      return;
    }
    case "mcp_call": {
      const name = typeof item.name === "string" ? item.name : "";
      addText(buckets, "dialogue", name);
      if (typeof item.arguments === "string") addText(buckets, "dialogue", item.arguments);
      else if (isPlainObject(item.arguments)) addText(buckets, "dialogue", JSON.stringify(item.arguments));
      addOutputPayload(buckets, outputCategory(name, item.arguments), item.output);
      return;
    }
    case "reasoning":
    case "compaction":
    case "compaction_summary":
    default:
      // Encrypted reasoning/compaction and unrecognized items stay in `other`.
      return;
  }
}

function isModelOutputItem(item) {
  if (!isPlainObject(item) || typeof item.type !== "string") return false;
  if (item.type === "message") return item.role === "assistant";
  return MODEL_OUTPUT_ITEM_TYPES.has(item.type);
}

function isRollbackRecord(type, payload) {
  if (typeof type === "string" && ROLLBACK_TYPE_RE.test(type)) return true;
  if (type === "event_msg" && typeof payload?.type === "string" && ROLLBACK_TYPE_RE.test(payload.type)) return true;
  return false;
}

function buildComposition(byteBuckets, inputTokens) {
  if (!isNonNegInt(inputTokens) || inputTokens <= 0) return null;
  const rawEstimates = {};
  let estSum = 0;
  let totalBytes = 0;
  for (const key of CATEGORIES) {
    const bytes = byteBuckets[key];
    if (bytes > 0) {
      const est = Math.ceil(bytes / 4);
      rawEstimates[key] = est;
      estSum += est;
      totalBytes += bytes;
    }
  }
  if (estSum <= 0 || totalBytes <= 0) return null;

  if (estSum <= inputTokens) {
    const composition = {};
    for (const key of CATEGORIES) {
      if (rawEstimates[key] > 0) composition[key] = rawEstimates[key];
    }
    composition.other = inputTokens - estSum;
    composition.source = "codex";
    return composition;
  }

  // Over-estimate: calibrate upper bound to known `inputTokens` proportionally
  // using largest-remainder integer allocation without ever exceeding `inputTokens`.
  const shares = [];
  let allocated = 0;
  for (let i = 0; i < CATEGORIES.length; i++) {
    const key = CATEGORIES[i];
    const bytes = byteBuckets[key];
    if (bytes <= 0) continue;
    const exact = (inputTokens * bytes) / totalBytes;
    const floor = Math.floor(exact);
    allocated += floor;
    shares.push({ key, order: i, bytes, floor, rem: exact - floor });
  }
  let leftover = inputTokens - allocated;
  shares.sort((a, b) => b.rem - a.rem || b.bytes - a.bytes || a.order - b.order);
  for (let i = 0; i < leftover && i < shares.length; i++) shares[i].floor++;

  const composition = {};
  shares.sort((a, b) => a.order - b.order);
  let finalSum = 0;
  for (const item of shares) {
    if (item.floor > 0) {
      composition[item.key] = item.floor;
      finalSum += item.floor;
    }
  }
  if (finalSum <= 0) return null;
  composition.other = Math.max(0, inputTokens - finalSum);
  composition.source = "codex";
  return composition;
}

function addBucketsInPlace(target, delta) {
  for (const key of CATEGORIES) target[key] += delta[key];
}

function combineBuckets(a, b) {
  const out = zeroBuckets();
  for (const key of CATEGORIES) out[key] = a[key] + b[key];
  return out;
}

function extractBaseInstructions(payload) {
  if (!isPlainObject(payload)) return null;
  if (typeof payload.base_instructions === "string") return payload.base_instructions;
  if (isPlainObject(payload.base_instructions) && typeof payload.base_instructions.text === "string") {
    return payload.base_instructions.text;
  }
  return null;
}

async function scanRolloutJsonl(filePath, query, signal) {
  const { sessionId, turnId, input, cached, output, at } = query;
  const base = zeroBuckets();
  let committed = zeroBuckets();
  let pending = zeroBuckets();
  const callTools = new Map();

  let sawFirstRecord = false;
  let historyVerified = true;
  let inResponsePhase = false;
  let sawExplicitCompactedSinceUsage = false;
  let targetTaskStartedCount = 0;
  let currentUsageTurnId = null;
  let targetTurnClosedByOther = false;
  let rejected = false;
  let matchedTurnRolledBack = false;

  const responseIdCounts = new Map();
  const matches = [];
  const afterMatchTurns = [];

  function flushPending() {
    addBucketsInPlace(committed, pending);
    pending = zeroBuckets();
    inResponsePhase = false;
  }

  function recordAfterMatchTurn(tid) {
    if (matches.length !== 1 || typeof tid !== "string" || !tid || tid === turnId) return;
    if (!afterMatchTurns.includes(tid)) afterMatchTurns.push(tid);
  }

  function processLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed) return true;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { rejected = true; return false; }
    if (!isPlainObject(obj) || typeof obj.type !== "string") { rejected = true; return false; }

    const { type, payload } = obj;
    if (!sawFirstRecord) {
      sawFirstRecord = true;
      if (type !== "session_meta" || !isPlainObject(payload) || payload.id !== sessionId) {
        rejected = true;
        return false;
      }
      if ((payload.session_id != null && payload.session_id !== sessionId) ||
          (payload.thread_id != null && payload.thread_id !== sessionId)) {
        rejected = true;
        return false;
      }
      const baseText = extractBaseInstructions(payload);
      if (baseText) addText(base, "system", baseText);
      return true;
    }

    if (type === "session_meta") {
      // A valid rollout file contains exactly one leading session_meta record;
      // any later session_meta indicates stream mixing or concatenated logs.
      rejected = true;
      return false;
    }

    if (isRollbackRecord(type, payload)) {
      const numTurns = isPlainObject(payload) ? payload.num_turns : null;
      if (numTurns === 0) return true;
      if (matches.length > 0) {
        if (isNonNegInt(numTurns) && numTurns > 0 && numTurns <= afterMatchTurns.length) {
          afterMatchTurns.length -= numTurns;
        } else {
          matchedTurnRolledBack = true;
          rejected = true;
          return false;
        }
      } else {
        historyVerified = false;
        pending = zeroBuckets();
        inResponsePhase = false;
      }
      return true;
    }

    if (type === "event_msg") {
      if (!isPlainObject(payload)) return true;
      if ((payload.session_id != null && payload.session_id !== sessionId) ||
          (payload.thread_id != null && payload.thread_id !== sessionId)) {
        rejected = true;
        return false;
      }
      if (payload.type === "task_started") {
        if (payload.turn_id === turnId) {
          targetTaskStartedCount++;
          if (targetTaskStartedCount > 1) {
            rejected = true;
            return false;
          }
        }
        flushPending();
      } else if (payload.type === "task_complete") {
        recordAfterMatchTurn(payload.turn_id);
      } else if (payload.type === "context_compacted" ||
                 (payload.type === "item_completed" && payload.item?.type === "ContextCompaction")) {
        if (!sawExplicitCompactedSinceUsage) {
          historyVerified = false;
        }
      }
      // Never count event_msg text or token_count to avoid duplicating response_item or guessing receipts.
      return true;
    }

    if (type === "compacted") {
      pending = zeroBuckets();
      inResponsePhase = false;
      callTools.clear();
      committed = zeroBuckets();
      if (
        isPlainObject(payload) &&
        Array.isArray(payload.replacement_history) &&
        payload.replacement_history.length > 0 &&
        payload.replacement_history.every(item => isPlainObject(item) && typeof item.type === "string")
      ) {
        for (const item of payload.replacement_history) {
          addResponseItem(committed, item, callTools);
        }
        historyVerified = true;
        sawExplicitCompactedSinceUsage = true;
      } else {
        historyVerified = false;
        sawExplicitCompactedSinceUsage = false;
      }
      return true;
    }

    if (type === "response_item") {
      if (!isPlainObject(payload)) return true;
      if (payload.type === "compaction" || payload.type === "compaction_summary") {
        historyVerified = false;
        return true;
      }
      if (isModelOutputItem(payload)) inResponsePhase = true;
      addResponseItem(inResponsePhase ? pending : committed, payload, callTools);
      return true;
    }

    if (type === "token_usage_record") {
      if (!isPlainObject(payload)) {
        flushPending();
        sawExplicitCompactedSinceUsage = false;
        return true;
      }
      const recSessionId = payload.session_id;
      const recThreadId = payload.thread_id;
      if ((recSessionId != null && recSessionId !== sessionId) ||
          (recThreadId != null && recThreadId !== sessionId)) {
        rejected = true;
        return false;
      }
      const responseId = typeof payload.response_id === "string" && payload.response_id.trim() ? payload.response_id.trim() : null;
      if (responseId) {
        responseIdCounts.set(responseId, (responseIdCounts.get(responseId) ?? 0) + 1);
      }
      const recTurnId = typeof payload.turn_id === "string" && payload.turn_id ? payload.turn_id : null;
      if (recTurnId) {
        if (recTurnId === turnId && targetTurnClosedByOther) {
          rejected = true;
          return false;
        }
        if (currentUsageTurnId === turnId && recTurnId !== turnId) {
          targetTurnClosedByOther = true;
        }
        currentUsageTurnId = recTurnId;
        recordAfterMatchTurn(recTurnId);
      }

      const usage = payload.usage;
      const recordAt = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
      const sessionConfirmed = recSessionId === sessionId || recThreadId === sessionId;
      const validUsage = isPlainObject(usage) &&
        isNonNegInt(usage.input_tokens) &&
        (usage.cached_input_tokens == null || (isNonNegInt(usage.cached_input_tokens) && usage.cached_input_tokens <= usage.input_tokens)) &&
        (usage.output_tokens == null || isNonNegInt(usage.output_tokens));

      if (
        sessionConfirmed &&
        recTurnId === turnId &&
        responseId != null &&
        Number.isFinite(recordAt) &&
        Math.abs(recordAt - at) <= MAX_AT_DRIFT_MS &&
        validUsage &&
        usage.input_tokens === input &&
        (cached == null || (isNonNegInt(usage.cached_input_tokens) && usage.cached_input_tokens === cached)) &&
        (output == null || (isNonNegInt(usage.output_tokens) && usage.output_tokens === output))
      ) {
        matches.push({
          responseId,
          at: recordAt,
          historyVerified,
          buckets: copyBuckets(combineBuckets(base, committed))
        });
        if (matches.length > 1) {
          rejected = true;
          return false;
        }
      }

      flushPending();
      sawExplicitCompactedSinceUsage = false;
      return true;
    }

    // world_state, turn_context and unknown metadata records are ignored to avoid duplication.
    return true;
  }

  const stream = createReadStream(filePath, { encoding: "utf8", highWaterMark: 64 * 1024 });
  let streamError = null;
  stream.on("error", err => { streamError = err; });
  const onAbort = () => { stream.destroy(); };
  signal?.addEventListener("abort", onAbort, { once: true });

  let remainder = "";
  let totalBytes = 0;
  let lineChecks = 0;
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      totalBytes += Buffer.byteLength(chunk, "utf8");
      if (totalBytes > MAX_FILE_BYTES) { rejected = true; break; }
      let start = 0;
      let nl = chunk.indexOf("\n", start);
      if (nl === -1) {
        if (remainder.length + chunk.length > MAX_LINE_CHARS) { rejected = true; break; }
        remainder += chunk;
        continue;
      }
      while (nl !== -1) {
        const piece = chunk.slice(start, nl);
        if (remainder.length + piece.length > MAX_LINE_CHARS) { rejected = true; break; }
        const line = remainder ? remainder + piece : piece;
        remainder = "";
        if (!processLine(line)) break;
        if ((++lineChecks & 63) === 0) signal?.throwIfAborted();
        start = nl + 1;
        nl = chunk.indexOf("\n", start);
      }
      if (rejected) break;
      if (start < chunk.length) {
        const tail = chunk.slice(start);
        if (tail.length > MAX_LINE_CHARS) { rejected = true; break; }
        remainder = tail;
      }
    }
    signal?.throwIfAborted();
    if (streamError) return null;
    if (!rejected && remainder.length) processLine(remainder);
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted();
    return null;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    stream.destroy();
  }

  if (rejected || matchedTurnRolledBack || !sawFirstRecord || matches.length !== 1) return null;
  const match = matches[0];
  if (responseIdCounts.get(match.responseId) !== 1) return null;

  return {
    responseId: match.responseId,
    at: match.at,
    composition: match.historyVerified ? buildComposition(match.buckets, input) : null
  };
}

export async function resolveCodexRolloutPath(home, sessionId, signal) {
  signal?.throwIfAborted();
  if (typeof home !== "string" || !home.trim()) return null;
  if (!isUuid(sessionId)) return null;

  const realHome = await realpath(resolve(home)).catch(() => null);
  signal?.throwIfAborted();
  if (!realHome) return null;
  const homeInfo = await lstat(realHome).catch(() => null);
  signal?.throwIfAborted();
  if (!homeInfo?.isDirectory()) return null;

  const [realSessions, realArchived] = await Promise.all([
    resolveContainedRoot(realHome, "sessions"),
    resolveContainedRoot(realHome, "archived_sessions")
  ]);
  signal?.throwIfAborted();
  if (!realSessions && !realArchived) return null;

  const filePath = await locateRolloutFile(realHome, realSessions, realArchived, sessionId, signal);
  signal?.throwIfAborted();
  return filePath ?? null;
}

export async function readCodexInputComposition(
  { home, sessionId, turnId, input, cached, output, at } = {},
  signal
) {
  signal?.throwIfAborted();
  if (typeof home !== "string" || !home.trim()) return null;
  if (!isUuid(sessionId) || !isUuid(turnId)) return null;
  if (!isNonNegInt(input)) return null;
  if (cached != null && (!isNonNegInt(cached) || cached > input)) return null;
  if (output != null && !isNonNegInt(output)) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;

  const filePath = await resolveCodexRolloutPath(home, sessionId, signal);
  if (!filePath) return null;

  return scanRolloutJsonl(filePath, { sessionId, turnId, input, cached, output, at }, signal);
}
