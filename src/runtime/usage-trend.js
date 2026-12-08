import { compact } from "../adapters/usage.mjs";
import { adjacentUsageTurns } from "../adapters/usage-analysis.mjs";
import { element, control, svgNode } from "./controls.js";

function niceTop(peak) {
  const unit = 10 ** Math.floor(Math.log10(peak || 1));
  return ([1, 2, 4, 5, 8, 10].find(n => n * unit >= peak) ?? 10) * unit;
}

function associateEvents(recent, events) {
  const gaps = new Map();
  if (!recent.length || !Array.isArray(events) || !events.length) return gaps;
  const dated = events.map((event, index) => ({ event, index }))
    .filter(({ event }) => event && event.at != null && event.stream != null)
    .sort((a, b) => a.event.at - b.event.at || a.index - b.index);
  for (const item of dated) {
    const { event } = item;
    let beforePos = -1, afterPos = -1;
    for (let i = 0; i < recent.length; i++) {
      const r = recent[i];
      if (r.stream !== event.stream || r.at == null) continue;
      if (r.at < event.at) {
        beforePos = i;
      } else if (r.at === event.at) {
        const looksAfter = event.after != null && r.used === event.after && event.before !== r.used;
        if (looksAfter) {
          afterPos = i;
          break;
        }
        beforePos = i;
      } else {
        afterPos = i;
        break;
      }
    }
    if (beforePos < 0) continue;
    let targetGap = -1;
    if (afterPos >= 0) {
      if (afterPos === beforePos + 1 && recent[beforePos].at <= recent[afterPos].at) {
        targetGap = beforePos;
      }
    } else if (beforePos === recent.length - 1) {
      targetGap = beforePos;
    }
    if (targetGap < 0) continue;
    if (!gaps.has(targetGap)) {
      gaps.set(targetGap, { key: `event:${item.index}`, left: recent[targetGap], right: recent[targetGap + 1], entries: [] });
    }
    gaps.get(targetGap).entries.push(item);
  }
  return gaps;
}

