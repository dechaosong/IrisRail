import test from "node:test";
import assert from "node:assert/strict";
import { selectLanguage, withChat } from "./browser-fixture.mjs";
import { bounded } from "./fixtures.mjs";

function failedThread(base, id, patch = {}) {
  return {
    ...base,
    id,
    title: patch.title ?? `失败任务 ${id}`,
    status: "failed",
    activeRunId: null,
    latestRunId: patch.latestRunId ?? `run-${id}`,
    latestRunCompletedAt: patch.latestRunCompletedAt ?? "2026-12-16T07:50:39.000Z",
    updatedAt: patch.updatedAt ?? patch.latestRunCompletedAt ?? "2026-12-16T07:50:39.000Z",
    lastVisitedAt: patch.lastVisitedAt ?? null,
    ...patch
  };
}

function failedDetail(id, runId, { error, items = [], runtimeRequests = [] } = {}) {
  const snap = bounded(id);
  snap.projection.thread = {
    ...snap.projection.thread,
    id,
    status: "failed",
    latestRunId: runId
  };
  snap.projection.runs = [{ id: runId, threadId: id, ordinal: 2, status: "failed" }];
  snap.projection.turnItems = [
    ...items.map((type, index) => ({ id: `${id}-item-${index}`, threadId: id, runId, type })),
    ...(error ? [{ id: `${id}-err`, threadId: id, runId, ordinal: 99, type: "error", title: "Provider error", failure: { message: error } }] : [])
  ];
  snap.projection.runtimeRequests = runtimeRequests;
  return snap;
}

test("recovery banner defaults to off in settings, appears once opted in, and stays hidden for <2 top-level failures or unpaired mode", async t => {
  await withChat(t, async page => {
    assert.equal(await page.evaluate(() => {
      const host = document.querySelector('[data-irisrail-host="recovery"]');
      return !host || host.hidden;
    }), true);

    await page.click("button.ir-hud", "hud");
    await page.waitFor("打开设置按钮可见", () => ui("hud", '[aria-label="打开设置"]')?.checkVisibility());
    await page.click('[aria-label="打开设置"]', "hud");
    await page.click('[role="tab"]:nth-child(2)', "modal");
    await page.waitFor("默认关闭的批量恢复开关可见", () =>
      ui("modal", '[data-setting="batchRecovery"]')?.getAttribute("aria-checked") === "false"
    );
    await page.click('[data-setting="batchRecovery"]', "modal");
    await page.waitFor("开启后开关更新并显示聚合条", () =>
      ui("modal", '[data-setting="batchRecovery"]')?.getAttribute("aria-checked") === "true" &&
      !document.querySelector('[data-irisrail-host="recovery"]')?.hidden
    );
    await selectLanguage(page, "modal", "en");
    await page.waitFor("英文设置文案正确", () =>
      ui("modal", '[data-setting="batchRecovery"]')?.closest(".ir-setting-row")?.textContent.includes("Sidebar failure banner and batch recovery")
    );
  }, {
    paired: true,
    threads: base => [
      failedThread(base, "f1"),
      failedThread(base, "f2")
    ]
  });

  await withChat(t, async page => {
    const hidden = await page.evaluate(() => {
      const host = document.querySelector('[data-irisrail-host="recovery"]');
      return !host || host.hidden;
    });
    assert.equal(hidden, true);
  }, {
    paired: true,
    preferences: { batchRecovery: true },
    threads: base => [
      failedThread(base, "f1"),
      failedThread(base, "sub1", { relationshipToParent: "subagent", parentThreadId: base.id }),
      failedThread(base, "sub2", { relationshipToParent: "subagent", parentThreadId: base.id })
    ]
  });

  await withChat(t, async page => {
    const hidden = await page.evaluate(() => {
      const host = document.querySelector('[data-irisrail-host="recovery"]');
      return !host || host.hidden;
    });
    assert.equal(hidden, true);
  }, {
    paired: false,
    preferences: { batchRecovery: true },
    threads: base => [
      failedThread(base, "f1"),
      failedThread(base, "f2")
    ]
  });
});

