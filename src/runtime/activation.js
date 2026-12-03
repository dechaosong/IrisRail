import { control, element, icon, iconButton, shadowHost } from "./controls.js";
import { locale, localizeShadow, stopTranslations, translateSurface } from "./i18n.js";

export function appearanceColumn(page) {
  const path = page.location.hash.startsWith("#/") ? page.location.hash.slice(1).split(/[?#]/)[0] : page.location.pathname;
  return /^\/settings\/appearance\/?$/.test(path) && page.document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement;
}

export function activationControl(document, enabled, change) {
  const box = element(document, "div", "ir-setting-section ir-activation");
  const row = element(document, "div", "ir-setting-row"), copy = element(document, "div", "ir-setting-copy");
  const label = enabled ? "停用 IrisRail" : "启用 IrisRail";
  copy.append(element(document, "span", "ir-setting-label", enabled ? "桌面插件" : "IrisRail 已停用"),
    element(document, "span", "ir-setting-hint", enabled ? "停用后可在 T3 设置 → 外观中重新启用。" : "启用后恢复侧栏、用量和原有设置。"));
  const feedback = element(document, "output", "ir-feedback");
  feedback.setAttribute("aria-live", "polite");
  const button = control(document, label, label, async event => {
    if (!event.isTrusted) return;
    button.disabled = true;
    try { await change(!enabled); }
    catch { feedback.textContent = "无法更改插件状态，请重试。"; }
    finally { button.disabled = false; }
  });
  const recovery = element(document, "details", "ir-recovery");
  recovery.append(element(document, "summary", "", "普通启动后如何启用？"),
    element(document, "p", "ir-setting-hint", "如果外观设置中没有 IrisRail，请在访达中打开此文件。"),
    element(document, "code", "", "~/Library/Application Support/IrisRail/Enable IrisRail.command"));
  row.append(copy, button); box.append(row, recovery, feedback);
  return box;
}

export function activationAppearance(page, language) {
  const setting = page.localStorage.getItem("t3code:theme-appearance-mode");
  const appearance = ["dark", "light"].includes(setting) ? setting : "system";
  return { language: locale(page.document, language), appearance };
}

export function changeActivation(page, desktop, enabled, language) {
  return desktop.request("activation", { enabled, ...activationAppearance(page, language) });
}

export function mountPausedSettings(page, root, desktop, language, showModal) {
  const document = page.document;
  localizeShadow(document, language);
  const view = shadowHost(document, "settings"), overlay = shadowHost(document, "modal");
  const dialog = element(document, "dialog", "ir-modal");
  dialog.setAttribute("aria-label", "本机连接");
  const card = element(document, "section", "ir-settings");
  const head = element(document, "header", "ir-settings-head");
  head.append(icon(document, "prism"), element(document, "strong", "", "IrisRail"));
  const body = element(document, "div", "ir-settings-body ir-settings-page");
  body.append(element(document, "h3", "ir-section-title", "本机连接"),
    activationControl(document, false, enabled => changeActivation(page, desktop, enabled, language)));
  card.append(head, body);
  const close = iconButton(document, "close", "关闭设置", () => dialog.close());
  dialog.append(close); overlay.shadow.append(dialog); root.append(overlay.host);
  function mount() {
    if (dialog.open) return;
    const column = appearanceColumn(page);
    if (column) {
      if (card.parentNode !== view.shadow) view.shadow.append(card);
      if (view.host.parentNode !== column) { column.append(view.host); translateSurface(document, view.shadow); }
    } else view.host.remove();
  }
  dialog.addEventListener("close", mount);
  const observer = new page.MutationObserver(mount);
  observer.observe(document.body, { childList: true, subtree: true });
  const localeObserver = new page.MutationObserver(() => localizeShadow(document, language));
  localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  const listeners = new AbortController(), options = { signal: listeners.signal };
  page.navigation?.addEventListener("currententrychange", mount, options);
  page.addEventListener("hashchange", mount, options);
  function dispose() {
    listeners.abort(); observer.disconnect(); localeObserver.disconnect();
    dialog.removeEventListener("close", mount);
    if (dialog.open) dialog.close();
    stopTranslations(document); view.host.remove(); root.remove();
  }
  root.addEventListener("irisrail:mode-change", dispose, options);
  const stop = () => { dispose(); desktop.close(); };
  root.addEventListener("irisrail:dispose", stop, options);
  page.addEventListener("pagehide", event => { if (!event.persisted) stop(); }, options);
  if (showModal) { dialog.append(card); dialog.showModal(); translateSurface(document, overlay.shadow); }
  else mount();
}
