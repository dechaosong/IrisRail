import { element, icon } from "./controls.js";
import { timeMs } from "../adapters/metrics.mjs";
import { isRunning } from "../adapters/native-actions.mjs";
import { compact } from "../adapters/usage.mjs";
import { combineReceiptTotals } from "../adapters/usage-analysis.mjs";
import { usageUI } from "./usage-analysis.js";

const barMaxHeight = 80;
const progressPaintMs = 240;
const fastYieldBatch = 8;

const statsStyle = `
.ir-stats {
  --st-cache: #41b7de; --st-plain: #6188ef; --st-unknown: #797c83; --st-accent: var(--ring, var(--primary, #3b82f6));
  container: ir-stats / inline-size; min-width: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; color: var(--foreground);
}
.ir-stats [hidden] { display: none; }
.ir-stats :is(h2, h3, p, dl, dt, dd) { margin: 0; }
.ir-stats :is(button, select) { font: inherit; color: inherit; max-width: 100%; min-width: 0; }
.ir-stats :is(button, select, summary):focus-visible { outline: 2px solid var(--st-accent); outline-offset: 2px; }
.ir-st-top { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; min-height: 24px; margin-bottom: 8px; }
.ir-st-top h2 { font-size: 14.5px; font-weight: 650; line-height: 1.3; letter-spacing: -.01em; }
.ir-st-meta { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-inline-start: auto; }
.ir-st-env { font-size: 11px; color: var(--ir-dim); white-space: nowrap; }
.ir-st-action { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 6px; background: var(--ir-soft); color: var(--foreground); font-size: 11.5px; line-height: 1.4; white-space: nowrap; }
.ir-st-action:hover { background: color-mix(in srgb, var(--foreground) 11%, transparent); }
.ir-st-action svg { width: 12px; height: 12px; color: var(--ir-dim); }
.ir-st-filters { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 8px; margin-bottom: 7px; }
.ir-st-pills { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 2px; padding: 3px; border-radius: 999px; background: var(--ir-soft); max-width: 100%; }
.ir-st-pills button { padding: 4px 9px; border-radius: 999px; font-size: 11.5px; line-height: 1.35; color: var(--ir-dim); white-space: nowrap; transition: background var(--ir-ease, 150ms ease), color var(--ir-ease, 150ms ease); }
.ir-st-pills button:not([aria-pressed="true"]):hover { color: var(--foreground); background: color-mix(in srgb, var(--foreground) 5%, transparent); }
.ir-st-pills button[aria-pressed="true"] { background: var(--popover); color: var(--foreground); font-weight: 600; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--foreground) 10%, transparent), 0 1px 3px var(--ir-shadow); }
.ir-st-selects { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; max-width: 100%; }
.ir-st-select { position: relative; display: inline-flex; align-items: center; min-width: 0; max-width: 100%; }
.ir-st-select::after { content: ""; position: absolute; inset-inline-end: 9px; width: 5px; height: 5px; border: solid var(--ir-dim); border-width: 0 1.5px 1.5px 0; transform: translateY(-2px) rotate(45deg); pointer-events: none; }
.ir-st-select select { appearance: none; min-height: 28px; max-width: 146px; padding: 3px 23px 3px 9px; border: 1px solid var(--ir-line); border-radius: 7px; background: var(--popover); color: var(--foreground); font-size: 11.5px; line-height: 1.35; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-st-select select option { background: var(--popover); color: var(--foreground); }
.ir-st-select select:hover { border-color: color-mix(in srgb, var(--foreground) 24%, var(--ir-line)); }
.ir-st-scope-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 5px 8px; margin-bottom: 8px; }
.ir-st-scope { font-size: 11.5px; color: var(--ir-dim); line-height: 1.4; min-width: 0; }
.ir-st-scope-tools { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-inline-start: auto; max-width: 100%; }
.ir-st-progress { width: 100%; height: 3px; margin: -2px 0 8px; border-radius: 999px; background: var(--ir-soft); overflow: hidden; }
.ir-st-progress i { display: block; height: 100%; border-radius: inherit; background: var(--st-accent); transition: width var(--ir-ease, 150ms ease); }
.ir-st-progress[data-paused="true"] i { background: var(--ir-dim); }
.ir-st-progress[data-indeterminate="true"] i { width: 28%; animation: ir-st-slide 1.2s ease-in-out infinite; }
@keyframes ir-st-slide { 0% { transform: translateX(-100%); } 100% { transform: translateX(360%); } }
@media (prefers-reduced-motion: reduce) {
  .ir-st-progress i { transition: none; }
  .ir-st-progress[data-indeterminate="true"] i { animation: none; width: 20%; }
}
.ir-st-day-select select { min-height: 24px; max-width: 132px; padding: 2px 21px 2px 8px; font-size: 11px; color: var(--ir-dim); background: transparent; }
.ir-st-day-select[data-active="true"] select { color: var(--st-accent); border-color: color-mix(in srgb, var(--st-accent) 40%, var(--ir-line)); background: color-mix(in srgb, var(--st-accent) 10%, var(--popover)); font-weight: 550; }
.ir-st-day-select[data-active="true"]::after { border-color: var(--st-accent); }
.ir-st-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--st-accent) 13%, var(--popover)); color: var(--st-accent); border: 1px solid color-mix(in srgb, var(--st-accent) 32%, transparent); font-size: 11px; font-weight: 550; white-space: nowrap; }
.ir-st-chip:hover { background: color-mix(in srgb, var(--st-accent) 20%, var(--popover)); }
.ir-st-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin-bottom: 8px; }
.ir-st-kpi { display: grid; grid-template-rows: subgrid; grid-row: span 2; row-gap: 2px; min-width: 0; padding: 8px 10px; border-radius: 8px; background: var(--ir-soft); }
.ir-st-kpi dt { font-size: 10.5px; color: var(--ir-dim); line-height: 1.3; overflow-wrap: anywhere; }
.ir-st-kpi dd { font-size: clamp(15px, 3.1cqi, 18px); font-weight: 620; line-height: 1.25; letter-spacing: -.02em; color: var(--foreground); overflow-wrap: anywhere; }
.ir-st-kpi dd[data-missing="true"] { color: var(--ir-dim); font-weight: 500; }
.ir-st-coverage { font-size: 11px; color: var(--ir-dim); margin-bottom: 10px; }
.ir-st-coverage summary { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; padding: 3px 4px; border-radius: 5px; cursor: pointer; list-style: none; line-height: 1.4; }
.ir-st-coverage summary::-webkit-details-marker { display: none; }
.ir-st-coverage summary::before { content: ""; width: 0; height: 0; flex: none; border-style: solid; border-width: 3.5px 0 3.5px 5px; border-color: transparent transparent transparent var(--ir-dim); transition: transform var(--ir-ease, 150ms ease); }
.ir-st-coverage[open] summary::before { transform: rotate(90deg); }
.ir-st-coverage summary:hover { background: var(--ir-soft); color: var(--foreground); }
.ir-st-cov-title { font-weight: 550; }
.ir-st-cov-body { display: grid; gap: 4px; margin-top: 6px; padding: 8px 10px; border-radius: 7px; background: var(--ir-soft); line-height: 1.48; }
.ir-st-section { padding-top: 10px; border-top: 1px solid var(--ir-line); }
.ir-st-chart-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 10px; margin-bottom: 7px; }
.ir-stats .ir-st-chart-head h3 { font-size: 12.5px; font-weight: 630; line-height: 1.35; }
.ir-st-legend { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 10px; font-size: 11px; color: var(--ir-dim); }
.ir-st-legend-item { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.ir-st-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--dot, var(--ir-dim)); }
.ir-st-chart-box { border: 1px solid var(--ir-line); border-radius: 10px; padding: 8px 6px 6px; background: color-mix(in srgb, var(--background, var(--popover)) 55%, var(--popover)); overflow: hidden; }
.ir-st-daily { position: relative; display: flex; align-items: stretch; gap: clamp(2px, 1.4cqi, 10px); }
.ir-st-daily.ir-st-daily-dense { gap: 2px; }
.ir-st-avg { position: absolute; inset-inline: 4px; bottom: calc(23px + var(--avg)); border-top: 1px dashed color-mix(in srgb, var(--ir-dim) 56%, transparent); pointer-events: none; z-index: 1; }
.ir-st-day { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 4px 1px; border-radius: 6px; border: 0; background: transparent; position: relative; }
button.ir-st-day:hover { background: var(--ir-soft); }
button.ir-st-day[aria-pressed="true"] { background: color-mix(in srgb, var(--st-accent) 13%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--st-accent) 44%, var(--ir-line)); }
.ir-st-day-val { height: 14px; font-size: 10px; line-height: 14px; color: var(--ir-dim); white-space: nowrap; }
.ir-st-day-track { width: 100%; height: ${barMaxHeight + 1}px; display: flex; align-items: flex-end; justify-content: center; border-bottom: 1px solid var(--ir-line); }
.ir-st-bar { width: min(72%, 40px); display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden; border-radius: 3px 3px 0 0; }
.ir-st-bar i { display: block; width: 100%; flex: none; min-height: 0; }
.ir-st-bar-missing { width: min(56%, 24px); height: 3px; border-top: 2px dotted var(--st-unknown); }
.ir-st-day-lbl { height: 15px; font-size: 10.5px; line-height: 15px; color: var(--foreground); font-weight: 520; white-space: nowrap; }
.ir-st-day-empty .ir-st-day-lbl { color: var(--ir-dim); font-weight: 400; }
.ir-st-daily-dense .ir-st-day { padding-inline: 0; }
.ir-st-daily-dense .ir-st-bar { width: min(84%, 15px); border-radius: 2px 2px 0 0; }
.ir-st-daily-dense .ir-st-day-val { visibility: hidden; padding: 0 3px; border-radius: 3px; }
.ir-st-daily-dense button.ir-st-day[aria-pressed="true"] .ir-st-day-val { visibility: visible; position: relative; z-index: 2; background: var(--popover); color: var(--foreground); }
.ir-st-daily-dense button.ir-st-day:is(:hover, :focus-visible) .ir-st-day-val { visibility: visible; position: relative; z-index: 3; background: var(--popover); color: var(--foreground); }
.ir-st-daily-dense .ir-st-day-lbl { font-size: 9.5px; color: var(--ir-dim); font-weight: 450; }
.ir-st-daily-dense .ir-st-day-lbl[data-tick="false"] { visibility: hidden; }
.ir-st-daily-dense button.ir-st-day[aria-pressed="true"] .ir-st-day-lbl { visibility: visible; color: var(--foreground); font-weight: 600; }
.ir-st-daily .ir-st-day[data-edge="start"] :is(.ir-st-day-lbl, .ir-st-day-val) { align-self: flex-start; }
.ir-st-daily .ir-st-day[data-edge="end"] :is(.ir-st-day-lbl, .ir-st-day-val) { align-self: flex-end; }
.ir-st-single { display: grid; gap: 7px; padding: 10px 10px 8px; }
.ir-st-single-btn { display: grid; gap: 6px; width: 100%; padding: 5px 6px; border-radius: 7px; text-align: start; }
.ir-st-single-btn:hover { background: var(--ir-soft); }
.ir-st-single-btn[aria-pressed="true"] { background: color-mix(in srgb, var(--st-accent) 12%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--st-accent) 42%, var(--ir-line)); }
.ir-st-single-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.ir-st-single-top strong { font-size: 13px; font-weight: 600; }
.ir-st-meter { display: flex; width: 100%; height: 10px; border-radius: 99px; overflow: hidden; background: var(--ir-soft); }
.ir-st-meter i { display: block; height: 100%; flex: none; }
.ir-st-caption { font-size: 11px; color: var(--ir-dim); margin-top: 6px; line-height: 1.45; }
.ir-st-table-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; margin: 12px 0 6px; }
.ir-st-count { font-size: 11.5px; color: var(--ir-dim); }
.ir-st-table, .ir-st-rows { display: grid; }
.ir-st-row { display: grid; grid-template-columns: minmax(0, 1fr) 78px 76px 70px; align-items: center; gap: 8px; width: 100%; padding: 7px 4px; border-bottom: 1px solid var(--ir-line); text-align: start; }
.ir-st-head { padding-block: 3px 6px; color: var(--ir-dim); font-size: 10.5px; font-weight: 500; }
.ir-st-sort { display: inline-flex; align-items: center; justify-content: flex-end; gap: 2px; min-height: 24px; padding: 0 2px; border-radius: 4px; color: var(--ir-dim); font-size: 10.5px; font-weight: 500; justify-self: end; white-space: nowrap; }
.ir-st-sort:hover { color: var(--foreground); background: var(--ir-soft); }
.ir-st-sort[data-sort-active="true"] { color: var(--foreground); font-weight: 600; }
button.ir-st-row { border-radius: 5px; transition: background var(--ir-ease, 150ms ease); }
button.ir-st-row:hover { background: var(--ir-soft); }
button.ir-st-row:focus-visible { outline-offset: -2px; }
.ir-st-cell-main { display: grid; gap: 2px; min-width: 0; }
.ir-st-name { display: inline-flex; align-items: center; gap: 3px; min-width: 0; max-width: 100%; font-size: 12.5px; font-weight: 580; line-height: 1.35; color: var(--foreground); }
.ir-st-name-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-st-name svg { width: 11px; height: 11px; flex: none; color: var(--ir-dim); }
.ir-st-chevron { transform: rotate(-90deg); }
.ir-st-sub { display: block; font-size: 10.5px; color: var(--ir-dim); line-height: 1.35; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ir-st-cell-num { font-size: 12px; text-align: end; white-space: nowrap; color: var(--foreground); }
.ir-st-cell-num[data-dim="true"] { color: var(--ir-dim); }
.ir-st-amount { display: grid; justify-items: end; gap: 4px; }
.ir-st-amount-val { font-weight: 550; line-height: 1.2; }
.ir-st-mark { display: block; width: 44px; max-width: 100%; height: 3px; border-radius: 99px; background: var(--ir-soft); overflow: hidden; }
.ir-st-mark i { display: block; height: 100%; border-radius: inherit; background: var(--st-plain); }
.ir-st-empty { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; padding: 14px 10px; border-radius: 8px; background: var(--ir-soft); color: var(--ir-dim); font-size: 12px; text-align: center; }
.ir-st-link { color: var(--st-accent); font-weight: 550; padding: 2px 5px; border-radius: 4px; font-size: 11.5px; }
.ir-st-link:hover { background: color-mix(in srgb, var(--st-accent) 12%, transparent); }
@container ir-stats (max-width: 440px) {
  .ir-st-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ir-st-selects { width: 100%; }
  .ir-st-select { flex: 1 1 110px; }
  .ir-st-select select { width: 100%; max-width: 100%; }
  .ir-st-day-select { flex: 0 1 auto; }
  .ir-st-day-select select { width: auto; max-width: 128px; }
}
@container ir-stats (max-width: 390px) {
  .ir-st-col-compact { display: none; }
  .ir-st-row { grid-template-columns: minmax(0, 1fr) 58px 66px; gap: 6px; }
  .ir-st-pills button { padding: 4px 7px; font-size: 11px; }
  .ir-st-day-val, .ir-st-day-lbl { font-size: 9px; }
  .ir-st-daily { gap: 2px; }
  .ir-st-daily.ir-st-daily-dense { gap: 1px; }
  .ir-st-chart-box { padding-inline: 4px; }
}
`;

