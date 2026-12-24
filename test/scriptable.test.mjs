import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { temporary } from "./fixtures.mjs";
import { createWidgetSource } from "../src/desktop/widget-source.mjs";
import { dayRange } from "../src/desktop/local-usage/scan.mjs";
import { projectSnapshot, publishSummary, selectSources, summaryName } from "../src/desktop/scriptable.mjs";
import { widgetSync } from "../src/desktop/widget-sync.mjs";

const js = await readFile(new URL("../packaging/scriptable/IrisRail.js", import.meta.url), "utf8");
const exec = promisify(execFile);
const now = new Date(2026, 11, 22, 11, 0).getTime(), sec = now / 1000;
const identifiers = "codex:1,codex:2,antigravity:1";
const json = async p => JSON.parse(await readFile(p, "utf8"));
const five = { windowDurationMins:300, usedPercent:16, resetsAt:new Date(now+320000).toISOString() };
const week = { kind:"weekly", usedPercent:53 };
function fixture(onRead = () => {}, activityProbe = () => assert.fail("unexpected account probe"), historyFile) {
  const providers = ["codex","codex","antigravity"].map((driver,i) => ({
    instanceId:"private-"+i, driver, displayName:"private-display",
    auth:{ status:"authenticated", type:i === 2 ? "oauth-personal" : "chatgpt", email:i+"@private.invalid" },
    usageLimits:{ checkedAt:new Date(now).toISOString(), windows:[
      [five,week],[{ ...five, usedPercent:63 },week],
      [{ ...week, id:"gemini-weekly" }, { ...five, usedPercent:91, id:"3p-5h" }]
    ][i] }
  }));
  const settings = { providerInstances:Object.fromEntries(providers.map(p => [p.instanceId, { driver:p.driver, usageAccess:"allowed" }])) };
  const local = {
    stop() {},
    async read({ lastDay, days, providers }) {
      onRead();
      const rows = ["gpt-6.3-astra","private-route","模型待确认","gemini-4-neon"].map((model,i) => ({
        provider:i === 3 ? "antigravity" : "codex", model, input:1000, output:200, cached:100,
        reasoning:75, inferred:i === 3 ? 100 : 0, conflicts:i === 2 ? 1200 : 0, path:"/private/path"
      })).filter(r => providers.includes(r.provider));
      return { days:dayRange(lastDay,days).map(day => ({ day, rows, input:rows.length*1000, output:rows.length*200 })),
        readAt:sec, issues:[], partial:false };
    }
  };
  const service = createWidgetSource({ environment:"private", stateDir:"/private", now:()=>now, local, activityProbe, historyFile,
    request:()=>assert.fail("no network") });
  service.update({ type:"snapshot", config:{ settings, providers } });
  const config = selectSources(service.catalog(), { accounts:identifiers, usage:"codex,antigravity", compare:true });
  const request = async op => op === "widgets" ? service.catalog() : service.collect(JSON.parse(op.slice(13)),false);
  return { service, config, request, settings, providers };
}
async function sample() {
  const { service, config } = fixture();
  return projectSnapshot(await service.collect(config,false), config, now);
}

function reports() {
  return [
    { status:"ready", readAt:sec-120, email:"a@private.invalid", days:[
      { day:"2026-12-06", tokens:4321 }, { day:"2026-12-14", tokens:7654 },
      { day:"2026-12-15", tokens:0 }, { day:"2026-12-18", tokens:999 },
      { day:"2026-12-21", tokens:12000, credential:"private" }
    ] },
    { status:"ready", readAt:sec, days:[{ day:"2026-12-20", tokens:6000 }] },
    { status:"ready", readAt:sec, days:[{ day:"2026-12-21", tokens:7777 }] }
  ];
}

// Stub just the new widget-source response. Do not ask the real collector
// to resolve any Codex login, even if the desktop service supports it.
async function withReports(service, config) {
  const { accountUsage, ...localOptions } = config;
  const data = await service.collect(localOptions,false);
  const values = reports();
  for (const [i,a] of data.accounts.entries()) a.activity = values[i];
  data.accounts[0].status = "unavailable";
  return data;
}

test("account reports require explicit Codex selection, keep sparse calendar dates and never trigger local logs", async () => {
  let reads = 0;
  const { service } = fixture(()=>reads++);
  const catalog = service.catalog();
  for (const accounts of [undefined,"antigravity:1"]) {
    assert.throws(()=>selectSources(catalog,{ accounts,usage:"codex",accountUsage:true }),/Codex/);
  }
  const config = selectSources({ ...catalog, history:[] },{ accounts:identifiers, accountUsage:true });
  assert.equal(config.accountUsage,true);
  assert.deepEqual(config.usageProviders,[]);
  const data = await withReports(service,config);
  assert.equal(reads,0);
  data.accounts.reverse();
  const output = projectSnapshot(data,config,now);
  assert.ok(!output.usage);
  assert.equal(output.accounts[0].status,"unavailable");
  assert.deepEqual(output.accounts[0].activity,{ status:"ready", readAt:sec-120, days:[
    { day:"2026-12-15", tokens:0 }, { day:"2026-12-18", tokens:999 }, { day:"2026-12-21", tokens:12000 }
  ] });
  assert.deepEqual(output.accounts[1].activity,reports()[1]);
  assert.ok(!("activity" in output.accounts[2]));
  assert.doesNotMatch(JSON.stringify(output),/private|@|email|credential|7777|4321|7654/);
  const legacy = { ...config };
  delete legacy.accountUsage;
  assert.ok(projectSnapshot(data,legacy,now).accounts.every(a=>!("activity" in a)));

  const value = data.accounts[1].activity;
  value.days = Array.from({ length:90 }, (_,i)=>({
    day:new Date(Date.UTC(2024,2,2)-(89-i)*86400000).toISOString().slice(0,10), tokens:i
  }));
  assert.deepEqual(projectSnapshot(data,config,now).accounts[1].activity.days,value.days.slice(-7));
});

