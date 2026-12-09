import assert from "node:assert/strict";
import test from "node:test";
import { openSettingsForLoadedChat, withChat } from "./browser-fixture.mjs";

async function openSidebar(page) {
  await openSettingsForLoadedChat(page);
  await page.click('[role=tab][aria-label="会话栏"]', "modal");
}

test("four keyboard and drag controls adjust only their own row surface and preserve stored strengths", t => withChat(t, async page => {
  await page.click("[data-related=jobs]", "relation-links");
  await openSidebar(page);
  function colors() {
    const main = document.querySelector("#live > [data-sidebar-row]");
    const child = ui("relation-links", '[data-focus="a:child"]');
    return [getComputedStyle(main).backgroundImage, getComputedStyle(main, "::before").backgroundColor,
      getComputedStyle(child).backgroundImage, getComputedStyle(child, "::before").backgroundColor];
  }
  const keys = ["rowTintStrength", "rowStripeStrength", "taskTintStrength", "taskStripeStrength"];
  for (const mode of ["dark", "light"]) {
    await page.evaluate(mode => { document.documentElement.style.colorScheme = mode; }, mode);
    for (const [i, key] of keys.entries()) {
      const before = await page.evaluate(colors);
      await page.evaluate(key => ui("modal", `[data-strength="${key}"]`).focus(), key);
      await page.press("ArrowLeft");
      const after = await page.evaluate(colors);
      assert.notEqual(after[i], before[i], `${mode} ${key}`);
      assert.deepEqual(after.filter((_, j) => i !== j), before.filter((_, j) => i !== j));
      assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem("irisrail.settings.v1"))[key], key), 95);
      await page.press("ArrowRight");
      assert.deepEqual(await page.evaluate(colors), before);
    }
  }
  const baseline = await page.evaluate(colors);
  await page.evaluate(() => {
    const node = ui("modal", "[data-strength=rowTintStrength]");
    node.focus(); node.value = "175"; node.dispatchEvent(new Event("input"));
  });
  const preview = await page.evaluate(colors);
  assert.notEqual(preview[0], baseline[0]); assert.deepEqual(preview.slice(1), baseline.slice(1));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).rowTintStrength), 100);
  await page.evaluate(() => ui("modal", "[data-strength=rowTintStrength]").dispatchEvent(new PointerEvent("pointercancel")));
  assert.deepEqual(await page.evaluate(colors), baseline);
  await page.evaluate(() => ui("modal", "[data-strength=rowTintStrength]").focus());
  await page.press("End");
  await page.click("[data-setting=status]", "modal");
  assert.equal(await page.evaluate(() => ui("modal", "[data-strength=rowTintStrength]").checkVisibility()), false);
  assert.equal((await page.evaluate(colors))[0], "none");
  await page.click("[data-setting=status]", "modal");
  assert.deepEqual(await page.evaluate(colors), preview);
  const start = await page.evaluate(() => performance.timeOrigin);
  await page.send("Page.reload");
  await page.waitFor("restored composer and sidebar", start => performance.timeOrigin !== start &&
    window.ui?.("hud", '.ir-hud [data-part=week]')?.textContent === "周89%" &&
    !!document.querySelector("#live")?.dataset.irisrailState, start);
  await openSidebar(page);
  assert.equal(await page.evaluate(() => ui("modal", "[data-strength=rowTintStrength]").value), "175");
  await page.click(".ir-appearance-detail:has([data-strength=rowTintStrength]) .ir-appearance-reset", "modal");
  assert.equal(await page.evaluate(() => ui("modal", "[data-strength=rowTintStrength]").value), "100");
}, { paired: true, rightPanel: true, threads: base => [{ ...base, id: "child", parentThreadId: base.id,
  relationshipToParent: "subagent", creationSource: "mcp", status: "running", activeRunId: "run" }] }));

