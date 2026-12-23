import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { temporary } from "./fixtures.mjs";
import { widgetSync } from "../src/desktop/widget-sync.mjs";
import { scriptName, summaryName } from "../src/desktop/scriptable.mjs";

async function fixture(t) {
  const dir = await temporary(t), folder = join(dir,"Scriptable");
  await mkdir(folder);
  t.mock.timers.enable({apis:["setTimeout","Date"],now:Date.parse("2026-12-22T00:00:00Z")});
  const catalog = { revision:"r1",aliasRevision:1,accounts:[1,2].map(ordinal=>({
    key:String(ordinal).repeat(64),provider:"codex",ordinal,eligible:true,alias:"Local "+ordinal
  })),history:["codex"],historyWithDisabled:["codex"] };
  const file = join(dir,"scriptable.json"), script = join(folder,scriptName), summary = join(folder,summaryName);
  const calls = [], ctx = {windowId:"one",valid:()=>true};
  let manager;
  const env = { dir,folder,script,summary,file,calls,ctx,catalog,connected:true,active:true,retired:0,
    json:async path=>JSON.parse(await readFile(path,"utf8")),
    async start() {
      await manager?.close();
      manager = widgetSync({dir,choose:async()=>folder,active:()=>env.active,retire:async()=>env.retired++,
        async request(op) {
          if (!env.connected) throw Error("offline");
          if (op==="widgets" || op==="widgets-config") return catalog;
          assert.ok(op.startsWith("widgets-read "));
          const input = JSON.parse(op.slice(13));
          calls.push(input);
          env.started?.resolve();
          if (env.gate) await env.gate;
          return { revision:catalog.revision,aliasRevision:catalog.aliasRevision,
            accounts:input.selections.map(a=>({ ...a,status:"ready",checkedAt:Date.now()/1000,
              pools:[{id:"default",windows:[{id:"5h",remaining:77}]}] })) };
        }});
      await manager.restore();
    },
    schedule:()=>manager.schedule(),
    call:(action,opts={},who=ctx)=>manager.act({action,binding:null,...opts},who),
    async setup(opts={}) {
      const {choice} = await env.call("choose");
      return env.call("setup",{choice,accounts:"codex:1",scope:catalog.revision,aliasRevision:catalog.aliasRevision,...opts});
    }
  };
  t.after(()=>manager?.close());
  await env.start();
  return env;
}

test("a choice belongs to one window, status projects only display fields, a manual binding never schedules",async t=>{
  const f=await fixture(t);
  assert.equal((await f.call("status")).configured,false);
  const {choice}=await f.call("choose");
  const input={choice,accounts:"codex:1",scope:"r1",aliasRevision:1};
  await assert.rejects(f.call("setup",{...input,folder:f.folder}),{widgetCode:"changed"});
  await assert.rejects(f.call("setup",input,{...f.ctx,windowId:"two"}),{widgetCode:"changed"});
  await assert.rejects(f.call("setup",{...input,scope:"stale"}),{widgetCode:"changed"});
  await assert.rejects(f.call("setup",{...input,aliasRevision:0}),{widgetCode:"changed"});
  assert.deepEqual(await readdir(f.folder),[]);
  assert.equal(f.calls.length,0);
  const result=await f.call("setup",input);
  assert.equal(result.script.state,"current");
  assert.equal(result.auto,false);
  assert.doesNotMatch(JSON.stringify(result),/11111111|Scriptable|folder|"key"/);
  assert.doesNotMatch(JSON.stringify(f.calls[0]),/folder|scriptHash|binding|aliasRevision|lastAt|summary/);
  assert.equal((await stat(f.file)).mode&0o777,0o600);
  assert.equal((await f.json(f.summary)).accounts.length,1);
  assert.doesNotMatch(await readFile(f.summary,"utf8"),/Local|key|binding|scriptHash|Scriptable/);
  t.mock.timers.tick(3600000);
  await f.start();
  t.mock.timers.tick(3600000);
  const status=await f.call("status");
  assert.equal(status.binding,result.binding);
  assert.equal(f.calls.length,1);
  await assert.rejects(f.call("stop"),{widgetCode:"changed"});
  assert.equal((await f.call("stop",{binding:result.binding})).configured,false);
  assert.equal((await f.json(f.summary)).usageState,"revoked");
  await assert.rejects(stat(f.file),{code:"ENOENT"});
});

