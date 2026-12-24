import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { access, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { accountKey, antigravityProfile } from "../src/desktop/quota-probes.mjs";
import { createProviderQuotas } from "../src/desktop/provider-quotas.mjs";
import { launchQuotaThread } from "../src/desktop/quota-wakeup.mjs";
import { temporary } from "./fixtures.mjs";

const minute = 60000, five = 300 * minute, week = 7 * 24 * 60 * minute;
const origin = Date.UTC(2026, 11, 1);
const identity = id => accountKey(id + "@fixture.invalid");
const providers = (...ids) => ids.map(instanceId => ({ instanceId, driver: "antigravity", auth: { status: "authenticated", type: "oauth-personal" } }));
const reading = (remaining, end) => ({ remaining_fraction: remaining, ...(end && { reset_time: new Date(end).toISOString() }) });
const packet = (weekly, short = weekly, third) => ({ status: "SUCCESS", command: { data: { groups: [{ buckets: [
  { id: "gemini-weekly", ...weekly }, { id: "gemini-5h", ...short }, ...(third ? [{ id: "3p-weekly", ...third }, { id: "3p-5h", ...third }] : [])
] }] } } });

async function fixture(t, ids = ["one"]) {
  const state = { time: origin, reads: [], usageReads: [], probeOptions: [], sends: [], ids, accounts: {}, models: {}, data: packet(reading(.9, origin + minute)), timers: new Set() };
  const stateDir = await temporary(t), file = join(stateDir, "wakeup.sqlite");
  const credential = id => join(antigravityProfile(id, stateDir), "antigravity-oauth-token");
  for (const id of ids) {
    await mkdir(antigravityProfile(id, stateDir), { recursive: true });
    await writeFile(credential(id), "fixture", { mode: 0o600 });
  }
  function open() {
    const service = createProviderQuotas({ environmentId: "local", stateDir, wakeupFile: file, now: () => state.time,
      setWakeupTimer(fn, delay) { const timer = { fn, at: state.time + delay }; state.timers.add(timer); return timer; },
      clearWakeupTimer(timer) { state.timers.delete(timer); }, antigravityProbe: async ({ instanceId, signal }) => {
        state.usageReads.push(instanceId);
        if (state.beforeUsage) await state.beforeUsage(signal);
        return state.data;
      },
      wakeupProbe: async ({ instanceId, signal, expectedAccount, poolModelIds }, visit) => {
        state.reads.push(instanceId);
        state.probeOptions.push({ expectedAccount, poolModelIds });
        if (state.before) await state.before(signal);
        return visit({ account: state.accounts[instanceId] ?? identity(instanceId), models: state.models[instanceId] ?? { gemini: "gemini-flash", "claude-gpt": "claude-haiku" }, packet: state.data,
          send: async (pool, windows, previousThreadId) => {
            state.sends.push([instanceId,pool]);
            return state.send?.(signal, { instanceId, pool, windows, previousThreadId });
          } });
      } });
    service.update({ type: "snapshot", config: { providers: providers(...ids) } });
    t.after(service.close);
    return service;
  }
  state.service = open();
  return Object.assign(state, { file, open, credential, async switchLogin(id, newId) {
    state.accounts[id] = identity(newId);
    await writeFile(credential(id), `fixture-${newId}`);
  }, async tick() {
    const due = [...state.timers].filter(timer => timer.at <= state.time);
    for (const timer of due) state.timers.delete(timer);
    await Promise.all(due.map(timer => timer.fn()));
  }, async configure(instanceId = "one", window = "week", enabled = true, pool = "gemini") {
    const account = await state.service.refresh(instanceId);
    return state.service.configureWakeup({ instanceId, quotaScope: account.quotaScope, pool, window, enabled });
  } });
}

test("opt-in only, current verified scope, independent windows and advertised pools", async t => {
  const f = await fixture(t, ["one","two"]);
  assert.equal(f.timers.size, 0); assert.deepEqual(f.reads, []);
  await f.service.view("one");
  const one = await f.service.refresh("one");
  await f.service.refresh("one"); await f.service.refresh("two");
  assert.deepEqual(f.reads, []); assert.ok(f.usageReads.length >= 3);
  assert.deepEqual(one.wakeup, { gemini: { week: false, five: false } });
  assert.equal((await f.service.view()).one.quotaScope, one.quotaScope);
  await assert.rejects(access(f.file), { code: "ENOENT" });
  for (const override of [{ quotaScope: "other" }, { instanceId: "two" }, { pool: "claude-gpt" }, { pool: "__proto__" }, { window: "monthly" }, { enabled: 1 }]) {
    await assert.rejects(f.service.configureWakeup({ instanceId: "one", pool: "gemini", window: "week", enabled: true, quotaScope: one.quotaScope, ...override }));
  }
  assert.deepEqual(f.sends, []);
  const updated = await f.configure();
  assert.equal(updated.wakeup.gemini.week, true); assert.equal(updated.wakeup.gemini.five, false);
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
  assert.doesNotMatch((await readFile(f.file)).toString(), /@fixture|gemini-flash/);
  f.time += 3 * minute; f.data = packet(reading(1)); await f.tick();
  assert.deepEqual(f.sends, [["one","gemini"]]);
});

test("sleep, merged deadlines, durable reservation across aliases and restart, separate receipt and confirmation", async t => {
  const f = await fixture(t, ["one","alias","other"]);
  f.accounts.alias = identity("one");
  f.data = packet(reading(.9, origin + minute), undefined, reading(.7, origin + minute));
  for (const id of ["one","alias"]) for (const key of ["week","five"]) await f.configure(id,key);
  await f.configure("other","week",true,"claude-gpt");
  f.service.close(); f.time += 12 * 3600000;
  f.data = packet(reading(1), undefined, reading(1));
  f.service = f.open(); // Resumes from the host snapshot without opening a view.
  await f.tick(); await f.tick();
  assert.equal(f.sends.length, 2); assert.equal(f.sends.filter(([,p]) => p === "gemini").length, 1);
  assert.ok(f.sends.some(([id,p]) => id === "other" && p === "claude-gpt"));
  let status = (await f.service.refresh("one")).wakeup.gemini;
  assert.equal(status.status, "submitted"); assert.equal(status.windows.week.submittedAt, f.time);
  assert.equal(status.windows.week.confirmedAt, undefined); assert.equal(status.windows.five.oldDeadline, origin + minute);
  f.time += minute; f.data = packet(reading(.98, f.time + week), reading(.98, f.time + five));
  status = (await f.service.refresh("one")).wakeup.gemini;
  assert.equal(status.status, "confirmed"); assert.equal(status.windows.week.newDeadline, f.time + week);
});

test("full rolling projections require independent samples after a real expired deadline", async t => {
  const f = await fixture(t);
  f.data = packet(reading(1, f.time + week)); await f.configure(); await f.tick();
  for (let i = 0; i < 3; i++) { f.time += week; f.data = packet(reading(1, f.time + week)); await f.tick(); }
  assert.deepEqual(f.sends, []);
  const old = f.time + minute;
  f.data = packet(reading(.8, old)); await f.service.refresh("one");
  f.time = old + minute; f.data = packet(reading(1, f.time + week)); await f.tick();
  assert.deepEqual(f.sends, []);
  f.time += 5 * minute; f.data = packet(reading(1, f.time + week)); await f.tick();
  assert.equal(f.sends.length, 1);
});

test("normal activity, malformed readings and a single full fixed future deadline", async t => {
  const f = await fixture(t);
  await f.configure(); await f.tick(); f.time += 3 * minute;
  for (const bad of [{ remaining_fraction: 2 }, { remaining_fraction: 1, reset_time: "tomorrow" }, {}, { remaining_fraction: .4 }]) {
    f.data = packet(bad); await f.tick(); f.time += 5 * minute;
  }
  const end = f.time + week; f.data = packet(reading(1, end)); await f.tick();
  f.time += 5 * minute; await f.tick();
  assert.deepEqual(f.sends, []); assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "alreadyUsed");
});

