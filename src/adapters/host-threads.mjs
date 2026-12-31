import { findHostAssets } from "./host-menu.mjs";
import { linkedEvents } from "./linked-threads.mjs";
import { forkCommand, forkRejection, noForkCheckpoint } from "./fork.mjs";
import { rowData } from "./shell-rows.mjs";
import { realRows, slots, splitKey } from "./selectors.js";
import { composerRoute } from "./selection.mjs";

// T3 0.1.18. These aliases are private to this pair of release assets. Never
// guess a command export or open a second connection to the linked machine.
async function linkedHost(page) {
  const [core] = findHostAssets(page, /\/assets\/ownerWindow-yERPV0Qm\.js$/);
  const [threads] = findHostAssets(page, /\/assets\/PierreEntryIcon-DWjsIoyw\.js$/);
  if (!core || !threads) return;
  const [{ pj: registry, Lt: shell, mN: run, QM: failure }, { Vx: families, Wx: commands }] =
    await Promise.all([import(core), import(threads)]);
  const dispatch = commands?.v2?.dispatchCommand;
  if (dispatch?.label !== "environment-data:orchestration-v2:dispatch-command") return;
  return { registry, shell, families, run, dispatch, failure };
}

export async function forkHostThread(api, ref, targetThreadId, signal) {
  const { environmentId, threadId } = ref;
  const { registry, families, shell, run, dispatch, failure } = api;
  if (registry.get(shell.stateValueAtom(environmentId))?.status !== "live") throw new Error("请先连接此会话所在的 T3 环境");
  const source = registry.get(families.snapshotAtom(environmentId))?.threads.find(row => row.id === threadId);
  if (!source || source.archivedAt || source.deletedAt) throw new Error("此会话已不在活动列表中");
  if (source.readOnly) throw new Error("创建聊天分支需要此环境的会话操作权限（orchestration:operate）");
  const input = forkCommand(threadId, { targetThreadId });
  const result = await run(registry, dispatch, { environmentId, input }, { reportFailure: false, signal });
  if (result._tag === "Success") return;
  const error = new Error(failure(result));
  if (error.message === "The authenticated token is missing required scope: orchestration:operate.") {
    throw new Error("创建聊天分支需要此环境的会话操作权限（orchestration:operate）");
  }
  error.code = error.message === noForkCheckpoint ? "fork_no_checkpoint" : forkRejection(result.cause);
  throw error;
}

// The host owns generation changes, removals and the merge of family reads
// with live updates. A successful family read only proves its own root complete.
export function watchHostFamilies({ registry, shell, families }, publish) {
  const mounted = new Map(), environments = new Map();
  let pending = false, previous;
  function changed() {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      const complete = [];
      for (const [environmentId, { state, snapshot }] of environments) {
        if (registry.get(state)?.status !== "live") continue;
        const roots = new Set();
        for (const item of mounted.values()) {
          if (item.environmentId !== environmentId) continue;
          const result = registry.get(item.atom);
          if (result?._tag !== "Success" || result.waiting) continue;
          const source = result.value.threads.find(row => row.id === item.threadId);
          if (source) roots.add(source.lineage?.rootThreadId ?? source.id);
        }
        if (!roots.size) continue;
        const rows = registry.get(snapshot).threads.filter(row => roots.has(row.lineage?.rootThreadId ?? row.id));
        if (rows.length) complete.push({ environmentId, rows });
      }
      // Unrelated shell changes preserve row identities. Avoid serializing
      // every completed child again for activity elsewhere on that machine.
      if (previous?.size === complete.length && complete.every(({ environmentId, rows }) => {
        const before = previous.get(environmentId);
        return before?.length === rows.length && rows.every((row, i) => row === before[i]);
      })) return;
      previous = new Map(complete.map(({ environmentId, rows }) => [environmentId, rows]));
      publish(complete.map(({ environmentId, rows }) => ({ environmentId, rows: rows.map(rowData) })));
    });
  }
  return keys => {
    previous = null;
    const wanted = new Set(keys), ids = new Set();
    for (const [key, item] of mounted) if (!wanted.has(key)) {
      item.unsubscribe(); item.release(); mounted.delete(key);
    }
    for (const key of wanted) {
      const { environmentId, threadId } = splitKey(key);
      ids.add(environmentId);
      if (mounted.has(key)) continue;
      if (!environments.has(environmentId)) {
        const state = shell.stateValueAtom(environmentId), snapshot = families.snapshotAtom(environmentId);
        environments.set(environmentId, { state, snapshot,
          stopState: registry.subscribe(state, changed), stopSnapshot: registry.subscribe(snapshot, changed) });
      }
      const release = families.mount(registry, environmentId, threadId);
      const atom = families.familyAtom(environmentId, threadId);
      mounted.set(key, { environmentId, threadId, atom, release, unsubscribe: registry.subscribe(atom, changed) });
    }
    for (const [id, item] of environments) if (!ids.has(id)) {
      item.stopState(); item.stopSnapshot(); environments.delete(id);
    }
    changed();
  };
}

export function bindLinkedThreads(page, signal) {
  const { document } = page;
  let host, watch, sendRows, latest;
  const api = () => host ??= linkedHost(page).catch(() => null);
  const mounted = () => document.querySelector('body > #irisrail-root[data-channel="daemon"]:not([data-paused])');
  function listen(type, handle) {
    document.addEventListener(type, event => {
      const root = mounted(), local = document.documentElement.dataset.irisrailHostEnv;
      if (!local || !root || event.target !== root || event.defaultPrevented) return;
      let data;
      try { data = JSON.parse(event.detail); } catch { return; }
      const keys = new Set(realRows(document.querySelector(slots.sidebar)).map(row => row.dataset.threadItem));
      const route = composerRoute(page.location.href);
      if (route?.threadId) keys.add(route.environmentId + ":" + route.threadId);
      const linked = key => {
        const ref = splitKey(key);
        return ref && ref.environmentId !== local && keys.has(key);
      };
      const send = (name, detail) => {
        if (!signal.aborted && root === mounted()) root.dispatchEvent(new page.CustomEvent(name, { detail: JSON.stringify(detail) }));
      };
      handle(event, data, linked, send, root);
    }, { signal });
  }
  listen(linkedEvents.watch, async (event, data, linked, send) => {
    if (!Number.isSafeInteger(data?.revision) || !Array.isArray(data.keys)) return;
    event.preventDefault();
    const keys = data.keys.filter(linked);
    latest = data;
    const client = await api();
    if (signal.aborted || latest !== data) return;
    sendRows = families => send(linkedEvents.rows, { revision: data.revision, families });
    if (!client) return sendRows([]);
    watch ??= watchHostFamilies(client, families => sendRows(families));
    watch(keys);
  });
  listen(linkedEvents.fork, async (event, data, linked, send, root) => {
    if (!linked(data?.key) || typeof data.targetThreadId !== "string" ||
        !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(data.targetThreadId)) return;
    event.preventDefault();
    const { targetThreadId } = data;
    try {
      const client = await api();
      if (signal.aborted || root !== mounted()) return;
      if (!client) throw new Error("此版本的 T3 暂不支持远程聊天分支");
      await forkHostThread(client, splitKey(data.key), targetThreadId, signal);
      send(linkedEvents.result, { targetThreadId, ok: true });
    } catch (error) {
      send(linkedEvents.result, { targetThreadId, error: error.message, code: error.code });
    }
  });
  signal.addEventListener("abort", () => watch?.([]), { once: true });
}
