import test from "node:test";
import assert from "node:assert/strict";
import { duration, decorateRows, promptDuration, sharedClock, relativeTimestamp, rowSection, sidebarOrdering } from "../src/runtime/rows.js";
import { groupExecutionChildren, groupSubagents, subagentBadge } from "../src/adapters/subagents.mjs";
import { rightPanelAccess, rightThreadRequests } from "../src/adapters/right-panel.mjs";
import { slots, splitKey, realRow } from "../src/adapters/selectors.js";
import { navigateThread, openProjectDraft, routeRef } from "../src/adapters/navigation.js";
import { archiveThread, actionClient, buildCommand, isRunning } from "../src/adapters/native-actions.mjs";
import { archiveLabel, paletteBinding, unreadLabel } from "../src/adapters/native-menu.mjs";
import { settingsStore } from "../src/runtime/settings.js";
import { attentionRows, canMarkUnread, isUnread, rowStatus } from "../src/runtime/attention.js";
import { applyShellEvent, shellData } from "../src/adapters/snapshots.mjs";
import { notificationTracker } from "../src/runtime/notifications.js";
import { sample, next } from "./fixtures.mjs";

test("a sidebar drop preserves a later native layout shift and an independent fade", () => {
  const ordering = sidebarOrdering(), list = { tagName: "UL" };
  const frames = offset => [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0px)" }];
  const fade = { effect: { getKeyframes: () => frames(-70).map((frame, i) => ({ ...frame, opacity: i })) } };
  let translation = frames(-70);
  const move = { effect: { getKeyframes: () => translation, setKeyframes: next => { translation = next; } } };
  const row = { isConnected: true, parentElement: list, offsetTop: 20, getAnimations: () => [fade, move] };
  ordering.recordMove([row], () => { row.offsetTop = 80; });
  // A new sibling contributes 10px on top of the 60px the user already saw.
  row.offsetTop = 90;
  ordering.settleMoves([{ type: "childList", target: list, addedNodes: [{ nodeType: 1 }], removedNodes: [] }]);
  assert.deepEqual(translation, frames(-10));
});

test("navigation splits only the first colon, clicks a real row, falls back to the scoped router", async () => {
  const key = "local:branch:thread", ref = { environmentId: "local", threadId: "branch:thread" };
  assert.deepEqual(splitKey(key), ref);
  assert.deepEqual(routeRef("t3code://app/index.html#/local/branch%3Athread?tab=x"), ref);
  assert.deepEqual(routeRef("https://t3.example/local/branch%3Athread"), ref);
  for (const key of ["a", ":a", "b:", null]) assert.equal(splitKey(key), null);
  for (const url of ["https://t3.example/settings/chat", "t3code://app/#/draft/x", "https://t3.example/%ff/x"]) assert.equal(routeRef(url), null);
  const calls = [];
  const row = (id, cloned) => ({ dataset: { threadItem: id }, closest: () => cloned, querySelector: () => ({ click: () => calls.push(id) }) });
  const rows = [row(key, true), row("remote:branch:thread", false), row(key, false)];
  const page = { document: { querySelector: () => ({ querySelectorAll: () => rows }) }, __TSR_ROUTER__: { navigate: value => calls.push(value) } };
  await navigateThread(key, page);
  rows.pop();
  await navigateThread(key, page);
  assert.deepEqual(calls, [key, { to: "/$environmentId/$threadId", params: ref }]);
});

test("FLIP clones and their descendants are excluded; real rows receive only idempotent attributes", () => {
  const key = "a:thread:1", changes = [];
  function trackAttributes(node) {
    const attributes = new Map();
    return { ...node, attributes, hasAttribute: name => attributes.has(name), getAttribute: name => attributes.get(name),
      setAttribute(name, value) { changes.push(name); attributes.set(name, value); }, removeAttribute: name => attributes.delete(name) };
  }
  const stamp = { matches: () => false, querySelector: () => null, textContent: "刚刚" };
  const statusSlot = trackAttributes({ firstElementChild: stamp });
  const button = { matches: selector => selector === '[data-testid="sidebar-row-card"]',
    querySelector: selector => selector === '[class~="group/sidebar-status-slot"]' ? statusSlot : null, dataset: {} };
  const row = trackAttributes({ dataset: { threadItem: key }, closest: () => null,
    querySelector: selector => selector === slots.button ? button : statusSlot.hasAttribute("data-irisrail-timestamp-slot") ? statusSlot : null });
  const clone = { closest: () => true, dataset: row.dataset, setAttribute: () => assert.fail("clone changed") };
  const sidebar = { querySelectorAll: selector => selector === slots.row ? [clone, row] : [] };
  const threads = new Map([[key, sample()]]);
  const spans = new Map([[key, "2m 00s"]]);
  decorateRows(sidebar, threads, { status: true, duration: true }, spans);
  decorateRows(sidebar, threads, { status: true, duration: true }, spans);
  assert.deepEqual(changes, ["data-irisrail-state", "data-irisrail-tint", "data-irisrail-duration", "data-irisrail-timestamp-slot", "data-irisrail-run-time"]);
  assert.equal(row.attributes.get("data-irisrail-duration"), "2m 00s");
  assert.equal(statusSlot.attributes.get("data-irisrail-run-time"), "2m 00s");
  assert.equal(stamp.textContent, "刚刚");
  stamp.textContent = "✓ 完成";
  decorateRows(sidebar, threads, { status: true, duration: true, hideNativeTimestamp: true }, spans);
  assert.equal(row.attributes.has("data-irisrail-duration"), false);
  assert.equal(statusSlot.attributes.size, 0);
  decorateRows(sidebar, threads, {});
  assert.equal(row.attributes.size, 0);
  assert.equal(realRow({ closest: () => clone }), null);
});

