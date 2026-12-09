import { timeMs } from "./metrics.mjs";
import { realRows, slots } from "./selectors.js";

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

function assignOrderKeys(ordered, to, keys) {
  const visible = new Set(ordered);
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

export function planReorder(ids, from, to, keys) {
  const ordered = reorderItems(ids, from, to);
  return ordered === ids ? [] : assignOrderKeys(ordered, to, keys);
}

export function planPin(pinned, id, to, keys) {
  if (pinned.includes(id) || !Number.isInteger(to) || to < 0 || to > pinned.length) return [];
  const ordered = pinned.slice();
  ordered.splice(to, 0, id);
  return assignOrderKeys(ordered, to, keys);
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

export function insertFolderThread(saved, id, { ids, to }) {
  if (!Array.isArray(ids) || ids.includes(id) || new Set(ids).size !== ids.length ||
      !Number.isInteger(to) || to < 0 || to > ids.length) return null;
  const order = saveFolderOrder(ids, saved.filter(peer => peer !== id), ids);
  const index = to < ids.length ? order.indexOf(ids[to]) : ids.length ? order.indexOf(ids.at(-1)) + 1 : 0;
  order.splice(index, 0, id);
  return order;
}

function appendMissing(order, ids) {
  const known = new Set(order), extra = [];
  for (const id of ids) {
    if (known.has(id)) continue;
    known.add(id);
    extra.push(id);
  }
  return extra.length ? order.concat(extra) : order;
}

function unpinOrder(saved, job) {
  return appendMissing(insertFolderThread(saved, job.key, job.placement), job.extraIds);
}

export function folderUnpinOrders(read, write) {
  const pending = new Map(), placements = new WeakMap(), unsaved = new Map();
  function withLocalOrders(saved) {
    let orders = saved;
    for (const [name, { previous, next }] of unsaved) {
      const current = saved[name] ?? [];
      if (previous.length === current.length && previous.every((id, index) => id === current[index])) {
        orders = { ...orders, [name]: next };
      } else unsaved.delete(name); // A subsequent saved reorder takes precedence.
    }
    return orders;
  }
  function save(name, update) {
    const all = read(), before = withLocalOrders(all)[name] ?? [], next = update(before);
    if (!next) return false;
    if (next === before) return true;
    try {
      write({ ...all, [name]: next });
      unsaved.delete(name);
    } catch (error) {
      unsaved.set(name, { previous: all[name] ?? [], next });
      throw error;
    }
    return true;
  }
  return {
    pending, withLocalOrders,
    begin(key, name, placement, pinnedAt) {
      const job = { key, name, placement, pinnedAt, extraIds: [], confirmed: false };
      pending.set(key, job);
      // The row drag may still be waiting for "Show more" after the live shell catches up.
      if (placement) placements.set(placement, job);
      return job;
    },
    commit(job) {
      job.confirmed = true;
      if (job.placement) save(job.name, saved => unpinOrder(saved, job));
    },
    cancel(job) {
      pending.delete(job.key);
      if (job.placement) placements.delete(job.placement);
    },
    extend(key, name, placement, ids) {
      const job = placements.get(placement);
      if (!job || job.name !== name || job.key !== key || !Array.isArray(ids)) return false;
      if (job.confirmed) return save(name, saved => saved.includes(key) ? appendMissing(saved, ids) : null);
      job.extraIds = appendMissing(job.extraIds, ids);
      return true;
    }
  };
}

export function folderUnpinView(sidebar, threads, saved, pending) {
  let visibleThreads = threads, orders = saved;
  for (const job of pending.values()) {
    if (job.placement && !job.confirmed) orders = { ...orders, [job.name]: unpinOrder(orders[job.name] ?? [], job) };
  }
  for (const row of pending.size ? realRows(sidebar) : []) {
    const key = row.dataset.threadItem, job = pending.get(key);
    if (!job || row.querySelector(slots.button)?.dataset.sidebarParent !== job.name) continue;
    // The host may commit its replacement before either dispatch or the shell update.
    const thread = threads.get(key);
    if (thread?.pinnedAt === job.pinnedAt) {
      if (visibleThreads === threads) visibleThreads = new Map(threads);
      visibleThreads.set(key, { ...thread, pinnedAt: null });
    }
  }
  return { threads: visibleThreads, orders };
}
