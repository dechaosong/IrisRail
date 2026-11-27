import { element, control, icon, iconButton, svgNode, shadowHost, boxOf } from "./controls.js";
import { formatTps, subscriptionView } from "../adapters/metrics.mjs";
import { windowKind } from "../adapters/usage.mjs";

const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const compact = value => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}k` : String(value);
const contextCount = value => value < 1000 ? tokens(value) : `${tokens(Math.round(value / 1000))}k`;
const warning = value => value <= 5 ? "critical" : value <= 20 ? "low" : "";
const percentOf = (window, flags) => flags.quotaMode === "used" ? window.usedPercent : window.remainingPercent;
const observed = (at, stale) => {
  if (!at) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  return `${stale ? "上次读数 · " : ""}${minutes ? `${minutes}分前` : "刚刚更新"}`;
};
function resetTime(at, now) {
  const minutes = Math.ceil((Date.parse(at) - now) / 60000);
  if (!Number.isFinite(minutes) || Date.parse(at) <= 0) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}天` : ""}${hours ? `${hours}时` : ""}${days || !(minutes % 60) ? "" : `${minutes % 60}分`}后重置`;
}

function fillCompact(document, composer) {
  const input = [...(composer?.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]') ?? [])]
    .find(node => (node.tagName === "TEXTAREA" || node.isContentEditable) && !node.disabled && !node.readOnly && boxOf(node) && !node.closest("[inert]"));
  if (!input) return "未找到当前会话输入框";
  const textarea = input.tagName === "TEXTAREA";
  if ((textarea ? input.value : input.textContent).replaceAll("\u200b", "").trim() ||
      input.querySelector('[contenteditable="false"],img')) return "输入框已有草稿，请先清空或发送";
  input.focus();
  if (textarea) {
    Object.getOwnPropertyDescriptor(document.defaultView.HTMLTextAreaElement.prototype, "value").set.call(input, "/compact");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "/compact" }));
  } else if (!document.execCommand("insertText", false, "/compact")) return "输入框暂时无法填入 /compact";
  return null;
}
function ring(document, value) {
  const svg = svgNode(document, "svg", { width: 14, height: 14, viewBox: "0 0 14 14", "aria-hidden": true, class: "ir-ring" });
  const circle = { cx: 7, cy: 7, r: 5.2, fill: "none", "stroke-width": 2 };
  svg.append(svgNode(document, "circle", { ...circle, class: "ir-track" }), svgNode(document, "circle", { ...circle,
    pathLength: 100, "stroke-dasharray": `${Math.max(0, Math.min(100, value))} 100`, transform: "rotate(-90 7 7)",
    stroke: value >= 90 ? "#ef4444" : value >= 75 ? "#f59e0b" : "#3b82f6" }));
  return svg;
}

export function createComposer(document, actions) {
  const page = document.defaultView, { host, shadow } = shadowHost(document, "hud");
  const signal = new AbortController();
  const summary = control(document, "", "打开用量明细", () => open(!panel.matches(":popover-open")));
  summary.className = "ir-hud"; summary.setAttribute("aria-haspopup", "dialog"); summary.setAttribute("aria-expanded", "false");
  const probe = element(document, "div", "ir-hud ir-probe"); probe.setAttribute("aria-hidden", "true"); probe.inert = true;
  const panel = element(document, "section", "ir-detail"); panel.popover = "manual";
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "用量明细");
  const heading = element(document, "header", "ir-detail-head"), content = element(document, "div");
  const gear = iconButton(document, "gear", "打开设置", event => actions.settings(event.currentTarget));
  const reload = iconButton(document, "refresh", "刷新配额", () => actions.refreshQuota(model.selection?.instanceId));
  heading.append(element(document, "strong", "", "用量明细"), reload, gear); panel.append(heading, content);
  shadow.append(summary, probe, panel);
  let footer, group, controls, model = {}, parts = [], signature, displayed, timer;
  const watched = new Set();
  const resize = new page.ResizeObserver(() => layout());
  function watch(nodes) {
    for (const node of watched) if (!nodes.includes(node)) { resize.unobserve(node); watched.delete(node); }
    for (const node of nodes) if (!watched.has(node)) { watched.add(node); resize.observe(node); }
  }
  function positionPanel() {
    if (!panel.matches(":popover-open")) return;
    const box = summary.getBoundingClientRect(), area = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(page.innerWidth - area.width - 8, box.right - area.width))}px`;
    const above = box.top - area.height - 6;
    panel.style.top = `${above >= 8 ? above : Math.max(8, Math.min(box.bottom + 6, page.innerHeight - area.height - 8))}px`;
  }
  function open(yes) {
    if (yes && host.isConnected) {
      if (!panel.matches(":popover-open")) panel.showPopover();
      detail(); positionPanel(); actions.refresh(); gear.focus({ preventScroll: true });
      clearInterval(timer); timer = page.setInterval(() => { detail(); positionPanel(); }, 30000);
    } else {
      if (panel.matches(":popover-open")) panel.hidePopover();
      clearInterval(timer);
    }
    summary.setAttribute("aria-expanded", String(yes));
  }
  document.addEventListener("pointerdown", event => {
    if (!panel.matches(":popover-open") || event.composedPath().includes(host) ||
        event.composedPath().some(node => node.dataset?.irisrailHost === "modal")) return;
    open(false);
  }, { capture: true, signal: signal.signal });
  shadow.addEventListener("keydown", event => {
    if (event.key === "Escape" && panel.matches(":popover-open")) { event.preventDefault(); open(false); summary.focus(); }
  });
  function part(key, label, text, value) {
    const node = element(document, "span", "ir-part"); node.dataset.part = key;
    node.append(key === "context" ? ring(document, value) : element(document, "span", "ir-label", label), element(document, "b", "", text));
    return node;
  }
  function fill(target, nodes) {
    target.replaceChildren();
    nodes.forEach((node, index) => {
      if (index) target.append(element(document, "span", "ir-dot-sep", "·"));
      target.append(node.cloneNode(true));
    });
  }
  function detail() {
    const { frame, context, breakdown, subscription = {}, tps, flags = {} } = model;
    const { account, windows = [], five, week, pool, otherPool } = subscription;
    content.replaceChildren();
    function section(label, source) {
      const group = element(document, "section", "ir-metric-section");
      const title = element(document, "div", "ir-metric-title"); title.append(element(document, "strong", "", label));
      if (source) title.append(element(document, "small", "ir-source", source));
      group.append(title); content.append(group); return group;
    }
    function bars(group, label, segments) {
      const track = element(document, "div", "ir-bar");
      track.setAttribute("role", "img"); track.setAttribute("aria-label", label);
      for (const [name, width] of segments) {
        if (!(width > 0)) continue;
        const fill = element(document, "i"); fill.dataset.tone = name; fill.style.width = `${Math.min(100, width)}%`; track.append(fill);
      }
      group.append(track);
    }
    if (context || breakdown) {
      const group = section("上下文", frame?.detailSource === "cached" ? "缓存快照" : "会话快照");
      if (context) {
        if (context.usedPercent >= 65) group.firstElementChild.append(control(document, "填入 /compact", "填入 /compact", () => {
          const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
          if (result) actions.notify(result); else open(false);
        }));
        const text = format => `${format(context.usedTokens)}${context.maxTokens ? ` / ${format(context.maxTokens)}` : ""} tokens`;
        const counts = element(document, "div", "ir-metric-value", text(contextCount)); counts.title = text(tokens); group.append(counts);
        if (context.usedPercent != null) {
          const cached = Math.min(context.usedTokens, context.cachedInputTokens ?? 0) * 100 / context.maxTokens;
          bars(group, `上下文已用 ${pct(context.usedPercent)}`, [["input", context.usedPercent - cached], ["cached", cached]]);
        }
      }
      if (breakdown) {
        const grid = element(document, "dl", "ir-token-grid");
        for (const [name, value] of [[breakdown.uncached == null ? "总输入" : "未缓存输入", breakdown.uncached ?? breakdown.input],
          ["缓存读取", breakdown.cached], ["缓存写入", breakdown.written], ["输出", breakdown.output]]) {
          if (value != null) {
            const amount = element(document, "dd", "", compact(value)); amount.title = tokens(value);
            grid.append(element(document, "dt", "", name), amount);
          }
        }
        group.append(grid);
      }
    }
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    if (windows.length || account?.creditsBalance != null || otherPool) {
      const group = section([subscription.label, pool?.label || account?.plan || windows[0]?.source].filter(Boolean).join(" · "),
        observed(account?.checkedAt ?? windows[0]?.checkedAt, account?.stale));
      for (const item of [week, five, ...windows.filter(item => item !== week && item !== five)]) {
        if (!item) continue;
        const percent = percentOf(item, flags), kind = windowKind(item);
        const line = element(document, "div", "ir-quota-line");
        line.dataset.warning = warning(item.remainingPercent);
        line.append(element(document, "span", "", kind === "week" ? "每周限额" : kind === "five" ? "5h 限额" : item.label),
          element(document, "b", "", `${mode} ${pct(percent)}`));
        group.append(line); bars(group, `${mode} ${pct(percent)}`, [[warning(item.remainingPercent) || "quota", percent]]);
        const note = [item.account, item.source, resetTime(item.resetsAt, Date.now())].filter(Boolean).join(" · ");
        if (note) group.append(element(document, "small", "ir-note", note));
      }
      if (account?.creditsBalance != null) {
        const line = element(document, "div", "ir-quota-line");
        const amount = element(document, "b", "", tokens(Math.round(account.creditsBalance))); amount.title = tokens(account.creditsBalance);
        line.append(document.createTextNode("可用点数"), amount); group.append(line);
      }
      if (account?.resetCredits) group.append(element(document, "small", "ir-note", `可重置 ${account.resetCredits} 次`));
      if (otherPool) {
        const items = ["week", "five"].map(key => otherPool.windows.find(item => windowKind(item) === key)).filter(Boolean);
        group.append(element(document, "div", "ir-other-pool", `同账号 · ${otherPool.label}　${items.map(item =>
          `${item.label} ${mode} ${pct(percentOf(item, flags))}`).join(" · ")}`));
      }
    } else if (account?.externalUsage) {
      const group = section(account.label), link = element(document, "a", "", account.externalUsage.label);
      link.href = account.externalUsage.url; link.target = "_blank"; link.rel = "noreferrer"; group.append(link);
    } else if (account && account.status !== "proxy") {
      section(account.label, { loading: "正在读取配额", unauthenticated: "未登录" }[account.status] ?? "额度暂不可用");
    }
    if (flags.tps && tps) section("输出速度", formatTps(tps));
    if (!content.childElementCount) section("用量", frame?.error ?? "等待数据");
  }
  function mount() {
    const match = [...document.querySelectorAll('[data-chat-composer-footer="true"]')].find(node => boxOf(node) && !node.closest("[inert]"));
    group = match?.querySelector('[data-chat-composer-actions="right"]');
    controls = group?.querySelector(':scope > [data-chat-composer-footer-controls="true"]');
    footer = match;
    if (!controls) { open(false); host.remove(); watch([]); return; }
    if (controls.nextElementSibling !== host) controls.after(host);
    watch([group, controls, ...[...group.children].filter(node => node !== host && node !== controls), ...controls.children]);
    layout();
  }
  function layout() {
    if (!host.isConnected || !controls || !group) return;
    const style = page.getComputedStyle(group), native = page.getComputedStyle(controls);
    const widths = nodes => nodes.reduce((sum, node) => sum + node.getBoundingClientRect().width, 0);
    const shown = nodes => [...nodes].filter(node => node !== host && node !== controls && boxOf(node) && !["absolute", "fixed"].includes(page.getComputedStyle(node).position));
    const others = shown(group.children), items = shown(controls.children);
    const px = value => parseFloat(value) || 0;
    const reserved = Math.max(44, widths(items) + Math.max(0, items.length - 1) * px(native.columnGap) + px(native.paddingLeft) + px(native.paddingRight));
    const available = group.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - widths(others) -
      (others.length + 1) * px(style.columnGap) - reserved;
    const hidden = native.display === "none" || !boxOf(footer) || page.matchMedia("(max-width: 479px)").matches;
    const sizes = new Map([...probe.querySelectorAll(".ir-part")].map(node => [node.dataset.part, node.getBoundingClientRect().width]));
    const gap = px(page.getComputedStyle(probe).columnGap), dot = probe.querySelector(".ir-dot-sep")?.getBoundingClientRect().width ?? 0;
    const fits = list => 12 + list.reduce((sum, node) => sum + (sizes.get(node.dataset.part) ?? 0), 0) + Math.max(0, list.length - 1) * (2 * gap + dot + 4) <= available;
    const withoutTps = parts.filter(node => node.dataset.part !== "tps");
    const withoutCache = withoutTps.filter(node => node.dataset.part !== "cache");
    const primary = withoutCache.filter(node => node.dataset.part !== "five" || !model.subscription?.week);
    const context = primary.filter(node => node.dataset.part === "context");
    const selected = hidden ? [] : [parts, withoutTps, withoutCache, primary, context.length ? context : primary.slice(0, 1)]
      .find(list => list.length && fits(list)) ?? [];
    const key = signature + "/" + selected.map(node => node.dataset.part).join(",");
    if (displayed !== key) { displayed = key; fill(summary, selected); }
    host.dataset.collapsed = String(!selected.length);
    summary.hidden = !selected.length;
    if (summary.hidden && panel.matches(":popover-open")) open(false); else positionPanel();
  }
  function render(frame, selection, tps, flags, managed, refreshing) {
    const context = frame?.detail?.context, breakdown = frame?.detail?.breakdown;
    const subscription = subscriptionView(frame, selection, managed), { five, week, account } = subscription;
    model = { frame, selection, context, breakdown, subscription, tps, flags };
    reload.disabled = !account || account.status === "proxy" || refreshing;
    reload.setAttribute("aria-busy", String(!!refreshing));
    const quotas = (flags.quotaWindow === "primary" ? [week ?? five] : [five, week]).filter(item => flags.quota && item);
    const cache = flags.cache && breakdown?.cacheRate != null, speed = flags.tps && tps && formatTps(tps);
    const percent = flags.context ? context?.usedPercent : null;
    const next = JSON.stringify([flags.hud, quotas, speed, cache && pct(breakdown.cacheRate), percent, flags.quotaMode]);
    if (signature !== next) {
      signature = next; parts = [];
      if (flags.hud) {
        for (const item of quotas) {
          const key = windowKind(item), node = part(key, key === "week" ? "周" : "5h", pct(percentOf(item, flags)));
          node.dataset.warning = warning(item.remainingPercent); parts.push(node);
        }
        if (cache) parts.push(part("cache", "缓存", pct(breakdown.cacheRate)));
        if (speed) parts.push(part("tps", "", speed));
        if (percent != null) parts.push(part("context", "", pct(percent), percent));
      }
      if (!parts.length) {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", ...quotas.map(item => `${windowKind(item) === "week" ? "周" : "5h"} ${flags.quotaMode === "used" ? "已用" : "剩余"} ${pct(percentOf(item, flags))}`), speed,
        flags.hud && cache ? `缓存 ${pct(breakdown.cacheRate)}` : "", flags.hud && percent != null ? `上下文已用 ${pct(percent)}` : ""].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
  }
  return { mount, render, layout, dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}