test("one timer survives a hot update, skips when paused, recovers from disconnect and stops permanently", async t=>{
  const f=await fixture(t);
  const {binding}=await f.setup({auto:true});
  t.mock.timers.tick(120000);
  await f.start();
  t.mock.timers.tick(179999);
  await f.call("status");
  assert.equal(f.calls.length,1);
  t.mock.timers.tick(1);
  await f.call("status");
  assert.equal(f.calls.length,2);
  f.active=false;
  f.schedule();
  t.mock.timers.tick(600000);
  await f.call("status");
  assert.equal(f.calls.length,2);
  f.active=true;
  f.connected=false;
  f.schedule();
  t.mock.timers.tick(1);
  assert.equal((await f.call("status")).issue,"disconnected");
  f.connected=true;
  t.mock.timers.tick(300000);
  assert.equal((await f.call("status")).issue,undefined);
  assert.equal(f.calls.length,3);
  await f.call("stop",{binding});
  t.mock.timers.tick(900000);
  await f.call("status");
  assert.equal(f.calls.length,3);
  assert.deepEqual((await f.json(f.summary)).accounts,[]);
});

test("only a verified earlier script upgrades, with a backup, and migration needs a separate save",async t=>{
  const f=await fixture(t);
  await f.setup();
  const previous="// IrisRail personal widget v2\n// prior unmodified bytes";
  const cfg=await f.json(f.file);
  delete cfg.binding;
  cfg.scriptHash=createHash("sha256").update(previous).digest("hex");
  await writeFile(f.file,JSON.stringify(cfg));
  await writeFile(f.script,previous+" edited");
  await f.start();
  assert.equal((await f.call("status")).script.state,"modified");
  await assert.rejects(f.call("upgrade"),{widgetCode:"modified"});
  assert.equal(await readFile(f.script,"utf8"),previous+" edited");
  await writeFile(f.script,previous);
  assert.equal((await f.call("status")).script.state,"update");
  const upgraded=await f.call("upgrade");
  assert.equal(upgraded.script.installed,8);
  assert.equal(upgraded.issue,"legacy");
  assert.equal(f.retired,0);
  const backup=(await readdir(f.folder)).find(name=>name.endsWith(".bak"));
  assert.equal(await readFile(join(f.folder,backup),"utf8"),previous);
  assert.equal(f.calls.length,1);
  await f.call("setup",{scope:"r1",aliasRevision:1,accounts:"codex:1"});
  assert.equal(f.retired,1);
  assert.equal(f.calls.length,2);
});

test("status follows the login through reordering, keeps the widget slot and refuses stale writes",async t=>{
  const f=await fixture(t);
  const first=await f.setup();
  for (const a of f.catalog.accounts) a.ordinal=3-a.ordinal;
  f.catalog.revision="r2";
  const status=await f.call("status");
  assert.equal(status.accounts[0].ordinal,2);
  assert.equal(status.accounts[0].slot,1);
  const second=await f.call("setup",{binding:first.binding,accounts:"codex:2,codex:1",scope:"r2",aliasRevision:1});
  assert.deepEqual(f.calls.at(-1).selections.map(s=>[s.key[0],s.ordinal]),[["1",1],["2",2]]);
  await assert.rejects(f.call("stop",{binding:first.binding}),{widgetCode:"changed"});
  const gate=Promise.withResolvers();
  f.gate=gate.promise;
  const pending=f.call("sync",{binding:second.binding});
  const stop=f.call("stop",{binding:second.binding});
  gate.resolve();
  await Promise.all([pending,stop]);
  assert.equal((await f.json(f.summary)).usageState,"revoked");
});

test("folder loss still disables automatic writes and reports the need for manual cleanup",async t=>{
  const f=await fixture(t);
  const {binding}=await f.setup({auto:true});
  await rename(f.folder,f.folder+".moved");
  assert.equal((await f.call("status")).issue,"folder");
  const response=await f.call("stop",{binding});
  assert.equal(response.configured,false);
  assert.equal(response.issue,"cleanup");
  await assert.rejects(stat(f.file),{code:"ENOENT"});
  t.mock.timers.tick(300000);
  await f.call("status");
  assert.equal(f.calls.length,1);
});

test("a timer that fired during a manual sync cannot cause an immediate second write",async t=>{
  const f=await fixture(t);
  const {binding}=await f.setup({auto:true});
  const gate=Promise.withResolvers();
  f.gate=gate.promise;
  f.started=Promise.withResolvers();
  t.mock.timers.tick(299999);
  const manual=f.call("sync",{binding});
  await f.started.promise;
  t.mock.timers.tick(1);
  gate.resolve();
  await manual;
  await f.call("status");
  assert.equal(f.calls.length,2);
  t.mock.timers.tick(300000);
  await f.call("status");
  assert.equal(f.calls.length,3);
});
