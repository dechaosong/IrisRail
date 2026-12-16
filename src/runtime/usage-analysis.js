import { compact } from "../adapters/usage.mjs";
import { includeReadToolOutput, toolMatchesRowInput, toolSizeBatch } from "../adapters/usage-turn-evidence.mjs";
import { usageTrend } from "./usage-trend.js";
import { element, control, icon, shadowHost, positionUsagePopover } from "./controls.js";

export const usageWords = { "查看会话分析": "View session analysis", "所有会话用量": "All session usage", "用量统计": "Usage statistics", "快照用量": "Snapshot usage" };

const usageStyle = `
.ir-analysis {
  --ir-system: #7374f4; --ir-dialogue: #4382f0; --ir-tools: #06adc7; --ir-other: #797c83;
  --ir-definitions: #b084d8; --ir-skills: #d59c41; --ir-memory: #c97d94; --ir-files: #49a781; --ir-agents: #c47c51;
  --ir-reason: #edaa3e; --ir-cache: #41b7de; --ir-good: #36b991;
  --ir-threshold: light-dark(#af5068, #df899d);
  --ir-accent: var(--ring, var(--primary, #4382f0));
  min-width:0; overflow-wrap:anywhere; font-variant-numeric:tabular-nums;
}
.ir-analysis h2,.ir-analysis h3,.ir-analysis p { margin:0 }
.ir-analysis h2 { font-size:15px; line-height:1.4; font-weight:620 }
.ir-analysis h3 { font-size:12.5px; line-height:1.45; font-weight:630 }
.ir-analysis section { display:grid; gap:7px; margin-top:10px; padding-top:11px; border-top:1px solid var(--ir-line) }
.ir-analysis .ir-note { display:block; margin:0; color:var(--ir-dim); font-size:11.5px; line-height:1.45 }
.ir-analysis .ir-usage-controls { display:flex; flex-wrap:wrap; align-items:center; gap:6px }
.ir-analysis :is(button,select) { max-width:100%; min-width:0; font:inherit; color:inherit }
.ir-analysis button { border:0; border-radius:6px; padding:4px 8px; background:var(--ir-soft); font-size:12px }
.ir-analysis select { border:1px solid var(--ir-line); border-radius:6px; background:var(--popover); padding:4px 7px }
.ir-analysis :is(button,select):focus-visible { outline:2px solid var(--ring); outline-offset:1px }
.ir-analysis .ir-usage-tabs { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:stretch; gap:2px; padding:3px; margin:10px 0; background:var(--ir-soft); border-radius:8px }
.ir-analysis .ir-usage-tabs button { background:transparent; color:var(--ir-dim); line-height:1.25; min-height:27px; padding:4px; border-radius:6px }
.ir-analysis .ir-usage-tabs button[aria-pressed=true] { background:var(--popover); color:var(--foreground); font-weight:600; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--foreground) 10%,transparent),0 1px 3px var(--ir-shadow) }
.ir-analysis .ir-usage-values { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:5px; margin:0 }
.ir-usage-values div { background:var(--ir-soft); border-radius:6px; padding:6px 8px; min-width:0 }
.ir-usage-values dt { color:var(--ir-dim); font-size:10.5px }
.ir-usage-values dd { margin:0; font-weight:580; font-size:14px; line-height:1.35 }
.ir-analysis .ir-usage-filter { display:grid; flex:1 1 95px; min-width:0; gap:3px; font-size:12px }
.ir-analysis section>button { justify-self:start }
.ir-analysis .ir-heading-line,.ir-analysis .ir-window-line,.ir-analysis .ir-request-heading,.ir-analysis .ir-pane-footer { display:flex; align-items:center; justify-content:space-between; gap:8px }
.ir-analysis .ir-heading-line { flex-wrap:wrap; gap:4px 8px }
.ir-detail.ir-analysis-dialog { --ir-panel-max-width:500px; max-height:min(80dvh,640px); overscroll-behavior:contain; container:ir-inspector / inline-size }
.ir-analysis-dialog:not([popover]) { position:static; width:100%; max-height:none; overflow:visible; border:0; border-radius:0; box-shadow:none; background:transparent }
.ir-analysis-dialog:not([popover]) .ir-pane-head .ir-heading-line { padding-inline-end:32px }
.ir-analysis-dialog .ir-pane-head { display:grid; gap:5px }
.ir-analysis .ir-pane-head .ir-heading-line { justify-content:flex-start; gap:6px; flex-wrap:nowrap }
.ir-analysis .ir-session-title { font-size:12px; color:var(--ir-dim); line-height:1.4 }
.ir-analysis .ir-pane-meta { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:3px 9px }
.ir-analysis .ir-icon-action { display:inline-grid; place-items:center; flex:none; width:28px; height:28px; padding:4px; background:transparent; color:var(--ir-dim) }
.ir-analysis .ir-window-section { margin:0; padding:0; border:0; gap:5px }
.ir-analysis .ir-window-line { flex-wrap:wrap; justify-content:flex-start; align-items:baseline; gap:5px 7px; font-size:12px }
.ir-analysis .ir-window-pct { font-size:14px; font-weight:640; letter-spacing:-.02em }
.ir-window-line .ir-window-last { margin-inline-start:auto }
.ir-analysis .ir-window-meter { position:relative; height:6px; background:var(--ir-soft); border-radius:99px; overflow:visible }
.ir-analysis .ir-window-meter i { display:block; height:100%; border-radius:99px; background:var(--ir-dialogue) }
.ir-analysis .ir-meter-ref,.ir-analysis .ir-meter-auto { position:absolute; top:-1px; bottom:-1px; pointer-events:none }
.ir-analysis .ir-meter-ref { border-inline-start:1px dashed color-mix(in srgb,var(--ir-dim) 82%,transparent) }
.ir-analysis .ir-meter-auto { width:1.5px; background:var(--ir-threshold) }
.ir-analysis .ir-trend-legend { display:inline-flex; flex-wrap:wrap; align-items:center; gap:3px 9px; color:var(--ir-dim); font-size:11px }
.ir-analysis .ir-trend-legend span { display:inline-flex; align-items:center; gap:4px; white-space:nowrap }
.ir-analysis .ir-dot { width:7px; height:7px; flex:none; display:inline-block; border-radius:50%; background:var(--tone,var(--ir-dim)) }
.ir-analysis .ir-dot-diamond { border-radius:1px; transform:rotate(45deg) }
.ir-analysis .ir-dot-dash { width:14px; height:0; border-radius:0; border-top:2px dashed var(--tone); background:transparent }
.ir-analysis .ir-dot-free { background:transparent; box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ir-dim) 55%,var(--ir-line)) }
.ir-analysis .ir-dot-missing { border-radius:1.5px; background:transparent; border:1.5px dashed var(--ir-dim) }
.ir-analysis .ir-trend { --trace:var(--ir-dialogue); display:grid; grid-template-columns:max-content minmax(0,1fr); gap:6px 8px; padding:16px 15px 6px 9px; border-radius:9px; border:1px solid var(--ir-line); background:color-mix(in srgb,var(--background) 62%,var(--popover)); overflow:hidden }
.ir-analysis .ir-cache-trend { --trace:var(--ir-cache) }
.ir-trend-y { display:flex; flex-direction:column; justify-content:space-between; text-align:end; color:var(--ir-dim); font-size:10px; height:124px; line-height:1 }
.ir-trend-y span:first-child { transform:translateY(-4px) }
.ir-trend-y span:last-child { transform:translateY(4px) }
.ir-trend-x { grid-column:2; position:relative; height:25px; margin:2px 5px 0; color:var(--ir-dim); font-size:10px; line-height:1.25 }
.ir-trend-x span { position:absolute; top:0; transform:translateX(-50%); white-space:nowrap; text-align:center }
.ir-trend-x span[data-edge=start] { transform:none; text-align:start }
.ir-trend-x span[data-edge=end] { transform:translateX(-100%); text-align:end }
.ir-trend-x small { display:block; font:inherit }
.ir-analysis .ir-trend-has-rail .ir-trend-x { margin-top:22px }
.ir-analysis .ir-usage-bars { position:relative; height:124px; min-width:0; margin:0 5px }
.ir-usage-bars svg { display:block; width:100%; height:100%; overflow:visible }
.ir-trend-grid,.ir-trend-line,.ir-trend-line-active,.ir-trend-ref,.ir-trend-compact-guide,.ir-trend-compact-drop { vector-effect:non-scaling-stroke; fill:none }
.ir-trend-grid { stroke:var(--ir-line); stroke-width:1 }
.ir-trend-ref { stroke:var(--ir-dim); stroke-width:1; stroke-dasharray:3 4; opacity:.55 }
.ir-trend-ref-auto { stroke:var(--ir-threshold); stroke-dasharray:1.5 3.5; opacity:.75 }
.ir-trend-compact-guide { stroke:var(--ir-reason); stroke-width:1; stroke-dasharray:2.5 3.5; opacity:.5 }
.ir-trend-compact-guide-active { stroke-width:1.5; opacity:.9 }
.ir-trend-compact-drop { stroke:var(--ir-reason); stroke-width:1.8; stroke-dasharray:4 3 }
.ir-trend-compact-drop-active { stroke-width:3 }
.ir-trend-line { stroke:var(--trace); stroke-width:1.8; stroke-linejoin:round; stroke-linecap:round }
.ir-trend-line-active { stroke:var(--trace); stroke-width:3.2; stroke-linecap:round }
.ir-trend-unmeasured { stroke-dasharray:4 4 }
.ir-trend-measured { position:absolute; width:6px; height:6px; border:1px solid var(--ir-reason); background:var(--popover); transform:translate(-50%,-50%) rotate(45deg); pointer-events:none }
.ir-trend-area { fill:color-mix(in srgb,var(--trace) 11%,transparent) }
.ir-analysis .ir-trend-ref-label { position:absolute; left:3px; transform:translateY(-50%); padding:0 4px; border-radius:3px; background:color-mix(in srgb,var(--background) 62%,var(--popover)); color:var(--ir-dim); font-size:9.5px; line-height:1.25; white-space:nowrap; pointer-events:none }
.ir-analysis .ir-trend-ref-label-auto { color:var(--ir-threshold) }
.ir-analysis .ir-trend-ref-right { left:auto; right:3px }
.ir-analysis .ir-trend-delta { position:absolute; z-index:2; padding:1px 5px; border-radius:4px; background:var(--popover); color:var(--foreground); border:1px solid color-mix(in srgb,var(--ir-line) 85%,transparent); font-size:10px; font-weight:620; line-height:1.3; white-space:nowrap; pointer-events:none; transform:translate(-50%,calc(-100% - 9px)) }
.ir-analysis .ir-trend-delta[data-align=start] { transform:translate(0,calc(-100% - 9px)) }
.ir-analysis .ir-trend-delta[data-align=end] { transform:translate(-100%,calc(-100% - 9px)) }
.ir-analysis .ir-trend-delta[data-place=below] { transform:translate(-50%,10px) }
.ir-analysis .ir-trend-delta[data-place=below][data-align=start] { transform:translate(0,10px) }
.ir-analysis .ir-trend-delta[data-place=below][data-align=end] { transform:translate(-100%,10px) }
.ir-analysis .ir-usage-bars button { position:absolute; z-index:1; display:grid; place-items:center; width:clamp(12px,var(--ir-point-width),26px); height:26px; transform:translate(-50%,-50%); padding:0; border:0; border-radius:50%; background:transparent; color:var(--trace) }
.ir-usage-bars button::after { content:""; width:6px; height:6px; border-radius:50%; border:1.5px solid currentColor; background:var(--popover) }
.ir-analysis .ir-usage-bars button.ir-point-compact { color:var(--ir-reason) }
.ir-analysis .ir-usage-bars button.ir-point-compact::after { width:6.5px; height:6.5px; border-radius:1px; transform:rotate(45deg) }
.ir-analysis .ir-point-compact[data-positioned=rail] { display:flex; justify-content:center; align-items:center; gap:4px; padding:0 3px; width:max-content; min-width:min(22px,var(--ir-gap-width)); max-width:var(--ir-gap-width); height:20px; border-radius:5px }
.ir-point-compact[data-positioned=rail]::after { order:-1; flex:none }
.ir-compaction-count { font-size:10px; line-height:1; white-space:nowrap }
.ir-trend-dense .ir-compaction-count { display:none }
.ir-analysis .ir-trend-tail { grid-column:2; justify-self:end; padding:2px 4px; background:transparent; color:var(--ir-dim); font-size:10.5px }
.ir-analysis .ir-usage-bars button.ir-point-missing { color:var(--ir-dim) }
.ir-analysis .ir-usage-bars button.ir-point-missing::after { width:6px; height:6px; border-radius:1.5px; border-style:dashed }
.ir-analysis .ir-usage-bars button:is(:hover,:focus-visible) { background:color-mix(in srgb,currentColor 18%,transparent) }
.ir-analysis .ir-usage-bars button:focus-visible { outline:1.5px solid currentColor; outline-offset:0 }
.ir-analysis .ir-usage-bars button[aria-pressed=true] { z-index:2; background:color-mix(in srgb,currentColor 24%,transparent) }
.ir-analysis .ir-usage-bars button[aria-pressed=true]::after { background:currentColor }
.ir-analysis .ir-ranked { display:flex; align-items:center; flex-wrap:wrap; gap:4px; color:var(--ir-dim); font-size:11.5px }
.ir-analysis .ir-ranked button { padding:3px 7px; color:var(--foreground); font-size:11.5px }
.ir-analysis .ir-ranked button[aria-pressed=true] { color:var(--ir-accent); background:color-mix(in srgb,var(--ir-accent) 13%,var(--popover)); box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ir-accent) 45%,var(--ir-line)); font-weight:560 }
.ir-analysis .ir-inspected-request { display:grid; gap:4px; padding-inline-start:9px; border-inline-start:2px solid color-mix(in srgb,var(--ir-dialogue) 70%,var(--ir-line)) }
.ir-analysis .ir-request-heading { flex-wrap:wrap; font-size:12px }
.ir-analysis .ir-change-head { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 10px }
.ir-analysis .ir-change-delta { font-size:14px; font-weight:640; color:var(--foreground); white-space:nowrap }
.ir-analysis .ir-change-delta small { font-size:11px; font-weight:450; color:var(--ir-dim) }
.ir-analysis .ir-text-action { display:inline-flex; align-items:center; gap:4px; color:var(--ir-accent); padding:3px 0; background:transparent; font-weight:560; text-align:start }
.ir-text-action svg { width:13px; color:currentColor; transform:rotate(-90deg) }
.ir-analysis .ir-pane-footer .ir-text-action { color:var(--foreground) }
.ir-analysis .ir-pane-footer .ir-text-action svg { color:var(--ir-dim) }
.ir-analysis .ir-anatomy { display:grid; grid-template-columns:minmax(0,1fr) minmax(140px,1fr); gap:12px; align-items:center; margin-top:2px }
.ir-analysis .ir-cell-wrap { display:grid; gap:5px; min-width:0 }
.ir-analysis .ir-cell-grid { display:grid; grid-template-columns:repeat(10,minmax(0,1fr)); gap:2px; max-width:176px }
.ir-analysis .ir-cell-grid > i { display:flex; min-width:0; height:6px; border-radius:2px; overflow:hidden }
.ir-analysis .ir-cell-grid [data-segment] { background-color:var(--cell,transparent) }
.ir-analysis .ir-cell-grid i > span { flex-basis:0; min-width:1px }
.ir-analysis .ir-cell-grid [data-segment="free"] { box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ir-dim) 52%,var(--ir-line)) }
.ir-analysis .ir-cell-key { display:grid; gap:3px; margin:0; font-size:11px }
.ir-analysis .ir-cell-key>div { display:flex; align-items:center; justify-content:space-between; gap:6px; min-width:0 }
.ir-analysis .ir-cell-key dt { display:inline-flex; align-items:center; gap:5px; color:var(--ir-dim); min-width:0 }
.ir-analysis .ir-cell-key dd { margin:0; font-weight:550; color:var(--foreground); white-space:nowrap }
.ir-analysis .ir-cell-key .ir-dot-missing { box-sizing:border-box; border-width:1px }
.ir-analysis .ir-cell-key .ir-dot-zero { visibility:hidden }
.ir-analysis .ir-top-tool-list { display:grid; border-top:1px solid var(--ir-line) }
.ir-analysis .ir-top-tool-row { display:flex; align-items:center; gap:4px; min-width:0; border-bottom:1px solid var(--ir-line) }
.ir-analysis .ir-tool-evidence,.ir-analysis .ir-tool-evidence-static { display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:6px; align-items:center; flex:1; min-width:0; text-align:start; min-height:29px; padding:4px; border-radius:5px; background:transparent; font-size:11.5px }
.ir-analysis .ir-tool-evidence-static { grid-template-columns:minmax(0,1fr) auto }
.ir-analysis .ir-tool-evidence[aria-current=true] { background:color-mix(in srgb,var(--ir-accent) 10%,transparent) }
.ir-analysis .ir-tool-label { display:flex; align-items:baseline; gap:4px; min-width:0 }
.ir-analysis .ir-tool-turn { color:var(--ir-dim); font-size:11px; white-space:nowrap; flex:none }
.ir-analysis .ir-tool-label code { font:.94em var(--font-mono,ui-monospace,monospace); min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--foreground) }
.ir-analysis .ir-tool-bytes { color:var(--ir-dim); font-size:11.5px; white-space:nowrap }
.ir-analysis .ir-tool-chevron { width:12px; height:12px; color:var(--ir-dim); transform:rotate(-90deg) }
.ir-analysis .ir-tool-locate { flex:none; padding:3px 6px; font-size:11px; color:var(--ir-accent); background:transparent; white-space:nowrap }
.ir-analysis .ir-cache-selected { display:grid; gap:6px; padding:8px 10px; border-radius:8px; border:1px solid var(--ir-line); background:color-mix(in srgb,var(--background) 42%,var(--popover)) }
.ir-compaction-times { display:grid; gap:3px; list-style:none; margin:0; padding:0; max-height:11rem; overflow:auto }
.ir-compaction-times li { display:flex; justify-content:space-between; flex-wrap:wrap; gap:1px 8px; font-size:11.5px; font-variant-numeric:tabular-nums }
.ir-analysis .ir-cache-facts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; margin:0 }
.ir-analysis .ir-cache-facts>div { background:var(--ir-soft); border-radius:6px; padding:6px 8px; min-width:0 }
.ir-analysis .ir-cache-facts dt { color:var(--ir-dim); font-size:10.5px }
.ir-analysis .ir-cache-facts dd { margin:0; font-size:13.5px; font-weight:600; line-height:1.35; overflow-wrap:anywhere }
.ir-analysis .ir-cache-facts .ir-cache-rate-val { color:var(--ir-cache) }
.ir-analysis .ir-event-list { list-style:none; margin:0; padding:0; display:grid; gap:6px }
.ir-analysis .ir-event-list>li { display:grid; gap:5px; padding:8px 10px; border:1px solid var(--ir-line); border-radius:8px; font-size:12px; background:color-mix(in srgb,var(--background) 35%,var(--popover)) }
.ir-analysis .ir-event-list>li[data-selected=true] { border-color:color-mix(in srgb,var(--ir-reason) 70%,var(--ir-line)); background:color-mix(in srgb,var(--ir-reason) 8%,var(--popover)) }
.ir-analysis .ir-event-head { display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:2px 10px }
.ir-analysis .ir-bar-compare { display:grid; grid-template-columns:46px minmax(48px,1fr) 52px; gap:8px; align-items:center; font-size:11.5px }
.ir-analysis .ir-bar-compare strong { text-align:end; white-space:nowrap }
.ir-analysis .ir-sliver { display:flex; height:6px; border-radius:5px; overflow:hidden; background:var(--ir-soft) }
.ir-analysis .ir-sliver i { display:block; height:100%; border-radius:inherit }
.ir-analysis .ir-observations { display:grid; grid-template-columns:repeat(auto-fit,minmax(76px,1fr)); gap:5px }
.ir-analysis .ir-observations button { display:grid; gap:1px; padding:5px 7px; border-radius:6px; background:var(--ir-soft); text-align:start }
.ir-analysis .ir-observations small,.ir-analysis .ir-observations span { color:var(--ir-dim); font-size:10px; line-height:1.3 }
.ir-analysis .ir-observations strong { font-size:13px; font-weight:620; color:var(--foreground) }
.ir-analysis .ir-callout { border-inline-start:2px solid var(--ir-reason); padding:6px 8px; border-radius:0 6px 6px 0; background:color-mix(in srgb,var(--ir-reason) 9%,var(--popover)); font-size:11.5px; color:var(--foreground) }
.ir-analysis .ir-pane-footer { margin-top:14px; padding-top:8px; border-top:1px solid var(--ir-line) }
.ir-analysis .ir-stepper { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px }
.ir-stepper label { max-width:100% }
.ir-analysis .ir-stepper .ir-usage-filter { display:flex; align-items:center; gap:6px; flex-wrap:wrap; color:var(--ir-dim) }
.ir-analysis .ir-stepper select { color:var(--foreground) }
.ir-analysis .ir-turn-facts { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:5px 16px; margin:0; padding:8px 10px; border-radius:7px; background:var(--ir-soft) }
.ir-turn-facts div { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px }
.ir-turn-facts dt { color:var(--ir-dim); font-size:11.5px }
.ir-turn-facts dd { margin:0; font-size:12px; font-weight:600 }
.ir-analysis .ir-output-pair { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,205px),1fr)); gap:8px }
.ir-analysis .ir-output-pair figure { min-width:0; margin:0 }
.ir-analysis .ir-output-pair pre { white-space:pre-wrap; overflow-wrap:anywhere; font:11px/1.45 ui-monospace,monospace; max-height:14rem; overflow:auto; padding:8px; border-radius:6px; background:var(--ir-soft); margin:4px 0 }
@container ir-inspector (max-width:380px) {
  .ir-analysis .ir-usage-values { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .ir-analysis .ir-usage-tabs button { font-size:11px }
}
@container ir-inspector (max-width:350px) {
  .ir-analysis .ir-anatomy { grid-template-columns:1fr; gap:8px }
  .ir-analysis .ir-cell-grid { max-width:190px }
  .ir-analysis .ir-cache-facts,.ir-analysis .ir-turn-facts { grid-template-columns:1fr }
}
`;

