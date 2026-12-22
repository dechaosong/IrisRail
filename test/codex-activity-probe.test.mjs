import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { accountKey, codexActivityProbe } from "../src/desktop/quota-probes.mjs";
import { temporary } from "./fixtures.mjs";

const account = { type: "chatgpt", email: " Fixture@example.invalid " };
const expectedAccount = accountKey("fixture@example.invalid");
const workspaceId = "workspace-a";
const bucket = { startDate: "2026-12-21", tokens: 12345 };
const ready = { status: "ready", days: [{ day: bucket.startDate, tokens: bucket.tokens }] };
const login = ["initialize", "initialized", "account/read"];
const limits = "account/rateLimits/read", usage = "account/usage/read";

async function fixture(t, options = {}) {
  const home = await temporary(t), binary = join(home, "codex"), log = join(home, "requests");
  const replies = { "initialize": {}, "account/read": { account }, [limits]: { accountId: workspaceId },
    [usage]: { dailyUsageBuckets: [bucket] }, ...options };
  await writeFile(log, "");
  await writeFile(binary, `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const assert = require("node:assert/strict");
assert.deepEqual(process.argv.slice(2), ["app-server"]);
assert.equal(process.env.CODEX_HOME, ${JSON.stringify(home)});
assert.equal(process.env.IRISRAIL_ACTIVITY_TEST_ONLY, undefined);
const replies = ${JSON.stringify(replies)};
const send = packet => console.log(JSON.stringify(packet));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const request = JSON.parse(line), { id, method } = request;
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, request }) + "\\n");
  if (method === "initialized") return;
  const result = replies[method];
  if (result === "hang") return setInterval(() => {}, 60000);
  if (result === "malformed") return console.log("{");
  if (result === "switch") send({ method: "account/updated", params: {} });
  if (result?.error) return send({ id, error: result.error });
  send({ id, result: result === "switch" ? { dailyUsageBuckets: [${JSON.stringify(bucket)}] } : result });
});
`, { mode: 0o700 });
  const records = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line));
  return {
    probe: options => codexActivityProbe({ binary, home, toolsDir: home, expectedAccount, ...options }),
    records,
    methods: async () => (await records()).map(({ request }) => request.method)
  };
}

test("one isolated app-server verifies the email and reads usage without params or extra limits", async t => {
  const cli = await fixture(t);
  process.env.IRISRAIL_ACTIVITY_TEST_ONLY = "discard";
  try { assert.deepEqual(await cli.probe({ workspaceId: null }), ready); }
  finally { delete process.env.IRISRAIL_ACTIVITY_TEST_ONLY; }
  const records = await cli.records();
  assert.equal(new Set(records.map(row => row.pid)).size, 1);
  assert.deepEqual(await cli.methods(), [...login, usage]);
  const [init, initialized, read, query] = records.map(row => row.request);
  assert.equal(init.params.capabilities.experimentalApi, true);
  assert.deepEqual(initialized, { method: "initialized" });
  assert.deepEqual(read.params, { refreshToken: false });
  assert.deepEqual(Object.keys(query).sort(), ["id", "method"]);
});

test("workspace proof uses accountId directly or falls back to rate limits in the same process", async t => {
  for (const identity of [{ account: { ...account, accountId: workspaceId } }, { account, accountId: workspaceId }, { account }]) {
    const cli = await fixture(t, { "account/read": identity });
    assert.deepEqual(await cli.probe({ workspaceId }), ready);
    const direct = identity.accountId || identity.account.accountId;
    assert.deepEqual(await cli.methods(), direct ? [...login, usage] : [...login, limits, usage]);
    assert.equal(new Set((await cli.records()).map(row => row.pid)).size, 1);
  }
});

test("missing or mismatched account and workspace never send a usage request", async t => {
  const cli = await fixture(t);
  assert.deepEqual(await cli.probe({ expectedAccount: null }), { status: "mismatch" });
  assert.deepEqual(await cli.methods(), []);
  for (const identity of [null, { type: "apiKey" }, { type: "chatgpt" }, { ...account, email: "other@example.invalid" },
    { ...account, accountId: "workspace-b" }]) {
    const other = await fixture(t, { "account/read": { account: identity } });
    assert.deepEqual(await other.probe({ workspaceId }), { status: "mismatch" });
    assert.deepEqual(await other.methods(), login);
  }
  for (const response of [{ accountId: "workspace-b" }, {}, { accountId: null }]) {
    const other = await fixture(t, { [limits]: response });
    assert.deepEqual(await other.probe({ workspaceId }), { status: "mismatch" });
    assert.deepEqual(await other.methods(), [...login, limits]);
  }
});

