import { createReadStream } from "node:fs";
import * as zlib from "node:zlib";
import { pipeline } from "node:stream/promises";

// Do not decode chat lines. Native rollouts may contain multi-MB tool results.
async function readLines(path, accept, visit) {
  if (path.endsWith(".zst") && !zlib.createZstdDecompress) throw Error("unsupported_compression");
  const streams = [createReadStream(path, { highWaterMark: 256 * 1024 })];
  if (path.endsWith(".gz")) streams.push(zlib.createGunzip());
  if (path.endsWith(".zst")) streams.push(zlib.createZstdDecompress());
  await pipeline(...streams, async chunks => {
    let parts = [], size = 0, skip = false;
    function end() {
      if (!skip && size) {
        const line = parts.length === 1 ? parts[0] : Buffer.concat(parts);
        if (accept(line)) visit(line);
      }
      size = 0; parts = []; skip = false;
    }
    for await (const chunk of chunks) {
      let pos = 0;
      while (pos < chunk.length) {
        const i = chunk.indexOf(10, pos);
        if (!skip) {
          const bytes = chunk.subarray(pos, i < 0 ? chunk.length : i);
          parts.push(bytes); size += bytes.length;
          if (size > 1024 * 1024) {
            if (accept(parts[0])) throw Error("usage_record_too_large");
            skip = true;
          }
        }
        if (i === -1) break;
        end();
        pos = i + 1;
      }
    }
    end();
  });
}

const kinds = /"type"\s*:\s*"(?:token_usage_record|turn_context|session_meta|token_count)"/;
const cleanName = s => typeof s === "string" ? s.trim().replace(/^codex\//, "") : "";
const count = n => Number.isSafeInteger(n) && n >= 0;

export async function readCodex(path) {
  const rows = [], issues = new Set(), turns = new Map(), legacy = [];
  let owner, lastCounter;
  await readLines(path, b => kinds.test(b.subarray(0, 192).toString()), line => {
    let entry;
    try { entry = JSON.parse(line); } catch { issues.add("malformed"); return; }
    const p = entry?.payload;
    if (!p) return;
    if (entry.type === "session_meta") { owner ??= p.id; return; }
    if (entry.type === "turn_context") {
      if (p.turn_id && p.model) {
        const model = cleanName(p.model);
        turns.set(p.turn_id, !turns.has(p.turn_id) || turns.get(p.turn_id) === model ? model : "");
      }
      return;
    }
    const time = Date.parse(entry.timestamp);
    if (entry.type === "event_msg" && p.type === "token_count" && p.info?.last_token_usage?.total_tokens > 0) {
      const cumulative = p.info.total_token_usage?.total_tokens;
      if (cumulative == null || cumulative !== lastCounter) legacy.push({ time, total:p.info.last_token_usage.total_tokens });
      lastCounter = cumulative;
      return;
    }
    if (entry.type !== "token_usage_record" || (owner && p.thread_id && p.thread_id !== owner)) return;
    const u = p.usage ?? {}, input = u.input_tokens, output = u.output_tokens;
    const cached = u.cached_input_tokens ?? 0, created = u.cache_write_input_tokens ?? 0, reasoning = u.reasoning_output_tokens ?? 0;
    if (!Number.isFinite(time) || ![input, output, cached, created, reasoning, input + output].every(count) ||
        cached + created > input || reasoning > output || (u.total_tokens != null && input + output !== u.total_tokens)) {
      issues.add("malformed"); return;
    }
    if (!input && !output) return;
    if (typeof p.response_id !== "string" || !p.response_id.trim()) { issues.add("missingId"); return; }
    rows.push({ id:p.response_id, time, input, output, cached, created, reasoning,
      model:cleanName(p.model), turn:p.turn_id });
  });
  for (const row of rows) {
    const context = turns.get(row.turn);
    if (!row.model && context) { row.model = context; row.inferred = true; }
    else if (context && context !== row.model) row.conflict = true;
    delete row.turn;
  }
  // A legacy total is not a request ID. Never silently add an overlapping counter.
  // A rollout can straddle an upgrade. Unmatched counter changes signal
  // partial coverage, but a matching size alone cannot identify a request.
  const totals = new Map(), unmatched = [];
  for (const r of rows) {
    const n = r.input + r.output;
    totals.set(n, (totals.get(n) ?? 0) + 1);
  }
  for (const { time, total } of legacy) {
    if (totals.get(total)) totals.set(total, totals.get(total) - 1);
    else if (Number.isFinite(time)) unmatched.push(time);
    else issues.add("missingTime");
  }
  return { rows, issues:[...issues], legacy:unmatched };
}

export async function readMagpie(path, first, last) {
  const rows = [], issues = new Set();
  await readLines(path, () => true, line => {
    let p;
    try { p = JSON.parse(line); } catch { issues.add("gateway"); return; }
    if (p?.agent !== "codex" || !(p.status >= 200 && p.status < 300)) return;
    const input = (p.in ?? 0) + (p.cache_read ?? 0) + (p.cache_write ?? 0), output = p.out ?? 0;
    if (!input && !output) return;
    const time = Date.parse(p.t);
    if (time < first || time > last) return;
    if (!Number.isFinite(time) || !count(input) || !count(output) || !p.response_id) { issues.add("gateway"); return; }
    rows.push({ id:p.response_id, time, input, output, model:cleanName(p.served) });
  });
  return { rows, issues:[...issues] };
}

// Join by response, including across midnight. The gateway is never a second bill.
export function reconcileCodex(native, gateway, issues) {
  const found = new Map(), via = new Map();
  for (const r of gateway) {
    const prior = via.get(r.id);
    if (!prior) via.set(r.id, { ...r });
    else if (prior.input !== r.input || prior.output !== r.output) {
      issues.add("gatewayMismatch");
      prior.mismatch = true;
    } else if (!prior.model) prior.model = r.model;
    else if (r.model && prior.model !== r.model) prior.conflict = true;
  }
  for (const row of native) {
    const prior = found.get(row.id);
    if (prior) {
      if (["input","output","cached","created","reasoning"].some(k => prior[k] !== row[k])) issues.add("duplicate");
      if (row.conflict || (row.model && prior.model && prior.model !== row.model)) prior.conflict = true;
      if (row.model && !prior.model) { prior.model = row.model; prior.inferred = row.inferred; }
      if (row.time < prior.time) prior.time = row.time;
      continue;
    }
    found.set(row.id, { ...row });
  }
  for (const r of found.values()) {
    const other = via.get(r.id);
    if (!other) continue;
    via.delete(r.id);
    if (other.mismatch || other.input !== r.input || other.output !== r.output) {
      issues.add("gatewayMismatch");
      continue;
    }
    r.matched = true;
    if (other.conflict) { r.conflict = true; continue; }
    if (!other.model || r.model === other.model) continue;
    // A custom namespace alone is not permission to publish an alias. Require
    // the same response and matching counters before using the served label.
    if (!r.model || r.model.endsWith("/" + other.model)) {
      r.model = other.model;
      r.inferred = true;
    } else if (!other.model.endsWith("/" + r.model)) r.conflict = true;
  }
  return { rows:found.values(), unmatched:via.values() };
}
