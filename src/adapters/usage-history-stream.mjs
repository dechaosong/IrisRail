import { collaborationInbox, collaborationRecord } from "./collaboration-history.mjs";

// Stream-project a T3 v2 full thread snapshot JSON into the minimal usage and
// compaction fields needed for statistics, skipping message, command, diff and
// reasoning bodies without allocating strings for them.
export const defaultHistoryByteLimit = 128 * 1024 * 1024;
export const defaultHistoryRecordLimit = 200000;

const maxKeyRawChars = 128;
const maxScalarRawChars = 65536;
const maxSkipDepth = 4096;
const maxModelsPerTurn = 64;

const usageSchemas = {
  root: {
    snapshotSequence: "scalar",
    environmentId: "scalar",
    historyCursor: "scalar",
    hasMoreHistory: "scalar",
    projection: { kind: "object", schema: "projection" }
  },
  projection: {
    thread: { kind: "object", schema: "thread" },
    runs: { kind: "array", item: { kind: "object", schema: "run" } },
    attempts: { kind: "array", item: { kind: "object", schema: "attempt" } },
    nodes: { kind: "array", item: { kind: "object", schema: "node" } },
    providerThreads: { kind: "array", item: { kind: "object", schema: "providerThread" } },
    providerTurns: { kind: "array", item: { kind: "object", schema: "providerTurn" } },
    turnItems: { kind: "array", item: { kind: "object", schema: "turnItem" } },
    visibleTurnItems: { kind: "array", item: { kind: "object", schema: "visibleTurnItem" } }
  },
  thread: { id: "scalar", lineage: { kind:"object", schema:"lineage" } },
  lineage: { relationshipToParent:"scalar" },
  run: {
    id: "scalar",
    threadId: "scalar",
    ordinal: "scalar",
    startedAt: "scalar",
    providerThreadId: "scalar",
    modelSelection: { kind: "object", schema: "modelSelection" }
  },
  modelSelection: { model: "scalar" },
  attempt: {
    id: "scalar",
    runId: "scalar",
    providerThreadId: "scalar",
    providerTurnId: "scalar",
    startedAt: "scalar",
    completedAt: "scalar"
  },
  node: { id: "scalar", threadId: "scalar", runId: "scalar", kind:"scalar", providerThreadId:"scalar", providerTurnId:"scalar" },
  nativeRef: { driver: "scalar", nativeId: "scalar", strength: "scalar" },
  providerThread: {
    id: "scalar",
    appThreadId: "scalar",
    driver: "scalar",
    providerInstanceId: "scalar",
    nativeThreadRef: { kind: "object", schema: "nativeRef" }
  },
  providerTurn: {
    id: "scalar",
    nodeId: "scalar",
    runId: "scalar",
    runAttemptId: "scalar",
    providerThreadId: "scalar",
    ordinal: "scalar",
    status: "scalar",
    model: "scalar",
    startedAt: "scalar",
    completedAt: "scalar",
    promptDropped: "scalar",
    nativeThreadRef: { kind: "object", schema: "nativeRef" },
    nativeTurnRef: { kind: "object", schema: "nativeRef" },
    turnTokenUsage: { kind: "object", schema: "turnTokenUsage" }
  },
  turnTokenUsage: {
    usageScope: "scalar",
    usageStatus: "scalar",
    inputTokens: "scalar",
    outputTokens: "scalar",
    cachedInputTokens: "scalar",
    cacheCreationTokens: "scalar",
    localCommand: "scalar",
    models: { kind: "array", item: "scalar" }
  },
  turnItem: {
    id: "scalar",
    threadId: "scalar",
    type: "scalar",
    status: "scalar",
    providerThreadId: "scalar",
    providerTurnId: "scalar",
    runId: "scalar",
    completedAt: "scalar",
    updatedAt: "scalar",
    beforeTokenCount: "scalar",
    afterTokenCount: "scalar"
  },
  visibleTurnItem: {
    visibility: "scalar",
    sourceThreadId: "scalar",
    item: { kind: "object", schema: "turnItem" }
  }
};