test("invalid, unavailable and revoked reports leave other accounts and local totals alone", async () => {
  const { service, config } = fixture();
  const data = await withReports(service,config);
  const result = () => projectSnapshot(data,{ ...config, accountUsage:true },now);
  const account = data.accounts[1], ready = account.activity;
  const day = ready.days[0];
  for (const invalid of [undefined, { ...ready,status:"private" }, { ...ready, readAt:"private" },
    ...[[],null,[null],[day,day],[day,{ ...day,day:"2026-12-19" }],[{ ...day,day:"2026-02-30" }],
      [{ ...day,day:"private" }],...[-1,2.1,2**53,"0"].map(tokens=>[{ ...day,tokens }])].map(days=>({ ...ready,days }))]) {
    account.activity = invalid;
    const snapshot = result();
    assert.deepEqual(snapshot.accounts[1].activity,{ status:"unavailable" });
    assert.equal(snapshot.accounts[1].status,"ready");
    assert.equal(snapshot.accounts[0].activity.days.length,3);
    assert.equal(snapshot.usage.tokens,4800);
  }
  for (const status of ["unsupported","unavailable","mismatch"]) {
    account.activity = { ...ready, status, reason:"private" };
    assert.deepEqual(result().accounts[1].activity,{ status });
  }
  account.activity = ready;
  account.status = "revoked";
  assert.ok(!("activity" in result().accounts[1]));
  data.excluded = ["codex"];
  assert.equal(result().usageState,"revoked");
  assert.equal(result().accounts[0].activity.status,"ready");
});

test("one sync can publish both sources, without combining totals or reusing a revoked report", async t => {
  const folder = await temporary(t), path = join(folder,summaryName);
  const { service, request, settings } = fixture(()=>{}, async()=>reports()[1]);
  const config = { folder,...selectSources(service.catalog(),{ accounts:"codex:1", usage:"codex", accountUsage:true }) };
  await publishSummary(config,request,()=>now);
  const data = await json(path);
  assert.equal(data.usage.tokens,3600);
  assert.deepEqual(data.accounts[0].activity,reports()[1]);
  settings.providerInstances["private-0"].usageAccess = "denied";
  service.update({ type:"settingsUpdated", payload:{ settings } });
  await publishSummary(config,request,()=>now);
  const revoked = await json(path);
  assert.equal(revoked.accounts[0].status,"revoked");
  assert.equal(revoked.usageState,"revoked");
  assert.doesNotMatch(JSON.stringify(revoked),/activity|tokens/);
});

test("selected accounts and native model summary survive projection without leaking local metadata", async t => {
  const folder = await temporary(t), path = join(folder,summaryName);
  const { service, config, request } = fixture();
  const settings = { ...config, folder };
  assert.deepEqual(await publishSummary(settings,request,()=>now),
    { accounts:3, usage:true, partial:false, unavailable:0, usageState:undefined });
  const result = await json(path);
  assert.equal((await lstat(path)).mode & 0o777,0o600);
  assert.doesNotMatch(JSON.stringify(result),/private|@|key|path|email|[a-f0-9]{64}|[a-f0-9]{8}-[a-f0-9]{4}/);
  assert.deepEqual(result.accounts.map(r=>r.ordinal),[1,2,1]);
  assert.deepEqual(result.accounts[2].pools.map(p=>p.id),["gemini","3p"]);
  assert.equal(result.usage.rows[1].model,"其他");
  assert.equal(result.usage.rows[2].model,"模型待确认");
  assert.equal(result.usage.tokens,4800);
  assert.deepEqual(result.usage.trend.map(r=>r.tokens),Array(7).fill(4800));
  assert.equal(result.usage.expiresAt,new Date(2026,11,23).getTime()/1000);
  assert.throws(()=>selectSources(service.catalog(),{ accounts:"codex:3" }));
  assert.throws(()=>selectSources(service.catalog(),{ accounts:"codex:1,codex:1" }));
  assert.throws(()=>selectSources(service.catalog(),{ usage:"unknown" }));
  const data = await service.collect(config,false);
  data.trend[6].tokens++;
  assert.throws(()=>projectSnapshot(data,config,now));
  const only = selectSources(service.catalog(),{ accounts:"codex:2" });
  const one = projectSnapshot(await service.collect(only,false),only,now);
  assert.ok(!one.usage && one.accounts.length === 1 && one.accounts[0].ordinal === 2);
  const usage = selectSources(service.catalog(),{ usage:"codex" });
  const limited = projectSnapshot(await service.collect(usage,false),usage,now);
  assert.equal(limited.accounts.length,0);
  assert.equal(limited.usage.tokens,3600);
});