test("ambiguous transport outcome never retries after timeout, restart or re-enabling", async t => {
  const f = await fixture(t); await f.configure();
  f.send = async () => { throw new Error("timeout"); };
  f.time += 2 * minute; f.data = packet(reading(1)); await f.tick();
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "uncertain");
  f.service.close(); f.service = f.open(); await f.tick();
  await f.configure("one","week",false); await f.configure(); f.time += week; await f.tick();
  assert.equal(f.sends.length, 1);
});

test("disable and lost config abort pending probes, account switches discard consent", async t => {
  const f = await fixture(t); const first = await f.configure();
  f.time += 2 * minute; f.data = packet(reading(1));
  const waiting = Promise.withResolvers();
  f.before = signal => { waiting.resolve(); return new Promise(resolve => signal.addEventListener("abort", resolve, { once: true })); };
  const pending = f.tick(); await waiting.promise;
  await f.service.configureWakeup({ instanceId: "one", quotaScope: first.quotaScope, pool: "gemini", window: "week", enabled: false });
  await pending; assert.equal(f.timers.size,0);
  f.before = null; await f.configure();
  f.service.setWakeupLive(false); assert.equal(f.timers.size,0); assert.equal(f.service.snapshot().one.wakeup, undefined);
  await assert.rejects(f.service.configureWakeup({ instanceId: "one", quotaScope: first.quotaScope, pool: "gemini", window: "week", enabled: true }));
  await f.switchLogin("one", "switched"); f.service.setWakeupLive(true); await f.tick();
  const second = await f.service.refresh("one"); assert.notEqual(second.quotaScope, first.quotaScope);
  assert.equal(second.wakeup.gemini.week,false); assert.deepEqual(f.sends, []);
  await f.switchLogin("one", "one"); assert.equal((await f.service.refresh("one")).wakeup.gemini.week,false);
});