// These consumers join the same receipts differently. Preserve their ownership and
// timeline checks without materializing message, command, diff or reasoning bodies.
const receiptSchemas = {
  ...usageSchemas,
  run: { ...usageSchemas.run, status: "scalar", completedAt: "scalar" },
  turnItem: { ...usageSchemas.turnItem, phase: "scalar", delivery: "scalar", streaming: "scalar", messageId: "scalar" }
};
const collaborationSchemas = {
  root: usageSchemas.root, thread: { id: "scalar" },
  projection: { thread: usageSchemas.projection.thread, subagents: { kind: "array", item: { kind: "object", schema: "job" } } },
  job: { id: "scalar", runId: "scalar", threadId: "scalar", result: "scalar", resultOmitted: "scalar" }
};
// Read messages only for an explicitly opened log. The regular receipts and
// metrics paths still skip message bodies, as do all paths for tool output.
const recordSchemas = {
  ...collaborationSchemas,
  projection: { ...collaborationSchemas.projection, runs: usageSchemas.projection.runs,
    messages: { kind: "array", item: { kind: "object", schema: "message" } },
    visibleTurnItems: usageSchemas.projection.visibleTurnItems },
  run: { id: "scalar", threadId: "scalar", ordinal: "scalar", startedAt: "scalar", completedAt: "scalar", status: "scalar" },
  job: { ...collaborationSchemas.job, childThreadId: "scalar", title: "scalar", status: "scalar", origin: "scalar",
    model: "scalar", modelSelection: usageSchemas.run.modelSelection, providerInstanceId: "scalar", executedModel: "scalar",
    startedAt: "scalar", completedAt: "scalar" },
  modelSelection: usageSchemas.modelSelection,
  visibleTurnItem: usageSchemas.visibleTurnItem,
  turnItem: { messageId: "scalar", type: "scalar", phase: "scalar", streaming: "scalar" },
  message: { threadId: "scalar", id: "scalar", runId: "scalar", role: "scalar", streaming: "scalar", text: "scalar",
    delegatedCompletion: { kind: "object", schema: "completion" } },
  completion: { parentRunId: "scalar", taskIds: { kind: "array", item: "scalar" } }
};
const inboxSchemas = {
  root: usageSchemas.root,
  projection: { thread: usageSchemas.projection.thread, runs: usageSchemas.projection.runs, messages: recordSchemas.projection.messages },
  thread: { id: "scalar", forkedFrom: { kind: "object", schema: "fork" } },
  fork: { type: "scalar", nodeId: "scalar" },
  run: { id: "scalar", threadId: "scalar", delegatedTaskId: "scalar", userMessageId: "scalar", ordinal: "scalar", status: "scalar" },
  message: { threadId: "scalar", id: "scalar", runId: "scalar", role: "scalar", streaming: "scalar", text: "scalar",
    senderThreadId: "scalar", linkedSender: { kind: "object", schema: "linked" }, createdAt: "scalar" },
  linked: {}
};

const isSpace = c => c === 32 || c === 9 || c === 10 || c === 13;
const isDelim = c => isSpace(c) || c === 44 || c === 125 || c === 93;
const isPrimStart = c => c === 45 || (c >= 48 && c <= 57) || c === 116 || c === 102 || c === 110;
const isPrimChar = c =>
  (c >= 48 && c <= 57) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90) ||
  c === 43 || c === 45 || c === 46;

export function clampHistoryLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback;
}

