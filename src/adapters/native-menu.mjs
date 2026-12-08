import { slots } from "./selectors.js";
import { rowMenuEvents } from "./host-menu.mjs";

const labels = {
  en: "Archive thread", zh: "归档会话", de: "Thread archivieren", es: "Archivar hilo", fr: "Archiver le fil",
  ja: "スレッドをアーカイブ", ko: "스레드 보관", pt: "Arquivar thread", ru: "Архивировать тред", sv: "Arkivera tråd"
};

export function archiveLabel(value) {
  return Object.values(labels).includes(value.trim());
}

const unreadLabels = new Set([
  "Mark unread", "标为未读", "Als ungelesen markieren", "Marcar como no leído", "Marquer comme non lu",
  "未読にする", "읽지 않음으로 표시", "Marcar como não lida", "Отметить непрочитанным", "Markera som oläst"
]);

export function unreadLabel(value) {
  return unreadLabels.has(value.trim());
}

export function paletteBinding(rules) {
  const bindings = (rules ?? []).filter(({ shortcut }) => shortcut?.key?.toLowerCase() === "k" &&
    !shortcut.shiftKey && !shortcut.altKey && (shortcut.modKey || shortcut.ctrlKey || shortcut.metaKey));
  return bindings.length > 0 && bindings.every(rule => rule.command === "commandPalette.toggle") ? bindings[0].shortcut : null;
}

function awaitControl(page, find, container) {
  const current = find();
  if (current) return Promise.resolve(current);
  return new Promise(resolve => {
    const observer = new page.MutationObserver(() => { const node = find(); if (node) finish(node); });
    const timer = page.setTimeout(() => finish(null), 650);
    function finish(node) { observer.disconnect(); page.clearTimeout(timer); resolve(node); }
    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["role", "data-context-menu", "aria-disabled", "data-disabled", "hidden"] });
  });
}

export async function nativeRowAction(page, button, matches, stillCurrent) {
  if (!button || !stillCurrent()) return false;
  const id = matches === archiveLabel ? "archive" : matches === unreadLabel ? "unread" : null;
  return runRowShortcut(page, button, id, button, matches, stillCurrent);
}

async function clickDomMenuItem(page, button, matches, stillCurrent) {
  // Electron's popup is outside the DOM. Replaying a right-click there would
  // leave the full native menu open with no way for the DOM fallback to select.
  const doc = page.document;
  if (page.location.protocol === "t3code:" || doc.documentElement.dataset.irisrailHostEnv) return false;
  const menuSelector = '[data-context-menu="true"][role="menu"]';
  const existing = new Set(doc.querySelectorAll(menuSelector));
  const rect = button.getBoundingClientRect();
  button.dispatchEvent(new page.MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 8
  }));
  const item = await awaitControl(page, () => {
    for (const menu of doc.querySelectorAll(menuSelector)) {
      if (existing.has(menu)) continue;
      const item = [...menu.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"], [data-disabled], :disabled)')]
        .find(entry => !entry.closest("[data-irisrail-menu]") && matches(entry.textContent));
      if (item) return item;
    }
  }, doc.body);
  if (!item) return false;
  // T3 enables its Web menu click handler on the first frame after mounting.
  await new Promise(resolve => page.requestAnimationFrame(resolve));
  if (!item.isConnected || !stillCurrent()) return false;
  item.click();
  return true;
}

const nativeShortcutText = {
  rename: /^(?:Rename(?: thread| conversation)?|重命名(?:会话)?)$/i,
  pin: /^(?:(?:Un)?pin(?: thread| conversation)?|(?:取消)?置顶(?:会话)?)$/i,
  copy: /^(?:Copy|复制)\s*[›▶]?$/i,
  snooze: /^(?:Snooze|Wake thread|暂缓|唤醒(?:会话)?)\s*[›▶]?$/i,
  settle: /^(?:(?:Un)?settle(?: thread)?|收尾(?:会话)?|取消收尾|重新打开(?:会话)?)$/i,
  "regenerate-title": /^(?:Regenerate title|重新生成标题)$/i,
  "filter-by-project": /^(?:Filter by project|按项目筛选)$/i,
  "project-settings": /^(?:Project settings|项目设置)$/i,
  delete: /^(?:Delete(?: thread| conversation)?|删除(?:会话)?)$/i
};

