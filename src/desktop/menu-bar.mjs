import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { validAccountAlias } from "../adapters/account-alias.mjs";

const execute = promisify(execFile);
const invalid = () => { throw Error("invalid_menu_bar"); };
const count = value => Number.isSafeInteger(value) && value >= 0;
function compact(value) {
  for (const [scale, suffix] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]]) {
    if (value >= scale) return Number((value / scale).toFixed(1)) + suffix;
  }
  return String(value);
}

// Only a validated, user-entered menu alias can replace a fixed provider name.
export function menuText(data, now = Date.now()) {
  const { english, used, five, week, tokens } = data;
  if (![english, used, data.focused].every(v => typeof v === "boolean")) invalid();
  const items = [], sections = [], lines = ["Iris for T3 Code"];
  const brands = { codex: "Codex", antigravity: "Antigravity", claude: "Claude", opencode: "OpenCode", other: english ? "Other" : "其他" };
  for (const option of [data.labels, data.hideMark, data.active]) {
    if (option !== undefined && typeof option !== "boolean") invalid();
  }
  if (data.icon !== undefined && (typeof data.icon !== "string" || !Object.hasOwn(brands, data.icon))) invalid();
  const display = values => data.labels === false ? values.map(w => w.value).join("/") :
    values.map(w => w.short + " " + w.value).join("  ");
  const mode = used ? english ? "used" : "已用" : english ? "left" : "剩余";
  function reading(window, short, long) {
    if (window !== null && (!Number.isFinite(window?.remaining) || window.remaining < 0 || window.remaining > 100 ||
      !count(window.reset) || window.reset > 8640000000000000 || typeof window.stale !== "boolean")) invalid();
    const expired = window?.reset && window.reset <= now;
    const status = window && (window.stale || expired) ? english ? "Previous" : "上次读数" : "";
    const percent = window ? (used ? 100 - window.remaining : window.remaining) : null;
    const value = window ? Math.round(percent) + "%" : "—";
    const reset = window?.reset && !expired ? new Date(window.reset).toLocaleString(english ? "en-US" : "zh-CN",
      { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "";
    const hint = reset ? reset + (english ? " reset" : " 重置") : "";
    lines.push(long + " " + mode + "   " + value + (status ? "   " + status : "") + (hint ? "    " + hint : ""));
    return { short, value, percent, label: long, status, hint };
  }
  function windows(source) {
    const values = [];
    if (source.five !== undefined) values.push(reading(source.five, "5h", english ? "5 hours" : "5 小时"));
    if (source.week !== undefined) values.push(reading(source.week, "7d", english ? "7 days" : "7 天"));
    return values;
  }
  if (data.sources === undefined) {
    const rows = windows({ five, week });
    if (rows.length || data.icon) {
      items.push({ icon: data.icon, text: display(rows) });
      sections.push({ icon: data.icon, name: brands[data.icon] ?? (english ? "Current model" : "当前模型"), rows });
    }
  } else {
    const { sources } = data;
    if (!Array.isArray(sources) || sources.length > 16 || five !== undefined || week !== undefined) invalid();
    const pools = { default: "", gemini: "Gemini", "claude-gpt": "Claude / GPT" };
    for (const source of sources) {
      const { brand, pool, number, alias } = source ?? {};
      if (typeof brand !== "string" || !Object.hasOwn(brands, brand) || typeof pool !== "string" || !Object.hasOwn(pools, pool) ||
        (pool !== "default" && brand !== "antigravity") || !count(number) || number > 999) invalid();
      if (alias !== undefined && !validAccountAlias(alias, false)) invalid();
      const duplicate = number && sources.some(other => other !== source && !other?.alias &&
        other?.brand === brand && other.pool === pool);
      const name = alias || brands[brand] + (duplicate ? " " + number : "") + (pools[pool] ? " · " + pools[pool] : "");
      lines.push(name);
      const values = windows(source);
      sections.push({ icon: brand, name, rows: values });
      if (items.length < 3) items.push({ icon: brand, text: display(values) });
    }
    if (sources.length > 3) items.push({ text: "+" + (sources.length - 3) });
  }
  let today;
  if (tokens !== undefined) {
    const state = { off: english ? "Local usage disabled" : "未开启本机用量统计",
      loading: english ? "Reading…" : "正在读取…", unavailable: english ? "Unavailable" : "暂无数据" };
    const known = count(tokens?.total) && typeof tokens.partial === "boolean";
    if (!known && !(typeof tokens === "string" && Object.hasOwn(state, tokens))) invalid();
    items.push({ text: "Σ" + (known ? compact(tokens.total) : "—"), tokens: true });
    const label = english ? "Today’s tokens" : "今日 Token";
    const value = known ? tokens.total.toLocaleString("en-US") + (tokens.partial ? english ? " (partial)" : "（部分）" : "") : state[tokens];
    today = { label, value };
    lines.push((english ? "Today's tokens on this Mac   " : "本机今日 Token   ") + value);
  }
  // Never leave an invisible, unclickable status item when all fields are off.
  const mark = !data.hideMark || !items.length;
  const heading = english ? (used ? "Used" : "Remaining") : mode + "额度";
  return { title: items.map(item => item.text).filter(Boolean).join("  "), items, mark, active: mark && data.active === true,
    sections, today, lines, mode: sections.some(s => s.rows.length) ? heading : "",
    open: english ? "Show T3 Code" : "显示 T3 Code" };
}

async function launch() {
  // Compile only on opt-in. Keep the executable until AppKit has resolved its bundle path.
  const folder = await mkdtemp(join(tmpdir(), "irisrail-menu-"));
  const file = join(folder, "IrisRailMenu");
  try {
    const source = fileURLToPath(new URL("menu-bar.m", import.meta.url));
    await execute("/usr/bin/xcrun", ["clang", "-Os", "-fobjc-arc", "-framework", "AppKit", source, "-o", file], { timeout: 30000 });
    const assets = fileURLToPath(new URL("../runtime/providers/", import.meta.url));
    const child = spawn(file, [assets], { stdio: ["pipe", "pipe", "inherit"] });
    child.stdin.on("error", () => child.kill());
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.once("close", () => rm(folder, { recursive: true, force: true }).catch(error => console.error("Iris menu cleanup:", error.code)));
    return child;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

export function menuBarService({ start = launch, active = () => true, changed = () => {} } = {}) {
  let helper, owner, pending, ready, last, generation = 0, closed = false;
  let revision = randomUUID(), retry, retryDelay = 2000, readyAt;
  function stop() {
    generation++;
    clearTimeout(retry);
    owner?.removeEventListener("abort", lost);
    owner = last = ready = readyAt = null;
    const child = helper;
    helper = null;
    child?.stdin.end();
  }
  // Sleep can expire the owning window or interrupt AppKit before it says
  // ready. Ask a currently authorized window for fresh display data. Never
  // relaunch from the previous owner's cached values.
  function lost() {
    if (readyAt != null && Date.now() - readyAt >= 60000) retryDelay = 2000;
    stop();
    if (closed || !active()) return;
    retry = setTimeout(() => {
      revision = randomUUID();
      changed();
    }, retryDelay);
    retry.unref?.();
    retryDelay = Math.min(retryDelay * 2, 60000);
  }
  async function update(body, { valid, signal }) {
    if (!valid() || closed || !active()) throw Error("window");
    if (body.enabled === false) { stop(); return { enabled: false }; }
    if (body.enabled !== true) invalid();
    const text = JSON.stringify(menuText(body));
    if (owner && owner !== signal && !body.focused) return { enabled: true };
    if (owner !== signal) {
      owner?.removeEventListener("abort", lost);
      owner = signal;
      owner.addEventListener("abort", lost, { once: true });
    }
    const epoch = ++generation;
    if (!helper) {
      // Keep one launch until the latest update can claim its child. A
      // cached usage report may arrive in the very same microtask queue.
      pending ??= start();
      let child;
      try { child = await pending; }
      finally { if (epoch === generation || !owner) pending = null; }
      if (epoch !== generation || !valid() || closed || !active()) {
        if (!owner || epoch === generation) child.kill();
        return { enabled: false };
      }
      clearTimeout(retry);
      helper = child;
      child.once("exit", () => { if (helper === child) lost(); });
      ready = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { child.kill(); reject(Error("menu_timeout")); }, 6000);
        child.stdout.once("data", () => {
          clearTimeout(timeout);
          if (helper === child) readyAt = Date.now();
          resolve();
        });
        child.once("exit", () => { clearTimeout(timeout); reject(Error("menu_closed")); });
      });
      child.stdout.resume();
      child.stdin.write(text + "\n");
      last = text;
    } else if (text !== last) {
      helper.stdin.write(text + "\n");
      last = text;
    }
    await ready;
    return { enabled: true };
  }
  return { update, stop, revision: () => revision, async close() { closed = true; stop(); await pending?.catch(() => {}); } };
}
