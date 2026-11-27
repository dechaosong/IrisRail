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

export function loadValue(storage, key, fallback) {
  try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; }
}

export function boxOf(node) {
  if (!node?.isConnected) return null;
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? box : null;
}

export const featureLabels = {
  status: "侧栏状态色", duration: "会话耗时", actions: "行内操作", order: "原生分区排序",
  rail: "收藏导轨", hud: "输入框仪表条", context: "上下文占用", quota: "额度窗口", tpm: "输出 TPM"
};

export const statusLabels = {
  "waiting-approval": "等待审批", "waiting-input": "等待输入", running: "运行中",
  failed: "失败", "completed-unread": "完成未读", idle: "空闲"
};