test("batch recovery follows the live sidebar environment filter and rechecks it before sending", async t => {
  const latestRunCompletedAt = new Date().toISOString();
  await withChat(t, async (page, { recoveries }) => {
    await page.evaluate(async () => {
      window.uiStore = (await import("/assets/uiStateStore-fixture.js")).r;
      window.exclude = ids => uiStore.setState({ sidebarExcludedEnvironmentIds: ids });
      window.banner = document.querySelector('[data-irisrail-host="recovery"]');
      window.panel = ui("recovery", ".ir-recovery-panel");
      window.submit = ui("recovery", ".ir-recovery-submit");
    });
    assert.equal(await page.evaluate(() => banner.hidden), false, "older host without a filter");
    await page.evaluate(() => exclude(["a"]));
    assert.equal(await page.evaluate(() => banner.hidden), true);
    await page.evaluate(() => exclude(["other"]));
    await page.click(".ir-recovery-toggle", "recovery");
    assert.equal(await page.evaluate(() => panel.querySelectorAll("input:checked").length), 2);
    await page.evaluate(() => {
      panel.querySelector("input:checked").click();
      exclude(["a"]);
      submit.click();
    });
    assert.deepEqual(await page.evaluate(() => [banner.hidden, panel.matches(":popover-open")]), [true, false]);
    await page.evaluate(() => exclude([]));
    await page.click(".ir-recovery-toggle", "recovery");
    assert.equal(await page.evaluate(() => panel.querySelectorAll("input:checked").length), 2, "selection recomputed");
    // The store has changed but the panel has not received the next render yet.
    await page.evaluate(() => {
      document.addEventListener("irisrail:sidebar-filter:v1", e => e.stopImmediatePropagation(), { capture: true, once: true });
      exclude(["a"]);
      submit.click();
    });
    assert.equal(await page.evaluate(() => ui("recovery", ".ir-recovery-status").textContent), "当前环境暂不支持批量恢复");
    assert.equal(recoveries.length, 0);
    assert.equal(await page.evaluate(() => {
      window[Symbol.for("irisrail.navigation.dispose")]();
      return uiStore.count;
    }), 0);
  }, {
    paired: true, preferences: { batchRecovery: true },
    threads: base => ["f1", "f2"].map(id => failedThread(base, id, { latestRunCompletedAt }))
  });
});

