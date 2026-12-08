import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { antigravityProfile } from "../src/desktop/quota-probes.mjs";
import { readAntigravityInput } from "../src/desktop/antigravity-input.mjs";
import { requestInputSources } from "../src/desktop/request-input.mjs";
import { projectUsage } from "../src/adapters/usage-analysis.mjs";
import { replySnapshot } from "./reply-usage-fixture.mjs";

const second = 1800000000, sessionId = "00000000-2222-4444-8888-123456789abc";
function variable(n) {
  const bytes = [];
  while (n >= 128) { bytes.push(128 + n % 128); n = Math.floor(n / 128); }
  return Buffer.from([...bytes, n]);
}
function msg(...pairs) {
  return Buffer.concat(pairs.flatMap(([field, value]) => {
    if (typeof value === "number") return [variable(field * 8), variable(value)];
    const bytes = Buffer.from(value);
    return [variable(field * 8 + 2), variable(bytes.length), bytes];
  }));
}
function nativeReceipt(plain, cached, output, id) {
  return msg([2, plain], [3, output], [5, cached], [11, id]);
}
function group(type, tokens) { return [1, msg([2, type], [4, tokens])]; }

async function fixture(t) {
  const stateDir = await mkdtemp(join(tmpdir(), "irisrail-agy-"));
  t.after(() => rm(stateDir, { recursive:true, force:true }));
  const req = { stateDir, instanceId:"example", sessionId, startedAt:second * 1000, at:second * 1000 + 500,
    input:138, cached:85, output:19 };
  const root = antigravityProfile(req.instanceId, stateDir);
  const file = join(root, "conversations", sessionId + ".db");
  const log = join(root, "brain", sessionId, ".system_generated", "logs", "transcript_full.jsonl");
  await Promise.all([mkdir(dirname(file), {recursive:true}), mkdir(dirname(log), {recursive:true})]);
  return { req, file, log };
}
function seed(file) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE trajectory_meta (cascade_id TEXT);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);`);
  db.prepare("INSERT INTO trajectory_meta VALUES (?)").run(sessionId);
  const step = db.prepare("INSERT INTO steps VALUES(?,?,3,?)");
  function add(idx, ms, kind, usage) {
    const seconds = second + Math.floor(ms / 1000), nanos = (ms % 1000) * 1e6;
    step.run(idx, kind, msg([1, msg([1, seconds], [2, nanos])], [3, kind === 14 ? 4 : 2],
      ...(usage ? [[9, usage]] : [])));
  }
  const final = nativeReceipt(28, 72, 12, "r2");
  add(0, 10, 14); add(1, 20, 15, nativeReceipt(10, 0, 4, "r1"));
  add(2, 30, 23, nativeReceipt(15, 13, 3, "checkpoint")); add(3, 40, 15, final);
  // Native prompts may include the target response for display. Its token
  // count must never be attributed back to this request's input.
  const breakdown = msg(group(1, 10), group(7, 60), group(4, 3), group(3, 5),
    group(5, 4), group(6, 2), group(150, 6), [2, 90]);
  const context = msg([4, 512], [3, breakdown]);
  const chat = msg([4, final],
    [2, msg([2, 2], [4, 20], [6, msg([1, "f"], [2, "view_file"])], [18, 1])],
    [2, msg([2, 4], [4, 30], [7, "f"], [18, 2])],
    [2, msg([2, 4], [4, 10], [7, "other"])],
    [2, msg([2, 2], [4, 12], [18, 3])],
    [9, msg([10, context])]);
  db.prepare("INSERT INTO gen_metadata VALUES(?,?)").run(1, msg([1, chat], [2, variable(3)]));
  add(4, 600, 14); add(5, 650, 15, nativeReceipt(1, 3, 2, "r3"));
  db.close();
  return chat;
}
const updateDb = (path, cb) => { const db = new DatabaseSync(path); try { cb(db); } finally { db.close(); } };

test("SQLite ties the last reply and context groups to the selected receipt and separates checkpoint usage", async t => {
  const { req, file } = await fixture(t);
  seed(file);
  const expected = { source:"antigravity", input:100, cached:72, output:12, modelReplies:2, checkpoints:1,
    checkpointInput:28, checkpointCached:13, checkpointOutput:3, windowTokens:512 };
  const first = await readAntigravityInput(req);
  assert.deepEqual(first.nativeUsage, expected);
  assert.deepEqual(first.composition, { source:"antigravity", basis:"native_groups", system:10, definitions:3,
    agents:2, memory:5, skills:4, dialogue:20, files:30, tool:10, other:16 });
  const secondTurn = await readAntigravityInput({ ...req, startedAt:req.startedAt+550, at:req.at+400, input:4,cached:3,output:2 });
  assert.equal(secondTurn.nativeUsage.modelReplies, 1);
  assert.equal(secondTurn.nativeUsage.checkpoints, 0);
  assert.equal(secondTurn.composition, null);
  for (const changes of [{input:139},{cached:86},{output:18},{instanceId:"different"},{startedAt:req.startedAt+15}]) {
    assert.equal(await readAntigravityInput({...req,...changes}), null);
  }
  updateDb(file, db => db.prepare("UPDATE trajectory_meta SET cascade_id='different'").run());
  assert.equal(await readAntigravityInput(req), null);
});

test("estimates above measured input are scaled with unknown groups retained; unlinked metadata supplies no categories", async t => {
  const { req, file } = await fixture(t);
  seed(file);
  const context = msg([3, msg(group(1,120),group(5,60),group(99,20),[2,200])]);
  const mkGen = (step, responseId) => msg([2, variable(step)], [1,
    msg([4, nativeReceipt(28,72,12,responseId)], [9, msg([10, context])])]);
  function replace(blob) { updateDb(file, db=>db.prepare("UPDATE gen_metadata SET data=?").run(blob)); }
  replace(mkGen(3,"r2"));
  assert.deepEqual((await readAntigravityInput(req)).composition, {source:"antigravity",basis:"native_groups",system:60,skills:30,other:10});
  for (const malformed of [mkGen(2,"r2"), mkGen(3,"other"), Buffer.from([0xff])]) {
    replace(malformed);
    const reading = await readAntigravityInput(req);
    assert.equal(reading.nativeUsage.input,100); assert.equal(reading.composition,null);
  }
});

test("transcript fallback matches unique whole prompts at second precision and rejects ties and duplicates", async t => {
  const { req, log } = await fixture(t);
  const at = new Date(second*1000).toISOString().replace(".000","");
  const user = { type:"USER_INPUT", source:"USER_EXPLICIT", status:"DONE", created_at:at };
  const model = { type:"PLANNER_RESPONSE", status:"DONE", created_at:at, input_tokens:53, cache_read_tokens:85, output_tokens:19 };
  const save = steps => writeFile(log,steps.map((s,step_index)=>JSON.stringify({step_index,...s})).join("\n"));
  await save([user,model,user,{...model,input_tokens:1}]);
  const info=await readAntigravityInput(req);
  assert.equal(info.nativeUsage.input,138); assert.equal(info.composition,null);
  await save([user,model,user,model]); assert.equal(await readAntigravityInput(req),null);
  await save([user,model,{...model,step_index:1}]); assert.equal(await readAntigravityInput(req),null);
  await save([user,{...model,status:"CANCELED"}]); assert.equal(await readAntigravityInput(req),null);
  await save([user,model]); assert.equal(await readAntigravityInput({...req,startedAt:req.startedAt+1200,at:req.at+2000}),null);
});

test("native reads reject foreign file paths and release the database on cancellation", async t => {
  const { req, file } = await fixture(t);
  const elsewhere=join(req.stateDir,"foreign.db"); seed(elsewhere);
  await symlink(elsewhere,file);
  assert.equal(await readAntigravityInput(req),null);
  assert.equal(await readAntigravityInput({...req,sessionId:"../foreign"}),null);
  await rm(file); seed(file);
  updateDb(file, db => {
    const stmt=db.prepare("INSERT INTO steps SELECT ?,step_type,status,metadata FROM steps WHERE idx=5");
    for (let n=6;n<240;n++) stmt.run(n);
  });
  const controller=new AbortController(), pending=readAntigravityInput(req,controller.signal);
  setImmediate(()=>controller.abort());
  await assert.rejects(pending,{name:"AbortError"});
  await assert.rejects(readAntigravityInput(req,controller.signal),{name:"AbortError"});
});

test("desktop resolves agy instance and owner from T3 without per-request tokenUsage or a Magpie read", async () => {
  const raw=replySnapshot(), p=raw.projection, turn=p.providerTurns[0], ref={threadId:"main",environmentId:"env"};
  const native={driver:"antigravity",strength:"strong",nativeId:sessionId}, instance="instance-b";
  p.providerThreads.push({id:turn.providerThreadId, appThreadId:"main", driver:"antigravity", providerInstanceId:instance,nativeThreadRef:native});
  turn.nativeTurnRef={driver:"antigravity",strength:"weak",nativeId:`${sessionId}:turn:1`};turn.ordinal=1;
  const result={composition:null,nativeUsage:{source:"antigravity",input:100,cached:60,output:11}};
  const calls=[];
  const sources=requestInputSources({antigravity:async r=>{calls.push(r);return result;},
    settingsReader:()=>assert.fail("no Codex route or Magpie required"),magpie:()=>assert.fail()});
  const view=()=>{const data=projectUsage(raw,ref,{visuals:true});sources.remember(raw,ref,data);return data;};
  const row=view().rows[0];assert.ok(row.localInputKey);assert.equal(calls.length,0);
  assert.equal(await sources.readDetails({...ref,environmentId:"else"},row.id,row.localInputKey),null);
  assert.equal(await sources.readDetails(ref,"else",row.localInputKey),null);
  for (let i=0;i<2;i++) assert.deepEqual(await sources.readDetails(ref,row.id,row.localInputKey),result);
  assert.equal(calls.length,1);assert.equal(calls[0].instanceId,instance);assert.equal(calls[0].input,row.input);
  assert.equal(JSON.stringify(row).includes(sessionId),false);
  turn.nativeTurnRef.nativeId="foreign:turn:1";assert.equal(view().rows[0].localInputKey,undefined);
  delete turn.nativeTurnRef;turn.turnTokenUsage.usageStatus="partial";assert.equal(view().rows[0].localInputKey,undefined);
});
