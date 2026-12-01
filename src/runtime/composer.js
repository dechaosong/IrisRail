import { translateSurface } from "./i18n.js";
import { element, control, icon, iconButton, svgNode, shadowHost, boxOf } from "./controls.js";
import { modelDisplay } from "../adapters/selection.mjs";
import { choiceGroup, proxyQuotaNote, quotaStatusText } from "./settings.js";
import { formatTps, subscriptionView } from "../adapters/metrics.mjs";
import { quotaPace, windowKind } from "../adapters/usage.mjs";
import { quotaFreshUntil } from "../adapters/quota-cache.mjs";

const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const compact = value => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M` :
  value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}k` : String(value);
const contextCount = value => value < 1000 ? tokens(value) : `${tokens(Math.round(value / 1000))}k`;
const warning = value => value <= 5 ? "critical" : value <= 20 ? "low" : "";
const percentOf = (window, flags) => flags.quotaMode === "used" ? window.usedPercent : window.remainingPercent;
const observed = (at, stale, withUpdated) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  if (!Number.isFinite(minutes)) return stale ? "上次读数" : "";
  const age = minutes ? `${minutes}分前` : "刚刚";
  const stamp = withUpdated ? `${age}更新` : age;
  return stale ? `上次读数 · ${stamp}` : stamp;
};
function resetTime(at, now) {
  const reset = new Date(at ?? NaN).getTime();
  const minutes = Math.ceil((reset - now) / 60000);
  if (!Number.isFinite(minutes) || reset <= 0) return "";
  if (minutes <= 0) return "等待重置";
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60);
  return `${days ? `${days}d` : ""}${hours ? `${hours}h` : ""}${days || !(minutes % 60) ? "" : `${minutes % 60}m`}`;
}

const segmentLabels = { system: "系统与规则", dialogue: "对话", tools: "工具输出", reasoning: "推理",
  cached: "缓存读取", input: "其余输入", output: "输出", compacted: "压缩后上下文", context: "当前上下文" };

