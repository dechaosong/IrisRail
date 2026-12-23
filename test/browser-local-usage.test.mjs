import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";

const tab = '[role=tab][aria-label="用量统计"]';
const local = '.ir-model-fold', sessions = '.ir-usage-scope [aria-label="T3 会话"]';
const accounts = '.ir-usage-scope [aria-label="账号用量"]';
async function openModels(page,host) {
  await page.click(accounts,host);
  await page.waitFor("expandable local totals",(h,s)=>ui(h,s)?.checkVisibility(),host,local);
  await page.click(local,host);
}
const setRevision = value => {
  window.originalStatus ??= window.fixtureDesktop.status;
  window.fixtureDesktop.status = () => ({ ...window.originalStatus(), localUsageRevision:value, usageOptions:{localUsage:true,accountUsage:true,daily:true,history:true} });
  document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
};

function sample({ usageOptions:o, revision }, scale = 1) {
  const days = Array.from({ length:o.days }, (_, i) => {
    const rows = [
      { provider:"codex", model:"gpt-6.3-astra", input:(10000 + 12500*i)*scale, cached:8000*scale, output:4000*scale, reasoning:100*scale, records:5 },
      { provider:"antigravity", model:"gemini-4-neon", input:(12000 + 3500*i)*scale, cached:5000*scale, output:2000*scale, reasoning:200*scale, records:3 }
    ];
    return { day:"2026-12-" + (15+i), rows, input:rows[0].input + rows[1].input, output:6000*scale };
  });
  const rows = days[0].rows.map(({ provider, model },j) => ({ provider, model,
    ...Object.fromEntries(["input","output","cached","reasoning","records"].map(k=>[k,days.reduce((n,d)=>n+d.rows[j][k],0)])) }));
  return { localUsage:{ revision, providers:["codex","antigravity"], disabled:1, excluded:[], issues:[], includeDisabled:o.includeDisabled,
    timeZone:"Asia/Shanghai", readAt:1797917000, days, rows, magpie:{ available:true, matched:27, tokens:223 } } };
}

