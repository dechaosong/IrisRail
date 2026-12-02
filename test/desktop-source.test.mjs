import test from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { quotaSource } from "../src/desktop/source.mjs";
import { quota, temporary } from "./fixtures.mjs";

test("quota source shares reads, redacts the configured URL and recovers after its failure TTL", async t => {
  const dir = await temporary(t), url = "https://source.example/account?view=fixture";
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
  assert.deepEqual(source.status(), { state: "disabled", origin: null });
  assert.deepEqual(await source.read(), { version: 1, accounts: [] });
  const save = source.set(url);
  await started.promise;
  const pending = [source.read(), source.read(), source.forWindow()];
  release.resolve();
  await save;
  const [first, second, custom] = await Promise.all(pending);
  assert.deepEqual(first, value); assert.deepEqual(second, value);
  assert.deepEqual(custom, []);
  assert.deepEqual(source.forWindow(), [{ id: "irisrail-http", label: "自定义 HTTP", revision: 1, checkedAt: new Date(time).toISOString(), quotaAccounts: value.accounts }]);
  assert.deepEqual(source.status(), { state: "ready", origin: "https://source.example", revision: 1 });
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
  assert.equal(changed.mock.callCount(), 4);
});

test("quota source validates addresses and serializes a replacement or disable across restart", async t => {
  const dir = await temporary(t), seen = [];
  const fetcher = async url => {
    seen.push(url);
    return url.endsWith("/bad") ? new Response(null, { status: 503 }) : Response.json(quota());
  };
  const open = () => quotaSource(dir, 47331, () => {}, fetcher);
  const source = await open();
  for (const url of ["file:///fixture", "https://user@source.example/", "https://source.example/#fragment",
    "http://localhost:47331/quota.json", "http://127.0.0.1:47331/quota.json", "http://[::1]:47331/quota.json"]) {
    assert.throws(() => source.set(url));
  }
  assert.deepEqual(seen, []);
  const bad = "https://first.example/bad", good = "https://second.example/good";
  await Promise.all([assert.rejects(source.set(bad), /暂时不可用/), source.set(good)]);
  assert.deepEqual(seen, [bad, good]);
  const restored = await open();
  assert.deepEqual(restored.status(), { state: "configured", origin: "https://second.example", revision: 0 });
  assert.deepEqual(await restored.read(), quota());
  await restored.set("");
  const disabled = await open();
  assert.deepEqual(disabled.status(), { state: "disabled", origin: null });
  assert.deepEqual(await disabled.forWindow(), []);
  assert.deepEqual(await disabled.read(), { version: 1, accounts: [] });
  assert.deepEqual(seen, [bad, good, good]);
});
