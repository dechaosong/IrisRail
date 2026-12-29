export const linkedEvents = {
  watch: "irisrail:watch-families:v1", rows: "irisrail:family-rows:v1",
  fork: "irisrail:fork-linked:v1", result: "irisrail:fork-linked-result:v1"
};

function request(page, root, type, detail) {
  return !root.dispatchEvent(new page.CustomEvent(type, { bubbles: true, cancelable: true, detail: JSON.stringify(detail) }));
}

// Only request families in the viewport or open in the main pane. A sidebar
// may contain hundreds of mounted rows, even when the project is collapsed.
export function linkedFamilies(page, root, signal, publish) {
  let current, selection = "[]", revision = 0;
  const observed = new Map(), visible = new Set();
  function sync() {
    const keys = new Set(current ? [current] : []);
    for (const row of visible) if (observed.has(row)) keys.add(observed.get(row));
    const next = JSON.stringify([...keys].sort());
    if (next === selection) return;
    if (request(page, root, linkedEvents.watch, { revision: ++revision, keys: [...keys] })) selection = next;
  }
  const observer = new page.IntersectionObserver(entries => {
    if (signal.aborted) return;
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && observed.has(target)) visible.add(target);
      else visible.delete(target);
    }
    sync();
  });
  root.addEventListener(linkedEvents.rows, event => {
    let reply;
    try { reply = JSON.parse(event.detail); } catch { return; }
    if (reply?.revision === revision && Array.isArray(reply.families)) publish(reply.families);
  }, { signal });
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (selection !== "[]") request(page, root, linkedEvents.watch, { revision: ++revision, keys: [] });
  }, { once: true });
  return (rows, active, eligible) => {
    current = active && eligible(active) ? active : null;
    const wanted = new Set(rows.filter(row => eligible(row.dataset.threadItem)));
    for (const row of observed.keys()) if (!wanted.has(row)) {
      observer.unobserve(row); observed.delete(row); visible.delete(row);
    }
    for (const row of wanted) {
      if (!observed.has(row)) observer.observe(row);
      observed.set(row, row.dataset.threadItem);
    }
    sync();
  };
}

export function forkLinked(page, root, key, targetThreadId, signal) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      page.clearTimeout(timer);
      root.removeEventListener(linkedEvents.result, receive);
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(!signal.aborted);
    }
    function receive(event) {
      let reply;
      try { reply = JSON.parse(event.detail); } catch { return; }
      if (reply?.targetThreadId !== targetThreadId) return;
      if (reply.ok === true) finish();
      else finish(Object.assign(new Error(reply.error), { code: reply.code }));
    }
    const cancel = () => finish();
    const timer = page.setTimeout(() => finish(new Error("未确认聊天分支是否创建，请先查看侧栏")), 15000);
    signal.addEventListener("abort", cancel, { once: true });
    root.addEventListener(linkedEvents.result, receive);
    if (signal.aborted) return cancel();
    if (!request(page, root, linkedEvents.fork, { key, targetThreadId })) finish(new Error("此版本的 T3 暂不支持远程聊天分支"));
  });
}
