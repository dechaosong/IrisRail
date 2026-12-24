import assert from "node:assert/strict";
import test from "node:test";
import { streamHistorySummary } from "../src/adapters/usage-history-stream.mjs";
import { sessionOutput } from "../src/adapters/metrics.mjs";
import { replyUsage } from "../src/adapters/reply-usage.mjs";
import { replySnapshot } from "./reply-usage-fixture.mjs";

const ref = { environmentId: "a", threadId: "main" };
function stream(value, kind) {
  const data = new TextEncoder().encode(JSON.stringify(value));
  let cursor = 0;
  return streamHistorySummary(new Response(new ReadableStream({
    pull(c) {
      if (cursor >= data.length) return c.close();
      c.enqueue(data.subarray(cursor, cursor + 109));
      cursor += 109;
    }
  })), ref, kind);
}

test("receipt projections preserve timeline ownership, duration and output without retaining content", async () => {
  for (const change of [{}, { phase: "commentary" }, { streaming:true }, { delivery:"async" }, { threadId:"foreign" }]) {
    const data = replySnapshot(), p = data.projection;
    Object.assign(p.visibleTurnItems[0].item, change, { text: "private".repeat(1000) });
    p.messages = [{ text: "private" }];
    p.subagents = [{ result: "private" }];
    const reply = await stream(data, "reply-usage");
    assert.deepEqual(replyUsage(reply, ref), replyUsage(data, ref));
    assert.doesNotMatch(JSON.stringify(reply), /private/);
    const result = await stream(data, "throughput");
    assert.deepEqual(sessionOutput(result.projection), sessionOutput(p));
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
  const data = replySnapshot(), p = data.projection;
  p.nodes = []; p.attempts = [];
  assert.equal(replyUsage(await stream(data, "reply-usage"), ref)[0].total, 14200);
  assert.deepEqual(sessionOutput((await stream(data, "throughput")).projection), sessionOutput(p));
});

test("only parent receipts cross the collaboration response, even when results span many chunks", async () => {
  const data = replySnapshot();
  const job = { threadId:"main", id:"id", runId:"run-main", result:'复验\n"\\'.repeat(22000), resultOmitted:true };
  data.projection.subagents = [{ ...job, ignored: "private" }, { ...job, threadId: "foreign" }];
  data.projection.messages = [{ text: "private" }];
  const result = await stream(data, "collaboration");
  assert.deepEqual(result.projection, { thread: { id: "main" }, subagents: [job] });
});