function dayKey(at) {
  if (at == null) return "";
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shortDay(key, showYear = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return key;
  const base = `${Number(m[2])}/${Number(m[3])}`;
  return showYear ? `${m[1].slice(2)}/${base}` : base;
}

function fmtTokens(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n >= 1e9) return `${Number((n / 1e9).toFixed(1))}B`;
  return compact(n);
}

function tzLabel() {
  const offset = -new Date().getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset), h = Math.floor(abs / 60), m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

function dailyParts(a) {
  const input = a.input ?? 0;
  const cached = a.cacheCalls ? (a.cached ?? 0) : 0;
  const cacheInput = a.cacheCalls ? (a.cacheInput ?? 0) : 0;
  const plain = Math.max(0, cacheInput - cached);
  const unknown = Math.max(0, input - cacheInput);
  return { input, cached, plain, unknown };
}

function denseTickSet(count) {
  const ticks = new Set([0, count - 1]);
  if (count <= 5) {
    for (let i = 0; i < count; i++) ticks.add(i);
    return ticks;
  }
  const step = Math.ceil((count - 1) / 4);
  for (let i = step; i < count - 1; i += step) {
    if (count - 1 - i >= Math.max(2, Math.floor(step / 2))) ticks.add(i);
  }
  return ticks;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setLabel(node, label) {
  if (node.title !== label) node.title = label;
  if (node.getAttribute("aria-label") !== label) node.setAttribute("aria-label", label);
}

export function usageStats(document, panel, actions) {
  const win = document.defaultView ?? globalThis;
  const nowMs = () => win.performance?.now?.() ?? Date.now();
  const cssEscape = value => win.CSS?.escape ? win.CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&");

  const page = element(document, "div", "ir-analysis ir-stats");
  page.translate = false;
  panel.append(element(document, "style", "", statsStyle), page);

  // Failed reads are retryable. The previous successful contribution stays in the index.
  const attempts = new Map();
  let index, timeZone, historyMode, lastEnvironment;
  let scope = null, identity = null, controller = null, lang = null;
  let archivedShell = null, archivedStatus = "idle", archiveController = null, archiveToken = 0;
  let archiveFilter = "all", project = "", model = "", period = "7", day = "";
  let group = "session", sortKey = "input", sortDesc = true;
  let paused = false;
  let sessionToken = 0, runToken = 0, mountedConnected = false;
  let lastPaintAt = 0, dirtySincePaint = false;
  let progressTimer = null, pointerFlushTimer = null;
  let pointerDownInPage = false, selectOpen = null;
  let pendingBodyRender = false, pendingControlsRender = false, pendingSelectSync = false;
  let shell = null, listeners = null;

  function scopeStillCurrent() {
    const cur = actions.scope();
    return JSON.stringify([cur?.environmentId, cur?.generation]) === identity;
  }

  function isAlive() {
    return !!scope && (!mountedConnected || page.isConnected) && !panel.hidden && !document.hidden && scopeStillCurrent();
  }

  function clearProgressTimer() {
    if (progressTimer != null) {
      win.clearTimeout(progressTimer);
      progressTimer = null;
    }
  }

  function clearPointerFlushTimer() {
    if (pointerFlushTimer != null) {
      win.clearTimeout(pointerFlushTimer);
      pointerFlushTimer = null;
    }
  }

  function stop() {
    runToken++;
    clearProgressTimer();
    controller?.abort();
    controller = null;
  }

  function catalog(source = actions.scope()) {
    const rawActive = Array.isArray(source?.threads) ? source.threads : [];
    const rawArchived = Array.isArray(archivedShell?.threads) ? archivedShell.threads : [];
    const projectMap = new Map();
    for (const p of Array.isArray(archivedShell?.projects) ? archivedShell.projects : []) {
      if (p?.id) projectMap.set(p.id, p);
    }
    for (const p of Array.isArray(source?.projects) ? source.projects : []) {
      if (p?.id) projectMap.set(p.id, p);
    }
    const seen = new Set(), activeIds = new Set(), threads = [];
    for (const t of rawActive) {
      if (!t?.id || t.deletedAt || t.archivedAt || seen.has(t.id)) continue;
      seen.add(t.id);
      activeIds.add(t.id);
      threads.push({ ...t, _archived: false });
    }
    for (const t of rawArchived) {
      if (!t?.id || t.deletedAt || seen.has(t.id)) continue;
      seen.add(t.id);
      threads.push({ ...t, _archived: true });
    }
    threads.sort((a, b) => (timeMs(b.updatedAt) || 0) - (timeMs(a.updatedAt) || 0));
    const recoveryTag = source?.localRecovery ? "codex-v1" : "t3";
    const revisions = new Map(threads.map(t => {
      const stamp = JSON.stringify([t.updatedAt, t.latestRunId,
      t.latestRunRequestedAt, t.latestRunStartedAt, t.latestRunCompletedAt, t.activeRunId, t.activityRunStatus,
      t.status, t.itemCount, t.activeProviderThreadId]);
      // Encode receipt-recovery capability and version so browser/remote caches
      // stay isolated from desktop-recovered totals and refresh cleanly on upgrade.
      return [t.id, t.relationshipToParent === "subagent" ? `receipts-v4:${recoveryTag}:child:${stamp}` : `receipts-v4:${recoveryTag}:${stamp}`];
    }));
    return { ...source, projects:[...projectMap.values()], threads, activeIds, revisions };
  }

  function clear() {
    sessionToken++;
    archiveToken++;
    stop();
    archiveController?.abort();
    archiveController = null;
    archivedShell = null;
    archivedStatus = "idle";
    clearPointerFlushTimer();
    listeners?.abort();
    listeners = null;
    scope = identity = index = null;
    attempts.clear();
    paused = false;
    mountedConnected = false;
    lastPaintAt = 0;
    dirtySincePaint = false;
    pointerDownInPage = false;
    selectOpen = null;
    pendingBodyRender = pendingControlsRender = pendingSelectSync = false;
    shell = null;
    page.replaceChildren();
  }

  function archiveMatches(thread) {
    if (archiveFilter === "active") return !thread._archived;
    if (archiveFilter === "archived") return thread._archived;
    return true;
  }

  function candidates() {
    return scope ? scope.threads.filter(t => archiveMatches(t) && (!project || project === t.projectId)) : [];
  }

  function needsUpdate(thread) {
    const revision = scope.revisions.get(thread.id);
    const attempt = attempts.get(thread.id);
    if (attempt?.revision === revision) return false;
    // An open window may receive shell updates for each streaming output. Recheck an
    // ongoing run on the next visit or when it settles, without chasing each token.
    if (isRunning(thread) && attempt?.running && attempt.runId === (thread.activeRunId ?? thread.latestRunId)) return false;
    const saved = index.entries.get(thread.id);
    return !saved || saved.revision !== revision || isRunning(thread) ||
      !(thread.updatedAt || thread.latestRunCompletedAt || thread.latestRunStartedAt || thread.createdAt);
  }

  function unreadCandidates() {
    return candidates().filter(needsUpdate);
  }

  function scopedFailedCount() {
    let count = 0;
    for (const t of candidates()) {
      if (attempts.get(t.id)?.failed && !needsUpdate(t)) count++;
    }
    return count;
  }

  function hasSelectionIn(node) {
    if (!node) return false;
    const root = page.getRootNode();
    const sel = (typeof root?.getSelection === "function" ? root.getSelection() : null)
      ?? win.getSelection?.();
    if (!sel || sel.isCollapsed) return false;
    const { anchorNode, focusNode } = sel;
    return !!(anchorNode && node.contains(anchorNode)) || !!(focusNode && node.contains(focusNode));
  }

  function flushPending() {
    clearPointerFlushTimer();
    if (!scope || !shell || !isAlive()) return;
    if (!pendingBodyRender && !pendingControlsRender && !pendingSelectSync) return;
    render(null, { force: false });
  }

  function schedulePointerFlush() {
    clearPointerFlushTimer();
    const mySession = sessionToken;
    pointerFlushTimer = win.setTimeout(() => {
      pointerFlushTimer = null;
      if (mySession !== sessionToken) return;
      flushPending();
    }, 0);
  }

  function scheduleProgressPaint(mySession) {
    if (progressTimer != null) return;
    const elapsed = nowMs() - lastPaintAt;
    if (elapsed >= progressPaintMs) {
      dirtySincePaint = false;
      render(null, { force: false });
      return;
    }
    const delay = Math.max(16, Math.round(progressPaintMs - elapsed));
    progressTimer = win.setTimeout(() => {
      progressTimer = null;
      if (!scope || mySession !== sessionToken || !isAlive()) return;
      if (!dirtySincePaint) return;
      dirtySincePaint = false;
      render(null, { force: false });
    }, delay);
  }

  function yieldTurn(signal) {
    return new Promise(resolve => {
      if (signal.aborted) { resolve(); return; }
      const onAbort = () => {
        win.clearTimeout(timer);
        resolve();
      };
      const timer = win.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, 0);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  function onArchiveChange(nextArchive, focusId) {
    archiveFilter = ["active", "archived"].includes(nextArchive) ? nextArchive : "all";
    stop();
    if (!index?.loaded) return;
    if (!paused && unreadCandidates().length > 0) void start(focusId);
    else render(focusId, { force: true });
  }

  function onProjectChange(nextProject, focusId, resetSubFilters = true) {
    project = nextProject;
    if (resetSubFilters) day = model = "";
    stop();
    if (!index?.loaded) return;
    if (!paused && unreadCandidates().length > 0) void start(focusId);
    else render(focusId, { force: true });
  }

  function acceptCatalog(next) {
    scope = catalog(next);
    const catalogComplete = !scope.partial && archivedStatus !== "loading" && archivedStatus !== "idle";
    if (project && catalogComplete && !scope.threads.some(t => t.projectId === project)) project = "";
    if (index?.loaded && !scope.partial && archivedStatus === "loaded") index.prune(scope.revisions);
  }

  async function loadArchived(environmentId) {
    archiveController?.abort();
    archiveController = null;
    if (typeof actions.readArchived !== "function" || !environmentId) {
      archivedShell = null;
      archivedStatus = "unavailable";
      return;
    }
    const work = new AbortController();
    archiveController = work;
    const mySession = sessionToken, myToken = ++archiveToken;
    archivedStatus = "loading";
    try {
      const result = await actions.readArchived(environmentId, work.signal);
      if (work.signal.aborted || mySession !== sessionToken || myToken !== archiveToken || !isAlive()) return;
      if (result && Array.isArray(result.threads)) {
        archivedShell = result;
        archivedStatus = "loaded";
      } else {
        archivedShell = null;
        archivedStatus = "unavailable";
      }
    } catch {
      if (work.signal.aborted || mySession !== sessionToken || myToken !== archiveToken || !isAlive()) return;
      archivedShell = null;
      archivedStatus = "failed";
    } finally {
      if (archiveController === work) archiveController = null;
    }
  }

  async function refreshArchived(environmentId) {
    const mySession = sessionToken;
    await loadArchived(environmentId);
    if (mySession !== sessionToken || !isAlive()) return;
    acceptCatalog(actions.scope());
    if (index?.loaded && !paused && !controller && unreadCandidates().length) void start();
    else if (!controller) render();
  }

  async function openIndex(next, focus = null) {
    stop();
    attempts.clear();
    paused = false;
    identity = JSON.stringify([next.environmentId, next.generation]);
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    historyMode = actions.index.mode();
    index = actions.index.forScope(next.environmentId, timeZone, historyMode);
    const mySession = sessionToken, loading = index;
    const waitIndex = !loading.loaded ? loading.ready : null;
    const waitArchive = loadArchived(next.environmentId);
    acceptCatalog(next);
    if (waitIndex || archivedStatus === "loading") {
      render(focus);
      await Promise.all([waitIndex, waitArchive]);
      if (mySession !== sessionToken || index !== loading || !isAlive()) return;
      acceptCatalog(actions.scope());
    }
    await start(focus);
  }

  async function start(focus = null) {
    stop();
    if (!isAlive()) return;
    const queue = unreadCandidates();
    if (!queue.length) {
      render(focus, { force: true });
      return;
    }
    paused = false;
    const work = new AbortController();
    const myRun = runToken, mySession = sessionToken;
    controller = work;
    dirtySincePaint = false;
    render(focus === "reload" ? "load" : focus, { force: true });

    let fastStreak = 0;
    // One T3 session at a time, including when a full history is requested.
    for (let i = 0; i < queue.length; i++) {
      const thread = queue[i];
      if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
        if (controller === work) stop();
        return;
      }
      if (!scope.revisions.has(thread.id)) continue;
      const revision = scope.revisions.get(thread.id);
      const reqStart = nowMs();
      const started = Date.now();
      const attempt = { revision, running:isRunning(thread), runId:thread.activeRunId ?? thread.latestRunId };
      try {
        const data = await actions.read(
          { environmentId: scope.environmentId, threadId: thread.id },
          work.signal,
          { statistics:true, timeZone, ...(historyMode === "full" && { history:true }) }
        );
        if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
          if (controller === work) stop();
          return;
        }
        const validData = Array.isArray(data?.buckets) &&
          (!data.threadId || data.threadId === thread.id) &&
          (!data.environmentId || !scope.environmentId || data.environmentId === scope.environmentId);
        if (!scope.revisions.has(thread.id)) continue;
        if (!validData) throw new Error("usage_unavailable");
        const previous = index.entries.get(thread.id);
        if (data.truncated && previous && !previous.data.cropped) {
          attempts.set(thread.id, { ...attempt, failed:true, limitReason:data.limitReason });
        } else {
          index.save(thread.id, revision, started, data);
          attempts.set(thread.id, attempt);
        }
      } catch {
        if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
          if (controller === work) stop();
          return;
        }
        attempts.set(thread.id, { ...attempt, failed:true });
      }
      if (i < queue.length - 1) {
        dirtySincePaint = true;
        scheduleProgressPaint(mySession);
        if (nowMs() - reqStart < 2) {
          fastStreak++;
          if (fastStreak >= fastYieldBatch) {
            fastStreak = 0;
            await yieldTurn(work.signal);
          }
        } else {
          fastStreak = 0;
        }
      }
    }
    if (work.signal.aborted || myRun !== runToken || mySession !== sessionToken || !isAlive()) {
      if (controller === work) stop();
      return;
    }
    clearProgressTimer();
    controller = null;
    dirtySincePaint = false;
    if (unreadCandidates().length > 0) { void start(); return; }
    render(null, { force: false });
  }

  function makePersistentSelect(focusId, onChange, cls = "") {
    const wrap = element(document, "label", `ir-st-select${cls ? ` ${cls}` : ""}`);
    const select = element(document, "select");
    select.dataset.usageFocus = focusId;
    select.addEventListener("pointerdown", () => {
      if (pendingSelectSync) {
        selectOpen = null;
        flushPending();
      }
      selectOpen = select;
    });
    select.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        if (selectOpen === select) {
          selectOpen = null;
          flushPending();
        }
      } else if (event.key === "Enter" && selectOpen === select) {
        selectOpen = null;
        schedulePointerFlush();
      } else if ([" ", "Enter", "ArrowDown", "ArrowUp"].includes(event.key)) {
        if (selectOpen !== select && pendingSelectSync) {
          selectOpen = null;
          flushPending();
        }
        selectOpen = select;
      }
    });
    select.addEventListener("blur", () => {
      if (selectOpen === select) {
        selectOpen = null;
        flushPending();
      }
    });
    select.addEventListener("change", () => {
      if (selectOpen === select) selectOpen = null;
      onChange(select.value);
    });
    wrap.append(select);
    return { wrap, select };
  }

  function syncSelect(picker, label, options, value) {
    const { select } = picker;
    if (select.getAttribute("aria-label") !== label) select.setAttribute("aria-label", label);
    let same = select.options.length === options.length;
    if (same) {
      for (let i = 0; i < options.length; i++) {
        if (select.options[i].value !== options[i][0] || select.options[i].textContent !== options[i][1]) {
          same = false;
          break;
        }
      }
    }
    if (same && select.value === value) return;
    if (selectOpen === select) {
      pendingSelectSync = true;
      return;
    }
    if (!same) {
      const frag = document.createDocumentFragment();
      for (const [id, text] of options) {
        const opt = element(document, "option", "", text);
        opt.value = id;
        frag.append(opt);
      }
      select.replaceChildren(frag);
    }
    if (select.value !== value) select.value = value;
  }

  function ensureShell() {
    if (shell) return shell;
    listeners?.abort();
    listeners = new AbortController();
    const sig = listeners.signal;

    page.addEventListener("pointerdown", event => {
      if (event.target?.tagName === "SELECT") return;
      pointerDownInPage = true;
    }, { signal: sig });

    const releasePointer = () => {
      if (!pointerDownInPage) return;
      pointerDownInPage = false;
      schedulePointerFlush();
    };
    win.addEventListener("pointerup", releasePointer, { signal: sig });
    win.addEventListener("pointercancel", releasePointer, { signal: sig });
    win.addEventListener("pointermove", event => {
      if (pointerDownInPage && event.buttons === 0) releasePointer();
    }, { signal: sig });
    win.addEventListener("blur", () => {
      let needsFlush = false;
      if (pointerDownInPage) { pointerDownInPage = false; needsFlush = true; }
      if (selectOpen) { selectOpen = null; needsFlush = true; }
      if (needsFlush) flushPending();
    }, { signal: sig });
    document.addEventListener("selectionchange", () => {
      if (!pendingBodyRender && !pendingControlsRender) return;
      if (pointerDownInPage) return;
      if (shell && !hasSelectionIn(shell.dataBody) && !hasSelectionIn(shell.statusLine)) flushPending();
    }, { signal: sig });

    // --- 1. Persistent Header ---
    const top = element(document, "div", "ir-st-top");
    const heading = element(document, "h2");
    const meta = element(document, "div", "ir-st-meta");
    const env = element(document, "span", "ir-st-env");
    const reloadBtn = element(document, "button", "ir-st-action");
    reloadBtn.type = "button";
    reloadBtn.dataset.usageFocus = "reload";
    const reloadText = document.createTextNode("");
    reloadBtn.append(icon(document, "refresh"), reloadText);
    reloadBtn.addEventListener("click", () => { void openIndex(actions.scope(), "reload"); });
    const modePicker = makePersistentSelect("history-mode", value => {
      actions.index.setMode(value);
      void openIndex(actions.scope(), "history-mode");
    }, "ir-st-day-select");
    meta.append(env, modePicker.wrap, reloadBtn);
    top.append(heading, meta);

    // --- 2. Persistent Filter Bar ---
    const filterBar = element(document, "div", "ir-st-filters");
    const periodPills = element(document, "div", "ir-st-pills");
    periodPills.setAttribute("role", "group");
    const periodButtons = new Map();
    for (const val of ["1", "7", "30", "all"]) {
      const b = element(document, "button");
      b.type = "button";
      b.dataset.usageFocus = `period-${val}`;
      b.addEventListener("click", () => { period = val; day = ""; render(`period-${val}`, { force: true }); });
      periodPills.append(b);
      periodButtons.set(val, b);
    }
    const selects = element(document, "div", "ir-st-selects");
    const archivePicker = makePersistentSelect("archive", value => { onArchiveChange(value, "archive"); });
    const projectPicker = makePersistentSelect("project", value => { onProjectChange(value, "project", true); });
    const modelPicker = makePersistentSelect("model", value => { model = value; render("model", { force: true }); });
    selects.append(archivePicker.wrap, projectPicker.wrap, modelPicker.wrap);
    filterBar.append(periodPills, selects);

    // --- 3. Persistent Scope & Progress Strip ---
    const scopeBar = element(document, "div", "ir-st-scope-bar");
    const statusLine = element(document, "p", "ir-st-scope");
    statusLine.setAttribute("role", "status");
    const scopeTools = element(document, "div", "ir-st-scope-tools");
    const queueBtn = element(document, "button", "ir-st-action");
    queueBtn.type = "button";
    queueBtn.dataset.usageFocus = "load";
    queueBtn.hidden = true;
    queueBtn.addEventListener("click", () => {
      if (!scope) return;
      if (controller) {
        paused = true;
        stop();
        const hasAction = unreadCandidates().length > 0 || scopedFailedCount() > 0;
        render(hasAction ? "load" : "reload", { force: true });
      } else if (unreadCandidates().length > 0) {
        paused = false;
        void start("load");
      } else if (scopedFailedCount() > 0) {
        for (const thread of candidates()) {
          if (attempts.get(thread.id)?.failed) attempts.delete(thread.id);
        }
        paused = false;
        void start("load");
      }
    });
    const dayPicker = makePersistentSelect("day", value => { day = value; render("day", { force: true }); }, "ir-st-day-select");
    const clearDayBtn = element(document, "button", "ir-st-chip");
    clearDayBtn.type = "button";
    clearDayBtn.dataset.usageFocus = "clear-day";
    clearDayBtn.hidden = true;
    clearDayBtn.addEventListener("click", () => { day = ""; render("day", { force: true }); });
    scopeTools.append(queueBtn, dayPicker.wrap, clearDayBtn);
    scopeBar.append(statusLine, scopeTools);

    const progressTrack = element(document, "div", "ir-st-progress");
    progressTrack.setAttribute("role", "progressbar");
    progressTrack.hidden = true;
    const progressFill = element(document, "i");
    progressTrack.append(progressFill);

    // --- 4. Data Region (KPIs, Coverage, Chart, Table) ---
    const dataBody = element(document, "div");

    const kpis = element(document, "dl", "ir-st-kpis");
    const kpiCards = [];
    for (let i = 0; i < 4; i++) {
      const card = element(document, "div", "ir-st-kpi");
      const dt = element(document, "dt");
      const dd = element(document, "dd");
      card.append(dt, dd);
      kpis.append(card);
      kpiCards.push({ card, dt, dd });
    }

    const covDetails = element(document, "details", "ir-st-coverage");
    const covSummary = element(document, "summary");
    covSummary.dataset.usageFocus = "coverage";
    const covTitle = element(document, "span", "ir-st-cov-title");
    const covBrief = element(document, "span");
    covSummary.append(covTitle, covBrief);
    const covBody = element(document, "div", "ir-st-cov-body");
    covDetails.append(covSummary, covBody);

    const mainSection = element(document, "section", "ir-st-section");
    const chartSlot = element(document, "div");
    const tableBar = element(document, "div", "ir-st-table-bar");
    const groupPills = element(document, "div", "ir-st-pills");
    groupPills.setAttribute("role", "group");
    const groupButtons = new Map();
    for (const id of ["session", "model", "project"]) {
      const b = element(document, "button");
      b.type = "button";
      b.dataset.usageFocus = `group-${id}`;
      b.addEventListener("click", () => { group = id; render(`group-${id}`, { force: true }); });
      groupPills.append(b);
      groupButtons.set(id, b);
    }
    const countEl = element(document, "span", "ir-st-count");
    tableBar.append(groupPills, countEl);
    const tableSlot = element(document, "div");
    mainSection.append(chartSlot, tableBar, tableSlot);

    dataBody.append(kpis, covDetails, mainSection);
    page.replaceChildren(top, filterBar, scopeBar, progressTrack, dataBody);

    shell = {
      heading, env, modePicker, reloadBtn, reloadText,
      periodPills, periodButtons, archivePicker, projectPicker, modelPicker,
      statusLine, queueBtn, dayPicker, clearDayBtn, progressTrack, progressFill,
      dataBody, kpiCards, covDetails, covTitle, covBrief, covBody,
      chartSlot, groupPills, groupButtons, countEl, tableSlot
    };
    return shell;
  }

  function render(focus = null, { force = true } = {}) {
    if (!scope) return;
    if (force) {
      clearProgressTimer();
      dirtySincePaint = false;
    }
    lastPaintAt = nowMs();

    const s = ensureShell();
    const { l, el, num, rate, button } = usageUI(document, lang);

    const dotItem = (tone, label) => {
      const span = el("span", "ir-st-legend-item");
      const dot = el("i", "ir-st-dot");
      dot.style.setProperty("--dot", `var(--st-${tone})`);
      span.append(dot, document.createTextNode(label));
      return span;
    };

    // --- Scope & filter computations ---
    const projects = new Map(scope.projects.map(p => [p.id, p.workspaceRoot?.split(/[\\/]/).filter(Boolean).at(-1) ?? p.id]));
    const projectIds = [...new Set(scope.threads.filter(archiveMatches).map(t => t.projectId).filter(Boolean))];
    const today = new Date(), upper = dayKey(today.getTime());
    let lower = "";
    if (period !== "all") {
      const since = new Date(today);
      since.setDate(today.getDate() - Number(period) + 1);
      lower = dayKey(since.getTime());
    }
    const inPeriod = bucket => period === "all" || (bucket.day >= lower && bucket.day <= upper);

    const scopedThreads = candidates();
    const scopedLoaded = [];
    let failed = 0, unread = 0, stale = 0;
    for (const thread of scopedThreads) {
      const entry = index.entries.get(thread.id);
      const pending = needsUpdate(thread), error = !pending && attempts.get(thread.id)?.failed;
      if (pending) unread++;
      if (error) failed++;
      if (entry) {
        scopedLoaded.push({ thread, data:entry.data });
        if (pending || error) stale++;
      }
    }
    const totalCandidates = scopedThreads.length;
    const attempted = totalCandidates - unread;

    const models = new Set(), availableDays = new Set();
    let undated = 0;
    for (const { data } of scopedLoaded) {
      for (const row of data.buckets) {
        if (!row.day) undated += row.calls + row.events;
        if (inPeriod(row)) {
          models.add(row.model ?? "?");
          if (row.day) availableDays.add(row.day);
        }
      }
    }
    if (!controller && unread === 0) {
      if (model && !models.has(model)) model = "";
      if (day && !availableDays.has(day)) day = "";
    }

    const sessionGroups = [], daily = new Map();
    for (const entry of scopedLoaded) {
      const selected = [];
      for (const bucket of entry.data.buckets) {
        if (!inPeriod(bucket)) continue;
        if (model && (bucket.model ?? "?") !== model) continue;
        if (bucket.day) {
          if (!daily.has(bucket.day)) daily.set(bucket.day, []);
          daily.get(bucket.day).push(bucket);
        }
        if (!day || day === bucket.day) selected.push(bucket);
      }
      sessionGroups.push({
        ...entry,
        selected,
        totals: combineReceiptTotals(selected),
        events: selected.reduce((n, part) => n + part.events, 0)
      });
    }

    const overall = combineReceiptTotals(sessionGroups.map(g => g.totals));
    const compactions = sessionGroups.reduce((n, g) => n + g.events, 0);
    const results = sessionGroups.filter(g => g.totals.calls || g.events || (period === "all" && !model && !day));
    const missing = scopedLoaded.reduce((n, item) => n + item.data.missingRuns, 0);
    const cropped = scopedLoaded.filter(item => item.data.cropped && !item.data.truncated).length;
    const limitFor = item => attempts.get(item.thread.id)?.limitReason ?? item.data.limitReason;
    const byteLimited = scopedLoaded.filter(item => limitFor(item) === "max_bytes").length;
    const recordLimited = scopedLoaded.filter(item => limitFor(item) === "max_records").length;
    const cutShort = scopedLoaded.some(item => item.data.truncated);
    const childCount = results.filter(g => g.thread.parentThreadId).length;
    const archivedMatched = results.filter(g => g.thread._archived).length;
    const sortedAvailable = [...availableDays].sort();

    // Date range caption
    let rangeText;
    if (day) {
      rangeText = shortDay(day, day.slice(0, 4) !== upper.slice(0, 4));
    } else if (period === "1") {
      rangeText = shortDay(upper);
    } else if (period !== "all") {
      const diffYr = lower.slice(0, 4) !== upper.slice(0, 4);
      rangeText = `${shortDay(lower, diffYr)}–${shortDay(upper, diffYr)}`;
    } else if (sortedAvailable.length) {
      const first = sortedAvailable[0], last = sortedAvailable.at(-1);
      const diffYr = first.slice(0, 4) !== last.slice(0, 4);
      rangeText = first === last ? shortDay(first, first.slice(0, 4) !== upper.slice(0, 4)) : `${shortDay(first, diffYr)}–${shortDay(last, diffYr)}`;
    } else {
      rangeText = l("全部日期", "All dates");
    }

    // --- 1. Update Persistent Header ---
    setText(s.heading, l("用量统计", "Usage statistics"));
    setText(s.env, `${l("当前环境", "Current environment")} · ${tzLabel()}`);
    if (scope.environmentId) s.env.title = scope.environmentId;
    else s.env.removeAttribute("title");
    const reloadLabel = l("检查更新", "Check for updates");
    setLabel(s.reloadBtn, reloadLabel);
    if (s.reloadText.data !== reloadLabel) s.reloadText.data = reloadLabel;
    s.reloadBtn.hidden = !!controller || !index.loaded || archivedStatus === "loading";

    // --- 2. Update Persistent Filters ---
    s.periodPills.setAttribute("aria-label", l("日期范围", "Date range"));
    const periodOptions = [
      ["1", l("今天", "Today"), l("今天", "Today")],
      ["7", l("近 7 天", "7d"), l("近 7 天", "Last 7 days")],
      ["30", l("近 30 天", "30d"), l("近 30 天", "Last 30 days")],
      ["all", l("全部", "All"), l("全部日期", "All dates")]
    ];
    for (const [val, shortText, fullLabel] of periodOptions) {
      const b = s.periodButtons.get(val);
      setLabel(b, fullLabel);
      setText(b, shortText);
      b.setAttribute("aria-pressed", String(period === val));
    }

    pendingSelectSync = false;
    syncSelect(s.modePicker, l("统计来源", "History coverage"), [
      ["recent", l("近期快照", "Recent snapshots")], ["full", l("完整历史", "Full history")]
    ], historyMode);
    syncSelect(s.archivePicker, l("会话状态", "Session scope"), [
      ["all", l("全部会话", "All sessions")],
      ["active", l("仅未归档", "Active only")],
      ["archived", l("仅已归档", "Archived only")]
    ], archiveFilter);
    const projectList = [...projectIds];
    if (project && !projectList.includes(project)) projectList.push(project);
    syncSelect(
      s.projectPicker,
      l("项目", "Project"),
      [["", l("全部项目", "All projects")], ...projectList.map(id => [id, projects.get(id) ?? id])],
      project
    );
    const modelList = new Set(models);
    if (model) modelList.add(model);
    syncSelect(
      s.modelPicker,
      l("模型", "Model"),
      [["", l("全部模型", "All models")], ...[...modelList].sort().map(id => [id, id === "?" ? l("未知或多个模型", "Unknown or mixed") : id])],
      model
    );

    // --- 3. Update Persistent Scope & Progress Strip ---
    const scopeParts = [
      rangeText,
      l(
        `已读取 ${scopedLoaded.length} / ${totalCandidates} 个会话${failed ? `，${failed} 个读取失败` : ""}`,
        `Read ${scopedLoaded.length} / ${totalCandidates} sessions${failed ? `, ${failed} failed` : ""}`
      )
    ];
    if (scopedLoaded.length && results.length !== scopedLoaded.length) {
      scopeParts.push(l(`命中 ${results.length} 个`, `${results.length} matched`));
    }
    if (!index.loaded) scopeParts.push(l("正在打开已保存的统计…", "Opening saved totals…"));
    else if (archivedStatus === "loading" && archiveFilter !== "active") scopeParts.push(l("正在读取已归档列表…", "Loading archived list…"));
    else if (controller) scopeParts.push(l("读取中…", "Reading…"));
    else if (unread > 0) scopeParts.push(l("已停止", "Stopped"));
    if (archivedStatus === "failed" && archiveFilter !== "active") scopeParts.push(l("归档列表读取失败", "Archived list failed"));
    if (stale) scopeParts.push(l(`${stale} 个沿用上次统计`, `${stale} using previous totals`));
    const extras = [];
    if (archiveFilter === "all" && archivedMatched) extras.push(l(`${archivedMatched} 个已归档`, `${archivedMatched} archived`));
    if (childCount) extras.push(l(`${childCount} 个子任务`, `${childCount} child`));
    const scopeText = `${scopeParts.join(" · ")}${extras.length ? l(`（含 ${extras.join("、")}）`, ` (${extras.join(", ")})`) : ""}`;

    if (force || !hasSelectionIn(s.statusLine)) {
      setText(s.statusLine, scopeText);
      if (scope.environmentId) s.statusLine.title = scope.environmentId;
      else s.statusLine.removeAttribute("title");
      pendingControlsRender = false;
    } else {
      pendingControlsRender = true;
    }

    const wasQueueFocused = page.getRootNode().activeElement === s.queueBtn;
    if (controller) {
      const stopLabel = l("停止读取", "Stop reading");
      setLabel(s.queueBtn, stopLabel);
      setText(s.queueBtn, stopLabel);
      s.queueBtn.dataset.queueAction = "stop";
      s.queueBtn.hidden = false;
    } else if (unread > 0 && index.loaded) {
      const resumeAria = l(`继续读取剩余 ${unread} 个会话`, `Resume reading ${unread} remaining sessions`);
      setLabel(s.queueBtn, resumeAria);
      setText(s.queueBtn, l("继续读取", "Resume reading"));
      s.queueBtn.dataset.queueAction = "resume";
      s.queueBtn.hidden = false;
    } else if (failed > 0) {
      const retryAria = l(`重试读取 ${failed} 个失败会话`, `Retry ${failed} failed sessions`);
      setLabel(s.queueBtn, retryAria);
      setText(s.queueBtn, l(`重试失败 (${failed})`, `Retry failed (${failed})`));
      s.queueBtn.dataset.queueAction = "retry";
      s.queueBtn.hidden = false;
    } else {
      delete s.queueBtn.dataset.queueAction;
      s.queueBtn.hidden = true;
      if (wasQueueFocused && !focus && !s.reloadBtn.hidden) {
        s.reloadBtn.focus({ preventScroll: true });
      }
    }

    const dayList = new Set(availableDays);
    if (day) dayList.add(day);
    syncSelect(
      s.dayPicker,
      l("选定日期", "Selected day"),
      [["", l("整个范围", "Entire range")], ...[...dayList].sort().reverse().map(k => [k, k])],
      day
    );
    if (day) s.dayPicker.wrap.dataset.active = "true";
    else delete s.dayPicker.wrap.dataset.active;

    s.clearDayBtn.hidden = !day;
    if (day) {
      setLabel(s.clearDayBtn, l(`清除日期筛选 ${day}`, `Clear day filter ${day}`));
      setText(s.clearDayBtn, l("清除 ×", "Clear ×"));
    }

    const showProgress = index.loaded && totalCandidates > 0 && (!!controller || unread > 0);
    s.progressTrack.hidden = !showProgress;
    if (showProgress) {
      const pct = Math.round((100 * attempted) / totalCandidates);
      const indeterminate = !!controller && attempted === 0;
      s.progressTrack.dataset.paused = String(!controller && unread > 0);
      s.progressTrack.dataset.indeterminate = String(indeterminate);
      s.progressTrack.setAttribute("aria-label", l("会话读取进度", "Session reading progress"));
      s.progressTrack.setAttribute("aria-valuemin", "0");
      s.progressTrack.setAttribute("aria-valuemax", String(totalCandidates));
      s.progressTrack.setAttribute("aria-valuenow", String(attempted));
      s.progressTrack.setAttribute("aria-valuetext", l(
        `已处理 ${attempted} / ${totalCandidates} 个会话（${pct}%）`,
        `Processed ${attempted} / ${totalCandidates} sessions (${pct}%)`
      ));
      s.progressFill.style.width = indeterminate ? "" : `${(100 * attempted) / totalCandidates}%`;
    }

    // Defer body repaints while user is pressing inside the panel or selecting text inside the data region.
    if (!force && (pointerDownInPage || hasSelectionIn(s.dataBody))) {
      pendingBodyRender = true;
      return;
    }
    pendingBodyRender = false;

    const active = page.getRootNode().activeElement;
    const activeInBody = !!(active && s.dataBody.contains(active));
    const bodyFocusKey = activeInBody ? active.dataset.usageFocus : null;

    // --- 4. Four top-row KPI cards ---
    const unreadOnly = !scopedLoaded.length && (unread > 0 || failed > 0 || scope.partial || (archivedStatus === "loading" && archiveFilter !== "active"));
    const kpiDefs = [
      {
        label: l("累计输入", "Total input"),
        value: fmtTokens(overall.input),
        missing: overall.input == null,
        title: overall.input != null
          ? `${num(overall.input)} tokens`
          : l("暂无主模型回执", "No main-model receipts")
      },
      {
        label: l("加权缓存命中", "Weighted cache hit"),
        value: rate(overall.rate),
        missing: overall.rate == null,
        title: overall.rate != null
          ? l(
              `缓存读取 ${num(overall.cached)} ÷ 含缓存回执输入 ${num(overall.cacheInput)} tokens`,
              `Cache read ${num(overall.cached)} / ${num(overall.cacheInput)} tokens with cache counts`
            )
          : l("缺少可计算缓存命中率的回执", "No receipts with cache counts")
      },
      {
        label: l("累计输出", "Total output"),
        value: fmtTokens(overall.output),
        missing: overall.output == null,
        title: overall.output != null
          ? `${num(overall.output)} tokens`
          : l("暂无主模型回执", "No main-model receipts")
      },
      {
        label: l("原生压缩", "Compactions"),
        value: unreadOnly || (cutShort && !compactions) ? "—" : `${cutShort ? "≥ " : ""}${l(`${num(compactions)} 次`, num(compactions))}`,
        missing: unreadOnly || (cutShort && !compactions),
        title: unreadOnly
          ? l("尚未读到会话记录", "No sessions read yet")
          : l(`已读取会话在当前筛选范围内的压缩次数：${num(compactions)}`, `Recorded compactions in loaded sessions: ${num(compactions)}`)
      }
    ];
    kpiDefs.forEach((item, index) => {
      const { card, dt, dd } = s.kpiCards[index];
      card.title = item.title;
      setText(dt, item.label);
      setText(dd, item.value);
      if (item.missing) dd.dataset.missing = "true";
      else delete dd.dataset.missing;
    });

    // --- 5. Collapsible coverage details (exact totals + all real caveats) ---
    setText(s.covTitle, l("统计覆盖", "Coverage"));
    const overallPartial = overall.partial ?? 0;
    const overallRecovered = overall.recovered ?? 0;
    const overallCounted = overall.full + overallPartial + overallRecovered;
    const overallMissing = Math.max(0, overall.calls - overallCounted);
    const covExtras = [];
    if (overallPartial > 0) covExtras.push(l(`${overallPartial} 个部分回执`, `${overallPartial} partial`));
    if (overallRecovered > 0) covExtras.push(l(`${overallRecovered} 个本机补算`, `${overallRecovered} recovered locally`));
    const covBriefText = overall.calls > 0
      ? covExtras.length
        ? l(
            `${overallCounted}/${overall.calls} 个模型回合有回执（含 ${covExtras.join("、")}） · ${overall.cacheCalls} 个有缓存读数`,
            `${overallCounted}/${overall.calls} model turns with receipts (${covExtras.join(", ")}) · ${overall.cacheCalls} with cache counts`
          )
        : l(
            `${overall.full}/${overall.calls} 个模型回合有完整回执 · ${overall.cacheCalls} 个有缓存读数`,
            `${overall.full}/${overall.calls} model turns with complete receipts · ${overall.cacheCalls} with cache counts`
          )
      : controller && !scopedLoaded.length
        ? l("正在读取会话用量…", "Reading session usage…")
        : unreadOnly
          ? failed > 0 && unread === 0
            ? l("会话读取失败，暂无可用记录", "Session reads failed; no records available")
            : l("尚未读到会话记录", "No sessions read yet")
          : controller
            ? l("已读记录中暂无匹配的模型回合，正在继续读取…", "Still reading. No matching model turns yet.")
            : l("已读记录中没有匹配的模型回合", "No matching model turns in the loaded records");
    const archiveGap = archiveFilter !== "active" && (archivedStatus === "failed" || archivedStatus === "unavailable");
    const hasCaveat = unread > 0 || failed > 0 || scope.partial || archiveGap || missing > 0 || cropped > 0 || byteLimited > 0 || recordLimited > 0 || undated > 0 || !index.persistent;
    setText(s.covBrief, `${covBriefText}${hasCaveat ? l(" · 含缺口说明", " · notes") : ""}`);

    const covNodes = [];
    covNodes.push(el("p", "", historyMode === "full"
      ? l("统计范围为当前 T3 环境的完整会话历史（默认包含未归档与已归档会话，不含 T3 之外的独立 CLI 工具）。下次打开时复用已有结果，只更新新增或有变化的会话。", "Scoped to full session histories in the current T3 environment (active and archived sessions by default; excludes standalone CLI tools outside T3). Reopening updates new or changed sessions.")
      : l("统计范围为当前 T3 环境的近期快照（默认包含未归档与已归档会话，不含 T3 之外的独立 CLI 工具）。要计入更早的回合，请在上方选择「完整历史」。", "Scoped to recent snapshots in the current T3 environment (active and archived sessions by default; excludes standalone CLI tools outside T3). Select Full history above to include earlier turns.")));
    if (!index.persistent) covNodes.push(el("p", "", l("本机存储不可用，统计暂存于当前窗口。", "Local storage is unavailable. Totals are kept in this window.")));
    if (overallCounted > 0) {
      const breakdownParts = [l(`T3 完整回执 ${overall.full} 个`, `${overall.full} complete`)];
      if (overallPartial > 0) breakdownParts.push(l(`T3 部分回执 ${overallPartial} 个`, `${overallPartial} partial`));
      if (overallRecovered > 0) breakdownParts.push(l(`本机日志补算 ${overallRecovered} 个`, `${overallRecovered} recovered locally`));
      if (overallMissing > 0) breakdownParts.push(l(`仍缺回执 ${overallMissing} 个`, `${overallMissing} missing`));
      covNodes.push(el("p", "", (overallPartial > 0 || overallRecovered > 0 || overallMissing > 0)
        ? l(
            `当前环境已记录主模型用量共输入 ${num(overall.input)}、输出 ${num(overall.output)} tokens，覆盖 ${overallCounted} / ${overall.calls} 个模型回合（${breakdownParts.join("，")}）。`,
            `Recorded main-model usage covers ${overallCounted} of ${overall.calls} model turns (${breakdownParts.join(", ")}) with ${num(overall.input)} input and ${num(overall.output)} output tokens.`
          )
        : l(
            `完整主模型回执共输入 ${num(overall.input)}、输出 ${num(overall.output)} tokens，覆盖 ${overall.full} / ${overall.calls} 个模型回合。`,
            `Complete receipts cover ${overall.full} of ${overall.calls} model turns and record ${num(overall.input)} input and ${num(overall.output)} output tokens.`
          )));
      if (overallRecovered > 0) {
        covNodes.push(el("p", "", l(
          "本机日志补算仅对 T3 缺少回执的已结束 Codex 回合按原生回合 ID 从本机会话日志精确恢复，不与 T3 回执重复计数；若 T3 后续补发回执，会自动以 T3 回执为准。",
          "Local log recovery fills only finished Codex turns missing a T3 receipt by matching native turn IDs without double counting; official T3 receipts take precedence whenever present."
        )));
      } else if (!scope.localRecovery && overallMissing > 0) {
        covNodes.push(el("p", "", l(
          "当前连接未启用本机守护进程补算，T3 缺失回执的回合暂按未知计入。",
          "Local daemon receipt recovery is unavailable on this connection; turns missing a T3 receipt remain uncounted."
        )));
      }
      const receiptWord = (overallPartial > 0 || overallRecovered > 0) ? l("条回执", "receipts") : l("条完整回执", "complete receipts");
      if (overall.cacheInput) {
        const missingCacheInput = Math.max(0, (overall.input ?? 0) - overall.cacheInput);
        covNodes.push(el("p", "", l(
          `缓存读取 ${num(overall.cached)} ÷ 含缓存字段输入 ${num(overall.cacheInput)} = ${rate(overall.rate)}（${overall.cacheCalls} / ${overallCounted} ${receiptWord}）。${missingCacheInput ? `另有 ${num(missingCacheInput)} 输入 tokens 缺少缓存字段，未计入命中率。` : ""}`,
          `Cache read ${num(overall.cached)} / ${num(overall.cacheInput)} = ${rate(overall.rate)} (${overall.cacheCalls} / ${overallCounted} ${receiptWord}).${missingCacheInput ? ` ${num(missingCacheInput)} additional input tokens lack cache fields and are excluded from the hit rate.` : ""}`
        )));
      } else if (overall.cacheCalls) {
        covNodes.push(el("p", "", l(
          `含缓存字段的 ${overall.cacheCalls} 条回执输入共 0 tokens，无法计算命中率。`,
          `Receipts with cache counts (${overall.cacheCalls}) total 0 input tokens, so the hit rate is undefined.`
        )));
      } else {
        covNodes.push(el("p", "", l(
          "当前范围的回执缺少缓存读取字段，缓存命中率显示为 —（不按 0% 计）。",
          "Receipts in this range lack cache read counts; cache hit rate is shown as — (never faked as 0%)."
        )));
      }
      covNodes.push(el("p", "", overall.written != null
        ? l(`缓存写入 ${num(overall.written)} tokens。`, `Cache write: ${num(overall.written)} tokens.`)
        : l("部分或全部回执缺少缓存写入字段，缓存写入显示为 —。", "Some or all receipts omit cache write counts; cache write is unknown (—).")));
    } else {
      covNodes.push(el("p", "", l(
        `累计已记录的主模型回执（完整、部分与本机补算回执，当前 ${overallCounted} / ${overall.calls}）。`,
        `Sums recorded main-model receipts (complete, partial, and locally recovered; currently ${overallCounted} / ${overall.calls}).`
      )));
    }
    covNodes.push(el("p", "", l(
      "按模型回合完成的本地日期统计，缺少完成时间时取开始日期。",
      "Model turns use the local completion date, or the start date when completion time is missing."
    )));
    const scopeKind = archiveFilter === "active"
      ? l("未归档会话", "unarchived sessions")
      : archiveFilter === "archived"
        ? l("已归档会话", "archived sessions")
        : l("会话", "sessions");
    if (unread > 0) {
      covNodes.push(el("p", "", controller
        ? l(
            `正在自动读取剩余 ${unread} 个${scopeKind}，当前仅统计已读取的 ${scopedLoaded.length} / ${totalCandidates} 个会话，未读取会话不按 0 计入。`,
            `Still reading ${unread} remaining ${scopeKind}; totals currently cover ${scopedLoaded.length} / ${totalCandidates} loaded sessions and unread sessions are not treated as zero.`
          )
        : l(
            `已停止自动读取，当前仅统计已读取的 ${scopedLoaded.length} / ${totalCandidates} 个${scopeKind}，未读取会话不按 0 计入。`,
            `Automatic reading is stopped; totals cover the ${scopedLoaded.length} / ${totalCandidates} loaded ${scopeKind} and unread sessions are not treated as zero.`
          )));
    }
    if (archivedStatus === "failed" && archiveFilter !== "active") {
      covNodes.push(el("p", "", l(
        "未能读取已归档会话列表，当前仅统计未归档会话。可点击右上角「检查更新」重试。",
        "Could not load archived sessions; totals currently cover active sessions only. Click Check for updates to retry."
      )));
    } else if (archivedStatus === "unavailable" && archiveFilter !== "active") {
      covNodes.push(el("p", "", l(
        "当前连接暂不支持读取已归档会话列表，仅统计未归档会话。",
        "Archived sessions are unavailable on this connection; totals currently cover active sessions only."
      )));
    }
    if (failed) covNodes.push(el("p", "", l(`${failed} 个会话读取失败。有上次统计的沿用上次结果，其余待重试。`, `${failed} sessions failed to update. Previous totals are retained where available.`)));
    if (scope.partial) covNodes.push(el("p", "", l("会话列表来自缓存或已被裁剪。", "The session list is cached or cropped.")));
    if (missing) covNodes.push(el("p", "", l(`${missing} 个已启动回合缺少模型回合记录。`, `${missing} started runs lack model-turn records.`)));
    if (cropped) covNodes.push(el("p", "", l(`${cropped} 个会话可能缺少早期模型回合。`, `${cropped} sessions may omit earlier model turns.`)));
    if (byteLimited) covNodes.push(el("p", "", l(`${byteLimited} 个会话的完整历史达到单次读取大小上限。`, `${byteLimited} sessions reached the history download size limit.`)));
    if (recordLimited) covNodes.push(el("p", "", l(`${recordLimited} 个会话的完整历史达到单次读取记录数上限。`, `${recordLimited} sessions reached the history record limit.`)));
    if (undated) covNodes.push(el("p", "", l(`${undated} 条记录缺少日期。`, `${undated} records lack dates.`)));
    s.covBody.replaceChildren(...covNodes);

    // --- 6. Daily input stacked chart ---
    const chartFrag = document.createDocumentFragment();
    const activeDays = [...daily.keys()].sort();
    const chartHead = el("div", "ir-st-chart-head");
    const isTodayView = period === "1";
    const isSingleActiveDay = !isTodayView && period !== "7" && activeDays.length === 1;

    if (isTodayView || isSingleActiveDay) {
      const targetDay = isTodayView ? upper : activeDays[0];
      const buckets = daily.get(targetDay) ?? [];
      const a = buckets.length ? combineReceiptTotals(buckets) : null;
      const parts = a ? dailyParts(a) : null;
      chartHead.append(
        el("h3", "", isTodayView ? l("当天输入构成", "Today's input breakdown") : l("单日输入构成", "Single-day input breakdown")),
        el("span", "ir-st-env", shortDay(targetDay, targetDay.slice(0, 4) !== upper.slice(0, 4)))
      );
      chartFrag.append(chartHead);
      const box = el("div", "ir-st-chart-box ir-st-single");
      if (a && a.input != null && a.input > 0) {
        const label = `${targetDay} · ${l("输入", "Input")} ${num(a.input)} · ${l("缓存读取", "Cache read")} ${num(a.cached)}`;
        const toggle = button(label, () => { day = day === targetDay ? "" : targetDay; render(`day-${targetDay}`, { force: true }); });
        toggle.className = "ir-st-single-btn";
        toggle.dataset.usageFocus = `day-${targetDay}`;
        toggle.setAttribute("aria-pressed", String(day === targetDay));
        const topRow = el("span", "ir-st-single-top");
        topRow.append(
          el("span", "", `${targetDay} · ${l("输入", "Input")}`),
          el("strong", "", `${fmtTokens(a.input)} tokens`)
        );
        const meter = el("span", "ir-st-meter");
        for (const [amount, tone] of [[parts.cached, "cache"], [parts.plain, "plain"], [parts.unknown, "unknown"]]) {
          if (!amount) continue;
          const seg = el("i");
          seg.style.width = `${(100 * amount) / a.input}%`;
          seg.style.background = `var(--st-${tone})`;
          meter.append(seg);
        }
        toggle.replaceChildren(topRow, meter);
        const legend = el("div", "ir-st-legend");
        if (a.cacheCalls > 0) {
          legend.append(
            dotItem("cache", `${l("缓存读取", "Cache read")} ${fmtTokens(parts.cached)}`),
            dotItem("plain", `${l("其余输入", "Other input")} ${fmtTokens(parts.plain)}`)
          );
        }
        if (parts.unknown > 0) legend.append(dotItem("unknown", `${l("缓存信息缺失", "Cache unavailable")} ${fmtTokens(parts.unknown)}`));
        box.append(toggle, legend);
      } else if (a?.input === 0) {
        box.append(el("p", "ir-st-caption", l("回执记录的输入为 0 tokens。", "Receipts recorded 0 input tokens.")));
      } else if (a && (a.calls || buckets.some(b => b.events))) {
        box.append(el("p", "ir-st-caption", l(
          `${targetDay} 已有记录，但缺少输入回执。`,
          `${targetDay} has records, but no input receipts.`
        )));
      } else {
        const emptyDayText = controller && !scopedLoaded.length
          ? l("正在读取会话用量…", "Reading session usage…")
          : unreadOnly
            ? failed > 0 && unread === 0
              ? l("会话读取失败，暂无可展示记录。", "Session reads failed; no records available.")
              : l("尚未读到会话记录。", "No sessions read yet.")
            : controller
              ? l("已读取会话当天暂无按日期记录的输入，仍在继续读取…", "No dated input today in loaded sessions yet; still reading…")
              : l("当天暂无按日期记录的输入。", "No dated input recorded today.");
        box.append(el("p", "ir-st-caption", emptyDayText));
      }
      chartFrag.append(box);
    } else {
      let slots = [];
      if (period === "7" && activeDays.length) {
        for (let i = 6; i >= 0; i--) {
          const d = new Date(today);
          d.setDate(today.getDate() - i);
          const k = dayKey(d.getTime());
          slots.push({ day: k, buckets: daily.get(k) ?? null });
        }
      } else if (activeDays.length) {
        slots = activeDays.slice(-30).map(k => ({ day: k, buckets: daily.get(k) }));
      }

      const totalsBySlot = slots.map(slot => slot.buckets ? combineReceiptTotals(slot.buckets) : null);
      const partsBySlot = totalsBySlot.map(a => a ? dailyParts(a) : null);
      const anyUnknown = partsBySlot.some(p => p && p.unknown > 0);
      const legend = el("div", "ir-st-legend");
      legend.append(
        dotItem("cache", l("缓存读取", "Cache read")),
        dotItem("plain", l("其余输入", "Other input"))
      );
      if (anyUnknown) legend.append(dotItem("unknown", l("缓存信息缺失", "Cache unavailable")));
      chartHead.append(el("h3", "", l("每日输入", "Daily input")), legend);
      chartFrag.append(chartHead);

      if (!slots.length) {
        const emptyChartText = controller && !scopedLoaded.length
          ? l("正在读取每日输入…", "Reading daily input…")
          : unreadOnly
            ? failed > 0 && unread === 0
              ? l("会话读取失败，暂无可展示记录。", "Session reads failed; no records available.")
              : l("尚未读到会话记录。", "No sessions read yet.")
            : controller
              ? l("已读取会话在所选范围暂无按日期记录的输入，仍在继续读取…", "No dated input in loaded sessions yet; still reading…")
              : l("所选范围暂无按日期记录的输入。", "No dated input recorded in this range.");
        chartFrag.append(el("div", "ir-st-empty", emptyChartText));
      } else {
        const dense = slots.length > 8;
        const ticks = dense ? denseTickSet(slots.length) : null;
        const multiYear = slots[0].day.slice(0, 4) !== slots.at(-1).day.slice(0, 4);
        const peak = Math.max(1, ...totalsBySlot.map(a => a?.input ?? 0));
        const box = el("div", "ir-st-chart-box");
        const plot = el("div", `ir-st-daily${dense ? " ir-st-daily-dense" : ""}`);
        plot.setAttribute("role", "group");
        plot.setAttribute("aria-label", l("每日输入，点击日期柱筛选统计与明细", "Daily input, click a day bar to filter totals and rows"));

        slots.forEach((slot, index) => {
          const a = totalsBySlot[index], p = partsBySlot[index];
          const prevYear = index > 0 ? slots[index - 1].day.slice(0, 4) : "";
          const showYear = multiYear && (index === 0 || slot.day.slice(0, 4) !== prevYear);
          const lblText = shortDay(slot.day, showYear);
          const edge = dense ? (index === 0 ? "start" : index === slots.length - 1 ? "end" : "") : "";
          if (!a) {
            const emptyCol = el("div", "ir-st-day ir-st-day-empty");
            emptyCol.setAttribute("aria-hidden", "true");
            if (edge) emptyCol.dataset.edge = edge;
            emptyCol.append(
              el("span", "ir-st-day-val", ""),
              el("span", "ir-st-day-track"),
              el("span", "ir-st-day-lbl", lblText)
            );
            plot.append(emptyCol);
            return;
          }
          const label = `${slot.day} · ${l("输入", "Input")} ${num(a.input)} · ${l("缓存读取", "Cache read")} ${num(a.cached)}${p.unknown ? ` · ${l("缓存信息缺失", "Cache unavailable")} ${num(p.unknown)}` : ""}`;
          const col = button(label, () => { day = day === slot.day ? "" : slot.day; render(`day-${slot.day}`, { force: true }); });
          col.className = "ir-st-day";
          col.dataset.usageFocus = `day-${slot.day}`;
          if (edge) col.dataset.edge = edge;
          col.setAttribute("aria-pressed", String(day === slot.day));

          const valEl = el("span", "ir-st-day-val", a.input != null ? fmtTokens(a.input) : "—");
          const track = el("span", "ir-st-day-track");
          if (a.input != null && a.input > 0) {
            const bar = el("span", "ir-st-bar");
            bar.style.height = `${Math.max(3, Math.round(barMaxHeight * a.input / peak))}px`;
            for (const [amount, tone] of [[p.unknown, "unknown"], [p.plain, "plain"], [p.cached, "cache"]]) {
              if (!amount) continue;
              const seg = el("i");
              seg.style.height = `${(100 * amount) / a.input}%`;
              seg.style.background = `var(--st-${tone})`;
              bar.append(seg);
            }
            track.append(bar);
          } else if (a.input === 0) {
            const bar = el("span", "ir-st-bar");
            bar.style.height = "2px";
            const seg = el("i");
            seg.style.height = "100%";
            seg.style.background = "var(--ir-line)";
            bar.append(seg);
            track.append(bar);
          } else {
            track.append(el("span", "ir-st-bar-missing"));
          }
          const lblEl = el("span", "ir-st-day-lbl", lblText);
          if (ticks) lblEl.dataset.tick = String(ticks.has(index));
          col.replaceChildren(valEl, track, lblEl);
          plot.append(col);
        });

        const measured = totalsBySlot.filter(a => a && a.input != null);
        const mean = measured.length >= 2 ? Math.round(measured.reduce((sum, a) => sum + a.input, 0) / measured.length) : 0;
        if (mean > 0) {
          const avgLine = el("i", "ir-st-avg");
          avgLine.style.setProperty("--avg", `${Math.round(barMaxHeight * mean / peak)}px`);
          avgLine.setAttribute("aria-hidden", "true");
          plot.append(avgLine);
        }
        box.append(plot);
        chartFrag.append(box);

        const captionParts = [];
        if (mean > 0) {
          captionParts.push(period === "7" && measured.length === 7
            ? l(`虚线为所选 7 天日均输入 ${fmtTokens(mean)} tokens。`, `Dashed line: 7-day average ${fmtTokens(mean)} tokens/day.`)
            : l(`虚线为图中 ${measured.length} 个有记录日的日均输入 ${fmtTokens(mean)} tokens。`, `Dashed line: average ${fmtTokens(mean)} tokens/day across ${measured.length} recorded days shown.`));
        }
        if (activeDays.length > slots.length) {
          captionParts.push(l(
            `仅展示最近 ${slots.length} / ${activeDays.length} 个有记录日，可在上方日期下拉中选择更早日期。`,
            `Showing latest ${slots.length} of ${activeDays.length} active days; use the day selector above for earlier dates.`
          ));
        }
        if (captionParts.length) chartFrag.append(el("p", "ir-st-caption", captionParts.join(" ")));
      }
    }
    s.chartSlot.replaceChildren(chartFrag);

    const receiptSummary = totals => {
      const partial = totals.partial ?? 0, recovered = totals.recovered ?? 0, counted = totals.full + partial + recovered;
      const extras = [];
      if (partial > 0) extras.push(l(`${partial} 部分`, `${partial} partial`));
      if (recovered > 0) extras.push(l(`${recovered} 补算`, `${recovered} recovered`));
      return extras.length
        ? l(`${counted}/${totals.calls} 个模型回合有回执（含 ${extras.join("、")}）`, `${counted}/${totals.calls} model turns with receipts (${extras.join(", ")})`)
        : l(`${totals.full}/${totals.calls} 个模型回合有完整回执`, `${totals.full}/${totals.calls} model turns with complete receipts`);
    };

    // --- 7. Grouping pills & aligned breakdown table ---
    let rows = [];
    if (group === "session") {
      rows = results.map(g => {
        const usedModels = [...new Set(g.selected.map(b => b.model).filter(Boolean))];
        const modelText = usedModels.length === 1
          ? usedModels[0]
          : usedModels.length > 1
            ? l(`${usedModels.length} 个模型`, `${usedModels.length} models`)
            : g.selected.length ? l("未知模型", "Unknown model") : "";
        const projText = g.thread.projectId ? (projects.get(g.thread.projectId) ?? g.thread.projectId) : "";
        const relText = g.thread.relationshipToParent === "side_chat"
          ? l("侧聊", "Side chat")
          : g.thread.parentThreadId ? l("子任务", "Child") : "";
        const archText = g.thread._archived ? l("已归档", "Archived") : "";
        return {
          kind: "session",
          key: g.thread.id,
          title: g.thread.title || g.thread.id,
          sub: [modelText, projText, relText, archText].filter(Boolean).join(" · "),
          totals: g.totals,
          events: g.events
        };
      });
    } else if (group === "model") {
      const byModel = new Map();
      for (const g of sessionGroups) {
        for (const b of g.selected) {
          const id = b.model ?? "?";
          if (!byModel.has(id)) byModel.set(id, { buckets: [], threads: new Set(), events: 0 });
          const rec = byModel.get(id);
          rec.buckets.push(b);
          rec.threads.add(g.thread.id);
          rec.events += b.events;
        }
      }
      rows = [...byModel.entries()].map(([id, rec]) => {
        const totals = combineReceiptTotals(rec.buckets);
        return {
          kind: "model",
          key: id,
          title: id === "?" ? l("未知或多个模型", "Unknown or mixed") : id,
          sub: `${l(`${rec.threads.size} 个会话`, `${rec.threads.size} sessions`)} · ${receiptSummary(totals)}`,
          totals,
          events: rec.events
        };
      });
    } else {
      const byProject = new Map();
      for (const g of results) {
        const id = g.thread.projectId ?? "";
        if (!byProject.has(id)) byProject.set(id, []);
        byProject.get(id).push(g);
      }
      rows = [...byProject.entries()].map(([id, items]) => {
        const totals = combineReceiptTotals(items.map(g => g.totals));
        return {
          kind: "project",
          key: id,
          title: id ? (projects.get(id) ?? id) : l("未归属项目", "No project"),
          sub: `${l(`${items.length} 个会话`, `${items.length} sessions`)} · ${receiptSummary(totals)}`,
          totals,
          events: items.reduce((n, g) => n + g.events, 0)
        };
      });
    }

    const metricOf = row => sortKey === "events" ? row.events : row.totals[sortKey];
    rows.sort((a, b) => {
      const av = metricOf(a), bv = metricOf(b);
      if (av == null || bv == null) return Number(av == null) - Number(bv == null);
      return (sortDesc ? bv - av : av - bv) ||
        ((b.totals.input ?? -1) - (a.totals.input ?? -1)) ||
        a.title.localeCompare(b.title);
    });

    s.groupPills.setAttribute("aria-label", l("统计明细分组", "Breakdown grouping"));
    for (const [id, text] of [["session", l("会话", "Sessions")], ["model", l("模型", "Models")], ["project", l("项目", "Projects")]]) {
      const b = s.groupButtons.get(id);
      setLabel(b, text);
      setText(b, text);
      b.setAttribute("aria-pressed", String(group === id));
    }
    const countLabel = group === "session"
      ? l(`${rows.length} 个会话`, `${rows.length} sessions`)
      : group === "model"
        ? l(`${rows.length} 个模型`, `${rows.length} models`)
        : l(`${rows.length} 个项目`, `${rows.length} projects`);
    setText(s.countEl, countLabel);

    const tableFrag = document.createDocumentFragment();
    if (!rows.length) {
      const empty = el("div", "ir-st-empty");
      const emptyTableText = controller && !scopedLoaded.length
        ? l("正在读取会话用量…", "Reading session usage…")
        : unreadOnly
          ? failed > 0 && unread === 0
            ? l("会话读取失败，暂无可展示记录。", "Session reads failed; no records available.")
            : l("尚未读到会话记录。", "No sessions read yet.")
          : controller
            ? l("已读取会话在当前筛选下暂无记录，仍在继续读取…", "No matching records in loaded sessions yet; still reading…")
            : l("当前筛选没有记录。", "No records match these filters.");
      empty.append(el("span", "", emptyTableText));
      if (period !== "7" || archiveFilter !== "all" || project || model || day) {
        const resetBtn = button(l("重置筛选", "Reset filters"), () => {
          const changedScope = !!project || archiveFilter !== "all";
          period = "7"; archiveFilter = "all"; day = model = project = ""; group = "session"; sortKey = "input"; sortDesc = true;
          if (changedScope) onProjectChange("", "period-7", false);
          else render("period-7", { force: true });
        });
        resetBtn.className = "ir-st-link";
        resetBtn.dataset.usageFocus = "reset-filters";
        empty.append(resetBtn);
      }
      tableFrag.append(empty);
    } else {
      const table = el("div", "ir-st-table");
      const head = el("div", "ir-st-row ir-st-head");
      const primaryHeading = group === "session"
        ? l("会话", "Session")
        : group === "model" ? l("模型", "Model") : l("项目", "Project");
      head.append(el("span", "", primaryHeading));
      const sortCols = [
        ["input", l("输入", "Input"), l("按输入排序", "Sort by input"), ""],
        ["rate", l("缓存命中", "Cache hit"), l("按缓存命中排序", "Sort by cache hit"), ""],
        ["events", l("压缩", "Compacts"), l("按压缩次数排序", "Sort by compactions"), "ir-st-col-compact"]
      ];
      for (const [colKey, colLabel, aria, extraCls] of sortCols) {
        const activeSort = sortKey === colKey;
        const b = button(aria, () => {
          sortDesc = sortKey === colKey ? !sortDesc : true;
          sortKey = colKey;
          render(`sort-${colKey}`, { force: true });
        });
        b.className = `ir-st-sort${extraCls ? ` ${extraCls}` : ""}`;
        b.dataset.usageFocus = `sort-${colKey}`;
        b.dataset.sortActive = String(activeSort);
        const arrow = el("span", "", activeSort ? (sortDesc ? "↓" : "↑") : "↕");
        arrow.setAttribute("aria-hidden", "true");
        b.replaceChildren(document.createTextNode(colLabel), arrow);
        head.append(b);
      }
      table.append(head);

      const maxRowInput = Math.max(1, ...rows.map(r => r.totals.input ?? 0));
      const body = el("div", "ir-st-rows");
      for (const row of rows) {
        const canDrill = row.kind === "session" || row.kind === "model" || (row.kind === "project" && !!row.key);
        let line;
        if (row.kind === "session") {
          const rowKey = row.key, rowTitle = row.title;
          line = button(rowTitle, () => {
            const opened = sessionToken;
            const origin = () => page.querySelector(`[data-usage-focus="${cssEscape(rowKey)}"]`);
            actions.inspect({
              ref: { environmentId: scope.environmentId, threadId: rowKey },
              title: rowTitle,
              fromStats: true, history:historyMode === "full",
              anchor: origin,
              scope: { from: day || lower, to: day || (period === "all" ? "" : upper), model },
              valid: () => opened === sessionToken && isAlive(),
              back: () => origin()?.focus({ preventScroll: true })
            });
          });
          line.className = "ir-usage-line ir-st-row";
          line.dataset.usageFocus = rowKey;
        } else if (canDrill) {
          const actionLabel = row.kind === "model"
            ? l(`筛选模型：${row.title}`, `Filter model: ${row.title}`)
            : l(`筛选项目：${row.title}`, `Filter project: ${row.title}`);
          line = button(actionLabel, () => {
            if (row.kind === "model") {
              model = row.key;
              group = "session";
              render("model", { force: true });
            } else {
              group = "session";
              onProjectChange(row.key, "project", false);
            }
          });
          line.className = "ir-st-row";
          line.dataset.usageFocus = `drill-${row.kind}-${row.key}`;
        } else {
          line = el("div", "ir-st-row");
        }

        const mainCell = el("span", "ir-st-cell-main");
        const nameRow = el("span", "ir-st-name");
        nameRow.append(el("span", "ir-st-name-text", row.title));
        if (row.kind === "session") {
          const chev = icon(document, "chevron");
          chev.classList.add("ir-st-chevron");
          nameRow.append(chev);
        } else if (canDrill) {
          nameRow.append(icon(document, "filter-by-project"));
        }
        mainCell.append(nameRow);
        if (row.sub) mainCell.append(el("small", "ir-st-sub", row.sub));

        const amountCell = el("span", "ir-st-cell-num ir-st-amount");
        const compactInput = fmtTokens(row.totals.input);
        const exactInput = num(row.totals.input);
        amountCell.title = row.totals.input != null
          ? `${exactInput} tokens`
          : l("无输入回执", "No input receipts");
        const valSpan = el("span", "ir-st-amount-val", compactInput);
        if (row.totals.input == null) amountCell.dataset.dim = "true";
        amountCell.append(valSpan);
        const mark = el("span", "ir-st-mark");
        mark.setAttribute("aria-hidden", "true");
        const fill = el("i");
        fill.style.width = row.totals.input != null && row.totals.input > 0
          ? `${Math.max(3, (100 * row.totals.input) / maxRowInput)}%`
          : "0%";
        mark.append(fill);
        amountCell.append(mark);

        const rateCell = el("span", "ir-st-cell-num", rate(row.totals.rate));
        if (row.totals.rate == null) rateCell.dataset.dim = "true";
        else rateCell.title = l(
          `缓存读取 ${num(row.totals.cached)} ÷ 含缓存回执输入 ${num(row.totals.cacheInput)}`,
          `Cache read ${num(row.totals.cached)} / ${num(row.totals.cacheInput)} with cache counts`
        );

        const compactCell = el("span", "ir-st-cell-num ir-st-col-compact", num(row.events));
        if (!row.events) compactCell.dataset.dim = "true";

        if (canDrill) line.setAttribute("aria-description", [
          row.sub, `${l("输入", "Input")} ${exactInput}`, `${l("缓存命中", "Cache hit")} ${rate(row.totals.rate)}`,
          `${l("压缩", "Compactions")} ${num(row.events)}`
        ].filter(Boolean).join(" · "));
        line.replaceChildren(mainCell, amountCell, rateCell, compactCell);
        body.append(line);
      }
      table.append(body);
      tableFrag.append(table);
    }
    s.tableSlot.replaceChildren(tableFrag);

    if (focus) {
      page.querySelector(`[data-usage-focus="${cssEscape(focus)}"]`)?.focus({ preventScroll: true });
    } else if (activeInBody && !active.isConnected && bodyFocusKey) {
      page.querySelector(`[data-usage-focus="${cssEscape(bodyFocusKey)}"]`)?.focus({ preventScroll: true });
    }
  }

  return function sync(visible, language) {
    if (!visible) { if (scope) clear(); return; }
    const next = actions.scope(), nextId = JSON.stringify([next.environmentId, next.generation]);
    if (!scope || identity !== nextId) {
      clear();
      mountedConnected = page.isConnected;
      lang = language;
      if (lastEnvironment !== next.environmentId) {
        lastEnvironment = next.environmentId;
        period = "7"; archiveFilter = "all"; day = project = model = "";
        group = "session"; sortKey = "input"; sortDesc = true;
      }
      void openIndex(next);
    } else if (scope.sequence !== next.sequence || scope.partial !== next.partial || scope.localRecovery !== next.localRecovery) {
      lang = language;
      const prevActiveIds = scope.activeIds;
      acceptCatalog(next);
      const lostActive = prevActiveIds && [...prevActiveIds].some(id => !scope.activeIds.has(id));
      if (lostActive && typeof actions.readArchived === "function") void refreshArchived(next.environmentId);
      if (index.loaded && !paused && !controller && unreadCandidates().length) void start();
      else if (!controller) render();
    } else if (language !== lang) {
      lang = language;
      render(null, { force: true });
    }
  };
}