test("identity changes cannot rebind an account, revoked history is dropped and stale writes are refused", async t => {
  const folder = await temporary(t), path = join(folder,summaryName);
  const { service, config, request, settings, providers } = fixture();
  const selected = { folder,...config };
  await publishSummary(selected,request,()=>now);
  const old = await json(path);
  await assert.rejects(publishSummary(selected,op=>op==="widgets" ? { revision:"other" } : request(op),()=>now),/授权已变化/);
  assert.deepEqual(await json(path),old);
  providers[0].auth.email = "replacement@private.invalid";
  service.update({ type:"providerStatuses", payload:{ providers } });
  settings.providerInstances["private-1"].usageAccess = "denied";
  service.update({ type:"settingsUpdated", payload:{ settings } });
  await publishSummary(selected, request, ()=>now);
  const clean = await json(path);
  assert.equal(clean.usage,undefined);
  assert.equal(clean.usageState,"revoked");
  assert.deepEqual(clean.accounts.map(r=>r.status),["revoked","revoked","ready"]);
  assert.ok(!clean.accounts[0].pools.length);
  await writeFile(path,"{}");
  await assert.rejects(publishSummary(selected,request,()=>now),/同名文件/);
  assert.equal(await readFile(path,"utf8"),"{}");
});

// Execute the shipped Scriptable file with the actual calls to the iOS layout API
// replaced by a recording surface. This does not simulate iOS typography or timing.
async function render(data, widgetParameter="", widgetFamily="medium", at=sec, language="zh-Hans", device={}) {
  const texts = [], sizes = [], progress = [];
  let placed, completed = 0, downloaded = false, cancelled = 0, presented = false;
  const timers = [];
  class Stack {
    addStack() { return new Stack(); }
    addText(t) { texts.push(t); return {}; }
    addSpacer() {}
    setPadding(...insets) { this.padding = insets; }
    layoutVertically() {}
    layoutHorizontally() {}
    centerAlignContent() {}
    topAlignContent() {}
    addImage(img) { assert.ok(img); return {}; }
    async presentMedium() { presented = true; }
  }
  if (device.progress) Stack.prototype.addProgress = function(value,options) {
    assert.equal(options.style,"linear");
    assert.ok(options.thickness>0 && options.progressColor && options.trackColor);
    progress.push(value);
    return new Stack();
  };
  class Size { constructor(w,h) { assert.ok(w>=0 && h>=0 && (w>0 || h>0)); sizes.push([w,h]); } }
  class Color { static dynamic(a,b) { return [a,b]; } }
  const { storage={}, fault, localCopy=false, inApp=false } = device;
  const requests = [], localPaths = [];
  const cloud = { documentsDirectory:()=>"/isolated", joinPath:join,
    fileExists:path=>data!=null && fault!=="hidden" && path===join("/isolated",summaryName),
    isFileDownloaded:()=>localCopy || (downloaded && fault!=="hidden" && fault!=="pending"),
    async downloadFileFromiCloud(path) {
      requests.push(path);
      if (fault==="offline") throw Error("offline");
      if (fault==="timeout") return new Promise(()=>{});
      downloaded=true;
    },
    readString() {
      if (data==null || fault==="read" || fault==="pending" || (!downloaded && (!localCopy || fault==="replaced"))) throw Error("read");
      return typeof data==="string" ? data : JSON.stringify(data);
    } };
  const local = { libraryDirectory:()=>"/local", joinPath:join,
    fileExists(path) { localPaths.push(path); return storage.raw!=null; },
    readString(path) { localPaths.push(path); return storage.raw; },
    writeString(path,raw) {
      localPaths.push(path);
      if (storage.full) throw Error("full");
      storage.raw=raw;
      storage.writes=(storage.writes||0)+1;
    },
    remove(path) { localPaths.push(path); delete storage.raw; }
  };
  const font = size=>size;
  const context = {
    Device:{language:()=>language, screenSize:()=>({width:device.width||390,height:844})},
    SFSymbol:{named:image=>({ image, applyFont(){} })},
    config:{ widgetFamily, runsInWidget:!inApp }, args:{ widgetParameter }, ListWidget:Stack, Size, Color,
    Date:class extends Date { static now() { return at * 1000; } },
    Font:{ semiboldSystemFont:font, boldSystemFont:font, systemFont:font },
    Timer:{ schedule(ms,repeats,callback) {
      timers.push([ms,repeats]);
      if (fault==="timeout") queueMicrotask(callback);
      return { invalidate() { cancelled++; } };
    } },
    FileManager:{ iCloud() { if (fault==="cloud") throw Error("disabled"); return cloud; }, local:()=>local },
    Script:{ setWidget:w=>{ placed=w; },complete:()=>completed++ }
  };
  await runInNewContext("(async()=>{\n"+js+"\n})()",context);
  assert.equal(presented,inApp);
  assert.deepEqual(timers,requests.map(()=>[3000,false]));
  assert.equal(timers.length,cancelled);
  assert.ok(requests.length<=1);
  if (requests.length) assert.deepEqual(requests,[join("/isolated",summaryName)]);
  assert.ok(localPaths.every(path=>path===join("/local","IrisRail-usage.cache.json")));
  assert.equal(completed,1);
  assert.ok(placed.refreshAfterDate.getTime()>at*1000);
  assert.doesNotMatch(texts.join(" "),/undefined|NaN|Infinity/);
  return { text:texts.join(" | "), next:placed.refreshAfterDate.getTime()/1000, downloaded, sizes, progress, padding:placed.padding };
}