test("missing identity, unsupported auth, unsafe storage and stale capabilities fail closed", async t => {
  const f = await fixture(t);
  f.accounts.one = "unknown"; assert.equal((await f.service.refresh("one")).wakeup.gemini.week, false);
  await assert.rejects(f.configure());
  delete f.accounts.one;
  f.service.update({ type: "snapshot", config: { providers: [{ ...providers("one")[0], auth: { type: "gemini-api-key", status: "authenticated" } }] } });
  assert.equal((await f.service.refresh("one")).wakeup, undefined);
  f.service.update({ type: "snapshot", config: { providers: providers("one") } });
  const account = await f.service.refresh("one");
  await f.switchLogin("one", "someone-else");
  await assert.rejects(f.service.configureWakeup({ instanceId: "one", quotaScope: account.quotaScope, pool: "gemini", window: "week", enabled: true }));
  await writeFile(f.file, "corrupt", { mode: 0o600 });
  assert.equal((await f.service.refresh("one")).wakeup, undefined); assert.deepEqual(f.sends, []);
});

test("a weekly-only account cannot enable a five-hour window, and a disappeared window can be disabled", async t => {
  const f = await fixture(t); const both = await f.configure("one", "five");
  f.data.command.data.groups[0].buckets.pop();
  await assert.rejects(f.service.configureWakeup({ instanceId: "one", pool: "gemini", window: "five", quotaScope: both.quotaScope, enabled: true }));
  const current = await f.configure("one", "week");
  assert.equal(current.wakeup.gemini.five,true);
  const disabled = await f.configure("one", "five", false);
  assert.equal(disabled.wakeup.gemini.five,false); assert.equal(disabled.wakeup.gemini.week,true);
  await assert.rejects(f.configure("one", "five")); assert.deepEqual(f.sends, []);
});

test("ordinary probes and native cache never authorize generation", async t => {
  const f = await fixture(t); const raw = providers("one")[0];
  raw.usageLimits = { checkedAt: new Date(origin).toISOString(), windows: [{ id:"gemini-weekly", usedPercent:3 }] };
  f.accounts.one = ""; f.service.update({type:"snapshot",config:{providers:[raw]}});
  const read = await f.service.refresh("one"); assert.equal(read.status, "ready"); assert.equal(read.wakeup.gemini.week,false); assert.deepEqual(f.reads, []);
  await assert.rejects(f.service.configureWakeup({ instanceId:"one", quotaScope:read.quotaScope, pool:"gemini", window:"week", enabled:true }));
  assert.equal(f.sends.length,0);
});

test("normal usage after reset in the sibling bucket suppresses a redundant weekly prompt", async t => {
  const f = await fixture(t); await f.configure();
  f.time += 3 * minute; f.data = packet(reading(1), reading(.99, f.time + five - minute)); await f.tick();
  assert.deepEqual(f.sends, []); assert.equal(f.service.snapshot().one.wakeup.gemini.status, "alreadyUsed");
});

test("different switches on two instances of the same account merge overlapping resets", async t => {
  const f = await fixture(t, ["one","alias"]); f.accounts.alias = identity("one");
  f.data = packet(reading(.7, origin + minute), reading(.6, origin + minute + 10000));
  await f.configure("one", "week"); await f.configure("alias", "five");
  f.time = origin + 2 * minute; f.data = packet(reading(1)); await f.tick();
  f.time += 10 * minute; await f.tick(); assert.equal(f.sends.length, 1);
});

test("weekly activation repeats only after observing the next real deadline", async t => {
  const f = await fixture(t); await f.configure();
  f.time += 2 * minute; f.data = packet(reading(1)); await f.tick(); await f.tick();
  f.time += week; await f.tick(); assert.equal(f.sends.length, 1);
  f.data = packet(reading(.9, f.time + week)); await f.service.refresh("one");
  f.time += week + minute; f.data = packet(reading(1)); await f.tick(); assert.equal(f.sends.length, 2);
});