test("six semantic states, nonblocking requests, completed duration and one shared clock", () => {
  const thread = sample();
  assert.equal(rowStatus(thread), "completed-unread");
  const completed = Date.parse(thread.latestRunCompletedAt);
  const visited = { ...thread, lastVisitedAt: completed };
  assert.equal(rowStatus(visited), "idle");
  visited.lastVisitedAt = completed - 1;
  assert.equal(rowStatus(visited), "completed-unread");
  visited.lastVisitedAt = completed + 1;
  assert.equal(rowStatus(visited), "idle");
  assert.equal(rowStatus({ ...thread, status: "failed" }), "failed");
  assert.equal(rowStatus({ ...thread, status: "queued" }), "running");
  assert.equal(rowStatus({ ...thread, pendingRuntimeRequest: { kind: "command" } }), "waiting-approval");
  assert.equal(rowStatus({ ...thread, pendingRuntimeRequest: { kind: "user_input" } }), "waiting-input");
  assert.equal(rowStatus({ ...thread, status: "running", pendingRuntimeRequest: { kind: "user_input", blocking: false } }), "waiting-input");
  assert.equal(duration({ ...thread, status: "running" }, Date.parse(thread.latestRunStartedAt) + 3000), "3s");
  assert.equal(duration({ ...thread, latestRunCompletedAt: "?" }), "");
  const calls = [];
  const clock = sharedClock(() => {}, { setInterval(callback, ms) { calls.push(ms); return 8; }, clearInterval(id) { calls.push(id); } });
  clock(false); clock(true); clock(true); clock(false); clock(false);
  assert.deepEqual(calls, [1000, 8]);
});

test("prompt duration spans the authored prompt and all in-cycle execution children", () => {
  const parent = { ...sample(), latestUserAuthoredMessageAt: "2026-11-28T17:13:53.305Z", latestRunRequestedAt: "2026-11-28T17:34:21Z",
    latestRunStartedAt: "2026-11-28T17:34:22Z", latestRunCompletedAt: "2026-11-28T17:53:50.231Z" };
  const child = thread => ({ thread });
  const previous = child({ latestRunStartedAt: "2026-11-28T17:13:52Z", status: "running" });
  const mcp = child({ createdAt: "2026-11-28T17:14:00Z", latestRunCompletedAt: "2026-11-28T17:30:00Z" });
  const provider = { createdAt: "2026-11-28T16:00:00Z", latestRunStartedAt: "2026-11-28T17:42:00Z", latestRunCompletedAt: "2026-11-28T17:51:00Z" };
  assert.equal(promptDuration(parent, [previous, mcp, child(provider)]), "39m 56s");
  assert.equal(promptDuration(parent, [mcp, child({ ...provider, latestRunCompletedAt: "2026-11-28T18:14:01Z" })]), "1h 00m");
  assert.equal(promptDuration(parent, [mcp, child({ ...provider, status: "running" })]), "");
  assert.equal(promptDuration(parent, [child({ ...provider, latestRunCompletedAt: "invalid" })]), "39m 56s");
  assert.equal(promptDuration({ ...parent, activeRunId: "next" }), "");
  assert.equal(promptDuration({ ...parent, latestRunCompletedAt: null }), "");
});

test("prompt duration handles steering, later prompts and legacy timestamps", () => {
  const run = { latestRunStartedAt: 10000, latestRunRequestedAt: 9000, latestRunCompletedAt: 15000 };
  assert.equal(promptDuration({ ...run, latestUserAuthoredMessageAt: 12000 }), "6s");
  assert.equal(promptDuration({ ...run, latestUserAuthoredMessageAt: 16000 }), "6s");
  assert.equal(promptDuration(run), "6s");
  assert.equal(promptDuration({ ...run, latestRunRequestedAt: 11000 }), "5s");
  assert.equal(promptDuration({ ...run, latestRunRequestedAt: null }), "5s");
  assert.equal(promptDuration({ ...run, latestRunStartedAt: null }), "6s");
  assert.equal(promptDuration({ latestUserAuthoredMessageAt: 8000, latestRunCompletedAt: 15000 }), "7s");
  assert.equal(promptDuration({ latestRunCompletedAt: 15000 }), "");
  assert.equal(promptDuration({ latestRunRequestedAt: 16000, latestRunCompletedAt: 15000 }), "");
});

test("native action payloads and connection scoping", async () => {
  for (const type of ["thread.archive", "thread.unarchive", "thread.pin"]) assert.deepEqual(buildCommand(type, "id", undefined, "cmd"), { type, threadId: "id", commandId: "cmd" });
  for (const type of ["thread.pin", "thread.pin.reorder", "thread.active.reorder"]) assert.deepEqual(buildCommand(type, "id", "0ab", "cmd"), { type, threadId: "id", commandId: "cmd", orderKey: "0ab" });
  for (const args of [["thread.delete", "one"], ["thread.pin.reorder", "one"], ["thread.archive", "one", "n"], ["thread.pin", "one", "0a"]]) assert.throws(() => buildCommand(...args));
  const dispatch = actionClient(() => ({ environmentId: "wrong", dispatch: () => assert.fail("wrong environment") }));
  await assert.rejects(dispatch({ environmentId: "a", threadId: "one" }, "thread.archive"), /配对/);
  assert.ok(isRunning({ status: "idle", activityRunStatus: "running" }));
});

test("native archive only uses a verified unambiguous palette shortcut and an exact action label", () => {
  const shortcut = { key: "k", modKey: true }, palette = { command: "commandPalette.toggle", shortcut };
  assert.deepEqual(paletteBinding([palette]), shortcut);
  assert.equal(paletteBinding([palette, { command: "chat.new", shortcut }]), null);
  assert.equal(paletteBinding([{ ...palette, shortcut: { key: "k" } }]), null);
  assert.equal(paletteBinding([]), null);
  assert.ok(archiveLabel("归档会话") && !archiveLabel("删除或归档会话") && !archiveLabel("Unarchive thread"));
});

