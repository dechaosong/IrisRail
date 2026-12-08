import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fetchQuotaJson } from "../quota/server.mjs";
import { validateQuota } from "../quota/schema.mjs";

const readFailed = () => Object.assign(new Error("配额源暂时不可用"), { code: "source_read_failed" });

export async function quotaSource(dir, port, changed, fetcher = fetch, now = Date.now) {
  const file = join(dir, "quota-source.json");
  let url = "", cached, checked = -Infinity, pending, state = "disabled";
  try {
    const { url: value } = JSON.parse(await readFile(file, "utf8"));
    const parsed = URL.parse(value);
    if (parsed && ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.hash &&
        !(["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) && Number(parsed.port) === port)) url = parsed.href;
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  async function read(force = false) {
    if (!url) return { version: 1, accounts: [] };
    if (!pending && !force && now() - checked < 30000) {
      if (cached) return cached;
      throw readFailed();
    }
    if (!pending) {
      const target = url;
      const collect = async () => {
        try {
          const data = validateQuota(await fetchQuotaJson(target, { signal: AbortSignal.timeout(5000), credentials: "omit" }, fetcher));
          if (!url) return { version: 1, accounts: [] };
          cached = data; checked = now(); state = "ready"; changed();
          return data;
        } catch {
          if (!url) return { version: 1, accounts: [] };
          cached = null; checked = now(); state = "failed"; changed();
          throw readFailed();
        }
      };
      const work = collect().finally(() => { if (pending === work) pending = null; });
      pending = work;
    }
    return pending;
  }
  if (url) state = "configured";
  return {
    read, retry: () => read(true), status: () => ({ state, origin: url ? new URL(url).origin : null, ...(url && { revision: 0 }) }),
    forWindow() {
      if (!url) return [];
      void read().catch(() => {});
      return cached ? [{ id: "irisrail-http", label: "自定义 HTTP", revision: 0, checkedAt: new Date(checked).toISOString(), quotaAccounts: cached.accounts }] : [];
    },
    async remove() {
      await rm(file, { force: true });
      if (!url) return;
      url = ""; cached = null; state = "disabled";
      changed();
    }
  };
}
