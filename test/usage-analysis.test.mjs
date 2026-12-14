import test from "node:test";
import assert from "node:assert/strict";
import { projectUsage, readUsageProjection, readUsageHistoryStatistics, readThreadUsage, receiptTotals, combineReceiptTotals, snapshotReceiptTotals } from "../src/adapters/usage-analysis.mjs";
import { sameOriginConnection } from "../src/adapters/connections.mjs";
import { includeReadToolOutput, pendingToolsForRow, toolMatchesRowInput } from "../src/adapters/usage-turn-evidence.mjs";
import { replySnapshot } from "./reply-usage-fixture.mjs";

const ref = { environmentId:"fixture", threadId:"main" };

test("loads omitted bodies only on selection, bounds requests, rejects mismatched items and honors cancellation", async () => {
  const raw = replySnapshot(), p = raw.projection, base = p.providerTurns[0];
  p.providerTurns = [base, {...base,id:"now"}].map((t,i) => ({...t,ordinal:i+1}));
  const item = (id, input, ordinal, providerTurnId) => ({...p.turnItems[0], id, input, ordinal, providerTurnId,
    status:"completed", type:"command_execution", outputOmitted:true});
  p.visibleTurnItems = [];
  p.turnItems = [item("old","read shells",1,base.id), ...Array.from({length:20}, (_, i) => item(`n${i}`,i === 0 ? "read shells" : `look ${i}`,i+2,"now"))];
  const queried = [], signal = new AbortController().signal, options = {outputFor:"now",history:true};
  const read = async (threadId, id) => {
    assert.equal(threadId, ref.threadId); queried.push(id);
    const original = p.turnItems.find(item => item.id === id);
    return {item:{ ...original, outputOmitted:false, output:["old","n0"].includes(id) ? "oak\nfir\n" : "x",
      threadId:id === "n19" ? "different" : threadId }};
  };
  await readUsageProjection(raw,ref,{},read,signal);
  assert.deepEqual(queried,[]);
  const { evidence } = await readUsageProjection(raw,ref,options,read,signal);
  assert.equal(queried.length,17); assert.equal(queried[0],"n0"); assert.equal(queried.at(-1),"old");
  assert.equal(evidence.count,20); assert.equal(evidence.available,15); assert.equal(evidence.commands[0].sameLines,2);
  const leaving = new AbortController();
  const stopped = readUsageProjection(raw,ref,options,async () => { leaving.abort(); throw leaving.signal.reason; },leaving.signal);
  await assert.rejects(stopped,{name:"AbortError"});
  assert.equal(p.turnItems[0].output, undefined);
});

test("command excerpts are opt-in, ranked by UTF-8 bytes and compared only with earlier recorded output in the same stream", () => {
  const raw = replySnapshot(), p = raw.projection, base = p.providerTurns[0];
  p.providerTurns = ["original", "nearest", "elsewhere", "omitted", "current", "future"].map((id, index) => ({
    ...base, id, ordinal:index + 1, nativeThreadRef:{ driver:"fixture", nativeId:id === "elsewhere" ? "other" : "local" }
  }));
  const cmd = (id, turn, input, output, ordinal = 1, fields = {}) => ({
    ...p.turnItems[0], type:"command_execution", status:"completed", id, ordinal, providerTurnId:turn, input, output, ...fields
  });
  const previous = cmd("near-2", "nearest", "inspect tide", "甲\r\n乙\r\nold\n", 10);
  const main = cmd("now", "current", "inspect tide", "甲\n乙\nnew", 6);
  const long = cmd("large", "current", "inspect wave", "a".repeat(2399) + "🌊");
  p.turnItems = [
    main, cmd("first", "original", main.input, "all different"), cmd("near-1", "nearest", main.input, "also different", 2),
    previous, cmd("other", "elsewhere", main.input, "other stream"), cmd("missing", "omitted", main.input, "hidden", 2, {outputOmitted:true}),
    cmd("later", "future", main.input, "future text"), cmd("foreign", "current", main.input, "other run", 1, {runId:"another"}),
    long, cmd("short","current","short command","12345678"), cmd("empty","current","empty command","")
  ];
  p.visibleTurnItems = [{ visibility:"local", sourceThreadId:ref.threadId, item:main },
    { visibility:"inherited", sourceThreadId:"parent", item:cmd("inherited","current",main.input,"inherited") }];
  for (const options of [{}, {statistics:true}, {statistics:true,outputFor:"current"}]) {
    assert.doesNotMatch(JSON.stringify(projectUsage(raw, ref, options)), /inspect tide|inspect wave|甲|other stream/);
  }
  const { count, commands } = projectUsage(raw, ref, {outputFor:"current"}).evidence;
  assert.equal(count, 4);
  assert.deepEqual(commands.map(c => [c.command,c.size]), [["inspect wave",2403],["inspect tide",11],["short command",8]]);
  assert.equal(commands[0].output, "a".repeat(2399)); assert.equal(commands[0].clipped, true);
  assert.equal(commands[1].previous.turn, 2); assert.equal(commands[1].previous.output, previous.output);
  assert.equal(commands[1].sameLines, 2); assert.equal(commands[2].previous, undefined);
  assert.equal(projectUsage(raw,ref,{outputFor:"not-owned"}).evidence, null);
  const omitted = projectUsage(raw,ref,{outputFor:"omitted"}).evidence.commands[0];
  assert.equal(omitted.size, null); assert.equal(omitted.output, null); assert.equal(omitted.previous, undefined);
  for (const [before, after, lines] of [["same","same\nextra",1], ["first\npartial","first\npart",1],
    ["\n\n","\r\n\r\n",2], ["", "", 0], ["", "new", 0]]) {
    previous.output = before; main.output = after;
    p.turnItems = [previous, main];
    const match = projectUsage(raw, ref, {outputFor:"current"}).evidence.commands[0];
    assert.equal(match.sameLines, lines);
  }
});
test("counts attributable complete and partial main-model receipts without a final answer and keeps missing attempts distinct", () => {
  const raw = replySnapshot(), p = raw.projection;
  p.turnItems = p.visibleTurnItems = []; raw.hasMoreHistory = false;
  const t = p.providerTurns[0]; t.status = "failed"; t.model = "m";
  t.turnTokenUsage.cacheCreationTokens = 0;
  p.providerTurns.push({ ...t, id:"partial", turnTokenUsage:{ usageScope:"main_agent", usageStatus:"partial", inputTokens:50 } },
    { ...t, id:"partial-cached", turnTokenUsage:{ usageScope:"main_agent", usageStatus:"partial", inputTokens:200, cachedInputTokens:100, outputTokens:15 } },
    { ...t, id:"uncached-field-absent", turnTokenUsage:{ usageScope:"main_agent", usageStatus:"complete", inputTokens:100, outputTokens:40 } },
    { ...t, id:"wrong-provider", providerThreadId:"foreign" }, { ...t, id:"command", turnTokenUsage:{...t.turnTokenUsage,localCommand:true} },
    { ...t, id:"dropped", promptDropped:true }, { ...t, id:"child", turnTokenUsage:{...t.turnTokenUsage,usageScope:"subagent"} });
  p.attempts.push({...p.attempts[0],id:"missing",providerTurnId:"absent"});
  const data = projectUsage(raw, ref);
  assert.deepEqual(data.rows.map(r => r.id), ["absent", "turn-1", "partial", "partial-cached", "uncached-field-absent"]);
  assert.equal(data.rows.find(r => r.id === "partial").input, 50);
  assert.equal(data.rows.find(r => r.id === "partial").partial, true);
  assert.equal(data.rows.find(r => r.id === "partial-cached").partial, true);
  assert.equal(data.cropped, false);
  assert.deepEqual(receiptTotals(data.rows), { full:2, partial:2, calls:5, input:10350, output:4255, cached:6500, cacheCalls:2,
    cacheInput:10200, rate:100 * 6500 / 10200, written:null });
  assert.deepEqual(combineReceiptTotals([
    { calls:1, full:1, input:100, output:40, cached:80, cacheCalls:1, cacheInput:100, rate:80, written:10 },
    { calls:1, full:0, partial:1, input:50, output:null, cached:null, cacheCalls:0, cacheInput:null, rate:null, written:null }
  ]), { calls:2, full:1, partial:1, input:150, output:40, cached:80, cacheCalls:1, cacheInput:100, rate:80, written:null });
  assert.equal(projectUsage(raw, { ...ref, threadId:"parent" }), null);
  assert.equal(projectUsage({ ...raw, environmentId:"other" }, ref), null);
});

test("session charts use last-request fields, rank visible outputs by bytes, and stop estimates at a compaction", () => {
  const raw = replySnapshot(), p = raw.projection, first = p.providerTurns[0];
  const stamp = n => new Date(Date.UTC(2026,11,4,9,n,0)).toISOString();
  p.providerTurns = [1,2,3].map((i) => ({...first,id:`turn-${i}`,ordinal:i,model:"m",
    startedAt:stamp(i*3),completedAt:stamp(i*3+1),
    tokenUsage:{inputTokens:400+i,cachedInputTokens:i===1?0:100,usedTokens:450+i,maxTokens:1000,
      autoCompactThreshold:800,updatedAt:stamp(i*3+1)}}));
  const item = (ordinal, f) => ({threadId:p.thread.id,runId:p.runs[0].id,providerThreadId:first.providerThreadId,
    providerTurnId:`turn-${ordinal}`,status:"completed",completedAt:stamp(ordinal*3+1),...f});
  p.turnItems = [
    item(1,{id:"c",type:"command_execution",input:"echo tide",output:"潮水".repeat(11)}),
    item(1,{id:"missing-first",type:"command_execution",input:"read tide",outputOmitted:true}),
    item(1,{id:"reply",type:"assistant_message",text:"ok".repeat(24)}),
    item(2,{id:"omitted",type:"command_execution",input:"unavailable output",outputOmitted:true}),
    item(2,{id:"reset",type:"compaction",completedAt:stamp(8),providerTurnId:null}),
  ];
  p.visibleTurnItems = [{visibility:"local",sourceThreadId:p.thread.id,item:p.turnItems[0]},
    {visibility:"inherited",sourceThreadId:"other",item:item(1,{id:"foreign",type:"command_execution",input:"foreign",output:"!".repeat(400)})}];
  const data = projectUsage(raw, ref, {visuals:true});
  assert.deepEqual(data.rows.map(r => [r.lastInput,r.lastCached]),[[401,0],[402,100],[403,100]]);
  assert.equal(data.totals.input,30000);
  assert.equal(data.current.autoCompactThreshold,80);
  assert.deepEqual(data.rows[1].composition,{system:null,dialogue:12,tool:6,other:384});
  assert.equal(data.rows[2].composition,undefined);
  assert.equal(data.topToolsPartial,true);
  assert.deepEqual(data.topTools.map(r=>[r.turnId,r.label,r.bytes]),[["turn-1","echo tide",66]]);
  const earlier = data.pendingToolOutputs.find(item=>item.id==="missing-first");
  includeReadToolOutput(data.rows,earlier,40);
  assert.equal(data.rows[0].composition,undefined);
  assert.deepEqual(data.rows[1].composition,{system:null,dialogue:12,tool:16,other:374});
  assert.equal(data.rows[2].composition,undefined);
  includeReadToolOutput(data.rows,{...earlier,group:100},40);
  assert.equal(data.rows[1].composition.tool,16);
  delete p.providerTurns[1].tokenUsage.inputTokens;
  assert.equal(projectUsage(raw,ref,{visuals:true}).rows[1].lastInput,null);
  const stats = projectUsage(raw,ref,{statistics:true,visuals:true});
  assert.equal(stats.buckets[0].input,30000);
  assert.doesNotMatch(JSON.stringify(stats), /echo tide|lastInput|topTools|潮水/);
});

