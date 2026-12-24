import { parentPort } from "node:worker_threads";
import { createUsageScanner } from "./scan.mjs";

const scan = createUsageScanner();
parentPort.on("message", async options => {
  try { parentPort.postMessage({ result:await scan(options) }); }
  catch { parentPort.postMessage({ failed:true }); }
});
