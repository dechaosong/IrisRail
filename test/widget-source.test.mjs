import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createWidgetSource } from "../src/desktop/widget-source.mjs";

const date = "2026-12-22T15:55:00Z", now = Date.parse(date), timeZone = "Asia/Shanghai";
const five = { kind: "session", windowDurationMins: 300, usedPercent: 68, resetsAt: "2026-12-22T16:13:00Z" };
const week = { kind: "weekly", usedPercent: 27 };
function account(instanceId, windows = [week], driver = "codex") {
  return { instanceId, driver, enabled: true, displayName: "internal-name",
    auth: { status: "authenticated", type: driver === "codex" ? "chatgpt" : "oauth-personal", email: instanceId + "@local.invalid" },
    usageLimits: { checkedAt: date, windows, resetCredits: { availableCount: 3 } } };
}
const accounts = [account("first", [five, week]), account("second"),
  account("third", [{ ...week, id: "gemini-weekly" }, { ...five, id: "3p-5h" }], "antigravity")];
function settings(list = accounts) {
  return { providerInstances: Object.fromEntries(list.map(({ instanceId, driver }) => [instanceId, { driver, usageAccess: "allowed" }])) };
}
function source(providers = accounts, request = async () => assert.fail("unexpected RPC")) {
  const service = createWidgetSource({ environment: "private", request, now: () => now, timeZone });
  service.update({ type: "snapshot", config: { providers, settings: settings(providers) } });
  const selections = service.catalog().accounts.map(({ eligible, ...data }) => ({ ...data, id: randomUUID() }));
  return { service, input: { selections, usageProviders: [] } };
}

test("two Codex logins and AGY pools, timestamps, weekly only, no raw local data", async () => {
  const { service, input } = source();
  const catalog = service.catalog(), data = await service.collect(input);
  assert.equal(data.revision, catalog.revision);
  assert.deepEqual(catalog.accounts.map(a => a.ordinal), [1, 2, 1]);
  assert.deepEqual(data.accounts.map(a => a.id), input.selections.map(s => s.id));
  assert.deepEqual(data.accounts.map(a => a.pools.map(p => p.id)), [["default"], ["default"], ["gemini", "3p"]]);
  assert.deepEqual(data.accounts[0].pools[0].windows[0], { id: "5h", remaining: 32, resetsAt: Date.parse(five.resetsAt) / 1000 });
  assert.equal(data.accounts[0].resetCredits, 3);
  assert.equal(data.accounts[1].checkedAt, now / 1000);
  assert.deepEqual(data.accounts[1].pools[0].windows.map(w => w.id), ["week"]);
  assert.doesNotMatch(JSON.stringify([catalog, data]), /private|first|second|third|local.invalid|internal-name/);
  assert.doesNotMatch(JSON.stringify(data), /"key"/);
});

test("only explicitly selected stale logins refresh, exact per-instance RPC, retain the native timestamp", async () => {
  const calls = [];
  const providers = structuredClone(accounts);
  for (const p of providers) p.usageLimits.checkedAt = new Date(now - 300000).toISOString();
  const { service, input } = source(providers, async (tag, args) => { calls.push({ tag, args }); throw new Error("transient"); });
  const data = await service.collect({ ...input, selections: input.selections.slice(0, 1) });
  assert.deepEqual(calls, [{ tag: "server.refreshProviders", args: { instanceId: "first", limitsOnly: true, fresh: true } }]);
  assert.equal(data.accounts[0].checkedAt, now / 1000 - 300);
  assert.equal(data.accounts.length, 1);
});