test("sessions stay first with late pairing, local reads require a click, and controls fit at 320px", { timeout:30000 }, t =>
  withChat(t, async (page, fixture) => {
    const queries = [];
    fixture.control.view = body => {
      if (body.accountUsage) return accountSample(body,new Set());
      if (!body.localUsage) return;
      queries.push(body);
      return sample(body);
    };
    await page.evaluate(() => document.querySelector("#go-settings").click());
    await page.waitFor("usage tab", s => ui("settings",s)?.checkVisibility(), tab);
    await page.click(tab,"settings");
    await page.waitFor("sessions first", () => ui("settings",".ir-st-kpis")?.checkVisibility());
    assert.deepEqual(await page.evaluate(() => [...ui("settings",".ir-usage-scope").children].map(b=>[b.textContent,b.getAttribute("aria-pressed"),b.disabled])),
      [["T3 会话","true",false],["账号用量","false",true]]);
    await page.evaluate(setRevision,"local-1");
    await page.waitFor("account option enabled", s=>!ui("settings",s).disabled,accounts);
    assert.equal(await page.evaluate(s=>ui("settings",s).getAttribute("aria-pressed"),sessions),"true");
    assert.equal(queries.length,0);
    await page.click(accounts,"settings");
    await page.waitFor("quotas only",()=>ui("settings",".ir-usage-account")?.innerText.includes("59%"));
    assert.equal(queries.length,0);
    // A 480px window keeps the native sidebar, leaving less room than the 320px layout.
    await page.resize(480);
    const fitsQuota = ()=> {
      const panel=ui("settings",".ir-quota-view");
      const name=panel.querySelector(".ir-usage-identity");
      const weekly=name.parentElement.children[2];
      return panel.scrollWidth<=panel.clientWidth+1 && weekly.checkVisibility() &&
        weekly.getBoundingClientRect().top>=name.getBoundingClientRect().bottom &&
        weekly.getBoundingClientRect().right<=panel.getBoundingClientRect().right+1;
    };
    assert.ok(await page.evaluate(fitsQuota));
    await page.click('.ir-account-meta [aria-label="额度走势"]',"settings");
    assert.ok(await page.evaluate(fitsQuota));
    await page.click('.ir-account-meta [aria-label="额度走势"]',"settings");
    await page.resize(1000);
    assert.ok(await page.evaluate(s=>ui("settings",s).getAttribute("aria-expanded")==="false" && !ui("settings",".ir-local-total"),local));
    await page.click(local,"settings");
    await page.waitFor("usage by model", () => ui("settings",".ir-local-total")?.textContent==="532k");
    assert.equal(queries[0].usageOptions.compare,false);
    assert.equal(queries[0].usageOptions.includeDisabled,false);
    assert.equal(await page.evaluate(() => ui("settings",".ir-local .ir-st-kpi").title),"532,000 tokens");
    await page.resize(320);
    await page.click('.ir-local [data-day="2026-12-15"]',"settings");
    assert.equal(await page.evaluate(() => ui("settings",".ir-local-total").textContent), "28k");
    assert.ok(await page.evaluate(() => {
      const el = ui("settings",".ir-local");
      return el.scrollWidth <= el.clientWidth + 1;
    }));
    await page.click('.ir-local-meta [aria-label="高级选项"]',"settings");
    await page.click('.ir-local-options label:first-child input',"settings");
    await page.waitFor("disabled sources included", () => ui("settings",".ir-local-total")?.textContent==="532k");
    assert.equal(queries.at(-1).usageOptions.includeDisabled,true);
    await page.click('.ir-local-options label:last-child input',"settings");
    await page.waitFor("gateway comparison", () => ui("settings",".ir-local")?.innerText.includes("223 Token"));
    assert.equal(queries.at(-1).usageOptions.compare,true);
    await page.click('.ir-local [data-period="full"]',"settings");
    await page.waitFor("previous seven full days", () => ui("settings",".ir-local-total")?.textContent==="532k");
    assert.equal(queries.at(-1).usageOptions.completed,true);
    await page.click('.ir-local [data-period="1"]',"settings");
    await page.waitFor("today only", () => ui("settings",".ir-local-total")?.textContent==="28k");
    assert.equal(queries.at(-1).usageOptions.days,1);
    assert.equal(await page.evaluate(()=>ui("settings",".ir-local .ir-st-legend-item").textContent),"Codex 14k");
    await page.click(sessions,"settings");
    assert.ok(await page.evaluate(() => ui("settings",".ir-local").hidden && !ui("settings",".ir-local-total")));
    await page.waitFor("session read complete",()=>ui("settings",".ir-st-kpis")?.checkVisibility() && ui("settings",".ir-st-progress")?.hidden);
    const count = queries.length;
    await openModels(page,"settings");
    assert.equal(await page.evaluate(() => ui("settings",".ir-local-total")?.textContent),"28k");
    assert.equal(queries.length,count,"no re-read after returning to local usage");
    await page.click('.ir-local [data-period="full"]',"settings");
    assert.equal(await page.evaluate(() => ui("settings",".ir-local-total")?.textContent),"532k");
    assert.equal(queries.length,count,"each combination has a separate cache");
    await page.click('[role=tab][aria-label="输入框"]',"settings");
    assert.equal(await page.evaluate(() => !!ui("settings",".ir-local-total")),false);
    await page.click(tab,"settings");
    assert.equal(await page.evaluate(s=>ui("settings",s).getAttribute("aria-pressed"),sessions),"true");
  },{ paired:true }));

