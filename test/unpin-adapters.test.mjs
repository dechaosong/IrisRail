import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { bindHostRowMenu, confirmHostDialog, confirmRowUnpin, showWrongFolderNotice } from "../src/adapters/host-menu.mjs";
import { resolveUnpinFolder } from "../src/adapters/navigation.js";
import { buildCommand } from "../src/adapters/native-actions.mjs";
import { folderUnpinOrders, folderUnpinView, folderVisualOrder, insertFolderThread } from "../src/adapters/order.mjs";
import { slots } from "../src/adapters/selectors.js";

function hostCard() {
  const ref = { environmentId: "local", threadId: "only" };
  const row = Object.assign(new EventTarget(), { dataset: { threadItem: "local:only" }, querySelector: () => null });
  const group = { projectKey: "repository:shared", displayName: "Atlas",
    memberProjectRefs: [{ environmentId: "remote", projectId: "other" }, { environmentId: "local", projectId: "p" }] };
  const sidebar = { memoizedProps: { routeReveal: null }, memoizedState: { memoizedState: { current: [
    { ...group, projectKey: "wrong", memberProjectRefs: [{ environmentId: "remote", projectId: "p" }] }, group
  ] } } };
  const root = { child: sidebar };
  root.stateNode = { current: root };
  sidebar.return = root;
  const card = sidebar.child = { return: sidebar, memoizedProps: { contextDrag: true, isPinned: true,
    sortableId: row.dataset.threadItem, pinningSupported: true, thread: { environmentId: "local", id: "only", projectId: "p" } } };
  const content = card.child = { return: card, memoizedProps: { isPinned: true, sortable: { listeners: {} } } };
  row.__reactFiber$test = content.child = { return: content, memoizedProps: {} };
  return { row, ref, group, card, content, folder: () => resolveUnpinFolder({ CustomEvent }, row, ref, "p", null, new Map()) };
}

test("the only pin resolves its group and display name without mounted project headers or peers", () => {
  const { folder, group } = hostCard();
  assert.deepEqual(folder(), { name: "folder:repository:shared", label: "Atlas" });
  Object.assign(group, { projectKey: "local:/work/renamed", displayName: "自定义项目名" });
  assert.deepEqual(folder(), { name: "folder:local:/work/renamed", label: "自定义项目名" });
});

test("ordinary lists, read-only pins, stale project membership and unpinned cards have no folder drop", () => {
  const { folder, card, content, group } = hostCard();
  for (const prop of ["contextDrag", "isPinned", "pinningSupported"]) {
    card.memoizedProps[prop] = false;
    assert.equal(folder(), null);
    card.memoizedProps[prop] = true;
  }
  content.memoizedProps.sortable.listeners = undefined;
  assert.equal(folder(), null);
  content.memoizedProps.sortable.listeners = {};
  group.memberProjectRefs.pop();
  assert.equal(folder(), null);
});

test("a wrong-folder drop uses T3's warning toast when its provider is mounted", () => {
  const { row } = hostCard(), { row: viewport, card: provider } = hostCard();
  const controller = new AbortController(), warnings = [];
  row.querySelectorAll = () => [];
  row.querySelector = selector => selector === '[data-slot="toast-viewport"]' ? viewport : null;
  const page = { document: row, CustomEvent, clearTimeout, performance: { getEntriesByType: () => [] } };
  const title = "Wrong folder. Drag this conversation back to “Atlas”.";
  bindHostRowMenu(page, controller.signal);
  assert.equal(showWrongFolderNotice(page, row, title), false);
  provider.memoizedProps.toastManager = { add: toast => warnings.push(toast) };
  assert.equal(showWrongFolderNotice(page, row, title), true);
  assert.deepEqual(warnings, [{ id: "irisrail-wrong-folder", type: "warning", title }]);
  controller.abort();
  assert.equal(showWrongFolderNotice(page, row, title), false);
});

