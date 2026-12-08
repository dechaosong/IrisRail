import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { controlApi, revisions, windowCredentials, windowHeader } from "../src/desktop/control.mjs";
import { listenQuota } from "../src/quota/server.mjs";
import { desktopClient } from "../src/runtime/desktop-client.js";
import { next } from "./fixtures.mjs";

test("all five desktop POST routes reject invalid Host, Origin and window credentials before any operation", async t => {
  let time = 0;
  const keys = windowCredentials({ now: () => time });
  const expired = keys.issue("old");
  time = 90000;
  const rotated = keys.issue("reloaded");
  keys.confirm(keys.issue("reloaded"));
  time += 15000;
  const active = keys.issue("current"), closed = keys.issue("closed");
  keys.revoke("closed");
  const calls = [];
  const controller = controlApi({ keys, revision: revisions(), status: () => ({ daemon: "ready" }),
    session: { pair: () => { calls.push("pair"); return "a"; }, view: () => { calls.push("view"); return {}; },
      command: () => { calls.push("command"); return { ok: true }; },
      refreshQuota: () => { calls.push("refresh-quota"); return {}; } },
    sources: { forWindow: () => [], remove: () => { calls.push("source"); } } });
  const server = await listenQuota({ port: 0, controller });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port, host = `127.0.0.1:${port}`;
  function request(path, method, headers, body) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: "127.0.0.1", port, path, method, headers }, response => {
        let text = "";
        response.setEncoding("utf8").on("data", part => { text += part; });
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: text && JSON.parse(text) }));
      });
      req.on("error", reject); req.end(body);
    });
  }
  const origin = "t3code://app", valid = { host, origin, [windowHeader]: active, "content-type": "application/json" };
  const invalid = [
    [{ host: `localhost:${port}` }, 403, "host"], [{ host: "127.0.0.1:1" }, 403, "host"],
    [{ origin: "t3code://other" }, 403, "origin"], [{ origin: "https://app.t3.codes" }, 403, "origin"], [{ origin: `http://${host}` }, 403, "origin"],
    [{ origin: "https://site.example" }, 403, "origin"], [{ origin: "null" }, 403, "origin"],
    [{ origin: "" }, 403, "origin"], [{ origin: undefined, [windowHeader]: undefined }, 401, "window"], [{ [windowHeader]: undefined }, 401, "window"],
    [{ [windowHeader]: "unrecognized" }, 401, "window"], [{ [windowHeader]: closed }, 401, "window"],
    [{ [windowHeader]: rotated }, 401, "window"], [{ [windowHeader]: expired }, 401, "window"]
  ];
  const routes = ["pair", "view", "command", "source", "refresh-quota"];
  for (const route of routes) {
    for (const [patch, status, error] of invalid) {
      const headers = Object.fromEntries(Object.entries({ ...valid, ...patch }).filter(([, value]) => value !== undefined));
      const reply = await request(`/v1/${route}`, "POST", headers, "{}");
      assert.deepEqual([reply.status, reply.body.error], [status, error], route);
      if (error === "origin" || error === "host") assert.equal(reply.headers["access-control-allow-origin"], undefined);
    }
    assert.equal((await request(`/v1/${route}`, "POST", { ...valid, "content-type": "text/plain" }, "{}")).status, 415);
    assert.equal((await request(`/v1/${route}`, "GET", valid)).status, 405);
  }
  for (const [body, status] of [["{", 400], ["null", 400], ["[]", 400], [" ".repeat(8193), 413]]) {
    assert.equal((await request("/v1/pair", "POST", valid, body)).status, status);
  }
  const preflight = { origin, "access-control-request-method": "POST", "access-control-request-headers": `Content-Type, ${windowHeader}` };
  const accepted = await request("/v1/pair", "OPTIONS", preflight);
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers["access-control-allow-origin"], origin);
  for (const patch of [{ origin: "https://site.example" }, { "access-control-request-method": "GET" },
    { "access-control-request-headers": "content-type" }, { "access-control-request-headers": `${windowHeader}, unrelated` }]) {
    assert.equal((await request("/v1/pair", "OPTIONS", { ...preflight, ...patch })).status, 403);
  }
  assert.deepEqual(calls, []);
  for (const body of [{}, { url: "https://meter.example" }, { retry: true, url: "" }]) {
    const reply = await request("/v1/source", "POST", valid, JSON.stringify(body));
    assert.deepEqual([reply.status, reply.body.error], [400, "invalid_source"]);
  }
  for (const route of routes) assert.equal((await request(`/v1/${route}`, "POST", valid, route === "source" ? '{"url":""}' : "{}")).status, 200, route);
  assert.deepEqual(calls, routes);
});

