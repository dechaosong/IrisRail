import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import * as zlib from "node:zlib";
import { temporary } from "./fixtures.mjs";
import { createUsageScanner, dayRange } from "../src/desktop/local-usage/scan.mjs";
import { historyRoots } from "../src/desktop/local-usage/roots.mjs";
import { reconcileAntigravity } from "../src/desktop/local-usage/antigravity.mjs";
import { usageClient } from "../src/desktop/local-usage/client.mjs";
import { createWidgetSource } from "../src/desktop/widget-source.mjs";
import { antigravityProfile } from "../src/desktop/quota-probes.mjs";

const timeZone = "Asia/Shanghai", at = "2025-12-20T15:59:58.000Z", later = "2025-12-20T16:00:01Z";
const base = { timeZone, lastDay:"2025-12-21", days:7 };
const line = (payload, type = "token_usage_record", timestamp = at) => JSON.stringify({ timestamp, type, payload }) + "\n";
const receipt = (id, model = "codex/gpt-6.3-astra") => ({ model, thread_id:"parent", turn_id:"one", response_id:id,
  usage:{ input_tokens:220, cached_input_tokens:150, cache_write_input_tokens:20, output_tokens:25,
    reasoning_output_tokens:9, total_tokens:245 } });
const sum = rows => rows.reduce((n, r) => n+r.input+r.output, 0);

test("Codex uses receipt or same turn, joins gateway across midnight and never rebills forks, cache or reasoning", async t => {
  const dir = await temporary(t), active = join(dir, "sessions", "2025"), archived = join(dir, "archived_sessions");
  const mp = join(dir, ".config/magpie"), kb = join(dir, ".local/share/kaboo");
  for (const d of [active, archived, join(mp,"usage-archive"), kb]) await mkdir(d, { recursive:true });
  const file = join(active,"rollout-a.jsonl");
  await writeFile(file, line({ id:"parent" },"session_meta") +
    line({ turn_id:"one", model:"gpt-6.3-astra" },"turn_context") + line({ turn_id:"two", model:"gpt-6.2-sol" },"turn_context") +
    line(receipt("a")) + line(receipt("b",null)) + line(receipt("c"), "token_usage_record", later) +
    line({ type:"token_count", info:{ last_token_usage:{ total_tokens:245 } } }, "event_msg") +
    line({ secret:"message content" },"response_item"));
  await writeFile(join(active,"rollout-b.jsonl"), line({ id:"fork" },"session_meta")+line(receipt("d")));
  const extra = line(receipt("a")) + line(receipt("e","sensitive-route"));
  if (zlib.zstdCompressSync) await writeFile(join(archived,"rollout-c.jsonl.zst"), zlib.zstdCompressSync(extra));
  else await writeFile(join(archived,"rollout-c.jsonl"), extra);
  const proxy = response_id => JSON.stringify({ response_id, t:later, status:200, agent:"codex", in:50,
    cache_read:150, cache_write:20, out:25, served:"gpt-6.2-sol" }) + "\n";
  await writeFile(join(mp, "usage-archive/usage-1.jsonl.gz"), zlib.gzipSync(proxy("a")+proxy("extra")));
  await writeFile(join(mp, "usage.jsonl"), proxy("extra"));
  await writeFile(join(kb,"ingest-bucket-snapshot.json"),JSON.stringify({ sample:JSON.stringify({
    bucketStart:at, source:"codex@demo", inputTokens:150, outputTokens:60, cachedInputTokens:450,
    cacheCreationInputTokens:60, reasoningOutputTokens:15, codexAppTokens:735, totalTokens:735 }) }));
  const scan = createUsageScanner(dir), args = { ...base, providers:["codex"], codexHomes:[dir,dir], compare:true };
  const report = await scan(args);
  assert.deepEqual(report.issues, []);
  assert.equal(sum(report.rows),980);
  assert.equal(report.days.at(-2).input,660);
  assert.equal(report.days.at(-2).conflicts,245);
  assert.equal(report.days.at(-2).inferred,245);
  assert.equal(report.days.at(-1).input,220);
  assert.equal(report.kaboo.days["2025-12-20"].codex,735);
  assert.equal(report.rows.find(r => r.model === "gpt-6.3-astra").records,2);
  assert.deepEqual(report.magpie,{ available:true, matched:1, extra:1, tokens:245 });
  assert.doesNotMatch(JSON.stringify(report), /sensitive-route|message content|parent|response_id/);
  const next = await scan(args);
  assert.equal(next.hits,5);
  assert.deepEqual(next.days,report.days);
  assert.deepEqual((await createUsageScanner(dir)(args)).days,report.days);
  await appendFile(file,line(receipt("new")));
  assert.equal(sum((await scan(args)).rows),1225);
  const raw = await scan({ ...args, compare:false });
  assert.equal(raw.magpie,undefined);
  assert.equal(raw.days.at(-2).conflicts,0);
});