export function showRelationMenu(page, choices, position, source, signal, finish) {
  const { document } = page, requestId = page.crypto.randomUUID();
  function receive(event) {
    let result;
    try { result = JSON.parse(event.detail); } catch { return; }
    if (result?.requestId !== requestId) return;
    document.removeEventListener(rowMenuEvents.result, receive);
    finish(result);
  }
  document.addEventListener(rowMenuEvents.result, receive, { signal });
  return !document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
    cancelable: true, detail: JSON.stringify({ requestId, relation: true, choices, position, source })
  }));
}

export function showRowShortcuts(page, target, anchor, choices, signal, finish, source = "mouse") {
  const document = page.document, requestId = page.crypto.randomUUID();
  if (document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
    detail: JSON.stringify({ requestId, personal: true, choices, source }), cancelable: true
  }))) return false;
  const row = target.closest("li[data-thread-item]"), key = row?.dataset.threadItem;
  document.addEventListener(rowMenuEvents.result, event => {
    let result;
    try { result = JSON.parse(event.detail); } catch { return; }
    if (result?.requestId !== requestId) return;
    const current = row?.isConnected && row.contains(target) && row.dataset.threadItem === key && !target.closest("[inert]");
    if (current) event.preventDefault();
    finish(current ? result.action : null);
  }, { signal });
  target.dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2,
    clientX: Math.round(anchor.left), clientY: Math.round(anchor.bottom) }));
  return true;
}

export async function nativeRowShortcut(page, target, id, anchor, stillCurrent) {
  if (!target || !Object.hasOwn(nativeShortcutText, id) || !stillCurrent()) return false;
  return runRowShortcut(page, target, id, anchor, text => nativeShortcutText[id].test(text.trim()), stillCurrent);
}

async function runRowShortcut(page, target, id, anchor, matches, stillCurrent) {
  const document = page.document, requestId = page.crypto.randomUUID(), listeners = new AbortController();
  const receipt = new Promise(resolve => {
    document.addEventListener(rowMenuEvents.result, event => {
      let result;
      try { result = JSON.parse(event.detail); } catch { return; }
      if (result?.requestId === requestId) resolve(result.available === true);
    }, { signal: listeners.signal });
  });
  try {
    const source = anchor?.matches(":focus-visible") ? "keyboard" : "mouse";
    if (!id || document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
      detail: JSON.stringify({ requestId, shortcut: id, source }), cancelable: true
    }))) return clickDomMenuItem(page, target, matches, stillCurrent);
    const box = (anchor ?? target).getBoundingClientRect();
    target.dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(box.left), clientY: Math.round(box.bottom) }));
    let timer;
    try { return await Promise.race([receipt, new Promise(resolve => { timer = page.setTimeout(() => resolve(false), 700); })]); }
    finally { page.clearTimeout(timer); }
  } finally { listeners.abort(); }
}

export async function archiveInPalette(page, binding, stillCurrent) {
  if (!binding || !stillCurrent()) return "unavailable";
  const doc = page.document;
  if (doc.querySelector(slots.palette)) return "cancelled";
  const mac = /Mac|iPhone|iPad/.test(page.navigator.platform);
  doc.body.dispatchEvent(new page.KeyboardEvent("keydown", {
    bubbles: true, cancelable: true, key: binding.key, code: "KeyK",
    metaKey: binding.metaKey || (binding.modKey && mac), ctrlKey: binding.ctrlKey || (binding.modKey && !mac)
  }));
  const panel = await awaitControl(page, () => doc.querySelector(slots.palette), doc.body);
  if (!stillCurrent()) return "cancelled";
  if (!panel) return "unavailable";
  const find = () => [...panel.querySelectorAll(slots.paletteItem)].find(item =>
    item.querySelector("svg.lucide-archive") && archiveLabel(item.textContent) &&
    !item.matches('[aria-disabled="true"], [data-disabled], :disabled'));
  let item = find();
  if (!item) {
    const input = panel.querySelector(slots.paletteInput);
    const label = labels[doc.documentElement.lang.split("-")[0]] ?? labels.en;
    if (!input || input.value) return "menu";
    Object.getOwnPropertyDescriptor(page.HTMLInputElement.prototype, "value").set.call(input, `>${label}`);
    input.dispatchEvent(new page.Event("input", { bubbles: true }));
    item = await awaitControl(page, find, panel);
  }
  if (!stillCurrent() || !panel.isConnected) return "cancelled";
  if (!item) return "menu";
  item.click();
  return "chosen";
}

