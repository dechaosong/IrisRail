import { slots } from "./selectors.js";

const labels = {
  en: "Archive thread", zh: "归档会话", de: "Thread archivieren", es: "Archivar hilo", fr: "Archiver le fil",
  ja: "スレッドをアーカイブ", ko: "스레드 보관", pt: "Arquivar thread", ru: "Архивировать тред", sv: "Arkivera tråd"
};

export function archiveLabel(value) {
  return Object.values(labels).includes(value.trim());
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
    observer.observe(container, { childList: true, subtree: true, characterData: true });
  });
}

export async function archiveInPalette(page, binding, stillCurrent) {
  if (!binding || !stillCurrent()) return "unavailable";
  const doc = page.document;
  if (doc.querySelector(slots.palette)) return "cancelled";
  const mac = /Mac|iPhone|iPad/.test(page.navigator.platform);
  doc.activeElement.dispatchEvent(new page.KeyboardEvent("keydown", {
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
