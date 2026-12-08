import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readCodexInputComposition } from "../src/desktop/codex-input-composition.mjs";
import { temporary } from "./fixtures.mjs";

const SESSION_ID = "01a24fdf-4128-7000-8000-000000000001";
const OTHER_SESSION_ID = "01a24fdf-4128-7000-8000-000000000002";
const UUID_V4_SESSION_ID = "550e8400-e29b-41d4-a716-446655440000";
const TURN_1 = "11111111-1111-4111-8111-000000000001";
const TURN_2 = "11111111-1111-4111-8111-000000000002";
const TURN_3 = "11111111-1111-4111-8111-000000000003";
const RECEIPT_ISO = "2026-12-08T02:57:11.232Z";
const RECEIPT_MS = Date.parse(RECEIPT_ISO);
const ALLOWED_COMP_KEYS = new Set(["system", "definitions", "skills", "memory", "files", "tool", "dialogue", "other", "source"]);

function sessionMeta(id = SESSION_ID, baseText = "Base instructions.") {
  return {
    timestamp: "2026-12-07T09:39:21.053Z",
    ordinal: 0,
    type: "session_meta",
    payload: {
      id,
      session_id: id,
      ...(baseText != null && { base_instructions: { text: baseText, provenance: { type: "model", model: "codex" } } })
    }
  };
}

function usageRecord({
  sessionId = SESSION_ID,
  threadId = SESSION_ID,
  turnId = TURN_1,
  responseId = "resp_fixture_01",
  timestamp = RECEIPT_ISO,
  input = 1000,
  cached = 800,
  output = 120,
  turnInput = input * 2,
  turnOutput = output * 2
} = {}) {
  return {
    timestamp,
    type: "token_usage_record",
    payload: {
      ...(threadId !== undefined && { thread_id: threadId }),
      ...(sessionId !== undefined && { session_id: sessionId }),
      turn_id: turnId,
      root_turn_id: turnId,
      response_id: responseId,
      usage: {
        input_tokens: input,
        ...(cached !== undefined && { cached_input_tokens: cached }),
        cache_write_input_tokens: 0,
        ...(output !== undefined && { output_tokens: output }),
        reasoning_output_tokens: 0,
        total_tokens: input + (output ?? 0)
      },
      turn_token_usage: {
        input_tokens: turnInput,
        cached_input_tokens: cached ?? 0,
        output_tokens: turnOutput
      }
    }
  };
}

function messageItem(role, parts, { kinds, provenances, phase } = {}) {
  const content = parts.map(part =>
    typeof part === "string" ? { type: role === "assistant" ? "output_text" : "input_text", text: part } : part
  );
  const meta = kinds || provenances
    ? {
        ...(kinds && { content_item_kinds: kinds }),
        ...(provenances && { content_item_metadata: provenances.map(provenance => ({ provenance })) })
      }
    : undefined;
  return {
    timestamp: "2026-12-08T02:50:00.000Z",
    type: "response_item",
    payload: {
      type: "message",
      role,
      ...(phase && { phase }),
      content,
      ...(meta && { internal_chat_message_metadata_passthrough: meta })
    }
  };
}

function createStateDb(home, rows) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  try {
    db.exec(`DROP TABLE IF EXISTS threads;
      CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      rollout_path TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );`);
    const insert = db.prepare("INSERT INTO threads (id, rollout_path) VALUES (?, ?)");
    for (const [id, rolloutPath] of rows) insert.run(id, rolloutPath);
  } finally {
    db.close();
  }
}