function validTokens(n) {
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

function validNonNegInt(n) {
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function normalizeNativeUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.source !== "antigravity") return null;
  const input = validNonNegInt(raw.input);
  if (input == null) return null;
  const cached = raw.cached == null ? null : validNonNegInt(raw.cached);
  if (raw.cached != null && (cached == null || cached > input)) return null;
  const output = raw.output == null ? null : validNonNegInt(raw.output);
  if (raw.output != null && output == null) return null;
  const modelReplies = raw.modelReplies == null ? null : validNonNegInt(raw.modelReplies);
  if (raw.modelReplies != null && modelReplies == null) return null;
  const checkpoints = raw.checkpoints == null ? 0 : validNonNegInt(raw.checkpoints);
  if (checkpoints == null) return null;
  const checkpointInput = raw.checkpointInput == null ? null : validNonNegInt(raw.checkpointInput);
  if (raw.checkpointInput != null && checkpointInput == null) return null;
  const checkpointCached = raw.checkpointCached == null ? null : validNonNegInt(raw.checkpointCached);
  if (raw.checkpointCached != null && (checkpointCached == null || (checkpointInput != null && checkpointCached > checkpointInput))) return null;
  const checkpointOutput = raw.checkpointOutput == null ? null : validNonNegInt(raw.checkpointOutput);
  if (raw.checkpointOutput != null && checkpointOutput == null) return null;
  return {
    source: "antigravity",
    input,
    cached,
    output,
    windowTokens: validNonNegInt(raw.windowTokens) || null,
    modelReplies,
    checkpoints,
    checkpointInput,
    checkpointCached,
    checkpointOutput
  };
}

