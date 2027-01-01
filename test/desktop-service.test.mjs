import { version as pluginVersion } from "../src/version.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { localRequest, startDaemon } from "../src/desktop/daemon.mjs";
import { dockIdentity, guiEnv, launch, launchAgent, parseAppProcesses, processIdentity, relaunch } from "../src/desktop/macos.mjs";
import { windowHeader } from "../src/desktop/control.mjs";
import { createSession, parseLocalPair, scopes } from "../src/desktop/session.mjs";
import { accountKey } from "../src/desktop/quota-probes.mjs";
import { accountOverview, subscriptionView } from "../src/adapters/metrics.mjs";
import { replySnapshot } from "./reply-usage-fixture.mjs";
import { bounded, next, quota, sample, shell, temporary } from "./fixtures.mjs";

const origin = "http://127.0.0.1:31234";
const pairOutput = `Pairing URL: ${origin}/pair#token=fixture-bootstrap\n`;

function environment(t, providers = [{ instanceId: "demo-primary" }]) {
  const descriptor = { environmentId: "a", orchestrationProtocolVersion: 2 };
  const grant = { token_type: "Bearer", access_token: "fixture-access", expires_in: 900,
    scope: "orchestration:read orchestration:operate diagnostics:read" };
  const store = { value: null, get() { return this.value; }, set(value) { this.value = structuredClone(value); } };
  const runPair = t.mock.fn(async () => pairOutput);
  const requests = [], frames = [];
  let peer, ticketStatus = 200, dispatchFailure;
  const fetcher = async (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    requests.push(url.pathname);
    if (url.pathname === "/.well-known/t3/environment") return Response.json(descriptor);
    if (url.pathname === "/oauth/token") {
      assert.equal(options.method, "POST");
      assert.equal(options.body.get("subject_token"), "fixture-bootstrap");
      assert.equal(options.body.get("scope"), "orchestration:read orchestration:operate diagnostics:read");
      return Response.json(grant);
    }
    assert.equal(options.headers.Authorization, `Bearer ${grant.access_token}`);
    assert.equal(options.headers["x-t3-orchestration-protocol"], "2");
    if (url.pathname === "/api/auth/websocket-ticket") return Response.json({ ticket: "fixture-ticket" }, { status: ticketStatus });
    if (url.pathname === "/api/orchestration/shell") return Response.json(shell());
    if (url.pathname === "/api/orchestration/threads/thread%3A1/bounded") {
      assert.equal(url.search, "?deferWork=1");
      return Response.json(bounded());
    }
    assert.fail(`unexpected fixture path ${url.pathname}`);
  };
  class Socket {
    constructor(address) {
      peer = this;
      const url = new URL(address);
      assert.equal(url.origin, origin.replace("http:", "ws:"));
      assert.equal(url.pathname, "/ws");
      assert.equal(url.searchParams.get("wsTicket"), "fixture-ticket");
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(text) {
      const frame = JSON.parse(text);
      if (frame._tag === "Ack") return;
      frames.push(frame);
      if (frame.tag === "orchestration.subscribeShell") {
        assert.deepEqual(frame.payload, { requestCompletionMarker: true });
        return;
      }
      const subscription = frame.tag === "subscribeServerConfig";
      if (subscription) assert.deepEqual(frame.payload, { usageLimitSources: true });
      else assert.equal(frame.tag, "orchestration.dispatchCommand");
      const reply = subscription ? { _tag: "Chunk", values: [{ type: "snapshot", config: { providers } }] } :
        { _tag: "Exit", exit: dispatchFailure ? { _tag: "Failure", cause: [{ _tag: "Fail", error: dispatchFailure }] } : { _tag: "Success", value: {} } };
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ requestId: frame.id, ...reply }) }));
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  let time = 0;
  const unexpectedProbe = () => assert.fail("unexpected provider probe");
  function send(target, tag, reply) {
    const subscription = frames.findLast(frame => frame.tag === tag);
    target.onmessage({ data: JSON.stringify({ requestId: subscription.id, ...reply }) });
  }
  return { options: { store, runPair, fetcher, Socket, now: () => time, settingsReader: async () => ({}),
    codexProbe: unexpectedProbe, antigravityProbe: unexpectedProbe }, descriptor, grant, store, runPair, requests, frames,
    advance: ms => { time += ms; },
    rejectDispatch: error => { dispatchFailure = error; },
    rejectTickets: status => { ticketStatus = status; },
    disconnect() { const old = peer; peer.close(); return old; },
    shell(...values) { send(peer, "orchestration.subscribeShell", { _tag: "Chunk", values }); },
    oldShell(old, ...values) { send(old, "orchestration.subscribeShell", { _tag: "Chunk", values }); },
    update(event) {
      send(peer, "subscribeServerConfig", { _tag: "Chunk", values: [event] });
    } };
}

test("concurrent session pair calls share one official exchange and keep commands scoped to the environment", async t => {
  const env = environment(t), gate = Promise.withResolvers();
  env.runPair.mock.mockImplementation(() => gate.promise);
  const session = createSession(env.options);
  t.after(session.close);
  const same = [session.pair(), session.pair("a")], different = assert.rejects(session.pair("other"), /不匹配/);
  assert.equal(env.runPair.mock.callCount(), 1);
  gate.resolve(pairOutput);
  assert.deepEqual(await Promise.all(same), ["a", "a"]);
  await different;
  await next();
  assert.equal(session.status().connection, "connected");
  assert.equal(session.status().environmentId, "a");
  assert.ok(session.status().connectionGeneration);
  assert.equal(await session.pair("a"), "a");
  assert.equal(env.requests.filter(path => path === "/oauth/token").length, 1);
  assert.equal(env.runPair.mock.callCount(), 1);
  const ref = { environmentId: "a", threadId: "thread:1" };
  const [first, second] = await Promise.all([session.view(ref), session.view(ref)]);
  assert.deepEqual(first, second);
  assert.equal(first.shell.threads[0].id, ref.threadId);
  assert.equal(first.detail, undefined);
  const details = await Promise.all([session.view({ ...ref, detailOnly: true }), session.view({ ...ref, detailOnly: true })]);
  assert.deepEqual(details[0], details[1]);
  assert.equal(details[0].detail.providerInstanceId, "demo-primary");
  assert.equal(env.requests.filter(path => path.endsWith("/bounded")).length, 1);
  assert.equal(env.requests.filter(path => path === "/api/orchestration/shell").length, 1);
  const command = { type: "thread.pin", threadId: ref.threadId, commandId: "fixture-command" };
  await assert.rejects(session.command({ environmentId: "other", command }), /本机环境/);
  await assert.rejects(session.view({ ...ref, environmentId: "other" }), /本机环境/);
  assert.deepEqual(await session.command({ environmentId: "a", command }), { ok: true });
  assert.deepEqual(env.frames.filter(frame => frame.tag === "orchestration.dispatchCommand").map(frame => frame.payload), [command]);
  await session.view(ref);
  assert.equal(env.requests.filter(path => path === "/api/orchestration/shell").length, 2);
  env.advance(900000);
  await assert.rejects(session.command({ environmentId: "a", command }), /本机环境/);
  const restarted = createSession(env.options);
  t.after(restarted.close);
  const count = env.requests.length;
  await restarted.restore();
  assert.deepEqual(restarted.status(), { connection: "reconnect", environmentId: null });
  assert.equal(env.requests.length, count);
});

test("desktop reply history returns only the selected environment’s compact receipt", async t => {
  const env = environment(t), snapshot = replySnapshot();
  let reads = 0;
  const session = createSession({ ...env.options, fetcher(url, options) {
    if (url.pathname !== "/api/orchestration/threads/main") return env.options.fetcher(url, options);
    reads++;
    return Response.json(snapshot);
  } });
  t.after(session.close);
  await session.pair("a");
  const request = { environmentId: "a", threadId: "main", summary: "reply-usage" };
  await assert.rejects(session.history({ ...request, environmentId: "other" }), /所属/);
  assert.equal(reads, 0);
  assert.deepEqual(await session.history(request), [{ messageId: "answer", runId: "run-main", status: "complete", calls: 1,
    missing: 0, input: 10000, cached: 6400, output: 4200, total: 14200, durationMs: 52000 }]);
  assert.equal(reads, 1);
});

test("desktop collaboration scopes parent receipts and child messages before returning them", async t => {
  const { collaborationFixture } = await import("./collaboration-history-fixture.mjs");
  const env = environment(t), { histories } = collaborationFixture();
  const session = createSession({ ...env.options, fetcher(url, options) {
    const id = url.pathname.split("/").at(-1);
    return histories.has(id) ? Response.json(histories.get(id)) : env.options.fetcher(url, options);
  } });
  t.after(session.close);
  await session.pair("a");
  const parent = await session.history({ environmentId: "a", threadId: "main", summary: "collaboration-record" });
  assert.equal(parent.rounds[0].tasks.length, 11);
  const request = { environmentId: "a", threadId: "member-1", summary: "collaboration-inbox",
    collaboration: { parentId: "main", senders: ["main"], taskIds: ["member-1-2"] } };
  await assert.rejects(session.history({ ...request, environmentId: "other" }), /所属/);
  const inbox = await session.history(request);
  assert.deepEqual(inbox.events.map(e => e.kind), ["request", "supplement"]);
  assert.doesNotMatch(JSON.stringify(inbox), /写明例外|复核数据范围/);
});

