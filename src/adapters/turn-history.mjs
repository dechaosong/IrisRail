import { hostComponents } from "./host-components.mjs";

export const turnViewEvent = "irisrail:turn-view:v1";

const timelineSelector = ".messages-timeline-scroll";
const surfaceSelector = `${timelineSelector},[data-thread-find-bar],[data-side-chat-pane]`;
const atBottom = scroll => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2;

// T3 0.1.14 keeps a committed display identity on ThreadTimeline, and the
// actual target of its history callbacks in threadDetailRef. During a switch
// the list can still be painting a remembered timeline.
function historyBinding(scroll) {
  const path = hostComponents(scroll);
  const timeline = path.find(({ memoizedProps: props }) => Array.isArray(props.timelineEntries) &&
    props.listRef?.current?.getScrollableNode?.() === scroll)?.memoizedProps;
  if (!timeline) return;
  const owner = path.find(({ memoizedProps: props }) => props.threadDetailRef && props.listRef === timeline.listRef)?.memoizedProps;
  const ref = owner?.threadDetailRef;
  if (!ref) return;
  const key = `${ref.environmentId}:${ref.threadId}`;
  if (owner.activeThreadKey !== key || (timeline.displayThreadKey ?? timeline.routeThreadKey) !== key) return;
  const chat = path.find(({ memoizedProps: props }) => props.routeKind === "server" &&
    props.environmentId === ref.environmentId && props.threadId === ref.threadId);

  // useThreadHistory is a useSyncExternalStore hook. Subscribe to its native
  // notifications: an offscreen gap need not change any mounted DOM node.
  for (let hook = chat?.memoizedState; hook; hook = hook.next) {
    const meta = hook.memoizedState;
    if (!meta || typeof meta.hasMoreHistory !== "boolean" || !("historyCursor" in meta)) continue;
    const subscribe = hook.next?.memoizedState?.deps?.[0];
    if (typeof hook.queue?.getSnapshot === "function" && typeof subscribe === "function") {
      const listProps = path.find(({ memoizedProps: p }) => typeof p.keyExtractor === "function" &&
        "maintainVisibleContentPosition" in p)?.memoizedProps;
      return { key, timeline, listProps, meta, read: hook.queue.getSnapshot, subscribe };
    }
  }
}

