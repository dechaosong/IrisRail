import { closeSync, existsSync, lstatSync, openSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { codexActivityProbe } from "./quota-probes.mjs";
import { validAccountAlias } from "../adapters/account-alias.mjs";

const require = createRequire(import.meta.url);
const hour = 3600000;

// A window and a widget can ask for the same work. Only cancel the
// underlying scan or CLI when its last reader goes away.
export async function sharedUsageRead(pending, key, signal, run) {
  signal.throwIfAborted();
  if (!pending.has(key)) {
    const controller = new AbortController();
    const task = { controller, readers:0 };
    pending.set(key, task);
    task.promise = run(controller.signal).finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
  }
  const task = pending.get(key);
  task.readers++;
  const aborted = Promise.withResolvers();
  const cancel = () => {
    aborted.reject(signal.reason);
    if (--task.readers === 0 && pending.get(key) === task) {
      pending.delete(key);
      task.controller.abort();
    }
  };
  signal.addEventListener("abort", cancel, { once:true });
  if (signal.aborted) cancel();
  try { return await Promise.race([task.promise, aborted.promise]); }
  finally { signal.removeEventListener("abort", cancel); }
}

// One short-lived official CLI per requested login. Dashboard and widget reads
// share the same work, even while the CLI is starting up.
export function accountActivity({ now, toolsDir, probe = codexActivityProbe }) {
  const cache = new Map(), pending = new Map();
  function invalidate() {
    cache.clear();
    for (const task of pending.values()) task.controller.abort();
    pending.clear();
  }
  function current(key) {
    const entry = cache.get(key);
    if (!entry) return;
    const { at, value } = entry;
    const age = now() - at;
    if (value.stale && now() - value.readAt*1000 >= 24*hour) return;
    if (age >= 0 && age < (value.status === "ready" && !value.stale ? hour : 300000)) return value;
  }
  async function read(item, route, signal, force = false) {
    signal.throwIfAborted();
    const { key, workspaceId, expectedAccount } = item;
    const saved = current(key);
    if (saved && !force) return saved;
    if (!route || route.proxy || !expectedAccount) return { status:"unsupported" };
    return sharedUsageRead(pending, key, signal, async signal => {
      const home = resolve(route.shadowHome || item.shadowHome || route.home || item.home || join(homedir(), ".codex"));
      let value;
      try {
        value = await probe({ binary:route.binary, home, toolsDir, workspaceId, expectedAccount, signal });
      } catch { value = { status:"unavailable" }; }
      signal.throwIfAborted();
      const at = now();
      const previous = cache.get(key)?.value;
      if (value.status === "ready") value = { ...value, readAt:at / 1000 };
      else if (value.status === "unavailable" && previous?.status === "ready" &&
          at >= previous.readAt*1000 && at - previous.readAt*1000 < 24*hour) {
        value = { ...previous, stale:true };
      }
      cache.set(key, { at, value });
      return value;
    });
  }
  return { read, current, invalidate };
}

// Sample T3's existing provider events. No clock, background CLI, or upstream
// request. Each row is one timestamp plus only the reported quota percentages
// and resets. Keys are scoped to the environment, login, workspace and instance.
export function quotaHistory(file, now) {
  let db, failed = false;
  const last = new Map();
  const week = 7 * 86400;
  function open() {
    if (db) return db;
    try { closeSync(openSync(file, "wx", 0o600)); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = lstatSync(file);
    if (!info.isFile() || (process.platform !== "win32" && ((info.mode & 0o077) || info.uid !== process.getuid()))) {
      throw Error("private_history_required");
    }
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(file);
    db.exec("CREATE TABLE IF NOT EXISTS samples (account TEXT, slot INTEGER, at REAL, windows TEXT, PRIMARY KEY(account,slot)) WITHOUT ROWID");
    db.exec("CREATE TABLE IF NOT EXISTS account_aliases (account TEXT PRIMARY KEY, name TEXT NOT NULL, widget INTEGER NOT NULL) WITHOUT ROWID");
    return db;
  }
  function guard(work) {
    if (!file || failed) return;
    try { return work(); }
    catch { failed = true; db?.close(); db = null; }
  }
  function observe(readings, scopeChanged) {
    guard(() => {
      const cutoff = now()/1000 - week;
      if (scopeChanged) {
        last.clear();
        const keys = new Set(readings.map(item => item.key));
        const store = open();
        store.prepare("DELETE FROM samples WHERE at<?").run(cutoff);
        for (const { account } of store.prepare("SELECT DISTINCT account FROM samples").all()) {
          if (!keys.has(account)) db.prepare("DELETE FROM samples WHERE account=?").run(account);
        }
      }
      for (const { key, checkedAt, pools } of readings) {
        if (!checkedAt || checkedAt < cutoff || checkedAt > now()/1000 + 60) continue;
        const slot = Math.floor(checkedAt/300);
        if (last.get(key) >= slot) continue;
        const values = pools.flatMap(p => p.windows.filter(w => !w.resetsAt || w.resetsAt > checkedAt)
          .map(w => [p.id, w.id, w.remaining, w.resetsAt ?? null]));
        if (!values.length) continue;
        open().prepare("INSERT OR IGNORE INTO samples VALUES(?,?,?,?)").run(key,slot,checkedAt,JSON.stringify(values));
        if (!scopeChanged && (!last.has(key) || Math.floor(last.get(key)/12) !== Math.floor(slot/12))) {
          db.prepare("DELETE FROM samples WHERE account=? AND at<?").run(key,cutoff);
        }
        last.set(key,slot);
      }
    });
  }
  function attach(key, pools) {
    guard(() => {
      if (!pools.length) return;
      const lookup = new Map();
      for (const pool of pools) for (const win of pool.windows) {
        win.history = [];
        lookup.set(pool.id + "/" + win.id,win.history);
      }
      const cutoff = now()/1000 - week;
      const rows = open().prepare("SELECT at,windows FROM samples WHERE account=? AND slot>=? ORDER BY slot");
      for (const { at, windows } of rows.iterate(key,Math.floor(cutoff/300))) {
        if (at < cutoff) continue;
        for (const [pool,kind,value,reset] of JSON.parse(windows)) {
          if (!Number.isFinite(value) || value < 0 || value > 100 || !(reset === null || Number.isFinite(reset))) continue;
          lookup.get(pool + "/" + kind)?.push([at,value,reset]);
        }
      }
    });
  }
  // Preferences outlive the seven-day chart and a temporary logout. The caller
  // looks them up only for the currently authorized, matching identity.
  function alias(key) {
    if (!db && (!file || !existsSync(file))) return;
    return guard(() => {
      const row = open().prepare("SELECT name,widget FROM account_aliases WHERE account=?").get(key);
      if (row && validAccountAlias(row.name,row.widget === 1)) return { alias:row.name, showInWidget:row.widget === 1 };
    });
  }
  function setAlias(key, name, widget) {
    if (!file || failed || typeof widget !== "boolean" || !validAccountAlias(name,widget)) throw Error("invalid_account_alias");
    if (name) open().prepare("INSERT OR REPLACE INTO account_aliases VALUES(?,?,?)").run(key,name,Number(widget));
    else open().prepare("DELETE FROM account_aliases WHERE account=?").run(key);
  }
  return { observe, attach, alias, setAlias, failed:() => failed, close() { db?.close(); db = null; last.clear(); } };
}