test("project colors follow disclosure and preserve the selected row, including cancelled custom choices", t => withChat(t, async page => {
  await openSidebar(page);
  await page.evaluate(() => {
    const folder = document.createElement("li"); folder.dataset.testid = "sidebar-project-folder";
    folder.innerHTML = '<button data-sidebar-row="folder:atlas" aria-expanded="true"><span>◇</span><span class="truncate">Atlas</span></button>';
    document.body.append(folder);
  });
  const details = ".ir-appearance-detail:has([data-strength=projectTintStrength])";
  assert.equal(await page.evaluate(d => ui("modal", d).checkVisibility(), details), false);
  await page.click("[data-setting=projectHeaderHighlight]", "modal");
  for (const [theme, open, closed] of [["dark", "rgb(36, 33, 31)", "rgb(26, 24, 23)"], ["light", "rgb(236, 233, 230)", "rgb(243, 241, 239)"]]) {
    await page.evaluate(theme => { document.documentElement.style.colorScheme = theme; }, theme);
    const fill = expanded => page.evaluate(expanded => {
      const el = document.querySelector('[data-sidebar-row="folder:atlas"]');
      el.setAttribute("aria-expanded", String(expanded)); return getComputedStyle(el).backgroundColor;
    }, expanded);
    function selection() {
      const s = getComputedStyle(document.querySelector("#live > [aria-current=page]"));
      return [s.backgroundColor, s.backgroundImage, s.boxShadow];
    }
    const initial = await page.evaluate(selection);
    assert.equal(await fill(true), open); assert.equal(await fill(false), closed);
    await page.click('[data-color="#788897"]', "modal");
    const blue = await fill(true); assert.notEqual(blue, open); assert.notEqual(blue, await fill(false));
    await page.evaluate(() => {
      const picker = ui("modal", "input[type=color]");
      picker.focus();
      picker.value = "#bb1555";
      picker.dispatchEvent(new Event("input"));
      document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    assert.equal(await fill(true), blue);
    await page.evaluate(() => ui("modal", "input[type=color]").dispatchEvent(new Event("change")));
    const rose = await fill(true); assert.notEqual(rose, blue);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("irisrail.settings.v1")).projectColor), "#bb1555");
    await page.evaluate(() => ui("modal", "[data-strength=projectTintStrength]").focus());
    await page.press("Home"); assert.notEqual(await fill(true), rose);
    assert.deepEqual(await page.evaluate(selection), initial);
    await page.click(`${details} .ir-appearance-reset`, "modal");
    assert.equal(await fill(true), open);
  }
}));

test("only the native Waiting badge follows the status hue; optional side-chat colors use the child's state", t => withChat(t, async (page, fixture) => {
  function glyph(name) {
    const row = document.querySelector("#live > [data-sidebar-row]");
    row.querySelector(".native-status")?.remove();
    const badge = document.createElement("span"); badge.className = "native-status text-muted-foreground";
    badge.innerHTML = `<svg class="lucide lucide-${name}"></svg>Waiting`; row.append(badge);
    document.querySelector("#irisrail-root").dispatchEvent(new Event("irisrail:state"));
  }
  const thread = fixture.data.threads[0];
  Object.assign(thread, { status:"running", activeRunId:"current", blockedOnThreadWait:true });
  fixture.data.snapshotSequence++; await page.evaluate(glyph, "circle-dot-dashed");
  await page.waitFor("native waiting", () => document.querySelector("#live").dataset.irisrailState === "thread-wait");
  function ink() { return getComputedStyle(document.querySelector(".native-status")).color; }
  const native = await page.evaluate(() => getComputedStyle(document.querySelector(".native-status").parentElement).color);
  for (const theme of ["dark", "light"]) {
    await page.evaluate(theme => { document.documentElement.style.colorScheme = theme; }, theme);
    const current = await page.evaluate(ink); assert.notEqual(current, native);
    const hues = await page.evaluate(() => {
      const line = getComputedStyle(document.querySelector("#live > [data-sidebar-row]"), "::before").backgroundColor;
      const badge = getComputedStyle(document.querySelector(".native-status")).color;
      const swatch = document.createElement("span"); document.body.append(swatch);
      function hue(color) {
        swatch.style.color = `oklch(from ${color} .6 .1 h / 1)`; return getComputedStyle(swatch).color;
      }
      const values = [hue(line), hue(badge)]; swatch.remove(); return values;
    });
    assert.deepEqual(hues[0], hues[1]);
    const childFailure = await page.evaluate(() => {
      const parent = document.querySelector("#live"), state = parent.dataset.irisrailState;
      parent.dataset.irisrailState = "failed";
      const ink = getComputedStyle(parent.querySelector(".native-status")).color;
      parent.dataset.irisrailState = state;
      return ink;
    });
    assert.equal(childFailure, current);
  }
  for (const name of ["unplug", "circle-alert", "shield-question-mark", "message-circle-question-mark"]) {
    await page.evaluate(glyph, name); assert.equal(await page.evaluate(ink), native);
  }
  Object.assign(thread, {status:"idle", activeRunId:null, blockedOnThreadWait:false});
  fixture.data.snapshotSequence++;
  await page.evaluate(glyph, "circle-dot-dashed");
  await page.waitFor("idle background wait uses the visible host badge", () => document.querySelector("#live").dataset.irisrailState === "thread-wait");
  await page.click("[data-related=chats]", "relation-links");
  const chat = '[data-focus="a:side"]';
  assert.equal(await page.evaluate(s => ui("relation-links", s).dataset.status ?? null, chat), null);
  await openSidebar(page); await page.click("[data-setting=sideChatColors]", "modal");
  assert.equal(await page.evaluate(s => ui("relation-links", s).dataset.status, chat), "running");
  await page.evaluate(glyph, "circle-dot-dashed");
  for (const setting of ["status", "rowStripe"]) await page.click(`[data-setting=${setting}]`, "modal");
  await page.waitFor("host text restored", () => !document.querySelector("#live").hasAttribute("data-irisrail-state"));
  assert.equal(await page.evaluate(ink), native);
}, { paired: true, threads: base => [{ ...base, id: "side", parentThreadId: base.id, relationshipToParent: "side_chat",
  status: "running", activeRunId: "side-run" }] }));