test("turning off the plugin cancels a pairing queued behind restoration or the pairing helper", async t => {
  for (const waitingFor of ["restoration", "helper"]) {
    const env = environment(t), gate = Promise.withResolvers();
    if (waitingFor === "restoration") env.store.get = () => gate.promise;
    else env.runPair.mock.mockImplementationOnce(() => gate.promise);
    const session = createSession(env.options);
    t.after(session.close);
    if (waitingFor === "restoration") void session.restore();
    const pending = session.pair("a");
    await session.close();
    gate.resolve(waitingFor === "restoration" ? null : pairOutput);
    await assert.rejects(pending, /已停用/);
    assert.equal(env.runPair.mock.callCount(), waitingFor === "restoration" ? 0 : 1);
    assert.equal(env.requests.length, 0);
    assert.equal(session.status().connection, "disconnected");
    await session.resume();
    assert.equal(await session.pair("a"), "a");
  }
  const env = environment(t), previous = Promise.withResolvers();
  env.runPair.mock.mockImplementationOnce(() => previous.promise);
  const session = createSession(env.options);
  t.after(session.close);
  const cancelled = assert.rejects(session.pair("a"), /已停用/);
  await session.close();
  await session.resume();
  const current = session.pair("a");
  previous.resolve(pairOutput);
  await cancelled;
  assert.equal(await current, "a");
  assert.equal(env.requests.filter(path => path === "/oauth/token").length, 1);
});

test("paired forks preserve optional titles, use the latest stable checkpoint and stay in the source environment", async t => {
  const env = environment(t), session = createSession(env.options);
  t.after(session.close);
  await session.pair("a");
  const branch = { type: "thread.fork", commandId: "fixture-branch", sourceThreadId: "thread:1", targetThreadId: "branch",
    createdBy: "user", creationSource: "web", sourcePoint: { type: "latest_stable" } };
  const titled = { ...branch, commandId: "fixture-titled", targetThreadId: "named-branch", title: "Alternative plan" };
  await assert.rejects(session.command({ environmentId: "foreign", command: branch }), /本机环境/);
  for (const options of [{ sideChat: true }, { sideChat: false }, { title: 42 }]) {
    await assert.rejects(session.command({ environmentId: "a", command: { ...titled, ...options } }), /无效的聊天分支参数/);
  }
  const requestedRun = { ...branch, sourcePoint: { type: "run", runId: "ongoing" } };
  assert.deepEqual(await session.command({ environmentId: "a", command: requestedRun }), { ok: true });
  assert.deepEqual(await session.command({ environmentId: "a", command: { ...titled } }), { ok: true });
  assert.deepEqual(env.frames.filter(frame => frame.tag === "orchestration.dispatchCommand").map(frame => frame.payload), [branch, titled]);
  env.rejectDispatch({ _tag: "OrchestrationV2DispatchCommandError", commandType: "thread.fork",
    message: "No stable source run was found for fork source latest_stable." });
  const nextBranch = { ...branch, commandId: "fixture-no-checkpoint", targetThreadId: "next-branch" };
  await assert.rejects(session.command({ environmentId: "a", command: nextBranch }), { code: "fork_no_checkpoint" });
  env.rejectDispatch({ _tag: "OrchestrationV2DispatchCommandError", commandType: "thread.fork", message: "refused" });
  await assert.rejects(session.command({ environmentId: "a", command: nextBranch }), { code: "fork_rejected" });
});

test("pair accepts loopback bootstrap URLs and checks identity, protocol, scopes and expiry before saving", async t => {
  for (const host of ["localhost:1234", "127.0.0.1:1234", "[::1]:1234"]) {
    assert.deepEqual(parseLocalPair(`Pairing URL: http://${host}/pair#token=fixture`), { origin: `http://${host}`, code: "fixture" });
  }
  assert.deepEqual(
    parseLocalPair("Pairing with Demo Host (http://127.0.0.1:3773).\n\nPairing URL: http://192.0.2.15:3773/pair#token=lan-fixture\n"),
    { origin: "http://127.0.0.1:3773", code: "lan-fixture" }
  );
  assert.throws(() => parseLocalPair("Pairing with Demo Host (http://127.0.0.1:9999).\nPairing URL: http://192.0.2.15:3773/pair#token=lan-fixture\n"));
  for (const url of ["https://site.example/pair#token=test", "file:///pair#token=test", `${origin}/pair`, `${origin}/pair?token=test`,
    `${origin}/other#token=test`, "http://user@localhost/pair#token=test"]) assert.throws(() => parseLocalPair(`Pairing URL: ${url}`));
  for (const [field, value] of [["environmentId", "other"], ["orchestrationProtocolVersion", 1], ["token_type", "Other"],
    ["access_token", ""], ["scope", scopes.slice(0, 2).join(" ")], ["scope", `${scopes.join(" ")} extra`], ["expires_in", 0]]) {
    const env = environment(t), session = createSession(env.options);
    t.after(session.close);
    (Object.hasOwn(env.descriptor, field) ? env.descriptor : env.grant)[field] = value;
    await assert.rejects(session.pair("a"), /不匹配|无效/);
    assert.equal(env.store.value, null);
    assert.ok(!env.requests.includes("/api/auth/websocket-ticket"));
    assert.deepEqual(session.status(), { connection: "disconnected", environmentId: null });
  }
  const env = environment(t), session = createSession(env.options);
  t.after(session.close);
  env.runPair.mock.mockImplementationOnce(() => { throw new Error("fixture pair failed"); });
  await assert.rejects(session.pair(), /fixture pair failed/);
  assert.equal(await session.pair(), "a");
  assert.equal(env.runPair.mock.callCount(), 2);
});

function daemonOptions(dir, sessionOptions) {
  const unexpected = () => assert.fail("unexpected desktop operation");
  return { dir, port: 0, pollMs: 60000, sessionOptions, discover: async () => ({ targets: [] }), identity: unexpected, foreground: () => false,
    prompt: unexpected, reopen: unexpected, observeTargets: unexpected, follow: unexpected, fetchSource: unexpected };
}

test("account detail reads use the paired revision, leave the summary alone and drop reports on disconnect",async t=>{
  const env = environment(t,[{ instanceId:"primary", driver:"codex", enabled:true,
    auth:{ status:"authenticated",type:"chatgpt",email:"login@example.invalid" },
    usageLimits:{checkedAt:"2026-12-21T23:00:00Z",windows:[{kind:"weekly",usedPercent:21}]} }]);
  const activityProbe = t.mock.fn(async ()=>({status:"ready",days:[{day:"2026-12-22",tokens:321}]}));
  const session = createSession({ ...env.options,activityProbe,usageOptions:{accountUsage:true,daily:true} });
  t.after(session.close);
  await session.pair("a");
  await next();
  const ref = {environmentId:"a",detailOnly:true,accountUsage:true,revision:session.status().localUsageRevision};
  env.update({ type:"settingsUpdated",payload:{settings:{providerInstances:{primary:{driver:"codex",usageAccess:"allowed"}}}} });
  await assert.rejects(session.view(ref),/usage_scope_changed/);
  ref.revision = session.status().localUsageRevision;
  const preview = await session.view({...ref,usageOptions:{cachedOnly:true}});
  assert.deepEqual(Object.keys(preview),["accountUsage"]);
  assert.equal(preview.accountUsage.accounts[0].pools[0].windows[0].remaining,79);
  assert.equal(activityProbe.mock.callCount(),0);
  const report = await session.view(ref);
  assert.equal(report.accountUsage.accounts[0].activity.days[0].tokens,321);
  assert.deepEqual(await session.view(ref),report);
  assert.equal(activityProbe.mock.callCount(),1);
  env.disconnect();
  await next();
  await assert.rejects(session.view(ref));
});

test("only a paired, authorized window can save a name, and the widget reads it without exposing account metadata",async t=>{
  const dir=await temporary(t);
  const provider={instanceId:"codex",driver:"codex",auth:{status:"authenticated",type:"chatgpt",email:"private@example.invalid"},
    usageLimits:{checkedAt:"2026-12-21T23:00:00Z",windows:[{kind:"weekly",usedPercent:15}]}};
  const env=environment(t,[provider]);
  let key;
  const daemon=await startDaemon({...daemonOptions(dir,env.options),
    discover:async()=>({port:1234,targets:[{id:"one"}]}),
    follow:async({target,keys})=>{key=keys.issue(target.id);return {close:()=>keys.revoke(target.id)};} });
  t.after(daemon.close);
  const request=(path,body,credential=key)=>fetch("http://127.0.0.1:"+daemon.port+"/v1/"+path,{method:"POST",
    headers:{"content-type":"application/json",origin:"t3code://app",[windowHeader]:credential},body:JSON.stringify(body)});
  await localRequest(dir,"pair");
  await next();
  env.update({type:"settingsUpdated",payload:{settings:{providerInstances:{codex:{driver:"codex",usageAccess:"allowed"}}}}});
  const optIn = await request("usage-options", {environmentId:"a",revision:daemon.status().localUsageRevision, feature:"accountUsage",enabled:true});
  assert.equal(optIn.status,200);
  const {revision,aliasRevision,accounts}=await localRequest(dir,"widgets");
  const body={revision,aliasRevision,environmentId:"a",provider:"codex",ordinal:1,alias:"副号",showInWidget:true};
  assert.equal((await request("account-alias",body,"invalid")).status,401);
  assert.equal((await request("account-alias",{...body,alias:"a@private.invalid"})).status,400);
  assert.equal((await request("account-alias",{...body,revision:"old"})).status,409);
  const saved=await request("account-alias",body);
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).alias,"副号");
  assert.equal((await request("account-alias",body)).status,409);
  assert.equal(daemon.status().accountAliasRevision,aliasRevision+1);
  assert.equal(daemon.status().localUsageRevision,revision);
  const detail=await request("view",{environmentId:"a",revision,detailOnly:true,accountUsage:true,usageOptions:{cachedOnly:true}});
  const report=(await detail.json()).accountUsage;
  assert.equal(report.accounts[0].alias,"副号");
  assert.doesNotMatch(JSON.stringify(report),/private|@|"key"/);
  const data=await localRequest(dir,"widgets-read "+JSON.stringify({widgetAliases:true,usageProviders:[],
    selections:[{...accounts[0],id:"00000000-0000-4000-8000-000000000001"}]}));
  assert.equal(data.accounts[0].widgetAlias,"副号");
  assert.doesNotMatch(JSON.stringify(await localRequest(dir,"widgets")),/副号/);
});