function archiveCase() {
  const ref = { environmentId: "host", threadId: "t" };
  const events = [];
  const options = {
    thread: () => sample("t"), confirmArchive: true, confirm: () => { events.push("confirm"); return true; },
    href: () => { events.push("href"); return "/host/t"; }, current: () => ref,
    dispatch: async (target, type) => { assert.deepEqual(target, ref); events.push(type); },
    undo: callback => { events.push("undo"); options.revert = callback; },
    draft: (target, project) => { assert.deepEqual(target, ref); assert.equal(project, "project"); events.push("draft"); }
  };
  return { ref, events, options };
}

test("archive confirms, records href, waits for success, registers undo and opens same-project draft in order", async () => {
  const { ref, events, options } = archiveCase();
  assert.equal(await archiveThread(ref, options), "archived");
  assert.deepEqual(events, ["confirm", "href", "thread.archive", "undo", "href", "draft"]);
  await options.revert();
  assert.equal(events.at(-1), "thread.unarchive");
});

test("archive guards running, cancellation, changed route, background target and dispatch failure", async () => {
  const { ref, events, options } = archiveCase();
  assert.equal(await archiveThread(ref, { ...options, thread: () => ({ status: "waiting" }) }), "blocked");
  assert.deepEqual(events, []);
  assert.equal(await archiveThread(ref, { ...options, confirm: () => false }), "cancelled");
  const gate = Promise.withResolvers();
  let route = "/host/t";
  const pending = archiveThread(ref, { ...options, confirmArchive: false, href: () => route, dispatch: () => gate.promise });
  await next(); route += "?tab=files"; gate.resolve();
  await pending;
  assert.deepEqual(events, ["undo"]);
  events.length = 0;
  await archiveThread(ref, { ...options, current: () => ({ ...ref, environmentId: "other" }) });
  assert.ok(!events.includes("draft"));
  events.length = 0;
  await assert.rejects(archiveThread(ref, { ...options, dispatch: () => Promise.reject(new Error("failed")) }));
  assert.deepEqual(events, ["confirm", "href"]);
});

test("leaving and returning to the same href during archive preserves the user's page", async () => {
  const { ref, options, events } = archiveCase();
  let revision = 3;
  await archiveThread(ref, { ...options, routeRevision: () => revision, dispatch: async () => { revision += 2; } });
  assert.ok(events.includes("undo") && !events.includes("draft"));
});

test("undo on a different route or a revisited draft restores the thread without taking over navigation", async () => {
  for (const change of ["new page", "revisited"]) {
    const { ref, options, events } = archiveCase();
    let href = "/host/t", revision = 0;
    await archiveThread(ref, { ...options, href: () => href, routeRevision: () => revision,
      draft: () => { href = "/draft/new"; return { href, revision: ++revision }; }, back: () => assert.fail("unexpected navigation") });
    if (change === "new page") href = "/host/other";
    else revision += 2;
    await options.revert();
    assert.equal(events.at(-1), "thread.unarchive");
  }
});

test("project draft selects the original environment's native project control, including after the row leaves", () => {
  const ref = { environmentId: "a", threadId: "id" }, events = [];
  const folder = id => ({ dataset: { sidebarActionFor: id }, click: () => events.push(id) });
  const sidebar = { querySelectorAll: selector => selector === slots.row ? [] : [folder("folder:b:/work"), folder("folder:a:/work")],
    querySelector: () => null };
  const page = { location: { href: "t3code://app/#/a/id" }, CustomEvent, document: { querySelector: () => sidebar, dispatchEvent: () => true } };
  assert.ok(openProjectDraft(ref, "project", page, { id: "project", workspaceRoot: "/work/" }));
  assert.deepEqual(events, ["folder:a:/work"]);
  assert.equal(openProjectDraft(ref, "different", page, { id: "project", workspaceRoot: "/work" }), false);
  page.location.href = "t3code://app/#/b/id";
  assert.equal(openProjectDraft(ref, "project", page, { id: "project", workspaceRoot: "/work" }), false);
});

test("archive departure picks a visible neighbor in the same project and environment before the top new-thread button", () => {
  const clicked = [], ref = { environmentId: "a", threadId: "current" };
  const ids = ["a:current", "b:neighbor", "a:archived", "a:unrelated", "a:neighbor"];
  const rows = ids.map(id => ({ dataset: { threadItem: id }, closest: () => null, querySelector: () => ({ click: () => clicked.push(id) }) }));
  const sidebar = { querySelectorAll: selector => selector === slots.row ? rows : [], querySelector: () => ({ dispatchEvent: () => clicked.push("new") }) };
  const page = { document: { querySelector: () => sidebar }, location: { href: "https://fixture.invalid/a/current" }, MouseEvent: Event };
  const threads = [{ id: "neighbor", projectId: "p" }, { id: "unrelated", projectId: "other" }, { id: "archived", projectId: "p", archivedAt: 100 }];
  assert.equal(openProjectDraft(ref, "p", page, undefined, threads), true);
  rows.pop();
  assert.equal(openProjectDraft(ref, "p", page, undefined, threads), true);
  assert.deepEqual(clicked, ["a:neighbor", "new"]);
});

test("relative timestamps exclude state labels and the hidden timestamp switch is opt-in across presets", () => {
  for (const text of ["刚刚", "now", "just now", "1mo", "24 sec", "2 分钟前", "3 hours ago", "4周", "1个月"]) assert.ok(relativeTimestamp(text), text);
  for (const text of ["", "Pending", "等待同步", "✓ 完成", "运行中 1m", "Woke", "准备：2h", "1m 10s"]) assert.equal(relativeTimestamp(text), false, text);
  const state = new Map();
  const storage = { getItem: key => state.get(key), setItem: (key, value) => state.set(key, value) };
  storage.setItem("irisrail.settings.v1", JSON.stringify({ rail: false, inbox: true, preset: "完整增强" }));
  const store = settingsStore(storage);
  assert.equal(store.get().hideNativeTimestamp, false);
  assert.equal(store.label(), "自定义");
  assert.equal(Object.hasOwn(store.get(), "rail"), false);
  assert.equal(Object.hasOwn(store.get(), "inbox"), false);
  for (const preset of ["完整增强", "专注极简", "静默省电"]) {
    store.set({ hideNativeTimestamp: true });
    assert.equal(settingsStore(storage).get().hideNativeTimestamp, true);
    store.preset(preset);
    assert.equal(store.get().hideNativeTimestamp, false);
    assert.equal(store.get().duration, preset === "完整增强");
    assert.equal(store.get().notify, false);
  }
});

