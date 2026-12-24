import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";

const tab = '[role=tab][aria-label="用量统计"]', gear = '[aria-label="统计选项"]', phone = '[aria-label="手机小组件"]';
const button = label => '.ir-widget button[aria-label="'+label+'"]';
const input = id => '.ir-widget input[value="'+id+'"]';
const show = async page => {
  await page.evaluate(()=>{
    const {status,request} = window.fixtureDesktop;
    let options = { localUsageRevision:"r1",usageOptions:{ localUsage:false,accountUsage:false,history:false,daily:false },widgetRevision:0 };
    window.fixtureDesktop.status = ()=>({...status(),...options});
    window.fixtureDesktop.request = async (path,...args) => {
      const result = await request(path,...args);
      if (path==="usage-options") {
        Object.assign(options,result);
        document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
      }
      return result;
    };
    document.querySelector("#go-settings").click();
  });
  await page.waitFor("tab",s=>ui("settings",s)?.checkVisibility(),tab);
  await page.click(tab,"settings");
  await page.waitFor("default sessions",()=>ui("settings",".ir-st-kpis")?.checkVisibility());
};
const fits = page => page.evaluate(()=>{
  const el = ui("settings",".ir-stats");
  return el.scrollWidth<=el.clientWidth+1 && [...el.querySelectorAll("button")].every(b=>!b.checkVisibility() || b.scrollWidth<=b.clientWidth+2);
});

test("fresh installs show guidance without reading or exporting, and the opt-ins are independent", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    const writes = [], queries = [], options = {localUsage:false,accountUsage:false,history:false,daily:false};
    fixture.control.usageSettings = (path,body)=>{
      writes.push([path,body]);
      options[body.feature] = body.enabled;
      return {localUsageRevision:"r"+(writes.length+1),usageOptions:options};
    };
    fixture.control.view = body=>{
      if (!(body.accountUsage || body.localUsage)) return;
      queries.push(body);
      return {accountUsage:{revision:body.revision,readAt:Date.now()/1000,accounts:[{
        provider:"codex",ordinal:1,checkedAt:Date.now()/1000,pools:[{id:"default",windows:[{id:"5h",remaining:55}]}]
      }]}};
    };
    await show(page);
    const click = s=>page.click(s,"settings");
    assert.deepEqual(await page.evaluate(()=>[...ui("settings",".ir-usage-scope").children].map(b=>b.textContent)),["T3 会话","账号用量"]);
    await click(gear);
    await page.waitFor("preferences",()=>ui("settings",'[data-feature="localUsage"]')?.checkVisibility());
    assert.deepEqual(await page.evaluate(()=>[...ui("settings",".ir-usage-options").querySelectorAll("button")].map(b=>[b.dataset.feature,b.ariaChecked,b.disabled])),
      [["accountUsage","false",false],["history","false",true],["daily","false",true],["localUsage","false",false]]);
    assert.equal(writes.length+queries.length,0);
    await click('.ir-usage-scope [aria-label="账号用量"]');
    await click('[data-feature="accountUsage"]');
    await page.waitFor("single opt in",()=>ui("settings",".ir-usage-account")?.textContent.includes("55%"));
    assert.equal(queries.length,1);
    assert.equal(queries[0].usageOptions.cachedOnly,true);
    assert.equal(queries[0].usageOptions.includeDaily,false);
    assert.ok(await page.evaluate(()=>!ui("settings",".ir-model-fold").checkVisibility() && !ui("settings",'[data-choice="daily"]')));
    assert.equal(await page.evaluate(()=>!!ui("settings",".ir-usage-account .ir-st-daily")),false);
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0][1],{feature:"accountUsage",enabled:true,revision:"r1",environmentId:"a"});
    await click(gear);
    await click('[data-feature="accountUsage"]');
    await page.waitFor("disabled",()=>ui("settings",'[data-feature="accountUsage"]')?.ariaChecked==="false");
    await click('.ir-usage-scope [aria-label="账号用量"]');
    assert.equal(await page.evaluate(()=>!!ui("settings",".ir-usage-account")),false);
    assert.equal(queries.length,1);
  },{paired:true}));

