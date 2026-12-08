import { textTokenEstimate } from "../adapters/throughput.mjs";

// Markdown can replace a paragraph or remount a virtualized row. Keep the length by
// native message ID so that rebuilding the same text does not count as model output.
export function createStreamTextSampler(document, timelineSelector, excludedChat) {
  let ref, turnId;
  const lengths = new Map(), dirty = new Map();
  function remember(body, baseline, at) {
    const source = body.closest("[data-assistant-citation-source]");
    if (!source || source.dataset.assistantCitationEnvironment !== ref.environmentId ||
        source.dataset.assistantCitationThread !== ref.threadId || !source.closest(timelineSelector) || source.closest(excludedChat)) return;
    const id = source.dataset.assistantCitationSource;
    if (baseline) lengths.set(id, body.textContent.length);
    else dirty.set(id, { body, at });
  }
  function select(next, id) {
    if (turnId === id && ref?.threadId === next?.threadId && ref?.environmentId === next?.environmentId) return;
    ref = next; turnId = id; dirty.clear(); lengths.clear();
    if (ref) for (const body of document.querySelectorAll("[data-streaming]")) remember(body, true);
  }
  function observe(records, now) {
    if (!ref || document.hidden) return;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (!target) continue;
      if (record.type === "attributes") {
        // T3 can write the last chunk and remove data-streaming in the same render.
        if (record.attributeName === "data-streaming") remember(target, false, now);
        continue;
      }
      const body = target.closest("[data-streaming]");
      if (body) { remember(body, false, now); continue; }
      if (record.type !== "childList" || target.closest(excludedChat)) continue;
      for (const node of record.addedNodes) if (node.nodeType === 1) {
        if (node.matches("[data-streaming]")) remember(node, false, now);
        else for (const child of node.querySelectorAll("[data-streaming]")) remember(child, false, now);
      }
    }
  }
  function flush(add) {
    for (const [id, { body, at }] of dirty) {
      const text = body.textContent, previous = lengths.get(id) ?? 0;
      if (text.length > previous) {
        add(textTokenEstimate(text.slice(previous)), at);
        lengths.set(id, text.length);
      }
    }
    dirty.clear();
  }
  return { select, observe, flush };
}