test("tool sizes use the selected session's individual records, cap each batch, and discard unavailable or mismatched output", async () => {
  const sample = replySnapshot(), p = sample.projection, ref = {environmentId:"fixture",threadId:p.thread.id};
  const cmd = { ...p.turnItems[0], type:"command_execution", input:"measure sample", status:"completed", outputOmitted:true };
  p.turnItems = Array.from({length:18}, (_, i) => ({...cmd, id:`tool-${i}`}));
  p.visibleTurnItems = [{ visibility:"local", sourceThreadId:ref.threadId, item:p.turnItems[0] }];
  const detail = projectUsage(sample,ref,{visuals:true});
  assert.deepEqual(detail.topToolCoverage,{measured:0,total:18});
  assert.equal(detail.pendingToolOutputs.length,18);
  const candidates = detail.pendingToolOutputs;
  let calls = 0;
  const result = await readThreadUsage({},ref,{toolItems:candidates},async (threadId,id) => {
    calls++;
    const item = {...cmd,id,threadId,outputOmitted:false,output:"潮汐\n"};
    if (id === candidates[1].id) item.providerTurnId = "other";
    if (id === candidates[2].id) throw Error("offline");
    if (id === candidates[3].id) delete item.output;
    return {item};
  },new AbortController().signal);
  assert.equal(calls,16);
  assert.equal(result.sizes.length,13);
  assert(result.sizes.every(item => item.bytes===7 && item.characters===3 && item.label==="measure sample"));
  assert.deepEqual(result.failed,[candidates[2].id]);
  assert.doesNotMatch(JSON.stringify(result),/潮汐/);
  const leaving = new AbortController();
  await assert.rejects(readThreadUsage({},ref,{toolItems:candidates},async () => { leaving.abort(); return {}; },leaving.signal),{name:"AbortError"});
});

test("native child receipts with no run belong to their local root and are counted once in both history modes", async () => {
  const raw = replySnapshot("child"), p = raw.projection, base = p.providerTurns[0];
  const ref = {environmentId:"fixture",threadId:"child"};
  p.thread.lineage = {parentThreadId:"parent",relationshipToParent:"subagent"};
  p.runs = []; p.attempts = [];
  const node = {id:"child-node", threadId:"child", runId:null, kind:"root_turn", providerThreadId:base.providerThreadId,providerTurnId:base.id};
  const turn = {...base,nodeId:node.id,runAttemptId:null,ordinal:1};
  p.nodes = [node,{...node,id:"wrong-thread",threadId:"parent"},{...node,id:"wrong-provider",providerThreadId:"other"}];
  p.providerTurns = [turn,turn,{...turn,id:"bad-turn"},{...turn,id:"foreign",nodeId:"wrong-thread"},
    {...turn,id:"other-provider",nodeId:"wrong-provider"},{...turn,id:"bad-attempt",runAttemptId:"missing"}];
  const cmd = { id:"child-cmd",threadId:"child",runId:null,providerTurnId:turn.id,providerThreadId:turn.providerThreadId,
    type:"command_execution",input:"count sample",outputOmitted:true,status:"completed" };
  p.turnItems = [cmd]; p.visibleTurnItems = [];
  raw.hasMoreHistory = false;
  const details = projectUsage(raw,ref,{visuals:true,history:true});
  assert.equal(details.totals.input,10000); assert.equal(details.rows.length,1);
  assert.equal(details.rows[0].run,null); assert.equal(details.rows[0].tools.command_execution,1);
  const size = await readThreadUsage({},ref,{toolItems:details.pendingToolOutputs},async()=>({item:{...cmd,outputOmitted:false,output:"潮"}}),new AbortController().signal);
  assert.equal(size.sizes[0].bytes,3);
  const recent = projectUsage(raw,ref,{statistics:true});
  const full = await readUsageHistoryStatistics(new Response(JSON.stringify(raw)),ref);
  assert.deepEqual(recent.buckets,full.buckets);
  assert.equal(combineReceiptTotals(full.buckets).input,10000);
  p.thread = {id:"parent"}; p.nodes[0] = {...node,threadId:"parent"};
  assert.equal(projectUsage(raw,{...ref,threadId:"parent"},{statistics:true}).buckets.length,0);
});

test("current provider, local compaction, mixed models and bounded coverage never expose message or tool bodies", () => {
  const raw = replySnapshot(), p = raw.projection, turn = p.providerTurns[0];
  turn.tokenUsage = { usedTokens:80, maxTokens:100, updatedAt:turn.completedAt };
  turn.turnTokenUsage.models = ["a", "b"]; p.runs[0].ordinal = 3;
  const event = { ...p.turnItems[0], type:"compaction", id:"compact", status:"completed", beforeTokenCount:80,
    afterTokenCount:23, completedAt:"2026-12-04T09:16:00Z", summary:"secret-summary" };
  const tool = { ...event, type:"command_execution", id:"tool", output:"secret-output", deferredWork:{itemCount:4} };
  p.turnItems.push(event, tool);
  const foreign = { ...event, id:"other", threadId:"parent", afterTokenCount:1 };
  p.visibleTurnItems.push({ sourceThreadId:"parent", visibility:"inherited", item:foreign }, { sourceThreadId:"main", visibility:"local", item:event });
  const data = projectUsage(raw, ref);
  assert.equal(data.current.used, 23); assert.equal(data.current.max, 100);
  assert.equal(data.events.length, 1); assert.equal(data.events[0].before, 80);
  assert.deepEqual(data.rows[0].tools, {command_execution:1}); assert.equal(data.rows[0].model, null);
  assert.equal(data.deferred, true); assert.equal(data.cropped, true);
  assert.doesNotMatch(JSON.stringify(data), /secret|Tide tables/);
  delete event.afterTokenCount;
  assert.equal(projectUsage(raw, ref).current.used, null);
});

test("all 205 receipts and compactions count; the scoped peak can precede the 200 displayed details", () => {
  const raw = replySnapshot(), p = raw.projection, base = p.providerTurns[0];
  p.providerTurns = Array.from({ length:205 }, (_, i) => ({ ...base, id:`request-${i}`, ordinal:i + 1, model:"m",
    tokenUsage:{usedTokens:i ? 9000+i : 0}, status:i === 1 ? "failed" : "completed" }));
  p.turnItems = p.providerTurns.map(t => ({ ...p.turnItems[0], id:`event-${t.ordinal}`, providerTurnId:t.id,
    type:"compaction", status:"completed", completedAt:t.completedAt }));
  const data = projectUsage(raw, ref, { history:true, scope:{model:"m"} });
  assert.equal(data.cropped, false); assert.equal(data.rows.length, 200); assert.equal(data.events.length, 200);
  assert.equal(data.eventCount, 205); assert.equal(data.totals.calls, 205); assert.equal(data.totals.input, 2050000);
  assert.equal(data.selectedId, "request-1"); assert.equal(data.rows[0].delta, 9001);
  const summary = projectUsage(raw, ref, {statistics:true});
  assert.equal(summary.cropped, true); assert.equal(summary.buckets.length, 1);
  assert.equal(summary.buckets[0].events, 205); assert.deepEqual(combineReceiptTotals(summary.buckets), data.totals);
  assert.equal(summary.rows, undefined); assert.equal(summary.events, undefined);
  raw.hasMoreHistory = false;
  assert.deepEqual(snapshotReceiptTotals(raw, ref.threadId), { ...data.totals, cropped:false, missingRuns:0 });
  raw.historyCursor = "more"; assert.equal(projectUsage(raw, ref, {history:true}).cropped, true);
  delete raw.historyCursor; p.runs[0].ordinal = 3;
  assert.equal(projectUsage(raw, ref, {history:true}).cropped, true);
});

test("local day and reported model scope precede selection; gaps and native-session changes break window comparisons", () => {
  const raw = replySnapshot(), base = raw.projection.providerTurns[0];
  const turns = [ // Midnight in the viewing zone (Shanghai) falls at 16:00Z.
    [1, "15:59", "a", 10], [2, "16:01", "a", 400], [3, "16:02", "b", 5],
    [4, "16:03", "a", 900], [5, "16:04", "a", 945], [7, "16:06", "a", 2000],
    [8, "16:07", "a", 4000], [9, "16:08", "b", 10000], [10, "16:09", "b", 9000]
  ];
  raw.projection.providerTurns = turns.map(([ordinal, time, model, usedTokens]) => ({ ...base, ordinal, id:`r${ordinal}`,
    completedAt:`2026-12-04T${time}:00Z`, model, tokenUsage:{usedTokens},
    nativeThreadRef:{driver:"fixture", nativeId:ordinal >= 8 ? "new" : "old"}, status:ordinal === 5 ? "failed" : "completed",
    turnTokenUsage:{ ...base.turnTokenUsage, inputTokens:ordinal, cachedInputTokens:0,
      usageStatus:ordinal === 9 ? "partial" : "complete", ...(ordinal === 10 && { inputTokens:0 }) } }));
  const options = { timeZone:"Asia/Shanghai", scope:{from:"2026-12-05",to:"2026-12-05",model:"a"} };
  const a = projectUsage(raw, ref, options);
  assert.deepEqual(a.rows.map(r => [r.id,r.delta]), [["r2",undefined],["r4",undefined],["r5",45],["r7",undefined],["r8",undefined]]);
  assert.equal(a.selectedId, "r5"); assert.equal(a.selectedBy, "growth"); assert.equal(a.scopeTotals.input, 26);
  const b = projectUsage(raw, ref, { ...options, scope:{...options.scope,model:"b"} });
  assert.equal(b.selectedId,"r9"); assert.equal(b.selectedBy,"input"); assert.equal(b.scopeTotals.input,12); assert.equal(b.scopeTotals.full,2); assert.equal(b.scopeTotals.partial,1);
  assert.equal(b.rows.find(r => r.id === "r9").input,9);
  const stats = projectUsage(raw, ref, {statistics:true,timeZone:options.timeZone});
  assert.deepEqual(stats.buckets.map(b => [b.day,b.model,b.input]), [["2026-12-04","a",1],["2026-12-05","a",26],["2026-12-05","b",12]]);
  assert.deepEqual(combineReceiptTotals(stats.buckets), a.totals);
});

