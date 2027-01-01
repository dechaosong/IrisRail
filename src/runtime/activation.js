import { control, element, icon, iconButton, shadowHost } from "./controls.js";
import { locale, localizeShadow, stopTranslations, translateSurface } from "./i18n.js";

export function appearanceColumn(page) {
  const path = page.location.hash.startsWith("#/") ? page.location.hash.slice(1).split(/[?#]/)[0] : page.location.pathname;
  return /^\/settings\/appearance\/?$/.test(path) && page.document.querySelector("[data-settings-page-scroll] #appearance-interface")?.parentElement;
}

export function activationControl(document, enabled, change, setAutoActivate) {
  const box = element(document, "div", "ir-setting-section ir-activation");
  const row = element(document, "div", "ir-setting-row"), copy = element(document, "div", "ir-setting-copy");
  const label = enabled ? "停用 Iris" : "启用 Iris";
  copy.append(element(document, "span", "ir-setting-label", enabled ? "桌面插件" : "Iris 已停用"),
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
  row.append(copy, button);
  box.append(row);
  let sync = () => {};
  if (setAutoActivate) {
    const startup = element(document, "div", "ir-setting-row");
    const description = element(document, "span", "ir-setting-copy");
    const title = "随 T3 启动自动激活 Iris";
    description.append(element(document, "span", "ir-setting-label", title),
      element(document, "span", "ir-setting-hint", "默认关闭。开启后，若无法直接接入，Iris 会在 T3 刚启动时自动退出并重新打开 T3 一次。"));
    const toggle = control(document, "", title, async event => {
      if (!event.isTrusted) return;
      toggle.disabled = true;
      feedback.textContent = "";
      try {
        const result = await setAutoActivate(toggle.getAttribute("aria-checked") !== "true");
        sync(result);
      } catch { feedback.textContent = "无法更改插件状态，请重试。"; }
      finally { toggle.disabled = false; }
    });
    toggle.className = "ir-switch";
    toggle.setAttribute("role", "switch");
    toggle.append(element(document, "span"));
    startup.append(description, toggle);
    box.append(startup);
    sync = status => {
      startup.hidden = typeof status.autoActivate !== "boolean";
      toggle.setAttribute("aria-checked", String(status.autoActivate === true));
    };
  }
  box.append(element(document, "p", "ir-recovery", "Iris 没有自动启动？按 ⌘ 空格，搜索并打开 Iris。保存工作后，按提示选择「重新打开 T3」。"), feedback);
  return { box, sync };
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
  head.append(icon(document, "iris"), element(document, "strong", "", "Iris"));
  const body = element(document, "div", "ir-settings-body ir-settings-page");
  body.append(element(document, "h3", "ir-section-title", "本机连接"),
    activationControl(document, false, enabled => changeActivation(page, desktop, enabled, language)).box);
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
