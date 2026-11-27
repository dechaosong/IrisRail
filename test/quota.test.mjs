import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { createServer } from "node:http";
import { validateQuota, validReset, quotaLimit } from "../src/quota/schema.mjs";
import { listenQuota, fileSource, fetchQuotaJson } from "../src/quota/server.mjs";
import { quota, temporary } from "./fixtures.mjs";

test("HTTP Quota v1 validates types, slug and windows without coercion", () => {
  assert.deepEqual(validateQuota(quota()), quota());
  for (const value of [null, [], {}, { version: "1", accounts: [] }, { version: 1, accounts: null }, { version: 1, accounts: [], secret: "x" }]) {
    assert.throws(() => validateQuota(value));
  }
  for (const [field, values] of Object.entries({ id: [" ", 3], label: [null, ""], providerInstanceId: [null, "2x", "α", "a.b", "a".repeat(65)], windows: [false, null] })) {
    for (const value of values) {
      const fixture = quota();
      fixture.accounts[0][field] = value;
      assert.throws(() => validateQuota(fixture));
    }
  }
  for (const [field, values] of Object.entries({ id: [""], label: [false], usedPercent: [-1, 100.01, NaN, Infinity, "10"], kind: ["daily"], resetsAt: [null, "never"] })) {
    for (const value of values) {
      const fixture = quota();
      fixture.accounts[0].windows[0][field] = value;
      assert.throws(() => validateQuota(fixture));
    }
  }
  const fixture = quota();
  delete fixture.accounts[0].providerInstanceId;
  delete fixture.accounts[0].windows[0].resetsAt;
  for (const kind of ["session", "weekly", "monthly", "other"]) {
    fixture.accounts[0].windows[0].kind = kind;
    for (const used of [0, 100]) {
      fixture.accounts[0].windows[0].usedPercent = used;
      assert.deepEqual(validateQuota(fixture), fixture);
    }
  }
});

test("UTC reset time checks the calendar and excludes rollover, offsets and redactions", () => {
  for (const value of ["2028-02-29T23:59:59Z", "2026-01-01T00:00:00.123456Z"]) assert.ok(validReset(value));
  for (const value of ["2026-02-29T00:00:00Z", "2026-02-31T12:00:00Z", "2026-01-01T24:00:00Z",
    "2026-01-01T00:00:60Z", "2026-00-01T00:00:00Z", "2026-01-01T00:00:00+00:00", "", null, "2026-01-01"]) assert.ok(!validReset(value));
});

async function serve(t, options) {
  const server = await listenQuota({ ...options, port: 0 });
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.equal(server.address().address, "127.0.0.1");
  return `http://127.0.0.1:${server.address().port}`;
}

test("loopback HTTP, Bearer, exact routes, methods and independent health", async t => {
  let result = quota();
  const host = await serve(t, { source: () => result, managementKey: "fixture-key" });
  const headers = { authorization: "Bearer fixture-key" };
  for (const path of ["/healthz", "/quota.json"]) {
    for (const auth of ["", "Bearer no", "Basic fixture-key"]) assert.equal((await fetch(host + path, { headers: { authorization: auth } })).status, 401);
  }
  assert.equal((await (await fetch(host + "/healthz", { headers })).json()).service, "irisrail");
  assert.deepEqual(await (await fetch(host + "/quota.json", { headers })).json(), result);
  assert.equal((await fetch(host + "/quota.json", { method: "POST", headers })).status, 405);
  const wrong = await fetch(host + "/quota.json/", { redirect: "manual", headers });
  assert.equal(wrong.status, 404);
  assert.equal(wrong.headers.get("location"), null);
  result = { version: 8 };
  assert.equal((await fetch(host + "/quota.json", { headers })).status, 503);
  assert.equal((await fetch(host + "/healthz", { headers })).status, 200);
});

test("quota response limit is exclusive and counts UTF-8 bytes", async t => {
  let result = quota("x");
  const host = await serve(t, { source: () => result });
  const base = Buffer.byteLength(JSON.stringify(result)) - 1;
  result = quota("界" + "x".repeat(quotaLimit - 1 - base - 3));
  const allowed = await fetch(host + "/quota.json");
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.arrayBuffer()).byteLength, quotaLimit - 1);
  result.accounts[0].label += "x";
  assert.equal((await fetch(host + "/quota.json")).status, 503);
});

test("hot state, hot provider, failed file, recovery and source size cap", async t => {
  const dir = await temporary(t);
  const config = join(dir, "config.json"), state = join(dir, "state.json"), plugin = join(dir, "read.mjs");
  const read = fileSource(config);
  await writeFile(config, JSON.stringify({ stateFile: "state.json" }));
  await assert.rejects(read());
  await writeFile(state, JSON.stringify(quota("first")));
  assert.deepEqual(await read(), quota("first"));
  await writeFile(state + ".next", JSON.stringify(quota("second")));
  await rename(state + ".next", state);
  assert.deepEqual(await read(), quota("second"));
  await writeFile(state, Buffer.alloc(quotaLimit));
  await assert.rejects(read(), /1 MiB/);
  await writeFile(config, JSON.stringify({ provider: "read.mjs" }));
  await writeFile(plugin, `export const collect = () => (${JSON.stringify(quota("dynamic"))});`);
  assert.deepEqual(await read(), quota("dynamic"));
  await writeFile(plugin + ".next", `export const collect = () => (${JSON.stringify(quota("fresh"))});`);
  await rename(plugin + ".next", plugin);
  assert.deepEqual(await read(), quota("fresh"));
});

test("plugin HTTP helper rejects redirects before requesting the destination", async t => {
  let followed = false;
  const server = createServer((request, response) => {
    if (request.url === "/next") followed = true;
    response.writeHead(302, { location: "/next" }).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(fetchQuotaJson(`http://127.0.0.1:${server.address().port}/`, { redirect: "follow" }));
  assert.equal(followed, false);
});
