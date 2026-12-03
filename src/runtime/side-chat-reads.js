import { splitKey } from "../adapters/selectors.js";
import { timeMs } from "../adapters/metrics.mjs";
import { loadValue } from "./controls.js";

const keyPrefix = "irisrail.sideChatRead.v1:";

// T3 can visit a thread as soon as it opens. After the initial migration use the actual
// assistant message in view, including its revision if the same message is updated.
export function sideChatReads(document, changed) {
  const page = document.defaultView, receipts = new Map(), watched = new Map();
  function save(key, receipt) {
    receipts.set(key, receipt);
    try { page.localStorage.setItem(keyPrefix + key, JSON.stringify(receipt)); }
    catch { /* Keep the receipt in this window when storage is unavailable. */ }
  }
  function unread(key, thread, reply, open = false) {
    if (thread?.relationshipToParent !== "side_chat") return false;
    const at = timeMs(reply?.updatedAt);
    if (!open && !Number.isFinite(at)) return false;
    if (!receipts.has(key)) {
      const stored = loadValue(page.localStorage, keyPrefix + key, null);
      if (stored) receipts.set(key, stored);
      else save(key, !open && timeMs(thread.lastVisitedAt) >= at ? { id: reply.id, at } : { at: 0 });
    }
    const read = receipts.get(key);
    if (!Number.isFinite(at)) return false;
    return at > read.at || (at === read.at && reply.id !== read.id);
  }
  function forget(key) {
    watched.get(key)?.observer.disconnect();
    watched.delete(key);
  }
  function stopWatching() {
    for (const key of watched.keys()) forget(key);
  }
  function sync(threads, replies, routeKey, childKey) {
    const active = new Set();
    if (!document.hidden && document.hasFocus()) {
      for (const key of [routeKey, childKey]) {
        if (!replies.has(key)) continue;
        const reply = replies.get(key);
        if (!unread(key, threads.get(key), reply, true)) continue;
        const { id, updatedAt } = reply, at = timeMs(updatedAt);
        const { environmentId, threadId } = splitKey(key), escape = page.CSS.escape;
        const pane = key === childKey && document.querySelector(`[data-side-chat-pane="${escape(threadId)}"]:not([inert], [inert] *)`);
        if (key === childKey && !pane) continue;
        const citation = `[data-assistant-citation-source="${escape(id)}"][data-assistant-citation-thread="${escape(threadId)}"][data-assistant-citation-environment="${escape(environmentId)}"]`;
        const row = `[data-message-id="${escape(id)}"][data-message-role="assistant"]`;
        const node = [...(pane || document).querySelectorAll(pane ? `${citation}, ${row}` : citation)].find(item =>
          item.closest("[data-timeline-root], [data-chat-message-timeline]") &&
          item.closest("[data-side-chat-pane]") === (pane || null) &&
          !item.closest("[inert], [hidden], [data-slot=composer-host]") &&
          item.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
        if (!node) continue;
        active.add(key);
        const existing = watched.get(key);
        if (existing?.node === node && existing.id === id && existing.at === at) continue;
        forget(key);
        const observer = new page.IntersectionObserver(entries => {
          if (watched.get(key)?.observer !== observer || document.hidden || !document.hasFocus() ||
              !node.isConnected || !entries.some(entry => entry.isIntersecting && entry.intersectionRect.height > 0 && entry.intersectionRect.width > 0)) return;
          save(key, { id, at }); forget(key); changed();
        });
        watched.set(key, { node, id, at, observer });
        observer.observe(node);
      }
    }
    for (const key of watched.keys()) if (!active.has(key)) forget(key);
  }
  function storage(event) {
    if (event.key === null) receipts.clear();
    else if (event.key.startsWith(keyPrefix)) receipts.delete(event.key.slice(keyPrefix.length));
    else return;
    changed();
  }
  page.addEventListener("storage", storage);
  page.addEventListener("blur", stopWatching);
  page.addEventListener("focus", changed);
  return { unread, sync, dispose() {
    stopWatching();
    page.removeEventListener("storage", storage);
    page.removeEventListener("blur", stopWatching);
    page.removeEventListener("focus", changed);
  } };
}