test("a mounted folder is matched by peer environment and project, including a custom heading", () => {
  const { row, ref } = hostCard();
  delete row.__reactFiber$test;
  const list = row.parentElement = {};
  const peer = (key, name) => ({ dataset: { threadItem: key }, parentElement: list, closest: () => null,
    querySelector: () => ({ dataset: { sidebarParent: name } }) });
  const peers = [peer("remote:same", "folder:remote"), peer("local:near", "folder:home"), peer("local:away", "folder:other")];
  const threads = new Map([["remote:same", { projectId: "p" }], ["local:near", { projectId: "p" }], ["local:away", { projectId: "other" }]]);
  list.querySelectorAll = selector => selector === slots.row ? peers : [{ dataset: { sidebarRow: "folder:home" }, closest: () => null,
    querySelector: () => ({ textContent: "Atlas" }) }];
  assert.deepEqual(resolveUnpinFolder({ CustomEvent }, row, ref, "p", null, threads), { name: "folder:home", label: "Atlas" });
  peers.push(peer("local:ambiguous", "folder:other"));
  threads.set("local:ambiguous", { projectId: "p" });
  assert.equal(resolveUnpinFolder({ CustomEvent }, row, ref, "p", null, threads), null);
});

test("folder insertion preserves hidden peers, accounts for new peers and removes a pin's old slot", () => {
  const ids = ["new", "a", "b"], saved = ["before", "b", "pin", "middle", "a", "after"];
  for (const to of [0, 1, 2, 3]) {
    const order = insertFolderThread(saved, "pin", { ids, to });
    assert.deepEqual(folderVisualOrder([...ids, "pin"], order), ids.toSpliced(to, 0, "pin"));
    assert.deepEqual(order.filter(id => ["before", "middle", "after"].includes(id)), ["before", "middle", "after"]);
    assert.equal(order.filter(id => id === "pin").length, 1);
  }
  assert.deepEqual(insertFolderThread(saved, "pin", { ids: [], to: 0 }), ["pin", "before", "b", "middle", "a", "after"]);
  for (const placement of [{ ids, to: -1 }, { ids, to: 4 }, { ids, to: .5 }, { ids: ["pin"], to: 0 }, { ids: ["a", "a"], to: 0 }]) {
    assert.equal(insertFolderThread(saved, "pin", placement), null);
  }
});

test("only a real target folder row uses the pending slot while the shell or dispatch is behind", () => {
  const id = "a:pin", name = "folder:home", saved = { [name]: ["a:left", "hidden", "a:right"], "folder:other": ["b:peer"] };
  const threads = new Map([[id, { pinnedAt: 7, projectId: "p" }]]);
  const drops = folderUnpinOrders(() => saved, () => assert.fail("preview wrote to storage"));
  const job = drops.begin(id, name, { ids: ["a:left", "a:right"], to: 1 }, 7);
  let parent = "pinned", inert = false;
  const row = { dataset: { threadItem: id }, closest: () => inert, querySelector: () => ({ dataset: { sidebarParent: parent } }) };
  const view = () => folderUnpinView({ querySelectorAll: () => [row] }, threads, saved, drops.pending);
  for (parent of ["pinned", "folder:other"]) assert.equal(view().threads, threads);
  parent = name;
  inert = true;
  assert.equal(view().threads, threads);
  inert = false;
  assert.deepEqual(view().threads.get(id), { pinnedAt: null, projectId: "p" });
  assert.deepEqual(view().orders[name], ["a:left", "hidden", id, "a:right"]);
  assert.deepEqual(saved[name], ["a:left", "hidden", "a:right"]);
  assert.equal(threads.get(id).pinnedAt, 7);
  job.confirmed = true;
  assert.equal(view().threads.get(id).pinnedAt, null);
  assert.equal(view().orders, saved);
  job.confirmed = false;
  job.placement = null;
  assert.equal(view().orders, saved);
  drops.cancel(job);
  assert.deepEqual(view(), { threads, orders: saved });
});

