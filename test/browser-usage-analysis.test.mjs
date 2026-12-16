import test from "node:test";
import assert from "node:assert/strict";
import { withChat } from "./browser-fixture.mjs";
import { replySnapshot } from "./reply-usage-fixture.mjs";
import { projectUsage } from "../src/adapters/usage-analysis.mjs";

const inspect = '[data-usage-entry="session"]', all = '[data-usage-entry="all"]', hud = '.ir-hud:not(.ir-probe)';
const title = "usage-analysis";
function sample(id, input, model) {
  const raw = replySnapshot(id, input), p = raw.projection, turn = p.providerTurns[0];
  raw.hasMoreHistory = false;
  turn.turnTokenUsage.cachedInputTokens = 0;
  turn.model = model; turn.ordinal = 1; turn.completedAt = new Date().toISOString();
  turn.tokenUsage = { usedTokens:input, maxTokens:50000, updatedAt:turn.completedAt };
  p.turnItems = p.visibleTurnItems = []; return raw;
}
function configure(fixture) {
  const raws = new Map([["thread:1", sample("thread:1", 12345, "primary")], ["notes", sample("notes", 6789, "side-model")]]);
  fixture.control.view = body => body.usageAnalysis && { usageAnalysis:projectUsage(raws.get(body.threadId), body, body.usageOptions) };
}
const threads = base => [{ ...base, id:"notes", projectId:"side-project", title:"Side notes", parentThreadId:base.id,
  relationshipToParent:"side_chat", rootThreadId:base.id, creationSource:"mcp" }];

test("the selected request upgrades its T3 estimate in place, with distinct grid and legend colors", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const snapshot = sample("thread:1", 12000, "Field");
  const gate = Promise.withResolvers(), started = Promise.withResolvers(), reads = [];
  t.after(gate.resolve);
  fixture.control.view = async body => {
    if (!body.usageAnalysis) return;
    const { compositionFor } = body.usageOptions;
    if (compositionFor) {
      reads.push(compositionFor); started.resolve(); await gate.promise;
      const composition = {source:"magpie",system:1000,definitions:500,skills:200,memory:300,files:2500,tool:3500,dialogue:4000,other:0};
      return {usageAnalysis:{environmentId:body.environmentId,threadId:body.threadId,compositionFor,composition}};
    }
    const data = projectUsage(snapshot,body,{visuals:true});
    Object.assign(data.rows[0],{localInputKey:"opaque",lastInput:12000,max:20000,composition:{tool:120,other:11880}});
    return {usageAnalysis:data};
  };
  await page.click(hud,"hud"); await page.click(inspect,"hud");
  await page.waitFor("tabs", () => ui("usage-analysis", ".ir-usage-tabs")?.checkVisibility());
  assert.deepEqual(reads,[]);
  await page.click('[aria-label="回合与工具"]',title);
  await started.promise;
  assert.equal(await page.evaluate(() => ui("usage-analysis",".ir-composition")?.dataset.source),"t3");
  gate.resolve();
  await page.waitFor("verified composition", () => ui("usage-analysis",".ir-composition")?.dataset.source === "magpie");
  await page.resize(320);
  const display = await page.evaluate(() => {
    const el=ui("usage-analysis",".ir-composition");
    const colors=[...el.querySelectorAll("dl .ir-dot:not(.ir-dot-free)")].map(part=>getComputedStyle(part).backgroundColor);
    const segments=[...el.querySelectorAll(".ir-cell-grid [data-segment]")].filter(s=>!["mixed","free"].includes(s.dataset.segment));
    return { colors, segments:[...new Set(segments.map(s=>getComputedStyle(s).backgroundColor))], text:el.innerText, fits:el.scrollWidth<=el.clientWidth };
  });
  assert.equal(new Set(display.colors).size,7);
  assert.deepEqual(new Set(display.segments),new Set(display.colors));
  assert.equal(display.fits,true);
  assert.doesNotMatch(display.text,/未归类输入/); assert.match(display.text,/窗口余量/);
  await page.click('[aria-label="概览"]',title); await page.click('[aria-label="回合与工具"]',title);
  assert.deepEqual(reads,["turn-1"]);
}, {paired:true}));

test("the selected request counts omitted T3 output across a date filter without adding earlier tools to the ranking", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const snapshot = sample("thread:1",500,"Field"), reads = [];
  fixture.control.view = body => {
    if (!body.usageAnalysis) return;
    const { toolItems } = body.usageOptions;
    const scope = {environmentId:body.environmentId,threadId:body.threadId};
    if (toolItems) {
      reads.push(...toolItems.map(i => i.id));
      const sizes = toolItems.map(i => ({id:i.id, label:i.id, bytes:i.id === "earlier" ? 800 : 120,
        characters:i.id === "earlier" ? 800 : 120, at:i.id === "earlier" ? 1000 : 2000, ordinal:4}));
      return {usageAnalysis:{...scope,sizes,failed:[]}};
    }
    const data = projectUsage(snapshot,body,{visuals:true}), row = data.rows[0];
    const input = {group:0,basis:"final_request",turnId:row.id,turn:2,at:2000,ordinal:3,since:500,
      dialogue:0,tool:0,omittedTools:2};
    Object.assign(row,{lastInput:500,max:1000,turn:2,visibleInput:input,inputBoundary:{status:"ready",omittedTools:2}});
    const base = {type:"command_execution",group:0,at:2000,ordinal:2,turnId:row.id,runId:row.runId,turn:2};
    data.pendingToolOutputs = [{...base,id:"ranked"}];
    data.earlierPendingToolOutputs = [{...base,turn:1,turnId:"previous",at:1000,id:"earlier"}];
    data.topToolCoverage = {measured:0,total:1}; data.topTools = [];
    return {usageAnalysis:data};
  };
  await page.click(hud,"hud"); await page.click(inspect,"hud");
  await page.waitFor("inspector tabs", () => ui("usage-analysis",".ir-usage-tabs")?.checkVisibility());
  assert.deepEqual(reads,[]);
  await page.click('[aria-label="回合与工具"]',title);
  await page.waitFor("earlier input and in-range rank", () => {
    const grid=ui("usage-analysis",".ir-composition"), ranking=ui("usage-analysis",".ir-top-tools");
    return grid?.innerText.includes("≈ 200") && ranking?.innerText.includes("已测 1 / 1 条");
  });
  const ranking = await page.evaluate(() => ui("usage-analysis",".ir-top-tools").innerText);
  assert.match(ranking,/ranked/); assert.doesNotMatch(ranking,/earlier/);
  await page.click('[aria-label="概览"]',title); await page.click('[aria-label="回合与工具"]',title);
  assert.deepEqual(reads.sort(),["earlier","ranked"]);
}, {paired:true}));

test("the input grid shares boundary cells across small categories and preserves empty headroom", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 152900, "Field");
  const requests = [
    { max:258400, lastInput:152900, composition:{system:null, dialogue:532, tool:33400, other:118968} },
    { max:258400, lastInput:3, composition:{system:1, dialogue:1, tool:1, other:0} },
    { max:10000, lastInput:10000, composition:{system:null, dialogue:0, tool:100, other:9900} },
    { max:10000, lastInput:0, composition:null },
    { max:1000, lastInput:2000, composition:{system:10, dialogue:10, tool:0, other:1980} }
  ];
  fixture.control.view = body => {
    if (!body.usageAnalysis) return;
    const data = projectUsage(raw, body, body.usageOptions);
    data.rows = requests.map((request, index) => ({...data.rows[0], id:`request-${index}`, turn:index + 1, ...request}));
    data.selectedId = data.rows[0].id;
    data.scopeTotals.calls = requests.length;
    return {usageAnalysis:data};
  };
  await page.click(hud, "hud");
  await page.click(inspect, "hud");
  await page.waitFor("analysis tabs", () => ui("usage-analysis", '[aria-label="回合与工具"]')?.checkVisibility());
  await page.click('[aria-label="回合与工具"]', title);

  const readGrid = () => {
    const section = ui("usage-analysis", ".ir-composition");
    const grid = section.querySelector(".ir-cell-grid");
    const cells = [...grid.children].map(cell => {
      const width = cell.getBoundingClientRect().width;
      return [...(cell.children.length ? cell.children : [cell])].map(piece => {
        const pixels = piece.getBoundingClientRect().width, style = getComputedStyle(piece);
        return {key:piece.dataset.segment, pixels, fraction:pixels / width, color:style.backgroundColor, outline:style.boxShadow};
      });
    });
    const legend = Object.fromEntries([...section.querySelectorAll("dl > div")].map(row => {
      const dot = getComputedStyle(row.querySelector("i")), value = row.querySelector("dd");
      return [row.querySelector("dt").textContent.trim(), {color:dot.backgroundColor, visible:dot.visibility === "visible", value:value.textContent, title:value.title}];
    }));
    return {cells, legend, basis:section.dataset.basis, overflow:section.scrollWidth > section.clientWidth};
  };
  const transparent = "rgba(0, 0, 0, 0)";
  for (const width of [1000, 320]) {
    await page.resize(width);
    const {cells, legend, basis, overflow} = await page.evaluate(readGrid);
    assert.equal(cells.length,100);
    assert.equal(basis,"window");
    assert.equal(overflow,false);
    assert.deepEqual(cells[0].map(p => p.key),["dialogue","tool"]);
    assert.ok(Math.abs(cells[0][0].fraction - 532/2584) < .003);
    assert.equal(cells[0][0].color,legend["对话"].color);
    assert.notEqual(cells[0][0].color,transparent);
    assert.equal(cells[0][1].color,legend["工具输出"].color);
    assert.equal(legend["系统与规则"].value,"—");
    assert.equal(legend["系统与规则"].color,transparent);
    assert.deepEqual(cells[59].map(p => p.key),["other","free"]);
    assert.equal(cells[59][0].color,legend["未归类输入"].color);
    assert.equal(cells[59][1].color,transparent);
    assert.notEqual(cells[59][1].outline,"none");
  }
  const next = () => page.click('[aria-label="下一个模型回合"]', title);
  await next();
  const tiny = await page.evaluate(readGrid);
  assert.deepEqual(tiny.cells[0].map(p => p.key),["system","dialogue","tool","free"]);
  assert.ok(tiny.cells[0].every(p => p.pixels >= 1));
  assert.match(tiny.legend["对话"].title, /<0\.1%/);
  await next();
  const exact = await page.evaluate(readGrid);
  assert.equal(exact.legend["对话"].value,"≈ 0");
  assert.equal(exact.legend["对话"].visible,false);
  assert.equal(exact.legend["模型窗口余量"].value,"0");
  assert.equal(exact.legend["模型窗口余量"].visible,false);
  assert.deepEqual(exact.cells.map(c => c.map(p => p.key)), [["tool"], ...Array.from({length:99}, () => ["other"])]);
  await next();
  const empty = await page.evaluate(readGrid);
  assert.equal(empty.cells.length,100);
  assert.ok(empty.cells.every(c => c.length === 1 && c[0].key === "free"));
  await next();
  const byInput = await page.evaluate(readGrid);
  assert.equal(byInput.basis,"input");
  assert.deepEqual(byInput.cells[0].map(p => p.key),["system","dialogue"]);
  assert.ok(Math.abs(byInput.cells[0][0].fraction - .5) < .003);
  assert.ok(byInput.cells.slice(1).every(c => c.length === 1 && c[0].key === "other"));
}, {paired:true}));