test("sortable groups separate pinned, flat active and exact folder identity", () => {
  assert.equal(rowSection("folder:one", {}, { boring: true, working: true }), "folder:one");
  assert.equal(rowSection("folder:two", undefined, { boring: true }), "folder:two");
  assert.equal(rowSection("folder:one", { pinnedAt: 2 }, { boring: true }), null);
  assert.equal(rowSection("pinned", { pinnedAt: 2 }, { boring: true }), "pinned");
  assert.equal(rowSection("folder:one", { archivedAt: 2 }, {}), null);
  assert.equal(rowSection("", {}, {}), "active");
  assert.equal(rowSection("shelf:working", { pinnedAt: 2 }, {}), null);
});

test("inbox orders main threads by attention, bubbles unblocked child requests and retains ordinary forks", () => {
  const complete = { status: "completed", latestRunCompletedAt: 400 };
  const ask = { status: "running", pendingRuntimeRequest: { kind: "user_input", blocking: false, createdAt: 300 } };
  const approval = { status: "waiting", pendingRuntimeRequest: { kind: "auth_refresh", id: "refresh", createdAt: 200 } };
  const threads = new Map(Object.entries({
    "a:input-parent": { status: "running" },
    "a:input-child": { ...ask, parentThreadId: "input-parent", relationshipToParent: "subagent" },
    "a:approval-child": { ...approval, parentThreadId: "approval-parent", relationshipToParent: "subagent" },
    "a:approval-parent": { ...ask, updatedAt: 600 },
    "a:fork": { ...complete, parentThreadId: "input-parent", relationshipToParent: "fork" },
    "a:failure": { status: "failed", updatedAt: 800 },
    "a:side": { ...complete, parentThreadId: "input-parent", relationshipToParent: "side_chat" },
    "a:step": { ...complete, parentThreadId: "input-parent", relationshipToParent: "workflow_step" },
    "a:delegated": { ...complete, delegatedFrom: { environmentId: "a", threadId: "input-parent" } },
    "a:archived": { ...approval, archivedAt: 900 },
    "a:settled": { ...approval, settledAt: 900 },
    "a:snoozed": { ...approval, snoozedUntil: 1001 },
    "a:snooze-expired": { ...approval, snoozedUntil: 1000 },
    "b:orphan": { ...approval, relationshipToParent: "subagent", parentThreadId: "input-parent" }
  }));
  const entries = attentionRows(threads, 1000);
  assert.deepEqual(entries.map(({ key, status, childKey }) => [key, status, childKey]), [
    ["a:approval-parent", "waiting-approval", "a:approval-child"], ["a:snooze-expired", "waiting-approval", undefined],
    ["a:input-parent", "waiting-input", "a:input-child"], ["a:failure", "failed", undefined], ["a:fork", "completed-unread", undefined]
  ]);
  assert.equal(rowStatus({ ...complete, latestRunId: "run", interactionMode: "plan", hasActionableProposedPlan: true }), "waiting-input");
  assert.equal(rowStatus({ ...complete, status: "starting", interactionMode: "plan", hasActionableProposedPlan: true }), "running");
  assert.equal(rowStatus({ ...approval, pendingRuntimeRequest: { kind: "auth_refresh", blocking: false } }), "waiting-approval");
});

test("quiet checks are never unread or eligible to mark unread, including live changes and old shells", () => {
  const row = { id: "check", status: "completed", latestRunId: "quiet", latestRunCompletedAt: 200, latestRunQuiet: true };
  const initial = shellData({ snapshotSequence: 1, threads: [{ ...row, lastVisitedAt: 100 }] });
  const updated = applyShellEvent(initial, { kind: "thread.updated", location: "active", sequence: 2,
    thread: { ...row, status: "idle", lastVisitedAt: 300 } });
  for (const thread of [initial.threads[0], updated.threads[0]]) {
    assert.equal(thread.latestRunQuiet, true);
    assert.equal(isUnread(thread), false);
    assert.equal(canMarkUnread(thread, "idle"), false);
    assert.equal(rowStatus(thread), "idle");
    assert.deepEqual(attentionRows(new Map([["local:check", thread]])), []);
  }
  const nextRun = applyShellEvent(updated, { kind: "thread.updated", location: "active", sequence: 3,
    thread: { id: "check", status: "completed", latestRunId: "manual", latestRunCompletedAt: 400, lastVisitedAt: 300 } });
  assert.equal(rowStatus(nextRun.threads[0]), "completed-unread");
});

