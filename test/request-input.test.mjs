import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { projectUsage, readThreadUsage } from "../src/adapters/usage-analysis.mjs";
import { requestInputSources, readMagpieInputComposition } from "../src/desktop/request-input.mjs";
import { replySnapshot } from "./reply-usage-fixture.mjs";

const ref = { environmentId:"fixture", threadId:"main" };
const sessionId = "01234567-89ab-4cde-89ab-0123456789ab", turnId = "01234567-89ab-4cde-89ab-0123456789ac";
const route = { session:sessionId, responseId:"resp_test", done:true, status:200, out:11,
  prompt:{ tokens:120, counted:true, parts:[{kind:"tools",tokens:8,items:[{name:"private tool"}]},
    {kind:"files",tokens:20},{kind:"chat",tokens:52},{kind:"results",tokens:30},{kind:"new-source",tokens:10}] } };

test("only the matching calibrated request is accepted, including midnight, shards and gzipped routing days", async t => {
  const dir = await mkdtemp(join(tmpdir(), "irisrail-routing-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const request = { sessionId, responseId:route.responseId, at:new Date(2026, 10, 25, 0, 0, 5).getTime(),
    startedAt:new Date(2026, 10, 24, 23, 59).getTime(), input:120, output:11 };
  const past = join(dir,"2026-11-24.1.jsonl.gz"), current = join(dir,"2026-11-25.jsonl");
  await writeFile(past, gzipSync(JSON.stringify(route) + "\n"));
  await writeFile(current, [JSON.stringify({...route,session:"unrelated"}), JSON.stringify({...route,responseId:"resp_other"}),""].join("\n"));
  const actual = await readMagpieInputComposition(dir,request);
  assert.deepEqual(actual,{source:"magpie",definitions:8,files:20,dialogue:52,tool:30,other:10});
  await writeFile(current,JSON.stringify(route));
  assert.equal(await readMagpieInputComposition(dir,request),null);
  await unlink(past);
  for (const invalid of [{out:0},{status:503},{done:false},{prompt:{...route.prompt,held:true}},
    {prompt:{...route.prompt,counted:false}},{prompt:{...route.prompt,tokens:119}},
    {prompt:{...route.prompt,parts:[{kind:"chat",tokens:119}]}},{prompt:{...route.prompt,parts:[{kind:"chat",tokens:-1}]}}]) {
    await writeFile(current,JSON.stringify({...route,...invalid}));
    assert.equal(await readMagpieInputComposition(dir,request),null);
  }
});

test("a desktop composition key belongs to one native turn and receipt and only local aggregates leave the reader", async () => {
  const raw = replySnapshot(), p = raw.projection, t = p.providerTurns[0];
  const native = nativeId => ({driver:"codex",strength:"strong",nativeId});
  p.providerThreads.push({id:t.providerThreadId, appThreadId:"main", driver:"codex", providerInstanceId:"local", nativeThreadRef:native(sessionId)});
  t.nativeTurnRef=native(turnId);
  t.tokenUsage={inputTokens:120,cachedInputTokens:90,outputTokens:11,updatedAt:t.completedAt};
  const data = projectUsage(raw,ref,{visuals:true}), local={source:"codex",tool:40,other:80};
  const routed={source:"magpie",system:10,tool:60,dialogue:50,other:0};
  let reads = 0, goodRoute = false, time = 0;
  const source = requestInputSources({now:() => time,settingsReader:async () => ({local:{home:"/sample"}}),
    codex:async request => {
      assert.equal(request.home,"/sample"); assert.equal(request.sessionId,sessionId); assert.equal(request.turnId,turnId);
      reads++; return {at:request.at,responseId:"resp_test",composition:local};
    }, magpie:async (_,request) => {
      assert.equal(request.input,120); assert.equal(request.cached,90); assert.equal(request.output,11);
      return goodRoute ? routed : null;
    }
  });
  source.remember(raw,ref,data);
  const row = data.rows[0], key = row.localInputKey;
  assert.match(key,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(data).includes(sessionId),false);
  for (const [other,id,token] of [[{...ref,threadId:"other"},row.id,key],[{...ref,environmentId:"other"},row.id,key],[ref,"other",key],[ref,row.id,"unknown"]]) {
    assert.equal(await source.read(other,id,token),null);
  }
  assert.equal(reads,0);
  assert.deepEqual(await source.read(ref,row.id,key),local);
  assert.deepEqual(await source.read(ref,row.id,key),local);
  assert.equal(reads,1);
  goodRoute=true; time=61000;
  assert.deepEqual(await source.read(ref,row.id,key),routed);
  source.remember(raw,ref,data);
  assert.equal(row.localInputKey,key);
  assert.deepEqual(await source.read(ref,row.id,key),routed);
  assert.equal(reads,2);
  source.clear();
  assert.equal(await source.read(ref,row.id,key),null);
  t.nativeTurnRef.strength="weak";
  const weak=projectUsage(raw,ref,{visuals:true});
  source.remember(raw,ref,weak);
  assert.equal(weak.rows[0].localInputKey,undefined);
});

test("only the paired inspector registers receipts, in recent and full history", async () => {
  const raw=replySnapshot(), p=raw.projection, row=p.providerTurns[0];
  const native=nativeId => ({driver:"codex",strength:"strong",nativeId});
  row.nativeTurnRef=native(turnId);
  p.providerThreads.push({id:row.providerThreadId,driver:"codex",appThreadId:ref.threadId,providerInstanceId:"local",nativeThreadRef:native(sessionId)});
  row.tokenUsage={inputTokens:12,outputTokens:3,updatedAt:row.completedAt};
  const entries=requestInputSources(), enrolled=[];
  const reader={detail:async()=>raw,history:async()=>raw,rememberInputs(snapshot,owner,data){
    enrolled.push(data.rows[0].id); entries.remember(snapshot,owner,data);
  }};
  const signal=new AbortController().signal;
  for (const history of [false,true]) {
    const stats=await readThreadUsage(reader,ref,{history,visuals:true,statistics:true},undefined,signal);
    assert.doesNotMatch(JSON.stringify(stats),/localInputKey|composition/);
    const web=await readThreadUsage({...reader,rememberInputs:undefined},ref,{history,visuals:true},undefined,signal);
    assert.equal(web.rows[0].localInputKey,undefined);
    const local=await readThreadUsage(reader,ref,{history,visuals:true},undefined,signal);
    assert.ok(local.rows[0].localInputKey);
  }
  assert.deepEqual(enrolled,[row.id,row.id]);
});
