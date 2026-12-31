export const noForkCheckpoint = "No stable source run was found for fork source latest_stable.";

// T3 records a rejected command too. A transport error alone says nothing about acceptance.
export function forkRejection(cause) {
  const reasons = cause?.reasons ?? cause;
  if (!Array.isArray(reasons)) return;
  const reason = reasons.find(item => item._tag === "Fail" && item.error?._tag === "OrchestrationV2DispatchCommandError" &&
    item.error.commandType === "thread.fork");
  if (reason) return reason.error.message === noForkCheckpoint ? "fork_no_checkpoint" : "fork_rejected";
}

export function forkCommand(threadId, options, commandId) {
  const { targetThreadId, title, sideChat } = options ?? {};
  if (sideChat !== undefined || typeof targetThreadId !== "string" || !targetThreadId.trim() ||
      (title !== undefined && typeof title !== "string")) throw new Error("无效的聊天分支参数");
  const name = title?.trim();
  // T3 replays the receipt by command ID. The same target must also work across the linked-machine bridge.
  return { type: "thread.fork", commandId: commandId ?? `irisrail:fork:${targetThreadId}`, createdBy: "user", creationSource: "web", sourceThreadId: threadId,
    targetThreadId, sourcePoint: { type: "latest_stable" }, ...(name && { title: name }) };
}