function formatClock(at, lang, multiDay) {
  if (at == null) return "";
  const date = new Date(at);
  if (multiDay) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  return new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

// Turns own the x axis. Compactions annotate the intervals between observations.
export function usageTrend(document, rows, options) {
  const {
    cache = false,
    requestSeries = false,
    events = [],
    max = null,
    autoCompactThreshold = null,
    selected,
    selectedGroup = null,
    choose,
    chooseGroup,
    selectOnArrow = false,
    label,
    lang
  } = options;
  const l = (zh, en) => lang === "en" ? en : zh;
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const num = n => n == null ? "—" : n.toLocaleString(lang);
  const rateText = n => n == null ? "—" : `${Number(n.toFixed(1))}%`;
  const inputOf = r => requestSeries ? r.lastInput : r.input;
  const cachedOf = r => requestSeries ? r.lastCached : r.cached;
  const valueOf = cache
    ? r => cachedOf(r) != null && inputOf(r) > 0 ? 100 * cachedOf(r) / inputOf(r) : null
    : r => r.used;

  const recent = rows.slice(-32);
  if (!recent.length) return null;
  const groups = associateEvents(recent, events);
  const knownValues = recent.map(valueOf).filter(Number.isFinite);
  if (!cache) {
    for (const group of groups.values()) {
      if (!group.right) continue;
      for (const { event } of group.entries) {
        if (event.before != null) knownValues.push(event.before);
        if (event.after != null) knownValues.push(event.after);
      }
    }
  }
  if (!knownValues.length) return null;

  let capacity = null;
  let top = 100;
  if (!cache) {
    const peak = Math.max(...knownValues);
    const rowMaxes = new Set(recent.map(r => r.max).filter(n => Number.isFinite(n) && n > 0));
    if (rowMaxes.size === 1) capacity = [...rowMaxes][0];
    else if (rowMaxes.size === 0 && Number.isFinite(max) && max > 0) capacity = max;
    top = capacity != null ? (peak <= capacity ? capacity : niceTop(peak)) : niceTop(peak);
  }

  const autoPct = !cache && capacity != null && Number.isFinite(autoCompactThreshold) && autoCompactThreshold > 0 && autoCompactThreshold <= 100
    ? autoCompactThreshold
    : null;

  const formatY = n => cache ? `${Number(n.toFixed(1))}%` : n === 0 ? "0" : compact(n);
  const plot = el("div", "ir-trend");
  if (cache) plot.classList.add("ir-cache-trend");
  plot.dataset.metric = cache ? "hit" : "used";
  plot.dataset.capacityScale = cache ? "percent" : (capacity != null ? "capacity" : "peak");

  const axis = el("div", "ir-trend-y");
  axis.setAttribute("aria-hidden", "true");
  for (const n of [top, top / 2, 0]) axis.append(el("span", "", formatY(n)));

  const grid = el("div", "ir-usage-bars");
  grid.style.setProperty("--ir-point-width", `${100 / recent.length}%`);
  grid.style.setProperty("--ir-gap-width", `${100 / Math.max(1, recent.length - 1)}%`);
  if (recent.length > 8) plot.classList.add("ir-trend-dense");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", cache
    ? l("缓存命中率趋势，可用左右方向键切换", "Cache hit trend, use arrow keys to move")
    : l("上下文占用趋势，可用左右方向键切换", "Context usage trend, use arrow keys to move"));

  const svg = svgNode(document, "svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": true });
  for (const y of [0, 50, 100]) svg.append(svgNode(document, "line", { class: "ir-trend-grid", x1: 0, x2: 100, y1: y, y2: y }));

  const refOverlay = [];
  if (!cache && capacity != null) {
    const refs = [];
    const sameAsAuto = autoPct != null && Math.abs(autoPct - 65) < 0.05;
    if (!sameAsAuto) {
      refs.push({ kind: "65", pct: 65, text: l("65% 参考", "65% ref") });
    }
    if (autoPct != null) {
      refs.push({ kind: "auto", pct: autoPct, text: `${Number(autoPct.toFixed(1))}% ${l("自动", "auto")}` });
    }
    const closeTogether = refs.length === 2 && Math.abs(refs[0].pct - refs[1].pct) < 10;
    for (const ref of refs) {
      const val = capacity * ref.pct / 100;
      if (val > top) continue;
      const y = 100 - 100 * val / top;
      svg.append(svgNode(document, "line", {
        class: `ir-trend-ref${ref.kind === "auto" ? " ir-trend-ref-auto" : ""}`,
        "data-reference": ref.kind,
        x1: 0, x2: 100, y1: y, y2: y
      }));
      const tag = el("span", `ir-trend-ref-label${ref.kind === "auto" ? " ir-trend-ref-label-auto" : ""}`, ref.text);
      tag.dataset.reference = ref.kind;
      tag.setAttribute("aria-hidden", "true");
      tag.style.top = `${Math.max(8, Math.min(92, y))}%`;
      if (closeTogether && ref.kind === "65") tag.classList.add("ir-trend-ref-right");
      refOverlay.push(tag);
    }
  }

  const areaGroup = svgNode(document, "g", { class: "ir-trend-areas" });
  const guideGroup = svgNode(document, "g", { class: "ir-trend-guides" });
  const lineGroup = svgNode(document, "g", { class: "ir-trend-lines" });
  svg.append(areaGroup, guideGroup, lineGroup);
  grid.append(svg);
  for (const tag of refOverlay) grid.append(tag);

  const xAt = i => recent.length === 1 ? 50 : 100 * i / (recent.length - 1);
  const yAt = value => 100 - 100 * Math.max(0, Math.min(top, value)) / top;
  const positions = recent.map((row, i) => {
    const value = valueOf(row);
    return value == null ? null : { x: xAt(i), y: yAt(value) };
  });
  const points = [];
  let selectedDeltaCoord = null, tailButton = null;
  let hasRail = false, hasMissing = false, hasDashed = false;

  function connect(a, b, dashed, active = false) {
    if (!a || !b) return;
    if (dashed) hasDashed = true;
    else areaGroup.append(svgNode(document, "polygon", {
      class: "ir-trend-area", points: `${a.x},100 ${a.x},${a.y} ${b.x},${b.y} ${b.x},100`
    }));
    lineGroup.append(svgNode(document, "line", {
      class: `ir-trend-line${dashed ? " ir-trend-unmeasured" : ""}${active ? " ir-trend-line-active" : ""}`,
      x1: a.x, y1: a.y, x2: b.x, y2: b.y
    }));
  }

  function measuredDiamond(x, value) {
    const marker = el("i", "ir-trend-measured");
    marker.setAttribute("aria-hidden", "true");
    marker.style.left = `${x}%`;
    marker.style.top = `${yAt(value)}%`;
    grid.append(marker);
  }

  function drawInterval(i, group) {
    const left = recent[i], right = recent[i + 1];
    const continuous = adjacentUsageTurns(left, right);
    const active = !selectedGroup && right.id === selected;
    if (cache || !group) {
      if (continuous) connect(positions[i], positions[i + 1], false, active);
      return;
    }
    // A reported before/after pair has two measured y values at one event.
    // A time alone only tells us that the path between the readings is unknown.
    const comparable = continuous && group.entries.every(({ event }) => event.model == null ||
      ((left.model == null || left.model === event.model) && (right.model == null || right.model === event.model)));
    let anchor = positions[i], unmeasured = false;
    group.entries.forEach(({ event }, j) => {
      const x = xAt(i) + (xAt(i + 1) - xAt(i)) * (j + 1) / (group.entries.length + 1);
      const before = event.before == null ? null : { x, y: yAt(event.before) };
      const after = event.after == null ? null : { x, y: yAt(event.after) };
      if (before || after) {
        if (comparable) connect(anchor, before ?? after, unmeasured || !before);
        if (before && after) {
          lineGroup.append(svgNode(document, "line", {
            class: `ir-trend-compact-drop${selectedGroup === group.key ? " ir-trend-compact-drop-active" : ""}`,
            x1: x, x2: x, y1: before.y, y2: after.y
          }));
          measuredDiamond(x, event.before);
        }
        if (group.entries.length > 1) measuredDiamond(x, event.after ?? event.before);
        anchor = after ?? before;
      }
      unmeasured = !after;
    });
    if (comparable) connect(anchor, positions[i + 1], unmeasured, active);
  }

  function addTurn(row, i) {
    const value = valueOf(row), pos = positions[i];
    if (!pos && !cache) return;
    const isSelected = !selectedGroup && row.id === selected;
    let reading;
    if (value == null) {
      hasMissing = true;
      reading = inputOf(row) === 0 ? l("输入为 0，无命中率", "Input is 0") : l("缓存未记录", "Cache not recorded");
    } else {
      reading = cache ? `${rateText(value)} (${num(cachedOf(row))} / ${num(inputOf(row))})`
        : `${num(value)} tokens${row.delta != null ? ` (${row.delta > 0 ? "+" : ""}${num(row.delta)})` : ""}`;
    }
    const point = control(document, "", `${label(row)} · ${reading}`, () => choose(row));
    point.classList.add("ir-point");
    point.dataset.pointKind = "turn";
    point.dataset.pointId = point.dataset.turnId = row.id;
    point.setAttribute("aria-pressed", String(isSelected));
    point.style.left = `${xAt(i)}%`;
    point.style.top = `${pos?.y ?? 100}%`;
    if (!pos) {
      point.classList.add("ir-point-missing");
      point.dataset.missing = "true";
    }
    grid.append(point);
    points.push(point);
    if (!cache && isSelected && row.delta) selectedDeltaCoord = { ...pos, delta: row.delta };
  }

  function addGroup(group, i) {
    const { entries, left, right, key } = group;
    const range = right ? `#${left.turn} → #${right.turn}` : l(`第 ${left.turn} 回合之后`, `After turn ${left.turn}`);
    const quantity = l(`${entries.length} 次压缩`, `${entries.length} compaction${entries.length === 1 ? "" : "s"}`);
    const isSelected = selectedGroup === key;
    const point = control(document, "", `${range} · ${quantity}`, () => chooseGroup(group));
    point.dataset.pointKind = "compaction";
    point.dataset.pointId = point.dataset.eventKey = key;
    point.dataset.eventCount = String(entries.length);
    point.setAttribute("aria-expanded", String(isSelected));
    point.setAttribute("aria-pressed", String(isSelected));
    if (entries.length === 1) point.dataset.eventIndex = String(entries[0].index);
    points.push(point);
    if (!right) {
      point.classList.add("ir-trend-tail");
      point.textContent = `${range} · ${quantity}`;
      point.dataset.positioned = "after";
      tailButton = point;
      return;
    }
    const x = (xAt(i) + xAt(i + 1)) / 2;
    const measured = !cache && entries.length === 1 ? entries[0].event.after ?? entries[0].event.before : null;
    point.classList.add("ir-point", "ir-point-compact");
    point.style.left = `${x}%`;
    if (measured != null || isSelected) {
      guideGroup.append(svgNode(document, "line", {
        class: `ir-trend-compact-guide${isSelected ? " ir-trend-compact-guide-active" : ""}`,
        x1: x, x2: x, y1: 0, y2: 100
      }));
    }
    if (measured != null) {
      point.style.top = `${yAt(measured)}%`;
      point.dataset.positioned = "axis";
    } else {
      hasRail = true;
      point.style.top = "calc(100% + 12px)";
      point.dataset.positioned = "rail";
      if (entries.length > 1) point.append(el("span", "ir-compaction-count", `×${entries.length}`));
    }
    grid.append(point);
  }

  for (let i = 0; i < recent.length; i++) {
    addTurn(recent[i], i);
    const group = groups.get(i);
    if (i + 1 < recent.length) drawInterval(i, group);
    if (group) addGroup(group, i);
  }

  if (selectedDeltaCoord) {
    const { x, y, delta } = selectedDeltaCoord;
    const sign = delta > 0 ? "+" : "−";
    const text = `${sign}${compact(Math.abs(delta))}`;
    const badge = el("span", "ir-trend-delta", text);
    badge.setAttribute("aria-hidden", "true");
    badge.style.left = `${x}%`;
    badge.style.top = `${y}%`;
    if (x < 22) badge.dataset.align = "start";
    else if (x > 78) badge.dataset.align = "end";
    else badge.dataset.align = "center";
    if (y <= 24) badge.dataset.place = "below";
    // Keep interactive point buttons as the trailing children so button:last-child always matches.
    grid.insertBefore(badge, points[0] ?? null);
  }

  if (hasRail) plot.classList.add("ir-trend-has-rail");
  plot.dataset.hasCompactions = String(groups.size > 0);
  plot.dataset.hasDashed = String(hasDashed);
  plot.dataset.hasMissing = String(hasMissing);
  plot.dataset.hasAutoThreshold = String(autoPct != null);

  // One tab stop enters the chart. Arrows move across plotted points; Enter activates.
  const active = points.find(b => b.getAttribute("aria-pressed") === "true") ?? points.at(-1);
  for (const point of points) point.tabIndex = point === active ? 0 : -1;
  plot.addEventListener("keydown", event => {
    const i = points.indexOf(event.target);
    if (i < 0) return;
    const pos = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: points.length - 1 }[event.key];
    if (pos == null) return;
    event.preventDefault();
    const next = points[Math.max(0, Math.min(points.length - 1, pos))];
    if (next === event.target) return;
    event.target.tabIndex = -1;
    next.tabIndex = 0;
    if (selectOnArrow) next.click();
    else next.focus();
  });

  const times = recent.map(row => row.at).filter(t => t != null);
  const multiDay = new Set(times.map(t => new Date(t).toDateString())).size > 1;
  const ticks = el("div", "ir-trend-x");
  const tickCount = Math.min(5, recent.length);
  for (let n = 0; n < tickCount; n++) {
    const i = tickCount === 1 ? 0 : Math.round(n * (recent.length - 1) / (tickCount - 1));
    const row = recent[i], text = el("span", "", `#${row.turn ?? "—"}`);
    text.style.left = `${xAt(i)}%`;
    if (tickCount > 1) {
      if (i === 0) text.dataset.edge = "start";
      else if (i === recent.length - 1) text.dataset.edge = "end";
    }
    if (row.at != null) text.append(el("small", "", formatClock(row.at, lang, multiDay)));
    ticks.append(text);
  }
  plot.append(axis, grid, ticks);
  if (tailButton) plot.append(tailButton);
  return plot;
}