test("a window expiring during a JSON body cannot dispatch the command", async () => {
  let time = 0;
  const keys = windowCredentials({ now: () => time, ttl: 10 });
  const headers = { origin: "t3code://app", [windowHeader]: keys.issue("main"), "content-type": "application/json" };
  const request = Object.assign(Readable.from((async function* () {
    yield Buffer.from("{"); time = 10; yield Buffer.from("}");
  })()), { method: "POST", url: "/v1/command", headers });
  const results = [];
  const controller = controlApi({ keys, session: { command: () => assert.fail("expired window dispatched a command") } });
  await controller(request, { setHeader() {} }, (status, body) => results.push([status, JSON.parse(body)]));
  assert.deepEqual(results, [[401, { error: "window" }]]);
});

test("revision waits wake all windows on changes and release disconnected listeners", async () => {
  const revision = revisions(), first = new EventEmitter(), second = new EventEmitter();
  const waiting = [revision.wait(0, first), revision.wait(0, second)];
  first.emit("close");
  await waiting[0];
  assert.equal(second.listenerCount("close"), 1);
  revision.change();
  await waiting[1];
  assert.equal(revision.value(), 1);
  assert.equal(first.listenerCount("close") + second.listenerCount("close"), 0);
  await revision.wait(0, first);
  assert.equal(first.listenerCount("close"), 0);
});

test("rotation overlaps admissions, while revocation wakes pending old and new reads", async () => {
  const keys = windowCredentials(), revision = revisions();
  const gate = Promise.withResolvers(), viewing = Promise.withResolvers();
  const api = controlApi({ keys, revision, status: () => ({ revision: revision.value() }),
    session: { view() { viewing.resolve(); return gate.promise; } }, sources: { forWindow: () => [] } });
  function call(path, key, body) {
    const request = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      method: body ? "POST" : "GET", url: path,
      headers: { [windowHeader]: key, "content-type": "application/json" }
    });
    const response = Object.assign(new EventEmitter(), { setHeader() {} });
    const result = api(request, response, (status, text) => [status, JSON.parse(text)]);
    return { response, result };
  }
  const first = keys.issue("main");
  const poll = call("/v1/changes?after=0", first);
  const view = call("/v1/view", first, "{}");
  await viewing.promise;
  const second = keys.issue("main");
  keys.confirm(second);
  assert.deepEqual(await call("/v1/status", first).result, [200, { revision: 0 }]);
  revision.change();
  assert.deepEqual(await poll.result, [200, { revision: 1 }]);
  gate.resolve({ shell: {} });
  assert.deepEqual(await view.result, [200, { shell: {} }]);

  const retired = call("/v1/changes?after=1", second);
  const third = keys.issue("main");
  keys.confirm(third);
  const active = call("/v1/changes?after=1", third);
  assert.equal(active.response.listenerCount("close"), 1);
  keys.revoke("main");
  for (const request of [retired, active]) {
    assert.deepEqual(await request.result, [401, { error: "window" }]);
    assert.equal(request.response.listenerCount("close"), 0);
  }
  const fourth = keys.issue("main");
  const cleared = call("/v1/changes?after=1", fourth);
  keys.clear();
  assert.equal((await cleared.result)[0], 401);
});