test("collapsed overview reports measured zero and an absent cache reading separately", {timeout:15000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 150, "observed");
  const provider = raw.projection.providerTurns[0], detail = fixture.detail;
  raw.snapshotSequence = detail.snapshotSequence;
  Object.assign(detail, raw);
  const refresh = async () => {
    detail.snapshotSequence++;
    await page.evaluate(() => document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")));
  };
  await refresh();
  await page.click(hud, "hud"); await page.click('[data-usage-fold="overview"] .ir-fold-toggle',"hud");
  const summary = () => ui("hud", '[data-usage-fold="overview"] .ir-fold-reading')?.innerText;
  await page.waitFor("measured zero", () => ui("hud", '[data-usage-fold="overview"] .ir-fold-reading')?.innerText==="0%");
  delete provider.turnTokenUsage.cachedInputTokens; await refresh();
  await page.waitFor("missing cache count", () => ui("hud", '[data-usage-fold="overview"] .ir-fold-reading')?.innerText==="—");
  assert.equal(await page.evaluate(summary),"—");
}, {paired:true}));

test("changing request cancels an output read and keeps the next request free of the earlier excerpt", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 80, "field"), p = raw.projection, first = p.providerTurns[0];
  p.providerTurns.push({...first, id:"next", ordinal:2});
  p.turnItems = p.providerTurns.map(turn => ({type:"command_execution", id:`c-${turn.id}`, ordinal:turn.ordinal, status:"completed",
    threadId:"thread:1", runId:p.runs[0].id, providerTurnId:turn.id, input:"print samples", output:`text ${turn.id}`}));
  const started = Promise.withResolvers(), closed = Promise.withResolvers(), gate = Promise.withResolvers();
  t.after(gate.resolve); const history = [];
  fixture.control.view = async (body, response) => {
    if (!body.usageAnalysis) return;
    if (body.usageOptions.history) history.push(body.usageOptions);
    if (body.usageOptions.outputFor === "next") { response.once("close", closed.resolve); started.resolve(); await gate.promise; }
    return {usageAnalysis:projectUsage(raw,body,body.usageOptions)};
  };
  await page.click(hud,"hud"); await page.click(inspect,"hud");
  await page.waitFor("window trend", () => ui("usage-analysis", ".ir-usage-bars button")?.checkVisibility());
  await page.click(".ir-usage-bars button:last-child",title);
  await page.click('[aria-label="查看命令输出"]',title); await started.promise;
  await page.evaluate(() => { const s=ui("usage-analysis","select"); s.selectedIndex=0; s.dispatchEvent(new Event("change")); });
  await closed.promise; gate.resolve();
  assert.deepEqual(history.map(o => o.outputFor),["next"]);
  assert.equal(await page.evaluate(() => ui("usage-analysis",".ir-output-pair") != null),false);
  await page.click('[aria-label="查看命令输出"]',title);
  await page.waitFor("selected output", () => ui("usage-analysis","pre")?.textContent === "text turn-1");
  assert.doesNotMatch(await page.evaluate(() => ui("usage-analysis",".ir-analysis-dialog").innerText), /text next/);
}, {paired:true}));

test("usage entry keeps the draft, returns to filters and session focus, supports 320px in both themes and languages", { timeout:35000 }, t => withChat(t, async (page, fixture) => {
  configure(fixture);
  assert.ok(!fixture.views.some(v => v.usageAnalysis));
  await page.evaluate(() => { document.querySelector('main textarea').value = 'keep draft'; });
  await page.click(hud, "hud");
  assert.ok(await page.evaluate(() => {
    const panel = ui("hud", ".ir-detail"), entry = panel.querySelector('[data-usage-entry="session"]');
    const toggles = [...panel.querySelectorAll(".ir-fold-toggle")];
    const left = node => node.getBoundingClientRect().left;
    const headings = panel.querySelectorAll("[data-usage-fold] .ir-metric-title");
    return toggles.length === 3 && toggles.every(b => b.getAttribute("aria-expanded") === "true") && entry.previousElementSibling.matches(".ir-token-grid") &&
      [entry.querySelector("span"), panel.querySelector('[data-usage-entry="all"] span'), ...headings].every(el => Math.abs(left(el)-left(entry)) < 1);
  }));
  const overview = '[data-usage-fold="overview"] .ir-fold-toggle', speed = '[data-usage-fold="speed"] .ir-fold-toggle';
  await page.click(overview, "hud");
  assert.ok(await page.evaluate(() => {
    const section = ui("hud", '[data-usage-fold="overview"]');
    const reading = section.querySelector(".ir-fold-reading");
    return reading.innerText === "84.4%" && reading.title.includes("缓存命中") && !section.querySelector("dl").checkVisibility();
  }));
  await page.press("Enter");
  await page.click(speed, "hud");
  assert.equal(await page.evaluate(() => ui("hud", ".ir-spark-stats").checkVisibility()), false);
  await page.press("Enter");
  assert.ok(await page.evaluate(() => ui("hud", ".ir-spark-stats").checkVisibility()));
  await page.click(inspect, "hud");
  await page.waitFor("session total", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("12,345"));
  assert.ok(await page.evaluate(() => {
    const analysis = ui("usage-analysis", ".ir-analysis-dialog"), r = analysis.getBoundingClientRect(), anchor = ui("hud",".ir-hud").getBoundingClientRect();
    return analysis.matches(":popover-open") && analysis.querySelectorAll(".ir-usage-tabs button").length === 3 &&
      !analysis.querySelector("textarea") && r.top >= 8 && r.bottom <= innerHeight-8 && r.height < innerHeight*.85 && r.width === 500 &&
      Math.abs(r.right-Math.max(r.width+8, Math.min(anchor.right,innerWidth-8))) <= 1;
  }));
  await page.resize(320);
  for (const dark of [false, true]) {
    const bounds = await page.evaluate(dark => {
      document.documentElement.style.setProperty("--popover", dark ? "#262626" : "#fff");
      document.documentElement.style.setProperty("--foreground", dark ? "#eee" : "#222");
      const d = ui("usage-analysis", ".ir-analysis-dialog"), r = d.getBoundingClientRect();
      return {content:d.scrollWidth, width:d.clientWidth, left:r.left, right:r.right, viewport:innerWidth};
    }, dark);
    assert.ok(bounds.content <= bounds.width && bounds.left >= 8 && bounds.right <= bounds.viewport-8, JSON.stringify(bounds));
  }
  await page.click('[aria-label="缓存与压缩"]', title); await page.click('[aria-label="填入 /compact"]', title);
  assert.equal(await page.evaluate(() => document.querySelector("main textarea").value), "keep draft");
  await page.resize(1000);
  await page.waitFor("wide HUD restored", () => ui("hud", ".ir-hud")?.checkVisibility());
  if (!await page.evaluate(() => ui("hud", ".ir-detail").matches(":popover-open"))) await page.click(hud, "hud");
  await page.click(all, "hud");
  const settingsBox = () => ui("modal", "dialog").getBoundingClientRect().toJSON();
  const boxBefore = await page.evaluate(settingsBox);
  assert.equal(boxBefore.width, 580); assert.equal(boxBefore.left, 210);
  assert.equal(await page.evaluate(() => ui("hud", ".ir-detail").matches(":popover-open")), false);
  const modalText = () => ui("modal", '[role=tabpanel]:not([hidden])')?.innerText;
  await page.waitFor("both sessions", () => ui("modal", '.ir-usage-line[aria-label="Side notes"]')?.checkVisibility());
  await page.evaluate(() => { const s = ui("modal", '[data-usage-focus="project"]'); s.value = "side-project"; s.dispatchEvent(new Event("change")); });
  await page.waitFor("scoped project", () => ui("modal", '.ir-usage-line .ir-st-amount-val')?.innerText === "6.8k");
  assert.deepEqual(await page.evaluate(() => {
    const row = ui("modal", ".ir-usage-line");
    return [row.querySelector(".ir-st-amount").title, row.getAttribute("aria-description").includes("6,789")];
  }), ["6,789 tokens", true]);
  assert.doesNotMatch(await page.evaluate(modalText), /12,345|12\.3k/);
  await page.evaluate(() => { const s = ui("modal", '[data-usage-focus="model"]'); s.value = "side-model"; s.dispatchEvent(new Event("change"));
    const date = ui("modal", '[data-usage-focus="day"]'); date.selectedIndex = 1; date.dispatchEvent(new Event("change")); });
  const beforeDrill = await page.evaluate(() => {
    const frame = ui("modal", "dialog"), row = ui("modal", ".ir-usage-line");
    row.scrollIntoView({block:"nearest"});
    return [frame.offsetHeight, row.closest('[role="tabpanel"]').scrollTop, row.getBoundingClientRect().top];
  });
  await page.click('.ir-usage-line', "modal"); await page.waitFor("correct drilldown", () => ui("usage-analysis", ".ir-session-title")?.textContent === "Side notes");
  assert.ok(await page.evaluate(height => {
    const frame = ui("modal", "dialog"), detail = ui("usage-analysis", ".ir-analysis-dialog");
    return frame.open && frame.offsetHeight === height && frame.scrollTop === 0 &&
      detail.checkVisibility() && !detail.hasAttribute("popover") &&
      !ui("modal", ".ir-settings").checkVisibility() && !ui("hud", ".ir-detail").matches(":popover-open");
  }, beforeDrill[0]));
  await page.press("Escape");
  const boxAfter = await page.evaluate(settingsBox);
  assert.deepEqual([boxAfter.left, boxAfter.width], [boxBefore.left, boxBefore.width]);
  assert.deepEqual(await page.evaluate(() => [ui("modal", '[data-usage-focus="project"]').value, ui("modal", '[data-usage-focus="model"]').value,
    ui("modal", '[data-usage-focus="day"]').selectedIndex, ui("modal", '.ir-usage-line').matches(":focus")]), ["side-project", "side-model", 1, true]);
  assert.ok(await page.evaluate(([height, scroll, top]) => {
    const frame = ui("modal", "dialog");
    const row = ui("modal", ".ir-usage-line");
    return frame.offsetHeight === height && Math.abs(row.closest('[role="tabpanel"]').scrollTop - scroll) < 2 &&
      Math.abs(row.getBoundingClientRect().top - top) < 2;
  }, beforeDrill));
  await page.click('[data-lang="en"]', "modal"); await page.resize(320);
  assert.ok(await page.evaluate(() => { const d = ui("modal", "dialog"); return d.scrollWidth <= d.clientWidth && d.innerText.includes("Usage statistics"); }));
  await page.click('.ir-usage-line', "modal");
  await page.waitFor("selected English request", () => ui("usage-analysis", '[aria-label="Select model turn"]')?.checkVisibility());
  assert.match(await page.evaluate(() => ui("usage-analysis", ".ir-analysis-dialog").innerText), /Selection \(local dates\).*side-model/);
  assert.ok(await page.evaluate(() => {
    const frame = ui("modal", "dialog"), detail = ui("usage-analysis", ".ir-analysis-dialog");
    return frame.scrollWidth <= frame.clientWidth && detail.scrollWidth <= detail.clientWidth;
  }));
  await page.click('[aria-label="Back to usage statistics"]', title);
  assert.ok(await page.evaluate(() => ui("modal", ".ir-usage-line:focus")?.checkVisibility()));
  await page.press("Escape");
  await page.waitFor("settings closed without reopening the HUD", () => !ui("modal", "dialog").open &&
    !ui("hud", ".ir-detail").matches(":popover-open"));
  assert.deepEqual(fixture.historyReads, []);
}, { paired:true, threads }));