test("paired daemon supports bounded and streamed full-history statistics, enforces limits and aborts abandoned reads", { timeout:5000 }, async t => {
  const { createSession } = await import("../src/desktop/session.mjs");
  const { controlApi, windowCredentials, windowHeader } = await import("../src/desktop/control.mjs");
  const { EventEmitter } = await import("node:events"), { Readable } = await import("node:stream");
  const entered = Promise.withResolvers(); let hold = false, streamCanceled = false; const paths = [];
  const origin = "http://127.0.0.1:12345";
  const richSnapshot = () => {
    const raw = replySnapshot(), p = raw.projection;
    p.messages = [{ id:"m1", threadId:"main", role:"assistant", text:"SECRET_ASSISTANT_BODY" }];
    p.turnItems.push(
      { id:"think-1", type:"reasoning", threadId:"main", runId:p.runs[0].id, providerTurnId:"turn-1", status:"completed", text:"SECRET_THINKING_BODY" },
      { id:"cmd-1", type:"command_execution", threadId:"main", runId:p.runs[0].id, providerTurnId:"turn-1", status:"completed", input:"SECRET_COMMAND_INPUT", output:"SECRET_COMMAND_OUTPUT" },
      { id:"cmp-1", type:"compaction", threadId:"main", runId:p.runs[0].id, providerTurnId:"turn-1", status:"completed", completedAt:"2026-12-04T09:16:00Z", summary:"SECRET_COMPACT_SUMMARY", beforeTokenCount:90, afterTokenCount:20 }
    );
    return raw;
  };
  const session = createSession({ store:{ get:() => ({ origin, environmentId:"fixture", expiresAt:Date.now()+30000, token:"synthetic" }) },
    settingsReader:async () => ({}), async fetcher(url, {signal}) {
      assert.equal(url.origin, origin);
      if (url.pathname === "/.well-known/t3/environment") return Response.json({ environmentId:"fixture", orchestrationProtocolVersion:2 });
      if (url.pathname === "/api/auth/websocket-ticket") return new Response(null, {status:503});
      paths.push(url.pathname+url.search);
      if (hold) { entered.resolve(signal); return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), {once:true})); }
      const raw = richSnapshot();
      if (url.pathname.endsWith("/bounded")) return Response.json({ ...raw, hasMoreHistory:true });
      const bytes = new TextEncoder().encode(JSON.stringify(raw));
      let offset = 0;
      const body = new ReadableStream({
        pull(controller) {
          if (offset >= bytes.length) { controller.close(); return; }
          controller.enqueue(bytes.subarray(offset, offset + 64));
          offset += 64;
        },
        cancel() { streamCanceled = true; }
      });
      return new Response(body, { status:200, headers:{ "content-type":"application/json" } });
    } });
  t.after(session.close); await session.restore();
  const keys = windowCredentials(), key = keys.issue("synthetic"), api = controlApi({ keys, session });
  function read(response, environmentId = "fixture", usageOptions = {}) {
    const body = JSON.stringify({environmentId, threadId:"main", detailOnly:true, usageAnalysis:true, usageOptions});
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method:"POST",url:"/v1/view",headers:{[windowHeader]:key,"content-type":"application/json"} });
    return api(req, response, (status, payload) => ({status, payload}));
  }
  const response = Object.assign(new EventEmitter(), {setHeader() {}});
  const result = await read(response); assert.equal(result.status, 200);
  assert.doesNotMatch(result.payload, /assistant_message|Tide tables|projection|SECRET_/);
  assert.equal(JSON.parse(result.payload).usageAnalysis.rows[0].input, 10000);
  await assert.rejects(read(response,"foreign"), /本机环境/);
  const full = await read(response, "fixture", {history:true});
  assert.equal(JSON.parse(full.payload).usageAnalysis.cropped, false);
  assert.doesNotMatch(full.payload, /assistant_message|Tide tables|projection|SECRET_/);
  const boundedStats = await read(response, "fixture", {statistics:true});
  assert.equal(JSON.parse(boundedStats.payload).usageAnalysis.cropped, true);
  assert.doesNotMatch(boundedStats.payload, /SECRET_/);
  const fullStats = await read(response, "fixture", {statistics:true,history:true});
  const statsData = JSON.parse(fullStats.payload).usageAnalysis;
  assert.equal(statsData.cropped, false);
  assert.equal(statsData.snapshotSequence, 5);
  assert.equal(statsData.buckets[0].calls, 1);
  assert.equal(statsData.buckets[0].events, 1);
  assert.doesNotMatch(fullStats.payload, /assistant_message|Tide tables|projection|SECRET_/);
  const capped = await read(response, "fixture", {statistics:true,history:true,maxBytes:600});
  const cappedData = JSON.parse(capped.payload).usageAnalysis;
  assert.equal(cappedData.cropped, true);
  assert.equal(cappedData.truncated, true);
  assert.equal(cappedData.limitReason, "max_bytes");
  assert.equal(streamCanceled, true);
  assert.doesNotMatch(capped.payload, /SECRET_/);
  assert.deepEqual(paths, [
    "/api/orchestration/threads/main/bounded?deferWork=1",
    "/api/orchestration/threads/main",
    "/api/orchestration/threads/main/bounded?deferWork=1",
    "/api/orchestration/threads/main",
    "/api/orchestration/threads/main"
  ]);
  hold = true; const pending = read(response, "fixture", {statistics:true,history:true}); const signal = await entered.promise;
  response.destroyed = true; response.emit("close"); await pending; assert.ok(signal.aborted);
});

function byteStreamResponse(text, chunkSize = 1, onCancel) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    },
    cancel(reason) { onCancel?.(reason); }
  });
  return new Response(body, { status:200, headers:{ "content-type":"application/json" } });
}

test("streamed full-history statistics matches full projection across 1-byte chunks, UTF-8 escapes, prototype keys and omits all bodies", async () => {
  const raw = replySnapshot("main", 1000), p = raw.projection;
  raw.snapshotSequence = 42;
  const baseRun = p.runs[0], baseTurn = p.providerTurns[0];
  p.runs = [
    baseRun,
    { ...baseRun, id:"run-2", ordinal:2, startedAt:"2026-12-04T16:05:00Z", completedAt:"2026-12-04T16:06:00Z", modelSelection:{ model:"fallback-model" } },
    { ...baseRun, id:"run-missing", ordinal:3, startedAt:"2026-12-04T16:10:00Z", completedAt:null }
  ];
  p.attempts = [
    p.attempts[0],
    { id:"attempt-2", runId:"run-2", providerThreadId:baseRun.providerThreadId, providerTurnId:"turn-2", startedAt:"2026-12-04T16:05:01Z" },
    { id:"attempt-orphan", runId:"run-2", providerThreadId:baseRun.providerThreadId, providerTurnId:"turn-absent", startedAt:"2026-12-04T16:05:50Z", completedAt:"2026-12-04T16:05:55Z" }
  ];
  p.nodes = [
    { id:"node-main", threadId:"main", runId:baseRun.id, extraBlob:{ nested:[1, 2, "SECRET_NODE_BLOB"] } },
    { id:"node-2", threadId:"main", runId:"run-2" },
    { id:"node-other", threadId:"other", runId:"run-other" }
  ];
  p.providerTurns = [
    { ...baseTurn, id:"turn-1", ordinal:1, completedAt:"2026-12-04T15:59:00Z", model:'模型 "v1" \\ 🌊',
      turnTokenUsage:{ usageScope:"main_agent", usageStatus:"complete", inputTokens:1000, outputTokens:200, cachedInputTokens:400, cacheCreationTokens:100, models:['模型 "v1" \\ 🌊'] } },
    { ...baseTurn, id:"turn-2", nodeId:"node-2", runAttemptId:"attempt-2", ordinal:2, completedAt:"2026-12-04T16:05:30Z", model:"no-cache-model",
      turnTokenUsage:{ usageScope:"main_agent", usageStatus:"complete", inputTokens:500, outputTokens:50, models:["no-cache-model"] } },
    { ...baseTurn, id:"turn-null", nodeId:"node-2", runAttemptId:null, runId:"run-2", ordinal:3, completedAt:"2026-12-04T16:05:40Z", model:null, turnTokenUsage:null },
    { ...baseTurn, id:"turn-dropped", nodeId:"node-2", runAttemptId:"attempt-2", ordinal:4, promptDropped:true },
    { ...baseTurn, id:"turn-local", nodeId:"node-2", runAttemptId:"attempt-2", ordinal:5, turnTokenUsage:{ ...baseTurn.turnTokenUsage, localCommand:true } },
    { ...baseTurn, id:"turn-sub", nodeId:"node-2", runAttemptId:"attempt-2", ordinal:6, turnTokenUsage:{ ...baseTurn.turnTokenUsage, usageScope:"subagent" } }
  ];
  p.messages = [{ id:"msg-1", threadId:"main", role:"assistant", text:"SECRET_MESSAGE_BODY } ] \" \\" }];
  p.turnItems = [
    { id:"ti-cmd", type:"command_execution", threadId:"main", runId:baseRun.id, providerTurnId:"turn-1", status:"completed", input:"SECRET_CMD", output:"SECRET_OUT" },
    { id:"ti-reason", type:"reasoning", threadId:"main", runId:baseRun.id, providerTurnId:"turn-1", status:"completed", text:"SECRET_THINK" },
    { id:"ti-cmp-1", type:"compaction", threadId:"main", runId:baseRun.id, providerTurnId:"turn-1", providerThreadId:baseRun.providerThreadId, status:"completed", completedAt:"2026-12-04T15:59:30Z", beforeTokenCount:500, afterTokenCount:120, summary:"SECRET_COMPACT_SUMMARY" },
    { id:"ti-cmp-failed", type:"compaction", threadId:"main", runId:baseRun.id, providerTurnId:"turn-1", providerThreadId:baseRun.providerThreadId, status:"failed", completedAt:"2026-12-04T15:59:40Z" },
    { id:"ti-cmp-running", type:"compaction", threadId:"main", runId:baseRun.id, providerTurnId:"turn-1", providerThreadId:baseRun.providerThreadId, status:"running", updatedAt:"2026-12-04T15:59:50Z" }
  ];
  p.visibleTurnItems = [
    { visibility:"inherited", sourceThreadId:"parent", item:{ id:"ti-parent-cmp", type:"compaction", threadId:"parent", status:"completed", completedAt:"2026-12-04T15:00:00Z", summary:"SECRET_PARENT" } },
    { visibility:"local", sourceThreadId:"main", item:{ id:"ti-cmp-2", type:"compaction", threadId:"main", runId:"run-2", providerTurnId:"turn-2", providerThreadId:baseRun.providerThreadId, status:"completed", updatedAt:"2026-12-04T16:05:45Z" } }
  ];
  const rawJson = JSON.stringify({
    ...raw,
    toString: { ignored: true },
    constructor: [1, 2, 3],
    ["k".repeat(200)]: "LONG_KEY_SECRET",
    projection: { ...p, toString: "ignored" }
  }).replace('"snapshotSequence":42', '"__proto__":{"polluted":true},"snapshotSequence":42');
  const expected = projectUsage(raw, ref, { statistics:true, history:true, timeZone:"Asia/Shanghai" });
  const actual = await readUsageHistoryStatistics(byteStreamResponse(rawJson, 1), ref, { timeZone:"Asia/Shanghai" });
  assert.deepEqual(actual, expected);
  assert.equal(actual.cropped, false);
  assert.equal(actual.missingRuns, 1);
  assert.equal(actual.snapshotSequence, 42);
  assert.equal(actual.buckets.reduce((n, b) => n + b.events, 0), 2);
  assert.doesNotMatch(JSON.stringify(actual), /SECRET_|LONG_KEY_SECRET|polluted/);
});