test("widget IPC reads only from a live paired session with explicit provider access", async t => {
  const dir = await temporary(t);
  const provider = { instanceId: "codex", driver: "codex", enabled: true,
    auth: { status: "authenticated", type: "chatgpt", email: "private@example.invalid" },
    usageLimits: { checkedAt: "2026-12-21T23:00:00Z", windows: [{ id: "week", kind: "weekly", usedPercent: 17 }] } };
  const env = environment(t, [provider]);
  const daemon = await startDaemon(daemonOptions(dir, env.options));
  t.after(() => daemon.close());
  await assert.rejects(localRequest(dir, "widgets"), /配对/);
  await localRequest(dir, "pair");
  await next();
  const before = await localRequest(dir, "widgets");
  assert.equal(before.accounts[0].eligible, false);
  env.update({ type: "settingsUpdated", payload: { settings: {
    providerInstances: { codex: { driver: "codex", usageAccess: "allowed" } }
  } } });
  const granted = await localRequest(dir, "widgets");
  assert.equal(granted.accounts[0].eligible, true);
  assert.notEqual(granted.revision, before.revision);
  const query = "widgets-read " + JSON.stringify({ selections: [{ ...granted.accounts[0],
    id: "00000000-0000-4000-8000-000000000001" }], usageProviders: [] });
  const reading = await localRequest(dir, query);
  assert.equal(reading.accounts[0].pools[0].windows[0].remaining, 83);
  assert.doesNotMatch(JSON.stringify([granted, reading]), /private@|example.invalid/);
  env.update({ type: "settingsUpdated", payload: { settings: {} } });
  assert.equal((await localRequest(dir, query)).accounts[0].status, "revoked");
  env.disconnect();
  await next();
  await assert.rejects(localRequest(dir, query), /配对/);
});

test("paired view returns before a probe, revision wakes two windows, and refreshes share the scoped result", { timeout: 6000 }, async t => {
  const auth = { status: "authenticated", type: "chatgpt", email: "fixture@example.invalid", label: "ChatGPT Pro 500 Subscription" };
  const provider = { instanceId: "codex", driver: "codex", auth, usageLimits: { windows: [], unavailable: { reason: "unsupported" } } };
  const env = environment(t, [provider, { ...provider, instanceId: "sample-proxy" }]), gate = Promise.withResolvers();
  const seenRefresh = Promise.withResolvers(); let routeReads = 0;
  const probe = t.mock.fn(() => gate.promise);
  const options = { ...env.options, codexProbe: probe, settingsReader: () => {
    if (++routeReads >= 3) seenRefresh.resolve();
    return { codex: {}, "sample-proxy": { proxy: true } };
  } };
  const keys = [];
  const daemon = await startDaemon({ ...daemonOptions(await temporary(t), options), discover: async () => ({ port: 1234, targets: [{ id: "one" }, { id: "two" }] }),
    follow: async ({ target, keys: store }) => { keys.push(store.issue(target.id)); return { close: () => store.revoke(target.id) }; } });
  t.after(daemon.close);
  const request = (path, body, index = 0) => fetch(`http://127.0.0.1:${daemon.port}/v1/${path}`, { method: body ? "POST" : "GET",
    headers: { origin: "t3code://app", [windowHeader]: keys[index], "content-type": "application/json" }, ...(body && { body: JSON.stringify(body) }) });
  const ref = { environmentId: "a", instanceId: "codex" };
  await request("pair", { environmentId: "a" });
  const idle = await (await request("view", { environmentId: "a", threadId: null })).json();
  assert.equal(idle.quotas.codex.status, "idle");
  assert.equal(probe.mock.callCount(), 0);
  const cold = await (await request("view", { ...ref, threadId: null })).json();
  assert.equal(cold.detail, undefined); assert.equal(cold.quotas.codex.status, "loading"); assert.equal(cold.quotas["sample-proxy"].status, "proxy");
  assert.equal(probe.mock.callCount(), 1); assert.doesNotMatch(JSON.stringify(cold), /@|fixture-access/);
  const revision = (await (await request("status")).json()).revision;
  const changes = [0, 1].map(index => request(`changes?after=${revision}`, null, index));
  const refresh = request("refresh-quota", ref, 1);
  await seenRefresh.promise; await next();
  gate.resolve({ account: { key: accountKey(auth.email), planType: "pro" }, limits: { rateLimits: { secondary: { windowDurationMins: 10080, usedPercent: 11 },
    credits: { hasCredits: true, balance: "19632.08" } } } });
  for (const response of await Promise.all(changes)) assert.ok((await response.json()).revision > revision);
  assert.equal((await (await refresh).json()).creditsBalance, 19632.08);
  const warm = await (await request("view", { environmentId: "a", threadId: "thread:1" })).json();
  assert.equal(warm.quotas.codex.plan, "Pro 套餐"); assert.equal(warm.quotas.codex.pools.default.windows[0].remainingPercent, 89);
  assert.equal(probe.mock.callCount(), 1);
  assert.ok(!(await request("refresh-quota", { ...ref, environmentId: "b" })).ok);
});

test("a cold view returns the conversation while settings routing is still blocked and never exposes an unclassified quota", { timeout: 3000 }, async t => {
  const env = environment(t, [{ instanceId: "named", driver: "codex", auth: { type: "chatgpt", status: "authenticated" },
    usageLimits: { windows: [{ kind: "weekly", id: "week", usedPercent: 12 }] } }]);
  const settings = Promise.withResolvers(), changed = t.mock.fn(), probe = t.mock.fn();
  const session = createSession({ ...env.options, changed, settingsReader: () => settings.promise, codexProbe: probe });
  t.after(session.close); await session.pair("a"); await next();
  const before = changed.mock.callCount(), ref = { environmentId: "a", threadId: "thread:1" };
  const cold = await session.view(ref); assert.equal((await session.view({ ...ref, detailOnly: true })).detail.sequence, 7); assert.equal(cold.quotas.named.status, "unverified"); assert.equal(cold.quotas.named.pools, undefined);
  assert.doesNotMatch(JSON.stringify(cold.config), /usedPercent/);
  settings.resolve({ named: { proxy: true } }); await next();
  assert.ok(changed.mock.callCount() > before); assert.equal((await session.view(ref)).quotas.named.status, "proxy");
  assert.equal(probe.mock.callCount(), 0);
});

test("two desktop windows and the CLI share pairing, then a restarted daemon restores the grant and legacy quota source", { timeout: 10000 }, async t => {
  const dir = await temporary(t), env = environment(t), credentials = new Map();
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  env.runPair.mock.mockImplementation(() => { entered.resolve(); return gate.promise; });
  const source = "https://quota.example/work?account=fixture";
  const sourceFile = join(dir, "quota-source.json");
  await writeFile(sourceFile, JSON.stringify({ url: source }), { mode: 0o600 });
  const options = { ...daemonOptions(dir, env.options),
    discover: async () => ({ port: 1234, targets: [{ id: "left" }, { id: "right" }] }),
    follow: async ({ target, keys }) => {
      credentials.set(target.id, keys.issue(target.id));
      return { close() { keys.revoke(target.id); } };
    },
    fetchSource: async url => { assert.equal(url, source); return Response.json(quota()); } };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  function post(route, credential, body) {
    return fetch(`http://127.0.0.1:${daemon.port}/v1/${route}`, { method: "POST",
      headers: { origin: "t3code://app", [windowHeader]: credential, "content-type": "application/json" }, body: JSON.stringify(body) });
  }
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dir, "control.sock"))).mode & 0o777, 0o600);
  const left = credentials.get("left"), right = credentials.get("right");
  const paired = Promise.all([post("pair", left, { environmentId: "a" }), post("pair", right, { environmentId: "a" }), localRequest(dir, "pair")]);
  await entered.promise;
  assert.equal((await localRequest(dir, "status")).windows, 2);
  gate.resolve(pairOutput);
  const [first, second, local] = await paired;
  for (const reply of [first, second]) { assert.equal(reply.status, 200); assert.deepEqual(await reply.json(), { environmentId: "a" }); }
  assert.equal(local.environmentId, "a");
  assert.equal(env.runPair.mock.callCount(), 1);
  const replacement = await post("source", right, { url: "https://other.example/quota" });
  assert.equal(replacement.status, 400);
  assert.deepEqual(await replacement.json(), { error: "invalid_source" });
  const retried = await post("source", right, { retry: true });
  assert.equal(retried.status, 200);
  assert.deepEqual((await retried.json()).source, { state: "ready", origin: "https://quota.example", revision: 0 });
  await assert.rejects(startDaemon(options), /已在运行/);
  await assert.rejects(localRequest(dir, "other"), /未知本机操作/);
  await daemon.close();
  daemon = await startDaemon(options);
  await next();
  const status = await localRequest(dir, "status");
  assert.deepEqual([status.version, status.desktop, status.connection, status.environmentId, status.windows], [pluginVersion, "connected", "connected", "a", 2]);
  assert.deepEqual(status.source, { state: "configured", origin: "https://quota.example", revision: 0 });
  assert.doesNotMatch(JSON.stringify(status), /fixture-access|fixture-bootstrap|account=fixture/);
  assert.equal((await post("pair", left, {})).status, 401);
  assert.equal((await post("source", right, { url: "" })).status, 401);
  const restored = await post("view", credentials.get("right"), { environmentId: "a", threadId: "thread:1" });
  assert.equal(restored.status, 200);
  assert.deepEqual((await restored.json()).custom, []);
  const fresh = await post("view", credentials.get("right"), { environmentId: "a", threadId: "thread:1" });
  assert.deepEqual((await fresh.json()).custom[0].quotaAccounts, quota().accounts);
  assert.equal(env.runPair.mock.callCount(), 1);
  assert.equal(env.requests.filter(path => path === "/oauth/token").length, 1);
  const removed = await post("source", credentials.get("right"), { url: "" });
  assert.equal(removed.status, 200);
  assert.deepEqual((await removed.json()).source, { state: "disabled", origin: null });
  await assert.rejects(stat(sourceFile), { code: "ENOENT" });
});