test("moving from session analysis to all usage replaces the popup and closing settings returns focus to the composer", t => withChat(t, async (page, fixture) => {
  configure(fixture);
  await page.click(hud, "hud");
  await page.click(inspect, "hud");
  await page.waitFor("all usage link in session analysis", () =>
    ui("usage-analysis", '[aria-label="所有会话用量"]')?.checkVisibility());
  await page.click('[aria-label="所有会话用量"]', title);
  await page.waitFor("only the statistics list is visible", () =>
    ui("modal", ".ir-usage-line")?.checkVisibility() &&
    !ui("hud", ".ir-detail").matches(":popover-open") && !ui("usage-analysis", ".ir-analysis-dialog"));
  await page.click(".ir-usage-line", "modal");
  await page.waitFor("session inside settings", () => ui("usage-analysis", ".ir-usage-tabs")?.checkVisibility());
  await page.click('[aria-label="关闭设置"]', "modal");
  await page.waitFor("closed windows and restored composer focus", () =>
    !ui("modal", "dialog").open && !ui("usage-analysis", ".ir-analysis-dialog") &&
    !ui("hud", ".ir-detail").matches(":popover-open") && ui("hud", ".ir-hud").matches(":focus"));
}, {paired:true, threads}));

test("side analysis reads its own ref and aborts a pending bounded read on side switch", { timeout:25000 }, t => withChat(t, async (page, fixture) => {
  configure(fixture); const read = fixture.control.view;
  await page.evaluate(() => fixturePanel.getState().openThread({environmentId:"a",threadId:"thread:1"}, "notes"));
  await page.waitFor("side HUD", () => ui("side-hud", ".ir-hud")?.checkVisibility());
  const activeSide = () => {
    const {isOpen, activeSurfaceId} = fixturePanel.getState().byThreadKey["a:thread:1"];
    return [isOpen, activeSurfaceId, location.pathname];
  };
  const original = await page.evaluate(activeSide);
  await page.click(hud, "hud"); await page.click(inspect, "hud");
  await page.waitFor("main analysis over existing side chat", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("12,345"));
  assert.deepEqual(await page.evaluate(activeSide), original);
  await page.click('[aria-label="返回用量明细"]',title);
  assert.deepEqual(await page.evaluate(activeSide), original);
  assert.ok(await page.evaluate(() => ui("hud", '[data-usage-entry="session"]').matches(":focus")));
  await page.press("Escape"); // Close the restored main usage popover before using the side HUD.
  await page.click(hud, "side-hud"); await page.click(inspect, "side-hud");
  await page.waitFor("side usage", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("6,789"));
  assert.equal(fixture.views.filter(v => v.usageAnalysis).at(-1).threadId, "notes");
  await page.press("Escape");
  assert.deepEqual(await page.evaluate(activeSide), original);
  assert.ok(await page.evaluate(() => ui("side-hud", '[data-usage-entry="session"]').matches(":focus")));
  const gate = Promise.withResolvers(), closed = Promise.withResolvers(); t.after(gate.resolve);
  fixture.control.view = async (body, response) => {
    if (body.usageAnalysis) { response.once("close", closed.resolve); await gate.promise; }
    return read(body);
  };
  await page.click(inspect, "side-hud");
  await page.waitFor("pending side read", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("正在读取"));
  await page.evaluate(() => document.getElementById("go-settings").click());
  await page.waitFor("inspector removed", () => !ui("usage-analysis", ".ir-analysis-dialog"));
  await closed.promise; gate.resolve();
  assert.deepEqual(fixture.historyReads, []);
}, {paired:true, rightPanel:true, threads, preferences:{sideUsage:true}}));

test("Appearance statistics continues past eight sessions and cancels an in-flight read when the tab changes", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const calls = []; const release = Promise.withResolvers(), cancelled = Promise.withResolvers(); t.after(release.resolve);
  fixture.control.view = async (body, response) => {
    if (!body.usageAnalysis) return;
    calls.push(body.threadId);
    if (calls.length === 9) { response.once("close", cancelled.resolve); await release.promise; }
    return { usageAnalysis:projectUsage(sample(body.threadId, 40, "m"), body, body.usageOptions) };
  };
  await page.evaluate(() => document.querySelector("#go-settings").click());
  await page.resize(320);
  await page.waitFor("native Appearance tab", () => ui("settings", '[role=tab][aria-label="用量统计"]')?.checkVisibility());
  assert.deepEqual(calls, []);
  await page.click('[role=tab][aria-label="用量统计"]', "settings");
  await page.waitFor("automatic ninth read with partial results", () => ui("settings", ".ir-analysis")?.innerText.includes("已读取 8 / 11"));
  assert.equal(calls.length, 9);
  await page.waitFor("queue stop control", () => ui("settings", '[aria-label="停止读取"]')?.checkVisibility());
  await page.click('[role=tab][aria-label="输入框"]', "settings"); await cancelled.promise;
  release.resolve(); assert.equal(calls.length, 9);
}, {paired:true, threads:base => Array.from({ length:10 }, (_, i) => ({ ...base, id:`batch-${i}` }))}));