test("a marked background wait survives projection and yields to explicit requests and failures", () => {
  const row = { id: "login", status: "completed", latestRunId: "run", latestRunCompletedAt: 200, lastVisitedAt: 100,
    pendingBackgroundTasks: [
      { kind: "command", awaited: true, needsUserAction: true, needsUserActionAt: 250, description: "private" },
      { kind: "command", awaited: true, needsUserAction: true, needsUserActionAt: 210 },
      { kind: "command", needsUserActionAt: 300 }
    ] };
  const initial = shellData({ snapshotSequence: 1, threads: [row] });
  const updated = applyShellEvent(initial, { kind: "thread.updated", location: "active", sequence: 2,
    thread: { ...row, lastVisitedAt: 400 } });
  for (const thread of [initial.threads[0], updated.threads[0]]) {
    assert.equal(thread.needsUserAction, true);
    assert.equal(thread.pendingBackgroundTasks, undefined);
    assert.equal(thread.completionHeld, true);
    assert.equal(rowStatus(thread), "waiting-action");
    assert.equal(isUnread(thread), false);
    assert.equal(canMarkUnread(thread, "idle"), false);
    const [entry] = attentionRows(new Map([["local:login", thread]]));
    assert.equal(entry.status, "waiting-action");
    assert.equal(entry.at, 250);
    assert.equal(entry.request, undefined);
    assert.equal(rowStatus({ ...thread, pendingRuntimeRequest: { kind: "user_input" } }), "waiting-input");
    assert.equal(rowStatus({ ...thread, pendingRuntimeRequest: { kind: "command" } }), "waiting-approval");
    assert.equal(rowStatus({ ...thread, status: "failed" }), "failed");
  }
  const cleared = applyShellEvent(updated, { kind: "thread.updated", location: "active", sequence: 3,
    thread: { ...row, lastVisitedAt: 400, pendingBackgroundTasks: [] } });
  assert.equal(rowStatus(cleared.threads[0]), "idle");
  assert.equal(canMarkUnread(cleared.threads[0]), true);
});

test("mark unread is permitted only for an idle completed and already visited run and honors DOM read override", () => {
  const thread = { status: "completed", latestRunCompletedAt: 2000, lastVisitedAt: 3000 };
  assert.equal(canMarkUnread(thread), true);
  for (const row of [undefined, { ...thread, activeRunId: "new" }, { ...thread, status: "queued" }, { ...thread, status: "failed" },
    { ...thread, status: "interrupted" }, { ...thread, status: "cancelled" }, { ...thread, status: "idle" },
    { ...thread, latestRunCompletedAt: undefined }, { ...thread, lastVisitedAt: 1000 }, { ...thread, lastVisitedAt: undefined }]) {
    assert.equal(canMarkUnread(row), false);
  }
  assert.equal(canMarkUnread({ ...thread, status: "idle", latestRunId: "done" }), true);
  assert.equal(canMarkUnread({ ...thread, lastVisitedAt: 1000 }, "idle"), true);
  assert.equal(canMarkUnread({ ...thread, lastVisitedAt: 1000 }, "waiting-input"), false);
  assert.equal(canMarkUnread(thread, "completed-unread"), false);
  assert.deepEqual(buildCommand("thread.mark-unread", "a", undefined, "action"), {
    type: "thread.mark-unread", threadId: "a", commandId: "action"
  });
  for (const label of ["Mark unread", "标为未读", "Als ungelesen markieren", "Marcar como no leído", "Marquer comme non lu",
    "未読にする", "읽지 않음으로 표시", "Marcar como não lida", "Отметить непрочитанным", "Markera som oläst"]) assert.ok(unreadLabel(label));
  assert.equal(unreadLabel("Mark read"), false);
});

test("background reminders baseline by generation and deduplicate completion, request IDs and native system delivery", () => {
  const events = [], tracker = notificationTracker(event => events.push(event));
  const row = { id: "one", title: "合成会话", status: "completed", latestRunCompletedAt: 1000, lastVisitedAt: 1500 };
  let sequence = 0;
  const accept = (patch, { generation = "first", source = "live", nativeMode = "off", background = true, enabled = true } = {}) =>
    tracker.accept({ ref: { environmentId: "a" }, connectionGeneration: generation, shellSource: source,
      shell: { sequence: sequence++, threads: [{ ...row, ...patch }] } }, { background, enabled, nativeMode });
  accept({ status: "failed", latestRunId: "old" }, { source: "cached" });
  accept({});
  accept({ lastVisitedAt: null });
  assert.deepEqual(events, []);
  accept({ latestRunCompletedAt: 2000 });
  accept({ lastVisitedAt: 2100, latestRunCompletedAt: 2000 });
  accept({ lastVisitedAt: null, latestRunCompletedAt: 2000 });
  const input = id => ({ status: "running", pendingRuntimeRequest: { id, kind: "user_input", blocking: false } });
  accept(input("first"));
  accept(input("first"));
  accept(input("second"), { nativeMode: "notifications-and-sound" });
  accept(input("third"), { background: false });
  accept(input("third"));
  accept(input("fourth"), { generation: "second" });
  accept({ status: "running", pendingRuntimeRequest: { kind: "auth_refresh", id: "auth" } },
    { generation: "second", nativeMode: "notifications" });
  accept({ status: "failed", latestRunId: "fresh" }, { generation: "second", nativeMode: "sound" });
  assert.deepEqual(events.map(event => event.title), ["会话已完成", "等待输入", "需刷新鉴权", "会话失败"]);
  assert.ok(events.every(event => event.key === "a:one"));
});

