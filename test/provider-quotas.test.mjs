import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { accountKey, antigravityProbe, codexProbe, instanceRoute, readRoutes } from "../src/desktop/quota-probes.mjs";
import { antigravityQuota, createProviderQuotas } from "../src/desktop/provider-quotas.mjs";
import { subscriptionView } from "../src/adapters/metrics.mjs";
import { next, temporary } from "./fixtures.mjs";

const email = "SYNTHETIC@example.invalid";
const codex = { instanceId: "codex", driver: "codex", auth: { status: "authenticated", type: "chatgpt", email, label: "ChatGPT Pro 500 Subscription" },
  usageLimits: { windows: [], unavailable: { reason: "unsupported" } } };
const limits = { rateLimits: { secondary: { usedPercent: 99, windowDurationMins: 10080 } },
  rateLimitsByLimitId: { codex: { primary: { usedPercent: 37, windowDurationMins: 300 }, secondary: { usedPercent: 11, windowDurationMins: 10080, resetsAt: 1893456000 },
    credits: { hasCredits: true, balance: "19632.08" }, rateLimitResetCredits: { availableCount: 2 } } } };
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
  assert.deepEqual(Object.values(routes).map(item => item.proxy), [false, true, true, true, false]);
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
  const cold = await service.view(); assert.equal(cold.codex.status, "loading"); assert.equal(cold["sample-proxy"].status, "proxy");
  const reads = [service.refresh("codex"), service.refresh("codex")]; await next(); assert.equal(probe.mock.callCount(), 1);
  gate.resolve(reply);
  const [one, two] = await Promise.all(reads); assert.deepEqual(one, two);
  assert.equal(one.plan, "Pro 套餐"); assert.equal(one.creditsBalance, 19632.08); assert.equal(one.resetCredits, 2);
  assert.deepEqual(one.pools.default.windows.map(item => item.remainingPercent), [63, 89]);
  assert.equal(one.pools.default.windows[1].resetsAt, "2030-01-01T00:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(one), /@|fixture\/shadow|account|email/i);
  time += 89999; assert.deepEqual((await service.view()).codex, one); assert.equal(probe.mock.callCount(), 1);
  time++; gate = Promise.withResolvers(); assert.equal((await service.view()).codex.stale, true);
  gate.reject(new Error("fixture")); await next();
  time += 19999; assert.equal((await service.view()).codex.stale, true); assert.equal(probe.mock.callCount(), 2);
  time++; gate = Promise.withResolvers(); await service.view(); assert.equal(probe.mock.callCount(), 3);
  settings = { ...settings, codex: { proxy: true } };
  assert.equal((await service.view()).codex.status, "proxy"); gate.resolve(reply); await next();
  assert.equal((await service.refresh("codex")).pools, undefined); assert.equal(changed.mock.callCount(), 2);
  await assert.rejects(service.refresh("missing"), /没有此账号/);
});

test("native Codex windows render immediately, identity conflicts erase all local figures, and key-based accounts never spawn", async t => {
  const native = { id: "week", kind: "weekly", usedPercent: 4 };
  const probe = t.mock.fn(async () => ({ ...reply, account: { key: accountKey("different@example.invalid") } }));
  const service = createProviderQuotas({ environmentId: "a", settingsReader: ids => Object.fromEntries(ids.map(id => [id, {}])), codexProbe: probe });
  t.after(service.close);
  service.update({ type: "snapshot", config: { providers: [{ ...codex, usageLimits: { windows: [native] } },
    ...["apiKey", "customEndpoint"].map(type => ({ ...codex, instanceId: type, auth: { ...codex.auth, type } }))] } });
  const first = await service.view(); assert.equal(first.codex.pools.default.windows[0].remainingPercent, 96);
  await next(); const conflict = (await service.view()).codex;
  assert.equal(conflict.status, "externalUsage"); assert.ok(conflict.externalUsage.url); assert.equal(conflict.pools, undefined);
  assert.equal(conflict.creditsBalance, undefined); assert.equal(first.apiKey.status, "proxy"); assert.equal(first.customEndpoint.status, "proxy");
  assert.equal(probe.mock.callCount(), 1);
});