test("statistics pauses, resumes, retries only failed sessions and finishes without further clicks", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const attempts = [], blocked = Promise.withResolvers(), released = Promise.withResolvers(), aborted = Promise.withResolvers();
  t.after(released.resolve);
  fixture.control.view = async (body, response) => {
    if (!body.usageAnalysis) return;
    attempts.push(body.threadId);
    if (attempts.length === 3) {
      response.once("close", aborted.resolve); blocked.resolve(); await released.promise;
    }
    if (body.threadId === "queue-7" && attempts.filter(id => id === body.threadId).length === 1) return 503;
    return {usageAnalysis:projectUsage(sample(body.threadId, 90, "m"), body, body.usageOptions)};
  };
  await page.click(hud,"hud"); await page.click(all,"hud"); await blocked.promise;
  await page.click('[data-queue-action="stop"]',"modal"); await aborted.promise; released.resolve();
  assert.equal(attempts.length,3);
  const resume = '[data-queue-action="resume"]';
  await page.click(resume,"modal");
  await page.waitFor("failed session can be retried after auto-read", () => ui("modal", '[data-queue-action="retry"]')?.checkVisibility());
  assert.equal(attempts.length, 12);
  assert.equal(attempts.filter(id => id === attempts[2]).length, 2);
  await page.click('[data-queue-action="retry"]',"modal");
  await page.waitFor("all eleven read", () => ui("modal", ".ir-st-scope")?.innerText.includes("已读取 11 / 11"));
  assert.equal(attempts.length,13); assert.equal(attempts.at(-1),"queue-7");
  assert.ok(!fixture.views.some(v => v.usageAnalysis && v.usageOptions.history));
}, {paired:true, threads:base => Array.from({length:10}, (_,i) => ({...base,id:`queue-${i}`}))}));

test("inline statistics returns focus to a session row replaced by background reading", {timeout:15000}, t => withChat(t, async (page, fixture) => {
  const release = Promise.withResolvers();
  t.after(release.resolve);
  let reads = 0;
  fixture.control.view = async body => {
    if (!body.usageAnalysis) return;
    if (body.usageOptions.statistics && ++reads === 2) await release.promise;
    return {usageAnalysis:projectUsage(sample(body.threadId, 100, "m"), body, body.usageOptions)};
  };
  await page.evaluate(() => document.querySelector("#go-settings").click());
  await page.waitFor("inline statistics tab", () => ui("settings", '[role=tab][aria-label="用量统计"]')?.checkVisibility());
  await page.click('[role=tab][aria-label="用量统计"]', "settings");
  await page.waitFor("first result during automatic reading", () => ui("settings", ".ir-usage-line")?.checkVisibility());
  await page.click('[data-usage-focus="period-all"]', "settings");
  const rowKey = await page.evaluate(() => ui("settings", ".ir-usage-line").dataset.usageFocus);
  await page.click(".ir-usage-line", "settings");
  await page.waitFor("inline session analysis", () => ui("usage-analysis", ".ir-usage-tabs")?.checkVisibility());
  release.resolve();
  await page.waitFor("underlying list finished", () => ui("settings", ".ir-st-scope")?.textContent.includes("已读取 2 / 2"));
  assert.ok(await page.evaluate(() => ui("usage-analysis", ".ir-analysis-dialog").checkVisibility() &&
    !ui("usage-analysis", ".ir-analysis-dialog").hasAttribute("popover") && !ui("settings", ".ir-settings").checkVisibility()));
  await page.press("Escape");
  assert.deepEqual(await page.evaluate(() => [
    ui("settings", ".ir-usage-line:focus")?.dataset.usageFocus,
    ui("settings", '[data-usage-focus="period-all"]').getAttribute("aria-pressed"),
    ui("modal", "dialog").open
  ]), [rowKey, "true", false]);
}, {paired:true, threads}));

test("reopening and reloading reuse per-session totals; full history has a separate incremental index", {timeout:35000}, t => withChat(t, async (page, fixture) => {
  const calls = [];
  const chatUrl = await page.evaluate(() => location.href);
  let failChanged = false;
  fixture.control.view = body => {
    if (!body.usageOptions?.statistics) return;
    const full = body.usageOptions.history === true;
    calls.push([body.threadId, full]);
    if (failChanged && body.threadId === "notes") return 503;
    const n = body.threadId === "notes" ? (full ? 4380 : 600) : (full ? 11700 : 2100);
    return {usageAnalysis:projectUsage(sample(body.threadId, n, "field"), body, body.usageOptions)};
  };
  const statsTab = '[role=tab][aria-label="用量统计"]';
  const openSettings = async () => {
    await page.evaluate(() => document.querySelector("#go-settings").click());
    await page.waitFor("inline stats tab", () => ui("settings", '[role=tab][aria-label="用量统计"]')?.checkVisibility());
  };
  const finish = async () => {
    await page.waitFor("indexed statistics ready", () => ui("settings", ".ir-st-scope")?.innerText.includes("已读取 2 / 2") &&
      ui("settings", '[data-usage-focus="reload"]')?.checkVisibility() &&
      !ui("settings", ".ir-st-scope")?.innerText.includes("正在打开"));
  };
  const reopen = async () => {
    await page.click('[role=tab][aria-label="输入框"]', "settings");
    await page.click(statsTab, "settings"); await finish();
  };
  const choose = async value => page.evaluate(value => {
    const selector = ui("settings", '[data-usage-focus="history-mode"]');
    selector.value = value; selector.dispatchEvent(new Event("change"));
  }, value);
  await openSettings();
  await page.click(statsTab, "settings"); await finish();
  assert.equal(calls.length, 2);
  await page.click('[data-usage-focus="period-30"]', "settings");
  await reopen();
  assert.equal(calls.length, 2);
  await choose("full"); await finish();
  assert.deepEqual(calls.slice(2), [["thread:1",true],["notes",true]]);
  await reopen();
  assert.equal(calls.length, 4);
  await choose("recent"); await finish();
  assert.equal(calls.length, 4);

  // A new document must hydrate its IndexedDB before scheduling any new reads.
  await page.send("Page.navigate", {url:chatUrl});
  await page.waitFor("fresh fixture", () => window.fixtureReady && ui("hud", ".ir-hud")?.checkVisibility());
  await openSettings(); await page.click(statsTab, "settings"); await finish();
  assert.equal(calls.length, 4);
  failChanged = true;
  fixture.data.threads[1].itemCount = 11;
  fixture.data.snapshotSequence++;
  await page.evaluate(() => { fixtureShellRevision++; document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state")); });
  await page.waitFor("only the changed thread failed", () => ui("settings", '[data-queue-action="retry"]')?.checkVisibility());
  assert.deepEqual(calls.slice(4), [["notes",false]]);
  assert.match(await page.evaluate(() => ui("settings", ".ir-st-scope").innerText), /1 个沿用上次统计/);
  assert.equal(await page.evaluate(() => ui("settings", '[data-usage-focus=notes] .ir-st-amount').title), "600 tokens");
  failChanged = false;
  await page.click('[data-queue-action="retry"]', "settings"); await finish();
  assert.deepEqual(calls.slice(5), [["notes",false]]);
  await choose("full"); await finish();
  assert.deepEqual(calls.slice(6), [["notes",true]]);
  await reopen();
  assert.equal(calls.length, 7);
  assert.equal(await page.evaluate(() => ui("settings", '[data-usage-focus=notes] .ir-st-amount').title), "4,380 tokens");
}, {paired:true, threads}));

test("dated compactions distinguish missing, zero, and one-sided readings; deferred tools offer full history", {timeout:15000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 600, "m"), p = raw.projection;
  const events = [{}, {beforeTokenCount:0}, {afterTokenCount:40}, {beforeTokenCount:100, afterTokenCount:20}];
  p.turnItems = events.map((fields,i) => ({id:`compact-${i}`,type:"compaction",threadId:"thread:1",status:"completed",
    providerThreadId:p.providerTurns[0].providerThreadId,completedAt:`2026-12-07T10:00:0${i}Z`, ...fields}));
  p.turnItems.push({id:"deferred",threadId:"thread:1",type:"command_execution",deferredWork:{itemCount:3}});
  fixture.control.view = body => body.usageAnalysis && {usageAnalysis:projectUsage(raw,body,body.usageOptions)};
  await page.click(hud,"hud"); await page.click(inspect,"hud");
  await page.waitFor("load tools in non-cropped history", () => ui("usage-analysis",'[aria-label="加载完整历史"]')?.checkVisibility());
  await page.click('[aria-label="缓存与压缩"]',title);
  const text = await page.evaluate(() => ui("usage-analysis",".ir-analysis-dialog").innerText);
  assert.match(text,/1 次，T3 未提供压缩前后的 token 数/);
  assert.match(text,/压缩前 0 tokens/); assert.match(text,/压缩后 40 tokens/);
  assert.match(text,/压缩前 100 → 压缩后 20 tokens/); assert.doesNotMatch(text,/— → —/);
  assert.equal(await page.evaluate(()=>ui("usage-analysis",".ir-event-list").children.length),4);
  await page.mouse("mousePressed",2,2); await page.mouse("mouseReleased",2,2);
  assert.equal(await page.evaluate(()=>!!ui("usage-analysis",".ir-analysis-dialog") || ui("hud",".ir-detail").matches(":popover-open")), false);
}, {paired:true}));

