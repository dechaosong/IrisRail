import { hostComponents } from "./host-components.mjs";
import { findHostAssets } from "./host-menu.mjs";
import { turnProcessRows } from "./turn-process.mjs";

export const turnViewEvent = "irisrail:turn-view:v1";
const rowSelector = "[data-timeline-row-id]";
const styleText = `
.ir-turn-controls{display:flex;align-items:center;border-bottom:1px solid var(--border);padding:.25rem 0 .5rem;color:var(--muted-foreground);font:inherit}
.ir-turn-controls button{background:none;border:0;border-radius:var(--radius-md,5px);color:var(--muted-foreground);cursor:pointer;display:inline-flex;align-items:center;gap:.25rem;padding:0 .25rem;font:inherit;font-size:var(--text-sm,.875rem);line-height:1.625;font-variant-numeric:tabular-nums}
.ir-turn-controls button:hover{color:var(--foreground)}
.ir-turn-controls button:focus-visible{outline:2px solid var(--ring);outline-offset:1px}
.ir-turn-controls button::after{content:"";width:.38rem;height:.38rem;margin-inline:.18rem;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg)}
.ir-turn-controls button[aria-expanded=true]::after{transform:rotate(45deg)}`;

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
function duration(elapsed, en) {
  const seconds = Math.round(elapsed / 1000);
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, rest = seconds % 60;
  return [hours && (en ? `${hours}h` : `${hours} 小时`), minutes && (en ? `${minutes}m` : `${minutes} 分`),
    (rest || seconds === 0) && (en ? `${rest}s` : `${rest} 秒`)].filter(Boolean).join(" ");
}

const clockOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
const clocks = new Map();
export function foldLabel({ run, elapsed, exact, end }, en) {
  const failed = run.status === "failed", label = en ? (failed ? "Failed" : "Stopped") : (failed ? "本轮失败" : "本轮已停止");
  if (elapsed !== undefined) {
    const span = duration(elapsed, en);
    if (exact) return en ? `${label} after ${span}` : `${label} · 工作了 ${span}`;
    return en ? `${label} · visible interval ≈ ${span}` : `${label} · 可见区间约 ${span}`;
  }
  if (end === undefined) return `${label} · ${en ? "duration unknown" : "耗时未知"}`;
  const locale = en ? "en-US" : "zh-CN";
  if (!clocks.has(locale)) clocks.set(locale, new Intl.DateTimeFormat(locale, clockOptions));
  return `${label}${en ? " at " : "于 "}${clocks.get(locale).format(end)}`;
}