test("streamed history marks byte/record caps and missing item arrays as cropped, refuses unverified caps and honors cancellation", async () => {
  const raw = replySnapshot("main", 2500), p = raw.projection, baseTurn = p.providerTurns[0];
  p.runs.push({ ...p.runs[0], id:"run-2", ordinal:2, startedAt:"2026-12-04T09:20:00Z" });
  p.providerTurns = [
    baseTurn,
    { ...baseTurn, id:"turn-2", ordinal:2, runAttemptId:null, runId:"run-2", completedAt:"2026-12-04T09:21:00Z" }
  ];
  p.turnItems = [
    { id:"filler", type:"assistant_message", threadId:"main", runId:"run-main", status:"completed", text:"🌊".repeat(400) },
    { id:"late-cmp", type:"compaction", threadId:"main", runId:"run-main", providerTurnId:"turn-1", status:"completed", completedAt:"2026-12-04T09:22:00Z" }
  ];
  p.visibleTurnItems = [];
  const text = JSON.stringify(raw);
  const emojiIndex = new TextEncoder().encode(text).indexOf(0xf0); // Cut inside a 4-byte UTF-8 emoji after providerTurns.
  let canceled = false;
  const byteCapped = await readUsageHistoryStatistics(
    byteStreamResponse(text, 64, () => { canceled = true; }),
    ref,
    { maxBytes: emojiIndex + 2 }
  );
  assert.equal(canceled, true);
  assert.equal(byteCapped.cropped, true);
  assert.equal(byteCapped.truncated, true);
  assert.equal(byteCapped.limitReason, "max_bytes");
  assert.equal(byteCapped.buckets[0].calls, 2);
  assert.equal(byteCapped.buckets[0].events, 0);

  let unverifiedCanceled = false;
  const unverified = await readUsageHistoryStatistics(
    byteStreamResponse(text, 16, () => { unverifiedCanceled = true; }),
    ref,
    { maxBytes: 24 }
  );
  assert.equal(unverifiedCanceled, true);
  assert.equal(unverified, null);

  let recordCanceled = false;
  const recordCapped = await readUsageHistoryStatistics(
    byteStreamResponse(text, 64, () => { recordCanceled = true; }),
    ref,
    { maxRecords: 4 } // 2 runs + 1 attempt + 1 node = 4 -> caps on first providerTurn
  );
  assert.equal(recordCanceled, true);
  assert.equal(recordCapped.cropped, true);
  assert.equal(recordCapped.truncated, true);
  assert.equal(recordCapped.limitReason, "max_records");
  assert.equal(recordCapped.missingRuns, 1);

  const withoutItems = structuredClone(raw);
  delete withoutItems.projection.turnItems;
  delete withoutItems.projection.visibleTurnItems;
  assert.equal(projectUsage(withoutItems, ref, { statistics:true, history:true }).cropped, true);

  const boundedOnHistory = { ...raw, hasMoreHistory:true };
  const boundedRes = await readUsageHistoryStatistics(byteStreamResponse(JSON.stringify(boundedOnHistory), 32), ref);
  assert.equal(boundedRes.cropped, true);
  assert.equal(boundedRes.truncated, undefined);

  const ac = new AbortController();
  let abortCanceled = false;
  const hanging = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"snapshotSequence":1,"projection":{"thread":{"id":"main"}')); },
    pull() { ac.abort(); return new Promise(() => {}); },
    cancel() { abortCanceled = true; }
  }), { status:200, headers:{ "content-type":"application/json" } });
  await assert.rejects(readUsageHistoryStatistics(hanging, ref, {}, ac.signal), { name:"AbortError" });
  assert.equal(abortCanceled, true);

  await assert.rejects(readUsageHistoryStatistics(byteStreamResponse('{"snapshotSequence":1,"projection":{"thread":{"id":"main"}', 16), ref), SyntaxError);
  await assert.rejects(readUsageHistoryStatistics(byteStreamResponse('<!doctype html><p>err</p>', 16), ref), SyntaxError);
});

test("same-origin browser connection streams full-history statistics with v2 fallback, enforces scope and keeps legacy path compatible", async () => {
  const paths = [];
  const raw = replySnapshot("main", 7777);
  raw.projection.turnItems.push({ id:"c1", type:"compaction", threadId:"main", runId:"run-main", providerTurnId:"turn-1", status:"completed", completedAt:"2026-12-04T09:16:00Z" });
  const fetcher = async (url, init) => {
    const u = new URL(url);
    paths.push(u.pathname + u.search);
    if (u.pathname === "/.well-known/t3/environment") return Response.json({ environmentId:"a", orchestrationProtocolVersion:2 });
    if (u.pathname === "/api/orchestration/threads/main") return new Response(null, { status:404 });
    if (u.pathname === "/api/orchestration/v2/threads/main") {
      if (init.signal?.aborted) throw init.signal.reason;
      return byteStreamResponse(JSON.stringify(raw), 48);
    }
    if (u.pathname === "/api/orchestration/threads/main/bounded") return Response.json({ ...raw, hasMoreHistory:true });
    return new Response(null, { status:404 });
  };
  const resolve = sameOriginConnection({ location:new URL("https://t3.example") }, fetcher);
  const link = await resolve("a", new AbortController().signal);
  const webRef = { environmentId:"a", threadId:"main" };
  const fullStats = await link.usage(webRef, { statistics:true, history:true, timeZone:"UTC" }, new AbortController().signal);
  assert.equal(fullStats.cropped, false);
  assert.equal(fullStats.snapshotSequence, 5);
  assert.equal(fullStats.buckets[0].input, 7777);
  assert.equal(fullStats.buckets[0].events, 1);
  const boundedStats = await link.usage(webRef, { statistics:true, timeZone:"UTC" }, new AbortController().signal);
  assert.equal(boundedStats.cropped, true);
  assert.equal(await link.usage({ environmentId:"other", threadId:"main" }, { statistics:true, history:true }), null);
  // Existing runtime path (link.history + readUsageProjection) remains compatible as well.
  const viaHistory = await readUsageProjection(await link.history("main", new AbortController().signal), webRef, { statistics:true, history:true, timeZone:"UTC" });
  assert.deepEqual(viaHistory, fullStats);
  const fallbackReader = { detail: () => { throw new Error("unexpected"); }, history: async () => raw };
  const viaFallbackReader = await readThreadUsage(fallbackReader, webRef, { statistics:true, history:true, timeZone:"UTC" });
  assert.deepEqual(viaFallbackReader, fullStats);
  assert.deepEqual(paths, [
    "/.well-known/t3/environment",
    "/api/orchestration/threads/main",
    "/api/orchestration/v2/threads/main",
    "/api/orchestration/threads/main/bounded?deferWork=1",
    "/api/orchestration/threads/main",
    "/api/orchestration/v2/threads/main"
  ]);
});

function t3Fixture(turns) {
  const raw = replySnapshot("main", 1000), p = raw.projection;
  const baseRun = p.runs[0], baseTurn = p.providerTurns[0];
  raw.hasMoreHistory = false;
  p.runs = turns.map((spec, i) => ({
    ...baseRun,
    id:spec.runId ?? `run-${i + 1}`,
    ordinal:spec.runOrdinal ?? (i + 1),
    providerThreadId:spec.providerThreadId ?? baseRun.providerThreadId,
    startedAt:spec.startedAt,
    completedAt:spec.completedAt ?? null,
    userMessageId:spec.userMessageId ?? `msg-u-${i + 1}`
  }));
  p.attempts = turns.filter(spec => spec.omitAttempt !== true).map((spec, i) => ({
    id:`att-${i + 1}`,
    runId:spec.runId ?? `run-${i + 1}`,
    providerThreadId:spec.providerThreadId ?? baseRun.providerThreadId,
    providerTurnId:spec.id ?? `turn-${i + 1}`,
    startedAt:spec.startedAt,
    completedAt:spec.completedAt ?? null
  }));
  p.providerTurns = turns.map((spec, i) => ({
    ...baseTurn,
    id:spec.id ?? `turn-${i + 1}`,
    ordinal:spec.ordinal ?? (i + 1),
    runId:spec.runId ?? `run-${i + 1}`,
    runAttemptId:spec.omitAttempt === true ? null : `att-${i + 1}`,
    providerThreadId:spec.providerThreadId ?? baseRun.providerThreadId,
    status:spec.status ?? "completed",
    model:spec.model ?? "m",
    startedAt:spec.startedAt,
    completedAt:spec.completedAt ?? null,
    ...(spec.nativeThreadRef ? { nativeThreadRef:spec.nativeThreadRef } : {}),
    tokenUsage:spec.tokenUsage === undefined
      ? { inputTokens:spec.lastInput ?? 500, cachedInputTokens:spec.lastCached ?? 100, usedTokens:spec.used ?? 520, maxTokens:spec.max ?? 1000, updatedAt:spec.usageAt }
      : spec.tokenUsage,
    turnTokenUsage:spec.turnTokenUsage ?? { ...baseTurn.turnTokenUsage, inputTokens:spec.totalInput ?? 1000, outputTokens:spec.totalOutput ?? 200, cachedInputTokens:spec.totalCached ?? 400 }
  }));
  p.messages = [];
  p.nodes = [];
  p.turnItems = [];
  p.visibleTurnItems = [];
  return raw;
}

const iso = ms => new Date(Date.UTC(2026, 11, 8, 10, 0, 0) + ms).toISOString();