test("five measured turns keep their own axis and group thirteen timed compactions in both trends", { timeout:25000 }, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 16000, "Field"), p = raw.projection, base = p.providerTurns[0];
  const usage = [45206, 232013, 214075, 174027, 129981], hit = [45.4, 91.5, 99.9, 99.8, 93];
  const counts = [5, 2, 2, 4], gapTimes = [];
  const time = (i, j = 0) => new Date(Date.UTC(2026, 11, 7, 15, 40) + (i * 600 + j) * 1000).toISOString();
  p.runs[0].modelSelection = {model:"field-request"};
  p.providerTurns = usage.map((usedTokens, i) => ({
    ...base, id:`measured-${i}`, ordinal:i + 1, model:i === 4 ? null : "Field", completedAt:time(i),
    tokenUsage:{usedTokens, maxTokens:258400, inputTokens:10000, cachedInputTokens:Math.round(hit[i] * 100)}
  }));
  counts.forEach((count, i) => {
    gapTimes.push(Array.from({length:count}, (_, j) => time(i, j + 1)));
    for (const [j, completedAt] of gapTimes[i].entries()) p.turnItems.push({
      id:`compact-${i}-${j}`, type:"compaction", threadId:"thread:1", status:"completed", providerThreadId:base.providerThreadId, completedAt
    });
  });
  fixture.control.view = body => body.usageAnalysis && {usageAnalysis:projectUsage(raw, body, body.usageOptions)};
  await page.click(hud, "hud"); await page.click(inspect, "hud");
  await page.waitFor("turn-axis chart", () => ui("usage-analysis", ".ir-trend .ir-compaction-count")?.checkVisibility());
  await page.resize(320);
  for (const metric of ["used", "hit"]) {
    if (metric === "hit") await page.click('[aria-label="缓存与压缩"]', title);
    const chart = await page.evaluate(() => {
      const chart = ui("usage-analysis", ".ir-trend"), find = sel => [...chart.querySelectorAll(sel)];
      const groups = find("[data-event-count]");
      const rects = groups.map(b => b.getBoundingClientRect());
      return {
        ticks:find(".ir-trend-x span").map(n => n.firstChild.textContent),
        lines:find(".ir-trend-line").map(n => ({dash:getComputedStyle(n).strokeDasharray, x1:+n.getAttribute("x1"), x2:+n.getAttribute("x2")})),
        drops:find(".ir-trend-compact-drop").length, guides:find(".ir-trend-compact-guide").length,
        counts:groups.map(b => b.innerText), positions:groups.map(b => parseFloat(b.style.left)),
        separate:rects.every((r,i) => i === 0 || r.left > rects[i - 1].right),
        points:find("[data-turn-id]").map(n => ({name:n.getAttribute("aria-label"), x:parseFloat(n.style.left), y:parseFloat(n.style.top)}))
      };
    });
    assert.deepEqual(chart.ticks, ["#1","#2","#3","#4","#5"]);
    assert.deepEqual(chart.counts, counts.map(n => `×${n}`));
    assert.deepEqual(chart.positions, [12.5,37.5,62.5,87.5]);
    assert.ok(chart.separate);
    assert.deepEqual([chart.guides,chart.drops],[0,0]);
    assert.deepEqual(chart.lines.map(l => [l.x1,l.x2]), [[0,25],[25,50],[50,75],[75,100]]);
    assert.deepEqual(chart.lines.map(l => l.dash !== "none"), Array(4).fill(metric === "used"));
    chart.points.forEach((p,i) => {
      assert.equal(p.x,i*25);
      assert.ok(Math.abs(p.y - (100 - (metric === "used" ? 100*usage[i]/258400 : hit[i]))) < .001);
      assert.ok(p.name.includes(metric === "used" ? usage[i].toLocaleString("en") : `${hit[i]}%`));
    });
    for (let i = 0; i < counts.length; i++) {
      const key = `event:${counts.slice(0,i).reduce((sum,n) => sum+n,0)}`;
      await page.click(`[data-point-id="${key}"]`,title);
      assert.deepEqual(await page.evaluate(key => {
        const d = ui("usage-analysis",".ir-analysis-dialog");
        return [d.querySelector(".ir-trend").dataset.metric, [...d.querySelectorAll(".ir-compaction-times time")].map(t => t.dateTime),
          d.querySelector(`[data-point-id="${key}"]`).matches(":focus"), d.querySelectorAll(".ir-usage-bars [aria-expanded=true]").length];
      },key),[metric,gapTimes[i],true,1]);
    }
    // Close the group in place; on the cache chart ArrowRight then selects the fifth turn.
    await page.press("Enter");
    assert.equal(await page.evaluate(() => !!ui("usage-analysis",".ir-compaction-times")),false);
    if (metric === "hit") {
      await page.press("ArrowRight");
      assert.deepEqual(await page.evaluate(() => [ui("usage-analysis",'.ir-cache-selected').dataset.turnId,
        ui("usage-analysis",'.ir-cache-facts dd').innerText]),["measured-4","93%"]);
    }
  }
  // At 320px the main composer has no room for its HUD. Returning focus
  // to the usage button is meaningful only when it is visible again.
  await page.press("Escape");
  await page.waitFor("narrow composer closes both analysis and usage details", () =>
    !ui("usage-analysis", ".ir-analysis-dialog") && ui("hud", ".ir-hud").hidden && !ui("hud", ".ir-detail").matches(":popover-open"));
  await page.resize(1000);
  await page.waitFor("composer usage button visible", () => ui("hud", ".ir-hud").checkVisibility());
  await page.click(hud, "hud"); await page.click(inspect, "hud");
  await page.waitFor("session chart open again", () => ui("usage-analysis", ".ir-trend")?.checkVisibility());
  await page.press("Escape");
  await page.waitFor("focus returns to the visible session entry", () => {
    const entry = ui("hud", '[data-usage-entry=session]');
    return entry.checkVisibility() && entry.matches(":focus");
  });
}, {paired:true}));

test("a measured compaction keeps its reported drop, cache gaps and model or stream switches break lines", { timeout:15000 }, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 10000, "Field"), p = raw.projection, base = p.providerTurns[0];
  const at = sec => new Date(Date.UTC(2026,11,7,10) + sec * 1000).toISOString();
  p.providerTurns = [1,2,3,4,5,7,8].map((turn,i) => ({
    ...base, id:`t-${turn}`, ordinal:turn, completedAt:at(turn*10), model:i<3?"Field":"Bay",
    nativeThreadRef:{driver:"fixture",nativeId:i<4?"north":"south"},
    tokenUsage:{usedTokens:60+i, maxTokens:100, inputTokens:100, ...(i!==2 && {cachedInputTokens:60+i})}
  }));
  p.turnItems = [{id:"ev",type:"compaction",threadId:"thread:1",status:"completed",providerThreadId:base.providerThreadId,
    completedAt:at(12),beforeTokenCount:90,afterTokenCount:0}];
  fixture.control.view = body => body.usageAnalysis && {usageAnalysis:projectUsage(raw,body,body.usageOptions)};
  await page.click(hud,"hud"); await page.click(inspect,"hud");
  await page.waitFor("measured compaction", () => ui("usage-analysis",'[data-positioned=axis]')?.checkVisibility());
  const drop = await page.evaluate(() => {
    const d = ui("usage-analysis",".ir-trend-compact-drop");
    return ["x1","x2","y1","y2"].map(k => Number(d.getAttribute(k)));
  });
  assert.equal(drop[0],drop[1]); assert.deepEqual(drop.slice(2),[10,100]);
  await page.click("[data-positioned=axis]",title);
  assert.match(await page.evaluate(() => ui("usage-analysis",".ir-compaction-times").innerText),/压缩前 90 → 压缩后 0 tokens/);
  await page.click('[aria-label="缓存与压缩"]',title);
  assert.deepEqual(await page.evaluate(() => {
    const c = ui("usage-analysis",".ir-cache-trend"), pts = [...c.querySelectorAll("[data-turn-id]")];
    const nearest = v => pts.reduce((a,b) => Math.abs(parseFloat(a.style.left)-v) < Math.abs(parseFloat(b.style.left)-v) ? a : b).dataset.turnId;
    return [...c.querySelectorAll(".ir-trend-line")].map(l => [nearest(+l.getAttribute("x1")),nearest(+l.getAttribute("x2")),getComputedStyle(l).strokeDasharray]);
  }), [["t-1","t-2","none"],["t-7","t-8","none"]]);
  assert.equal(await page.evaluate(() => ui("usage-analysis",'[data-missing=true]').dataset.turnId),"t-3");
}, {paired:true}));

test("same-origin web entry uses only the selected thread's bounded detail", {timeout:15000}, t => withChat(t, async (page, fixture) => {
  Object.assign(fixture.detail, sample("thread:1", 4321, "web-model"));
  await page.click(hud, "hud"); await page.click(inspect, "hud");
  await page.waitFor("web receipts", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("4,321"));
  await page.click('[aria-label="回合与工具"]', title);
  assert.match(await page.evaluate(() => ui("usage-analysis", ".ir-analysis-dialog").innerText), /web-model/);
  await page.press("Escape"); assert.ok(await page.evaluate(() => ui("hud", '[data-usage-entry="session"]').matches(":focus")));
  assert.deepEqual(fixture.historyReads, []);
}));