test("the actual script displays two Codex accounts, two AGY pools, weekly-only and reset deadlines", async () => {
  const data = await sample(), overview = await render(data,"all");
  assert.match(overview.text,/Codex 1.*84%.*Codex 2.*37%.*Gemini.*47%.*Claude\/GPT.*9%.*4.8k Token/);
  assert.equal(overview.next,sec+320);
  const weekly = await render(data,"week codex:2","small");
  assert.match(weekly.text,/Codex 2.*47%.*5h 剩余 37%/);
  assert.doesNotMatch(weekly.text,/Codex 1|Gemini/);
  assert.match((await render(data,"agy:1","small")).text,/Gemini.*Claude\/GPT/);
  assert.match((await render(data,"usage","medium")).text,/今日用量.*4.8k Token.*gpt-6.3-astra.*推断.*模型待确认/);
  assert.match((await render(data,"","large")).text,/Codex 1.*Gemini.*gpt-6.3-astra.*gemini-4-neon/);
  assert.match((await render(data,"codex:3")).text,/未找到所选账号/);
  assert.match((await render({ ...data,accounts:[] })).text,/今日用量/);
  for (const family of ["small","medium","large"]) {
    const demo = await render(null,"demo usage",family);
    assert.ok(!demo.downloaded);
    assert.match(demo.text,/演示.*24.3M/);
    assert.equal(demo.next,sec+900);
  }
});

test("blank mixed subscriptions show weekly Codex and Gemini with two aligned tick meters",async()=>{
  const data=await sample();
  const [codex,second,agy]=data.accounts;
  data.accounts=[agy,codex];
  codex.pools[0].windows.find(w=>w.id==="week").remaining=56;
  agy.pools[0].windows[0].remaining=54;
  agy.pools[0].windows.push({id:"5h",remaining:92,resetsAt:sec+60});
  for (const family of ["small","medium","large"]) {
    const view=await render(data,"",family);
    assert.deepEqual(view,await render(data,"week codex gemini",family));
    assert.match(view.text,/每周剩余.*Codex.*56%.*Gemini.*54%/);
    assert.doesNotMatch(view.text,/Claude|5h|92%|84%/);
    assert.equal(view.next,sec+900);
    assert.equal(view.sizes.filter(([w,h])=>w>1 && w<5 && h===(family==="small"?9:12)).length,family==="small"?28:50);
  }
  const usage=await render(data,"usage");
  assert.deepEqual(usage,await render(data,"usage models bars"));
  assert.match(usage.text,/按模型.*4.8k Token.*近 7 天.*gpt-6.3-astra.*25%/);
  assert.match((await render(data,"all")).text,/Gemini.*92%.*Claude\/GPT.*Codex.*84%/);
  assert.match((await render(data,"codex gemini","small")).text,/84%.*周 56%.*92%.*周 54%/);
  data.accounts.push(second);
  assert.match((await render(data)).text,/Codex 1.*56%.*Codex 2.*47%.*Gemini.*54%/);
  data.accounts=[codex];
  assert.deepEqual(await render(data),await render(data,"all"));
  data.accounts=[agy];
  assert.deepEqual(await render(data),await render(data,"all"));
});

test("a wide screen does not force full-width rules or token bars past the widget insets",async()=>{
  const data=await sample();
  data.accounts.splice(1,1);
  const device={width:458,progress:true};
  const groups=await render(data,"usage agents","medium",sec,"zh",device);
  assert.deepEqual(groups.progress,[75,25]);
  const fallback=await render(data,"usage agents","medium",sec,"zh",{width:458});
  assert.deepEqual(fallback.progress,[]);
  assert.equal(fallback.text,groups.text);
  data.usage.rows=[{...data.usage.rows[0],tokens:data.usage.tokens}];
  for (const [family,param] of [["medium","usage"],["medium","usage agents"],["large",""]]) {
    const view=await render(data,param,family,sec,"zh",device);
    assert.match(view.text,/今日用量.*4\.8k Token.*近 7 天.*gpt-6\.3-astra.*100%/);
    assert.deepEqual(view.padding,family==="large"?[17,16,17,16]:[12,16,12,16]);
    assert.ok(view.sizes.some(([w,h])=>w===0 && h===4));
    assert.ok(view.sizes.every(([w])=>w<=150));
    assert.deepEqual(view.progress,[]);
  }
});

test("weekly filters pick accounts and model pools in order without falling back to a 5-hour value",async()=>{
  const data = await sample();
  data.accounts[2].pools[0].windows.push({ id:"5h",remaining:92 });
  data.accounts[0].pools[0].windows.find(w=>w.id==="week").remaining=56;
  data.accounts[2].pools[0].windows[0].remaining=54;
  for (const family of ["small","medium","large"]) {
    for (const style of ["bars","cards","rows"]) {
      const chosen = await render(data,"week codex:1 gemini "+style,family);
      assert.match(chosen.text,/每周剩余.*Codex 1.*56%.*Gemini.*54%/);
      assert.equal(chosen.next,sec+900);
      assert.doesNotMatch(chosen.text,/Codex 2|5h|92%|Claude|84%/);
      assert.match((await render(data,"WEEK Gemini:1，Codex:2 "+style,family)).text,/Gemini.*54%.*Codex 2.*47%/);
    }
  }
  assert.match((await render(data,"week codex gemini")).text,/Codex 1.*56%.*Codex 2.*47%.*Gemini.*54%/);
  assert.match((await render(data,"5h codex:2 gemini")).text,/5h 剩余.*37%.*92%/);
  const third = await render(data,"week claude");
  assert.match(third.text,/Claude\/GPT.*—.*未提供/);
  assert.doesNotMatch(third.text,/9%|Gemini|5h/);
  assert.equal((await render(data,"gemini agy:1")).text.match(/Gemini/g).length,1);
  data.accounts[2].pools.shift();
  const absent = await render(data,"week codex:1 gemini");
  assert.match(absent.text,/56%.*Gemini.*—.*暂不可用/);
  assert.doesNotMatch(absent.text,/Claude|9%/);
  for (const parameter of ["week 5h","gmini","codex:0","rows cards","usage week","account gemini","usage codex","usage models agents","all week","all usage","all gemini"]) {
    const invalid = await render(data,parameter);
    assert.equal(invalid.downloaded,false);
    assert.match(invalid.text,/参数有误/);
    assert.doesNotMatch(invalid.text,/Token|%/);
  }
});