export function extendRowMenus(page, sidebar, realRow, options, act, translate, signal) {
  const document = page.document, menuSelector = '[role="menu"]:not([hidden], [data-state="closed"])';
  let pending, extension, hostRequest;
  function clear() { extension?.group.remove(); extension = null; }
  function cancel() {
    pending?.observer.disconnect(); page.clearTimeout(pending?.timeout); pending = null;
  }
  function sync() {
    if (!extension) return;
    const { menu, group, row, buttons } = extension;
    if (!menu.isConnected || !menu.matches(menuSelector) || !row.isConnected || !group.isConnected) { clear(); return; }
    const choices = options(row).filter(([name]) => name !== "branch" && (name !== "unread" || ![...menu.querySelectorAll('[role="menuitem"]')]
      .some(item => !group.contains(item) && unreadLabel(item.textContent))));
    for (const [name, button] of buttons) {
      const option = choices.find(([id]) => id === name);
      button.hidden = !option;
      if (option) {
        const label = translate(option[1]);
        if (button.textContent !== label) button.textContent = label;
      }
    }
    group.hidden = !choices.length;
  }
  document.addEventListener(rowMenuEvents.result, event => {
    let result;
    try { result = JSON.parse(event.detail); } catch { return; }
    if (!hostRequest || hostRequest.id !== result?.requestId) return;
    const { row, key } = hostRequest;
    hostRequest = null;
    if (result.action === "branch" || result.action === "export" || (row.dataset.threadItem === key && realRow(sidebar(), row) &&
        options(row).some(([name]) => name === result.action))) {
      void act(result.action, row, key);
    }
  }, { signal });
  document.addEventListener("contextmenu", event => {
    if (!event.isTrusted) return;
    cancel(); clear(); hostRequest = null;
    if (event.target.closest?.('[data-irisrail-host="relation-links"], [data-irisrail-host="task-preview"]')) return;
    const row = event.target.closest?.("li[data-thread-item]");
    if (!row || !realRow(sidebar(), row)) return;
    const choices = options(row).map(([name, label]) => [name, translate(label)]);
    if (!choices.length) return;
    const requestId = page.crypto.randomUUID();
    if (!document.dispatchEvent(new page.CustomEvent(rowMenuEvents.prepare, {
      detail: JSON.stringify({ requestId, choices }), cancelable: true
    }))) {
      hostRequest = { id: requestId, row, key: row.dataset.threadItem };
      return;
    }
    if (choices.every(([name]) => name === "branch")) return;
    const existing = new Set(document.querySelectorAll(menuSelector));
    function attach(mutations = []) {
      const menu = [...document.querySelectorAll(menuSelector)].find(node => node.getBoundingClientRect().width &&
        (!existing.has(node) || mutations.some(record => record.target === node && record.attributeName === "data-state")));
      if (!menu || !row.isConnected) return;
      cancel();
      const choices = options(row).filter(([name]) => name !== "branch");
      if (!choices.length) return;
      const group = document.createElement("div");
      group.dataset.irisrailMenu = "";
      group.setAttribute("role", "group");
      const buttons = new Map();
      for (const [name, label] of choices) {
        const button = document.createElement("button");
        button.type = "button"; button.setAttribute("role", "menuitem");
        button.textContent = translate(label);
        button.addEventListener("click", click => {
          click.stopPropagation();
          menu.dispatchEvent(new page.KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
          if (menu.isConnected && menu.matches(menuSelector)) document.body.dispatchEvent(new page.PointerEvent("pointerdown", { bubbles: true }));
          clear();
          void act(name, row);
        });
        group.append(button); buttons.set(name, button);
      }
      menu.append(group);
      extension = { row, menu, group, buttons };
      sync();
    }
    const observer = new page.MutationObserver(attach);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "hidden", "role"] });
    pending = { observer, timeout: page.setTimeout(cancel, 700) };
    page.queueMicrotask(() => { if (pending?.observer === observer) attach(); });
  }, { capture: true, signal });
  signal.addEventListener("abort", () => { cancel(); clear(); }, { once: true });
  return sync;
}
