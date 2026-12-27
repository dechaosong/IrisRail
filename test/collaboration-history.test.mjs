import assert from "node:assert/strict";
import test from "node:test";
import { collaborationDraft } from "../src/adapters/collaboration.mjs";
import { collaborationDecision, collaborationExchange, collaborationInbox, collaborationIssues, collaborationMembers, collaborationNotes, collaborationRecord, collaborationRevisions, collaborationTimeline, correctionClue, peerLabel } from "../src/adapters/collaboration-history.mjs";
import { streamHistorySummary } from "../src/adapters/usage-history-stream.mjs";
import { collaborationFixture } from "./collaboration-history-fixture.mjs";

const ref = { threadId: "main", environmentId: "local" };

test("same-version resubmission and a cut-off withdrawal cannot be signed off", async () => {
  for (const omitted of [true, false]) {
    const { detail } = collaborationFixture();
    const p = detail.projection;
    const duplicate = { ...p.subagents.at(-1), id: "unknown", resultOmitted: omitted,
      result: omitted ? "【协作｜时段差异｜v4｜撤回】需复算…" : "【协作｜时段差异｜v4｜修订】另一份提交" };
    p.subagents.push(duplicate);
    const { rounds } = await streamHistorySummary(Response.json(detail), ref, "collaboration-record");
    const entries = collaborationIssues(rounds[0]).get("时段差异");
    assert.equal(entries.at(-1).action, "验收通过");
    assert.equal(collaborationDecision(entries).confirmed, false);
    assert.equal(entries.filter(e => e.action === "修订" && e.version === "v4").length, omitted ? 1 : 2);
  }
});

test("response labels describe the speaker without inferring a decision or promoting quotations", () => {
  const challenge = "【协作｜文案｜v1｜质疑】不知复核范围";
  const answer = "【协作｜文案｜v1｜回应】采纳，保留原句";
  assert.equal(peerLabel(challenge), "质疑");
  assert.equal(peerLabel("接受你对范围的质疑。\n" + challenge), "回应并质疑");
  assert.equal(peerLabel(answer + "\n" + challenge), "回应并质疑");
  assert.equal(peerLabel("> " + answer), "成员互发");
  assert.equal(peerLabel("另外一次任务"), "成员互发");
  assert.equal(peerLabel("【协作｜文案｜v1｜验收通过】误标"), "成员互发");
  assert.equal(collaborationNotes(answer)[0].action, "回应");
  assert.equal(correctionClue("~~~\n复核通过\n~~~\n    撤回"), undefined);
  assert.deepEqual(correctionClue("上次原话\n> 计算通过，正文仍需修正"), { text: "> 计算通过，正文仍需修正", quoted: true });
  assert.deepEqual(correctionClue("> 旧版已撤回\n正文已更正，但范围待确认。"), { text: "正文已更正，但范围待确认。", quoted: false });
});

test("a round joins 11 reports, 15 addressed messages, 4 supplements and no duplicate replies", async () => {
  const { detail, histories } = collaborationFixture();
  const log = await streamHistorySummary(Response.json(detail), ref, "collaboration-record");
  assert.deepEqual(log, collaborationRecord(detail, ref));
  const [round] = log.rounds, members = collaborationMembers(round.tasks);
  assert.equal(round.lead.messageId, "done");
  assert.deepEqual(members.map(m => m.tasks.length), [2, 4, 5]);
  assert.deepEqual(members.map(m => m.tasks[0].model), ["Model A", "Model B", "Model A"]);
  const inboxes = new Map();
  for (const member of members) {
    const threadId = member.childId;
    const scope = { threadId, environmentId: "local", collaboration: { parentId: "main",
      senders: ["main", ...members.map(m => m.childId)], taskIds: member.tasks.map(t => t.id) } };
    const snapshot = histories.get(threadId);
    snapshot.projection.messages.push(snapshot.projection.messages[0]);
    const item = await streamHistorySummary(Response.json(snapshot), scope, "collaboration-inbox");
    assert.deepEqual(item, collaborationInbox(snapshot, scope));
    inboxes.set(threadId, item);
  }
  const { events, missing } = collaborationExchange(round, ref.threadId, inboxes);
  assert.equal(events.length, 26);
  assert.equal(missing.size, 0);
  assert.equal(events.filter(e => e.kind === "request").length, 11);
  assert.equal(events.filter(e => e.kind === "supplement").length, 4);
  assert.equal(events.filter(e => e.kind === "answer").length, 11);
  assert.ok(events.every((e, i) => !i || e.at >= events[i - 1].at));
  assert.ok(events.every(e => e.from === "main" || e.to === "main"));
  assert.equal(events.find(e => e.messageId === "extra-27").taskId, "member-2-2");
  const notes = collaborationIssues(round).get("时段差异");
  assert.deepEqual(notes.map(n => n.action), ["提交", "修订", "退回", "修订", "质疑", "修订", "复验通过", "验收通过"]);
  assert.equal(notes.at(-1).version, "v4");
  assert.deepEqual(collaborationDecision(notes), { version: "v4", confirmed: true });
});