test("token rankings preserve the local total, show model shares and support grouping by provider",async()=>{
  const data=await sample();
  for (const style of ["bars","rows","cards"]) {
    const models = await render(data,"usage models "+style);
    assert.match(models.text,/4\.8k Token.*近 7 天 33\.6k/);
    assert.match(models.text,/按模型.*2\/4/);
    assert.match(models.text,/gpt-6\.3-astra/);
    assert.equal(models.text.match(/25%/g).length,2);
    const agents = await render(data,"usage agents "+style);
    assert.match(agents.text,/4\.8k Token.*Codex.*AGY/);
    for (const value of ["3.6k","75%","1.2k","25%","推断 100","模型待确认 1.2k"]) assert.ok(agents.text.includes(value),agents.text);
  }
  const zero = {...data.usage, tokens:0, rows:[], trend:data.usage.trend.map(r=>({...r,tokens:0}))};
  assert.match((await render({...data,usage:zero},"usage")).text,/0 Token.*今日暂无记录/);
  const byModel = await render(data,"usage","large");
  assert.match(byModel.text,/按模型.*gpt-6.3-astra.*其他.*模型待确认.*gemini-4-neon/);
});

test("widget names follow their selections through sync, rendering, opt-out and revoked access",async t=>{
  const dir=await temporary(t), folder=join(dir,"export");
  await mkdir(folder);
  const { service,request,settings }=fixture(()=>assert.fail("unexpected scan"),async()=>reports()[1],join(dir,"history"));
  t.after(()=>service.close());
  const rename=(provider,ordinal,alias,showInWidget)=>service.setAlias({...service.catalog(),provider,ordinal,alias,showInWidget});
  const config={ folder,...selectSources(service.catalog(),{ accounts:identifiers,accountUsage:true }) };
  const read=()=>json(join(folder,summaryName));
  const sync=async()=>{await publishSummary(config,request,()=>now);return read();};
  rename("codex",1,"本机名称",false);
  rename("codex",2,"副号",true);
  rename("antigravity",1,"家庭",true);
  const data=await sync();
  assert.doesNotMatch(JSON.stringify(data),/本机名称|private|example|widgetAlias|showInWidget|aliasRevision/);
  assert.deepEqual(data.accounts.map(a=>a.alias),[undefined,"副号","家庭"]);
  for(const family of ["medium","large"]) {
    assert.match((await render(data,"all",family)).text,/Codex 1.*副号.*家庭.*Gemini.*家庭.*Claude\/GPT/);
    assert.match((await render(data,"",family)).text,/每周剩余.*Codex 1.*副号.*家庭.*Gemini/);
  }
  assert.match((await render(data,"agy:1","small")).text,/家庭.*Gemini.*家庭.*Claude\/GPT/);
  assert.match((await render(data,"codex:2","small")).text,/副号.*37%/);
  assert.match((await render(data,"codex:2")).text,/副号 账号.*6k Token/);
  for (const family of ["small","medium","large"]) {
    const one=await render(data,"account codex:2",family);
    assert.match(one.text,/副号 · 官方日报.*6k Token/);
    assert.doesNotMatch(one.text,/Codex 2|家庭|本机名称/);
  }
  await assert.rejects(publishSummary(config,op=>{
    if(op==="widgets") rename("codex",2,"副号",false);
    return request(op);
  },()=>now),/账号名称已更新/);
  assert.deepEqual(await read(),data);
  const updated=await sync();
  assert.doesNotMatch(JSON.stringify(updated),/副号/);
  assert.match((await render(updated,"account codex:2")).text,/Codex 2 · 官方日报/);
  settings.providerInstances["private-2"].usageAccess="denied";
  service.update({type:"settingsUpdated",payload:{settings}});
  const revoked=await sync();
  assert.doesNotMatch(JSON.stringify(revoked),/家庭/);
  revoked.accounts[2].alias="should-ignore";
  revoked.accounts[1].alias="a@private";
  assert.doesNotMatch((await render(revoked)).text,/should-ignore|private/);
});

