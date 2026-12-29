import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { windowCredentials } from "../src/desktop/control.mjs";
import { menuBarService, menuText } from "../src/desktop/menu-bar.mjs";
import { menuBarPublisher, todayTokens, upgradeMenuSources } from "../src/runtime/menu-bar.js";
import { settingsStore } from "../src/runtime/settings.js";
import { next } from "./fixtures.mjs";

const basic = { enabled: true, focused: true, english: false, used: false };
const five = { remaining: 64.4, stale: false, reset: 0 };
const week = { remaining: 83.1, stale: true, reset: 0 };

test("the menu exposes only selected aggregate numbers, including stale, missing and partial readings", () => {
  assert.equal(menuText(basic).title, "");
  const text = menuText({ ...basic, five, week, tokens: { total: 1200430, partial: true }, title: "private" });
  assert.equal(text.title, "5h 64%  7d 83%  Σ1.2M");
  assert.deepEqual(text.sections[0].rows.map(row => row.status), ["", "上次读数"]);
  assert.match(text.lines.join(" "), /83% +上次读数/);
  assert.doesNotMatch(JSON.stringify(text), /~|额度为上次读数/);
  assert.equal(menuText({ ...basic, english: true, week }).sections[0].rows[0].status, "Previous");
  assert.match(text.lines.join(" "), /1,200,430（部分）/);
  assert.doesNotMatch(JSON.stringify(text), /private/);
  assert.equal(menuText({ ...basic, used: true, five }).title, "5h 36%");
  assert.equal(menuText({ ...basic, english: true, tokens: "off", week: null }).title, "7d —  Σ—");
  const expired = menuText({ ...basic, week: { ...week, reset: 10 } }, 11);
  assert.equal(expired.title, "7d 83%");
  assert.equal(expired.sections[0].rows[0].status, "上次读数");
  assert.equal(expired.sections[0].rows[0].hint, "");
  const reset = menuText({ ...basic, five: { ...five, reset: 10 } }, 10);
  assert.equal(reset.title, "5h 64%");
  assert.equal(reset.sections[0].rows[0].status, "上次读数");
  assert.throws(() => menuText({ ...basic, tokens: "private" }), /invalid_menu_bar/);
  assert.throws(() => menuText({ ...basic, five: { ...five, remaining: 102 } }), /invalid_menu_bar/);
  const report = { providers: ["codex"], days: [{ day:"2026-01-01", input: 100, cached: 75, output: 33, reasoning: 12 }] };
  assert.deepEqual(todayTokens(report, "2026-01-01"), { total: 133, partial: false });
  assert.equal(todayTokens(report, "2026-01-02"), "unavailable");
  assert.equal(todayTokens({ ...report, providers: [] }, "2026-01-01"), "unavailable");
});

test("no request or timer by default, optional local reports invalidate on revocation, disable aborts late work", async () => {
  const flags = settingsStore({ getItem: () => null }).get();
  const sent = [], reads = [];
  let tick, grant = false, rev = "v1";
  const page = { document: { hasFocus: () => true }, setInterval(fn) { tick = fn; return 1; }, clearInterval() { tick = null; } };
  const desktop = { status: () => ({ menuBar: true, daemon: "ready" }), request: async (path, state) => {
    assert.equal(path, "menu-bar"); sent.push(state);
  } };
  const usage = { lang: () => "zh", usageOptions: () => ({ localUsage: grant }), localRevision: () => rev,
    readReport(kind, revision, options, signal) {
      const task = Promise.withResolvers();
      reads.push({ kind, revision, options, signal, task }); return task.promise;
    } };
  const bar = menuBarPublisher(page, desktop, usage, assert.fail);
  const data = { five: { remainingPercent: 30 }, week: { remainingPercent: 20 } };
  const sync = patch => bar.sync(Object.assign(flags, patch), data);
  sync({}); assert.equal(tick, undefined); assert.equal(sent.length, 0);
  sync({ menuBar: true }); sync({}); assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].five, { remaining: 30, reset: 0, stale: false });
  sync({ menuFive: false, menuWeek: false, menuTokens: true });
  assert.equal(sent.at(-1).tokens, "off"); assert.equal("five" in sent.at(-1), false); assert.equal(reads.length, 0);
  grant = true; sync({}); tick();
  assert.equal(reads.length, 1); assert.deepEqual(reads[0].options, { days: 1 });
  reads[0].task.resolve({ providers: ["codex"], days: [{ day: new Date().toLocaleDateString("sv-SE"), input: 7, output: 2 }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.at(-1).tokens, { total: 9, partial: false });
  sync({}); assert.equal(reads.length, 1);
  tick(); assert.equal(reads.length, 2);
  assert.deepEqual(reads[1].options, { days: 1, force: true });
  grant = false; sync({}); assert.equal(sent.at(-1).tokens, "off");
  assert.equal(reads[1].signal.aborted, true);
  grant = true; rev = "v2"; sync({}); assert.equal(reads.length, 3);
  sync({ menuBar: false });
  assert.equal(reads[2].signal.aborted, true); assert.equal(tick, null);
  reads[1].task.resolve({}); reads[2].task.resolve({}); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent.at(-1), { enabled: false });
  bar.close();
});

