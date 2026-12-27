import { collaborationDraft, hasCollaborationMarker, collaborationModels, modelChoice, projectPlan, resumeBlock, validPlan } from "../adapters/collaboration.mjs";
import { readCache } from "../adapters/snapshots.mjs";
import { composerRoute, composerSelection, composerState } from "../adapters/selection.mjs";
import { boxOf, control, element, icon, loadValue, shadowHost } from "./controls.js";
import { modelField } from "./collaboration-models.js";
import { choiceGroup } from "./settings.js";
import { t } from "./i18n.js";

const presets = ["资料调研", "方案设计", "代码实现", "代码评审", "编写测试", "数据分析"];
function blank() { return { roles: [], reviewer: "", verify: true, discussion: 2 }; }

function editor(host) {
  return [...host.querySelectorAll('textarea,[contenteditable="true"]')].find(node =>
    !node.disabled && !node.readOnly && !node.closest("[inert]") && boxOf(node));
}

export function appendCollaboration(input, text) {
  if (!input) return false;
  const document = input.ownerDocument, page = document.defaultView;
  const textarea = input.tagName === "TEXTAREA";
  const read = () => textarea ? input.value : input.textContent;
  const before = read();
  if (hasCollaborationMarker(before)) return false;
  const addition = (before.trim() || input.querySelector('[contenteditable="false"]') ? " " : "") + text;
  input.focus();
  if (!input.isConnected || read() !== before) return false;
  if (textarea) {
    const setter = Object.getOwnPropertyDescriptor(page.HTMLTextAreaElement.prototype, "value").set;
    setter.call(input, before + addition);
    input.dispatchEvent(new page.InputEvent("input", { bubbles: true, inputType: "insertText", data: addition }));
  } else {
    // Keep native rich text nodes, mention chips, attachments and the undo stack.
    const range = document.createRange(), selection = page.getSelection();
    range.selectNodeContents(input);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand("insertText", false, addition);
  }
  return read().includes(text);
}

