import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { servePage, withEdge } from "./edge.mjs";

// T3 0.1.15 uses the same compact tooltip wrapper for devices, branches and drafts.
const muted = "size-3.5 shrink-0 text-icon-muted";
const icon = (classes, shape = {}) => `<svg aria-hidden="true" width="14" height="14" class="${classes}" ${shape.attrs ?? ""}>${shape.children ?? ""}</svg>`;
const linux = { attrs: 'viewBox="-2 -2 28 28" fill="currentColor"', children: "<path />" };
const mac = height => ({ attrs: 'viewBox="0 0 24 24" stroke-width="1.75"', children: `<rect width="18" height="${height}"/>` });
const machineIcons = [
  ...["server", "cloud", "monitor", "laptop"].map(kind => [kind, `lucide lucide-${kind} ${muted}`]),
  ["linux", muted, linux], ["mac-mini", muted, mac(12)], ["mac-studio", muted, mac(14)]
];
const environments = { local: "Desk", remote: "Build server" };
const compact = (kind, label, classes, extra = "", count = "", shape) => `<span data-kind="${kind}" role="img" aria-label="${label}"
  class="inline-flex shrink-0 items-center${count ? " gap-1 text-secondary-label text-xs" : ""}" ${extra}>${icon(classes, shape)}${count}</span>`;
function threadRow(key, device) {
  return `<li data-thread-item="${key}"><div role="button" data-sidebar-row data-testid="sidebar-row-card"><div>
    <div>${compact("other", "Other indicator", muted)}
      ${compact("branch", "main", "lucide lucide-git-branch size-3 shrink-0 text-icon-muted")}
      <span data-kind="worktree" role="img" aria-label="Worktree: sample (main)" data-testid="thread-worktree-one"
        class="inline-flex items-center justify-center">${icon(`lucide lucide-folder-git-2 ${muted}`)}</span>
      ${compact("draft", "Unsent draft", "lucide lucide-square-pen size-3 shrink-0 text-warning-foreground", 'data-testid="sidebar-draft-indicator-one"')}
      ${compact("subagents", "2 subagents", `lucide lucide-bot ${muted}`, "", "2")}</div>
    <div><span>Conversation</span><span data-kind="time" class="min-w-0 shrink-[0.01] truncate text-secondary-label text-xs tabular-nums">1m</span></div>
    <div data-device-line class="mt-0.5 flex min-h-4">${device}</div>
    </div></div></li>`;
}
function hostRows(environment, name) {
  const wide = `<span data-kind="device" class="flex items-center gap-1.5 text-secondary-label text-xs">
    ${icon(muted, linux)}<span class="min-w-0 truncate">${name}</span></span>`;
  return [
    threadRow(`${environment}:wide`, wide),
    ...machineIcons.map(([kind, classes, shape]) => threadRow(`${environment}:${kind}`, compact("device", name, classes, "", "", shape))),
    threadRow(`${environment}:hidden`, "")
  ].join("");
}
const markup = `<!doctype html><link rel="stylesheet" href="/runtime/rows.css"><ul>${Object.entries(environments).map(([id, name]) => hostRows(id, name)).join("")}
  <li><div role="button" data-sidebar-row="draft:sample" data-testid="sidebar-draft-row"><div>
    <div>${icon("lucide lucide-square-pen size-3 shrink-0 text-warning-foreground")}</div><div class="mt-0.5 truncate">Draft preview</div>
  </div></div></li></ul>`;

test("T3 0.1.15 controls local and remote device names and icons across IrisRail timestamp modes", async t => {
  const origin = await servePage(t, async (request, response) => {
    if (request.url === "/") return response.writeHead(200, { "content-type": "text/html" }).end(markup);
    if (!/^\/(runtime|adapters)\/[\w-]+\.(css|m?js)$/.test(request.url)) return response.writeHead(404).end();
    const file = new URL(`../src${request.url}`, import.meta.url);
    response.writeHead(200, { "content-type": request.url.endsWith(".css") ? "text/css" : "text/javascript" }).end(await readFile(file));
  });
  await withEdge(t, origin + "/", async page => {
    for (const mode of ["relative", "duration", "hidden", "relative"]) {
      const result = await page.evaluate(async mode => {
        const { decorateRows } = await import("/runtime/rows.js");
        decorateRows(document.querySelector("ul"), new Map(), { status: true,
          duration: mode === "duration", hideNativeTimestamp: mode === "hidden" }, new Map([["local:wide", "2m 05s"]]));
        const visible = node => node.checkVisibility({ visibilityProperty: true });
        const local = document.querySelector('li[data-thread-item="local:wide"]'), time = local.querySelector('[data-kind="time"]');
        const devices = {};
        for (const row of document.querySelectorAll("li[data-thread-item]")) {
          const line = row.querySelector("[data-device-line]"), svg = line.querySelector("svg");
          devices[row.dataset.threadItem] = {
            iconVisible: !!svg && visible(svg), visibleName: line.innerText.trim(),
            accessibleName: line.querySelector('[role="img"]')?.ariaLabel ?? null
          };
        }
        const draft = document.querySelector('[data-testid="sidebar-draft-row"]');
        return { devices,
          visibleIcons: [...local.querySelectorAll("[data-kind]:not([data-kind=device]) > svg")].filter(visible).map(svg => svg.parentNode.dataset.kind),
          markedDraft: local.dataset.irisrailState, standalone: draft.parentNode.dataset.irisrailState,
          draftVisible: visible(draft.querySelector("svg")) && visible(draft.querySelector(".truncate")),
          timeVisible: visible(time), nativeFont: parseFloat(getComputedStyle(time).fontSize),
          replacement: getComputedStyle(time, "::before").content, replacementFont: parseFloat(getComputedStyle(time, "::before").fontSize) };
      }, mode);
      for (const [env, name] of Object.entries(environments)) {
        assert.deepEqual(result.devices[`${env}:wide`], { iconVisible: true, visibleName: name, accessibleName: null });
        for (const [kind] of machineIcons) {
          assert.deepEqual(result.devices[`${env}:${kind}`], { iconVisible: true, visibleName: "", accessibleName: name }, `${env} ${kind} ${mode}`);
        }
        assert.deepEqual(result.devices[`${env}:hidden`], { iconVisible: false, visibleName: "", accessibleName: null });
      }
      assert.deepEqual(result.visibleIcons, ["other", "branch", "worktree", "draft", "subagents"]);
      assert.equal(result.markedDraft, "draft");
      assert.equal(result.standalone, "draft");
      assert.equal(result.draftVisible, true);
      assert.equal(result.timeVisible, mode !== "hidden");
      assert.equal(result.nativeFont === 0, mode === "duration");
      assert.equal(result.replacement, mode === "duration" ? '"2m 05s"' : "none");
      if (mode === "duration") assert.ok(result.replacementFont > 0);
    }
  });
});