test("account pages pin one Codex, distinguish a missing day from zero, and keep device totals separate", async () => {
  const { service, config } = fixture();
  const data = projectSnapshot(await withReports(service,config),{ ...config, accountUsage:true },now);
  const first = await render(data,"account","large");
  assert.match(first.text,/账号用量.*Codex 1.*官方日报.*12k Token.*截至 2026-12-21.*延迟/);
  assert.match(first.text,/2026-12-15 \| 0 Token \| 2026-12-16 \| – .*2026-12-21 \| 12000 Token/);
  const failedRefresh = await withReports(service,config);
  failedRefresh.accounts[0].activity.stale = true;
  const old = projectSnapshot(failedRefresh,{ ...config, accountUsage:true },now);
  assert.match((await render(old,"account")).text,/旧数据.*Codex 1.*12k Token/);
  assert.doesNotMatch(first.text,/Codex 2|4.8k|Mac mini|Gemini|2026-12-14/);
  assert.match((await render(data)).text,/本机今日 4.8k Token/);
  assert.match((await render(data,"usage")).text,/今日用量.*4.8k Token.*Mac ·/);
  assert.match((await render(data,"usage","medium",sec,"en")).text,/Today.*4.8k tokens.*Mac ·/);
  assert.match((await render(data,"account","large",sec,"en")).text,/Account.*Daily report.*Through 2026-12-21/);
  assert.doesNotMatch((await render(data,"usage")).text,/(?:^|[^\d.])(?:12|6)k\b|官方日报/);
  for (const family of ["small","medium","large"]) {
    const second = await render(data,"account codex:2",family);
    assert.match(second.text,/Codex 2.*6k Token.*截至 2026-12-20/);
    assert.doesNotMatch(second.text,/Codex 1|12k|4.8k|37%/);
    const demo = await render(data,"demo account codex:2",family);
    assert.equal(demo.downloaded,false);
    assert.match(demo.text,/演示.*Codex 2.*6M Token.*截至/);
  }
  for (const parameter of ["account codex:3","account agy:1","account codex:bad"]) {
    assert.doesNotMatch((await render(data,parameter)).text,/Token/);
  }
  const midnight = data.usage.expiresAt;
  const cached = { ...data,writtenAt:sec+2400 };
  assert.doesNotMatch((await render(cached,"account","medium",sec+2400)).text,/旧数据/);
  assert.match((await render(cached,"account","medium",sec+3600)).text,/旧数据/);
  assert.match((await render(data,"","medium",midnight)).text,/旧数据.*Codex 1 账号.*截至 2026-12-21.*12k Token/);
  assert.doesNotMatch((await render(data,"usage","medium",midnight)).text,/Token/);
  delete data.usage;
  assert.match((await render(data)).text,/Codex 1 账号.*12k Token/);
  assert.match((await render(data,"codex:2")).text,/Codex 2 账号.*6k Token/);
  assert.doesNotMatch((await render(data,"agy:1")).text,/Token/);
  const expiry = data.accounts[0].activity.readAt+86400;
  assert.equal((await render(data,"account","medium",expiry-12)).next,expiry);
  assert.match((await render(data,"account","medium",expiry)).text,/旧数据.*已过期/);
  assert.doesNotMatch((await render(data,"","medium",expiry+120)).text,/Token/);
});

test("account page fails closed on legacy, revoked, mismatched or malformed reports without switching login", async () => {
  const data = await sample(), a = data.accounts[0];
  assert.match((await render(data,"account")).text,/Mac 小组件设置勾选官方日报/);
  delete data.usage;
  data.accounts[1].activity = reports()[1];
  for (const [status,reason] of [["mismatch",/不匹配/],["unsupported",/不支持/],["unavailable",/暂不可用/]]) {
    a.activity = { ...reports()[0],status };
    const view = await render(data,"account");
    assert.match(view.text,reason);
    assert.doesNotMatch(view.text,/Token|Codex 2/);
  }
  for (const days of [[],[null],reports()[0].days,[{ day:"2026-02-30",tokens:1 }],[{ day:"2026-12-10",tokens:-1 }]]) {
    a.activity = { status:"ready",readAt:sec,days };
    assert.match((await render(data,"account")).text,/暂不可用/);
  }
  a.activity = reports()[1];
  a.status = "revoked";
  a.pools = [];
  assert.match((await render(data)).text,/需重选.*Codex 2 账号.*6k Token/);
  assert.match((await render(data,"account codex:1")).text,/授权已撤回/);
  assert.doesNotMatch((await render(data,"account")).text,/Token/);
  assert.match((await render({ ...data,accounts:[],usageState:"revoked" },"account")).text,/授权已撤回/);
});

test("no invented zero on missing, malformed, expired, revoked or incomplete snapshots", async () => {
  const data = await sample();
  assert.match((await render(null)).text,/IrisRail.*未同步.*未找到同步文件/);
  for (const item of ["{",{}, { ...data,accounts:[{}] },{ ...data,usage:{...data.usage,rows:null} }]) {
    assert.match((await render(item)).text,/未同步.*摘要格式异常/);
  }
  const stale = (await render(data,"codex:1","medium",sec+1900)).text;
  assert.match(stale,/旧数据.*—.*待更新/);
  assert.doesNotMatch(stale,/84%|0%/);
  const tomorrow = (await render(data,"usage","medium",data.usage.expiresAt+100)).text;
  assert.match(tomorrow,/等待读取今日用量/);
  assert.doesNotMatch(tomorrow,/4.8k/);
  assert.match((await render({ ...data,usage:null,usageState:"revoked",accounts:[] })).text,/授权已撤回/);
  const empty = { ...data.usage,partial:true,tokens:0,rows:[],trend:data.usage.trend.map(r=>({...r,tokens:0})) };
  assert.doesNotMatch((await render({ ...data,usage:empty },"usage")).text,/0 Token/);
});

test("a hidden iCloud placeholder or a replaced local file gets one bounded download attempt",async()=>{
  const data=await sample();
  for (const fault of ["hidden","replaced"]) {
    const view=await render(data,"usage","medium",sec,"zh",{fault,localCopy:fault==="replaced"});
    assert.ok(view.downloaded);
    assert.match(view.text,/今日用量.*4\.8k Token/);
    assert.doesNotMatch(view.text,/未同步|缓存/);
    assert.equal(view.next,sec+900);
  }
  assert.equal((await render(data,"usage","medium",sec,"zh",{localCopy:true})).downloaded,false);
});

test("cold start failures show actionable causes and retry in five minutes, including a hung download",async()=>{
  const data=await sample();
  for (const [fault,reason] of [["cloud","iCloud 不可用"],["offline","摘要尚未下载"],["timeout","摘要尚未下载"],
    ["pending","摘要尚未下载"],["read","摘要读取失败"],["missing","未找到同步文件"],["format","摘要格式异常"]]) {
    const view=await render(fault==="format"?"{":fault==="missing"?null:data,"usage","medium",sec,"zh",{fault});
    assert.ok(view.text.includes(reason),view.text);
    assert.doesNotMatch(view.text,/等待 Mac 同步|Token|缓存/);
    assert.equal(view.next,sec+300);
  }
  const view=await render(data,"usage","small",sec,"en",{fault:"pending"});
  assert.match(view.text,/Download pending.*Keep Downloaded/);
});

