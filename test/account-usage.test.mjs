import test from "node:test";
import assert from "node:assert/strict";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { temporary } from "./fixtures.mjs";
import { createWidgetSource } from "../src/desktop/widget-source.mjs";
import { projectSnapshot, selectSources } from "../src/desktop/scriptable.mjs";

const initial = Date.parse("2026-12-22T15:00:00Z");
const ready = n => ({ status:"ready", days:[{ day:"2026-12-21",tokens:n }] });
function fixture(t, overrides = {}) {
  let time = initial;
  const now = () => time;
  const calls = [], scans = [], refreshes = [];
  const settings = { providerInstances:{} };
  const providers = ["codex","codex","antigravity"].map((driver,i)=>{
    const instanceId = "fixture-"+i;
    settings.providerInstances[instanceId] = { driver, usageAccess:"allowed",config:{ homePath:"/fixture-"+i } };
    return { driver, instanceId,
      auth:{ type:i===2 ? "oauth-personal" : "chatgpt", status:"authenticated",email:i+"@example.invalid",workspaceId:"private-"+i },
      usageLimits:{ checkedAt:new Date(time).toISOString(),windows:[{ id:i===2 ? "gemini-weekly" : "weekly",
        kind:"weekly",usedPercent:10+i }] } };
  });
  const service = createWidgetSource({ recordHistory:true, environment:"private", timeZone:"Asia/Shanghai", now,
    async request(tag,params) { refreshes.push([tag,params]); },
    async activityProbe(options) { calls.push(options); return ready(calls.length); },
    local:{ stop(){}, async read(args){ scans.push(args); return { partial:false,readAt:now()/1000, days:[] }; } },
    ...overrides });
  const update = () => service.update({ type:"snapshot", config:{ providers,settings } });
  update();
  t.after(()=>service.close());
  const read = (options={},controller=new AbortController()) => service.accountReport(options,controller.signal);
  const local = (options={},controller=new AbortController()) => service.localReport(options,controller.signal);
  return { service,providers,settings,read,local,calls,scans,refreshes,update,now,advance:ms=>{time+=ms;} };
}

test("collapsed desktop reports skip CLI and log reads without disabling widget reports",async t=>{
  const {service,read,calls,scans,refreshes}=fixture(t);
  const limit=await read({includeDaily:false,force:true});
  assert.equal(limit.accounts[0].pools[0].windows[0].remaining,90);
  assert.ok(limit.accounts.every(a=>!a.activity));
  assert.equal(refreshes.length,3);
  assert.equal(calls.length,0);
  assert.equal(scans.length,0);
  const daily=await read({includeDaily:true,activityOnly:true,ordinal:2});
  assert.equal(daily.accounts[1].activity.days[0].tokens,1);
  assert.equal(calls.length,1);
  assert.equal(refreshes.length,3);
  assert.ok((await read({includeDaily:false})).accounts.every(a=>!a.activity));
  const cfg=selectSources(service.catalog(),{accounts:"codex:2",accountUsage:true});
  const snapshot=projectSnapshot(await service.collect(cfg),cfg);
  assert.equal(snapshot.accounts[0].activity.days[0].tokens,1);
  assert.equal(snapshot.accounts[0].pools[0].windows[0].remaining,89);
  assert.equal(calls.length,1);
  assert.equal(scans.length,0);
});