test("in-turn compaction with confirmed final_answer bounds visible input strictly between latest compaction and final_answer startedAt", () => {
  const raw = t3Fixture([
    { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(1000), usageAt:iso(1000), lastInput:300, used:320 },
    { id:"turn-2", ordinal:2, startedAt:iso(2000), completedAt:iso(6000), usageAt:iso(6000), lastInput:500, used:520, nativeThreadRef:{ driver:"codex", nativeId:"stream-a" } },
    { id:"turn-3", ordinal:3, startedAt:iso(7000), completedAt:iso(8000), usageAt:iso(8000), lastInput:600, used:620, nativeThreadRef:{ driver:"codex", nativeId:"stream-a" } }
  ]);
  const p = raw.projection, pt = p.providerTurns[0].providerThreadId;
  p.providerTurns.push({
    ...p.providerTurns[1], id:"turn-other-stream", ordinal:99, providerThreadId:"provider-other",
    runId:"run-2", runAttemptId:null, tokenUsage:{ inputTokens:900, usedTokens:900, maxTokens:1000, updatedAt:iso(5500) }
  });
  p.messages = [
    { id:"msg-u-2", threadId:"main", runId:"run-2", nodeId:"node-u-2", role:"user", text:"SECRET_PRE_USER".repeat(4), streaming:false, createdAt:iso(2000), updatedAt:iso(2000) },
    { id:"msg-steer", threadId:"main", runId:"run-2", nodeId:"node-steer", role:"user", text:"S".repeat(16), streaming:false, createdAt:iso(4400), updatedAt:iso(4400) },
    { id:"msg-final-2", threadId:"main", runId:"run-2", nodeId:"node-final-2", role:"assistant", text:"SECRET_FINAL_BODY".repeat(12), streaming:false, createdAt:iso(5000), updatedAt:iso(6000) }
  ];
  const base2 = { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", status:"completed" };
  p.turnItems = [
    // Pre-compaction items in turn-1 and turn-2 must be excluded.
    { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:"turn-1", id:"cmd-t1", type:"command_execution", ordinal:1, status:"completed", input:"old", output:"X".repeat(80), completedAt:iso(500) },
    { ...base2, id:"u-t2", providerTurnId:null, type:"user_message", inputIntent:"turn_start", ordinal:100, messageId:"msg-u-2", text:"", textOmitted:true, startedAt:iso(2000), completedAt:iso(2000), updatedAt:iso(2000) },
    { ...base2, id:"cmd-pre", type:"command_execution", ordinal:2, input:"pre cmd", output:"SECRET_PRE_OUTPUT".repeat(8), startedAt:iso(2100), completedAt:iso(2500), updatedAt:iso(2500) },
    { ...base2, id:"comm-pre", type:"assistant_message", phase:"commentary", ordinal:3, text:"C".repeat(80), streaming:false, startedAt:iso(2600), completedAt:iso(2800), updatedAt:iso(2800) },
    // In-turn compaction.
    { ...base2, id:"cmp-2", type:"compaction", ordinal:4, startedAt:iso(3000), completedAt:iso(3500), updatedAt:iso(3500), beforeTokenCount:400, afterTokenCount:150, summary:"SECRET_COMPACT_SUMMARY" },
    // Post-compaction items before final_answer.startedAt (5000).
    { ...base2, id:"cmd-post", type:"command_execution", ordinal:5, input:"post cmd", output:"T".repeat(40), startedAt:iso(3600), completedAt:iso(4000), updatedAt:iso(4000) },
    { ...base2, id:"comm-post", type:"assistant_message", phase:"commentary", ordinal:6, text:"D".repeat(32), streaming:false, startedAt:iso(4100), completedAt:iso(4200), updatedAt:iso(4200) },
    { ...base2, id:"steer-post", providerTurnId:null, type:"user_message", inputIntent:"steer", ordinal:200, messageId:"msg-steer", text:"", textOmitted:true, startedAt:iso(4400), completedAt:iso(4400), updatedAt:iso(4400) },
    // Codex 50ms coalesced reasoning delta completing slightly after final_answer.startedAt must NOT reject final_answer.
    { ...base2, id:"reason-post", type:"reasoning", ordinal:7, text:"SECRET_REASON", startedAt:iso(4800), completedAt:iso(5030), updatedAt:iso(5030) },
    // Target final_answer itself must be excluded from its own input.
    { ...base2, id:"final-2", type:"assistant_message", phase:"final_answer", ordinal:8, messageId:"msg-final-2", nodeId:"node-final-2", text:"", textOmitted:true, streaming:false, startedAt:iso(5000), completedAt:iso(6000), updatedAt:iso(6000) },
    // Passive post-turn T3 items must NOT invalidate final_answer.
    { ...base2, id:"chk-2", type:"checkpoint", ordinal:9, startedAt:iso(6000), completedAt:iso(6000), updatedAt:iso(6000) },
    { ...base2, id:"fb-2", type:"feedback_request", ordinal:10, status:"waiting", startedAt:iso(6000), completedAt:null, updatedAt:iso(6000) },
    // Other stream and later turn items must be excluded.
    { threadId:"main", runId:"run-2", providerThreadId:"provider-other", providerTurnId:"turn-other-stream", id:"cmd-other", type:"command_execution", ordinal:1, status:"completed", input:"other", output:"O".repeat(200), completedAt:iso(4500) },
    { threadId:"main", runId:"run-3", providerThreadId:pt, providerTurnId:"turn-3", id:"cmd-t3", type:"command_execution", ordinal:1, status:"completed", input:"later", output:"L".repeat(200), completedAt:iso(7100) }
  ];
  p.visibleTurnItems = [
    { visibility:"inherited", sourceThreadId:"parent", item:{ ...base2, id:"inherited-cmd", type:"command_execution", ordinal:5, input:"parent", output:"I".repeat(400), completedAt:iso(4100) } }
  ];
  const data = projectUsage(raw, ref, { visuals:true });
  const row2 = data.rows.find(r => r.id === "turn-2");
  assert.deepEqual(row2.inputBoundary, {
    status:"ready",
    basis:"final_request",
    source:"final_answer_started_at",
    at:Date.parse(iso(5000)),
    since:Date.parse(iso(3500)),
    compactedDuringTurn:true,
    omittedTools:0
  });
  // Post-compaction visible input: commentary (32) + steer (16) = 48 dialogue chars (12 tok), cmd-post (40) = 10 tool tok.
  assert.deepEqual(row2.composition, { system:null, dialogue:12, tool:10, other:478 });
  // Turn 3 (after turn-2's compaction) includes turn-2's post-compaction items PLUS turn-2's final_answer (204 chars recovered from projection.messages).
  const row3 = data.rows.find(r => r.id === "turn-3");
  assert.deepEqual(row3.composition, { system:null, dialogue:63, tool:10, other:527 });
  assert.equal(row2.lastInput, 500);
  assert.equal(row2.lastCached, 100);
  assert.equal(row2.used, 520);
  assert.equal(row2.max, 1000);
  assert.equal(data.totals.input, 3000);
  assert.equal(data.current.used, 620);
  assert.doesNotMatch(JSON.stringify(data), /SECRET_|assistant_message|projection/);
  const stats = projectUsage(raw, ref, { statistics:true, visuals:true });
  assert.doesNotMatch(JSON.stringify(stats), /pre cmd|post cmd|inputBoundary|visibleInput|SECRET_/);
});

test("final message createdAt fallback, unphased completed turns, and node-linked messages confirm boundaries while rejecting completedAt-only items", () => {
  // 1) phase: final_answer with startedAt: null -> uses message.createdAt (final_message_created_at)
  const raw1 = t3Fixture([{ id:"turn-1", startedAt:iso(0), completedAt:iso(5000), usageAt:iso(5000), lastInput:400 }]);
  const p1 = raw1.projection, pt1 = p1.providerTurns[0].providerThreadId;
  p1.messages = [{ id:"m1", threadId:"main", runId:"run-1", nodeId:"n1", role:"assistant", text:"F".repeat(160), streaming:false, createdAt:iso(4000), updatedAt:iso(5000) }];
  p1.turnItems = [
    { threadId:"main", runId:"run-1", providerThreadId:pt1, providerTurnId:"turn-1", id:"cmp", type:"compaction", ordinal:1, status:"completed", completedAt:iso(2000), updatedAt:iso(2000) },
    { threadId:"main", runId:"run-1", providerThreadId:pt1, providerTurnId:"turn-1", id:"cmd", type:"command_execution", ordinal:2, status:"completed", input:"run", output:"A".repeat(40), completedAt:iso(3000), updatedAt:iso(3000) },
    { threadId:"main", runId:"run-1", providerThreadId:pt1, providerTurnId:"turn-1", id:"fa", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", messageId:"m1", nodeId:"n1", text:"F".repeat(160), streaming:false, startedAt:null, completedAt:iso(5000), updatedAt:iso(5000) }
  ];
  const r1 = projectUsage(raw1, ref, { visuals:true }).rows[0];
  assert.equal(r1.inputBoundary.status, "ready");
  assert.equal(r1.inputBoundary.source, "final_message_created_at");
  assert.equal(r1.inputBoundary.at, Date.parse(iso(4000)));
  assert.deepEqual(r1.composition, { system:null, dialogue:0, tool:10, other:390 });

  // 2) Unphased terminal assistant item on completed turn (Claude/ACP/Pi/Cursor/OpenCode)
  delete p1.turnItems[2].phase;
  p1.turnItems[2].startedAt = iso(3800);
  const r2 = projectUsage(raw1, ref, { visuals:true }).rows[0];
  assert.equal(r2.inputBoundary.status, "ready");
  assert.equal(r2.inputBoundary.source, "final_message_started_at");
  assert.equal(r2.inputBoundary.at, Date.parse(iso(3800)));

  // Unphased assistant item on a non-completed turn cannot confirm final boundary after in-turn compaction.
  p1.providerTurns[0].status = "running";
  const r2Running = projectUsage(raw1, ref, { visuals:true }).rows[0];
  assert.equal(r2Running.composition, undefined);
  assert.equal(r2Running.visibleInput, undefined);
  assert.deepEqual(r2Running.inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail:"no_final_answer" });

  // 3) Node-linked message in projection.messages when turnItems has no assistant item for that turn
  p1.providerTurns[0].status = "completed";
  p1.nodes = [{ id:"n1", threadId:"main", runId:"run-1", kind:"assistant_message", status:"completed", providerThreadId:pt1, providerTurnId:"turn-1", startedAt:iso(4000), completedAt:iso(5000) }];
  p1.turnItems = p1.turnItems.slice(0, 2);
  const r3 = projectUsage(raw1, ref, { visuals:true }).rows[0];
  assert.equal(r3.inputBoundary.status, "ready");
  assert.equal(r3.inputBoundary.source, "final_message_created_at");
  assert.deepEqual(r3.composition, { system:null, dialogue:0, tool:10, other:390 });

  // 4) Missing both startedAt and message.createdAt (only completedAt/updatedAt exist) -> MUST reject as missing_boundary_time
  p1.messages = [];
  p1.nodes = [];
  p1.turnItems.push({ threadId:"main", runId:"run-1", providerThreadId:pt1, providerTurnId:"turn-1", id:"fa-no-start", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"F".repeat(80), streaming:false, startedAt:null, completedAt:iso(5000), updatedAt:iso(5000) });
  const r4 = projectUsage(raw1, ref, { visuals:true }).rows[0];
  assert.equal(r4.composition, undefined);
  assert.equal(r4.visibleInput, undefined);
  assert.deepEqual(r4.inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail:"missing_boundary_time" });
});

