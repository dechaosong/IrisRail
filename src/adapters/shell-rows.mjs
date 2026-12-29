import { modelSlug, reasoningEffort } from "./selection.mjs";

const threadFields = ["id", "projectId", "title", "runtimeMode", "worktreePath", "readOnly", "providerInstanceId", "status", "activeRunId", "activityRunStatus", "activityRunStartedAt",
  "latestUserAuthoredMessageAt", "latestUserMessageAt", "latestRunId", "latestRunRequestedAt", "latestRunStartedAt", "latestRunCompletedAt", "latestRunStopRequested",
  "latestRunQuiet", "lastVisitedAt", "createdAt", "updatedAt", "archivedAt",
  "deletedAt", "pinnedAt", "pinOrderKey", "activeOrderKey", "settledAt", "unsettledAt", "snoozedUntil", "interactionMode", "hasActionableProposedPlan"];

export function modelData(thread) {
  const effort = reasoningEffort(thread.modelSelection?.options);
  return { model: modelSlug(thread.modelSelection?.model), ...(effort && { effort }) };
}

export function rowData(thread) {
  const { lineage, delegatedFrom, pendingRuntimeRequest: request } = thread;
  // Keep the newest mark for ordering and notification identity, without task descriptions.
  let action;
  for (const task of thread.pendingBackgroundTasks ?? []) {
    if (task.needsUserAction !== true) continue;
    if (!action || !action.needsUserActionAt || task.needsUserActionAt > action.needsUserActionAt) action = task;
  }
  const relationship = lineage?.sideChat ? "side_chat" : lineage?.workflowStep ? "workflow_step" :
    lineage?.relationshipToParent ?? thread.relationshipToParent;
  return {
    ...Object.fromEntries(threadFields.map(field => [field, thread[field]])),
    providerInstanceId: thread.modelSelection?.instanceId ?? thread.providerInstanceId, ...modelData(thread),
    ...(thread.providerInstanceId && thread.modelSelection?.instanceId && thread.providerInstanceId !== thread.modelSelection.instanceId &&
      { executorInstanceId: thread.providerInstanceId }),
    ...(Number.isSafeInteger(thread.itemCount) && thread.itemCount >= 0 && { itemCount: thread.itemCount }),
    ...(thread.activeProviderThreadId !== undefined && { activeProviderThreadId: thread.activeProviderThreadId }),
    creationSource: thread.creationSource,
    rootThreadId: lineage?.rootThreadId ?? thread.rootThreadId ?? null,
    parentThreadId: lineage?.parentThreadId ?? thread.parentThreadId,
    relationshipToParent: relationship,
    ...(action && { needsUserAction: true, needsUserActionAt: action.needsUserActionAt }),
    ...(thread.forkedFrom?.type === "run" && thread.forkedFrom.threadId && thread.forkedFrom.runId && {
      forkedFrom: { type: "run", threadId: thread.forkedFrom.threadId, runId: thread.forkedFrom.runId }
    }),
    ...(thread.blockedOnThreadWait === true && {
      blockedOnThreadWait: true,
      waitingChildIds: [...new Set((thread.pendingBackgroundTasks ?? []).filter(task =>
        task.kind === "subagent" && task.childThreadId && (!task.runId || task.runId === thread.activeRunId)
      ).map(task => task.childThreadId))]
    }),
    ...((thread.pendingBackgroundTasks ?? []).some(task => task.awaited === true ||
      task.kind === "subagent" || task.kind === "background_task" ||
      (thread.latestRunBackgroundWake === true && task.kind === "monitor" && !task.taskId?.startsWith("pull-request-watch:"))) &&
      { completionHeld: true }),
    delegatedFrom: delegatedFrom && { environmentId: delegatedFrom.environmentId, threadId: delegatedFrom.threadId },
    pendingRuntimeRequest: request && { kind: request.kind, blocking: request.blocking, id: request.id, createdAt: request.createdAt, userOnly: request.userOnly }
  };
}
