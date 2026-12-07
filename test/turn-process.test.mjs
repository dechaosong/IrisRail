import test from "node:test";
import assert from "node:assert/strict";
import { turnProcessRows } from "../src/adapters/turn-process.mjs";
import { settingsStore } from "../src/runtime/settings.js";

const scope = "coast:atlas";
const local = (runId, type, fields = {}) => ({ visibility: "local", item: { runId, threadId: "atlas", type, ...fields } });
const message = (runId, id, role, phase) => ({ id, kind: "message",
  message: { id, runId, role, text: `Text for ${id}`, attachments: [] }, projectedItem: local(runId, `${role}_message`, { phase }) });
const work = (runId, id, itemType) => {
  const entry = { id, runId, itemType, projectedItem: local(runId, itemType) };
  return { id, kind: "work", entry, groupedEntries: [entry] };
};
const ids = rows => rows.map(row => row.id);
function turn(id, status) {
  const run = { id, threadId: "atlas", status, userMessageId: `ask-${id}` };
  const history = [message(id, run.userMessageId, "user"), message(id, `early-${id}`, "assistant", "commentary"),
    work(id, `cmd-${id}`, "command_execution"), message(id, `late-${id}`, "assistant", "commentary")];
  return { run, history };
}
function timeline(...turns) {
  return { runs: turns.map(t => t.run), timelineEntries: turns.flatMap(t => t.history),
    displayThreadKey: scope, activeThreadEnvironmentId: "coast" };
}
const choices = (...runIds) => new Set(runIds.map(id => JSON.stringify([scope, id])));

test("each terminal run has its own disclosure; the active run and successful output keep the original rows", () => {
  const a = turn("a", "failed"), b = turn("b", "interrupted"), c = turn("c", "completed"), live = turn("d", "running");
  c.history.push(message("c", "answer", "assistant", "final_answer"));
  const props = { ...timeline(a, b, c, live), runningRunId: "d", isWorking: true }, raw = props.timelineEntries;
  const open = turnProcessRows(props, raw, choices());
  assert.equal(open.rows, raw);
  assert.deepEqual([...open.controls.keys()], ["ask-a", "ask-b"]);
  const folded = turnProcessRows(props, raw, choices("a"));
  assert.deepEqual(ids(folded.rows), ids(raw).filter(id => !["early-a", "cmd-a", "late-a"].includes(id)));
  assert.equal(folded.controls.get("ask-b").collapsed, false);
  assert.equal(folded.rows.at(-1), raw.at(-1));
});

test("retain results, interaction requests, failures, attachments and unknown or inherited output", () => {
  const a = turn("a", "cancelled");
  const attachment = message("a", "picture", "assistant", "commentary"); attachment.message.attachments.push({ id: "pic" });
  const inherited = work("a", "inherited", "reasoning"); inherited.entry.projectedItem.visibility = "inherited";
  a.history.push(message("a", "old-harness-answer", "assistant"), attachment, inherited,
    ...["approval_request", "user_input_request", "error", "unknown"].map(type => work("a", type, type)),
    message("a", "final", "assistant", "final_answer"));
  const props = timeline(a), rowList = props.timelineEntries;
  const result = turnProcessRows(props, rowList, choices("a"));
  assert.deepEqual(ids(result.rows), ids(rowList).filter(id => !["early-a", "cmd-a", "late-a"].includes(id)));
  for (const change of [{ runningRunId: "a" }, { detailBehindShell: true }, { syncing: true }, { findExpanded: true },
    { citationRequest: { citation: { messageId: "early-a" } } }, { displayThreadKey: "other:atlas" }]) {
    const original = turnProcessRows({ ...props, ...change }, rowList, choices("a"));
    assert.equal(original.rows, rowList); assert.equal(original.controls.size, 0);
  }
});

test("both states of a native disclosure keep the host's rows, including a confirmed stop with a native fold", () => {
  for (const status of ["completed", "interrupted"]) {
    const a = turn("a", status), props = timeline(a), [prompt, early, tool, late] = a.history;
    for (const expanded of [false, true]) {
      const native = { kind: "turn-fold", id: "turn-fold:a", runId: "a", expanded };
      const raw = expanded ? [prompt, native, early, tool, late] : [prompt, native];
      const folded = turnProcessRows(props, raw, choices("a"));
      assert.equal(folded.rows, raw); assert.equal(folded.controls.size, 0);
    }
  }
});