test("selected day survives a model change, sorts by complete input, opens the matching growth and returns to the same session", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const reads = [];
  fixture.control.view = body => {
    if (!body.usageAnalysis) return;
    reads.push(body.usageOptions);
    const raw = sample(body.threadId, 100, "m"), base = raw.projection.providerTurns[0], side = body.threadId === "notes";
    const values = [[3,"m", side ? 0 : 9000,10], [4,"x",side ? 0 : 5000,20], [4,"m",side ? 400 : 12,800],
      [4,"m",side ? 300 : 15,890], [4,"m",5,891]];
    raw.projection.providerTurns = values.map(([day,model,input,usedTokens], i) => ({...base, id:`t${i}`, ordinal:i+1, model,
      completedAt:`2026-12-0${day}T10:0${i}:00Z`, tokenUsage:{usedTokens}, turnTokenUsage:{...base.turnTokenUsage,inputTokens:input} }));
    return { usageAnalysis:projectUsage(raw, body, body.usageOptions) };
  };
  await page.click(hud, "hud"); await page.click(all, "hud");
  await page.waitFor("sessions", () => ui("modal", '.ir-usage-line[aria-label="Side notes"]')?.checkVisibility() || ui("modal", '[data-usage-focus="reload"]')?.checkVisibility());
  const pick = async (id, value) => page.evaluate((id, value) => {
    const e = ui("modal", `[data-usage-focus="${id}"]`); e.value = value; e.dispatchEvent(new Event("change"));
  }, id, value);
  await page.click('[data-usage-focus="period-all"]', "modal");
  assert.equal(await page.evaluate(() => ui("modal", '[data-usage-focus="period-all"]').getAttribute("aria-pressed")), "true");
  await pick("day", "2026-12-04");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-usage-line").dataset.usageFocus), "thread:1");
  await pick("model", "m");
  assert.equal(await page.evaluate(() => ui("modal", '[data-usage-focus="day"]').value), "2026-12-04");
  assert.equal(await page.evaluate(() => ui("modal", ".ir-usage-line").dataset.usageFocus), "notes");
  await page.click('.ir-usage-line', "modal");
  await page.waitFor("scoped peak", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("+90 tokens"));
  assert.match(await page.evaluate(() => ui("usage-analysis", "header").innerText), /2026-12-04 · m/);
  assert.equal(await page.evaluate(() => ui("usage-analysis", "select").selectedOptions[0].textContent), "第 1 轮 · 模型回合 4");
  await page.press("Escape");
  assert.deepEqual(await page.evaluate(() => [ui("modal", '[data-usage-focus="day"]').value, ui("modal", '[data-usage-focus="model"]').value,
    ui("modal", ".ir-usage-line:focus")?.dataset.usageFocus]), ["2026-12-04","m","notes"]);
  assert.equal(reads.filter(v => v.statistics).length, 2); assert.ok(reads.every(v => !v.history));
}, { paired:true, threads }));

test("an explicit history read preserves the snapshot on failure, retries, and counts all 215 receipts", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 10, "m"), base = raw.projection.providerTurns[0];
  raw.hasMoreHistory = true;
  let fullReads = 0;
  fixture.control.view = body => {
    if (!body.usageAnalysis) return;
    const options = body.usageOptions;
    if (!options.history) return { usageAnalysis:projectUsage(raw, body, options) };
    if (++fullReads === 1) return 503;
    const full = structuredClone(raw); delete full.hasMoreHistory;
    full.projection.providerTurns = Array.from({length:215}, (_, i) => ({...base,id:`turn-${i}`,ordinal:i+1}));
    return { usageAnalysis:projectUsage(full, body, options) };
  };
  await page.click(hud, "hud"); await page.click(inspect, "hud");
  const full = '[aria-label="加载完整历史"]';
  await page.waitFor("manual history control", () => ui("usage-analysis", '[aria-label="加载完整历史"]')?.checkVisibility());
  assert.equal(fullReads,0); await page.click(full,title);
  await page.waitFor("retry with last snapshot", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("仍显示上次"));
  assert.match(await page.evaluate(() => ui("usage-analysis", ".ir-analysis-dialog").innerText), /1 \/ 1/);
  await page.click(full,title);
  await page.waitFor("whole-session total", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("2,150"));
  assert.match(await page.evaluate(() => ui("usage-analysis", ".ir-analysis-dialog").innerText), /200 \/ 215/);
  assert.equal(fullReads,2);
  await page.click('[aria-label="回合与工具"]',title); assert.equal(await page.evaluate(() => ui("usage-analysis", "select").length),200);
}, {paired:true}));

test("same-origin session history uses the host history reader and rejects another thread's projection", {timeout:20000}, t => withChat(t, async (page, fixture) => {
  Object.assign(fixture.detail, sample("thread:1", 222, "web"), {hasMoreHistory:true});
  fixture.control.history = sample("other", 98765, "elsewhere");
  const full = '[aria-label="加载完整历史"]';
  await page.click(hud,"hud"); await page.click(inspect,"hud");
  await page.waitFor("web history control", () => ui("usage-analysis", '[aria-label="加载完整历史"]')?.checkVisibility());
  await page.click(full,title);
  await page.waitFor("foreign projection rejected", () => ui("usage-analysis",".ir-analysis-dialog")?.innerText.includes("此次读取失败"));
  assert.doesNotMatch(await page.evaluate(() => ui("usage-analysis",".ir-analysis-dialog").innerText), /98,765/);
  fixture.control.history = sample("thread:1", 45321, "web");
  await page.click(full,title);
  await page.waitFor("correct whole session", () => ui("usage-analysis",".ir-analysis-dialog")?.innerText.includes("45,321"));
}));

test("antigravity native usage supplements turns without T3 tokenUsage, separates reply and checkpoint readings, and fits 320px", {timeout:25000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 150000, "Gemini"), p = raw.projection, base = p.providerTurns[0];
  delete base.tokenUsage;
  base.turnTokenUsage = { usageScope:"main_agent", usageStatus:"complete", inputTokens:150000, cachedInputTokens:120000, outputTokens:5000 };
  p.providerTurns = [
    base,
    { ...base, id:"turn-2", ordinal:2, turnTokenUsage:null },
    { ...base, id:"turn-3", ordinal:3, turnTokenUsage:null }
  ];
  const gate1 = Promise.withResolvers(), started1 = Promise.withResolvers(), reads = [];
  t.after(gate1.resolve);
  fixture.control.view = async body => {
    if (!body.usageAnalysis) return;
    const { compositionFor, localInputKey } = body.usageOptions;
    if (compositionFor) {
      reads.push([compositionFor, localInputKey]);
      const scope = { environmentId:body.environmentId, threadId:body.threadId, compositionFor };
      if (compositionFor === "turn-1") {
        started1.resolve();
        await gate1.promise;
        return { usageAnalysis:{
          ...scope,
          composition:{ source:"antigravity", basis:"native_groups", system:3000, definitions:2000, skills:4000,
            memory:1500, agents:1000, dialogue:4000, files:12000, tool:6000, other:8500 },
          nativeUsage:{ source:"antigravity", input:42000, cached:35000, output:1200, modelReplies:3,
            checkpoints:2, checkpointInput:95000, checkpointCached:80000, checkpointOutput:2400 }
        } };
      }
      if (compositionFor === "turn-2") {
        return { usageAnalysis:{
          ...scope,
          composition:null,
          nativeUsage:{ source:"antigravity", input:10000, cached:0, output:0, modelReplies:1,
            checkpoints:0, checkpointInput:0, checkpointCached:0, checkpointOutput:0 }
        } };
      }
      if (compositionFor === "turn-3") {
        return { usageAnalysis:{
          ...scope,
          composition:null,
          nativeUsage:{ source:"antigravity", input:10000, cached:8000, output:500, windowTokens:50000, modelReplies:2,
            checkpoints:0, checkpointInput:0, checkpointCached:0, checkpointOutput:0 }
        } };
      }
      return { usageAnalysis:{ ...scope, composition:null } };
    }
    const data = projectUsage(raw, body, body.usageOptions);
    data.rows[0].localInputKey = "agy-key-1";
    data.rows[1].localInputKey = "agy-key-2";
    data.rows[2].localInputKey = "agy-key-3";
    data.selectedId = "turn-1";
    return { usageAnalysis:data };
  };

  await page.click(hud, "hud");
  await page.click(inspect, "hud");
  await page.waitFor("overview totals without premature local reads", () => ui("usage-analysis", ".ir-usage-values")?.innerText.includes("150k"));
  assert.deepEqual(reads, []);

  await page.click('[aria-label="回合与工具"]', title);
  await started1.promise;
  assert.deepEqual(await page.evaluate(() => {
    const comp = ui("usage-analysis", ".ir-composition");
    return [comp?.dataset.mode, comp?.dataset.source, comp?.dataset.loading, !!ui("usage-analysis", ".ir-native-usage")];
  }), ["degraded", "t3", "true", false]);

  gate1.resolve();
  await page.waitFor("antigravity native reading and composition", () =>
    ui("usage-analysis", ".ir-native-usage")?.dataset.source === "antigravity" &&
    ui("usage-analysis", ".ir-composition")?.dataset.source === "antigravity");

  const turn1 = await page.evaluate(() => {
    const dialog = ui("usage-analysis", ".ir-analysis-dialog");
    const ledger = dialog.querySelector(".ir-turn-facts");
    const native = dialog.querySelector(".ir-native-usage");
    const nativeFacts = Object.fromEntries([...native.querySelectorAll(".ir-turn-facts > div")]
      .map(row => [row.querySelector("dt").textContent.trim(), row.querySelector("dd").textContent.trim()]));
    const comp = dialog.querySelector(".ir-composition");
    const legend = Object.fromEntries([...comp.querySelectorAll(".ir-cell-key > div")]
      .map(row => [row.querySelector("dt").textContent.trim(), row.querySelector("dd").textContent.trim()]));
    const dotColors = [...comp.querySelectorAll(".ir-cell-key .ir-dot")].map(dot => getComputedStyle(dot).backgroundColor);
    const segmentColors = [...new Set([...comp.querySelectorAll(".ir-cell-grid [data-segment]")]
      .filter(s => s.dataset.segment !== "mixed").map(s => getComputedStyle(s).backgroundColor))];
    return {
      ledgerText:ledger.innerText,
      nativeText:native.innerText,
      nativeFacts,
      checkpoints:native.querySelector(".ir-native-checkpoints")?.dataset.checkpoints ?? null,
      compMode:comp.dataset.mode,
      compBasis:comp.dataset.basis,
      compText:comp.innerText,
      legend,
      cellCount:comp.querySelectorAll(".ir-cell-grid > i").length,
      dotColorCount:new Set(dotColors).size,
      segmentColors,
      dotColors
    };
  });
  assert.match(turn1.ledgerText, /150,000/);
  assert.match(turn1.ledgerText, /120,000/);
  assert.match(turn1.ledgerText, /5,000/);
  assert.deepEqual(turn1.nativeFacts, {
    "回复输入":"42,000",
    "其中缓存读取":"35,000",
    "回复输出":"1,200",
    "回复缓存命中":"83.3%"
  });
  assert.match(turn1.nativeText, /共 3 次回复/);
  assert.equal(turn1.checkpoints, "2");
  assert.match(turn1.nativeText, /2 个检查点.*95,000.*80,000.*2,400/);
  assert.equal(turn1.compMode, "attributed");
  assert.equal(turn1.compBasis, "input");
  assert.equal(turn1.cellCount, 100);
  assert.deepEqual(Object.keys(turn1.legend), ["系统提示", "工具定义", "技能清单", "规则与指令", "子 Agent 说明",
    "对话与工具调用", "文件读取", "其他工具输出", "未归类输入"]);
  assert.equal(turn1.dotColorCount, 9);
  assert.deepEqual(new Set(turn1.segmentColors), new Set(turn1.dotColors));
  assert.match(turn1.compText, /Antigravity 原生 token 估算/);

  await page.resize(320);
  for (const dark of [false, true]) {
    const fit = await page.evaluate(dark => {
      document.documentElement.style.setProperty("--popover", dark ? "#262626" : "#fff");
      document.documentElement.style.setProperty("--foreground", dark ? "#eee" : "#222");
      const dialog = ui("usage-analysis", ".ir-analysis-dialog");
      const native = dialog.querySelector(".ir-native-usage"), comp = dialog.querySelector(".ir-composition");
      const r = dialog.getBoundingClientRect();
      return {
        dialog:dialog.scrollWidth <= dialog.clientWidth,
        native:native.scrollWidth <= native.clientWidth,
        comp:comp.scrollWidth <= comp.clientWidth,
        inViewport:r.left >= 8 && r.right <= innerWidth - 8
      };
    }, dark);
    assert.deepEqual(fit, { dialog:true, native:true, comp:true, inViewport:true });
  }

  // Turn 2: no composition breakdown, no checkpoints, measured zero cache & output.
  await page.click('[aria-label="下一个模型回合"]', title);
  await page.waitFor("turn 2 measured native reading without composition", () =>
    ui("usage-analysis", ".ir-native-usage")?.innerText.includes("10,000"));
  const turn2 = await page.evaluate(() => {
    const native = ui("usage-analysis", ".ir-native-usage");
    const comp = ui("usage-analysis", ".ir-composition");
    const facts = Object.fromEntries([...native.querySelectorAll(".ir-turn-facts > div")]
      .map(row => [row.querySelector("dt").textContent.trim(), row.querySelector("dd").textContent.trim()]));
    return {
      facts,
      hasCheckpoints:!!native.querySelector(".ir-native-checkpoints"),
      nativeText:native.innerText,
      compSource:comp.dataset.source,
      compMode:comp.dataset.mode,
      compText:comp.innerText,
      fits:ui("usage-analysis", ".ir-analysis-dialog").scrollWidth <= ui("usage-analysis", ".ir-analysis-dialog").clientWidth
    };
  });
  assert.deepEqual(turn2.facts, {
    "回复输入":"10,000",
    "其中缓存读取":"0",
    "回复输出":"0",
    "回复缓存命中":"0%"
  });
  assert.equal(turn2.hasCheckpoints, false);
  assert.doesNotMatch(turn2.nativeText, /检查点/);
  assert.equal(turn2.compSource, "antigravity");
  assert.equal(turn2.compMode, "degraded");
  assert.match(turn2.compText, /10k tokens/);
  assert.equal(turn2.fits, true);

  // Turn 3: window capacity known but composition is null; never plot cache ratio as source breakdown.
  await page.click('[aria-label="下一个模型回合"]', title);
  await page.waitFor("turn 3 native reading with uncategorized window grid", () =>
    ui("usage-analysis", ".ir-native-usage")?.innerText.includes("80%"));
  const turn3 = await page.evaluate(() => {
    const comp = ui("usage-analysis", ".ir-composition");
    const legendKeys = [...comp.querySelectorAll(".ir-cell-key dt")].map(dt => dt.textContent.trim());
    return {
      source:comp.dataset.source,
      mode:comp.dataset.mode,
      basis:comp.dataset.basis,
      legendKeys,
      fits:comp.scrollWidth <= comp.clientWidth
    };
  });
  assert.equal(turn3.source, "antigravity");
  assert.equal(turn3.mode, "uncategorized");
  assert.equal(turn3.basis, "window");
  assert.deepEqual(turn3.legendKeys, ["未归类输入", "模型窗口余量"]);
  assert.equal(turn3.fits, true);

  // Overview totals remain untouched and returning to Turn 3 does not re-fetch.
  await page.click('[aria-label="概览"]', title);
  assert.match(await page.evaluate(() => ui("usage-analysis", ".ir-usage-values").innerText), /150k/);
  await page.click('[aria-label="回合与工具"]', title);
  assert.deepEqual(reads, [["turn-1", "agy-key-1"], ["turn-2", "agy-key-2"], ["turn-3", "agy-key-3"]]);
}, {paired:true}));

