export const noForkCheckpoint = "No stable source run was found for fork source latest_stable.";

export function forkCommand(threadId, options, commandId = crypto.randomUUID()) {
  const { targetThreadId, title, sideChat } = options ?? {};
  if (sideChat !== undefined || typeof targetThreadId !== "string" || !targetThreadId.trim() ||
      (title !== undefined && typeof title !== "string")) throw new Error("无效的聊天分支参数");
  const name = title?.trim();
  return { type: "thread.fork", commandId, createdBy: "user", creationSource: "web", sourceThreadId: threadId,
    targetThreadId, sourcePoint: { type: "latest_stable" }, ...(name && { title: name }) };
}
