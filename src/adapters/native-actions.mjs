import { validOrderKey } from "./order.mjs";
import { sameRef } from "./navigation.js";

const reorderTypes = new Set(["thread.pin.reorder", "thread.active.reorder"]);
const actions = new Set(["thread.archive", "thread.unarchive", "thread.mark-unread", "thread.pin", "thread.unpin", "thread.fork", ...reorderTypes]);
const liveStates = new Set(["queued", "preparing", "starting", "running", "waiting"]);

export function isRunning(thread) {
  return !!thread && (!!thread.activeRunId || liveStates.has(thread.status) || liveStates.has(thread.activityRunStatus));
}

export function buildCommand(type, threadId, orderKey, commandId = crypto.randomUUID()) {
  if (!actions.has(type) || typeof threadId !== "string" || !threadId.trim() || typeof commandId !== "string" || !commandId.trim()) throw new Error("不支持的会话操作");
  if (type === "thread.fork") {
    const { targetThreadId, title, sideChat } = orderKey ?? {};
    if (sideChat !== undefined || typeof targetThreadId !== "string" || !targetThreadId.trim() ||
        (title !== undefined && typeof title !== "string")) throw new Error("无效的聊天分支参数");
    const name = title?.trim();
    return { type, commandId, createdBy: "user", creationSource: "web", sourceThreadId: threadId,
      targetThreadId, sourcePoint: { type: "latest_stable" }, ...(name && { title: name }) };
  }
  if ((reorderTypes.has(type) || orderKey !== undefined) && !validOrderKey(orderKey)) throw new Error("无效的 orderKey");
  if (orderKey !== undefined && !reorderTypes.has(type) && type !== "thread.pin") throw new Error("此操作不接受 orderKey");
  return { type, commandId, threadId, ...(orderKey === undefined ? {} : { orderKey }) };
}

export function actionClient(connectionFor) {
  return async (ref, type, key, commandId) => {
    const connection = connectionFor(ref.environmentId);
    if (!connection?.dispatch || connection.environmentId !== ref.environmentId) throw new Error("请先在 IrisRail 中配对此环境");
    return connection.dispatch(buildCommand(type, ref.threadId, key, commandId));
  };
}

export async function archiveThread(ref, options) {
  const thread = options.thread();
  if (!thread || isRunning(thread)) return "blocked";
  let confirmed = false;
  if (options.guardScheduledArchive && await options.isScheduled?.(thread)) {
    if (!await options.confirmScheduled(thread.title)) return "cancelled";
    confirmed = true;
  }
  if (!confirmed && options.confirmArchive && !await options.confirm(thread.title)) return "cancelled";
  const currentThread = options.thread();
  if (!currentThread || isRunning(currentThread)) return "blocked";
  const href = options.href();
  const revision = options.routeRevision?.();
  const wasOpen = sameRef(options.current(), ref);
  await options.dispatch(ref, "thread.archive");
  let departure;
  const onDraft = () => departure?.href && options.href() === departure.href && options.routeRevision?.() === departure.revision;
  options.undo(async () => {
    const restorePage = onDraft();
    await options.dispatch(ref, "thread.unarchive");
    if (restorePage && onDraft()) await options.back?.(ref);
  });
  if (wasOpen && options.href() === href && options.routeRevision?.() === revision) departure = await options.draft(ref, thread.projectId);
  return "archived";
}
