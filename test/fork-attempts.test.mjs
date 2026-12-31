import test from "node:test";
import assert from "node:assert/strict";
import { forkAttempts } from "../src/runtime/fork-attempts.js";

const key = "local:mcp:launch:source";
const lost = () => { throw new Error("lost reply"); };

test("only an unconfirmed target survives a reload, scoped to the environment and source", async () => {
  const stored = new Map(), page = { crypto, sessionStorage: {
    getItem: k => stored.get(k), setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k)
  } };
  const fork = () => forkAttempts(page, () => undefined);
  let first;
  await assert.rejects(fork()(key, id => { first = id; lost(); }), /lost reply/);
  const retry = fork();
  for (const source of ["remote:mcp:launch:source", "local:other"]) {
    await retry(source, id => { assert.notEqual(id, first); return true; });
  }
  assert.equal(await retry(key, id => { assert.equal(id, first); return true; }), "local:" + first);
  assert.equal(stored.size, 0);
  await retry(key, id => { assert.notEqual(id, first); return true; });
});

test("a lost response is confirmed only by the exact ordinary fork, even without browser storage", async () => {
  const rows = new Map(), fork = forkAttempts({ crypto }, id => rows.get(id));
  let target;
  await assert.rejects(fork(key, id => { target = id; lost(); }), /lost reply/);
  for (const row of [
    { parentThreadId: "other", relationshipToParent: "fork" },
    { parentThreadId: "mcp:launch:source", relationshipToParent: "side_chat" }
  ]) {
    rows.set("local:" + target, row);
    await assert.rejects(fork(key, id => { assert.equal(id, target); lost(); }), /lost reply/);
  }
  const result = await fork(key, id => {
    assert.equal(id, target);
    rows.set("local:" + id, { parentThreadId: "mcp:launch:source", relationshipToParent: "fork" });
    lost();
  });
  assert.equal(result, "local:" + target);
});

test("a definitive rejection releases the previous fork command", async () => {
  const fork = forkAttempts({ crypto }, () => undefined);
  let rejected;
  await assert.rejects(fork(key, id => {
    rejected = id;
    throw Object.assign(new Error("rejected"), { code: "fork_rejected" });
  }), { code: "fork_rejected" });
  await fork(key, id => { assert.notEqual(id, rejected); return true; });
});