test("paged history uses local terminal evidence even after the run record falls out of the bounded view", () => {
  const a = turn("old-failure", "failed"), b = turn("old-stop", "interrupted"), c = turn("old-success", "completed");
  const noise = turn("other", "completed");
  for (const t of [a, b, c, noise]) t.history[0].message.inputIntent = "turn_start";
  const rootError = work(a.run.id, "failure", "error");
  Object.assign(rootError.entry.projectedItem.item, { status: "failed", parentItemId: null, retry: { attempt: 5, maxAttempts: 5 } });
  a.history.push(rootError);
  const stop = { id: "stop", kind: "event", projectedItem: local(b.run.id, "run_interrupt_result", { status: "completed" }) };
  b.history.push(stop);
  const final = message(c.run.id, "answer", "assistant", "final_answer");
  final.projectedItem.item.status = "completed";
  c.history.push(final);
  for (const fields of [{ parentItemId: "tool" }, { status: "completed", retry: { attempt: 5, maxAttempts: 5 } }, { threadId: "elsewhere" }]) {
    const nested = work(noise.run.id, `noise-${noise.history.length}`, "error");
    Object.assign(nested.entry.projectedItem.item, { status: "failed", parentItemId: null, ...fields });
    noise.history.push(nested);
  }
  const stale = work(noise.run.id, "superseded", "error");
  Object.assign(stale.entry.projectedItem.item, { status: "failed", parentItemId: null });
  stale.attempt = { status: "superseded" }; noise.history.push(stale);
  const props = { ...timeline(a, b, c, noise), runs: [] };
  const native = { id: "turn-fold:old-success", kind: "turn-fold", runId: c.run.id, expanded: false };
  const source = [...a.history, ...b.history, c.history[0], native, final, ...noise.history];
  const p = turnProcessRows(props, source, choices(a.run.id));
  assert.deepEqual(new Set(p.controls.keys()), new Set([a.run.userMessageId, b.run.userMessageId]));
  assert.equal(p.controls.get(a.run.userMessageId).run.status, "failed");
  assert.equal(p.controls.get(b.run.userMessageId).run.status, "interrupted");
  assert(!p.rows.includes(a.history[3]));
  assert(p.rows.includes(rootError) && p.rows.includes(stop) && p.rows.includes(final));
  assert(!p.rows.includes(a.history[2]) && p.rows.includes(b.history[2]) && p.rows.includes(noise.history[2]));
});

test("a mixed child group keeps its actionable members and restores its original list on expansion", () => {
  const a = turn("a", "failed");
  const members = ["completed", "waiting", "running", "failed"].map((status, i) => local("a", "subagent", { status, id: `child-${i}` }));
  const row = { kind: "event", id: "child-0", projectedItem: members[0], subagents: members };
  a.history = [a.history[0], row];
  const props = timeline(a);
  const folded = turnProcessRows(props, a.history, choices("a"));
  assert(folded.controls.has("ask-a"));
  assert.equal(folded.rows[1].id, row.id);
  assert.equal(folded.rows[1].projectedItem, members[1]);
  assert.deepEqual(folded.rows[1].subagents, members.slice(1));
  assert.equal(row.projectedItem, members[0]);
  assert.equal(turnProcessRows(props, a.history, choices()).rows[1], row);
});

