import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { compareVersions, latest, readRecords, recordsFile, stableTag, stampReadme, upstream, validDigest } from "./releases.mjs";

const bot = "github-actions[bot]";

export async function report({ repo, tag, digest, result, sha, run, records, request, read = path => readFile(path, "utf8") }) {
  assert.ok(stableTag.test(tag) && ["success", "failure"].includes(result));
  const main = await request("git/ref/heads/main");
  if (main.object.sha !== sha) return "main advanced during verification. Recheck on the new main.";
  const title = `T3 ${tag} compatibility check failed`, head = `automation/t3-${tag}`;
  const query = new URLSearchParams({ base: "main", head: `${repo.split("/")[0]}:${head}`, state: "open" });
  const [pull] = await request(`pulls?${query}`);
  if (pull) assert.ok(pull.user.login === bot && pull.head.repo.full_name === repo, "The report branch has a maintainer-owned PR");
  let issue;
  for (let page = 1; !issue; page++) {
    const issues = await request(`issues?state=all&creator=github-actions%5Bbot%5D&per_page=100&page=${page}`);
    issue = issues.find(item => !item.pull_request && item.title === title);
    if (issues.length < 100) break;
  }
  const release = `[T3 ${tag}](https://github.com/${upstream}/releases/tag/${tag})`;
  const evidence = `${release} · [Regression results and upstream impact](${run})`;
  if (result === "failure") {
    const body = `${evidence}\n\nInspect the failing step, adapt the affected feature and rerun **T3 stable compatibility** for \`${tag}\`. The verified version is unchanged.`;
    if (issue) await request(`issues/${issue.number}`, "PATCH", { state: "open", body });
    else await request("issues", "POST", { title, body });
    if (pull) await request(`pulls/${pull.number}`, "PATCH", { state: "closed" });
    return `Recorded a failed regression for ${tag}.`;
  }
  assert.ok(validDigest(digest), "Successful runs require the official asset digest");
  if (records[tag] === digest) {
    if (issue?.state === "open") await request(`issues/${issue.number}`, "PATCH", {
      state: "closed", state_reason: "completed", body: `${issue.body}\n\nPassed on recheck. ${evidence}` });
    return `${tag} passed. The recorded release is up to date.`;
  }

  const next = Object.fromEntries(Object.entries({ ...records, [tag]: digest }).sort(([left], [right]) => compareVersions(left, right)));
  const updates = [[recordsFile, JSON.stringify(next, null, 2) + "\n"]];
  for (const path of ["README.md", "README_EN.md"]) updates.push([path, stampReadme(await read(path), latest(next))]);
  const base = await request(`git/commits/${sha}`);
  const tree = await request("git/trees", "POST", { base_tree: base.tree.sha,
    tree: updates.map(([path, content]) => ({ path, mode: "100644", type: "blob", content })) });
  const ref = await request(`git/ref/heads/${head}`, "GET", undefined, true);
  const previous = ref && await request(`commits/${ref.object.sha}`);
  if (previous) assert.equal(previous.committer?.login, bot, "The report branch contains a maintainer commit");
  const message = `Verify compatibility with T3 ${tag}`;
  if (!previous || previous.commit.tree.sha !== tree.sha || !previous.parents.some(parent => parent.sha === sha)) {
    const parents = [...new Set([sha, ...(ref ? [ref.object.sha] : [])])];
    const identity = { name: bot, email: `41898282+${bot}@users.noreply.github.com` };
    const commit = await request("git/commits", "POST", { message, tree: tree.sha, parents, author: identity, committer: identity });
    if (ref) await request(`git/refs/heads/${head}`, "PATCH", { sha: commit.sha, force: false });
    else await request("git/refs", "POST", { sha: commit.sha, ref: `refs/heads/${head}` });
  }
  const body = `${evidence}\n\nThe release package passed the host and Edge checks. Review the upstream changes and the documented desktop-only checks before merging.${issue?.state === "open" ? `\n\nCloses #${issue.number}` : ""}`;
  if (pull) {
    if (pull.body !== body) await request(`pulls/${pull.number}`, "PATCH", { body });
  } else await request("pulls", "POST", { head, base: "main", title: message, body });
  return `Prepared the compatibility PR for ${tag}.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha,
    T3_TAG: tag, T3_DIGEST: digest, REGRESSION: result, GH_TOKEN: token } = process.env;
  const run = `https://github.com/${repo}/actions/runs/${id}/attempts/${attempt}`;
  async function request(path, method = "GET", body, optional = false) {
    const reply = await fetch(`https://api.github.com/repos/${repo}/${path}`, { method, redirect: "error",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    if (optional && reply.status === 404) return null;
    if (!reply.ok) throw new Error(`${method} ${path}: GitHub HTTP ${reply.status} — ${(await reply.json()).message}`);
    return reply.json();
  }
  console.log(await report({ repo, tag, digest, result, sha, run, records: await readRecords(), request }));
}