function nativeMenu() {
  const capture = [], children = [];
  const start = async () => {
    const child = new EventEmitter(); children.push(child);
    child.stdout = new EventEmitter(); child.stdout.resume = () => {};
    child.stdin = {
      write(text) {
        capture.push(JSON.parse(text));
        if (!child.stalled) queueMicrotask(() => child.stdout.emit("data", "ready"));
      },
      end() { child.ended = true; child.emit("exit"); }
    };
    child.kill = child.stdin.end;
    return child;
  };
  return { start, children, capture };
}

test("a single native helper follows the focused window and closes with the last owner", async () => {
  const { start, children, capture } = nativeMenu();
  const bar = menuBarService({ start });
  const owner = new AbortController(), other = new AbortController();
  const admit = ({ signal }) => ({ signal, valid: () => !signal.aborted });
  await bar.update({ enabled: false }, admit(owner)); assert.equal(children.length, 0);
  await Promise.all([bar.update(basic, admit(owner)), bar.update({ ...basic, five }, admit(owner))]);
  await bar.update({ ...basic, five }, admit(owner));
  await bar.update({ ...basic, focused: false, week }, admit(other));
  assert.equal(children.length, 1); assert.equal(capture.length, 1);
  assert.equal(capture[0].title, "5h 64%");
  await bar.update(basic, admit(other)); owner.abort();
  assert.equal(children[0].ended, undefined); other.abort();
  assert.ok(children[0].ended);
  await assert.rejects(bar.update(basic, admit(other)), /window/);
  await bar.close();
});

test("after sleep the same menu is republished by an authorized window without waiting for a quota refresh", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { start, children, capture } = nativeMenu();
  const keys = windowCredentials({ now: () => Date.now() });
  let key = keys.issue("main");
  const service = menuBarService({ start, changed: () => sync() });
  const status = { daemon: "ready", menuBar: true, get menuBarRevision() { return service.revision(); } };
  const page = { document: { hasFocus: () => true }, setInterval: () => 1, clearInterval() {} };
  const desktop = { status: () => status, request: (_, body) => service.update(body, keys.admit(key)) };
  const publisher = menuBarPublisher(page, desktop, { lang: () => "zh" }, assert.fail);
  const sync = () => publisher.sync({ menuBar: true, menuInterval: 10, menuFive: true }, { five: { remainingPercent: 64 } });
  t.after(async () => { publisher.close(); await service.close(); keys.clear(); });
  sync(); await next();
  assert.equal(children.length, 1);
  status.daemon = "offline";
  t.mock.timers.tick(90000);
  t.mock.timers.tick(5000);
  assert.ok(children[0].ended);
  assert.equal(children.length, 1);
  key = keys.issue("main");
  status.daemon = "ready";
  sync(); await next();
  assert.equal(children.length, 2);
  assert.deepEqual(capture[1], capture[0]);
  children[1].emit("exit");
  t.mock.timers.tick(5000); await next();
  assert.equal(children.length, 3);
  assert.deepEqual(capture[2], capture[0]);
  for (let i = 0; i < 20; i++) sync();
  assert.equal(capture.length, 3);
  publisher.sync({ menuBar: false });
  t.mock.timers.tick(60000); await next();
  assert.ok(children[2].ended);
  assert.equal(children.length, 3);
});

