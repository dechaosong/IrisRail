import { version as pluginVersion } from "../src/version.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { accountKey, antigravityProbe, codexProbe, instanceRoute, readRoutes } from "../src/desktop/quota-probes.mjs";
import { antigravityQuota, codexQuota, createProviderQuotas } from "../src/desktop/provider-quotas.mjs";
import { accountOverview, subscriptionView } from "../src/adapters/metrics.mjs";
import { next, temporary } from "./fixtures.mjs";

const email = "SYNTHETIC@example.invalid";
const codex = { instanceId: "codex", driver: "codex", auth: { status: "authenticated", type: "chatgpt", email, label: "ChatGPT Pro 500 Subscription" },
  usageLimits: { windows: [], unavailable: { reason: "unsupported" } } };
const limits = { rateLimits: { secondary: { usedPercent: 99, windowDurationMins: 10080 } },
  rateLimitsByLimitId: { codex: { primary: { usedPercent: 37, windowDurationMins: 300 }, secondary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: 1893456000 },
    credits: { hasCredits: true, balance: "19632.08" } } },
  rateLimitResetCredits: { availableCount: 2, credits: [{ status: "available", expiresAt: null }, { status: "available", expiresAt: 1893456000 }] } };
const reply = { account: { key: accountKey(email.toLowerCase()), planType: "plus" }, limits };
const agyGroups = remaining => [
  { name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: remaining, reset_time: "1970-01-01T00:00:00Z" },
    { id: "gemini-5h", window: "5h", remaining_fraction: 0.63 }] },
  { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.93 }, { id: "3p-5h", window: "5h", remaining_fraction: 1 }] }
];
const agy = (id, remaining = 0.43) => id === "antigravity" ?
  { conversation_id: "", status: "SUCCESS", response: "Usage", command: { name: "usage", data: { description: "Usage quota remaining per model group.", groups: agyGroups(remaining) } } } :
  { result: JSON.stringify({ quota: { groups: agyGroups(remaining) } }), num_turns: 0 };

test("settings project only routing fields and detect quoted overrides, API keys and trusted endpoints", async t => {
  const dir = await temporary(t);
  const instances = { official: { config: { launchArgs: ['-c', 'model_provider="openai"'], binaryPath: "/fixture/codex", homePath: "/fixture/home" } },
    proxy: { config: { launchArgs: '-c "model_provider=\\"magpie\\""' } }, base: { config: { launchArgs: ['-c', 'model_providers.other.base_url="https://fixture.invalid"'] } },
    custom: { environment: [{ name: "OPENAI_BASE_URL", value: "https://api.openai.com.fixture.invalid/v1" }] },
    normal: { environment: { OPENAI_BASE_URL: "https://api.openai.com/v1", CODEX_HOME: "/fixture/env-home", UNRELATED: "discard-me" } } };
  await writeFile(join(dir, "settings.json"), JSON.stringify({ providerInstances: instances }));
  const routes = await readRoutes(Object.keys(instances), dir);
  assert.deepEqual(Object.values(routes).map(item => item.proxy), [false, true, false, true, false]);
  assert.equal(routes.normal.home, "/fixture/env-home"); assert.equal(routes.official.binary, "/fixture/codex");
  assert.doesNotMatch(JSON.stringify(routes), /discard-me|launchArgs|BASE_URL|fixture.invalid/);
});