test("multiple compactions pick latest before boundary, ignore post-receipt compaction for current turn, and reject post-boundary or undated compactions", () => {
  const raw = t3Fixture([
    { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(5000), usageAt:iso(5000), lastInput:500, nativeThreadRef:{ driver:"codex", nativeId:"nat-1" } },
    { id:"turn-2", ordinal:2, startedAt:iso(7000), completedAt:iso(9000), usageAt:iso(9000), lastInput:500, nativeThreadRef:{ driver:"codex", nativeId:"nat-1" } }
  ]);
  const p = raw.projection, pt = p.providerTurns[0].providerThreadId;
  const b1 = { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:"turn-1", status:"completed" };
  p.turnItems = [
    { ...b1, id:"cmd-0", type:"command_execution", ordinal:1, input:"c0", output:"0".repeat(80), completedAt:iso(500) },
    { ...b1, id:"cmp-1", type:"compaction", ordinal:2, completedAt:iso(1000) },
    { ...b1, id:"cmd-1", type:"command_execution", ordinal:3, input:"c1", output:"1".repeat(80), completedAt:iso(1500) },
    { ...b1, id:"cmp-2", type:"compaction", ordinal:4, completedAt:iso(2000) },
    { ...b1, id:"cmd-2", type:"command_execution", ordinal:5, input:"c2", output:"2".repeat(48), completedAt:iso(2500) },
    { ...b1, id:"fa-1", type:"assistant_message", phase:"final_answer", ordinal:6, text:"A".repeat(120), streaming:false, startedAt:iso(3000), completedAt:iso(4000) },
    // Post-receipt compaction (> turn-1 usageAt 5000) does not invalidate turn-1, but resets turn-2!
    { ...b1, id:"cmp-post", type:"compaction", ordinal:7, completedAt:iso(6000) },
    { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"cmd-t2", type:"command_execution", ordinal:1, status:"completed", input:"c3", output:"3".repeat(20), completedAt:iso(7500) },
    { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa-2", type:"assistant_message", phase:"final_answer", ordinal:2, status:"completed", text:"B".repeat(40), streaming:false, startedAt:iso(8000), completedAt:iso(8500) }
  ];
  const data = projectUsage(raw, ref, { visuals:true });
  assert.equal(data.rows[0].inputBoundary.since, Date.parse(iso(2000)));
  assert.deepEqual(data.rows[0].composition, { system:null, dialogue:0, tool:12, other:488 });
  assert.equal(data.rows[1].inputBoundary.since, Date.parse(iso(6000)));
  assert.equal(data.rows[1].inputBoundary.compactedDuringTurn, false);
  assert.deepEqual(data.rows[1].composition, { system:null, dialogue:0, tool:5, other:495 });

  // Compaction inside (final_answer.startedAt, usageAt] rejects turn-1.
  p.turnItems[6].completedAt = iso(4500);
  const afterBound = projectUsage(raw, ref, { visuals:true }).rows[0];
  assert.equal(afterBound.composition, undefined);
  assert.deepEqual(afterBound.inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail:"compaction_after_boundary" });

  // Undated completed compaction inside turn-1 must NOT be silently ignored.
  p.turnItems = [
    { ...b1, id:"cmp-undated", type:"compaction", ordinal:2 },
    { ...b1, id:"cmd-2", type:"command_execution", ordinal:5, input:"c2", output:"2".repeat(48), completedAt:iso(2500) },
    { ...b1, id:"fa-1", type:"assistant_message", phase:"final_answer", ordinal:6, text:"A".repeat(120), streaming:false, startedAt:iso(3000), completedAt:iso(4000) }
  ];
  const undated = projectUsage(raw, ref, { visuals:true }).rows[0];
  assert.equal(undated.composition, undefined);
  assert.deepEqual(undated.inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail:"compaction_after_boundary" });

  // A localCommand /compact turn on a different nativeThreadRef must NOT reset another nativeStream.
  const rawNat = t3Fixture([
    { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(1000), usageAt:iso(1000), lastInput:500, nativeThreadRef:{ driver:"codex", nativeId:"north" } },
    { id:"turn-compact", ordinal:2, startedAt:iso(1500), completedAt:iso(1600), usageAt:iso(1600), nativeThreadRef:{ driver:"codex", nativeId:"south" }, turnTokenUsage:{ usageScope:"main_agent", usageStatus:"complete", localCommand:true, inputTokens:10, outputTokens:1 } },
    { id:"turn-2", ordinal:3, startedAt:iso(2000), completedAt:iso(3000), usageAt:iso(3000), lastInput:500, nativeThreadRef:{ driver:"codex", nativeId:"north" } }
  ]);
  const pn = rawNat.projection, ptn = pn.providerTurns[0].providerThreadId;
  pn.turnItems = [
    { threadId:"main", runId:"run-1", providerThreadId:ptn, providerTurnId:"turn-1", id:"c1", type:"command_execution", ordinal:1, status:"completed", input:"x", output:"N".repeat(40), completedAt:iso(500) },
    { threadId:"main", runId:"run-2", providerThreadId:ptn, providerTurnId:"turn-compact", id:"cmp-south", type:"compaction", ordinal:1, status:"completed", completedAt:iso(1600) },
    { threadId:"main", runId:"run-3", providerThreadId:ptn, providerTurnId:"turn-2", id:"fa-n", type:"assistant_message", phase:"final_answer", ordinal:1, status:"completed", text:"ok", streaming:false, startedAt:iso(2500), completedAt:iso(3000) }
  ];
  const natRow2 = projectUsage(rawNat, ref, { visuals:true }).rows.find(r => r.id === "turn-2");
  assert.equal(natRow2.inputBoundary.since, null);
  assert.deepEqual(natRow2.composition, { system:null, dialogue:0, tool:10, other:490 });
});

test("same-millisecond events use ordinal within a turn, reject ambiguous turnless compaction, and isolate adjacent turns", () => {
  const T = iso(1000);
  // 1) Same-ms cmd_before < compaction < cmd_after < final_answer (and startedAt === completedAt === usageAt)
  const raw = t3Fixture([
    { id:"turn-1", ordinal:1, startedAt:T, completedAt:T, usageAt:T, lastInput:400 },
    { id:"turn-2", ordinal:2, startedAt:T, completedAt:iso(2000), usageAt:iso(2000), lastInput:400 }
  ]);
  const p = raw.projection, pt = p.providerTurns[0].providerThreadId;
  const b1 = { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:"turn-1", status:"completed" };
  p.turnItems = [
    { ...b1, id:"cmd-pre", type:"command_execution", ordinal:2, input:"a", output:"P".repeat(80), startedAt:T, completedAt:T, updatedAt:T },
    { ...b1, id:"cmp", type:"compaction", ordinal:3, startedAt:T, completedAt:T, updatedAt:T },
    { ...b1, id:"cmd-post", type:"command_execution", ordinal:4, input:"b", output:"Q".repeat(32), startedAt:T, completedAt:T, updatedAt:T },
    { ...b1, id:"fa-1", type:"assistant_message", phase:"final_answer", ordinal:5, text:"F".repeat(100), streaming:false, startedAt:T, completedAt:T, updatedAt:T },
    // turn-2 tool at exact same ms T must NOT leak into turn-1!
    { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"cmd-t2", type:"command_execution", ordinal:1, status:"completed", input:"c", output:"Z".repeat(200), startedAt:T, completedAt:T, updatedAt:T }
  ];
  const d1 = projectUsage(raw, ref, { visuals:true });
  assert.equal(d1.rows[0].inputBoundary.status, "ready");
  assert.equal(d1.rows[0].inputBoundary.compactedDuringTurn, true);
  assert.deepEqual(d1.rows[0].composition, { system:null, dialogue:0, tool:8, other:392 });

  // 2) Same-ms compaction AFTER final_answer by ordinal -> rejected
  p.turnItems[1].ordinal = 6;
  const d2 = projectUsage(raw, ref, { visuals:true });
  assert.equal(d2.rows[0].composition, undefined);
  assert.deepEqual(d2.rows[0].inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail:"compaction_after_boundary" });

  // 3) Same-ms turnless compaction (no providerTurnId / no ordinal) at T === turnStart === final_answer.startedAt === usageAt
  // MUST NOT fall back to turn_start!
  p.turnItems[1] = { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:null, id:"cmp-turnless", type:"compaction", status:"completed", completedAt:T, updatedAt:T };
  const d3 = projectUsage(raw, ref, { visuals:true });
  assert.equal(d3.rows[0].composition, undefined);
  assert.equal(d3.rows[0].visibleInput, undefined);
  assert.deepEqual(d3.rows[0].inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail:"compaction_after_boundary" });

  // 4) Same-ms cross-turn reset: turn-1 compacts at T, turn-2 starts at T with user_message at T -> turn-2 keeps its own user_message
  const raw4 = t3Fixture([
    { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:T, usageAt:T, lastInput:400 },
    { id:"turn-2", ordinal:2, startedAt:T, completedAt:iso(2000), usageAt:iso(2000), lastInput:400 }
  ]);
  const p4 = raw4.projection, pt4 = p4.providerTurns[0].providerThreadId;
  p4.messages = [{ id:"msg-u-2", threadId:"main", runId:"run-2", role:"user", text:"U".repeat(28), createdAt:T, updatedAt:T }];
  p4.turnItems = [
    { threadId:"main", runId:"run-1", providerThreadId:pt4, providerTurnId:"turn-1", id:"cmp-t1", type:"compaction", ordinal:9, status:"completed", completedAt:T, updatedAt:T },
    { threadId:"main", runId:"run-2", providerThreadId:pt4, providerTurnId:null, id:"u-t2", type:"user_message", inputIntent:"turn_start", status:"completed", messageId:"msg-u-2", text:"", textOmitted:true, startedAt:T, completedAt:T, updatedAt:T }
  ];
  const d4 = projectUsage(raw4, ref, { visuals:true });
  assert.equal(d4.rows[1].inputBoundary.basis, "turn_start");
  assert.deepEqual(d4.rows[1].composition, { system:null, dialogue:7, tool:0, other:393 });

  // 5) Same-ms single-request turn: starter user_message at T and final_answer at T -> includes starter, excludes final_answer
  const raw5 = t3Fixture([{ id:"turn-1", ordinal:1, startedAt:T, completedAt:T, usageAt:T, lastInput:400 }]);
  const p5 = raw5.projection, pt5 = p5.providerTurns[0].providerThreadId;
  p5.messages = [{ id:"msg-u-1", threadId:"main", runId:"run-1", role:"user", text:"H".repeat(40), createdAt:T, updatedAt:T }];
  p5.turnItems = [
    { threadId:"main", runId:"run-1", providerThreadId:pt5, providerTurnId:null, id:"u-1", type:"user_message", inputIntent:"turn_start", status:"completed", messageId:"msg-u-1", text:"", textOmitted:true, startedAt:T, completedAt:T, updatedAt:T },
    { threadId:"main", runId:"run-1", providerThreadId:pt5, providerTurnId:"turn-1", id:"fa-1", type:"assistant_message", phase:"final_answer", ordinal:100, status:"completed", text:"R".repeat(200), streaming:false, startedAt:T, completedAt:T, updatedAt:T }
  ];
  const r5 = projectUsage(raw5, ref, { visuals:true }).rows[0];
  assert.equal(r5.inputBoundary.basis, "final_request");
  assert.deepEqual(r5.composition, { system:null, dialogue:10, tool:0, other:390 });
});

