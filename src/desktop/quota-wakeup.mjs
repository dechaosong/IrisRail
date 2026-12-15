import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const windows = ["week", "five"];
const pools = ["gemini", "claude-gpt"];
const duration = { week: 7 * 86400000, five: 5 * 3600000 };
const poll = 300000, settle = 60000, jitter = 5000;
const hash = (...fields) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const unavailable = () => new Error("当前账号或模型池无法安全激活");

// The link lookup omits deleted threads but includes archived ones. A failed
// lookup is not evidence of deletion. Only IDs from the activation ledger enter here.
async function reusableThread(request, id, projectId, instanceId, signal) {
  if (!id) return false;
  const links = await request("orchestration.getThreadLinkMetadata", { threadIds: [id] }, signal);
  if (!links || typeof links !== "object" || Array.isArray(links)) throw unavailable();
  if (!Object.hasOwn(links, id)) {
    if (Object.keys(links).length) throw unavailable();
    return false;
  }
  const { thread, runs, runtimeRequests } = await request("orchestration.getThreadProjection",
    { threadId: id, fields: ["runs", "runtimeRequests"] }, signal);
  if (thread?.id !== id || !Array.isArray(runs) || !Array.isArray(runtimeRequests) ||
      !thread.projectId || !thread.providerInstanceId || !thread.modelSelection?.instanceId ||
      !Object.hasOwn(thread, "archivedAt") || !Object.hasOwn(thread, "deletedAt")) throw unavailable();
  if (thread.archivedAt || thread.deletedAt || thread.projectId !== projectId ||
      thread.modelSelection.instanceId !== instanceId || thread.providerInstanceId !== instanceId) return false;
  if (thread.runtimeMode !== "approval-required" || thread.interactionMode !== "default" ||
      runtimeRequests.some(request => request.status === "pending") ||
      runs.some(run => !["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(run.status))) throw unavailable();
  return true;
}

export async function launchQuotaThread(request, { instanceId, model, effortId, pool, windows: due, previousThreadId }, signal, verifyLogin) {
  const labels = windows.filter(key => due.includes(key)).map(key => key === "week" ? "7d" : "5h");
  if (!labels.length || !pools.includes(pool)) throw unavailable();
  const { projectId } = await request("projects.ensureScratch", {}, signal);
  if (!projectId) throw unavailable();
  const reuse = await reusableThread(request, previousThreadId, projectId, instanceId, signal);
  await verifyLogin();
  signal.throwIfAborted();
  const threadId = reuse ? previousThreadId : randomUUID(), messageId = randomUUID();
  const modelSelection = { instanceId, model, ...(effortId && { options: [{ id: effortId, value: "low" }] }) };
  const message = { messageId, text: `IrisRail quota window check (${labels.join(" + ")}). Reply with exactly OK. Do not use any tools.`, attachments: [] };
  if (reuse) {
    const receipt = await request("orchestration.dispatchCommand", { type: "message.dispatch", commandId: randomUUID(), createdBy: "user", creationSource: "web",
      threadId, ...message, modelSelection, dispatchMode: { type: "start_immediately" } }, signal);
    if (!Number.isSafeInteger(receipt?.sequence) || receipt.sequence < 0) throw unavailable();
    const projection = await request("orchestration.getThreadProjection", { threadId, fields: ["runs"] }, signal);
    if (projection?.thread?.id !== threadId || !projection.runs?.some(run => run.threadId === threadId &&
        run.userMessageId === messageId && run.modelSelection?.instanceId === instanceId && run.modelSelection.model === model)) throw unavailable();
    return { threadId };
  }
  const result = await request("orchestration.launchThread", { commandId: randomUUID(), threadId, projectId,
    title: `额度窗口激活 / Quota activation · ${pool === "gemini" ? "Gemini" : "Claude / GPT"}`,
    generateTitle: false, modelSelection, runtimeMode: "approval-required", interactionMode: "default",
    workspaceStrategy: { type: "root" },
    initialMessage: message
  }, signal);
  if (result?.threadId !== threadId || result.projection?.thread?.modelSelection?.instanceId !== instanceId ||
      result.projection.thread.modelSelection.model !== model ||
      !result.projection.messages?.some(message => message.id === messageId && message.role === "user")) throw unavailable();
  return { threadId };
}

// Settings belong to a paired instance. The ledger is shared by every instance of the actual account.
// A synchronous transaction reserves a reset before the CLI is allowed to receive a prompt.
function wakeupStore(file) {
  let db;
  let sqlite;
  function connect(create) {
    if (db) return db;
    if (!existsSync(file)) {
      if (!create) return;
      try { closeSync(openSync(file, "wx", 0o600)); } catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    const info = lstatSync(file);
    if (!info.isFile() || (process.platform !== "win32" && ((info.mode & 0o077) || info.uid !== process.getuid()))) throw unavailable();
    sqlite ??= require("node:sqlite");
    const connection = new sqlite.DatabaseSync(file);
    try {
      connection.exec(`PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS settings(route TEXT, account TEXT, pool TEXT, week INTEGER, five INTEGER, scope TEXT, PRIMARY KEY(route,pool));
        CREATE TABLE IF NOT EXISTS ledger(account TEXT, pool TEXT, data TEXT NOT NULL, PRIMARY KEY(account,pool));`);
      if (!connection.prepare("PRAGMA table_info(settings)").all().some(column => column.name === "scope")) {
        connection.exec("ALTER TABLE settings ADD COLUMN scope TEXT");
      }
      return db = connection;
    } catch (error) { connection.close(); throw error; }
  }
  return {
    settings(route) { return connect(false)?.prepare("SELECT account,pool,week,five,scope FROM settings WHERE route=?").all(route) ?? []; },
    forgetOther(route, account) { connect(false)?.prepare("DELETE FROM settings WHERE route=? AND account<>?").run(route, account); },
    bind(route, account, scope) {
      connect(false)?.prepare("UPDATE settings SET scope=? WHERE route=? AND account=? AND scope IS NOT ?").run(scope, route, account, scope);
    },
    configure(route, account, pool, window, since, scope) {
      // Column names come exclusively from the validated window enum.
      connect(true).prepare(`INSERT INTO settings(route,account,pool,${window},scope) VALUES(?,?,?,?,?)
        ON CONFLICT(route,pool) DO UPDATE SET account=excluded.account, ${window}=excluded.${window},scope=excluded.scope`).run(route, account, pool, since, scope);
      db.prepare("DELETE FROM settings WHERE route=? AND week IS NULL AND five IS NULL").run(route);
    },
    state(account, pool) {
      const row = connect(false)?.prepare("SELECT data FROM ledger WHERE account=? AND pool=?").get(account, pool);
      return row ? JSON.parse(row.data) : {};
    },
    change(account, pool, apply) {
      connect(true).exec("BEGIN IMMEDIATE");
      try {
        const state = this.state(account, pool);
        const old = JSON.stringify(state);
        const result = apply(state);
        const data = JSON.stringify(state);
        if (data !== old) db.prepare("INSERT OR REPLACE INTO ledger VALUES(?,?,?)").run(account, pool, data);
        db.exec("COMMIT");
        return result;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    close() { db?.close(); db = null; }
  };
}

// A full bucket can have either a fixed real deadline or a projection of now + duration.
// Only compare independent samples, retaining the first one across frequent UI refreshes.
function observe(state, key, bucket, at, expiredDeadline = 0) {
  const reset = Date.parse(bucket.resetsAt) || 0, prior = state.sample;
  const full = bucket.remainingPercent === 100;
  const independent = prior && at - prior.at >= settle;
  const nearHorizon = (end, time) => Math.abs(end - time - duration[key]) <= settle;
  const rolling = full && prior?.full && independent && nearHorizon(prior.reset, prior.at) && nearHorizon(reset, at) &&
    Math.abs(reset - prior.reset - (at - prior.at)) <= jitter;
  // After a window expires, Antigravity can temporarily report 100% with a pre-rolled
  // oldDeadline + duration placeholder before switching to a rolling now + duration projection.
  const ghost = Boolean(expiredDeadline && full && reset > at && Math.abs(reset - (expiredDeadline + duration[key])) <= jitter);
  const fixed = full && prior?.full && independent && prior.reset === reset && !ghost;
  if (!prior || independent || prior.full !== full || (prior.ghost && !ghost)) state.sample = { reset, full, at };
  if (ghost) state.sample.ghost = true;
  if (reset > at + duration[key] + settle) return "unknown";
  if (reset > at && (!full || fixed || prior?.full === false && prior.reset === reset)) {
    if (!full) delete state.inferred;
    if (reset > (state.handled ?? 0)) {
      state.deadline = reset;
      if (state.attempt && !state.attempt.confirmedAt && reset > state.attempt.oldDeadline && at >= state.attempt.at) {
        state.attempt.confirmedAt = at;
        state.attempt.newDeadline = reset;
      }
    }
    return "active";
  }
  // Rechecking a projected rolling deadline via ACP takes real time, so the live
  // now + duration clock can advance slightly without erasing the proven drift.
  // A later fixed deadline still wins above.
  if (rolling) state.sample.rolling = true;
  const stillRolling = Boolean(prior?.rolling && !independent && nearHorizon(reset, at) &&
    reset >= prior.reset - jitter && reset <= prior.reset + Math.max(0, at - prior.at) + jitter);
  if (full && (!reset || rolling || stillRolling)) return "unused";
  return "unknown";
}

function inspectPool(state, reading, settings, at, maySend) {
  const due = [];
  let unused = false;
  let userActive = false;
  let confirmedActive = false;
  const inferredTracks = [];
  for (const key of windows) {
    if (settings[key] == null) continue;
    const matches = reading.windows.filter(bucket => bucket.id === key);
    if (matches.length !== 1) continue;
    const track = state[key] ??= {}, bucket = matches[0];
    let old = track.deadline;
    let expired = old >= settings[key] && old > (track.handled ?? 0) && at >= old + settle;
    const result = observe(track, key, bucket, at, expired ? old : 0);
    // If an expired deadline was only treated as alreadyUsed from a 100% fixed reading
    // (never observed < 100%) and the server later switches to an unstarted rolling or
    // resetless state, roll back that unconfirmed assumption so activation can run.
    if (!expired && result === "unused" && track.inferred) {
      const { oldDeadline, prevHandled } = track.inferred;
      delete track.inferred;
      if (oldDeadline >= settings[key] && oldDeadline > (prevHandled ?? 0) &&
          at >= oldDeadline + settle && track.attempt?.oldDeadline !== oldDeadline) {
        old = track.deadline = oldDeadline;
        if (prevHandled == null) delete track.handled;
        else track.handled = prevHandled;
        expired = true;
      }
    }
    const sibling = reading.windows.find(item => item.id !== key && windows.includes(item.id));
    const siblingStart = sibling && Date.parse(sibling.resetsAt) - duration[sibling.id];
    if (track.inferred && sibling?.remainingPercent < 100 &&
        siblingStart >= track.inferred.oldDeadline && siblingStart <= at) {
      delete track.inferred;
    }
    if (expired) {
      const prevHandled = track.handled;
      due.push([key, old, prevHandled]);
      // The sibling can prove normal use even if a tiny request still rounds to 100% here.
      const siblingActive = Boolean(sibling?.remainingPercent < 100 && siblingStart >= old && siblingStart <= at);
      if (result === "active" || siblingActive) {
        track.handled = old;
        if (result === "active" && bucket.remainingPercent === 100 && !siblingActive) {
          track.inferred = { oldDeadline: old, prevHandled };
          inferredTracks.push(track);
        } else {
          delete track.inferred;
          confirmedActive = true;
        }
        userActive = true;
      }
      if (result === "unused") unused = true;
    }
  }
  if (userActive) {
    if (confirmedActive) {
      for (const track of inferredTracks) delete track.inferred;
    }
    for (const [key, old, prevHandled] of due) {
      const track = state[key];
      if (!confirmedActive && !track.inferred) track.inferred = { oldDeadline: old, prevHandled };
      track.handled = old;
    }
    state.status = "alreadyUsed";
    return;
  }
  if (!unused) return;
  // A reset in one window cannot supply subscription quota while its sibling is exhausted.
  if (reading.windows.some(bucket => windows.includes(bucket.id) && bucket.remainingPercent === 0)) return;
  if (!maySend) return due.map(([key, old]) => [key, old]); // A cheap usage read can request verification, but cannot reserve or send.

  // A prompt reaches the whole pool. Cover a known sibling reset even when another
  // instance owns its switch, or its settling minute ends just after this one.
  const reserved = due.map(([key, old]) => [key, old]);
  for (const key of windows) {
    const track = state[key];
    if (track?.deadline <= at && track.deadline > (track.handled ?? 0) && !reserved.some(([id]) => id === key)) {
      reserved.push([key, track.deadline]);
    }
  }
  for (const [key, oldDeadline] of reserved) {
    delete state[key].inferred;
    state[key].handled = oldDeadline;
    state[key].attempt = { oldDeadline, at };
  }
  state.status = "uncertain";
  return reserved;
}

export function createQuotaWakeup({ file, environmentId, now, changed, context, inspect, readQuota, parse, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const store = wakeupStore(file), routes = new Map();
  let live = false, closed = false;
  function cancel(route) {
    route.controller.abort();
    route.controller = new AbortController();
    clearTimer(route.timer);
    route.timer = route.binding = route.display = route.unbound = route.rebindScope = null;
  }
  function enabled(route) { return store.settings(route.key); }
  function schedule(route, wait = poll) {
    if (!live || closed || routes.get(route.id) !== route || !enabled(route).length) {
      clearTimer(route.timer);
      route.timer = null;
      return;
    }
    const at = now() + wait;
    if (route.timer && route.timerAt <= at) return;
    clearTimer(route.timer);
    route.timerAt = at;
    route.timer = setTimer(() => { route.timer = null; return run(route); }, wait);
    route.timer?.unref?.();
  }
  function nextDelay(route) {
    let wait = poll;
    for (const setting of enabled(route)) {
      const state = store.state(setting.account, setting.pool);
      for (const key of windows) {
        if (setting[key] == null) continue;
        const track = state[key];
        if (track?.deadline >= setting[key] && track.deadline > (track.handled ?? 0)) {
          const left = track.deadline + settle - now();
          wait = Math.min(wait, left > 0 ? left : (track.sample?.ghost ? poll : settle));
        }
      }
    }
    return wait;
  }
  function record(route, quota, scope, maySend = false, account, supported = pools) {
    let candidate;
    for (const setting of enabled(route)) {
      if ((account && setting.account !== account) || !supported.includes(setting.pool)) continue;
      const reading = quota.pools[setting.pool];
      if (!reading) continue;
      let due, previousThreadId;
      if (setting.scope !== scope) {
        // A rotated login file may still belong to the same account. Follow its deadlines
        // in memory until a due window warrants ACP. It cannot update the account ledger.
        if (maySend || account) continue;
        if (route.unbound?.scope !== scope) route.unbound = { scope, states: new Map() };
        let state = route.unbound.states.get(setting.pool);
        if (!state || state.account !== setting.account) {
          state = { account: setting.account, data: store.state(setting.account, setting.pool) };
          route.unbound.states.set(setting.pool, state);
        }
        due = inspectPool(state.data, reading, setting, now(), false);
      } else {
        due = store.change(setting.account, setting.pool, state => {
          // Re-read consent under the write lock, including changes made by another daemon.
          const current = enabled(route).find(row => row.pool === setting.pool && row.account === setting.account && row.scope === scope);
          if (!current) return;
          // v2.0.2 kept the thread receipt only on each window's last attempt.
          // Capture it before the reservation replaces those attempts.
          let thread = state.activationThread;
          if (maySend && !thread) {
            const latest = windows.map(key => state[key]?.attempt).filter(attempt => attempt?.threadId && attempt.submittedAt != null)
              .sort((a, b) => b.submittedAt - a.submittedAt)[0];
            if (latest) thread = { environmentId, threadId: latest.threadId };
          }
          const due = inspectPool(state, reading, current, now(), maySend);
          if (due && maySend && thread) {
            state.activationThread = thread;
            if (thread.environmentId === environmentId) previousThreadId = thread.threadId;
          }
          return due;
        });
      }
      if (due) {
        candidate ??= { pool: setting.pool, due, previousThreadId };
        if (maySend) break;
      }
    }
    return candidate;
  }
  async function examine(route, signal, current, maySend) {
    let verified, sent = false;
    const saved = enabled(route).find(row => row.scope === current.scope);
    const expectedAccount = current.expectedAccount ?? saved?.account ??
      (route.binding?.scope === current.scope ? route.binding.account : undefined);
    await inspect({ instanceId: route.id, signal, expectedAccount, poolModelIds: current.poolModelIds }, async binding => {
      signal.throwIfAborted();
      const account = binding?.account;
      if (context(route.id)?.scope !== current.scope || !/^[a-f0-9]{64}$/.test(account) ||
          (expectedAccount && expectedAccount !== account)) throw unavailable();
      const quota = parse(binding.packet);
      if (quota.status !== "ready") return;
      const supported = pools.filter(pool => typeof binding.send === "function" && binding.models?.[pool]?.trim() &&
        quota.pools[pool]?.windows.some(bucket => windows.includes(bucket.id)));
      store.forgetOther(route.key, account);
      if (route.unbound?.scope === current.scope) {
        for (const [pool, sample] of route.unbound.states) {
          if (sample.account !== account || !supported.includes(pool)) continue;
          store.change(account, pool, state => {
            for (const key of windows) {
              const observed = sample.data[key];
              if (!observed?.deadline) continue;
              const track = state[key] ??= {};
              if (observed.deadline >= (track.deadline ?? 0) && observed.sample?.at >= (track.sample?.at ?? 0)) {
                const advanced = observed.deadline > (track.deadline ?? 0);
                track.deadline = observed.deadline;
                track.sample = observed.sample;
                track.handled = Math.max(track.handled ?? 0, observed.handled ?? 0);
                if (observed.inferred) track.inferred = observed.inferred;
                else if (advanced || observed.sample?.full === false) delete track.inferred;
              }
            }
          });
        }
      }
      route.unbound = null;
      store.bind(route.key, account, current.scope);
      verified = route.binding = { account, scope: current.scope, supported, quota };
      const attempt = record(route, quota, current.scope, maySend, account, supported);
      if (!maySend || !attempt) return;
      signal.throwIfAborted();
      sent = true;
      let receipt;
      try { receipt = await binding.send(attempt.pool, attempt.due.map(([key]) => key), attempt.previousThreadId); } catch { return; }
      if (closed) return;
      store.change(account, attempt.pool, state => {
        for (const [key, old] of attempt.due) {
          const target = state[key]?.attempt;
          if (target?.oldDeadline !== old) continue;
          target.submittedAt = now();
          if (receipt?.threadId) {
            target.threadId = receipt.threadId;
            state.activationThread = { environmentId, threadId: receipt.threadId };
          }
          state.status = "submitted";
        }
      });
    });
    signal.throwIfAborted();
    if (!verified) throw unavailable();
    return { verified, sent };
  }
  // Serialize capability discovery and sends for an instance. Aborted stale reads cannot restore its binding.
  function enqueue(route, operation) {
    const signal = route.controller.signal;
    const task = route.tail.then(() => {
      signal.throwIfAborted();
      return operation(signal);
    });
    route.tail = task.catch(() => {});
    return task;
  }
  async function run(route) {
    const signal = route.controller.signal;
    let wait = poll;
    try {
      await enqueue(route, async combined => {
        const settings = enabled(route), current = context(route.id);
        if (!settings.length || !current) return;
        const quota = await readQuota(route.id, combined);
        combined.throwIfAborted();
        if (context(route.id)?.scope !== current.scope || quota.status !== "ready") return;
        if (!record(route, quota, current.scope)) { wait = nextDelay(route); return; }
        const { sent } = await examine(route, combined, current, true);
        wait = sent ? 0 : nextDelay(route);
      });
    } catch { if (!signal.aborted) route.binding = null; }
    if (!signal.aborted) {
      changed();
      try { schedule(route, wait); } catch { route.binding = null; }
    }
  }
  function rebind(id, scope) {
    const route = routes.get(id);
    if (!live || closed || !route || !scope) return;
    let saved;
    try { saved = enabled(route); } catch { return; }
    if (!saved.length || saved.some(row => row.scope === scope)) return;
    const current = context(id);
    if (!current || current.scope !== scope) return;
    if (current.expectedAccount && saved.every(row => row.account === current.expectedAccount)) {
      try { store.bind(route.key, current.expectedAccount, scope); } catch { return; }
      changed();
      return;
    }
    if (route.rebindScope === scope && route.rebindPromise) return route.rebindPromise;
    route.rebindScope = scope;
    const task = enqueue(route, async signal => {
      const latest = context(id);
      if (!latest || latest.scope !== scope) return;
      const rows = enabled(route);
      if (!rows.length || rows.some(row => row.scope === scope)) return;
      await examine(route, signal, latest, false);
    }).then(() => {
      if (!closed && routes.get(id) === route) changed();
    }, () => {
      if (route.rebindScope === scope) route.rebindScope = null;
    }).finally(() => {
      if (route.rebindPromise === task) route.rebindPromise = null;
    });
    route.rebindPromise = task;
    return task;
  }
  function present(id, value) {
    const route = routes.get(id);
    if (!live || !route) return value;
    if (!value.quotaScope) { route.display = null; return value; }
    const binding = route.binding?.scope === value.quotaScope ? route.binding : null;
    const available = {};
    for (const pool of pools) {
      const prefix = pool === "gemini" ? "gemini" : "3p";
      const keys = windows.filter(key => value.pools?.[pool]?.windows.some(bucket => bucket.id === key) ||
        value.pools?.default?.windows.some(bucket => bucket.id === `${prefix}-${key === "week" ? "weekly" : "5h"}`));
      if (value.status === "ready" && !value.refreshFailed && keys.length && (!binding || binding.supported.includes(pool))) available[pool] = keys;
    }
    route.display = { scope: value.quotaScope, available };
    let all;
    try { all = enabled(route); } catch { return value; }
    let settings = all.filter(row => row.scope === value.quotaScope);
    if (!settings.length && all.length) {
      void rebind(id, value.quotaScope);
      try { settings = enabled(route).filter(row => row.scope === value.quotaScope); } catch { return value; }
    }
    const wakeup = {};
    for (const pool of pools) {
      const config = settings.find(item => item.pool === pool);
      if (!config && !available[pool]) continue;
      const detail = { week: config?.week != null, five: config?.five != null };
      if (detail.week || detail.five) {
        const state = store.state(config.account, pool);
        detail.status = state.status ?? "watching";
        detail.windows = {};
        const prefix = pool === "gemini" ? "gemini" : "3p";
        const unstarted = [];
        for (const key of windows) {
          const track = state[key];
          if (!detail[key]) continue;
          const bucket = value.pools?.[pool]?.windows?.find(item => item.id === key) ??
            value.pools?.default?.windows?.find(item => item.id === `${prefix}-${key === "week" ? "weekly" : "5h"}`);
          const reset = Date.parse(bucket?.resetsAt) || 0;
          const checked = typeof value.checkedAt === "number" ? value.checkedAt : (Date.parse(value.checkedAt) || now());
          const hasDeadline = Boolean(track?.deadline >= config[key] && track.deadline > (track.handled ?? 0));
          const nearHorizon = reset > 0 && Math.abs(reset - checked - duration[key]) <= settle;
          if (!hasDeadline && (track?.sample?.rolling === true || (bucket?.remainingPercent === 100 && (!reset || nearHorizon)))) {
            unstarted.push(key);
          }
          if (!track?.attempt) continue;
          const { at, oldDeadline, submittedAt, confirmedAt, newDeadline } = track.attempt;
          detail.windows[key] = { attemptedAt: at, oldDeadline, submittedAt, confirmedAt, newDeadline };
        }
        if (unstarted.length) detail.unstarted = unstarted;
        const attempts = Object.values(detail.windows);
        const latestAt = Math.max(...attempts.map(attempt => attempt.attemptedAt));
        if (attempts.some(attempt => attempt.attemptedAt === latestAt && attempt.confirmedAt) &&
            ["submitted", "uncertain"].includes(detail.status)) detail.status = "confirmed";
      }
      wakeup[pool] = detail;
    }
    return Object.keys(wakeup).length ? { ...value, wakeup } : value;
  }
  return { present, rebind,
    sync(id, eligible, changedBinding = false, expectedAccount) {
      let route = routes.get(id);
      if (route && (!eligible || changedBinding)) { cancel(route); routes.delete(id); route = null; }
      if (!eligible || route || closed) return;
      route = { id, key: hash(environmentId, id), controller: new AbortController(), tail: Promise.resolve() };
      routes.set(id, route);
      try {
        if (expectedAccount) store.forgetOther(route.key, expectedAccount);
        schedule(route, 0);
      } catch { /* Unreadable settings cannot authorize a task. */ }
    },
    live(value) {
      if (closed || live === value) return;
      live = value;
      for (const route of routes.values()) {
        if (!live) cancel(route);
        else { try { schedule(route, 0); } catch { /* Fail closed. */ } }
      }
    },
    scope(id) { return routes.has(id) ? context(id)?.scope : undefined; },
    observe(id, scope, packet) {
      const route = routes.get(id);
      if (!live || !route || !enabled(route).length || context(id)?.scope !== scope) return;
      const due = record(route, parse(packet), scope);
      schedule(route, due ? 0 : nextDelay(route));
    },
    async configure({ instanceId, quotaScope, pool, window, enabled: on } = {}) {
      const route = routes.get(instanceId), current = route && context(instanceId);
      if (!live || closed || !current || current.scope !== quotaScope || route.display?.scope !== quotaScope ||
          !pools.includes(pool) || !windows.includes(window) || typeof on !== "boolean") throw unavailable();
      if (!on) {
        const old = enabled(route).find(row => row.scope === quotaScope && row.pool === pool);
        cancel(route);
        if (old) store.configure(route.key, old.account, pool, window, null, quotaScope);
      } else {
        if (!route.display.available[pool]?.includes(window)) throw unavailable();
        await enqueue(route, async signal => {
          const { verified } = await examine(route, signal, current, false);
          signal.throwIfAborted();
          if (context(instanceId)?.scope !== quotaScope || !verified.supported.includes(pool) ||
              verified.quota.pools[pool].windows.filter(bucket => bucket.id === window).length !== 1) throw unavailable();
          const old = enabled(route).find(row => row.account === verified.account && row.pool === pool);
          if (old?.[window] == null) store.configure(route.key, verified.account, pool, window, now(), quotaScope);
          record(route, verified.quota, quotaScope);
        });
      }
      schedule(route, nextDelay(route)); changed();
    },
    close() { closed = true; for (const route of routes.values()) cancel(route); routes.clear(); store.close(); }
  };
}
