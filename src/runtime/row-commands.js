export const commandNames = {
  archive: "归档会话", unread: "标为未读", branch: "创建聊天分支", rename: "重命名会话", pin: "置顶会话",
  tasks: "查看子任务", chats: "查看关联聊天", origin: "查看来源会话", snooze: "暂缓", copy: "复制", settle: "收尾会话",
  delete: "删除会话", mute: "静音完成提醒", export: "导出 Markdown", "regenerate-title": "重新生成标题", context: "查看上下文窗口",
  "filter-by-project": "按项目筛选", "project-settings": "项目设置", up: "上移一位", down: "下移一位", customize: "自定义快捷操作…"
};
export const menuChoices = Object.keys(commandNames).filter(id => id !== "customize");
export const iconChoices = menuChoices.filter(id => id !== "delete");
export const extensionChoices = ["branch", "tasks", "chats", "origin", "context", "mute", "export"];
export const menuDefaults = ["rename", "pin", "tasks", "chats", "origin", "delete"];

export function selectedCommands(value, choices, limit = choices.length) {
  return [...new Set(value)].filter(id => choices.includes(id)).slice(0, limit);
}