test("revocation interrupts a view that has already entered but has not finished reading", async () => {
  const keys = windowCredentials(), reading = Promise.withResolvers(), entered = Promise.withResolvers();
  const req = Object.assign(Readable.from([Buffer.from("{}")]), {
    method: "POST", url: "/v1/view", headers: { [windowHeader]: keys.issue("main"), "content-type": "application/json" }
  });
  const api = controlApi({ keys, session: { view() { entered.resolve(); return reading.promise; } }, sources: { forWindow: () => [] } });
  const pending = api(req, { setHeader() {} }, (status, body) => [status, JSON.parse(body)]);
  await entered.promise;
  keys.issue("main");
  keys.revoke("main");
  assert.deepEqual(await pending, [401, { error: "window" }]);
  reading.resolve({ shell: {} });
});

test("rotation does not extend the original expiry of admitted requests", () => {
  let time = 0;
  const keys = windowCredentials({ now: () => time, ttl: 10 });
  const first = keys.issue("main"), admitted = keys.admit(first);
  time = 5;
  const fresh = keys.issue("main");
  keys.confirm(fresh);
  assert.equal(keys.valid(first), true);
  assert.equal(admitted.valid(), true);
  time = 10;
  assert.equal(admitted.signal.aborted, false);
  assert.equal(admitted.valid(), false);
  assert.equal(keys.valid(fresh), true);
});

test("desktop monitor uses initial status and immediately retries rotated reads without announcing offline", async t => {
  const calls = [], updates = [];
  const page = { location: { protocol: "t3code:" }, setTimeout, clearTimeout,
    fetch(url, { method, headers, body, signal }) {
      const response = Promise.withResolvers();
      calls.push({ path: new URL(url).pathname, method, key: headers[windowHeader], body, signal, ...response });
      return response.promise;
    } };
  const client = desktopClient(page, () => updates.push(client.status()));
  t.after(client.close);
  const receive = page[Symbol.for("irisrail.desktop.v2")], endpoint = "http://127.0.0.1:32100";
  const status = { daemon: "ready", desktop: "connected", connection: "connected", environmentId: "a", connectionGeneration: "g", revision: 5 };
  receive(endpoint, "first", status);
  assert.deepEqual(client.status(), status);
  assert.equal(calls[0].path, "/v1/changes");
  const view = client.connection("a").view({ environmentId: "a" });
  const account = { environmentId: "a", instanceId: "demo_secondary" };
  const quota = client.request("refresh-quota", account).catch(error => ({ error: error.status }));
  const command = client.request("command", { environmentId: "a" });
  const rejected = assert.rejects(command, { status: 401 });
  receive(endpoint, "second", { ...status, revision: 6 });
  assert.equal(calls[0].signal.aborted, true, "a long poll does not linger past the old credential's grace period");
  for (const request of calls.slice()) request.resolve(new Response(null, { status: 401 }));
  await next();
  const repeated = calls.slice(4).sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(repeated.map(({ path, method, key }) => [path, method, key]),
    [["/v1/changes", "GET", "second"], ["/v1/refresh-quota", "POST", "second"], ["/v1/view", "POST", "second"]]);
  assert.deepEqual(JSON.parse(repeated[1].body), account);
  repeated[0].resolve(Response.json(status));
  repeated[1].resolve(Response.json({ ...account, status: "ready" }));
  repeated[2].resolve(Response.json({ shell: {} }));
  await rejected;
  assert.deepEqual(await view, { shell: {} });
  assert.deepEqual(await quota, { ...account, status: "ready" });
  await next();
  assert.equal(client.status().revision, 6);
  calls[7].resolve(new Response(null, { status: 401 }));
  await next();
  assert.equal(client.status().connection, "connected");
  receive(endpoint, "third", { ...status, revision: 7 });
  await next();
  assert.equal(calls[8].key, "third");
  calls[8].resolve(Response.json({ ...status, connectionGeneration: "new-daemon", revision: 0 }));
  await next();
  assert.equal(client.status().connectionGeneration, "new-daemon");
  assert.ok(updates.every(state => state.daemon === "ready" && state.connection === "connected"));
});

