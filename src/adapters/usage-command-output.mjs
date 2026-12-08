// The v2 command item records the command and its output, but has no file revision.
// Compare the recorded text. Never run the command or open the reported file.
const excerptLimit = 2400;

function sameOpeningLines(left, right) {
  let a = 0, b = 0, lines = 0;
  while (a < left.length && b < right.length) {
    const nextA = left.indexOf("\n", a), nextB = right.indexOf("\n", b);
    const endA = nextA < 0 ? left.length : nextA - Number(left[nextA - 1] === "\r");
    const endB = nextB < 0 ? right.length : nextB - Number(right[nextB - 1] === "\r");
    if (endA - a !== endB - b || left.slice(a, endA) !== right.slice(b, endB)) break;
    lines++;
    if (nextA < 0 || nextB < 0) break;
    a = nextA + 1;
    b = nextB + 1;
  }
  return lines;
}

function prefix(text, limit) {
  if (text.length <= limit) return text;
  const lastUnit = text.charCodeAt(limit - 1);
  return text.slice(0, lastUnit >= 0xd800 && lastUnit <= 0xdbff ? limit - 1 : limit);
}

function excerpt(record) {
  const { row, item } = record;
  const output = typeof item.output === "string" && !item.outputOmitted ? item.output : null;
  return { run:row.run, turn:row.turn, command:prefix(item.input, 320), output:output === null ? null : prefix(output, excerptLimit),
    clipped:output != null && output.length > excerptLimit };
}

function hasOutput(item) {
  return typeof item?.output === "string" && !item.outputOmitted;
}

export async function readRecordedItem(expected, readItem, signal) {
  signal?.throwIfAborted();
  const full = (await readItem(expected.threadId, expected.id, signal))?.item;
  signal?.throwIfAborted();
  return full && full.id === expected.id && full.threadId === expected.threadId && full.runId === expected.runId &&
    full.providerTurnId === expected.providerTurnId && full.type === expected.type ? full : null;
}

export function commandRecords(projection, owned, selected) {
  if (!selected) return null;
  const seen = new Set(), current = [], previous = new Map();
  function visit(item) {
    if (item?.type !== "command_execution" || !item.id || seen.has(item.id) || item.threadId !== projection.thread.id ||
        typeof item.input !== "string" || !item.input.trim()) return;
    const row = owned.get(item.providerTurnId);
    if (!row || row.runId !== item.runId) return;
    seen.add(item.id);
    const record = { item, row };
    if (row.id === selected.id) { current.push(record); return; }
    if (row.stream !== selected.stream || row.nativeStream !== selected.nativeStream || row.turn == null ||
        selected.turn == null || row.turn >= selected.turn || item.status !== "completed") return;
    let prior = previous.get(item.input);
    if (!prior) { prior = {}; previous.set(item.input, prior); }
    for (const key of hasOutput(item) ? ["latest", "available"] : ["latest"]) {
      const last = prior[key];
      if (!last || row.turn > last.row.turn || (row.turn === last.row.turn && item.ordinal > last.item.ordinal)) prior[key] = record;
    }
  }
  for (const item of projection.turnItems ?? []) visit(item);
  for (const entry of projection.visibleTurnItems ?? []) {
    if (entry.visibility === "local" && entry.sourceThreadId === projection.thread.id) visit(entry.item);
  }
  return {current, previous};
}

function rankedCommands(current) {
  const bytes = new TextEncoder();
  const ranked = current.map(record => {
    const size = hasOutput(record.item) ? bytes.encode(record.item.output).byteLength : null;
    return { record, size };
  }).sort((a, b) => (b.size ?? -1) - (a.size ?? -1));
  return ranked.slice(0,3);
}

export function commandOutputs(records, ranked = records && rankedCommands(records.current)) {
  if (!records) return null;
  const {current, previous} = records;
  return { count:current.length, available:current.filter(r => hasOutput(r.item)).length, commands:ranked.map(({ record, size }) => {
    const prior = previous.get(record.item.input);
    const before = hasOutput(prior?.latest?.item) ? prior.latest : prior?.available;
    const comparable = before && size != null && record.item.status === "completed";
    return { ...excerpt(record), size, ...(comparable && { previous:excerpt(before),
      sameLines:sameOpeningLines(before.item.output, record.item.output) }) };
  }) };
}

// Full T3 history can omit command bodies too. Request only this selection;
// prioritize repeated commands, then recent ones, when the selection is large.
export async function readCommandOutputs(records, readItem, signal) {
  if (!records) return null;
  const {current, previous} = records;
  async function hydrate(record) {
    signal.throwIfAborted();
    const {item} = record;
    if (hasOutput(item)) return;
    try {
      const full = await readRecordedItem(item, readItem, signal);
      if (hasOutput(full) && full.input === item.input) record.item = full;
    } catch { signal.throwIfAborted(); }
  }
  const missing = current.filter(r => !hasOutput(r.item)).sort((a,b) =>
    Number(previous.has(b.item.input)) - Number(previous.has(a.item.input)) || b.item.ordinal - a.item.ordinal);
  for (const record of missing.slice(0,16)) await hydrate(record);
  const ranked = rankedCommands(current);
  const earlier = new Set(ranked.filter(r => r.size != null).map(r => previous.get(r.record.item.input)?.latest).filter(Boolean));
  for (const record of earlier) await hydrate(record);
  return commandOutputs(records, ranked);
}
