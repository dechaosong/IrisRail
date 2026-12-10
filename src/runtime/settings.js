import { element, control, icon, iconButton, shadowHost, featureLabels, loadValue, dragScrolling } from "./controls.js";
import { iconChoices, menuChoices, extensionChoices, menuDefaults, commandNames, selectedCommands } from "./row-commands.js";
import { reorderItems } from "../adapters/order.mjs";
import { translateSurface } from "./i18n.js";
import { updateSettings } from "./update-settings.js";
import { activationControl, appearanceColumn } from "./activation.js";
import { usageStats } from "./usage-analysis-stats.js";
import { quotaSettings } from "./quota-settings.js";
import { appearanceControl, appearanceDefaults, normalizeAppearance } from "./sidebar-appearance.js";
import { version } from "../version.mjs";

const storageKey = "irisrail.settings.v1";
const defaultIcons = ["archive", "unread", "branch"];
const rowActionDefaults = { order: true, extendMenu: true };
const basic = { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, true])), ...rowActionDefaults,
  context: false, notify: false, composerSubtasks: false };
const withIdleFlags = flags => ({ ...flags, duration: flags.idleTime === "duration", hideNativeTimestamp: flags.idleTime === "hidden" });
const presets = {
  "完整增强": { ...basic, idleTime: "duration" },
  "专注极简": { ...basic, actions: false, order: false, extendMenu: false, idleTime: "relative", cache: false, tps: false },
  "静默省电": { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, false])),
    ...rowActionDefaults, order: false, extendMenu: false, idleTime: "relative" }
};
const presetHints = {
  "完整增强": "额度、测速、缓存与侧栏操作",
  "专注极简": "保留额度、会话状态与关联聊天",
  "静默省电": "收起增强功能，暂停实时采样"
};
function normalizeChoices(settings) {
  normalizeAppearance(settings);
  settings.preset = Object.keys(presets).find(name =>
    Object.entries(presets[name]).every(([key, flag]) => settings[key] === flag)) ?? "自定义";
  settings.powerSave = settings.preset === "静默省电";
  settings.rowIcons = selectedCommands(Array.isArray(settings.rowIcons) ? settings.rowIcons : defaultIcons, iconChoices, 3);
  settings.menuActions = selectedCommands(Array.isArray(settings.menuActions) ? settings.menuActions : menuDefaults, menuChoices);
  const saved = Array.isArray(settings.menuLayout) ? settings.menuLayout : menuChoices;
  const layout = selectedCommands([...saved, ...menuChoices], menuChoices);
  const icons = settings.rowIcons, menu = settings.menuActions.filter(id => !icons.includes(id));
  let nextIcon = 0, nextMenu = 0;
  settings.menuLayout = layout.map(id => icons.includes(id) ? icons[nextIcon++] : menu.includes(id) ? menu[nextMenu++] : id);
  settings.menuActions = settings.menuLayout.filter(id => settings.menuActions.includes(id));
  return settings;
}
export function settingsStore(storage) {
  const read = () => {
    const stored = loadValue(storage, storageKey, null);
    const { turnProgress, hideLocalMachine, ...saved } = stored ?? {};
    const preset = presets[saved.preset] ?? presets["完整增强"];
    const result = { ...preset, quotaMode: "remaining", quotaWindow: "primary", externalBrowser: true, showQuotaResetTimes: true, replyUsage: false, lang: "auto",
      turnFold: false, autoHistory: false, projectHeaderHighlight: false,
      scheduledArchiveGuard: false, multiEnvSupport: false, ...appearanceDefaults,
      rowIcons: defaultIcons, menuActions: menuDefaults, menuLayout: null };
    for (const key of [...Object.keys(result), "preset"]) if (Object.hasOwn(saved, key)) result[key] = saved[key];
    if (!Object.hasOwn(saved, "rowStripe") && typeof saved.status === "boolean") result.rowStripe = saved.status;
    if (Object.hasOwn(presets, saved.preset)) result.composerSubtasks = preset.composerSubtasks;
    if (!Array.isArray(saved.menuActions) && Array.isArray(saved.nativeShortcuts)) result.menuActions = [...extensionChoices, ...saved.nativeShortcuts];
    if (stored && !Object.hasOwn(saved, "idleTime")) {
      result.idleTime = saved.duration === true ? "duration" : saved.hideNativeTimestamp === true ? "hidden" : "relative";
    }
    if (stored && !Object.hasOwn(saved, "rowIcons")) {
      result.rowIcons = defaultIcons.filter(id => (id !== "archive" || saved.rowArchive !== false) && (id !== "unread" || saved.rowUnread !== false));
      if (saved.actions === false && !Object.hasOwn(saved, "extendMenu")) { result.extendMenu = false; result.order = false; }
    }
    normalizeChoices(result);
    if (["mutedSchedules", "relationPlacement", "exportMarkdown", "rowArchive", "rowUnread", "subagentExpand", "fiveBudget", "weekBudget", "tpm", "inbox"].some(key => Object.hasOwn(saved, key))) {
      storage.setItem(storageKey, JSON.stringify(result));
    } else if (turnProgress !== undefined || hideLocalMachine !== undefined) {
      storage.setItem(storageKey, JSON.stringify(saved));
    }
    return withIdleFlags(result);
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
    preset(name) { if (Object.hasOwn(presets, name)) set(presets[name]); },
    label: () => value.preset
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
const tabs = ["输入框", "会话栏", "套餐配额", "用量统计", "本机连接", "隐私与维护"];
const statsTab = tabs.indexOf("用量统计"), connectionTab = tabs.indexOf("本机连接"), privacyTab = tabs.indexOf("隐私与维护");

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
  externalBrowser: "右击消息中的 HTML 文件或右栏的网页、HTML 标签，可用系统默认浏览器打开。",
  hud: "在模型选择器旁查看当前会话的用量。", quota: "跟随当前账号与模型，显示套餐的可用额度。", context: "圆环表示本轮上下文已占用的比例。",
  tps: "输入框显示当前速率，点开明细可看均值。", cache: "显示累计输入中从缓存读取的比例。",
  turnFold: "当 T3 没有整轮折叠按钮时，可手动收起该回合的过程。",
  autoHistory: "打开会话后自动逐页加载早期轮次。较长的会话可能需要一些时间。",
  replyUsage: "点击原生时间旁的用量，查看本轮主模型的回执。",
  sideUsage: "在右栏显示当前侧聊或子任务的上下文、账号额度和缓存命中率。",
  subagents: "从父会话查看委派任务的结果、聊天分支与侧聊。",
  subtaskStripe: "标出待审批、运行中和有未读结果的子任务。",
  subtaskTint: "沿子任务行显示渐变，可与亮条同时开启。",
  sideChatUnread: "侧聊有新回复时显示圆点，读到该回复后消失。",
  sideChatColors: "侧聊与分支有状态时，沿用子任务的底色和亮条设置。",
  composerSubtasks: "有子任务时，最多预览两条待处理或运行中的任务，其余收起。",
  status: "用淡色背景区分运行、等待和完成的会话。",
  rowStripe: "沿会话行左侧显示状态色条。",
  projectHeaderHighlight: "为项目名添加底色。收起时颜色更淡。",
  extendMenu: "保留 T3 全部菜单项，并在末尾加入适用于这条会话的 IrisRail 操作。",
  order: "拖动左侧短条或按 Alt＋↑ / ↓ 可调整组内顺序。在配对桌面版，可拖到置顶区，或拖回原项目取消置顶。展开的子任务和侧聊随会话一起移动。",
  scheduledArchiveGuard: "归档绑定了定时任务的会话前弹窗确认，提醒归档会阻断定时投递，建议改用暂缓。",
  multiEnvSupport: "为跨环境子任务与关联聊天显示所属环境标签，并在切换到远端环境时回退显示该环境的官方限额。",
  notify: "窗口在后台时，提醒审批、提问、失败和普通会话完成。定时任务成功完成时保持静默。"
};
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "已停用",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示",
  proxy: "自定义网关", unverified: "等待账号设置", unauthenticated: "未登录", interactionRequired: "需登录验证",
  idle: "等待读取", loading: "正在读取", pendingVerification: "额度待确认", reconnecting: "正在重连本机 T3",
  pairingRequired: "此 T3 环境需要配对", externalUsage: "请查看官方用量", noSource: "当前来源未提供额度",
  needsUsageAccess: "请在 T3 设置 → 智能体提供方 → 用量访问中允许此实例读取用量。" };