test("only the chosen login starts a CLI, quotas use the snapshot, cached reads and widgets share results", async t=>{
  const { service,read,calls,scans,refreshes,advance } = fixture(t);
  const preview = await read({ cachedOnly:true });
  assert.deepEqual(preview.accounts.map(a=>a.pools[0].windows[0].remaining),[90,89,88]);
  assert.equal(calls.length,0);
  const second = await read({ ordinal:2 });
  assert.equal(calls.length,1);
  assert.equal(calls[0].workspaceId,"private-1");
  assert.equal(calls[0].home,"/fixture-1");
  assert.deepEqual(second.accounts.map(a=>a.activity?.days[0].tokens),[undefined,1,undefined]);
  assert.doesNotMatch(JSON.stringify(second),/private|fixture-|example.invalid|expectedAccount|workspaceId|"key"|"home"/);
  const cfg = selectSources(service.catalog(),{ accounts:"codex:2,antigravity:1", accountUsage:true });
  const snapshot = projectSnapshot(await service.collect(cfg),cfg);
  assert.deepEqual(snapshot.accounts.map(a=>a.activity?.days[0].tokens),[1,undefined]);
  assert.equal(snapshot.usage,undefined);
  advance(3599999);
  assert.equal((await read({ ordinal:2,activityOnly:true })).accounts[1].activity.days[0].tokens,1);
  assert.equal(calls.length,1);
  advance(1);
  assert.equal((await read({ cachedOnly:true })).accounts[1].activity,undefined);
  assert.equal((await read({ ordinal:2,activityOnly:true })).accounts[1].activity.days[0].tokens,2);
  assert.equal(refreshes.length,0);
  const first = await read({ force:true });
  assert.deepEqual(first.accounts.map(a=>a.activity?.days[0].tokens),[3,2,undefined]);
  assert.equal(refreshes.length,3);
  assert.equal(scans.length,0);
});

test("concurrent readers share a process and release it on last cancel, route change or permission loss", async t=>{
  const pending = [];
  const { read,service,settings,update } = fixture(t,{
    activityProbe({signal}) {
      const gate = Promise.withResolvers();
      pending.push({signal,...gate});
      return gate.promise;
    }
  });
  const first = new AbortController();
  const a = read({},first), b = read();
  assert.equal(pending.length,1);
  first.abort();
  await assert.rejects(a,{name:"AbortError"});
  assert.equal(pending[0].signal.aborted,false);
  pending[0].resolve(ready(76));
  assert.equal((await b).accounts[0].activity.days[0].tokens,76);
  const last = new AbortController();
  const c = read({ ordinal:2 },last);
  last.abort();
  await assert.rejects(c,{name:"AbortError"});
  assert.equal(pending[1].signal.aborted,true);
  pending[1].resolve(ready(22));
  const revision = service.revision();
  settings.providerInstances["fixture-0"].config.binaryPath = "/different";
  update();
  assert.notEqual(service.revision(),revision);
  assert.ok((await read({ cachedOnly:true })).accounts.every(a=>!a.activity));
  const d = read();
  settings.providerInstances["fixture-0"].usageAccess = "denied";
  update();
  assert.ok(pending[2].signal.aborted);
  pending[2].resolve(ready(81));
  await assert.rejects(d,{name:"AbortError"});
  const after = await read({ cachedOnly:true });
  assert.ok(after.accounts.every(a=>a.provider!=="codex" || a.ordinal!==1));
  assert.ok(after.accounts.every(a=>!a.activity));
});

test("transient errors briefly retain the original date but never cross an identity mismatch or a day of staleness", async t=>{
  let value = ready(42), calls = 0;
  const { read,advance,service,providers,update } = fixture(t,{async activityProbe(){calls++;return value;}});
  const get = async (force=false) => (await read({ activityOnly:true,force })).accounts[0].activity;
  const initialReport = await get();
  advance(30000);
  value = { status:"unavailable" };
  const stale = await get(true);
  assert.deepEqual(stale,{...initialReport,stale:true});
  advance(299999);
  assert.deepEqual(await get(),stale);
  assert.equal(calls,2);
  advance(1);
  value = {status:"mismatch"};
  assert.deepEqual(await get(),value);
  assert.equal(calls,3);
  value = {status:"unavailable"};
  assert.deepEqual(await get(true),value);
  value = ready(72);
  await get(true);
  advance(86400000);
  value = {status:"unavailable"};
  assert.deepEqual(await get(),value);
  value = ready(85);
  await get(true);
  const before = service.revision();
  providers[0].auth.workspaceId = "changed";
  update();
  assert.notEqual(service.revision(),before);
  assert.equal((await read({ cachedOnly:true })).accounts[0].activity,undefined);
});

