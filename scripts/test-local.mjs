import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";

const files = new Set(["test/desktop-build.test.mjs", ...process.argv.slice(2)].map(file => resolve(file)));
// Node can silently ignore an unmatched test path when another path matches.
for (const file of files) {
  if (!file.endsWith(".test.mjs") || !statSync(file).isFile()) throw new Error(`Expected a test file: ${file}`);
}

const run = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], { stdio: "inherit" });
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