test("Show more before or after acknowledgement appends only newly seen peers and survives reload", () => {
  const key = "a:pin", name = "folder:project";
  const ids = ["1", "2", "3", "4", "5", "6"].map(id => `a:${id}`), placement = { ids, to: 2 };
  const original = { [name]: ["saved-hidden", ...ids, "a:8"], "folder:other": ["untouched"] };
  for (const early of [true, false]) {
    let storage = original, writes = 0;
    const drops = folderUnpinOrders(() => storage, next => { storage = next; writes++; });
    const job = drops.begin(key, name, placement, 1);
    const extra = ["a:7", "a:8", "a:9", "a:7"];
    if (early) {
      assert.equal(drops.extend(key, name, placement, extra), true);
      assert.equal(storage, original);
      const preview = folderUnpinView(null, new Map(), storage, drops.pending);
      assert.deepEqual(folderVisualOrder([...ids, key, ...new Set(extra)], preview.orders[name]), [...ids.toSpliced(2, 0, key), "a:8", "a:7", "a:9"]);
    }
    drops.commit(job);
    drops.pending.delete(key); // A fresh shell no longer needs the pinnedAt override.
    assert.equal(drops.extend(key, name, placement, extra), true);
    assert.equal(writes, early ? 1 : 2);
    assert.equal(drops.extend(key, name, placement, ["a:7"]), true);
    assert.equal(writes, early ? 1 : 2);
    assert.deepEqual(storage[name], ["saved-hidden", ...ids.toSpliced(2, 0, key), "a:8", "a:7", "a:9"]);
    assert.deepEqual(storage["folder:other"], original["folder:other"]);
    assert.equal(drops.extend(key, "folder:other", placement, extra), false);
    assert.equal(drops.extend("a:other", name, placement, extra), false);
    const reopened = JSON.parse(JSON.stringify(storage));
    assert.deepEqual(folderVisualOrder(["a:7", key, "a:8", "a:9", ...ids], reopened[name]), [...ids.toSpliced(2, 0, key), "a:8", "a:7", "a:9"]);
  }
});

test("failed drops discard early and late expansion, and drops on folder headings preserve the saved order", () => {
  const key = "a:pin", name = "folder:p", placement = { ids: ["a:one"], to: 0 };
  const drops = folderUnpinOrders(() => ({ [name]: ["a:one"] }), () => assert.fail("saved a cancelled or unpositioned drop"));
  assert.equal(drops.extend(key, name, placement, ["a:new"]), false);
  const job = drops.begin(key, name, placement, 1);
  assert.equal(drops.extend(key, name, placement, ["a:new"]), true);
  drops.cancel(job);
  assert.equal(drops.pending.size, 0);
  assert.equal(drops.extend(key, name, placement, ["a:new"]), false);
  drops.commit(drops.begin(key, name, null, 1));
  assert.equal(drops.extend(key, name, null, ["a:new"]), false);
});

test("a write failure after acknowledgement keeps the confirmed order in this window, including late peers", () => {
  const key = "a:pin", name = "folder:project", peer = "a:one", placement = { ids: [peer], to: 1 };
  for (const failFirstWrite of [true, false]) {
    let saved = { [name]: [peer] }, fail = failFirstWrite;
    const drops = folderUnpinOrders(() => structuredClone(saved), next => {
      if (fail) throw new Error("Storage is full");
      saved = next;
    });
    const job = drops.begin(key, name, placement, 7);
    if (fail) assert.throws(() => drops.commit(job), /Storage is full/);
    else drops.commit(job);
    assert.equal(job.confirmed, true);
    drops.pending.delete(key);
    fail = true;
    assert.throws(() => drops.extend(key, name, placement, ["a:new"]), /Storage is full/);
    assert.deepEqual(drops.withLocalOrders(saved)[name], [peer, key, "a:new"]);
    assert.deepEqual(saved[name], failFirstWrite ? [peer] : [peer, key]);
    fail = false;
    assert.equal(drops.extend(key, name, placement, ["a:last"]), true);
    assert.deepEqual(saved[name], [peer, key, "a:new", "a:last"]);
  }
});

