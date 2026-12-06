import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { servePage, withEdge } from "./edge.mjs";

// SidebarThreadRow.tsx v0.1.14 uses the same tooltip wrapper for devices, branches and drafts.
const muted = "size-3.5 shrink-0 text-icon-muted";
const icon = (classes, shape = {}) => `<svg aria-hidden="true" width="14" height="14" class="${classes}" ${shape.attrs ?? ""}>${shape.children ?? ""}</svg>`;
const linux = { attrs: 'viewBox="-2 -2 28 28" fill="currentColor"', children: "<path />" };
const mac = height => ({ attrs: 'viewBox="0 0 24 24" stroke-width="1.75"', children: `<rect width="18" height="${height}"/>` });
const compact = (kind, label, classes, extra = "", count = "", shape) => `<span data-kind="${kind}" role="img" aria-label="${label}"
  class="inline-flex shrink-0 items-center${count ? " gap-1 text-secondary-label text-xs" : ""}" ${extra}>${icon(classes, shape)}${count}</span>`;
function threadRow(environment) {
  return `<li data-thread-item="${environment}:one"><div role="button" data-sidebar-row data-testid="sidebar-row-card"><div>
    <div>${["server", "cloud", "monitor", "laptop"].map(name => compact("device", name, `lucide lucide-${name} ${muted}`)).join("")}
      ${compact("device", "Linux", muted, "", "", linux)}
      ${compact("device", "Mini PC", muted, "", "", mac(12))}
      ${compact("device", "Workstation", muted, "", "", mac(14))}
      ${compact("other", "Other indicator", muted)}
      ${compact("branch", "main", "lucide lucide-git-branch size-3 shrink-0 text-icon-muted")}
      <span data-kind="worktree" role="img" aria-label="Worktree: sample (main)" data-testid="thread-worktree-one"
        class="inline-flex items-center justify-center">${icon(`lucide lucide-folder-git-2 ${muted}`)}</span>
      ${compact("draft", "Unsent draft", "lucide lucide-square-pen size-3 shrink-0 text-warning-foreground", 'data-testid="sidebar-draft-indicator-one"')}
      ${compact("subagents", "2 subagents", `lucide lucide-bot ${muted}`, "", "2")}</div>
    <div><span>Conversation</span><span data-kind="time" class="min-w-0 shrink-[0.01] truncate text-secondary-label text-xs tabular-nums">1m</span></div>
    <div class="mt-0.5 flex min-h-4"><span data-kind="device" class="flex items-center gap-1.5 text-secondary-label text-xs">
      ${icon(muted, linux)}<span class="min-w-0 truncate">Machine</span></span></div>
    </div></div></li>`;
}
const markup = `<!doctype html><link rel="stylesheet" href="/runtime/rows.css"><ul>${threadRow("local")}${threadRow("remote")}
  <li><div role="button" data-sidebar-row="draft:sample" data-testid="sidebar-draft-row"><div>
    <div>${icon("lucide lucide-square-pen size-3 shrink-0 text-warning-foreground")}</div><div class="mt-0.5 truncate">Draft preview</div>
  </div></div></li></ul>`;

test("v0.1.14 configurable rows preserve branch, worktree, draft and task icons when hiding local devices", async t => {
  const origin = await servePage(t, async (request, response) => {
    if (request.url === "/") return response.writeHead(200, { "content-type": "text/html" }).end(markup);
    if (!/^\/(runtime|adapters)\/[\w-]+\.(css|m?js)$/.test(request.url)) return response.writeHead(404).end();
    const file = new URL(`../src${request.url}`, import.meta.url);
    response.writeHead(200, { "content-type": request.url.endsWith(".css") ? "text/css" : "text/javascript" }).end(await readFile(file));
  });
  await withEdge(t, origin + "/", async page => {
    for (const mode of ["relative", "duration", "hidden", "relative"]) {
      const hideDevices = mode !== "relative";
      const result = await page.evaluate(async (mode, hideDevices) => {
        const { decorateRows } = await import("/runtime/rows.js");
        decorateRows(document.querySelector("ul"), new Map(), { status: true, hideLocalMachine: hideDevices,
          duration: mode === "duration", hideNativeTimestamp: mode === "hidden" }, new Map([["local:one", "2m 05s"]]), "local");
        const visible = node => node.checkVisibility({ visibilityProperty: true });
        const local = document.querySelector('li[data-thread-item="local:one"]'), time = local.querySelector('[data-kind="time"]');
        const devices = env => [...document.querySelectorAll(`[data-thread-item="${env}:one"] [data-kind="device"]`)].map(visible);
        const draft = document.querySelector('[data-testid="sidebar-draft-row"]');
        return { local: devices("local"), remote: devices("remote"),
          visibleIcons: [...local.querySelectorAll("[data-kind]:not([data-kind=device]) > svg")].filter(visible).map(svg => svg.parentNode.dataset.kind),
          markedDraft: local.dataset.irisrailState, standalone: draft.parentNode.dataset.irisrailState,
          draftVisible: visible(draft.querySelector("svg")) && visible(draft.querySelector(".truncate")),
          timeVisible: visible(time), nativeFont: parseFloat(getComputedStyle(time).fontSize),
          replacement: getComputedStyle(time, "::before").content, replacementFont: parseFloat(getComputedStyle(time, "::before").fontSize) };
      }, mode, hideDevices);
      assert.deepEqual(result.local, Array(8).fill(!hideDevices));
      assert.deepEqual(result.remote, Array(8).fill(true));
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
