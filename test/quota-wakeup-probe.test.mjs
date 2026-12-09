import test from "node:test";
import assert from "node:assert/strict";
import { access, appendFile, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { temporary } from "./fixtures.mjs";
import { accountKey, antigravityProfile, withAntigravityWakeup } from "../src/desktop/quota-probes.mjs";

// Real stdio and OS processes; the only executable installed here is this synthetic CLI.
async function transport(t) {
  const dir = await temporary(t), stateDir = join(dir, "state"), toolsDir = join(dir, "tools");
  const install = join(toolsDir, "antigravity-acp", `${process.platform}-${process.arch}`), release = join(install, "versions", "fixture");
  const profile = antigravityProfile("primary", stateDir), token = join(profile, "antigravity-oauth-token");
  const secondary = antigravityProfile("secondary", stateDir);
  const secondaryToken = join(secondary, "antigravity-oauth-token");
  const savedSettings = JSON.stringify({ useG1Credits: true, userPreference: 7 });
  const log = join(dir,"sent"), scenario = join(dir,"scenario"), tasks = [];
  await mkdir(release, {recursive:true}); await mkdir(profile,{recursive:true});
  await writeFile(join(install,"active.json"),JSON.stringify({releaseId:"fixture"}));
  await mkdir(secondary, {recursive:true});
  await writeFile(secondaryToken, "", {mode:0o600});
  await writeFile(join(profile, "settings.json"), savedSettings);
  await writeFile(token,"",{mode:0o600}); await writeFile(scenario,"normal");
  const source = `#!${process.execPath}
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const home=process.env.HOME, cwd=process.cwd(), data=path.join(home,'.gemini/antigravity-cli');
assert.equal(path.dirname(cwd),home);assert.equal(process.env.GEMINI_HOME,path.dirname(data));assert.equal(process.env.AGY_CLI_MODEL_API_MAX_RETRIES,'0');
assert.deepEqual(fs.readdirSync(cwd), []);
const linked = path.join(data, 'antigravity-oauth-token');
assert.ok(fs.lstatSync(linked).isSymbolicLink());
const target = fs.readlinkSync(linked);
const primary = fs.realpathSync(${JSON.stringify(token)}), secondary = fs.realpathSync(${JSON.stringify(secondaryToken)});
assert.ok(target === primary || target === secondary);
const email = target === primary ? 'one@fixture.invalid' : 'two@fixture.invalid';
const settings = JSON.parse(fs.readFileSync(path.join(data, 'settings.json')));
assert.equal(settings.useG1Credits, false); assert.equal(settings.includeDefaultCustomizations, false);
assert.equal(settings.enableTerminalSandbox, true); assert.equal(settings.allowNonWorkspaceAccess, false);
assert.ok(settings.permissions.deny.includes('command(*)'));
fs.writeFileSync(${JSON.stringify(join(dir,"last-home"))}, home);
const shape=fs.readFileSync(${JSON.stringify(scenario)},'utf8'),args=process.argv.slice(2);
if(args[0]==='usage') {assert.deepEqual(args,['usage','--json']);console.log(JSON.stringify({status:'SUCCESS', command:{name:'usage',data:{groups:[
{description:'Gemini Flash and Gemini Pro',buckets:[{id:'gemini-weekly',remaining_fraction:1}]},
{description:'Claude Sonnet',buckets:[{id:'3p-weekly',remaining_fraction:1}]}]}}}));process.exit(0);}
assert.equal(args[0],'acp');assert.equal(args[args.indexOf('--gemini-dir')+1],path.dirname(data));
assert.equal(args[args.indexOf('--app-data-dir')+1],path.basename(data));assert.ok(args.includes('--sandbox'));
assert.equal(args[args.indexOf('--ide-mcp-port')+1],'0');assert.ok(args.includes('--include-default-customizations=false'));assert.doesNotMatch(args.join(' '),/skip-permissions/);
assert.match(fs.readFileSync(path.join(home,'.gemini/config/agents/irisrail-quota.md'),'utf8'),/tools: \\[\\]/);
const auth=args[args.indexOf('--log-file')+1]; const identity=email=>'I1201 00:00:00.000000 1 server_oauth.go:221] applyAuthResult: email='+email+', authMethod=consumer, quotaProject=\\n';
fs.writeFileSync(auth,shape==='noIdentity'?'':identity(email)+(shape==='conflict'?identity('two@fixture.invalid'):''));
if(shape==='settingsFallback')fs.appendFileSync(auth, 'Failed to load CLI settings, using defaults');
const options=[{value:'gemini-pro',name:'Gemini Pro'},{value:'gemini-flash',name:'Gemini Flash'},{value:'claude-sonnet',name:'Claude Sonnet'},{value:'gpt-other',name:'GPT Other'}];
let model,selects=0;const config=()=>[{id:'model',type:'select',options,currentValue:model},{id:'thought_level',type:'select',options:[{value:'low'}]}];
const send=value=>console.log(JSON.stringify(value));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const {method,id,params}=JSON.parse(line);let result={};
if(method==='initialize'){assert.deepEqual(params.clientCapabilities,{});}
else if(method==='session/new'){assert.equal(params.cwd,cwd);assert.deepEqual(params.mcpServers,[]);assert.equal(params._meta.disableBuiltInTools,true);result={sessionId:'fixture-session',modes:{availableModes:[{id:'default'}]},configOptions:config()};}
else if(method==='session/set_mode'){assert.equal(params.modeId,'default');}
else if(method==='session/set_config_option'){
  assert.equal(params.configId,'model');model=shape==='fallback'?'different':params.value;
  if(++selects===3){
    if(shape==='lateIdentity')fs.appendFileSync(auth,identity('two@fixture.invalid'));
    if(shape==='tool'){send({method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'tool_call'}}});return;}
    if(shape==='permission'){send({id:900,method:'session/request_permission',params:{}});return;}
  }
  result={configOptions:config()};
}
else if(method==='session/prompt'){fs.appendFileSync(${JSON.stringify(log)},'unexpected hidden prompt\\n');process.exit(1);}
else throw Error('unexpected');send({id,result});});`;
  await writeFile(join(release,"antigravity"),source,{mode:0o700});
  async function launchTask(task, signal, verifyLogin) {
    await verifyLogin();
    assert.equal(task.effortId, "thought_level");
    tasks.push(task);
    await appendFile(log, task.model + "\n");
    const shape = await readFile(scenario, "utf8");
    if (shape === "hang") await new Promise((_, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    if (shape === "ambiguous") throw new Error("T3 launch receipt lost");
    return { threadId: "visible-thread" };
  }
  return { token, scenario, tasks,
    async checkIsolation() {
      assert.equal(await readFile(join(profile, "settings.json"), "utf8"), savedSettings);
      const home = await readFile(join(dir, "last-home"), "utf8");
      await assert.rejects(access(home), {code:"ENOENT"});
    }, async sent() { return readFile(log,"utf8").catch(() => ""); },
    run(visit,signal,options = {}) { return withAntigravityWakeup({instanceId:"primary",stateDir,toolsDir,launchTask,signal,...options},visit); } };
}

test("official ACP fixtures bind fresh login, pool description and selectable model before exposing a one-shot sender", async t => {
  const f = await transport(t); let binding;
  await f.run(value => { binding=value; });
  assert.equal(binding.account,accountKey("one@fixture.invalid"));
  assert.deepEqual(binding.models,{gemini:"gemini-flash","claude-gpt":"claude-sonnet"});
  assert.equal(await f.sent(), ""); await assert.rejects(binding.send("gemini"));
  await f.run(async ({send}) => { await send("claude-gpt", ["five"], "prior-thread"); await assert.rejects(send("gemini")); });
  assert.deepEqual(f.tasks, [{ instanceId: "primary", pool: "claude-gpt", model: "claude-sonnet",
    effortId: "thought_level", windows: ["five"], previousThreadId: "prior-thread" }]);
  assert.equal(await f.sent(), "claude-sonnet\n");
  for (const shape of ["noIdentity","conflict","fallback","settingsFallback"]) {
    await writeFile(f.scenario,shape); let visits=0;
    await f.run(()=>{visits++;}).catch(()=>{}); assert.equal(visits,0);
  }
});

test("official transport rejects a changed credential, unsafe permissions, client tool requests and incomplete replies", async t => {
  const f=await transport(t);
  await f.run(async ({send})=>{await writeFile(f.token,"changed"); await assert.rejects(send("gemini"));});
  assert.equal(await f.sent(),""); await writeFile(f.token,"synthetic");
  await chmod(f.token,0o644);await f.run(()=>assert.fail("unsafe token"));await chmod(f.token,0o600);
  for(const shape of ["permission","ambiguous","tool"]){await writeFile(f.scenario,shape);await f.run(async ({send})=>{
    await assert.rejects(send("gemini"));await assert.rejects(send("gemini"));
  });}
  assert.equal(await f.sent(),"gemini-flash\n");
});

test("aborting a running fixture stops the child process and consumes the single send", async t => {
  const f=await transport(t), controller=new AbortController();await writeFile(f.scenario,"hang");
  await f.run(async ({send})=>{const pending=send("gemini");while(!await f.sent()) await new Promise(resolve=>setTimeout(resolve,10));
    controller.abort();await assert.rejects(pending); await assert.rejects(send("claude-gpt"));},controller.signal);
  assert.equal(await f.sent(),"gemini-flash\n");
});


test("each instance uses only its linked login, private settings and empty workspace", async t => {
  const f = await transport(t);
  const expectedAccount = accountKey("two@fixture.invalid");
  let visits = 0;
  await f.run(async binding => {
    visits++;
    assert.equal(binding.account, expectedAccount);
    await binding.send("gemini");
  }, undefined, { instanceId: "secondary", expectedAccount });
  await f.run(() => { visits++; }, undefined, { expectedAccount });
  assert.equal(visits, 1);
  await writeFile(f.scenario, "lateIdentity");
  await f.run(async ({ send }) => {
    await assert.rejects(send("gemini"));
    await assert.rejects(send("gemini"));
  });
  assert.equal(await f.sent(), "gemini-flash\n");
  await f.checkIsolation();
});

test("host pool IDs restrict the live model list and reject ambiguous or unavailable assignments", async t => {
  const f = await transport(t);
  let visits = 0;
  for (const [poolModelIds, expected] of [
    [{ gemini: ["gemini-pro"], "claude-gpt": ["gpt-other"] }, { gemini: "gemini-pro", "claude-gpt": "gpt-other" }],
    [{ gemini: ["gemini-pro"], "claude-gpt": ["gemini-pro"] }, {}],
    [{ gemini: [], "claude-gpt": ["gpt-unavailable"] }, {}],
  ]) {
    await f.run(async binding => {
      visits++;
      assert.deepEqual(binding.models, expected);
      if (expected.gemini) await binding.send("gemini");
      else await assert.rejects(binding.send("gemini"));
    }, undefined, { poolModelIds });
  }
  assert.equal(visits, 3);
  assert.equal(await f.sent(), "gemini-pro\n");
});