test("automatic activation is opt-in, survives theme updates and can be switched off again", async t => {
  const dir = await temporary(t), env = environment(t);
  let credential;
  const options = { ...daemonOptions(dir, env.options),
    discover: async () => ({ port: 1234, targets: [{ id: "one" }] }),
    follow: async ({ target, keys }) => {
      credential = keys.issue(target.id);
      return { close() { keys.revoke(target.id); } };
    } };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  const save = patch => fetch(`http://127.0.0.1:${daemon.port}/v1/activation`, { method: "POST",
    headers: { origin: "t3code://app", [windowHeader]: credential, "content-type": "application/json" },
    body: JSON.stringify({ language: "zh", appearance: "system", ...patch }) });
  assert.equal(daemon.status().autoActivate, false);
  assert.equal((await save({ autoActivate: "true" })).status, 400);
  const before = daemon.status().revision;
  const enabled = await (await save({ autoActivate: true })).json();
  assert.equal(enabled.autoActivate, true);
  assert.ok(enabled.revision > before);
  assert.equal((await (await save({ appearance: "dark" })).json()).autoActivate, true);
  await daemon.close();
  daemon = await startDaemon(options);
  assert.equal(daemon.status().autoActivate, true);
  assert.equal((await (await save({ autoActivate: false })).json()).autoActivate, false);
  assert.equal(daemon.status().enabled, true);
});

test("automatic activation handles background launches once and stops a failed restart loop across daemon restarts", async t => {
  const dir = await temporary(t), env = environment(t);
  await writeFile(join(dir, "activation.json"), JSON.stringify({ enabled: true, autoActivate: true }));
  let target = null, connected = false;
  const openApp = t.mock.fn(), prompt = t.mock.fn(async () => false), reopen = t.mock.fn(async () => false);
  const options = { ...daemonOptions(dir, env.options), identity: () => target, openApp, prompt, reopen,
    discover: async () => {
      if (connected) return { port: 1234, targets: [{ id: "one" }] };
      throw Object.assign(Error("fixture"), { code: "ENOENT" });
    }, follow: async () => ({ close() {} }) };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  assert.equal(openApp.mock.callCount(), 0);
  target = "7|" + new Date(Date.now() - 3600000).toString();
  await daemon.tick();
  assert.equal(reopen.mock.callCount(), 0);
  target = "8|" + new Date().toString();
  await Promise.all([daemon.tick(), daemon.tick()]);
  await daemon.tick();
  assert.deepEqual(reopen.mock.calls.map(call => call.arguments), [[target, { blockTelemetry: false }]]);
  await daemon.close();
  target = "9|" + new Date().toString();
  daemon = await startDaemon(options);
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal(reopen.mock.callCount(), 1);
  assert.equal((await localRequest(dir, "resume")).cancelled, true);
  assert.equal(prompt.mock.callCount(), 1);
  connected = true;
  await daemon.tick();
  assert.equal(daemon.status().desktop, "connected");
  connected = false;
  target = "10|" + new Date().toString();
  reopen.mock.mockImplementation(async () => { connected = true; return true; });
  await daemon.tick();
  await daemon.tick();
  assert.equal(reopen.mock.callCount(), 2);
  assert.equal(daemon.status().desktop, "connected");
});

test("automatic activation leaves a replacement process alone if the launch changed before quit", async t => {
  const dir = await temporary(t), env = environment(t);
  await writeFile(join(dir, "activation.json"), JSON.stringify({ enabled: true, autoActivate: true }));
  let pid = 7;
  const reopen = t.mock.fn();
  const daemon = await startDaemon({ ...daemonOptions(dir, env.options), reopen, identity: () => pid++ + "|" + new Date().toString(),
    discover: async () => { throw Object.assign(Error("fixture"), { code: "ENOENT" }); } });
  t.after(daemon.close);
  assert.equal(pid, 9);
  assert.equal(reopen.mock.callCount(), 0);
});

test("manual resume remains available outside startup, including after a cancellation or a restart", async t => {
  const dir = await temporary(t), env = environment(t);
  let processId = "7|first";
  const prompt = t.mock.fn(async () => false), reopen = t.mock.fn(async () => true);
  const options = { ...daemonOptions(dir, env.options), discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); },
    identity: () => processId, prompt, reopen };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  assert.equal(daemon.status().desktop, "dock");
  await daemon.tick();
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal((await localRequest(dir, "resume")).cancelled, true);
  assert.equal(reopen.mock.callCount(), 0);
  await daemon.close();
  daemon = await startDaemon(options);
  assert.equal(prompt.mock.callCount(), 1);
  processId = "7|new-start";
  prompt.mock.mockImplementation(async () => true);
  await daemon.tick();
  assert.equal(prompt.mock.callCount(), 1);
  await localRequest(dir, "resume");
  assert.equal(prompt.mock.callCount(), 2);
  assert.deepEqual(reopen.mock.calls[0].arguments, [processId, { blockTelemetry: false }]);
  assert.equal(env.runPair.mock.callCount(), 0);
});

test("one optional foreground prompt per T3 launch survives Later, daemon restarts and PID reuse", { timeout: 6000 }, async t => {
  const dir = await temporary(t), env = environment(t);
  let target = "7|first", foreground = false;
  let shown = Promise.withResolvers(), choice = Promise.withResolvers(), onIdentity;
  const prompt = t.mock.fn(() => { shown.resolve(); return choice.promise; });
  const reopen = t.mock.fn(async () => true), openApp = t.mock.fn();
  const options = { ...daemonOptions(dir, env.options), foreground: () => foreground, prompt, reopen, openApp,
    identity() { onIdentity?.(); return target; },
    discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); } };
  let daemon = await startDaemon(options);
  t.after(() => { choice.resolve(false); return daemon.close(); });
  assert.equal(prompt.mock.callCount(), 0);
  foreground = true;
  await daemon.tick(); await shown.promise;
  assert.equal((await localRequest(dir, "status")).desktop, "dock");
  await daemon.tick();
  // The explicit launcher joins the unanswered dialog. An unattended prompt never reopens T3.
  const joined = Promise.withResolvers();
  let reads = 0;
  onIdentity = () => { if (++reads === 2) joined.resolve(); };
  const manual = localRequest(dir, "resume");
  await joined.promise;
  assert.equal(reopen.mock.callCount(), 0);
  choice.resolve(false);
  assert.equal((await manual).cancelled, true);
  onIdentity = null;
  await daemon.tick();
  await daemon.close();
  daemon = await startDaemon(options);
  await daemon.tick();
  assert.equal(prompt.mock.callCount(), 1);
  assert.equal(reopen.mock.callCount(), 0);
  // Later can be revisited explicitly while this T3 process stays open.
  choice = Promise.withResolvers(); shown = Promise.withResolvers();
  const again = localRequest(dir, "resume");
  await shown.promise; choice.resolve(false); await again;
  assert.equal(prompt.mock.callCount(), 2);
  target = "7|second"; shown = Promise.withResolvers(); choice = Promise.withResolvers();
  const reopened = Promise.withResolvers();
  reopen.mock.mockImplementation(async () => { reopened.resolve(); return true; });
  await daemon.tick(); await shown.promise; choice.resolve(true); await reopened.promise;
  assert.equal(prompt.mock.callCount(), 3);
  assert.deepEqual(reopen.mock.calls.map(call => call.arguments), [[target, { blockTelemetry: false }]]);
  assert.equal(openApp.mock.callCount(), 0);
});

