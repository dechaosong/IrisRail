import { collaborationRequests } from "../adapters/collaboration.mjs";
import { collaborationMembers } from "../adapters/collaboration-history.mjs";
import { collaborationLog, taskStatus } from "./collaboration-record.js";
import { isRunning } from "../adapters/native-actions.mjs";
import { subagentBadge } from "../adapters/subagents.mjs";
import { boxOf, control, element, icon, shadowHost } from "./controls.js";
import { t } from "./i18n.js";
import { timeSelector } from "./reply-usage.js";

export function collaborationProgress(page, { readHistory, rightOpen, openRun }) {
  const document = page.document, progress = shadowHost(document, "collaboration-progress");
  const footers = new Map();
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const button = (text, label, action, cls) => {
    const node = control(document, text, label, action);
    node.classList.add(cls);
    return node;
  };
  function literal(tag, cls, value) {
    const node = el(tag, cls, value);
    node.translate = false;
    return node;
  }
  let scope, state, expanded = false, activeId, signature, reading;
  function showThread(id, runId) {
    const { ref } = state;
    if (!id || id === ref.threadId) {
      if (runId) void openRun(ref, runId);
      else document.querySelector('[data-slot="composer-shell"]:not([data-side-chat-pane] *)')?.scrollIntoView({ block: "nearest" });
    } else void rightOpen(ref.environmentId, ref.threadId, id);
  }
  function taskLine(member) {
    const task = member.tasks.at(-1);
    const providers = state.frame?.config?.providers ?? [];
    const badge = subagentBadge(task.provider, providers);
    const mark = el("span", "ir-rel-mark");
    if (badge?.mark) mark.dataset.brand = badge.mark;
    else mark.append(icon(document, "tasks"));
    const name = [member.title || t(document, "子任务"), task.title !== member.title && task.title,
      member.tasks.length > 1 && member.tasks.length + " " + t(document, "次执行")].filter(Boolean).join(" · ");
    const label = providers.find(p => p.instanceId === task.provider)?.models?.find(m => m.slug === task.model)?.name ??
      task.model ?? badge?.name ?? "";
    const line = button("", name + " · " + label, () => showThread(task.childId, task.runId), "ir-team-task");
    const status = el("span", "ir-team-status", taskStatus(task)); status.dataset.state = task.status;
    line.append(mark, literal("span", "ir-team-grow", name), literal("span", "ir-team-model", label), status, icon(document, "chevron"));
    return line;
  }
  function syncProgress(round) {
    const shell = round && [...document.querySelectorAll('[data-slot="composer-shell"] > [data-slot="composer-host"]')]
      .find(node => !node.closest("[data-side-chat-pane], [inert]") && boxOf(node))?.parentElement;
    if (!shell) { progress.host.remove(); signature = activeId = null; return false; }
    if (activeId !== round.id) { activeId = round.id; expanded = false; }
    const requests = collaborationRequests(round, state.thread, state.threads, state.ref.environmentId);
    const token = JSON.stringify([round, requests, expanded, state.lang]);
    if (progress.host.nextElementSibling !== shell) shell.before(progress.host);
    if (signature === token) return true;
    signature = token;
    const list = el("div", "ir-team-list");
    for (const request of requests) {
      const parent = request.threadId === state.ref.threadId;
      const child = round.tasks.find(task => task.childId === request.threadId);
      const title = parent ? t(document, "主会话") : child?.title || t(document, "子任务");
      const action = request.kind === "user_input" ? "待我答复" : request.kind === "auth_refresh" ? "需刷新鉴权" : "待审批";
      const row = button("", title + " · " + t(document, action), () => showThread(request.threadId), "ir-team-task");
      row.dataset.request = request.id;
      row.append(icon(document, "info"), literal("span", "ir-team-grow", title), el("span", "ir-team-action", action), icon(document, "panel"));
      list.append(row);
    }
    const members = collaborationMembers(round.tasks);
    const toggle = button("", "本轮协作", () => { expanded = !expanded; syncProgress(round); }, "ir-team-toggle");
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.append(icon(document, "chevron"), el("strong", "", "本轮协作"),
      el("span", "", members.length ? members.length + " " + t(document, "名成员") + " · " +
        round.tasks.length + " " + t(document, "次执行") : "等待委派回执"));
    if (requests.length) toggle.append(el("span", "ir-team-action", t(document, "待我处理") + " " + requests.length));
    const header = el("div", "ir-team-line");
    header.append(toggle);
    if (members.length) header.append(button("协作记录", "协作记录", () => openHistory(progress.host, round.id), "ir-team-link"));
    const jobs = el("div", "ir-team-list");
    if (expanded) for (const member of members) jobs.append(taskLine(member));
    progress.shadow.replaceChildren(list, header, jobs);
    return true;
  }
  function abort() {
    const current = reading;
    reading = null;
    current?.dispose();
    if (current?.entry.panel.matches(":popover-open")) current.entry.panel.hidePopover();
    if (current?.entry.temporary) current.entry.host.remove();
  }
  function record(entry) {
    abort();
    reading = { entry, dispose: collaborationLog(page, {
      panel: entry.panel, anchor: entry.button, roundId: entry.round?.id, ref: state.ref, showThread, openRun, readHistory
    }) };
  }
  function recordPanel() {
    const panel = el("section", "ir-detail ir-team-record");
    panel.popover = "auto"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "协作记录");
    return panel;
  }
  function openHistory(anchor, id) {
    if (!state.ref?.threadId) return;
    const { host, shadow } = shadowHost(document, "collaboration-history");
    const panel = recordPanel();
    const entry = { host, button: anchor, panel, round: id && { id }, temporary: true };
    panel.addEventListener("toggle", () => {
      if (!panel.matches(":popover-open") && reading?.entry === entry) abort();
    });
    shadow.append(panel); document.body.append(host);
    panel.showPopover({ source: anchor });
    record(entry);
  }
  function remove(time, entry) {
    if (reading?.entry === entry) abort();
    entry.host.remove(); footers.delete(time);
  }
  function mount(time, round) {
    const { host, shadow } = shadowHost(document, "collaboration-record");
    const panel = recordPanel();
    const button = el("button", "ir-team-link", "协作记录");
    button.type = "button"; button.prepend(icon(document, "tasks"));
    button.setAttribute("aria-expanded", "false");
    button.popoverTargetElement = panel;
    const entry = { host, button, panel, round };
    panel.addEventListener("toggle", () => {
      const visible = panel.matches(":popover-open");
      button.setAttribute("aria-expanded", String(visible));
      if (visible) record(entry);
      else if (reading?.entry === entry) abort();
    });
    shadow.append(button, panel);
    const usage = time.previousElementSibling;
    (usage?.dataset.irisrailHost === "reply-usage" ? usage : time).before(host);
    footers.set(time, entry);
  }
  function clear() {
    abort();
    for (const [time, entry] of footers) remove(time, entry);
    progress.host.remove(); activeId = signature = null;
  }
  function sync(next) {
    const { key, thread, frame, ref } = next;
    const nextScope = JSON.stringify([key, frame?.connectionGeneration]);
    if (scope !== nextScope) { clear(); scope = nextScope; }
    state = next;
    const rounds = ref?.threadId && thread ? frame?.detail?.collaboration ?? [] : [];
    const current = isRunning(thread) && rounds.find(round => round.runIds.includes(thread.activeRunId ?? thread.latestRunId));
    const active = syncProgress(current?.requested ? current : null);
    const byMessage = new Map(rounds.filter(r => r.messageId && r !== current).map(r => [r.messageId, r]));
    const kept = new Set();
    for (const time of byMessage.size ? document.querySelectorAll(timeSelector) : []) {
      if (time.closest('[data-side-chat-pane], [hidden], [inert], [data-settings-page-scroll]')) continue;
      const row = time.closest("[data-message-id]"), id = row.dataset.messageId;
      const round = byMessage.get(id);
      if (!round) continue;
      const source = row.querySelector("[data-assistant-citation-source]")?.dataset;
      if (source && (source.assistantCitationSource !== id || source.assistantCitationThread !== ref.threadId ||
          source.assistantCitationEnvironment !== ref.environmentId)) continue;
      const existing = footers.get(time);
      if (existing && (!existing.host.isConnected || existing.round.id !== round.id)) remove(time, existing);
      if (!footers.has(time)) mount(time, round);
      else footers.get(time).round = round;
      kept.add(time);
    }
    for (const [time, entry] of footers) if (!kept.has(time)) remove(time, entry);
    return active;
  }
  return { sync, openHistory, dispose: clear };
}
