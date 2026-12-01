import { element, control, icon, iconButton, shadowHost, featureLabels, loadValue, dragScrolling } from "./controls.js";
import { iconChoices, menuChoices, extensionChoices, menuDefaults, commandNames, selectedCommands } from "./row-commands.js";
import { reorderItems } from "../adapters/order.mjs";
import { translateSurface } from "./i18n.js";
import { version } from "../version.mjs";

const storageKey = "irisrail.settings.v1";
const defaultIcons = ["archive", "unread"];
const rowActionDefaults = { order: true, extendMenu: true };
const basic = { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, true])), ...rowActionDefaults, notify: false, composerSubtasks: false };
const withIdleFlags = flags => ({ ...flags, duration: flags.idleTime === "duration", hideNativeTimestamp: flags.idleTime === "hidden" });
const presets = {
  "完整增强": { ...basic, idleTime: "duration", powerSave: false },
  "专注极简": { ...basic, actions: false, order: false, extendMenu: false, idleTime: "relative", cache: false, tps: false, powerSave: false },
  "静默省电": { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, false])),
    ...rowActionDefaults, order: false, extendMenu: false, idleTime: "relative", powerSave: true }
};
function normalizeChoices(settings) {
  settings.rowIcons = selectedCommands(Array.isArray(settings.rowIcons) ? settings.rowIcons : defaultIcons, iconChoices, 3);
  settings.menuActions = selectedCommands(Array.isArray(settings.menuActions) ? settings.menuActions : menuDefaults, menuChoices);
  const saved = Array.isArray(settings.menuLayout) ? settings.menuLayout : [...defaultIcons, ...menuDefaults];
  const layout = selectedCommands([...saved, ...menuChoices], menuChoices);
  const icons = settings.rowIcons, menu = settings.menuActions.filter(id => !icons.includes(id));
  let nextIcon = 0, nextMenu = 0;
  settings.menuLayout = layout.map(id => icons.includes(id) ? icons[nextIcon++] : menu.includes(id) ? menu[nextMenu++] : id);
  settings.menuActions = settings.menuLayout.filter(id => settings.menuActions.includes(id));
  settings.mutedSchedules = Array.isArray(settings.mutedSchedules) ? settings.mutedSchedules.filter(item =>
    typeof item?.environmentId === "string" && typeof item.taskId === "string") : [];
  return settings;
}
export function settingsStore(storage) {
  const read = () => {
    const stored = loadValue(storage, storageKey, null), saved = stored ?? {};
    const preset = presets[saved.preset] ?? presets["完整增强"];
    const result = { ...preset, quotaMode: "remaining", quotaWindow: "primary", lang: "auto",
      rowIcons: defaultIcons, menuActions: menuDefaults, menuLayout: null, mutedSchedules: [] };
    for (const key of [...Object.keys(result), "preset"]) if (Object.hasOwn(saved, key)) result[key] = saved[key];
    if (Object.hasOwn(presets, saved.preset)) result.composerSubtasks = preset.composerSubtasks;
    if (!Array.isArray(saved.menuActions) && Array.isArray(saved.nativeShortcuts)) result.menuActions = [...extensionChoices, ...saved.nativeShortcuts];
    if (stored && !Object.hasOwn(saved, "idleTime")) {
      result.idleTime = saved.duration === true ? "duration" : saved.hideNativeTimestamp === true ? "hidden" : "relative";
    }
    if (stored && !Object.hasOwn(saved, "rowIcons")) {
      result.rowIcons = [...defaultIcons, "branch"].filter(id => (id !== "archive" || saved.rowArchive !== false) && (id !== "unread" || saved.rowUnread !== false));
      if (saved.actions === false && !Object.hasOwn(saved, "extendMenu")) { result.extendMenu = false; result.order = false; }
    }
    if (["relationPlacement", "exportMarkdown", "rowArchive", "rowUnread", "subagentExpand", "fiveBudget", "weekBudget", "tpm", "inbox"].some(key => Object.hasOwn(saved, key))) {
      storage.setItem(storageKey, JSON.stringify(result));
    }
    return withIdleFlags(normalizeChoices(result));
  };
  let value = read();
  const listeners = new Set();
  function publish(next) { value = next; for (const callback of listeners) callback(value); }
  function set(patch) {
    const { duration, hideNativeTimestamp, ...fields } = patch;
    const next = { ...read(), ...fields };
    if (!Object.hasOwn(fields, "idleTime")) {
      if (duration === true) next.idleTime = "duration";
      else if (hideNativeTimestamp === true) next.idleTime = "hidden";
      else if ((duration === false && next.idleTime === "duration") ||
          (hideNativeTimestamp === false && next.idleTime === "hidden")) next.idleTime = "relative";
    }
    const { duration: derivedDuration, hideNativeTimestamp: derivedHidden, ...saved } = withIdleFlags(normalizeChoices(next));
    storage.setItem(storageKey, JSON.stringify(saved));
    publish({ ...saved, duration: derivedDuration, hideNativeTimestamp: derivedHidden });
  }
  return { get: () => value, set, reload: () => publish(read()), listen: callback => listeners.add(callback),
    preset(name) { set({ ...presets[name], preset: name }); },
    label() {
      if (value.preset === "自定义") return value.preset;
      return Object.keys(presets).find(name => Object.entries(presets[name]).every(([key, flag]) => value[key] === flag)) ?? "自定义";
    }
  };
}

