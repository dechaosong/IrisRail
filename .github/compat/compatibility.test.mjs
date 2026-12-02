import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assetName, candidates, impact, latest, readRecords, recordsFile, stampReadme, validDigest } from "./releases.mjs";
import { report } from "./report.mjs";

const digest = `sha256:${"a".repeat(64)}`;
const records = { "v0.1.8": digest, "v0.1.10": digest };
const published = tag => ({ tag_name: tag, draft: false, prerelease: false, published_at: "2026-01-01T00:00:00Z",
  assets: [{ name: assetName(tag), digest }] });

test("discover every unverified stable release, including a gap below the latest verified one", async () => {
  const tags = ["v0.1.7", "v0.1.8", "v0.1.9", "v0.1.10", "v0.1.11-nightly.1", "v0.1.12", "v0.1.12", "v0.1.13", "v0.1.14", "v0.1.15"];
  const release = async tag => tag === "v0.1.13" ? null : { ...published(tag),
    draft: tag === "v0.1.14", prerelease: tag === "v0.1.15" };
  assert.deepEqual(await candidates({ records, tags, release }), [
    { tag: "v0.1.9", base: "v0.1.8", digest }, { tag: "v0.1.12", base: "v0.1.10", digest }
  ]);
});

test("manual reruns check tag, publication, channel and checksum metadata", async () => {
  for (const requested of ["nightly", "v0.1.11-nightly.1", "v0.1.11-rc.1", "refs/heads/main", "v01.2.3"]) {
    await assert.rejects(candidates({ records, requested, release: () => assert.fail("No release lookup expected") }), /stable release tag/);
  }
  const requested = "v0.1.10";
  for (const patch of [{ draft: true }, { prerelease: true }, { name: "Nightly build" }, { published_at: null }, { tag_name: "v0.1.11" }]) {
    await assert.rejects(candidates({ records, requested, release: () => ({ ...published(requested), ...patch }) }), /not a published stable/);
  }
  assert.deepEqual(await candidates({ records, requested, release: published }), [{ tag: requested, base: "v0.1.8", digest }]);
  assert.equal((await candidates({ records, requested, release: tag => ({ ...published(tag), assets: [] }) }))[0].digest, "");
});

test("impact includes renamed paths and flags truncated comparisons", () => {
  const areas = impact([{ filename: "apps/web/src/NewLayout.tsx", previous_filename: "apps/web/src/Sidebar.tsx" },
    { filename: "apps/server/src/provider/usage.ts" }]);
  assert.ok(areas.some(name => name.includes("Sidebar")) && areas.some(name => name.includes("Quota")));
  assert.match(impact(Array(300).fill({ filename: "other" })).at(-1), /limit/);
});

test("both READMEs carry the verified release independently of the screenshot captions", async () => {
  const registry = await readRecords();
  assert.ok(Object.values(registry).every(validDigest));
  for (const file of ["README.md", "README_EN.md"]) {
    const text = await readFile(file, "utf8");
    assert.equal(stampReadme(text, latest(registry)), text);
    const updated = stampReadme(text, "v123.456.789").split("\n");
    assert.equal(text.split("\n").filter((line, index) => line !== updated[index]).length, 1);
  }
});

const tag = "v0.1.9", sha = "main-sha", repo = "example/IrisRail", run = "https://example.test/run";
const sample = { repo, tag, sha, run, digest, records, result: "success",
  read: async () => "Release <!-- t3-stable -->`0.1.10`<!-- /t3-stable -->" };
function repository() {
  const state = { issues: [], pulls: [], writes: [] };
  async function request(path, method = "GET", body) {
    if (method !== "GET") state.writes.push([path, method]);
    if (path === "git/ref/heads/main") return { object: { sha } };
    if (path.startsWith("pulls?")) return state.pulls.filter(item => item.state === "open");
    if (path.startsWith("issues?")) return state.issues;
    if (path === "issues") return state.issues.push({ ...body, state: "open", number: 7 });
    if (path === "issues/7") return Object.assign(state.issues[0], body);
    if (path === `git/commits/${sha}`) return { tree: { sha: "base-tree" } };
    if (path === "git/trees") { state.tree = body.tree; return { sha: "report-tree" }; }
    if (path.startsWith("git/ref/heads/automation/")) return state.commit ? { object: { sha: "candidate" } } : null;
    if (path === "git/commits") { state.commit = body; return { sha: "candidate" }; }
    if (path === "git/refs") { assert.match(body.ref, /^refs\/heads\/automation\//); return {}; }
    if (path === "commits/candidate") return { committer: { login: "github-actions[bot]" },
      commit: { tree: { sha: state.commit.tree } }, parents: state.commit.parents.map(sha => ({ sha })) };
    if (path === "pulls") return state.pulls.push({ ...body, state: "open", number: 8,
      user: { login: "github-actions[bot]" }, head: { repo: { full_name: repo } } });
    if (path === "pulls/8") return Object.assign(state.pulls[0], body);
    assert.fail(`Unexpected ${method} ${path}`);
  }
  return { state, request };
}

test("failed retries share an issue, success proposes a single PR and never downgrades the README", async () => {
  const { state, request } = repository();
  for (const result of ["failure", "failure", "success", "success"]) await report({ ...sample, request, result });
  assert.equal(state.issues.length, 1);
  assert.equal(state.pulls.length, 1);
  assert.match(state.pulls[0].body, /Closes #7/);
  assert.equal(state.writes.filter(([path]) => path === "git/commits").length, 1);
  assert.deepEqual(Object.keys(JSON.parse(state.tree.find(file => file.path === recordsFile).content)), ["v0.1.8", tag, "v0.1.10"]);
  assert.ok(state.tree.filter(file => file.path.startsWith("README")).every(file => file.content.includes("`0.1.10`")));
  await report({ ...sample, request, result: "failure" });
  assert.equal(state.pulls[0].state, "closed");
  assert.equal(state.issues[0].state, "open");
  await report({ ...sample, request, records: { ...records, [tag]: digest } });
  assert.equal(state.issues[0].state, "closed");
});

test("outdated runs and successful checks for an already recorded release make no changes", async () => {
  const { state, request } = repository();
  await report({ ...sample, request, sha: "old-sha" });
  await report({ ...sample, request, tag: "v0.1.10" });
  assert.deepEqual(state.writes, []);
});