test("a slow read and refresh keep modal bounds, visible totals, selected day and the session default", { timeout:30000 }, t =>
  withChat(t, async (page, fixture) => {
    const first = Promise.withResolvers(), refresh = Promise.withResolvers();
    t.after(first.resolve); t.after(refresh.resolve);
    let queries = 0;
    fixture.control.view = async body => {
      if (body.accountUsage) return accountSample(body,new Set());
      if (!body.localUsage) return;
      queries++;
      if (queries === 1) await first.promise;
      if (queries === 2) await refresh.promise;
      if (queries === 3) return 503;
      return sample(body,14650);
    };
    await page.evaluate(setRevision,"local-1");
    await page.click(".ir-hud:not(.ir-probe)","hud");
    await page.click('[data-usage-entry="all"]',"hud");
    await page.waitFor("default active session", s=>ui("modal",s)?.getAttribute("aria-pressed")==="true",sessions);
    assert.equal(queries,0);
    const layout = () => ["dialog",".ir-usage-scope"].map(s=>{
      const {x,y,width,height} = ui("modal",s).getBoundingClientRect();
      return [x,y,width,height];
    });
    const before = await page.evaluate(layout);
    await openModels(page,"modal");
    await page.waitFor("load in place",()=>ui("modal",".ir-local [aria-busy=true] .ir-local-placeholder")?.checkVisibility());
    assert.deepEqual(await page.evaluate(layout),before);
    const dataLayout = () => [".ir-local .ir-st-kpis",".ir-local .ir-st-chart-box",".ir-local .ir-st-table"].map(s=>ui("modal",s).getBoundingClientRect().y);
    const loading = await page.evaluate(dataLayout);
    first.resolve();
    await page.waitFor("compact billions",()=>ui("modal",".ir-local-total")?.textContent==="7.8B");
    assert.deepEqual(await page.evaluate(layout),before);
    assert.deepEqual(await page.evaluate(dataLayout),loading);
    assert.equal(await page.evaluate(()=>ui("modal",".ir-local .ir-st-kpi").title),"7,793,800,000 tokens");
    assert.ok(await page.evaluate(()=>ui("modal",".ir-local .ir-st-amount-val").textContent.endsWith("B")));
    await page.resize(320);
    assert.ok(await page.evaluate(()=>{
      const values = [...ui("modal",".ir-local").querySelectorAll(".ir-st-day-val")].map(n=>n.getBoundingClientRect());
      return values.length===7 && values.every((v,i)=>i===0 || values[i-1].right + 1 <= v.left);
    }));
    await page.resize(1000);
    await page.click('.ir-local [data-day="2026-12-15"]',"modal");
    // Scrolling to the nested chart moves the tabs with the report, never the dialog.
    const scrolled = await page.evaluate(layout);
    assert.deepEqual(scrolled[0],before[0]);
    await page.click('.ir-local-meta [aria-label="刷新"]',"modal");
    await page.waitFor("refresh keeps last value",()=>ui("modal",".ir-local [aria-busy=true] .ir-local-total")?.textContent==="410.2M");
    assert.deepEqual(await page.evaluate(layout),scrolled);
    refresh.resolve();
    await page.waitFor("refreshed",()=>!ui("modal",'.ir-local-meta [aria-label="刷新"]').disabled);
    assert.deepEqual(await page.evaluate(layout),scrolled);
    assert.equal(await page.evaluate(()=>ui("modal",".ir-local-total").textContent),"410.2M");
    await page.click('.ir-local-meta [aria-label="刷新"]',"modal");
    await page.waitFor("failed refresh keeps the reading with a warning",()=>
      ui("modal",".ir-local [role=alert]")?.innerText.includes("刷新失败") && ui("modal",".ir-local-total").textContent==="410.2M");
    await page.evaluate(setRevision,"local-2");
    await page.waitFor("clear on account change", s=>ui("modal",s)?.getAttribute("aria-pressed")==="true",sessions);
    assert.equal(await page.evaluate(()=>ui("modal",".ir-local").textContent.includes("410.2M")),false);
    assert.equal(queries,3);
  },{ paired:true }));