test("formal child groups use the same-environment fork family root and reject foreign, hidden and broken lineages", () => {
  const formal = { relationshipToParent: "subagent", creationSource: "mcp" };
  const child = (id, properties = {}) => ({ id, ...formal, ...properties });
  const records = [
    { id: "root" }, { id: "fork", relationshipToParent: "fork", parentThreadId: "root" },
    { id: "archive-root", archivedAt: 1 }, { id: "deleted-root", deletedAt: 1 },
    child("nested", { parentThreadId: "fork", rootThreadId: "root", createdAt: 10, updatedAt: 999 }),
    child("walk", { parentThreadId: "nested", createdAt: 20 }),
    child("root-preferred", { rootThreadId: "root", parentThreadId: "broken", createdAt: 20 }),
    child("fallback", { rootThreadId: "fallback", parentThreadId: "fork", createdAt: "broken", updatedAt: 15 }),
    child("no-time", { rootThreadId: "root" }),
    child("provider", { creationSource: "provider", parentThreadId: "root" }),
    child("unknown", { creationSource: undefined, parentThreadId: "root" }),
    child("side", { relationshipToParent: "side_chat", parentThreadId: "root" }),
    child("step", { relationshipToParent: "workflow_step", parentThreadId: "root" }),
    child("archived", { archivedAt: 1, parentThreadId: "root" }),
    child("deleted", { deletedAt: 1, parentThreadId: "root" }),
    child("wrong-env", { delegatedFrom: { environmentId: "b", threadId: "root" }, parentThreadId: "root" }),
    child("foreign-root", { rootThreadId: "only-in-b", parentThreadId: "root" }),
    child("foreign-parent", { parentThreadId: "only-in-b" }),
    child("bad-host", { rootThreadId: "step" }),
    child("archived-host", { rootThreadId: "archive-root" }),
    child("deleted-host", { parentThreadId: "deleted-root" }),
    child("cycle", { parentThreadId: "loop" }), child("loop", { parentThreadId: "cycle" }),
    child("self", { parentThreadId: "self", rootThreadId: "self" }),
    child("dangling", { parentThreadId: "missing" })
  ];
  const threads = new Map(records.map(thread => [`a:${thread.id}`, thread]));
  threads.set("b:only-in-b", { id: "only-in-b" });
  threads.set("b:root", { id: "root" });
  threads.set("b:walk", child("walk", { parentThreadId: "root" }));
  const order = () => [...groupSubagents(threads)].map(([parent, children]) => [parent, children.map(item => item.key)]);
  const expected = [
    ["a:root", ["a:root-preferred", "a:walk", "a:fallback", "a:nested", "a:no-time", "a:side"]], ["b:root", ["b:walk"]]
  ];
  assert.deepEqual(order(), expected);
  threads.set("a:nested", { ...threads.get("a:nested"), updatedAt: 10000, status: "running" });
  assert.deepEqual(order(), expected);
  assert.deepEqual([...groupExecutionChildren(threads)].map(([parent, children]) => [parent, children.map(item => item.key)]), [
    ["a:root", ["a:nested", "a:walk", "a:root-preferred", "a:fallback", "a:no-time", "a:provider", "a:unknown", "a:step"]],
    ["b:root", ["b:walk"]]
  ]);
});

test("child badges use the scoped driver and initials of the configured instance name", () => {
  const providers = [{ instanceId: "demo-one", driver: "codex", displayName: "Desk · Codex" },
    { instanceId: "custom", displayName: "Local Gateway" }, { instanceId: "local", displayName: "private@example.test" }];
  assert.deepEqual(subagentBadge("demo-one", providers), { text: "DC", name: "Desk · Codex", mark: "codex" });
  assert.deepEqual(subagentBadge("custom", providers), { text: "LG", name: "Local Gateway" });
  assert.deepEqual(subagentBadge("local", providers), { text: "LO", name: "local" });
  assert.equal(subagentBadge("private@example.test", providers), null);
  assert.deepEqual(subagentBadge("personal", [{ instanceId: "personal", driver: "antigravity-acp", displayName: "Atlas Preview" }]),
    { text: "AP", name: "Atlas Preview", mark: "antigravity" });
  assert.equal(subagentBadge("codex", [{ instanceId: "codex", driver: "custom-driver" }]).mark, undefined);
  assert.deepEqual(subagentBadge("codex", providers), { text: "CO", name: "codex", mark: "codex" });
  assert.deepEqual(subagentBadge("second", [{ instanceId: "second", driver: "antigravity", displayName: "Atlas_Unit" }]),
    { text: "AU", name: "Atlas_Unit", mark: "antigravity" });
});

test("child visibility defaults and persistence match all three presets", () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const store = settingsStore(storage);
  assert.equal(store.get().subagents, true);
  assert.equal(store.get().composerSubtasks, false);
  for (const [preset, expected] of [["专注极简", true], ["静默省电", false], ["完整增强", true]]) {
    store.preset(preset);
    assert.equal(settingsStore(storage).get().subagents, expected);
    assert.equal(settingsStore(storage).get().composerSubtasks, false);
  }
  store.set({ subagents: false });
  assert.equal(settingsStore(storage).get().subagents, false);
  for (const [old, expected] of [[{ subagents: false }, false], [{ subagents: true }, false],
    [{ preset: "完整增强", composerSubtasks: true }, false], [{ preset: "自定义", composerSubtasks: true }, true],
    [{ composerSubtasks: false }, false]]) {
    storage.setItem("irisrail.settings.v1", JSON.stringify(old));
    assert.equal(settingsStore(storage).get().composerSubtasks, expected);
  }
});

test("presets follow restored features and leave power saver when live sampling is enabled", () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const store = settingsStore(storage);
  assert.equal(store.label(), "完整增强");
  store.set({ lang: "en", rowIcons: ["branch", "pin"], showQuotaResetTimes: false });
  for (const name of ["完整增强", "专注极简", "静默省电"]) {
    store.preset(name);
    store.set({ context: true });
    assert.equal(store.label(), "自定义");
    store.set({ context: false });
    assert.equal(store.label(), name);
    assert.deepEqual(store.get().rowIcons, ["branch", "pin"]);
    assert.equal(store.get().lang, "en");
    assert.equal(store.get().showQuotaResetTimes, false);
  }
  store.set({ hud: true, tps: true });
  assert.equal(store.get().powerSave, false);
  const older = { ...store.get(), preset: "自定义", powerSave: true };
  storage.setItem("irisrail.settings.v1", JSON.stringify(older));
  const restored = settingsStore(storage);
  assert.equal(restored.get().powerSave, false);
  restored.set({ hud: false, tps: false });
  assert.equal(restored.label(), "静默省电");
  assert.equal(restored.get().powerSave, true);
});

