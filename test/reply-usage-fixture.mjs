// Synthetic v0.1.13 projection and the two AssistantMessageMeta placements.
export function replySnapshot(threadId = "main", input = 10000) {
  const runId = `run-${threadId}`, providerThreadId = `provider-${threadId}`, nodeId = `node-${threadId}`;
  const startedAt = "2026-12-04T09:14:08Z", completedAt = "2026-12-04T09:15:00Z";
  const item = { id: "item-answer", type: "assistant_message", threadId, runId, nodeId, providerThreadId,
    providerTurnId: "turn-1", messageId: "answer", phase: "final_answer", streaming: false, text: "Tide tables are ready." };
  return { snapshotSequence: 5, projection: { thread: { id: threadId, activeProviderThreadId: providerThreadId },
    runs: [{ id: runId, ordinal: 1, threadId, providerThreadId, status: "completed", startedAt, completedAt }],
    attempts: [{ id: "attempt-1", runId, providerThreadId, providerTurnId: "turn-1", startedAt }],
    nodes: [{ id: nodeId, threadId, runId }], providerThreads: [],
    providerTurns: [{ id: "turn-1", nodeId, runAttemptId: "attempt-1", providerThreadId, status: "completed", startedAt, completedAt,
      turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", hasSubagents: false, inputTokens: input,
        cachedInputTokens: 6400, outputTokens: 4200 } }],
    turnItems: [item], visibleTurnItems: [{ position: 0, sourceItemId: item.id, sourceThreadId: threadId, visibility: "local", item }] } };
}

export function replyRow(kind = "message", threadId = "main", messageId = "answer") {
  const meta = `<div class="flex items-center gap-2 text-xs tabular-nums"><button aria-label="Copy">⧉</button><button aria-label="Fork">⑂</button><button aria-label="Reply">↩</button><p class="text-muted-foreground text-xs tabular-nums">17:15</p></div>`;
  const body = kind === "message" ? `<div data-thread-find-text><div data-assistant-citation-source="${messageId}" data-assistant-citation-thread="${threadId}" data-assistant-citation-environment="a"><p>Tide tables are ready.</p></div></div>` : "";
  return `<div data-timeline-root="true"><div data-timeline-row-id="${kind}-${messageId}" data-timeline-row-kind="${kind}" data-message-id="${messageId}" ${kind === "message" ? 'data-message-role="assistant"' : ""}><div>${body}${meta}</div></div></div>`;
}