test("HUD and settings use only the ordinary quota probe, including when a switch is enabled", async t => {
  const f = await fixture(t);
  const oldDeadline = origin + 30 * minute;
  f.data = packet(reading(.8, oldDeadline));
  await f.service.view("one");
  const account = await f.service.refresh("one");
  for (let i = 0; i < 4; i++) {
    await f.service.view("one");
    await f.service.refresh("one");
  }
  assert.equal(f.usageReads.length, 5);
  assert.equal(f.reads.length, 0);
  assert.equal(f.timers.size, 0);
  await f.service.configureWakeup({ instanceId: "one", quotaScope: account.quotaScope, pool: "gemini", window: "week", enabled: true });
  assert.equal(f.reads.length, 1);
  for (let i = 0; i < 4; i++) await f.service.refresh("one");
  f.time += 5 * minute;
  await f.tick();
  assert.equal(f.usageReads.length, 10);
  assert.equal(f.reads.length, 1);
  assert.deepEqual(f.sends, []);

  // New activity after the old deadline should be handled entirely by the read-only scheduler.
  f.time = oldDeadline + minute;
  const nextDeadline = f.time + week;
  f.data = packet(reading(.99, nextDeadline));
  await f.tick();
  assert.equal(f.reads.length, 1);
  assert.equal(f.service.snapshot().one.wakeup.gemini.status, "alreadyUsed");
  assert.deepEqual(f.sends, []);

  f.time = nextDeadline + minute;
  f.data = packet(reading(1));
  await f.tick();
  assert.equal(f.reads.length, 2);
  assert.deepEqual(f.sends, [["one", "gemini"]]);
});

test("native snapshot offers configuration and passes only native pool model IDs on explicit enable", async t => {
  const f = await fixture(t);
  const raw = providers("one")[0];
  raw.auth.email = "One@fixture.invalid";
  const native = (id, modelIds) => ({ id, modelIds, usedPercent: 5 });
  raw.usageLimits = { windows: [native("gemini-weekly", ["gemini-flash", "gemini-pro"]),
    native("gemini-5h", ["gemini-flash"]), native("3p-weekly", ["claude-haiku"]),
    native("custom-5h", ["foreign-model"])] };
  f.service.update({ type: "snapshot", config: { providers: [raw] } });
  const displayed = f.service.snapshot().one;
  assert.deepEqual(displayed.wakeup, { gemini: { week: false, five: false }, "claude-gpt": { week: false, five: false } });
  assert.deepEqual(f.usageReads, []);
  assert.deepEqual(f.reads, []);
  const click = { instanceId: "one", pool: "gemini", window: "week", enabled: true, quotaScope: displayed.quotaScope };
  await assert.rejects(f.service.configureWakeup({ ...click, pool: "claude-gpt", window: "five" }));
  assert.deepEqual(f.reads, []);
  await f.service.configureWakeup(click);
  assert.deepEqual(f.probeOptions, [{ expectedAccount: identity("one"), poolModelIds: {
    gemini: ["gemini-flash", "gemini-pro"], "claude-gpt": ["claude-haiku"] } }]);
  raw.usageLimits.windows[2] = native("3p-weekly", undefined);
  f.service.update({ type: "snapshot", config: { providers: [raw] } });
  f.service.snapshot();
  await f.service.configureWakeup(click);
  assert.deepEqual(f.probeOptions[1].poolModelIds, { gemini: ["gemini-flash", "gemini-pro"] });
  assert.deepEqual(f.sends, []);
});

test("offline background reads cannot start ACP and recovery rechecks quota without a page", async t => {
  const f = await fixture(t);
  await f.configure();
  f.service.close();
  f.service = f.open();
  f.time += 3 * minute;
  f.data = packet(reading(1));
  f.beforeUsage = () => { throw Object.assign(new Error("offline"), { status: 403 }); };
  await f.tick();
  assert.equal(f.reads.length, 1);
  assert.deepEqual(f.sends, []);
  f.beforeUsage = null;
  f.time += 5 * minute;
  await f.tick();
  assert.equal(f.reads.length, 2);
  assert.deepEqual(f.sends, [["one", "gemini"]]);
});

test("replacing an anonymous login file or losing configuration during explicit binding cancels enable", async t => {
  const f = await fixture(t);
  for (const change of [() => f.switchLogin("one", "two"), () => f.service.setWakeupLive(false)]) {
    const account = await f.service.refresh("one");
    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    f.before = async () => { started.resolve(); await resume.promise; };
    const enable = f.service.configureWakeup({ instanceId: "one", quotaScope: account.quotaScope, pool: "gemini", window: "week", enabled: true });
    await started.promise;
    await change();
    resume.resolve();
    await assert.rejects(enable);
    assert.equal(f.timers.size, 0);
    await assert.rejects(access(f.file), { code: "ENOENT" });
  }
  assert.deepEqual(f.sends, []);
});

test("a refreshed credential does not start ACP until a window is due, then must match its previous account", async t => {
  for (const login of ["one", "another"]) {
    const f = await fixture(t);
    const oldDeadline = origin + 30 * minute;
    f.data = packet(reading(.8, oldDeadline));
    await f.configure();
    await f.switchLogin("one", login);
    f.time += 6 * minute;
    await f.tick();
    assert.equal(f.reads.length, 1);
    f.time = oldDeadline + minute;
    f.data = packet(reading(1));
    await f.tick();
    assert.equal(f.reads.length, 2);
    assert.deepEqual(f.sends, login === "one" ? [["one", "gemini"]] : []);
    const current = await f.service.refresh("one");
    assert.equal(current.wakeup.gemini.week, login === "one");
  }
});

