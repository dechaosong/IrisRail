import test from "node:test";
import assert from "node:assert/strict";
import { turnProcessRows } from "../src/adapters/turn-process.mjs";
import { foldLabel } from "../src/adapters/turn-fold-view.mjs";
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

// T3 projects timestamps as DateTime.Utc objects on items and ISO strings on messages.
const instant = seconds => ({ epochMilliseconds: Date.UTC(2026, 0, 1) + seconds * 1000 });
const iso = seconds => new Date(instant(seconds).epochMilliseconds).toISOString();
function failure(runId, seconds, attempt) {
  const providerTurnId = `provider-turn:${runId}:${attempt?.id ?? seconds}`;
  const id = `turn-item:provider:codex:native-item:${encodeURIComponent(`terminal-failure:${providerTurnId}:2`)}`;
  const row = work(runId, id, "error");
  Object.assign(row.entry.projectedItem.item, { id, providerTurnId, status: "failed", parentItemId: null,
    retry: { attempt: 5, maxAttempts: 5 }, nodeId: attempt?.rootNodeId, completedAt: instant(seconds), startedAt: instant(seconds - 4) });
  return { ...row, createdAt: iso(seconds - 4), attempt };
}
function historyControl(t, props = {}) {
  const source = t.history;
  return turnProcessRows({ ...timeline(t), runs: [], ...props }, source, choices(t.run.id)).controls.get(t.history[0].id);
}
function timedTurn(intent = "queued_turn") {
  const t = turn("old", "failed");
  Object.assign(t.history[0].message, { inputIntent: intent, createdAt: iso(0) });
  return t;
}

test("run times take precedence over queue, continuation, attempt and event times in both languages", () => {
  const t = timedTurn(), attempt = { id: "last", runId: "old", attemptOrdinal: 2, status: "failed", rootNodeId: "root", completedAt: instant(300) };
  t.history.push(failure("old", 400, attempt));
  Object.assign(t.run, { requestedAt: instant(0), workStartedAt: instant(-1000), startedAt: instant(100), completedAt: instant(165) });
  const c = historyControl(t, { runs: [t.run] });
  assert.equal(foldLabel(c, true), "Failed after 1m 5s");
  assert.equal(foldLabel(c, false), "本轮失败 · 工作了 1 分 5 秒");
  t.run.completedAt = null;
  const latestRun = { runId: "old", status: "failed", startedAt: iso(100), completedAt: iso(196) };
  assert.equal(foldLabel(historyControl(t, { runs: [t.run], latestRun }), true), "Failed after 1m 36s");
});

test("paging upgrades a local failure time to a visible interval, then to the run's own clock", () => {
  const t = timedTurn(), err = failure("old", 72), next = turn("next", "failed");
  next.run.startedAt = instant(6000); next.run.completedAt = instant(9000);
  const recovered = work("old", "recovered", "error");
  Object.assign(recovered.entry.projectedItem.item, { status: "completed", parentItemId: null, retry: { attempt: 1 }, completedAt: instant(60) });
  recovered.createdAt = iso(54);
  t.history = [t.history[0], recovered, err, ...next.history, failure("next", 9000)];
  const props = { runs: [next.run], latestRun: { runId: "next", status: "failed", startedAt: iso(6000), completedAt: iso(9000) } };
  const c = historyControl(t, props);
  assert.equal(c.elapsed, undefined);
  assert.equal(c.end, instant(72).epochMilliseconds);
  for (const [en, locale] of [[true, "en-US"], [false, "zh-CN"]]) {
    const clock = new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
      minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(c.end);
    assert.equal(foldLabel(c, en), en ? `Failed at ${clock}` : `本轮失败于 ${clock}`);
  }
  const activity = work("old", "paged-command", "command_execution");
  activity.createdAt = iso(42);
  t.history = [t.history[0], activity, ...t.history.slice(1)];
  assert.equal(foldLabel(historyControl(t, props), true), "Failed · visible interval ≈ 30s");
  assert.equal(foldLabel(historyControl(t, props), false), "本轮失败 · 可见区间约 30 秒");
  Object.assign(t.run, { startedAt: instant(22), completedAt: instant(73) });
  assert.equal(foldLabel(historyControl(t, { ...props, runs: [t.run, next.run] }), true), "Failed after 51s");
  const projected = turnProcessRows({ ...timeline(t), ...props }, t.history, choices("old"));
  assert(projected.rows.includes(err));
  assert(projected.rows.includes(next.history[1]));
});

