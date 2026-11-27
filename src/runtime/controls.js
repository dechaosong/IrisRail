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
  return { host, shadow };
}

const paths = {
  archive: "M3 4h18v5H3z M5 9v11h14V9 M10 13h4",
  star: "m12 2.8 2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z",
  up: "m6 11 6-6 6 6 M12 5v14", down: "m6 13 6 6 6-6 M12 19V5",
  close: "m6 6 12 12 M18 6 6 18", chevron: "m6 9 6 6 6-6",
  gear: "m9 3 .6-1h4.8l.6 2 2 .9 2-.5 2.3 4-1.4 1.5v2.4l1.4 1.5-2.3 4-2-.5-2 .9-.6 2H9.6l-.6-2-2-.9-2 .5-2.3-4 1.4-1.5v-2.4L2.7 9.4l2.3-4 2 .5 2-.9z M15.2 11.7a3.2 3.2 0 1 0-6.4 0 3.2 3.2 0 0 0 6.4 0z",
  more: "M4 12h1 M11.5 12h1 M19 12h1", bolt: "m13 2-9 12h7l-1 8 10-13h-7z",
  refresh: "M20 7v5h-5 M19.4 10a7.5 7.5 0 1 0-.8 6",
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
  if (name === "prism") svg.append(svgNode(document, "path", { d: "m11 17 4-7 6 1-6 10H5", class: "ir-prism-edge" }));
  return svg;
}
export function iconButton(document, name, label, run) {
  const button = control(document, "", label, run);
  button.classList.add("ir-icon");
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

export const featureLabels = {
  hud: "显示底部仪表栏", quota: "显示套餐配额", context: "显示上下文占用", tps: "显示输出速度 (TPS)", cache: "显示缓存命中率",
  status: "会话状态色条", duration: "显示会话耗时", actions: "悬停快捷归档与收藏", order: "允许上下调整顺序",
  rail: "显示顶部收藏栏", hideLocalMachine: "隐藏本机设备名"
};

export const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲"
};
