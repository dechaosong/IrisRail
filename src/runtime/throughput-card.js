import { formatTps, rateNumber, tpsHistoryMs, tpsWindowMs } from "../adapters/throughput.mjs";
import { element, iconButton, svgNode } from "./controls.js";

const count = tpsHistoryMs / tpsWindowMs;
const width = 350, height = 80, inset = 4;
const x = index => inset + index * (width - 2 * inset) / (count - 1);

function ceiling(peak) {
  if (!peak) return 1;
  const unit = 10 ** Math.floor(Math.log10(peak));
  return [1, 2, 5, 10].find(step => step * unit >= peak) * unit;
}

export function throughputCard(document) {
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const svg = (tag, attrs) => svgNode(document, tag, attrs);
  const card = el("section", "ir-metric-section ir-spark-card");
  const head = el("div", "ir-metric-title");
  const help = el("div", "ir-rate-help");
  help.id = "ir-throughput-help"; help.hidden = true;
  const helpButton = iconButton(document, "info", "查看统计口径", () => {
    help.hidden = !help.hidden;
    helpButton.setAttribute("aria-expanded", String(!help.hidden));
  });
  helpButton.setAttribute("aria-controls", help.id); helpButton.setAttribute("aria-expanded", "false");
  const unit = el("small", "ir-rate-unit", "tok/s");
  head.append(el("strong", "", "吞吐速率"), unit, helpButton);
  const stats = el("dl", "ir-spark-stats");
  function metric(cls, label) {
    const column = el("div", cls), value = el("dd", "ir-reading");
    column.append(el("dt", "ir-reading-label", label), value);
    stats.append(column);
    return value;
  }
  const current = metric("ir-current-rate", "近 5 秒速率");
  const mean = metric("ir-mean-rate", "近 3 分钟均值");
  const session = metric("ir-session-rate", "会话均值");
  const sessionValue = el("span"), coverage = el("small", "ir-rate-coverage");
  coverage.title = "已统计轮数 / 已结束轮数";
  session.append(sessionValue, coverage);
  const formula = el("p", "ir-rate-formula");
  help.append(el("p", "", "近 5 秒速率按主会话观测到的输出计算。近 5 秒没有新样本或任务已停止时显示 0。流式输出先估算，收到用量回执后校准。"),
    el("p", "", "近 3 分钟均值包含空闲时间，图中用虚线表示。"),
    el("p", "", "会话均值只计入用量和运行时间完整的已结束主轮次。部分轮次缺数据时显示已统计轮数，没有可统计的轮次时显示 —。"), formula);
  const graph = el("div", "ir-spark-grid"), axis = el("div", "ir-spark-axis");
  const axisLabels = [el("span"), el("span"), el("span", "", "0")];
  axis.append(...axisLabels); axis.setAttribute("aria-hidden", "true");
  const plot = el("div", "ir-spark-plot");
  plot.tabIndex = 0; plot.setAttribute("role", "slider");
  plot.setAttribute("aria-label", "最近 3 分钟的输出速度");
  plot.setAttribute("aria-valuemin", "1"); plot.setAttribute("aria-valuemax", String(count));
  const drawing = svg("svg", { class: "ir-spark", viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", "aria-hidden": true });
  const defs = svg("defs", {}), gradient = svg("linearGradient", { id: "ir-spark-fill", x2: "0%", y2: "100%" });
  for (const [offset, opacity] of [[0, .25], [1, .015]]) gradient.append(svg("stop", { offset, "stop-color": "currentColor", "stop-opacity": opacity }));
  defs.append(gradient); drawing.append(defs);
  for (const y of [inset, height / 2, height - inset]) drawing.append(svg("line", { x1: inset, x2: width - inset, y1: y, y2: y, class: "ir-spark-gridline" }));
  const area = svg("path", { fill: "url(#ir-spark-fill)" }), line = svg("path", { class: "ir-spark-line" });
  const meanLine = svg("line", { x1: inset, x2: width - inset, class: "ir-spark-mean" });
  const cursor = svg("line", { y1: inset, y2: height - inset, class: "ir-spark-guide" });
  const marker = svg("circle", { r: 2.8, fill: "currentColor" });
  drawing.append(area, meanLine, line, cursor, marker);
  let chart, scale, selected;
  const caption = el("small", "ir-spark-caption");
  const y = value => height - inset - (height - 2 * inset) * value / scale;
  function select(index) {
    if (!chart) return;
    selected = index;
    const i = index ?? count - 1, point = chart.points[i], seconds = (count - i) * tpsWindowMs / 1000;
    const text = `${seconds}–${seconds - tpsWindowMs / 1000} 秒前 · ${formatTps(point)}`;
    caption.textContent = index != null ? text : "每 5 秒一个点";
    plot.setAttribute("aria-valuenow", String(i + 1)); plot.setAttribute("aria-valuetext", text);
    marker.setAttribute("cx", x(i)); marker.setAttribute("cy", y(point.value));
    cursor.setAttribute("x1", x(i)); cursor.setAttribute("x2", x(i)); cursor.style.display = index == null ? "none" : "";
  }
  for (let i = 0; i < count; i++) {
    const left = i ? (x(i - 1) + x(i)) / 2 : 0, right = i + 1 < count ? (x(i) + x(i + 1)) / 2 : width;
    const hit = svg("rect", { x: left, y: 0, width: right - left, height, fill: "transparent", "data-spark-point": i });
    hit.addEventListener("pointerenter", () => select(i));
    drawing.append(hit);
  }
  plot.addEventListener("pointerleave", () => select(undefined));
  plot.addEventListener("blur", () => select(undefined));
  plot.addEventListener("keydown", event => {
    const i = selected ?? count - 1, next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: count - 1 }[event.key];
    if (next !== undefined) { event.preventDefault(); select(Math.max(0, Math.min(next, count - 1))); }
  });
  const empty = el("p", "ir-spark-empty", "近 3 分钟暂无输出记录");
  empty.hidden = true;
  plot.append(drawing);
  const time = el("div", "ir-spark-time");
  time.setAttribute("aria-hidden", "true");
  for (const label of ["3 分钟前", "2 分钟前", "1 分钟前", "现在"]) time.append(el("span", "", label));
  graph.append(axis, plot, time);
  const foot = el("div", "ir-spark-foot");
  foot.append(el("span", "ir-spark-key", "输出速率"), el("span", "ir-spark-key ir-mean-key", "3 分钟均值"), caption);
  card.append(head, stats, empty, graph, foot, help);
  function reading(node, rate) {
    const next = rate ? rateNumber(rate.value) : "—";
    if (node.textContent !== next) node.textContent = next;
    node.closest("dd").toggleAttribute("data-missing", !rate);
  }
  let lastCoverage;
  return { node: card, update(rate, next, totals, waitingHint) {
    reading(current, rate); reading(mean, next?.average); reading(sessionValue, totals);
    const covered = totals && totals.turns < totals.totalTurns ? `${totals.turns}/${totals.totalTurns} 轮` : "";
    if (lastCoverage !== covered) { coverage.textContent = covered; lastCoverage = covered; }
    current.toggleAttribute("data-live", !!rate?.value);
    if (Boolean(waitingHint) !== current.hasAttribute("title")) {
      if (waitingHint) {
        current.title = waitingHint;
        current.setAttribute("aria-label", `${formatTps(rate)} · ${waitingHint}`);
      } else {
        current.removeAttribute("title");
        current.removeAttribute("aria-label");
      }
    }
    const calculation = totals ? `${totals.tokens.toLocaleString("en-US")} tokens ÷ ${Number((totals.durationMs / 1000).toFixed(3))} s = ${formatTps(totals)}` : "";
    if (formula.textContent !== calculation) formula.textContent = calculation;
    const idle = !!next && !rate?.value && !next.points.some(point => point.value > 0);
    graph.hidden = foot.hidden = !next || idle;
    empty.hidden = !idle;
    card.dataset.idle = String(idle);
    if (!next || idle) { chart = null; selected = undefined; return; }
    if (chart === next) return;
    chart = next;
    scale = ceiling(Math.max(...next.points.map(point => point.value)));
    axisLabels[0].textContent = String(scale); axisLabels[1].textContent = String(Number((scale / 2).toPrecision(3)));
    const path = next.points.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(point.value).toFixed(2)}`).join(" ");
    line.setAttribute("d", path); area.setAttribute("d", `${path} L${x(count - 1)} ${height - inset} H${inset} Z`);
    meanLine.setAttribute("y1", y(next.average.value)); meanLine.setAttribute("y2", y(next.average.value));
    select(selected);
  } };
}
