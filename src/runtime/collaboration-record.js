import { collaborationDecision, collaborationExchange, collaborationIssues, collaborationMembers, collaborationNotes, correctionClue, peerLabel, repeatedSubmission } from "../adapters/collaboration-history.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { control, element, icon, positionUsagePopover } from "./controls.js";
import { t } from "./i18n.js";
import { choiceGroup } from "./settings.js";
import { collaborationViews } from "./collaboration-visuals.js";

export function taskStatus(task) {
  if (task.status === "completed") return task.hasResult ? "已返回" : "已结束，结果未确认";
  return ({ running: "运行中", waiting: "等待中", queued: "排队中", preparing: "准备中", starting: "启动中",
    cancelled: "已取消", failed: "失败", interrupted: "已中断" })[task.status] ?? "状态待确认";
}

function excerpt(text) {
  return text?.trim().slice(0, 240).replace(/^\s*#{1,6}\s+/, "").replaceAll("**", "")
    .replace(/^【协作[｜|][^】\n]+】/gm, "").replace(/\s+/g, " ");
}

// One log per open popover. Closing it releases all text, including when a
// desktop bridge finishes a read after navigation or cancellation.
export function collaborationLog(page, { panel, anchor, ref, roundId, readHistory, showThread, openRun }) {
  const document = page.document;
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const tr = text => t(document, text);
  const literal = (tag, cls, value) => {
    const node = el(tag, cls, value);
    node.translate = false;
    return node;
  };
  function button(text, action, cls, label = text) {
    const node = control(document, text, label, action);
    node.classList.add(cls);
    return node;
  }
  function iconControl(name, label, action) {
    const node = button("", action, "ir-icon", label);
    node.append(icon(document, name));
    return node;
  }
  const lifetime = new AbortController();
  const place = () => positionUsagePopover(panel, anchor);
  const observer = new page.ResizeObserver(place);
  observer.observe(panel);
  page.addEventListener("resize", place, { signal: lifetime.signal });
  const date = value => {
    const ms = timeMs(value);
    if (!Number.isFinite(ms)) return "";
    const d = new Date(ms), two = n => String(n).padStart(2, "0");
    return two(d.getMonth() + 1) + "/" + two(d.getDate()) + " " + two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds());
  };
  let round, members, request, exchange, records, view = "changes", selected = "", query = "", expanded;
  let issues, focusedTask, peerScope, messageKind = "", back, picked;
  const versions = new Map(), owners = new Map();
  const owner = task => owners.get(task);
  const views = collaborationViews(document, { el, literal, button, tr, date, name, owner, badge, tone, runName, taskStatus, excerpt, inspect });
  const head = el("div", "ir-detail-head");
  const counts = el("span", "ir-log-counts"), refresh = iconControl("refresh", "刷新", load);
  head.append(el("strong", "", "协作记录"), counts, refresh, iconControl("close", "关闭", () => panel.hidePopover()));
  const picker = el("select", "ir-log-round");
  picker.setAttribute("aria-label", "选择协作轮次");
  picker.addEventListener("change", () => selectRound(records.rounds[Number(picker.value)]));
  const tabs = choiceGroup(document, "协作记录", [["changes", "结论与修订"], ["members", "成员分工"], ["messages", "往来记录"]],
    next => { if (next !== view) { clearFocus(); view = next; render(); } }, "tablist");
  const content = el("div", "ir-log-body"), notice = el("div", "ir-team-hint");
  notice.setAttribute("role", "status");
  content.id = "ir-log-content";
  content.setAttribute("role", "tabpanel");
  tabs.buttons.forEach((tab, i) => { tab.id = "ir-log-tab-" + i; tab.setAttribute("aria-controls", content.id); });
  panel.replaceChildren(head, picker, tabs.group, notice, content);
  panel.addEventListener("keydown", event => event.stopPropagation(), { signal: lifetime.signal });
  function name(member) {
    const title = member.title || tr("成员");
    if (member.title && !members.some(m => m !== member && m.title === member.title)) return title;
    return title + " " + (members.indexOf(member) + 1);
  }
  function address(id) {
    if (id === ref.threadId) return tr("负责人");
    const member = members.find(m => m.childId === id);
    return member ? name(member) : tr("子任务");
  }
  function tone(node, member) {
    node.dataset.tone = member ? String(members.indexOf(member) % 5) : "lead";
  }
  function badge(member) {
    const node = el("span", "ir-log-badge");
    node.setAttribute("aria-hidden", "true");
    tone(node, member);
    if (member) node.textContent = String(members.indexOf(member) + 1);
    else node.append(icon(document, "star"));
    return node;
  }
  function runName(task) {
    const member = owner(task);
    return name(member) + " · " + tr("第" + (member.tasks.indexOf(task) + 1) + "次");
  }
  function clearFocus() {
    focusedTask = peerScope = back = null;
    messageKind = query = selected = "";
  }
  function inspect({ task, peers }) {
    if (!task && !peers) {
      const lead = content.querySelector(".ir-log-lead .ir-log-line");
      if (lead?.ariaExpanded === "false") lead.click();
      lead?.focus();
      content.scrollTop = 0;
      return;
    }
    // Keep the exact open disclosures, filter and keyboard target while
    // drilling into one exchange. Discard them on round change or close.
    const previous = { view, selected, query, messageKind, expanded, focusedTask, peerScope, back };
    const top = content.scrollTop, nodes = [...content.childNodes];
    const from = panel.getRootNode().activeElement;
    clearFocus();
    back = () => {
      clearFocus();
      ({ view, selected, query, messageKind, expanded, focusedTask, peerScope, back } = previous);
      syncTabs();
      content.replaceChildren(...nodes);
      updateSummary();
      content.scrollTop = top;
      if (content.contains(from)) from.focus({ preventScroll: true });
      place();
    };
    focusedTask = task;
    peerScope = peers;
    view = "messages";
    render();
    content.querySelector(".ir-log-back").focus({ preventScroll: true });
  }
  function source(target) {
    panel.hidePopover();
    if (target.runId) void openRun({ environmentId: ref.environmentId, threadId: target.threadId }, target.runId, target.messageId);
    else showThread(target.threadId, target.parentRunId);
  }
  function taskTarget(task) {
    return { threadId: task.childId, parentRunId: task.runId };
  }
  // Fold only the text. Each link retains the source for this exact item.
  function row(parent, { title, at, text, preview, target, state, status, version, omitted, key, receipt, actor, term, task, notes }) {
    const block = el("div", "ir-log-row");
    const line = button("", () => {
      if (expanded && expanded !== line && !parent.classList.contains("ir-log-direct")) expanded.click();
      const open = line.getAttribute("aria-expanded") === "false";
      line.setAttribute("aria-expanded", String(open));
      expanded = open ? line : null;
      if (!open) { block.lastElementChild.remove(); return; }
      const body = el("div", "ir-team-answer");
      if (text) body.append(literal("p", "", text));
      else body.append(el("span", "", "暂无完整回执，请打开来源核对。"));
      if (omitted) body.append(el("span", "ir-team-hint", "仅有节选，请打开原会话核对。"));
      const label = target.messageId ? "定位原文" : target.runId || !target.threadId ? "查看来源轮次" : "打开原会话";
      if (task && !focusedTask) body.append(button("只看这次往来", () => inspect({ task }), "ir-team-source"));
      body.append(button(label, () => source(target), "ir-team-source"));
      block.append(body);
    }, "ir-log-line", title);
    if (receipt) line.classList.add("ir-team-task");
    if (key) line.dataset.kind = key;
    line.setAttribute("aria-expanded", "false");
    const meta = el("span", "ir-log-meta");
    if (actor !== undefined) meta.append(badge(actor));
    meta.append(literal("span", "ir-log-author", title));
    if (version) meta.append(literal("span", "ir-log-version", version));
    if (status) {
      const mark = el("span", "ir-team-status", status);
      mark.dataset.state = state;
      meta.append(mark);
    }
    if (date(at)) meta.append(el("time", "", date(at)));
    meta.append(icon(document, "chevron"));
    line.append(meta);
    const summary = preview || excerpt(text);
    if (key === "peer" && !term) {
      const snippet = literal("span", "ir-log-excerpt");
      const lines = text.slice(0, 240).split(/\r?\n/);
      for (const part of lines) {
        if (!part.trim()) continue;
        const tagged = /^ {0,3}【协作[｜|]([^｜|【】]+)[｜|]([^｜|【】]+)[｜|]([^｜|【】]+)】(.*)$/.exec(part);
        const note = tagged && notes.find(n => n.issue === tagged[1].trim() && n.version === tagged[2].trim() && n.action === tagged[3]);
        const message = literal("span", "ir-log-fragment", note ? tagged[4].trim() : part.trim());
        if (note) message.prepend(literal("b", "", note.issue + " " + note.version + " · " + tr(note.action)));
        snippet.append(message);
      }
      if (text.length > 240) snippet.append(literal("span", "ir-log-expand", "… " + tr("展开全文")));
      line.append(snippet);
    } else if (summary) {
      const snippet = literal("span", "ir-log-excerpt", summary);
      const start = term ? summary.toLowerCase().indexOf(term) : -1;
      if (start >= 0) snippet.replaceChildren(summary.slice(0, start), literal("mark", "", summary.slice(start, start + term.length)),
        summary.slice(start + term.length));
      line.append(snippet);
    }
    block.append(line); parent.append(block);
  }

  function receipts(parent, group, tasks, unmarked = false) {
    if (!unmarked && tasks.length > 2) {
      const earlier = el("details", "ir-log-earlier");
      earlier.append(el("summary", "", tr("更早回执") + " · " + (tasks.length - 1)));
      earlier.addEventListener("toggle", () => {
        if (earlier.open && earlier.childElementCount === 1) for (const task of tasks.slice(0, -1)) receipt(earlier, task);
      });
      parent.append(earlier);
      receipt(parent, tasks.at(-1));
    } else for (const task of tasks) receipt(parent, task);
    function receipt(target, task) {
      const n = group.tasks.indexOf(task) + 1;
      const title = group.tasks.length > 1 ? tr("第" + n + "次") : tr("回执");
      const hint = unmarked && task.result && !task.omitted && correctionClue(task.result);
      const clue = hint ? tr(hint.quoted ? "引述线索" : "纠正线索") + " · " + hint.text : undefined;
      row(target, { title: task.title && task.title !== group.title ? title + " · " + task.title : title,
        at: task.completedAt ?? task.startedAt, text: task.result, preview: clue, omitted: task.omitted, receipt: true, task,
        target: taskTarget(task), state: task.status, status: taskStatus(task) });
    }
  }
  function memberHead(member, parent) {
    const line = el("div", "ir-log-person"), latest = member.tasks.at(-1);
    line.append(badge(member), literal("strong", "", name(member)));
    if (latest.model) line.append(literal("span", "ir-log-model", latest.model));
    line.append(el("span", "ir-log-counts", String(member.tasks.length) + " " + tr("次执行")));
    parent.append(line);
  }
  function timeline() {
    if (round.tasks.length > 1) views.timeline(content, members, round.tasks, picked, task => { picked = task; });
  }
  function updateSummary() {
    const summary = content.querySelector(".ir-log-routing");
    if (!summary || !exchange) return;
    const sent = exchange.events.filter(e => e.from === ref.threadId).length;
    const direct = exchange.events.filter(e => e.kind === "peer").length;
    summary.textContent = tr("负责人发出") + " " + countLabel(sent) + " · " + tr("成员互发") + " " + countLabel(direct);
  }
  function countLabel(n) {
    return records.partial || exchange.missing.size ? (n ? n + "+" : "—") : String(n);
  }
  function historyOf(entries, title) {
    const history = el("details", "ir-log-earlier");
    history.append(literal("summary", "", title));
    const trail = el("div", "ir-log-trail");
    history.append(trail);
    for (const entry of entries) {
      const { task, lead, action } = entry;
      const author = task && owner(task);
      row(trail, { title: author ? name(author) : tr("负责人"), at: entry.at, version: entry.version, preview: entry.detail,
        state: action, status: action, text: task ? task.result : lead.text, key: "revision", actor: author ?? null,
        target: task ? taskTarget(task) : { threadId: ref.threadId, ...lead } });
    }
    return history;
  }
  function changes() {
    const tools = el("div", "ir-log-actions");
    if (members.filter(m => m.childId).length > 1) {
      const peers = button("查看成员对话", () => inspect({ peers: [] }), "ir-log-peers");
      peers.prepend(icon(document, "chats"));
      peers.append(icon(document, "chevron"));
      tools.append(peers, el("span", "ir-log-counts ir-log-routing"));
    }
    if (issues.size > 1) {
      const jump = el("select", "ir-log-jump");
      jump.setAttribute("aria-label", "跳到事项");
      jump.append(el("option", "", "跳到事项"));
      for (const issue of issues.keys()) jump.append(literal("option", "", issue));
      jump.onchange = () => {
        const node = content.querySelectorAll(".ir-log-issue")[jump.selectedIndex - 1];
        if (!node) return;
        node.querySelector(".ir-log-step[aria-pressed=true]").focus({ preventScroll: true });
        content.scrollTop += node.getBoundingClientRect().top - content.getBoundingClientRect().top;
        jump.selectedIndex = 0;
      };
      tools.append(jump);
    }
    if (tools.childElementCount) content.append(tools);
    updateSummary();
    if (round.lead) {
      const lead = el("div", "ir-log-lead");
      row(lead, { title: tr("负责人答复"), text: round.lead.text, actor: null,
        preview: excerpt(round.lead.text.split(/\n【协作[｜|]/)[0]), at: round.lead.at,
        target: { threadId: ref.threadId, ...round.lead } });
      content.append(lead);
    }
    const marked = new Set();
    const omitted = round.tasks.some(task => task.omitted);
    if (omitted) content.append(el("p", "ir-team-hint", "回执有截断，无法确认完整的验收结果。"));
    for (const [issue, entries] of issues) {
      const section = el("section", "ir-log-issue");
      const { version, confirmed } = collaborationDecision(entries);
      const summary = el("div", "ir-log-person");
      const outcome = el("span", "ir-log-outcome", confirmed && !records.partial ? "负责人已验收" : "待确认");
      outcome.dataset.confirmed = String(confirmed && !records.partial);
      const verdict = el("span", "ir-log-verdict");
      verdict.append(literal("b", "ir-log-version", version), outcome);
      summary.append(literal("strong", "", issue), verdict);
      section.append(summary);
      if (repeatedSubmission(entries, version)) {
        section.append(el("p", "ir-team-hint", "同一版本有多份提交，请核对负责人验收的是哪一份。"));
      }
      views.revisions(section, entries, versions.get(issue) ?? version, confirmed && !records.partial,
        id => versions.set(issue, id), !versions.get(issue));
      section.append(historyOf(entries, tr("修订过程") + " · " + entries.length));
      for (const { task } of entries) if (task) marked.add(task.id);
      content.append(section);
    }
    if (!issues.size) {
      content.append(el("p", "ir-team-hint", "未找到逐项验收记录。以下为回执节选，已返回不代表验收通过。"));
      timeline();
    }
    const unmarked = round.tasks.length - marked.size;
    if (issues.size && unmarked) content.append(el("p", "ir-log-other", tr("未标记的回执") + " · " + unmarked));
    for (const group of members) {
      const tasks = group.tasks.filter(task => !marked.has(task.id));
      if (!tasks.length) continue;
      const section = el("section", "ir-log-group");
      memberHead(group, section);
      receipts(section, group, tasks, true);
      content.append(section);
    }
  }
  function people() {
    const leader = el("div", "ir-log-person");
    leader.append(badge(null), el("strong", "", "负责人"), el("span", "", "主会话负责分工、沟通和最终验收。"));
    if (round.lead) leader.append(button("查看答复", () => source({ threadId: ref.threadId, ...round.lead }), "ir-team-source"));
    content.append(leader);
    timeline();
    for (const member of members) {
      const section = el("section", "ir-log-group");
      memberHead(member, section);
      const actions = el("div", "ir-log-actions");
      actions.append(button("查看往来", () => { clearFocus(); selected = member.key; view = "messages"; render(); }, "ir-team-source"));
      if (member.childId) actions.append(button("打开原会话", () => source(taskTarget(member.tasks[0])), "ir-team-source"));
      section.append(actions);
      receipts(section, member, member.tasks);
      content.append(section);
    }
  }
  function messages() {
    const group = members.find(m => m.key === selected);
    if (focusedTask || peerScope) {
      const scope = el("div", "ir-log-person");
      const goBack = button("返回", back, "ir-log-back");
      goBack.prepend(icon(document, "origin"));
      scope.append(goBack);
      if (focusedTask) scope.append(badge(owner(focusedTask)), literal("strong", "", runName(focusedTask)));
      else scope.append(literal("strong", "", peerScope.length ? peerScope.map(address).join(" ↔ ") : tr("成员对话")));
      if (peerScope?.length === 0) scope.append(el("span", "ir-log-counts ir-log-routing"));
      scope.append(button("查看全部往来", () => { clearFocus(); render(); content.querySelector("select").focus(); }, "ir-team-source"));
      content.append(scope);
      updateSummary();
    }
    const bar = el("div", "ir-log-actions");
    if (!focusedTask && !peerScope) {
      const filter = el("select", "ir-log-sender");
      filter.setAttribute("aria-label", "筛选成员");
      filter.append(el("option", "", "全部成员")); filter.options[0].value = "";
      for (const member of members) {
        const option = literal("option", "", name(member));
        option.value = member.key;
        filter.append(option);
      }
      filter.value = group?.key ?? "";
      filter.addEventListener("change", () => {
        selected = filter.value; messageKind = ""; render(); content.querySelector("select").focus();
      });
      bar.append(filter);
    }
    content.append(bar);
    if (!exchange) {
      bar.append(el("span", "ir-team-hint", "正在读取成员往来…"));
      if (!request.loading) void loadInboxes(request);
      return;
    }
    const search = el("input", "ir-log-search"), total = el("span", "ir-log-counts");
    search.type = "search"; search.value = query;
    search.placeholder = tr("搜索往来原文"); search.setAttribute("aria-label", search.placeholder);
    total.setAttribute("role", "status");
    bar.append(search, total);
    const events = exchange.events.filter(e => {
      if (peerScope) return e.kind === "peer" && (!peerScope.length || peerScope.includes(e.from) && peerScope.includes(e.to));
      if (focusedTask) return e.taskId === focusedTask.id;
      return !group || e.member === group.key || group.childId && e.from === group.childId;
    });
    const incomplete = records.partial || !!exchange.missing.size;
    const labels = { request: "派工", supplement: "补充", answer: "回执", peer: "成员互发", message: "消息" };
    const breakdown = el("div", "ir-log-filters"), filters = new Map();
    for (const [kind, label] of Object.entries(labels)) {
      if (peerScope || kind === "message" && !events.some(e => e.kind === kind)) continue;
      const node = button("", () => {
        messageKind = messageKind === kind ? "" : kind;
        filterText();
      }, "ir-log-filter", label);
      node.dataset.filter = kind;
      node.append(el("span", "", label), el("b", ""));
      filters.set(kind, node);
      breakdown.append(node);
    }
    if (!peerScope) content.append(breakdown);
    const peerHint = el("div", "ir-team-hint");
    content.append(peerHint);
    if (exchange.missing.size) {
      const warning = el("p", "ir-team-hint", "部分往来无法核对，已保留可见回执。");
      warning.append(literal("span", "", " " + members.filter(m => exchange.missing.has(m.key)).map(name).join(" · ")));
      content.append(warning);
    }
    const list = el("div"), related = el("div", "ir-log-related");
    content.append(list, related);
    function filterText() {
      query = search.value;
      const term = query.trim().toLowerCase();
      const counts = new Map();
      list.replaceChildren();
      related.replaceChildren();
      const topics = new Set();
      const direct = !!peerScope || messageKind === "peer";
      list.className = direct ? "ir-log-dialogue ir-log-direct" : focusedTask ? "ir-log-dialogue" : "ir-log-trail";
      peerHint.hidden = !direct;
      peerHint.textContent = focusedTask ? "当前只显示这次执行收到的直发消息。" : "同一轮的直发消息按时间排列，可能涉及不同事项。";
      expanded = null;
      for (const event of events) {
        const index = term ? event.text.toLowerCase().indexOf(term) : 0;
        if (index < 0) continue;
        const kind = event.kind;
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        if (!messageKind || messageKind === kind) {
          const notes = kind === "peer" ? collaborationNotes(event.text) : [];
          display(event, index, term, notes);
          for (const note of notes) {
            if (issues.get(note.issue)?.some(e => e.task && e.version === note.version)) topics.add(note.issue);
          }
        }
      }
      // An exact topic/version tag links to reported revisions, never a
      // guessed reply-to edge or a new statement attributed to the sender.
      if (direct && topics.size) {
        related.append(el("strong", "", "相关事项的修订过程"));
        for (const topic of topics) {
          const entries = issues.get(topic);
          const { version } = collaborationDecision(entries);
          related.append(historyOf(entries, topic + " · " + version));
        }
      }
      for (const [kind, node] of filters) {
        const count = counts.get(kind) ?? 0;
        const number = countLabel(count);
        node.lastElementChild.textContent = number;
        node.setAttribute("aria-label", tr(labels[kind]) + " " + number);
        node.setAttribute("aria-pressed", String(messageKind === kind));
        node.disabled = !count && messageKind !== kind;
      }
      total.textContent = list.childElementCount ? list.childElementCount + (incomplete ? "+ " : " ") + tr("条记录") : tr("没有匹配项");
      if (direct && !list.childElementCount && !term) {
        total.textContent = "";
        peerHint.textContent = tr(incomplete ? "记录不全，无法确认成员是否直接交流。" : "本轮未发现可核对的成员直发消息。");
      }
    }
    function display(event, index, term, notes) {
      const answer = event.kind === "answer";
      const member = members.find(m => m.key === event.member);
      const task = member.tasks.find(task => task.id === event.taskId);
      const target = { threadId: answer ? member.childId : event.to, messageId: event.messageId, runId: event.runId,
        parentRunId: task?.runId };
      const actor = answer ? member : members.find(m => m.childId === event.from) ?? null;
      const title = (answer ? name(member) : address(event.from)) + " → " + address(event.to);
      const start = Math.max(0, index - 24);
      const peer = event.kind === "peer";
      const preview = term ? (start ? "…" : "") + event.text.slice(start, index + term.length + 150) : undefined;
      const relayed = event.from === ref.threadId && event.text.trimStart().startsWith("【负责人转交】");
      const status = relayed ? tr(labels[event.kind]) + " · " + tr("转交") : peer ? peerLabel(event.text, notes) : labels[event.kind];
      row(list, { title, text: event.text, preview, term, actor, task, notes, status, state: event.kind,
        key: event.kind, at: event.at, target, omitted: event.omitted });
      const block = list.lastElementChild;
      if (focusedTask || peer) tone(block, actor);
      if (peer) {
        block.dataset.side = members.indexOf(actor) > members.indexOf(member) ? "right" : "left";
        if ((!peerScope || !peerScope.length) && (focusedTask || members.length > 2)) {
          const pair = button("查看双方对话", () => inspect({ peers: [event.from, event.to] }), "ir-log-pair");
          pair.prepend(icon(document, "chats"));
          block.append(pair);
        }
      }
    }
    search.addEventListener("input", filterText);
    filterText();
  }
  function syncTabs() {
    tabs.sync(view);
    content.setAttribute("aria-labelledby", tabs.buttons.find(b => b.ariaSelected === "true").id);
  }
  function render() {
    syncTabs();
    content.replaceChildren();
    content.scrollTop = 0;
    expanded = null;
    if (view === "changes") changes();
    if (view === "members") people();
    if (view === "messages") messages();
    place();
  }
  async function loadInboxes(current) {
    current.loading = true;
    const inboxes = new Map(), queue = members.filter(member => member.childId);
    const senders = [ref.threadId, ...queue.map(member => member.childId)];
    const { signal } = current;
    // Repeated tasks on a child cost one read. Bound concurrency even on large teams.
    async function readNext() {
      while (queue.length && !signal.aborted) {
        const member = queue.shift();
        const child = { environmentId: ref.environmentId, threadId: member.childId,
          collaboration: { parentId: ref.threadId, senders, taskIds: member.tasks.map(task => task.id) } };
        try {
          const inbox = await readHistory(child, signal, "collaboration-inbox");
          if (!signal.aborted) inboxes.set(member.childId, inbox);
        } catch { /* Missing and inaccessible histories are marked separately from empty conversations. */ }
      }
    }
    await Promise.all([readNext(), readNext(), readNext()]);
    if (signal.aborted) return;
    exchange = collaborationExchange(round, ref.threadId, inboxes);
    updateSummary();
    if (view === "messages") {
      const restore = content.querySelector(".ir-log-back")?.matches(":focus");
      render();
      if (restore) content.querySelector(".ir-log-back")?.focus({ preventScroll: true });
    }
  }
  function selectRound(next) {
    request?.abort();
    request = new AbortController();
    if (round?.id !== next.id) view = "changes";
    clearFocus();
    picked = null;
    versions.clear();
    owners.clear();
    round = next; exchange = null;
    issues = collaborationIssues(round);
    panel.classList.toggle("ir-log-long", round.tasks.length > 2);
    members = collaborationMembers(round.tasks);
    for (const member of members) for (const task of member.tasks) owners.set(task, member);
    counts.textContent = members.length + " " + tr("名成员") + " · " + round.tasks.length + " " + tr("次执行");
    picker.value = String(records.rounds.indexOf(next));
    tabs.group.hidden = false;
    render();
  }
  async function load() {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    refresh.disabled = true;
    refresh.setAttribute("aria-busy", "true");
    tabs.group.hidden = picker.hidden = true;
    counts.textContent = "";
    notice.textContent = "加载中…"; notice.hidden = false;
    content.replaceChildren();
    place();
    try {
      const result = await readHistory(ref, signal, "collaboration-record");
      if (signal.aborted) return;
      records = result;
    } catch {
      if (!signal.aborted) notice.textContent = "协作记录读取失败，请刷新重试。";
      return;
    } finally {
      if (!signal.aborted) { refresh.disabled = false; refresh.removeAttribute("aria-busy"); }
    }
    const id = round?.id ?? roundId;
    const next = id ? records.rounds.find(r => r.runIds.includes(id)) : records.rounds.at(-1);
    if (!next) { notice.textContent = "未找到本轮委派回执"; return; }
    notice.textContent = records.partial ? "历史记录不完整，仅显示可核对的内容。" : "";
    notice.hidden = !records.partial;
    picker.hidden = records.rounds.length < 2 || !!roundId;
    picker.replaceChildren();
    if (!picker.hidden) for (let i = records.rounds.length - 1; i >= 0; i--) {
      const item = records.rounds[i];
      const option = literal("option", "", [date(item.at), item.tasks[0].title || tr("子任务")].filter(Boolean).join(" · "));
      option.value = String(i);
      picker.append(option);
    }
    selectRound(next);
  }
  void load();
  return () => {
    request?.abort(); lifetime.abort(); observer.disconnect();
    clearFocus();
    panel.replaceChildren();
  };
}
