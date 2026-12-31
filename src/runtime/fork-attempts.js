import { splitKey } from "../adapters/selectors.js";

// Keep only the target ID, scoped to this tab, environment and source conversation.
// A lost response can outlive a reload. A confirmed fork must not consume the next click.
export function forkAttempts(page, threadFor) {
  const pending = new Map();
  return async (key, send) => {
    const { environmentId, threadId } = splitKey(key);
    const slot = "irisrail.pendingFork.v1:" + key;
    let target = pending.get(key);
    if (!target) {
      try { target = page.sessionStorage.getItem(slot); } catch { /* Memory only. */ }
      if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(target)) target = page.crypto.randomUUID();
    }
    function confirmed() {
      const row = threadFor(environmentId + ":" + target);
      return row?.relationshipToParent === "fork" && row.parentThreadId === threadId && !row.deletedAt && !row.archivedAt;
    }
    function forget() {
      pending.delete(key);
      try { page.sessionStorage.removeItem(slot); } catch { /* Memory only. */ }
    }
    if (!confirmed()) {
      pending.set(key, target);
      try { page.sessionStorage.setItem(slot, target); } catch { /* Memory only. */ }
      try {
        if (!await send(target)) return null;
      } catch (error) {
        // The live sidebar can receive the new thread before the caller gets its receipt.
        if (!confirmed()) {
          if (error.code === "fork_no_checkpoint" || error.code === "fork_rejected") forget();
          throw error;
        }
      }
    }
    forget();
    return environmentId + ":" + target;
  };
}