test("an unanswered startup prompt is withdrawn when T3 exits and cannot reopen a replacement", { timeout: 6000 }, async t => {
  const dir = await temporary(t), env = environment(t), shown = Promise.withResolvers(), choice = Promise.withResolvers();
  let target = "7|first";
  const reopen = t.mock.fn(), openApp = t.mock.fn();
  const daemon = await startDaemon({ ...daemonOptions(dir, env.options), identity: () => target, foreground: () => true, reopen, openApp,
    discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); },
    prompt: ({ signal }) => { shown.resolve(signal); return choice.promise; } });
  t.after(() => { choice.resolve(false); return daemon.close(); });
  const signal = await shown.promise;
  target = null; await daemon.tick();
  assert.equal(signal.aborted, true);
  choice.resolve(true);
  await next();
  assert.equal(reopen.mock.callCount(), 0);
  assert.equal(openApp.mock.callCount(), 0);
});

test("opening the launcher while the automatic presenter loses focus still offers a manual choice", { timeout: 6000 }, async t => {
  const dir = await temporary(t), env = environment(t);
  const checking = Promise.withResolvers(), lostFocus = Promise.withResolvers(), joined = Promise.withResolvers();
  let manualReads = 0, openingLauncher = false;
  const prompt = t.mock.fn(({ foregroundPid }) => {
    if (!foregroundPid) return false;
    checking.resolve(); return lostFocus.promise;
  });
  const daemon = await startDaemon({ ...daemonOptions(dir, env.options), foreground: () => true, prompt,
    identity() { if (openingLauncher && ++manualReads === 2) joined.resolve(); return "7|first"; },
    discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); } });
  t.after(() => { lostFocus.resolve(null); return daemon.close(); });
  await checking.promise;
  openingLauncher = true;
  const manual = localRequest(dir, "resume");
  await joined.promise; lostFocus.resolve(null);
  assert.equal((await manual).cancelled, true);
  assert.deepEqual(prompt.mock.calls.map(call => call.arguments[0].foregroundPid), ["7", undefined]);
});

test("closed T3 stays closed until the user opens the recovery launcher", async t => {
  const dir = await temporary(t), env = environment(t), openApp = t.mock.fn();
  const daemon = await startDaemon({ ...daemonOptions(dir, env.options), identity: () => null, openApp,
    discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); } });
  t.after(daemon.close);
  await daemon.tick();
  assert.equal(daemon.status().desktop, "waiting");
  assert.equal(openApp.mock.callCount(), 0);
  await localRequest(dir, "resume");
  assert.deepEqual(openApp.mock.calls.map(call => call.arguments), [[{ blockTelemetry: false }]]);
});