test("concurrent probes cannot use the other login's workspace verification", async t => {
  const first = await fixture(t), second = await fixture(t, { [limits]: { accountId: "workspace-b" } });
  assert.deepEqual(await Promise.all([first.probe({ workspaceId }), second.probe({ workspaceId })]),
    [ready, { status: "mismatch" }]);
  assert.deepEqual(await first.methods(), [...login, limits, usage]);
  assert.deepEqual(await second.methods(), [...login, limits]);
});

test("an account change during a read invalidates the response", async t => {
  for (const response of ["switch", { accountId: "workspace-b", dailyUsageBuckets: [bucket] }]) {
    const cli = await fixture(t, { [usage]: response });
    assert.deepEqual(await cli.probe({ workspaceId }), { status: "mismatch" });
  }
});

test("only real, distinct days in the latest 90 calendar days survive, without filling gaps or exposing thread data", async t => {
  const cli = await fixture(t, { [usage]: {
    summary: { tokens: 99 }, threadUsage: [{ title: "Please sign in", email: account.email }],
    dailyUsageBuckets: [
      { startDate: "2024-03-01", tokens: Number.MAX_SAFE_INTEGER, title: "private" },
      { startDate: "2023-12-03", tokens: 0 }, { startDate: "2023-12-03", tokens: 0 },
      { startDate: "2023-12-02", tokens: 42 }, { startDate: "2024-02-29", tokens: 8 },
      { startDate: "2024-02-30", tokens: 99 }, { startDate: "2024-2-01", tokens: 1 }, null,
      ...[-1, 1.1, "5", null, true, Number.MAX_SAFE_INTEGER + 1].map(tokens => ({ ...bucket, tokens }))
    ]
  } });
  assert.deepEqual(await cli.probe(), { status: "ready", days: [
    { day: "2023-12-03", tokens: 0 }, { day: "2024-02-29", tokens: 8 }, { day: "2024-03-01", tokens: Number.MAX_SAFE_INTEGER }
  ] });
});

test("unsupported methods, empty or ambiguous data and errors return only a status", async t => {
  for (const response of [{ error: { code: -32601, message: account.email } },
    { error: { code: -32600, message: "unknown variant account/usage/read" } }]) {
    const cli = await fixture(t, { [usage]: response });
    assert.deepEqual(await cli.probe(), { status: "unsupported" });
  }
  for (const response of ["malformed", { error: { code: -32000, message: account.email } },
    { summary: { tokens: 10 } }, { dailyUsageBuckets: [] }, { dailyUsageBuckets: [bucket, { ...bucket, tokens: 7 }] }]) {
    const cli = await fixture(t, { [usage]: response });
    assert.deepEqual(await cli.probe(), { status: "unavailable" });
  }
});

test("pre-cancelled probes never start a CLI", async t => {
  const cli = await fixture(t);
  assert.deepEqual(await cli.probe({ signal: AbortSignal.abort() }), { status: "unavailable" });
  assert.deepEqual(await cli.methods(), []);
});

for (const reason of ["abort", "timeout"]) {
  test(`a hanging usage read is reaped on ${reason}`, { timeout: 5000 }, async t => {
    const cli = await fixture(t, { [usage]: "hang" });
    const controller = new AbortController();
    if (reason === "timeout") t.mock.timers.enable({ apis: ["setTimeout"] });
    t.after(() => controller.abort());
    const pending = cli.probe({ signal: controller.signal });
    for (let i = 0; i < 300 && !(await cli.methods()).includes(usage); i++) await delay(10);
    assert.deepEqual(await cli.methods(), [...login, usage]);
    if (reason === "abort") controller.abort();
    else t.mock.timers.tick(12000);
    assert.deepEqual(await pending, { status: "unavailable" });
    const { pid, request } = (await cli.records()).at(-1);
    assert.equal(request.method, usage);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });
}
