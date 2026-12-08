import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const question = "Which trail markers need labels?";
const firstUpdate = "Checking the trail index.";
const lastUpdate = "Found the last marker.";
const errorText = "Sample trail index could not be read.";

// Populate only the projection of an empty smoke-test thread. T3 reads it through its normal history API.
async function seedFailedTurn(database, threadId) {
  assert.ok((await stat(database)).isFile(), "database created by the disposable host");
  const db = new DatabaseSync(database);
  const runId = "sample-run", nodeId = "sample-node", providerThreadId = "sample-provider", providerTurnId = "sample-turn";
  const base = { threadId, runId, nodeId, providerThreadId, providerTurnId };
  const start = Date.now() - 6000;
  const time = index => new Date(start + index * 1000).toISOString();
  const startedAt = time(0), completedAt = time(5), lifetime = { status: "failed", startedAt, completedAt };
  const owner = { thread_id: threadId }, provider = { provider: "codex", provider_instance_id: "codex", provider_thread_id: providerThreadId };
  function insert(table, fields, payload) {
    const record = { ...fields, payload_json: JSON.stringify(payload) };
    const columns = Object.keys(record);
    db.prepare(`INSERT INTO orchestration_v2_projection_${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
      .run(...Object.values(record));
  }
  const items = [
    { type: "user_message", messageId: "sample-question", text: question, inputIntent: "turn_start" },
    { type: "assistant_message", messageId: "sample-progress", text: firstUpdate, phase: "commentary" },
    { id: "sample-command", type: "command_execution", input: "echo trail-index", output: "trail-index", exitCode: 0 },
    { type: "assistant_message", messageId: "sample-last", text: lastUpdate, phase: "commentary" },
    { id: "sample-recovery", type: "error", status: "completed", retry: { attempt: 5, maxAttempts: 5, retryDelayMs: null },
      failure: { class: "transport_error", message: "Sample connection restored.", code: null, retryable: true } },
    { id: "sample-error", type: "error", status: "failed", retry: { attempt: 5, maxAttempts: 5, retryDelayMs: null },
      failure: { class: "provider_error", message: errorText, code: "INDEX_ERROR", retryable: false } }
  ];
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
    const thread = db.prepare("SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id=?").get(threadId);
    const updated = { ...JSON.parse(thread.payload_json), status: "failed", latestRunId: runId, activeProviderThreadId: providerThreadId,
      itemCount: items.length, visibleItemCount: items.length, updatedAt: completedAt, latestUserAuthoredMessageAt: startedAt,
      latestUserMessageAt: startedAt, latestRunStartedAt: startedAt, latestRunCompletedAt: completedAt };
    db.prepare("UPDATE orchestration_v2_projection_threads SET updated_at=?,active_provider_thread_id=?,payload_json=? WHERE thread_id=?")
      .run(completedAt, providerThreadId, JSON.stringify(updated), threadId);
    insert("provider_threads", { ...owner, ...provider, status: "idle", first_run_ordinal: 1, last_run_ordinal: 1, updated_at: completedAt },
      { id: providerThreadId, driver: "codex", providerInstanceId: "codex", appThreadId: threadId, status: "idle", firstRunOrdinal: 1,
        lastRunOrdinal: 1, handoffIds: [], providerSessionId: null, ownerNodeId: null, nativeThreadRef: null,
        nativeConversationHeadRef: null, forkedFrom: null, createdAt: startedAt, updatedAt: completedAt });
    insert("runs", { ...owner, ...provider, run_id: runId, ordinal: 1, status: "failed", requested_at: startedAt, completed_at: completedAt },
      { id: runId, threadId, providerInstanceId: "codex", modelSelection: { instanceId: "codex", model: "sample" }, providerThreadId,
        rootNodeId: nodeId, activeAttemptId: null, checkpointId: null, contextHandoffId: null, userMessageId: items[0].messageId, ordinal: 1, requestedAt: startedAt, ...lifetime });
    const dates = { status: "failed", started_at: startedAt, completed_at: completedAt };
    insert("nodes", { ...owner, node_id: nodeId, run_id: runId, root_node_id: nodeId, kind: "root_turn", provider_thread_id: providerThreadId,
      provider_turn_id: providerTurnId, ...dates }, { ...base, id: nodeId, rootNodeId: nodeId, kind: "root_turn", countsForRun: true,
        parentNodeId: null, nativeItemRef: null, runtimeRequestId: null, checkpointScopeId: null, ...lifetime });
    insert("provider_turns", { ...owner, provider_turn_id: providerTurnId, provider_thread_id: providerThreadId, node_id: nodeId, ordinal: 1,
      ...dates }, { id: providerTurnId, providerThreadId, nodeId, ordinal: 1, runAttemptId: null, nativeTurnRef: null, ...lifetime });
    for (const [index, item] of items.entries()) {
      const at = time(index), id = item.id ?? `${item.messageId}-item`, status = item.status ?? "completed";
      const payload = { ...base, ...item, id, nativeItemRef: null, parentItemId: null, title: null, ordinal: index + 1, status, startedAt: at, completedAt: at, updatedAt: at };
      if (item.messageId) {
        const role = item.type === "user_message" ? "user" : "assistant";
        Object.assign(payload, { createdBy: role === "user" ? "user" : "agent", creationSource: "web", attachments: [], streaming: false });
        insert("messages", { ...owner, message_id: item.messageId, run_id: runId, node_id: nodeId, role, streaming: 0,
          created_at: at, updated_at: at, search_text: item.text }, { ...payload, id: item.messageId, role, createdAt: at });
      }
      insert("turn_items", { ...owner, turn_item_id: id, run_id: runId, node_id: nodeId, provider_thread_id: providerThreadId,
        provider_turn_id: providerTurnId, ordinal: payload.ordinal, type: item.type, status, updated_at: at }, payload);
    }
    db.exec("COMMIT");
  } finally { db.close(); }
}

export async function checkTurnFold({ browser, origin, cookieForOrigin, environmentId, threadId, database }) {
  await seedFailedTurn(database, threadId);
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  try {
    await context.addCookies([cookieForOrigin]);
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${origin}/${environmentId}/${threadId}`);
    const timeline = page.locator(".messages-timeline-scroll");
    const row = id => timeline.locator(`[data-timeline-row-id="${id}"]`);
    await page.evaluate(() => localStorage.setItem("irisrail.settings.v1", JSON.stringify({ turnFold: true, turnProgress: true })));
    await page.addScriptTag({ path: fileURLToPath(new URL("../../dist/irisrail.user.js", import.meta.url)) });
    const pluginFold = timeline.locator('[data-ir-turn-action="fold"]');
    const hostFold = row("turn-fold:sample-run").locator("button[aria-expanded]");
    // A host without provider credentials can show a dismissible banner over the first turn.
    const dismiss = page.getByRole("button", { name: /Dismiss Codex provider (error|warning)/i });
    await page.addLocatorHandler(dismiss, button => button.click());
    await pluginFold.or(hostFold).waitFor();
    const native = await hostFold.isVisible();
    const fold = native ? hostFold : pluginFold;
    const process = [row("sample-command"), row("sample-progress").getByText(firstUpdate)];
    const retained = [row("sample-question").getByText(question), row("sample-error").getByText(errorText)];
    const last = row("sample-last").getByText(lastUpdate);
    if (native) {
      // 0.1.15 keeps the latest commentary beside the failure, and groups the recovered retry.
      retained.push(last);
      process.push(row("work-toggle:sample-recovery"));
      assert.match(await fold.innerText(), /\b5s\b/);
    } else {
      process.push(last, row("sample-recovery"));
    }
    // Test the actual initial state as well as both transitions.
    for (const [index, expanded] of [!native, native, !native].entries()) {
      if (index) await fold.click();
      for (const entry of process) await entry.waitFor({ state: expanded ? "visible" : "detached" });
      for (const text of retained) await text.waitFor();
      assert.equal(await fold.getAttribute("aria-expanded"), String(expanded));
      assert.equal(await pluginFold.count(), native ? 0 : 1);
    }
    assert.equal(await timeline.locator("[data-ir-turn-progress], [data-ir-turn-action=progress]").count(), 0);
    console.log(`Release UI: ${native ? "T3" : "IrisRail"} failed-turn control toggled activity and recovered retries, preserved the prompt and final error, and restored the initial state`);
  } finally { await context.close(); }
}