test("a paused daemon stays quiet across restarts and withdraws an unanswered enable prompt on exit", async t => {
  const dir = await temporary(t), env = environment(t), shown = Promise.withResolvers();
  await writeFile(join(dir, "activation.json"), JSON.stringify({ enabled: false, autoActivate: true, language: "en", appearance: "dark" }));
  const identify = t.mock.fn(() => "fixture-process"), get = t.mock.fn(() => null), reopen = t.mock.fn();
  const prompt = t.mock.fn(({ language, appearance, signal }) => {
    assert.deepEqual([language, appearance], ["en", "dark"]);
    shown.resolve();
    return new Promise(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
  });
  const options = { ...daemonOptions(dir, { ...env.options, store: { get } }), identity: identify, prompt, reopen,
    discover: async () => { throw Object.assign(new Error("fixture"), { code: "ENOENT" }); } };
  let daemon = await startDaemon(options);
  t.after(() => daemon.close());
  await daemon.tick();
  assert.equal(daemon.status().desktop, "disabled");
  assert.deepEqual([get.mock.callCount(), identify.mock.callCount(), prompt.mock.callCount()], [0, 0, 0]);
  const resume = localRequest(dir, "resume");
  await shown.promise;
  await daemon.close();
  assert.equal((await resume).cancelled, true);
  assert.equal(reopen.mock.callCount(), 0);
  daemon = await startDaemon(options);
  assert.equal(daemon.status().enabled, false);
  assert.equal(prompt.mock.callCount(), 1);
});

test("daemon detects lost debugging ports, revokes every window, and attaches after T3 returns", async t => {
  const dir = await temporary(t), env = environment(t);
  let available = true, processId = "fixture-process", credential;
  const identity = t.mock.fn(() => processId), observe = t.mock.fn(async () => ({ close: closeBrowser }));
  const closeBrowser = t.mock.fn(), closeWindow = t.mock.fn();
  const daemon = await startDaemon({ ...daemonOptions(dir, env.options), identity, observeTargets: observe, prompt: () => false,
    discover: async () => {
      if (!available) throw Object.assign(new Error("fixture"), { code: "ENOENT" });
      return { port: 1234, browserSocket: "ws://127.0.0.1:1234/devtools/browser/fixture", targets: [{ id: "one" }] };
    },
    follow: async ({ target, keys }) => {
      credential = keys.issue(target.id);
      return { close: closeWindow };
    }
  });
  t.after(daemon.close);
  const status = key => fetch(`http://127.0.0.1:${daemon.port}/v1/status`, { headers: { [windowHeader]: key } });
  const old = credential;
  assert.equal((await status(old)).status, 200);
  available = false;
  await daemon.tick();
  assert.deepEqual([daemon.status().desktop, daemon.status().windows], ["dock", 0]);
  assert.equal((await status(old)).status, 401);
  assert.equal(closeBrowser.mock.callCount(), 1); assert.equal(closeWindow.mock.callCount(), 1);
  processId = null;
  await daemon.tick();
  assert.equal(daemon.status().desktop, "waiting");
  available = true;
  await daemon.tick();
  assert.deepEqual([daemon.status().desktop, daemon.status().windows], ["connected", 1]);
  assert.notEqual(credential, old); assert.equal(observe.mock.callCount(), 2);
  assert.equal((await status(credential)).status, 200);
  assert.equal(env.runPair.mock.callCount(), 0);
});

test("daemon retries a saved grant after refusal and timeout, with one descriptor request in flight", async t => {
  const dir = await temporary(t), env = environment(t);
  env.store.value = { origin, environmentId: "a", token: env.grant.access_token, expiresAt: 900000 };
  const gate = Promise.withResolvers();
  let attempts = 0;
  const fetcher = async (url, options) => {
    if (url.pathname === "/.well-known/t3/environment") {
      const attempt = attempts++;
      if (!attempt) throw new TypeError("fixture-secret", { cause: { code: "ECONNREFUSED" } });
      if (attempt === 1) throw new DOMException("fixture-secret", "TimeoutError");
      await gate.promise;
    }
    return env.options.fetcher(url, options);
  };
  const daemon = await startDaemon(daemonOptions(dir, { ...env.options, fetcher }));
  t.after(() => { gate.resolve(); return daemon.close(); });
  assert.equal(daemon.status().connection, "connecting");
  assert.equal(daemon.status().environmentId, "a");
  assert.equal(daemon.status().connectionGeneration, undefined);
  await daemon.tick();
  await next();
  await daemon.tick();
  await next();
  await daemon.tick();
  assert.equal(attempts, 3);
  gate.resolve();
  await next();
  assert.equal(daemon.status().connection, "connected");
  assert.equal(daemon.status().environmentId, "a");
  assert.equal(env.runPair.mock.callCount(), 0);
});

test("restoration stops on descriptor mismatch and does not exchange the saved grant", async t => {
  const env = environment(t);
  env.store.value = { origin, environmentId: "wrong", token: env.grant.access_token, expiresAt: 900000 };
  const session = createSession(env.options);
  t.after(session.close);
  await session.restore();
  await session.restore();
  assert.deepEqual(session.status(), { connection: "reconnect", environmentId: null });
  assert.deepEqual(env.requests, ["/.well-known/t3/environment"]);
});

test("macos process inspection ignores wrapped Node and helper children and suppresses Dock prompts for debugging launches", async () => {
  const psMainAndWrappedChildren = [
    "31024 40979 Sat Nov 28 22:29:08 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --require /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/desktop/dist-electron/compileCache.cjs /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs --bootstrap-fd 3",
    "31897 31210 Sat Nov 28 22:29:16 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs acp-mcp-bridge",
    "40979     1 Sat Nov  8 22:29:07 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)",
    "40992 40979 Sat Nov  8 22:29:08 2026     /Applications/T3 Code (Beta).app/Contents/Frameworks/T3 Code (Beta) Helper.app/Contents/MacOS/T3 Code (Beta) Helper --type=gpu-process",
    "41096 31024 Sat Nov  8 22:29:09 2026     /Applications/T3 Code (Beta).app/Contents/Resources/resource-monitor/t3-resource-monitor"
  ].join("\n");
  const parsed = parseAppProcesses(psMainAndWrappedChildren);
  assert.equal(parsed.main?.identity, "40979|Sat Nov  8 22:29:07 2026");
  assert.equal(parsed.main?.debugging, false);
  assert.equal(parsed.related.length, 4);

  const execDock = async () => ({ stdout: psMainAndWrappedChildren });
  assert.equal(await processIdentity({ exec: execDock, platform: "darwin" }), "40979|Sat Nov  8 22:29:07 2026");
  assert.equal(await dockIdentity({ exec: execDock, platform: "darwin" }), "40979|Sat Nov  8 22:29:07 2026");

  const psOrphanedServerAfterQuit = [
    "31024     1 Sat Nov 28 22:29:08 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --require /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/desktop/dist-electron/compileCache.cjs /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs --bootstrap-fd 3",
    "31897 31210 Sat Nov 28 22:29:16 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs acp-mcp-bridge"
  ].join("\n");
  assert.equal(await processIdentity({ exec: async () => ({ stdout: psOrphanedServerAfterQuit }), platform: "darwin" }), null);

  const psDebuggingMain = "50001     1 Sat Nov 28 22:40:00 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --remote-debugging-port=0\n";
  const execDebugging = async () => ({ stdout: psDebuggingMain });
  assert.equal(await processIdentity({ exec: execDebugging, platform: "darwin" }), "50001|Sat Nov 28 22:40:00 2026");
  assert.equal(await dockIdentity({ exec: execDebugging, platform: "darwin" }), null);
});

test("relaunch strips ELECTRON_RUN_AS_NODE, waits for backend child teardown, and retries if the first open exits early", async () => {
  const pollutedEnv = {
    HOME: "/Users/fixture",
    PATH: "/usr/bin:/bin",
    SSH_AUTH_SOCK: "/tmp/fixture.sock",
    ELECTRON_RUN_AS_NODE: "1",
    ELECTRON_NO_ASAR: "1",
    NODE_OPTIONS: "--inspect",
    NODE_EXTRA_CA_CERTS: "/tmp/ca.pem",
    NODE_REPL_EXTERNAL_MODULE: "/tmp/repl.js",
    T3_ACP_MCP_NODE: "/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)"
  };
  assert.deepEqual(guiEnv(pollutedEnv), { HOME: "/Users/fixture", PATH: "/usr/bin:/bin", SSH_AUTH_SOCK: "/tmp/fixture.sock" });

  const openCalls = [];
  await launch({ env: pollutedEnv, exec: async (file, args, options) => { openCalls.push({ file, args, env: options.env }); } });
  assert.equal(openCalls.length, 1);
  assert.equal(openCalls[0].env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(openCalls[0].env.T3_ACP_MCP_NODE, undefined);
  assert.equal(openCalls[0].env.HOME, "/Users/fixture");

  const targetId = "40979|Sat Nov 28 22:29:07 2026";
  const mainLine = "40979     1 Sat Nov 28 22:29:07 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta)";
  const serverChild = "41024     1 Sat Nov 28 22:29:08 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --require /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/desktop/dist-electron/compileCache.cjs /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs --bootstrap-fd 3";
  const bridgeChild = "41897 41210 Sat Nov 28 22:29:16 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) /Applications/T3 Code (Beta).app/Contents/Resources/app.asar/apps/server/dist/bin.mjs acp-mcp-bridge";
  const relaunchedLine = "50002     1 Sat Nov 28 22:40:05 2026     /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code (Beta) --remote-debugging-port=0";

  let stage = "running", launches = 0, quitSeen = false, childAliveAtLaunch = false;
  const events = [];
  const exec = async (file, args, options) => {
    if (file === "/bin/ps") {
      if (stage === "running") return { stdout: `${mainLine}\n${serverChild}\n` };
      if (stage === "quitting-main") { stage = "quitting-server"; return { stdout: `${mainLine}\n${serverChild}\n` }; }
      if (stage === "quitting-server") { stage = "bridge-only"; return { stdout: `${serverChild}\n${bridgeChild}\n` }; }
      if (stage === "bridge-only") return { stdout: `${bridgeChild}\n` };
      if (stage === "first-launch-died") return { stdout: "" };
      if (stage === "second-launch-up") return { stdout: `${relaunchedLine}\n` };
    }
    if (file === "/usr/bin/osascript") {
      quitSeen = true;
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
      stage = "quitting-main";
      events.push("quit");
      return { stdout: "" };
    }
    if (file === "/usr/bin/open") {
      launches++;
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
      if (stage === "quitting-server" || stage === "quitting-main") childAliveAtLaunch = true;
      stage = launches === 1 ? "first-launch-died" : "second-launch-up";
      events.push(`open:${launches}`);
      return { stdout: "" };
    }
    assert.fail(`unexpected command ${file} ${args.join(" ")}`);
  };
  const discover = async () => {
    if (stage === "second-launch-up") return { port: 52879, targets: [] };
    throw Object.assign(new Error("not ready"), { code: "ENOENT" });
  };
  const ok = await relaunch(targetId, { exec, wait: async () => {}, discover, env: pollutedEnv, platform: "darwin" });
  assert.equal(ok, true);
  assert.equal(quitSeen, true);
  assert.equal(childAliveAtLaunch, false);
  assert.deepEqual(events, ["quit", "open:1", "open:2"]);

  // Abort without launching if user manually opened another T3 instance during shutdown
  let abortedPhase = 0;
  const manualOk = await relaunch(targetId, {
    env: pollutedEnv,
    platform: "darwin",
    wait: async () => {},
    discover: async () => { throw Object.assign(new Error("no port"), { code: "ENOENT" }); },
    exec: async file => {
      if (file === "/bin/ps") {
        abortedPhase++;
        return { stdout: abortedPhase === 1 ? mainLine : relaunchedLine };
      }
      if (file === "/usr/bin/osascript") return { stdout: "" };
      assert.fail(`should not invoke ${file}`);
    }
  });
  assert.equal(manualOk, false);
});

test("launchAgent waits for bootout teardown and retries transient EIO bootstrap when updating plist", async t => {
  const dir = await temporary(t);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(dir, "io.github.dechaosong.irisrail.plist"), "stale-plist");
  let printCount = 0, bootstrapAttempts = 0;
  const calls = [];
  await launchAgent("enable", {
    dir,
    uid: 501,
    wait: async () => {},
    env: { HOME: "/Users/fixture", ELECTRON_RUN_AS_NODE: "1" },
    exec: async (file, args, options) => {
      assert.equal(file, "/bin/launchctl");
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
      calls.push(args[0]);
      if (args[0] === "print") {
        printCount++;
        if (printCount <= 2) return { stdout: "running" };
        throw Object.assign(new Error("not found"), { code: 113 });
      }
      if (args[0] === "bootout") return { stdout: "" };
      if (args[0] === "bootstrap") {
        if (++bootstrapAttempts === 1) throw Object.assign(new Error("Bootstrap failed: 5: Input/output error"), { code: 5 });
        return { stdout: "" };
      }
      assert.fail(`unexpected launchctl ${args.join(" ")}`);
    }
  });
  assert.deepEqual(calls, ["print", "bootout", "print", "print", "bootstrap", "bootstrap"]);
});

test("warm views retain routable authenticated readings during blocked routing rereads and remove authoritative accounts", async t => {
  const provider = { instanceId: "codex", driver: "codex",
    auth: { type: "chatgpt", status: "authenticated", email: "first@fixture.invalid" },
    usageLimits: { windows: [{ kind: "weekly", id: "week", usedPercent: 12 }] } };
  const env = environment(t, [provider]);
  let routes = { codex: {} };
  const session = createSession({ ...env.options, settingsReader: () => routes });
  t.after(session.close);
  await session.pair("a"); await next();
  const ref = { environmentId: "a", instanceId: "unknown" };
  const initial = await session.view(ref);
  assert.equal(initial.quotas.codex.pools.default.windows[0].remainingPercent, 88);
  const gate = Promise.withResolvers();
  routes = gate.promise;
  env.update({ type: "providerStatusDeltas", payload: { providers: [{ ...provider, usageLimits: {
    windows: [{ kind: "weekly", id: "week", usedPercent: 13 }] } }] } });
  assert.equal((await session.view(ref)).quotas.codex.pools.default.windows[0].remainingPercent, 87);
  env.update({ type: "providerStatusDeltas", payload: { providers: [{ ...provider, auth: { ...provider.auth, status: "unauthenticated" } }] } });
  assert.equal((await session.view(ref)).quotas.codex.status, "unauthenticated");
  env.update({ type: "providerStatuses", payload: { providers: [] } });
  assert.deepEqual((await session.view(ref)).quotas, {});
  gate.resolve({ codex: {} }); await next();
  assert.deepEqual((await session.view(ref)).quotas, {});
});

test("a paired config stream reconnect retains ready quotas and the connection generation until an authoritative replacement", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const providers = [{ instanceId: "codex", driver: "codex", auth: { type: "chatgpt", status: "authenticated" },
    usageLimits: { windows: [{ kind: "weekly", id: "week", usedPercent: 12 }] } }];
  const env = environment(t, providers);
  const session = createSession({ ...env.options, settingsReader: async () => ({ codex: {} }) });
  t.after(session.close);
  await session.pair("a"); await next();
  const ref = { environmentId: "a", instanceId: "unknown" }, generation = session.status().connectionGeneration;
  const initial = (await session.view(ref)).quotas.codex;
  assert.equal(initial.status, "ready");
  env.disconnect();
  await next();
  assert.equal(session.status().connection, "connected");
  assert.equal(session.status().connectionGeneration, generation);
  assert.deepEqual((await session.view(ref)).quotas.codex, { ...initial, stale: true });
  t.mock.timers.tick(2500); await next();
  assert.equal(env.frames.filter(frame => frame.tag === "subscribeServerConfig").length, 2);
  assert.deepEqual((await session.view(ref)).quotas.codex, initial);
  providers.length = 0;
  env.disconnect(); await next();
  t.mock.timers.tick(2500); await next();
  assert.equal(session.status().connectionGeneration, generation);
  assert.deepEqual((await session.view(ref)).quotas, {});
});