test("sidebar preferences migrate disabled features, cap personal icons and keep native extensions and dragging independent", () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const store = settingsStore(storage), state = settings => {
    const { actions, order, extendMenu } = settings.get();
    return [actions, order, extendMenu];
  };
  assert.deepEqual(state(store), [true, true, true]);
  assert.deepEqual(store.get().rowIcons, ["archive", "unread", "branch"]);
  assert.deepEqual(store.get().menuActions, ["rename", "pin", "tasks", "chats", "origin", "delete"]);
  assert.deepEqual(store.get().menuLayout, ["archive", "unread", "branch", "rename", "pin", "tasks", "chats", "origin", "snooze", "copy-thread", "copy",
    "settle", "delete", "export", "regenerate-title", "context", "up", "down"]);
  storage.setItem("irisrail.settings.v1", JSON.stringify({ rowIcons: ["project-settings", "unread", "branch"],
    menuActions: ["copy", "filter-by-project"], menuLayout: ["copy", "project-settings", "filter-by-project", "unread", "branch"] }));
  const migrated = settingsStore(storage).get();
  assert.deepEqual(migrated.rowIcons, ["unread", "branch"]);
  assert.deepEqual(migrated.menuActions, ["copy"]);
  assert.deepEqual(migrated.menuLayout.slice(0, 3), ["copy", "unread", "branch"]);
  assert.ok(migrated.menuLayout.includes("copy-thread"));
  assert.ok(!migrated.menuLayout.some(id => ["filter-by-project", "project-settings"].includes(id)));
  for (const key of ["context", "composerSubtasks", "notify"]) assert.equal(store.get()[key], false);
  assert.equal(store.get().rowStripe, true);
  for (const [saved, expected] of [
    [{ status: false, hideLocalMachine: true }, false],
    [{ status: false, rowStripe: true, hideLocalMachine: false }, true]
  ]) {
    storage.setItem("irisrail.settings.v1", JSON.stringify(saved));
    const migrated = settingsStore(storage).get();
    assert.equal(migrated.rowStripe, expected);
    assert.equal(Object.hasOwn(migrated, "hideLocalMachine"), false);
    assert.equal(Object.hasOwn(JSON.parse(storage.getItem("irisrail.settings.v1")), "hideLocalMachine"), false);
  }
  assert.ok(!Object.hasOwn(store.get(), "relationPlacement") && !Object.hasOwn(store.get(), "exportMarkdown"));
  for (const [preset, enabled] of [["完整增强", true], ["专注极简", false], ["静默省电", false]]) {
    store.preset(preset);
    assert.deepEqual(state(settingsStore(storage)), [enabled, enabled, enabled]);
  }
  store.set({ actions: true, rowIcons: ["rename", "rename", "bogus", "branch", "pin", "archive"], order: true });
  store.set({ actions: false });
  assert.deepEqual(state(settingsStore(storage)), [false, true, false]);
  assert.deepEqual(settingsStore(storage).get().rowIcons, ["rename", "branch", "pin"]);
  store.set({ actions: true, rowIcons: [], extendMenu: true });
  assert.deepEqual(settingsStore(storage).get().rowIcons, []);
  storage.setItem("irisrail.settings.v1", JSON.stringify({ actions: false, rowArchive: false, rowUnread: true, subagentExpand: "manual", exportMarkdown: true }));
  const upgraded = settingsStore(storage);
  assert.deepEqual(state(upgraded), [false, false, false]);
  assert.deepEqual(upgraded.get().rowIcons, ["unread", "branch"]);
  assert.ok(!Object.hasOwn(upgraded.get(), "exportMarkdown"));
  assert.deepEqual(upgraded.get(), settingsStore(storage).get());
  storage.setItem("irisrail.settings.v1", JSON.stringify({ relationPlacement: "right", nativeShortcuts: ["copy", "settle"] }));
  const prior = settingsStore(storage);
  assert.ok(!Object.hasOwn(prior.get(), "relationPlacement"));
  assert.ok(prior.get().menuActions.includes("copy") && !prior.get().menuActions.includes("rename"));
  prior.set({ menuActions: [], rowIcons: ["settle", "copy", "tasks"] });
  assert.deepEqual(settingsStore(storage).get().menuActions, []);
  assert.ok(!Object.hasOwn(JSON.parse(storage.getItem("irisrail.settings.v1")), "relationPlacement"));
});

test("the shared action grid preserves both visible orders from legacy settings, including overlapping picks", () => {
  const rowIcons = ["unread", "archive", "branch"], menuActions = ["branch", "tasks", "archive", "chats", "unread", "rename", "delete"];
  const menuLayout = ["branch", "tasks", "archive", "chats", "unread", "pin", "rename", "delete"];
  let json = JSON.stringify({ rowIcons, menuActions, menuLayout });
  const storage = { getItem: () => json, setItem: (_, value) => { json = value; } };
  const store = settingsStore(storage), saved = store.get(), layout = saved.menuLayout;
  assert.equal(new Set(layout).size, 18);
  assert.deepEqual(layout.filter(id => rowIcons.includes(id)), rowIcons);
  assert.deepEqual(saved.rowIcons, rowIcons);
  assert.deepEqual(saved.menuActions.filter(id => !rowIcons.includes(id)), ["tasks", "chats", "rename", "delete"]);
  store.set({ rowIcons: ["unread", "branch"] });
  assert.deepEqual(settingsStore(storage).get().menuLayout, layout);
  assert.deepEqual(store.get().menuActions, layout.filter(id => menuActions.includes(id)));
});