function createUsageSnapshotParser(ref, maxRecords, summary) {
  const schemas = summary === "collaboration-inbox" ? inboxSchemas : summary === "collaboration-record" ? recordSchemas :
    summary === "collaboration" ? collaborationSchemas : summary ? receiptSchemas : usageSchemas;
  const root = {}, stack = [], skipOpen = [];
  let done = false, strMode = null, strEscaped = false, strBuf = "", strOverflow = false;
  let primMode = null, primBuf = "", retainedRecords = 0, limitReason = null;

  function valueFinished() {
    const frame = stack.at(-1);
    if (frame) frame.expect = "comma_or_end";
  }

  function assignScalar(value) {
    const frame = stack.at(-1);
    if (frame.kind === "object") {
      if (frame.key != null && Object.hasOwn(schemas[frame.schema], frame.key)) {
        const spec = schemas[frame.schema][frame.key];
        if (spec === "scalar" || value === null) frame.target[frame.key] = value;
      }
      frame.expect = "comma_or_end";
    } else {
      if (typeof value === "string" && frame.target.length < maxModelsPerTurn) frame.target.push(value);
      frame.expect = "comma_or_end";
    }
  }

  function keepElement(name, item) {
    if (summary) {
      if (name === "turnItems") return !!item.providerTurnId && !!item.runId;
      if (name === "visibleTurnItems") return (summary === "reply-usage" || summary === "collaboration-record") &&
        item.visibility === "local" && item.item?.type === "assistant_message";
      if (name === "messages") return item.threadId === ref.threadId && !!item.runId &&
        (summary === "collaboration-inbox" ? item.role === "user" && !!item.senderThreadId && !item.linkedSender :
          item.role === "assistant" || !!item.delegatedCompletion);
      if (name === "subagents") return item.threadId === ref.threadId && !!item.id && !!item.runId;
      return name !== "providerThreads";
    }
    if (name === "turnItems") return item.type === "compaction" && item.status === "completed";
    if (name === "visibleTurnItems") {
      return item.visibility === "local" && item.item?.type === "compaction" &&
        item.item.status === "completed" && (!ref?.threadId || item.sourceThreadId === ref.threadId);
    }
    if (name === "providerThreads") return Boolean(item.id && (!ref?.threadId || !item.appThreadId || item.appThreadId === ref.threadId));
    if (name === "nodes") return Boolean(item.id && (item.runId || (item.kind === "root_turn" && item.providerTurnId)) &&
      (!ref?.threadId || item.threadId === ref.threadId));
    return true;
  }

  function closeFrame() {
    const closed = stack.pop();
    if (!stack.length) { done = true; return; }
    const parent = stack.at(-1);
    if (parent.kind === "object") {
      if (closed.kind === "object" && closed.parentKey != null && closed.parentKey !== "projection") {
        parent.target[closed.parentKey] = closed.target;
      }
      parent.expect = "comma_or_end";
      return;
    }
    if (closed.kind === "object" && keepElement(parent.name, closed.target)) {
      if (++retainedRecords > maxRecords) { limitReason = "max_records"; return; }
      parent.target.push(closed.target);
    }
    parent.expect = "comma_or_end";
  }

  function write(text) {
    let i = 0;
    const len = text.length;
    while (i < len && !limitReason) {
      if (strMode !== null) {
        if (strMode === "skip") {
          while (i < len) {
            const c = text.charCodeAt(i++);
            if (strEscaped) { strEscaped = false; continue; }
            if (c === 92) { strEscaped = true; continue; }
            if (c === 34) {
              strMode = null;
              if (!skipOpen.length) valueFinished();
              break;
            }
          }
          continue;
        }
        const limit = strMode === "key" ? maxKeyRawChars :
          stack.at(-1)?.schema === "job" && stack.at(-1).key === "result" ? Infinity : maxScalarRawChars;
        const start = i;
        let closed = false;
        while (i < len) {
          const c = text.charCodeAt(i++);
          if (strEscaped) { strEscaped = false; continue; }
          if (c === 92) { strEscaped = true; continue; }
          if (c === 34) { closed = true; break; }
        }
        if (!strOverflow) {
          const end = closed ? i - 1 : i;
          if (strBuf.length + (end - start) > limit) { strOverflow = true; strBuf = ""; }
          else if (end > start) strBuf += text.slice(start, end);
        }
        if (closed) {
          const mode = strMode, raw = strBuf, overflow = strOverflow;
          strMode = null; strBuf = ""; strOverflow = false;
          if (mode === "key") {
            const frame = stack.at(-1);
            frame.key = overflow ? null : JSON.parse(raw + '"');
            frame.expect = "colon";
          } else {
            const frame = stack.at(-1);
            const fallback = frame.kind === "object" && frame.schema === "root" && frame.key === "historyCursor" ? "overflow" : null;
            assignScalar(overflow ? fallback : JSON.parse(raw + '"'));
          }
        }
        continue;
      }
      if (skipOpen.length) {
        while (i < len) {
          const c = text.charCodeAt(i++);
          if (c === 34) { strMode = "skip"; strEscaped = false; break; }
          if (c === 123) {
            if (skipOpen.length >= maxSkipDepth) throw new SyntaxError("JSON nesting too deep");
            skipOpen.push(125);
          } else if (c === 91) {
            if (skipOpen.length >= maxSkipDepth) throw new SyntaxError("JSON nesting too deep");
            skipOpen.push(93);
          } else if (c === 125 || c === 93) {
            if (skipOpen.pop() !== c) throw new SyntaxError("Mismatched JSON bracket");
            if (!skipOpen.length) { valueFinished(); break; }
          }
        }
        continue;
      }
      if (primMode !== null) {
        const start = i;
        let ended = false;
        while (i < len) {
          const c = text.charCodeAt(i);
          if (isDelim(c)) { ended = true; break; }
          if (!isPrimChar(c)) throw new SyntaxError("Unexpected character in JSON primitive");
          i++;
        }
        if (primMode === "capture") {
          if (primBuf.length + (i - start) > 64) throw new SyntaxError("Invalid JSON primitive");
          primBuf += text.slice(start, i);
        }
        if (ended) {
          const mode = primMode, raw = primBuf;
          primMode = null; primBuf = "";
          if (mode === "capture") assignScalar(JSON.parse(raw));
          else valueFinished();
        }
        continue;
      }
      while (i < len && isSpace(text.charCodeAt(i))) i++;
      if (i >= len) break;
      const c = text.charCodeAt(i);
      if (done) throw new SyntaxError("Unexpected token after JSON root");
      if (!stack.length) {
        if (c !== 123) throw new SyntaxError("Expected JSON object");
        i++;
        stack.push({ kind: "object", schema: "root", expect: "key_or_end", key: null, target: root });
        continue;
      }
      const frame = stack.at(-1);
      if (frame.kind === "object") {
        if (frame.expect === "key_or_end") {
          if (c === 125) { i++; closeFrame(); continue; }
          if (c === 34) { i++; strMode = "key"; strEscaped = false; strBuf = '"'; strOverflow = false; continue; }
          throw new SyntaxError("Expected JSON object key");
        }
        if (frame.expect === "key") {
          if (c === 34) { i++; strMode = "key"; strEscaped = false; strBuf = '"'; strOverflow = false; continue; }
          throw new SyntaxError("Expected JSON object key");
        }
        if (frame.expect === "colon") {
          if (c === 58) { i++; frame.expect = "value"; continue; }
          throw new SyntaxError("Expected colon");
        }
        if (frame.expect === "comma_or_end") {
          if (c === 44) { i++; frame.key = null; frame.expect = "key"; continue; }
          if (c === 125) { i++; closeFrame(); continue; }
          throw new SyntaxError("Expected comma or closing brace");
        }
        const spec = frame.key != null && Object.hasOwn(schemas[frame.schema], frame.key) ? schemas[frame.schema][frame.key] : null;
        if (!spec) {
          if (c === 123) { i++; skipOpen.push(125); }
          else if (c === 91) { i++; skipOpen.push(93); }
          else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
          else if (isPrimStart(c)) { primMode = "skip"; }
          else throw new SyntaxError("Unexpected JSON value");
          continue;
        }
        if (spec === "scalar") {
          if (c === 34) { i++; strMode = "value"; strEscaped = false; strBuf = '"'; strOverflow = false; }
          else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 123) { i++; skipOpen.push(125); }
          else if (c === 91) { i++; skipOpen.push(93); }
          else throw new SyntaxError("Unexpected JSON scalar");
          continue;
        }
        if (spec.kind === "object") {
          if (c === 123) {
            i++;
            const target = {};
            if (frame.key === "projection") frame.target.projection = target;
            stack.push({ kind: "object", schema: spec.schema, expect: "key_or_end", key: null, target, parentKey: frame.key });
          } else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
          else if (c === 91) { i++; skipOpen.push(93); }
          else throw new SyntaxError("Unexpected JSON object value");
          continue;
        }
        if (spec.kind === "array") {
          if (c === 91) {
            i++;
            const target = [];
            frame.target[frame.key] = target;
            stack.push({ kind: "array", name: frame.key, item: spec.item, expect: "value_or_end", target });
          } else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
          else if (c === 123) { i++; skipOpen.push(125); }
          else throw new SyntaxError("Unexpected JSON array value");
          continue;
        }
      } else {
        if (frame.expect === "comma_or_end") {
          if (c === 44) { i++; frame.expect = "value"; continue; }
          if (c === 93) { i++; closeFrame(); continue; }
          throw new SyntaxError("Expected comma or closing bracket");
        }
        if (frame.expect === "value_or_end" && c === 93) { i++; closeFrame(); continue; }
        const spec = frame.item;
        if (spec === "scalar") {
          if (c === 34) { i++; strMode = "value"; strEscaped = false; strBuf = '"'; strOverflow = false; }
          else if (isPrimStart(c)) { primMode = "capture"; primBuf = ""; }
          else if (c === 123) { i++; skipOpen.push(125); }
          else if (c === 91) { i++; skipOpen.push(93); }
          else throw new SyntaxError("Unexpected JSON array scalar");
          continue;
        }
        if (c === 123) {
          i++;
          stack.push({ kind: "object", schema: spec.schema, expect: "key_or_end", key: null, target: {}, parentKey: null });
        } else if (c === 91) { i++; skipOpen.push(93); }
        else if (c === 34) { i++; strMode = "skip"; strEscaped = false; }
        else if (isPrimStart(c)) { primMode = "skip"; }
        else throw new SyntaxError("Unexpected JSON array item");
      }
    }
  }

  return {
    write,
    get limitReason() { return limitReason; },
    finish() {
      if (!done || stack.length || skipOpen.length || strMode !== null || primMode !== null) {
        throw new SyntaxError("Unexpected end of JSON input");
      }
      return root;
    },
    capped(reason) {
      const projection = root.projection;
      if (!ref?.threadId || projection?.thread?.id !== ref.threadId) return null;
      if (ref.environmentId && root.environmentId && root.environmentId !== ref.environmentId) return null;
      projection.runs ??= [];
      projection.attempts ??= [];
      projection.nodes ??= [];
      projection.providerTurns ??= [];
      projection.turnItems ??= [];
      projection.visibleTurnItems ??= [];
      return { ...root, truncated: true, limitReason: reason, hasMoreHistory: true };
    }
  };
}