test("antigravity fallback when native evidence is unavailable and async turn switching prevents cross-write", {timeout:25000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 64000, "Gemini"), p = raw.projection, base = p.providerTurns[0];
  delete base.tokenUsage;
  p.providerTurns = [
    base,
    { ...base, id:"turn-2", ordinal:2, turnTokenUsage:{ usageScope:"main_agent", usageStatus:"complete", inputTokens:22000, cachedInputTokens:0, outputTokens:1100 } },
    { ...base, id:"turn-3", ordinal:3, turnTokenUsage:null }
  ];
  const started1 = Promise.withResolvers(), closed1 = Promise.withResolvers(), gate1 = Promise.withResolvers();
  t.after(gate1.resolve);
  let turn1Calls = 0;
  fixture.control.view = async (body, response) => {
    if (!body.usageAnalysis) return;
    const { compositionFor } = body.usageOptions;
    if (compositionFor) {
      const scope = { environmentId:body.environmentId, threadId:body.threadId, compositionFor };
      if (compositionFor === "turn-1") {
        if (++turn1Calls === 1) {
          response.once("close", closed1.resolve);
          started1.resolve();
          await gate1.promise;
        }
        return { usageAnalysis:{
          ...scope,
          composition:{ source:"antigravity", dialogue:7777, files:10000, tool:5000, other:55000 },
          nativeUsage:{ source:"antigravity", input:77777, cached:55555, output:3333, modelReplies:5,
            checkpoints:3, checkpointInput:88888, checkpointCached:66666, checkpointOutput:4444 }
        } };
      }
      if (compositionFor === "turn-2") return { usageAnalysis:{ ...scope, composition:null } };
      if (compositionFor === "turn-3") return 503;
    }
    const data = projectUsage(raw, body, body.usageOptions);
    for (const [index, row] of data.rows.entries()) row.localInputKey = `agy-race-${index + 1}`;
    data.selectedId = "turn-1";
    return { usageAnalysis:data };
  };

  await page.click(hud, "hud");
  await page.click(inspect, "hud");
  await page.waitFor("analysis tabs", () => ui("usage-analysis", '[aria-label="回合与工具"]')?.checkVisibility());
  await page.click('[aria-label="回合与工具"]', title);
  await started1.promise;

  // Switch to turn-2 before turn-1 resolves; turn-1 must abort and never cross-write into turn-2.
  await page.click('[aria-label="下一个模型回合"]', title);
  await closed1.promise;
  gate1.resolve();
  await page.waitFor("turn 2 fallback settled", () => {
    const comp = ui("usage-analysis", ".ir-composition");
    return comp?.dataset.mode === "degraded" && !comp.dataset.loading;
  });
  const turn2 = await page.evaluate(() => ({
    hasNative:!!ui("usage-analysis", ".ir-native-usage"),
    source:ui("usage-analysis", ".ir-composition").dataset.source,
    text:ui("usage-analysis", ".ir-analysis-dialog").innerText
  }));
  assert.equal(turn2.hasNative, false);
  assert.equal(turn2.source, "t3");
  assert.match(turn2.text, /T3 记录了本回合累计输入 22,000 tokens/);
  assert.doesNotMatch(turn2.text, /77,777|55,555|88,888|3 个检查点/);

  // Turn 3 fails with 503 and degrades cleanly without crashing.
  await page.click('[aria-label="下一个模型回合"]', title);
  await page.waitFor("turn 3 failure fallback settled", () => {
    const comp = ui("usage-analysis", ".ir-composition");
    return comp?.dataset.mode === "degraded" && !comp.dataset.loading && comp.innerText.includes("T3 未提供本次请求的输入量");
  });
  assert.equal(await page.evaluate(() => !!ui("usage-analysis", ".ir-native-usage")), false);

  // Returning to turn-1 fetches cleanly because the aborted earlier request did not poison it.
  await page.evaluate(() => { const s = ui("usage-analysis", "select"); s.selectedIndex = 0; s.dispatchEvent(new Event("change")); });
  await page.waitFor("turn 1 native usage after revisit", () =>
    ui("usage-analysis", ".ir-native-usage")?.innerText.includes("77,777"));
  assert.equal(turn1Calls, 2);
  await page.resize(320);
  const revisit = await page.evaluate(() => {
    const d = ui("usage-analysis", ".ir-analysis-dialog");
    return {
      text:d.querySelector(".ir-native-usage").innerText,
      fits:d.scrollWidth <= d.clientWidth
    };
  });
  assert.match(revisit.text, /3 个检查点/);
  assert.equal(revisit.fits, true);
}, {paired:true}));

