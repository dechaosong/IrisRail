import test from "node:test";
import assert from "node:assert/strict";
import { duration, rowStatus, decorateRows, sharedClock } from "../src/runtime/rows.js";
import { slots, splitKey, realRow } from "../src/adapters/selectors.js";
import { navigateThread, openProjectDraft, routeRef } from "../src/adapters/navigation.js";
import { archiveThread, actionClient, buildCommand, isRunning } from "../src/adapters/native-actions.mjs";
import { archiveLabel, paletteBinding } from "../src/adapters/native-menu.mjs";
import { starStore } from "../src/runtime/rail.js";
import { sample, next } from "./fixtures.mjs";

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
  const key = "a:thread:1", attributes = new Map(), changes = [];
  const row = { dataset: { threadItem: key }, closest: () => null, querySelector: () => null, hasAttribute: name => attributes.has(name),
    getAttribute: name => attributes.get(name), setAttribute(name, value) { changes.push(name); attributes.set(name, value); },
    removeAttribute: name => attributes.delete(name) };
  const clone = { closest: () => true, dataset: row.dataset, setAttribute: () => assert.fail("clone changed") };
  const sidebar = { querySelectorAll(selector) { assert.equal(selector, slots.row); return [clone, row]; } };
  const threads = new Map([[key, sample()]]);
  decorateRows(sidebar, threads, { status: true, duration: true });
  decorateRows(sidebar, threads, { status: true, duration: true });
  assert.deepEqual(changes, ["data-irisrail-state", "data-irisrail-duration"]);
  assert.equal(attributes.get("data-irisrail-duration"), "2m 00s");
  decorateRows(sidebar, threads, {});
  assert.equal(attributes.size, 0);
  assert.equal(realRow({ closest: () => clone }), null);
});

test("six semantic states, nonblocking requests, completed duration and one shared clock", () => {
  const thread = sample();
  assert.equal(rowStatus(thread), "completed-unread");
  assert.equal(rowStatus({ ...thread, lastVisitedAt: thread.latestRunCompletedAt }), "idle");
  assert.equal(rowStatus({ ...thread, status: "failed" }), "failed");
  assert.equal(rowStatus({ ...thread, status: "queued" }), "running");
  assert.equal(rowStatus({ ...thread, pendingRuntimeRequest: { kind: "command" } }), "waiting-approval");
  assert.equal(rowStatus({ ...thread, pendingRuntimeRequest: { kind: "user_input" } }), "waiting-input");
  assert.equal(rowStatus({ ...thread, status: "running", pendingRuntimeRequest: { kind: "user_input", blocking: false } }), "running");
  assert.equal(duration({ ...thread, status: "running" }, Date.parse(thread.latestRunStartedAt) + 3000), "3s");
  assert.equal(duration({ ...thread, latestRunCompletedAt: "?" }), "");
  const calls = [];
  const clock = sharedClock(() => {}, { setInterval(callback, ms) { calls.push(ms); return 8; }, clearInterval(id) { calls.push(id); } });
  clock(false); clock(true); clock(true); clock(false); clock(false);
  assert.deepEqual(calls, [1000, 8]);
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

test("starred local ordering persists independently across environments and shelf layouts", () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const store = starStore(storage);
  store.toggle("a:id", "left"); store.toggle("b:id", "right"); store.toggle("a:other:id", "colon");
  store.move("a:other:id", 0);
  assert.deepEqual(starStore(storage).read().map(star => star.key), ["a:other:id", "a:id", "b:id"]);
  store.move("b:id", 3); store.toggle("a:id", "left");
  assert.deepEqual(store.read().map(star => star.title), ["colon", "right"]);
});
