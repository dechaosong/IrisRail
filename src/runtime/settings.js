import { element, control, icon, iconButton, shadowHost, featureLabels, loadValue } from "./controls.js";

const storageKey = "irisrail.settings.v1";
const basic = Object.fromEntries(Object.keys(featureLabels).map(key => [key, key !== "tpm"]));
const presets = {
  "完整增强": { ...basic, powerSave: false },
  "专注极简": { ...basic, actions: false, order: false, duration: false, cache: false, powerSave: false },
  "静默省电": { ...Object.fromEntries(Object.keys(basic).map(key => [key, false])), rail: true, powerSave: true }
};
const defaults = { ...presets["完整增强"], quotaMode: "remaining", fiveBudget: 0, weekBudget: 0 };
export function settingsStore(storage) {
  const read = () => ({ ...defaults, ...loadValue(storage, storageKey, {}) });
  let value = read();
  const listeners = new Set();
  function publish(next) { value = next; for (const callback of listeners) callback(value); }
  function set(patch) { const next = { ...read(), ...patch }; storage.setItem(storageKey, JSON.stringify(next)); publish(next); }
  return { get: () => value, set, reload: () => publish(read()), listen: callback => listeners.add(callback),
    preset(name) { set({ ...presets[name], preset: name }); },
    label() {
      if (value.preset === "自定义") return value.preset;
      return Object.keys(presets).find(name => Object.entries(presets[name]).every(([key, flag]) => value[key] === flag)) ?? "自定义";
    }
  };
}

function choiceGroup(document, label, options, choose, role = "radiogroup") {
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
const tabs = ["底栏仪表", "侧栏与排序", "额度与预算", "服务与连接"];
const stateText = { ready: "已就绪", connected: "已连接", connecting: "连接中", reconnect: "需重新连接", offline: "未启动",
  disconnected: "待连接", waiting: "等待窗口", "waiting-window": "等待主窗口", dock: "等待启用", disabled: "未配置",
  configured: "已配置", failed: "读取失败", unavailable: "暂不可用", "prompt-failed": "提示未显示" };

function settingsCard(document, store, actions, prefix) {
  const card = element(document, "section", "ir-settings"), body = element(document, "div", "ir-settings-body");
  const head = control(document, "", "展开或折叠 IrisRail 设置", () => { body.hidden = !body.hidden; head.setAttribute("aria-expanded", String(!body.hidden)); });
  head.className = "ir-settings-head";
  const summary = element(document, "span", "ir-preset-name");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"), element(document, "span", "ir-version", "v0.2.0"), summary, icon(document, "chevron"));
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
  tabBar.buttons.forEach((button, index) => { button.id = `${prefix}-tab-${index}`; button.setAttribute("aria-controls", panels[index].id); });
  function select(index) { tabBar.sync(index); panels.forEach((panel, position) => { panel.hidden = index !== position; }); }
  select(0);
  const syncers = [];
  function row(index, label, widget) {
    const line = element(document, "div", "ir-setting-row");
    line.append(element(document, "span", "ir-setting-label", label), widget); panels[index].append(line);
  }
  for (const key of ["hud", "context", "cache", "quota", "tpm", "status", "duration", "rail", "actions", "order"]) {
    const label = featureLabels[key];
    const toggle = control(document, "", label, () => use(key, !store.get()[key]));
    toggle.className = "ir-switch"; toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span")); row(["hud", "context", "cache", "quota", "tpm"].includes(key) ? 0 : 1, label, toggle);
    syncers.push(flags => toggle.setAttribute("aria-checked", String(flags[key])));
  }
  const mode = choiceGroup(document, "额度口径", [["remaining", "剩余百分比"], ["used", "已用百分比"]], value => use("quotaMode", value));
  row(2, "额度口径", mode.group); syncers.push(flags => mode.sync(flags.quotaMode));
  for (const [key, label] of [["fiveBudget", "5h 预算"], ["weekBudget", "周预算"]]) {
    const box = element(document, "div", "ir-budget"), input = element(document, "input");
    input.type = "number"; input.min = "1"; input.step = "1"; input.placeholder = "tokens"; input.setAttribute("aria-label", `${label}自定义 tokens`);
    const choices = [[0, "关闭"], [20000000, "20M"], [100000000, "100M"], [500000000, "500M"], [1000000000, "1B"], ["custom", "自定义"]];
    let editing = false;
    const group = choiceGroup(document, label, choices, value => {
      editing = value === "custom";
      if (!editing) { use(key, value); return; }
      input.hidden = false; group.sync("custom"); input.focus();
    });
    function commit() {
      if (!input.value) return;
      const value = input.valueAsNumber;
      if (!Number.isSafeInteger(value) || value <= 0) { input.reportValidity(); return; }
      editing = false; use(key, value);
    }
    input.addEventListener("change", commit);
    input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); commit(); } });
    box.append(group.group, input); row(2, label, box);
    syncers.push(flags => {
      const custom = editing || !choices.some(([value]) => value === flags[key]);
      group.sync(custom ? "custom" : flags[key]); input.hidden = !custom;
      if (!editing) input.value = custom ? String(flags[key]) : "";
    });
  }
  const url = element(document, "input");
  url.type = "url"; url.placeholder = "https://…"; url.setAttribute("aria-label", "自定义 HTTP 配额源 URL");
  const form = element(document, "form", "ir-source-form");
  const save = element(document, "button", "ir-button", "保存"); save.type = "submit";
  form.append(url, save); row(2, "HTTP 配额源", form);
  const result = element(document, "output", "ir-feedback"); result.setAttribute("aria-live", "polite");
  panels[2].append(result);
  form.addEventListener("submit", async event => {
    event.preventDefault(); save.disabled = true;
    try { await actions.source(url.value.trim()); url.value = ""; result.textContent = "已保存"; }
    catch (error) { result.textContent = error.message; } finally { save.disabled = false; }
  });
  const statusNodes = ["后台守护", "T3 主窗口", "环境连接", "配额源"].map(label => {
    const text = element(document, "span", "ir-service-state"); row(3, label, text); return text;
  });
  const message = element(document, "output", "ir-feedback"); message.setAttribute("aria-live", "polite");
  let pairing = false;
  const pair = control(document, "一键连接本机 T3 环境", "一键连接本机 T3 环境", async () => {
    pairing = pair.disabled = true;
    try { await actions.pair(); message.textContent = "已完成本机配对"; } catch (error) { message.textContent = error.message; }
    finally { pairing = false; sync(); }
  });
  pair.prepend(icon(document, "bolt")); pair.classList.add("ir-connect"); panels[3].append(pair, message);
  body.append(preset.group, tabBar.group, ...panels); card.append(head, body);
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
  return { card, sync };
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
    if (column && column.lastElementChild !== embed.host) column.append(embed.host);
    else if (!column && embed.host.isConnected) embed.host.remove();
  }, open(button) { trigger = button; sync(); if (!dialog.open) dialog.showModal(); close.focus(); },
  dispose() { if (dialog.open) dialog.close(); embed.host.remove(); overlay.host.remove(); } };
}