function quotaHealth(windows) {
  if (!windows.length) return ["", ""];
  const remaining = Math.min(...windows.map(item => item.remainingPercent));
  return remaining <= 5 ? ["告急", "critical"] : remaining <= 20 ? ["偏紧", "low"] :
    remaining <= 50 ? ["适中", "ok"] : ["充裕", "rich"];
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

function sparkline(document, points, average) {
  const width = 320, height = 40, edge = 4;
  const svg = svgNode(document, "svg", { viewBox: `0 0 ${width} ${height}`, height, class: "ir-spark", role: "img",
    "aria-label": "近期吞吐趋势" });
  const max = Math.max(1e-6, ...points.map(point => point.value));
  const coordinates = points.map((point, index) => [edge + (width - edge * 2) * index / (points.length - 1),
    height - edge - (height - edge * 2) * point.value / max]);
  const [startX, startY] = coordinates[0], [endX, endY] = coordinates.at(-1);
  let path = "M " + startX + " " + startY;
  for (let i = 1; i < coordinates.length; i++) {
    const [x, y] = coordinates[i], [previousX, previousY] = coordinates[i - 1], mid = (x + previousX) / 2;
    path += " C " + [mid, previousY, mid, y, x, y].join(" ");
  }
  const defs = svgNode(document, "defs", {}), gradient = svgNode(document, "linearGradient", { id: "ir-spark-fill", x2: 0, y2: 1 });
  for (const [offset, opacity] of [[0, .25], [1, 0]]) gradient.append(svgNode(document, "stop", { offset, "stop-color": "currentColor", "stop-opacity": opacity }));
  defs.append(gradient); svg.append(defs, svgNode(document, "path", { d: path + " L " + endX + ` ${height} L ${startX} ${height} Z`, fill: "url(#ir-spark-fill)" }));
  if (average != null) {
    const y = height - edge - (height - edge * 2) * average / max;
    svg.append(svgNode(document, "line", { x1: edge, y1: y, x2: width - edge, y2: y, class: "ir-spark-mean" }));
  }
  svg.append(svgNode(document, "path", { d: path, class: "ir-spark-line" }),
    svgNode(document, "circle", { cx: endX, cy: endY, r: 3, fill: "currentColor" }));
  const caption = element(document, "small", "ir-spark-caption"), step = (width - edge * 2) / (points.length - 1);
  const resting = "最近 " + points.filter(point => !point.estimated).length + " 个完成回合";
  caption.textContent = resting;
  for (const [index, [x]] of coordinates.entries()) {
    const point = points[index], left = index === 0 ? 0 : x - step / 2;
    const target = svgNode(document, "rect", { x: left, y: 0, width: index === 0 || index === points.length - 1 ? step / 2 + edge : step,
      height, fill: "transparent", "data-spark-point": index });
    target.addEventListener("pointerenter", () => {
      caption.textContent = [point.estimated ? "当前流式" : "第 " + (point.ordinal ?? index + 1) + " 轮",
        formatTps(point), point.outputTokens != null ? tokens(point.outputTokens) + " 输出 tokens" : ""].filter(Boolean).join(" · ");
    });
    target.addEventListener("pointerleave", () => { caption.textContent = resting; });
    svg.append(target);
  }
  return [svg, caption];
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
  let footer, group, controls, model = {}, parts = [], signature, displayed, timer, manualPool, poolSelection;
  function section(label) {
    const node = element(document, "section", "ir-metric-section");
    const title = element(document, "div", "ir-metric-title");
    const name = element(document, "strong", "", label);
    const badge = element(document, "small", "ir-source");
    title.append(name, badge); node.append(title); content.append(node);
    return { node, title, name, badge };
  }
  const contextSection = section("上下文窗口");
  contextSection.name.tabIndex = -1;
  contextSection.name.setAttribute("role", "heading");
  contextSection.name.setAttribute("aria-level", "2");
  const compactButton = control(document, "填入 /compact", "填入 /compact", () => {
    const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
    if (result) actions.notify(result); else open(false);
  });
  contextSection.title.append(compactButton);
  const contextTotals = element(document, "div", "ir-context-totals");
  const contextPercent = element(document, "span", "ir-context-percent");
  const contextCounts = element(document, "span", "ir-metric-value");
  const thresholdLabel = element(document, "span", "ir-metric-value");
  thresholdLabel.hidden = true;
  contextTotals.append(contextPercent, contextCounts, thresholdLabel);
  const contextBar = element(document, "div", "ir-bar ir-context-bar");
  contextBar.setAttribute("role", "group");
  const legend = element(document, "div", "ir-context-legend");
  let hoveredContext, focusedContext;
  function bindContext(nodes, kind) {
    for (const node of nodes) {
      node.addEventListener("pointerenter", () => { hoveredContext = kind; focusContext(); });
      node.addEventListener("pointerleave", () => { hoveredContext = undefined; focusContext(); });
      node.addEventListener("focus", () => { hoveredContext = undefined; focusedContext = kind; focusContext(); });
      node.addEventListener("blur", () => { focusedContext = undefined; focusContext(); });
    }
  }
  const segments = new Map(Object.keys(segmentLabels).map(kind => {
    const fill = element(document, "i"), item = element(document, "span", "ir-legend-item");
    const number = element(document, "span", "ir-legend-number");
    const quantity = element(document, "span"), share = element(document, "span", "ir-legend-share");
    number.append(quantity, share);
    const dot = element(document, "i");
    item.append(dot, document.createTextNode(segmentLabels[kind]), number);
    item.setAttribute("role", "group");
    item.dataset.tone = kind;
    item.tabIndex = 0;
    fill.dataset.tone = kind;
    fill.setAttribute("aria-hidden", "true");
    fill.style.width = "0%";
    contextBar.append(fill);
    legend.append(item);
    bindContext([fill, item], kind);
    return [kind, { fill, item, quantity, share }];
  }));
  function focusContext() {
    const kind = hoveredContext ?? focusedContext;
    const tick = model.context && ticks.find(node => node.dataset.kind === kind && !node.hidden && !contextBar.hidden);
    contextCounts.hidden = !!tick;
    thresholdLabel.hidden = !tick;
    if (tick) thresholdLabel.textContent = tickLabel(tick);
    const section = contextSection.node, previous = segments.get(section.dataset.focusTone);
    previous?.fill.removeAttribute("data-focused");
    previous?.item.removeAttribute("data-focused");
    if (segments.has(kind) && !segments.get(kind).item.hidden) {
      const { fill, item } = segments.get(kind);
      section.dataset.focusTone = kind;
      fill.dataset.focused = item.dataset.focused = "true";
    } else delete section.dataset.focusTone;
  }
  const thresholds = element(document, "div", "ir-thresholds");
  function tickLabel(tick) {
    return tick.dataset.kind === "guide" ? "压缩参考 65%" : `自动压缩阈值 ${pct(model.context.autoCompactThreshold ?? 80)}`;
  }
  const ticks = ["guide", "auto"].map(kind => {
    const tick = element(document, "span", "ir-threshold");
    tick.dataset.kind = kind;
    tick.tabIndex = 0;
    thresholds.append(tick);
    bindContext([tick], kind);
    return tick;
  });
  contextBar.append(thresholds);
  const tokenGrid = element(document, "dl", "ir-token-grid");
  contextSection.node.append(contextTotals, contextBar, legend, tokenGrid);
  const overview = section("会话概览");
  overview.badge.hidden = true;
  const metrics = element(document, "dl", "ir-kv-list");
  overview.node.append(metrics);
  const spark = element(document, "section", "ir-metric-section ir-spark-card");
  content.append(spark);
  let sparkSignature, overviewSignature;
  const quotaSection = section("");
  quotaSection.node.classList.add("ir-quota-card");
  const poolChoices = [["gemini", "Gemini"], ["claude-gpt", "Claude/GPT"]];
  const poolTabs = choiceGroup(document, "模型额度池", poolChoices, key => {
    manualPool = key;
    renderQuota();
    positionPanel();
  }, "tablist");
  poolTabs.group.classList.add("ir-pool-tabs");
  const quotaBanner = element(document, "div", "ir-quota-banner");
  const quotaNotice = element(document, "span");
  const retry = control(document, "重试", "重试", () => actions.refreshQuota(model.selection?.instanceId));
  const viewConnection = control(document, "查看连接", "查看连接", event => actions.settings(event.currentTarget, "本机连接"));
  quotaBanner.append(quotaNotice, retry, viewConnection);
  const quotaBody = element(document, "div", "ir-quota-body"), quotaStamp = element(document, "small", "ir-note");
  const quotaMeta = element(document, "div", "ir-quota-meta");
  quotaBody.id = "ir-quota-pools";
  poolTabs.buttons.forEach((button, index) => {
    button.id = `ir-quota-pool-${index}`;
    button.setAttribute("aria-controls", quotaBody.id);
  });
  quotaMeta.append(poolTabs.group);
  quotaSection.node.append(quotaBanner, quotaMeta, quotaBody, quotaStamp);
  const watched = new Set();
  const resize = new page.ResizeObserver(() => layout());
  resize.observe(panel);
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
  function open(yes, focusTarget = gear) {
    if (yes && host.isConnected) {
      const opening = !panel.matches(":popover-open");
      if (opening) panel.showPopover();
      detail(); positionPanel(); focusTarget.focus({ preventScroll: true });
      if (opening) actions.onOpen?.();
      clearInterval(timer); timer = page.setInterval(() => { detail(); positionPanel(); }, 30000);
    } else {
      if (panel.matches(":popover-open")) panel.hidePopover();
      hoveredContext = focusedContext = undefined;
      focusContext();
      clearInterval(timer);
    }
    summary.setAttribute("aria-expanded", String(yes));
  }
  function show() {
    if (!host.isConnected || summary.hidden || !(model.context || model.breakdown)) return false;
    open(true, contextSection.name);
    panel.scrollTop = 0;
    return true;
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
  function renderContext() {
    const { context, breakdown, frame } = model;
    contextSection.node.hidden = !context && !breakdown;
    if (!context && !breakdown) return;
    contextSection.badge.textContent = context?.compacted ? "已压缩" : frame?.detailSource === "cached" ? "缓存快照" : "会话快照";
    compactButton.hidden = !(context?.usedPercent != null &&
      (context.usedPercent >= 65 || context.usedPercent >= (context.autoCompactThreshold ?? Infinity)));
    contextTotals.hidden = !context;
    contextBar.hidden = context?.usedPercent == null;
    legend.hidden = !context?.segments?.length;
    if (context) {
      const text = format => `${format(context.usedTokens)}${context.maxTokens ? ` / ${format(context.maxTokens)}` : ""} tokens`;
      contextCounts.textContent = text(contextCount);
      contextCounts.title = text(tokens);
      const percent = context.usedPercent;
      contextPercent.textContent = percent == null ? "" : `${percent.toFixed(1)}% 已用`;
      if (percent != null) {
        contextBar.setAttribute("aria-label", `上下文已用 ${pct(percent)}`);
        const auto = context.autoCompactThreshold ?? 80;
        for (const [index, mark] of [65, auto].entries()) {
          const tick = ticks[index];
          tick.style.left = `${mark}%`;
          tick.hidden = index === 0 && mark === auto;
          tick.setAttribute("aria-label", tickLabel(tick));
        }
      }
      const segmentTokens = new Map(context.segments?.map(({ kind, tokens }) => [kind, tokens]));
      for (const [kind, { fill, item, quantity, share }] of segments) {
        const amount = segmentTokens.get(kind) ?? 0;
        const width = percent != null && context.usedTokens ? percent * amount / context.usedTokens : 0;
        fill.style.width = `${width}%`;
        fill.dataset.active = String(width > 0);
        item.hidden = !amount;
        if (!amount) continue;
        const estimate = context.estimated ? "≈" : "";
        const percentOfWindow = context.maxTokens ? amount * 100 / context.maxTokens : null;
        const portion = percentOfWindow == null ? "" : percentOfWindow < .1 ? "<0.1%" : pct(percentOfWindow);
        quantity.textContent = estimate + compact(amount);
        share.textContent = portion;
        item.setAttribute("aria-label", `${segmentLabels[kind]} ${estimate}${tokens(amount)} tokens${portion ? ` · 占总窗口 ${portion}` : ""}${context.estimated ? " · 按可见会话结构估算" : ""}`);
      }
      focusContext();
    }
    tokenGrid.replaceChildren();
    if (breakdown) {
      for (const [name, value] of [[breakdown.uncached == null ? "总输入" : "未缓存输入", breakdown.uncached ?? breakdown.input],
        ["缓存读取", breakdown.cached], ["缓存写入", breakdown.written], ["输出", breakdown.output]]) {
        const amount = element(document, "dd", "", value == null ? "—" : compact(value));
        if (value != null) amount.title = tokens(value);
        const stat = element(document, "div");
        stat.append(element(document, "dt", "", name), amount); tokenGrid.append(stat);
      }
    }
  }
  function renderQuota() {
    const { frame, selection, flags = {}, managed, refreshing } = model;
    const { account, label, status, windows, pool, poolKey, otherPool } = subscriptionView(frame, selection, managed, manualPool);
    quotaBody.replaceChildren();
    quotaStamp.textContent = "";
    quotaMeta.hidden = !otherPool;
    const stampParent = otherPool ? quotaMeta : quotaSection.node;
    if (quotaStamp.parentNode !== stampParent) stampParent.append(quotaStamp);
    if (otherPool) {
      poolTabs.sync(poolKey);
      quotaBody.setAttribute("role", "tabpanel");
      quotaBody.setAttribute("aria-labelledby", poolTabs.buttons[poolKey === "gemini" ? 0 : 1].id);
    } else {
      quotaBody.removeAttribute("role");
      quotaBody.removeAttribute("aria-labelledby");
    }
    quotaSection.name.textContent = [label ?? "套餐配额", pool?.label ?? account?.plan].filter(Boolean).join(" · ");
    quotaSection.name.title = quotaSection.name.textContent;
    const checkedAt = account?.checkedAt ?? windows[0]?.checkedAt;
    const hasCredits = account?.creditsBalance != null;
    const hasReading = hasCredits || windows.length > 0;
    const pending = refreshing || account?.refreshing;
    const needsPairing = ["pairingRequired", "reconnect"].includes(frame?.quotaState);
    const reconnecting = frame?.quotaState === "reconnecting";
    const failed = !pending && !reconnecting && !needsPairing &&
      (account?.refreshFailed || ["failed", "unavailable"].includes(account?.status));
    const stale = account?.stale || failed || pending || reconnecting || needsPairing ||
      (managed && account?.status === "ready" && quotaFreshUntil(account) <= Date.now());
    const [healthText, healthTone] = quotaHealth(stale ? [] : windows);
    quotaSection.badge.textContent = healthText;
    quotaSection.badge.dataset.tone = healthTone;
    quotaBanner.hidden = status === "proxy" || !(needsPairing || reconnecting || failed || (pending && hasReading));
    quotaBanner.dataset.failed = String(!!(failed || needsPairing));
    retry.hidden = !failed;
    retry.disabled = !frame?.canRetryQuota;
    viewConnection.hidden = !needsPairing;
    if (reconnecting || needsPairing) quotaNotice.textContent = quotaStatusText(frame.quotaState);
    else if (failed) quotaNotice.textContent = "本次额度读取失败";
    else if (pending) quotaNotice.textContent = "正在同步最新额度";
    if (hasReading && (otherPool || !hasCredits)) {
      quotaStamp.textContent = observed(checkedAt, stale, !otherPool);
      quotaStamp.title = checkedAt ?? "";
    }
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    const ordered = [...windows].sort((a, b) => Number(windowKind(b) === "five") - Number(windowKind(a) === "five"));
    const now = Date.now(), cards = element(document, "div", "ir-quota-windows");
    cards.dataset.dual = String(ordered.length > 1);
    if (ordered.length) quotaBody.append(cards);
    for (const item of ordered) {
      const percent = percentOf(item, flags), kind = windowKind(item), reset = resetTime(item.resetsAt, now);
      const pace = quotaPace(item, now, flags.quotaMode, stale || item.stale);
      const line = element(document, "div", "ir-quota-line");
      line.dataset.warning = warning(item.remainingPercent);
      const card = element(document, "div", "ir-quota-window");
      cards.append(card);
      const reading = element(document, "b", "", `${mode} ${pct(percent)}`);
      line.append(element(document, "span", "", kind === "week" ? "周额度" : kind === "five" ? "5h 窗口" : item.label), reading);
      const track = element(document, "div", "ir-bar");
      track.setAttribute("role", "img");
      track.setAttribute("aria-label", [`${line.firstElementChild.textContent} ${mode} ${pct(percent)}`, pace.tick?.title].filter(Boolean).join(" · "));
      const fill = element(document, "i");
      fill.dataset.tone = warning(item.remainingPercent) || "quota";
      fill.style.width = pct(percent);
      track.append(fill);
      if (pace.tick) {
        const tick = element(document, "span", "ir-time-tick");
        tick.style.left = `${pace.tick.position}%`;
        tick.title = pace.tick.title;
        track.append(tick);
      }
      card.append(line, track);
      if (pace.text) {
        const note = element(document, "small", "ir-quota-pace", pace.text);
        if (reset) note.title = reset === "等待重置" ? reset : `距重置 ${reset}`;
        if (pace.tone) note.dataset.tone = pace.tone;
        card.append(note);
      }
      const note = [item.account, item.source].filter(Boolean).join(" · ");
      if (note) card.append(element(document, "small", "ir-note", note));
    }
    if (hasCredits) {
      const line = element(document, "div", "ir-quota-line ir-credit-line");
      const label = element(document, "div", "ir-credit-label", "可用点数");
      const amount = element(document, "b", "ir-credit-value", tokens(Math.round(account.creditsBalance))); amount.title = tokens(account.creditsBalance);
      const stamp = !otherPool && observed(checkedAt, stale, true);
      if (stamp) {
        const note = element(document, "small", "ir-note", stamp);
        note.title = checkedAt ?? "";
        label.append(note);
      }
      line.append(label, amount); quotaBody.append(line);
    }
    if (account?.resetCredits != null) quotaBody.append(element(document, "small", "ir-note", `可重置 ${account.resetCredits} 次`));
    if (status === "proxy") {
      quotaSection.badge.textContent = quotaStatusText(status);
      quotaSection.badge.dataset.tone = "";
      quotaBody.append(element(document, "small", "ir-note", proxyQuotaNote));
    } else if (account?.externalUsage) {
      const link = element(document, "a", "", account.externalUsage.label);
      link.href = account.externalUsage.url; link.target = "_blank"; link.rel = "noreferrer"; quotaBody.append(link);
    } else if (!quotaBody.childElementCount && (quotaBanner.hidden || status === "pendingVerification")) {
      quotaBody.append(element(document, "small", "ir-note", quotaStatusText(status)));
    }
    quotaSection.badge.hidden = !quotaSection.badge.textContent;
    quotaStamp.hidden = !quotaStamp.textContent;
  }
  function detail() {
    renderContext();
    const { frame, selection, breakdown, tps, flags, children } = model;
    const draft = selection?.isDraft;
    const rows = [
      ["当前模型", modelDisplay(selection, frame?.config)],
      ["缓存命中", flags?.cache && (breakdown?.cacheRate == null ? (draft ? "" : "—") : pct(breakdown.cacheRate))]
    ];
    const overviewKey = JSON.stringify([rows, children]);
    if (overviewSignature !== overviewKey) {
      overviewSignature = overviewKey;
      metrics.replaceChildren();
      if (children) rows.push([`关联子任务（${children.count}）`,
        children.syncing ? "正在汇总…" : children.total == null ? "—" : compact(children.total) + " tokens",
        !children.syncing && children.cacheRate != null ? " · 缓存 " + pct(children.cacheRate) : "", true]);
      for (const [label, text, note, childRow] of rows) {
        if (!text) continue;
        const line = element(document, "div", "ir-kv-row"), value = element(document, "dd", "ir-kv-value", text);
        if (note) value.append(element(document, "small", "ir-kv-sub", note));
        if (childRow) {
          line.classList.add("ir-child-usage");
          line.title = children.reported < children.count ? `其中 ${children.reported} 个已产生用量` : "";
        }
        line.append(element(document, "dt", "ir-kv-label", label), value);
        metrics.append(line);
      }
      overview.node.hidden = !metrics.childElementCount;
    }
    spark.hidden = !flags?.tps || draft;
    if (!spark.hidden) {
      const history = frame?.detail?.tpsHistory ?? [];
      const points = tps?.estimated ? [...history, { ...tps, outputTokens: frame?.detail?.turn?.streamTokens }] : history;
      const { peakTps, avgTps } = frame?.detail ?? {}, displayedTps = tps ?? history.at(-1);
      const signature = JSON.stringify([points, peakTps, avgTps, displayedTps]);
      if (sparkSignature !== signature) {
        sparkSignature = signature;
        const head = element(document, "div", "ir-metric-title");
        const copy = element(document, "div", "ir-spark-heading");
        copy.append(element(document, "strong", "", "吞吐速率"));
        if (peakTps != null) copy.append(element(document, "small", "ir-note",
          "峰值 " + formatTps({ value: peakTps }) + " · 均值 " + formatTps({ value: avgTps })));
        head.append(copy, element(document, "b", "ir-kv-value", displayedTps ? formatTps(displayedTps) : "—"));
        spark.replaceChildren(head);
        if (points.length >= 2) spark.append(...sparkline(document, points, avgTps));
      }
    }
    renderQuota();
  }
  function mount() {
    const match = [...document.querySelectorAll('[data-chat-composer-footer="true"]')].find(node => !node.closest("[inert], [data-side-chat-pane]") && boxOf(node));
    group = match?.querySelector('[data-chat-composer-actions="right"]');
    controls = group?.querySelector(':scope > [data-chat-composer-footer-controls="true"]');
    footer = match;
    if (!controls) { open(false); host.remove(); watch([]); return; }
    if (controls.nextElementSibling !== host) {
      controls.after(host);
      translateSurface(document, shadow);
    }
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
  function render(frame, selection, tps, flags, managed, refreshing, thread, children) {
    const draftModel = selection?.isDraft && frame?.config?.providers?.find(item => item.instanceId === selection.instanceId)
      ?.models?.find(item => item.slug === selection.model);
    const context = frame?.detail?.context ?? (selection?.isDraft ? { usedTokens: 0, usedPercent: 0,
      maxTokens: draftModel?.contextWindowTokens ?? draftModel?.maxContextTokens } : null);
    const breakdown = frame?.detail?.breakdown;
    const subscription = subscriptionView(frame, selection, managed), { five, week, account, status } = subscription;
    const poolKey = JSON.stringify([selection?.environmentId, selection?.instanceId, selection?.model]);
    if (poolKey !== poolSelection) { poolSelection = poolKey; manualPool = undefined; }
    const canRefresh = !!account && status !== "proxy" && !refreshing && !!frame?.canRefreshQuota;
    model = { frame, selection, context, breakdown, subscription, tps, flags, managed, children, refreshing };
    reload.disabled = !canRefresh;
    reload.setAttribute("aria-busy", String(!!refreshing));
    const urgent = five && week ? five.remainingPercent < week.remainingPercent ? five : week : week ?? five;
    const quotas = (flags.quotaWindow === "primary" ? [week ?? five] : flags.quotaWindow === "urgent" ? [urgent] : [five, week])
      .filter(item => flags.quota && item);
    const quotaLabel = flags.quota && managed && !quotas.length &&
      ["loading", "pendingVerification", "failed", "unavailable", "reconnecting", "reconnect", "pairingRequired", "noSource", "proxy"].includes(status) ? quotaStatusText(status) : "";
    const realSession = !selection?.isDraft && Boolean(frame?.detail || thread);
    const cacheRate = breakdown?.cacheRate, tpsText = tps && formatTps(tps);
    const cache = flags.cache && (cacheRate != null ? pct(cacheRate) : realSession ? "—" : "");
    const speed = flags.tps && (tpsText || (realSession ? "— tok/s" : ""));
    const percent = flags.context ? context?.usedPercent : null;
    const stale = account?.refreshFailed && !refreshing;
    const next = JSON.stringify([flags.hud, quotas, quotaLabel, speed, cache, percent, flags.quotaMode, stale]);
    if (signature !== next) {
      signature = next; parts = [];
      if (flags.hud) {
        if (quotaLabel) parts.push(part("quota-status", "", quotaLabel));
        for (const item of quotas) {
          const key = windowKind(item), node = part(key, key === "week" ? "周" : "5h", pct(percentOf(item, flags)));
          if (stale) {
            const dot = element(document, "i", "ir-stale-dot");
            dot.title = "过期配额";
            node.append(dot);
          }
          node.dataset.warning = warning(item.remainingPercent); parts.push(node);
        }
        if (cache) parts.push(part("cache", "缓存", cache));
        if (speed) parts.push(part("tps", "", speed));
        if (percent != null) parts.push(part("context", "", pct(percent), percent));
      }
      if (!parts.length) {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", quotaLabel, ...quotas.map(item => `${windowKind(item) === "week" ? "周" : "5h"} ${flags.quotaMode === "used" ? "已用" : "剩余"} ${pct(percentOf(item, flags))}`), flags.hud && speed ? tpsText || "输出速度暂无数据" : "",
        flags.hud && cache ? cacheRate == null ? "缓存命中暂无数据" : `缓存 ${cache}` : "", flags.hud && percent != null ? `上下文已用 ${pct(percent)}` : ""].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
  }
  return { mount, render, layout, show, isOpen: () => panel.matches(":popover-open"), dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}
