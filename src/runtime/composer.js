import { usageWords } from "./usage-analysis.js";
import { translateSurface } from "./i18n.js";
import { element, control, icon, iconButton, svgNode, shadowHost, boxOf, positionUsagePopover } from "./controls.js";
import { modelDisplay } from "../adapters/selection.mjs";
import { choiceGroup, proxyQuotaNote, quotaStatusText } from "./settings.js";
import { quotaReadFailed, subscriptionView } from "../adapters/metrics.mjs";
import { throughputCard } from "./throughput-card.js";
import { formatTps } from "../adapters/throughput.mjs";
import { compact, formatCredits, observed, quotaPace, resetTime, windowKind } from "../adapters/usage.mjs";
import { quotaFreshUntil } from "../adapters/quota-cache.mjs";

const zeroRate = { value: 0, estimated: false };
const draftBreakdown = { input: 0, uncached: 0, cached: 0, written: 0, output: 0, cacheRate: null };
const awaitingFirstContext = { usedPercent: 0 };
const pct = value => `${Number(value.toFixed(1))}%`;
const tokens = value => value.toLocaleString("zh-CN");
const contextCount = value => value < 1000 ? tokens(value) : `${tokens(Math.round(value / 1000))}k`;
const warning = value => value <= 5 ? "critical" : value <= 20 ? "low" : "";
const percentOf = (window, flags) => flags.quotaMode === "used" ? window.usedPercent : window.remainingPercent;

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
  if ((textarea ? input.value : input.textContent).replaceAll("\u200b", "").length ||
      input.querySelector('[contenteditable="false"],img') || composer.querySelector('[data-chat-composer-expanded-image], [data-chat-composer-resting-images] img')) return "输入框已有草稿，请先清空或发送";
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