function accountSample({ revision, usageOptions }, ready) {
  const readAt = Date.now()/1000, checkedAt = readAt-60;
  const rate = (id, remaining) => {
    const resetsAt = readAt+(id==="5h" ? 3200 : 354600);
    const history = Array.from({length:96},(_,i) => [checkedAt-(95-i)*900,
      id==="week" ? Math.min(100,remaining+(95-i)*0.35) : (remaining+2*(95-i))%100,resetsAt]);
    return { id, remaining, resetsAt, history };
  };
  const rows = [855100485,0,932889204,null,424601000,1234988222,1050642000];
  const make = (ordinal,n) => {
    const days = rows.flatMap((tokens,i)=>tokens == null ? [] : [{day:"2026-12-"+(15+i),tokens:tokens*n}]);
    const activity = usageOptions.includeDaily && ready.has(ordinal) ? { status:"ready",readAt,days } : undefined;
    return {provider:"codex",ordinal,status:"ready",checkedAt,activity,
      pools:[{id:"default",windows:[...(ordinal===2?[rate("5h",16)]:[]),rate("week",ordinal===1?59:37)]}]};
  };
  return { accountUsage:{revision, aliasRevision:0, readAt, accounts:[make(1,1),make(2,2),
    {provider:"antigravity",ordinal:1,status:"ready",checkedAt,pools:[
      {id:"gemini",windows:[rate("5h",75),rate("week",82)]},
      {id:"3p",windows:[rate("5h",24),rate("week",43)]}
    ]}] } };
}