test("a helper that exits before ready can recover without a render loop or another quota read", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { start, children, capture } = nativeMenu();
  const errors = [], reads = [];
  const owner = { valid: () => true, signal: new AbortController().signal };
  const service = menuBarService({ start, changed: () => sync() });
  const status = { daemon: "ready", menuBar: true, get menuBarRevision() { return service.revision(); } };
  const desktop = { status: () => status, request: (_, body) => service.update(body, owner) };
  const page = { document: { hasFocus: () => true }, setInterval: () => 1, clearInterval() {} };
  const publisher = menuBarPublisher(page, desktop, { lang: () => "zh", usageOptions: () => ({ localUsage: true }),
    localRevision: () => "usage", readReport: async (kind, revision, options) => { reads.push(options); return {}; } }, e => errors.push(e));
  const sync = () => publisher.sync({ menuBar: true, menuTokens: true, menuInterval: 10 });
  t.after(async () => { publisher.close(); await service.close(); });
  sync();
  children[0].stalled = true;
  await next();
  assert.equal(children.length, 1, "the initial render and the cached usage report share one launch");
  assert.equal(capture.at(-1).today.value, "暂无数据");
  t.mock.timers.tick(6000); await next();
  assert.ok(children[0].ended);
  assert.equal(errors.length, 1, "the latest update waits for native readiness too");
  for (let i = 0; i < 20; i++) sync();
  assert.equal(children.length, 1);
  t.mock.timers.tick(5000); await next();
  assert.equal(children.length, 2);
  assert.equal(capture.at(-1).today.value, "暂无数据");
  assert.deepEqual(reads, [{ days: 1 }]);
  assert.equal(errors.length, 1);
  children[1].emit("exit");
  publisher.sync({ menuBar: false });
  t.mock.timers.tick(60000); await next();
  assert.equal(children.length, 2);
});

test("disabling during compilation cannot leave a status item running", async () => {
  const task = Promise.withResolvers();
  const bar = menuBarService({ start: () => task.promise });
  const owner = { valid: () => true, signal: new AbortController().signal };
  const pending = bar.update(basic, owner);
  await bar.update({ enabled: false }, owner);
  let killed = false;
  task.resolve({ kill() { killed = true; } });
  await pending;
  assert.equal(killed, true);
  await bar.close();
});

test("pinned sources keep model pools separate, bound title length and whitelist native labels", () => {
  const codex = { brand: "codex", pool: "default", number: 2, five: null, week, label: "private" };
  const agy = { brand: "antigravity", pool: "gemini", number: 0, five, week };
  const other = { ...agy, pool: "claude-gpt", week: null };
  assert.equal(menuText({ ...basic, sources: [codex] }).title, "5h —  7d 83%");
  assert.equal(menuText({ ...basic, sources: [codex] }).sections[0].name, "Codex");
  assert.deepEqual(menuText({ ...basic, sources: [{ brand: "codex", pool: "default", number: 1 }] }).items, [{ icon: "codex", text: "" }]);
  const view = menuText({ ...basic, sources: [agy, other, codex, { ...codex, number: 1 }], tokens: { total: 2800, partial: false } });
  assert.equal(view.title, "5h 64%  7d 83%  5h 64%  7d —  5h —  7d 83%  +1  Σ2.8K");
  assert.deepEqual(view.items.map(i => i.icon), ["antigravity", "antigravity", "codex", undefined, undefined]);
  assert.equal(view.mark, true);
  assert.equal(view.sections.length, 4);
  assert.deepEqual(view.sections[1].rows.map(row => row.percent), [64.4, null]);
  assert.equal(view.today.value, "2,800");
  assert.equal(menuText({ ...basic, labels: false, sources: [codex, agy] }).title, "—/83%  64%/83%");
  assert.throws(() => menuText({ ...basic, icon: "../private" }), /invalid_menu_bar/);
  assert.match(view.lines.join(" "), /Antigravity · Gemini.*Antigravity · Claude \/ GPT.*Codex 2.*Codex 1/);
  assert.doesNotMatch(JSON.stringify(view), /private/);
  for (const data of [{ sources: [{ ...codex, brand: "__proto__" }] }, { sources: [{ ...agy, pool: "private" }] },
    { sources: [{ ...codex, number: -1 }] }, { sources: Array(17).fill(agy) }, { five, sources: [agy] }]) {
    assert.throws(() => menuText({ ...basic, ...data }), /invalid_menu_bar/);
  }
});