async function writeRollout(filePath, records) {
  const text = records.map(r => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n";
  await writeFile(filePath, text, "utf8");
}

function assertCleanResult(result, expectedInput) {
  assert.ok(result && typeof result === "object");
  assert.deepEqual(Object.keys(result).sort(), ["at", "composition", "responseId"]);
  assert.equal(typeof result.responseId, "string");
  assert.ok(Number.isSafeInteger(result.at) && result.at > 0);
  if (result.composition === null) return;
  const keys = Object.keys(result.composition);
  for (const key of keys) assert.ok(ALLOWED_COMP_KEYS.has(key), `unexpected composition key: ${key}`);
  assert.equal(result.composition.source, "codex");
  let sum = 0;
  for (const [key, value] of Object.entries(result.composition)) {
    if (key === "source") continue;
    assert.ok(Number.isSafeInteger(value) && value >= 0, `invalid token count for ${key}: ${value}`);
    if (key !== "other") assert.ok(value > 0, `optional category ${key} must be positive`);
    sum += value;
  }
  assert.equal(sum, expectedInput);
}

test("validates inputs strictly and returns null without touching disk for invalid arguments", async t => {
  const home = await temporary(t);
  const valid = { home, sessionId: SESSION_ID, turnId: TURN_1, input: 100, cached: 50, output: 20, at: RECEIPT_MS };
  for (const bad of [
    {},
    { ...valid, home: "" },
    { ...valid, home: join(home, "missing") },
    { ...valid, sessionId: "not-a-uuid" },
    { ...valid, sessionId: `../${SESSION_ID}` },
    { ...valid, sessionId: `${SESSION_ID}' OR 1=1 --` },
    { ...valid, turnId: "turn-1" },
    { ...valid, input: -1 },
    { ...valid, input: 12.5 },
    { ...valid, input: null },
    { ...valid, cached: 101 },
    { ...valid, cached: -1 },
    { ...valid, output: -5 },
    { ...valid, output: "20" },
    { ...valid, at: NaN },
    { ...valid, at: 0 },
    { ...valid, at: null }
  ]) {
    assert.equal(await readCodexInputComposition(bad), null);
  }
});

test("classifies all categories, deduplicates event_msg/world_state, excludes final request output and images/opaque blobs", async t => {
  const home = await temporary(t);
  const dayDir = join(home, "sessions", "2026", "12", "07");
  await mkdir(dayDir, { recursive: true });
  const rollout = join(dayDir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  // Unreadable decoy session in the same directory must never be opened.
  const decoy = join(dayDir, `rollout-2026-12-07T17-39-21-${OTHER_SESSION_ID}.jsonl`);
  await writeFile(decoy, "secret decoy\n", { mode: 0o000 });
  t.after(() => chmod(decoy, 0o600).catch(() => {}));

  const repeat = (ch, n) => ch.repeat(n);
  const records = [
    sessionMeta(SESSION_ID, repeat("B", 400)), // system: 400 B -> 100
    { timestamp: "2026-12-08T02:50:00Z", type: "event_msg", payload: { type: "task_started", turn_id: TURN_1 } },
    // Duplicate world_state & event_msg copies that must NOT be counted.
    { timestamp: "2026-12-08T02:50:01Z", type: "world_state", payload: { full: true, state: { host_skills: { body: repeat("W", 8000) }, agents_md: { text: repeat("A", 8000) } } } },
    { timestamp: "2026-12-08T02:50:01Z", type: "event_msg", payload: { type: "thread_settings_applied", thread_id: SESSION_ID, thread_settings: { collaboration_mode: { settings: { developer_instructions: repeat("D", 4000) } } } } },
    // Tagged developer & injected user instruction parts.
    messageItem(
      "developer",
      [
        repeat("M", 200), // memory: 200 B
        repeat("S", 240), // skills: 240 B
        repeat("P", 120), // system: 120 B
        repeat("T", 160), // definitions: 160 B
        repeat("O", 280) // system (t3 additional_content): 280 B
      ],
      {
        kinds: ["memories.instructions", "host_skills.instructions", "permissions.instructions", "tools.deferred_namespaces", "additional_content.t3_code_runtime"],
        provenances: [{ type: "harness", hook: false }, { type: "skills" }, { type: "harness", hook: false }, { type: "tool", namespace: "tool_search" }, { type: "harness", hook: false }]
      }
    ),
    messageItem(
      "user",
      [repeat("G", 200), repeat("E", 100)], // 200 B of repository instructions and 100 B of environment information
      {
        kinds: ["agents_md.instructions", "environments.environment_context"],
        provenances: [{ type: "agents_md" }, { type: "harness", hook: false }]
      }
    ),
    // Real user message with text + large base64 image + subagent notification.
    messageItem(
      "user",
      [
        repeat("U", 320), // dialogue: 320 B
        { type: "input_image", image_url: `data:image/png;base64,${repeat("X", 20000)}` }, // image: 0
        { type: "input_file", filename: "blob.pdf", file_data: repeat("F", 16000) } // opaque file: 0
      ],
      {
        kinds: ["user.text", "user.image", "unknown"],
        provenances: [{ type: "user" }, { type: "user" }, { type: "user" }]
      }
    ),
    messageItem("user", [repeat("N", 80)], {
      kinds: ["multi_agent.subagent_notification"],
      provenances: [{ type: "tool", namespace: "multi_agent_v1" }]
    }),
    // Event_msg mirror of UserMessage must NOT double-count.
    { timestamp: "2026-12-08T02:50:02Z", type: "event_msg", payload: { type: "item_completed", thread_id: SESSION_ID, turn_id: TURN_1, item: { type: "UserMessage", content: [{ type: "text", text: repeat("U", 320) }] } } },
    // Request 1 outputs (will become history for Request 2!).
    { timestamp: "2026-12-08T02:51:00Z", type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: repeat("R", 800) }], encrypted_content: repeat("Z", 40000) } },
    { timestamp: "2026-12-08T02:51:01Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "c_patch", name: "apply_patch", input: repeat("F", 389) } },
    { timestamp: "2026-12-08T02:51:01Z", type: "response_item", payload: { type: "function_call", call_id: "c_exec", name: "exec_command", arguments: repeat("C", 188) } },
    { timestamp: "2026-12-08T02:51:01Z", type: "response_item", payload: { type: "function_call", call_id: "c_img", name: "view_image", arguments: repeat("I", 30) } },
    { timestamp: "2026-12-08T02:51:01Z", type: "response_item", payload: { type: "tool_search_call", call_id: "c_ts", arguments: "find" } },
    { timestamp: "2026-12-08T02:51:01Z", type: "response_item", payload: { type: "function_call", call_id: "c_mcp_file", name: "mcp__fs__read_file", arguments: "a" } },
    usageRecord({ responseId: "resp_first", timestamp: "2026-12-08T02:51:02Z", input: 2000, cached: 1500, output: 80 }),
    // Request 1 tool outputs -> committed into Request 2 input!
    { timestamp: "2026-12-08T02:51:03Z", type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c_patch", output: repeat("p", 80) } }, // patch status
    { timestamp: "2026-12-08T02:51:03Z", type: "response_item", payload: { type: "function_call_output", call_id: "c_exec", output: `${repeat("o", 400)} data:image/png;base64,${repeat("Q", 12000)} ` } }, // tool: 402 B (base64 stripped!)
    { timestamp: "2026-12-08T02:51:03Z", type: "response_item", payload: { type: "function_call_output", call_id: "c_img", output: [{ type: "input_image", image_url: `data:image/jpeg;base64,${repeat("J", 30000)}` }] } }, // image: 0 B
    { timestamp: "2026-12-08T02:51:03Z", type: "response_item", payload: { type: "tool_search_output", call_id: "c_ts", tools: [{ name: "x", description: repeat("d", 100) }] } }, // definitions
    { timestamp: "2026-12-08T02:51:03Z", type: "response_item", payload: { type: "function_call_output", call_id: "c_mcp_file", output: repeat("k", 101) } },
    // Duplicate event_msg:item_completed for CommandExecution must NOT double-count.
    { timestamp: "2026-12-08T02:51:04Z", type: "event_msg", payload: { type: "item_completed", thread_id: SESSION_ID, turn_id: TURN_1, item: { type: "CommandExecution", aggregated_output: repeat("o", 8000) } } },
    // Request 2 (MATCHED!) own outputs + mid-stream user steer: MUST ALL BE EXCLUDED from Request 2's input!
    { timestamp: "2026-12-08T02:57:05Z", type: "response_item", payload: { type: "reasoning", encrypted_content: repeat("E", 10000) } },
    messageItem("user", [repeat("L", 4000)], { kinds: ["user.text"], provenances: [{ type: "user" }] }), // mid-stream steering!
    { timestamp: "2026-12-08T02:57:08Z", type: "response_item", payload: { type: "function_call", call_id: "c_final", name: "exec_command", arguments: repeat("X", 4000) } },
    messageItem("assistant", [repeat("A", 4000)], { phase: "final_answer" }),
    usageRecord({ responseId: "resp_target", timestamp: RECEIPT_ISO, input: 3000, cached: 2400, output: 472 }),
    { timestamp: "2026-12-08T02:57:11.234Z", type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 3000, cached_input_tokens: 2400, output_tokens: 472 } } } },
    { timestamp: "2026-12-08T02:57:11.415Z", type: "event_msg", payload: { type: "task_complete", turn_id: TURN_1 } }
  ];
  await writeRollout(rollout, records);
  createStateDb(home, [[SESSION_ID, rollout]]);

  // Verify read-only SQLite works even on a 0444 DB inside a 0555 home dir.
  const dbPath = join(home, "state_5.sqlite");
  let result;
  await chmod(dbPath, 0o444);
  await chmod(home, 0o555);
  try {
    result = await readCodexInputComposition({
      home,
      sessionId: SESSION_ID,
      turnId: TURN_1,
      input: 3000,
      cached: 2400,
      output: 472,
      at: RECEIPT_MS + 183
    });
  } finally {
    await chmod(home, 0o700);
    await chmod(dbPath, 0o600);
    await chmod(decoy, 0o600);
  }
  assertCleanResult(result, 3000);
  assert.equal(result.responseId, "resp_target");
  assert.equal(result.at, RECEIPT_MS);
  // Attribute names and arguments of past calls to dialogue. Only returned
  // text belongs to files or tool outputs. Discard this request's own output.
  const toolDefBytes = Buffer.byteLength(JSON.stringify([{ name: "x", description: repeat("d", 100) }]), "utf8");
  const expectedDefs = Math.ceil((160 + toolDefBytes) / 4);
  const expectedAttributed = 225 + expectedDefs + 60 + 100 + 26 + 141 + 246;
  assert.deepEqual(result.composition, {
    system: 225,
    definitions: expectedDefs,
    skills: 60,
    memory: 100,
    files: 26,
    tool: 141,
    dialogue: 246,
    other: 3000 - expectedAttributed,
    source: "codex"
  });
  // Ensure zero prompt strings, paths, tags, or tool names leak into serialized output.
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /sessions|rollout|apply_patch|exec_command|skills_instructions|data:image|BBBB/);
});