test("widget setup requires a folder and opt-in, supports aliases, parameter help, sync and confirmed stop", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    const calls = [];
    const fresh = { revision:0,scope:"r1",aliasRevision:2,binding:null,configured:false,accounts:[
      {provider:"codex",ordinal:1,eligible:true,alias:"主号",showInWidget:true},
      {provider:"codex",ordinal:2,eligible:true},
      {provider:"antigravity",ordinal:1,eligible:true}
    ],history:["codex","antigravity"],historyWithDisabled:["codex","antigravity"],usageProviders:[],auto:false };
    const saved = { ...fresh,revision:1,binding:"saved",configured:true,selected:1,accounts:fresh.accounts.map((a,i)=>({...a,selected:!i,slot:!i?1:null})),
      auto:true,accountUsage:true,script:{state:"current",available:7,installed:7},lastAt:Date.now(),summary:{accountReports:1} };
    fixture.control.usageSettings = (path,body)=>{
      calls.push(body);
      if (body.action==="status" || body.action==="stop") return fresh;
      if (body.action==="choose") return {choice:"picked"};
      return saved;
    };
    await show(page);
    const click = s=>page.click(s,"settings");
    assert.equal(calls.length,0);
    await click(phone);
    await page.waitFor("setup ready",s=>ui("settings",s)?.checkVisibility(),input("auto"));
    assert.equal(await page.evaluate(()=>ui("settings",".ir-widget").querySelectorAll(":checked").length),0);
    assert.equal(await page.evaluate(s=>ui("settings",s).disabled,input("daily")),true);
    assert.deepEqual(calls.map(c=>c.action),["status"]);
    const parameter = ()=>page.evaluate(()=>ui("settings",".ir-w-output code").textContent);
    const preview = ()=>page.evaluate(()=>ui("settings",".ir-w-preview").textContent);
    assert.equal(await parameter(),"week codex gemini");
    assert.match(await preview(),/每周剩余.*Codex.*57%.*Gemini.*74%/);
    assert.doesNotMatch(await preview(),/Claude|5h|主号/);
    assert.ok(await page.evaluate(()=>ui("settings",".ir-w-designer").textContent.includes("Parameter 留空")));
    assert.equal(await page.evaluate(()=>!!ui("settings",'[data-option="style"]')),false);
    await click(button("Claude/GPT"));
    await click(button("Codex"));
    assert.equal(await parameter(),"week gemini claude");
    await click(button("Claude/GPT"));
    await click(button("5 小时"));
    assert.equal(await parameter(),"5h gemini");
    assert.match(await preview(),/Gemini.*68%/);
    await click(button("今日用量"));
    assert.equal(await parameter(),"usage");
    assert.match(await preview(),/按模型.*24.3M Token.*近 7 天.*gpt-6.3-astra.*59%.*gemini-4-neon/);
    await click(button("按提供方"));
    assert.equal(await parameter(),"usage agents");
    assert.match(await preview(),/Codex.*17.5M.*72%.*AGY.*6.8M.*28%/);
    await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:v=>{window.copied=v;}}}));
    await click(button("复制参数"));
    assert.equal(await page.evaluate(()=>window.copied),"usage agents");
    await click(button("官方日报"));
    assert.equal(await parameter(),"account codex:1");
    await click(button("额度"));
    await click(button("每周"));
    await click(button("Codex"));
    assert.equal(await parameter(),"week gemini codex");
    assert.deepEqual(calls.map(c=>c.action),["status"]);
    assert.equal(await page.evaluate(()=>ui("settings",".ir-widget").querySelectorAll(":checked").length),0);
    await click(button("大"));
    assert.ok(await page.evaluate(()=>ui("settings",".ir-w-bars").checkVisibility()));
    await click(button("中"));
    await click(input("codex:1"));
    await click(input("daily"));
    await click(input("auto"));
    assert.equal(await page.evaluate(s=>ui("settings",s).disabled,button("启用并同步")),true);
    await click(button("选择 Scriptable 文件夹"));
    await page.waitFor("chosen",s=>ui("settings",s)?.disabled===false,button("启用并同步"));
    assert.equal(calls.length,2);
    await click(button("启用并同步"));
    await page.waitFor("status",s=>ui("settings",s)?.checkVisibility(),button("立即同步"));
    assert.deepEqual(calls[2],{action:"setup",binding:null,choice:"picked",accounts:"codex:1",usage:"",auto:true,
      accountUsage:true,compare:false,includeDisabled:false,scope:"r1",aliasRevision:2});
    assert.ok(await page.evaluate(()=>ui("settings",".ir-w-help").open && ui("settings",".ir-w-params").textContent.includes("account codex:1")));
    assert.equal(await parameter(),"week codex");
    assert.match(await preview(),/主号/);
    assert.doesNotMatch(await preview(),/Gemini|Claude|本机今日/);
    assert.match(await preview(),/主号 账号/);
    await click(button("立即同步"));
    await page.waitFor("sync",s=>ui("settings",s)?.disabled===false,button("修改配置"));
    await click(button("修改配置"));
    assert.ok(await page.evaluate(s=>ui("settings",s)?.checked,input("daily")));
    await click(button("取消"));
    await click(button("停止同步"));
    assert.equal(calls.length,4);
    await click(button("确认停止"));
    await page.waitFor("back to off",s=>ui("settings",s)?.checked===false,input("auto"));
    assert.deepEqual(calls.map(c=>c.action),["status","choose","setup","sync","stop"]);
    await page.click('[data-lang="en"]',"settings");
    await page.waitFor("english instructions",()=>ui("settings",".ir-widget")?.innerText.includes("Choose Scriptable folder"));
    await page.resize(320);
    assert.ok(await fits(page));
  },{paired:true}));

