import { observeTranslations } from "./i18n.js";

export function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function control(document, text, label, run) {
  const button = element(document, "button", "ir-button", text);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", run);
  return button;
}

const sheets = new WeakMap();
export function shadowHost(document, kind) {
  const host = element(document, "div");
  host.dataset.irisrailHost = kind;
  const shadow = host.attachShadow({ mode: "open" });
  if (!sheets.has(document)) {
    const sheet = new document.defaultView.CSSStyleSheet();
    sheet.replaceSync("__IRISRAIL_CSS__");
    sheets.set(document, sheet);
  }
  shadow.adoptedStyleSheets = [sheets.get(document)];
  observeTranslations(document, shadow);
  return { host, shadow };
}

const paths = {
  panel: "M3 4h18v16H3z M15 4v16",
  trend: "M3 4v16h18 M6 15l4-5 4 2 5-7",
  chart: "M3 20h18 M6 16v-5 M12 16V5 M18 16V8",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6m0-10v.2",
  globe: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M2 12h20M12 2c5 5 5 15 0 20-5-5-5-15 0-20Z",
  trash: "M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 6l1 14h10l1-14M10 10v6m4-6v6",
  branch: "M6 5v14m12-13v2a5 5 0 0 1-5 5H6 M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4m0 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4m12-14a2 2 0 1 0 0 4 2 2 0 0 0 0-4",
  export: "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4",
  chat: "M20 11a7 7 0 0 1-7 7H8l-4 3v-6a7 7 0 0 1 6-11h3a7 7 0 0 1 7 7ZM9 11h.01m4 0h.01m4 0h.01",
  "side-chat": "M16 10a2 2 0 0 1-2 2H6.83a2 2 0 0 0-1.42.59l-2.2 2.2A.71.71 0 0 1 2 14.29V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z M20 9a2 2 0 0 1 2 2v10.29a.71.71 0 0 1-1.21.5l-2.2-2.2a2 2 0 0 0-1.42-.59H10a2 2 0 0 1-2-2v-1",
  archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4",
  rename: "m14 5 5 5 M4 20l4-1L20 7l-4-4L4 15z",
  pin: "m9 3 10 6-2 1-3 5 1 3-10-6 3-1 3-6z M8 14l-4 7",
  tasks: "m2 7 2 2 3-4 M10 7h11 M3 14h2 M10 14h11 M3 19h2 M10 19h8",
  chats: "M3 4h15v11H8l-5 4z M20 8h2v13l-5-3h-5",
  origin: "m10 5-7 6 7 6 M4 11h8a7 7 0 0 1 7 7", copy: "M8 8h12v13H8z M5 16H3V3h12v2",
  snooze: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M12 6v6l4 2", settle: "m4 12 5 5 11-11",
  "regenerate-title": "M4 10a8 8 0 1 1 1 8 M4 4v6h6", "filter-by-project": "M3 5h18l-7 8v5l-4 2v-7z",
  "project-settings": "M3 6h7l2 3h9v10H3z",
  up: "m5 14 7-7 7 7", down: "m5 10 7 7 7-7", context: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20 M12 2v10l7 6",
  close: "m6 6 12 12 M18 6 6 18", chevron: "m6 9 6 6 6-6",
  gear: "m9 3 .6-1h4.8l.6 2 2 .9 2-.5 2.3 4-1.4 1.5v2.4l1.4 1.5-2.3 4-2-.5-2 .9-.6 2H9.6l-.6-2-2-.9-2 .5-2.3-4 1.4-1.5v-2.4L2.7 9.4l2.3-4 2 .5 2-.9z M15.2 11.7a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0z",
  grip: "M9 5h.01 M15 5h.01 M9 12h.01 M15 12h.01 M9 19h.01 M15 19h.01",
  more: "M4 12h1 M11.5 12h1 M19 12h1", bolt: "m13 2-9 12h7l-1 8 10-13h-7z",
  refresh: "M20 7v5h-5 M19.4 10a7.5 7.5 0 1 0-.8 6",
  unread: "M22 10.5V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10.5 M2 7l10 6 3.5-2.1",
  prism: "m3 17 8-14 4 7-4 7z M5 21h10l6-10h-6"
};
export function svgNode(document, tag, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}
export function icon(document, name) {
  const svg = svgNode(document, "svg", { viewBox: "0 0 24 24", width: 14, height: 14, fill: "none", stroke: "currentColor",
    "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": true });
  svg.append(svgNode(document, "path", { d: paths[name] }));
  if (name === "unread") svg.append(svgNode(document, "circle", { cx: 19, cy: 6, r: 3, fill: "currentColor", stroke: "none" }));
  if (name === "prism") svg.append(svgNode(document, "path", { d: "m11 17 4-7 6 1-6 10H5", class: "ir-prism-edge" }));
  return svg;
}
const tooltips = new WeakMap(), tooltipLabels = new WeakMap();

