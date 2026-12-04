import test from "node:test";
import assert from "node:assert/strict";
import { quotaCache, quotaCacheKey, quotaFreshUntil, retainQuotas } from "../src/adapters/quota-cache.mjs";
import { conversationMarkdown, historyMessages } from "../src/adapters/markdown.mjs";
import { antigravityProbe } from "../src/desktop/quota-probes.mjs";

test("quota last-known-good storage keeps window data and evicts authoritative removals without account labels", () => {
  const values = new Map(), cache = quotaCache({ getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) });
  const account = { status: "ready", label: "name@example.invalid", checkedAt: "2026-11-30T00:00:00Z", plan: "Pro",
    pools: { default: { windows: [{ usedPercent: 30, remainingPercent: 70, label: "weekly", account: "name@example.invalid" }] } } };
  cache.save("production", { provider: account });
  assert.ok(!values.get(quotaCacheKey).includes("@"));
  assert.equal(cache.read("production").provider.pools.default.windows[0].remainingPercent, 70);
  assert.equal(cache.read("production").provider.refreshFailed, true);
  assert.deepEqual(cache.read("remote"), {});
  assert.equal(retainQuotas({ provider: account }, { provider: { status: "unavailable" } }).provider.checkedAt, account.checkedAt);
  assert.deepEqual(retainQuotas({ provider: account }, { provider: { status: "unauthenticated" } }), { provider: { status: "unauthenticated" } });
  cache.save("production", { provider: { checkedAt: account.checkedAt, creditsBalance: 0 } });
  assert.equal(cache.read("production").provider.creditsBalance, 0);
  assert.equal(cache.read("production").provider.checkedAt, account.checkedAt);
  assert.equal(cache.read("production").provider.stale, true);
  cache.save("production", {});
  assert.deepEqual(cache.read("production"), {});
});

test("cache preserves card-only zero and per-card dates without mixing accounts or environments", () => {
  const data = new Map(), cache = quotaCache({ getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) });
  const checkedAt = "2030-01-01T00:00:00.000Z", due = "2030-01-01T00:01:00.000Z";
  const old = { status: "ready", driver: "codex", quotaScope: "first", checkedAt, resetCredits: 2, resetCreditExpiries: [due, null] };
  cache.save("local", { codex: old });
  assert.equal(quotaFreshUntil(old), Date.parse(due));
  assert.deepEqual(cache.read("local").codex.resetCreditExpiries, [due, null]);
  const next = { status: "loading", driver: "codex", quotaScope: "second" };
  assert.equal(retainQuotas(cache.read("local"), { codex: next }).codex.resetCredits, undefined);
  cache.save("local", { codex: { ...old, quotaScope: "second", resetCredits: 0, resetCreditExpiries: [] } });
  assert.equal(cache.read("local").codex.resetCredits, 0); assert.deepEqual(cache.read("remote"), {});
});

test("legacy browser caches and older daemons cannot attribute Antigravity readings to a current account", () => {
  const reading = { checkedAt: "2026-12-01T05:00:00Z", pools: { gemini: { windows: [{ id: "week", remainingPercent: 99 }] } } };
  const codex = { pools: { default: { windows: [{ id: "week", remainingPercent: 43 }] } } };
  const values = new Map([[quotaCacheKey, JSON.stringify({ local: { left: reading, codex } })]]);
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const cache = quotaCache(storage), old = cache.read("local");
  assert.equal(old.left.status, "pendingVerification");
  assert.equal(old.left.pools, undefined);
  assert.equal(old.codex.pools.default.windows[0].remainingPercent, 43);
  const oldDaemon = { ...reading, driver: "antigravity-acp", status: "ready" };
  assert.equal(retainQuotas(old, { left: oldDaemon }).left.pools, undefined);
  const left = { ...oldDaemon, quotaScope: "scope-left", pools: { gemini: { windows: [{ id: "week", remainingPercent: 77 }] } } };
  cache.save("local", { left, codex });
  const restored = quotaCache(storage).read("local");
  assert.equal(restored.left.pools.gemini.windows[0].remainingPercent, 77);
  const offline = { driver: left.driver, status: "unavailable", quotaScope: left.quotaScope };
  assert.equal(retainQuotas(restored, { left: offline }).left.pools.gemini.windows[0].remainingPercent, 77);
  assert.equal(retainQuotas(restored, { left: { ...offline, quotaScope: "other-account" } }).left.pools, undefined);
  assert.equal(retainQuotas(restored, { left: oldDaemon }).left.status, "pendingVerification");
  assert.deepEqual(quotaCache(storage).read("other-environment"), {});
});

test("Antigravity waits 2500 ms for one retry, preserves auth results and cancels before relaunch", async () => {
  const waits = [], result = { command: { data: { fixture: true } } };
  let calls = 0;
  assert.equal(await antigravityProbe({}, async () => {
    calls++; if (calls === 1) throw new Error("busy"); return result;
  }, async ms => { waits.push(ms); }), result);
  assert.deepEqual(waits, [2500]);
  assert.equal(calls, 2);
  assert.deepEqual(await antigravityProbe({}, async () => ({ interactionRequired: true }), () => assert.fail()), { interactionRequired: true });
  const controller = new AbortController();
  await assert.rejects(antigravityProbe({ signal: controller.signal }, async () => { throw new Error("busy"); },
    async (ms, value, { signal }) => { controller.abort(); signal.throwIfAborted(); }), { name: "AbortError" });
});

test("export only accepts matching thread history and preserves roles, timestamps and source Markdown", () => {
  const snapshot = { projection: { thread: { id: "one", title: "A\nTitle" }, messages: [
    { role: "user", createdAt: 0, content: "Question?" },
    { role: "assistant", content: [{ type: "text", text: "```js\nconsole.log(1)\n```" }] }
  ] } };
  assert.equal(historyMessages(snapshot, "two"), null);
  const { title, messages } = historyMessages(snapshot, "one");
  assert.equal(conversationMarkdown(title, messages), "# A Title\n\n## User · 1970-01-01T00:00:00.000Z\n\nQuestion?\n\n## Assistant\n\n```js\nconsole.log(1)\n```\n");
});
