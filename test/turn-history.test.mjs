import assert from "node:assert/strict";
import test from "node:test";
import { bindAutoHistory, turnViewEvent } from "../src/adapters/turn-history.mjs";
import { settingsStore } from "../src/runtime/settings.js";

// Only the committed React path, the external store, and the native paging
// callbacks are represented. Virtual rows are deliberately inaccessible.
function pane(environmentId, threadId, cursor = "first") {
  const key = `${environmentId}:${threadId}`, listeners = new Set(), calls = [];
  const scroll = { clientWidth: 500, clientHeight: 400, scrollTop: 600, scrollHeight: 1000, isConnected: true,
    closest: selector => selector === ".messages-timeline-scroll" ? scroll : null };
  const listRef = { current: { getScrollableNode: () => scroll, getState: () => ({}),
    anchorVisibleContent: () => ({ key: "visible-row", offset: 0 }) } };
  let latest = { hasMoreHistory: true, historyCursor: cursor, loading: false, error: null };
  const hook = { memoizedState: latest, queue: { getSnapshot: () => latest }, next: {
    memoizedState: { deps: [fn => { listeners.add(fn); return () => listeners.delete(fn); }] }
  } };
  const controls = {
    onLoadEarlier: (...args) => calls.push(["earlier", ...args]),
    onLoadGap: async id => { calls.push(["gap", id]); }
  };
  const timeline = { displayThreadKey: key, routeThreadKey: key, listRef, historyControls: controls,
    timelineEntries: new Proxy([], { get() { throw Error("enumerated virtual transcript"); } }) };
  const owner = { threadDetailRef: { environmentId, threadId }, activeThreadKey: key, listRef };
  const root = { stateNode: {} }; root.stateNode.current = root;
  const chat = root.child = { return: root, memoizedProps: { routeKind: "server", environmentId, threadId }, memoizedState: hook };
  const wrapper = chat.child = { return: chat, memoizedProps: owner };
  const content = wrapper.child = { return: wrapper, memoizedProps: timeline };
  scroll.__reactFiber$test = content.child = { return: content, memoizedProps: { keyExtractor() {}, maintainVisibleContentPosition: true } };
  return { calls, scroll, listeners, timeline, owner, controls, listProps: scroll.__reactFiber$test.memoizedProps, commit: () => { hook.memoizedState = latest; },
    publish(change, committed = true) {
      latest = { ...latest, ...change };
      if (committed) hook.memoizedState = latest;
      for (const fn of listeners) fn();
    }
  };
}

function setup(turnView, ...panes) {
  const doc = new EventTarget(), navigation = new EventTarget(), lifetime = new AbortController();
  const root = { dataset: { turnView } }, frames = new Map();
  let notify, sequence = 0;
  doc.querySelector = () => root;
  doc.querySelectorAll = () => panes.map(pane => pane.scroll);
  const page = { document: doc, navigation,
    MutationObserver: class { constructor(fn) { notify = fn; } observe() {} disconnect() { notify = null; } },
    requestAnimationFrame(fn) { frames.set(++sequence, fn); return sequence; },
    cancelAnimationFrame(id) { frames.delete(id); }
  };
  bindAutoHistory(page, lifetime.signal);
  return { frames, panes, lifetime, navigation, doc, mutate: records => notify?.(records),
    flush() { for (const [id, fn] of [...frames]) { frames.delete(id); fn(); } },
    flags(value) { root.dataset.turnView = value; doc.dispatchEvent(new Event(turnViewEvent)); } };
}

test("only h enables history, and disabling or aborting cancels queued work and subscriptions", () => {
  const a = pane("local", "a"), ui = setup("fp", a);
  ui.flush(); assert.deepEqual(a.calls, []); assert.equal(a.listeners.size, 0);
  ui.flags("fph"); ui.flush(); assert.deepEqual(a.calls, [["earlier"]]);
  a.publish({ loading: true }); ui.flags("h"); ui.flush();
  a.publish({ loading: false, historyCursor: "second" });
  ui.flags("p"); ui.flush(); assert.deepEqual(a.calls, [["earlier"]]); assert.equal(a.listeners.size, 0);
  ui.flags("ph"); ui.flush(); assert.deepEqual(a.calls, [["earlier"], ["earlier"]]);
  a.publish({ historyCursor: "third" }); ui.lifetime.abort();
  ui.flush(); ui.flags("h"); assert.equal(ui.frames.size, 0); assert.equal(a.listeners.size, 0);
});

