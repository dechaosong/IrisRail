import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { servePage, withEdge } from "./edge.mjs";
import { replyRow, replySnapshot } from "./reply-usage-fixture.mjs";
import { shell, sample } from "./fixtures.mjs";

const button = 'main .ir-reply-usage';
const built = process.env.IRISRAIL_TEST_REPLY_SOURCE !== "1";
test(`${built ? "built" : "source"} runtime mounts at both native timestamps, isolates panes and reuses the restored history`, { timeout: 60_000 }, async t => {
  const main = replySnapshot(), child = replySnapshot("child", 2400000), histories = [], details = [];
  let holdDetail;
  const childRun = child.projection.runs[0];
  childRun.completedAt = new Date(Date.parse(childRun.startedAt) + 5400000).toISOString();
  const origin = await servePage(t, async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    if (/^\/src\/(?:[\w-]+\/)*[\w-]+\.m?js$/.test(path)) {
      const source = await readFile(new URL(".." + path, import.meta.url));
      return res.writeHead(200, { "Content-Type": "text/javascript" }).end(source);
    }
    if (built && path === "/runtime.js") return res.writeHead(200, { "Content-Type": "text/javascript" }).end(await readFile(new URL("../dist/ui-runtime.js", import.meta.url)));
    if (path === "/package.json") return res.writeHead(200, { "Content-Type": "application/json" }).end(await readFile(new URL("../package.json", import.meta.url)));
    if (path === "/a/main") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
      html {color-scheme:light dark;font:14px system-ui} body{margin:8px} .flex{display:flex;align-items:center;gap:8px;font-size:12px} .flex p{margin:0} </style>
      <div id="root"><div data-chat-header></div><main>${replyRow()}</main><aside data-side-chat-pane="child">${replyRow("message", "child")}</aside></div>
      <script type="module">
      localStorage.setItem('irisrail.pluginUpdates.v1','{"daily":false}');
      window.setPreference = patch => { const key='irisrail.settings.v1'; localStorage.setItem(key,JSON.stringify({...JSON.parse(localStorage.getItem(key)),...patch})); dispatchEvent(new StorageEvent('storage',{key})); };
      ${built ? 'await import("/runtime.js"); window.installed = !!document.getElementById("irisrail-root");' : 'const {install} = await import("/src/runtime/index.js"); window.installed = install(window);'}</script>`);
    res.setHeader("Content-Type", "application/json");
    if (path === "/.well-known/t3/environment") return res.end(JSON.stringify({ environmentId: "a", orchestrationProtocolVersion: 2 }));
    if (path === "/api/orchestration/shell") {
      const data = shell(sample("main")); data.threads.push(sample("child")); return res.end(JSON.stringify(data));
    }
    const match = /^\/api\/orchestration\/threads\/(main|child)(\/bounded)?$/.exec(path);
    if (match) {
      const snapshot = match[1] === "child" ? child : main;
      (match[2] ? details : histories).push(match[1]);
      const body = JSON.stringify(match[2] ? { ...snapshot, hasMoreHistory: true } : snapshot);
      if (match[2] && holdDetail?.threadId === match[1]) {
        const { captured, release } = holdDetail;
        holdDetail = null;
        captured.resolve();
        await release.promise;
      }
      return res.end(body);
    }
    res.writeHead(404).end("{}");
  });
  await withEdge(t, origin + "/a/main", async page => {
    await page.waitFor("runtime", () => window.installed);
    await page.waitFor("bounded detail", () => performance.getEntriesByType("resource").some(e => e.name.includes("/main/bounded")));
    assert.equal(details.includes("main"), true); assert.deepEqual(histories, []);
    assert.equal(await page.evaluate(() => document.querySelector(".ir-reply-usage") === null), true);
    await page.evaluate(() => {
      const dialog = document.querySelector('[data-irisrail-host="modal"]').shadowRoot.querySelector("dialog");
      dialog.showModal(); dialog.querySelector('[role="switch"][data-setting="replyUsage"]').click(); dialog.close();
    });
    await page.waitFor("full receipt", () => document.querySelector("main .ir-reply-usage")?.textContent === "本轮 14.2k tokens");
    assert.equal(await page.evaluate(() => document.querySelector("main .ir-reply-usage").nextElementSibling.textContent), "17:15");
    assert.equal(await page.evaluate(() => document.querySelector("aside .ir-reply-usage") === null), true);
    await page.evaluate(() => {
      document.documentElement.dataset.irisrailRightThread = JSON.stringify({ environmentId: "a", parentThreadId: "main", childThreadId: "child" });
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await page.waitFor("side pane’s own reading", () => document.querySelector("aside .ir-reply-usage")?.textContent === "本轮 2.4M tokens");
    await page.click("aside .ir-reply-usage");
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#ir-reply-detail dd")].map(n => [n.textContent, n.title])),
      [["2.4M", "2,400,000 tokens"], ["6.4k", "6,400 tokens"], ["4.2k", "4,200 tokens"], ["1.5 h", "5,400 s"]]);
    await page.press("Escape");
    await page.resize(320);
    await page.evaluate(() => document.querySelector("main .ir-reply-usage").focus()); await page.press("Enter");
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#ir-reply-detail dd")].map(n => n.textContent)), ["10k", "6.4k", "4.2k", "52 s"]);
    assert.equal(await page.evaluate(() => {
      const panel = document.querySelector("#ir-reply-detail:popover-open").getBoundingClientRect();
      return panel.left >= 0 && panel.right <= innerWidth && document.documentElement.scrollWidth === innerWidth;
    }), true);
    await page.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement.matches("main .ir-reply-usage[aria-expanded=false]")), true);
    await page.evaluate(row => { document.querySelector("main").innerHTML = row; }, replyRow("assistant-meta"));
    await page.waitFor("remounted meta row", () => document.querySelector('[data-timeline-row-kind="assistant-meta"] .ir-reply-usage'));
    await page.evaluate(() => { document.documentElement.lang = "en"; });
    await page.waitFor("English", () => document.querySelector("main .ir-reply-usage")?.textContent === "14.2k tokens");
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const point = await page.evaluate(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 }; }, button);
    const height = await page.evaluate(() => document.querySelector("main").offsetHeight);
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitFor("touch popover", () => document.querySelector("#ir-reply-detail:popover-open")?.textContent.includes("Of which cached"));
    assert.equal(await page.evaluate(() => document.querySelector("main").offsetHeight), height);
    await page.mouse("mousePressed", 300, 450); await page.mouse("mouseReleased", 300, 450);
    await page.waitFor("outside dismissal", () => !document.querySelector("#ir-reply-detail:popover-open"));
    const expectedHistories = ["main", "child"];
    const fullMainUsage = main.projection.providerTurns[0].turnTokenUsage;
    for (const [pane, threadId, snapshot, outputTokens, duration] of [
      ["aside", "child", child, 17, "1.5 h"], ["main", "main", main, 13, "52 s"]
    ]) {
      const captured = Promise.withResolvers(), release = Promise.withResolvers();
      holdDetail = { threadId, captured, release };
      await page.evaluate(pane => {
        const row = document.querySelector(pane + " [data-message-id]");
        row.dataset.messageId = "unreported";
        const source = row.querySelector("[data-assistant-citation-source]");
        if (source) source.dataset.assistantCitationSource = "unreported";
      }, pane);
      const selector = pane + " .ir-reply-usage";
      await page.waitFor("recycled row cleared", selector => !document.querySelector(selector), selector);
      await captured.promise;
      assert.deepEqual(histories, expectedHistories);
      const item = snapshot.projection.turnItems[0], turn = snapshot.projection.providerTurns[0];
      item.messageId = "late"; turn.turnTokenUsage = { usageScope: "main_agent", usageStatus: "partial", outputTokens };
      await page.evaluate(async (pane, row) => {
        document.querySelector(pane).innerHTML = row;
        // Deliver the earlier snapshot after the new native footer has rendered.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, pane, replyRow("message", threadId, "late"));
      release.resolve();
      await page.waitFor("late, partial receipt", selector => document.querySelector(selector)?.textContent === "Usage incomplete", selector);
      await page.click(selector);
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#ir-reply-detail dd")].map(n => n.textContent)),
        ["Unavailable", "Unavailable", String(outputTokens), duration]);
      assert.match(await page.evaluate(() => document.querySelector("#ir-reply-detail p").textContent), /1 of 1/);
      expectedHistories.push(threadId);
      assert.deepEqual(histories, expectedHistories);
      await page.press("Escape");
    }
    main.projection.turnItems[0].messageId = "answer";
    main.projection.providerTurns[0].turnTokenUsage = fullMainUsage;
    await page.send("Page.reload");
    await page.waitFor("restored setting and reading", () => document.querySelector("main .ir-reply-usage")?.textContent === "本轮 14.2k tokens");
    await page.evaluate(() => window.setPreference({ replyUsage: false }));
    await page.waitFor("disabled", () => !document.querySelector(".ir-reply-usage, #ir-reply-detail"));
    assert.deepEqual(histories, [...expectedHistories, "main"]);
  });
});