export function createComposer(document, actions, side = false) {
  const page = document.defaultView, { host, shadow } = shadowHost(document, side ? "side-hud" : "hud");
  const signal = new AbortController();
  const summary = control(document, "", "打开用量明细", () => open(!panel.matches(":popover-open")));
  summary.className = "ir-hud"; summary.setAttribute("aria-haspopup", "dialog"); summary.setAttribute("aria-expanded", "false");
  const probe = element(document, "div", "ir-hud ir-probe"); probe.setAttribute("aria-hidden", "true"); probe.inert = true;
  const panel = element(document, "section", "ir-detail ir-usage-detail"); panel.popover = "manual";
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "用量明细");
  const heading = element(document, "header", "ir-detail-head"), content = element(document, "div");
  function openSettings(tab) {
    open(false);
    actions.settings(summary, tab);
  }
  const gear = iconButton(document, "gear", "打开设置", () => openSettings(side ? "sideUsage" : undefined));
  const reload = iconButton(document, "refresh", side ? "刷新用量" : "刷新配额", () => actions.refreshQuota(model.selection?.instanceId));
  const update = control(document, "", "查看 Iris 更新", () => openSettings("updates"));
  update.className = "ir-update-chip";
  update.append(icon(document, "export"), element(document, "span", "", "有新版本"), icon(document, "chevron"));
  const sessionColumn = element(document, "div", "ir-usage-column"), quotaColumn = element(document, "div", "ir-usage-column");
  content.className = "ir-usage-sections";
  content.append(sessionColumn, quotaColumn);
  heading.append(element(document, "strong", "", "用量明细"), reload, gear); panel.append(heading, content);
  shadow.append(summary, probe, panel);
  let footer, group, controls, model = {}, parts = [], signature, displayed, timer, manualPool, poolSelection;
  const recentContext = new Map();
  function ringReading(frame, selection, context) {
    const draft = selection?.draftThreadKey, ref = frame?.ref;
    const key = draft ?? (ref?.threadId && `${ref.environmentId}:${ref.threadId}`);
    if (!key) return context;
    const last = recentContext.get(key);
    let reading = context;
    // T3 reserves a thread ID before sending. Only that thread inherits the draft's zero.
    if (draft) reading = last ?? awaitingFirstContext;
    else if (!frame.detail || (!context && last === awaitingFirstContext)) return last;
    if (reading !== last) {
      recentContext.delete(key);
      if (reading) {
        recentContext.set(key, reading);
        if (recentContext.size > 64) recentContext.delete(recentContext.keys().next().value);
      }
    }
    return draft ? context : reading;
  }
  function section(column, label) {
    const node = element(document, "section", "ir-metric-section");
    const title = element(document, "div", "ir-metric-title");
    const name = element(document, "strong", "", label);
    const badge = element(document, "small", "ir-source");
    title.append(name, badge); node.append(title); column.append(node);
    return { node, title, name, badge };
  }
  const contextSection = section(sessionColumn, "上下文窗口");
  contextSection.name.tabIndex = -1;
  contextSection.name.setAttribute("role", "heading");
  contextSection.name.setAttribute("aria-level", "2");
  const compactButton = control(document, "填入 /compact", "填入 /compact", () => {
    const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
    if (result) actions.notify(result); else open(false);
  });
  contextSection.title.classList.add("ir-context-title");
  contextSection.title.append(compactButton);
  const contextTotals = element(document, "div", "ir-context-totals");
  const contextUsed = element(document, "span", "ir-context-used");
  const contextPercent = element(document, "span", "ir-context-percent ir-reading");
  const percentNumber = document.createTextNode("");
  contextPercent.append(percentNumber, element(document, "span", "ir-percent-sign", "%"));
  contextUsed.append(element(document, "span", "ir-reading-label", "已用"), " ", contextPercent);
  const contextCounts = element(document, "span", "ir-metric-value");
  const thresholdLabel = element(document, "span", "ir-metric-value");
  thresholdLabel.hidden = true;
  contextTotals.append(contextUsed, contextCounts, thresholdLabel);
  const contextBar = element(document, "div", "ir-bar ir-context-bar");
  contextBar.setAttribute("role", "group");
  const legend = element(document, "div", "ir-context-legend");
  let hoveredContext, focusedContext;
  function bindContext(nodes, kind) {
    for (const node of nodes) {
      // A newly opened popover can place a threshold under a stationary pointer.
      node.addEventListener("pointermove", () => {
        if (hoveredContext !== kind) { hoveredContext = kind; focusContext(); }
      });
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
  const snapshotLabel = element(document, "strong"), coverage = element(document, "small", "ir-note");
  const inspect = control(document, "", "查看会话分析", () => {
    const target = model.frame?.ref;
    if (!target?.threadId) return;
    open(false);
    actions.inspect(target, { anchor:() => summary, back:() => open(true, inspect), allUsage:() => openSettings("用量统计"), compact:side ? undefined : () => {
      const result = fillCompact(document, footer?.closest('[data-slot="composer-host"]'));
      if (result) { open(true, inspect); actions.notify(result); } else open(false);
    } });
  });
  inspect.dataset.usageEntry = "session";
  const usageCaption = element(document, "div", "ir-usage-caption");
  usageCaption.translate = false; usageCaption.append(snapshotLabel, coverage);
  contextSection.node.append(contextTotals, contextBar, legend, usageCaption, tokenGrid, inspect);
  const overview = section(sessionColumn, "会话概览");
  overview.badge.hidden = true;
  const metrics = element(document, "dl", "ir-kv-list");
  overview.node.append(metrics);
  const throughput = side ? null : throughputCard(document);
  if (throughput) quotaColumn.append(throughput.node);
  let overviewSignature;
  const quotaSection = section(quotaColumn, "");
  quotaSection.node.classList.add("ir-quota-card");
  const planHeading = element(document, "div", "ir-quota-heading");
  const quotaStamp = element(document, "small", "ir-quota-stamp");
  quotaSection.name.replaceWith(planHeading);
  planHeading.append(quotaSection.name, quotaStamp);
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
  const viewConnection = control(document, "查看连接", "查看连接", () => openSettings("本机连接"));
  quotaBanner.append(quotaNotice, retry, viewConnection);
  const quotaBody = element(document, "div", "ir-quota-body");
  quotaBody.id = "ir-quota-pools";
  poolTabs.buttons.forEach((button, index) => {
    button.id = `ir-quota-pool-${index}`;
    button.setAttribute("aria-controls", quotaBody.id);
  });
  quotaSection.node.append(quotaBanner, poolTabs.group, quotaBody);
  function disclosure(section, name, key) {
    const title = section.firstElementChild, body = element(document, "div");
    const reading = element(document, "small", "ir-note ir-fold-reading");
    const toggle = control(document, "", name, () => {
      body.hidden = !body.hidden;
      section.toggleAttribute("data-collapsed", body.hidden);
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      reading.hidden = !body.hidden;
      positionPanel();
    });
    section.dataset.usageFold = key;
    body.id = `ir-fold-${key}`;
    body.append(...[...section.children].slice(1));
    section.append(body);
    toggle.className = "ir-fold-toggle";
    toggle.setAttribute("aria-expanded", "true");
    toggle.setAttribute("aria-controls", body.id);
    toggle.append(icon(document, "chevron"));
    reading.translate = false;
    reading.hidden = true;
    title.append(reading, toggle);
    return reading;
  }
  const overviewSummary = disclosure(overview.node, "会话概览", "overview");
  const speedSummary = throughput && disclosure(throughput.node, "吞吐速率", "speed");
  const quotaSummary = disclosure(quotaSection.node, "套餐配额", "quota");
  const stats = control(document, "", "所有会话用量", () => openSettings("用量统计"));
  stats.dataset.usageEntry = "all";
  const bottom = element(document, "footer", "ir-usage-footer"); bottom.append(stats); content.append(bottom);
  for (const button of [inspect, stats]) {
    button.append(element(document, "span"), element(document, "small", "ir-note"), icon(document, "chevron"));
    button.translate = false;
  }
  snapshotLabel.translate = false;
  const watched = new Set();
  const resize = new page.ResizeObserver(() => layout());
  resize.observe(panel);
  page.addEventListener("resize", () => {
    panel.removeAttribute("data-wide");
    positionPanel();
  }, { signal: signal.signal });
  function watch(nodes) {
    for (const node of watched) if (!nodes.includes(node)) { resize.unobserve(node); watched.delete(node); }
    for (const node of nodes) if (!watched.has(node)) { watched.add(node); resize.observe(node); }
  }
  function positionPanel() {
    if (!panel.matches(":popover-open")) return;
    if (!panel.hasAttribute("data-wide") && page.innerWidth >= 480) {
      const anchor = boxOf(summary);
      // Reserve the same viewport margin and anchor gap as positionUsagePopover.
      const space = anchor && Math.max(anchor.top, page.innerHeight - anchor.bottom) - 14;
      if (panel.scrollHeight > panel.clientHeight + 1 || (anchor && panel.offsetHeight > space)) panel.setAttribute("data-wide", "");
    }
    positionUsagePopover(panel, summary);
  }
  function open(yes, focusTarget = gear) {
    if (yes && host.isConnected) {
      const opening = !panel.matches(":popover-open");
      if (opening) { panel.removeAttribute("data-wide"); panel.showPopover(); }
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
        event.composedPath().some(node => ["modal", "usage-analysis"].includes(node.dataset?.irisrailHost))) return;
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
    const { context, frame, receipts, breakdown } = model;
    const english = actions.lang?.() === "en";
    for (const [button, label] of [[inspect, "查看会话分析"], [stats, "所有会话用量"]]) {
      const name = english ? usageWords[label] : label;
      const caption = button.querySelector("span");
      if (caption.textContent !== name) {
        caption.textContent = button.title = name;
        button.setAttribute("aria-label", name);
      }
    }
    inspect.hidden = !model.frame?.ref?.threadId || model.selection?.isDraft;
    stats.querySelector("small").textContent = english ? "In settings" : "在设置中查看";
    const entryNote = inspect.querySelector("small");
    entryNote.textContent = receipts?.calls ? (english ? `${receipts.calls} model turns` : `${receipts.calls} 个模型回合`) : "";
    snapshotLabel.textContent = english ? usageWords["快照用量"] : "快照用量";
    coverage.textContent = ""; coverage.removeAttribute("title");
    if (receipts) {
      const label = receipts.cropped ? (english ? "Snapshot totals" : "快照内累计") : (english ? "Session totals" : "会话累计");
      snapshotLabel.textContent = label;
      const partial = receipts.partial ?? 0, recovered = receipts.recovered ?? 0, counted = receipts.full + partial + recovered;
      const extras = [];
      if (partial) extras.push(english ? `${partial} partial` : `${partial} 条部分`);
      if (recovered) extras.push(english ? `${recovered} recovered` : `${recovered} 条补算`);
      coverage.textContent = extras.length
        ? english ? `${counted}/${receipts.calls} receipts (${extras.join(", ")})` : `${counted}/${receipts.calls} 条回执（含 ${extras.join("、")}）`
        : `${receipts.full}/${receipts.calls} ${english ? "complete receipts" : "条完整回执"}`;
      coverage.title = english ? `${receipts.cacheCalls} with cache counts · ${receipts.missingRuns} runs without requests` :
        `${receipts.cacheCalls} 条有缓存字段 · ${receipts.missingRuns} 个回合缺少请求记录`;
    }
    usageCaption.hidden = !breakdown;
    contextSection.node.hidden = !context && !breakdown && inspect.hidden;
    if (!context && !breakdown) {
      contextTotals.hidden = contextBar.hidden = legend.hidden = compactButton.hidden = true;
      tokenGrid.replaceChildren(); contextSection.badge.textContent = "";
      return;
    }
    contextSection.badge.textContent = context?.compacted ? "已压缩" : frame?.detailSource === "cached" ? "缓存快照" : "会话快照";
    compactButton.hidden = side || !(context?.usedPercent != null &&
      (context.usedPercent >= 65 || context.usedPercent >= (context.autoCompactThreshold ?? Infinity)));
    contextTotals.hidden = !context;
    contextBar.hidden = context?.usedPercent == null;
    legend.hidden = !context?.segments?.length;
    if (context) {
      const text = format => `${format(context.usedTokens)}${context.maxTokens ? ` / ${format(context.maxTokens)}` : ""} tokens`;
      contextCounts.textContent = text(contextCount);
      contextCounts.title = text(tokens);
      const percent = context.usedPercent;
      contextUsed.hidden = percent == null;
      if (percent != null) {
        percentNumber.data = percent.toFixed(1);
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
    poolTabs.group.hidden = !otherPool;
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
    const hasReading = hasCredits || account?.resetCredits != null || windows.length > 0;
    const pending = refreshing || account?.refreshing;
    const needsPairing = ["pairingRequired", "reconnect"].includes(frame?.quotaState);
    const reconnecting = frame?.quotaState === "reconnecting";
    const failed = !pending && !reconnecting && !needsPairing && status !== "needsUsageAccess" && quotaReadFailed(account);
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
    quotaStamp.textContent = hasReading ? observed(checkedAt, stale) : "";
    quotaStamp.title = checkedAt ?? "";
    quotaStamp.hidden = !quotaStamp.textContent;
    const mode = flags.quotaMode === "used" ? "已用" : "剩余";
    const ordered = [...windows].sort((a, b) => Number(windowKind(b) === "five") - Number(windowKind(a) === "five"));
    const now = Date.now(), cards = element(document, "div", "ir-quota-windows");
    cards.dataset.dual = String(ordered.length > 1);
    if (ordered.length) quotaBody.append(cards);
    for (const item of ordered) {
      const percent = percentOf(item, flags), kind = windowKind(item), reset = resetTime(item.resetsAt, now);
      const pace = quotaPace(item, now, flags.quotaMode, stale || item.stale, item.checkedAt ?? checkedAt);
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
    if (account?.resetCredits != null || hasCredits) {
      const balances = element(document, "dl", "ir-kv-list");
      function addBalance(name, text) {
        const row = element(document, "div", "ir-kv-row ir-credit-line");
        const label = element(document, "dt", "ir-reading-label", name);
        const value = element(document, "dd", "", text);
        row.append(label, value); balances.append(row);
        return value;
      }
      if (account.resetCredits != null) addBalance("额度重置卡", `${account.resetCredits} 张`);
      if (hasCredits) {
        const value = addBalance("可用点数", formatCredits(account.creditsBalance));
        value.className = "ir-credit-value"; value.title = String(account.creditsBalance);
      }
      quotaBody.append(balances);
    }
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
    {
      const first = ordered.find(item => windowKind(item) === "week") ?? ordered[0];
      const english = actions.lang?.() === "en";
      const period = first && ({ week:english ? "Weekly" : "周", five:"5h" }[windowKind(first)] || first.label || "");
      const modeLabel = flags.quotaMode === "used" ? (english ? "used" : "已用") : (english ? "left" : "剩余");
      const value = first && pct(percentOf(first, flags));
      const summary = first && (english ? `${period} ${value} ${modeLabel}` : `${period}${modeLabel} ${value}`);
      quotaSummary.translate = true;
      quotaSummary.textContent = (!quotaBanner.hidden && quotaNotice.textContent) || summary || quotaSection.badge.textContent || quotaStatusText(status);
    }
    // The English quota notes can wrap onto another line. Position the open
    // popover using that height before the pointer can reach its toolbar.
    if (actions.lang?.() === "en") translateSurface(document, quotaSection.node);
  }
  function detail() {
    if (!side && actions.updateVersion()) { if (!update.parentElement) heading.insertBefore(update, reload); }
    else update.remove();
    renderContext();
    const { frame, selection, breakdown, tps, chart, flags, children } = model;
    const hit = flags?.cache && breakdown?.cacheRate != null ? pct(breakdown.cacheRate) : "—";
    const rows = [
      ["当前模型", modelDisplay(selection, frame?.config)],
      ["缓存命中", flags?.cache && hit]
    ];
    overviewSummary.textContent = hit;
    overviewSummary.title = `${actions.lang?.() === "en" ? "Cache hit rate" : "缓存命中率"} ${hit}`;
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
    if (throughput) {
      throughput.node.hidden = !flags?.tps;
      speedSummary.textContent = tps ? formatTps(tps) : "—";
      if (flags?.tps) throughput.update(tps, chart, model.session, model.waitingHint);
    }
    renderQuota();
  }
  function mount(pane) {
    const match = [...(pane ?? document).querySelectorAll('[data-chat-composer-footer="true"]')].find(node =>
      !node.closest("[inert]") && node.closest("[data-side-chat-pane]") === (pane ?? null) && boxOf(node));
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
    if (!host.isConnected || !controls) return;
    const px = value => parseFloat(value) || 0;
    const style = page.getComputedStyle(group), native = page.getComputedStyle(controls);
    const widths = nodes => nodes.reduce((sum, node) => sum + node.getBoundingClientRect().width, 0);
    const shown = nodes => [...nodes].filter(node => node !== host && node !== controls && boxOf(node) && !["absolute", "fixed"].includes(page.getComputedStyle(node).position));
    const others = shown(group.children), items = shown(controls.children);
    const fullControls = widths(items) + Math.max(0, items.length - 1) * px(native.columnGap) + px(native.paddingLeft) + px(native.paddingRight);
    // The native side picker can truncate its label and put secondary controls in its own overflow.
    // Use a stable width budget there so showing the HUD cannot make its own space disappear.
    const reserved = side ? Math.min(144, Math.max(72, group.clientWidth * .4)) : Math.max(44, fullControls);
    const available = group.clientWidth - px(style.paddingLeft) - px(style.paddingRight) - widths(others) -
      (others.length + 1) * px(style.columnGap) - reserved;
    const hidden = native.display === "none" || !boxOf(footer) || (!side && page.matchMedia("(max-width: 479px)").matches);
    const sizes = new Map([...probe.querySelectorAll(".ir-part")].map(node => [node.dataset.part, node.getBoundingClientRect().width]));
    const gap = px(page.getComputedStyle(probe).columnGap), dot = probe.querySelector(".ir-dot-sep")?.getBoundingClientRect().width ?? 0;
    const fits = list => 12 + list.reduce((sum, node) => sum + (sizes.get(node.dataset.part) ?? 0), 0) + Math.max(0, list.length - 1) * (2 * gap + dot + 4) <= available;
    const withoutTps = parts.filter(node => node.dataset.part !== "tps");
    const withoutCache = withoutTps.filter(node => node.dataset.part !== "cache");
    const primary = withoutCache.filter(node => node.dataset.part !== "five" || !model.subscription?.week);
    const context = primary.filter(node => node.dataset.part === "context");
    const selected = hidden ? [] : [parts, withoutTps, withoutCache, primary, context.length ? context : primary.slice(0, 1)]
      .find(list => list.length && fits(list)) ?? (side ? context : []);
    host.toggleAttribute("data-context-icon", side && !!context.length && !fits(context));
    const key = signature + "/" + selected.map(node => node.dataset.part).join(",");
    if (displayed !== key) { displayed = key; fill(summary, selected); }
    host.dataset.collapsed = String(!selected.length);
    summary.hidden = !selected.length;
    if (summary.hidden && panel.matches(":popover-open")) open(false); else positionPanel();
  }
  function render(frame, selection, tps, flags, managed, refreshing, thread, children, chart, session) {
    const draftModel = selection?.isDraft && frame?.config?.providers?.find(item => item.instanceId === selection.instanceId)
      ?.models?.find(item => item.slug === selection.model);
    const context = frame?.detail?.context ?? (selection?.isDraft ? { usedTokens: 0, usedPercent: 0,
      maxTokens: draftModel?.contextWindowTokens ?? draftModel?.maxContextTokens } : null);
    const totals = frame?.detail?.receiptTotals;
    const receipts = !selection?.isDraft && totals?.calls ? totals : null;
    const breakdown = receipts ? { ...receipts, cacheRate: receipts.rate } : selection?.isDraft ? draftBreakdown : frame?.detail?.breakdown;
    if (selection?.isDraft) tps = zeroRate;
    const subscription = subscriptionView(frame, selection, managed), { five, week, account, status } = subscription;
    const poolKey = JSON.stringify([selection?.environmentId, selection?.instanceId, selection?.model]);
    if (poolKey !== poolSelection) { poolSelection = poolKey; manualPool = undefined; }
    const canRefresh = !!account && status !== "proxy" && !refreshing && !!frame?.canRefreshQuota;
    const waitingHint = tps?.running && tps.value === 0 ? "任务运行中，近 5 秒未收到新的输出样本" : "";
    model = { frame, selection, context, receipts, breakdown, subscription, tps, chart, session, waitingHint, flags, managed, children, refreshing };
    const busy = !!refreshing || (side && !!frame?.detailPending);
    reload.disabled = side ? !frame?.canRefreshDetail || busy : !canRefresh;
    reload.setAttribute("aria-busy", String(busy));
    const urgent = five && week ? five.remainingPercent < week.remainingPercent ? five : week : week ?? five;
    const quotas = (flags.quotaWindow === "primary" ? [week ?? five] : flags.quotaWindow === "urgent" ? [urgent] : [five, week])
      .filter(item => flags.quota && item);
    const quotaLabel = flags.quota && managed && !quotas.length &&
      ["loading", "pendingVerification", "failed", "unavailable", "reconnecting", "reconnect", "pairingRequired", "noSource", "proxy"].includes(status) ? quotaStatusText(status) : "";
    const hasConversation = selection?.isDraft || frame?.detail || thread;
    const cacheRate = breakdown?.cacheRate, tpsText = tps && formatTps(tps);
    const cache = flags.cache && (cacheRate != null ? pct(cacheRate) : hasConversation ? "—" : "");
    const speed = flags.tps && (tpsText || (hasConversation ? "— tok/s" : ""));
    const reading = ringReading(frame, selection, context);
    const percent = flags.context ? reading?.usedPercent : null;
    let contextHint = "";
    if (flags.context && selection) {
      if (reading === awaitingFirstContext) contextHint = "等待首次上下文用量";
      else if (percent != null) contextHint = `上下文已用 ${pct(percent)}`;
      else if (reading?.usedTokens != null) contextHint = `上下文已用 ${tokens(reading.usedTokens)} tokens`;
      else contextHint = "上下文用量暂无数据";
    }
    const stale = account?.refreshFailed && !refreshing;
    const next = JSON.stringify([flags.hud, quotas, quotaLabel, speed, waitingHint, cache, percent, contextHint, flags.quotaMode, stale]);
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
        if (speed) {
          const node = part("tps", "", speed);
          node.title = waitingHint || "最近 5 秒的输出速度"; parts.push(node);
        }
        if (contextHint) {
          const value = percent != null ? pct(percent) : reading?.usedTokens != null ? compact(reading.usedTokens) : "—";
          const node = part("context", "", value, percent ?? 0);
          node.title = contextHint;
          parts.push(node);
        }
      }
      if (!parts.length) {
        const compact = element(document, "span", "ir-part"); compact.dataset.part = "settings";
        compact.append(icon(document, "gear")); parts.push(compact);
      }
      fill(probe, parts);
      summary.setAttribute("aria-label", ["打开用量明细", quotaLabel, ...quotas.map(item => `${windowKind(item) === "week" ? "周" : "5h"} ${flags.quotaMode === "used" ? "已用" : "剩余"} ${pct(percentOf(item, flags))}`), flags.hud && speed ? tpsText || "输出速度暂无数据" : "", flags.hud && speed && waitingHint,
        flags.hud && cache ? cacheRate == null ? "缓存命中暂无数据" : `缓存 ${cache}` : "", flags.hud && contextHint].filter(Boolean).join("，"));
    }
    if (panel.matches(":popover-open")) detail();
    layout();
    return subscription;
  }
  return { mount, render, layout, show, isOpen: () => panel.matches(":popover-open"), dispose() { open(false); signal.abort(); resize.disconnect(); host.remove(); } };
}
