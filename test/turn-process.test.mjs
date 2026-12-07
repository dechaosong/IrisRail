import test from "node:test";
import assert from "node:assert/strict";
import { turnProcessRows } from "../src/adapters/turn-process.mjs";
import { settingsStore } from "../src/runtime/settings.js";

const scope = "coast:atlas", both = { fold: true, progress: true };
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
const choices = (...items) => new Map(items.map(([id, value]) => [JSON.stringify([scope, id]), value]));

test("each terminal run has its own disclosure; the active run and successful output keep the original rows", () => {
  const a = turn("a", "failed"), b = turn("b", "interrupted"), c = turn("c", "completed"), live = turn("d", "running");
  c.history.push(message("c", "answer", "assistant", "final_answer"));
  const props = { ...timeline(a, b, c, live), runningRunId: "d", isWorking: true }, raw = props.timelineEntries;
  const open = turnProcessRows(props, raw, both, choices());
  assert.equal(open.rows, raw);
  assert.deepEqual([...open.controls.keys()], ["ask-a", "ask-b"]);
  const folded = turnProcessRows(props, raw, both, choices(["a", { folded: true }]));
  assert.deepEqual(ids(folded.rows), ids(raw).filter(id => !["early-a", "cmd-a"].includes(id)));
  assert.equal(folded.controls.get("ask-a").last, "late-a");
  assert.equal(folded.controls.get("ask-b").collapsed, false);
  const reading = turnProcessRows(props, raw, both, choices(["a", { folded: true, progress: true }]));
  assert.deepEqual(ids(reading.rows), ids(raw).filter(id => id !== "cmd-a"));
  assert.equal(reading.rows.at(-1), raw.at(-1));
});

test("retain results, interaction requests, failures, attachments and unknown or inherited output", () => {
  const a = turn("a", "cancelled");
  const attachment = message("a", "picture", "assistant", "commentary"); attachment.message.attachments.push({ id: "pic" });
  const inherited = work("a", "inherited", "reasoning"); inherited.entry.projectedItem.visibility = "inherited";
  a.history.push(message("a", "old-harness-answer", "assistant"), attachment, inherited,
    ...["approval_request", "user_input_request", "error", "unknown"].map(type => work("a", type, type)),
    message("a", "final", "assistant", "final_answer"));
  const props = timeline(a), rowList = props.timelineEntries;
  const result = turnProcessRows(props, rowList, both, choices(["a", { folded: true }]));
  assert.deepEqual(ids(result.rows), ids(rowList).filter(id => !["early-a", "cmd-a", "late-a"].includes(id)));
  assert.equal(result.controls.get("ask-a").last, null);
  for (const change of [{ runningRunId: "a" }, { detailBehindShell: true }, { syncing: true }, { findExpanded: true },
    { citationRequest: { citation: { messageId: "early-a" } } }, { displayThreadKey: "other:atlas" }]) {
    const original = turnProcessRows({ ...props, ...change }, rowList, both, choices(["a", { folded: true }]));
    assert.equal(original.rows, rowList); assert.equal(original.controls.size, 0);
  }
});

test("native folds can expose only commentary in the original order, scoped to each steer", () => {
  const a = turn("a", "completed"), [prompt, early, tool, late] = a.history;
  const final = message("a", "final", "assistant", "final_answer"), steer = message("a", "redirect", "user");
  steer.message.inputIntent = "steer";
  const file = { id: "map", runId: "a", kind: "html-render" };
  a.history = [prompt, early, tool, file, late, steer, message("a", "new-progress", "assistant", "commentary"), final];
  const native = { kind: "turn-fold", id: "turn-fold:a", runId: "a", expanded: false };
  const other = { ...native, id: "turn-fold:a:steer:redirect", runId: "a:steer:redirect" };
  const raw = [prompt, native, file, steer, other, final], props = timeline(a), mode = { progress: true };
  const projection = turnProcessRows(props, raw, mode, choices(["a", { progress: true }]));
  assert.deepEqual(ids(projection.rows), [prompt.id, native.id, early.id, file.id, late.id, steer.id, other.id, final.id]);
  assert.equal(projection.controls.get(other.id).count, 1);
  assert.equal(projection.rows[2].projectedItem, early.projectedItem);
  const expanded = [{ ...native, expanded: true }, early, tool, late, final];
  assert.equal(turnProcessRows(props, expanded, mode, choices(["a", { progress: true }])).rows, expanded);
});

test("both settings are off for existing presets and independent of presets and each other", () => {
  const data = new Map([["irisrail.settings.v1", JSON.stringify({ preset: "完整增强" })]]);
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const store = settingsStore(storage);
  assert.deepEqual([store.get().turnFold, store.get().turnProgress], [false, false]);
  store.set({ turnProgress: true }); store.preset("静默省电");
  assert.deepEqual([store.get().turnFold, store.get().turnProgress], [false, true]);
  store.set({ turnFold: true, turnProgress: false });
  const { turnFold, turnProgress } = settingsStore(storage).get();
  assert.deepEqual([turnFold, turnProgress], [true, false]);
});