test("a reset within the five minute cache refreshes only that instance, once for concurrent callers", async t=>{
  const { providers,update,read,advance,refreshes } = fixture(t);
  providers[1].usageLimits.windows[0].resetsAt = new Date(initial+60000).toISOString();
  update();
  await read();
  assert.deepEqual(refreshes,[]);
  advance(60000);
  await Promise.all([read(),read()]);
  assert.deepEqual(refreshes,[["server.refreshProviders",{ instanceId:"fixture-1",limitsOnly:true,fresh:true }]]);
});

test("local totals reuse complete reads per filter for five minutes, refresh on demand, and expire across midnight and revocation",async t=>{
  const { scans,advance,local,service } = fixture(t);
  await Promise.all([local(),local()]);
  assert.equal(scans.length,1);
  advance(299999);
  await local();
  await local({ compare:true });
  await local({ days:1 });
  await local({ includeDisabled:true });
  await local();
  assert.equal(scans.length,4);
  advance(1);
  await local();
  assert.equal(scans.length,5);
  await local({force:true});
  assert.equal(scans.length,6);
  advance(3299000);
  await local();
  assert.equal(scans.at(-1).lastDay,"2026-12-22");
  advance(1000);
  await local();
  assert.equal(scans.length,8);
  assert.equal(scans.at(-1).lastDay,"2026-12-23");
  const read = local();
  service.invalidate();
  await assert.rejects(read,{name:"AbortError"});
  await local();
  assert.equal(scans.length,9);
});

test("history is private, sampled once per five minutes, read after restart, and removed on revocation and after a week",async t=>{
  const historyFile = join(await temporary(t),"quota-history.sqlite");
  const first = fixture(t,{ historyFile });
  const history = async f => (await f.read({ cachedOnly:true })).accounts[0].pools[0].windows[0].history;
  const push = (f,used) => {
    const account = f.providers[0];
    account.usageLimits.checkedAt = new Date(f.now()).toISOString();
    account.usageLimits.windows[0].usedPercent = used;
    f.service.update({ type:"providerStatusDeltas",payload:{ providers:[account] } });
  };
  assert.equal((await stat(historyFile)).mode & 0o777,0o600);
  first.advance(299999);
  push(first,20);
  assert.deepEqual(await history(first),[[initial/1000,90,null]]);
  first.advance(1);
  push(first,30);
  assert.deepEqual(await history(first),[[initial/1000,90,null],[initial/1000+300,70,null]]);
  assert.equal(first.calls.length+first.refreshes.length+first.scans.length,0);
  first.service.close();
  assert.doesNotMatch((await readFile(historyFile)).toString(),/private|fixture-|example.invalid/);
  const second = fixture(t,{historyFile});
  second.advance(300000);
  assert.equal((await history(second)).length,2);
  second.advance(7*86400000+3600000);
  push(second,42);
  assert.deepEqual(await history(second),[[second.now()/1000,58,null]]);
  const key = second.service.catalog().accounts[0].key;
  const count = () => {
    const db = new DatabaseSync(historyFile,{readOnly:true});
    try { return db.prepare("SELECT COUNT(*) AS n FROM samples WHERE account=?").get(key).n; }
    finally {db.close();}
  };
  assert.equal(count(),1);
  second.settings.providerInstances["fixture-0"].usageAccess = "denied";
  second.update();
  assert.equal(count(),0);
});

test("unsafe history storage disables only the chart and does not modify the file",async t=>{
  const historyFile = join(await temporary(t),"history");
  await writeFile(historyFile,"unchanged");
  await chmod(historyFile,0o644);
  const { read } = fixture(t,{historyFile});
  const report = await read();
  assert.equal(report.historyFailed,true);
  assert.equal(report.accounts[0].activity.days[0].tokens,1);
  assert.equal(report.accounts[0].pools[0].windows[0].remaining,90);
  assert.equal(await readFile(historyFile,"utf8"),"unchanged");
});

