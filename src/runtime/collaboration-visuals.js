import { collaborationRevisions, collaborationTimeline } from "../adapters/collaboration-history.mjs";
import { timeMs } from "../adapters/metrics.mjs";
import { icon } from "./controls.js";

// Both views point back to an exact receipt, never to a member's latest text.
export function collaborationViews(document, { el, literal, button, tr, date, name, owner, badge, tone, runName, taskStatus, excerpt, inspect }) {
  function stepKeys(node, choices, current) {
    node.addEventListener("keydown", event => {
      const index = choices.indexOf(current());
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: choices.length - 1 }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      if (choices[next]) {
        choices[next].click();
        choices[next].focus({ preventScroll: true });
      }
    });
  }

  function revisions(section, entries, version, confirmed, pick, overview) {
    const steps = collaborationRevisions(entries);
    const rail = el("div", "ir-log-steps");
    rail.setAttribute("role", "group");
    rail.setAttribute("aria-label", "选择版本");
    const detail = el("div", "ir-log-detail");
    detail.setAttribute("aria-live", "polite");
    const caption = el("div", "ir-log-context");
    const controls = steps.map((step, i) => {
      const last = step.notes.at(-1) ?? step.author;
      const returned = step.notes.findLast(note => ["质疑", "退回", "撤回"].includes(note.action));
      const late = returned && last.action === "复验通过" && steps.slice(i + 1).some(next =>
        next.author && timeMs(next.author.at) < timeMs(last.at));
      const action = last.lead && (!confirmed || last !== entries.at(-1)) ? "待确认" : late ? returned.action : last.action;
      const label = action === "验收通过" ? "已验收" : action;
      const node = button("", () => choose(i), "ir-log-step", step.version + " · " + tr(label));
      node.translate = false;
      const symbol = { "退回": "origin", "质疑": "info", "回应": "chat", "撤回": "close", "复验通过": "settle",
        "验收通过": "settle", "待确认": "snooze", "提交": "export", "修订": "rename" }[action];
      const dot = el("span", "ir-log-symbol");
      dot.append(icon(document, symbol));
      node.dataset.action = action;
      node.append(dot, literal("b", "", step.version), el("span", "", tr(label)));
      if (late) {
        node.append(el("span", "ir-log-late", "后续复验"));
        node.setAttribute("aria-label", node.getAttribute("aria-label") + " · " + tr("后续复验"));
      }
      rail.append(node);
      return node;
    });
    let active, current;
    stepKeys(rail, controls, () => active);
    const story = button("讨论经过", () => choose(current, true), "ir-log-mode");
    const compare = button("版本对比", () => choose(current), "ir-log-mode");
    const hint = el("span", "ir-log-mode-hint");
    caption.append(story, compare, hint);
    section.append(rail, caption, detail);
    function statement(entry, type, previous) {
      const member = entry.task && owner(entry.task);
      const label = (member ? name(member) : tr("负责人")) + " · " + entry.version + " · " + tr(entry.action);
      const node = button("", () => inspect(entry), "ir-log-statement",
        tr(entry.task ? "只看这次往来" : "查看答复") + " · " + label + " · " + entry.detail);
      node.translate = false;
      node.dataset.part = type;
      const signed = confirmed && entry === entries.at(-1);
      node.dataset.action = entry.lead && !signed ? "待确认" : entry.action;
      const head = el("span", "ir-log-caption");
      const verb = entry.lead && !signed ? "负责人原文" : entry.action;
      const transition = previous ? previous.version + " → " + entry.version : entry.version;
      head.append(badge(member), literal("span", "ir-log-identity", member ? name(member) : tr("负责人")),
        literal("b", "ir-log-version", transition), el("span", "ir-log-verb", tr(verb)));
      if (type === "story" && date(entry.at)) head.append(el("time", "", date(entry.at).slice(6)));
      head.append(icon(document, "chevron"));
      const wrap = el("div", "ir-log-note");
      const quote = literal("span", "ir-log-quote", entry.detail);
      node.append(head, quote);
      wrap.append(node);
      // Prefer an entire sentence. A long single sentence is still available
      // inline, with an explicit control rather than a CSS-clipped condition.
      if (entry.detail.length > 125) {
        const prefix = entry.detail.slice(0, 110);
        const cut = Math.max(prefix.lastIndexOf("。"), prefix.lastIndexOf("？"), prefix.lastIndexOf(". "));
        const short = (cut >= 28 ? prefix.slice(0, cut + 1) : prefix) + "…";
        const more = button("", () => toggle(more.ariaExpanded !== "true"), "ir-log-more");
        function toggle(open) {
          more.ariaExpanded = String(open);
          more.textContent = more.title = tr(open ? "收起全文" : "展开全文");
          more.setAttribute("aria-label", more.title + " · " + label);
          quote.textContent = open ? entry.detail : short;
        }
        toggle(false);
        wrap.append(more);
      }
      return wrap;
    }
    function choose(i, all = false) {
      current = i;
      active = controls[i];
      for (const control of controls) {
        control.setAttribute("aria-pressed", String(control === active));
        control.tabIndex = control === active ? 0 : -1;
      }
      const step = steps[i];
      pick(all ? null : step.version);
      story.ariaPressed = String(all);
      compare.ariaPressed = String(!all);
      hint.textContent = all ? tr("按回执整理，点击查看往来") :
        (step.previous ? step.previous.version + " → " : tr("查看版本") + " · ") + step.version;
      detail.replaceChildren();
      detail.classList.toggle("ir-log-story", all);
      if (all) {
        const byAuthor = new Map(steps.map(s => [s.author, s.previous]));
        for (const entry of entries) {
          const prior = entry.action === "修订" && byAuthor.get(entry);
          detail.append(statement(entry, "story", prior?.version === entry.version ? null : prior));
        }
      } else {
        if (step.previous) {
          const pair = el("div", "ir-log-compare");
          pair.append(statement(step.previous, "before"), icon(document, "chevron"), statement(step.author, "current"));
          detail.append(pair);
        } else if (step.author) detail.append(statement(step.author, "current"));
        if (step.objection) detail.append(statement(step.objection, "reason"));
        for (const entry of step.notes) detail.append(statement(entry, "review"));
      }
      // The panel may be detached during the first layout. Scroll the strip
      // only, so choosing a version cannot move the page beneath the popover.
      function center() {
        if (rail.isConnected && controls[i] === active) {
          rail.scrollLeft = active.offsetLeft + active.offsetWidth / 2 - rail.clientWidth / 2;
        }
      }
      if (rail.isConnected) center();
      else document.defaultView.requestAnimationFrame(center);
    }
    choose(Math.max(0, steps.findIndex(step => step.version === version)), overview);
  }

  function timeline(parent, members, tasks, selected, pick) {
    const scale = collaborationTimeline(members);
    const chart = el("section", "ir-log-chart");
    const heading = el("div", "ir-log-person");
    heading.append(icon(document, "chart"), el("strong", "", scale ? "执行时间轴" : "各成员的执行顺序"),
      el("span", "", "点选色块查看任务"));
    chart.append(heading);
    const grid = el("div", "ir-log-schedule");
    grid.dataset.timed = String(!!scale);
    if (scale) {
      const axis = el("div", "ir-log-axis");
      const start = date(scale.start), end = date(scale.end);
      const trim = start.slice(0, 5) === end.slice(0, 5) ? 6 : 0;
      for (const time of [start, end]) axis.append(el("time", "", time.slice(trim)));
      grid.append(axis);
    }
    const controls = new Map();
    for (const member of members) {
      const label = el("div", "ir-log-lane");
      label.title = name(member);
      label.append(badge(member), literal("span", "ir-log-identity", name(member)), el("span", "", String(member.tasks.length)));
      const track = el("div", "ir-log-track");
      tone(track, member);
      for (const task of member.tasks) {
        const text = [runName(task), date(task.startedAt), date(task.completedAt), tr(taskStatus(task))].filter(Boolean).join(" · ");
        const block = button("", () => choose(task), "ir-log-block", text);
        block.translate = false;
        if (scale) {
          const duration = scale.end - scale.start;
          block.style.left = 100 * (timeMs(task.startedAt) - scale.start) / duration + "%";
          block.style.width = 100 * (timeMs(task.completedAt) - timeMs(task.startedAt)) / duration + "%";
        } else block.textContent = String(member.tasks.indexOf(task) + 1);
        controls.set(task, block);
        track.append(block);
      }
      grid.append(label, track);
    }
    const peek = el("div", "ir-log-peek");
    const nav = el("div", "ir-log-navigate");
    const position = el("span", "ir-log-counts");
    const prev = button("", () => choose(tasks[tasks.indexOf(selected) - 1]), "ir-icon", "上一次执行");
    const next = button("", () => choose(tasks[tasks.indexOf(selected) + 1]), "ir-icon", "下一次执行");
    prev.append(icon(document, "chevron"));
    next.append(icon(document, "chevron"));
    nav.append(prev, position, next);
    const headingLine = el("div", "ir-log-person"), identity = el("strong", "ir-log-identity");
    const output = el("div", "ir-log-output");
    output.setAttribute("aria-live", "polite");
    const open = button("只看这次往来", () => inspect({ task: selected }), "ir-log-inspect");
    open.append(icon(document, "chevron"));
    headingLine.append(identity, nav);
    peek.append(headingLine, output, open);
    chart.append(grid, peek);
    parent.append(chart);
    stepKeys(grid, tasks.map(task => controls.get(task)), () => controls.get(selected));
    function choose(task) {
      selected = task;
      pick(task);
      const index = tasks.indexOf(task);
      prev.disabled = index === 0;
      next.disabled = index === tasks.length - 1;
      position.textContent = (index + 1) + " / " + tasks.length;
      for (const [key, block] of controls) {
        block.setAttribute("aria-pressed", String(task === key));
        block.tabIndex = task === key ? 0 : -1;
      }
      const member = owner(task);
      tone(peek, member);
      const title = runName(task);
      identity.translate = false;
      identity.textContent = identity.title = title;
      const start = date(task.startedAt), end = date(task.completedAt);
      const when = start && end && timeMs(task.completedAt) >= timeMs(task.startedAt) ?
        start + " – " + (start.slice(0, 5) === end.slice(0, 5) ? end.slice(6) : end) : start || end;
      output.replaceChildren(literal("span", "ir-log-counts", [task.model, when, tr(taskStatus(task))].filter(Boolean).join(" · ")));
      if (task.title && task.title !== member.title) output.append(literal("b", "ir-log-excerpt", task.title));
      if (task.result) output.append(literal("span", "ir-log-excerpt", excerpt(task.result)));
      else output.append(el("span", "ir-team-hint", "暂无完整回执，请打开来源核对。"));
    }
    choose(selected ?? tasks[0]);
  }
  return { revisions, timeline };
}