test("a local interrupt result can bound a visible interval; the interrupt request and async messages cannot", () => {
  const t = timedTurn("turn_start");
  const signal = type => ({ kind: "event", id: type, projectedItem: local("old", type, { status: "interrupted", completedAt: instant(12) }) });
  t.history.push(signal("run_interrupt_request"));
  assert.equal(historyControl(t), undefined);
  t.history.push(signal("run_interrupt_result"));
  const c = historyControl(t);
  assert.equal(foldLabel(c, true), "Stopped · visible interval ≈ 12s");
  assert.equal(foldLabel(c, false), "本轮已停止 · 可见区间约 12 秒");
  t.history[0].message.inputIntent = "queued_turn";
  Object.assign(t.history[1].projectedItem.item, { delivery: "async", startedAt: instant(-120) });
  assert.equal(historyControl(t).elapsed, undefined);
});

test("only the current attempt supplies terminal evidence across a retry; a successful retry has no failure disclosure", () => {
  const t = timedTurn();
  const first = { id: "one", runId: "old", attemptOrdinal: 1, rootNodeId: "root-1", status: "failed", completedAt: instant(18) };
  const last = { ...first, id: "two", attemptOrdinal: 2, rootNodeId: "root-2", completedAt: instant(90) };
  const stale = failure("old", 18, first), active = failure("old", 89, last);
  t.history[1].attempt = first; t.history[1].createdAt = iso(5);
  t.history[2].attempt = last; t.history[2].createdAt = iso(70);
  t.history.push(active, stale);
  const c = historyControl(t);
  assert.equal(c.end, instant(90).epochMilliseconds);
  assert.equal(foldLabel(c, true), "Failed · visible interval ≈ 20s");
  for (const status of ["running", "completed"]) {
    last.status = status;
    assert.equal(historyControl(t), undefined);
  }
  t.history = [t.history[0], stale, message("old", "success", "assistant", "final_answer")];
  t.history.at(-1).projectedItem.item.status = "completed";
  assert.equal(historyControl(t), undefined);
});

test("unrelated errors, page text, reversed or invalid times never supply a duration", () => {
  const t = timedTurn();
  const err = failure("old", 45), nested = failure("old", 123), inherited = failure("old", 234);
  nested.entry.projectedItem.item.parentItemId = "some-tool";
  inherited.entry.projectedItem.visibility = "inherited";
  const unrelated = work("old", "request-delivery", "error");
  Object.assign(unrelated.entry.projectedItem.item, { id: "turn-item:runtime-request-delivery-failure:req", parentItemId: null,
    status: "failed", completedAt: instant(345), title: "Provider error", nodeId: "request" });
  t.history.push(nested, inherited, unrelated);
  assert.equal(historyControl(t), undefined);
  t.history.splice(t.history.indexOf(unrelated), 0, err);
  Object.defineProperty(t.history[0].message, "text", { get() { throw new Error("read chat text"); } });
  assert.equal(historyControl(t).end, instant(45).epochMilliseconds);
  err.entry.projectedItem.item.completedAt = "invalid";
  assert.equal(foldLabel(historyControl(t), false), "本轮失败 · 耗时未知");
  for (const bad of [null, "yesterday", "2026-01-01", "2026-02-30T01:00:00Z", { epochMilliseconds: Infinity }, { epochMilliseconds: 1e20 }]) {
    Object.assign(t.run, { startedAt: instant(60), completedAt: bad });
    assert.equal(foldLabel(historyControl(t, { runs: [t.run] }), true), "Failed · duration unknown");
  }
  Object.assign(t.run, { startedAt: { epochMilliseconds: instant(60).epochMilliseconds + 1 }, completedAt: instant(60) });
  assert.equal(historyControl(t, { runs: [t.run] }).elapsed, undefined);
  t.run.startedAt = instant(60);
  assert.equal(foldLabel(historyControl(t, { runs: [t.run] }), true), "Failed after 0s");
});

test("a paged failure without attempt metadata cannot inherit another attempt's end", () => {
  const t = timedTurn();
  const first = { id: "earlier", runId: "old", attemptOrdinal: 1, status: "failed", rootNodeId: "root-1", completedAt: instant(20) };
  const earlier = failure("old", 19, first), later = failure("old", 85);
  later.entry.projectedItem.item.nodeId = "root-2";
  t.history.push(earlier, later);
  assert.equal(historyControl(t).end, instant(85).epochMilliseconds);
  later.entry.projectedItem.item.completedAt = null;
  assert.equal(historyControl(t).end, undefined);
});