export function collaborationPicker(page, openHistory) {
  const document = page.document, storage = page.localStorage, events = new AbortController();
  const { host, shadow } = shadowHost(document, "collaboration");
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const button = (text, action, cls = "") => {
    const node = control(document, text, text, action);
    if (cls) node.classList.add(cls);
    return node;
  };
  const entry = button("", toggle, "ir-team-trigger");
  entry.title = "协作";
  entry.setAttribute("aria-label", "协作");
  entry.setAttribute("aria-haspopup", "dialog");
  entry.setAttribute("aria-expanded", "false");
  entry.append(icon(document, "team"), el("span", "", "协作"));
  const panel = el("section", "ir-detail ir-team-picker");
  panel.popover = "auto";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "协作");
  entry.popoverTargetElement = panel;
  shadow.append(entry, panel);
  let state, identity, composer, plan, saved, key, manual, sources, modes, note, session, composing, modelChoices;
  const blankSession = () => ({ id: "", role: "", resume: false, show: false });
  let sessions;
  const tabs = choiceGroup(document, "分工方式", [[false, "自动分工"], [true, "指定成员"]], next => {
    if (next === manual) return;
    manual = next;
    session = sessions[Number(manual)];
    paint();
    tabs.buttons[Number(manual)].focus({ preventScroll: true });
  }, "tablist");
  tabs.group.className = "ir-team-choices";
  tabs.buttons.forEach((tab, i) => { tab.id = "ir-team-tab-" + i; tab.setAttribute("aria-controls", "ir-team-members"); });
  const open = () => panel.matches(":popover-open");
  function close() { if (open()) panel.hidePopover(); entry.setAttribute("aria-expanded", "false"); }
  function position() {
    if (!open()) return;
    const rect = boxOf(entry);
    if (!rect) { close(); return; }
    const { width, height } = panel.getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(rect.left, page.innerWidth - width - 8)) + "px";
    const inputTop = boxOf(composer)?.top ?? rect.top;
    panel.style.top = Math.max(8, inputTop - height - 8) + "px";
  }
  function parent() {
    const { ref, selected, thread } = state;
    if (thread) return thread;
    const draft = ref.draftId && composerSelection(ref, composerState(storage));
    return { projectId: selected?.projectId ?? draft?.projectId };
  }
  function blocked(child) {
    if (state.frame?.shellSource !== "live") return "等待连接";
    const complete = row => row?.runtimeMode ? row : { ...modes?.get(row?.id), ...row };
    return child ? resumeBlock(complete(parent()), complete(child)) : "会话不可用";
  }
  function searchChoices(label, value, choices, change) {
    const back = button("返回", paint);
    const title = el("div", "ir-team-line");
    title.append(back, el("strong", "", label));
    const search = el("input", "ir-team-search");
    search.type = "search"; search.placeholder = t(document, "搜索名称或标识");
    search.setAttribute("aria-label", "搜索名称或标识");
    const results = el("div", "ir-team-results");
    panel.replaceChildren(title, search, results);
    function filter() {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      results.replaceChildren();
      results.scrollTop = 0;
      const matches = !words.length ? choices : choices.filter(([id, name]) => {
        const text = (name + " " + id).toLowerCase();
        return words.every(word => text.includes(word));
      });
      let cursor = 0;
      appendPage();
      function appendPage() {
        const items = document.createDocumentFragment();
        while (cursor < matches.length) {
          const [id, name, reason] = matches[cursor++];
          const option = button("", () => { change(id); if (search.isConnected) paint(); }, "ir-team-option");
          option.setAttribute("aria-label", name); option.title = name;
          option.append(literalOption(name));
          if (reason) option.append(el("small", "", reason));
          option.disabled = !!reason;
          option.setAttribute("aria-pressed", String(id === value));
          items.append(option);
          if (items.childElementCount === 32 && cursor < matches.length) {
            const more = button("显示更多", () => {
              const start = results.childElementCount - 1;
              more.remove(); appendPage();
              results.children[start]?.focus();
            }, "ir-team-more");
            items.append(more);
            break;
          }
        }
        if (!items.childElementCount && !results.childElementCount) items.append(el("p", "ir-team-hint", "没有匹配项"));
        results.append(items);
      }
    }
    search.oninput = filter;
    search.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === "Enter" || event.key === "ArrowDown") {
        event.preventDefault();
        const next = results.querySelector("button:enabled");
        if (event.key === "Enter") next?.click(); else next?.focus();
      }
    };
    results.onkeydown = event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const options = [...results.querySelectorAll("button:enabled")];
      const i = options.indexOf(event.target) + (event.key === "ArrowUp" ? -1 : 1);
      if (i < 0) search.focus(); else options[i]?.focus();
    };
    filter(); position(); search.focus();
  }
  function literalOption(name) {
    const text = el("span", "ir-team-grow", name);
    text.translate = false;
    return text;
  }
  function select(label, value, choices, change) {
    if (choices.length > 12) {
      const selected = choices.find(([id]) => id === value);
      const trigger = button("", () => searchChoices(label, value, choices, change), "ir-team-select");
      trigger.setAttribute("aria-label", label);
      const name = selected?.[1] ?? t(document, "已不可用，请重选");
      trigger.append(literalOption(name), icon(document, "chevron"));
      trigger.title = name;
      return trigger;
    }
    const node = el("select");
    node.setAttribute("aria-label", label);
    for (const [id, text, reason] of choices) {
      const option = el("option", "", reason ? text + " · " + t(document, reason) : text);
      option.value = id; option.disabled = !!reason; option.selected = id === value;
      option.translate = false;
      node.append(option);
    }
    if (node.value !== value) {
      const missing = el("option", "", t(document, "已不可用，请重选"));
      missing.value = value; missing.disabled = true; missing.selected = true;
      node.append(missing);
    }
    node.onchange = () => change(node.value);
    const field = el("div", "ir-team-field");
    field.append(node, icon(document, "chevron"));
    return field;
  }
  function models(label, value, change) {
    modelChoices ??= collaborationModels(state.frame);
    return modelField(document, panel, modelChoices, label, value, change, paint, position);
  }
  function roleInput(row) {
    const input = el("input");
    input.type = "text"; input.placeholder = t(document, "职责"); input.maxLength = 48;
    input.setAttribute("aria-label", "职责"); input.value = row.role;
    input.setAttribute("list", "ir-team-roles");
    input.oninput = () => { row.role = input.value; };
    return input;
  }
  function problem(available, saving = false) {
    const roles = manual ? plan.roles : [];
    if (manual && !roles.length && (!session.resume || saving)) return "请先添加成员";
    if (roles.some(row => !row.role.trim()) || (!saving && session.resume && !session.role.trim())) return "请填写职责";
    for (const model of [...roles.map(r => r.model), plan.verify && plan.reviewer]) {
      if (model && modelChoice(model, available)?.model.reason !== "") return "指定模型不可用，请重新选择";
    }
    if (!saving && session.id) {
      const child = state.threads.get(state.ref.environmentId + ":" + session.id);
      if (!child || child.deletedAt || child.projectId !== parent().projectId) return "会话不可用";
      if (session.resume) return blocked(child);
    }
    return "";
  }
  function save() {
    if (!key) return;
    const error = problem(collaborationModels(state.frame), true);
    if (error) { note.textContent = error; return; }
    try {
      const next = projectPlan(plan);
      storage.setItem(key, JSON.stringify(next));
      saved = next;
      paint(); note.textContent = "已保存。会话和原文不随方案保存。";
    } catch { note.textContent = "无法保存项目方案"; }
  }
  function apply() {
    if (!open() || identity !== page.location.href || !composer.isConnected) return;
    if (composing) { note.textContent = "请先完成输入法选字"; return; }
    const available = collaborationModels(state.frame), error = problem(available);
    if (error) { paint(); note.textContent = error; return; }
    const roles = manual ? [...plan.roles] : [];
    if (session.resume) roles.push({ role: session.role, resume: session.id });
    const text = collaborationDraft({ ...plan, roles, reference: !session.resume && session.id, automatic: !manual }, state.ref.environmentId, available);
    const input = editor(composer);
    if (hasCollaborationMarker(input?.value ?? input?.textContent ?? "")) {
      note.textContent = "草稿已有协作要求，请直接编辑或移除后再添加。";
      return;
    }
    let ok = false;
    try { ok = appendCollaboration(input, text); } catch { /* Offer the exact text without retrying the insertion. */ }
    if (ok) { close(); input.focus(); return; }
    const copy = el("textarea");
    copy.readOnly = true; copy.value = text; copy.rows = 4;
    note.replaceChildren(el("p", "", "无法确认已填入。请核对草稿，需要时复制下方内容。"), copy);
    position(); copy.focus(); copy.select();
  }
  function addMember(name) {
    plan.roles.push({ role: name, model: "" });
    paint();
    const fields = panel.querySelectorAll(".ir-team-member input");
    const field = fields[fields.length - 1];
    if (name) (field.nextElementSibling.querySelector("select") ?? field.nextElementSibling).focus();
    else field.focus();
    field.scrollIntoView({ block: "nearest" });
  }
  function members(body) {
    const list = el("datalist");
    list.id = "ir-team-roles";
    const actions = el("div", "ir-team-presets");
    for (const name of presets) {
      const value = t(document, name);
      const option = el("option");
      option.value = value; list.append(option);
      actions.append(button(name, () => addMember(value)));
    }
    body.append(actions, list);
    const rows = el("div", "ir-team-members");
    for (const [index, role] of plan.roles.entries()) {
      const row = el("div", "ir-team-line ir-team-member");
      const remove = button("", () => { plan.roles.splice(index, 1); paint(); }, "ir-icon");
      remove.setAttribute("aria-label", "移除成员"); remove.append(icon(document, "close"));
      row.append(roleInput(role), models("成员模型", role.model, value => { role.model = value; }), remove);
      rows.append(row);
    }
    if (rows.childElementCount) body.append(rows);
  }
  async function loadThreads() {
    if (sources) return;
    const { ref } = state, projectId = parent().projectId;
    sources = [];
    for (const [id, thread] of state.threads) {
      if (projectId && thread.projectId === projectId && id === ref.environmentId + ":" + thread.id &&
          thread.id !== ref.threadId && !thread.deletedAt && !thread.archivedAt) {
        sources.push([thread.id, thread.title || thread.id, Date.parse(thread.updatedAt) || 0]);
      }
    }
    sources.sort((a, b) => b[2] - a[2]);
    sources = [["", t(document, "选择项目内会话")], ...sources.map(([id, title]) => [id, title])];
    if (!ref.threadId || parent().runtimeMode) return;
    const target = modes = new Map();
    const cached = await readCache(ref, page.indexedDB, "shell").catch(() => null);
    if (!open() || modes !== target) return;
    for (const row of cached?.shell?.threads ?? []) {
      target.set(row.id, { runtimeMode: row.runtimeMode, worktreePath: row.worktreePath });
    }
    if (manual && session.id && !panel.querySelector(".ir-team-search")) paint();
  }
  function paint() {
    modelChoices = null;
    const head = el("div", "ir-team-line");
    const dismiss = button("", close, "ir-icon");
    dismiss.setAttribute("aria-label", "关闭"); dismiss.append(icon(document, "close"));
    head.append(el("strong", "", "协作"), el("span", "ir-team-grow", "仅本次"));
    if (state.ref.threadId && openHistory) head.append(button("协作记录", () => { close(); openHistory(entry); }, "ir-team-history"));
    head.append(dismiss);
    tabs.sync(manual);
    const body = el("div");
    body.id = "ir-team-members";
    body.setAttribute("role", "tabpanel");
    body.setAttribute("aria-labelledby", tabs.buttons[Number(manual)].id);
    panel.replaceChildren(head, el("p", "ir-team-lead", "当前会话负责分工、沟通和最终验收。"), tabs.group, body);
    if (manual) {
      const line = el("div", "ir-team-line ir-team-subhead");
      line.append(el("span", "ir-team-grow", "点选职责添加成员，添加后可修改"));
      if (saved) line.append(button("载入项目方案", () => { plan = projectPlan(saved); paint(); }));
      body.append(line);
      members(body);
    } else body.append(el("p", "ir-team-hint", "负责人按任务选择成员、分配职责，默认新开子会话。"));
    const actions = el("div", "ir-team-line ir-team-tools");
    if (manual) actions.append(button("＋ 自定义职责", () => addMember("")));
    const source = button("已有会话", () => {
      if (session.show) sessions[Number(manual)] = session = blankSession();
      else { session.show = true; void loadThreads(); }
      paint();
      panel.querySelector(".ir-team-disclosure").focus({ preventScroll: true });
    }, "ir-team-disclosure");
    source.setAttribute("aria-expanded", String(session.show));
    source.prepend(icon(document, "chats"));
    source.append(icon(document, "chevron"));
    actions.append(source); body.append(actions);
    if (session.show) {
      const row = el("div", "ir-team-line");
      row.append(select("已有会话", session.id, sources, id => {
        Object.assign(session, { id, role: "", resume: false }); paint();
      }));
      if (manual && session.id) {
        const reason = blocked(state.threads.get(state.ref.environmentId + ":" + session.id));
        row.append(select("如何使用", session.resume ? "send" : "read",
          [["read", t(document, "仅引用")], ["send", t(document, "续用"), reason]], value => {
            session.resume = value === "send"; paint();
          }));
      }
      body.append(row);
      if (session.resume) {
        const job = el("div", "ir-team-line");
        job.append(roleInput(session), el("span", "ir-team-grow", "沿用原上下文，发送后消耗额度。"));
        body.append(job);
      } else body.append(el("p", "ir-team-hint", sources.length === 1 ? "暂无可引用的项目会话" : "仅引用不会让旧会话开始工作。"));
    }
    const review = el("div", "ir-team-line ir-team-review"), label = el("label"), check = el("input", "ir-check");
    check.type = "checkbox"; check.checked = plan.verify;
    label.append(check, el("span", "", "独立验证"));
    const reviewField = () => plan.verify ? models("验证模型", plan.reviewer, value => { plan.reviewer = value; }) :
      el("span", "ir-team-grow", "负责人自行核验");
    review.append(label, reviewField());
    check.onchange = () => {
      plan.verify = check.checked;
      review.lastChild.replaceWith(reviewField());
      position();
    };
    panel.append(review);
    if (!manual || plan.roles.length >= 2) {
      const discussion = el("div", "ir-team-line ir-team-discussion");
      const options = [["0", "负责人转交"], ["1", "成员直聊 · 最多 1 轮"], ["2", "成员直聊 · 最多 2 轮"]];
      const hint = el("p", "ir-team-hint");
      const describe = () => {
        hint.textContent = plan.discussion ? "新成员有分歧时直接讨论。每轮一问一答，会消耗额度。" :
          "成员各自回复，负责人转交意见。";
      };
      discussion.append(el("span", "", "交流方式"), select("交流方式", String(plan.discussion ?? 0),
        options.map(([key, label]) => [key, t(document, label)]), value => {
          plan.discussion = Number(value); describe(); position();
        }));
      describe();
      panel.append(discussion, hint);
    }
    note = el("div", "ir-team-hint", "只追加到草稿，发送前可编辑。");
    note.setAttribute("role", "status");
    const foot = el("div", "ir-team-line ir-team-actions");
    if (manual && key && plan.roles.length) foot.append(button(saved ? "更新项目方案" : "保存项目方案", save));
    const applyButton = button("追加到草稿", apply, "ir-team-primary");
    applyButton.prepend(icon(document, "tasks"));
    applyButton.disabled = manual && !plan.roles.length && !session.resume;
    foot.append(applyButton);
    panel.append(note, foot); position();
  }
  function toggle(event) {
    event.preventDefault();
    if (open()) { close(); return; }
    if (!state || !host.isConnected) return;
    identity = page.location.href;
    const { ref } = state, projectId = parent().projectId;
    key = projectId && "irisrail.collaboration.v1:" + JSON.stringify([ref.environmentId, projectId]);
    const value = key && loadValue(storage, key, null);
    saved = validPlan(value) ? projectPlan(value) : null;
    plan = blank(); manual = false; sources = modes = null;
    sessions = [blankSession(), blankSession()]; session = sessions[0];
    paint(); panel.showPopover({ source: entry }); entry.setAttribute("aria-expanded", "true"); position();
  }
  const on = (target, name, fn) => target.addEventListener(name, fn, { capture: true, signal: events.signal });
  on(panel, "toggle", () => {
    entry.setAttribute("aria-expanded", String(open()));
    if (!open()) {
      panel.replaceChildren();
      plan = saved = session = sessions = modes = sources = modelChoices = note = null;
      place();
    }
  });
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (!panel.querySelector(".ir-team-search") || event.isComposing) return;
      event.preventDefault();
      const back = panel.querySelector(".ir-model-back");
      if (back) back.click(); else paint();
    }
    event.stopPropagation();
  }, { signal: events.signal });
  let watched, leftSlot;
  function place() {
    if (!watched?.isConnected) return;
    // Preserve the host model picker and HUD in a narrow split pane.
    const width = watched.clientWidth, small = width < 340;
    const target = small ? watched.parentElement : leftSlot ?? watched;
    // Reparenting the host dismisses a native popover. Keep the editor and its
    // focus intact while resizing and move the trigger as soon as it closes.
    if (host.parentNode !== target && (!open() || !host.isConnected)) {
      if (small) watched.before(host);
      else if (leftSlot) leftSlot.append(host);
      else watched.prepend(host);
    }
    host.toggleAttribute("data-narrow", host.parentNode !== watched.parentElement && width < 580);
    position();
  }
  const observer = new page.ResizeObserver(place);
  on(page, "resize", place);
  on(document, "compositionstart", event => { if (composer?.contains(event.target)) composing = true; });
  on(document, "compositionend", () => { composing = false; });
  return {
    sync(next) {
      const footer = next.ref && [...document.querySelectorAll('[data-slot="composer-host"] [data-chat-composer-footer="true"]')]
        .find(node => !node.closest("[data-side-chat-pane], [inert]") && boxOf(node));
      const group = footer?.querySelector('[data-chat-composer-actions="right"]');
      const left = footer?.firstElementChild;
      leftSlot = left && left !== group && left !== host && left.querySelector("button") ? left : null;
      if (!group || next.thread?.readOnly || (next.thread?.creationSource === "provider" && next.thread.relationshipToParent === "subagent")) {
        observer.disconnect(); close(); host.remove(); state = composer = watched = null; return;
      }
      const target = footer.closest('[data-slot="composer-host"]');
      if (composer !== target || identity !== page.location.href || next.thread?.projectId !== state?.thread?.projectId ||
          next.selected?.projectId !== state?.selected?.projectId) close();
      composer = target; state = next;
      if (watched !== footer) {
        observer.disconnect(); watched = footer; observer.observe(footer);
      }
      place();
    },
    dispose() { observer.disconnect(); events.abort(); close(); host.remove(); }
  };
}