test("paired unpin payload contains only the thread identity and command identity", () => {
  assert.deepEqual(buildCommand("thread.unpin", "thread:1", undefined, "cmd"), { type: "thread.unpin", threadId: "thread:1", commandId: "cmd" });
  for (const extra of ["z", { projectId: "other" }]) assert.throws(() => buildCommand("thread.unpin", "thread:1", extra, "cmd"));
});

test("web confirmation uses browser preferences, T3's localized text and correlates simultaneous replies", async () => {
  const row = Object.assign(new EventTarget(), { dataset: { threadItem: "a:one" }, querySelectorAll: () => [] });
  const controller = new AbortController(), calls = [];
  let preference = true;
  const page = { CustomEvent, crypto, document: row, location: new URL("https://example.test"), performance: { getEntriesByType: () => [] },
    confirm: message => { calls.push(message); return false; }, localStorage: { getItem: () => JSON.stringify({ confirmThreadUnpin: preference }) } };
  const confirm = lang => confirmRowUnpin(page, row, "A", lang, controller.signal);
  assert.equal(await confirm("zh"), false);
  preference = false;
  assert.equal(await confirm("zh"), true);
  preference = true;
  bindHostRowMenu(page, controller.signal);
  assert.equal(await confirm("en"), false);
  assert.deepEqual(calls, ["取消置顶会话“A”？\n这会将会话移出置顶区域。", 'Unpin thread "A"?\nThis will move the thread out of your pinned section.']);
  const dialogs = [];
  page.confirm = () => { const dialog = Promise.withResolvers(); dialogs.push(dialog); return dialog.promise; };
  const first = confirm("zh"), second = confirm("zh");
  await new Promise(resolve => setImmediate(resolve));
  dialogs[1].resolve(false);
  dialogs[0].resolve(true);
  assert.deepEqual(await Promise.all([first, second]), [true, false]);
  page.clearTimeout = clearTimeout;
  controller.abort();
  assert.equal(await confirm("en"), false);
});

test("host persistence controls the native dialog, including when the settings read fails", async t => {
  const dir = await mkdtemp(join(tmpdir(), "irisrail-unpin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "assets"));
  const asset = join(dir, "assets", "diffRendering-DymrpUg7.js");
  await writeFile(asset, `
    export const api = { contextMenu: { show() {} }, persistence: {}, dialogs: {} };
    export const BC = () => api;
  `);
  const url = pathToFileURL(asset), { api } = await import(url.href);
  const row = Object.assign(new EventTarget(), { querySelectorAll: () => [] });
  const page = { CustomEvent, crypto, document: row, location: url,
    performance: { getEntriesByType: () => [{ name: url.href }] } };
  const calls = [];
  api.dialogs.confirm = message => { calls.push(message); return false; };
  const confirm = () => confirmRowUnpin(page, row, "Example", "en", new AbortController().signal);
  api.persistence.getClientSettings = async () => ({ confirmThreadUnpin: false });
  assert.equal(await confirm(), true);
  api.persistence.getClientSettings = async () => ({ confirmThreadUnpin: true });
  assert.equal(await confirm(), false);
  api.persistence.getClientSettings = async () => { throw new Error("unavailable"); };
  assert.equal(await confirm(), false);
  assert.deepEqual(calls, Array(2).fill('Unpin thread "Example"?\nThis will move the thread out of your pinned section.'));

  // confirmHostDialog always calls host.api.dialogs.confirm regardless of confirmThreadUnpin.
  const hostCalls = [];
  api.persistence.getClientSettings = async () => ({ confirmThreadUnpin: false });
  api.dialogs.confirm = message => { hostCalls.push(message); return true; };
  assert.equal(await confirmHostDialog(page, "Archive thread \"Demo\"?\nThis thread is tied to a scheduled task.", new AbortController().signal), true);
  assert.deepEqual(hostCalls, ["Archive thread \"Demo\"?\nThis thread is tied to a scheduled task."]);
});