test("a renewed AGY credential preserves the menu pin but invalidates the old wakeup action", async t => {
  const f = await fixture(t);
  const setLogin = auth => f.service.update({ type: "providerStatusDeltas", payload: { providers: [
    { instanceId: "one", driver: "antigravity", auth: { status: "authenticated", type: "oauth-personal", ...auth } }
  ] } });
  setLogin({ email: "One@fixture.invalid" });
  const before = await f.service.refresh("one");
  assert.match(before.menuScope, /^agy:[a-f0-9]{64}$/);
  assert.notEqual(before.menuScope, before.quotaScope);
  await writeFile(f.credential("one"), "renewed-fixture");
  setLogin({ email: "one@fixture.invalid" });
  const after = await f.service.refresh("one");
  assert.notEqual(after.quotaScope, before.quotaScope);
  assert.equal(after.menuScope, before.menuScope);
  await assert.rejects(f.service.configureWakeup({ instanceId: "one", quotaScope: before.quotaScope,
    pool: "gemini", window: "week", enabled: true }));
  setLogin({ email: "two@fixture.invalid" });
  const other = f.service.snapshot().one;
  assert.notEqual(other.menuScope, before.menuScope);
  assert.equal(other.pools, undefined);
  assert.equal(other.status, "idle");
  setLogin({ email: "one@fixture.invalid", status: "unauthenticated" });
  assert.equal(f.service.snapshot().one.menuScope, undefined);
  assert.deepEqual(f.sends, []);
});

test("removing the login during an ordinary refresh invalidates the displayed scope", async t => {
  const f = await fixture(t);
  const old = await f.service.refresh("one");
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  f.beforeUsage = async () => { started.resolve(); await resume.promise; };
  const pending = f.service.refresh("one");
  await started.promise;
  await unlink(f.credential("one"));
  resume.resolve();
  await assert.rejects(pending, /账号配置已更换/);
  const current = await f.service.refresh("one");
  assert.equal(current.status, "ready");
  assert.equal(current.wakeup, undefined);
  assert.notEqual(current.quotaScope, old.quotaScope);
  await assert.rejects(f.service.configureWakeup({ instanceId: "one", quotaScope: old.quotaScope,
    pool: "gemini", window: "week", enabled: true }));
  assert.deepEqual(f.reads, []);
});

test("a custom usage source alone can display quota and cannot expose a wakeup switch", async t => {
  const stateDir = await temporary(t);
  const provider = providers("one")[0];
  await mkdir(antigravityProfile("one", stateDir), { recursive: true });
  await writeFile(join(antigravityProfile("one", stateDir), "antigravity-oauth-token"), "fixture", { mode: 0o600 });
  const file = join(stateDir, "wakeup.sqlite");
  const service = createProviderQuotas({ environmentId: "fixture", stateDir, wakeupFile: file,
    antigravityProbe: async () => packet(reading(1)) });
  t.after(service.close);
  service.update({ type: "snapshot", config: { providers: [provider] } });
  const account = await service.refresh("one");
  assert.equal(account.status, "ready");
  assert.equal(account.wakeup, undefined);
  await assert.rejects(service.configureWakeup({ instanceId: "one", quotaScope: account.quotaScope,
    pool: "gemini", window: "week", enabled: true }));
  await assert.rejects(access(file), { code: "ENOENT" });
});

test("a native activation commits one visible Scratch thread and its first message together", async () => {
  const calls = [], signal = new AbortController().signal;
  const task = { instanceId: "example-ultra", model: "gemini-flash", effortId: "thought_level", pool: "gemini", windows: ["five", "week"] };
  async function request(method, payload, receivedSignal) {
    assert.equal(receivedSignal, signal);
    calls.push(method);
    if (method === "projects.ensureScratch") return { projectId: "scratch" };
    assert.equal(payload.projectId, "scratch");
    assert.equal(payload.runtimeMode, "approval-required");
    assert.equal(payload.generateTitle, false);
    assert.equal(payload.title, "额度窗口激活 / Quota activation · Gemini");
    assert.deepEqual(payload.workspaceStrategy, { type: "root" });
    assert.deepEqual(payload.modelSelection, { instanceId: task.instanceId, model: task.model, options: [{ id: task.effortId, value: "low" }] });
    assert.match(payload.initialMessage.text, /\(7d \+ 5h\).*exactly OK/);
    return { threadId: payload.threadId, projection: { thread: { modelSelection: payload.modelSelection },
      messages: [{ role: "user", id: payload.initialMessage.messageId }] } };
  }
  const receipt = await launchQuotaThread(request, task, signal, async () => { calls.push("verify login"); });
  assert.ok(receipt.threadId);
  assert.deepEqual(calls, ["projects.ensureScratch", "verify login", "orchestration.launchThread"]);
  calls.length = 0;
  await assert.rejects(launchQuotaThread(request, task, signal, async () => { throw Error("changed login"); }));
  assert.deepEqual(calls, ["projects.ensureScratch"]);
  let launches = 0;
  await assert.rejects(launchQuotaThread(async method => {
    if (method === "projects.ensureScratch") return { projectId: "scratch" };
    launches++; return { threadId: "wrong-thread" };
  }, task, signal, async () => {}));
  assert.equal(launches, 1);
});

