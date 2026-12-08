import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { antigravityProfile } from "./quota-probes.mjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const count = n => Number.isSafeInteger(n) && n >= 0;
const userStep = 14, replyStep = 15, checkpointStep = 23;
const maxGeneratorBytes = 32 * 1024 * 1024;
const fileTools = new Set(["view_file", "view_file_outline", "view_code_item", "read_file"]);
const tokenGroups = new Map([[1, "system"], [2, "definitions"], [3, "memory"], [4, "definitions"],
  [5, "skills"], [6, "agents"]]);

// Read the protobuf fields used by the native SQLite format. Length-delimited
// fields are slices: prompt bodies, tool arguments and headers are never decoded.
function varint(bytes, cursor) {
  let n = 0;
  for (let i = 0; i < 10 && cursor.pos < bytes.length; i++) {
    const b = bytes[cursor.pos++];
    n += (b & 127) * 2 ** (7 * i);
    if (b < 128) return n;
  }
  throw Error("Invalid Antigravity record");
}

function fields(bytes) {
  const out = new Map(), cursor = { pos:0 };
  while (cursor.pos < bytes.length) {
    const tag = varint(bytes, cursor), id = Math.floor(tag / 8), wire = tag % 8;
    if (!id || id > 0x1fffffff) throw Error("Invalid Antigravity field");
    let value;
    if (wire === 0) value = varint(bytes, cursor);
    else {
      const size = wire === 2 ? varint(bytes, cursor) : wire === 5 ? 4 : wire === 1 ? 8 : -1;
      if (size < 0 || size > bytes.length - cursor.pos) throw Error("Invalid Antigravity field length");
      value = bytes.subarray(cursor.pos, cursor.pos + size);
      cursor.pos += size;
    }
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(value);
  }
  return out;
}

function one(message, id) {
  const values = message.get(id);
  if (values?.length > 1) throw Error("Ambiguous Antigravity field");
  return values?.[0];
}

function number(message, id, missing = 0) {
  const value = one(message, id);
  if (value === undefined) return missing;
  if (!count(value)) throw Error("Invalid Antigravity count");
  return value;
}

function sub(message, id) {
  const bytes = one(message, id);
  if (bytes === undefined) return new Map();
  if (!(bytes instanceof Uint8Array)) throw Error("Invalid Antigravity message");
  return fields(bytes);
}

function text(message, id) {
  const bytes = one(message, id);
  return bytes instanceof Uint8Array && bytes.length <= 512 ? bytes.toString("utf8") : undefined;
}

function receipt(uncached, cached, output) {
  if (![uncached, cached, output, uncached + cached].every(count)) throw Error("Invalid Antigravity usage");
  return { input:uncached + cached, cached, output };
}

function protoReceipt(usage) {
  if (![2, 3, 5].some(k => usage.has(k))) return null;
  return receipt(number(usage, 2), number(usage, 5), number(usage, 3));
}

const equalUsage = (a, b) => a && b && a.input === b.input && a.cached === b.cached && a.output === b.output;

// Split on explicit prompts before using timestamps. Two turns can share a
// second in the transcript. Accept only one segment with all three T3 totals.
function turnMatcher(request, resolution) {
  let active, match, matches = 0;
  function finish() {
    if (active?.last && !active.invalid && equalUsage(active, request)) {
      match = active;
      matches++;
    }
  }
  function accept(step) {
    const within = step.at + resolution > request.startedAt && step.at < request.at + 1;
    if (step.kind === userStep) {
      finish();
      active = within ? { input:0, cached:0, output:0, modelReplies:0, checkpoints:0,
        checkpointInput:0, checkpointCached:0, checkpointOutput:0 } : null;
      return;
    }
    if (!active || step.kind === checkpointStep && !step.usage) return;
    if (!within || !step.done || !step.usage) { active.invalid = true; return; }
    const { input, cached, output } = step.usage;
    active.input += input;
    active.cached += cached;
    active.output += output;
    if (step.kind === replyStep) { active.last = step; active.modelReplies++; }
    else {
      active.checkpoints++;
      active.checkpointInput += input;
      active.checkpointCached += cached;
      active.checkpointOutput += output;
    }
  }
  return { accept, result() { finish(); return matches === 1 ? match : null; } };
}