test("right panel discovers feature-compatible exports once across concurrent same-origin callers", async () => {
  const names = ["https://app.test/assets/rightPanelStore-valid.js", "https://app.test/assets/rightPanelStore-other.js",
    "https://foreign.test/assets/rightPanelStore-foreign.js", "https://app.test/other/rightPanelStore-other.js"];
  const gate = Promise.withResolvers(), loads = [];
  const store = { subscribe() {}, getState: () => ({ byThreadKey: {}, openThread() {} }) };
  const access = rightPanelAccess({
    location: new URL("https://app.test/a/root"),
    performance: { getEntriesByType: () => names.map(name => ({ name })) },
    document: { querySelectorAll: () => [{ href: names[0] }, { src: names[1] }] }
  }, async url => {
    loads.push(url);
    return url === names[0] ? gate.promise : { wrong: { getState: () => ({ openThread() {} }) } };
  });
  const first = access.discover();
  assert.equal(access.discover(), first);
  gate.resolve({ discoveryAlias: store });
  assert.equal(await first, store);
  assert.equal(await access.discover(), store);
  assert.deepEqual(loads, names.slice(0, 2));
});

test("right panel waits for the parent and prevents an older pending click from opening", async () => {
  let route = { environmentId: "a", threadId: "current" };
  const gate = Promise.withResolvers(), calls = [];
  const requests = rightThreadRequests({
    current: () => route,
    discover: () => ({ getState: () => ({ openThread: (ref, id) => calls.push(["open", ref.threadId, id]) }) }),
    async navigate(ref, parent) {
      calls.push(["navigate", ref.threadId, parent]);
      if (ref.threadId === "p1") await gate.promise;
      route = ref;
    }
  });
  const first = requests.open({ environmentId: "a", parentThreadId: "p1", childThreadId: "c1" });
  await next();
  assert.deepEqual(calls, [["navigate", "p1", true]]);
  const latest = requests.open({ environmentId: "b", parentThreadId: "p2", childThreadId: "c2" });
  gate.resolve();
  assert.deepEqual(await Promise.all([first, latest]), ["superseded", "opened"]);
  assert.deepEqual(calls, [["navigate", "p1", true], ["navigate", "p2", true], ["open", "p2", "c2"]]);
});

test("right panel falls back once when unavailable and aborts missing or failed parent navigation", async () => {
  const calls = [], request = { environmentId: "a", parentThreadId: "p", childThreadId: "c" };
  const options = { current: () => null, navigate: (ref, parent) => calls.push([ref.threadId, parent]) };
  const absent = rightThreadRequests({ ...options, discover: () => undefined });
  assert.equal(await absent.open({ ...request, panelOnly: true }), "failed");
  assert.deepEqual(calls, []);
  assert.equal(await absent.open(request), "fallback");
  assert.deepEqual(calls, [["c", false]]);
  const store = { getState: () => ({ openThread: () => assert.fail("unexpected open") }) };
  assert.equal(await rightThreadRequests({ ...options, discover: () => store }).open(request), "failed");
  assert.equal(await rightThreadRequests({ ...options, discover: () => store, navigate: () => { throw Error("route failed"); } }).open(request), "failed");
  assert.deepEqual(calls, [["c", false], ["p", true]]);
  assert.equal(await rightThreadRequests({ ...options, discover: () => assert.fail("full width must navigate immediately") })
    .open({ ...request, fullWidth: true }), "main");
  assert.deepEqual(calls.at(-1), ["c", true]);
});

test("canceling a request during right panel discovery leaves navigation and the panel alone", async t => {
  const gate = Promise.withResolvers();
  const discover = t.mock.fn(() => gate.promise), navigate = t.mock.fn(), openThread = t.mock.fn();
  const requests = rightThreadRequests({ discover, navigate, current: () => ({ environmentId: "env", threadId: "elsewhere" }) });
  const pending = requests.open({ environmentId: "env", parentThreadId: "parent", childThreadId: "child" });
  await Promise.resolve();
  assert.equal(discover.mock.callCount(), 1);
  requests.cancel();
  gate.resolve({ getState: () => ({ openThread }) });
  assert.equal(await pending, "superseded");
  assert.equal(navigate.mock.callCount(), 0);
  assert.equal(openThread.mock.callCount(), 0);
});

test("legacy idle time options migrate with duration precedence and old patches map back", () => {
  let saved;
  const storage = { getItem: () => saved, setItem: (key, value) => { saved = value; } };
  assert.equal(settingsStore(storage).get().idleTime, "duration");
  for (const [legacy, mode] of [[{ duration: true, hideNativeTimestamp: true }, "duration"],
    [{ duration: false, hideNativeTimestamp: true }, "hidden"], [{ hud: true }, "relative"]]) {
    saved = JSON.stringify(legacy);
    assert.equal(settingsStore(storage).get().idleTime, mode);
  }
  const store = settingsStore(storage);
  store.set({ duration: true }); assert.equal(store.get().idleTime, "duration");
  store.set({ duration: false }); assert.equal(store.get().idleTime, "relative");
  store.set({ hideNativeTimestamp: true }); assert.equal(store.get().idleTime, "hidden");
  store.set({ hideNativeTimestamp: false }); assert.equal(store.get().idleTime, "relative");
  store.set({ idleTime: "hidden", duration: true });
  assert.deepEqual([store.get().idleTime, store.get().duration, store.get().hideNativeTimestamp], ["hidden", false, true]);
  assert.equal(Object.hasOwn(JSON.parse(saved), "hideNativeTimestamp"), false);
});

test("ordinary forks preserve an optional title and reject sideChat", () => {
  const build = options => buildCommand("thread.fork", "source", { targetThreadId: "child", ...options }, "command");
  const branch = {
    type: "thread.fork", commandId: "command", createdBy: "user", creationSource: "web", sourceThreadId: "source",
    targetThreadId: "child", sourcePoint: { type: "latest_stable" }
  };
  assert.deepEqual(build(), branch);
  assert.deepEqual(build({ title: "   " }), branch);
  assert.deepEqual(build({ title: "  Alternative plan  " }), { ...branch, title: "Alternative plan" });
  for (const options of [
    { sideChat: true }, { sideChat: false }, { sideChat: null },
    { title: 0 }, { title: null }, { targetThreadId: "" }
  ]) {
    assert.throws(() => build(options), /无效的聊天分支参数/);
  }
});