export function choiceGroup(document, label, options, choose, role = "radiogroup") {
  const group = element(document, "div", role === "tablist" ? "ir-tabs" : "ir-pills");
  group.setAttribute("role", role); group.setAttribute("aria-label", label);
  const buttons = options.map(([value, text], index) => {
    const button = control(document, text, text, () => choose(value));
    button.setAttribute("role", role === "tablist" ? "tab" : "radio");
    button.addEventListener("keydown", event => {
      const next = { ArrowLeft: (index + options.length - 1) % options.length, ArrowRight: (index + 1) % options.length,
        Home: 0, End: options.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault(); event.stopPropagation(); buttons[next].focus(); choose(options[next][0]);
    });
    group.append(button);
    return button;
  });
  return { group, buttons, sync(value) {
    const selected = options.findIndex(([id]) => id === value);
    buttons.forEach((button, index) => {
      button.setAttribute(role === "tablist" ? "aria-selected" : "aria-checked", String(index === selected));
      button.tabIndex = index === (selected < 0 ? 0 : selected) ? 0 : -1;
    });
  } };
}
const tabs = ["输入框", "会话侧栏", "套餐配额", "本机连接", "隐私与宿主"];

function bindPickOrdering(grid, move) {
  let press, landing, suppressClick = false;
  const sortable = 'button[aria-pressed="true"]:enabled';
  const page = grid.ownerDocument.defaultView;
  function reset() {
    landing?.cancel(); landing = null;
    if (!press) return;
    const { button, pointer, cells, scroll } = press;
    press = null;
    scroll?.stop();
    if (scroll) {
      page.removeEventListener("blur", reset);
      for (const cell of cells) cell.style.removeProperty("order");
      button.style.removeProperty("translate");
      delete button.dataset.dragging;
    }
    if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
  }
  function place(event) {
    const { button, cells, from } = press, box = grid.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    let to = from;
    if (x >= 0 && x <= box.width && y >= 0 && y <= box.height) {
      let nearest = Infinity;
      for (const [index, cell] of press.order.entries()) {
        const dx = x - cell.offsetLeft - cell.offsetWidth / 2, dy = y - cell.offsetTop - cell.offsetHeight / 2;
        const distance = dx * dx + dy * dy;
        if (distance < nearest) { nearest = distance; to = index; }
      }
    }
    if (to !== press.to) {
      press.to = to;
      press.order = reorderItems(cells, from, to);
      press.order.forEach((cell, index) => { cell.style.order = index; });
    }
    const slot = button.parentElement.getBoundingClientRect();
    button.style.translate = `${event.clientX - slot.left - press.grabX}px ${event.clientY - slot.top - press.grabY}px`;
  }
  grid.addEventListener("pointerdown", event => {
    if (press || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const button = event.target.closest(sortable);
    if (!button) return;
    reset();
    const cells = [...grid.children], from = cells.indexOf(button.parentElement), box = button.getBoundingClientRect();
    press = { button, pointer: event.pointerId, cells, order: cells, from, to: from, x: event.clientX, y: event.clientY,
      grabX: event.clientX - box.left, grabY: event.clientY - box.top };
    button.setPointerCapture(event.pointerId);
  });
  grid.addEventListener("pointermove", event => {
    if (press?.pointer !== event.pointerId) return;
    if (!press.scroll) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
      suppressClick = true;
      press.button.dataset.dragging = "";
      press.scroll = dragScrolling(grid, place, { range: grid });
      page.addEventListener("blur", reset);
    }
    place(event); press.scroll.move(event);
  });
  grid.addEventListener("pointerup", event => {
    if (press?.pointer !== event.pointerId) return;
    if (press.scroll) place(event);
    const { button, cells, from, to } = press;
    const lifted = press.scroll && button.getBoundingClientRect();
    reset();
    if (to !== from) move(button.dataset.pick, cells[to].firstElementChild.dataset.pick);
    if (lifted && !page.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const slot = button.parentElement.getBoundingClientRect(), dx = lifted.left - slot.left, dy = lifted.top - slot.top;
      if (Math.hypot(dx, dy) > .5) {
        const animation = button.animate({ translate: [`${dx}px ${dy}px`, "0px 0px"], zIndex: ["2", "2"] },
          { duration: 130, easing: "cubic-bezier(.2,.8,.25,1)" });
        landing = animation;
        animation.onfinish = () => { if (landing === animation) landing = null; };
      }
    }
  });
  for (const type of ["pointercancel", "lostpointercapture"]) grid.addEventListener(type, event => {
    if (press?.pointer === event.pointerId) reset();
  });
  grid.addEventListener("click", event => {
    if (suppressClick && event.detail) { event.stopImmediatePropagation(); event.preventDefault(); }
    suppressClick = false;
  }, true);
  grid.addEventListener("keydown", event => {
    if (event.key === "Escape" && press) { event.preventDefault(); event.stopPropagation(); reset(); return; }
    const button = event.target.closest(sortable);
    if (!button || !event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const buttons = [...grid.querySelectorAll(sortable)], next = buttons[buttons.indexOf(button) + (event.key === "ArrowLeft" ? -1 : 1)];
    if (next) move(button.dataset.pick, next.dataset.pick);
  });
  return reset;
}
const hints = {
  hud: "在模型选择器旁查看当前会话的用量。", quota: "跟随当前账号与模型，显示套餐的可用额度。", context: "圆环表示本轮上下文已占用的比例。",
  tps: "显示每秒输出的 token 数，流式估算带有 ≈。", cache: "显示累计输入中从缓存读取的比例。",
  subagents: "从父会话查看委派任务的结果、聊天分支与侧聊。",
  composerSubtasks: "有子任务时，最多预览两条待处理或运行中的任务，其余收起。",
  status: "用每行左侧的颜色区分运行、等待和完成。",
  extendMenu: "保留 T3 全部菜单项，并在末尾加入适用于这条会话的 IrisRail 操作。",
  order: "拖动会话左侧短条调整组内顺序。聚焦会话后可按 Alt＋↑ / ↓ 移动。",
  notify: "窗口在后台时，会话需要审批、提问回复或刚完成时发送系统通知。",
  hideLocalMachine: "收起本机会话的设备图标与名称，远端设备名照常显示。"
};
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "未配置",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示",
  proxy: "自定义网关", unverified: "等待账号设置", unauthenticated: "未登录", interactionRequired: "需登录验证",
  idle: "等待读取", loading: "正在读取", pendingVerification: "额度待确认", reconnecting: "正在重连本机 T3",
  pairingRequired: "此 T3 环境需要配对", externalUsage: "请查看官方用量", noSource: "当前来源未提供额度" };

export const proxyQuotaNote = "通过代理网关接入，不计入官方订阅限额";
export function quotaStatusText(status) { return stateText[status] ?? stateText.noSource; }

function settingsCard(document, store, actions, prefix) {
  const card = element(document, "section", "ir-settings"), body = element(document, "div", "ir-settings-body");
  const head = element(document, "div", "ir-settings-head");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"), element(document, "span", "ir-version", `v${version}`));
  const languages = [["auto", "Auto"], ["zh", "中文"], ["en", "EN"]];
  const language = choiceGroup(document, "语言", languages, lang => store.set({ lang }));
  language.group.classList.add("ir-language");
  language.buttons.forEach((button, index) => {
    button.dataset.lang = languages[index][0];
    const name = element(document, "span", "", languages[index][1]);
    name.translate = false;
    button.replaceChildren(name);
    button.title = ["跟随 T3 语言", "中文", "English"][index];
    button.setAttribute("aria-label", button.title);
  });
  const top = element(document, "header", "ir-settings-top");
  top.append(head, language.group);
  const names = Object.keys(presets);
  const preset = choiceGroup(document, "场景预设", names.map(name => [name, name]), name => store.preset(name));
  preset.group.classList.add("ir-presets");
  const use = (key, value) => store.set({ [key]: value, preset: "自定义" });
  const panels = tabs.map((tab, index) => {
    const panel = element(document, "div", "ir-group");
    panel.id = `${prefix}-panel-${index}`; panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", `${prefix}-tab-${index}`);
    return panel;
  });
  const tabBar = choiceGroup(document, "IrisRail 设置分类", tabs.map((name, index) => [index, name]), select, "tablist");
  let cancelPick;
  tabBar.buttons.forEach((button, index) => {
    button.id = `${prefix}-tab-${index}`; button.setAttribute("aria-controls", panels[index].id);
  });
  function select(index) {
    if (index !== 1) cancelPick?.();
    tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; });
    if (index === 4) void inspectHost();
    if (index === 1) actions.refreshSchedules();
  }
  select(0);
  const syncers = [];
  function settingRow(parent, label, hint, widget) {
    const line = element(document, "div", "ir-setting-row");
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", label), element(document, "span", "ir-setting-hint", hint));
    line.append(copy, widget); parent.append(line);
    return line;
  }
  const row = (index, label, hint, widget) => settingRow(panels[index], label, hint, widget);
  function feature(parent, key, label) {
    const toggle = control(document, "", label, () => {
      const value = !store.get()[key];
      use(key, value);
      if (key === "notify" && value) actions.enableNotifications();
    });
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); settingRow(parent, label, hints[key], toggle);
    syncers.push(flags => toggle.setAttribute("aria-checked", String(flags[key])));
  }
  for (const [key, label] of Object.entries(featureLabels)) {
    const parent = panels[["hud", "quota", "context", "tps", "cache", "composerSubtasks"].includes(key) ? 0 : 1];
    if (key !== "actions") feature(parent, key, label);
    else {
      const mode = choiceGroup(document, "行尾入口", [[false, "隐藏"], [true, "图标＋⋯"]], value => use("actions", value));
      settingRow(parent, "行尾入口", "指向或聚焦会话时显示快捷操作。", mode.group);
      const sub = element(document, "div", "ir-sub-settings");
      parent.append(sub);
      let scope = "rowIcons";
      const picker = choiceGroup(document, "快捷操作设置", [["rowIcons", "快捷图标"], ["menuActions", "⋯ 菜单"]],
        value => { scope = value; updatePicks(store.get()); });
      const counter = element(document, "output"), bar = element(document, "div", "ir-pick-bar");
      counter.setAttribute("aria-label", "已选");
      bar.append(picker.group, counter);
      const hint = element(document, "div", "ir-pick-hint", "点击选择操作。拖动已选项到任意格子排序，也可按 Alt＋← / →。");
      const choices = element(document, "div", "ir-quick-picks");
      choices.setAttribute("role", "group");
      cancelPick = bindPickOrdering(choices, (from, to) => {
        const flags = store.get(), layout = flags.menuLayout;
        const ordered = reorderItems(layout, layout.indexOf(from), layout.indexOf(to));
        store.set({ menuLayout: ordered, rowIcons: ordered.filter(id => flags.rowIcons.includes(id)),
          menuActions: ordered.filter(id => flags.menuActions.includes(id)), preset: "自定义" });
      });
      const buttons = new Map(menuChoices.map(id => {
        const button = control(document, "", commandNames[id], () => {
          const flags = store.get(), selected = flags[scope];
          if (button.disabled) return;
          if (selected.includes(id)) use(scope, selected.filter(name => name !== id));
          else use(scope, flags.menuLayout.filter(name => name === id || selected.includes(name)));
        });
        const cell = element(document, "div", "ir-pick-cell"), grip = icon(document, "grip");
        grip.classList.add("ir-pick-grip");
        button.append(icon(document, id === "delete" ? "trash" : id), element(document, "span", "", commandNames[id]), grip);
        button.dataset.pick = id; cell.append(button); choices.append(cell);
        return [id, button];
      }));
      let previousPicks;
      function updatePicks(flags) {
        const signature = JSON.stringify([scope, flags.actions, flags.rowIcons, flags.menuActions, flags.menuLayout]);
        if (previousPicks === signature) return;
        cancelPick();
        previousPicks = signature;
        mode.sync(flags.actions); sub.hidden = !flags.actions; picker.sync(scope);
        const direct = scope === "rowIcons", selected = flags[scope];
        choices.setAttribute("aria-label", direct ? "快捷图标" : "⋯ 菜单");
        counter.value = direct ? `${selected.length} / 3` : String(selected.filter(id => !flags.rowIcons.includes(id)).length);
        const focus = choices.getRootNode().activeElement;
        for (const [index, id] of flags.menuLayout.entries()) {
          const button = buttons.get(id), cell = button.parentElement;
          if (choices.children[index] !== cell) choices.insertBefore(cell, choices.children[index]);
          const occupied = !direct && flags.rowIcons.includes(id);
          const menuOnly = direct && !iconChoices.includes(id);
          const chosen = !occupied && selected.includes(id);
          button.setAttribute("aria-pressed", String(chosen));
          if (chosen) button.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
          else button.removeAttribute("aria-keyshortcuts");
          button.disabled = occupied || menuOnly || (direct && !chosen && selected.length >= 3);
          button.title = menuOnly ? "仅可加入 ⋯ 菜单" : occupied ? "已设为快捷图标" : commandNames[id];
        }
        if (choices.contains(focus) && focus !== choices.getRootNode().activeElement) focus.focus({ preventScroll: true });
      }
      sub.append(bar, hint, choices);
      syncers.push(updatePicks);
      feature(parent, "extendMenu", "追加 IrisRail 操作");
      feature(parent, "order", "拖动调整顺序");
    }
  }
  const idleTime = choiceGroup(document, "静息会话时间", [
    ["duration", "上次运行总耗时"], ["relative", "默认相对时间"], ["hidden", "隐藏"]
  ], value => use("idleTime", value));
  row(1, "静息会话时间", "T3 继续显示运行中计时与未读徽章。", idleTime.group);
  syncers.push(flags => idleTime.sync(flags.idleTime));
  const mode = choiceGroup(document, "百分比显示方式", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  row(2, "百分比显示方式", "同时应用到底栏和明细。", mode.group); syncers.push(flags => mode.sync(flags.quotaMode));
  const taskControls = element(document, "div", "ir-schedule-controls");
  const taskList = element(document, "select"), muteLabel = element(document, "label"), mute = element(document, "input");
  taskList.setAttribute("aria-label", "自动任务"); mute.type = "checkbox";
  muteLabel.append(mute, document.createTextNode("静音这项任务的成功完成提醒"));
  taskControls.append(taskList, muteLabel);
  row(1, "自动任务的完成提醒", "仅调整 IrisRail 的成功提醒。审批、提问和失败仍按原设置提醒。", taskControls);
  let taskFilter, scheduleSignature, availableTasks = [];
  const taskKey = task => JSON.stringify([task.environmentId, task.taskId]);
  const selectedTask = () => availableTasks.find(task => taskKey(task) === taskList.value);
  function syncMute() {
    const selected = selectedTask();
    muteLabel.hidden = !selected;
    mute.checked = !!selected && actions.taskMuted(selected);
  }
  taskList.addEventListener("change", syncMute);
  mute.addEventListener("change", () => { const task = selectedTask(); if (task) actions.setTaskMuted(task, mute.checked); });
  function syncSchedules() {
    const entries = actions.schedules();
    availableTasks = entries.flatMap(entry => entry.list).filter(task => !taskFilter || taskFilter.has(taskKey(task)));
    const placeholder = entries.some(entry => entry.pending) ? "正在读取…" :
      entries.some(entry => entry.failed) ? "暂时无法读取自动任务" : "暂无自动任务";
    const signature = JSON.stringify([availableTasks, availableTasks.length ? null : placeholder]);
    if (signature !== scheduleSignature) {
      scheduleSignature = signature;
      const previous = taskList.value;
      taskList.replaceChildren();
      taskList.disabled = !availableTasks.length;
      if (!availableTasks.length) taskList.append(element(document, "option", "", placeholder));
      const multiEnvironment = new Set(availableTasks.map(task => task.environmentId)).size > 1;
      for (const task of availableTasks) {
        const option = element(document, "option", "", multiEnvironment ? `${task.label} · ${task.environmentId}` : task.label);
        option.value = taskKey(task); option.translate = false; taskList.append(option);
      }
      if (availableTasks.some(task => taskKey(task) === previous)) taskList.value = previous;
    }
    syncMute();
  }
  syncers.push(syncSchedules);
  const windows = choiceGroup(document, "底栏限额周期", [["both", "5h + 周"], ["primary", "仅周限额"],
    ["urgent", "自动预警"]], value => use("quotaWindow", value));
  row(2, "底栏限额周期", "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。", windows.group);
  syncers.push(flags => { windows.sync(flags.quotaWindow); language.sync(flags.lang); });
  const accounts = element(document, "div", "ir-accounts");
  row(2, "当前环境账号状态", "按账号查看订阅状态与最近一次额度。", accounts);
  let accountSignature;
  syncers.push(() => {
    const { state, list } = actions.accounts();
    const signature = JSON.stringify([state, list.map(item => [item.instanceId, item.label, item.status, item.stale, item.refreshing, item.refreshable])]);
    if (signature === accountSignature) return;
    accountSignature = signature; accounts.replaceChildren();
    if (!list.length) accounts.textContent = quotaStatusText(state);
    for (const account of list) {
      const line = element(document, "div", "ir-account");
      const copy = element(document, "span", "ir-setting-copy");
      copy.append(element(document, "span", "", account.label));
      if (account.status === "proxy") copy.append(element(document, "small", "ir-note", proxyQuotaNote));
      line.append(copy, element(document, "span", "ir-source", account.stale ? "上次读数" : quotaStatusText(account.status)));
      if (account.status !== "proxy" && account.refreshable !== false) {
        const button = control(document, "立即刷新", `立即刷新 ${account.label}`, () => actions.refreshQuota(account.instanceId));
        button.disabled = account.refreshing; line.append(button);
      }
      accounts.append(line);
    }
  });
  const url = element(document, "input");
  url.type = "url"; url.placeholder = "https://…"; url.setAttribute("aria-label", "自定义 HTTP 配额源 URL");
  const form = element(document, "form", "ir-source-form");
  const save = element(document, "button", "ir-button", "保存"); save.type = "submit";
  form.append(url, save);
  const advanced = element(document, "details", "ir-advanced");
  advanced.append(element(document, "summary", "", "自定义 HTTP 配额源（高级）"), form); panels[2].append(advanced);
  const result = element(document, "output", "ir-feedback"); result.setAttribute("aria-live", "polite");
  panels[2].append(result);
  form.addEventListener("submit", async event => {
    event.preventDefault(); save.disabled = true;
    try { await actions.source(url.value.trim()); url.value = ""; result.textContent = "已保存"; }
    catch (error) { result.textContent = error.message; } finally { save.disabled = false; }
  });
  const statusNodes = [["后台守护", "负责本机配对和订阅额度读取。"], ["T3 主窗口", "显示桌面主窗口接入情况。"],
    ["当前环境连接", "连接后可读取账号额度、归档会话和标为未读。"], ["自定义配额源", "显示已配置 HTTP 源的读取状态。"]].map(([label, hint]) => {
    const text = element(document, "span", "ir-service-state"); row(3, label, hint, text); return text;
  });
  const message = element(document, "output", "ir-feedback"); message.setAttribute("aria-live", "polite");
  let pairing = false;
  const pair = control(document, "一键连接本机 T3 环境", "一键连接本机 T3 环境", async () => {
    pairing = pair.disabled = true;
    try { await actions.pair(); message.textContent = "已完成本机配对"; } catch (error) { message.textContent = error.message; }
    finally { pairing = false; sync(); }
  });
  pair.prepend(icon(document, "bolt")); pair.classList.add("ir-connect"); panels[3].append(pair, message);
  const diskStatus = element(document, "small", "ir-note");
  const hostMessage = element(document, "output", "ir-host-callout");
  hostMessage.setAttribute("aria-live", "polite");
  hostMessage.hidden = true;
  let host, hostBusy = false, cleaning = false, connected;
  const mb = size => (size / 1048576).toFixed(1) + " MB";
  function showHostMessage(message, tone) {
    hostMessage.hidden = false;
    hostMessage.dataset.tone = tone;
    hostMessage.textContent = message;
  }
  function cleanupMessage({ removed, removedThreads, releasedBytes, deferredCompaction, compactionFailed }) {
    if (deferredCompaction) return [removed
      ? `✓ 已清除 ${removed} 条已删会话残留记录。数据库正忙，请在空闲时再次压缩回收空间。`
      : "数据库正忙，请在空闲时再次压缩回收空间。", "warning"];
    if (compactionFailed) return [removed ? `✓ 已清除 ${removed} 条已删会话残留记录。数据库压缩失败，请重试。`
      : "数据库压缩失败，请重试。", "warning"];
    if (removed) return [`✓ 清理完成：已清除 ${removedThreads} 个已删会话的 ${removed} 条明细，释放 ${mb(releasedBytes)}`, "success"];
    if (releasedBytes) return [`✓ 压缩完成：已回收 ${mb(releasedBytes)} 空闲空间`, "success"];
    if (host.deletedThreads) return ["仍有已删会话正在运行，待会话结束后可清理其残留。", "warning"];
    return ["✓ 当前无已删会话残留，数据库已是紧凑状态", "success"];
  }
  async function inspectHost(body) {
    if (hostBusy || !actions.hostConnected()) return;
    hostBusy = true;
    cleaning = body?.clean === true;
    if (cleaning) showHostMessage("正在安全备份数据库并清理软删除残留，请稍候…", "busy");
    sync();
    try {
      host = await actions.hostPrivacy(body);
      if (cleaning) {
        const [message, tone] = cleanupMessage(host.cleanup);
        showHostMessage(message, tone);
        actions.notify(message, null, card.closest("dialog[open]"));
      }
    } catch (error) {
      const message = cleaning ? "清理未完成，请重试。" : error.code === "host_settings_changed"
        ? "宿主设置刚刚发生变化，请重试" : "宿主状态暂不可用";
      showHostMessage(message, "warning");
      if (cleaning) actions.notify(message, null, card.closest("dialog[open]"));
    } finally { hostBusy = cleaning = false; sync(); }
  }
  function hostSwitch(key, label, hint) {
    const toggle = control(document, "", label, () => inspectHost({ [key]: !host?.[key] }));
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); row(4, label, hint, toggle);
    syncers.push(() => {
      toggle.disabled = hostBusy || !actions.hostConnected() || !host;
      toggle.setAttribute("aria-checked", String(host?.[key] === true));
    });
  }
  hostSwitch("blockTelemetry", "拦截 T3 遥测", "拦截当前桌面窗口的遥测请求，并为后续启动设置退出遥测环境变量。");
  hostSwitch("disableProviderUpdateChecks", "关闭后台 CLI 更新检查", "更新 T3 设置中的 CLI 自动检查开关。");
  const connections = element(document, "section", "ir-pairing");
  connections.append(element(document, "h3", "", "连接与配对"));
  const fields = element(document, "dl");
  connections.append(fields);
  const audit = [
    ["监听范围", "其他设备能否直连，还取决于网络和防火墙。"],
    ["外部中继", "T3 可通过中继连接关联环境，也可直接连接。"],
    ["外部配对授权", "统计来自非本机回环地址、仍在有效期内的授权。设备在线状态未知。"]
  ].map(([label, hint]) => {
    const field = element(document, "div", "ir-audit-field");
    const value = element(document, "dd", "ir-audit-value");
    field.append(element(document, "dt", "", label), value, element(document, "dd", "ir-setting-hint", hint));
    fields.append(field);
    return value;
  });
  panels[4].append(connections);
  const cleanLabel = "立即清理并压缩", busyLabel = "正在备份并清理…";
  const clean = control(document, "", cleanLabel, () => inspectHost({ clean: true }));
  const cleanText = element(document, "span", "", cleanLabel), spinner = icon(document, "refresh");
  spinner.setAttribute("hidden", "");
  clean.removeAttribute("title");
  clean.append(spinner, cleanText);
  const maintenance = element(document, "div", "ir-host-maintenance");
  maintenance.append(clean, diskStatus);
  row(4, "历史残留清理与空间压缩", "自动备份后清除已删除会话的本地缓存明细，并压缩回收磁盘空间。", maintenance).append(hostMessage);
  syncers.push(() => {
    const next = actions.hostConnected();
    if (connected !== next) {
      connected = next;
      host = null;
      if (connected && !panels[4].hidden && card.isConnected) document.defaultView.queueMicrotask(() => inspectHost());
    }
    const unknown = connected ? "等待数据" : "需要连接 IrisRail 本机守护";
    const values = [host?.loopbackOnly === true ? "仅本机回环" : host?.loopbackOnly === false ? "含网络接口" : unknown,
      host?.linkedEnvironmentsEnabled === true ? "已开启" : host?.linkedEnvironmentsEnabled === false ? "已关闭" : unknown,
      host?.externalPairs == null ? unknown : `${host.externalPairs} 条有效授权`];
    audit.forEach((node, index) => { if (node.textContent !== values[index]) node.textContent = values[index]; });
    clean.disabled = hostBusy || !connected || host?.deletedThreads == null;
    clean.setAttribute("aria-busy", String(cleaning));
    clean.setAttribute("aria-label", cleaning ? busyLabel : cleanLabel);
    cleanText.textContent = cleaning ? busyLabel : cleanLabel;
    spinner.toggleAttribute("hidden", !cleaning);
    diskStatus.textContent = host?.databaseBytes != null && host.deletedThreads != null
      ? `${mb(host.databaseBytes)} · ${host.deletedThreads} 个待清理会话` : "";
  });
  body.append(preset.group, tabBar.group, ...panels); card.append(top, body);
  function sync() {
    const flags = store.get(), status = actions.status();
    preset.sync(store.label());
    for (const callback of syncers) callback(flags);
    const states = [status.daemon, status.desktop, status.connection, status.source?.state ?? "disabled"];
    states.forEach((value, index) => { statusNodes[index].textContent = stateText[value] ?? "等待数据"; statusNodes[index].dataset.state = value; });
    if (status.source?.origin) statusNodes[3].textContent += ` · ${status.source.origin}`;
    pair.disabled = pairing || status.daemon !== "ready";
    save.disabled = status.daemon !== "ready";
  }
  sync();
  return { card, sync, select, cancelPick, filterTasks(tasks) { taskFilter = tasks ? new Set(tasks.map(taskKey)) : null; syncSchedules(); },
    focusTask: () => taskList.focus(), inspect: () => { if (!panels[4].hidden) void inspectHost(); } };
}

