import { slots, splitKey, realRows } from "./selectors.js";

export function routeRef(href) {
  const url = new URL(href);
  const path = url.hash.startsWith("#/") ? url.hash.slice(1).split(/[?#]/)[0] : url.pathname;
  const parts = path.split("/").filter(Boolean);
  if (parts.length !== 2 || ["draft", "settings", "projects", "threads", "linked"].includes(parts[0])) return null;
  try {
    return { environmentId: decodeURIComponent(parts[0]), threadId: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
}

export function sameRef(left, right) {
  return !!left && !!right && left.environmentId === right.environmentId && left.threadId === right.threadId;
}

export async function navigateThread(key, page = window) {
  const ref = splitKey(key);
  if (!ref) throw new Error("无效的会话标识");
  const row = realRows(page.document.querySelector(slots.sidebar)).find(item => item.dataset.threadItem === key);
  const button = row?.querySelector(slots.button);
  if (button) return button.click();
  if (page.__TSR_ROUTER__?.navigate) {
    return page.__TSR_ROUTER__.navigate({ to: "/$environmentId/$threadId", params: ref });
  }
  const request = new page.CustomEvent("irisrail:navigate:v1", { detail: JSON.stringify(ref), cancelable: true });
  if (page.document.dispatchEvent(request)) throw new Error("T3 路由尚未就绪，请展开会话所在分区");
}

export function projectDraftButton(ref, projectId, page, project) {
  const sidebar = page.document.querySelector(slots.sidebar);
  let path = project?.id === projectId ? project.workspaceRoot?.trim() : null;
  if (path && !/^(?:\/|\\|[A-Za-z]:[\\/])$/.test(path)) path = path.replace(/[\\/]+$/, "");
  if (path && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)) path = path.replaceAll("/", "\\").toLowerCase();
  return path && Array.from(sidebar?.querySelectorAll("button[data-sidebar-action-for]") ?? [])
    .find(item => item.dataset.sidebarActionFor === `folder:${ref.environmentId}:${path}`);
}

export function openProjectDraft(ref, projectId, page = window, project) {
  if (!projectId || !sameRef(ref, routeRef(page.location.href))) return false;
  const sidebar = page.document.querySelector(slots.sidebar);
  const projectButton = projectDraftButton(ref, projectId, page, project);
  if (projectButton && !projectButton.disabled) { projectButton.click(); return true; }
  const button = sidebar?.querySelector(slots.newThread);
  const currentRow = realRows(sidebar).find(row => row.dataset.threadItem === `${ref.environmentId}:${ref.threadId}`);
  if (!button || button.disabled || currentRow?.querySelector(slots.button)?.getAttribute("aria-current") !== "page" ||
      !page.document.querySelector(slots.composer)) throw new Error("已归档。当前窗口缺少可核实的原项目草稿入口。");
  button.dispatchEvent(new page.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
  return true;
}
