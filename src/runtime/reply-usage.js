import { compact, compactDuration } from "../adapters/usage.mjs";
import { element } from "./controls.js";

// AssistantMessageMeta in T3 0.1.13 renders this paragraph in either the message
// row or a separate assistant-meta row after trailing tools. Stay out of markdown.
export const timeSelector = '[data-timeline-root] :is([data-timeline-row-kind="message"][data-message-role="assistant"], [data-timeline-row-kind="assistant-meta"])[data-message-id] > div > div.flex.items-center.tabular-nums > p.text-muted-foreground.tabular-nums:last-child';
const styles = `
.ir-reply-usage { font: inherit; font-variant-numeric: tabular-nums; line-height: inherit; color: var(--muted-foreground, GrayText); background: none; border: 0; padding: 0 2px; border-radius: 3px; cursor: pointer; min-width: 0; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.ir-reply-usage:is(:hover,:focus-visible,[aria-expanded=true]) { color: var(--foreground, CanvasText); background: var(--muted, ButtonFace); }
.ir-reply-usage:focus-visible { outline: 2px solid var(--ring, Highlight); outline-offset: 1px; }
.ir-reply-usage + p { flex-shrink: 0; }
#ir-reply-detail { position: fixed; inset: auto; z-index: 10000; box-sizing: border-box; margin: 0; width: max-content; max-width: min(18rem,calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow: auto; padding: 10px 12px; border: 1px solid var(--border, GrayText); border-radius: var(--radius, 6px); background: var(--popover, Canvas); color: var(--popover-foreground, CanvasText); font: inherit; font-size: 12px; line-height: 1.5; box-shadow: 0 3px 14px #0002; -webkit-app-region: no-drag; app-region: no-drag; }
#ir-reply-detail dl { display: grid; grid-template-columns: auto auto; gap: 3px 16px; margin: 0; }
#ir-reply-detail dt, #ir-reply-detail p { color: var(--muted-foreground, GrayText); }
#ir-reply-detail dd { margin: 0; text-align: end; font-variant-numeric: tabular-nums; }
#ir-reply-detail p { margin: 0 0 6px; }
@media (pointer:coarse) { .ir-reply-usage { min-height: 24px; } }`;