function formatBytes(n, lang) {
  if (n == null || !Number.isFinite(n) || n < 0) return "—";
  if (n >= 1024 * 1024) return `${Number((n / (1024 * 1024)).toFixed(1))} MB`;
  if (n >= 1024) return `${Number((n / 1024).toFixed(1))} KB`;
  return lang === "en" ? `${n.toLocaleString(lang)} B` : `${n.toLocaleString(lang)} 字节`;
}

function legendDot(document, cls, tone, text) {
  const span = element(document, "span");
  const dot = element(document, "i", `ir-dot${cls ? ` ${cls}` : ""}`);
  if (tone) dot.style.setProperty("--tone", tone);
  span.append(dot, document.createTextNode(text));
  return span;
}

function compositionGrid(document, parts, total) {
  const grid = element(document, "div", "ir-cell-grid");
  grid.setAttribute("aria-hidden", "true");
  let tokens = 0;
  const visible = parts.filter(part => part.share > 0);
  const ranges = visible.map((part, index) => {
    const start = 100 * tokens / total;
    tokens += part.share;
    const end = index === visible.length - 1 ? 100 : 100 * tokens / total;
    return { part, start, end };
  });
  // Each cell covers [i, i+1) percent. Only a category boundary needs extra DOM.
  for (let i = 0; i < 100; i++) {
    const cell = element(document, "i");
    const slices = ranges.filter(({start, end}) => start < i + 1 && end > i);
    if (slices.length > 1) cell.dataset.segment = "mixed";
    for (const {part, start, end} of slices) {
      const piece = slices.length === 1 ? cell : element(document, "span");
      piece.dataset.segment = part.key;
      if (part.color) piece.style.setProperty("--cell", part.color);
      if (piece !== cell) {
        piece.style.flexGrow = String(100 * (Math.min(end, i + 1) - Math.max(start, i)));
        cell.append(piece);
      }
    }
    grid.append(cell);
  }
  return grid;
}

export function usageUI(document, lang) {
  const l = (zh, en) => lang === "en" ? en : zh;
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const num = n => n == null ? "—" : n.toLocaleString(lang);
  const rate = n => n == null ? "—" : `${Number(n.toFixed(1))}%`;
  const note = text => el("p", "ir-note", text);
  const button = (text, run) => control(document, text, text, run);
  function section(parent, title) {
    const node = el("section");
    if (title) node.append(el("h3", "", title));
    parent.append(node);
    return node;
  }
  function figures(parent, pairs, cls = "ir-usage-values") {
    const dl = el("dl", cls);
    for (const [name, value, title, valueCls] of pairs) {
      const cell = el("div"), reading = el("dd", valueCls ?? "", value);
      if (title) reading.title = title;
      cell.append(el("dt", "", name), reading);
      dl.append(cell);
    }
    parent.append(dl);
  }
  function totals(parent, a) {
    const fields = [[l("总输入", "Total input"), a.input], [l("缓存读取", "Cache read"), a.cached],
      [l("缓存写入", "Cache write"), a.written], [l("输出", "Output"), a.output]];
    figures(parent, fields.map(([key, n]) => [key, n >= 100000 ? compact(n) : num(n), num(n)]));
    const partial = a.partial ?? 0, recovered = a.recovered ?? 0, counted = a.full + partial + recovered;
    const extras = [];
    if (partial > 0) extras.push(l(`${partial} 条部分回执`, `${partial} partial`));
    if (recovered > 0) extras.push(l(`${recovered} 条本机补算`, `${recovered} recovered locally`));
    const coverage = note(extras.length
      ? l(`已计入回执 ${counted} / ${a.calls}（含 ${extras.join("、")}） · 加权缓存命中 ${rate(a.rate)}`,
          `Counted receipts ${counted} / ${a.calls} (${extras.join(", ")}) · Weighted cache hit ${rate(a.rate)}`)
      : l(`完整回执 ${a.full} / ${a.calls} · 加权缓存命中 ${rate(a.rate)}`,
          `Complete receipts ${a.full} / ${a.calls} · Weighted cache hit ${rate(a.rate)}`));
    coverage.title = extras.length
      ? l(`按有缓存字段的 ${a.cacheCalls} 条回执的输入量加权。`, `Weighted by input across ${a.cacheCalls} receipts with cache counts.`)
      : l(`按有缓存字段的 ${a.cacheCalls} 条完整回执的输入量加权。`, `Weighted by input across ${a.cacheCalls} complete receipts with cache counts.`);
    parent.append(coverage);
  }
  function picker(parent, label, options, value, change) {
    const wrap = el("label", "ir-usage-filter", label), select = el("select");
    select.setAttribute("aria-label", label);
    for (const [id, text] of options) {
      const opt = el("option", "", text);
      opt.value = id;
      select.append(opt);
    }
    select.value = value;
    select.addEventListener("change", () => change(select.value));
    wrap.append(select);
    parent.append(wrap);
    return select;
  }
  return { l, el, num, rate, note, button, section, figures, totals, picker };
}