function details(turn) {
  const { modelReplies, checkpoints, checkpointInput, checkpointCached, checkpointOutput } = turn;
  return { nativeUsage:{ source:"antigravity", ...turn.last.usage, modelReplies, checkpoints,
    checkpointInput, checkpointCached, checkpointOutput }, composition:null };
}

// Native chat groups already include their messages. Use the recorded
// per-message estimates only to subdivide that group, never as extra inputs.
function splitMessages(chat, targetStep, budget, parts) {
  const tools = new Map(), sums = { dialogue:0, files:0, tool:0 };
  let covered = 0;
  for (const bytes of chat.get(2) ?? []) {
    const message = fields(bytes);
    if (number(message, 18) >= targetStep) continue;
    const role = number(message, 2), size = number(message, 4);
    if (role === 2) {
      for (const callBytes of message.get(6) ?? []) {
        const call = fields(callBytes), id = text(call, 1), name = text(call, 2);
        if (id) tools.set(id, tools.has(id) ? null : name);
      }
    }
    let group;
    if (role === 4) group = fileTools.has(tools.get(text(message, 7))) ? "files" : "tool";
    else if (role === 1 || role === 2) group = "dialogue";
    if (group) { sums[group] += size; covered += size; }
  }
  if (covered <= budget) Object.assign(parts, sums);
}

function inputComposition(chat, breakdown, input, targetStep) {
  const estimate = number(breakdown, 2);
  if (!estimate || !input) return null;
  const parts = {};
  let grouped = 0, chatTokens = 0;
  for (const bytes of breakdown.get(1) ?? []) {
    const group = fields(bytes), type = number(group, 2), tokens = number(group, 4);
    grouped += tokens;
    const key = tokenGroups.get(type);
    if (key) parts[key] = (parts[key] ?? 0) + tokens;
    if (type === 7) chatTokens += tokens;
  }
  if (grouped > estimate) return null;
  if (chatTokens) splitMessages(chat, targetStep, chatTokens, parts);
  const known = Object.values(parts).reduce((sum, value) => sum + value, 0);
  if (!known) return null;
  parts.other = Math.max(estimate, input) - known;
  const composition = { source:"antigravity", basis:"native_groups" };
  // Preserve unattributed groups and any excess of the measured input over
  // the local estimate. When the estimate is larger, scale every group equally.
  const scale = Math.min(1, input / estimate);
  const shares = Object.entries(parts).map(([key, value]) => {
    const exact = value * scale, amount = Math.floor(exact);
    return { key, amount, remainder:exact - amount };
  }).sort((a, b) => b.remainder - a.remainder);
  const left = input - shares.reduce((sum, part) => sum + part.amount, 0);
  for (const [i, part] of shares.entries()) {
    const amount = part.amount + (i < left ? 1 : 0);
    if (amount || part.key === "other") composition[part.key] = amount;
  }
  return composition;
}

function hasStep(generator, index) {
  for (const packed of generator.get(2) ?? []) {
    if (typeof packed === "number") { if (packed === index) return true; continue; }
    const cursor = { pos:0 };
    while (cursor.pos < packed.length) if (varint(packed, cursor) === index) return true;
  }
  return false;
}

function attachGroups(db, last, result) {
  // The planner invocation ordinal is an index hint only. Re-check the native
  // step index, response identity and counters before accepting its breakdown.
  const row = db.prepare("SELECT data FROM gen_metadata WHERE idx = ? AND length(data) <= ?")
    .get(last.generatorIndex, maxGeneratorBytes);
  if (!row) return;
  const generator = fields(Buffer.from(row.data)), chat = sub(generator, 1), usage = sub(chat, 4);
  if (!hasStep(generator, last.idx) || !equalUsage(protoReceipt(usage), last.usage) ||
      !last.responseId || text(usage, 11) !== last.responseId) return;
  const window = sub(sub(chat, 9), 10), capacity = number(window, 4);
  if (capacity > 0) result.nativeUsage.windowTokens = capacity;
  result.composition = inputComposition(chat, sub(window, 3), last.usage.input, last.idx);
}