export function replyFooters(page, root, read, changed) {
  const document = page.document, readings = new Map(), mounted = new Map();
  const style = element(document, "style", "", styles);
  const panel = element(document, "div");
  panel.id = "ir-reply-detail"; panel.popover = "manual"; panel.setAttribute("role", "region");
  const events = new AbortController();
  let open, lang, format;
  function close() {
    if (!open) return;
    open.button.setAttribute("aria-expanded", "false"); open = null;
    if (panel.matches(":popover-open")) panel.hidePopover();
  }
  function position() {
    if (!open) return;
    const r = open.button.getBoundingClientRect(), p = panel.getBoundingClientRect();
    if (!open.button.isConnected || r.bottom < 0 || r.top > page.innerHeight) { close(); return; }
    const above = r.top - p.height - 4;
    panel.style.left = `${Math.max(8, Math.min(r.left, page.innerWidth - p.width - 8))}px`;
    panel.style.top = `${Math.max(8, above >= 8 ? above : Math.min(r.bottom + 4, page.innerHeight - p.height - 8))}px`;
  }
  function details(entry) {
    const u = entry.usage, en = lang === "en";
    panel.setAttribute("aria-label", en ? "This run’s usage" : "本轮用量");
    const dl = element(document, "dl");
    panel.replaceChildren();
    if (u.status === "partial") panel.append(element(document, "p", "", en ?
      `Incomplete receipts for ${u.missing} of ${u.calls} main-model turns. Reported counts only.` :
      `${u.calls} 次主模型调用中有 ${u.missing} 次回执不完整。以下仅列已回报的用量。`));
    for (const [name, key] of [[en ? "Input" : "输入", "input"], [en ? "Of which cached" : "其中缓存读取", "cached"],
      [en ? "Output" : "输出", "output"], [en ? "Run time" : "耗时", "durationMs"]]) {
      const value = u[key], reading = element(document, "dd");
      if (value == null) {
        reading.textContent = en ? "Unavailable" : "未提供";
      } else if (key === "durationMs") {
        reading.textContent = compactDuration(value);
        reading.title = `${format.format(value / 1000)} s`;
      } else {
        reading.textContent = compact(value);
        reading.title = `${format.format(value)} tokens`;
      }
      dl.append(element(document, "dt", "", name), reading);
    }
    panel.append(dl);
  }
  function remove(entry) {
    if (open === entry) close();
    entry.button.remove(); mounted.delete(entry.time);
  }
  function mount(time, key, usage, languageChanged) {
    let entry = mounted.get(time);
    if (entry && (entry.key !== key || entry.usage.messageId !== usage.messageId)) { remove(entry); entry = null; }
    if (!entry) {
      const button = element(document, "button", "ir-reply-usage");
      button.type = "button"; button.dataset.irisrailHost = "reply-usage";
      button.setAttribute("aria-controls", panel.id); button.setAttribute("aria-expanded", "false");
      entry = { time, key, button };
      button.addEventListener("click", event => {
        event.stopPropagation();
        if (open === entry) { close(); return; }
        close(); open = entry; details(entry); panel.showPopover(); position();
        if (open) button.setAttribute("aria-expanded", "true");
      });
      mounted.set(time, entry);
    }
    if (entry.usage !== usage || languageChanged) {
      entry.usage = usage;
      const partial = usage.total == null, en = lang === "en";
      const total = partial ? "" : compact(usage.total);
      entry.button.textContent = partial ? (en ? "Usage incomplete" : "本轮用量不完整") : (en ? `${total} tokens` : `本轮 ${total} tokens`);
      entry.button.setAttribute("aria-label", en ? `This run’s usage, ${entry.button.textContent}. Show details` : `${entry.button.textContent}，查看明细`);
      if (open === entry) details(entry);
    }
    if (time.previousElementSibling !== entry.button) time.before(entry.button);
  }
  function load(context, id) {
    const { key, revision, ref } = context;
    let entry = readings.get(key);
    if (entry?.revision === revision && !(entry.retryAt <= Date.now())) {
      // A new native footer can appear before the next bounded snapshot arrives.
      // Refresh that snapshot only once for a missing ID. Scrolling back is free.
      if (entry.values && !entry.values.has(id) && !entry.checked.has(id)) {
        entry.checked.add(id);
        context.refresh();
      }
      return entry.values;
    }
    entry?.controller.abort();
    const controller = new AbortController();
    entry = { revision, controller, checked: new Set([id]) };
    readings.set(key, entry);
    Promise.resolve().then(() => controller.signal.aborted ? [] : read(ref, controller.signal)).then(rows => {
      if (readings.get(key) === entry) entry.values = new Map(rows.map(row => [row.messageId, row]));
    }).catch(() => { entry.retryAt = Date.now() + 10000; }).finally(() => {
      if (readings.get(key) === entry) changed();
    });
    return null;
  }
  function sync(contexts, language) {
    const languageChanged = language !== lang;
    if (languageChanged) { lang = language; format = new Intl.NumberFormat(lang); }
    const keys = new Set(contexts.map(ctx => ctx.key));
    for (const [key, entry] of readings) if (!keys.has(key)) { entry.controller.abort(); readings.delete(key); }
    const keep = new Set();
    for (const time of contexts.length ? document.querySelectorAll(timeSelector) : []) {
      if (time.closest('[hidden],[inert],[data-settings-page-scroll]')) continue;
      const pane = time.closest('[data-side-chat-pane]'), ctx = contexts.find(ctx => ctx.pane === pane);
      if (!ctx) continue;
      const row = time.closest('[data-message-id]'), id = row.dataset.messageId;
      const source = row.querySelector('[data-assistant-citation-source]');
      if (source && (source.dataset.assistantCitationSource !== id || source.dataset.assistantCitationThread !== ctx.ref.threadId ||
          source.dataset.assistantCitationEnvironment !== ctx.ref.environmentId)) continue;
      const usage = load(ctx, id)?.get(id);
      if (!usage) continue;
      keep.add(time);
      if (!style.isConnected) root.append(style, panel);
      mount(time, ctx.key, usage, languageChanged);
    }
    for (const entry of mounted.values()) if (!keep.has(entry.time)) remove(entry);
    position();
  }
  const on = (target, type, fn) => target.addEventListener(type, fn, { capture: true, signal: events.signal });
  on(document, "pointerdown", event => {
    if (open && !event.composedPath().includes(open.button) && !event.composedPath().includes(panel)) close();
  });
  on(document, "keydown", event => {
    if (open && event.key === "Escape") {
      const button = open.button; close(); button.focus({ preventScroll: true }); event.preventDefault(); event.stopPropagation();
    }
  });
  on(document, "scroll", position); on(page, "resize", position);
  return { sync, dispose() { sync([], lang); events.abort(); panel.remove(); style.remove(); } };
}