test("adopts a native request, fills offscreen gaps and only then loads the top", () => {
  const a = pane("local", "a");
  a.publish({ loading: true });
  const ui = setup("h", a); ui.flush(); assert.deepEqual(a.calls, []);
  const gap = { seamItemId: "first-seam", cursor: "gap-1" };
  a.publish({ loading: false, gaps: [gap, { seamItemId: "last-seam", cursor: "gap-2" }] });
  ui.flush(); assert.deepEqual(a.calls, [["gap", "last-seam"]]);
  a.publish({ gaps: [gap] }); ui.flush();
  a.publish({ gaps: [{ ...gap, cursor: "gap-0" }] }); ui.flush();
  a.publish({ gaps: undefined }); ui.flush();
  assert.deepEqual(a.calls, [["gap", "last-seam"], ["gap", "first-seam"], ["gap", "first-seam"], ["earlier"]]);
  a.publish({ hasMoreHistory: false, historyCursor: null }); ui.flush();
  for (let ordinal = 1; ordinal < 1000; ordinal++) a.publish({ latestLocalTurnOrdinal: ordinal });
  assert.equal(ui.frames.size, 0); assert.equal(a.calls.length, 4);
});

test("native failure, a stale commit and a repeated cursor do not cause a retry loop", () => {
  const a = pane("local", "a"), ui = setup("h", a); ui.flush();
  a.publish({ error: "offline" }); ui.flush(); ui.flags("fh"); ui.flush();
  assert.equal(a.calls.length, 1);
  a.controls.onLoadEarlier(); // Manually retry the same cursor through T3.
  a.publish({ error: null, loading: true }); ui.flush();
  a.publish({ loading: false, historyCursor: "second" }, false); ui.flush();
  assert.equal(a.calls.length, 2);
  a.commit(); ui.mutate([{ type: "childList", target: {} }]); ui.flush();
  assert.equal(a.calls.length, 3);
  a.publish({ loading: true }); ui.flush(); a.publish({ loading: false }); ui.flush();
  a.publish({ historyCursor: "first" }); ui.flush();
  assert.equal(a.calls.length, 3); assert.equal(ui.frames.size, 0);
});

test("switches committed display identities and never pages a hidden or stale pane", () => {
  const a = pane("one", "same"), b = pane("two", "same");
  b.scroll.clientWidth = 0;
  const ui = setup("h", a, b); ui.flush(); assert.equal(a.calls.length, 1);
  a.publish({ historyCursor: "second" }); a.scroll.clientWidth = 0; b.scroll.clientWidth = 800;
  b.timeline.displayThreadKey = "one:same";
  ui.flush(); assert.equal(a.calls.length, 1); assert.equal(b.calls.length, 0); assert.equal(a.listeners.size, 0);
  b.timeline.displayThreadKey = "two:same"; ui.navigation.dispatchEvent(new Event("currententrychange")); ui.flush();
  assert.deepEqual(b.calls, [["earlier"]]);
  a.publish({ historyCursor: "third" }); assert.equal(ui.frames.size, 0);
});

test("find owns its jump, virtual row recycling causes no work, closing find resumes paging", () => {
  const a = pane("local", "a"); a.timeline.findExpanded = true;
  const ui = setup("h", a); ui.flush(); assert.equal(a.calls.length, 0);
  const recycled = { type: "childList", target: { closest: selector => selector === ".messages-timeline-scroll" } };
  ui.mutate(Array(100).fill(recycled)); assert.equal(ui.frames.size, 0);
  a.publish({ hasMoreHistory: false, gaps: [{ seamItemId: "match", cursor: "first" }] }); ui.flush();
  a.timeline.findExpanded = false;
  ui.mutate([{ type: "childList", target: {}, addedNodes: [], removedNodes: [{ matches: () => true }] }]);
  ui.flush(); assert.deepEqual(a.calls, [["gap", "match"]]); assert.equal(ui.frames.size, 0);
});

