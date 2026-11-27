import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { controlApi, revisions, windowCredentials, windowHeader } from "../src/desktop/control.mjs";
import { listenQuota } from "../src/quota/server.mjs";

test("all five desktop POST routes reject invalid Host, Origin and window credentials before any operation", async t => {
  let time = 0;
  const keys = windowCredentials({ now: () => time, ttl: 10 });
  const expired = keys.issue("old");
  time = 10;
  const rotated = keys.issue("reloaded");
  keys.issue("reloaded");
  const active = keys.issue("current"), closed = keys.issue("closed");
  keys.revoke("closed");
  const calls = [];
  const controller = controlApi({ keys, revision: revisions(), status: () => ({ daemon: "ready" }),
    session: { pair: () => { calls.push("pair"); return "a"; }, view: () => { calls.push("view"); return {}; },
      command: () => { calls.push("command"); return { ok: true }; },
      refreshQuota: () => { calls.push("refresh-quota"); return {}; } },
    sources: { forWindow: () => [], set: () => { calls.push("source"); } } });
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
  for (const route of routes) assert.equal((await request(`/v1/${route}`, "POST", valid, "{}")).status, 200, route);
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
