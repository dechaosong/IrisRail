import { Worker } from "node:worker_threads";

// Bound the lifetime of the in-memory file index. Only one scan runs at once.
// On revocation the worker and its cache are discarded, including queued work.
export function usageClient() {
  let worker, idle, pending = Promise.resolve();
  function stop() {
    clearTimeout(idle);
    const old = worker;
    worker = undefined;
    void old?.terminate();
  }
  async function run(options, signal) {
    signal.throwIfAborted();
    clearTimeout(idle);
    if (!worker) {
      worker = new Worker(new URL("worker.mjs", import.meta.url));
      worker.on("error", stop);
    }
    const active = worker;
    return new Promise((resolve, reject) => {
      function finish(error, result) {
        signal.removeEventListener("abort", abort);
        active.off("message", receive);
        active.off("exit", exit);
        if (worker === active) {
          if (error) stop();
          else idle = setTimeout(stop, 90000).unref();
        }
        if (error) reject(error);
        else resolve(result);
      }
      function abort() { finish(signal.reason); }
      function exit() { finish(Error("usage_worker_closed")); }
      function receive({ failed, result }) { finish(failed && Error("usage_unavailable"), result); }
      signal.addEventListener("abort", abort, { once:true });
      active.once("message", receive);
      active.once("exit", exit);
      active.postMessage(options);
    });
  }
  return {
    read(options, signal) {
      const result = pending.then(() => run(options, signal));
      pending = result.catch(() => {});
      return result;
    },
    stop
  };
}
