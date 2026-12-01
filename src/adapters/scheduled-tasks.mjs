export async function readScheduledTasks(rpc, environmentId, signal) {
  const snapshot = await rpc.first("scheduledTasks.subscribe", {}, signal);
  if (!Array.isArray(snapshot?.tasks)) throw new Error("T3 未返回自动任务目录");
  return snapshot.tasks.map(({ id, title, threadId }) => ({ environmentId, taskId: id, label: title, threadId }));
}

export function scheduledTasksForThread(tasks, ref, frame) {
  if (!ref?.environmentId || !ref.threadId) return [];
  const sameThread = frame?.ref?.environmentId === ref.environmentId && frame.ref.threadId === ref.threadId;
  const observed = new Set(sameThread ? frame.detail?.scheduledRuns?.map(run => run.scheduledTaskId) : []);
  return tasks.filter(task => task.environmentId === ref.environmentId &&
    (task.threadId === ref.threadId || observed.has(task.taskId)));
}