export function streamUsageHistorySnapshot(response, ref, options = {}, signal) {
  const maxBytes = clampHistoryLimit(options.maxBytes, defaultHistoryByteLimit);
  const maxRecords = clampHistoryLimit(options.maxRecords, defaultHistoryRecordLimit);
  return streamProjection(response, ref, signal, maxBytes, maxRecords);
}

export function streamHistorySummary(response, ref, summary, signal) {
  if (summary === "collaboration-inbox" || summary === "collaboration-record") {
    const project = summary === "collaboration-inbox" ? collaborationInbox : collaborationRecord;
    return streamProjection(response, ref, signal, Infinity, Infinity, summary).then(snapshot => project(snapshot, ref));
  }
  // Replaces an unbounded response.json() read. A partial receipt cannot certify totals.
  if (!["reply-usage", "throughput", "collaboration"].includes(summary)) throw Error("invalid_history_summary");
  return streamProjection(response, ref, signal, Infinity, Infinity, summary);
}

async function streamProjection(response, ref, signal, maxBytes, maxRecords, summary) {
  signal?.throwIfAborted();
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parser = createUsageSnapshotParser(ref, maxRecords, summary);
  let bytesRead = 0, limitReason = null, streamEnded = false;
  const onAbort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) { streamEnded = true; break; }
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (bytesRead + chunk.byteLength > maxBytes) {
        const remaining = maxBytes - bytesRead;
        if (remaining > 0) {
          const text = decoder.decode(chunk.subarray(0, remaining), { stream: true });
          if (text) parser.write(text);
        }
        bytesRead = maxBytes;
        limitReason = parser.limitReason ?? "max_bytes";
        break;
      }
      bytesRead += chunk.byteLength;
      const text = decoder.decode(chunk, { stream: true });
      if (text) parser.write(text);
      if (parser.limitReason) { limitReason = parser.limitReason; break; }
    }
    signal?.throwIfAborted();
    if (limitReason) return parser.capped(limitReason);
    const tail = decoder.decode();
    if (tail) parser.write(tail);
    if (parser.limitReason) return parser.capped(parser.limitReason);
    return parser.finish();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!streamEnded) await reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
}