export function bindAutoHistory(page, signal) {
  if (signal.aborted) return;
  const doc = page.document, threads = new Map();
  let observer, frame = 0, waitingForCommit = false;

  function schedule() {
    if (observer && !frame) frame = page.requestAnimationFrame(reconcile);
  }

  function settleFollow(thread, binding) {
    const follow = thread.follow;
    if (!follow || !binding || binding.key !== thread.key) return;
    const { timeline, meta, listProps } = binding;
    const list = timeline.listRef.current, state = list.getState();
    if (state.data === follow.data || (meta.gaps?.at(-1)?.cursor ?? meta.historyCursor) === follow.cursor) return;
    thread.follow = null;
    if (follow.interrupted || list.getScrollableNode() !== follow.scroll || !timeline.liveFollowEnabled || !listProps?.maintainScrollAtEnd ||
        !state.isFollowingEnd || timeline.findExpanded || timeline.citationRequest) return;
    // A smooth follow through a large prepend can paint old turns for several
    // frames. Settle the just-committed list before paint, with the same end
    // measurement that T3 uses when restoring a following viewport.
    void list.scrollToEnd({ animated: false });
    follow.scroll.scrollTo({ top: follow.scroll.scrollHeight, behavior: "instant" });
  }

  function reconcile() {
    frame = 0;
    waitingForCommit = false;
    const visible = new Set();
    for (const scroll of doc.querySelectorAll(timelineSelector)) {
      if (!scroll.clientHeight || !scroll.clientWidth || scroll.closest("[inert],[hidden]")) continue;
      const binding = historyBinding(scroll);
      if (!binding) continue;
      const { key, timeline, listProps, meta, read, subscribe } = binding;
      visible.add(key);
      let thread = threads.get(key);
      if (thread?.subscribe !== subscribe) {
        thread?.stop(); thread?.stopWaiting?.();
        let previous = read();
        const stop = subscribe(() => {
          const next = read();
          if (next.historyCursor !== previous.historyCursor || next.loading !== previous.loading ||
              next.hasMoreHistory !== previous.hasMoreHistory || next.error !== previous.error ||
              next.gaps !== previous.gaps) schedule();
          previous = next;
        });
        thread = { key, subscribe, stop, attempted: new Set() };
        threads.set(key, thread);
      }
      // Native Find owns its detached jumps and viewport while navigating.
      // LegendList itself maintains the reading anchor and live bottom follow.
      if (timeline.findExpanded) continue;
      if (timeline.syncing || meta !== read()) {
        waitingForCommit = true;
        continue;
      }
      const controls = timeline.historyControls;
      const gap = meta.gaps?.at(-1);
      const cursor = gap ? gap.cursor : meta.hasMoreHistory && meta.historyCursor;
      const list = timeline.listRef.current;
      const state = list.getState();
      const expectsEnd = timeline.liveFollowEnabled && listProps?.maintainScrollAtEnd && !timeline.citationRequest;
      const following = expectsEnd && state.isFollowingEnd;
      settleFollow(thread, binding);
      if (!meta.hasMoreHistory && !meta.gaps?.length) thread.attempted.clear();
      // An existing native load (including retry) may have scrolled its
      // header into view without a wheel event. Its next page is a prepend
      // for that reader, even if the outer follow prop still says true.
      if (meta.loading || meta.error !== null) thread.positionedOn = scroll;
      if (!controls || meta.loading || meta.error !== null) continue;
      if (!cursor) continue;
      const request = JSON.stringify([gap?.seamItemId ?? null, cursor]);
      if (thread.attempted.has(request)) continue;
      const load = gap ? controls.onLoadGap : controls.onLoadEarlier;
      if (typeof load !== "function") continue;
      // A newly reused list may have rows well before T3 has restored this
      // visit. LegendList returns a measurement only after its initial scroll
      // and data transition finish. hold:false reads it without anchoring.
      const nearBottom = atBottom(scroll);
      if (!listProps?.maintainVisibleContentPosition || !list.anchorVisibleContent({ hold: false }) ||
          (thread.positionedOn !== scroll && expectsEnd && (!following || !nearBottom))) {
        waitingForCommit = true;
        if (!thread.stopWaiting) {
          const stops = ["readyToRender", "isAtEnd", "isFollowingEnd"].map(name => state.listen(name, schedule));
          thread.stopWaiting = () => stops.forEach(stop => stop());
        }
        continue;
      }
      thread.stopWaiting?.(); thread.stopWaiting = null;
      // Remember before calling. A rejected/no-op page or repeated render
      // must leave retry to the native button. A manual success advances the
      // cursor and wakes this subscription, even for an unmounted seam.
      thread.positionedOn = scroll;
      thread.follow = following && nearBottom ? { scroll, list, cursor, read, data: state.data } : null;
      thread.attempted.add(request);
      if (gap) Promise.resolve(load(gap.seamItemId)).catch(() => {});
      else load();
    }
    for (const [key, thread] of threads) if (!visible.has(key)) {
      thread.stop(); thread.stopWaiting?.(); threads.delete(key);
    }
  }

  function surfacesChanged(records) {
    for (const thread of threads.values()) {
      const follow = thread.follow;
      if (follow && follow.scroll.isConnected && follow.list.getState().data !== follow.data) {
        settleFollow(thread, historyBinding(follow.scroll));
      }
    }
    if (waitingForCommit) return schedule();
    for (const record of records) {
      if (record.type === "attributes" || record.target.closest?.("[data-chat-header]")) return schedule();
      // Recycled list rows and streaming text cannot introduce another pane.
      if (record.target.closest?.(timelineSelector)) continue;
      for (const nodes of [record.addedNodes, record.removedNodes]) for (const node of nodes) {
        if (node.matches?.(surfaceSelector) || node.querySelector?.(surfaceSelector)) return schedule();
      }
    }
  }

  function stop() {
    observer?.disconnect(); observer = null;
    page.cancelAnimationFrame(frame); frame = 0;
    for (const thread of threads.values()) { thread.stop(); thread.stopWaiting?.(); }
    threads.clear();
  }
  function configure() {
    const value = doc.querySelector("body > #irisrail-root:not([data-paused])")?.dataset.turnView;
    if (!value?.includes("h")) return stop();
    if (!observer) {
      observer = new page.MutationObserver(surfacesChanged);
      observer.observe(doc.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ["data-side-chat-pane", "data-chat-column-maximized-away"] });
    }
    schedule();
  }
  doc.addEventListener("scroll", event => {
    if (waitingForCommit) schedule();
    for (const { follow } of threads.values()) {
      if (!follow?.interrupted || follow.scroll !== event.target) continue;
      if (!atBottom(follow.scroll)) follow.sawAway = true;
      else if (follow.sawAway && follow.list.getState().isFollowingEnd) {
        // A reader can return to live follow while the page is in flight.
        // A scroll caused by the prepend itself must not re-arm it.
        const meta = follow.read();
        if ((meta.gaps?.at(-1)?.cursor ?? meta.historyCursor) === follow.cursor) follow.interrupted = false;
      }
    }
  }, { capture: true, passive: true, signal });
  function releaseFollow(event) {
    const scroll = event.target.closest?.(timelineSelector);
    for (const { follow } of threads.values()) {
      if (!scroll || follow?.scroll !== scroll) continue;
      const away = !atBottom(scroll);
      if (event.type === "wheel" && event.deltaY > 0 && !away && follow.list.getState().isFollowingEnd) continue;
      follow.interrupted = true;
      follow.sawAway = away;
    }
  }
  for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    doc.addEventListener(type, releaseFollow, { capture: true, passive: true, signal });
  }
  doc.addEventListener("input", event => {
    if (event.target.closest?.("[data-thread-find-bar]")) schedule();
  }, { signal });
  page.navigation?.addEventListener("currententrychange", schedule, { signal });
  doc.addEventListener(turnViewEvent, configure, { signal });
  signal.addEventListener("abort", stop, { once: true });
  configure();
}