test("one local preview seeds quota, model and account widgets without extending the lifetime or copying extra fields",async()=>{
  const storage={}, data=await sample();
  data.accounts[0].activity=reports()[1];
  data.accounts[0].alias="Personal";
  data.accounts[0].privateName="not-for-cache";
  data.usage.rows[0].path="not-for-cache";
  await render(data,"","medium",sec,"zh",{storage,inApp:true});
  assert.doesNotMatch(storage.raw,/not-for-cache/);
  await render(data,"usage","medium",sec+10,"zh",{storage});
  assert.equal(storage.writes,1);
  for (const fault of ["cloud","timeout","offline","read","pending","missing"]) {
    const view=await render(fault==="missing"?null:data,"usage","medium",sec+100,"zh",{storage,fault});
    assert.match(view.text,/缓存 11:00.*4\.8k Token.*gpt-6.3-astra/);
    assert.equal(view.next,sec+400);
  }
  const weekly=await render(null,"week codex:1","small",sec+150,"en",{storage});
  assert.match(weekly.text,/Cached 11:00.*Personal.*47%/);
  assert.match((await render(null,"account codex:1","large",sec+170,"zh",{storage})).text,/缓存.*Personal.*6k Token/);
  const reset=await render(null,"5h codex:1","medium",sec+300,"zh",{storage});
  assert.equal(reset.next,sec+320);
  assert.doesNotMatch((await render(null,"5h codex:1","small",sec+350,"zh",{storage})).text,/84%/);
  const last=await render(null,"usage","medium",sec+3500,"zh",{storage});
  assert.equal(last.next,sec+3600);
  assert.match(last.text,/缓存 11:00/);
  const expired=await render(null,"usage","medium",sec+3600,"zh",{storage});
  assert.match(expired.text,/未同步.*未找到同步文件/);
  assert.equal(storage.raw,undefined);
  assert.equal(storage.writes,1);
});

test("cloud recovery replaces the full selection, with no cached readings after stop, full revocation or invalid input",async()=>{
  const storage={}, data=await sample();
  await render(data,"","medium",sec,"zh",{storage});
  const next={schema:data.schema,writtenAt:sec+30,accounts:[data.accounts[1]]};
  const live=await render(next,"usage","medium",sec+31,"zh",{storage});
  assert.match(live.text,/尚无用量摘要/);
  assert.doesNotMatch(live.text,/缓存|4\.8k/);
  assert.equal(live.next,sec+931);
  assert.match((await render(null,"codex:1","medium",sec+32,"zh",{storage})).text,/未找到所选账号/);
  assert.doesNotMatch(storage.raw,/gpt-6|alias|antigravity/);
  const stopped={schema:data.schema,accounts:[],usageState:"revoked",writtenAt:sec+60};
  const revoked={...next,accounts:[{...next.accounts[0],pools:[],status:"revoked"}]};
  for (const update of [stopped,revoked,{...stopped,usage:data.usage},"{",{...next,schema:"unknown"}]) {
    await render(data,"","medium",sec+45,"zh",{storage});
    assert.ok(storage.raw);
    await render(update,"usage","medium",sec+60,"zh",{storage});
    assert.equal(storage.raw,undefined);
    assert.doesNotMatch((await render(null,"usage","medium",sec+61,"zh",{storage})).text,/缓存|Token/);
  }
});

test("losing one selected login clears its readings without disabling the other login or local usage",async()=>{
  const storage={}, data=await sample();
  data.accounts.length=2;
  data.accounts[0].activity=reports()[1];
  data.accounts[0].alias="Previous";
  await render(data,"usage","medium",sec,"zh",{storage});
  assert.match(storage.raw,/Previous/);
  const lost={...data.accounts[0],pools:[],status:"revoked"};
  const partial={...data,accounts:[lost,data.accounts[1]],writtenAt:sec+100};
  await render(partial,"usage","medium",sec+100,"zh",{storage});
  assert.ok(storage.raw);
  assert.deepEqual(JSON.parse(storage.raw).accounts[0],{provider:"codex",ordinal:1,pools:[],status:"revoked"});
  assert.doesNotMatch(storage.raw,/Previous|activity/);
  const cached=param=>render(null,param,"medium",sec+200,"zh",{storage});
  assert.match((await cached("usage")).text,/缓存.*4\.8k Token/);
  assert.match((await cached("5h codex:2")).text,/缓存.*37%/);
  assert.match((await cached("account")).text,/授权已撤回/);
  assert.doesNotMatch((await cached("account codex:1")).text,/Previous|6k Token|Codex 2/);
  const quotaOnly={...partial,usageState:"revoked",usage:undefined,writtenAt:sec+150};
  await render(quotaOnly,"usage","medium",sec+150,"zh",{storage});
  assert.match((await cached("5h codex:2")).text,/缓存.*37%/);
  assert.match((await cached("usage")).text,/用量授权已撤回/);
  assert.doesNotMatch(storage.raw,/gpt-6|tokens/);
  await render({...quotaOnly,accounts:[data.accounts[1]]},"usage","medium",sec+170,"zh",{storage});
  assert.equal(JSON.parse(storage.raw).accounts.length,1);
  assert.doesNotMatch(storage.raw,/gpt-6|tokens/);
  assert.doesNotMatch((await cached("usage")).text,/Token/);
});