test("supports archived_sessions lookup, moved-to-archived fallback, and rejects path escapes, symlinks and identity mismatches", async t => {
  const home = await temporary(t);
  const outside = await temporary(t);
  const sessionsDir = join(home, "sessions", "2026", "12", "07");
  const archivedDir = join(home, "archived_sessions");
  await mkdir(sessionsDir, { recursive: true });
  await mkdir(archivedDir, { recursive: true });

  const archivedPath = join(archivedDir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  const validRecords = [
    sessionMeta(SESSION_ID, "A".repeat(80)),
    messageItem("user", ["hello world"]),
    usageRecord({ responseId: "resp_arch", input: 100, cached: 0, output: 10 })
  ];
  await writeRollout(archivedPath, validRecords);
  createStateDb(home, [[SESSION_ID, archivedPath]]);

  const query = { home, sessionId: SESSION_ID, turnId: TURN_1, input: 100, cached: 0, output: 10, at: RECEIPT_MS };
  const fromArchived = await readCodexInputComposition(query);
  assertCleanResult(fromArchived, 100);
  assert.equal(fromArchived.responseId, "resp_arch");

  // DB still points to clean in-root sessions path that moved to archived_sessions (ENOENT).
  createStateDb(home, [[SESSION_ID, join(sessionsDir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`)]]);
  const movedArchived = await readCodexInputComposition(query);
  assert.equal(movedArchived?.responseId, "resp_arch");

  // Reject path outside sessions / archived_sessions.
  const outsideFile = join(outside, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  await writeRollout(outsideFile, validRecords);
  createStateDb(home, [[SESSION_ID, outsideFile]]);
  assert.equal(await readCodexInputComposition(query), null);

  // Reject symlink inside sessions pointing outside or to another file.
  const linkPath = join(sessionsDir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  await symlink(outsideFile, linkPath);
  createStateDb(home, [[SESSION_ID, linkPath]]);
  assert.equal(await readCodexInputComposition(query), null);

  // Reject wrong filename identity even when inside sessions.
  const wrongName = join(sessionsDir, `rollout-2026-12-07T17-39-21-${OTHER_SESSION_ID}.jsonl`);
  await writeRollout(wrongName, validRecords);
  createStateDb(home, [[SESSION_ID, wrongName]]);
  assert.equal(await readCodexInputComposition(query), null);

  // Reject line-1 session_meta mismatch (must fail immediately on line 1 even if line 2 is corrupt).
  const mismatchHome = await temporary(t);
  const mDir = join(mismatchHome, "sessions", "2026", "12", "07");
  await mkdir(mDir, { recursive: true });
  const mismatchFile = join(mDir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  await writeRollout(mismatchFile, [sessionMeta(OTHER_SESSION_ID, "x"), "{broken json line 2"]);
  createStateDb(mismatchHome, [[SESSION_ID, mismatchFile]]);
  assert.equal(await readCodexInputComposition({ ...query, home: mismatchHome }), null);

  // Reject symlinked sessions directory escaping home.
  const escapedHome = await temporary(t);
  await symlink(outside, join(escapedHome, "sessions"));
  createStateDb(escapedHome, [[SESSION_ID, join(escapedHome, "sessions", `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`)]]);
  assert.equal(await readCodexInputComposition({ ...query, home: escapedHome }), null);

  // Reject symlinked state_5.sqlite pointing outside home (must not follow symlinked DB).
  const linkDbHome = await temporary(t);
  await mkdir(join(linkDbHome, "sessions"), { recursive: true });
  createStateDb(outside, [[SESSION_ID, outsideFile]]);
  await symlink(join(outside, "state_5.sqlite"), join(linkDbHome, "state_5.sqlite"));
  assert.equal(await readCodexInputComposition({ ...query, home: linkDbHome }), null);
});

test("shell file reads count returned content once, leaving pipelines, status output and call arguments in their own categories", async t => {
  const home = await temporary(t), dir = join(home, "sessions");
  await mkdir(dir);
  const path = join(dir, `rollout-2026-12-07T09-39-21-${SESSION_ID}.jsonl`);
  const name = "functions.exec_command";
  const commands = ["cat 'a file.md'", "sed -n '20,45p' file.js", "head -n 5 -- sample.txt", "tail -20 sample.txt",
    "cat sample.txt | wc -l", "ls -l", "sed -n", "cat", "cat -", "cat x && cat y"];
  const args = commands.map(cmd => JSON.stringify({cmd}));
  const calls = args.map((argumentsText,i) => ({type:"response_item",payload:{type:"function_call",call_id:String(i),name,arguments:argumentsText}}));
  const results = calls.map(({payload}) => ({type:"response_item",payload:{type:"function_call_output",call_id:payload.call_id,output:"abcd".repeat(20)}}));
  await writeRollout(path,[sessionMeta(SESSION_ID,null), ...calls,
    usageRecord({input:100, cached:0, output:10, responseId:"first"}), ...results,
    usageRecord({input:3000, cached:20, output:5, responseId:"last"})]);
  createStateDb(home,[[SESSION_ID,path]]);
  const result = await readCodexInputComposition({home, sessionId:SESSION_ID, turnId:TURN_1, at:RECEIPT_MS, input:3000, cached:20, output:5});
  assertCleanResult(result,3000);
  assert.equal(result.composition.files,4 * 20);
  assert.equal(result.composition.tool,6 * 20);
  assert.equal(result.composition.dialogue,Math.ceil(args.reduce((sum,arg) => sum + Buffer.byteLength(name + arg),0) / 4));
});

test("bounded single-file fallback works without state_5.sqlite for UUIDv7, rejects ambiguity and non-UUIDv7 traversal", async t => {
  const home = await temporary(t);
  // Decode exact UTC date for SESSION_ID (2026-12-07T09:39:21Z).
  const utcDir = join(home, "sessions", "2026", "12", "07");
  await mkdir(utcDir, { recursive: true });
  // Put an unreadable unrelated day folder to ensure no full sessions traversal happens.
  const otherDay = join(home, "sessions", "2025", "01", "01");
  await mkdir(otherDay, { recursive: true });
  await chmod(otherDay, 0o000);
  t.after(() => chmod(otherDay, 0o700).catch(() => {}));

  const target = join(utcDir, `rollout-2026-12-07T09-39-21-${SESSION_ID}.jsonl`);
  const records = [
    sessionMeta(SESSION_ID, "Base".repeat(20)),
    messageItem("user", ["Question".repeat(10)]),
    usageRecord({ responseId: "resp_no_db", input: 200, cached: 100, output: 30 })
  ];
  await writeRollout(target, records);

  const query = { home, sessionId: SESSION_ID, turnId: TURN_1, input: 200, cached: 100, output: 30, at: RECEIPT_MS };
  let direct;
  try {
    direct = await readCodexInputComposition(query);
  } finally {
    await chmod(otherDay, 0o700);
  }
  assertCleanResult(direct, 200);
  assert.equal(direct.responseId, "resp_no_db");

  // Corrupt state_5.sqlite also falls back cleanly to bounded UUIDv7 lookup.
  await writeFile(join(home, "state_5.sqlite"), "not a sqlite database\n", "utf8");
  const withCorruptDb = await readCodexInputComposition(query);
  assert.equal(withCorruptDb?.responseId, "resp_no_db");

  // Duplicate in archived_sessions makes direct lookup ambiguous -> reject.
  const archivedDir = join(home, "archived_sessions");
  await mkdir(archivedDir, { recursive: true });
  await writeRollout(join(archivedDir, `rollout-2026-12-07T09-39-21-${SESSION_ID}.jsonl`), records);
  assert.equal(await readCodexInputComposition(query), null);

  // Direct archived_sessions lookup without state_5.sqlite succeeds when unique.
  const archOnlyHome = await temporary(t);
  const archOnlyDir = join(archOnlyHome, "archived_sessions");
  await mkdir(archOnlyDir, { recursive: true });
  await writeRollout(join(archOnlyDir, `rollout-2026-12-07T09-39-21-${SESSION_ID}.jsonl`), records);
  const archDirect = await readCodexInputComposition({ ...query, home: archOnlyHome });
  assert.equal(archDirect?.responseId, "resp_no_db");

  // Leaf-day fallback handles timezone-shifted timestamp on same UUIDv7 date, and rejects same-day duplicates.
  const leafHome = await temporary(t);
  const leafDay = join(leafHome, "sessions", "2026", "12", "07");
  await mkdir(leafDay, { recursive: true });
  await writeRollout(join(leafDay, `rollout-2026-12-07T23-15-00-${SESSION_ID}.jsonl`), records);
  const leafFound = await readCodexInputComposition({ ...query, home: leafHome });
  assert.equal(leafFound?.responseId, "resp_no_db");
  await writeRollout(join(leafDay, `rollout-2026-12-07T23-16-00-${SESSION_ID}.jsonl`), records);
  assert.equal(await readCodexInputComposition({ ...query, home: leafHome }), null);

  // UUIDv4 without state_5.sqlite cannot be bounded to a single file -> returns null.
  const v4Home = await temporary(t);
  const v4Dir = join(v4Home, "sessions", "2026", "12", "07");
  await mkdir(v4Dir, { recursive: true });
  await writeRollout(join(v4Dir, `rollout-2026-12-07T09-39-21-${UUID_V4_SESSION_ID}.jsonl`), [
    sessionMeta(UUID_V4_SESSION_ID, "Base"),
    usageRecord({ sessionId: UUID_V4_SESSION_ID, threadId: UUID_V4_SESSION_ID, responseId: "resp_v4", input: 200, cached: 100, output: 30 })
  ]);
  assert.equal(await readCodexInputComposition({ ...query, home: v4Home, sessionId: UUID_V4_SESSION_ID }), null);
});

test("explicit compacted replacement_history overrides prior history; opaque compaction downgrades composition while preserving responseId", async t => {
  const home = await temporary(t);
  const dir = join(home, "sessions", "2026", "12", "07");
  await mkdir(dir, { recursive: true });
  const rollout = join(dir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);

  const records = [
    sessionMeta(SESSION_ID, "S".repeat(100)), // system: 100 B -> 25
    { timestamp: "2026-12-08T02:40:00Z", type: "event_msg", payload: { type: "task_started", turn_id: TURN_1 } },
    // Huge pre-compaction tool output that MUST disappear after replacement_history.
    { timestamp: "2026-12-08T02:40:01Z", type: "response_item", payload: { type: "function_call", call_id: "old", name: "exec_command", arguments: "{}" } },
    usageRecord({ responseId: "resp_old", timestamp: "2026-12-08T02:40:02Z", input: 50000, cached: 0, output: 20 }),
    { timestamp: "2026-12-08T02:40:03Z", type: "response_item", payload: { type: "function_call_output", call_id: "old", output: "T".repeat(120000) } },
    // Explicit compaction with replacement_history + redundant message/retained_context + companion ContextCompaction.
    {
      timestamp: "2026-12-08T02:56:00Z",
      type: "compacted",
      payload: {
        message: "Summary that must not be double counted".repeat(100),
        retained_context: { user_messages: [{ text: "R".repeat(10000) }] },
        replacement_history: [
          messageItem("user", ["U".repeat(200)], { kinds: ["user.text"], provenances: [{ type: "user" }] }).payload,
          messageItem("user", ["compaction summary stays in other".repeat(50)], { kinds: ["compaction.summary"], provenances: [{ type: "harness", hook: false }] }).payload
        ]
      }
    },
    { timestamp: "2026-12-08T02:56:01Z", type: "event_msg", payload: { type: "item_completed", thread_id: SESSION_ID, turn_id: TURN_1, item: { type: "ContextCompaction" } } },
    usageRecord({ responseId: "resp_after_explicit", timestamp: RECEIPT_ISO, input: 400, cached: 300, output: 40 }),
    // Turn 2: opaque compaction WITHOUT replacement_history -> conservative downgrade!
    { timestamp: "2026-12-08T02:58:00Z", type: "compacted", payload: { message: "legacy opaque compaction without replacement_history" } },
    messageItem("user", ["N".repeat(200)]),
    usageRecord({ turnId: TURN_2, responseId: "resp_after_opaque", timestamp: "2026-12-08T02:58:10.000Z", input: 500, cached: 200, output: 50 })
  ];
  await writeRollout(rollout, records);
  createStateDb(home, [[SESSION_ID, rollout]]);

  const afterExplicit = await readCodexInputComposition({
    home, sessionId: SESSION_ID, turnId: TURN_1, input: 400, cached: 300, output: 40, at: RECEIPT_MS
  });
  assertCleanResult(afterExplicit, 400);
  assert.equal(afterExplicit.responseId, "resp_after_explicit");
  assert.deepEqual(afterExplicit.composition, {
    system: 25,
    dialogue: 50,
    other: 325,
    source: "codex"
  });

  const afterOpaque = await readCodexInputComposition({
    home, sessionId: SESSION_ID, turnId: TURN_2, input: 500, cached: 200, output: 50, at: Date.parse("2026-12-08T02:58:10.000Z")
  });
  assert.deepEqual(afterOpaque, {
    responseId: "resp_after_opaque",
    at: Date.parse("2026-12-08T02:58:10.000Z"),
    composition: null
  });

  // Empty or malformed replacement_history also downgrades conservatively to composition: null.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "S".repeat(100)),
    { timestamp: "2026-12-08T02:56:00Z", type: "compacted", payload: { replacement_history: [] } },
    usageRecord({ responseId: "resp_empty_rh", timestamp: RECEIPT_ISO, input: 400, cached: 300, output: 40 })
  ]);
  const emptyRh = await readCodexInputComposition({
    home, sessionId: SESSION_ID, turnId: TURN_1, input: 400, cached: 300, output: 40, at: RECEIPT_MS
  });
  assert.deepEqual(emptyRh, { responseId: "resp_empty_rh", at: RECEIPT_MS, composition: null });
});

test("handles rollbacks strictly: rejects rolled-back target turn, preserves untouched earlier turn, degrades post-rollback until replacement_history", async t => {
  const home = await temporary(t);
  const dir = join(home, "sessions", "2026", "12", "07");
  await mkdir(dir, { recursive: true });
  const rollout = join(dir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);

  const t1At = Date.parse("2026-12-08T02:50:00.000Z");
  const t2At = Date.parse("2026-12-08T02:51:00.000Z");
  const t3At = Date.parse("2026-12-08T02:52:00.000Z");

  // Case 1: T1 -> T2 -> rollback(1) -> T3.
  // T1 survived untouched; T2 was rolled back (null); T3 ran after uncompensated rollback ({ responseId, at, composition: null }).
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(80)),
    { timestamp: "2026-12-08T02:49:50Z", type: "event_msg", payload: { type: "task_started", turn_id: TURN_1 } },
    messageItem("user", ["U".repeat(80)]),
    usageRecord({ turnId: TURN_1, responseId: "resp_t1", timestamp: "2026-12-08T02:50:00.000Z", input: 100, cached: 0, output: 10 }),
    { timestamp: "2026-12-08T02:50:01Z", type: "event_msg", payload: { type: "task_complete", turn_id: TURN_1 } },
    { timestamp: "2026-12-08T02:50:50Z", type: "event_msg", payload: { type: "task_started", turn_id: TURN_2 } },
    messageItem("user", ["V".repeat(80)]),
    usageRecord({ turnId: TURN_2, responseId: "resp_t2", timestamp: "2026-12-08T02:51:00.000Z", input: 200, cached: 80, output: 20 }),
    { timestamp: "2026-12-08T02:51:01Z", type: "event_msg", payload: { type: "task_complete", turn_id: TURN_2 } },
    { timestamp: "2026-12-08T02:51:10Z", type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
    { timestamp: "2026-12-08T02:51:50Z", type: "event_msg", payload: { type: "task_started", turn_id: TURN_3 } },
    messageItem("user", ["W".repeat(80)]),
    usageRecord({ turnId: TURN_3, responseId: "resp_t3", timestamp: "2026-12-08T02:52:00.000Z", input: 180, cached: 80, output: 15 })
  ]);
  createStateDb(home, [[SESSION_ID, rollout]]);

  const r1 = await readCodexInputComposition({ home, sessionId: SESSION_ID, turnId: TURN_1, input: 100, cached: 0, output: 10, at: t1At });
  assertCleanResult(r1, 100);
  assert.equal(r1.responseId, "resp_t1");
  assert.deepEqual(r1.composition, { system: 20, dialogue: 20, other: 60, source: "codex" });

  const r2 = await readCodexInputComposition({ home, sessionId: SESSION_ID, turnId: TURN_2, input: 200, cached: 80, output: 20, at: t2At });
  assert.equal(r2, null);

  const r3 = await readCodexInputComposition({ home, sessionId: SESSION_ID, turnId: TURN_3, input: 180, cached: 80, output: 15, at: t3At });
  assert.deepEqual(r3, { responseId: "resp_t3", at: t3At, composition: null });

  // Case 2: Rollback followed by explicit compacted.replacement_history restores verified history for T3.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(80)),
    usageRecord({ turnId: TURN_1, responseId: "resp_t1", timestamp: "2026-12-08T02:50:00.000Z", input: 100, cached: 0, output: 10 }),
    { timestamp: "2026-12-08T02:51:00Z", type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
    {
      timestamp: "2026-12-08T02:51:30Z",
      type: "compacted",
      payload: { replacement_history: [messageItem("user", ["W".repeat(80)]).payload] }
    },
    usageRecord({ turnId: TURN_3, responseId: "resp_t3_clean", timestamp: "2026-12-08T02:52:00.000Z", input: 180, cached: 80, output: 15 })
  ]);
  const r3Clean = await readCodexInputComposition({ home, sessionId: SESSION_ID, turnId: TURN_3, input: 180, cached: 80, output: 15, at: t3At });
  assertCleanResult(r3Clean, 180);
  assert.deepEqual(r3Clean.composition, { system: 20, dialogue: 20, other: 140, source: "codex" });

  // Case 3: Chained rollbacks reaching T1 reject T1 -> null.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(80)),
    usageRecord({ turnId: TURN_1, responseId: "resp_t1", timestamp: "2026-12-08T02:50:00.000Z", input: 100, cached: 0, output: 10 }),
    usageRecord({ turnId: TURN_2, responseId: "resp_t2", timestamp: "2026-12-08T02:51:00.000Z", input: 200, cached: 80, output: 20 }),
    { timestamp: "2026-12-08T02:51:10Z", type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
    usageRecord({ turnId: TURN_3, responseId: "resp_t3", timestamp: "2026-12-08T02:52:00.000Z", input: 180, cached: 80, output: 15 }),
    { timestamp: "2026-12-08T02:52:10Z", type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 2 } }
  ]);
  assert.equal(await readCodexInputComposition({ home, sessionId: SESSION_ID, turnId: TURN_1, input: 100, cached: 0, output: 10, at: t1At }), null);
});

test("rejects guessing from token_count, turn totals, stream mixing, duplicates, date drift, and malformed JSON", async t => {
  const home = await temporary(t);
  const dir = join(home, "sessions", "2026", "12", "07");
  await mkdir(dir, { recursive: true });
  const rollout = join(dir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  createStateDb(home, [[SESSION_ID, rollout]]);
  const query = { home, sessionId: SESSION_ID, turnId: TURN_1, input: 500, cached: 400, output: 50, at: RECEIPT_MS };

  // 1. Legacy token_count without token_usage_record -> reject (no guessing).
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    { timestamp: RECEIPT_ISO, type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 50 } } } }
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  // 2. Match against turn_token_usage instead of single-request usage -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 250, cached: 400, output: 25, turnInput: 500, turnOutput: 50 })
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  // 3. Stream mixing in token_usage_record or event_msg -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_ok" }),
    usageRecord({ sessionId: OTHER_SESSION_ID, threadId: OTHER_SESSION_ID, turnId: TURN_2, input: 600, cached: 400, output: 50, responseId: "resp_foreign" })
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    { timestamp: RECEIPT_ISO, type: "event_msg", payload: { type: "item_completed", thread_id: OTHER_SESSION_ID, turn_id: TURN_2 } },
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_ok" })
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  // 4. Duplicate matching token_usage_record -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_dup_1" }),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_dup_2" })
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  // 5. Duplicate response_id across records -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_same" }),
    usageRecord({ input: 700, cached: 400, output: 60, responseId: "resp_same" })
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  // 6. Interleaved / non-contiguous turn_id -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ turnId: TURN_1, input: 500, cached: 400, output: 50, responseId: "resp_a" }),
    usageRecord({ turnId: TURN_2, input: 600, cached: 400, output: 50, responseId: "resp_b" }),
    usageRecord({ turnId: TURN_1, input: 700, cached: 400, output: 50, responseId: "resp_c" })
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  // 7. Date / timestamp drift (> 5 minutes) -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_time" })
  ]);
  assert.equal(await readCodexInputComposition({ ...query, at: RECEIPT_MS + 6 * 60 * 1000 }), null);
  assert.equal(await readCodexInputComposition({ ...query, at: RECEIPT_MS - 24 * 60 * 60 * 1000 }), null);

  // 8. Missing cached/output in query is allowed when unique, but still rejects if usage lacks expected cached=0.
  const withoutOptional = await readCodexInputComposition({ home, sessionId: SESSION_ID, turnId: TURN_1, input: 500, cached: null, output: null, at: RECEIPT_MS });
  assert.equal(withoutOptional?.responseId, "resp_time");

  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: undefined, output: 50, responseId: "resp_no_cache" })
  ]);
  assert.equal(await readCodexInputComposition({ ...query, cached: 0 }), null);

  // 9. Malformed JSON line or concatenated second session_meta -> reject.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_ok" }),
    "{\"truncated\":"
  ]);
  assert.equal(await readCodexInputComposition(query), null);

  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, "B".repeat(40)),
    usageRecord({ input: 500, cached: 400, output: 50, responseId: "resp_ok" }),
    sessionMeta(SESSION_ID, "B".repeat(40))
  ]);
  assert.equal(await readCodexInputComposition(query), null);
});

test("calibrates over-estimates to known input cap, returns responseId with composition:null when no attributable text exists, and classifies fallback headers", async t => {
  const home = await temporary(t);
  const dir = join(home, "sessions", "2026", "12", "07");
  await mkdir(dir, { recursive: true });
  const rollout = join(dir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);
  createStateDb(home, [[SESSION_ID, rollout]]);

  // 1. Over-estimated text (> input) calibrates proportionally to exact input with other === 0,
  // using fallback header/tag detection without metadata passthrough.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, null),
    messageItem("developer", ["## Memory\n" + "m".repeat(400)]), // memory
    messageItem("developer", ["<skills_instructions>" + "s".repeat(400) + "</skills_instructions>"]), // skills
    messageItem("developer", ["<tools>" + "d".repeat(400) + "</tools>"]), // definitions
    messageItem("user", ["# AGENTS.md instructions for /repo\n" + "a".repeat(400)]), // memory
    messageItem("user", ["<environment_context>" + "e".repeat(240) + "</environment_context>"]), // system
    messageItem("user", ["plain dialogue " + "u".repeat(400)]), // dialogue
    messageItem("unknown_role", ["x".repeat(4000)]), // unknown role stays unattributed
    usageRecord({ responseId: "resp_cap", input: 100, cached: 50, output: 10 })
  ]);
  const capped = await readCodexInputComposition({
    home, sessionId: SESSION_ID, turnId: TURN_1, input: 100, cached: 50, output: 10, at: RECEIPT_MS
  });
  assertCleanResult(capped, 100);
  assert.equal(capped.responseId, "resp_cap");
  assert.equal(capped.composition.other, 0);
  assert.ok(capped.composition.system > 0);
  assert.ok(capped.composition.memory > 0);
  assert.ok(capped.composition.skills > 0);
  assert.ok(capped.composition.definitions > 0);
  assert.ok(capped.composition.dialogue > 0);

  // 2. Image-only request (no attributable text) still returns verified responseId with composition: null for Magpie.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, null),
    messageItem("user", [{ type: "input_image", image_url: `data:image/png;base64,${"A".repeat(40000)}` }]),
    usageRecord({ responseId: "resp_img_only", input: 1200, cached: 0, output: 40 })
  ]);
  const imageOnly = await readCodexInputComposition({
    home, sessionId: SESSION_ID, turnId: TURN_1, input: 1200, cached: 0, output: 40, at: RECEIPT_MS
  });
  assert.deepEqual(imageOnly, { responseId: "resp_img_only", at: RECEIPT_MS, composition: null });

  // 3. CJK text uses UTF-8 byte estimation (3 bytes/char -> 0.75 tokens/char) without inflating unknown `other`.
  await writeRollout(rollout, [
    sessionMeta(SESSION_ID, null),
    messageItem("user", ["中文对话".repeat(20)]), // 80 CJK chars = 240 UTF-8 bytes -> 60 tokens
    usageRecord({ responseId: "resp_cjk", input: 200, cached: 100, output: 20 })
  ]);
  const cjk = await readCodexInputComposition({
    home, sessionId: SESSION_ID, turnId: TURN_1, input: 200, cached: 100, output: 20, at: RECEIPT_MS
  });
  assertCleanResult(cjk, 200);
  assert.deepEqual(cjk.composition, { dialogue: 60, other: 140, source: "codex" });
});

test("honors AbortSignal before start and mid-stream on large JSONL files", async t => {
  const home = await temporary(t);
  const dir = join(home, "sessions", "2026", "12", "07");
  await mkdir(dir, { recursive: true });
  const rollout = join(dir, `rollout-2026-12-07T17-39-21-${SESSION_ID}.jsonl`);

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    readCodexInputComposition(
      { home, sessionId: SESSION_ID, turnId: TURN_1, input: 100, cached: 0, output: 10, at: RECEIPT_MS },
      preAborted.signal
    ),
    { name: "AbortError" }
  );

  // Create a ~4 MB JSONL (>60 chunks) and abort immediately on next tick while streaming.
  const lines = [JSON.stringify(sessionMeta(SESSION_ID, "B".repeat(100)))];
  const filler = JSON.stringify(messageItem("user", ["x".repeat(4096)]));
  for (let i = 0; i < 1000; i++) lines.push(filler);
  lines.push(JSON.stringify(usageRecord({ responseId: "resp_big", input: 999999, cached: 0, output: 10 })));
  await writeFile(rollout, lines.join("\n") + "\n", "utf8");
  createStateDb(home, [[SESSION_ID, rollout]]);

  const controller = new AbortController();
  const promise = readCodexInputComposition(
    { home, sessionId: SESSION_ID, turnId: TURN_1, input: 999999, cached: 0, output: 10, at: RECEIPT_MS },
    controller.signal
  );
  setImmediate(() => controller.abort());
  await assert.rejects(promise, { name: "AbortError" });
});