export const proxyQuotaNote = "通过代理网关接入，不计入官方订阅限额";
export function quotaStatusText(status) { return stateText[status] ?? stateText.noSource; }

function settingsCard(document, store, actions, prefix, foreground) {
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
  const preset = element(document, "label", "ir-preset");
  const presetField = element(document, "span", "ir-preset-field"), currentPreset = element(document, "span");
  currentPreset.setAttribute("aria-hidden", "true");
  const selectPreset = element(document, "select");
  selectPreset.setAttribute("aria-label", "场景预设");
  for (const [name, hint] of Object.entries(presetHints)) {
    const option = element(document, "option", "", `${name} · ${hint}`);
    option.value = name; selectPreset.append(option);
  }
  const custom = element(document, "option", "", "自定义");
  custom.value = "自定义"; custom.disabled = true; selectPreset.append(custom);
  selectPreset.addEventListener("change", () => store.preset(selectPreset.value));
  const arrow = icon(document, "chevron"); arrow.setAttribute("aria-hidden", "true");
  presetField.append(currentPreset, arrow, selectPreset);
  preset.append(element(document, "span", "", "场景预设"), presetField);
  const use = (key, value) => store.set({ [key]: value });
  const panels = tabs.map((tab, index) => {
    const panel = element(document, "div", "ir-group");
    panel.classList.add("ir-settings-page");
    if (prefix === "ir-modal") panel.tabIndex = -1;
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
    if (index === statsTab) top.insertBefore(preset, language.group);
    else if (preset.parentElement === top) body.prepend(preset);
    tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; });
    sync();
  }
  const syncers = [];
  function settingRow(parent, label, hint, widget) {
    const line = element(document, "div", "ir-setting-row");
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", label), element(document, "span", "ir-setting-hint", hint));
    line.append(copy, widget); parent.append(line);
    return line;
  }
  function feature(parent, key, label = featureLabels[key]) {
    const toggle = control(document, "", label, () => {
      const value = !store.get()[key];
      use(key, value);
      if (key === "notify" && value) actions.enableNotifications();
    });
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.dataset.setting = key;
    toggle.append(element(document, "span")); settingRow(parent, label, hints[key], toggle);
    syncers.push(flags => toggle.setAttribute("aria-checked", String(flags[key])));
    return toggle;
  }
  function section(panel, title) {
    const group = element(document, "section", "ir-setting-section");
    group.setAttribute("aria-label", title);
    panel.append(element(document, "h3", "ir-section-title", title), group);
    return group;
  }
  const mainInput = section(panels[0], "主输入框");
  for (const key of ["hud", "context", "quota", "cache", "tps"]) feature(mainInput, key);
  feature(section(panels[0], "回答下方"), "replyUsage", "显示本轮 token 用量");
  const turnDetails = section(panels[0], "会话过程");
  feature(turnDetails, "turnFold", "允许折叠失败或停止的回合");
  feature(turnDetails, "autoHistory", "自动加载更早的轮次");
  if (actions.status().desktopWindow) feature(section(panels[0], "HTML 文件与浏览器标签"), "externalBrowser", "在系统浏览器中打开");
  feature(section(panels[0], "输入框上方"), "composerSubtasks");
  const sideUsageToggle = feature(section(panels[0], "右栏输入框"), "sideUsage");
  function focusSideUsage() {
    select(0);
    sideUsageToggle.focus({ preventScroll: true });
    sideUsageToggle.closest(".ir-setting-row").scrollIntoView({ block: "nearest" });
  }
  const appearance = section(panels[1], "会话行");
  for (const key of ["rowStripe", "status"]) {
    feature(appearance, key);
    appearanceControl(appearance, key, store, actions.previewAppearance, syncers);
  }
  feature(appearance, "order", "拖动调整顺序");
  feature(appearance, "projectHeaderHighlight", "突出显示项目标题");
  appearanceControl(appearance, "projectHeaderHighlight", store, actions.previewAppearance, syncers);
  const rowActions = section(panels[1], "行尾与右键");
  const rowMode = choiceGroup(document, "行尾入口", [[false, "隐藏"], [true, "图标＋⋯"]], value => use("actions", value));
  settingRow(rowActions, "行尾入口", "指向或聚焦会话时显示快捷操作。", rowMode.group);
  const sub = element(document, "div", "ir-sub-settings");
  rowActions.append(sub);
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
      menuActions: ordered.filter(id => flags.menuActions.includes(id)) });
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
    rowMode.sync(flags.actions); sub.hidden = !flags.actions; picker.sync(scope);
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
  feature(rowActions, "extendMenu", "追加 IrisRail 操作");
  feature(rowActions, "scheduledArchiveGuard", "归档定时任务前提醒");
  const related = section(panels[1], "子任务与关联聊天");
  related.classList.add("ir-related-settings");
  feature(related, "subagents");
  for (const key of ["subtaskStripe", "subtaskTint"]) {
    feature(related, key);
    appearanceControl(related, key, store, actions.previewAppearance, syncers);
  }
  const sideColorRow = feature(related, "sideChatColors", "侧聊与分支也显示状态色").closest(".ir-setting-row");
  syncers.push(flags => {
    sideColorRow.hidden = !flags.subagents || (!flags.subtaskTint && !flags.subtaskStripe);
  });
  feature(related, "sideChatUnread");
  const multiEnv = section(panels[1], "多环境");
  feature(multiEnv, "multiEnvSupport", "多环境侧栏标签与远端额度");
  const notifications = section(panels[1], "通知");
  feature(notifications, "notify");
  const idleTime = choiceGroup(document, "静息会话时间", [
    ["duration", "上次运行总耗时"], ["relative", "默认相对时间"], ["hidden", "隐藏"]
  ], value => use("idleTime", value));
  settingRow(appearance, "静息会话时间", "T3 继续显示运行中计时与未读徽章。", idleTime.group);
  syncers.push(flags => idleTime.sync(flags.idleTime));
  const mode = choiceGroup(document, "百分比显示方式", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  const display = element(document, "div", "ir-setting-section");
  settingRow(display, "百分比显示方式", "用于账号总览、输入框底栏和用量明细。", mode.group);
  syncers.push(flags => mode.sync(flags.quotaMode));
  const windows = choiceGroup(document, "底栏限额周期", [["both", "5h + 周"], ["primary", "仅周限额"],
    ["urgent", "自动预警"]], value => use("quotaWindow", value));
  settingRow(display, "底栏限额周期", "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。", windows.group);
  syncers.push(flags => { windows.sync(flags.quotaWindow); language.sync(flags.lang); });
  const quota = quotaSettings(document, panels[2], actions, display, quotaStatusText, {
    openConnection: () => select(connectionTab),
    setResetTimes: showQuotaResetTimes => store.set({ showQuotaResetTimes })
  });
  const statsButton = tabBar.buttons[statsTab];
  statsButton.translate = false;
  const syncUsage = usageStats(document, panels[statsTab], {
    ...actions.usage,
    inspect(options) {
      actions.usage.inspect({ ...options, settingsCard:card });
    }
  });
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const connectionTitle = el("strong", "ir-service-state"), connectionHint = el("span", "ir-setting-hint");
  const connectionCopy = el("div", "ir-setting-copy"), connectionRow = el("div", "ir-setting-row");
  const install = el("div", "ir-enable-steps");
  install.append(el("p", "ir-setting-hint", "在这台 Mac 的 IrisRail 项目目录运行以下命令。若 T3 提示重新打开，请先保存工作。"),
    el("code", "", "node bin/irisrail.mjs enable"));
  install.hidden = true;
  const message = element(document, "output", "ir-feedback"); message.setAttribute("aria-live", "polite");
  let pairing = false;
  const pair = control(document, "连接本机 T3", "连接本机 T3", async () => {
    if (!actions.hostConnected()) { install.hidden = !install.hidden; return; }
    pairing = pair.disabled = true;
    sync();
    try { await actions.pair(); message.textContent = "已完成本机配对"; } catch (error) { message.textContent = error.message; }
    finally { pairing = false; sync(); }
  });
  connectionCopy.append(connectionTitle, connectionHint); connectionRow.append(connectionCopy, pair);
  const connectionBox = el("div", "ir-setting-section"); connectionBox.append(connectionRow, install, message);
  const diagnostics = el("section", "ir-pairing"), fields = el("dl");
  diagnostics.append(el("h3", "ir-section-title", "连接诊断"), fields);
  const diagnosticValues = ["IrisRail 本机服务", "T3 桌面窗口", "IrisRail 的本机配对", "T3 网络直连范围"].map(label => {
    const field = el("div", "ir-audit-field"), value = el("dd", "ir-audit-value");
    field.append(el("dt", "", label), value); fields.append(field); return value;
  });
  const networkHint = el("dd", "ir-setting-hint"); fields.lastChild.append(networkHint);
  panels[connectionTab].classList.add("ir-connection");
  panels[connectionTab].append(el("h3", "ir-section-title", "本机连接"), connectionBox, diagnostics);
  const activation = activationControl(document, true, actions.setActivation);
  panels[connectionTab].append(activation);
  const privacyState = el("div", "ir-setting-section"), privacyControls = el("div", "ir-setting-section");
  const privacyReason = el("span", "ir-setting-label"), privacyHint = el("span", "ir-setting-hint"), privacyCopy = el("div", "ir-setting-copy");
  const privacyAction = control(document, "查看本机连接", "查看本机连接", () => select(connectionTab));
  privacyCopy.append(privacyReason, privacyHint);
  const privacyRow = el("div", "ir-setting-row"); privacyRow.append(privacyCopy, privacyAction); privacyState.append(privacyRow);
  const storageHeading = el("h3", "ir-section-title", "本机存储"), storagePanel = el("div", "ir-setting-section");
  panels[privacyTab].append(el("h3", "ir-section-title", "隐私与维护"), privacyState, privacyControls, storageHeading, storagePanel);
  const updates = updateSettings(document, panels[privacyTab], prefix, actions.pluginUpdates, () => store.get().lang);
  const grants = el("span", "ir-grant-count");
  const access = control(document, "在 T3 查看授权", "在 T3 查看授权", async () => {
    const dialog = card.closest("dialog[open]");
    try { await actions.openAccess(); dialog?.close(); }
    catch { actions.notify("未能打开 T3 的授权列表", null, dialog); }
  });
  const grantRow = settingRow(privacyControls, "外部访问授权", "", access);
  grantRow.querySelector(".ir-setting-label").append(grants);
  const grantHint = grantRow.querySelector(".ir-setting-hint");
  const diskStatus = element(document, "small", "ir-note");
  const hostMessage = el("div", "ir-host-callout"), hostText = el("output");
  hostText.setAttribute("aria-live", "polite");
  const retryHost = control(document, "重新读取", "重新读取本机设置", () => inspectHost());
  hostMessage.append(hostText, retryHost);
  hostMessage.hidden = true;
  let host, hostBusy = false, cleaning = false, connected, inspected, networkOnly, epoch = 0, networkRequest;
  const mb = size => (size / 1048576).toFixed(1) + " MB";
  function showHostMessage(row, message, tone, retry = false) {
    row.append(hostMessage);
    hostMessage.hidden = false;
    hostMessage.dataset.tone = tone;
    hostText.textContent = message;
    retryHost.hidden = !retry;
  }
  function cleanupMessage({ removed, removedThreads, releasedBytes, deferredCompaction, compactionFailed }) {
    const space = releasedBytes < 1024 ? `${releasedBytes} B` : releasedBytes < 1048576 ? `${(releasedBytes / 1024).toFixed(1)} KB` : mb(releasedBytes);
    const reclaimed = `已回收 ${space}`;
    if (deferredCompaction || compactionFailed) {
      const warning = deferredCompaction ? "数据库正忙，请在空闲时再次压缩回收空间。" : "数据库压缩失败，请重试。";
      const cleared = removed ? `已清除 ${removed} 条已删会话残留记录。` : "";
      return [`${cleared}${warning} ${reclaimed}`, "warning"];
    }
    if (removed) return [`✓ 清理完成：已清除 ${removedThreads} 个已删会话的 ${removed} 条明细，释放 ${space}`, "success"];
    if (host.deletedThreads) return [`仍有已删会话正在运行，待会话结束后可清理其残留。 ${reclaimed}`, "warning"];
    return [`✓ ${reclaimed}`, "success"];
  }
  async function inspectHost(body, feedbackRow = grantRow) {
    if (hostBusy || !actions.hostConnected()) return;
    hostBusy = true;
    const revision = epoch;
    cleaning = body?.clean === true;
    if (cleaning) showHostMessage(feedbackRow, "正在安全备份数据库并清理软删除残留，请稍候…", "busy");
    else hostMessage.hidden = true;
    sync();
    try {
      const result = await actions.hostPrivacy(body);
      if (revision !== epoch) return;
      host = result;
      if (cleaning) {
        const [message, tone] = cleanupMessage(host.cleanup);
        showHostMessage(feedbackRow, message, tone);
        actions.notify(message, null, card.closest("dialog[open]"));
      }
    } catch (error) {
      if (revision !== epoch) return;
      if (!body) host = null;
      const message = cleaning ? "清理未完成，请重试。" : error.code === "host_settings_changed"
        ? "宿主设置刚刚发生变化，请重试" : "宿主状态暂不可用";
      showHostMessage(feedbackRow, message, "warning", !cleaning);
      if (cleaning) actions.notify(message, null, card.closest("dialog[open]"));
    } finally { if (revision === epoch) { hostBusy = cleaning = false; sync(); } }
  }
  const telemetryLabel = "拦截 T3 遥测上报";
  const telemetry = control(document, "", telemetryLabel, () => inspectHost({ blockTelemetry: !host.blockTelemetry }, telemetryRow));
  telemetry.className = "ir-switch"; telemetry.setAttribute("role", "switch");
  telemetry.append(element(document, "span"));
  const telemetryRow = settingRow(privacyControls, telemetryLabel, "拦截已接入窗口的 T3 遥测，并为后续启动关闭遥测。模型请求仍发往所选提供方。", telemetry);
  syncers.push(() => {
    telemetry.disabled = hostBusy || !actions.hostConnected() || !host;
    telemetry.setAttribute("aria-checked", String(host?.blockTelemetry === true));
  });
  const cleanLabel = "立即清理并压缩", busyLabel = "正在备份并清理…";
  const clean = control(document, "", cleanLabel, () => inspectHost({ clean: true }, cleanRow));
  const cleanText = element(document, "span", "", cleanLabel), spinner = icon(document, "refresh");
  spinner.setAttribute("hidden", "");
  clean.removeAttribute("title");
  clean.append(spinner, cleanText);
  const maintenance = element(document, "div", "ir-host-maintenance");
  maintenance.append(clean, diskStatus);
  const cleanRow = settingRow(storagePanel, "清理已删会话残留", "先备份，再清理已删除且已停止运行的会话明细，最后压缩数据库。", maintenance);
  function syncHostControls() {
    const next = actions.hostConnected();
    if (connected !== next) {
      connected = next; epoch++; host = networkOnly = networkRequest = inspected = null;
      hostBusy = cleaning = false; hostMessage.hidden = true; message.textContent = "";
    }
    const count = host?.externalPairs;
    grants.textContent = count == null ? hostBusy ? "正在读取…" : "暂时无法读取" : count ? `${count} 条有效授权` : "未发现有效记录";
    grantHint.textContent = count == null ? "可在 T3 查看客户端及其权限。" : count ?
      "这些客户端仍可按已授予的权限连接，例如查看对话。可在 T3 核对或撤销。" : "仅统计 T3 记为网络地址的有效授权。完整列表可在 T3 查看。";
    grants.title = "按有效授权记录计数。同一设备可有多条记录，也可能离线。";
    clean.disabled = hostBusy || !connected || host?.deletedThreads == null;
    clean.setAttribute("aria-busy", String(cleaning));
    clean.setAttribute("aria-label", cleaning ? busyLabel : cleanLabel);
    cleanText.textContent = cleaning ? busyLabel : cleanLabel;
    spinner.toggleAttribute("hidden", !cleaning);
    diskStatus.textContent = [host?.databaseBytes == null ? "" : `数据库占用 ${mb(host.databaseBytes)}`,
      host?.deletedThreads == null ? "" : `${host.deletedThreads} 个待清理会话`].filter(Boolean).join(" · ");
  }
  body.append(preset, tabBar.group, ...panels); card.append(top, body);
  function sync() {
    const flags = store.get(), status = actions.status();
    const visible = !document.hidden && card.isConnected && foreground();
    if (currentPreset.dataset.value !== flags.preset) {
      currentPreset.dataset.value = flags.preset;
      currentPreset.textContent = flags.preset;
      selectPreset.value = flags.preset;
      custom.hidden = flags.preset !== custom.value;
    }
    for (const callback of syncers) callback(flags);
    const usageLanguage = actions.usage.lang(), statsName = usageLanguage === "en" ? "Usage statistics" : "用量统计";
    if (statsButton.textContent !== statsName) { statsButton.textContent = statsButton.title = statsName; statsButton.setAttribute("aria-label", statsName); }
    syncUsage(visible && !panels[statsTab].hidden, usageLanguage);
    quota(flags, visible && !panels[2].hidden);
    if (!visible || (panels[connectionTab].hidden && panels[privacyTab].hidden)) { inspected = null; return; }
    if (!panels[privacyTab].hidden) updates.sync();
    syncHostControls();
    const web = !status.desktopWindow, online = status.daemon === "ready", paired = online && status.connection === "connected";
    activation.hidden = web || !online || typeof status.enabled !== "boolean";
    const connecting = pairing || status.daemon === "waiting" || (online && status.connection === "connecting");
    const title = web ? "正在使用浏览器版" : paired ? "已连接本机 T3" : connecting ? "正在连接本机 T3…" :
      online ? "本机 T3 环境待配对" : "本机服务未启动";
    connectionTitle.textContent = title; connectionTitle.dataset.state = paired || web ? "connected" : connecting ? "connecting" : "disconnected";
    connectionHint.textContent = web ? "额度由当前 T3 站点提供。读取这台 Mac 的订阅需在桌面版启用 IrisRail。" :
      paired ? "可读取本机账号额度，并向 T3 同步归档、标为未读等会话操作。" :
      connecting ? "桌面版正在尝试连接本机环境。" : online ? "本机服务已就绪，配对后即可读取这个环境的账号额度。" : "启动 IrisRail 本机服务后即可连接桌面 T3。";
    pair.hidden = web || connecting || paired;
    const label = online ? "连接本机 T3" : "查看启用步骤";
    pair.textContent = label; pair.title = label; pair.setAttribute("aria-label", label);
    pair.disabled = pairing; if (online || web) install.hidden = true;
    diagnostics.hidden = web;
    const network = paired ? networkOnly : null;
    const values = [online ? "运行中" : connecting ? "待检测" : "未启动", online ? status.desktop === "connected" ? "已接入" : stateText[status.desktop] ?? "待检测" : "待检测",
      paired ? "已配对" : connecting ? "连接中" : online ? "待配对" : "待检测", network == null ? "待检测" : network ? "仅本机地址" : "包含网络地址"];
    diagnosticValues.forEach((node, index) => { node.textContent = values[index]; });
    networkHint.textContent = network == null ? "等待读取本机 T3 的监听信息。" : network ? "T3 仅在本机地址监听。" :
      "同一网络上的设备可以尝试连接。能否连通取决于网络和防火墙，读取会话仍需相应权限。";
    privacyState.hidden = online; privacyControls.hidden = storagePanel.hidden = storageHeading.hidden = !online;
    privacyReason.textContent = web ? "本机维护由桌面版提供" : connecting ? "正在连接本机服务…" : "本机服务未启动";
    privacyHint.textContent = web ? "请在 macOS 桌面版查看访问授权、遥测和本机存储。" : "启动本机服务后可查看访问授权并维护本机存储。";
    privacyAction.hidden = web;
    const inspect = visible && online && (!panels[privacyTab].hidden ? "privacy" : !panels[connectionTab].hidden && paired ?
      `network:${status.environmentId}:${status.connectionGeneration}` : null);
    if (inspect !== inspected) {
      inspected = inspect;
      if (inspect === "privacy") void inspectHost();
      else if (inspect) {
        networkOnly = null;
        const work = actions.hostNetwork(); networkRequest = work;
        void work.then(value => { if (networkRequest === work) networkOnly = value.loopbackOnly; }, () => {}).finally(() => {
          if (networkRequest === work) { networkRequest = null; sync(); }
        });
      }
    }
  }
  select(0);
  return { card, sync, select, cancelPick, focusSideUsage, focusUpdates: updates.focus };
}