test("cached local tokens expire at Mac midnight and broken storage never hides valid cloud data",async()=>{
  const storage={}, data=await sample();
  data.usage.expiresAt=sec+120;
  await render(data,"usage","medium",sec,"zh",{storage});
  assert.equal((await render(null,"usage","medium",sec+60,"zh",{storage})).next,sec+120);
  const tomorrow=await render(null,"usage","medium",sec+120,"zh",{storage});
  assert.match(tomorrow.text,/等待读取今日用量/);
  assert.doesNotMatch(tomorrow.text,/4\.8k|gpt-6/);
  storage.raw="{";
  assert.match((await render(null,"usage","medium",sec,"zh",{storage})).text,/未同步/);
  assert.equal(storage.raw,undefined);
  storage.full=true;
  assert.match((await render(data,"usage","medium",sec,"zh",{storage})).text,/4\.8k Token/);
  assert.equal(storage.raw,undefined);
  storage.full=false;
  for (const param of ["demo usage","bad-parameter"]) await render(data,param,"medium",sec,"zh",{storage});
  assert.equal(storage.raw,undefined);
});

test("setup, sync and stop use a private socket and a temporary HOME without a launch agent", async t => {
  const home = await mkdtemp("/tmp/iris-widget-");
  t.after(()=>rm(home,{ recursive:true, force:true }));
  const state = join(home,"Library/Application Support/IrisRail"), folder = join(home,"demo");
  await mkdir(state,{ recursive:true });
  await mkdir(folder);
  const path = join(state,"control.sock"), settings = join(state,"scriptable.json");
  let reads = 0, probes = 0, options;
  const { service } = fixture(()=>reads++, async()=>reports()[probes++]);
  const request = async op => {
    if (op === "widgets") return service.catalog();
    assert.ok(op.startsWith("widgets-read "));
    options = JSON.parse(op.slice(13));
    return service.collect(options,false);
  };
  const manager = widgetSync({dir:state, request, now:()=>now, later:()=>assert.fail("manual setup must never schedule")});
  await manager.restore();
  t.after(()=>manager.close());
  const handle = op => op.startsWith("widget-sync ") ? manager.act(JSON.parse(op.slice(12)),{cli:true}) : request(op);
  const daemon = createServer(peer=>{
    peer.setEncoding("utf8");
    let input = "";
    peer.on("data",part=>{
      input+=part;
      if (input.includes("\n")) handle(input.trim()).then(result=>peer.end(JSON.stringify(result)),e=>peer.end(JSON.stringify({error:e.message})));
    });
  });
  daemon.listen(path);
  await once(daemon,"listening");
  t.after(()=>daemon.close());
  await chmod(path,0o600);
  const cli = fileURLToPath(new URL("../scripts/scriptable.mjs",import.meta.url));
  const run = async (...args)=>(await exec(process.execPath,[cli,...args],{ env:{ HOME:home } })).stdout;
  const list = await run("list");
  assert.match(list,/codex:1 可选.*codex:2 可选.*antigravity:1 可选/s);
  assert.doesNotMatch(list,/private/);
  await run("setup","--accounts",identifiers,"--folder",folder);
  assert.equal(await readFile(join(folder,"IrisRail.js"),"utf8"),js);
  assert.equal((await lstat(settings)).mode & 0o777,0o600);
  assert.equal((await json(join(folder,summaryName))).accounts.length,3);
  await run("sync");
  assert.ok(!("accountUsage" in options));
  assert.equal(probes,0);
  assert.ok((await json(join(folder,summaryName))).accounts.every(a=>!("activity" in a)));
  const target = join(folder,"IrisRail.js"), prior = await json(settings);
  await writeFile(target,"old version or local edits");
  const setup = ["setup","--accounts",identifiers,"--account-usage","--folder",folder];
  await assert.rejects(run(...setup),/已有其他/);
  assert.equal(await readFile(target,"utf8"),"old version or local edits");
  assert.deepEqual(await json(settings),prior);
  await rename(target,target+".backup");
  await run(...setup);
  assert.equal(await readFile(target,"utf8"),js);
  assert.equal((await json(settings)).accountUsage,true);
  assert.equal(probes,2);
  assert.match(await run("sync"),/accountReports: 2/);
  assert.equal(probes,2);
  assert.equal(options.accountUsage,true);
  assert.deepEqual(options.usageProviders,[]);
  assert.equal(reads,0);
  const synced = await json(join(folder,summaryName));
  assert.equal(synced.accounts[0].activity.days.length,3);
  assert.ok(!synced.accounts[2].activity && !synced.usage);
  await assert.rejects(run("setup","--accounts","antigravity:1","--account-usage","--folder",folder),/Codex/);
  await run("setup","--accounts",identifiers,"--folder",folder);
  assert.ok(!("accountUsage" in options));
  assert.ok((await json(join(folder,summaryName))).accounts.every(a=>!("activity" in a)));
  await run("stop");
  await assert.rejects(lstat(settings),{ code:"ENOENT" });
  assert.equal((await json(join(folder,summaryName))).usageState,"revoked");
  await writeFile(join(folder,summaryName),JSON.stringify({ ...synced,usageState:"revoked" }));
  await assert.rejects(run(...setup),/确认来源/);
  await rm(join(folder,summaryName));
  await writeFile(join(folder,"IrisRail.js"),"other");
  await assert.rejects(run("setup","--accounts",identifiers,"--folder",folder),/已有其他/);
  await chmod(path,0o666);
  await assert.rejects(run("list"),/不可信/);
  await assert.rejects(lstat(join(home,"Library/LaunchAgents")),{ code:"ENOENT" });
});