export function usageInspector(document, actions) {
  const { host, shadow } = shadowHost(document, "usage-analysis");
  const dialog = element(document, "section", "ir-detail ir-analysis-dialog ir-analysis");
  dialog.popover = "manual";
  dialog.translate = false;
  dialog.setAttribute("role", "dialog");
  shadow.append(element(document, "style", "", usageStyle), dialog);
  let view;
  function place() { if (view && !view.settingsCard) positionUsagePopover(dialog, view.anchor()); }
  const resize = new document.defaultView.ResizeObserver(place);
  function cssEscape(value) {
    return document.defaultView.CSS.escape(String(value));
  }
  function stopToolRead(v) {
    v?.toolRequest?.controller.abort();
    if (v) v.toolRequest = null;
  }
  function stopComposition(v) {
    v?.inputRequest?.controller.abort();
    if (v) v.inputRequest = null;
  }
  async function readComposition(v, row) {
    if (!row?.localInputKey || Object.hasOwn(row, "localComposition") || v.controller || v.inputRequest?.row === row) return;
    stopComposition(v);
    const controller = new AbortController(), data = v.data;
    const pending = { row, controller };
    v.inputRequest = pending;
    let composition = null, nativeUsage = null;
    try {
      const reply = await actions.read(v.ref, controller.signal, { compositionFor:row.id, localInputKey:row.localInputKey });
      if (reply?.compositionFor == null || reply.compositionFor === row.id) {
        composition = reply?.composition && typeof reply.composition === "object" && !Array.isArray(reply.composition)
          ? reply.composition : null;
        nativeUsage = normalizeNativeUsage(reply?.nativeUsage);
      }
    } catch { /* The T3 estimate remains available when local evidence is unavailable. */ }
    if (view !== v || v.data !== data || v.inputRequest !== pending || controller.signal.aborted || !v.valid()) return;
    v.inputRequest = null;
    row.localComposition = composition;
    row.localNativeUsage = nativeUsage;
    if (composition && v.toolRequest?.row === row) stopToolRead(v);
    if (v.tab === 1 && v.data?.rows[v.index] === row) refreshToolSections(v);
  }
  function finish(restore = true) {
    const last = view;
    view = null;
    last?.listeners.abort();
    last?.controller?.abort();
    last?.outputRequest?.abort();
    stopComposition(last);
    stopToolRead(last);
    resize.disconnect();
    if (dialog.matches(":popover-open")) dialog.hidePopover();
    dialog.replaceChildren();
    host.remove();
    last?.restoreSettings?.();
    if (restore && last?.valid()) last.back();
  }
  async function load(v, history = v.history) {
    const previous = v.data?.rows[v.index]?.id;
    v.controller?.abort();
    v.outputRequest?.abort();
    stopComposition(v);
    stopToolRead(v);
    v.outputRequest = null;
    v.output = null;
    v.selectedGroup = null;
    const work = new AbortController();
    v.controller = work;
    v.error = false;
    render();
    try {
      const data = await actions.read(v.ref, work.signal, { history, scope: v.scope, visuals: true });
      if (view !== v || work.signal.aborted) return;
      if (!v.data && v.fromStats && !data.rows.length && data.events.length) v.tab = 2;
      v.data = data;
      v.toolQueue = new Map();
      for (const item of data.pendingToolOutputs ?? []) v.toolQueue.set(item.id, { item, ranked:true });
      for (const item of data.earlierPendingToolOutputs ?? []) {
        if (!v.toolQueue.has(item.id)) v.toolQueue.set(item.id, { item, ranked:false });
      }
      v.startedInputs = new Set();
      v.rankingStarted = false;
      v.history = history;
      const kept = (!v.fromStats || v.picked) && data.rows.find(r => r.id === previous);
      v.index = Math.max(0, data.rows.findIndex(r => r.id === (kept?.id ?? data.selectedId)));
    } catch {
      if (view !== v || work.signal.aborted) return;
      v.error = true;
    }
    v.controller = null;
    if (!v.valid()) { finish(false); return; }
    render();
  }
  async function loadOutput(v, row) {
    v.outputRequest?.abort();
    const request = new AbortController();
    v.outputRequest = request;
    v.output = { id: row.id };
    render("output");
    try {
      const result = await actions.read(v.ref, request.signal, { history: true, outputFor: row.id });
      if (!request.signal.aborted) v.output = { id: row.id, data: result.evidence };
    } catch {
      if (!request.signal.aborted) v.output = { id: row.id, failed: true };
    }
    if (view !== v || request.signal.aborted) return;
    v.outputRequest = null;
    if (v.valid()) render("output");
  }
  function toolQueueFor(v, row) {
    const entries = [...v.toolQueue.values()].filter(({item, ranked}) => row ? toolMatchesRowInput(row, item) : ranked);
    const unread = entries.filter(entry => !entry.failed);
    return { entries: unread.length ? unread : entries, retry:entries.length > 0 && !unread.length };
  }
  function refreshToolSections(v) {
    v.refreshNativeUsage?.();
    v.refreshComposition?.();
    v.refreshRanking?.();
    place();
  }
  async function loadToolSizes(v, row, firstBatchOnly = false) {
    if (view !== v || v.tab !== 1 || v.controller || v.toolRequest || !v.valid() || (row && row !== v.data.rows[v.index])) return;
    const queue = toolQueueFor(v, row).entries;
    const entries = firstBatchOnly ? queue.slice(0, toolSizeBatch) : queue;
    if (!entries.length) return;
    const request = { controller:new AbortController(), row }, data = v.data;
    v.toolRequest = request;
    if (row) v.startedInputs.add(row.id);
    else v.rankingStarted = true;
    refreshToolSections(v);
    let offset = 0;
    try {
      while (offset < entries.length) {
        const batch = entries.slice(offset, offset + toolSizeBatch);
        const result = await actions.read(v.ref, request.controller.signal, { toolItems:batch.map(entry => entry.item) });
        if (request.controller.signal.aborted || !v.valid() || data !== v.data) return;
        const sizes = new Map(result.sizes.map(item => [item.id, item]));
        const failed = new Set(result.failed);
        for (const entry of batch) {
          const { item, ranked } = entry;
          const measured = sizes.get(item.id);
          if (failed.has(item.id)) { entry.failed = true; continue; }
          v.toolQueue.delete(item.id);
          if (!measured) continue;
          includeReadToolOutput(data.rows, item, measured.characters, measured);
          if (ranked) {
            data.topToolCoverage.measured++;
            if (measured.bytes > 0) data.topTools.push({ ...item, label:measured.label, bytes:measured.bytes });
          }
        }
        offset += batch.length;
        data.topTools.sort((a,b) => b.bytes - a.bytes);
        data.topTools.length = Math.min(3, data.topTools.length);
        data.topToolsPartial = data.cropped || data.deferred || data.topToolCoverage.measured < data.topToolCoverage.total;
        if (offset < entries.length) refreshToolSections(v);
      }
    } catch {
      if (!request.controller.signal.aborted) {
        for (const entry of entries.slice(offset, offset + toolSizeBatch)) entry.failed = true;
      }
    } finally {
      if (v.toolRequest === request) {
        v.toolRequest = null;
        if (view === v && v.valid()) refreshToolSections(v);
      }
    }
  }
  function render(focus) {
    const v = view;
    if (!v) return;
    const { l, el, num, rate, note, button, section, figures, totals, picker } = usageUI(document, actions.lang());
    v.lang = actions.lang();
    const data = v.data;
    if (v.inputRequest && (v.tab !== 1 || v.inputRequest.row !== data?.rows[v.index])) stopComposition(v);
    if (v.toolRequest?.row && v.toolRequest.row !== data?.rows[v.index]) stopToolRead(v);
    v.refreshNativeUsage = null;
    v.refreshComposition = null;
    v.refreshRanking = null;
    const head = el("header", "ir-pane-head"), heading = el("div", "ir-heading-line");
    const back = button(v.fromStats ? l("返回用量统计", "Back to usage statistics") : l("返回用量明细", "Back to usage details"), () => finish());
    const backIcon = icon(document, "chevron");
    backIcon.style.transform = "rotate(90deg)";
    back.classList.add("ir-icon-action");
    back.replaceChildren(backIcon);
    heading.append(back, el("h2", "", l("会话分析", "Session analysis")));
    head.append(heading, el("p", "ir-session-title", [v.title || data?.title || l("当前会话", "Current session"), v.project].filter(Boolean).join(" · ")));
    if (v.scope) {
      const { from, to, model } = v.scope;
      const dates = !from ? l("全部日期", "All dates") : from === to ? from : `${from} — ${to}`;
      const name = model === "?" ? l("未知或多个模型", "Unknown or mixed") : model || l("全部模型", "All models");
      head.append(note(`${l("所选范围（本地日期）", "Selection (local dates)")} · ${dates} · ${name}`));
    }
    dialog.setAttribute("aria-label", l("会话分析", "Session analysis"));
    dialog.replaceChildren(head);
    if (!data) {
      const status = note(v.error ? l("无法读取此环境的会话用量。", "Session usage is unavailable in this environment.") : l("正在读取会话用量…", "Reading session usage…"));
      status.setAttribute("role", "status");
      dialog.append(status);
      if (v.error) dialog.append(button(l("重试", "Retry"), () => load(v)));
      place();
      back.focus({ preventScroll: true });
      return;
    }
    const current = data.current, rows = data.rows, row = rows[v.index];
    const autoThreshold = Number.isFinite(current?.autoCompactThreshold) && current.autoCompactThreshold > 0 && current.autoCompactThreshold <= 100
      ? current.autoCompactThreshold : null;
    const meta = el("div", "ir-pane-meta");
    const latestModel = rows.at(-1)?.model;
    if (latestModel && !v.scope) meta.append(note(latestModel));
    const counts = note(l(`${data.scopeTotals.calls} 个模型回合 · ${data.eventCount} 次压缩`, `${data.scopeTotals.calls} model turns · ${data.eventCount} compactions`));
    counts.title = l("T3 按模型回合汇总用量。一次回合内可以多次调用模型。", "T3 reports usage per model turn. A turn can contain multiple model calls.");
    meta.append(counts);
    head.append(meta);
    const tabNames = [l("概览", "Overview"), l("回合与工具", "Turns & tools"), l("缓存与压缩", "Cache & compaction")];
    const bar = el("div", "ir-usage-tabs");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", l("会话分析视图", "Session analysis views"));
    function closeOutput() { v.outputRequest?.abort(); v.outputRequest = null; v.output = null; }
    tabNames.forEach((name, index) => {
      const item = button(name, () => {
        closeOutput();
        if (index !== 1) stopToolRead(v);
        if (index !== 2) v.selectedGroup = null;
        v.tab = index;
        render("tab");
      });
      item.setAttribute("aria-pressed", String(v.tab === index));
      bar.append(item);
    });
    dialog.append(bar);
    if (v.controller) {
      const status = note(l("正在读取会话用量…", "Reading session usage…"));
      status.setAttribute("role", "status");
      dialog.append(status, button(l("取消读取", "Cancel reading"), () => { v.controller.abort(); v.controller = null; render(); }));
    } else {
      if (v.error) dialog.append(note(l("此次读取失败，仍显示上次读到的用量。", "Read failed. Showing the last available usage.")));
      if (data.cropped || (data.deferred && !v.history)) {
        const history = el("div", "ir-usage-controls");
        history.append(note(v.history ? l("宿主返回的历史仍缺少早期回合。", "Earlier turns are still missing from the returned history.") :
          data.cropped ? l("当前显示近期快照，早期回合可能未计入。", "Recent snapshot. Earlier turns may be missing.") :
          l("近期快照省略了部分工具记录。", "Some tool records were omitted from the recent snapshot.")));
        if (!v.history) history.append(button(l("加载完整历史", "Load full history"), () => load(v, true)));
        dialog.append(history);
      }
    }
    if (rows.length < data.scopeTotals.calls || data.events.length < data.eventCount) {
      dialog.append(note(l(`明细显示 ${rows.length} / ${data.scopeTotals.calls} 个模型回合、${data.events.length} / ${data.eventCount} 次压缩。累计包含所有已读取记录。`,
        `Details show ${rows.length} / ${data.scopeTotals.calls} model turns and ${data.events.length} / ${data.eventCount} compactions. Totals include all records read.`)));
    }
    if (data.missingRuns) dialog.append(note(l(`另有 ${data.missingRuns} 轮已开始，但缺少对应的模型回合记录。`, `${data.missingRuns} additional runs have started but have no associated model turns.`)));

    const labels = [l("窗口占用", "Window used"), l("输入", "Input"), l("缓存读取", "Cache read"), l("缓存写入", "Cache write"), l("输出", "Output")];
    const turnLabel = r => r.run == null ? l(`模型回合 ${num(r.turn)}`, `Model turn ${num(r.turn)}`) :
      l(`第 ${num(r.run)} 轮 · 模型回合 ${num(r.turn)}`, `Run ${num(r.run)} · Model turn ${num(r.turn)}`);
    const short = n => n == null ? "—" : compact(n);
    const when = ms => ms == null ? "—" : new Date(ms).toLocaleString(v.lang);
    const signed = delta => `${delta > 0 ? "+" : ""}${num(delta)} tokens`;
    const signedCompact = delta => delta == null ? "—" : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${compact(Math.abs(delta))}`;
    const requestSeries = rows.some(r => r.lastInput > 0 && r.lastCached != null);
    const cacheFields = r => requestSeries ? [r?.lastCached, r?.lastInput] : [r?.cached, r?.input];
    const hitOf = r => {
      const [cached, input] = cacheFields(r);
      return cached != null && input > 0 ? 100 * cached / input : null;
    };

    function inspectRow(r) {
      closeOutput();
      v.index = rows.indexOf(r);
      v.picked = true;
      v.selectedGroup = null;
      v.tab = 1;
      render("picker");
    }
    function selectRowInOverview(r) {
      closeOutput();
      v.index = rows.indexOf(r);
      v.picked = true;
      v.selectedGroup = null;
      render({ kind: "ranked", id: r.id });
    }
    function selectRowInCache(r) {
      closeOutput();
      v.index = rows.indexOf(r);
      v.picked = true;
      v.selectedGroup = null;
      render({ kind: "point", id: r.id });
    }
    function selectCompactions(group) {
      closeOutput();
      v.selectedGroup = v.selectedGroup?.key === group.key ? null : group;
      render({ kind: "point", id: group.key });
    }

    function compactionDetails(group) {
      const { left, right, entries } = group, count = entries.length;
      const card = el("div", "ir-cache-selected");
      card.dataset.selectedKind = "compaction";
      const range = right ? `#${left.turn} → #${right.turn}` : l(`第 ${left.turn} 回合之后`, `After turn ${left.turn}`);
      const head = el("div", "ir-request-heading");
      head.append(el("strong", "", l(`${count} 次压缩`, `${count} compaction${count === 1 ? "" : "s"}`)), note(range));
      const times = el("ol", "ir-compaction-times");
      const hasCounts = entries.some(({ event }) => event.before != null || event.after != null);
      for (const { event } of entries) {
        const item = el("li"), time = el("time", "", when(event.at));
        time.dateTime = new Date(event.at).toISOString();
        item.append(time);
        const values = [];
        if (event.before != null) values.push(l(`压缩前 ${num(event.before)}`, `Before ${num(event.before)}`));
        if (event.after != null) values.push(l(`压缩后 ${num(event.after)}`, `After ${num(event.after)}`));
        if (values.length) item.append(note(`${values.join(" → ")} tokens`));
        else if (hasCounts) item.append(note(l("仅记录时间", "Time only")));
        times.append(item);
      }
      card.append(head, times);
      if (!hasCounts) card.append(note(l("T3 未提供压缩前后的 token 数。", "T3 did not report before or after token counts.")));
      if (count === 1) {
        const { event, index } = entries[0], adj = adjacentCacheTurns(event, index);
        if (adj && hitOf(adj.prior) != null && hitOf(adj.firstAfter) != null) {
          card.append(note(l(`相邻模型回合缓存命中 ${rate(hitOf(adj.prior))} → ${rate(hitOf(adj.firstAfter))}`,
            `Adjacent model turn cache hit ${rate(hitOf(adj.prior))} → ${rate(hitOf(adj.firstAfter))}`)));
        }
      }
      return card;
    }

    function adjacentCacheTurns(event, eventIndex) {
      if (v.scope || rows.length !== data.scopeTotals.calls || event.stream == null || event.at == null) return null;
      const nearby = rows.filter(r => r.stream === event.stream && r.at != null).sort((a, b) => a.at - b.at);
      const prior = nearby.findLast(r => r.at < event.at);
      const nextEvent = data.events.slice(eventIndex + 1).find(e => e.stream === event.stream && e.at != null && e.at > event.at);
      const afterList = nearby.filter(r => r.at > event.at && (!nextEvent || r.at < nextEvent.at));
      const firstAfter = afterList[0] ?? null;
      const latestAfter = afterList.length > 1 ? afterList.at(-1) : null;
      return { prior, firstAfter, latestAfter };
    }

    // Both views measure the same T3 items. A single queue preserves completed
    // measurements when the user changes turn, stops a read, or opens the ranking.
    function outputReadControl(parent, row) {
      const { entries, retry } = toolQueueFor(v, row);
      const reading = v.toolRequest && v.toolRequest.row === row;
      if (!entries.length && !reading) return;
      const started = row ? v.startedInputs.has(row.id) : v.rankingStarted;
      const name = reading ? l("停止读取", "Stop reading") : retry ? l("重试读取工具输出", "Retry tool outputs") :
        started ? l("继续读取工具输出", "Resume reading outputs") :
        row ? l("补读本次请求的工具输出", "Read tool outputs for this request") : l("读取工具输出", "Read tool outputs");
      const read = button(name, () => {
        if (reading) {
          stopToolRead(v);
          v.autoToolsPaused = true;
          refreshToolSections(v);
        }
        else void loadToolSizes(v, row);
      });
      read.disabled = Boolean(v.controller || (v.toolRequest && !reading));
      read.classList.add("ir-text-action");
      if (row) read.dataset.inputRead = "";
      else read.dataset.rankingFocus = "load";
      parent.append(read);
      const auto = row ? !row.localInputKey || Object.hasOwn(row, "localComposition") : entries.length <= toolSizeBatch;
      if (auto && !v.autoToolsPaused && !started && !retry && !read.disabled && !reading) {
        queueMicrotask(() => { if (read.isConnected) void loadToolSizes(v, row, true); });
      }
    }

    function renderNativeUsage(parent, r, previous) {
      const nativeUsage = r.localNativeUsage ?? normalizeNativeUsage(r.nativeUsage);
      const hadFocus = previous?.contains(shadow.activeElement);
      let next = null;
      if (nativeUsage) {
        next = el("section", "ir-native-usage");
        next.dataset.source = nativeUsage.source;
        const head = el("div", "ir-heading-line");
        head.append(el("h3", "", l("最后一次模型回复", "Last model reply")));
        const tag = nativeUsage.modelReplies > 0
          ? l(`Antigravity 原生 · 共 ${num(nativeUsage.modelReplies)} 次回复`,
              `Antigravity native · ${num(nativeUsage.modelReplies)} ${nativeUsage.modelReplies === 1 ? "reply" : "replies"}`)
          : l("Antigravity 原生", "Antigravity native");
        head.append(note(tag));
        next.append(head);

        const nativeHit = nativeUsage.cached != null && nativeUsage.input > 0
          ? 100 * nativeUsage.cached / nativeUsage.input : null;
        const cachedTitle = nativeUsage.cached == null
          ? l("未记录缓存读取量", "Cache read count unavailable")
          : nativeHit != null
          ? l(`占本次回复输入的 ${rate(nativeHit)}（输入已包含缓存读取）`, `${rate(nativeHit)} of reply input (included in input)`)
          : l("本次回复输入已包含缓存读取", "Included in reply input");
        figures(next, [
          [l("回复输入", "Reply input"), num(nativeUsage.input), l(`总输入 ${num(nativeUsage.input)} tokens（含缓存读取）`, `Total input ${num(nativeUsage.input)} tokens (includes cache read)`)],
          [l("其中缓存读取", "Cache read (included)"), num(nativeUsage.cached), cachedTitle],
          [l("回复输出", "Reply output"), num(nativeUsage.output), nativeUsage.output != null ? `${num(nativeUsage.output)} tokens` : ""],
          [l("回复缓存命中", "Reply cache hit"), rate(nativeHit), nativeHit != null ? `${num(nativeUsage.cached)} / ${num(nativeUsage.input)} tokens` : ""]
        ], "ir-turn-facts");

        next.append(note(l(
          "来自 Antigravity 本机记录，仅统计本回合最后一次模型回复（输入含缓存读取），与上方回合累计分开展示。",
          "From local Antigravity records for the last model reply only (input includes cache read), shown separately from the turn totals above."
        )));

        if (nativeUsage.checkpoints > 0) {
          const cpParts = [];
          if (nativeUsage.checkpointInput != null && nativeUsage.checkpointCached != null) {
            cpParts.push(l(
              `累计输入 ${num(nativeUsage.checkpointInput)}（其中缓存读取 ${num(nativeUsage.checkpointCached)}）`,
              `total input ${num(nativeUsage.checkpointInput)} (cache read ${num(nativeUsage.checkpointCached)})`
            ));
          } else if (nativeUsage.checkpointInput != null) {
            cpParts.push(l(`累计输入 ${num(nativeUsage.checkpointInput)}`, `total input ${num(nativeUsage.checkpointInput)}`));
          } else if (nativeUsage.checkpointCached != null) {
            cpParts.push(l(`缓存读取 ${num(nativeUsage.checkpointCached)}`, `cache read ${num(nativeUsage.checkpointCached)}`));
          }
          if (nativeUsage.checkpointOutput != null) {
            cpParts.push(l(`累计输出 ${num(nativeUsage.checkpointOutput)}`, `output ${num(nativeUsage.checkpointOutput)}`));
          }
          const cpNote = note(cpParts.length
            ? l(`本回合包含 ${num(nativeUsage.checkpoints)} 个检查点，检查点${cpParts.join("，")} tokens。`,
                `This turn includes ${num(nativeUsage.checkpoints)} checkpoint${nativeUsage.checkpoints === 1 ? "" : "s"}: checkpoint ${cpParts.join(", ")} tokens.`)
            : l(`本回合包含 ${num(nativeUsage.checkpoints)} 个检查点。`,
                `This turn includes ${num(nativeUsage.checkpoints)} checkpoint${nativeUsage.checkpoints === 1 ? "" : "s"}.`));
          cpNote.classList.add("ir-native-checkpoints");
          cpNote.dataset.checkpoints = String(nativeUsage.checkpoints);
          next.append(cpNote);
        }
      }

      if (previous?.isConnected) {
        if (next) previous.replaceWith(next);
        else previous.remove();
      } else if (next) {
        const compNode = parent.querySelector(".ir-composition");
        if (compNode) compNode.before(next);
        else parent.append(next);
      }

      v.refreshNativeUsage = () => {
        if (next?.isConnected) renderNativeUsage(parent, r, next);
        else if (parent.isConnected && v.tab === 1 && v.data?.rows[v.index] === r) renderNativeUsage(parent, r, null);
      };

      if (hadFocus && next) {
        next.tabIndex = -1;
        next.focus({ preventScroll: true });
      }
    }

    function renderComposition(parent, r, previous) {
      const compSec = el("section", "ir-composition");
      const hadFocus = previous?.contains(shadow.activeElement);
      if (previous) previous.replaceWith(compSec);
      else parent.append(compSec);
      v.refreshComposition = () => { if (compSec.isConnected) renderComposition(parent, r, compSec); };
      const compHead = el("div", "ir-heading-line");
      compHead.append(el("h3", "", l("本次请求的输入构成", "Request input composition")));
      const rowCap = Number.isFinite(r.max) && r.max > 0 ? r.max : null;
      const fallbackCap = !rowCap && Number.isFinite(current?.max) && current.max > 0 &&
        rows.every(item => !item.max || item.max === current.max) &&
        (!r.model || !rows.at(-1)?.model || r.model === rows.at(-1).model)
        ? current.max : null;
      const nativeUsage = r.localNativeUsage ?? normalizeNativeUsage(r.nativeUsage);
      const cap = rowCap ?? nativeUsage?.windowTokens ?? fallbackCap;
      const comp = r.localComposition ?? ((!nativeUsage || nativeUsage.input === r.lastInput) ? r.composition : null);
      const detailed = comp?.source === "magpie" || comp?.source === "codex";
      const agyComp = comp?.source === "antigravity";
      const nativeInput = validTokens(nativeUsage?.input);
      const t3Input = validTokens(r.lastInput);
      const compInput = agyComp ? (nativeInput ?? t3Input) : (t3Input ?? nativeInput);
      const inputFromNative = compInput != null && (agyComp ? nativeInput != null : t3Input == null);
      const readingLocal = v.inputRequest?.row === r;

      if (compInput == null) {
        compSec.dataset.mode = "degraded";
        compSec.dataset.source = "t3";
        if (readingLocal) compSec.dataset.loading = "true";
        compSec.append(compHead, note(r.input != null
          ? l(`T3 记录了本回合累计输入 ${num(r.input)} tokens，未单列最后一次请求的输入量。`,
            `T3 recorded ${num(r.input)} input tokens across this turn. The last request’s input count is unavailable.`)
          : l("T3 未提供本次请求的输入量。", "T3 did not report input for this request.")));
        if (readingLocal) {
          compSec.append(note(l("正在读取本机原生记录…", "Reading local native records…")));
        }
        return;
      }

      compSec.dataset.source = detailed ? comp.source : (agyComp || inputFromNative) ? "antigravity" : "t3";
      function finishComposition() {
        if (!detailed && !agyComp && compInput > 0) outputReadControl(compSec, r);
        if (hadFocus) {
          compSec.tabIndex = -1;
          (compSec.querySelector("[data-input-read]:enabled") ?? compSec).focus({preventScroll:true});
        }
      }
      const sys = validTokens(comp?.system);
      const fields = [
        ["system", detailed || agyComp ? l("系统提示", "System prompt") : l("系统与规则", "System & rules"), "--ir-system", sys],
        ["definitions", l("工具定义", "Tool definitions"), "--ir-definitions", validTokens(comp?.definitions)],
        ["skills", l("技能清单", "Skill list"), "--ir-skills", validTokens(comp?.skills)],
        ["memory", agyComp ? l("规则与指令", "Rules & instructions") : l("记忆与指令文件", "Memory & instructions"), "--ir-memory", validTokens(comp?.memory)],
        ["agents", l("子 Agent 说明", "Subagent descriptions"), "--ir-agents", validTokens(comp?.agents)],
        ["dialogue", detailed || agyComp ? l("对话与工具调用", "Dialogue & tool calls") : l("对话", "Dialogue"), "--ir-dialogue", validTokens(comp?.dialogue)],
        ["files", detailed ? l("文件与图像", "Files & images") : l("文件读取", "File reads"), "--ir-files", validTokens(comp?.files)],
        ["tool", detailed || agyComp || comp?.files > 0 ? l("其他工具输出", "Other tool output") : l("工具输出", "Tool output"), "--ir-tools", validTokens(comp?.tool)]
      ];
      const attributedSum = fields.reduce((sum, field) => sum + (field[3] ?? 0), 0);
      const hasAttributed = attributedSum > 0;
      const withinWindow = cap != null && compInput <= cap;

      if (compInput === 0 && cap == null) {
        compSec.dataset.mode = "degraded";
        compHead.append(note("0 tokens"));
        compSec.append(compHead, note(inputFromNative
          ? l("Antigravity 本机记录显示最后一次模型回复输入为 0 tokens，且缺少模型窗口容量。",
            "Local Antigravity records reported 0 input tokens for the last model reply, and window capacity is unavailable.")
          : l("该模型回合输入为 0 tokens，且缺少模型窗口容量。", "Input is 0 tokens and window capacity is unavailable.")));
        return;
      }
      if (!hasAttributed && !withinWindow) {
        compSec.dataset.mode = "degraded";
        compHead.append(note(cap ? `${short(compInput)} / ${short(cap)} tokens` : `${short(compInput)} tokens`));
        compSec.append(compHead, note(cap
          ? (inputFromNative
            ? l(`最后一次模型回复输入 ${short(compInput)} 超过单次窗口容量 ${short(cap)}，且缺少来源归类正文。`,
              `Last model reply input ${short(compInput)} exceeds window capacity ${short(cap)}, and source breakdown is unavailable.`)
            : l(`本回合输入 ${short(compInput)} 超过单次窗口容量 ${short(cap)}，且缺少来源归类正文。`,
              `Turn input ${short(compInput)} exceeds window capacity ${short(cap)}, and source breakdown is unavailable.`))
          : (inputFromNative
            ? l("已从 Antigravity 本机记录取得输入总量，但缺少模型窗口容量与输入来源明细，暂无法绘制百格构成。",
              "Input total read from local Antigravity records, but window capacity and source breakdown are unavailable.")
            : l("已取得输入总量，但缺少模型窗口容量与输入来源明细，暂无法绘制百格构成。",
              "Input total recorded, but window capacity and source breakdown are unavailable."))));
        finishComposition();
        return;
      }

      const basis = withinWindow ? "window" : "input";
      const denom = withinWindow ? cap : compInput;
      compSec.dataset.mode = hasAttributed ? "attributed" : "uncategorized";
      compSec.dataset.basis = basis;

      const summaryNote = withinWindow
        ? note(`${short(compInput)} / ${short(cap)} tokens`)
        : note(cap ? `${short(compInput)} tokens · ${l("单次窗口", "Window")} ${short(cap)}` : `${short(compInput)} tokens`);
      summaryNote.title = cap
        ? `${num(compInput)} / ${num(cap)} tokens`
        : `${num(compInput)} tokens`;
      compHead.append(summaryNote);
      compSec.append(compHead);

      const parts = [];
      if (hasAttributed) {
        const otherAmount = Math.max(0, compInput - attributedSum);
        const rawSum = attributedSum + otherAmount;
        const shareOf = amount => rawSum > 0 ? amount * (compInput / rawSum) : 0;
        for (const [key, name, tone, amount] of fields) {
          if (amount != null) {
            parts.push({ key, name, color:`var(${tone})`, amount, share: shareOf(amount), estimate: true });
          }
        }
        if (otherAmount > 0) {
          parts.push({ key: "other", name: l("未归类输入", "Uncategorized"), color: "var(--ir-other)", amount: otherAmount, share: shareOf(otherAmount), estimate: true });
        }
      } else if (compInput > 0) {
        parts.push({ key: "other", name: l("未归类输入", "Uncategorized input"), color: "var(--ir-other)", amount: compInput, share: compInput, estimate: false });
      }
      if (withinWindow) {
        const free = Math.max(0, cap - compInput);
        parts.push({ key: "free", name: l("模型窗口余量", "Window headroom"), color: "", amount: free, share: free, estimate: false, free: true });
      }

      const anatomy = el("div", "ir-anatomy");
      const gridWrap = el("div", "ir-cell-wrap");
      const cellCaption = note(withinWindow
        ? l("每格约占模型窗口的 1%", "Each cell ≈ 1% of context window")
        : l("每格约占本次请求输入的 1%", "Each cell ≈ 1% of request input"));
      cellCaption.title = l("同一格内按占比分色。极小的非零占比至少显示 1 像素。", "Colors can share a cell. Very small positive shares use at least one pixel.");
      gridWrap.append(compositionGrid(document, parts, denom), cellCaption);

      const keyList = el("dl", "ir-cell-key");
      if (sys == null && compInput > 0 && !detailed && !agyComp && !inputFromNative) {
        const unknown = el("div"), label = el("dt");
        unknown.title = l("T3 未提供单独的系统输入用量。", "T3 did not report a separate system input count.");
        const missing = el("dd", "ir-note", "—");
        missing.setAttribute("aria-label", unknown.title);
        label.append(el("i", "ir-dot ir-dot-missing"), document.createTextNode(l("系统与规则", "System & rules")));
        unknown.append(label, missing);
        keyList.append(unknown);
      }
      for (const part of parts) {
        const item = el("div");
        const dt = el("dt");
        const dot = el("i", `ir-dot${part.free ? " ir-dot-free" : ""}`);
        if (part.share <= 0) dot.classList.add("ir-dot-zero");
        else if (part.color) dot.style.setProperty("--tone", part.color);
        dt.append(dot, document.createTextNode(part.name));
        const dd = el("dd", "", `${part.estimate ? "≈ " : ""}${short(part.amount)}`);
        const percent = 100 * part.share / denom;
        const sharePct = percent > 0 && percent < .1 ? "<0.1%" : rate(percent);
        dd.title = `${part.estimate ? "≈ " : ""}${num(part.amount)} tokens (${sharePct})`;
        item.append(dt, dd);
        keyList.append(item);
      }

      anatomy.append(gridWrap, keyList);
      compSec.append(anatomy);
      const explanation = compInput === 0
        ? (inputFromNative
          ? l("Antigravity 本机记录显示最后一次模型回复输入为 0 tokens。",
              "Local Antigravity records reported zero input tokens for the last model reply.")
          : l("T3 回执记录本次请求输入为 0 tokens。", "T3 reported zero input tokens for this request."))
        : comp?.source === "magpie"
        ? l("总量来自 T3 回执。各类按 Magpie 记录的同一次请求估算，并按实测输入总量校准。",
            "The total comes from T3. Categories are estimated from the matching Magpie request and scaled to its measured input.")
        : comp?.source === "codex"
        ? l("总量来自 T3 回执。各类按 Codex 本机记录中可归属的输入估算，余下列为未归类。",
            "The total comes from T3. Categories are estimated from identifiable input in the local Codex record. The remainder is uncategorized.")
        : agyComp && hasAttributed
        ? l("输入总量来自最后一次请求的回执。各类按 Antigravity 原生 token 估算显示，合计超过实测输入时按比例缩减，余下列为未归类。",
            "Total input comes from the last request’s receipt. Categories use Antigravity’s native token estimates, scaled down if they exceed measured input. The remainder is uncategorized.")
        : inputFromNative && !hasAttributed
        ? l("总量来自 Antigravity 本机记录。现有记录暂无法按来源拆分正文，已全部列为未归类。",
            "The total comes from local Antigravity records. Source categories are unavailable, so all input is shown as uncategorized.")
        : r.inputBoundary?.compactedDuringTurn
        ? r.inputBoundary.status === "unavailable"
          ? l("本回合发生过压缩。T3 记录了输入总量，但无法定位最后一次请求的起点。",
              "This turn included a compaction. T3 recorded the input total, but the last request’s boundary is unclear.")
          : l("总量来自 T3 回执。按最近一次压缩后、最终回答开始前能定位的对话和工具输出估算，余下列为未归类。",
              "The total comes from T3. Estimates use identifiable dialogue and tool outputs after the last compaction and before the final answer.")
        : hasAttributed
        ? l("总量来自 T3 最后一次请求的回执。对话和工具输出按可定位到该请求前的正文估算，余下列为未归类。",
            "The total is from T3’s last request. Estimates use dialogue and tool output identifiable before that request. The remainder is uncategorized.")
        : l("T3 记录了输入总量。现有记录还无法确定哪些正文进入了这次请求。",
            "T3 recorded the input total. The available records do not identify which content went into this request.");
      compSec.append(note(explanation));
      finishComposition();
    }

    function renderTopTools(parent, previous) {
      if (!Array.isArray(data.topTools)) return;
      const sec = el("section", "ir-top-tools");
      const active = shadow.activeElement;
      const focusKey = previous?.contains(active) ? active.dataset.rankingFocus : null;
      if (previous) previous.replaceWith(sec);
      else parent.append(sec);
      v.refreshRanking = () => { if (sec.isConnected) renderTopTools(parent, sec); };
      sec.dataset.partial = String(Boolean(data.topToolsPartial));
      const topHead = el("div", "ir-heading-line");
      const coverage = data.topToolCoverage;
      topHead.append(
        el("h3", "", v.scope ? l("所选范围中输出最大的工具调用", "Largest tool outputs in selection") : l("整个会话中输出最大的工具调用", "Largest tool outputs in session")),
        note(coverage?.total ? l(`已测 ${num(coverage.measured)} / ${num(coverage.total)} 条 · 字节`, `Measured ${num(coverage.measured)} / ${num(coverage.total)} · bytes`) : l("可见输出 · 字节", "Visible output · bytes"))
      );
      sec.append(topHead);
      outputReadControl(topHead);

      const list = el("div", "ir-top-tool-list");
      for (const item of data.topTools) {
        const rowEl = el("div", "ir-top-tool-row");
        const targetIndex = item.turnId ? rows.findIndex(r => r.id === item.turnId) : -1;
        const chatTarget = item.runId ? v.locate?.(item.runId) : null;
        const prefix = item.turn != null
          ? l(`第 ${num(item.turn)} 回合`, `Turn ${num(item.turn)}`)
          : item.run != null ? l(`第 ${num(item.run)} 轮`, `Run ${num(item.run)}`) : "";
        const byteText = formatBytes(item.bytes, v.lang);
        const exactBytes = item.bytes != null ? l(`可见输出 ${num(item.bytes)} 字节`, `Visible output: ${num(item.bytes)} bytes`) : "";

        const labelWrap = el("span", "ir-tool-label");
        if (prefix) labelWrap.append(el("span", "ir-tool-turn", `${prefix} ·`));
        labelWrap.append(el("code", "", item.label || l("工具调用", "Tool call")));
        const bytesSpan = el("span", "ir-tool-bytes", byteText);
        if (exactBytes) bytesSpan.title = exactBytes;

        if (targetIndex >= 0 || chatTarget) {
          const actionText = targetIndex >= 0
            ? l(`查看 ${prefix || item.label}，${exactBytes}`, `Inspect ${prefix || item.label}, ${exactBytes}`)
            : l(`在会话中查看 ${prefix || item.label}，${exactBytes}`, `Show ${prefix || item.label} in chat, ${exactBytes}`);
          const btn = control(document, "", actionText, () => {
            if (targetIndex >= 0) {
              closeOutput();
              v.index = targetIndex;
              v.picked = true;
              render("picker");
            } else {
              const target = v.valid() && v.locate?.(item.runId);
              if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
            }
          });
          btn.className = "ir-tool-evidence";
          btn.dataset.rankingFocus = `tool-${item.id ?? item.turnId + item.label}`;
          if (item.turnId) btn.dataset.topToolTurn = item.turnId;
          if (item.bytes != null) btn.dataset.topToolBytes = String(item.bytes);
          if (targetIndex >= 0 && targetIndex === v.index) btn.setAttribute("aria-current", "true");
          const chev = icon(document, "chevron");
          chev.classList.add("ir-tool-chevron");
          btn.replaceChildren(labelWrap, bytesSpan, chev);
          rowEl.append(btn);
          if (targetIndex >= 0 && chatTarget) {
            const locateBtn = button(l("在会话中查看", "In chat"), () => {
              const target = v.valid() && v.locate?.(item.runId);
              if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
            });
            locateBtn.className = "ir-tool-locate";
            locateBtn.dataset.rankingFocus = `chat-${btn.dataset.rankingFocus}`;
            locateBtn.dataset.topToolLocate = item.runId;
            locateBtn.setAttribute("aria-label", l(`在会话中查看 ${prefix || item.label}`, `Show ${prefix || item.label} in chat`));
            rowEl.append(locateBtn);
          }
        } else {
          const staticRow = el("div", "ir-tool-evidence-static");
          if (item.turnId) staticRow.dataset.topToolTurn = item.turnId;
          if (item.bytes != null) staticRow.dataset.topToolBytes = String(item.bytes);
          staticRow.append(labelWrap, bytesSpan);
          rowEl.append(staticRow);
        }
        list.append(rowEl);
      }
      if (list.childElementCount) sec.append(list);
      if (data.topToolsPartial) sec.append(note(l("排行仅覆盖已取得的工具输出。", "Ranking covers the outputs measured so far.")));
      else if (!list.childElementCount) sec.append(note(l("已读取的记录中没有可见工具输出。", "No visible tool output in the records read.")));
      if (focusKey) {
        const target = sec.querySelector(`[data-ranking-focus="${cssEscape(focusKey)}"]`) ?? sec.querySelector("button") ?? sec;
        if (target === sec) sec.tabIndex = -1;
        target.focus({ preventScroll:true });
      }
    }

    let select, outputButton;
    if (v.tab === 0) {
      const win = section(dialog);
      win.classList.add("ir-window-section");
      const percentage = current?.max && current.used != null ? current.used * 100 / current.max : null;
      const summary = el("div", "ir-window-line");
      summary.append(el("h3", "", l("当前窗口", "Current window")), el("strong", "ir-window-pct", rate(percentage)));
      const countsText = note(`${short(current?.used)} / ${short(current?.max)} tokens`);
      countsText.title = `${num(current?.used)} / ${num(current?.max)} tokens${current?.at != null ? ` · ${when(current.at)}` : ""}`;
      summary.append(countsText);
      win.append(summary);
      const measured = rows.filter(r => r.used != null);
      if (measured.length) {
        const peak = Math.max(...measured.map(r => r.used));
        const high = note(`${l("峰值", "Peak")} ${short(peak)}`);
        high.classList.add("ir-window-last");
        high.title = l(`所示模型回合的最高读数 ${num(peak)} tokens`, `Peak in the displayed model turns: ${num(peak)} tokens`);
        summary.append(high);
      }
      if (percentage != null) {
        const meter = el("div", "ir-window-meter"), fill = el("i");
        meter.setAttribute("role", "meter");
        meter.setAttribute("aria-label", labels[0]);
        meter.setAttribute("aria-valuenow", String(Math.max(0, Math.min(100, percentage))));
        meter.setAttribute("aria-valuetext", countsText.title);
        fill.style.width = `${Math.min(percentage, 100)}%`;
        meter.append(fill);
        if (autoThreshold == null || Math.abs(autoThreshold - 65) >= 0.05) {
          const refTick = el("b", "ir-meter-ref");
          refTick.dataset.reference = "65";
          refTick.style.left = "65%";
          refTick.title = l("压缩参考 65%", "Compaction guide 65%");
          meter.append(refTick);
        }
        if (autoThreshold != null) {
          const autoTick = el("b", "ir-meter-auto");
          autoTick.dataset.reference = "auto";
          autoTick.style.left = `${autoThreshold}%`;
          autoTick.title = l(`自动压缩阈值 ${rate(autoThreshold)}`, `Auto-compaction threshold ${rate(autoThreshold)}`);
          meter.append(autoTick);
        }
        win.append(meter);
      }
      if (current?.inherited) win.append(note(l("已确认的原生分支起点。", "Confirmed native fork starting point.")));

      const trend = section(dialog), trendHead = el("div", "ir-heading-line");
      trendHead.append(el("h3", "", l("上下文占用", "Context usage")));
      const chart = usageTrend(document, rows, {
        cache: false,
        events: data.events,
        max: current?.max,
        autoCompactThreshold: autoThreshold,
        lang: v.lang,
        label: turnLabel,
        selected: row?.id,
        choose: inspectRow,
        selectedGroup: v.selectedGroup?.key,
        chooseGroup: selectCompactions
      });
      if (chart) {
        const legend = el("div", "ir-trend-legend");
        legend.append(legendDot(document, "", "var(--ir-dialogue)", l("占用", "Used")));
        if (chart.dataset.hasCompactions === "true") {
          legend.append(legendDot(document, "ir-dot-diamond", "var(--ir-reason)", l("压缩", "Compaction")));
        }
        if (chart.dataset.hasDashed === "true") {
          const dashed = legendDot(document, "ir-dot-dash", "var(--ir-dialogue)", l("压缩读数不全", "Missing compaction counts"));
          dashed.title = l("虚线连接已记录的占用值，区间内的变化未知。", "Dashed lines join observed readings across an unknown change in usage.");
          legend.append(dashed);
        }
        trendHead.append(legend);
        trend.append(trendHead, chart);
        if (v.selectedGroup) trend.append(compactionDetails(v.selectedGroup));
        if (chart.dataset.capacityScale === "peak") {
          trend.append(note(l("窗口容量缺失或跨模型变化，纵轴按已测峰值缩放。", "Window capacity unavailable or varies by model; y-axis scaled to peak.")));
        }
        const largest = rows.filter(r => r.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 3);
        if (largest.length) {
          const rank = el("div", "ir-ranked", l("增长最多", "Largest increases"));
          for (const r of largest) {
            const jumpLabel = v.lang === "en" ? `Turn ${num(r.turn)} +${short(r.delta)}` : `第 ${num(r.turn)} 回合 +${short(r.delta)}`;
            const jump = button(jumpLabel, () => selectRowInOverview(r));
            jump.dataset.rankedTurn = r.id;
            jump.setAttribute("aria-pressed", String(row?.id === r.id));
            jump.title = `${turnLabel(r)} · ${signed(r.delta)}`;
            rank.append(jump);
          }
          trend.append(rank);
        }
      } else {
        trendHead.append(note(l("最近模型回合 · tokens", "Recent model turns · tokens")));
        trend.append(trendHead, note(l("最近模型回合缺少窗口占用读数。", "No window readings in recent model turns.")));
      }
      if (row) {
        const turnHead = el("div", "ir-request-heading");
        turnHead.append(el("strong", "", turnLabel(row)));
        const original = row.runId && v.locate?.(row.runId);
        if (original) {
          const locate = button(l("在会话中查看 ↗", "In chat ↗"), () => {
            const target = v.valid() && v.locate(row.runId);
            if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
          });
          locate.classList.add("ir-text-action");
          turnHead.append(locate);
        } else {
          turnHead.append(note(when(row.at)));
        }
        const selected = el("div", "ir-inspected-request");
        const changeHead = el("div", "ir-change-head");
        const leftMeta = note([original ? when(row.at) : null, row.model, `${labels[0]} ${short(row.used)}`].filter(Boolean).join(" · "));
        leftMeta.title = `${labels[0]} ${num(row.used)} tokens`;
        changeHead.append(leftMeta);
        if (row.delta != null) {
          const deltaEl = el("strong", "ir-change-delta");
          deltaEl.append(document.createTextNode(`${signedCompact(row.delta)} `), el("small", "", "tokens"));
          deltaEl.title = signed(row.delta);
          changeHead.append(deltaEl);
        }
        selected.append(changeHead);
        const toolEntries = Object.entries(row.tools ?? {});
        if (toolEntries.length) {
          selected.append(note(l("快照中的工具调用", "Tool calls in snapshot") + ` · ${toolEntries.map(([name, n]) => `${name} × ${n}`).join(", ")}`));
        }
        const detail = button(l("查看本轮用量与工具", "View turn usage and tools"), () => inspectRow(row));
        detail.append(icon(document, "chevron"));
        detail.classList.add("ir-text-action");
        trend.append(turnHead, selected, detail);
      }
      if (v.scope) totals(section(dialog, l("所选范围累计", "Totals in selection")), data.scopeTotals);
      totals(section(dialog, data.cropped ? l("会话已读部分累计", "Session totals in available history") : l("会话累计", "Session totals")), data.totals);
      if (!v.fromStats && !v.controller) {
        const footer = el("div", "ir-pane-footer");
        const reload = button(l("刷新会话用量", "Refresh session usage"), () => load(v));
        reload.classList.add("ir-text-action");
        footer.append(reload);
        if (v.allUsage) {
          const all = button(l("所有会话用量", "All session usage"), () => { if (v.valid()) { finish(false); v.allUsage(); } });
          all.classList.add("ir-text-action");
          footer.append(all);
        }
        dialog.append(footer);
      }
    } else if (v.tab === 1) {
      const pane = section(dialog);
      if (row) {
        const stepper = el("div", "ir-stepper"), arrows = el("div", "ir-usage-controls");
        pane.append(stepper);
        select = picker(stepper, l("选择模型回合", "Select model turn"), rows.map((r, i) => [String(i), turnLabel(r)]), String(v.index), value => {
          closeOutput();
          v.index = Number(value);
          v.picked = true;
          render("picker");
        });
        for (const [offset, name] of [[-1, l("上一个模型回合", "Previous model turn")], [1, l("下一个模型回合", "Next model turn")]]) {
          const next = rows[v.index + offset];
          const item = button(name, () => {
            if (next) {
              closeOutput();
              v.index += offset;
              v.picked = true;
              render("picker");
            }
          });
          const arrow = icon(document, "chevron");
          arrow.style.transform = `rotate(${offset < 0 ? 90 : -90}deg)`;
          item.replaceChildren(arrow);
          item.classList.add("ir-icon-action");
          item.disabled = !next;
          arrows.append(item);
        }
        stepper.append(arrows);
        pane.append(note(`${when(row.at)} · ${row.model ?? l("模型未报告或涉及多个模型", "Model unknown or mixed")} · ${row.complete ? l("完整回执", "Complete receipt") : row.partial ? l("部分回执（已计入累计）", "Partial receipt (included in totals)") : row.recovered ? l("本机日志补算（已计入累计）", "Recovered from local log (included in totals)") : l("缺少回执", "Missing receipt")}`));
        if (v.fromStats && !v.picked && row.id === data.selectedId) {
          if (data.selectedBy === "growth") pane.append(note(l("已定位到所选范围内上下文增长最多的模型回合。", "Selected the model turn with the largest context increase in this range.")));
          if (data.selectedBy === "input") pane.append(note(l("所选范围内没有可比较的正增长，已定位到有输入记录的一轮。", "No comparable positive increase in this range. Selected a request with reported input.")));
        }
        if (row.requestedModel && row.requestedModel !== row.model) pane.append(note(`${l("请求所选模型", "Requested model")} · ${row.requestedModel}`));
        const ledger = section(pane, l("本回合用量", "Model turn usage"));
        const turnHit = row.cached != null && row.input > 0 ? 100 * row.cached / row.input : null;
        figures(ledger, [
          ...labels.map((name, i) => [name, num([row.used, row.input, row.cached, row.written, row.output][i])]),
          [l("缓存命中", "Cache hit"), rate(turnHit)]
        ], "ir-turn-facts");
        if (row.delta != null) {
          const delta = row.delta;
          pane.append(note(l("较上一模型回合的窗口变化", "Window change since previous model turn") + ` · ${delta > 0 ? "+" : ""}${num(delta)} tokens`));
        }
        const original = row.runId && v.locate?.(row.runId);
        if (original) pane.append(button(l("在会话中查看该回合", "Show run in chat"), () => {
          const target = v.valid() && v.locate(row.runId);
          if (target) { finish(false); target.scrollIntoView({ block: "center" }); }
        }));
        const tools = Object.entries(row.tools).map(([name, n]) => `${name} × ${n}`);
        if (tools.length) pane.append(note(l("快照中的工具调用", "Tool calls in snapshot") + ` · ${tools.join(", ")}`));
        if (data.deferred) pane.append(note(l("宿主折叠了部分过程，工具列表可能不全。", "T3 deferred some work. Tool counts may be incomplete.")));
        if (row.tools.command_execution || row.deferred) {
          const evidence = v.output?.id === row.id ? v.output : null;
          const name = evidence?.failed ? l("重试读取命令输出", "Retry reading output") : evidence
            ? l("收起命令输出", "Hide command output") : l("查看命令输出", "View command output");
          outputButton = button(name, () => {
            if (!evidence || evidence.failed) void loadOutput(v, row);
            else { closeOutput(); render("output"); }
          });
          outputButton.setAttribute("aria-expanded", String(!!evidence));
          pane.append(outputButton);
          if (evidence) {
            if (v.outputRequest || evidence.failed) pane.append(note(v.outputRequest ? l("正在读取…", "Reading…") : l("此次读取失败。", "Read failed.")));
            if (evidence.data) {
              const { commands, count, available } = evidence.data;
              pane.append(note(l(`按可见输出大小显示 ${commands.length} / ${count} 条命令。`, `Showing ${commands.length} / ${count} commands by visible output size.`)));
              if (available < count) pane.append(note(l(`可比对的正文 ${available} / ${count}。每次最多补读当前模型回合的 16 条命令。`,
                `Output available for ${available} / ${count}. Up to 16 omitted outputs are fetched per model turn.`)));
              for (const cmd of commands) {
                const group = section(pane);
                group.append(el("code", "", cmd.command));
                if (cmd.size != null) group.append(note(l(`可见输出 ${num(cmd.size)} 字节`, `Visible output: ${num(cmd.size)} bytes`)));
                if (cmd.previous) group.append(note(l(`与上一次有输出记录的相同命令相比，开头连续相同 ${num(cmd.sameLines)} 行。`,
                  `Compared with the last recorded output of this command, ${num(cmd.sameLines)} opening lines match.`)));
                const pair = el("div", "ir-output-pair");
                group.append(pair);
                for (const item of [cmd.previous, cmd].filter(Boolean)) {
                  const figure = el("figure");
                  figure.append(el("figcaption", "ir-note", turnLabel(item)),
                    el("pre", "", item.output ?? l("宿主未返回输出正文。", "Output was omitted by the host.")));
                  if (item.clipped) figure.append(note(l("显示开头节选", "Showing opening excerpt")));
                  pair.append(figure);
                }
              }
            }
          }
        }
        void readComposition(v, row);
        renderNativeUsage(dialog, row);
        renderComposition(dialog, row);
      } else {
        pane.append(note(l("此会话没有可归属的模型回合。", "No model turns attributable to this session.")));
      }
      renderTopTools(dialog);
    } else {
      const ratesSec = section(dialog);
      const rateHead = el("div", "ir-heading-line");
      rateHead.append(el("h3", "", requestSeries ? l("各回合最后一次请求的缓存命中率", "Last request cache hit by turn") :
        l("各模型回合缓存命中率", "Cache hit by model turn")));
      const chart = rows.length ? usageTrend(document, rows, {
        cache: true, requestSeries,
        events: data.events,
        lang: v.lang,
        label: turnLabel,
        selected: row?.id,
        selectedGroup: v.selectedGroup?.key,
        choose: selectRowInCache,
        chooseGroup: selectCompactions,
        selectOnArrow: true
      }) : null;
      if (chart) {
        const legend = el("div", "ir-trend-legend");
        legend.append(legendDot(document, "", "var(--ir-cache)", l("命中率", "Hit rate")));
        if (chart.dataset.hasCompactions === "true") {
          legend.append(legendDot(document, "ir-dot-diamond", "var(--ir-reason)", l("压缩", "Compaction")));
        }
        if (chart.dataset.hasMissing === "true") {
          legend.append(legendDot(document, "ir-dot-missing", "", l("缓存未记录", "Not recorded")));
        }
        rateHead.append(legend);
        ratesSec.append(rateHead, chart);
      } else {
        ratesSec.append(rateHead, note(rows.length
          ? l("最近模型回合缺少可计算缓存命中率的读取字段。", "No cache read counts available in recent model turns.")
          : l("此会话没有可归属的模型回合。", "No model turns attributable to this session.")));
      }

      if (v.selectedGroup) {
        ratesSec.append(compactionDetails(v.selectedGroup));
      } else if (row) {
        const card = el("div", "ir-cache-selected");
        card.dataset.selectedKind = "turn";
        card.dataset.turnId = row.id;
        const cardHead = el("div", "ir-request-heading");
        cardHead.append(el("strong", "", turnLabel(row)));
        const rightControls = el("div", "ir-usage-controls");
        if (rows.length > 1) {
          for (const [offset, name, dir] of [[-1, l("上一个模型回合", "Previous model turn"), "prev"], [1, l("下一个模型回合", "Next model turn"), "next"]]) {
            const next = rows[v.index + offset];
            const stepBtn = button(name, () => {
              if (next) {
                closeOutput();
                v.index += offset;
                v.picked = true;
                v.selectedGroup = null;
                render({ kind: "cache-step", dir });
              }
            });
            const arrow = icon(document, "chevron");
            arrow.style.transform = `rotate(${offset < 0 ? 90 : -90}deg)`;
            stepBtn.replaceChildren(arrow);
            stepBtn.classList.add("ir-icon-action");
            stepBtn.dataset.cacheStep = dir;
            stepBtn.disabled = !next;
            rightControls.append(stepBtn);
          }
        }
        cardHead.append(rightControls);
        card.append(cardHead);
        const hit = hitOf(row);
        const [cached, input] = cacheFields(row);
        const ratio = `${num(cached)} / ${num(input)}`;
        figures(card, [
          [requestSeries ? l("本次请求缓存命中", "Request cache hit") : l("本回合缓存命中", "Model turn cache hit"), rate(hit), null, hit != null ? "ir-cache-rate-val" : ""],
          [l("读取 / 输入", "Read / input"), ratio, `${ratio} tokens`]
        ], "ir-cache-facts");
        const detailMeta = [when(row.at), row.model].filter(Boolean).join(" · ");
        if (hit == null) {
          card.append(note(`${detailMeta ? `${detailMeta} · ` : ""}${input === 0
            ? l("该模型回合输入为 0，无缓存命中率。", "Input is 0 for this model turn.")
            : l("该模型回合缺少缓存读取字段。", "Cache read count unavailable for this model turn.")}`));
        } else {
          const openTurn = button(l("查看本轮用量与工具", "View turn usage and tools"), () => inspectRow(row));
          openTurn.append(icon(document, "chevron"));
          openTurn.classList.add("ir-text-action");
          const foot = el("div", "ir-heading-line");
          foot.append(note(detailMeta), openTurn);
          card.append(foot);
        }
        ratesSec.append(card);
      }

      const weightedSource = v.scope ? data.scopeTotals : data.totals;
      const weightedPartial = weightedSource.partial ?? 0;
      const weightedRecovered = weightedSource.recovered ?? 0;
      const weightedNonComplete = weightedPartial + weightedRecovered;
      const weightedCounted = weightedSource.full + weightedNonComplete;
      ratesSec.append(note(v.scope
        ? weightedNonComplete
          ? l(`所选范围加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} 条回执含缓存字段`,
            `Selection weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} receipts with cache counts`)
          : l(`所选范围加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} 条完整回执含缓存字段`,
            `Selection weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} complete receipts with cache counts`)
        : weightedNonComplete
          ? l(`会话加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} 条回执含缓存字段`,
            `Session weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedCounted} receipts with cache counts`)
          : l(`会话加权命中 ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} 条完整回执含缓存字段`,
            `Session weighted hit ${rate(weightedSource.rate)} · ${weightedSource.cacheCalls} / ${weightedSource.full} complete receipts with cache counts`)));

      const eventsSec = section(dialog);
      const eventsHead = el("div", "ir-heading-line");
      eventsHead.append(el("h3", "", l("已记录的压缩", "Recorded compactions")), note(l(`${data.eventCount} 次`, `${data.eventCount}`)));
      eventsSec.append(eventsHead);
      const list = el("ul", "ir-event-list");
      if (!data.events.length) eventsSec.append(note(l("已读取的历史中没有压缩记录。", "No compactions in the history read.")));
      const timedOnly = data.events.filter(e => e.before == null && e.after == null).length;
      if (timedOnly) eventsSec.append(note(l(`其中 ${timedOnly} 次，T3 未提供压缩前后的 token 数。`, `T3 did not report before or after token counts for ${timedOnly} compactions.`)));

      const selectedEvents = new Set(v.selectedGroup?.entries.map(item => item.index));
      for (let i = data.events.length - 1; i >= 0; i--) {
        const event = data.events[i];
        const key = `event:${i}`;
        const item = el("li"), quantities = [];
        item.dataset.eventKey = key;
        if (selectedEvents.has(i)) item.dataset.selected = "true";
        if (event.before != null) quantities.push(l(`压缩前 ${num(event.before)}`, `Before ${num(event.before)}`));
        if (event.after != null) quantities.push(l(`压缩后 ${num(event.after)}`, `After ${num(event.after)}`));
        const itemHead = el("div", "ir-event-head");
        itemHead.append(el("span", "", event.at == null ? l("时间未提供", "Time unavailable") : when(event.at)));
        if (quantities.length) itemHead.append(el("span", "ir-note", `${quantities.join(" → ")} tokens`));
        item.append(itemHead);

        if (event.before != null && event.after != null) {
          const barMax = Math.max(current?.max || 0, event.before, event.after, 1);
          for (const [barLabel, val, color] of [
            [l("压缩前", "Before"), event.before, "var(--ir-reason)"],
            [l("压缩后", "After"), event.after, "var(--ir-good)"]
          ]) {
            const compareRow = el("div", "ir-bar-compare");
            const sliver = el("span", "ir-sliver");
            sliver.setAttribute("aria-hidden", "true");
            const barFill = el("i");
            barFill.style.width = `${Math.min(100, 100 * val / barMax)}%`;
            barFill.style.background = color;
            sliver.append(barFill);
            const valEl = el("strong", "", short(val));
            valEl.title = `${num(val)} tokens`;
            compareRow.append(el("span", "ir-note", barLabel), sliver, valEl);
            item.append(compareRow);
          }
          if (event.before > event.after) {
            item.append(note(l(`本次占用减少 ${short(event.before - event.after)} tokens`, `Reduced by ${short(event.before - event.after)} tokens`)));
          }
        }

        const adj = adjacentCacheTurns(event, i);
        if (adj) {
          const priorHit = hitOf(adj.prior), afterHit = hitOf(adj.firstAfter);
          if (priorHit != null && afterHit != null) {
            item.append(note(l(`相邻模型回合缓存命中 ${rate(priorHit)} → ${rate(afterHit)}`,
              `Adjacent model turn cache hit ${rate(priorHit)} → ${rate(afterHit)}`)));
            const obsList = [
              [l("压缩前一请求", "Before"), adj.prior, priorHit],
              [l("压缩后首个请求", "First after"), adj.firstAfter, afterHit]
            ];
            const latestHit = hitOf(adj.latestAfter);
            if (adj.latestAfter && latestHit != null) {
              obsList.push([l("后续最近请求", "Latest after"), adj.latestAfter, latestHit]);
            }
            const obsWrap = el("div", "ir-observations");
            for (const [obsTitle, targetRow, obsRate] of obsList) {
              const obsBtn = button(`${obsTitle} · ${turnLabel(targetRow)} · ${rate(obsRate)}`, () => selectRowInCache(targetRow));
              obsBtn.replaceChildren(
                el("small", "", obsTitle),
                el("strong", "", rate(obsRate)),
                el("span", "", `#${num(targetRow.turn)}`)
              );
              obsWrap.append(obsBtn);
            }
            item.append(obsWrap);
          }
        }
        list.append(item);
      }
      if (list.childElementCount) eventsSec.append(list);
      if (current?.max > 0 && current.used != null && current.used / current.max >= 0.65) {
        eventsSec.append(el("p", "ir-callout", l("当前上下文已达到 65% 压缩参考线。", "Context usage has reached the 65% compaction guide.")));
      }
      if (v.compact) eventsSec.append(button(l("填入 /compact", "Insert /compact"), () => { if (v.valid()) { finish(false); v.compact(); } }));
    }

    let target = back;
    if (focus === "output") target = outputButton;
    else if (focus === "picker") target = select;
    else if (focus === "tab") target = bar.children[v.tab];
    else if (focus && typeof focus === "object") {
      if (focus.kind === "point") {
        target = dialog.querySelector(`.ir-trend button[data-point-id="${cssEscape(focus.id)}"]`) ?? back;
      } else if (focus.kind === "ranked") {
        target = dialog.querySelector(`.ir-ranked button[data-ranked-turn="${cssEscape(focus.id)}"]`) ?? back;
      } else if (focus.kind === "cache-step") {
        const same = dialog.querySelector(`[data-cache-step="${focus.dir}"]`);
        target = same && !same.disabled ? same : (dialog.querySelector('[data-cache-step]:not(:disabled)') ?? back);
      }
    }
    place();
    target?.focus({ preventScroll: true });
  }
  return {
    open(options) {
      if (!options.valid()) return;
      finish(false);
      const v = {
        ...options,
        history: Boolean(options.history),
        tab: options.fromStats ? 1 : 0,
        index: 0,
        selectedGroup: null,
        listeners: new AbortController()
      };
      view = v;
      const { signal } = v.listeners;
      if (v.settingsCard) {
        const card = v.settingsCard, frame = card.closest("dialog");
        const scroller = frame ? card.querySelector('[role="tabpanel"]:not([hidden])') :
          card.getRootNode().host.closest("[data-settings-page-scroll]") ?? document.scrollingElement;
        const scrollTop = scroller.scrollTop, scrollLeft = scroller.scrollLeft;
        // Keep the actual settings viewport while loading the drill-down and
        // keep its list mounted so filters, the reader and row focus survive.
        if (frame) frame.style.height = `${frame.getBoundingClientRect().height}px`;
        dialog.removeAttribute("popover");
        dialog.setAttribute("role", "region");
        card.hidden = true;
        card.after(host);
        if (frame) host.scrollTop = 0;
        else host.scrollIntoView({ block:"start", behavior:"instant" });
        v.restoreSettings = () => {
          card.hidden = false;
          if (frame) frame.style.removeProperty("height");
          if (scroller.isConnected) scroller.scrollTo({ left:scrollLeft, top:scrollTop, behavior:"instant" });
        };
        frame?.addEventListener("close", () => finish(false), { signal });
      } else {
        dialog.popover = "manual";
        dialog.setAttribute("role", "dialog");
        document.body.append(host);
        document.addEventListener("pointerdown", event => {
          if (!event.composedPath().includes(host)) finish(false);
        }, { capture:true, signal });
        document.defaultView.addEventListener("resize", place, { signal });
        document.addEventListener("scroll", place, { capture:true, signal });
        dialog.showPopover();
        resize.observe(dialog);
        const anchor = v.anchor();
        if (anchor) resize.observe(anchor);
      }
      document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); finish(); }
      }, { capture: true, signal });
      void load(v);
      place();
    },
    sync() {
      if (view && (!view.valid() || document.hidden)) finish(false);
      else if (view && view.lang !== actions.lang()) render();
    },
    dispose() { finish(false); }
  };
}
