import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { shell, sample, bounded, temporary } from "./fixtures.mjs";

const edge = process.env.IRISRAIL_TEST_EDGE ?? "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";
const hasEdge = await access(edge).then(() => true, () => false);

function browserScenario() {
  const check = (condition, name) => { if (!condition) throw new Error(name); };
  async function waitFor(predicate) {
    for (let index = 0; index < 150; index++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error("等待合成页面状态超时");
  }
  async function run() {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("t3code:connection-runtime", 5);
      request.onupgradeneeded = () => { for (const name of ["shell", "thread", "server-config"]) request.result.createObjectStore(name); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction("server-config", "readwrite");
    tx.objectStore("server-config").put(JSON.stringify({
      environmentId: "a", schemaVersion: 1, config: {
        keybindings: [{ command: "commandPalette.toggle", shortcut: { key: "k", modKey: true, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } }],
        providers: [{ instanceId: "demo-primary", usageLimits: { windows: [
        { id: "5h", label: "5h", kind: "session", usedPercent: 33, resetsAt: new Date(Date.now() + 300000).toISOString() },
        { id: "w", label: "Weekly", kind: "weekly", usedPercent: 75 }
      ] } }] }
    }), "a");
    await new Promise(resolve => { tx.oncomplete = resolve; });
    db.close();
    const load = () => new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/runtime.js"; script.onload = resolve; script.onerror = reject; document.head.append(script);
    });
    await load(); await load();
    const root = document.querySelector("body > #irisrail-root");
    const row = document.querySelector("li:not([inert])"), clone = document.querySelector("li[inert]");
    await waitFor(() => row.dataset.irisrailStatus === "completed-unread" && root?.querySelector(".ir-hud")?.textContent.includes("50%"));
    check(document.querySelectorAll("#irisrail-root").length === 1, "重复注入");
    check(row.childElementCount === 1 && clone.childElementCount === 1 && !clone.hasAttribute("data-irisrail-status"), "离场克隆或原生 DOM 被修改");
    check(getComputedStyle(row, "::after").content.includes("2m 00s"), "CSS 耗时徽章");
    check(root.querySelector(".ir-hud").textContent.includes("Weekly 75%"), "当前 provider 的周额度");
    check(getComputedStyle(root.querySelector("time[data-countdown]")).animationName === "irisrail-reset", "空闲窗口的 CSS 配额倒计时");
    row.querySelector("div").dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    const star = root.querySelector('[aria-label="收藏到导轨"]');
    check(!star.closest(".ir-capsule").hidden, "悬浮操作定位");
    star.click();
    check(JSON.parse(localStorage.getItem("irisrail.starred.v1"))[0].key === "a:thread:1", "收藏保存");
    root.querySelector('[aria-label="展开或折叠收藏导轨"]').click();
    const real = row.querySelector("div");
    let clicked = 0; real.addEventListener("click", () => clicked++);
    root.querySelector(".ir-star button").click();
    check(clicked === 1, "收藏点击应命中可见原生行");
    let archived = 0;
    window.addEventListener("keydown", event => {
      if (event.key !== "k" || !(event.metaKey || event.ctrlKey)) return;
      const panel = document.createElement("div");
      panel.dataset.commandPalette = "true";
      const decoy = document.createElement("button");
      decoy.dataset.slot = "command-item"; decoy.textContent = "Archive thread";
      decoy.onclick = () => { archived = -1; };
      const command = decoy.cloneNode(true);
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.classList.add("lucide-archive"); command.prepend(icon);
      command.onclick = () => { archived++; panel.remove(); };
      panel.append(decoy, command); document.body.append(panel);
    });
    row.querySelector("div").dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    root.querySelector('[aria-label="归档会话"]').click();
    await waitFor(() => archived === 1);
    root.querySelector('[aria-label="IrisRail 设置"]').click();
    const toggle = label => [...root.querySelectorAll("fieldset label")].find(item => item.textContent === label).querySelector("input").click();
    toggle("侧栏状态色");
    check(!row.hasAttribute("data-irisrail-status") && row.hasAttribute("data-irisrail-duration"), "独立热开关");
    toggle("输入框仪表条");
    check(!root.querySelector('[aria-label="IrisRail 设置"]').hidden && root.querySelector('[aria-label="打开用量明细"]').hidden, "设置恢复入口");
    return { ok: true };
  }
  run().catch(error => ({ ok: false, error: error.message })).then(result =>
    fetch("/result", { method: "POST", body: JSON.stringify(result) }));
}

test("Edge renders the built runtime in an isolated synthetic T3 page", { skip: hasEdge ? false : "Microsoft Edge executable unavailable", timeout: 35000 }, async t => {
  const dir = await temporary(t), result = Promise.withResolvers();
  const runtime = await readFile(new URL("../dist/ui-runtime.js", import.meta.url));
  const protocol = [];
  const detail = bounded();
  detail.projection.providerThreads = [{ id: "provider-thread", contextUsage: { usedTokens: 50, maxTokens: 100 }, updatedAt: "2026-11-01T00:00:00Z" }];
  const server = createServer(async (request, response) => {
    const path = request.url;
    if (path === "/result" && request.method === "POST") {
      let input = ""; for await (const chunk of request) input += chunk;
      response.end("ok"); result.resolve(JSON.parse(input)); return;
    }
    if (path === "/runtime.js") { response.setHeader("content-type", "text/javascript"); response.end(runtime); return; }
    if (path === "/a/thread%3A1") {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(`<!doctype html><html><head><meta charset="utf-8"><style>
        [data-slot=sidebar-inner]{width:260px;height:300px}li{height:36px}[data-slot=composer-host]{margin:20px 0 0 280px;height:60px}
        </style></head><body><main id="root"><aside data-slot="sidebar-inner"><ul>
        <li data-thread-item="a:thread:1"><div role="button" data-sidebar-row="a:thread:1">合成会话</div></li>
        <li inert data-thread-item="a:thread:1"><div role="button" data-sidebar-row="a:thread:1">FLIP clone</div></li>
        </ul></aside><div data-slot="composer-host"><div data-chat-composer-main-surface="true">输入</div></div>
        </main><script>(${browserScenario})();</script></body></html>`);
      return;
    }
    response.setHeader("content-type", "application/json");
    if (path === "/.well-known/t3/environment") return response.end(JSON.stringify({ environmentId: "a", orchestrationProtocolVersion: 2 }));
    if (path === "/api/orchestration/shell" || path === "/api/orchestration/threads/thread%3A1/bounded") {
      protocol.push(request.headers["x-t3-orchestration-protocol"]);
      return response.end(JSON.stringify(path.endsWith("/bounded") ? detail : shell(sample())));
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const child = spawn(edge, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--disable-sync",
    "--disable-extensions", "--no-first-run", "--no-default-browser-check", "--disable-breakpad", "--use-mock-keychain",
    `--user-data-dir=${join(dir, "profile")}`, `http://127.0.0.1:${server.address().port}/a/thread%3A1`], { stdio: "ignore" });
  const closed = new Promise(resolve => child.once("exit", resolve));
  child.once("error", result.reject);
  closed.then(code => result.reject(new Error(`测试 Edge 提前退出（${code}）`)));
  const timer = setTimeout(() => result.reject(new Error("测试浏览器未回传结果")), 24000);
  try {
    const report = await result.promise;
    assert.equal(report.ok, true, report.error);
    assert.ok(protocol.length >= 2 && protocol.every(value => value === "2"));
  } finally {
    clearTimeout(timer);
    child.kill("SIGTERM");
    await closed;
  }
});
