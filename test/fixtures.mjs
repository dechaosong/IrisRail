import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function temporary(test) {
  const dir = await mkdtemp(join(tmpdir(), "irisrail-test-"));
  test.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}

export const next = () => new Promise(resolve => setImmediate(resolve));

export function sample(threadId = "thread:1", provider = "demo-primary") {
  return {
    id: threadId, projectId: "project", title: `会话 ${threadId}`, providerInstanceId: provider,
    modelSelection: { instanceId: provider, model: "m1" }, status: "completed",
    latestRunStartedAt: "2026-11-01T00:00:00Z", latestRunCompletedAt: "2026-11-01T00:02:00Z",
    createdAt: "2026-10-01T00:00:00Z", activeProviderThreadId: "provider-thread"
  };
}

export const shell = (thread = sample(), sequence = 3) => ({ snapshotSequence: sequence, threads: [thread], archivedThreads: [] });
export const bounded = (id = "thread:1") => ({ snapshotSequence: 7, hasMoreHistory: false, historyCursor: null, projection: {
  thread: sample(id), providerThreads: [], providerTurns: [], visibleTurnItems: []
} });

export const quota = (label = "测试") => ({ version: 1, accounts: [
  { id: "account", label, providerInstanceId: "demo-primary", windows: [
    { id: "5h", label: "5h", kind: "session", usedPercent: 12.5, resetsAt: "2028-02-29T12:34:56Z" }
  ] }
] });