test("an exhausted sibling holds a due activation until the pool has subscription quota", async t => {
  const f = await fixture(t); await f.configure();
  f.time += 3 * minute;
  f.data = packet(reading(1), reading(0, origin + five));
  await f.tick(); assert.equal(f.sends.length, 0);
  f.time += five; f.data = packet(reading(1), reading(1));
  await f.tick(); assert.deepEqual(f.sends, [["one","gemini"]]);
});

function activationHost() {
  const threads = new Map(), writes = [], signal = new AbortController().signal;
  async function request(method, payload) {
    if (method === "projects.ensureScratch") return { projectId: "scratch" };
    if (method === "orchestration.getThreadLinkMetadata") {
      const [id] = payload.threadIds;
      return threads.has(id) ? { [id]: { projectId: "scratch", title: "Renamed by user" } } : {};
    }
    if (method === "orchestration.getThreadProjection") {
      assert.equal(payload.fields[0], "runs");
      return threads.get(payload.threadId);
    }
    const { threadId, modelSelection } = payload;
    writes.push(method);
    if (method === "orchestration.launchThread") {
      assert.ok(!threads.has(threadId));
      const thread = { id: threadId, projectId: payload.projectId, modelSelection, providerInstanceId: modelSelection.instanceId,
        archivedAt: null, deletedAt: null, runtimeMode: payload.runtimeMode, interactionMode: payload.interactionMode };
      const messageId = payload.initialMessage.messageId;
      const projection = { thread, runtimeRequests: [], runs: [{ status: "completed", threadId, userMessageId: messageId, modelSelection }],
        messages: [{ role: "user", id: messageId }] };
      threads.set(threadId, projection);
      return { threadId, projection };
    }
    assert.equal(method, "orchestration.dispatchCommand");
    assert.equal(payload.type, "message.dispatch");
    assert.equal(payload.createdBy, "user");
    assert.equal(payload.creationSource, "web");
    assert.deepEqual(payload.dispatchMode, { type: "start_immediately" });
    assert.match(payload.text, /exactly OK/);
    assert.deepEqual(payload.attachments, []);
    const projection = threads.get(threadId);
    projection.runs.push({ status: "completed", threadId, userMessageId: payload.messageId, modelSelection });
    projection.messages.push({ role: "user", id: payload.messageId, text: payload.text });
    return { sequence: writes.length };
  }
  const task = { instanceId: "one", model: "gemini-flash", pool: "gemini", windows: ["five"] };
  return { threads, writes, request, launch(options, rpc = request, verify = async () => {}) {
    return launchQuotaThread(rpc, { ...task, ...options }, signal, verify);
  } };
}

test("separate five-hour and weekly deadlines append to one Scratch thread after restart, including v2.0.2 receipts", async t => {
  for (const legacy of [false, true]) {
    const f = await fixture(t), host = activationHost();
    f.send = (_, task) => host.launch(task);
    f.data = packet(reading(.9, origin + 30 * minute), reading(.9, origin + minute));
    await f.configure("one", "five"); await f.configure("one", "week");
    f.time += 2 * minute;
    f.data = packet(reading(.9, origin + 30 * minute), reading(1));
    await f.tick();
    assert.deepEqual(host.writes, ["orchestration.launchThread"]);
    f.service.close();
    if (legacy) {
      const db = new DatabaseSync(f.file);
      try {
        const row = db.prepare("SELECT data FROM ledger WHERE account=? AND pool='gemini'").get(identity("one"));
        const state = JSON.parse(row.data);
        delete state.activationThread;
        state.week.attempt = { threadId: "older-activation", submittedAt: origin };
        db.prepare("UPDATE ledger SET data=? WHERE account=? AND pool='gemini'").run(JSON.stringify(state), identity("one"));
      } finally { db.close(); }
    }
    f.service = f.open();
    f.time = origin + 32 * minute;
    f.data = packet(reading(1), reading(.9, origin + 2 * minute + five));
    await f.tick(); await f.tick();
    assert.deepEqual(host.writes, ["orchestration.launchThread", "orchestration.dispatchCommand"]);
    const [projection] = host.threads.values();
    assert.equal(new Set(projection.runs.map(run => run.userMessageId)).size, 2);
    assert.match(projection.messages.at(-1).text, /\(7d\)/);
    assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "submitted");
  }
});