test("account usage shows cached limits before daily data, never merges logins and isolates the two history sources", { timeout:30000 }, t =>
  withChat(t, async (page, fixture) => {
    const queries = [], ready = new Set(), gate = Promise.withResolvers();
    t.after(gate.resolve);
    fixture.control.view = async body => {
      if (body.localUsage) return sample(body);
      if (!body.accountUsage) return;
      queries.push(body);
      if (!body.usageOptions.cachedOnly) {
        await gate.promise;
        ready.add(body.usageOptions.ordinal ?? 1);
      }
      return accountSample(body,ready);
    };
    await page.evaluate(setRevision,"local-1");
    await page.click(".ir-hud:not(.ir-probe)","hud");
    await page.click('[data-usage-entry="all"]',"hud");
    await page.waitFor("default sessions", s=>ui("modal",s)?.getAttribute("aria-pressed")==="true",sessions);
    assert.equal(queries.length,0);
    await page.click(accounts,"modal");
    await page.waitFor("fast limits",()=>ui("modal",".ir-usage-account")?.innerText.includes("Claude/GPT"));
    assert.equal(queries.length,1);
    assert.equal(queries[0].usageOptions.includeDaily,false);
    assert.ok(await page.evaluate(()=>!ui("modal",".ir-usage-account .ir-st-daily") && !ui("modal",".ir-usage-account-spark")));
    await page.click('.ir-account-meta [aria-label="额度走势"]',"modal");
    assert.equal(queries.length,1);
    await page.click('[data-choice="daily"]',"modal");
    const before = await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-kpis").getBoundingClientRect().top);
    assert.ok(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-local-placeholder")?.checkVisibility()));
    gate.resolve();
    await page.waitFor("daily buckets",()=>ui("modal",".ir-usage-account")?.innerText.includes("6/7"));
    assert.equal(queries.length,2);
    assert.equal(queries[1].usageOptions.includeDaily,true);
    assert.equal(queries[1].usageOptions.activityOnly,true);
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-kpis").getBoundingClientRect().top),before);
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-kpi").title),"1,050,642,000 tokens");
    assert.ok(await page.evaluate(()=>{
      const root = ui("modal",".ir-usage-account");
      return [...root.querySelectorAll(".ir-usage-account-grid")].every(row=>
        row.getBoundingClientRect().left === root.getBoundingClientRect().left &&
        row.clientWidth === root.clientWidth && row.scrollWidth <= row.clientWidth+1);
    }));
    assert.ok(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-bar-missing") && ui("modal",".ir-usage-account .ir-st-day-val").nextElementSibling));
    assert.ok(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-usage-account-spark path")?.getAttribute("d").includes("L")));
    await page.click('.ir-usage-account [aria-label="30 天"]',"modal");
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-daily").children.length),30);
    await page.click('.ir-usage-account [aria-label="Codex 2"]',"modal");
    await page.waitFor("second account",()=>ui("modal",".ir-usage-account .ir-st-kpi")?.title==="2,101,284,000 tokens");
    assert.equal(queries.at(-1).usageOptions.ordinal,2);
    assert.equal(queries.at(-1).usageOptions.activityOnly,true);
    await openModels(page,"modal");
    await page.waitFor("local totals",()=>ui("modal",".ir-local-total")?.textContent==="532k");
    assert.ok(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-daily")?.checkVisibility()));
    await page.click(local,"modal");
    assert.ok(await page.evaluate(()=>!ui("modal",".ir-local-total")));
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-kpi").title),"2,101,284,000 tokens");
    await page.click('.ir-usage-account [aria-label="Codex 1"]',"modal");
    assert.equal(queries.length,3);
    await page.click('[data-choice="daily"]',"modal");
    assert.ok(await page.evaluate(()=>!ui("modal",".ir-usage-account .ir-st-daily")));
    await page.click('[data-choice="daily"]',"modal");
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-kpi").title),"1,050,642,000 tokens");
    assert.equal(queries.length,3);
    await page.resize(320);
    const fits = ()=>[".ir-usage-scope",".ir-usage-account",".ir-usage-account .ir-st-daily"].every(s=>{
      const node=ui("modal",s); return node.scrollWidth<=node.clientWidth+1;
    });
    assert.ok(await page.evaluate(fits));
    await page.click('.ir-usage-account [aria-label="90 天"]',"modal");
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-daily").children.length),90);
    assert.ok(await page.evaluate(fits));
    assert.equal(await page.evaluate(()=>{
      const plot = ui("modal",".ir-usage-account .ir-st-daily");
      plot.focus();
      plot.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft"}));
      return ui("modal",".ir-usage-account-detail").textContent;
    }),"2026-12-20 · 1,234,988,222 tokens");
    await page.evaluate(setRevision,"local-2");
    await page.waitFor("lost prior permission",()=>!ui("modal",".ir-usage-account")&&!ui("modal",".ir-local-total"));
    await openModels(page,"modal");
    await page.waitFor("re-read",()=>ui("modal",".ir-local-total")?.textContent==="532k");
  },{paired:true}));

test("a closed popup shares cached totals with settings, stale totals remain during refresh and expire at local midnight", { timeout:30000 }, t =>
  withChat(t, async (page,fixture)=>{
    const stale = Promise.withResolvers(), nextDay = Promise.withResolvers();
    t.after(stale.resolve);
    t.after(nextDay.resolve);
    let reads = 0;
    fixture.control.view = async body => {
      if (body.accountUsage) return accountSample(body,new Set());
      if (!body.localUsage) return;
      const n = ++reads;
      if (n===2) await stale.promise;
      if (n===3) await nextDay.promise;
      return sample(body,n);
    };
    await page.evaluate(()=>{
      const Clock = Date;
      window.clock = new Clock(2026,11,22,23,54).getTime();
      window.Date = class extends Clock {
        constructor(...args) { super(...(args.length ? args : [window.clock])); }
        static now() { return window.clock; }
      };
    });
    await page.evaluate(setRevision,"clock-1");
    await page.click(".ir-hud:not(.ir-probe)","hud");
    await page.click('[data-usage-entry="all"]',"hud");
    await page.waitFor("default source", s=>ui("modal",s)?.getAttribute("aria-pressed")==="true",sessions);
    await openModels(page,"modal");
    await page.waitFor("first",()=>ui("modal",".ir-local-total")?.textContent==="532k");
    await page.press("Escape");
    await page.waitFor("cleared hidden DOM",()=>!ui("modal",".ir-local-total"));
    await page.evaluate(()=>{window.clock+=270000;document.querySelector("#go-settings").click();});
    await page.waitFor("settings tab",s=>ui("settings",s)?.checkVisibility(),tab);
    await page.click(tab,"settings");
    await page.waitFor("opens on sessions",s=>ui("settings",s)?.getAttribute("aria-pressed")==="true",sessions);
    await openModels(page,"settings");
    assert.equal(await page.evaluate(()=>ui("settings",".ir-local-total").textContent),"532k");
    assert.equal(reads,1);
    await page.click(sessions,"settings");
    await page.evaluate(()=>{window.clock+=30000;});
    await openModels(page,"settings");
    await page.waitFor("stale while refreshing",()=>ui("settings",".ir-local [aria-busy=true] .ir-local-total")?.textContent==="532k");
    stale.resolve();
    await page.waitFor("updated",()=>ui("settings",".ir-local-total")?.textContent==="1.1M");
    await page.click(sessions,"settings");
    await page.evaluate(()=>{window.clock+=60000;});
    await openModels(page,"settings");
    await page.waitFor("new day",()=>ui("settings",".ir-local [aria-busy=true] .ir-local-placeholder")?.checkVisibility());
    assert.equal(await page.evaluate(()=>ui("settings",".ir-local-total")?.textContent),"");
    nextDay.resolve();
    await page.waitFor("new day report",()=>ui("settings",".ir-local-total")?.textContent==="1.6M");
    assert.equal(reads,3);
  },{paired:true}));

test("quota expiration hides the old percentage before a delayed refresh and leaves keyboard focus and local history untouched", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    const gate = Promise.withResolvers();
    t.after(gate.resolve);
    const calls = [];
    const ready = new Set([1,2]);
    const reset = Date.now()/1000+30;
    fixture.control.view = async body=>{
      if(!body.accountUsage) return;
      calls.push(body.usageOptions);
      if(calls.length>2) await gate.promise;
      const response = accountSample(body,ready);
      const first = response.accountUsage.accounts[0];
      if(calls.length<=2) first.pools[0].windows[0].resetsAt=reset;
      else {
        first.pools[0].windows[0].remaining=99;
        if(first.activity) first.activity.stale=true;
      }
      return response;
    };
    await page.evaluate(setRevision,"clock-2");
    await page.evaluate(()=>document.querySelector("#go-settings").click());
    await page.waitFor("settings tab",s=>ui("settings",s)?.checkVisibility(),tab);
    await page.click(tab,"settings");
    await page.click(accounts,"settings");
    await page.waitFor("first quota",()=>ui("settings",".ir-usage-account")?.innerText.includes("59%"));
    await page.click('[data-choice="daily"]',"settings");
    await page.waitFor("current report",()=>ui("settings",".ir-usage-account .ir-st-kpi")?.title==="1,050,642,000 tokens");
    await page.click('.ir-usage-account [aria-label="30 天"]',"settings");
    assert.ok(await page.evaluate(()=>ui("settings",'.ir-usage-account [aria-label="30 天"]').matches(":focus")));
    await page.click(sessions,"settings");
    await page.evaluate(()=>{const real=Date.now; Date.now=()=>real()+31000;});
    await page.click(accounts,"settings");
    await page.waitFor("expired",()=>ui("settings",".ir-usage-account")?.innerText.includes("待刷新"));
    assert.ok(await page.evaluate(()=>!ui("settings",".ir-usage-account").innerText.includes("59%")));
    gate.resolve();
    await page.waitFor("new quota",()=>ui("settings",".ir-usage-account")?.innerText.includes("99%"));
    await page.click('[data-choice="daily"]',"settings");
    await page.waitFor("stale warning",()=>ui("settings",".ir-usage-account").innerText.includes("日报更新失败"));
    assert.equal(calls.length,4);
    assert.equal(calls[0].cachedOnly,true);
    assert.equal(calls[2].cachedOnly,undefined);
    assert.deepEqual(calls.map(c=>[c.includeDaily,c.activityOnly]),[[false,undefined],[true,true],[false,undefined],[true,true]]);
    await page.click('[data-lang="en"]',"settings");
    await page.resize(320);
    await page.waitFor("English stale warning",()=>ui("settings",".ir-usage-account")?.innerText.includes("Could not refresh"));
    assert.ok(await page.evaluate(()=>{
      const panel=ui("settings",".ir-usage-account");
      return panel.scrollWidth<=panel.clientWidth+1;
    }));
  },{paired:true}));

test("renaming updates both AGY pools and the chosen Codex without refreshing, with opt-in and reset", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    const saves=[],reads=[];
    let allow=true;
    fixture.control.view=body=>{
      if(!body.accountUsage) return;
      reads.push(body.usageOptions);
      const result=accountSample(body,new Set([1,2]));
      if(body.usageOptions.activityOnly) {
        Object.assign(result.accountUsage.accounts[1],{alias:"副号",showInWidget:true});
        result.accountUsage.aliasRevision=1;
      } else if(reads.length>1) {
        result.accountUsage.aliasRevision=4;
        result.accountUsage.accounts[0].alias="另一窗口";
      }
      return result;
    };
    fixture.control.setAlias=body=>{
      if(!allow) return null;
      saves.push(body);
      return {...body,aliasRevision:body.aliasRevision+1};
    };
    await page.evaluate(setRevision,"rename");
    await page.click(".ir-hud:not(.ir-probe)","hud");
    await page.click('[data-usage-entry="all"]',"hud");
    await page.waitFor("default sessions",s=>ui("modal",s)?.getAttribute("aria-pressed")==="true",sessions);
    await page.click(accounts,"modal");
    const second='[data-choice="codex-2-default"]',agy='[data-choice="antigravity-1-3p"]';
    const input=".ir-alias-edit input[type=text]",check=".ir-alias-edit input[type=checkbox]";
    const enter=async name=>page.evaluate((s,v)=>{ui("modal",s).value=v;},input,name);
    const saved=async()=>page.waitFor("name saved",()=>!ui("modal",".ir-alias-edit"));
    await page.waitFor("edit control",s=>ui("modal",s)?.checkVisibility(),second);
    await page.click(second,"modal");
    assert.ok(await page.evaluate((s,c)=>ui("modal",s).matches(":focus") && !ui("modal",c).checked,input,check));
    await enter("测试取消");
    await page.press("Escape");
    await saved();
    assert.ok(await page.evaluate(s=>ui("modal",s).matches(":focus"),second));
    assert.equal(saves.length,0);
    await page.click(second,"modal");
    await enter("  副号  ");
    await page.click(check,"modal");
    await page.evaluate(s=>ui("modal",s).focus(),input);
    await page.press("Enter");
    await saved();
    assert.deepEqual(saves[0],{provider:"codex",ordinal:2,revision:"rename",aliasRevision:0,environmentId:"a",alias:"副号",showInWidget:true});
    assert.equal(await page.evaluate(s=>ui("modal",s).textContent,second),"副号");
    await page.click('[data-choice="daily"]',"modal");
    await page.waitFor("report for alias",()=>ui("modal",".ir-usage-account .ir-st-kpi")?.title==="1,050,642,000 tokens");
    await page.click('.ir-usage-account [aria-label="副号"]',"modal");
    assert.equal(await page.evaluate(()=>ui("modal",".ir-usage-account .ir-st-kpi").title),"2,101,284,000 tokens");
    assert.equal(reads.length,2);
    assert.equal(reads[1].activityOnly,true);
    await page.click(agy,"modal");
    await enter("abcdefghij0123456");
    await page.click(".ir-alias-save","modal");
    await page.waitFor("length warning",()=>ui("modal",".ir-alias-edit [role=alert]")?.innerText.includes("16"));
    await enter("工作");
    await page.click(".ir-alias-save","modal");
    await saved();
    assert.equal(saves[1].showInWidget,false);
    const names=()=>[...ui("modal",".ir-usage-account").querySelectorAll("button.ir-st-name")].map(b=>b.textContent);
    assert.deepEqual(await page.evaluate(names),["Codex 1","副号","工作 · Gemini","工作 · Claude/GPT"]);
    await page.click(sessions,"modal");
    await page.click(accounts,"modal");
    assert.equal(reads.length,2);
    assert.deepEqual(await page.evaluate(names),["Codex 1","副号","工作 · Gemini","工作 · Claude/GPT"]);
    await page.resize(320);
    await page.click(second,"modal");
    assert.ok(await page.evaluate((s,c)=>ui("modal",s).value==="副号" && ui("modal",c).checked,input,check));
    assert.ok(await page.evaluate(()=>[".ir-alias-edit",".ir-usage-account",".ir-local"].every(s=>{
      const el=ui("modal",s);return el.scrollWidth<=el.clientWidth+1;
    })));
    await page.click('[aria-label="恢复默认名称"]',"modal");
    await saved();
    assert.equal(saves[2].alias,"");
    assert.equal(saves[2].showInWidget,false);
    assert.equal(await page.evaluate(s=>ui("modal",s).textContent,second),"Codex 2");
    allow=false;
    await page.click(second,"modal");
    await enter("未保存");
    await page.click(".ir-alias-save","modal");
    await page.waitFor("conflict",()=>ui("modal",".ir-alias-edit [role=alert]")?.innerText.includes("重新编辑"));
    assert.equal(await page.evaluate(s=>ui("modal",s).value,input),"未保存");
    await page.press("Escape");
    assert.equal(reads.length,2);
    await page.evaluate(()=>{
      const previous=window.fixtureDesktop.status;
      window.fixtureDesktop.status=()=>({...previous(),accountAliasRevision:4});
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await page.waitFor("name from another window",()=>ui("modal",".ir-usage-account .ir-st-name")?.textContent==="另一窗口");
    assert.equal(reads.length,3);
    assert.equal(reads[2].cachedOnly,true);
  },{paired:true}));

test("local reports work under Accounts without granting quota access or starting daily reads", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    const reads=[];
    fixture.control.view=body=>{
      if (!(body.accountUsage || body.localUsage)) return;
      reads.push(body);
      if (body.localUsage) return sample(body);
      return 403;
    };
    await page.evaluate(()=>{
      const previous=window.fixtureDesktop.status;
      window.fixtureDesktop.status=()=>({...previous(),localUsageRevision:"local-only",
        usageOptions:{localUsage:true,accountUsage:false,history:false,daily:false}});
      document.querySelector("#go-settings").click();
    });
    await page.waitFor("settings",s=>ui("settings",s)?.checkVisibility(),tab);
    await page.click(tab,"settings");
    await page.click(accounts,"settings");
    await page.waitFor("local opt-in retained",s=>ui("settings",s)?.checkVisibility(),local);
    assert.equal(reads.length,0);
    assert.equal(await page.evaluate(()=>ui("settings",'[data-feature="accountUsage"]').ariaChecked),"false");
    await page.click(local,"settings");
    await page.waitFor("local model totals",()=>ui("settings",".ir-local-total")?.textContent==="532k");
    assert.equal(reads.length,1);
    assert.ok(reads[0].localUsage);
    assert.ok(await page.evaluate(()=>!ui("settings",".ir-usage-account") && !ui("settings",'[data-choice="daily"]')));
  },{paired:true}));
