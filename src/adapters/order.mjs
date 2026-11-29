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

export function reorderItems(items, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to ||
      from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const ordered = items.slice();
  ordered.splice(to, 0, ...ordered.splice(from, 1));
  return ordered;
}

function orderAnchors(ordered, keys, excluded) {
  const tails = [], previous = [];
  for (const [index, id] of ordered.entries()) {
    const key = keys.get(id);
    if (index === excluded || !validOrderKey(key)) continue;
    let start = 0, end = tails.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (keys.get(ordered[tails[middle]]) < key) start = middle + 1;
      else end = middle;
    }
    previous[index] = tails[start - 1];
    tails[start] = index;
  }
  const anchors = [];
  for (let index = tails.at(-1); index !== undefined; index = previous[index]) anchors.push(index);
  return anchors.reverse();
}

export function planReorder(ids, from, to, keys) {
  const ordered = reorderItems(ids, from, to);
  if (ordered === ids) return [];
  const visible = new Set(ids);
  const reserved = new Set([...keys].filter(([id, key]) => !visible.has(id) && key).map(([, key]) => key));

  // Preserve as many existing keys as possible. Prefer moving only the requested row when both plans preserve the same number.
  const stationary = orderAnchors(ordered, keys, to), all = orderAnchors(ordered, keys);
  const anchors = all.length > stationary.length ? all : stationary;
  anchors.push(ordered.length);
  const changes = [];
  let start = 0, lower;
  for (const anchor of anchors) {
    const upper = keys.get(ordered[anchor]);
    for (; start < anchor; start++) {
      let key = orderKeyBetween(lower, upper);
      while (reserved.has(key)) key = orderKeyBetween(key, upper);
      const id = ordered[start];
      if (keys.get(id) !== key) changes.push({ id, orderKey: key });
      lower = key;
    }
    start = anchor + 1;
    lower = upper;
  }
  return changes;
}

export function planMove(ids, moved, direction, keys) {
  const from = ids.indexOf(moved);
  return Math.abs(direction) === 1 ? planReorder(ids, from, from + direction, keys) : [];
}

export function folderVisualOrder(visible, saved) {
  const visibleSet = new Set(visible), savedSet = new Set(saved);
  return visible.filter(id => !savedSet.has(id)).concat(saved.filter(id => visibleSet.has(id)));
}

export function saveFolderOrder(visible, saved, ordered) {
  const visibleSet = new Set(visible), savedSet = new Set(saved);
  const slots = visible.filter(id => !savedSet.has(id)).concat(saved);
  let index = 0;
  return slots.map(id => visibleSet.has(id) ? ordered[index++] : id);
}
