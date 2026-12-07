import { hostComponents } from "./host-components.mjs";
import { turnProcessRows } from "./turn-process.mjs";

export const turnViewEvent = "irisrail:turn-view:v1";
const rowSelector = "[data-timeline-row-id]";
const styleText = `
.ir-turn-controls{display:flex;align-items:center;flex-wrap:wrap;gap:.25rem .75rem;border-bottom:1px solid var(--border);padding:.25rem 0 .5rem;color:var(--muted-foreground);font:inherit}
.ir-turn-controls button,.ir-turn-progress-button{background:none;border:0;border-radius:var(--radius-md,5px);color:var(--muted-foreground);cursor:pointer;display:inline-flex;align-items:center;gap:.25rem;padding:0 .25rem;font:inherit;font-size:var(--text-sm,.875rem);line-height:1.625;font-variant-numeric:tabular-nums}
.ir-turn-controls button:hover,.ir-turn-progress-button:hover{color:var(--foreground)}
.ir-turn-controls button:focus-visible,.ir-turn-progress-button:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
.ir-turn-controls button::after,.ir-turn-progress-button::after{content:"";width:.38rem;height:.38rem;margin-inline:.18rem;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
.ir-turn-controls button[aria-expanded=true]::after,.ir-turn-progress-button[aria-expanded=true]::after{transform:rotate(45deg)}
[data-ir-turn-progress]{position:relative;padding-inline-start:.75rem}
[data-ir-turn-progress]::before{content:"";position:absolute;inset-block:.2rem .4rem;inset-inline-start:.25rem;border-inline-start:2px solid var(--border);pointer-events:none}
[data-ir-turn-progress] .chat-markdown{color:var(--muted-foreground);font-size:.8125rem;line-height:1.55}
.ir-turn-progress-label{display:block;margin:.12rem .25rem;color:var(--muted-foreground);font-size:var(--text-xs,.75rem);line-height:1.4;font-weight:500}`;

// T3 0.1.14 passes useStableRows' result to LegendList, Find and the minimap.
// Project at that boundary so offscreen rows also stop taking up scroll space.
// The source and host map stay intact. A changed source first rebuilds native
// stable rows, including when an active run finishes or history pages arrive.
function timelineBinding(scroll) {
  for (const component of hostComponents(scroll)) {
    const props = component.memoizedProps;
    if (!Array.isArray(props.timelineEntries) || !Array.isArray(props.runs)) continue;
    const list = props.listRef?.current;
    if (list?.getScrollableNode?.() !== scroll) continue;
    const data = list.getState?.().data;
    for (let hook = component.memoizedState; hook; hook = hook.next) {
      const state = hook.memoizedState;
      if (state?.identity === (props.displayThreadKey ?? props.routeThreadKey) && Array.isArray(state.source) &&
          Array.isArray(data) && state.stable?.result === data && state.stable.byId instanceof Map && typeof hook.queue?.dispatch === "function") {
        return { props, state, dispatch: hook.queue.dispatch, list };
      }
    }
  }
  return null;
}