export function createSettings(document, store, actions) {
  const embed = shadowHost(document, "settings"), overlay = shadowHost(document, "modal");
  const inline = settingsCard(document, store, actions, "ir-inline");
  embed.shadow.append(inline.card);
  const dialog = element(document, "dialog", "ir-modal");
  dialog.setAttribute("aria-label", "IrisRail 设置");
  const modal = settingsCard(document, store, actions, "ir-modal");
  const close = iconButton(document, "close", "关闭设置", () => dialog.close());
  dialog.append(close, modal.card); overlay.shadow.append(dialog); document.body.append(overlay.host);
  let trigger;
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) dialog.close();
  });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dialog.close(); }
  });
  dialog.addEventListener("close", () => { modal.cancelPick(); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  function sync() { inline.sync(); modal.sync(); }
  return { sync, mount(page) {
    const route = page.location.hash.startsWith("#/") ? page.location.hash.slice(1).split(/[?#]/)[0] : page.location.pathname;
    const column = /^\/settings\/appearance\/?$/.test(route) && document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement;
    if (column && column.lastElementChild !== embed.host) {
      column.append(embed.host);
      translateSurface(document, embed.shadow);
    }
    else if (!column) { inline.cancelPick(); if (embed.host.isConnected) embed.host.remove(); }
  }, open(button, tab, tasks) {
    trigger = button;
    modal.filterTasks(tasks);
    if (tab) modal.select(tabs.indexOf(tab));
    sync();
    if (!dialog.open) { dialog.showModal(); modal.inspect(); }
    if (tasks) modal.focusTask(); else close.focus();
  },
  dispose() { inline.cancelPick(); modal.cancelPick(); if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); } };
}