test("permission denial suppresses the entire provider's ambiguous history and strips old data", async () => {
  const calls = [];
  const { service, input } = source(accounts, async (tag, payload) => {
    calls.push({ tag, payload });
    return { ...payload, contractVersion: 6, readAt: date, pricing: { status: "fresh" },
      sources: [{ status: "ok", scannedFiles: 1, malformedRecords: 0, skippedFiles: 0,
        fingerprint: { provider: "antigravity", resolvedHomePath: "/fixture" } }], buckets: [] };
  });
  const rules = settings();
  rules.providerInstances.second.usageAccess = "denied";
  service.update({ type: "settingsPatched", payload: { set: rules } });
  const data = await service.collect({ ...input, usageProviders: ["codex", "antigravity"] });
  assert.deepEqual(calls, [{ tag: "server.getUsageSummary",
    payload: { sinceDay: "2026-12-22", untilDay: "2026-12-22", resolution: "day", timeZone } }]);
  assert.deepEqual(data.excluded, ["codex"]);
  assert.deepEqual(data.usage.excluded, ["codex"]);
  assert.equal(data.usage.partial, true);
  assert.deepEqual(data.accounts[1], { id: input.selections[1].id, provider: "codex", ordinal: 2, status: "revoked", pools: [] });
  await service.collect({ ...input, usageProviders: ["codex"] });
  assert.equal(calls.length, 1);
});

test("explicit local history grants are independent of login verification, disabled and denied differ", async () => {
  const list = structuredClone(accounts);
  list[1].auth = { status: "unknown" };
  list.push({ ...list[2], instanceId: "legacy", enabled: false });
  const { service, input } = source(list);
  const rules = settings(list);
  rules.providerInstances.legacy = { driver: "antigravity", enabled: false };
  service.update({ type: "settingsUpdated", payload: { settings: rules } });
  assert.deepEqual(service.catalog().history, ["codex", "antigravity"]);
  assert.equal(service.catalog().accounts[1].reason, "unverified");
  assert.equal((await service.collect(input)).accounts[1].status, "revoked");
  rules.providerInstances.legacy.usageAccess = "denied";
  service.update({ type: "settingsUpdated", payload: { settings: rules } });
  assert.deepEqual(service.catalog().history, ["codex"]);
  delete rules.providerInstances.second.usageAccess;
  service.update({ type: "settingsUpdated", payload: { settings: rules } });
  assert.deepEqual(service.catalog().history, []);
});

test("an in-flight read cannot cross a permission change or a session reset", async () => {
  for (const event of ["change", "disconnect"]) {
    const gate = Promise.withResolvers();
    const { service, input } = source(accounts, () => gate.promise);
    const read = service.collect({ ...input, usageProviders: ["codex"] });
    if (event === "change") service.update({ type: "settingsUpdated", payload: { settings: {} } });
    else service.invalidate();
    gate.resolve({});
    await assert.rejects(read, { name: "AbortError" });
  }
});

test("identity, workspace, disabled instances and unknown permissions are never assumed to match", async () => {
  const { service, input } = source();
  const changed = structuredClone(accounts);
  changed[0].auth.workspaceId = "new";
  changed[1].auth.email = "new@local.invalid";
  changed[2].usageLimits.needsUsageAccess = true;
  service.update({ type: "providerStatusDeltas", payload: { providers: changed } });
  const result = await service.collect(input);
  assert.ok(result.accounts.every(a => a.status === "revoked" && !a.checkedAt));
  const copy = structuredClone(accounts);
  copy[1].auth = copy[0].auth;
  copy[2].enabled = false;
  service.update({ type: "providerStatuses", payload: { providers: copy } });
  assert.deepEqual(service.catalog().accounts.map(a => a.eligible), [true, false, false]);
  service.update({ type: "settingsPatched", payload: { set: {}, reset: ["providerInstances"] } });
  assert.ok(service.catalog().accounts.every(a => !a.eligible));
});

test("unexpected bucket formats and disconnected data cannot produce invented quota or zero usage", async () => {
  const agy = account("test", [{ id: "other", usedPercent: 0 }], "antigravity");
  const { service, input } = source([agy], async () => ({ contractVersion: 99 }));
  const data = await service.collect({ ...input, usageProviders: ["antigravity"] });
  assert.equal(data.accounts[0].status, "unsupported");
  assert.equal(data.usage, undefined);
  assert.equal(data.usageFailed, true);
  await assert.rejects(service.collect({ ...input, selections: [...input.selections, ...input.selections] }), /无效/);
});