test("native provider limits follow per-instance usage access updates on a paired desktop", async t => {
  const provider = { instanceId: "sample-go", driver: "opencode", usageLimits: { windows: [], needsUsageAccess: true } };
  const other = { ...provider, instanceId: "sample-other", usageLimits: { windows: [] } };
  const env = environment(t, [provider, other]), session = createSession(env.options);
  t.after(session.close);
  await session.pair("a");
  await next();
  const ref = { environmentId: "a", instanceId: provider.instanceId };
  const week = { id: "weekly", kind: "weekly", usedPercent: 9 };
  const limits = async () => {
    const frame = await session.view(ref);
    assert.ok(frame.config.providers.every(value => !value.usageLimits));
    return { selected: subscriptionView(frame, ref, true), accounts: accountOverview(frame, true) };
  };
  const blocked = await limits();
  assert.equal(blocked.selected.status, "needsUsageAccess");
  assert.equal(blocked.accounts[0].status, "needsUsageAccess");
  assert.notEqual(blocked.accounts[1].status, "needsUsageAccess");

  const update = usageLimits => env.update({ type: "providerStatusDeltas", payload: { providers: [{ ...provider, usageLimits }] } });
  update({ windows: [week] });
  const allowed = await limits();
  assert.equal(allowed.selected.week.remainingPercent, 91);
  assert.equal(allowed.accounts[0].pools[0].week.remaining, 91);
  update(provider.usageLimits);
  const revoked = await limits();
  assert.deepEqual(revoked.selected.windows, []);
  assert.deepEqual(revoked.accounts[0].pools, []);
  assert.equal(revoked.selected.status, "needsUsageAccess");
  const source = [{ quotaAccounts: [{ providerInstanceId: provider.instanceId, windows: [week] }] }];
  const withSource = await session.view(ref, source);
  assert.equal(subscriptionView(withSource, ref, true).week.remainingPercent, 91);
  assert.equal(accountOverview(withSource, true)[0].pools[0].week.remaining, 91);
});

test("a rejected websocket ticket or changed environment identity invalidates the paired generation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cause of [401, 403, "mismatch"]) {
    const env = environment(t), session = createSession(env.options);
    try {
      await session.pair("a"); await next();
      env.disconnect(); await next();
      assert.equal(session.status().connection, "connected");
      if (cause === "mismatch") env.descriptor.environmentId = "other";
      else env.rejectTickets(cause);
      t.mock.timers.tick(2500); await next();
      assert.deepEqual(session.status(), { connection: "reconnect", environmentId: null });
    } finally { session.close(); }
  }
});

test("desktop views omit unchanged live rows only for the exact shell and keep quota updates independent", async t => {
  const env = environment(t), session = createSession(env.options);
  t.after(session.close);
  await session.pair("a"); await next();
  const ref = { environmentId: "a", threadId: "thread:1", includeDetail: false };
  const snapshot = shell();
  env.shell({ kind: "snapshot", snapshot }, { kind: "synchronized" });
  const original = await session.view(ref, []);
  assert.ok(original.shellVersion && original.shell.threads.length);
  const nextRef = { ...ref, shellVersion: original.shellVersion };
  env.update({ type: "providerStatuses", payload: { providers: [{ instanceId: "demo-primary",
    usageLimits: { checkedAt: new Date().toISOString(), windows: [{ kind: "weekly", usedPercent: 15 }] } }] } });
  const unchanged = await session.view(nextRef, []);
  assert.equal(Object.hasOwn(unchanged, "shell"), false);
  assert.equal(unchanged.quotas["demo-primary"].pools.default.windows[0].remainingPercent, 85);
  assert.ok((await session.view({ ...nextRef, shellOnly: true })).shell);
  assert.ok((await session.view({ ...ref, shellVersion: "stale" }, [])).shell);
  env.shell({ kind: "snapshot", resolvedRepositoryIdentityRoots: ["/example"],
    snapshot: { ...snapshot, threads: [], projects: [{ id: "project", workspaceRoot: "/example" }] } });
  const supplement = await session.view(nextRef, []);
  assert.notEqual(supplement.shellVersion, original.shellVersion);
  assert.equal(supplement.shell.sequence, original.shell.sequence);
  assert.equal(supplement.shell.projects[0].workspaceRoot, "/example");
  const both = await Promise.all([false, true].map(includeCollaboration =>
    session.view({ ...ref, detailOnly: true, includeCollaboration })));
  assert.equal(both[0].detail.collaboration, undefined);
  assert.deepEqual(both[1].detail.collaboration, []);
  assert.equal(env.requests.filter(path => path.endsWith("/bounded")).length, 1);
});

test("Shell stream publishes synchronized snapshots, project supplements and real-time row deltas, and isolates old sockets", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const env = environment(t), changed = t.mock.fn();
  const session = createSession({ ...env.options, changed });
  t.after(session.close);
  await session.pair("a"); await next();
  const ref = { environmentId: "a", shellOnly: true };
  const first = sample(), second = sample("other");
  const projects = [{ id: "project", workspaceRoot: "/fixture/project" }, { id: "second", workspaceRoot: "/fixture/second" }];
  const snapshot = { ...shell(first, 8), threads: [first, second], projects };
  env.shell({ kind: "snapshot", snapshot });
  assert.equal((await session.view(ref)).shell.sequence, 3);
  const calls = changed.mock.callCount();
  env.shell({ kind: "snapshot", resolvedRepositoryIdentityRoots: [projects[0].workspaceRoot],
    snapshot: { ...snapshot, threads: [], projects: [projects[0]] } }, { kind: "synchronized" });
  await next();
  assert.equal(changed.mock.callCount(), calls + 1);
  const synchronized = (await session.view(ref)).shell;
  assert.deepEqual(synchronized.threads.map(row => row.id), [first.id, second.id]);
  assert.deepEqual(synchronized.projects, projects);
  assert.equal(env.requests.filter(path => path === "/api/orchestration/shell").length, 1);

  const lastVisitedAt = "2026-11-01T00:03:00Z", pinnedAt = "2026-11-01T00:04:00Z";
  env.shell({ kind: "thread.updated", location: "active", sequence: 9, thread: { ...first, lastVisitedAt, pinnedAt } });
  let live = (await session.view(ref)).shell;
  assert.equal(live.threads.find(row => row.id === first.id).lastVisitedAt, lastVisitedAt);
  assert.equal(live.threads.find(row => row.id === first.id).pinnedAt, pinnedAt);
  env.shell({ kind: "thread.updated", location: "active", sequence: 10, thread: { ...first, lastVisitedAt: null, pinnedAt } });
  assert.equal((await session.view(ref)).shell.threads.find(row => row.id === first.id).lastVisitedAt, null);
  env.shell({ kind: "thread.updated", location: "archived", sequence: 11, thread: { ...first, archivedAt: pinnedAt } },
    { kind: "thread.removed", location: "active", sequence: 12, threadId: second.id },
    { kind: "project.updated", sequence: 13, project: { ...projects[0], workspaceRoot: "/fixture/renamed" } },
    { kind: "project.removed", sequence: 14, projectId: "second" });
  live = (await session.view(ref)).shell;
  assert.deepEqual(live.threads, []);
  assert.deepEqual(live.projects, [{ id: "project", workspaceRoot: "/fixture/renamed" }]);
  const old = env.disconnect(); await next();
  assert.equal((await session.view(ref)).shell.sequence, 3);
  t.mock.timers.tick(2500); await next();
  env.oldShell(old, { kind: "snapshot", snapshot }, { kind: "synchronized" });
  assert.equal((await session.view(ref)).shell.sequence, 3);
  env.shell({ kind: "snapshot", snapshot: { ...snapshot, snapshotSequence: 15 } }, { kind: "synchronized" });
  assert.equal((await session.view(ref)).shell.sequence, 15);
  assert.equal(env.requests.filter(path => path === "/api/orchestration/shell").length, 2);
});

test("/v1/view serves config, custom sources and quotas during stalled detail and a failed shell read", { timeout: 5000 }, async t => {
  const env = environment(t);
  const waiting = Promise.withResolvers(), started = Promise.withResolvers();
  t.after(() => waiting.resolve());
  const timeout = AbortSignal.timeout;
  const timeouts = [];
  t.mock.method(AbortSignal, "timeout", ms => { timeouts.push(ms); return timeout(ms); });
  let shellStatus = 503, credential;
  const fetcher = async (url, options) => {
    if (url.pathname.endsWith("/bounded")) {
      assert.equal(url.search, "?deferWork=1");
      assert.ok(options.signal instanceof AbortSignal);
      started.resolve();
      await waiting.promise;
      throw new DOMException("Fixture detail timeout", "TimeoutError");
    }
    if (url.pathname.endsWith("/shell") && shellStatus) return new Response(null, { status: shellStatus });
    return env.options.fetcher(url, options);
  };
  const daemon = await startDaemon({ ...daemonOptions(await temporary(t), { ...env.options, fetcher }),
    discover: async () => ({ port: 1234, targets: [{ id: "one" }] }),
    follow: async ({ target, keys }) => { credential = keys.issue(target.id); return { close: () => keys.revoke(target.id) }; } });
  t.after(daemon.close);
  const request = (name, body) => fetch(`http://127.0.0.1:${daemon.port}/v1/${name}`, { method: "POST",
    headers: { origin: "t3code://app", [windowHeader]: credential, "content-type": "application/json" }, body: JSON.stringify(body) });
  const ref = { environmentId: "a", threadId: "thread:1" };
  assert.ok((await request("pair", ref)).ok);
  const detail = request("view", { ...ref, detailOnly: true });
  await started.promise;
  assert.ok(timeouts.includes(8000));
  const overview = await (await request("view", { ...ref, includeDetail: false })).json();
  assert.equal(overview.shellError, true);
  assert.equal(overview.detail, undefined);
  assert.ok(overview.config.providers.some(provider => provider.instanceId === "demo-primary"));
  assert.deepEqual(overview.custom, []);
  assert.ok(Object.hasOwn(overview, "quotas"));
  shellStatus = 0;
  assert.equal((await (await request("view", ref)).json()).shell.sequence, 3);
  waiting.resolve();
  assert.equal((await detail).status, 503);
  shellStatus = 403;
  env.advance(5000);
  assert.equal((await request("view", ref)).status, 503);
  assert.equal(daemon.status().connection, "reconnect");
});

