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

function familyRoot(key, thread, threads) {
  const { environmentId } = splitKey(key);
  if (foreign(thread, environmentId)) return null;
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

function groupChildren(threads, includes, owner = familyRoot) {
  const groups = new Map();
  for (const [key, thread] of threads) {
    if (!includes(thread) || thread.archivedAt || thread.deletedAt) continue;
    const parent = owner(key, thread, threads);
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

export function isDelegatedJob(thread) {
  return thread?.creationSource === "mcp" && (thread.relationshipToParent === "subagent" ||
    (!thread.relationshipToParent && !!thread.delegatedFrom?.threadId));
}

export function groupUsageChildren(threads) {
  return groupChildren(threads, thread => thread.relationshipToParent === "workflow_step" ||
    thread.relationshipToParent === "subagent" || isDelegatedJob(thread), owningConversation);
}

export function relationSource(key, threads) {
  const thread = threads.get(key), ref = splitKey(key);
  if (!thread || !ref) return null;
  const delegated = thread.delegatedFrom;
  if (isDelegatedJob(thread) && delegated?.threadId) {
    const sourceKey = `${delegated.environmentId}:${delegated.threadId}`, source = threads.get(sourceKey);
    if (!delegated.environmentId || !source || source.deletedAt || sourceKey === key ||
        thread.id !== ref.threadId || source.id !== delegated.threadId) return null;
    return { key: sourceKey, thread: source, ref: splitKey(sourceKey), runId: null };
  }
  if (foreign(thread, ref.environmentId)) return null;
  const fork = thread.forkedFrom;
  const sourceId = thread.parentThreadId ?? (fork?.type === "run" ? fork.threadId : null) ?? thread.delegatedFrom?.threadId;
  if (!sourceId || sourceId === ref.threadId) return null;
  const sourceKey = `${ref.environmentId}:${sourceId}`, source = threads.get(sourceKey);
  if (!source || source.deletedAt) return null;
  return { key: sourceKey, thread: source, ref: splitKey(sourceKey),
    runId: fork?.type === "run" && fork.threadId === sourceId ? fork.runId ?? null : null };
}

function owningConversation(key, thread, threads) {
  const seen = new Set([key]);
  let ancestor = relationSource(key, threads);
  while (ancestor && !seen.has(ancestor.key) && (childKinds.has(ancestor.thread.relationshipToParent) || isDelegatedJob(ancestor.thread)) &&
      !ancestor.thread.archivedAt) {
    seen.add(ancestor.key);
    ancestor = relationSource(ancestor.key, threads);
  }
  const parent = ancestor?.key ?? (!thread.delegatedFrom && !thread.parentThreadId && thread.rootThreadId ?
    `${splitKey(key).environmentId}:${thread.rootThreadId}` : null);
  if (!parent || seen.has(parent) || !host(threads.get(parent), splitKey(parent).environmentId) || isDelegatedJob(threads.get(parent))) return null;
  return parent;
}

export function groupRelations(threads) {
  const groups = new Map();
  for (const [key, thread] of threads) {
    const kind = thread.relationshipToParent;
    const job = isDelegatedJob(thread);
    if ((!job && kind !== "side_chat" && kind !== "fork") || thread.archivedAt || thread.deletedAt) continue;
    const parent = owningConversation(key, thread, threads);
    if (!parent) continue;
    if (!groups.has(parent)) groups.set(parent, { jobs: [], chats: [] });
    groups.get(parent)[job ? "jobs" : "chats"].push({ key, thread });
  }
  for (const { jobs, chats } of groups.values()) {
    for (const entries of [jobs, chats]) entries.sort((left, right) =>
      sortTime(right.thread) - sortTime(left.thread) || left.key.localeCompare(right.key));
  }
  return groups;
}

const providerMarks = new Map([
  ["codex", "codex"], ["openai", "codex"],
  ["claude", "claude"], ["claude-code", "claude"], ["claudeAgent", "claude"],
  ["antigravity", "antigravity"], ["antigravity-acp", "antigravity"]
]);

export function subagentBadge(instanceId, providers = []) {
  if (!instanceId) return null;
  const provider = providers.find(item => item.instanceId === instanceId);
  const label = provider?.displayName?.trim();
  const name = label && /^[\p{L}\p{N} _().,:/·+-]{1,80}$/u.test(label) ? label :
    /^[\w.-]{1,80}$/.test(instanceId) ? instanceId : null;
  if (!name) return null;
  let words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 1) words = words[0].replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").split(" ");
  const text = (words.length > 1 ? words.slice(0, 2).map(word => [...word][0]).join("") :
    [...(words[0] ?? "")].slice(0, 2).join("")).toUpperCase();
  const mark = providerMarks.get(provider?.driver || instanceId);
  return text ? { text, name, ...(mark && { mark }) } : null;
}