test("a deleted, archived, moved or differently bound activation thread gets one new Scratch thread", async () => {
  for (const change of ["delete", "archive", "move", "instance"]) {
    const host = activationHost(), { threadId } = await host.launch();
    const { thread } = host.threads.get(threadId);
    if (change === "delete") host.threads.delete(threadId);
    if (change === "archive") thread.archivedAt = "2026-12-01T00:00:00Z";
    if (change === "move") thread.projectId = "other";
    if (change === "instance") thread.modelSelection = { instanceId: "other", model: "gemini-flash" };
    const replacement = await host.launch({ previousThreadId: threadId });
    assert.notEqual(replacement.threadId, threadId);
    await host.launch({ previousThreadId: replacement.threadId });
    assert.deepEqual(host.writes, ["orchestration.launchThread", "orchestration.launchThread", "orchestration.dispatchCommand"]);
  }
});

test("ledger targets stay with their verified account and model pool when a provider instance changes login", async t => {
  const f = await fixture(t), host = activationHost(), targets = [];
  f.send = async (_, task) => {
    const receipt = await host.launch({ ...task, model: task.pool === "gemini" ? "gemini-flash" : "claude-haiku" });
    targets.push([task.pool, task.previousThreadId, receipt.threadId]);
    return receipt;
  };
  async function activateBothPools() {
    const active = reading(.9, f.time + minute);
    f.data = packet(active, active, active);
    for (const pool of ["gemini", "claude-gpt"]) await f.configure("one", "five", true, pool);
    f.time += 2 * minute;
    f.data = packet(reading(1), reading(1), reading(1));
    await f.tick(); await f.tick();
  }
  await activateBothPools();
  await f.switchLogin("one", "second");
  await activateBothPools();
  await activateBothPools();
  assert.deepEqual(targets.map(([pool]) => pool).sort(), ["claude-gpt", "claude-gpt", "claude-gpt", "gemini", "gemini", "gemini"]);
  assert.ok(targets.slice(0, 4).every(([, previous]) => previous === undefined));
  assert.equal(new Set(targets.slice(0, 4).map(([, , id]) => id)).size, 4);
  for (const [pool, previous, id] of targets.slice(4)) {
    assert.equal(previous, targets.slice(2, 4).find(([otherPool]) => otherPool === pool)[2]);
    assert.equal(id, previous);
  }
});

test("busy or unverifiable targets and ambiguous dispatch receipts never fall through to a new launch", async () => {
  for (const shape of ["running", "queued", "waiting", "approval", "lookupFailure", "badProjection", "loginChanged",
    "dispatchTimeout", "badReceipt", "missingRun", "wrongModel"]) {
    const host = activationHost(), { threadId } = await host.launch();
    const projection = host.threads.get(threadId);
    if (["running", "queued", "waiting"].includes(shape)) projection.runs[0].status = shape;
    if (shape === "approval") projection.runtimeRequests.push({ status: "pending" });
    const afterWrite = ["dispatchTimeout", "badReceipt", "missingRun", "wrongModel"].includes(shape);
    const request = async (method, payload) => {
      if (shape === "lookupFailure" && method === "orchestration.getThreadLinkMetadata") throw Error("offline");
      if (shape === "badProjection" && method === "orchestration.getThreadProjection") return {};
      const result = await host.request(method, payload);
      if (method === "orchestration.dispatchCommand") {
        if (shape === "dispatchTimeout") throw Error("receipt lost");
        if (shape === "badReceipt") return {};
        if (shape === "missingRun") projection.runs.pop();
        if (shape === "wrongModel") projection.runs.at(-1).modelSelection.model = "different";
      }
      return result;
    };
    const verify = async () => { if (shape === "loginChanged") throw Error("changed account"); };
    await assert.rejects(host.launch({ previousThreadId: threadId }, request, verify), undefined, shape);
    assert.deepEqual(host.writes.slice(1), afterWrite ? ["orchestration.dispatchCommand"] : [], shape);
  }
});

test("restarting or refreshing after an OAuth token rotation preserves the same account's switch and still drops a different account", async t => {
  for (const login of ["one", "another"]) {
    const f = await fixture(t);
    f.data = packet(reading(.8, origin + week));
    const before = await f.configure("one", "week");
    assert.equal(before.wakeup.gemini.week, true);
    assert.equal(f.reads.length, 1);

    // Simulate OAuth token refresh (file rotated) followed by daemon restart / plugin update.
    await f.switchLogin("one", login);
    f.service.close();
    f.service = f.open();

    const after = await f.service.refresh("one");
    assert.notEqual(after.quotaScope, before.quotaScope);
    assert.equal(after.wakeup.gemini.week, login === "one");
    assert.equal(f.reads.length, 2);
    assert.deepEqual(f.sends, []);

    // Subsequent refreshes after rebind should not trigger additional ACP reads.
    const again = await f.service.refresh("one");
    assert.equal(again.wakeup.gemini.week, login === "one");
    assert.equal(f.reads.length, 2);
  }
});

