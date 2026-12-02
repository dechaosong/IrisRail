import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const v2 = "orchestration_v2_";
const threads = [v2 + "projection_threads", "projection_threads"];
const runs = v2 + "projection_runs";
const outbox = v2 + "effect_outbox";
const details = [
  ...["projection_messages", "projection_turn_items", "turn_item_positions", "projection_run_attempts", "projection_nodes",
    "projection_plans", "projection_checkpoints", "projection_checkpoint_scopes", "projection_runtime_requests",
    "projection_subagents", "projection_runs"].map(name => v2 + name),
  "mcp_app_model_context", "projection_thread_messages", "projection_thread_sessions", "projection_thread_pull_requests"
];
const activeRuns = `SELECT thread_id FROM ${runs} WHERE status IN ('queued','preparing','starting','running','waiting')`;
const finishedEffects = "status IN ('succeeded','cancelled')";
const exists = path => stat(path).catch(error => { if (error.code !== "ENOENT") throw error; return null; });

export function hostDatabase({ dir, stateDir, exec = execute }) {
  const file = join(stateDir, "statev2.sqlite");
  async function sqlite(sql, readOnly = true) {
    const args = ["-batch", "-bail", "-init", "/dev/null", "-cmd", ".timeout 5000", ...(readOnly ? ["-readonly"] : []), file, sql];
    const { stdout } = await exec("/usr/bin/sqlite3", args, { timeout: 120000 });
    return stdout.trim();
  }
  async function size() {
    return (await exists(file))?.size + ((await exists(file + "-wal"))?.size ?? 0);
  }
  async function schema() {
    return new Set((await sqlite("SELECT name FROM sqlite_schema WHERE type = 'table';")).split("\n"));
  }
  function purgeScope(tables) {
    const projections = threads.filter(table => tables.has(table));
    if (!projections.length || !tables.has(runs)) return null;
    const ids = predicate => projections.map(table => `SELECT thread_id FROM ${table} WHERE deleted_at IS ${predicate}NULL`).join(" UNION ");
    const targets = details.filter(table => tables.has(table)).map(table => [table, ""]);
    if (tables.has(outbox)) targets.push([outbox, ` AND ${finishedEffects}`]);
    const residue = targets.map(([table, filter]) =>
      `EXISTS (SELECT 1 FROM ${table} WHERE thread_id = tombstone.thread_id${filter})`).join(" OR ");
    return { targets, pending: `SELECT thread_id FROM (
      SELECT thread_id FROM (${ids("NOT ")}) EXCEPT SELECT thread_id FROM (${ids("")})
    ) AS tombstone WHERE ${residue}` };
  }
  async function inspect() {
    if (!await exists(file)) return { databaseBytes: null, deletedThreads: null, externalPairs: null };
    const tables = await schema(), scope = purgeScope(tables);
    let externalPairs = null;
    const columns = tables.has("auth_sessions") ? (await sqlite("SELECT name FROM pragma_table_info('auth_sessions');")).split("\n") : [];
    if (["client_ip_address", "revoked_at", "expires_at"].every(name => columns.includes(name))) {
      externalPairs = Number(await sqlite(`SELECT count(*) FROM (
        SELECT lower(trim(client_ip_address, '[] ')) AS address FROM auth_sessions
        WHERE revoked_at IS NULL AND julianday(expires_at) > julianday('now')
      ) WHERE address NOT IN ('','::1','0:0:0:0:0:0:0:1','localhost')
        AND address NOT GLOB '127.*' AND address NOT GLOB '::ffff:127.*' AND address NOT GLOB '::ffff:7f??:*';`));
    }
    return { databaseBytes: await size(),
      deletedThreads: scope ? Number(await sqlite(`SELECT count(*) FROM (${scope.pending});`)) : null, externalPairs };
  }
  let inProgress;
  async function backup() {
    const folder = join(dir, "backups");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, `statev2-${Date.now()}-${randomUUID()}.sqlite`);
    try {
      await sqlite(".backup " + JSON.stringify(path));
      await chmod(path, 0o600);
    } catch (error) { await rm(path, { force: true }); throw error; }
    const files = (await readdir(folder)).filter(name => /^statev2-\d+-[\da-f-]{36}\.sqlite$/.test(name)).sort().reverse();
    for (const older of files.filter(name => join(folder, name) !== path).slice(1)) await rm(join(folder, older));
  }
  async function clean() {
    if (!await exists(file)) throw new Error("database_unavailable");
    const scope = purgeScope(await schema());
    if (!scope) throw new Error("database_unavailable");
    const before = await size();
    await backup();
    const where = "WHERE thread_id IN (SELECT thread_id FROM irisrail_deleted)";
    const actions = scope.targets.map(([table, filter]) => `DELETE FROM ${table} ${where}${filter};`);
    const counts = await sqlite(`PRAGMA secure_delete = ON;
        BEGIN IMMEDIATE;
        CREATE TEMP TABLE irisrail_deleted AS ${scope.pending} EXCEPT ${activeRuns};
        CREATE UNIQUE INDEX irisrail_deleted_id ON irisrail_deleted (thread_id);
        ${actions.join("\n")}
        COMMIT;
        SELECT total_changes(), count(*) FROM irisrail_deleted;`, false);
    const [removed, removedThreads] = counts.split("\n").at(-1).split("|").map(Number);
    // A committed purge stays valid if another connection prevents compaction.
    let compacted = false, deferredCompaction = false, compactionFailed = false;
    try {
      await sqlite("PRAGMA wal_checkpoint(PASSIVE);", false);
      await sqlite("VACUUM;", false);
      const checkpoint = await sqlite("PRAGMA wal_checkpoint(TRUNCATE);", false);
      compacted = checkpoint.startsWith("0|");
      deferredCompaction = !compacted;
    } catch (error) {
      deferredCompaction = /database (?:table )?is locked|SQLITE_(?:BUSY|LOCKED)/i.test(error.stderr ?? error.message);
      compactionFailed = !deferredCompaction;
    }
    return { removed, removedThreads, releasedBytes: Math.max(0, before - await size()), compacted,
      deferredCompaction, ...(compactionFailed && { compactionFailed }) };
  }
  return {
    inspect,
    clean() {
      inProgress ??= clean().finally(() => { inProgress = null; });
      return inProgress;
    }
  };
}
