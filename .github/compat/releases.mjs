import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const upstream = "pingdotgg/t3code";
export const recordsFile = "docs/t3-compatibility.json";
export const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const compareVersions = (left, right) => left.localeCompare(right, "en", { numeric: true });
export const readRecords = async () => JSON.parse(await readFile(recordsFile, "utf8"));
export const latest = records => Object.keys(records).sort(compareVersions).at(-1);
export const assetName = tag => `t3-${tag.slice(1)}-darwin-arm64.tar.gz`;
export const validDigest = digest => /^sha256:[a-f0-9]{64}$/.test(digest);

export async function api(path) {
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  const reply = await fetch(`https://api.github.com/repos/${upstream}/${path}`, { headers, signal: AbortSignal.timeout(30000) });
  if (reply.status === 404) return null;
  if (!reply.ok) throw new Error(`GitHub ${path}: HTTP ${reply.status}`);
  return reply.json();
}

export async function candidates({ records, tags, requested, release }) {
  const known = Object.keys(records).sort(compareVersions);
  assert.ok(known.length && known.every(tag => stableTag.test(tag)), "Invalid compatibility record");
  if (requested && !stableTag.test(requested)) throw new Error("Use a stable release tag such as v0.1.13");
  const selected = requested ? [requested] : [...new Set(tags)]
    .filter(tag => stableTag.test(tag) && compareVersions(tag, known[0]) >= 0 && !Object.hasOwn(records, tag)).sort(compareVersions);
  const releases = [];
  for (const tag of selected) {
    const data = await release(tag);
    if (!data || data.tag_name !== tag || data.draft !== false || data.prerelease !== false ||
        !data.published_at || /\bnightly\b/i.test(data.name ?? "")) {
      if (requested) throw new Error(`${tag} is not a published stable release`);
      continue;
    }
    const digest = data.assets.find(asset => asset.name === assetName(tag))?.digest;
    releases.push({ tag, digest: validDigest(digest) ? digest : "",
      base: known.filter(version => compareVersions(version, tag) < 0).at(-1) ?? tag });
  }
  return releases;
}

const surfaces = [
  ["Sidebar, related chats and native panels", /(?:sidebar|rightpanel|sidechat|subagent|delegat|threadlist)/i],
  ["Composer, context and Markdown export", /(?:composer|contextusage|message|transcript|timeline|threadhistory)/i],
  ["Quota and provider instances", /(?:provider|usage|quota|limits|modelselection)/i],
  ["Connection, protocol and snapshots", /(?:orchestration|auth|websocket|packages\/(?:contracts|client-runtime)\/)/i],
  ["Desktop, privacy and local storage", /(?:apps\/desktop\/|persistence|migration|telemetry|observability|sqlite)/i]
];

export function impact(files) {
  const paths = files.flatMap(file => [file.filename, file.previous_filename].filter(Boolean));
  const areas = surfaces.filter(([, pattern]) => paths.some(path => pattern.test(path))).map(([name]) => name);
  return [...areas, ...(files.length >= 300 ? ["The compare API file limit was reached. Inspect the full upstream diff."] : [])];
}

export function stampReadme(content, tag) {
  const marker = /<!-- t3-stable -->`[\d.]+`<!-- \/t3-stable -->/g;
  assert.equal([...content.matchAll(marker)].length, 1, "Expected one verified release marker");
  return content.replace(marker, `<!-- t3-stable -->\`${tag.slice(1)}\`<!-- /t3-stable -->`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const records = await readRecords();
  if (process.argv[2] === "discover") {
    let requested = process.env.T3_TAG;
    if (process.env.GITHUB_EVENT_NAME === "pull_request") requested = latest(records);
    if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch" && !requested) requested = (await api("releases/latest")).tag_name;
    const refs = requested ? "" : execFileSync("git", ["ls-remote", "--tags", "--refs",
      `https://github.com/${upstream}.git`, "refs/tags/v*"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    const tags = refs.trim().split("\n").map(line => line.split("refs/tags/")[1]).filter(Boolean);
    if (!requested) assert.ok(tags.includes(latest(records)), "Verified release tag missing from upstream");
    const matrix = await candidates({ records, tags, requested, release: tag => api(`releases/tags/${tag}`) });
    console.log(matrix.length ? `Stable releases to check: ${matrix.map(item => item.tag).join(", ")}` : "No unverified stable releases.");
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\n`);
  } else if (process.argv[2] === "impact") {
    const { T3_BASE: base, T3_TAG: tag } = process.env;
    assert.ok(stableTag.test(base) && stableTag.test(tag));
    const links = [`[Release notes](https://github.com/${upstream}/releases/tag/${tag})`];
    let areas = [];
    if (base !== tag) {
      links.push(`[Changes since ${base}](https://github.com/${upstream}/compare/${base}...${tag})`);
      try {
        const diff = await api(`compare/${base}...${tag}?per_page=1`);
        areas = impact(diff.files);
      } catch { areas = ["The upstream diff is unavailable. Inspect the release notes."]; }
    }
    const summary = [`### T3 Code ${tag}`, "", links.join(" · "), "",
      ...areas.map(area => `- ${area}`), "", "All core regression checks run regardless of the changed paths.", ""].join("\n");
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  } else throw new Error("Expected discover or impact");
}
