import test from "node:test";
import assert from "node:assert/strict";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { quotaSource } from "../src/desktop/source.mjs";
import { quota, temporary } from "./fixtures.mjs";

test("an existing quota source shares reads, redacts the saved URL and recovers after its failure TTL", async t => {
  const dir = await temporary(t), url = "https://source.example/account?view=fixture";
  await writeFile(join(dir, "quota-source.json"), JSON.stringify({ url }), { mode: 0o600 });
  const started = Promise.withResolvers(), release = Promise.withResolvers(), changed = t.mock.fn();
  let time = 0, value = quota("first");
  const fetcher = t.mock.fn(async (address, options) => {
    assert.equal(address, url);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    started.resolve(); await release.promise;
    return Response.json(value);
  });
  const source = await quotaSource(dir, 47331, changed, fetcher, () => time);
  assert.deepEqual(source.status(), { state: "configured", origin: "https://source.example", revision: 0 });
  const initial = source.read();
  await started.promise;
  const pending = [source.read(), source.read(), source.forWindow()];
  release.resolve();
  assert.deepEqual(await initial, value);
  const [first, second, custom] = await Promise.all(pending);
  assert.deepEqual(first, value); assert.deepEqual(second, value);
  assert.deepEqual(custom, []);
  assert.deepEqual(source.forWindow(), [{ id: "irisrail-http", label: "自定义 HTTP", revision: 0, checkedAt: new Date(time).toISOString(), quotaAccounts: value.accounts }]);
  assert.deepEqual(source.status(), { state: "ready", origin: "https://source.example", revision: 0 });
  assert.equal((await stat(join(dir, "quota-source.json"))).mode & 0o777, 0o600);
  time = 29999;
  assert.deepEqual(await source.read(), value);
  assert.equal(fetcher.mock.callCount(), 1);
  value = { version: 8 };
  time = 30000;
  await assert.rejects(source.read(), /暂时不可用/);
  assert.equal(source.status().state, "failed");
  assert.deepEqual(await source.forWindow(), []);
  assert.equal(fetcher.mock.callCount(), 2);
  time += 1; value = quota("recovered");
  assert.deepEqual(await source.retry(), value);
  assert.deepEqual(await source.read(), value);
  assert.equal(source.status().state, "ready");
  assert.equal(fetcher.mock.callCount(), 3);
  assert.equal(changed.mock.callCount(), 3);
});

test("new installs and unsupported saved endpoints never make a quota request", async t => {
  const dir = await temporary(t), file = join(dir, "quota-source.json");
  const fetcher = t.mock.fn(() => assert.fail("no eligible quota source"));
  const check = async () => {
    const source = await quotaSource(dir, 47331, () => {}, fetcher);
    assert.deepEqual(source.status(), { state: "disabled", origin: null });
    assert.deepEqual(await source.read(), { version: 1, accounts: [] });
    assert.deepEqual(source.forWindow(), []);
    assert.equal(fetcher.mock.callCount(), 0);
  };
  await check();
  for (const url of ["file:///fixture", "https://user@source.example/", "https://source.example/#fragment",
    "http://localhost:47331/quota.json", "http://127.0.0.1:47331/quota.json", "http://[::1]:47331/quota.json"]) {
    await writeFile(file, JSON.stringify({ url }), { mode: 0o600 });
    await check();
  }
});

test("removing a legacy quota source survives restart and ignores late successes and failures", async t => {
  const dir = await temporary(t), file = join(dir, "quota-source.json");
  for (const late of [Response.json(quota()), new Response(null, { status: 503 })]) {
    const started = Promise.withResolvers(), release = Promise.withResolvers(), changed = t.mock.fn();
    const fetcher = t.mock.fn(() => { started.resolve(); return release.promise; });
    const open = () => quotaSource(dir, 47331, changed, fetcher);
    await writeFile(file, JSON.stringify({ url: "https://source.example/quota" }), { mode: 0o600 });
    const source = await open();
    const pending = source.retry();
    await started.promise;
    await source.remove();
    await assert.rejects(stat(file), { code: "ENOENT" });
    release.resolve(late);
    assert.deepEqual(await pending, { version: 1, accounts: [] });
    for (const removed of [source, await open()]) {
      assert.deepEqual(removed.status(), { state: "disabled", origin: null });
      assert.deepEqual(removed.forWindow(), []);
      assert.deepEqual(await removed.read(), { version: 1, accounts: [] });
    }
    assert.equal(fetcher.mock.callCount(), 1);
    assert.equal(changed.mock.callCount(), 1);
  }
});