test("Option A sidebar banner & anchored popover support burst clustering, lazy details, Try 1 first, and batch dispatch", async t => {
  const nowIso = new Date().toISOString();
  const oneSecEarlier = new Date(Date.now() - 1000).toISOString();
  const twoSecEarlier = new Date(Date.now() - 2000).toISOString();
  const earlierIso = new Date(Date.now() - 35 * 60 * 1000).toISOString();

  await withChat(t, async (page, { data, details, recoveries }) => {
    details.set("f1", failedDetail("f1", "run-f1", {
      error: "The provider event stream closed unexpectedly",
      items: ["file_change", "command_execution"]
    }));
    details.set("f2", failedDetail("f2", "run-f2", {
      error: "Provider process exited with code 1"
    }));
    details.set("f3", failedDetail("f3", "run-f3", {
      error: "Connection reset by peer"
    }));
    details.set("f-old", failedDetail("f-old", "run-old", {
      error: "Upstream timeout"
    }));

    await page.waitFor("侧栏顶部出现集中失败聚合条", () => {
      const host = document.querySelector('[data-irisrail-host="recovery"]');
      return host && !host.hidden && ui("recovery", ".ir-recovery-summary")?.textContent.includes("集中失败 · 3 个");
    });

    const placement = await page.evaluate(() => {
      const sidebar = document.querySelector('[data-slot="sidebar-inner"]');
      const host = document.querySelector('[data-irisrail-host="recovery"]');
      const scrollArea = sidebar.querySelector('[data-slot="scroll-area"]');
      const banner = ui("recovery", ".ir-recovery-banner");
      const toggle = ui("recovery", ".ir-recovery-toggle");
      const style = getComputedStyle(banner);
      return {
        beforeScroll: host.nextElementSibling === scrollArea,
        toggleText: toggle.textContent,
        noDrag: style.appRegion || style.webkitAppRegion
      };
    });
    assert.equal(placement.beforeScroll, true);
    assert.equal(placement.toggleText, "恢复");
    assert.equal(placement.noDrag, "no-drag");

    await page.click(".ir-recovery-toggle", "recovery");
    await page.waitFor("锚定浮层展开并加载明细与观察标签", () => {
      const panel = ui("recovery", ".ir-recovery-panel");
      return panel?.matches(":popover-open") && panel.textContent.includes("含文件改动") && panel.textContent.includes("Provider process exited");
    });

    const inspect = await page.evaluate(() => {
      const sidebarBox = document.querySelector('[data-slot="sidebar-inner"]').getBoundingClientRect();
      const panel = ui("recovery", ".ir-recovery-panel");
      const panelBox = panel.getBoundingClientRect();
      const text = panel.textContent;
      return {
        anchoredRight: panelBox.left >= sidebarBox.right,
        fitsViewport: panelBox.left >= 0 && panelBox.right <= window.innerWidth && panelBox.top >= 0 && panelBox.bottom <= window.innerHeight,
        meta: ui("recovery", ".ir-recovery-meta").textContent,
        earlierSummary: ui("recovery", ".ir-recovery-earlier summary").textContent,
        earlierOpen: ui("recovery", ".ir-recovery-earlier").open,
        checkedIds: [...panel.querySelectorAll(".ir-recovery-item")].filter(li => li.querySelector("input").checked).map(li => li.dataset.threadId),
        hasFileTag: text.includes("含文件改动"),
        hasToolTag: text.includes("含命令/工具"),
        hasViewedTag: text.includes("已查看"),
        hasFalseReadOnly: text.includes("只读") || text.includes("Read-only"),
        probeLabel: ui("recovery", ".ir-recovery-probe").textContent,
        submitLabel: ui("recovery", ".ir-recovery-submit").textContent
      };
    });
    assert.equal(inspect.anchoredRight, true);
    assert.equal(inspect.fitsViewport, true);
    assert.ok(inspect.meta.includes("集中失败 · 3 个"));
    assert.ok(inspect.meta.includes("另有 1 个更早"));
    assert.equal(inspect.earlierOpen, false);
    assert.equal(inspect.earlierSummary, "更早失败（1 个，默认不勾选）");
    assert.deepEqual(inspect.checkedIds, ["f1", "f2"]);
    assert.equal(inspect.hasFileTag, true);
    assert.equal(inspect.hasToolTag, true);
    assert.equal(inspect.hasViewedTag, true);
    assert.equal(inspect.hasFalseReadOnly, false);
    assert.equal(inspect.probeLabel, "先试 1 个");
    assert.equal(inspect.submitLabel, "恢复选中 (2)");

    // Select all in primary burst must NOT silently check collapsed earlier failures
    await page.click(".ir-recovery-link", "recovery");
    assert.deepEqual(await page.evaluate(() =>
      [...ui("recovery", ".ir-recovery-panel").querySelectorAll(".ir-recovery-item")]
        .filter(li => li.querySelector("input").checked).map(li => li.dataset.threadId)
    ), ["f1", "f2", "f3"]);
    await page.click('.ir-recovery-item[data-thread-id="f3"] input', "recovery");

    // Switch presets & verify custom override
    await page.click('.ir-recovery-presets [data-preset="short"]', "recovery");
    assert.equal(await page.evaluate(() => ui("recovery", ".ir-recovery-input").value), "继续吧");
    await page.click('.ir-recovery-presets [data-preset="safe"]', "recovery");
    assert.ok((await page.evaluate(() => ui("recovery", ".ir-recovery-input").value)).includes("上一轮因运行异常中断"));

    // Click thread title to inspect in T3 without losing popover
    await page.click('.ir-recovery-item[data-thread-id="f1"] .ir-recovery-title', "recovery");
    assert.equal(await page.evaluate(() => window.fixtureRoutes.calls.at(-1)), "f1");

    // Click "先试 1 个" -> dispatches only f1, keeps popover open with remaining item f2
    await page.click(".ir-recovery-probe", "recovery");
    await page.waitFor("先试 1 个完成并保留浮层", () =>
      ui("recovery", ".ir-recovery-status")?.textContent.includes("已先派发 1 个会话") &&
      ui("recovery", ".ir-recovery-submit")?.textContent === "恢复这 1 个"
    );
    assert.equal(recoveries.length, 1);
    assert.deepEqual(recoveries[0].items, [{ threadId: "f1", expectedRunId: "run-f1" }]);

    // Simulate f1 transitioning to running in live shell
    const f1 = data.threads.find(item => item.id === "f1");
    f1.status = "running";
    f1.activeRunId = "run-f1-next";
    data.snapshotSequence++;
    await page.evaluate(() => {
      window.fixtureShellRevision++;
      document.getElementById("irisrail-root").dispatchEvent(new Event("irisrail:state"));
    });
    await page.waitFor("已恢复线程移出失败列表", () => !ui("recovery", '.ir-recovery-item[data-thread-id="f1"]'));

    // Recover remaining checked thread f2
    await page.click(".ir-recovery-submit", "recovery");
    await page.waitFor("剩余选中项派发完成", () =>
      ui("recovery", ".ir-recovery-status")?.textContent.includes("已派发 1 个")
    );
    assert.equal(recoveries.length, 2);
    assert.deepEqual(recoveries[1].items, [{ threadId: "f2", expectedRunId: "run-f2" }]);

    // Press real Escape key to close
    await page.press("Escape");
    await page.waitFor("按 Esc 收起浮层", () => !ui("recovery", ".ir-recovery-panel")?.matches(":popover-open"));
  }, {
    paired: true,
    preferences: { batchRecovery: true },
    threads: base => [
      failedThread(base, "f1", { title: "Alpha 失败任务", latestRunCompletedAt: nowIso }),
      failedThread(base, "f2", { title: "Beta 失败任务", latestRunCompletedAt: oneSecEarlier }),
      failedThread(base, "f3", { title: "Gamma 已查看任务", latestRunCompletedAt: twoSecEarlier, lastVisitedAt: nowIso }),
      failedThread(base, "f-old", { title: "Old 更早失败", latestRunCompletedAt: earlierIso }),
      failedThread(base, "sub-ignored", { relationshipToParent: "subagent", parentThreadId: base.id, latestRunCompletedAt: nowIso })
    ]
  });
});