test("names persist on this Mac by login, stay independent of numbers and never cause a new usage read",async t=>{
  const historyFile=join(await temporary(t),"quota-history.sqlite");
  const first=fixture(t,{historyFile});
  const report=await first.read();
  const {revision,aliasRevision}=report;
  const saved=first.service.setAlias({revision,aliasRevision,provider:"codex",ordinal:1,alias:"主号 🟢",showInWidget:false});
  assert.equal(saved.revision,revision);
  assert.equal(saved.aliasRevision,1);
  assert.equal((await first.read()).accounts[0].alias,"主号 🟢");
  assert.equal(first.calls.length,1);
  assert.equal(first.refreshes.length+first.scans.length,0);
  assert.doesNotMatch(JSON.stringify(first.service.catalog()),/主号/);
  first.service.close();
  const second=fixture(t,{historyFile});
  const show=async()=> (await second.read({cachedOnly:true})).accounts.map(a=>a.alias);
  assert.deepEqual(await show(),["主号 🟢",undefined,undefined]);
  const stale=second.service.catalog();
  const original=second.providers[0];
  second.providers.reverse();
  second.update();
  assert.deepEqual(await show(),[undefined,undefined,"主号 🟢"]);
  assert.throws(()=>second.service.setAlias({...stale,provider:"codex",ordinal:1,alias:"wrong",showInWidget:true}),/usage_scope_changed/);
  original.auth.workspaceId="replacement";
  second.update();
  assert.deepEqual(await show(),[undefined,undefined,undefined]);
  original.auth.workspaceId="private-0";
  original.auth.email="another@example.invalid";
  second.update();
  assert.deepEqual(await show(),[undefined,undefined,undefined]);
  original.auth.email="0@example.invalid";
  second.update();
  assert.deepEqual(await show(),[undefined,undefined,"主号 🟢"]);
  second.service.setAlias({...second.service.catalog(),provider:"codex",ordinal:2,alias:"",showInWidget:false});
  assert.deepEqual(await show(),[undefined,undefined,undefined]);
  assert.equal(second.calls.length,0);
});

test("only explicitly shared names enter the selected widget accounts and pending writes respect opt-out",async t=>{
  const historyFile=join(await temporary(t),"quota-history.sqlite");
  const {service,settings,update}=fixture(t,{historyFile});
  const save=(provider,ordinal,alias,showInWidget)=>service.setAlias({...service.catalog(),provider,ordinal,alias,showInWidget});
  const config=selectSources(service.catalog(),{accounts:"codex:1,codex:2,antigravity:1"});
  const before=service.catalog();
  save("codex",1,"仅本机",false);
  save("codex",2,"个人",true);
  save("antigravity",1,"备用",true);
  assert.throws(()=>service.setAlias({...before,provider:"codex",ordinal:1,alias:"stale",showInWidget:true}),/usage_scope_changed/);
  assert.doesNotMatch(JSON.stringify(await service.collect(config,false)),/仅本机|个人|备用/);
  const shared=async()=>service.collect({...config,widgetAliases:true},false);
  const snapshot=async()=>projectSnapshot(await shared(),config);
  assert.doesNotMatch(JSON.stringify(await shared()),/仅本机|private|example.invalid/);
  assert.deepEqual((await snapshot()).accounts.map(a=>a.alias),[undefined,"个人","备用"]);
  save("codex",2,"个人",false);
  assert.deepEqual((await snapshot()).accounts.map(a=>a.alias),[undefined,undefined,"备用"]);
  settings.providerInstances["fixture-2"].usageAccess="denied";
  update();
  assert.throws(()=>save("antigravity",1,"撤权",true),/usage_scope_changed/);
  assert.doesNotMatch(JSON.stringify(await shared()),/备用/);
  assert.equal((await snapshot()).accounts[2].status,"revoked");
});

test("invalid names and ineligible targets are rejected without changing saved preferences",async t=>{
  const {service}=fixture(t,{historyFile:join(await temporary(t),"history")});
  const options={...service.catalog(),provider:"codex",ordinal:1,showInWidget:true};
  for(const alias of [null,24,"   ","12345678901234567","a\nb","a\u202eb","email@example.invalid","/tmp/test","https://example.invalid"]){
    assert.throws(()=>service.setAlias({...options,alias}),/invalid_account_alias/);
  }
  assert.throws(()=>service.setAlias({...options,alias:"ok",showInWidget:"yes"}),/invalid_account_alias/);
  assert.throws(()=>service.setAlias({...options,ordinal:3,alias:"wrong"}),/usage_scope_changed/);
  assert.equal(service.aliasRevision(),0);
});
