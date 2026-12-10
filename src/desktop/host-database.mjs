import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const exists = path => stat(path).catch(error => { if (error.code !== "ENOENT") throw error; return null; });

export function hostDatabase({ stateDir, exec = execute }) {
  const file = join(stateDir, "statev2.sqlite");
  async function sqlite(sql) {
    const args = ["-batch", "-bail", "-init", "/dev/null", "-cmd", ".timeout 5000", "-readonly", file, sql];
    const { stdout } = await exec("/usr/bin/sqlite3", args, { timeout: 120000 });
    return stdout.trim();
  }
  async function inspect() {
    if (!await exists(file)) return { externalPairs: null };
    const tables = new Set((await sqlite("SELECT name FROM sqlite_schema WHERE type = 'table';")).split("\n"));
    let externalPairs = null;
    const columns = tables.has("auth_sessions") ? (await sqlite("SELECT name FROM pragma_table_info('auth_sessions');")).split("\n") : [];
    if (["client_ip_address", "revoked_at", "expires_at"].every(name => columns.includes(name))) {
      externalPairs = Number(await sqlite(`SELECT count(*) FROM (
        SELECT lower(trim(client_ip_address, '[] ')) AS address FROM auth_sessions
        WHERE revoked_at IS NULL AND julianday(expires_at) > julianday('now')
      ) WHERE address NOT IN ('','::1','0:0:0:0:0:0:0:1','localhost')
        AND address NOT GLOB '127.*' AND address NOT GLOB '::ffff:127.*' AND address NOT GLOB '::ffff:7f??:*';`));
    }
    return { externalPairs };
  }
  return { inspect };
}