export function createSettings(document, store, actions) {
  const embed = shadowHost(document, "settings"), overlay = shadowHost(document, "modal");
  const dialog = element(document, "dialog", "ir-modal");
  const inline = settingsCard(document, store, actions, "ir-inline", () => !dialog.open);
  embed.shadow.append(inline.card);
  dialog.setAttribute("aria-label", "IrisRail 设置");
  const modal = settingsCard(document, store, actions, "ir-modal", () => dialog.open);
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
  dialog.addEventListener("close", () => {
    modal.cancelPick(); sync();
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  });
  function sync() { inline.sync(); modal.sync(); }
  return { sync, mount(page) {
    const column = appearanceColumn(page);
    if (column && column.lastElementChild !== embed.host) {
      column.append(embed.host);
      translateSurface(document, embed.shadow);
      inline.sync();
    }
    else if (!column && embed.host.isConnected) { inline.cancelPick(); embed.host.remove(); inline.sync(); }
  }, showConnection(surface) {
    if (surface === "modal") this.open(null, "本机连接");
    else inline.select(connectionTab);
  }, resumeUpdate({ surface, target }) {
    if (surface === "settings" && embed.host.isConnected) { inline.select(privacyTab); inline.focusUpdates(target); }
    if (surface === "modal") { this.open(null, "updates"); modal.focusUpdates(target); }
  }, open(button, tab) {
    trigger = button;
    if (tab && tab !== "sideUsage") modal.select(tabs.indexOf(tab === "updates" ? "隐私与维护" : tab));
    if (!dialog.open) dialog.showModal();
    sync();
    if (tab === "sideUsage") modal.focusSideUsage();
    else if (tab === "updates") modal.focusUpdates(); else close.focus();
  },
  close() { if (dialog.open) dialog.close(); },
  dispose() { inline.cancelPick(); modal.cancelPick(); if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); sync(); } };
}