test("the comparison follows explicit labels and never borrows a late or ambiguously timed objection", () => {
  const first = { action: "提交", version: "v9", at: 1 };
  const review = { action: "退回", version: "v9", at: 2 };
  const next = { action: "修订", version: "v10", at: 3 };
  const late = { action: "质疑", version: "v9", at: 4 };
  const steps = collaborationRevisions([first, review, next, late]);
  assert.deepEqual(steps.map(step => step.version), ["v9", "v10"]);
  assert.deepEqual(steps[0].notes, [review, late]);
  assert.equal(steps[1].previous, first);
  assert.equal(steps[1].objection, review);
  assert.deepEqual(steps[1].notes, []);
  assert.ok(!collaborationRevisions([first, { ...review, at: 3 }, next])[1].objection);
  assert.ok(!collaborationRevisions([first, review, { ...next, at: null }])[1].previous);
  const [resubmit] = collaborationRevisions([first, review, { ...next, version: "v9" }]);
  assert.equal(resubmit.previous, first);
  assert.equal(resubmit.objection, review);
  assert.deepEqual(resubmit.notes, []);
});

test("a shared axis permits concurrency across members and falls back to order for an uncertain duration", () => {
  const two = [{ startedAt: 4, completedAt: 10 }, { startedAt: 11, completedAt: 12 }];
  assert.deepEqual(collaborationTimeline([{ tasks: two }, { tasks: [{ startedAt: 1, completedAt: 8 }] }]), { start: 1, end: 12 });
  for (const other of [{ startedAt: 8, completedAt: 14 }, { startedAt: 12, completedAt: 11 },
    { startedAt: 12, completedAt: 12 }, { startedAt: 12 }, { completedAt: 14 }]) {
    assert.equal(collaborationTimeline([{ tasks: [...two, other] }]), null);
  }
});

test("a changed, withdrawn or unknown version cannot inherit sign-off", () => {
  const submitted = { action: "提交", version: "a", at: 1 };
  const revised = { action: "修订", version: "b", at: 2 };
  const approved = { action: "验收通过", lead: {}, version: "a", at: 4 };
  for (const entries of [[approved], [submitted, revised, approved], [submitted, approved, revised],
    [submitted, { ...submitted, action: "撤回" }, approved], [{ ...submitted, at: undefined }, approved],
    [submitted, { ...approved, action: "待确认" }]]) assert.equal(collaborationDecision(entries).confirmed, false);
  assert.deepEqual(collaborationDecision([submitted, revised, approved]), { version: "b", confirmed: false });
});

test("only local, in-scope messages survive a projected desktop read, including direct peer messages", async () => {
  const { histories } = collaborationFixture();
  const child = histories.get("member-1"), p = child.projection;
  const scope = { threadId: "member-1", environmentId: "local",
    collaboration: { parentId: "main", taskIds: ["member-1-2"], senders: ["main", "member-0"] } };
  const msg = p.messages.find(m => m.id === "extra-13");
  p.messages.push({ ...msg, id: "peer", senderThreadId: "member-0", text: "advice" });
  for (const [i, patch] of [{ senderThreadId: null }, { senderThreadId: "stranger" }, { linkedSender: { environmentId: "remote" } },
    { threadId: "foreign" }, { role: "assistant" }, { role: "system" }, { runId: "elsewhere" }, { streaming: true }].entries()) {
    p.messages.push({ ...msg, id: "x" + i, text: "private", ...patch });
  }
  p.turnItems = [{ type: "reasoning", text: "private" }, { type: "command_execution", output: "private" }];
  const result = await streamHistorySummary(Response.json(child), scope, "collaboration-inbox");
  assert.deepEqual(result.events.map(e => e.text), ["核对分母", "补充要求 13", "advice"]);
  assert.equal(result.events.at(-1).from, "member-0");
  assert.doesNotMatch(JSON.stringify(result), /private|核查汇总/);
  assert.throws(() => collaborationInbox(child, { ...scope, threadId: "main" }), /invalid_collaboration_source/);
  assert.throws(() => collaborationInbox({ ...child, environmentId: "other" }, scope), /invalid_collaboration_source/);
  assert.throws(() => collaborationInbox(child, { threadId: scope.threadId }), /missing_collaboration_scope/);
});

