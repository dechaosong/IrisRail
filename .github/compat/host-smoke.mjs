import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createRpc } from "../../src/adapters/rpc.mjs";
import { httpReader, shellData, threadData } from "../../src/adapters/snapshots.mjs";
import { hostDatabase } from "../../src/desktop/host-database.mjs";
import { telemetryEnvironment } from "../../src/desktop/host-privacy.mjs";
import { testEdgeExecutable } from "../../test/edge.mjs";
import { checkReleaseBridges } from "./release-bridges.mjs";
import { checkTurnFold } from "./turn-fold-smoke.mjs";
import { checkInterface } from "./ui-smoke.mjs";

const [directory, tag] = process.argv.slice(2);
assert.match(tag, /^v\d+\.\d+\.\d+$/);
const bundle = resolve(directory), executable = join(bundle, "t3");
const dir = await mkdtemp(join(tmpdir(), "irisrail-release-"));
const data = join(dir, "t3"), state = join(data, "userdata"), project = join(dir, "sample-project");
const env = { PATH: "/usr/bin:/bin", HOME: dir, TMPDIR: dir, ...telemetryEnvironment };
const execute = promisify(execFile);
let server, stopped, rpc;
try {
  const htmlFile = { name: "Field notes #1.html", marker: `<p>${randomUUID()}</p>` };
  htmlFile.path = join(project, htmlFile.name);
  await mkdir(project);
  await writeFile(htmlFile.path, `<!doctype html><title>Field notes</title>${htmlFile.marker}`);
  await mkdir(state, { recursive: true });
  await writeFile(join(state, "settings.json"), '{"enableProviderUpdateChecks":false}');
  const listener = createServer();
  await new Promise((done, reject) => listener.once("error", reject).listen(0, "127.0.0.1", done));
  const { port } = listener.address();
  await new Promise(done => listener.close(done));
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(executable, ["--base-dir", data, "--host", "127.0.0.1", "--port", String(port),
    "--auto-bootstrap-project-from-cwd", "--no-browser", project], { cwd: project, env, stdio: "ignore" });
  stopped = new Promise((done, reject) => server.once("error", reject).once("exit", done));
  const descriptor = await Promise.race([
    stopped.then(() => { throw new Error("Isolated T3 stopped before startup"); }),
    (async () => {
      const signal = AbortSignal.timeout(30000);
      while (true) {
        try { return await httpReader(origin, fetch).descriptor(signal); }
        catch (error) { if ((error.status && error.status !== 503) || signal.aborted) throw error; }
        await delay(200, undefined, { signal });
      }
    })()
  ]);
  assert.equal(descriptor.serverVersion, tag.slice(1));
  assert.equal(descriptor.orchestrationProtocolVersion, 2);
  const session = await execute(executable, ["auth", "pairing", "create", "--base-dir", data,
    "--scope", "orchestration:read", "--scope", "orchestration:operate", "--scope", "filesystem:read", "--ttl", "5m", "--json"],
  { cwd: project, env, timeout: 15000 }).catch(() => { throw new Error("Could not authorize the disposable T3 session"); });
  const signIn = await fetch(`${origin}/api/auth/browser-session`, { method: "POST", redirect: "error",
    headers: { "content-type": "application/json", origin }, body: JSON.stringify({ credential: JSON.parse(session.stdout).credential }) });
  assert.equal(signIn.status, 200, "isolated browser pairing");
  const cookie = signIn.headers.getSetCookie()[0].split(";")[0];
  const headers = { cookie, origin };
  const reader = httpReader(origin, fetch, { headers });
  rpc = createRpc({ origin, headers });
  const config = await rpc.first("subscribeServerConfig", { usageLimitSources: true });
  assert.equal(config.type, "snapshot");
  assert.ok(Array.isArray(config.config.providers));
  const shell = shellData(await reader.shell(new URLSearchParams()));
  const projectId = shell.projects.find(item => item.workspaceRoot === project)?.id;
  assert.ok(projectId, "bootstrap project in live shell");
  const threads = [
    { id: "sample-parent", title: "Field notes", provider: "codex" },
    { id: "sample-second", title: "Map index", provider: "claudeAgent" },
    { id: "sample-child", title: "Check the legend", provider: "claudeAgent" }
  ];
  for (const { id, title, provider } of threads) {
    await rpc.request("orchestration.dispatchCommand", { type: "thread.create", commandId: randomUUID(), threadId: id,
      createdBy: "user", creationSource: "web", projectId, title, modelSelection: { instanceId: provider, model: "sample" },
      runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null });
    assert.equal(threadData(await reader.detail(id), id)?.providerInstanceId, provider);
  }
  assert.equal((await reader.history(threads[0].id)).projection.thread.title, threads[0].title);
  const projection = shellData(await reader.shell(new URLSearchParams()));
  assert.ok(threads.every(item => projection.threads.some(thread => thread.id === item.id)));
  const database = await hostDatabase({ dir, stateDir: state, exec: execute }).inspect();
  assert.equal(database.deletedThreads, 0);
  assert.ok(database.databaseBytes > 0);
  console.log(`${tag}: live descriptor, protocol v2, config stream, shell, bounded detail, full history and SQLite passed`);
  const { chromium } = await import(pathToFileURL(join(bundle, "node_modules/playwright-core/index.mjs")).href);
  const browser = await chromium.launch({ channel: "msedge", executablePath: testEdgeExecutable,
    env: { ...process.env, HOME: dir, CFFIXED_USER_HOME: dir },
    args: ["--disable-background-networking", "--disable-component-update", "--use-mock-keychain"] });
  try {
    const equals = cookie.indexOf("=");
    const cookieForOrigin = { name: cookie.slice(0, equals), value: cookie.slice(equals + 1), url: origin, httpOnly: true };
    const options = { browser, origin, cookieForOrigin, environmentId: descriptor.environmentId, threads, dir };
    await checkReleaseBridges({ ...options, htmlFile });
    await checkInterface(options);
    await checkTurnFold({ ...options, threadId: threads[0].id, database: join(state, "statev2.sqlite") });
  } finally { await browser.close(); }
} finally {
  rpc?.close();
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    server.kill("SIGTERM");
    const timeout = setTimeout(() => server.kill("SIGKILL"), 5000);
    try { await stopped; } finally { clearTimeout(timeout); }
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
