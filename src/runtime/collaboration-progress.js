import { collaborationRequests } from "../adapters/collaboration.mjs";
import { isRunning } from "../adapters/native-actions.mjs";
import { subagentBadge } from "../adapters/subagents.mjs";
import { boxOf, control, element, icon, shadowHost } from "./controls.js";
import { t } from "./i18n.js";
import { timeSelector } from "./reply-usage.js";

function taskStatus(task) {
  if (task.status === "completed") return task.hasResult ? "已返回" : "已结束，结果未确认";
  return ({ running: "运行中", waiting: "等待中", queued: "排队中", preparing: "准备中", starting: "启动中",
    cancelled: "已取消", failed: "失败", interrupted: "已中断" })[task.status] ?? "状态待确认";
}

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
  function taskLine(round, task, action) {
    const providers = state.frame?.config?.providers ?? [];
    const badge = subagentBadge(task.provider, providers);
    const mark = el("span", "ir-rel-mark");
    if (badge?.mark) mark.dataset.brand = badge.mark;
    else mark.append(icon(document, "tasks"));
    const name = task.title || t(document, "子任务");
    const label = providers.find(p => p.instanceId === task.provider)?.models?.find(m => m.slug === task.model)?.name ??
      task.model ?? badge?.name ?? "";
    const line = button("", name + " · " + label, action ?? (() => showThread(task.childId, round.id)), "ir-team-task");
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
    const toggle = button("", "本轮协作", () => { expanded = !expanded; syncProgress(round); }, "ir-team-toggle");
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.append(icon(document, "chevron"), el("strong", "", "本轮协作"),
      el("span", "", round.tasks.length ? String(round.tasks.length) : "等待委派回执"));
    if (requests.length) toggle.append(el("span", "ir-team-action", t(document, "待我处理") + " " + requests.length));
    const jobs = el("div", "ir-team-list");
    if (expanded) for (const task of round.tasks) jobs.append(taskLine(round, task));
    progress.shadow.replaceChildren(list, toggle, jobs);
    return true;
  }
  function abort() { reading?.controller.abort(); reading = null; }
  function record(entry) {
    const { round, panel } = entry;
    if (!panel.matches(":popover-open")) return;
    panel.replaceChildren(el("strong", "", "协作记录"), el("p", "ir-team-hint", "下方是成员回执，验收结论以负责人答复为准。"));
    if (!round.tasks.length) panel.append(el("p", "", "未找到本轮委派回执"));
    for (const task of round.tasks) {
      const line = taskLine(round, task, () => {
        entry.detail = entry.detail === task.id ? null : task.id;
        if (entry.detail) load(entry);
        record(entry);
      });
      line.setAttribute("aria-expanded", String(entry.detail === task.id));
      panel.append(line);
      if (entry.detail !== task.id) continue;
      const result = reading?.results?.get(task.id);
      const body = el("div", "ir-team-answer");
      if (result?.result) {
        body.append(literal("p", "", result.result));
        if (result.resultOmitted) body.append(el("span", "ir-team-hint", "仅有节选，请打开原会话核对。"));
      } else body.append(el("span", "", reading?.loading ? "加载中…" : "暂无完整回执，请打开来源核对。"));
      body.append(button(task.childId ? "打开原会话" : "查看来源轮次", "查看来源",
        () => { panel.hidePopover(); showThread(task.childId, round.id); }, "ir-team-source"));
      panel.append(body);
    }
    const rect = boxOf(entry.button);
    if (!rect) { panel.hidePopover(); return; }
    panel.style.left = Math.max(8, Math.min(rect.left, page.innerWidth - panel.offsetWidth - 8)) + "px";
    const above = rect.top - panel.offsetHeight - 7;
    panel.style.top = Math.max(8, above >= 8 ? above : Math.min(rect.bottom + 7, page.innerHeight - panel.offsetHeight - 8)) + "px";
  }
  // Load the exact parent-side result only when the reader expands a receipt.
  function load(entry) {
    if (reading?.entry === entry && (reading.results || reading.loading)) return;
    abort();
    const { ref } = state;
    const request = { entry, controller: new AbortController(), loading: true };
    reading = request;
    readHistory(ref, request.controller.signal, "collaboration").then(snapshot => {
      const p = snapshot?.projection;
      if (reading !== request || p?.thread?.id !== ref.threadId ||
          snapshot.environmentId && snapshot.environmentId !== ref.environmentId) return;
      const tasks = new Map(entry.round.tasks.map(task => [task.id, task.runId]));
      request.results = new Map();
      for (const job of p.subagents ?? []) {
        if (job.runId && tasks.get(job.id) === job.runId && job.threadId === ref.threadId) {
          request.results.set(job.id, { result: job.result, resultOmitted: job.resultOmitted });
        }
      }
    }).catch(() => {}).finally(() => {
      request.loading = false;
      if (reading === request) record(entry);
    });
  }
  function remove(time, entry) {
    if (reading?.entry === entry) abort();
    entry.host.remove(); footers.delete(time);
  }
  function mount(time, round) {
    const { host, shadow } = shadowHost(document, "collaboration-record");
    const panel = el("section", "ir-detail ir-team-record");
    panel.popover = "auto"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "协作记录");
    const button = el("button", "ir-team-link", "协作记录");
    button.type = "button"; button.prepend(icon(document, "tasks"));
    button.setAttribute("aria-expanded", "false");
    button.popoverTargetElement = panel;
    const entry = { host, button, panel, round };
    panel.addEventListener("toggle", () => {
      const visible = panel.matches(":popover-open");
      button.setAttribute("aria-expanded", String(visible));
      if (!visible) { if (reading?.entry === entry) abort(); entry.detail = null; }
      else record(entry);
    });
    shadow.append(button, panel);
    const usage = time.previousElementSibling;
    (usage?.dataset.irisrailHost === "reply-usage" ? usage : time).before(host);
    footers.set(time, entry);
  }
  function clear() {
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
  return { sync, dispose: clear };
}