export function tooltip(button, label) {
  if (tooltipLabels.get(button) === label) return;
  tooltipLabels.set(button, label);
  button.dataset.irTip = label;
  const active = tooltips.get(button.getRootNode());
  if (active?.owner === button) {
    if (label) active.tip.textContent = label;
    else { active.tip.hidePopover(); active.owner = null; }
  }
  if (button.hasAttribute("data-ir-tip-bound")) return;
  button.dataset.irTipBound = "";
  button.removeAttribute("title");
  const page = button.ownerDocument.defaultView;
  let timer;
  function hide() {
    page.clearTimeout(timer);
    const node = tooltips.get(button.getRootNode());
    if (node?.owner === button) { node.tip.hidePopover(); node.owner = null; }
  }
  function show() {
    page.clearTimeout(timer);
    timer = page.setTimeout(() => {
      const box = boxOf(button);
      if (!box || !button.dataset.irTip) return;
      const root = button.getRootNode(), scope = button.closest("dialog, [popover]") ?? root;
      let node = tooltips.get(root);
      if (!node) {
        const tip = element(button.ownerDocument, "div", "ir-tooltip");
        tip.popover = "manual"; tip.setAttribute("aria-hidden", "true");
        node = { tip }; tooltips.set(root, node);
      }
      const { tip } = node;
      if (tip.parentNode !== scope) scope.append(tip);
      node.owner = button;
      tip.textContent = button.dataset.irTip;
      if (!tip.matches(":popover-open")) tip.showPopover();
      tip.style.left = Math.max(4, Math.min(page.innerWidth - tip.offsetWidth - 4, (box.left + box.right - tip.offsetWidth) / 2)) + "px";
      tip.style.top = (box.top >= tip.offsetHeight + 8 ? box.top - tip.offsetHeight - 4 : box.bottom + 4) + "px";
    }, 80);
  }
  button.addEventListener("pointerenter", show);
  button.addEventListener("pointerleave", hide);
  button.addEventListener("focus", () => { if (button.matches(":focus-visible")) show(); });
  button.addEventListener("blur", hide);
  button.addEventListener("click", hide);
}

export function iconButton(document, name, label, run) {
  const button = control(document, "", label, run);
  button.classList.add("ir-icon");
  tooltip(button, label);
  button.append(icon(document, name));
  return button;
}

export function loadValue(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}

export function boxOf(node) {
  if (!node?.isConnected) return null;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? box : null;
}

export function positionUsagePopover(panel, anchor) {
  if (!panel.matches(":popover-open")) return;
  const page = panel.ownerDocument.defaultView, box = boxOf(anchor);
  const { height } = panel.getBoundingClientRect();
  const maxTop = page.innerHeight - height - 8;
  // The composer can hide its HUD when the viewport narrows. Keep the open
  // panel at its last visible position while the anchor is absent.
  const above = box ? box.top - height - 6 : (parseFloat(panel.style.top) || maxTop);
  const top = box && above < 8 ? box.bottom + 6 : above;
  if (box) panel.style.setProperty("--ir-anchor-right", `${box.right}px`);
  panel.style.top = `${Math.max(8, Math.min(maxTop, top))}px`;
}

export function dragScrolling(start, place, { boundary, range } = {}) {
  const page = start.ownerDocument.defaultView;
  let scroll, point, frame;
  for (let node = start; node; node = node.parentElement ?? node.getRootNode().host) {
    if (node.scrollHeight > node.clientHeight &&
        (node === start.ownerDocument.scrollingElement || /auto|scroll/.test(page.getComputedStyle(node).overflowY))) {
      scroll = node; break;
    }
    if (node === boundary) break;
  }
  const viewport = scroll === start.ownerDocument.scrollingElement;
  const scrollTarget = viewport ? start.ownerDocument : scroll;
  let scrollTop = scroll?.scrollTop;
  const anchor = scroll?.style.overflowAnchor;
  if (scroll) scroll.style.overflowAnchor = "none";
  function update() { if (point) place(point); }
  function scrolled() {
    if (scroll.scrollTop === scrollTop) return;
    scrollTop = scroll.scrollTop;
    update();
  }
  function step() {
    frame = 0;
    const box = viewport ? { left: 0, top: 0, right: page.innerWidth, bottom: page.innerHeight } : scroll.getBoundingClientRect();
    const { clientX, clientY } = point;
    if (clientX < box.left || clientX >= box.right || clientY < box.top - 96 || clientY > box.bottom + 96) return;
    const edge = 28, speed = clientY < box.top + edge ? -Math.min(edge, box.top + edge - clientY) :
      Math.min(edge, Math.max(0, clientY - box.bottom + edge));
    if (!speed) return;
    let distance = Math.ceil(Math.abs(speed) / 3);
    if (range) {
      const content = range.getBoundingClientRect();
      const available = speed > 0 ? content.bottom - clientY : clientY - content.top;
      distance = Math.min(distance, Math.max(0, Math.floor(available - 1)));
    }
    const before = scroll.scrollTop;
    scroll.scrollTop += Math.sign(speed) * distance;
    if (scroll.scrollTop !== before) { frame = page.requestAnimationFrame(step); scrolled(); }
  }
  scrollTarget?.addEventListener("scroll", scrolled);
  page.addEventListener("resize", update);
  return {
    move(event) { point = event; if (scroll && !frame) frame = page.requestAnimationFrame(step); },
    stop() {
      page.cancelAnimationFrame(frame);
      scrollTarget?.removeEventListener("scroll", scrolled); page.removeEventListener("resize", update);
      if (scroll?.style.overflowAnchor === "none") scroll.style.overflowAnchor = anchor;
    }
  };
}

export const featureLabels = {
  hud: "显示底部仪表栏", quota: "显示套餐配额", context: "显示上下文占用", tps: "显示输出速度 (TPS)", cache: "显示缓存命中率",
  status: "会话状态底色", rowStripe: "显示左侧亮条",
  subagents: "在侧栏显示子任务与关联聊天", subtaskStripe: "左侧状态亮条", subtaskTint: "状态渐变底色",
  composerSubtasks: "在输入框上方显示子任务", sideChatUnread: "提示侧聊未读回复", sideUsage: "在侧聊与子任务中显示用量明细",
  actions: "更多会话操作 (⋯)", notify: "后台待处理与完成提醒",
  hideLocalMachine: "隐藏本机设备名"
};
export const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲", "thread-wait": "等待子任务", blocked: "受阻"
};

export function statusLabel(status, request) {
  return status === "waiting-approval" && request?.kind === "auth_refresh" ? "需刷新鉴权" : statusLabels[status];
}
