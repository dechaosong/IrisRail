import { timeMs } from "./metrics.mjs";
import { splitKey } from "./selectors.js";

const childKinds = new Set(["subagent", "side_chat", "workflow_step"]);

function foreign(thread, environmentId) {
  return thread?.delegatedFrom?.environmentId && thread.delegatedFrom.environmentId !== environmentId;
}

function host(thread, environmentId) {
  return thread && !foreign(thread, environmentId) && !childKinds.has(thread.relationshipToParent) &&
    !thread.archivedAt && !thread.deletedAt;
}

function parentOf(thread, environmentId, threads) {
  const keyOf = id => `${environmentId}:${id}`;
  if (thread.rootThreadId && thread.rootThreadId !== thread.id) {
    const root = keyOf(thread.rootThreadId);
    return host(threads.get(root), environmentId) ? root : null;
  }
  const seen = new Set([thread.id]);
  let ancestor = thread;
  while (ancestor?.parentThreadId) {
    const id = ancestor.parentThreadId;
    if (seen.has(id)) return null;
    seen.add(id);
    ancestor = threads.get(keyOf(id));
    if (foreign(ancestor, environmentId)) return null;
  }
  return ancestor !== thread && host(ancestor, environmentId) ? keyOf(ancestor.id) : null;
}

function sortTime(thread) {
  const created = timeMs(thread.createdAt), updated = timeMs(thread.updatedAt);
  return Number.isFinite(created) ? created : Number.isFinite(updated) ? updated : -Infinity;
}

function groupChildren(threads, includes) {
  const groups = new Map();
  for (const [key, thread] of threads) {
    if (!includes(thread) || thread.archivedAt || thread.deletedAt) continue;
    const { environmentId } = splitKey(key);
    if (foreign(thread, environmentId)) continue;
    const parent = parentOf(thread, environmentId, threads);
    if (!parent) continue;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push({ key, thread });
  }
  return groups;
}

export function groupSubagents(threads) {
  const groups = groupChildren(threads, thread => thread.relationshipToParent === "side_chat" || (thread.relationshipToParent === "subagent" && thread.creationSource === "mcp"));
  for (const children of groups.values()) children.sort((a, b) => sortTime(b.thread) - sortTime(a.thread) ||
    (a.thread.id < b.thread.id ? -1 : Number(a.thread.id !== b.thread.id)));
  return groups;
}

export function groupExecutionChildren(threads) {
  return groupChildren(threads, ({ relationshipToParent }) => relationshipToParent === "subagent" || relationshipToParent === "workflow_step");
}

const abbreviations = {
  "sample-proxy": "MC", demo_secondary: "AP", fixture_pro_1m: "AP",
  antigravity: "AU", fixture_ultra: "AU", codex: "CD"
};

export function subagentBadge(instanceId, providers = []) {
  if (!instanceId) return null;
  const provider = providers.find(item => item.instanceId === instanceId);
  const label = provider?.displayName?.trim();
  const name = label && /^[\p{L}\p{N} _().,:/·+-]{1,80}$/u.test(label) ? label :
    /^[\w.-]{1,80}$/.test(instanceId) ? instanceId : null;
  if (!name) return null;
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const id = instanceId.toLowerCase();
  const text = Object.hasOwn(abbreviations, id) ? abbreviations[id] : (words.length > 1 ?
    words.slice(0, 3).map(word => [...word][0]).join("") : [...(words[0] ?? "")].slice(0, 3).join("")).toUpperCase();
  return text ? { text, name } : null;
}
