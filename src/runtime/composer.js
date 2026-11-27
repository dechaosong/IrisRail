import { element, control, icon, iconButton, svgNode, shadowHost, boxOf } from "./controls.js";
import { quotaWindows } from "../adapters/metrics.mjs";
import { displayWindow, windowKind } from "../adapters/usage.mjs";

const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const compact = value => value >= 1e9 ? `${Number((value / 1e9).toFixed(1))}B` : value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}K` : String(value);
const windowText = item => item.percent == null ? compact(item.tokens) : pct(item.percent);
function resetTime(at, now) {
  const minutes = Math.ceil((Date.parse(at) - now) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}天` : ""}${hours ? `${hours}时` : ""}${minutes % 60}分后重置`;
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
  heading.append(element(document, "strong", "", "用量明细"), gear); panel.append(heading, content);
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
    const { frame, context, breakdown, windows = [], five, week, tpm, flags = {} } = model;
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
        group.append(element(document, "div", "ir-metric-value", `${tokens(context.usedTokens)}${context.maxTokens ? ` / ${tokens(context.maxTokens)}` : ""} tokens`));
        if (context.usedPercent != null) {
          const cached = Math.min(context.usedTokens, context.cachedInputTokens ?? 0) * 100 / context.maxTokens;
          bars(group, `上下文已用 ${pct(context.usedPercent)}`, [["input", context.usedPercent - cached], ["cached", cached]]);
        }
      }
      if (breakdown) {
        const grid = element(document, "dl", "ir-token-grid");
        for (const [name, value] of [[breakdown.uncached == null ? "总输入" : "未缓存输入", breakdown.uncached ?? breakdown.input],
          ["缓存读取", breakdown.cached], ["缓存写入", breakdown.written], ["输出", breakdown.output]]) {
          if (value != null) grid.append(element(document, "dt", "", name), element(document, "dd", "", tokens(value)));
        }
        group.append(grid);
      }
    }
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    function quotaDetail(item, name) {
      const group = section(name, [item.source, item.account].filter(Boolean).join(" · "));
      if (item.percent != null) {
        group.append(element(document, "div", "ir-metric-value", `${mode} ${pct(item.percent)}`));
        bars(group, `${mode} ${pct(item.percent)}`, [["quota", item.percent]]);
      }
      if (item.tokens != null) group.append(element(document, "div", "ir-metric-value",
        `${tokens(item.tokens)}${item.budget ? ` / ${tokens(item.budget)}` : ""} tokens`));
      const notes = [resetTime(item.resetsAt, Date.now())];
      if (item.sample) notes.push(`当前环境 · ${item.sample.driver}`, item.sample.state === "cached" ? "缓存，正在更新" : "",
        item.sample.readAt ? `读取于 ${new Date(item.sample.readAt).toLocaleString()}` : "");
      if (notes.some(Boolean)) group.append(element(document, "small", "ir-note", notes.filter(Boolean).join(" · ")));
    }
    for (const [name, item] of [["5h", five], ["滚动 7d", week]]) if (item) quotaDetail(item, name);
    for (const item of windows) {
      const primary = windowKind(item) === "week" ? week : windowKind(item) === "five" ? five : null;
      if (primary && primary.id === item.id && primary.sourceId === item.sourceId && primary.accountId === item.accountId) continue;
      quotaDetail({ ...item, percent: flags.quotaMode === "used" ? item.usedPercent : 100 - item.usedPercent }, item.label);
    }
    for (const [key, sample] of Object.entries(frame?.local ?? {})) {
      const label = { partial: "部分覆盖", missing: "缺少用量记录", failed: "读取失败" }[sample.state];
      if (label) section(key === "week" ? "滚动 7d" : "5h", label);
    }
    if (flags.tpm && tpm) section("输出 TPM", `${tpm.estimated ? "≈" : ""}${Math.round(tpm.value).toLocaleString()}`);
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
    const condensed = parts.filter(node => node.dataset.part !== "cache"), one = parts.filter(node => node.dataset.part === "context").slice(0, 1);
    if (!one.length && condensed.length) one.push(condensed[0]);
    const selected = hidden ? [] : [parts, condensed, one].find(list => list.length && fits(list)) ?? [];
    const key = signature + "/" + selected.map(node => node.dataset.part).join(",");
    if (displayed !== key) { displayed = key; fill(summary, selected); }
    host.dataset.collapsed = String(!selected.length);
    summary.hidden = !selected.length;
    if (summary.hidden && panel.matches(":popover-open")) open(false); else positionPanel();
  }
  function render(frame, thread, tpm, flags) {
    const context = frame?.detail?.context, provider = frame?.detail?.providerInstanceId ?? thread?.providerInstanceId;
    const windows = quotaWindows(frame?.config, provider, frame?.detail?.model ?? thread?.model, frame?.custom);
    const five = displayWindow("five", windows, frame?.local, flags), week = displayWindow("week", windows, frame?.local, flags);
    const breakdown = frame?.detail?.breakdown ?? week?.sample?.totals ?? five?.sample?.totals;
    model = { frame, context, windows, five, week, breakdown, tpm, flags };
    const quota = flags.quota && (week ?? five), cache = flags.cache && breakdown?.cacheRate != null;
    const percent = flags.context ? context?.usedPercent : null;
    const next = JSON.stringify([flags.hud, quota?.label, quota && windowText(quota), cache && pct(breakdown.cacheRate), percent, flags.quotaMode]);
    if (signature !== next) {
      signature = next; parts = [];
      if (flags.hud) {
        if (quota) parts.push(part("quota", quota.label, windowText(quota)));
        if (cache) parts.push(part("cache", "缓存", pct(breakdown.cacheRate)));
        if (percent != null) parts.push(part("context", "", pct(percent), percent));
      } else {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", flags.hud && quota ? `${quota.source} ${quota.label} ${quota.percent == null ? "" : flags.quotaMode === "used" ? "已用" : "剩余"} ${windowText(quota)}` : "",
        flags.hud && cache ? `缓存 ${pct(breakdown.cacheRate)}` : "", flags.hud && percent != null ? `上下文已用 ${pct(percent)}` : ""].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
  }
  return { mount, render, layout, dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}