test("managed Codex home and shadow share IDs, duplicates cannot move a request to the next day or hide a model conflict", async t => {
  const dir = await temporary(t);
  const homePath = join(dir,"home"), shadowHomePath = join(dir,"shadow");
  const codexHomes = historyRoots({ driver:"codex", config:{ homePath,shadowHomePath } });
  assert.deepEqual(codexHomes,[homePath,shadowHomePath]);
  for (const d of codexHomes) await mkdir(join(d,"sessions"),{ recursive:true });
  await writeFile(join(homePath,"sessions","rollout-a.jsonl"),line(receipt("x",null),"token_usage_record",later));
  await writeFile(join(shadowHomePath,"sessions","rollout-b.jsonl"),line(receipt("x"))+line(receipt("y")));
  const gateway = join(dir,".config/magpie");
  await mkdir(gateway,{ recursive:true });
  const logs = ["gpt-6.2-sol","gpt-6.3-astra"].map(served=>JSON.stringify({ served, response_id:"y", agent:"codex",
    status:200, t:at, in:220, out:25 })).join("\n");
  await writeFile(join(gateway,"usage.jsonl"),logs);
  const scan = createUsageScanner(dir);
  for (const dirs of [codexHomes,codexHomes.toReversed()]) {
    const result = await scan({ ...base, codexHomes:dirs, providers:["codex"], compare:true });
    assert.equal(result.days.at(-1).records,0);
    assert.equal(result.days.at(-2).records,2);
    assert.equal(result.days.at(-2).conflicts,245);
    assert.equal(result.days.at(-2).unknown,0);
    assert.equal(sum(result.rows),490);
  }
});

function variable(n) {
  const bytes = [];
  while (n >= 128) { bytes.push(128 + n % 128); n = Math.floor(n/128); }
  return Buffer.from([...bytes, n]);
}
function msg(...pairs) {
  return Buffer.concat(pairs.flatMap(([key, value]) => {
    if (typeof value === "number") return [variable(key*8),variable(value)];
    const b = Buffer.from(value);
    return [variable(key*8+2),variable(b.length),b];
  }));
}

test("AGY generation/steps/retries form transitive groups, preserving model and counting reasoning once", async t => {
  const dir = await temporary(t), db = new DatabaseSync(join(dir,"sample.db"));
  db.exec("CREATE TABLE steps (metadata BLOB); CREATE TABLE gen_metadata (data BLOB)");
  const timestamp = msg([1,Date.parse(at)/1000]);
  const u = (...keys) => msg([1,1532],[2,18],[4,4],[5,8],[3,2],[9,4],[10,3],...keys);
  const step = data => db.prepare("INSERT INTO steps VALUES (?)").run(msg([8,timestamp],[9,data]));
  step(u([11,"one"])); step(u([12,"two"]));
  db.prepare("INSERT INTO gen_metadata VALUES (?)").run(msg([1,msg([3,1532],[19,"gemini-4-neon"],
    [21,"gemini-4-neon-high"],[4,u([11,"one"],[12,"two"])],[9,msg([4,timestamp])],
    [17,msg([2,u([7,"retry"])])])]));
  step(u([7,"independent"]));
  db.close();
  const args = { ...base, agyDirs:[dir], providers:["antigravity"] };
  const worker = usageClient();
  t.after(() => worker.stop());
  const report = await worker.read(args,new AbortController().signal);
  assert.deepEqual(report.issues, []);
  assert.equal(report.rows.length,1);
  const r = report.rows[0];
  assert.equal(r.model,"gemini-4-neon");
  assert.equal(r.records,3);
  assert.equal(r.input,90);
  assert.equal(r.output,21);
  assert.equal(r.reasoning,12);
  assert.equal(r.inferred,37);
  const abort = new AbortController();
  const pending = worker.read(args,abort.signal);
  abort.abort();
  await assert.rejects(pending,{ name:"AbortError" });
});

test("AGY inference requires a unique name in this directory and window", () => {
  const row = (key,model,time = 10) => ({ time, keys:[key], id:7, model, input:4, cached:0, created:0, output:1, reasoning:0 });
  const sources = new Map([["a",[row("1","A"),row("2","B"),row("3")]],["b",[row("4"),row("5","A",1)]]]);
  const rows = reconcileAntigravity(sources,t => t > 5,new Set());
  assert.equal(rows.length,4);
  assert.equal(rows.filter(r => !r.model).length,2);
});

