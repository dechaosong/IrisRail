import { isDelegatedJob, relationSource, subagentBadge } from "../adapters/subagents.mjs";
import { slots, splitKey } from "../adapters/selectors.js";
import { timeMs } from "../adapters/metrics.mjs";
import { resultToken, rowStatus, taskGroup } from "./attention.js";
import { element, icon, shadowHost } from "./controls.js";

const kinds = { jobs: "子任务", chats: "关联聊天" };
const priority = ["review", "running", "me", "results", "failure", "blocked", "other", "inactive", "history", "read-failure"];
const summaryStates = [
  ["review", "waiting-approval", "待审批"], ["running", "running", "运行中"], ["failure", "failed", "失败"]
];

function scopedProjection(snapshot, ref) {
  return snapshot?.projection?.thread?.id === ref.threadId && (!snapshot.environmentId || snapshot.environmentId === ref.environmentId)
    ? snapshot.projection : null;
}

export function forkPoint(snapshot, ref, runId) {
  const projection = scopedProjection(snapshot, ref);
  const run = runId && projection?.runs?.find(item => item.id === runId && (!item.threadId || item.threadId === ref.threadId));
  if (!run) return null;
  const message = run.userMessageId && projection.messages?.find(item => item.id === run.userMessageId && item.role === "user" &&
    (!item.threadId || item.threadId === ref.threadId) && (item.runId === runId || (item.runId == null && item.threadId === ref.threadId)));
  const text = typeof message?.text === "string" ? message.text.trim().replace(/\s+/gu, " ") : "";
  const excerpt = [...text].slice(0, 100).join("");
  return { ordinal: Number.isSafeInteger(run.ordinal) && run.ordinal > 0 ? run.ordinal : null,
    messageId: message?.id ?? null, excerpt: excerpt.length < text.length ? `${excerpt}…` : excerpt };
}

export function runProviderInstance(snapshot, ref, runId) {
  return scopedProjection(snapshot, ref)?.runs?.find(run =>
    run.id === runId && (!run.threadId || run.threadId === ref.threadId))?.providerInstanceId;
}

export function selectedRelationHistory(readHistory, changed) {
  let request;
  function clear() {
    request?.controller.abort();
    request = null;
  }
  function select(key, token, project) {
    if (request && request.key === key && request.token === token) return request;
    clear();
    if (!token || !readHistory) return null;
    const controller = new AbortController(), ref = splitKey(key);
    const current = { key, token, controller };
    request = current;
    Promise.resolve().then(() => controller.signal.aborted ? null : readHistory(ref, controller.signal)).then(snapshot => {
      if (request === current) current.value = project(snapshot, ref);
    }).catch(() => { current.error = true; current.value = undefined; }).finally(() => {
      if (request !== current) return;
      changed();
    });
    return current;
  }
  return { clear, select };
}

export function taskLabel(thread, group) {
  if (group === "me") {
    if (thread.pendingRuntimeRequest?.kind === "auth_refresh") return "需刷新鉴权";
    if (thread.pendingRuntimeRequest?.kind === "user_input") return "待我答复";
    return thread.pendingRuntimeRequest ? "待审批" : "待我审查";
  }
  if (group === "history") return thread.status === "failed" ? "失败" : "完成";
  return { failure: "失败", results: "完成", other: "等待子任务", blocked: "受阻",
    running: "进行中", inactive: "未运行" }[group];
}

function taskRank(thread, group) {
  if (group === "history" && thread.status === "failed") return "read-failure";
  if (group === "me" && !["user_input", "auth_refresh"].includes(thread.pendingRuntimeRequest?.kind)) return "review";
  return group;
}

function firstTime(...values) {
  for (const value of values) {
    const stamp = timeMs(value);
    if (Number.isFinite(stamp)) return stamp;
  }
  return 0;
}

function taskTimes(thread, group) {
  const submittedAt = firstTime(thread.latestRunRequestedAt, thread.createdAt);
  let eventTime;
  if (group === "me") eventTime = thread.pendingRuntimeRequest ? thread.pendingRuntimeRequest.createdAt : thread.latestRunCompletedAt;
  else if (["results", "failure", "history"].includes(group)) eventTime = thread.latestRunCompletedAt;
  else if (["running", "blocked", "other"].includes(group)) eventTime = thread.activityRunStartedAt;
  return { at: firstTime(eventTime, thread.latestRunStartedAt, submittedAt), submittedAt };
}