test("recovery UI supports scattered failures, zh/en language switching, and 340px narrow viewports", async t => {
  const t1 = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const t2 = new Date(Date.now() - 50 * 60 * 1000).toISOString();

  await withChat(t, async (page, { details }) => {
    details.set("s1", failedDetail("s1", "run-s1", { error: "Rate limit exceeded" }));
    details.set("s2", failedDetail("s2", "run-s2", { error: "Gateway closed" }));

    await page.waitFor("非同波次失败不误标集中失败", () =>
      ui("recovery", ".ir-recovery-summary")?.textContent === "失败会话 · 2 个"
    );

    // Switch to English via settings
    await page.click("button.ir-hud", "hud");
    await page.waitFor("打开设置按钮可见", () => ui("hud", '[aria-label="打开设置"]')?.checkVisibility());
    await page.click('[aria-label="打开设置"]', "hud");
    await selectLanguage(page, "modal", "en");
    await page.click('[aria-label="Close settings"]', "modal");

    await page.waitFor("切换英文后侧栏聚合条同步更新", () =>
      ui("recovery", ".ir-recovery-summary")?.textContent === "2 failed threads" &&
      ui("recovery", ".ir-recovery-toggle")?.textContent === "Recover"
    );

    await page.click(".ir-recovery-toggle", "recovery");
    await page.waitFor("英文浮层文案正确", () =>
      ui("recovery", ".ir-recovery-heading")?.textContent === "Recover failed threads" &&
      ui("recovery", ".ir-recovery-probe")?.textContent === "Try 1 first" &&
      ui("recovery", ".ir-recovery-submit")?.textContent === "Recover selected (2)" &&
      ui("recovery", ".ir-recovery-input")?.value.includes("The previous run stopped due to an error.")
    );

    // Verify nested T3 desktop layout (without data-slot="scroll-area" wrapper) mounts below topbar/toolbar, never overlapping y=0
    await page.evaluate(() => {
      const side = document.querySelector('[data-slot="sidebar-inner"]');
      const nav = side.querySelector("nav");
      const scroll = side.querySelector('[data-slot="scroll-area"]');
      scroll.removeAttribute("data-slot");
      const column = document.createElement("div");
      column.style.cssText = "display:flex;flex-direction:column;flex:1;min-height:0";
      const toolbar = document.createElement("div");
      toolbar.id = "fixture-toolbar";
      toolbar.style.height = "44px";
      toolbar.textContent = "New thread";
      column.append(nav, toolbar, scroll);
      side.replaceChildren(column);
    });
    await page.waitFor("嵌套桌面布局中聚合条挂载在工具栏下方、滚动区上方", () => {
      const host = document.querySelector('[data-irisrail-host="recovery"]');
      const toolbar = document.getElementById("fixture-toolbar");
      const viewport = document.querySelector('[data-slot="scroll-area-viewport"]');
      if (!host || !toolbar || !viewport) return false;
      const hostBox = host.getBoundingClientRect();
      const barBox = toolbar.getBoundingClientRect();
      return host.nextElementSibling === viewport.parentElement && hostBox.top >= barBox.bottom;
    });

    // Verify narrow viewport fit (500px stacks below banner; 340px still stays inside viewport)
    await page.resize(500);
    await page.waitFor("500px 窄窗口下浮层完整位于视口内", () => {
      const box = ui("recovery", ".ir-recovery-panel")?.getBoundingClientRect();
      return box && box.left >= 0 && box.right <= 500 && box.top >= 0 && box.bottom <= 720;
    });
    await page.resize(340);
    await page.waitFor("340px 极窄窗口下浮层完整位于视口内", () => {
      const box = ui("recovery", ".ir-recovery-panel")?.getBoundingClientRect();
      return box && box.left >= 0 && box.right <= 340 && box.top >= 0 && box.bottom <= 720;
    });
  }, {
    paired: true,
    preferences: { batchRecovery: true },
    threads: base => [
      failedThread(base, "s1", { title: "Scattered 1", latestRunCompletedAt: t1 }),
      failedThread(base, "s2", { title: "Scattered 2", latestRunCompletedAt: t2, providerInstanceId: "sample-proxy" })
    ]
  });
});
