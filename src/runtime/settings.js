import { element, control, icon, iconButton, shadowHost, featureLabels, rowActionLabels, loadValue } from "./controls.js";
import { translateSurface } from "./i18n.js";
import { version } from "../version.mjs";

const storageKey = "irisrail.settings.v1";
const rowActionDefaults = { order: true, rowArchive: true, rowUnread: true, exportMarkdown: false };
const basic = { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, true])), ...rowActionDefaults, notify: false };
const withIdleFlags = flags => ({ ...flags, duration: flags.idleTime === "duration", hideNativeTimestamp: flags.idleTime === "hidden" });
const presets = {
  "完整增强": { ...basic, idleTime: "duration", powerSave: false },
  "专注极简": { ...basic, actions: false, order: false, idleTime: "relative", cache: false, tps: false, powerSave: false },
  "静默省电": { ...Object.fromEntries(Object.keys(featureLabels).map(key => [key, false])),
    ...rowActionDefaults, order: false, idleTime: "relative", powerSave: true }
};
export function settingsStore(storage) {
  const read = () => {
    const stored = loadValue(storage, storageKey, null), saved = stored ?? {};
    const preset = presets[saved.preset] ?? presets["完整增强"];
    const result = { ...preset, quotaMode: "remaining", quotaWindow: "primary", lang: "auto", subagentExpand: "running" };
    for (const key of [...Object.keys(result), "preset"]) if (Object.hasOwn(saved, key)) result[key] = saved[key];
    if (stored && !Object.hasOwn(saved, "idleTime")) {
      result.idleTime = saved.duration === true ? "duration" : saved.hideNativeTimestamp === true ? "hidden" : "relative";
    }
    const legacyExport = stored && !Object.hasOwn(saved, "rowArchive") && saved.exportMarkdown === true;
    if (legacyExport) result.exportMarkdown = false;
    if (legacyExport || ["fiveBudget", "weekBudget", "tpm", "inbox"].some(key => Object.hasOwn(saved, key))) {
      storage.setItem(storageKey, JSON.stringify(result));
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
    const { duration: derivedDuration, hideNativeTimestamp: derivedHidden, ...saved } = withIdleFlags(next);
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
const tabs = ["输入框底部", "会话侧栏", "套餐配额", "本机连接", "隐私与宿主"];
const hints = {
  hud: "在模型选择器旁查看当前会话的用量。", quota: "跟随当前账号与模型，显示套餐的可用额度。", context: "圆环表示本轮上下文已占用的比例。",
  tps: "显示每秒输出的 token 数，流式估算带有 ≈。", cache: "显示累计输入中从缓存读取的比例。",
  subagents: "在父会话旁收起显示正式委派的子任务，点击默认在右侧分栏查看。",
  status: "用每行左侧的颜色区分运行、等待和完成。",
  actions: "指向或聚焦会话时在右侧显示 ⋯ 按钮，展开可执行勾选的会话操作。",
  order: "显示拖动手柄，支持在分区内手动排序。",
  rowArchive: "在 ⋯ 菜单中显示归档按钮。",
  rowUnread: "在 ⋯ 和原生右键菜单中显示标为未读操作。",
  exportMarkdown: "在 ⋯ 和原生右键菜单中显示 Markdown 下载操作。",
  notify: "窗口在后台时，会话需要审批、提问回复或刚完成时发送系统通知。",
  hideLocalMachine: "收起本机会话的设备图标与名称，远端设备名照常显示。"
};
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "未配置",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示",
  proxy: "自定义网关", unverified: "等待账号设置", unauthenticated: "未登录", interactionRequired: "需登录验证",
  idle: "等待读取", loading: "正在读取", externalUsage: "请查看官方用量", noSource: "当前来源未提供额度" };

export const proxyQuotaNote = "通过代理网关接入，不计入官方订阅限额";
export function quotaStatusText(status) { return stateText[status] ?? stateText.noSource; }

function settingsCard(document, store, actions, prefix) {
  const card = element(document, "section", "ir-settings"), body = element(document, "div", "ir-settings-body");
  const head = control(document, "", "展开或折叠 IrisRail 设置", () => { body.hidden = !body.hidden; head.setAttribute("aria-expanded", String(!body.hidden)); });
  head.className = "ir-settings-head";
  const summary = element(document, "span", "ir-preset-name");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"), element(document, "span", "ir-version", `v${version}`), summary, icon(document, "chevron"));
  const language = choiceGroup(document, "语言", [["auto", "Auto"], ["zh", "中文"], ["en", "EN"]], lang => store.set({ lang }));
  const top = element(document, "header", "ir-settings-top");
  top.append(head, language.group);
  head.setAttribute("aria-expanded", "true"); body.id = prefix + "-body"; head.setAttribute("aria-controls", body.id);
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
  const descriptions = ["选择要看的指标", "调整会话列表", "查看账号与限额", "连接桌面环境", "本机隐私与会话维护"];
  tabBar.buttons.forEach((button, index) => {
    button.id = `${prefix}-tab-${index}`; button.setAttribute("aria-controls", panels[index].id);
    const copy = element(document, "span", "ir-setting-copy");
    copy.append(element(document, "span", "ir-setting-label", tabs[index]), element(document, "small", "ir-setting-hint", descriptions[index]));
    button.replaceChildren(copy);
  });
  function select(index) {
    tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; });
    if (index === 4) void inspectHost();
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
  function feature(parent, key, label, nested = false) {
    const toggle = control(document, "", label, () => {
      const value = !store.get()[key];
      use(key, value);
      if (key === "notify" && value) actions.enableNotifications();
    });
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); settingRow(parent, label, hints[key], toggle);
    syncers.push(flags => {
      toggle.setAttribute("aria-checked", String(flags[key]));
      if (nested) toggle.disabled = !flags.actions;
    });
  }
  for (const [key, label] of Object.entries(featureLabels)) {
    const parent = panels[["hud", "quota", "context", "tps", "cache"].includes(key) ? 0 : 1];
    feature(parent, key, label);
    if (key === "actions") {
      const sub = element(document, "div", "ir-sub-settings");
      parent.append(sub);
      for (const [name, text] of Object.entries(rowActionLabels)) feature(sub, name, text, true);
      syncers.push(flags => { sub.dataset.enabled = String(!!flags.actions); });
    }
  }
  const idleTime = choiceGroup(document, "静息会话时间", [
    ["duration", "上次运行总耗时"], ["relative", "默认相对时间"], ["hidden", "隐藏"]
  ], value => use("idleTime", value));
  row(1, "静息会话时间", "运行中计时与未读徽章始终由 T3 显示；子任务抽屉内始终显示各子任务耗时。", idleTime.group);
  syncers.push(flags => idleTime.sync(flags.idleTime));
  const mode = choiceGroup(document, "百分比显示方式", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  row(2, "百分比显示方式", "同时应用到底栏和明细。", mode.group); syncers.push(flags => mode.sync(flags.quotaMode));
  const expand = choiceGroup(document, "子任务展开方式", [["running", "运行中自动预览"], ["manual", "始终手动展开"]], value => use("subagentExpand", value));
  row(1, "子任务展开方式", "有活跃子任务时预览最新一条。", expand.group);
  const windows = choiceGroup(document, "底栏限额周期", [["both", "5h + 周"], ["primary", "仅周限额"],
    ["urgent", "自动预警"]], value => use("quotaWindow", value));
  row(2, "底栏限额周期", "仅周限额无周窗口时显示 5h。自动预警显示剩余更少的窗口。", windows.group);
  syncers.push(flags => { windows.sync(flags.quotaWindow); expand.sync(flags.subagentExpand); language.sync(flags.lang); });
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
  const hostStatus = element(document, "span", "ir-service-state");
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
  row(4, "连接安全", "检查监听地址、外部中继开关和活跃的非本机配对。", hostStatus);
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
    const status = !connected ? "需要连接 IrisRail 本机守护" : !host ? "等待数据" :
      [host.loopbackOnly === true ? "仅本机回环" : host.loopbackOnly === false ? "存在非回环监听" : "监听地址待核实",
        host.linkedEnvironmentsEnabled ? "外部中继已开启" : "未开启外部中继",
        host.externalPairs == null ? "配对状态待核实" : host.externalPairs ? `${host.externalPairs} 个活跃外部配对` : "无活跃外部配对"].join(" · ");
    hostStatus.textContent = status;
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
    summary.textContent = store.label(); preset.sync(store.label());
    for (const callback of syncers) callback(flags);
    const states = [status.daemon, status.desktop, status.connection, status.source?.state ?? "disabled"];
    states.forEach((value, index) => { statusNodes[index].textContent = stateText[value] ?? "等待数据"; statusNodes[index].dataset.state = value; });
    if (status.source?.origin) statusNodes[3].textContent += ` · ${status.source.origin}`;
    pair.disabled = pairing || status.daemon !== "ready";
    save.disabled = status.daemon !== "ready";
  }
  sync();
  return { card, sync, inspect: () => { if (!panels[4].hidden) void inspectHost(); } };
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
  dialog.addEventListener("close", () => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  function sync() { inline.sync(); modal.sync(); }
  return { sync, mount(page) {
    const route = page.location.hash.startsWith("#/") ? page.location.hash.slice(1).split(/[?#]/)[0] : page.location.pathname;
    const column = /^\/settings\/appearance\/?$/.test(route) && document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement;
    if (column && column.lastElementChild !== embed.host) {
      column.append(embed.host);
      translateSurface(document, embed.shadow);
    }
    else if (!column && embed.host.isConnected) embed.host.remove();
  }, open(button) { trigger = button; sync(); if (!dialog.open) { dialog.showModal(); modal.inspect(); } close.focus(); },
  dispose() { if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); } };
}