test("only explicit menu names reach the details, and only colliding defaults need numbers", () => {
  const source = { brand: "codex", pool: "default", number: 1, week, label: "private" };
  const view = (a, b) => menuText({ ...basic, labels: false, sources: [{ ...source, alias: a }, { ...source, number: 2, alias: b }] });
  assert.deepEqual(view().sections.map(s => s.name), ["Codex 1", "Codex 2"]);
  const one = view("主力");
  assert.deepEqual(one.sections.map(s => s.name), ["主力", "Codex"]);
  assert.ok(one.lines.includes("主力"));
  assert.equal(one.title, "83%  83%");
  assert.doesNotMatch(JSON.stringify(one.items), /主力|private/);
  assert.deepEqual(view("主力", "Work").sections.map(s => s.name), ["主力", "Work"]);
  for (const alias of [" leading", "A\nB", "a\u202eb", "长".repeat(17), 27, {}]) {
    assert.throws(() => view(alias), /invalid_menu_bar/);
  }
});

test("fixed quota reads verify the environment and account, refresh only selected stale instances once", async () => {
  const sent = [], calls = [];
  const page = { document: { hasFocus: () => true }, setInterval: () => 1, clearInterval() {} };
  const desktop = { status: () => ({ menuBar: true, daemon: "ready" }), request: async (_, state) => sent.push(state) };
  const account = { instanceId: "private-instance", quotaScope: "private-scope", label: "private-account",
    brand: "antigravity", status: "ready", refreshable: true, needsRefresh: true, pools: [
      { id: "gemini", five: { remaining: 77 }, week: { remaining: 15, supplemental: true } },
      { id: "claude-gpt", five: { remaining: 44 }, week: { remaining: 40, stale: true } }] };
  const scope = { id: "private-env", generation: "gen", list: [account, { ...account, instanceId: "second" }] };
  const providers = { accounts: () => scope, refreshQuota: (...args) => calls.push(args) };
  const bar = menuBarPublisher(page, desktop, { lang: () => "en" }, assert.fail, providers);
  const selected = account.pools.map(({ id }) => ({ environment: scope.id, instance: account.instanceId,
    scope: account.quotaScope, brand: account.brand, pool: id }));
  const settings = { menuBar: true, menuFixed: true, menuFive: true, menuWeek: true, menuSources: selected,
    menuPercent: "used", quotaMode: "remaining" };
  bar.sync({ ...settings, menuSources: selected.map(ref => ({ ...ref, five: false, week: false })) });
  await Promise.resolve();
  assert.deepEqual(calls, []);
  assert.deepEqual(sent.shift().sources.map(entry => Object.keys(entry)), [["brand", "pool", "number"], ["brand", "pool", "number"]]);
  const sync = () => bar.sync(settings, { five: { remainingPercent: 10 } });
  sync(); sync(); await Promise.resolve(); sync();
  assert.equal(sent.length, 1);
  assert.deepEqual(calls, [["private-instance", true, "private-env"]]);
  assert.doesNotMatch(JSON.stringify(sent), /private|second|scope|instance/i);
  assert.equal(sent[0].used, true);
  assert.deepEqual(sent[0].sources.map(s => [s.pool, s.five.remaining, s.week?.remaining, s.week?.stale]),
    [["gemini", 77, undefined, undefined], ["claude-gpt", 44, 40, true]]);
  settings.menuSources = [{ ...selected[0], alias: "Work" }, selected[1]];
  sync();
  assert.deepEqual(sent.at(-1).sources.map(s => s.alias), ["Work", undefined]);
  assert.doesNotMatch(JSON.stringify(sent), /private|second|scope|instance/i);
  const original = account.pools;
  account.pools = [{ id: "gemini" }, { id: "claude-gpt", five: { remaining: 0 } }];
  account.refreshing = true; sync();
  assert.deepEqual(sent.at(-1).sources.map(s => [s.five.remaining, s.five.stale, s.week?.remaining]),
    [[77, true, undefined], [0, false, 40]]);
  account.refreshing = false; account.refreshFailed = true; sync();
  assert.equal(sent.at(-1).sources[0].five.remaining, 77);
  account.refreshFailed = false; sync();
  assert.equal(sent.at(-1).sources[0].five, null);
  account.pools = original; sync();
  assert.equal(sent.at(-1).sources[0].five.stale, false);
  scope.id = "another"; sync();
  assert.ok(sent.at(-1).sources.every(s => s.five === null && s.week === null));
  scope.id = "private-env"; sync();
  account.quotaScope = "replaced"; sync();
  assert.ok(sent.at(-1).sources.every(s => s.five === null && s.week === null));
  account.quotaScope = "private-scope"; sync();
  account.status = "unverified"; sync();
  assert.ok(sent.at(-1).sources.every(s => s.five === null && s.week === null));
  assert.equal(calls.length, 1);
  settings.menuFixed = false; settings.menuPercent = "inherit"; sync();
  assert.equal(sent.at(-1).used, false);
  assert.equal(sent.at(-1).five.remaining, 10);
  assert.doesNotMatch(JSON.stringify(sent.at(-1)), /Work/);
  bar.close();
});

