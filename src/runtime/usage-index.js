// One record per T3 session and reading mode. The current shell supplies titles and
// project membership. Only date/model buckets and their coverage are retained here.
const table = "sessions";
const modeKey = "irisrail.usage-history-mode.v1";

export function usageIndex(page) {
  let opening, mode = "recent";
  const scopes = new Map();
  try { if (page.localStorage.getItem(modeKey) === "full") mode = "full"; } catch {}

  function database() {
    opening ??= new Promise((resolve, reject) => {
      const request = page.indexedDB.open("irisrail.usage-statistics.v1", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(table, { keyPath:["scope", "id"] });
        store.createIndex("scope", "scope");
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(() => null);
    return opening;
  }

  function forScope(environment, timeZone, mode) {
    const key = JSON.stringify([environment, timeZone, mode]);
    if (scopes.has(key)) return scopes.get(key);
    const entries = new Map();
    const index = { entries, loaded:false, persistent:true };
    scopes.set(key, index);
    index.ready = database().then(db => {
      if (!db) throw new Error("IndexedDB unavailable");
      return new Promise((resolve, reject) => {
        const request = db.transaction(table).objectStore(table).index("scope").getAll(key);
        request.onsuccess = () => {
          for (const entry of request.result) entries.set(entry.id, entry);
          resolve();
        };
        request.onerror = () => reject(request.error);
      });
    }).catch(() => { index.persistent = false; }).finally(() => { index.loaded = true; });

    // Compare and replace atomically when two windows have read the same session.
    function write(id, change) {
      void database().then(db => {
        if (!db) return;
        const tx = db.transaction(table, "readwrite");
        const store = tx.objectStore(table);
        const request = store.get([key, id]);
        request.onsuccess = () => change(store, request.result);
        tx.onabort = () => { index.persistent = false; };
      }).catch(() => { index.persistent = false; });
    }
    index.save = (id, revision, started, { buckets, missingRuns, cropped, truncated, limitReason, snapshotSequence }) => {
      const entry = { scope:key, id, revision, started, snapshotSequence,
        data:{ buckets, missingRuns, cropped, ...(truncated && { truncated, limitReason }) } };
      // Responses from simultaneous windows can arrive in a different order to their snapshots.
      const newer = prior => prior && (prior.snapshotSequence != null && snapshotSequence != null && prior.snapshotSequence !== snapshotSequence
        ? prior.snapshotSequence > snapshotSequence : prior.started > started);
      if (newer(entries.get(id))) return;
      entries.set(id, entry);
      write(id, (store, prior) => {
        if (!newer(prior)) store.put(entry);
        else if (entries.get(id) === entry) entries.set(id, prior);
      });
    };
    index.prune = ids => {
      for (const [id, entry] of entries) {
        if (ids.has(id)) continue;
        entries.delete(id);
        write(id, (store, prior) => {
          if (prior && prior.started <= entry.started) store.delete([key, id]);
        });
      }
    };
    return index;
  }
  return { forScope, mode:() => mode, setMode(value) {
    mode = value === "full" ? "full" : "recent";
    try { page.localStorage.setItem(modeKey, mode); } catch {}
  } };
}