test("a single active model keeps both insets on medium and large widgets even in a smaller frame", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    fixture.control.usageSettings = (path,body)=>{
      assert.equal(body.action,"status");
      return { revision:1,scope:"r1",aliasRevision:1,binding:"saved",configured:true,selected:2,
        accounts:["codex","antigravity"].map(provider=>({provider,ordinal:1,slot:1,selected:true,eligible:true})),
        accountUsage:true,usageProviders:["antigravity"],auto:true,script:{state:"current",available:7,installed:7} };
    };
    await show(page);
    await page.click(phone,"settings");
    await page.waitFor("quota preview",()=>ui("settings",".ir-w-preview")?.checkVisibility());
    const check = async (height,pattern)=>{
      const result=await page.evaluate(height=>{
        const card=ui("settings",".ir-w-preview");
        card.style.zoom="1";
        card.style.width="318px";
        card.style.height=height+"px";
        const bounds=card.getBoundingClientRect(), style=getComputedStyle(card);
        const fits=[...card.querySelectorAll("div")].every(el=>{
          const b=el.getBoundingClientRect();
          return b.left>=bounds.left+15.9 && b.right<=bounds.right-15.9 &&
            b.top>=bounds.top+parseFloat(style.paddingTop)-.1 && b.bottom<=bounds.bottom-parseFloat(style.paddingBottom)+.1;
        });
        return {fits,text:card.textContent};
      },height);
      assert.match(result.text,pattern);
      assert.ok(result.fits,result.text);
    };
    await check(148,/每周剩余.*Codex.*Gemini/);
    await page.click(button("大"),"settings");
    await check(326,/每周剩余.*今日用量.*gemini-4-neon.*100%/);
    await page.click(button("中"),"settings");
    await page.click(button("今日用量"),"settings");
    await check(148,/按模型.*gemini-4-neon.*AGY.*100%/);
    await page.click(button("按提供方"),"settings");
    await check(148,/按提供方.*AGY.*gemini-4-neon.*100%/);
  },{paired:true}));

test("preview uses stable widget numbers, shows only shared aliases and does not trigger an upgrade or export", {timeout:30000},t=>
  withChat(t,async(page,fixture)=>{
    const actions=[];
    fixture.control.usageSettings = (path,body)=>{
      actions.push(body.action);
      return { revision:1,scope:"r1",aliasRevision:2,binding:"saved",configured:true,selected:3,accounts:[
        {provider:"antigravity",ordinal:1,slot:1,selected:true,eligible:true},
        {provider:"codex",ordinal:1,slot:2,selected:true,eligible:true,alias:"副号",showInWidget:true},
        {provider:"codex",ordinal:2,slot:1,selected:true,eligible:true,alias:"不共享",showInWidget:false}
      ],accountUsage:true,usageProviders:["codex"],auto:true,script:{state:"update",available:7,installed:4} };
    };
    await show(page);
    await page.click(phone,"settings");
    await page.waitFor("designer",()=>ui("settings",".ir-w-output code")?.checkVisibility());
    const parameter=()=>page.evaluate(()=>ui("settings",".ir-w-output code").textContent);
    const pick=(key,id)=>page.click('.ir-w-designer [data-option="'+key+'"][data-value="'+id+'"]',"settings");
    assert.equal(await parameter(),"week codex:2 codex:1 gemini");
    assert.match(await page.evaluate(()=>ui("settings",".ir-w-preview").textContent),/副号.*Codex 1.*Gemini/);
    assert.doesNotMatch(await page.evaluate(()=>ui("settings",".ir-w-designer").textContent),/不共享/);
    await pick("pools","codex:1");
    assert.equal(await parameter(),"week codex:2 gemini");
    await pick("view","account");
    await pick("report","codex:2");
    assert.equal(await parameter(),"account codex:2");
    await pick("view","usage");
    assert.doesNotMatch(await page.evaluate(()=>ui("settings",".ir-w-preview").textContent),/AGY|gemini/);
    assert.match(await page.evaluate(()=>ui("settings",".ir-w-designer").textContent),/请先更新小组件脚本/);
    assert.deepEqual(actions,["status"]);
  },{paired:true}));
