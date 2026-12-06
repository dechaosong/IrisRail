import assert from "node:assert/strict";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { openHtmlInDefaultBrowser, openLocalHtml } from "../src/desktop/external-html.mjs";
import { servePage } from "./edge.mjs";
import { temporary } from "./fixtures.mjs";

async function fixture(t) {
  const workspaceRoot = await realpath(await temporary(t));
  const name = "菜单 demo #1.htm";
  await mkdir(join(workspaceRoot, "samples"));
  const path = join(workspaceRoot, "samples", name);
  await writeFile(path, "<!doctype html><title>Demo</title>");
  const file = await stat(path, { bigint: true });
  const state = { connection: "connected", environmentId: "fixture", connectionGeneration: "one" };
  const reply = { status: 200, headers: { "content-type": "text/html; charset=utf-8" } };
  const requests = [], launched = [];
  const origin = await servePage(t, (request, response) => {
    requests.push(request.url);
    reply.beforeResponse?.();
    response.writeHead(reply.status, reply.headers).end("<!doctype html>");
  });
  const session = { origin: () => origin, status: () => ({ ...state }) };
  const admission = { valid: () => true, signal: new AbortController().signal };
  const signFixture = claims => {
    const encoded = Buffer.from(JSON.stringify({ version: 1, expiresAt: Date.now() + 60000, ...claims })).toString("base64url");
    return `${origin}/api/assets/${encoded}.mock/${encodeURIComponent(name)}`;
  };
  const workspace = { kind: "workspace-file", workspaceRoot, baseRelativePath: "samples", entryFileName: name };
  const media = { kind: "media-file-exact", filePath: path, device: String(file.dev), inode: String(file.ino) };
  const open = (url, environmentId = "fixture") => openLocalHtml({ environmentId, url }, session, admission,
    async (fileUrl, valid) => { assert.ok(valid()); launched.push(fileUrl.href); });
  return { path, signFixture, open, workspace, media, state, admission, reply, launched, requests };
}

test("verified workspace and exact media HTML reach the original file URL with the fragment and search intact", async t => {
  const f = await fixture(t);
  for (const claims of [f.workspace, f.media]) {
    assert.deepEqual(await f.open(f.signFixture(claims) + "?mode=1#anchor"), { handled: true });
  }
  assert.deepEqual(f.launched, Array(2).fill(pathToFileURL(f.path).href + "?mode=1#anchor"));
  assert.equal(f.requests.length, 2);
});

test("local HTML requires a connected matching environment and its own loopback asset endpoint", async t => {
  const f = await fixture(t), url = f.signFixture(f.workspace);
  for (const other of [pathToFileURL(f.path).href, "data:text/html,example", "https://remote.example/guide.html", new URL("/guide.html", url).href]) {
    assert.deepEqual(await f.open(other), { handled: false });
  }
  assert.deepEqual(await f.open(url, "remote"), { handled: false });
  f.state.connection = "disconnected";
  assert.deepEqual(await f.open(url), { handled: false });
  assert.deepEqual(f.requests, []); assert.deepEqual(f.launched, []);
});

test("host denial, expiry, redirects, attachment disposition and non-HTML responses never launch a file", async t => {
  const f = await fixture(t), url = f.signFixture(f.workspace);
  f.reply.status = 403; await assert.rejects(f.open(url), /unavailable/);
  f.reply.status = 302; f.reply.headers.location = "/other"; await assert.rejects(f.open(url));
  assert.equal(f.requests.length, 2);
  f.reply.status = 200;
  await assert.rejects(f.open(f.signFixture({ ...f.workspace, expiresAt: 1 })), /expired/);
  f.reply.headers["content-disposition"] = "attachment; filename=guide.htm";
  assert.deepEqual(await f.open(url), { handled: false });
  delete f.reply.headers["content-disposition"];
  f.reply.headers["content-type"] = "text/plain";
  assert.deepEqual(await f.open(url), { handled: false });
  assert.deepEqual(f.launched, []);
});

test("changed file identity, workspace containment and revoked window or disconnected session are rechecked", async t => {
  const f = await fixture(t);
  await assert.rejects(f.open(f.signFixture({ ...f.media, inode: "different" })), /changed/);
  await mkdir(join(f.workspace.workspaceRoot, "other"));
  await assert.rejects(f.open(f.signFixture({ ...f.workspace, workspaceRoot: join(f.workspace.workspaceRoot, "other"),
    baseRelativePath: "../samples" })), /Invalid workspace HTML/);
  const url = f.signFixture(f.workspace);
  f.reply.beforeResponse = () => { f.state.connectionGeneration = "two"; };
  await assert.rejects(f.open(url), /environment changed/);
  f.reply.beforeResponse = () => { f.state.connection = "disconnected"; };
  await assert.rejects(f.open(url), /environment changed/);
  f.state.connection = "connected";
  f.reply.beforeResponse = () => { f.admission.valid = () => false; };
  await assert.rejects(f.open(url), /Window/);
  assert.deepEqual(f.launched, []);
});

test("macOS opens an encoded file URL in the default HTTPS application after checking the grant again", async () => {
  const calls = [], app = "/Applications/Example Browser.app", file = pathToFileURL("/tmp/a #中.html");
  const execute = async (bin, args) => { calls.push([bin, args]); return { stdout: `${app}\n` }; };
  await openHtmlInDefaultBrowser(file, () => true, execute);
  assert.equal(calls[0][0], "/usr/bin/osascript"); assert.match(calls[0][1].at(-1), /URLForApplicationToOpenURL/);
  assert.deepEqual(calls[1], ["/usr/bin/open", ["-a", app, file.href]]);
  calls.length = 0;
  await assert.rejects(openHtmlInDefaultBrowser(file, () => false, execute));
  assert.equal(calls.length, 1);
});