test("AGY pins migrate only on an exact legacy binding and preserve order, aliases and periods", () => {
  const ref = { environment: "a", instance: "one", scope: "credential", brand: "antigravity", pool: "gemini", alias: "主力", five: false };
  const second = { ...ref, pool: "claude-gpt", alias: "备选", week: false };
  const other = { ...ref, instance: "two" };
  const saved = [ref, other, second];
  const login = { driver: "antigravity-acp", menuScope: "agy:user", quotaScope: "credential" };
  for (const quotas of [null, {}, { one: { ...login, quotaScope: "new" } }, { one: { ...login, menuScope: undefined } },
    { one: { ...login, driver: "codex" } }]) assert.equal(upgradeMenuSources(saved, "a", quotas), saved);
  assert.equal(upgradeMenuSources(saved, "b", { one: login }), saved);
  const upgraded = upgradeMenuSources(saved, "a", { one: login });
  assert.deepEqual(upgraded, [{ ...ref, scope: "agy:user" }, other, { ...second, scope: "agy:user" }]);
  assert.equal(upgradeMenuSources(upgraded, "a", { one: login }), upgraded);
  assert.equal(ref.scope, "credential");
});

test("renewal keeps the selected AGY pool, cancels an obsolete queued read and never follows a different login", async () => {
  const sent = [], calls = [];
  let tick;
  const page = { document: { hasFocus: () => true }, setInterval(fn) { tick = fn; return 1; }, clearInterval() {} };
  const desktop = { status: () => ({ menuBar: true, daemon: "ready" }), request: async (_, data) => sent.push(data) };
  const account = { instanceId: "one", brand: "antigravity", quotaScope: "old", menuScope: "agy:private",
    status: "ready", refreshable: true, needsRefresh: true, pools: [{ id: "gemini", week: { remaining: 41 } }] };
  const data = { id: "a", generation: 1, list: [account] };
  const bar = menuBarPublisher(page, desktop, { lang: () => "zh" }, assert.fail,
    { accounts: () => data, refreshQuota: (...args) => calls.push(args) });
  const source = { environment: "a", instance: "one", brand: "antigravity", scope: account.menuScope, pool: "gemini", alias: "主力" };
  const flags = { menuBar: true, menuFixed: true, menuSources: [source], menuWeek: true, menuFive: false };
  const sync = () => bar.sync(flags, { account: data.list[0] });
  sync();
  assert.equal(sent.at(-1).sources[0].week.remaining, 41);
  const renewed = { ...account, quotaScope: "renewed", pools: [{ id: "gemini", week: { remaining: 28 } }] };
  data.list = [renewed];
  sync(); await Promise.resolve();
  assert.deepEqual(calls.splice(0), [["one", true, "a"]]);
  assert.equal(sent.at(-1).sources[0].week.remaining, 28);
  assert.equal(sent.at(-1).sources[0].alias, "主力");
  assert.doesNotMatch(JSON.stringify(sent), /private|renewed|old|menuScope|quotaScope/);
  data.list = [{ ...renewed, menuScope: "agy:another" }];
  sync(); tick(); await Promise.resolve();
  assert.equal(sent.at(-1).sources[0].week, null);
  assert.deepEqual(calls, []);
  data.list = [renewed];
  flags.menuFixed = false;
  sync(); tick(); await Promise.resolve();
  assert.deepEqual(calls, [["one", true, "a"]]);
  bar.close();
});