export function bindTurnView(page, signal) {
  const doc = page.document, choices = new Set(), panes = new Map(), mounted = new Map();
  const style = doc.createElement("style");
  style.textContent = styleText;
  let frame, observer, fold = false, en = false, revision = 0;
  let flushSync;
  async function prepareCollapsedUpdates() {
    // This audited T3 0.1.14 chunk exports the host's ReactDOM factory as i.
    // Other builds keep the existing frame-based reconciliation.
    const [url] = findHostAssets(page, /\/assets\/with-selector-CCfo26Df\.js$/);
    if (!url) return;
    try { flushSync = (await import(url)).i().flushSync; } catch {}
  }
  function schedule() {
    if (!frame && !signal.aborted && fold) frame = page.requestAnimationFrame(render);
  }
  function onMutations() {
    // New host data temporarily includes the hidden rows. Waiting another
    // frame lets the virtual list paint and scroll through those rows.
    if (flushSync && choices.size) {
      for (const [scroll, pane] of panes) {
        const list = pane.listRef.current;
        if (pane.projected && scroll.isConnected && list?.getScrollableNode() === scroll && list.getState().data !== pane.rows) {
          flushSync(render);
          return;
        }
      }
    }
    schedule();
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
  function mount(row, info, binding) {
    const label = foldLabel(info, en);
    const signature = JSON.stringify([info.choiceKey, info.collapsed, label]);
    const old = mounted.get(row);
    if (old?.signature === signature && row.nextElementSibling === old.el) return;
    const hadFocus = old?.el.contains(doc.activeElement);
    old?.el.remove();
    const el = doc.createElement("div"), button = doc.createElement("button");
    el.className = "ir-turn-controls"; el.dataset.irisrailHost = "turn-process";
    button.type = "button"; button.dataset.irTurnAction = "fold"; button.dataset.scrollAnchorIgnore = "";
    button.setAttribute("aria-expanded", String(!info.collapsed)); button.textContent = label;
    const action = en ? (info.collapsed ? "Expand activity" : "Collapse activity") : (info.collapsed ? "展开过程" : "收起过程");
    button.title = `${label} · ${action}`; button.setAttribute("aria-label", button.title);
    button.addEventListener("click", () => {
      if (!info.collapsed && !flushSync) void prepareCollapsedUpdates();
      if (info.collapsed) choices.delete(info.choiceKey); else choices.add(info.choiceKey);
      if (!binding.props.isWorking || !binding.list.getState().isFollowingEnd) {
        binding.list.cancelScroll?.();
        binding.list.anchorVisibleContent?.({ key: row.dataset.timelineRowId });
      }
      revision++; render();
    });
    el.append(button); row.after(el);
    mounted.set(row, { signature, el });
    if (hadFocus) button.focus({ preventScroll: true });
  }
  function render() {
    page.cancelAnimationFrame(frame); frame = 0;
    const keep = new Set(), visiblePanes = new Set();
    for (const scroll of fold ? doc.querySelectorAll(".messages-timeline-scroll") : []) {
      const binding = timelineBinding(scroll);
      if (!binding) continue;
      const { state, props, dispatch } = binding;
      visiblePanes.add(scroll);
      let pane = panes.get(scroll);
      if (pane?.dispatch !== dispatch || pane.identity !== state.identity) {
        pane = { dispatch, identity: state.identity, listRef: props.listRef }; panes.set(scroll, pane);
      }
      const inputs = [state.source, state.stable.byId, props.runs, props.timelineEntries, props.runningRunId,
        props.latestRun?.runId, props.latestRun?.status, props.latestRun?.startedAt, props.latestRun?.completedAt, props.isWorking, props.syncing, props.detailBehindShell,
        props.findExpanded, props.citationRequest, revision];
      if (!pane.inputs || inputs.some((v, i) => v !== pane.inputs[i])) {
        const source = state.source.map(row => state.stable.byId.get(row.id) ?? row);
        const projection = turnProcessRows(props, source, choices);
        const actual = sameRows(state.stable.result, projection.rows) ? state.stable.result : projection.rows;
        pane.projected = projection.rows !== source;
        pane.inputs = inputs; pane.rows = actual; pane.controls = projection.controls;
      }
      if (state.stable.result !== pane.rows) {
        const desired = pane.rows;
        dispatch(current => current === state ? { ...current, stable: { ...current.stable, result: desired } } : current);
      }
      for (const row of scroll.querySelectorAll(rowSelector)) {
        const control = pane.controls.get(row.dataset.timelineRowId);
        if (control) { mount(row, control, binding); keep.add(row); }
      }
    }
    for (const [row, entry] of mounted) if (!keep.has(row)) { entry.el.remove(); mounted.delete(row); }
    for (const scroll of panes.keys()) if (!visiblePanes.has(scroll)) {
      if (scroll.isConnected && !fold) restore(timelineBinding(scroll));
      panes.delete(scroll);
    }
  }
  function configure() {
    const root = doc.querySelector("body > #irisrail-root:not([data-paused])");
    const value = root?.dataset.turnView ?? "";
    fold = value.includes("f"); en = root?.dataset.turnLanguage === "en";
    revision++;
    if (fold) {
      if (!observer) {
        observer = new page.MutationObserver(onMutations);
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
    observer?.disconnect(); fold = false; render(); choices.clear(); style.remove();
  }, { once: true });
  configure();
}