test("optional reports are off at the daemon, persist only explicit choices and stop recording when switched off",async t=>{
  const dir = await temporary(t);
  const provider = { instanceId:"primary",driver:"codex",enabled:true,
    auth:{status:"authenticated",type:"chatgpt",email:"private@example.invalid"},
    usageLimits:{checkedAt:"2026-12-22T00:00:00Z",windows:[{kind:"weekly",usedPercent:40}]} };
  const env = environment(t,[provider]);
  env.advance(Date.parse(provider.usageLimits.checkedAt));
  const probe = t.mock.fn(async ()=>({status:"ready",days:[{day:"2026-12-21",tokens:123}]}));
  let credential;
  const start = ()=>startDaemon({...daemonOptions(dir,{...env.options,activityProbe:probe}),
    discover:async()=>({port:1234,targets:[{id:"one"}]}),
    follow:async({target,keys})=>{ credential=keys.issue(target.id);return {close:()=>keys.revoke(target.id)}; } });
  let daemon = await start();
  t.after(()=>daemon.close());
  const request = (path,body,key=credential)=>fetch("http://127.0.0.1:"+daemon.port+"/v1/"+path,{
    method:"POST",headers:{"content-type":"application/json",origin:"t3code://app",[windowHeader]:key},
    body:JSON.stringify({environmentId:"a",revision:daemon.status().localUsageRevision,...body})});
  const toggle = (feature,enabled=true)=>request("usage-options",{feature,enabled});
  const view = (feature="accountUsage")=>request("view",{[feature]:true,detailOnly:true});
  const grant = ()=>env.update({type:"settingsUpdated",payload:{settings:{providerInstances:{primary:{driver:"codex",usageAccess:"allowed"}}}}});
  await localRequest(dir,"pair");
  await next();
  grant();
  assert.deepEqual(daemon.status().usageOptions,{localUsage:false,accountUsage:false,daily:false,history:false});
  assert.equal((await view()).status,403);
  assert.equal((await view("localUsage")).status,403);
  assert.equal((await toggle("history")).status,409);
  assert.equal((await request("usage-options",{feature:"localUsage",enabled:true},"invalid")).status,401);
  assert.equal((await request("usage-options",{feature:"localUsage",enabled:true,revision:"old"})).status,409);
  const db = join(dir,"quota-history.sqlite");
  for (const name of ["quota-history.sqlite","scriptable.json","usage-options.json"]) await assert.rejects(stat(join(dir,name)),{code:"ENOENT"});
  assert.equal((await toggle("accountUsage")).status,200);
  const basic = (await (await view()).json()).accountUsage.accounts[0];
  assert.equal(basic.activity,undefined);
  assert.equal(basic.pools[0].windows[0].history,undefined);
  assert.equal(probe.mock.callCount(),0);
  await assert.rejects(stat(db),{code:"ENOENT"});
  assert.equal((await toggle("history")).status,200);
  assert.equal((await toggle("daily")).status,200);
  const rich = (await (await view()).json()).accountUsage.accounts[0];
  assert.equal(rich.activity.days[0].tokens,123);
  assert.equal(rich.pools[0].windows[0].history.length,1);
  assert.equal(probe.mock.callCount(),1);
  assert.equal((await toggle("accountUsage",false)).status,200);
  assert.equal((await view()).status,403);
  const before = await stat(db);
  env.advance(360000);
  provider.usageLimits.checkedAt="2026-12-22T00:06:00Z";
  env.update({type:"providerStatuses",payload:{providers:[provider]}});
  assert.equal((await stat(db)).mtimeMs,before.mtimeMs);
  assert.equal((await toggle("localUsage")).status,200);
  assert.equal((await stat(join(dir,"usage-options.json"))).mode & 0o777,0o600);
  await daemon.close();
  daemon=await start();
  await next();
  assert.deepEqual(daemon.status().usageOptions,{localUsage:true,accountUsage:false,daily:false,history:false});
  assert.equal(probe.mock.callCount(),1);
});

test("the window API picks a folder natively and shares the daemon's binding with the private CLI",async t=>{
  const dir=await temporary(t),folder=await temporary(t);
  const provider={instanceId:"codex",driver:"codex",enabled:true,
    auth:{status:"authenticated",type:"chatgpt",email:"private@example.invalid"},
    usageLimits:{checkedAt:"2026-12-22T00:00:00Z",windows:[{kind:"weekly",usedPercent:15}]}};
  const env=environment(t,[provider]);
  env.advance(Date.parse(provider.usageLimits.checkedAt));
  const choose=t.mock.fn(async()=>folder);
  let key;
  const daemon=await startDaemon({...daemonOptions(dir,env.options),widgetOptions:{choose},
    discover:async()=>({port:1234,targets:[{id:"one"}]}),
    follow:async({target,keys})=>{key=keys.issue(target.id);return {close:()=>keys.revoke(target.id)};} });
  t.after(daemon.close);
  const invoke=async(body,credential=key)=>{
    const response=await fetch("http://127.0.0.1:"+daemon.port+"/v1/widget-sync",{method:"POST",
      headers:{"content-type":"application/json",origin:"t3code://app",[windowHeader]:credential},body:JSON.stringify(body)});
    const data=await response.json();
    assert.doesNotMatch(JSON.stringify(data),/private|@|folder|"key"|instanceId|\.sqlite/);
    return {status:response.status,data};
  };
  assert.equal((await invoke({action:"choose"},"bad")).status,401);
  assert.equal(choose.mock.callCount(),0);
  await localRequest(dir,"pair");
  await next();
  env.update({type:"settingsUpdated",payload:{settings:{providerInstances:{codex:{driver:"codex",usageAccess:"allowed"}}}}});
  const {data}=await invoke({action:"status"});
  assert.equal(data.configured,false);
  assert.equal(data.accounts.length,1);
  assert.ok(data.scope);
  const body={action:"setup",accounts:"codex:1",scope:data.scope,aliasRevision:data.aliasRevision,binding:null};
  assert.equal((await invoke({...body,folder})).status,409);
  const picked=await invoke({action:"choose"});
  assert.equal(picked.data.script.state,"missing");
  await assert.rejects(stat(join(folder,"IrisRail.js")),{code:"ENOENT"});
  const saved=await invoke({...body,choice:picked.data.choice});
  assert.equal(saved.status,200);
  assert.equal(saved.data.auto,false);
  assert.equal(saved.data.summary.accounts,1);
  assert.equal(saved.data.script.state,"current");
  assert.equal((await localRequest(dir,'widget-sync {"action":"sync"}')).accounts,1);
  assert.equal(daemon.status().usageOptions.accountUsage,false);
  assert.equal(daemon.status().usageOptions.history,false);
  await assert.rejects(stat(join(dir,"quota-history.sqlite")),{code:"ENOENT"});
  env.disconnect();
  await next();
  assert.equal((await invoke({action:"stop",binding:saved.data.binding})).data.configured,false);
  await assert.rejects(stat(join(dir,"scriptable.json")),{code:"ENOENT"});
});

test("menu updates require an authorized desktop window, and the disabled path starts no helper", async t => {
  const dir = await temporary(t);
  let credential;
  const daemon = await startDaemon({ ...daemonOptions(dir, environment(t).options),
    discover: async () => ({ port: 1234, targets: [{ id: "menu" }] }),
    follow: async ({ target, keys }) => {
      credential = keys.issue(target.id);
      return { close: () => keys.revoke(target.id) };
    } });
  t.after(daemon.close);
  const post = (key, body) => fetch("http://127.0.0.1:" + daemon.port + "/v1/menu-bar", {
    method: "POST", headers: { "content-type": "application/json", origin: "t3code://app", [windowHeader]: key },
    body: JSON.stringify(body)
  });
  assert.equal((await post("invalid", { enabled: false })).status, 401);
  if (process.platform === "darwin") {
    assert.equal(daemon.status().menuBar, true);
    const revision = daemon.status().menuBarRevision;
    assert.equal(typeof revision, "string");
    assert.equal((await post(credential, { enabled: true, title: "private" })).status, 400);
    assert.deepEqual(await (await post(credential, { enabled: false })).json(), { enabled: false });
    assert.equal(daemon.status().menuBarRevision, revision);
  } else assert.equal((await post(credential, { enabled: false })).status, 503);
});