test("unverified boundaries fall back to conservative turn_start without compaction (preserving near-start sources without double counting) and stay unavailable with compaction", () => {
  function runCase(withCompaction, mutate) {
    const raw = t3Fixture([
      { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(1000), usageAt:iso(1000), lastInput:400 },
      { id:"turn-2", ordinal:2, startedAt:iso(2000), completedAt:iso(6000), usageAt:iso(6000), lastInput:500, omitAttempt:true }
    ]);
    const p = raw.projection, pt = p.providerTurns[0].providerThreadId;
    p.messages = [
      { id:"msg-u-2", threadId:"main", runId:"run-2", role:"user", text:"U".repeat(32), createdAt:iso(2000), updatedAt:iso(2000) }
    ];
    p.turnItems = [
      { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:"turn-1", id:"c1", type:"command_execution", ordinal:1, status:"completed", input:"x", output:"T".repeat(40), completedAt:iso(800) }
    ];
    if (withCompaction) {
      p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"cmp-2", type:"compaction", ordinal:2, status:"completed", completedAt:iso(3000) });
    }
    mutate(p, pt);
    return projectUsage(raw, ref, { visuals:true }).rows[1];
  }
  const cases = [
    ["no_final_answer", () => {}],
    ["no_final_answer", (p, pt) => p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"c", type:"assistant_message", phase:"commentary", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) })],
    ["no_final_answer", (p, pt) => p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"p", type:"assistant_message", phase:"partial_answer", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) })],
    ["no_final_answer", (p, pt) => p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"s", type:"assistant_message", phase:"final_answer", ordinal:3, status:"running", text:"hi", streaming:true, startedAt:iso(4000), completedAt:null })],
    ["no_final_answer", (p, pt) => p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"a", type:"assistant_message", phase:"final_answer", delivery:"async", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) })],
    ["boundary_after_receipt", (p, pt) => {
      p.providerTurns[1].tokenUsage.updatedAt = iso(4500);
      p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4600), completedAt:iso(4700) });
    }],
    ["missing_receipt_time", (p, pt) => {
      delete p.providerTurns[1].tokenUsage.updatedAt;
      p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) });
    }],
    ["activity_after_final", (p, pt) => p.turnItems.push(
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) },
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"hook", type:"notification", ordinal:4, status:"completed", startedAt:iso(4200), completedAt:iso(4200) }
    )],
    ["activity_after_final", (p, pt) => p.turnItems.push(
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) },
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:null, id:"st", type:"user_message", inputIntent:"steer", status:"completed", text:"keep going", startedAt:iso(4500), completedAt:iso(4500), updatedAt:iso(4500) }
    )],
    ["activity_after_final", (p, pt) => p.turnItems.push(
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"tool-early", type:"command_execution", ordinal:1, status:"completed", input:"x", output:"ok", startedAt:iso(3100), completedAt:iso(3200), deferredWork:{ cursor:"c", itemCount:3, lastOrdinal:5 } },
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) }
    )],
    ["activity_after_final", (p, pt) => p.turnItems.push(
      // Parallel tool emitted in earlier request finishes AFTER text item and BEFORE usageAt -> must reject!
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"tool-late", type:"command_execution", ordinal:2, status:"completed", input:"x", output:"ok", startedAt:iso(3800), completedAt:iso(4500) },
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa", type:"assistant_message", ordinal:3, status:"completed", text:"hi", streaming:false, startedAt:iso(4000), completedAt:iso(4100) }
    )],
    ["activity_after_final", (p, pt) => p.turnItems.push(
      // Two unphased assistant messages at the exact same ms without ordinals -> ambiguous
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"a1", type:"assistant_message", status:"completed", text:"one", streaming:false, startedAt:iso(4000), completedAt:iso(4000) },
      { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"a2", type:"assistant_message", status:"completed", text:"two", streaming:false, startedAt:iso(4000), completedAt:iso(4000) }
    )]
  ];
  for (const [detail, mutate] of cases) {
    const compacted = runCase(true, mutate);
    assert.equal(compacted.composition, undefined, detail);
    assert.equal(compacted.visibleInput, undefined, detail);
    assert.deepEqual(compacted.inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:true, reason:"compacted_during_turn", detail });

    const fallback = runCase(false, mutate);
    assert.equal(fallback.inputBoundary.status, "ready", detail);
    assert.equal(fallback.inputBoundary.basis, "turn_start", detail);
    assert.equal(fallback.inputBoundary.fallbackReason, detail);
    // Starter message (32 chars = 8 tok, even with omitAttempt:true!) + turn-1 tool (40 chars = 10 tok), never double-counted.
    assert.deepEqual(fallback.composition, { system:null, dialogue:8, tool:10, other:482 }, detail);
  }

  // Turnless user_message in turnItems with textOmitted:true must NOT double-count with projection.messages starter.
  const deduped = runCase(false, (p, pt) => {
    p.turnItems.push({ threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:null, id:"u-turnless", type:"user_message", inputIntent:"turn_start", status:"completed", messageId:"msg-u-2", text:"", textOmitted:true, startedAt:iso(2000), completedAt:iso(2000), updatedAt:iso(2000) });
  });
  assert.deepEqual(deduped.composition, { system:null, dialogue:8, tool:10, other:482 });

  // Missing turn.startedAt without confirmed final boundary -> unavailable (missing_turn_start).
  const missingStart = runCase(false, p => { delete p.providerTurns[1].startedAt; });
  assert.equal(missingStart.composition, undefined);
  assert.deepEqual(missingStart.inputBoundary, { status:"unavailable", basis:null, compactedDuringTurn:false, reason:"missing_turn_start", detail:"no_final_answer" });
});