test("usage statistics includes archived sessions and partial receipts by default, filters by scope, and skips pruning on archive fetch failure", {timeout:30000}, t => withChat(t, async (page, fixture) => {
  const nowIso = new Date().toISOString();
  const archivedThread = {
    ...fixture.data.threads[0], id:"arch-1", projectId:"arch-project", title:"Archived work",
    archivedAt:nowIso, updatedAt:nowIso, itemCount:5
  };
  fixture.control.archived = {
    snapshotSequence:fixture.data.snapshotSequence,
    projects:[{ id:"arch-project", workspaceRoot:"/tmp/archived-repo" }],
    threads:[archivedThread]
  };
  const makePartial = (id, fullInput, partialInput, model) => {
    const raw = sample(id, fullInput, model), p = raw.projection, base = p.providerTurns[0];
    p.providerTurns.push({
      ...base, id:"turn-partial", ordinal:2, status:"interrupted",
      turnTokenUsage:{ usageScope:"main_agent", usageStatus:"partial", inputTokens:partialInput, cachedInputTokens:Math.round(partialInput * 0.5), outputTokens:30 }
    });
    return raw;
  };
  const raws = new Map([
    ["thread:1", makePartial("thread:1", 10000, 5000, "primary")],
    ["arch-1", sample("arch-1", 40000, "arch-model")]
  ]);
  let failArchived = false;
  const statCalls = [];
  fixture.control.view = body => {
    if (body.archivedOnly && failArchived) return 503;
    if (!body.usageAnalysis) return;
    if (body.usageOptions?.statistics) statCalls.push(body.threadId);
    return { usageAnalysis:projectUsage(raws.get(body.threadId), body, body.usageOptions) };
  };

  await page.click(hud, "hud");
  await page.click(all, "hud");
  await page.waitFor("both active and archived sessions loaded", () =>
    ui("modal", ".ir-st-scope")?.innerText.includes("已读取 2 / 2") &&
    ui("modal", '[data-usage-focus="arch-1"]')?.checkVisibility());

  const initial = await page.evaluate(() => {
    const panel = ui("modal", ".ir-stats");
    const kpis = [...panel.querySelectorAll(".ir-st-kpi")].map(k => k.title);
    return {
      archiveFilter:panel.querySelector('[data-usage-focus="archive"]').value,
      scope:panel.querySelector(".ir-st-scope").innerText,
      cov:panel.querySelector(".ir-st-coverage summary").innerText,
      archSub:panel.querySelector('[data-usage-focus="arch-1"] .ir-st-sub').innerText,
      kpis,
      rows:[...panel.querySelectorAll(".ir-usage-line")].map(r => r.dataset.usageFocus)
    };
  });
  assert.equal(initial.archiveFilter, "all");
  assert.match(initial.scope, /含 1 个已归档/);
  assert.match(initial.cov, /3\/3 个模型回合有回执（含 1 个部分回执）/);
  assert.match(initial.archSub, /archived-repo.*已归档/);
  assert.equal(initial.kpis[0], "55,000 tokens");
  assert.deepEqual(initial.rows, ["arch-1", "thread:1"]);

  // Filter to active only -> only active (10000 + 5000 partial = 15,000).
  const pickArchive = value => page.evaluate(value => {
    const s = ui("modal", '[data-usage-focus="archive"]');
    s.value = value;
    s.dispatchEvent(new Event("change"));
  }, value);
  await pickArchive("active");
  await page.waitFor("active-only totals", () => ui("modal", ".ir-st-kpi")?.title === "15,000 tokens");
  assert.deepEqual(await page.evaluate(() => [...ui("modal", ".ir-stats").querySelectorAll(".ir-usage-line")].map(r => r.dataset.usageFocus)), ["thread:1"]);

  // Filter to archived only -> 40,000 tokens, drill into archived session analysis.
  await pickArchive("archived");
  await page.waitFor("archived-only totals", () => ui("modal", ".ir-st-kpi")?.title === "40,000 tokens");
  await page.click('[data-usage-focus="arch-1"]', "modal");
  await page.waitFor("archived session drilldown", () => ui("usage-analysis", ".ir-session-title")?.textContent === "Archived work");
  await page.press("Escape");
  await page.waitFor("returned to archived row", () => ui("modal", '[data-usage-focus="arch-1"]')?.matches(":focus"));

  // English & 320px narrow check without overflow.
  await pickArchive("all");
  await page.click('[data-lang="en"]', "modal");
  await page.resize(320);
  const narrow = await page.evaluate(() => {
    const d = ui("modal", "dialog");
    return {
      fits:d.scrollWidth <= d.clientWidth,
      scope:d.querySelector(".ir-st-scope").innerText,
      cov:d.querySelector(".ir-st-coverage summary").innerText,
      archSub:d.querySelector('[data-usage-focus="arch-1"] .ir-st-sub').innerText
    };
  });
  assert.equal(narrow.fits, true);
  assert.match(narrow.scope, /1 archived/);
  assert.match(narrow.cov, /3\/3 model turns with receipts \(1 partial\)/);
  assert.match(narrow.archSub, /Archived/);

  // Reload while archived endpoint fails -> shows note and does NOT prune cached archived entry when it recovers.
  await page.resize(1000);
  const callsBeforeFail = statCalls.length;
  failArchived = true;
  await page.click('[data-usage-focus="reload"]', "modal");
  await page.waitFor("archive failure notice", () => ui("modal", ".ir-st-scope")?.innerText.includes("Archived list failed"));
  failArchived = false;
  await page.click('[data-usage-focus="reload"]', "modal");
  await page.waitFor("archived list restored from cache", () => ui("modal", ".ir-st-scope")?.innerText.includes("Read 2 / 2"));
  assert.equal(statCalls.length, callsBeforeFail);
}, {paired:true}));

test("usage statistics and single-session drilldown display locally recovered receipts alongside T3 complete, partial, and missing turns", {timeout:30000}, t => withChat(t, async (page, fixture) => {
  const raw = sample("thread:1", 10000, "codex/gpt-test"), p = raw.projection, base = p.providerTurns[0];
  p.providerTurns.push(
    { ...base, id:"turn-partial", ordinal:2, status:"interrupted",
      turnTokenUsage:{ usageScope:"main_agent", usageStatus:"partial", inputTokens:4000, cachedInputTokens:2000, cacheCreationTokens:0, outputTokens:40, models:["codex/gpt-test"] } },
    { ...base, id:"turn-recovered", ordinal:3, status:"interrupted", turnTokenUsage:undefined },
    { ...base, id:"turn-missing", ordinal:4, status:"running", turnTokenUsage:undefined }
  );
  const recoveredReceipts = new Map([
    ["turn-recovered", { input:20000, output:150, cached:16000, written:0, models:["codex/gpt-test"], source:"local_codex" }]
  ]);
  fixture.control.view = body => {
    if (!body.usageAnalysis) return;
    return { usageAnalysis:projectUsage(raw, body, { ...body.usageOptions, recoveredReceipts }) };
  };

  await page.click(hud, "hud");
  await page.click(all, "hud");
  await page.waitFor("recovered totals rendered", () => ui("modal", ".ir-st-kpi")?.title === "34,000 tokens");

  // Open coverage disclosure and check Chinese breakdown
  await page.click(".ir-st-coverage summary", "modal");
  const zh = await page.evaluate(() => {
    const panel = ui("modal", ".ir-stats");
    return {
      summary: panel.querySelector(".ir-st-coverage summary").innerText,
      body: panel.querySelector(".ir-st-cov-body").innerText
    };
  });
  assert.match(zh.summary, /3\/4 个模型回合有回执（含 1 个部分回执、1 个本机补算）/);
  assert.match(zh.body, /T3 完整回执 1 个，T3 部分回执 1 个，本机日志补算 1 个，仍缺回执 1 个/);
  assert.match(zh.body, /当前 T3 环境/);

  // Drill into single-session Usage Details (opens on Tab 1 turn detail when fromStats=true)
  await page.click('[data-usage-focus="thread:1"]', "modal");
  await page.waitFor("turn picker visible", () => ui("usage-analysis", "select")?.checkVisibility());
  await page.evaluate(() => {
    const s = ui("usage-analysis", "select");
    s.value = "2";
    s.dispatchEvent(new Event("change"));
  });
  await page.waitFor("recovered turn badge shown", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("本机日志补算（已计入累计）"));

  // Switch to Tab 0 (overview) and verify totals coverage consistency
  await page.click(".ir-usage-tabs button:first-of-type", "usage-analysis");
  await page.waitFor("session overview totals", () => ui("usage-analysis", ".ir-analysis-dialog")?.innerText.includes("已计入回执"));
  const detailZh = await page.evaluate(() => ui("usage-analysis", ".ir-analysis-dialog").innerText);
  assert.match(detailZh, /已计入回执 3 \/ 4（含 1 条部分回执、1 条本机补算）/);
  await page.press("Escape");

  // Switch language to English and verify coverage text
  await page.click('[data-lang="en"]', "modal");
  const en = await page.evaluate(() => {
    const panel = ui("modal", ".ir-stats");
    return {
      summary: panel.querySelector(".ir-st-coverage summary").innerText,
      body: panel.querySelector(".ir-st-cov-body").innerText
    };
  });
  assert.match(en.summary, /3\/4 model turns with receipts \(1 partial, 1 recovered locally\)/);
  assert.match(en.body, /1 complete, 1 partial, 1 recovered locally, 1 missing/);
}, {paired:true}));