test("menu preferences preserve distinct bindings across presets without saving source labels", () => {
  let raw;
  const storage = { getItem: () => raw, setItem: (_, text) => { raw = text; } };
  const store = settingsStore(storage);
  const ref = { environment: "env", instance: "id", scope: "scope", brand: "codex", pool: "default" };
  store.set({ menuBar: true, menuFixed: true, menuSources: [null, { ...ref, label: "private" }, ref, { ...ref, pool: "gemini" }], menuPercent: "invalid" });
  store.preset("专注极简");
  const saved = settingsStore(storage).get();
  assert.deepEqual(saved.menuSources, [ref]);
  assert.equal(saved.menuPercent, "inherit");
  assert.equal(saved.menuFixed, true);
  assert.doesNotMatch(raw, /private/);
  const alias = "🌷".repeat(16);
  store.set({ menuSources: [{ ...ref, alias, week: false, label: "private" }] });
  assert.deepEqual(settingsStore(storage).get().menuSources, [{ ...ref, alias, week: false }]);
  assert.doesNotMatch(raw, /private/);
  for (const alias of ["", "a\u202eb", "长".repeat(17), false]) {
    store.set({ menuSources: [{ ...ref, alias }] });
    assert.deepEqual(settingsStore(storage).get().menuSources, [ref]);
  }
});

test("a helper launch failure keeps the opt-in and retries on the heartbeat without flooding the service", async () => {
  let tick, failure = true;
  const sent = [], errors = [];
  const page = { document: { hasFocus: () => true }, setInterval(fn) { tick = fn; return 1; }, clearInterval() { tick = null; } };
  const desktop = { status: () => ({ menuBar: true, daemon: "ready" }), request: async (_, state) => {
    sent.push(state);
    if (failure) throw Error("menu_timeout");
  } };
  const bar = menuBarPublisher(page, desktop, { lang: () => "zh" }, error => errors.push(error.message));
  const flags = { menuBar: true, menuWeek: true };
  bar.sync(flags, {}); await Promise.resolve();
  for (let i = 0; i < 10; i++) bar.sync(flags, { week: { remainingPercent: i } });
  assert.equal(sent.length, 1);
  tick(); await Promise.resolve();
  assert.equal(sent[1].week.remaining, 9);
  assert.deepEqual(errors, ["menu_timeout"]);
  failure = false;
  tick(); await Promise.resolve();
  bar.sync(flags, { week: { remainingPercent: 70 } });
  assert.equal(sent.at(-1).week.remaining, 70);
  bar.sync({ menuBar: false });
  assert.deepEqual(sent.at(-1), { enabled: false });
  assert.equal(tick, null);
  bar.close();
});

test("the flower stays next to the subscription with no empty status item or unvalidated animation flag", () => {
  const tokens = { total: 105200000, partial: false };
  for (const english of [true, false]) {
    const bar = menuText({ ...basic, english, active: true, icon: "codex", five, tokens });
    assert.equal(bar.mark, true);
    assert.equal(bar.active, true);
    assert.equal(bar.items.at(-1).text, "Σ105.2M");
    assert.equal(bar.items[0].icon, "codex");
    assert.equal(bar.sections[0].name, "Codex");
    assert.equal(bar.sections[0].rows[0].percent, 64.4);
    assert.equal(menuText({ ...basic, used: true, five }).sections[0].rows[0].percent, 100 - 64.4);
    assert.equal(menuText({ ...basic, hideMark: true, tokens }).mark, false);
  }
  assert.equal(menuText({ ...basic, hideMark: true, sources: [] }).mark, true);
  assert.equal(menuText({ ...basic, hideMark: true, icon: "codex", active: true }).active, false);
  assert.throws(() => menuText({ ...basic, hideMark: "yes" }), /invalid_menu_bar/);
  assert.throws(() => menuText({ ...basic, active: 1 }), /invalid_menu_bar/);
});

