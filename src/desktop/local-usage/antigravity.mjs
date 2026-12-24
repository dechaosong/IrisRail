import { pathToFileURL } from "node:url";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fields, number, sub, text } from "../antigravity-fields.mjs";

function stamp(message) {
  const seconds = number(message, 1);
  return seconds ? seconds * 1000 + Math.floor(number(message, 2) / 1e6) : null;
}

function readMeta(bytes, step, rows) {
  const parent = fields(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  const meta = step ? parent : sub(parent, 1), info = step ? sub(meta, 24) : meta;
  const time = step ? stamp(sub(meta, 8)) ?? stamp(sub(meta, 1)) : stamp(sub(sub(meta, 9), 4));
  const modelId = number(info, step ? 1 : 3);
  const model = text(info, step ? 12 : 19)?.trim().toLowerCase();
  const variant = text(info, step ? 8 : 21)?.trim().toLowerCase();
  function usage(u) {
    const cached = number(u, 5), created = number(u, 4), input = number(u, 2) + cached + created;
    const reasoning = number(u, 9), output = Math.max(number(u, 3), reasoning + number(u, 10));
    if (!input && !output) return;
    if (!Number.isSafeInteger(input + output)) throw Error("invalid_usage");
    const id = number(u, 1) || modelId;
    const keys = [];
    for (const field of [11, 12, 7]) {
      const value = text(u, field)?.trim();
      if (value) keys.push(field + ":" + value);
    }
    // Retry metadata can name a different model from the enclosing generation.
    const consistent = !modelId || modelId === id;
    rows.push({ keys, time, input, output, cached, created, reasoning, id,
      model:consistent ? model : undefined, variant:consistent ? variant : undefined });
  }
  usage(sub(meta, step ? 9 : 4));
  for (const retry of meta.get(step ? 28 : 17) ?? []) usage(sub(fields(retry), 2));
}

function open(path) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly:true, timeout:250 });
    db.prepare("SELECT name FROM sqlite_master LIMIT 1").get();
    return db;
  } catch (error) {
    db?.close();
    if (!/unable to open database/.test(error.message) || statSync(path + "-wal", { throwIfNoEntry:false })?.size) throw error;
    // Archived read-only databases may not have a writable shared-memory directory.
    return new DatabaseSync(pathToFileURL(path).href + "?mode=ro&immutable=1", { readOnly:true });
  }
}

export function readAntigravity(path) {
  const db = open(path), rows = [], issues = new Set();
  try {
    db.exec("BEGIN");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
    if (!tables.has("steps") && !tables.has("gen_metadata")) issues.add("schema");
    for (const [table, col] of [["steps","metadata"], ["gen_metadata","data"]]) {
      if (!tables.has(table)) continue;
      const query = db.prepare("SELECT CASE WHEN length(" + col + ") <= 33554432 THEN " + col +
        " END AS data FROM " + table + " WHERE " + col + " IS NOT NULL");
      for (const { data } of query.iterate()) {
        try { readMeta(data, table === "steps", rows); } catch { issues.add("malformed"); }
      }
    }
  } finally { db.close(); }
  return { rows, issues:[...issues] };
}

// Each generation, step and retry may expose a different subset of the same
// identifiers. Join transitive overlaps before applying any day filter.
export function reconcileAntigravity(sources, inRange, issues) {
  const byKey = new Map(), groups = new Set();
  for (const [root, rows] of sources) for (const r of rows) {
    if (!r.keys.length) { if (r.time == null || inRange(r.time)) issues.add("missingId"); continue; }
    const hits = new Set(r.keys.map(key => byKey.get(key)).filter(Boolean));
    let group = hits.values().next().value;
    if (!group) { group = { keys:new Set(), items:[] }; groups.add(group); }
    for (const other of hits) {
      if (other === group) continue;
      for (const key of other.keys) { byKey.set(key, group); group.keys.add(key); }
      for (const item of other.items) group.items.push(item);
      groups.delete(other);
    }
    for (const key of r.keys) { byKey.set(key, group); group.keys.add(key); }
    group.items.push({ root, r });
  }
  const records = [], catalog = new Map();
  for (const { items } of groups) {
    const entry = { time:Infinity, input:0, output:0, cached:0, created:0, reasoning:0 };
    const ids = new Set(), names = new Set(), roots = new Set(), variants = new Set();
    for (const { root, r } of items) {
      roots.add(root);
      if (r.time) entry.time = Math.min(entry.time, r.time);
      for (const k of ["input","output","cached","created","reasoning"]) entry[k] = Math.max(entry[k], r[k]);
      if (r.id) ids.add(r.id);
      if (r.model) names.add(r.model);
      if (r.variant) variants.add(r.variant);
    }
    if (!Number.isFinite(entry.time)) { issues.add("missingTime"); continue; }
    if (!inRange(entry.time)) continue;
    entry.conflict = names.size > 1 || ids.size > 1;
    if (names.size === 1) entry.model = [...names][0];
    if (variants.size === 1) entry.variant = [...variants][0];
    if (ids.size === 1 && roots.size === 1) {
      const key = [...roots][0] + "\0" + [...ids][0];
      if (!catalog.has(key)) catalog.set(key, new Set());
      entry.candidates = catalog.get(key);
      for (const name of names) entry.candidates.add(name);
    }
    records.push(entry);
  }
  for (const row of records) {
    if (!row.conflict && !row.model && row.candidates?.size === 1) {
      row.model = [...row.candidates][0];
      row.inferred = true;
    }
    delete row.candidates;
  }
  return records;
}