test("recovered retries and the last commentary fold even when either one is the entire process", () => {
  const a = turn("a", "failed"), prompt = a.history[0], last = a.history[3];
  const meta = { ...last, kind: "assistant-meta", id: "assistant-meta:late-a", projectedItem: undefined };
  const retry = work("a", "retry", "error"), failed = work("a", "failed", "error");
  for (const [row, status] of [[retry, "completed"], [failed, "failed"]]) {
    Object.assign(row.entry.projectedItem.item, { status, parentItemId: null, retry: { attempt: 5, maxAttempts: 5 } });
  }
  for (const process of [[retry], [last, meta], [retry, last, meta]]) {
    a.history = [prompt, ...process.filter(row => row !== meta), failed];
    const source = [prompt, ...process, failed], folded = turnProcessRows(timeline(a), source, choices("a"));
    assert.deepEqual(folded.rows, [prompt, failed]); assert(folded.controls.get(prompt.id).collapsed);
    assert.equal(turnProcessRows(timeline(a), source, choices()).rows, source);
  }
});

test("only agent-authored cross-thread steers fold; prompts, human steers, attachments and async replies stay", () => {
  const a = turn("a", "failed");
  function sent(id, inputIntent, createdBy, senderThreadId) {
    const row = message("a", id, "user");
    Object.assign(row.message, { inputIntent, createdBy, senderThreadId });
    Object.assign(row.projectedItem.item, { inputIntent, createdBy, senderThreadId });
    return row;
  }
  const peerStart = sent("ask-a", "turn_start", "agent", "peer");
  const human = sent("human", "promoted_queued_to_steer", "user", "peer");
  const noSender = sent("unattributed", "steer", "agent");
  const sameThread = sent("self", "steer", "agent", "atlas");
  const withFile = sent("file", "steer", "agent", "peer"); withFile.message.attachments.push({ id: "image" });
  const withContext = sent("reference", "steer", "agent", "peer"); withContext.projectedItem.item.context = { records: [{ kind: "file" }] };
  const asyncReply = message("a", "async", "assistant", "commentary"); asyncReply.projectedItem.item.delivery = "async";
  const visible = [peerStart, human, noSender, sameThread, withFile, withContext, asyncReply];
  a.history = [...visible, sent("mid", "steer", "agent", "peer"), sent("promoted", "promoted_queued_to_steer", "agent", "peer")];
  const p = turnProcessRows(timeline(a), a.history, choices("a"));
  assert.deepEqual(p.rows, visible); assert.deepEqual([...p.controls.keys()], [peerStart.id]);
});

test("work toggles containing protected entries remain available when their details are open", () => {
  const a = turn("a", "interrupted"), cmd = a.history[2], note = work("a", "note", "system_notice");
  cmd.entry.projectedItem.item.ordinal = 3; note.entry.projectedItem.item.ordinal = 4;
  const toggle = { kind: "work-toggle", id: "toggle", groupId: `work-group:${cmd.id}`, runId: "a", hiddenCount: 2, historyEndOrdinal: 4 };
  a.history = [a.history[0], a.history[1], cmd, note];
  const details = { kind: "work", id: "details", groupedEntries: [cmd.entry, note.entry] };
  const source = [a.history[0], a.history[1], toggle, details], props = timeline(a);
  assert.deepEqual(turnProcessRows(props, source, choices("a")).rows, [a.history[0], toggle, details]);
  Object.assign(note.entry.projectedItem.item, { type: "error", retry: { attempt: 3 }, status: "completed" });
  assert.deepEqual(turnProcessRows(props, source, choices("a")).rows, [a.history[0]]);
});

test("turn options stay independent across presets and reloads; migrate the retired progress preference", () => {
  const data = new Map([["irisrail.settings.v1", JSON.stringify({ preset: "完整增强" })]]);
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const store = settingsStore(storage);
  assert.deepEqual([store.get().turnFold, store.get().autoHistory], [false, false]);
  store.set({ autoHistory: true }); store.preset("静默省电");
  assert.deepEqual([store.get().turnFold, store.get().autoHistory], [false, true]);
  const key = "irisrail.settings.v1";
  const saved = { ...JSON.parse(data.get(key)), turnFold: true, otherClientSetting: ["keep"] };
  data.set(key, JSON.stringify({ ...saved, turnProgress: true }));
  const restored = settingsStore(storage);
  assert.equal(restored.get().turnProgress, undefined);
  assert.deepEqual(JSON.parse(data.get(key)), saved);
  restored.preset("完整增强");
  assert.deepEqual([restored.get().turnFold, restored.get().autoHistory], [true, true]);
});