async function fromDatabase(path, request, signal) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly:true, timeout:500 });
  try {
    db.exec("BEGIN");
    const ids = db.prepare("SELECT cascade_id FROM trajectory_meta LIMIT 2").all();
    if (ids.length !== 1 || ids[0].cascade_id !== request.sessionId) return null;
    const matcher = turnMatcher(request, 1);
    const rows = db.prepare("SELECT idx, step_type, status, metadata FROM steps WHERE step_type IN (14, 15, 23) ORDER BY idx");
    let generatorIndex = -1, visited = 0;
    for (const row of rows.iterate()) {
      if (++visited % 64 === 0) await yieldTurn(undefined, { signal });
      const meta = fields(Buffer.from(row.metadata)), when = sub(meta, 1), kind = row.step_type;
      if (kind === userStep && number(meta, 3) !== 4) continue;
      if (kind === replyStep) generatorIndex++;
      const usage = sub(meta, 9);
      matcher.accept({ idx:row.idx, generatorIndex, kind, done:row.status === 3,
        at:number(when, 1) * 1000 + Math.floor(number(when, 2) / 1e6),
        responseId:text(usage, 11), usage:protoReceipt(usage) });
    }
    const turn = matcher.result();
    if (!turn) return null;
    signal?.throwIfAborted();
    const result = details(turn);
    try { attachGroups(db, turn.last, result); }
    catch { /* Optional generator metadata can be absent or newer than this reader. */ }
    return result;
  } finally { db.close(); }
}

async function fromTranscript(path, request, signal) {
  const stream = createReadStream(path, { signal });
  const lines = createInterface({ input:stream, crlfDelay:Infinity });
  const matcher = turnMatcher(request, 1000);
  let previous = -1;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      const step = JSON.parse(line);
      if (!count(step.step_index) || step.step_index <= previous) return null;
      previous = step.step_index;
      const kind = { USER_INPUT:userStep, PLANNER_RESPONSE:replyStep, CHECKPOINT:checkpointStep }[step.type];
      if (!kind || kind === userStep && step.source !== "USER_EXPLICIT") continue;
      const at = Date.parse(step.created_at);
      if (!Number.isFinite(at)) return null;
      const hasUsage = [step.input_tokens, step.cache_read_tokens, step.output_tokens].some(v => v != null);
      matcher.accept({ kind, at, done:step.status === "DONE", usage:hasUsage ?
        receipt(step.input_tokens ?? 0, step.cache_read_tokens ?? 0, step.output_tokens ?? 0) : null });
    }
    const turn = matcher.result();
    return turn ? details(turn) : null;
  } finally { lines.close(); stream.destroy(); }
}

async function existingFile(base, ...parts) {
  const path = join(base, ...parts);
  let stat;
  try { stat = await lstat(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (!stat.isFile() || await realpath(path) !== path) throw Error("Invalid Antigravity record path");
  return path;
}

export async function readAntigravityInput(request, signal) {
  signal?.throwIfAborted();
  if (!uuid.test(request.sessionId) || !request.instanceId ||
      ![request.startedAt, request.at, request.input, request.cached, request.output].every(count) ||
      request.startedAt > request.at || request.cached > request.input) return null;
  try {
    const profile = antigravityProfile(request.instanceId, request.stateDir);
    // Resolve the chosen host root (e.g. /var -> /private/var on macOS), but
    // never follow a record symlink into another instance or conversation.
    const profilesRoot = dirname(dirname(profile));
    const base = join(await realpath(profilesRoot), relative(profilesRoot, profile));
    const database = await existingFile(base, "conversations", request.sessionId + ".db");
    let result;
    if (database) result = await fromDatabase(database, request, signal);
    else {
      const log = await existingFile(base, "brain", request.sessionId, ".system_generated", "logs", "transcript_full.jsonl");
      if (log) result = await fromTranscript(log, request, signal);
    }
    signal?.throwIfAborted();
    return result ?? null;
  } catch { signal?.throwIfAborted(); return null; }
}