test("changing the cadence re-arms one timer, scopes scheduled reads and leaves the animation native", async () => {
  let raw;
  const store = settingsStore({ getItem: () => raw, setItem: (_, text) => { raw = text; } });
  store.set({ menuBar: true, menuInterval: 0, menuMark: "unsupported" });
  assert.equal(store.get().menuInterval, 5);
  assert.equal(store.get().menuMark, "static");
  const timers = new Map(), sent = [], refreshes = [];
  const page = { document: { hasFocus: () => true }, setInterval: (fn, ms) => { timers.set(fn, ms); return fn; },
    clearInterval: fn => timers.delete(fn) };
  const desktop = { status: () => ({ daemon: "ready", menuBar: true }), request: async (_, data) => sent.push(data) };
  const account = { instanceId: "a", brand: "antigravity", driver: "antigravity", quotaScope: "v1",
    status: "ready", refreshable: true, needsRefresh: false, checkedAt: new Date(Date.now() - 61000).toISOString(),
    pools: [{ id: "gemini" }, { id: "claude-gpt" }] };
  const scope = { id: "env", generation: 1, list: [account] };
  const providers = { accounts: () => scope, refreshQuota: (...args) => refreshes.push(args) };
  const bar = menuBarPublisher(page, desktop, { lang: () => "zh" }, assert.fail, providers);
  const data = { account: { ...account, pools: { gemini: { windows: [] } } }, week: { remainingPercent: 78 } };
  const sync = (patch, working = true) => { store.set(patch); bar.sync(store.get(), data, working); };
  const tick = async () => { timers.keys().next().value(); await Promise.resolve(); };
  const refs = account.pools.map(p => ({ environment: "env", scope: "v1", instance: "a", brand: "antigravity", pool: p.id }));
  sync({ menuFixed: true, menuSources: refs });
  assert.equal(sent.at(-1).active, undefined);
  sync({ menuMark: "dynamic" });
  assert.equal(sent.at(-1).active, true);
  store.preset("静默省电");
  bar.sync(store.get(), data, true);
  assert.equal(sent.at(-1).active, undefined);
  store.preset("完整增强");
  bar.sync(store.get(), data, true);
  assert.equal(sent.at(-1).active, true);
  assert.deepEqual([...timers.values()], [300000]);
  sync({ menuMark: "static" });
  assert.equal(sent.at(-1).active, undefined);
  sync({ menuMark: "hidden" });
  assert.equal(sent.at(-1).hideMark, true);
  sync({ menuMark: "dynamic" }, false);
  assert.equal(sent.at(-1).active, undefined);
  assert.equal(refreshes.length, 0);
  for (const minutes of [1, 2, 5, 10]) {
    sync({ menuInterval: minutes });
    assert.deepEqual([...timers.values()], [minutes * 60000]);
    account.checkedAt = new Date(Date.now() - minutes * 60000).toISOString();
    account.needsRefresh = minutes >= 5;
    await tick();
    assert.deepEqual(refreshes.splice(0), [["a", minutes >= 5, "env"]]);
    for (let i = 0; i < 20; i++) bar.sync(store.get(), data, true);
    await Promise.resolve();
    assert.deepEqual(refreshes, []);
  }
  sync({ menuFixed: false });
  await tick();
  assert.deepEqual(refreshes.splice(0), [["a", true, "env"]]);
  sync({ menuFixed: true, menuSources: refs.map(r => ({ ...r, five: false, week: false })) });
  await tick();
  assert.deepEqual(refreshes, []);
  sync({ menuSources: refs });
  timers.keys().next().value();
  scope.generation++;
  await Promise.resolve();
  assert.deepEqual(refreshes, []);
  sync({ menuBar: false });
  assert.equal(timers.size, 0);
  bar.close();
});