test("old window keys keep their original TTL until delivery is confirmed, then overlap for fifteen seconds", () => {
  let now = 100;
  const keys = windowCredentials({ now: () => now });
  const old = keys.issue("a"), oldAdmission = keys.admit(old);
  const separate = keys.issue("b");
  now += 40000;
  const fresh = keys.issue("a"), freshAdmission = keys.admit(fresh);
  now += 19400;
  assert.ok(keys.valid(old) && oldAdmission.valid());
  assert.ok(keys.confirm(fresh));
  assert.equal(oldAdmission.signal, freshAdmission.signal);
  now += 14999;
  assert.ok(keys.valid(old));
  now++;
  assert.equal(keys.admit(old), null);
  assert.equal(oldAdmission.valid(), false);
  assert.equal(freshAdmission.signal.aborted, false);
  keys.revoke("a");
  assert.equal(freshAdmission.signal.aborted, true);
  assert.equal(keys.confirm(fresh), false);
  assert.ok(keys.valid(separate));
  keys.clear();
  assert.equal(keys.valid(separate), false);
});

test("wake cancels a pending long poll and coalesces callers into one status probe", async t => {
  const paths = [], updates = [], ready = { daemon: "ready", connection: "disconnected", revision: 1 };
  const page = { location: { protocol: "t3code:" }, setTimeout, clearTimeout, fetch(url, { signal }) {
    const path = new URL(url).pathname;
    paths.push(path);
    if (path.endsWith("/status")) return Promise.resolve(Response.json(ready));
    return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } };
  const client = desktopClient(page, () => updates.push(client.status()));
  t.after(client.close);
  page[Symbol.for("irisrail.desktop.v2")]("http://127.0.0.1:32100", "key", { ...ready, connection: "connecting" });
  const first = client.wake(), second = client.wake();
  assert.equal(first, second);
  assert.deepEqual(await first, ready);
  assert.deepEqual(paths, ["/v1/changes", "/v1/status", "/v1/changes"]);
  assert.deepEqual(updates.map(state => state.connection), ["connecting", "disconnected"]);
});

test("a rejected background poll requests window renewal before any user input", async t => {
  let renewals = 0;
  const reads = [];
  const page = { location: { protocol: "t3code:" }, setTimeout, clearTimeout,
    irisrailRenewWindow() { renewals++; },
    async fetch(url) {
      reads.push(new URL(url).pathname);
      return new Response(null, { status: 401 });
    } };
  const client = desktopClient(page, () => {});
  t.after(client.close);
  page[Symbol.for("irisrail.desktop.v2")]("http://127.0.0.1:32100", "first",
    { daemon: "ready", connection: "connected", environmentId: "a", revision: 1 });
  await next();
  assert.deepEqual(reads, ["/v1/changes"]);
  assert.equal(renewals, 1);
  assert.equal(client.connection("a"), null);
});

test("a command rejected by the window waits for a different credential and a successful status probe", async t => {
  const status = { daemon: "ready", connection: "connected", environmentId: "a", connectionGeneration: "g", revision: 4 };
  const statusReply = Promise.withResolvers(), checking = Promise.withResolvers();
  let wakeups = 0, updates = 0;
  const page = { location: { protocol: "t3code:" }, setTimeout, clearTimeout,
    irisrailRenewWindow() { wakeups++; },
    async fetch(url, { headers, signal }) {
      const path = new URL(url).pathname;
      if (path.endsWith("/command")) return Response.json({ error: "window" }, { status: 401 });
      if (path.endsWith("/status")) {
        assert.equal(headers[windowHeader], "second");
        checking.resolve();
        return statusReply.promise;
      }
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    } };
  const client = desktopClient(page, () => { updates++; });
  t.after(client.close);
  const receive = credential => page[Symbol.for("irisrail.desktop.v2")]("http://127.0.0.1:32100", credential, status);
  receive("first");
  await assert.rejects(client.connection("a").dispatch({ commandId: "test-id" }), { status: 401 });
  assert.equal(wakeups, 1);
  await Promise.all([client.wake(), client.wake()]);
  assert.equal(wakeups, 1);
  receive("first");
  assert.equal(client.connection("a"), null);
  receive("second");
  await checking.promise;
  assert.equal(client.connection("a"), null);
  const before = updates;
  statusReply.resolve(Response.json(status));
  await next();
  assert.ok(client.connection("a"));
  assert.equal(updates, before + 1, "matching status revisions still wake the pending action");
});
