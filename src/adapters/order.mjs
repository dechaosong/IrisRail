import { timeMs } from "./metrics.mjs";

export const validOrderKey = value => typeof value === "string" && /^0?[a-z]*[b-z]$/.test(value);

function midpoint(lower, upper) {
  let prefix = "";
  let offset = 0;
  while (upper && (lower[offset] ?? "a") === upper[offset]) prefix += upper[offset++];
  const low = lower.charCodeAt(offset) - 97 || 0;
  const high = upper ? upper.charCodeAt(offset) - 97 : 26;
  if (high - low > 1) return prefix + String.fromCharCode(97 + Math.round((low + high) / 2));
  if (upper.length > offset + 1) return prefix + upper[offset];
  return prefix + String.fromCharCode(97 + low) + midpoint(lower.slice(offset + 1), "");
}

export function orderKeyBetween(before, after) {
  const lower = before ?? "";
  const upper = after ?? "";
  if ((lower && !validOrderKey(lower)) || (upper && (!validOrderKey(upper) || lower >= upper))) return null;
  if (upper.startsWith("0")) return "0" + midpoint(lower.slice(1), upper.slice(1));
  if (lower.startsWith("0")) return "0" + midpoint(lower.slice(1), "");
  return midpoint(lower, upper);
}

function digits(value, width) {
  let key = "";
  for (let index = 0; index < width; index++) {
    key = String.fromCharCode(97 + (value % 26)) + key;
    value = Math.floor(value / 26);
  }
  return key;
}

export function activeOrderKey(thread) {
  if (thread.activeOrderKey != null) return thread.activeOrderKey;
  const epoch = Math.max(timeMs(thread.createdAt) || 0, timeMs(thread.unsettledAt) || 0, 0);
  const max = 26 ** 10 - 1;
  return "0" + digits(max - Math.min(max, epoch), 10) + "n";
}

export function manualSection(thread, layout) {
  if (!thread || thread.archivedAt || ["snoozed", "settled", "working"].includes(layout.shelf)) return null;
  if (thread.pinnedAt) return "pinned";
  if (layout.boring || layout.working || thread.settledAt || thread.snoozedUntil) return null;
  return "active";
}

export function planMove(ids, moved, direction, keys) {
  const from = ids.indexOf(moved);
  const to = from + direction;
  if (Math.abs(direction) !== 1 || from < 0 || to < 0 || to >= ids.length) return [];
  const ordered = ids.slice();
  [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
  const visible = new Set(ordered);
  const reserved = new Set([...keys].filter(([id, key]) => !visible.has(id) && key).map(([, key]) => key));
  const before = ordered[to - 1], after = ordered[to + 1];
  if ((!before || keys.get(before)) && (!after || keys.get(after))) {
    let key = orderKeyBetween(keys.get(before), keys.get(after));
    while (key && reserved.has(key)) key = orderKeyBetween(key, keys.get(after));
    if (key) return [{ id: moved, orderKey: key }];
  }
  const count = ordered.length + reserved.size;
  let width = 2;
  while (26 ** width <= (count + 1) * 2) width++;
  const step = 26 ** width / (count + 1);
  const spread = [];
  for (let index = 1; spread.length < ordered.length; index++) {
    const value = Math.round(index * step);
    const key = digits(value + Number(value % 26 === 0), width);
    if (!reserved.has(key)) spread.push(key);
  }
  return ordered.flatMap((id, index) => keys.get(id) === spread[index] ? [] : [{ id, orderKey: spread[index] }]);
}