test("Codex single flight, success TTL, stale failure backoff and proxy invalidation span view and forced refresh", async t => {
  let gate = Promise.withResolvers(), time = 1000, settings = { codex: { shadowHome: "/fixture/shadow" }, "sample-proxy": instanceRoute({ config: { launchArgs: 'model_provider="magpie"' } }) };
  const probe = t.mock.fn(async options => { assert.equal(options.home, "/fixture/shadow"); return gate.promise; });
  const changed = t.mock.fn();
  const service = createProviderQuotas({ environmentId: "local", now: () => time, changed, settingsReader: () => settings, codexProbe: probe });
  t.after(service.close);
  service.update({ type: "snapshot", config: { providers: [codex, { ...codex, instanceId: "sample-proxy" }] } });
  const idle = await service.view(); assert.equal(idle.codex.status, "idle"); assert.equal(idle["sample-proxy"].status, "proxy");
  const cold = await service.view("codex"); assert.equal(cold.codex.status, "loading");
  const reads = [service.refresh("codex"), service.refresh("codex")]; await next(); assert.equal(probe.mock.callCount(), 1);
  gate.resolve(reply);
  const [one, two] = await Promise.all(reads); assert.deepEqual(one, two);
  assert.equal(one.plan, "Pro 套餐"); assert.equal(one.creditsBalance, 19632.08); assert.equal(one.resetCredits, 2);
  assert.deepEqual(one.resetCreditExpiries, ["2030-01-01T00:00:00.000Z", null]);
  assert.deepEqual(one.pools.default.windows.map(item => item.remainingPercent), [63, 89]);
  assert.equal(one.pools.default.windows[1].resetsAt, "2030-01-01T00:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(one), /@|fixture\/shadow|account|email/i);
  time += 299999; assert.deepEqual((await service.view("codex")).codex, one); assert.equal(probe.mock.callCount(), 1);
  time++; gate = Promise.withResolvers(); assert.equal((await service.view("codex")).codex.stale, true);
  gate.reject(new Error("fixture")); await next();
  assert.deepEqual((await service.view()).codex, { ...one, stale: true, refreshFailed: true });
  time += 59999; assert.equal((await service.view("codex")).codex.stale, true); assert.equal(probe.mock.callCount(), 2);
  time++; gate = Promise.withResolvers(); await service.view("codex"); await next(); assert.equal(probe.mock.callCount(), 3);
  settings = { ...settings, codex: { proxy: true } };
  assert.equal((await service.view()).codex.status, "proxy"); gate.resolve(reply); await next();
  assert.equal((await service.refresh("codex")).pools, undefined); assert.equal(changed.mock.callCount(), 4);
  await assert.rejects(service.refresh("missing"), /没有此账号/);
});

test("native Codex windows render immediately, identity conflicts erase all local figures, and key-based accounts never spawn", async t => {
  const native = { id: "week", kind: "weekly", usedPercent: 4 };
  const probe = t.mock.fn(async () => ({ ...reply, account: { key: accountKey("different@example.invalid") } }));
  const service = createProviderQuotas({ environmentId: "a", settingsReader: ids => Object.fromEntries(ids.map(id => [id, {}])), codexProbe: probe });
  t.after(service.close);
  service.update({ type: "snapshot", config: { providers: [{ ...codex, usageLimits: { windows: [native] } },
    ...["apiKey", "customEndpoint"].map(type => ({ ...codex, instanceId: type, auth: { ...codex.auth, type } }))] } });
  const first = await service.view("codex"); assert.equal(first.codex.pools.default.windows[0].remainingPercent, 96);
  await next(); const conflict = (await service.view()).codex;
  assert.equal(conflict.status, "externalUsage"); assert.ok(conflict.externalUsage.url); assert.equal(conflict.pools, undefined);
  assert.equal(conflict.creditsBalance, undefined); assert.equal(first.apiKey.status, "proxy"); assert.equal(first.customEndpoint.status, "proxy");
  assert.equal(probe.mock.callCount(), 1);
});

test("Antigravity buckets and unauthenticated profiles remain scoped to each environment and instance", async t => {
  const ids = ["antigravity", "demo_secondary", "demo_wide", "logged-out"];
  const services = ["a", "b"].map(environmentId => {
    const service = createProviderQuotas({ environmentId, antigravityProbe: async ({ environmentId, instanceId }) => instanceId === "logged-out" ?
      { unauthenticated: true } : agy(instanceId, (environmentId === "a" ? 0.20 : 0.60) + ids.indexOf(instanceId) / 10) });
    service.update({ type: "snapshot", config: { providers: ids.map(instanceId => ({ instanceId, name: `Name_${instanceId}`, driver: "antigravity" })) } });
    t.after(service.close); return service;
  });
  for (const service of services) assert.ok(Object.values(await service.view()).every(item => item.status === "idle"));
  await Promise.all(services.flatMap(service => ids.map(id => service.refresh(id))));
  const [left, right] = await Promise.all(services.map(service => service.view()));
  assert.equal(left.antigravity.label, "Name_antigravity");
  for (const [index, id] of ids.slice(0, 3).entries()) {
    for (const [quotas, base] of [[left, 20], [right, 60]]) {
      for (const [model, expected] of [["gemini-fast", base + index * 10], ["orchestrator", base + index * 10], ["Claude-opus", 93], ["GPT-fast", 93]]) {
        const bound = subscriptionView({ quotas }, { instanceId: id, model }, true);
        assert.equal(Math.round(bound.week.remainingPercent), expected); assert.ok(bound.otherPool);
        assert.equal(bound.week.resetsAt, undefined);
      }
    }
  }
  assert.equal(left["logged-out"].status, "unauthenticated"); assert.equal(left["logged-out"].pools, undefined);
});

test("the actual stdio probes run only fixture binaries, select isolated homes and terminate on response", async t => {
  const dir = await temporary(t), toolsDir = join(dir, "tools"), stateDir = join(dir, "userdata"), home = join(dir, "home");
  const paths = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`), release = join(paths, "versions", "fixture");
  await mkdir(release, { recursive: true }); await mkdir(join(home, ".gemini"), { recursive: true });
  await writeFile(join(home, ".gemini", "fixture-global-quota.json"), JSON.stringify(agy("global", 0.99)));
  await writeFile(join(paths, "active.json"), '{"releaseId":"fixture"}');
  const profile = id => join(stateDir, "providers", "antigravity", createHash("sha256").update(id).digest("hex"), "antigravity-acp");
  for (const [id, remaining] of [["file-auth", 0.77], ["other-file", 0.26], ["first", 0.43]]) {
    const location = id === "first" ? join(profile(id), "antigravity-cli") : profile(id);
    await mkdir(location, { recursive: true });
    await writeFile(join(location, "antigravity-oauth-token"), "fixture-token", { mode: 0o600 });
    await writeFile(join(location, "fixture-usage.json"), JSON.stringify(agy(id, remaining)));
  }
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (originalHome == null) delete process.env.HOME; else process.env.HOME = originalHome; });
  await writeFile(join(release, "antigravity"), `#!${process.execPath}
const assert = require("node:assert/strict");
assert.equal(process.cwd(), require("node:fs").realpathSync(${JSON.stringify(tmpdir())}));
assert.equal(process.env.HOME, ${JSON.stringify(home)});
assert.equal(process.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true"); assert.equal(process.env.AGY_CLI_NONINTERACTIVE_HEADLESS, "true");
const fs = require("node:fs"), path = require("node:path"), child = require("node:child_process");
const blockers = process.env.PATH.split(path.delimiter)[0];
assert.equal(path.dirname(process.env.BROWSER), blockers);
assert.equal(fs.statSync(blockers).mode & 0o777, 0o700);
assert.equal(fs.statSync(blockers).uid, process.getuid());
for (const name of ["open", "xdg-open", "osascript", "gio", "sensible-browser", process.env.BROWSER]) {
  const result = child.spawnSync(name, ["https://fixture.invalid/?token=do-not-echo"], {encoding:"utf8"});
  assert.equal(result.status, 1); assert.equal(result.stdout, ""); assert.equal(result.stderr.trim(), "IRISRAIL_BROWSER_BLOCKED");
}
assert.deepEqual(process.argv.slice(3), ["-p","/usage","--output-format","json"]);
process.stdin.resume().on("end", () => {
  if (process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE !== "1" || !process.argv[2].startsWith("--gemini_dir=")) {
    console.log(fs.readFileSync(path.join(process.env.HOME, ".gemini", "fixture-global-quota.json"), "utf8")); return;
  }
  const passedDir = process.argv[2].slice("--gemini_dir=".length);
  if (passedDir === ${JSON.stringify(profile("browser"))}) {
    process.stdout.write("IRISRAIL_BROWSER_"); setTimeout(() => process.stdout.write("BLOCKED"), 10);
    setTimeout(() => {}, 60000); return;
  }
  const location = path.join(passedDir, "antigravity-cli");
  if (!fs.existsSync(path.join(location, "antigravity-oauth-token"))) { process.stderr.write("Authentication required"); process.exitCode = 1; return; }
  console.log(fs.readFileSync(path.join(location, "fixture-usage.json"), "utf8"));
});
`, { mode: 0o700 });
  for (const [instanceId, remaining] of [["first", 43], ["file-auth", 77], ["other-file", 26], ["file-auth", 77]]) {
    const raw = await antigravityProbe({ instanceId, stateDir, toolsDir });
    assert.equal(antigravityQuota(raw).pools.gemini.windows[0].remainingPercent, remaining);
  }
  assert.deepEqual(await antigravityProbe({ instanceId: "empty", stateDir, toolsDir }), { unauthenticated: true });
  assert.deepEqual(await antigravityProbe({ instanceId: "browser", stateDir, toolsDir }), { interactionRequired: true });
  const binary = join(dir, "codex");
  await writeFile(binary, `#!/usr/bin/env node
const assert = require("node:assert/strict"), {createInterface} = require("node:readline");
assert.deepEqual(process.argv.slice(2), ["app-server"]); assert.equal(process.env.CODEX_HOME, ${JSON.stringify(home)});
let index = 0; const order = ["initialize","initialized","account/read","account/rateLimits/read"];
createInterface({input:process.stdin}).on("line", line => {
  const request = JSON.parse(line); assert.equal(request.method, order[index++]);
  if (request.id === 1) assert.equal(request.params.clientInfo.version, ${JSON.stringify(pluginVersion)});
  const result = request.id === 2 ? {account:{type:"chatgpt",email:${JSON.stringify(email)},planType:"plus"}} :
    request.id === 3 ? ${JSON.stringify(limits)} : {};
  if (request.id) console.log(JSON.stringify({id:request.id,result}));
});
`, { mode: 0o700 });
  const originalPath = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  try { assert.deepEqual(await codexProbe({ binary, home }), reply); }
  finally { if (originalPath == null) delete process.env.PATH; else process.env.PATH = originalPath; }
  const managed = join(toolsDir, "codex", "1.2.3", "bin");
  await mkdir(managed, { recursive: true }); await copyFile(binary, join(managed, "codex"));
  await writeFile(join(toolsDir, "codex", "active.json"), '{"version":"1.2.3"}');
  assert.deepEqual(await codexProbe({ binary: join(dir, "retired"), toolsDir, home }), reply);
});

test("a split sign-in signal terminates the hanging process group immediately", { timeout: 5000 }, async t => {
  const dir = await temporary(t), toolsDir = join(dir, "tools");
  const install = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`), release = join(install, "versions", "fixture");
  await mkdir(release, { recursive: true }); await writeFile(join(install, "active.json"), '{"releaseId":"fixture"}');
  const proof = join(dir, "escaped");
  await writeFile(join(release, "antigravity"), `#!${process.execPath}
require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(proof)}, "escaped"), 450)`)}], {stdio:"ignore"});
process.stderr.write("verify your ");
setTimeout(() => process.stderr.write("Google account"), 15);
setTimeout(() => {}, 60000);
`, { mode: 0o700 });
  const start = Date.now();
  assert.deepEqual(await antigravityProbe({ instanceId: "empty", toolsDir, stateDir: dir }), { unauthenticated: true });
  assert.ok(Date.now() - start < 3000);
  await new Promise(resolve => setTimeout(resolve, 600));
  await assert.rejects(access(proof), { code: "ENOENT" });
});

test("AGY demand is scoped and its queue waits for an aborted task to finish across quota services", async t => {
  const gate = Promise.withResolvers(), started = [], signals = [];
  const probe = async ({ instanceId, signal }) => {
    started.push(instanceId); signals.push(signal);
    return instanceId === "first" ? gate.promise : agy(instanceId);
  };
  const providers = (...ids) => ids.map(instanceId => ({ instanceId, driver: "antigravity" }));
  const first = createProviderQuotas({ environmentId: "a", antigravityProbe: probe });
  const second = createProviderQuotas({ environmentId: "b", antigravityProbe: probe });
  t.after(() => { gate.resolve(agy("first")); first.close(); second.close(); });
  first.update({ type: "snapshot", config: { providers: providers("first", "never") } });
  second.update({ type: "snapshot", config: { providers: providers("queued", "last") } });
  assert.deepEqual(Object.values(await first.view()).map(item => item.status), ["idle", "idle"]);
  await first.view("first");
  const pending = second.refresh("queued");
  await next();
  assert.deepEqual(started, ["first"]);
  first.close();
  assert.ok(signals[0].aborted);
  second.update({ type: "snapshot", config: { providers: providers("last") } });
  const last = second.refresh("last");
  await next();
  assert.deepEqual(started, ["first"]);
  const removed = assert.rejects(pending, /账号配置已更换/);
  gate.resolve(agy("first"));
  await removed;
  assert.equal((await last).status, "ready");
  assert.deepEqual(started, ["first", "last"]);
});

test("AGY sign-in results back off for failureTtl on active demand and recover automatically or on auth change", async t => {
  let time = 0;
  const probe = t.mock.fn(async () => ({ unauthenticated: true }));
  const service = createProviderQuotas({ environmentId: "a", antigravityProbe: probe, now: () => time });
  t.after(service.close);
  const provider = { instanceId: "agy", driver: "antigravity", auth: { status: "authenticated", email: "one@fixture.invalid" } };
  const update = raw => service.update({ type: "providerStatusDeltas", payload: { providers: [raw] } });
  update(provider);
  assert.equal((await service.view("agy")).agy.status, "loading");
  await next();
  time += 59999;
  update({ ...provider, displayName: "Renamed" });
  assert.equal((await service.view("agy")).agy.status, "unauthenticated");
  assert.equal(probe.mock.callCount(), 1);
  probe.mock.mockImplementation(async () => agy("agy"));
  time += 1;
  await service.view("agy");
  await next();
  assert.equal((await service.view()).agy.status, "ready");
  assert.equal(probe.mock.callCount(), 2);
  probe.mock.mockImplementation(async () => ({ interactionRequired: true }));
  assert.equal((await service.refresh("agy")).status, "interactionRequired");
  assert.equal(probe.mock.callCount(), 3);
  update({ ...provider, auth: { ...provider.auth, email: "two@fixture.invalid" } });
  probe.mock.mockImplementation(async () => agy("agy"));
  await service.view("agy");
  await next();
  assert.equal((await service.view()).agy.status, "ready");
  assert.equal(probe.mock.callCount(), 4);
});

test("an Antigravity reset expires the reading before the five-minute cache and keeps the other bucket independent", async t => {
  let time = Date.parse("2026-12-01T10:00:00Z");
  const reset = time + 30000, refreshed = Promise.withResolvers();
  const packet = remaining => ({ buckets: [
    { id: "gemini-5h", remaining_fraction: remaining, reset_time: new Date(reset).toISOString() },
    { id: "gemini-weekly", remaining_fraction: 0.71 }
  ] });
  const probe = t.mock.fn(async () => time < reset ? packet(0.42) : refreshed.promise);
  const service = createProviderQuotas({ environmentId: "test", now: () => time, antigravityProbe: probe, settingsReader: () => ({}) });
  t.after(service.close);
  service.update({ type: "snapshot", config: { providers: [{ instanceId: "left", driver: "antigravity" }] } });
  await service.refresh("left");
  time = reset - 1;
  assert.equal((await service.view("left")).left.stale, undefined);
  assert.equal(probe.mock.callCount(), 1);
  time = reset;
  const cached = (await service.view("left")).left;
  assert.equal(cached.stale, true);
  assert.equal(cached.pools.gemini.windows[0].remainingPercent, 42);
  refreshed.resolve(packet(0.98));
  await next();
  const current = (await service.view("left")).left;
  assert.deepEqual(current.pools.gemini.windows.map(item => item.remainingPercent), [98, 71]);
  assert.equal(probe.mock.callCount(), 2);
});

test("only the effective Codex route can authorize an official endpoint or an exact loopback bridge", () => {
  const launch = (...launchArgs) => ({ config: { launchArgs } });
  const route = (provider, target) => launch('-c', `model_provider="${provider}"`, '-c', `model_providers.${provider}.base_url="${target}"`);
  for (const base of ["http://127.0.0.1:3425/v1", "https://localhost/v1", "http://[::1]:3425/v1"]) {
    const result = instanceRoute(route("sample-proxy", base));
    assert.equal(result.proxy, false);
    assert.equal(result.loopbackBridge, true);
    assert.ok(!JSON.stringify(result).includes(base));
  }
  for (const base of ["http://127.1:3425", "http://127.0.0.2", "http://localhost.fixture.invalid", "http://localhost@fixture.invalid",
    "ftp://localhost", "http://2130706433", "http://%6cocalhost", "localhost:3425", "https://gateway.fixture.invalid", "http://api.openai.com"]) {
    const result = instanceRoute(route("sample-proxy", base));
    assert.equal(result.proxy, true, base);
    assert.equal(result.loopbackBridge, false, base);
  }
  assert.equal(instanceRoute(launch('openai_base_url="https://chatgpt.com/backend-api"')).proxy, false);
  assert.equal(instanceRoute({ config: { launchArgs: ['openai_base_url="https://chatgpt.com"'] },
    environment: { OPENAI_BASE_URL: "https://fixture.invalid" } }).proxy, false);
  assert.equal(instanceRoute({ environment: { OPENAI_BASE_URL: "http://localhost:3425" } }).loopbackBridge, true);
  assert.equal(instanceRoute(launch('model_provider="openai_token_sharing"')).proxy, true);
  assert.equal(instanceRoute(launch('model_provider="magpie"', 'model_providers.other.base_url="http://localhost"')).proxy, true);
});

test("loopback Codex accounts verify both identities and share probe work without sharing eligibility", async t => {
  const gate = Promise.withResolvers(), time = { value: 10 };
  const probe = t.mock.fn(() => gate.promise);
  const local = { proxy: false, loopbackBridge: true, binary: "/fixture/codex", home: "/fixture/home" };
  const settings = { one: local, two: { ...local, shadowHome: "/fixture/home/." }, missing: local, remote: { proxy: true },
    wrong: local, other: { ...local, home: "/fixture/other" } };
  const service = createProviderQuotas({ environmentId: "a", settingsReader: () => settings, now: () => time.value, codexProbe: probe });
  t.after(service.close);
  const providers = Object.keys(settings).map(instanceId => ({ ...codex, instanceId,
    auth: { ...codex.auth, email: instanceId === "missing" ? undefined : instanceId === "wrong" ? "other@example.invalid" : email } }));
  service.update({ type: "snapshot", config: { providers } });
  assert.equal((await service.view("missing")).missing.status, "unverified");
  assert.equal((await service.view("remote")).remote.status, "proxy");
  assert.equal(probe.mock.callCount(), 0);
  const pending = service.refresh("one");
  const rejected = assert.rejects(pending, /账号配置已更换/);
  const concurrent = service.refresh("two");
  await next();
  assert.equal(probe.mock.callCount(), 1);
  assert.equal(service.snapshot().two.status, "loading");
  service.update({ type: "snapshot", config: { providers: providers.slice(1) } });
  assert.equal(probe.mock.calls[0].arguments[0].signal.aborted, false);
  gate.resolve(reply);
  await rejected;
  assert.equal((await concurrent).status, "ready");
  const wrong = await service.refresh("wrong");
  assert.equal(wrong.status, "externalUsage"); assert.equal(wrong.pools, undefined); assert.equal(wrong.creditsBalance, undefined);
  assert.equal(probe.mock.callCount(), 1);
  probe.mock.mockImplementation(async () => ({ account: {}, limits }));
  const missingProbe = await service.refresh("other");
  assert.equal(missingProbe.status, "unverified"); assert.equal(missingProbe.pools, undefined);
  assert.equal(probe.mock.callCount(), 2);
  time.value += 5001;
  assert.equal((await service.refresh("two")).status, "unverified");
  assert.equal(probe.mock.callCount(), 3);
  assert.equal(service.snapshot().two.creditsBalance, undefined);
});

test("native ready windows stay visible as stale during initial revalidation and clear on identity changes", async t => {
  const gate = Promise.withResolvers();
  const provider = { ...codex, usageLimits: { windows: [{ id: "week", kind: "weekly", usedPercent: 12 }] } };
  const service = createProviderQuotas({ environmentId: "a", settingsReader: () => ({ codex: {} }), codexProbe: () => gate.promise });
  t.after(service.close);
  const delta = item => service.update({ type: "providerStatusDeltas", payload: { providers: [item] } });
  delta(provider);
  assert.equal((await service.view()).codex.status, "ready");
  const stale = service.snapshot("codex").codex;
  assert.equal(stale.status, "ready"); assert.equal(stale.stale, true);
  assert.equal(stale.pools.default.windows[0].remainingPercent, 88);
  delta({ ...provider, usageLimits: { windows: [{ id: "week", kind: "weekly", usedPercent: 14 }] } });
  assert.equal(service.snapshot().codex.pools.default.windows[0].remainingPercent, 86);
  delta({ ...codex, auth: { ...codex.auth, email: "new@example.invalid" } });
  assert.equal(service.snapshot().codex.status, "idle"); assert.equal(service.snapshot().codex.pools, undefined);
  gate.resolve(reply); await next();
  assert.equal(service.snapshot().codex.pools, undefined);
  delta({ ...codex, auth: { ...codex.auth, status: "unauthenticated" } });
  assert.equal(service.snapshot().codex.status, "unauthenticated");
});

test("a forced refresh keeps complete native readings stale until the shared probe settles", async t => {
  const gate = Promise.withResolvers(), began = Promise.withResolvers();
  const service = createProviderQuotas({ environmentId: "a", settingsReader: () => ({ codex: {} }),
    codexProbe: () => { began.resolve(); return gate.promise; } });
  t.after(() => { gate.resolve(reply); service.close(); });
  const provider = { ...codex, usageLimits: { windows: [{ id: "week", kind: "weekly", usedPercent: 20 }],
    credits: { hasCredits: true, balance: "42" } } };
  service.update({ type: "snapshot", config: { providers: [provider] } });
  assert.equal((await service.view("codex")).codex.creditsBalance, 42);
  const refresh = service.refresh("codex");
  await began.promise;
  const stale = service.snapshot().codex;
  assert.equal(stale.status, "ready"); assert.equal(stale.stale, true);
  assert.equal(stale.pools.default.windows[0].remainingPercent, 80);
  gate.resolve({ unauthenticated: true });
  assert.equal((await refresh).status, "unauthenticated");
  assert.equal(service.snapshot("codex").codex.pools, undefined);
  assert.equal(service.snapshot("codex").codex.creditsBalance, undefined);
});

test("expired complete Codex readings refresh once and stay current until T3 supplies newer readings", async t => {
  let time = Date.parse("2026-12-01T12:00:00Z");
  const probe = t.mock.fn(async () => reply);
  const service = createProviderQuotas({ environmentId: "local", now: () => time, settingsReader: () => ({ codex: {} }), codexProbe: probe });
  t.after(service.close);
  function publish(used, balance) {
    service.update({ type: "snapshot", config: { providers: [{ ...codex, usageLimits: {
      checkedAt: new Date(time).toISOString(), windows: [{ id: "week", kind: "weekly", usedPercent: used }],
      credits: { hasCredits: true, balance }, resetCredits: { availableCount: 0 } } }] } });
  }
  publish(40, 0);
  const initial = await service.refresh("codex", true);
  assert.equal(initial.creditsBalance, 0);
  assert.equal(probe.mock.callCount(), 0);
  time += 300001;
  const [updated, concurrent] = await Promise.all([service.refresh("codex", true), service.refresh("codex", true)]);
  assert.equal(probe.mock.callCount(), 1);
  assert.deepEqual(updated, concurrent);
  assert.deepEqual(updated.pools.default.windows.map(window => window.remainingPercent), [63, 89]);
  assert.equal(updated.creditsBalance, 19632.08);
  assert.equal(updated.checkedAt, new Date(time).toISOString());
  assert.deepEqual((await service.view()).codex, updated);
  assert.deepEqual(await service.refresh("codex", true), updated);
  time += 1000;
  publish(12, 18);
  const newer = await service.refresh("codex", true);
  assert.equal(newer.pools.default.windows[0].remainingPercent, 88);
  assert.equal(newer.creditsBalance, 18);
  time += 299500;
  assert.deepEqual(await service.refresh("codex", true), newer);
  assert.equal(probe.mock.callCount(), 1);
});

test("Codex reads only available card expiries from the account-level summary, even without windows or balance", () => {
  const read = summary => codexQuota({ windows: [] }, { limits: { rateLimitResetCredits: summary } });
  const partial = read({ availableCount: 4, credits: [{ status: "available", expiresAt: null },
    { status: "redeemed", expiresAt: 1800000000 }, { status: "available", expiresAt: 1900000000 },
    { status: "available", expiresAt: 1890000000 }, { status: "available" }] });
  assert.equal(partial.status, "ready"); assert.equal(partial.resetCredits, 4);
  assert.deepEqual(partial.resetCreditExpiries, [1890000000, 1900000000].map(s => new Date(s * 1000).toISOString()).concat(null));
  for (const credits of [null, [], [null, {}]]) {
    const one = read({ availableCount: 1, credits }); assert.equal(one.resetCredits, 1); assert.deepEqual(one.resetCreditExpiries, []);
  }
  assert.equal(read({ availableCount: 0, credits: [] }).resetCredits, 0);
  assert.equal(read(null).resetCredits, undefined);
  for (const key of ["rateLimitResetCredits", "resetCredits"]) {
    const limits = { rateLimits: { [key]: { availableCount: 1 } } };
    assert.equal(codexQuota({ windows: [] }, { limits }).resetCredits, 1);
    assert.equal(codexQuota({ windows: [] }, { limits: { ...limits, rateLimitResetCredits: null } }).resetCredits, undefined);
  }
  const now = Date.now(), due = new Date(now + 120000).toISOString();
  const host = { windows: [], checkedAt: new Date(now).toISOString(), credits: { resetCredits: 2, resetCreditExpiries: [due] } };
  assert.deepEqual(codexQuota(host, { limits: { rateLimitResetCredits: { availableCount: 2, credits: null } } }, false, now).resetCreditExpiries, [due]);
  assert.deepEqual(codexQuota(host, { limits: { rateLimitResetCredits: { availableCount: 0, credits: [] } } }, false, now).resetCreditExpiries, []);
  const windowsOnly = { limits: { rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300 } } } };
  assert.equal(codexQuota(host, windowsOnly, false, Date.parse(due)).resetCredits, undefined);
});

test("fresh T3 windows and complete reset cards still request this Codex instance's missing points", async t => {
  let now = Date.parse("2026-12-08T04:00:00Z");
  const host = { ...codex, usageLimits: { checkedAt: new Date(now).toISOString(),
    windows: [{ id: "week", kind: "weekly", usedPercent: 17 }], resetCredits: { availableCount: 0 } } };
  const bridge = { ...codex, instanceId: "bridge" };
  const routes = { codex: { home: "/fixture/plain" }, bridge: { home: "/fixture/bridge", loopbackBridge: true } };
  let balance = "0.001";
  const probe = t.mock.fn(async ({ home }) => home === routes.bridge.home ? reply : {
    account: reply.account, limits: { rateLimits: { credits: { hasCredits: true, balance } } }
  });
  const service = createProviderQuotas({ environmentId: "a", now: () => now, settingsReader: () => routes, codexProbe: probe });
  t.after(service.close);
  service.update({ type: "snapshot", config: { providers: [host, bridge] } });
  await service.refresh("bridge");
  const overview = async () => accountOverview({ quotas: await service.view() }, true, now)[0];
  const initial = await overview();
  assert.equal(initial.creditsBalance, undefined);
  assert.equal(initial.needsRefresh, true);
  assert.equal(probe.mock.callCount(), 1);
  const own = await service.refresh("codex", true);
  assert.equal(own.creditsBalance, 0.001);
  assert.equal(own.resetCredits, 0);
  assert.deepEqual(own.pools.default.windows.map(window => window.remainingPercent), [83]);
  assert.equal(service.snapshot().bridge.creditsBalance, 19632.08);
  assert.equal((await overview()).needsRefresh, false);
  now += 300001;
  balance = null;
  service.update({ type: "providerStatusDeltas", payload: { providers: [{ ...host,
    usageLimits: { ...host.usageLimits, checkedAt: new Date(now).toISOString() } }] } });
  assert.equal((await overview()).needsRefresh, true);
  assert.equal((await service.refresh("codex", true)).creditsBalance, undefined);
  assert.equal((await overview()).needsRefresh, false);
  await service.refresh("codex", true);
  assert.equal(probe.mock.callCount(), 3);
});

test("Codex points require a numeric metered balance and the scoped account", () => {
  const provider = { windows: [], account: reply.account.key, workspace: "workspace-a" };
  const reading = (credits, accountId = provider.workspace, limitId = "codex") => ({
    account: reply.account, limits: { accountId, rateLimits: { limitId, credits } }
  });
  const credits = { hasCredits: true, unlimited: false, balance: "0.125" };
  const points = (packet, host = provider) => codexQuota(host, packet).creditsBalance;
  assert.equal(points(reading(credits)), 0.125);
  for (const balance of [0, "0"]) for (const hasCredits of [true, false]) {
    assert.equal(points(reading({ ...credits, balance, hasCredits })), 0);
  }
  for (const change of [{ balance: null }, { balance: "" }, { balance: " " }, { balance: false },
    { balance: "0xff" }, { balance: "unavailable" }, { balance: -2 }, { unlimited: true }, { hasCredits: false }]) {
    assert.equal(points(reading({ ...credits, ...change })), undefined);
  }
  assert.equal(points(reading(credits, "workspace-b")), undefined);
  assert.equal(points(reading(credits, null)), undefined);
  assert.equal(points(reading(credits, provider.workspace, "other")), undefined);
  assert.equal(points(reading(credits), { windows: [] }), undefined);
  assert.equal(points({ ...reading(credits), account: {} }, { ...provider, workspace: undefined }), undefined);
  const packet = reading(credits);
  packet.limits.rateLimitsByLimitId = { codex: { credits: null } };
  assert.equal(points(packet), 0.125);
  packet.limits.rateLimits.limitId = "other";
  assert.equal(points(packet), undefined);
  delete packet.limits.rateLimits.limitId;
  assert.equal(points(packet), undefined);
  packet.limits.rateLimits.limitId = "codex";
  packet.limits.rateLimitsByLimitId.codex.credits = { hasCredits: true, balance: "0" };
  assert.equal(points(packet), 0);
});

test("a workspace switch under the same email discards an in-flight Codex balance", async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  let now = Date.parse("2026-12-08T05:00:00Z"), response = gate.promise;
  const service = createProviderQuotas({ environmentId: "a", now: () => now, settingsReader: () => ({ codex: {} }),
    codexProbe: () => { started.resolve(); return response; } });
  t.after(service.close);
  const publish = workspaceId => service.update({ type: "providerStatusDeltas", payload: { providers: [
    { ...codex, auth: { ...codex.auth, workspaceId } }
  ] } });
  publish("first");
  const pending = assert.rejects(service.refresh("codex"), /账号配置已更换/);
  await started.promise;
  const firstScope = service.snapshot().codex.quotaScope;
  publish("second");
  gate.resolve({ ...reply, limits: { ...limits, accountId: "first" } });
  await pending;
  const switched = await service.refresh("codex");
  assert.notEqual(firstScope, switched.quotaScope);
  assert.equal(switched.creditsBalance, undefined);
  now += 5001;
  response = { ...reply, limits: { ...limits, accountId: "second" } };
  assert.equal((await service.refresh("codex")).creditsBalance, 19632.08);
});

test("read per-card dates on demand behind fresh native totals and retain them across newer partial host summaries", async t => {
  let time = Date.parse("2026-12-01T12:00:00Z"), result = reply;
  const probe = t.mock.fn(async () => result);
  const service = createProviderQuotas({ environmentId: "a", now: () => time, settingsReader: () => ({ codex: {} }), codexProbe: probe });
  t.after(service.close);
  function host(availableCount, nextExpiresAt, email = codex.auth.email) {
    service.update({ type: "snapshot", config: { providers: [{ ...codex, auth: { ...codex.auth, email }, usageLimits: {
      checkedAt: new Date(time).toISOString(), windows: [{ id: "week", kind: "weekly", usedPercent: 22 }],
      credits: { hasCredits: true, balance: "42" }, resetCredits: { availableCount, nextExpiresAt } } }] } });
  }
  const due = "2030-01-01T00:00:00.000Z";
  host(2, due); const first = (await service.view()).codex;
  assert.equal(first.needsResetCardRead, true); assert.deepEqual(first.resetCreditExpiries, [due]); assert.equal(probe.mock.callCount(), 0);
  await service.refresh("codex", true); assert.equal(probe.mock.callCount(), 1);
  time += 1500; host(2, due);
  const current = (await service.view("codex")).codex;
  assert.deepEqual(current.resetCreditExpiries, [due, null]); assert.equal(current.creditsBalance, 42);
  assert.equal(current.needsResetCardRead, undefined); assert.equal(probe.mock.callCount(), 1);
  time += 7000; host(1, undefined); result = { ...reply, limits: { ...limits, rateLimitResetCredits: { availableCount: 1, credits: null } } };
  assert.deepEqual((await service.view()).codex.resetCreditExpiries, []);
  assert.deepEqual((await service.refresh("codex", true)).resetCreditExpiries, []);
  assert.equal(probe.mock.callCount(), 2);
  const fresh = await service.refresh("codex", true); assert.equal(probe.mock.callCount(), 2); assert.equal(fresh.resetCredits, 1);
  time += 1000; host(0, undefined, "another@example.invalid");
  const switched = (await service.view()).codex;
  assert.notEqual(switched.quotaScope, current.quotaScope); assert.equal(switched.resetCredits, 0); assert.deepEqual(switched.resetCreditExpiries, []);
});

test("Antigravity returns as soon as a split JSON object appears after a log line", { timeout: 5000 }, async t => {
  const dir = await temporary(t), toolsDir = join(dir, "tools");
  const install = join(toolsDir, "antigravity-acp", process.platform + "-" + process.arch);
  const release = join(install, "versions", "fixture");
  await mkdir(release, { recursive: true });
  await writeFile(join(install, "active.json"), '{"releaseId":"fixture"}');
  const output = JSON.stringify(agy("first")), point = Math.floor(output.length / 2);
  const source = ["#!" + process.execPath,
    "process.stdout.write(" + JSON.stringify("fixture ready\n" + output.slice(0, point)) + ");",
    "setTimeout(() => process.stdout.write(" + JSON.stringify(output.slice(point)) + "), 25);",
    "setTimeout(() => {}, 60000);"].join("\n");
  await writeFile(join(release, "antigravity"), source, { mode: 0o700 });
  assert.equal(antigravityQuota(await antigravityProbe({ instanceId: "first", toolsDir, stateDir: dir })).status, "ready");
});

test("disk quota cache writes private sanitized data, restores immediately, and rejects expired or changed accounts", async t => {
  const dir = await temporary(t), quotaCacheFile = join(dir, "quota-cache.json");
  let now = Date.parse("2026-11-29T09:00:00Z");
  const gate = Promise.withResolvers(), refreshGate = t.mock.fn(() => gate.promise);
  const open = (options = {}, provider = codex) => {
    const quotas = createProviderQuotas({ environmentId: "a", now: () => now,
      settingsReader: () => ({ codex: { shadowHome: "/fixture/private-home" } }), codexProbe: () => reply, ...options });
    quotas.update({ type: "snapshot", config: { providers: [provider] } });
    t.after(quotas.close);
    return quotas;
  };
  await open({ stateDir: dir }).refresh("codex");
  await assert.rejects(access(quotaCacheFile), { code: "ENOENT" });
  const writer = open({ quotaCacheFile });
  const ready = await writer.refresh("codex");
  await writer.flushCache();
  writer.close();
  const raw = await readFile(quotaCacheFile, "utf8");
  const values = Object.values(JSON.parse(raw));
  assert.deepEqual(Object.keys(values[0]).sort(), ["checkedAt", "creditsBalance", "plan", "pools", "quotaScope", "resetCreditExpiries", "resetCredits"]);
  assert.doesNotMatch(raw, /@|fixture|codex|private-home|SYNTHETIC/i);
  assert.equal((await stat(quotaCacheFile)).mode & 0o777, 0o600);
  now += 1000;
  const reader = open({ quotaCacheFile, codexProbe: refreshGate });
  assert.deepEqual((await reader.view()).codex, { ...JSON.parse(JSON.stringify(ready)), stale: true });
  assert.equal(refreshGate.mock.callCount(), 0);
  assert.deepEqual((await reader.view("codex")).codex, { ...JSON.parse(JSON.stringify(ready)), stale: true, refreshing: true });
  await next();
  assert.equal(refreshGate.mock.callCount(), 1);
  gate.resolve(reply);
  await reader.refresh("codex");
  await reader.flushCache();
  const different = open({ quotaCacheFile }, { ...codex, auth: { ...codex.auth, email: "different@fixture.invalid" } });
  assert.equal((await different.view()).codex.status, "idle");
  now += 7 * 86400000 + 1;
  const expired = open({ quotaCacheFile });
  assert.equal((await expired.view()).codex.status, "idle");
  await expired.refresh("codex");
  await expired.flushCache();
  assert.equal(Object.keys(JSON.parse(await readFile(quotaCacheFile, "utf8"))).length, 1);
});

test("upgrading rejects old Antigravity disk readings until each instance succeeds and keeps verified readings across restart", async t => {
  const dir = await temporary(t), quotaCacheFile = join(dir, "quota-cache.json");
  const providers = [codex, ...["left", "right"].map(instanceId => ({ instanceId, driver: "antigravity-acp" }))];
  function open(probe) {
    const service = createProviderQuotas({ environmentId: "local", quotaCacheFile, settingsReader: () => ({ codex: {} }),
      codexProbe: () => reply, antigravityProbe: probe });
    service.update({ type: "snapshot", config: { providers } });
    t.after(service.close);
    return service;
  }
  const old = open(() => agy("shared", 0.99));
  await Promise.all(providers.map(provider => old.refresh(provider.instanceId)));
  await old.flushCache();
  old.close();
  const legacy = JSON.parse(await readFile(quotaCacheFile, "utf8"));
  for (const record of Object.values(legacy)) delete record.quotaScope;
  await writeFile(quotaCacheFile, JSON.stringify(legacy));
  const gate = Promise.withResolvers(), reader = open(({ instanceId }) => instanceId === "left" ? gate.promise : agy("right", 0.26));
  t.after(() => gate.resolve(agy("left", 0.77)));
  const loading = await reader.view("left");
  assert.equal(loading.codex.pools.default.windows[1].remainingPercent, 89);
  assert.equal(loading.left.status, "loading");
  assert.equal(loading.left.pools, undefined);
  assert.equal(loading.right.pools, undefined);
  const refreshing = reader.refresh("left");
  gate.resolve(agy("left", 0.77));
  const left = await refreshing, right = await reader.refresh("right");
  assert.notEqual(left.quotaScope, right.quotaScope);
  await reader.flushCache();
  reader.close();
  const restarted = open(() => { throw Object.assign(new Error("offline"), { status: 403 }); });
  const cached = await restarted.view();
  assert.equal(cached.left.pools.gemini.windows[0].remainingPercent, 77);
  assert.equal(cached.right.pools.gemini.windows[0].remainingPercent, 26);
  assert.equal((await restarted.refresh("left")).refreshFailed, true);
  restarted.update({ type: "providerStatusDeltas", payload: { providers: [{ ...providers[1], auth: { email: "new@fixture.invalid" } }] } });
  const failed = await restarted.refresh("left");
  assert.notEqual(failed.quotaScope, left.quotaScope);
  assert.equal(failed.status, "unavailable");
  assert.equal(failed.pools, undefined);
  const signOut = open(() => ({ unauthenticated: true }));
  assert.equal((await signOut.refresh("right")).status, "unauthenticated");
  await signOut.flushCache();
  signOut.close();
  const afterSignOut = await open(() => assert.fail("unexpected probe")).view();
  assert.equal(afterSignOut.right.pools, undefined);
  assert.equal(afterSignOut.left.pools.gemini.windows[0].remainingPercent, 77);
});

test("only verified T3 logins get environment, workspace and instance specific AGY menu bindings", t => {
  function open(environmentId) {
    const service = createProviderQuotas({ environmentId, antigravityProbe: () => assert.fail("unexpected probe") });
    t.after(service.close);
    return (auth, instanceId = "one", enabled = true) => {
      const provider = { instanceId, driver: "antigravity-acp", enabled,
        auth: { status: "authenticated", type: "oauth-personal", ...auth } };
      service.update({ type: "snapshot", config: { providers: [provider] } });
      return service.snapshot()[instanceId];
    };
  }
  const read = open("local");
  const auth = { profileId: "synthetic-profile", workspaceId: "synthetic-workspace" };
  const first = read(auth);
  assert.match(first.menuScope, /^agy:[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(first), /synthetic|profileId|workspaceId/);
  assert.equal(open("local")(auth).menuScope, first.menuScope);
  assert.notEqual(open("other")(auth).menuScope, first.menuScope);
  assert.notEqual(read(auth, "second").menuScope, first.menuScope);
  const replacement = read({ ...auth, profileId: "replacement" });
  assert.notEqual(replacement.menuScope, first.menuScope);
  assert.notEqual(replacement.quotaScope, first.quotaScope);
  assert.notEqual(read({ ...auth, workspaceId: "other" }).menuScope, first.menuScope);
  assert.notEqual(read({ email, workspaceId: "one" }).menuScope, read({ email, workspaceId: "two" }).menuScope);
  assert.equal(read(auth, "one", false).menuScope, undefined);
  for (const missing of [{}, { email, status: "unknown" }, { email, type: "apiKey" }, { email, status: "unauthenticated" }]) {
    assert.equal(read(missing).menuScope, undefined);
  }
});

test("T3 0.1.14 native Antigravity windows keep Claude and Gemini apart before any probe", t => {
  const quotas = createProviderQuotas({ environmentId: "test", antigravityProbe: () => assert.fail("unexpected probe") });
  t.after(() => quotas.close());
  const provider = { driver: "antigravity", instanceId: "agy", usageLimits: { windows: [
    { id: "gemini-5h", kind: "session", windowDurationMins: 300, usedPercent: 97 },
    { id: "3p-5h", kind: "session", windowDurationMins: 300, usedPercent: 13 }
  ] } };
  quotas.update({ type: "snapshot", config: { providers: [provider] } });
  const frame = { quotas: quotas.snapshot(), config: { providers: [provider] } };
  for (const [model, remaining] of [["claude-opus", 87], ["gemini", 3]]) {
    assert.equal(subscriptionView(frame, { instanceId: "agy", model }, true).five.remainingPercent, remaining);
    assert.equal(subscriptionView({ config: frame.config }, { instanceId: "agy", model }).five.remainingPercent, remaining);
  }
  provider.usageLimits.windows.pop();
  quotas.update({ type: "snapshot", config: { providers: [provider] } });
  assert.equal(subscriptionView({ config: frame.config, quotas: quotas.snapshot() }, { instanceId: "agy", model: "claude-opus" }, true).five, undefined);
});

test("loopback Codex bridges with requires_openai_auth=false probe local ChatGPT quota, credits and forget cache on sign-out", async t => {
  const launch = (...launchArgs) => ({ config: { launchArgs } });
  const magpieRoute = instanceRoute({
    config: {
      launchArgs: '-c "model_provider=\\"sample-bridge\\"" -c "model_providers.sample-bridge.base_url=\\"http://127.0.0.1:3425/v1\\"" -c "model_providers.sample-bridge.requires_openai_auth=false"'
    }
  });
  assert.equal(magpieRoute.proxy, false);
  assert.equal(magpieRoute.loopbackBridge, true);
  assert.equal(magpieRoute.bridgeNoAuth, true);
  assert.equal(instanceRoute(launch('-c', 'model_provider="sample-bridge"', '-c', 'model_providers.sample-bridge.base_url="http://127.0.0.1:3425/v1"', '-c', 'model_providers.sample-bridge.requires_openai_auth=true')).bridgeNoAuth, undefined);
  assert.equal(instanceRoute(launch('-c', 'model_provider="sample-bridge"', '-c', 'model_providers.sample-bridge.base_url="http://127.0.0.1:3425/v1"', '-c', 'model_providers.other.requires_openai_auth=false')).bridgeNoAuth, undefined);
  assert.equal(instanceRoute(launch('-c', 'model_provider="sample-bridge"', '-c', 'model_providers.sample-bridge.base_url="https://gateway.fixture.invalid/v1"', '-c', 'model_providers.sample-bridge.requires_openai_auth=false')).bridgeNoAuth, undefined);

  const dir = await temporary(t);
  const quotaCacheFile = join(dir, "quota-cache.json");
  let probeResult = {
    account: reply.account,
    limits: {
      ...limits,
      rateLimitsByLimitId: { codex: { ...limits.rateLimitsByLimitId.codex, planType: "promax", credits: { hasCredits: true, balance: "19626.44" } } },
      rateLimitResetCredits: { availableCount: 1, credits: [{ status: "available", expiresAt: null }] }
    }
  };
  const probe = t.mock.fn(async () => probeResult);
  let now = Date.parse("2026-12-15T09:00:00Z");
  const open = () => {
    const service = createProviderQuotas({
      environmentId: "local",
      quotaCacheFile,
      now: () => now,
      settingsReader: () => ({
        bridge: { proxy: false, loopbackBridge: true, bridgeNoAuth: true, binary: "/fixture/codex", home: "/fixture/home" },
        strict: { proxy: false, loopbackBridge: true, binary: "/fixture/codex", home: "/fixture/home" },
        apiKeyBridge: { proxy: false, loopbackBridge: true, bridgeNoAuth: true, binary: "/fixture/codex", home: "/fixture/home" }
      }),
      codexProbe: probe
    });
    t.after(service.close);
    service.update({ type: "snapshot", config: { providers: [
      { instanceId: "bridge", driver: "codex", displayName: "Sample Bridge", enabled: true, auth: { status: "unknown" }, usageLimits: { unavailable: { reason: "unsupported" } } },
      { instanceId: "strict", driver: "codex", displayName: "Strict Bridge", enabled: true, auth: { status: "unknown" } },
      { instanceId: "apiKeyBridge", driver: "codex", displayName: "API Key Bridge", enabled: true, auth: { status: "authenticated", type: "apiKey" } }
    ] } });
    return service;
  };

  const service = open();
  const initial = await service.view();
  assert.equal(initial.strict.status, "unverified");
  assert.equal(initial.apiKeyBridge.status, "proxy");
  assert.equal(initial.bridge.status, "idle");

  const ready = await service.refresh("bridge");
  assert.equal(ready.status, "ready");
  assert.equal(ready.plan, "Pro 套餐");
  assert.equal(ready.creditsBalance, 19626.44);
  assert.equal(ready.resetCredits, 1);
  assert.equal(ready.pools.default.windows.length, 2);
  await service.flushCache();

  // Probe without a verified ChatGPT account key is still rejected as unverified.
  now += 6000;
  probeResult = { account: {}, limits };
  const anon = await service.refresh("bridge");
  assert.equal(anon.status, "unverified");
  assert.equal(anon.pools, undefined);
  assert.equal(anon.creditsBalance, undefined);

  // Signing out of local Codex clears the on-disk cache.
  now += 6000;
  probeResult = { unauthenticated: true };
  assert.equal((await service.refresh("bridge")).status, "unauthenticated");
  await service.flushCache();
  service.close();

  const restarted = open();
  const afterSignOut = await restarted.view();
  assert.equal(afterSignOut.bridge.status, "idle");
  assert.equal(afterSignOut.bridge.pools, undefined);
});