test("present reports unstarted 100% rolling windows distinctly from active waiting windows", async t => {
  const f = await fixture(t);
  f.data = packet(reading(.015, origin + 2 * 24 * 60 * minute), reading(1, origin + five - 1000));
  await f.configure("one", "week");
  const mixed = await f.configure("one", "five");
  assert.equal(mixed.wakeup.gemini.status, "watching");
  assert.deepEqual(mixed.wakeup.gemini.unstarted, ["five"]);

  // Once the 5h window receives usage, it gets a fixed deadline and is no longer unstarted.
  f.time += 2 * minute;
  f.data = packet(reading(.014, origin + 2 * 24 * 60 * minute), reading(.95, f.time + five));
  const active = await f.service.refresh("one");
  assert.equal(active.wakeup.gemini.status, "watching");
  assert.equal(active.wakeup.gemini.unstarted, undefined);
});

test("pre-rolled oldDeadline + duration ghost deadlines do not suppress activation when the window turns rolling", async t => {
  const f = await fixture(t);
  const old = origin + 30 * minute;
  const weekEnd = origin + 5 * 24 * 60 * minute;
  f.data = packet(reading(.85, weekEnd), reading(.91, old));
  await f.configure("one", "five");

  // Window expires; Antigravity temporarily reports 100% with exact old + 5h across multiple polls.
  f.time = old + minute;
  f.data = packet(reading(.85, weekEnd), reading(1, old + five));
  await f.tick();
  assert.deepEqual(f.sends, []);
  assert.equal(f.service.snapshot().one.wakeup.gemini.status, "watching");
  assert.equal([...f.timers][0]?.at, f.time + 5 * minute);

  f.time += 5 * minute;
  await f.tick();
  f.time += 16 * minute;
  await f.tick();
  assert.deepEqual(f.sends, []);
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "watching");

  // Server drops the ghost deadline and switches to rolling now + 5h.
  f.time += 55 * minute;
  f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  await f.tick();
  assert.deepEqual(f.sends, []);
  assert.equal([...f.timers][0]?.at, f.time + minute);

  f.time += minute;
  f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  await f.tick();
  assert.deepEqual(f.sends, [["one", "gemini"]]);
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "submitted");
});

test("real usage during a pre-rolled ghost period still marks alreadyUsed without sending", async t => {
  const f = await fixture(t);
  const old = origin + 30 * minute;
  const weekEnd = origin + 5 * 24 * 60 * minute;
  f.data = packet(reading(.85, weekEnd), reading(.91, old));
  await f.configure("one", "five");

  f.time = old + minute;
  f.data = packet(reading(.85, weekEnd), reading(1, old + five));
  await f.tick();
  f.time += 5 * minute;
  await f.tick();
  assert.deepEqual(f.sends, []);

  // User starts using the pool; remaining drops below 100%.
  f.time += 5 * minute;
  f.data = packet(reading(.84, weekEnd), reading(.95, f.time + five));
  await f.tick();
  assert.deepEqual(f.sends, []);
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "alreadyUsed");
});

test("an unconfirmed 100% fixed deadline rolls back alreadyUsed if the server later reports rolling 100%", async t => {
  const f = await fixture(t);
  const old = origin + 30 * minute;
  const weekEnd = origin + 5 * 24 * 60 * minute;
  f.data = packet(reading(.85, weekEnd), reading(.91, old));
  await f.configure("one", "five");

  // Non-exact 100% fixed placeholder (off by 2 minutes from old + 5h).
  const bogus = old + five + 2 * minute;
  f.time = old + minute;
  f.data = packet(reading(.85, weekEnd), reading(1, bogus));
  await f.tick();
  f.time += 5 * minute;
  await f.tick();
  assert.deepEqual(f.sends, []);
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "alreadyUsed");

  // Server later stops reporting that placeholder and switches to rolling now + 5h.
  f.time += 40 * minute;
  f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  await f.tick();
  assert.deepEqual(f.sends, []);

  f.time += 5 * minute;
  f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  await f.tick();
  assert.deepEqual(f.sends, [["one", "gemini"]]);
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "submitted");
});

test("live rolling deadline advancing during ACP verification still triggers activation", async t => {
  const f = await fixture(t);
  const old = origin + 30 * minute;
  const weekEnd = origin + 5 * 24 * 60 * minute;
  f.data = packet(reading(.85, weekEnd), reading(.91, old));
  await f.configure("one", "five");

  f.time = old + minute;
  f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  await f.tick();
  assert.deepEqual(f.sends, []);

  // Ordinary poll confirms rolling; ACP takes 4 seconds during which resetsAt advances by 4 seconds.
  f.time += 5 * minute;
  f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  f.before = () => {
    f.time += 4000;
    f.data = packet(reading(.85, weekEnd), reading(1, f.time + five));
  };
  await f.tick();
  assert.deepEqual(f.sends, [["one", "gemini"]]);
  assert.equal((await f.service.refresh("one")).wakeup.gemini.status, "submitted");
});