test("a wake belongs to its original request and a reused child never supplies a different run's result", async () => {
  const { detail } = collaborationFixture(), p = detail.projection;
  p.subagents[1].runId = "wake";
  p.subagents.push({ ...p.subagents[1], id: "other", runId: "another", result: "other scope" },
    { ...p.subagents[0], id: "bad", threadId: "foreign", result: "private" });
  p.messages.push({ id: "w", threadId: "main", role: "user", runId: "wake", text: "private",
    delegatedCompletion: { parentRunId: "work", taskIds: [p.subagents[1].id] } },
    { id: "draft", runId: "work", threadId: "main", role: "assistant", text: "private" });
  p.visibleTurnItems.push({ visibility: "local", sourceThreadId: "main",
    item: { type: "assistant_message", messageId: "draft", phase: "commentary" } });
  const record = await streamHistorySummary(Response.json(detail), ref, "collaboration-record");
  assert.equal(record.rounds.length, 2);
  assert.equal(record.rounds[0].tasks.length, 11);
  assert.ok(record.rounds[0].runIds.includes("wake"));
  assert.equal(record.rounds[0].lead.messageId, "done");
  assert.doesNotMatch(JSON.stringify(record), /private/);
  const exchange = collaborationExchange(record.rounds[0], "main", new Map());
  assert.equal(exchange.missing.size, 3);
  assert.ok(exchange.events.every(e => e.kind === "answer" && !e.runId && e.text !== "other scope"));
  assert.equal(collaborationMembers([{ id: "one" }, { id: "two" }]).length, 2);
});

test("older forks, unknown run edges and incomplete snapshots fail closed", () => {
  const { histories } = collaborationFixture();
  const child = histories.get("member-0"), p = child.projection;
  const scope = { threadId: "member-0", collaboration: { parentId: "main", taskIds: ["member-0-0"], senders: ["main"] } };
  for (const run of p.runs) delete run.delegatedTaskId;
  const unknown = collaborationInbox(child, scope);
  assert.ok(unknown.partial);
  assert.deepEqual(unknown.events, []);
  p.thread.forkedFrom = { type: "node", nodeId: "member-0-0" };
  assert.equal(collaborationInbox(child, scope).events.length, 1);
  assert.equal(collaborationInbox({ ...child, hasMoreHistory: true }, scope).partial, true);
  p.runs[0].status = "rolled_back";
  assert.equal(collaborationInbox(child, scope).events.length, 0);
});

test("only explicit statements are attributed, never prose, quotations, failed runs or self-signoff", () => {
  const signed = "【协作｜样本｜v1｜验收通过】已核对";
  const returned = "【协作|样本|v2|退回】需修改";
  assert.deepEqual(collaborationNotes(["验收通过", signed, "> " + returned, "~~~", returned, "~~~", "    " + returned,
    "【协作｜样本｜｜复验通过】空版本", "【协作｜样本｜v1｜提交】 "].join("\n")), []);
  assert.equal(collaborationNotes(signed, true)[0].action, "验收通过");
  assert.equal(collaborationNotes(returned)[0].version, "v2");
  const tasks = [{ result: returned, status: "failed" }, { result: returned, status: "completed", omitted: true }];
  assert.equal(collaborationIssues({ tasks }).size, 0);
  const { detail } = collaborationFixture();
  detail.projection.visibleTurnItems[0].visibility = "inherited";
  const [round] = collaborationRecord(detail, ref).rounds;
  assert.equal(round.lead, null);
  assert.ok(!collaborationIssues(round).get("时段差异").some(n => n.lead));
  assert.match(collaborationDraft({ roles: [], verify: false }, "local", new Map()), /【协作｜事项｜版本｜动作】/);
});