test("opening waits for native positioning and follow, then settles each changed page before paint", () => {
  const a = pane("local", "a"), list = a.timeline.listRef.current, listeners = new Map();
  let positioned = false, following = false, data = [], endCalls = 0;
  a.timeline.liveFollowEnabled = a.listProps.maintainScrollAtEnd = true;
  list.getState = () => ({ data, isFollowingEnd: following, listen(name, fn) {
    listeners.set(name, fn); return () => listeners.delete(name);
  } });
  list.anchorVisibleContent = ({ hold }) => { assert.equal(hold, false); return positioned ? { key: "ready" } : undefined; };
  list.scrollToEnd = options => { assert.deepEqual(options, { animated: false }); endCalls++; };
  a.scroll.scrollTo = options => { assert.deepEqual(options, { top: a.scroll.scrollHeight, behavior: "instant" }); };
  const ui = setup("h", a); ui.flush(); assert.equal(a.calls.length, 0);
  positioned = true; listeners.get("readyToRender")(); ui.flush(); assert.equal(a.calls.length, 0);
  following = true; a.scroll.scrollTop = 200; listeners.get("isFollowingEnd")(); ui.flush(); assert.equal(a.calls.length, 0);
  a.scroll.scrollTop = 600; listeners.get("isAtEnd")(); ui.flush();
  assert.equal(a.calls.length, 1); assert.equal(listeners.size, 0);
  data = ["older", "recent"]; a.publish({ hasMoreHistory: false, historyCursor: null });
  ui.mutate([]); assert.equal(endCalls, 1); ui.flush(); assert.equal(endCalls, 1);
});

test("a wheel gesture releases an in-flight bottom adjustment before follow state commits", () => {
  const a = pane("local", "a"), list = a.timeline.listRef.current;
  let data = ["recent"];
  list.getState = () => ({ data, isFollowingEnd: true });
  list.scrollToEnd = () => assert.fail("overrode user scroll");
  a.timeline.liveFollowEnabled = a.listProps.maintainScrollAtEnd = true;
  const ui = setup("h", a); ui.flush(); assert.equal(a.calls.length, 1);
  const wheel = new Event("wheel"); Object.defineProperty(wheel, "target", { value: a.scroll });
  ui.doc.dispatchEvent(wheel);
  data = ["older", "recent"]; a.publish({ hasMoreHistory: false, historyCursor: null });
  ui.mutate([]); ui.flush(); assert.equal(ui.frames.size, 0);
});

test("after a native page starts at the header, paging continues without waiting for bottom follow", () => {
  const a = pane("local", "a"), list = a.timeline.listRef.current;
  a.timeline.liveFollowEnabled = a.listProps.maintainScrollAtEnd = true;
  a.scroll.scrollTop = 0;
  list.getState = () => ({ data: [], isFollowingEnd: false });
  list.scrollToEnd = () => assert.fail("moved the reader after native retry");
  a.publish({ loading: true });
  const ui = setup("h", a); ui.flush(); assert.deepEqual(a.calls, []);
  a.publish({ historyCursor: "after-retry", loading: false }); ui.flush();
  assert.deepEqual(a.calls, [["earlier"]]);
});

test("a reader who returns to live follow before the prepend can follow that page again", () => {
  for (const returnWhen of ["loading", "after-prepend", "still-reading"]) {
    const a = pane("local", "a"), list = a.timeline.listRef.current;
    let data = ["recent"], following = true, ends = 0;
    list.getState = () => ({ data, isFollowingEnd: following });
    list.scrollToEnd = () => { ends++; };
    a.scroll.scrollTo = () => {};
    a.timeline.liveFollowEnabled = a.listProps.maintainScrollAtEnd = true;
    const ui = setup("h", a);
    function fire(type, deltaY) {
      const event = new Event(type);
      Object.defineProperty(event, "target", { value: a.scroll });
      if (deltaY !== undefined) Object.defineProperty(event, "deltaY", { value: deltaY });
      ui.doc.dispatchEvent(event);
    }
    ui.flush();
    assert.deepEqual(a.calls, [["earlier"]]);
    fire("wheel", -100);
    a.scroll.scrollTop = 500; following = false; fire("scroll");
    if (returnWhen === "after-prepend") a.publish({ hasMoreHistory: false, historyCursor: null });
    if (returnWhen !== "still-reading") {
      a.scroll.scrollTop = 600; following = true; fire("scroll"); fire("wheel", 100);
    }
    data = ["older", "recent"];
    a.publish({ hasMoreHistory: false, historyCursor: null });
    ui.mutate([]); ui.flush();
    assert.equal(ends, returnWhen === "loading" ? 1 : 0, returnWhen);
    ui.lifetime.abort();
  }
});

test("retired turnFold settings migrate cleanly while preserving autoHistory and other preferences", () => {
  const data = new Map();
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const key = "irisrail.settings.v1";
  data.set(key, JSON.stringify({ turnFold: true, turnProgress: true, autoHistory: true, otherClientSetting: ["keep"] }));
  const restored = settingsStore(storage);
  assert.equal(restored.get().turnFold, undefined);
  assert.equal(restored.get().turnProgress, undefined);
  assert.equal(restored.get().autoHistory, true);
  assert.deepEqual(JSON.parse(data.get(key)), { autoHistory: true, otherClientSetting: ["keep"] });
});