test("mixed legacy counters and receipts signal gaps without counting cumulative or repeated snapshots", async t => {
  const dir = await temporary(t), active = join(dir,"sessions");
  await mkdir(active);
  const log = join(active,"rollout-mixed.jsonl");
  const legacy = total_tokens => line({ type:"token_count",info:{ last_token_usage:{ total_tokens:245 },
    total_token_usage:{ total_tokens } } },"event_msg");
  const scan = createUsageScanner(dir), args = { ...base,providers:["codex"],codexHomes:[dir] };
  await writeFile(log,line(receipt("a"))+legacy(245)+legacy(245));
  assert.deepEqual((await scan(args)).issues,[]);
  await appendFile(log,legacy(490));
  const result = await scan(args);
  assert.equal(result.partial,true);
  assert.deepEqual(result.issues,["legacy"]);
  assert.equal(sum(result.rows),245);
});

test("incomplete scans are not successful zeros and invalid windows are rejected", async t => {
  const dir = await temporary(t), active = join(dir,"sessions");
  const scan = createUsageScanner(dir), args = { ...base, providers:["codex"], codexHomes:[dir] };
  assert.deepEqual((await scan(args)).issues,["missing"]);
  await mkdir(active);
  await writeFile(join(active,"rollout-a.jsonl"),line(receipt(""))+line({ ...receipt("z"),usage:{ input_tokens:-1 } }));
  assert.deepEqual((await scan(args)).issues.sort(),["malformed","missingId"]);
  assert.throws(() => dayRange("2026-02-29",7));
  assert.throws(() => dayRange("2025-12-22",70));
});

test("local history is grant-scoped, optional disabled roots are host-derived, and revocation cancels reads", async () => {
  let pending, options;
  const local = { stop() {}, async read(args) { options=args; return pending ? pending.promise : { days:[{ rows:[] }] }; } };
  const service = createWidgetSource({ local, stateDir:"/host", timeZone, now:() => Date.parse(later), environment:"local",
    request:() => assert.fail("no T3 usage required") });
  const instance = enabled => ({ enabled, driver:"antigravity", usageAccess:"allowed" });
  const rules = { active:instance(true), inactive:instance(false) };
  service.update({ type:"snapshot", config:{ settings:{ providerInstances:rules },
    providers:Object.entries(rules).map(([instanceId,r])=>({ instanceId, ...r })) } });
  const signal = new AbortController().signal;
  await service.localReport({ completed:true, agyDirs:["/other"] },signal);
  const disabled = join(antigravityProfile("inactive","/host"),"conversations");
  assert.equal(options.lastDay,"2025-12-20");
  assert.ok(!options.agyDirs.includes(disabled) && !options.agyDirs.includes("/other"));
  await service.localReport({ includeDisabled:true },signal);
  assert.ok(options.agyDirs.includes(disabled));
  pending=Promise.withResolvers();
  const read=service.localReport({ includeDisabled:true },signal);
  rules.inactive.usageAccess="denied";
  service.update({ type:"settingsUpdated", payload:{ settings:{providerInstances:rules} } });
  pending.resolve({});
  await assert.rejects(read,{ name:"AbortError" });
  pending=null;
  await service.localReport({ includeDisabled:true },signal);
  assert.deepEqual(options.agyDirs,[]);
  assert.deepEqual(options.excluded,["antigravity"]);
});

test("a disabled-only account can contribute explicitly granted history without refreshing its limits", async () => {
  let received;
  const service = createWidgetSource({ environment:"local", stateDir:"/sandbox", timeZone, now:() => Date.parse(later),
    local:{ stop() {}, async read(args) {
      received = args;
      return { days:[{ rows:[] }], readAt:100, issues:[], partial:!args.providers.length };
    } }, request:() => assert.fail("no refresh") });
  const disabled = { driver:"antigravity", enabled:false, usageAccess:"allowed" };
  service.update({ type:"snapshot", config:{ settings:{ providerInstances:{ old:disabled } },
    providers:[{ ...disabled, instanceId:"old" }] } });
  const off = await service.localReport({},new AbortController().signal);
  assert.deepEqual(received.providers,[]);
  assert.equal(off.disabled,1);
  const result = await service.collect({ selections:[], usageProviders:["antigravity"], includeDisabled:true });
  assert.deepEqual(received.providers,["antigravity"]);
  assert.equal(result.usage.partial,false);
  assert.deepEqual(result.accounts,[]);
});