test("single-request turns vs multi-request tool turns never fabricate breakdowns after empty post-compaction windows", () => {
  const raw = t3Fixture([
    // Turn 1: single-request turn, no tools, no compaction
    { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(1000), usageAt:iso(1000), lastInput:300 },
    // Turn 2: multi-request tool turn, no compaction -> includes same-turn earlier tool & commentary before final_answer
    { id:"turn-2", ordinal:2, startedAt:iso(2000), completedAt:iso(5000), usageAt:iso(5000), lastInput:500 },
    // Turn 3: in-turn compaction immediately before final_answer with zero post-compaction visible items
    { id:"turn-3", ordinal:3, startedAt:iso(6000), completedAt:iso(8000), usageAt:iso(8000), lastInput:250 }
  ]);
  const p = raw.projection, pt = p.providerTurns[0].providerThreadId;
  p.messages = [
    { id:"msg-u-1", threadId:"main", runId:"run-1", role:"user", text:"Q".repeat(20), createdAt:iso(0), updatedAt:iso(0) },
    { id:"msg-u-2", threadId:"main", runId:"run-2", role:"user", text:"W".repeat(20), createdAt:iso(2000), updatedAt:iso(2000) },
    { id:"msg-u-3", threadId:"main", runId:"run-3", role:"user", text:"E".repeat(20), createdAt:iso(6000), updatedAt:iso(6000) }
  ];
  p.turnItems = [
    { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:"turn-1", id:"fa-1", type:"assistant_message", phase:"final_answer", ordinal:1, status:"completed", text:"A".repeat(40), streaming:false, startedAt:iso(500), completedAt:iso(900) },
    { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"comm-2", type:"assistant_message", phase:"commentary", ordinal:1, status:"completed", text:"B".repeat(20), streaming:false, startedAt:iso(2500), completedAt:iso(2600) },
    { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"tool-2", type:"command_execution", ordinal:2, status:"completed", input:"ls", output:"C".repeat(40), startedAt:iso(2700), completedAt:iso(3000) },
    { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", id:"fa-2", type:"assistant_message", phase:"final_answer", ordinal:3, status:"completed", text:"D".repeat(80), streaming:false, startedAt:iso(4000), completedAt:iso(4900) },
    { threadId:"main", runId:"run-3", providerThreadId:pt, providerTurnId:"turn-3", id:"cmp-3", type:"compaction", ordinal:1, status:"completed", completedAt:iso(7000) },
    { threadId:"main", runId:"run-3", providerThreadId:pt, providerTurnId:"turn-3", id:"fa-3", type:"assistant_message", phase:"final_answer", ordinal:2, status:"completed", text:"F".repeat(80), streaming:false, startedAt:iso(7500), completedAt:iso(7900) }
  ];
  const data = projectUsage(raw, ref, { visuals:true });
  assert.deepEqual(data.rows[0].composition, { system:null, dialogue:5, tool:0, other:295 });
  // Turn 2 includes: msg-u-1 (20) + fa-1 (40) + msg-u-2 (20) + comm-2 (20) = 100 dialogue (25 tok), tool-2 (40 = 10 tok), excludes fa-2.
  assert.deepEqual(data.rows[1].composition, { system:null, dialogue:25, tool:10, other:465 });
  // Turn 3 compacted at 7000 with zero post-compaction text before fa-3: boundary is ready, composition remains undefined (never fabricated).
  assert.equal(data.rows[2].inputBoundary.status, "ready");
  assert.equal(data.rows[2].inputBoundary.compactedDuringTurn, true);
  assert.equal(data.rows[2].visibleInput.dialogue, 0);
  assert.equal(data.rows[2].visibleInput.tool, 0);
  assert.equal(data.rows[2].composition, undefined);
});

test("plain local T3 file reads split out of tool output in the snapshot and after hydration", async () => {
  const raw = t3Fixture([{id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(4000), usageAt:iso(4000), lastInput:100}]);
  const p = raw.projection;
  const base = {threadId:"main",runId:"run-1",providerThreadId:p.providerTurns[0].providerThreadId,
    providerTurnId:"turn-1",status:"completed",type:"command_execution",completedAt:iso(1000)};
  p.turnItems = [
    {...base,id:"contents",ordinal:1,input:"/bin/zsh -lc 'cat local.txt'",output:"x".repeat(80)},
    {...base,id:"count",ordinal:2,input:"/bin/zsh -lc 'cat local.txt | wc -l'",output:"y".repeat(40)},
    {...base,id:"second",ordinal:3,input:"/bin/sh -c \"sed -n '3,7p' sample.md\"",outputOmitted:true},
    {...base,id:"answer",ordinal:4,type:"assistant_message",phase:"final_answer",text:"ok",startedAt:iso(2000),completedAt:iso(3000)}
  ];
  const result = projectUsage(raw,ref,{visuals:true}), row = result.rows[0];
  assert.deepEqual(row.composition,{system:null,dialogue:0,files:20,tool:10,other:70});
  const missing = result.pendingToolOutputs[0];
  const measurements = await readThreadUsage({},ref,{toolItems:[missing]},async () =>
    ({item:{...p.turnItems[2],outputOmitted:false,output:"z".repeat(40)}}),new AbortController().signal);
  const [size] = measurements.sizes;
  assert.equal(size.fileOutput,true);
  includeReadToolOutput(result.rows, missing, size.characters, size);
  assert.deepEqual(row.composition,{system:null,dialogue:0,files:30,tool:10,other:60});
});

test("omitted tool hydration honors in-turn compaction, same-ms ordinals, file_change details, truncation markers, scope earlierPendingToolOutputs and deduplication", async () => {
  const T = iso(2000);
  const raw = t3Fixture([
    { id:"turn-1", ordinal:1, startedAt:iso(0), completedAt:iso(1000), usageAt:iso(1000), lastInput:500, model:"m" },
    { id:"turn-2", ordinal:2, startedAt:T, completedAt:iso(5000), usageAt:iso(5000), lastInput:500, model:"m" },
    { id:"turn-unavail", ordinal:3, startedAt:iso(6000), completedAt:iso(8000), usageAt:iso(8000), lastInput:500, model:"m" }
  ]);
  const p = raw.projection, pt = p.providerTurns[0].providerThreadId;
  const b2 = { threadId:"main", runId:"run-2", providerThreadId:pt, providerTurnId:"turn-2", status:"completed" };
  p.turnItems = [
    // turn-1 omitted tool (before turn-2 compaction, should stay excluded from turn-2 even after hydration)
    { threadId:"main", runId:"run-1", providerThreadId:pt, providerTurnId:"turn-1", id:"cmd-t1-omitted", type:"command_execution", ordinal:1, status:"completed", input:"t1", outputOmitted:true, completedAt:iso(500) },
    // Same-ms turn-2 items: cmd-pre (ord 2) < cmp (ord 3) < cmd-post (ord 4) < fc-post (ord 5) < cmd-empty (ord 6) < fa-2 (ord 7) < cmd-late (ord 8)
    { ...b2, id:"cmd-pre", type:"command_execution", ordinal:2, input:"pre", outputOmitted:true, completedAt:T },
    { ...b2, id:"cmp-2", type:"compaction", ordinal:3, completedAt:T },
    { ...b2, id:"cmd-post", type:"command_execution", ordinal:4, input:"post", outputOmitted:true, completedAt:T },
    // Wire file_change strips diffStr/oldStr/newStr without setting outputOmitted.
    { ...b2, id:"fc-post", type:"file_change", ordinal:5, fileName:"src/a.js", completedAt:T },
    { ...b2, id:"cmd-empty", type:"command_execution", ordinal:6, input:"empty", outputOmitted:true, completedAt:T },
    // Initially undated omitted item whose getTurnItem provides real completedAt + ordinal inside turn-2's window.
    { ...b2, id:"cmd-undated", type:"command_execution", input:"undated", outputOmitted:true },
    // Item whose wire updatedAt looks in-window, but getTurnItem reveals completedAt is AFTER final_answer.startedAt!
    { ...b2, id:"cmd-refined-late", type:"command_execution", ordinal:6, input:"late-refined", outputOmitted:true, updatedAt:T },
    { ...b2, id:"fa-2", type:"assistant_message", phase:"final_answer", ordinal:7, text:"done", streaming:false, startedAt:T, completedAt:iso(3000) },
    // turn-unavail compacts with no final_answer -> unavailable, must ignore all hydrations.
    { threadId:"main", runId:"run-3", providerThreadId:pt, providerTurnId:"turn-unavail", id:"cmp-3", type:"compaction", ordinal:1, status:"completed", completedAt:iso(7000) }
  ];

  const data = projectUsage(raw, ref, { visuals:true });
  const row2 = data.rows[1], row3 = data.rows[2];
  assert.equal(row2.inputBoundary.status, "ready");
  // In-window dated omitted tools for turn-2: cmd-post, fc-post, cmd-empty, cmd-refined-late (4 total; cmd-pre & cmd-t1 excluded; cmd-undated undated).
  assert.equal(row2.inputBoundary.omittedTools, 4);
  assert.equal(row3.inputBoundary.status, "unavailable");
  const forRow2 = pendingToolsForRow(row2, data.pendingToolOutputs);
  assert.deepEqual(forRow2.map(item => item.id).sort(), ["cmd-empty", "cmd-post", "cmd-refined-late", "fc-post"]);
  assert.equal(toolMatchesRowInput(row2, data.pendingToolOutputs.find(i => i.id === "cmd-pre")), false);

  const marker = "\n… output truncated for transport";
  const fetched = await readThreadUsage({}, ref, { toolItems:data.pendingToolOutputs }, async (threadId, id) => {
    const base = p.turnItems.find(item => item.id === id);
    if (id === "cmd-pre") return { item:{ ...base, outputOmitted:false, output:"X".repeat(200) } };
    if (id === "cmd-t1-omitted") return { item:{ ...base, outputOmitted:false, output:"Y".repeat(200) } };
    if (id === "cmd-post") return { item:{ ...base, outputOmitted:false, output:"P".repeat(40) + marker } };
    if (id === "fc-post") return { item:{ ...base, oldStr:"O".repeat(19), newStr:"N".repeat(20) + marker } };
    if (id === "cmd-empty") return { item:{ ...base, outputOmitted:false, output:"" } };
    if (id === "cmd-undated") return { item:{ ...base, ordinal:6, outputOmitted:false, output:"U".repeat(20), completedAt:T } };
    if (id === "cmd-refined-late") return { item:{ ...base, ordinal:8, outputOmitted:false, output:"L".repeat(200), completedAt:iso(4000) } };
    return { item:base };
  }, new AbortController().signal);

  assert.doesNotMatch(JSON.stringify(fetched), /PPPP|OOOO|NNNN|UUUU|LLLL|output truncated/);
  const byId = new Map(fetched.sizes.map(s => [s.id, s]));
  // Truncation marker stripped from measured characters/bytes, truncated:true preserved, at/ordinal exposed.
  assert.equal(byId.get("cmd-post").characters, 40);
  assert.equal(byId.get("cmd-post").truncated, true);
  assert.equal(byId.get("cmd-post").ordinal, 4);
  assert.equal(byId.get("cmd-post").at, Date.parse(T));
  assert.equal(byId.get("fc-post").characters, 40); // 19 + "\n" + 20
  assert.equal(byId.get("fc-post").truncated, true);
  assert.equal(byId.get("cmd-empty").characters, 0);

  for (const item of data.pendingToolOutputs) {
    const measured = byId.get(item.id);
    if (measured) includeReadToolOutput(data.rows, item, measured.characters, measured);
  }
  // Duplicate call must be ignored (no double counting).
  const postItem = data.pendingToolOutputs.find(i => i.id === "cmd-post");
  includeReadToolOutput(data.rows, postItem, 40, byId.get("cmd-post"));

  // Included in turn-2: cmd-post (40) + fc-post (40) + cmd-empty (0) + cmd-undated (20) = 100 chars -> 25 tool tokens.
  // Excluded: cmd-t1-omitted, cmd-pre, cmd-refined-late.
  assert.deepEqual(row2.composition, { system:null, dialogue:0, tool:25, other:475 });
  assert.equal(row2.inputBoundary.omittedTools, 0);
  assert.equal(row2.inputBoundary.truncatedTools, 2);
  assert.equal(row3.composition, undefined);

  // Scoped view exposes out-of-scope earlier omitted tools via earlierPendingToolOutputs without changing topToolCoverage.
  const scopedRaw = t3Fixture([
    { id:"turn-day1", ordinal:1, startedAt:"2026-12-04T10:00:00Z", completedAt:"2026-12-04T10:01:00Z", usageAt:"2026-12-04T10:01:00Z", lastInput:400, model:"m" },
    { id:"turn-day2", ordinal:2, startedAt:"2026-12-05T10:00:00Z", completedAt:"2026-12-05T10:01:00Z", usageAt:"2026-12-05T10:01:00Z", lastInput:400, model:"m" }
  ]);
  const sp = scopedRaw.projection, spt = sp.providerTurns[0].providerThreadId;
  sp.turnItems = [
    { threadId:"main", runId:"run-1", providerThreadId:spt, providerTurnId:"turn-day1", id:"early-omitted", type:"command_execution", ordinal:1, status:"completed", input:"early", outputOmitted:true, completedAt:"2026-12-04T10:00:30Z" },
    { threadId:"main", runId:"run-2", providerThreadId:spt, providerTurnId:"turn-day2", id:"fa-day2", type:"assistant_message", phase:"final_answer", ordinal:1, status:"completed", text:"ok", streaming:false, startedAt:"2026-12-05T10:00:30Z", completedAt:"2026-12-05T10:01:00Z" }
  ];
  const scoped = projectUsage(scopedRaw, ref, { visuals:true, timeZone:"UTC", scope:{ from:"2026-12-05", to:"2026-12-05" } });
  assert.deepEqual(scoped.topToolCoverage, { measured:0, total:0 });
  assert.deepEqual(scoped.pendingToolOutputs, []);
  assert.deepEqual(scoped.earlierPendingToolOutputs.map(i => i.id), ["early-omitted"]);
  assert.equal(scoped.rows[0].inputBoundary.omittedTools, 1);
  const rowNeeded = pendingToolsForRow(scoped.rows[0], scoped.pendingToolOutputs, scoped.earlierPendingToolOutputs);
  assert.deepEqual(rowNeeded.map(i => i.id), ["early-omitted"]);
  includeReadToolOutput(scoped.rows, rowNeeded[0], 60);
  assert.deepEqual(scoped.rows[0].composition, { system:null, dialogue:0, tool:15, other:385 });
  assert.equal(scoped.rows[0].inputBoundary.omittedTools, 0);
});

test("paired daemon and same-origin connection fetch archived shell snapshots over RPC", { timeout:5000 }, async t => {
  const { createSession } = await import("../src/desktop/session.mjs");
  const { controlApi, windowCredentials, windowHeader } = await import("../src/desktop/control.mjs");
  const { EventEmitter } = await import("node:events"), { Readable } = await import("node:stream");
  const origin = "http://127.0.0.1:12346";
  const archivedPayload = {
    schemaVersion:2, snapshotSequence:77,
    projects:[{ id:"proj-arch", workspaceRoot:"/tmp/archived-repo" }],
    threads:[{ id:"arch-1", projectId:"proj-arch", title:"Archived task", status:"completed", archivedAt:"2026-12-10T08:00:00Z", updatedAt:"2026-12-10T08:00:00Z" }]
  };
  const rpcTags = [];
  class MockSocket {
    constructor() {
      this.readyState = 0;
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(raw) {
      const frame = JSON.parse(raw);
      if (frame._tag !== "Request") return;
      rpcTags.push(frame.tag);
      if (frame.tag === "orchestration.getArchivedShellSnapshot") {
        queueMicrotask(() => this.onmessage?.({ data:JSON.stringify({ _tag:"Exit", requestId:frame.id, exit:{ _tag:"Success", value:archivedPayload } }) }));
      }
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  const fetcher = async url => {
    if (url.pathname === "/.well-known/t3/environment") return Response.json({ environmentId:"fixture", orchestrationProtocolVersion:2 });
    if (url.pathname === "/api/auth/websocket-ticket") return Response.json({ ticket:"tok" });
    return new Response(null, { status:404 });
  };
  const session = createSession({
    store:{ get:() => ({ origin, environmentId:"fixture", expiresAt:Date.now()+30000, token:"synthetic" }) },
    settingsReader:async () => ({}), fetcher, Socket:MockSocket
  });
  t.after(session.close);
  await session.restore();
  const keys = windowCredentials(), key = keys.issue("synthetic"), api = controlApi({ keys, session });
  const body = JSON.stringify({ environmentId:"fixture", archivedOnly:true });
  const req = Object.assign(Readable.from([Buffer.from(body)]), { method:"POST", url:"/v1/view", headers:{ [windowHeader]:key, "content-type":"application/json" } });
  const res = Object.assign(new EventEmitter(), { setHeader() {} });
  const reply = await api(req, res, (status, payload) => ({ status, payload }));
  assert.equal(reply.status, 200);
  const parsed = JSON.parse(reply.payload);
  assert.equal(parsed.archivedShell.sequence, 77);
  assert.deepEqual(parsed.archivedShell.threads.map(item => [item.id, item.projectId, item.archivedAt]), [["arch-1", "proj-arch", "2026-12-10T08:00:00Z"]]);
  assert.deepEqual(parsed.archivedShell.projects, [{ id:"proj-arch", workspaceRoot:"/tmp/archived-repo" }]);

  const web = sameOriginConnection({ location:new URL(origin), WebSocket:MockSocket }, fetcher);
  t.after(web.close);
  const link = await web("fixture", new AbortController().signal);
  const webArchived = await link.archivedShell(new AbortController().signal);
  assert.equal(webArchived.sequence, 77);
  assert.equal(webArchived.threads[0].id, "arch-1");
  assert.ok(rpcTags.filter(tag => tag === "orchestration.getArchivedShellSnapshot").length >= 2);
});