const sameRows = (a, b) => a === b || (a.length === b.length && a.every((row, i) => row === b[i]));
function duration(run, en) {
  const ms = value => typeof value?.epochMilliseconds === "number" ? value.epochMilliseconds : Date.parse(value);
  const seconds = Math.round((ms(run.completedAt) - ms(run.startedAt)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, rest = seconds % 60;
  return [hours && (en ? `${hours}h` : `${hours} 小时`), minutes && (en ? `${minutes}m` : `${minutes} 分`),
    (rest || seconds === 0) && (en ? `${rest}s` : `${rest} 秒`)].filter(Boolean).join(" ");
}

function foldLabel(control, en) {
  const span = duration(control.run, en), failed = control.run.status === "failed";
  if (en) return `${failed ? "Failed" : "Stopped"}${span ? ` after ${span}` : ""}`;
  return `${failed ? "本轮失败" : "本轮已停止"}${span ? ` · 工作了 ${span}` : ""}`;
}

export function bindTurnView(page, signal) {
  const doc = page.document, choices = new Map(), panes = new Map(), mounted = new Map();
  const style = doc.createElement("style");
  style.textContent = styleText;
  let frame, observer, fold = false, progress = false, en = false, revision = 0;
  function schedule() {
    if (!frame && !signal.aborted && (fold || progress)) frame = page.requestAnimationFrame(render);
  }
  function restore(binding) {
    if (!binding) return;
    const { state, dispatch } = binding;
    dispatch(current => {
      if (current.identity !== state.identity) return current;
      const result = current.source.map(row => current.stable.byId.get(row.id) ?? row);
      return sameRows(current.stable.result, result) ? current : { ...current, stable: { ...current.stable, result } };
    });
  }
  function button(action, label, expanded, title, choose) {
    const el = doc.createElement("button");
    el.type = "button"; el.dataset.irTurnAction = action;
    el.dataset.scrollAnchorIgnore = ""; el.setAttribute("aria-expanded", String(expanded));
    el.textContent = label; el.title = title; el.setAttribute("aria-label", title);
    el.addEventListener("click", choose);
    return el;
  }
  const decorated = new Map();
  function markProgress(row, kind) {
    const label = kind === "last" ? (en ? "Last progress update" : "最后进度") : (en ? "Progress update" : "中间进度");
    const old = decorated.get(row);
    if (old?.kind === kind && old.label === label && (kind === "continued" || old.el?.parentNode === row)) return;
    old?.el?.remove();
    row.dataset.irTurnProgress = kind;
    let el;
    if (kind !== "continued") {
      el = doc.createElement("small"); el.className = "ir-turn-progress-label" + (kind === "last" ? " ir-turn-last-progress" : "");
      el.textContent = label; row.prepend(el);
    }
    decorated.set(row, { el, kind, label });
  }
  function mount(row, info, binding) {
    const slot = info.native ? row.querySelector('button[data-scroll-anchor-ignore][aria-expanded="false"]') : null;
    if (info.native && !slot) return;
    const signature = JSON.stringify([info.choiceKey, info.native, info.count, info.collapsed, info.showUpdates, en,
      info.run.status, duration(info.run, en)]);
    const old = mounted.get(row);
    if (old?.signature === signature && old.el.isConnected) return true;
    const activeAction = old?.el.contains(doc.activeElement) ? doc.activeElement.dataset.irTurnAction : null;
    old?.el.remove();
    const set = (field, value) => {
      choices.set(info.choiceKey, { ...choices.get(info.choiceKey), [field]: value });
      // Match T3's disclosure behavior. When a live turn is following the
      // bottom it keeps following; otherwise the clicked row stays in place.
      if (!binding.props.isWorking || !binding.list.getState().isFollowingEnd) {
        binding.list.cancelScroll?.();
        binding.list.anchorVisibleContent?.({ key: row.dataset.timelineRowId });
      }
      revision++; render();
    };
    let el;
    const label = foldLabel(info, en);
    const updates = info.count && button("progress", info.showUpdates ? (en ? "Hide progress" : "收起中间信息") :
      (en ? "Show progress" : "展示中间信息"), info.showUpdates,
      en ? `${info.showUpdates ? "Hide" : "Show"} ${info.count} progress updates` :
        `${info.showUpdates ? "收起" : "展示"} ${info.count} 条中间信息`, () => set("progress", !info.showUpdates));
    if (slot) {
      el = updates; el.className = "ir-turn-progress-button"; slot.after(el);
    } else {
      el = doc.createElement("div"); el.className = "ir-turn-controls";
      const action = en ? (info.collapsed ? "Expand activity" : "Collapse activity") : (info.collapsed ? "展开过程" : "收起过程");
      el.append(button("fold", label, !info.collapsed, `${label} · ${action}`, () => set("folded", !info.collapsed)));
      if (updates) el.append(updates);
      row.after(el);
    }
    el.dataset.irisrailHost = "turn-process";
    mounted.set(row, { signature, el });
    if (activeAction === "fold" || activeAction === "progress") {
      const selector = `[data-ir-turn-action="${activeAction}"]`;
      (el.matches(selector) ? el : el.querySelector(selector))?.focus({ preventScroll: true });
    }
    return true;
  }
  function render() {
    page.cancelAnimationFrame(frame); frame = 0;
    const keep = new Set(), marked = new Set(), visiblePanes = new Set();
    for (const scroll of fold || progress ? doc.querySelectorAll(".messages-timeline-scroll") : []) {
      const binding = timelineBinding(scroll);
      if (!binding) continue;
      const { state, props, dispatch } = binding;
      visiblePanes.add(scroll);
      let pane = panes.get(scroll);
      if (pane?.dispatch !== dispatch || pane.identity !== state.identity) {
        pane = { dispatch, identity: state.identity }; panes.set(scroll, pane);
      }
      const inputs = [state.source, state.stable.byId, props.runs, props.timelineEntries, props.runningRunId,
        props.latestRun?.runId, props.latestRun?.status, props.isWorking, props.syncing, props.detailBehindShell,
        props.findExpanded, props.citationRequest, revision];
      if (!pane.inputs || inputs.some((v, i) => v !== pane.inputs[i])) {
        const source = state.source.map(row => state.stable.byId.get(row.id) ?? row);
        const projection = turnProcessRows(props, source, { fold, progress }, choices);
        const actual = sameRows(state.stable.result, projection.rows) ? state.stable.result : projection.rows;
        pane.inputs = inputs; pane.rows = actual; pane.controls = projection.controls;
        pane.progress = new Map();
        let previous;
        for (const row of actual) {
          const kind = projection.progress.get(row.id);
          if (kind) pane.progress.set(row.id, kind === "update" && previous === row.message.runId ? "continued" : kind);
          previous = kind ? row.message.runId : null;
        }
      }
      if (state.stable.result !== pane.rows) {
        const desired = pane.rows;
        dispatch(current => current === state ? { ...current, stable: { ...current.stable, result: desired } } : current);
      }
      for (const row of scroll.querySelectorAll(rowSelector)) {
        const key = row.dataset.timelineRowId, control = pane.controls.get(key), kind = pane.progress.get(key);
        if (control && mount(row, control, binding)) keep.add(row);
        if (kind) { markProgress(row, kind); marked.add(row); }
      }
    }
    for (const [row, mark] of decorated) if (!marked.has(row)) {
      mark.el?.remove(); delete row.dataset.irTurnProgress; decorated.delete(row);
    }
    for (const [row, entry] of mounted) if (!keep.has(row)) { entry.el.remove(); mounted.delete(row); }
    for (const scroll of panes.keys()) if (!visiblePanes.has(scroll)) {
      if (scroll.isConnected && !fold && !progress) restore(timelineBinding(scroll));
      panes.delete(scroll);
    }
  }
  function configure() {
    const root = doc.querySelector("body > #irisrail-root:not([data-paused])");
    const value = root?.dataset.turnView ?? "";
    fold = value.includes("f"); progress = value.includes("p"); en = root?.dataset.turnLanguage === "en";
    revision++;
    if (fold || progress) {
      if (!observer) {
        observer = new page.MutationObserver(schedule);
        observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true,
          attributeFilter: ["data-timeline-row-id", "aria-expanded", "data-streaming", "hidden"] });
        root.append(style);
      }
      schedule();
    } else {
      observer?.disconnect(); observer = null;
      render(); style.remove();
    }
  }
  doc.addEventListener(turnViewEvent, configure, { signal });
  signal.addEventListener("abort", () => {
    observer?.disconnect(); fold = progress = false; render(); choices.clear(); style.remove();
  }, { once: true });
  configure();
}