function summaryCounts(jobs) {
  const counts = { review: 0, running: 0, failure: 0 };
  for (const { rank } of jobs) if (Object.hasOwn(counts, rank)) counts[rank]++;
  return counts;
}

export function createRelations(document, { rightOpen, deleteSideChat, readHistory, openSource, canLocateRun, openRun, onRead, generationFor }) {
  const entries = new Map(), expanded = new Map(), readTokens = new Map(), runInstances = new Map();
  const preview = shadowHost(document, "task-preview");
  let threads = new Map(), groups = new Map(), rows = [], flags = {}, providers, routeKey, activeChild;
  let previewIdentity, previewOpen, restOpen = false, previewSignature, pendingFocus;
  const storeKey = key => `irisrail.relationRead.v1:${key}`;
  const epoch = key => generationFor?.(splitKey(key).environmentId);
  const openedRun = selectedRelationHistory(readHistory, refresh);

  function seenResult(key, thread) {
    const token = resultToken(thread);
    if (!token) return false;
    if (!readTokens.has(key)) {
      try { readTokens.set(key, document.defaultView.localStorage.getItem(storeKey(key))); }
      catch { readTokens.set(key, null); }
    }
    return readTokens.get(key) === token;
  }
  function trackOpenedTask() {
    const key = activeChild ?? routeKey, thread = threads.get(key);
    if ((!flags.subagents && !flags.composerSubtasks) || !isDelegatedJob(thread)) { openedRun.clear(); return; }
    const runId = thread.activeRunId ?? thread.latestRunId;
    const generation = epoch(key);
    const data = openedRun.select(key, runId && JSON.stringify([runId, generation]), (snapshot, ref) => runProviderInstance(snapshot, ref, runId));
    if (data?.value) runInstances.set(key, { id: runId, epoch: generation, instanceId: data.value });
    const token = resultToken(thread);
    if (!token || taskGroup(thread) === "me" || seenResult(key, thread)) return;
    readTokens.set(key, token);
    try { document.defaultView.localStorage.setItem(storeKey(key), token); } catch { /* Still read in this window. */ }
    document.defaultView.queueMicrotask(onRead);
  }
  function fold(parentKey) {
    expanded.get(parentKey)?.history?.clear();
    expanded.delete(parentKey);
  }
  function plain(tag, text, className = "") {
    const node = element(document, tag, className, text);
    node.translate = false;
    return node;
  }
  function button(text, action, focusId, className = "ir-rel-link") {
    const node = element(document, "button", className, text);
    node.type = "button";
    node.dataset.focus = focusId;
    node.addEventListener("click", event => action(node, event));
    return node;
  }
  function countButton(label, counts, open, action, id, className) {
    const node = button(undefined, action, id, className);
    node.setAttribute("aria-expanded", String(open));
    node.append(element(document, "span", "ir-rel-count", label));
    for (const [rank, status, text] of summaryStates) {
      if (!counts?.[rank]) continue;
      const badge = element(document, "small", "ir-rel-badge", `${text} ${counts[rank]}`);
      badge.dataset.status = status;
      node.append(" ", badge);
    }
    return node;
  }
  function refocus(root, id, scroll = false) {
    const target = id && [...root.querySelectorAll("[data-focus]")].find(node => node.dataset.focus === id);
    if (!target) return false;
    if (scroll) target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    target.focus({ preventScroll: true });
    return true;
  }
  function executor(key, thread) {
    const run = runInstances.get(key);
    const instanceId = run && run.id === (thread.activeRunId ?? thread.latestRunId) && run.epoch === epoch(key) ?
      run.instanceId : thread.executorInstanceId ?? thread.providerInstanceId;
    return subagentBadge(instanceId, providers?.(splitKey(key).environmentId));
  }
  function itemViews(parentKey, kind, withBadges = true) {
    const views = (groups.get(parentKey)?.[kind] ?? []).map(({ key, thread }) => {
      const status = kind === "jobs" ? rowStatus(thread) : null;
      const group = status && taskGroup(thread, seenResult(key, thread), status);
      const badge = withBadges && group ? executor(key, thread) : null;
      const label = group ? taskLabel(thread, group) : null;
      const rank = taskRank(thread, group);
      const tone = rank === "results" || rank === "history" ? "completed" : status;
      return { key, title: thread.title || thread.id, group, badge, rank, tone, ...(group && withBadges && taskTimes(thread, group)),
        label, sideChat: thread.relationshipToParent === "side_chat",
        current: key === activeChild && parentKey === routeKey };
    });
    return kind === "jobs" && withBadges ? views.sort((left, right) => priority.indexOf(left.rank) - priority.indexOf(right.rank) ||
      right.at - left.at || right.submittedAt - left.submittedAt || left.key.localeCompare(right.key)) : views;
  }
  function openOriginal(parentKey, childKey, event) {
    event.preventDefault();
    const thread = threads.get(childKey), ref = splitKey(childKey), parent = splitKey(parentKey);
    if (!thread) return;
    if (ref.environmentId !== parent.environmentId) openSource(ref);
    else rightOpen(ref.environmentId, parent.threadId, ref.threadId, event.ctrlKey || event.metaKey || event.button === 1);
  }
  function relationItem(parentKey, item) {
    const node = button(undefined, (_, event) => openOriginal(parentKey, item.key, event), item.key, "ir-rel-item");
    node.addEventListener("auxclick", event => { if (event.button === 1) openOriginal(parentKey, item.key, event); });
    const mark = plain("span", undefined, "ir-rel-mark");
    mark.setAttribute("aria-hidden", "true");
    if (item.badge) {
      mark.title = item.badge.name;
      if (item.badge.mark) mark.dataset.brand = item.badge.mark;
      else mark.append(icon(document, "tasks"));
      mark.append(plain("span", item.badge.text, "ir-provider-initials"));
    } else mark.append(icon(document, item.group ? "tasks" : item.sideChat ? "chat" : "branch"));
    const name = plain("span", item.title, "ir-rel-title");
    name.title = item.title;
    node.append(mark, name);
    if (item.label) {
      const status = element(document, "small", "ir-rel-status");
      const outcome = element(document, "span", "ir-rel-outcome", item.label);
      outcome.dataset.status = item.tone;
      status.append(outcome);
      if (["results", "failure", "history"].includes(item.group)) {
        status.append(" · ", element(document, "span", "", item.group === "history" ? "已读" : "未读"));
      }
      node.append(status);
    }
    if (item.badge) node.append(plain("span", item.badge.name, "ir-rel-sr"));
    node.dataset.group = item.group ?? "chats";
    if (item.current) node.setAttribute("aria-current", "true");
    return node;
  }
  function originData(key, view) {
    const source = relationSource(key, threads);
    const request = view.history.select(source.key, source.runId,
      (snapshot, ref) => forkPoint(snapshot, ref, source.runId));
    const canJump = source.runId && (request?.value?.messageId || canLocateRun?.(source.ref, source.runId));
    return { source, request, canJump };
  }
  function originBody(parentKey, view, { source, request, canJump }) {
    const body = element(document, "div", "ir-rel-detail");
    const block = element(document, "div", "ir-rel-source");
    const link = button(undefined, () => openSource(source.ref), "source");
    link.append(plain("span", source.thread.title || source.ref.threadId));
    block.append(element(document, "h3", "", "来源会话"), link);
    if (source.runId) {
      const point = request?.value;
      block.append(element(document, "h3", "", "分支起点"));
      if (point?.ordinal) block.append(element(document, "p", "ir-rel-muted", `第 ${point.ordinal} 轮`));
      if (point?.excerpt) block.append(plain("p", point.excerpt));
      if (!point?.ordinal && !point?.excerpt) block.append(plain("code", source.runId));
      if (canJump) block.append(button("定位到分支起点", () => openRun(source.ref, source.runId, point?.messageId ?? undefined), "run"));
      if (request?.error) block.append(element(document, "p", "ir-rel-muted", "暂时读不到分支起点"));
    }
    body.append(block);
    const actions = element(document, "div", "ir-rel-detail-actions");
    if (request?.error) actions.append(button("重试", () => { view.history.clear(); refreshRows(); }, "retry"));
    actions.append(button("收起", () => {
      fold(parentKey); refresh(); rows.find(row => row.dataset.threadItem === parentKey)?.querySelector(slots.button)?.focus({ preventScroll: true });
    }, "close"));
    body.append(actions);
    return body;
  }
  function refreshPreview() {
    const parent = threads.get(routeKey);
    const shell = flags.composerSubtasks && groups.get(routeKey)?.jobs.length && [...document.querySelectorAll('[data-slot="composer-shell"] > [data-slot="composer-host"]')]
      .find(node => !node.closest("[data-side-chat-pane], [inert]") && node.checkVisibility())?.parentElement;
    if (!shell || !parent) { preview.host.remove(); previewSignature = undefined; return; }
    if (preview.host.nextElementSibling !== shell) shell.before(preview.host);
    const identity = JSON.stringify([routeKey, parent.activeRunId ?? parent.latestRunId ?? null]);
    if (identity !== previewIdentity) {
      previewIdentity = identity; previewOpen = undefined; restOpen = false;
    }
    const ordered = itemViews(routeKey, "jobs"), active = ordered.filter(view => view.group === "me" || view.group === "running").slice(0, 2);
    const open = previewOpen ?? active.length > 0, remaining = ordered.filter(view => !active.includes(view));
    const signature = JSON.stringify([identity, ordered, open, restOpen]);
    if (previewSignature === signature) return;
    previewSignature = signature;
    const focus = preview.shadow.activeElement?.dataset.focus;
    const header = countButton(`子任务 ${ordered.length}`, summaryCounts(ordered), open, () => {
      previewOpen = !open; restOpen = false; refreshPreview();
    }, "preview", "ir-preview-toggle");
    const content = element(document, "div", "ir-preview-list");
    if (open) {
      for (const item of active.length ? active : ordered) content.append(relationItem(routeKey, item));
      if (active.length && remaining.length) {
        content.append(countButton(`其余 ${remaining.length} 项`, restOpen ? null : summaryCounts(remaining), restOpen,
          () => { restOpen = !restOpen; refreshPreview(); }, "remaining", "ir-preview-toggle"));
        if (restOpen) for (const item of remaining) content.append(relationItem(routeKey, item));
      }
    }
    preview.shadow.replaceChildren(header, content);
    if (focus && !refocus(preview.shadow, focus)) header.focus({ preventScroll: true });
  }
  function refreshRows() {
    const visible = new Set(rows);
    for (const [row, entry] of entries) {
      if (visible.has(row) && entry.key === row.dataset.threadItem && flags.subagents &&
          (groups.has(entry.key) || expanded.get(entry.key)?.kind === "origin")) continue;
      entry.host.remove(); entries.delete(row);
    }
    if (!flags.subagents) return;
    for (const row of rows) {
      const key = row.dataset.threadItem, group = groups.get(key), view = expanded.get(key);
      if (!group && view?.kind !== "origin") continue;
      let entry = entries.get(row);
      if (!entry) {
        entry = { ...shadowHost(document, "relation-links"), key };
        for (const type of ["click", "auxclick", "dblclick", "pointerdown", "contextmenu"]) entry.host.addEventListener(type, event => event.stopPropagation());
        entry.host.addEventListener("keydown", event => {
          event.stopPropagation();
          if (event.key !== "Escape" || !expanded.has(key)) return;
          event.preventDefault();
          const { kind } = expanded.get(key);
          fold(key);
          refresh();
          if (!refocus(entry.shadow, kind)) row.querySelector(slots.button)?.focus({ preventScroll: true });
        });
        entries.set(row, entry);
      }
      if (entry.host.parentNode !== row) row.append(entry.host);
      const jobs = group?.jobs.length ? itemViews(key, "jobs", view?.kind === "jobs") : [];
      const counts = summaryCounts(jobs), kind = view?.kind;
      const items = kind === "jobs" ? jobs : kind === "chats" ? itemViews(key, kind) : [];
      const data = kind === "origin" && originData(key, view), request = data?.request;
      const signature = JSON.stringify([jobs.length, group?.chats.length, counts, kind, items, request?.token,
        request?.error, data?.source?.key, data?.source?.thread.title, data?.canJump]);
      if (signature === entry.signature && entry.value === request?.value) continue;
      entry.signature = signature;
      entry.value = request?.value;
      const focus = entry.shadow.activeElement?.dataset.focus;
      const links = element(document, "div", "ir-rel-links");
      for (const tab of Object.keys(kinds)) {
        if (!group?.[tab].length) continue;
        const toggle = countButton(`${kinds[tab]} ${group[tab].length}`, tab === "jobs" ? counts : null, kind === tab, trigger => {
          if (kind === tab) { fold(key); refresh(); } else openList(key, tab, trigger);
        }, tab);
        toggle.dataset.related = tab;
        links.append(toggle);
      }
      const content = element(document, "div", "ir-rel-list");
      if (kind === "origin") content.append(originBody(key, view, data));
      else for (const item of items) {
        const wrap = element(document, "div", "ir-rel-entry");
        if (item.group === "history") wrap.dataset.history = "";
        wrap.append(relationItem(key, item));
        if (item.sideChat) {
          const remove = button(undefined, (_, event) => {
            if (event.isTrusted) void deleteSideChat(key, item.key);
          }, `delete:${item.key}`, "ir-rel-delete");
          remove.setAttribute("aria-label", "删除侧聊");
          remove.title = "删除侧聊";
          remove.append(icon(document, "trash"));
          wrap.append(remove);
        }
        content.append(wrap);
      }
      entry.shadow.replaceChildren(...(links.childElementCount ? [links] : []), ...(kind ? [content] : []));
      if (focus && !refocus(entry.shadow, focus)) refocus(entry.shadow, kind);
    }
    if (pendingFocus) {
      const { parentKey, id, row } = pendingFocus;
      const target = entries.get(row) ?? [...entries.values()].find(entry => entry.key === parentKey && entry.host.getClientRects().length);
      if (target?.key === parentKey && target.host.getBoundingClientRect().right > 0 && refocus(target.shadow, id, true)) pendingFocus = null;
    }
  }
  function refresh() { trackOpenedTask(); refreshRows(); refreshPreview(); }
  function focusRequest(parentKey, id, trigger) {
    pendingFocus = { parentKey, id, row: trigger?.getRootNode().host?.closest("[data-thread-item]") };
  }
  function openList(parentKey, kind = "jobs", trigger) {
    if (!flags.subagents || !groups.get(parentKey)?.[kind]?.length) return false;
    fold(parentKey);
    expanded.set(parentKey, { kind, epoch: epoch(parentKey) });
    focusRequest(parentKey, kind, trigger);
    refresh();
    return true;
  }
  function openOrigin(key, trigger) {
    const source = relationSource(key, threads);
    if (!flags.subagents || !source) return false;
    fold(key);
    expanded.set(key, { kind: "origin", epoch: epoch(key), sourceKey: source.key, sourceEpoch: epoch(source.key),
      history: selectedRelationHistory(readHistory, () => { validate(); refreshRows(); }) });
    focusRequest(key, "source", trigger);
    refresh();
    return true;
  }
  function validate() {
    for (const [key, view] of expanded) {
      const { kind } = view;
      if (!flags.subagents || view.epoch !== epoch(key) ||
          (kind === "origin" ? relationSource(key, threads)?.key !== view.sourceKey || epoch(view.sourceKey) !== view.sourceEpoch :
            !groups.get(key)?.[kind]?.length)) fold(key);
    }
  }
  return { openList, openOrigin, seenResult,
    render(nextRows, state) {
      if (routeKey !== state.routeKey || !state.flags.subagents) pendingFocus = null;
      ({ threads, groups, routeKey, flags, providers, activeChild } = state);
      rows = nextRows;
      for (const key of runInstances.keys()) if (!threads.has(key)) runInstances.delete(key);
      validate(); refresh();
    },
    dispose() {
      openedRun.clear();
      for (const key of expanded.keys()) fold(key);
      for (const entry of entries.values()) entry.host.remove();
      entries.clear(); preview.host.remove();
    }
  };
}