test("Antigravity buckets and unauthenticated profiles remain scoped to each environment and instance", async t => {
  const ids = ["antigravity", "demo_secondary", "fixture_pro_1m", "logged-out"];
  const services = ["a", "b"].map(environmentId => {
    const service = createProviderQuotas({ environmentId, antigravityProbe: async ({ environmentId, instanceId }) => instanceId === "logged-out" ?
      { unauthenticated: true } : agy(instanceId, (environmentId === "a" ? 0.20 : 0.60) + ids.indexOf(instanceId) / 10) });
    service.update({ type: "snapshot", config: { providers: ids.map(instanceId => ({ instanceId, name: `Name_${instanceId}`, driver: "antigravity" })) } });
    t.after(service.close); return service;
  });
  await Promise.all(services.map(service => service.view())); await next();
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
  await writeFile(join(home, ".gemini", "fixture-global-quota.json"), '{"remaining":99}');
  await writeFile(join(paths, "active.json"), '{"releaseId":"fixture"}');
  const profile = id => join(stateDir, "providers", "antigravity", createHash("sha256").update(id).digest("hex"), "antigravity-acp");
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (originalHome == null) delete process.env.HOME; else process.env.HOME = originalHome; });
  await writeFile(join(release, "antigravity"), `#!${process.execPath}
const assert = require("node:assert/strict");
assert.equal(process.cwd(), require("node:fs").realpathSync(${JSON.stringify(tmpdir())}));
assert.equal(process.env.HOME, ${JSON.stringify(home)});
for (const name of ["SSH_CONNECTION","AGY_ACP_FORCE_FILE_STORAGE","AGY_CLI_FORCE_FILE_TOKEN_STORAGE"]) assert.equal(process.env[name], undefined);
assert.equal(process.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true"); assert.equal(process.env.BROWSER, "/usr/bin/false");
assert.deepEqual(process.argv.slice(3), ["-p","/usage","--output-format","json"]);
process.stdin.resume().on("end", () => {
  if (!process.argv.some(arg => arg.startsWith("--gemini_dir="))) {
    console.log(require("node:fs").readFileSync(require("node:path").join(process.env.HOME, ".gemini", "fixture-global-quota.json"), "utf8")); return;
  }
  if (process.argv[2] === ${JSON.stringify(`--gemini_dir=${profile("empty")}`)}) { process.stderr.write("Authentication required"); process.exitCode = 1; return; }
  assert.equal(process.argv[2], ${JSON.stringify(`--gemini_dir=${profile("first")}`)});
  console.log(${JSON.stringify(JSON.stringify(agy("first")))});
});
`, { mode: 0o700 });
  assert.equal(antigravityQuota(await antigravityProbe({ instanceId: "first", stateDir, toolsDir })).pools.gemini.windows[0].remainingPercent, 43);
  assert.deepEqual(await antigravityProbe({ instanceId: "empty", stateDir, toolsDir }), { unauthenticated: true });
  const binary = join(dir, "codex");
  await writeFile(binary, `#!/usr/bin/env node
const assert = require("node:assert/strict"), {createInterface} = require("node:readline");
assert.deepEqual(process.argv.slice(2), ["app-server"]); assert.equal(process.env.CODEX_HOME, ${JSON.stringify(home)});
let index = 0; const order = ["initialize","initialized","account/read","account/rateLimits/read"];
createInterface({input:process.stdin}).on("line", line => {
  const request = JSON.parse(line); assert.equal(request.method, order[index++]);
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

test("a hanging sign-in prompt and its descendant are killed at the eight-second deadline", { timeout: 15000 }, async t => {
  const dir = await temporary(t), toolsDir = join(dir, "tools");
  const install = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`), release = join(install, "versions", "fixture");
  await mkdir(release, { recursive: true }); await writeFile(join(install, "active.json"), '{"releaseId":"fixture"}');
  const proof = join(dir, "escaped");
  await writeFile(join(release, "antigravity"), `#!${process.execPath}
require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(`setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(proof)}, "escaped"), 8500)`)}], {stdio:"ignore"});
process.stderr.write("Authentication required");
setTimeout(() => {}, 60000);
`, { mode: 0o700 });
  const start = Date.now();
  assert.deepEqual(await antigravityProbe({ instanceId: "empty", toolsDir, stateDir: dir }), { unauthenticated: true });
  assert.ok(Date.now() - start >= 7900);
  await new Promise(resolve => setTimeout(resolve, 1000));
  await assert.rejects(access(proof), { code: "ENOENT" });
});
