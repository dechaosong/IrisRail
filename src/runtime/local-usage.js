import { usagePreferences, widgetPanel, widgetStyle } from "./widget-settings.js";
import { accountPanel, accountStyle, aliasEditor } from "./account-usage.js";
import { element, control, icon } from "./controls.js";
import { usageStats, fmtTokens, barMaxHeight, shortDay } from "./usage-analysis-stats.js";

const style = accountStyle + widgetStyle + `
.ir-stats .ir-usage-scope { display: inline-grid; grid-template-columns: repeat(3, minmax(0, 1fr)); flex: none; width: min(264px, 100%); }
.ir-local { --st-agy: #27ad91; min-width: 0; }
.ir-local-options, .ir-local-options label { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.ir-local-options { gap: 5px 12px; color: var(--ir-dim); font-size: 11.5px; }
.ir-local-options label { cursor: pointer; }
.ir-local-options label:has(:checked), .ir-local-options label:hover { color: var(--foreground); }
.ir-local-options label:has(:disabled) { color: var(--ir-dim); opacity: .6; cursor: default; }
.ir-local-options input { margin: 0; accent-color: var(--st-accent); }
.ir-local .ir-st-scope-bar { min-height: 22px; }
.ir-local-error { color: light-dark(#98511b,#f4b972); font-size: 11.5px; margin-bottom: 8px; }
.ir-local .ir-st-row { grid-template-columns: minmax(0,1fr) repeat(3, minmax(56px, 14%)); }
.ir-local .ir-st-head span:not(:first-child) { text-align: end; }
.ir-local .ir-st-sub { white-space: normal; overflow-wrap: anywhere; }
.ir-local .ir-st-name-text { overflow-wrap: anywhere; white-space: normal; }
.ir-local .ir-st-name { gap: 6px; }
.ir-local .ir-st-mark i { background: var(--dot); }
.ir-local .ir-st-dot { display: inline-block; }
.ir-local .ir-st-empty { margin-top: 8px; }
.ir-local-placeholder { display: inline-block; width: 55%; height: .75em; border-radius: 4px; background: var(--ir-soft); }
.ir-local .ir-st-kpi dd .ir-local-placeholder { width: 65%; }
.ir-local-checks { margin-top: 12px; }
.ir-local-checks .ir-st-caption { margin: 3px 0; }
@container ir-stats (max-width: 405px) {
  .ir-stats .ir-usage-scope button { padding: 4px 2px; font-size: clamp(9px, 3.9cqi, 11px); }
  .ir-st-top .ir-local-meta { width: 100%; justify-content: space-between; }
  .ir-local .ir-st-row { grid-template-columns: minmax(0,1fr) 60px; gap: 6px; }
  .ir-local .ir-st-row .ir-local-part { display: none; }
  .ir-local .ir-st-name-text { font-size: 11.5px; }
  .ir-local .ir-st-day-val { font-size: clamp(8px,3.2cqi,9px); letter-spacing: -.035em; }
  .ir-local .ir-st-coverage summary { display: grid; grid-template-columns: auto 1fr; }
  .ir-local .ir-st-coverage summary span:last-child { grid-column: 1/-1; min-height: 1.4em; }
  .ir-local .ir-st-chart-head:not(.ir-st-table-bar):not(.ir-usage-account *) { display: grid; }
  .ir-local .ir-st-legend { min-height: 1.45em; }
}
`;

const total = row => row.input + row.output;
const sum = (rows, value = total) => rows.reduce((n, row) => n + value(row), 0);
const label = p => p === "codex" ? "Codex" : "AGY";
const fill = p => p === "codex" ? "var(--st-plain)" : "var(--st-agy)";
const signed = n => (n < 0 ? "−" : "") + fmtTokens(Math.abs(n));
const byProvider = (rows, p) => sum(rows.filter(r => r.provider === p));
const reportLifetime = 300000;

// Stop showing a cached percentage at its reset, even if the view was
// opened shortly before it. A failed refresh still waits for the next cycle.
function cacheDeadline(report, at) {
  let deadline = at + reportLifetime;
  const include = time => { if (time > at) deadline = Math.min(deadline,time); };
  if (!report.accounts) include(report.readAt * 1000 + reportLifetime);
  for (const account of report.accounts ?? []) {
    include(account.checkedAt * 1000 + reportLifetime);
    include(account.activity?.readAt * 1000 + 3600000);
    for (const pool of account.pools) {
      for (const win of pool.windows) include(win.resetsAt * 1000);
    }
  }
  return deadline;
}

export function usageScope(document, panel, actions) {
  const el = (tag, cls, value) => element(document, tag, cls, value);
  const page = el("div", "ir-analysis ir-stats"), top = el("div", "ir-st-top");
  const tabs = el("div", "ir-st-pills ir-usage-scope"), heading = el("h2");
  const meta = el("div", "ir-st-meta"), localMeta = el("div", "ir-st-meta ir-local-meta");
  const sessions = el("div"), local = el("div", "ir-local");
  panel.classList.add("ir-usage-page");
  page.translate = false;
  const tools = el("div","ir-usage-tools"), settings = el("div","ir-usage-options"), phone = el("div","ir-widget");
  top.append(actions.desktopWindow ? tabs : heading, meta, localMeta);
  if (actions.desktopWindow) top.append(tools);
  page.append(top,settings,phone,sessions,local);
  panel.append(el("style", "", style), page);
  const syncSessions = usageStats(document, panel, actions, { page, meta, sessions });

  const cache = actions.reportCache;
  let revision, lang, source = "sessions", period = "7", report, reportDate, selected, request, timer;
  let accountState = {}, editor, aliasRequest, preferences = {}, saving = false, preferenceError = false;
  const l = (cn, en) => lang === "en" ? en : cn;
  const num = n => n.toLocaleString(lang);
  const caption = text => el("div", "ir-st-caption", text);
  function button(cls, run) {
    const b = control(document, "", "", run);
    b.className = cls;
    return b;
  }
  function nameButton(node, name, title = name) {
    node.textContent = name;
    node.title = title;
    node.setAttribute("aria-label", title);
  }
  const sessionsTab = button("", () => choose("sessions")), localTab = button("", () => choose("localUsage"));
  const accountTab = button("", () => choose("accountUsage"));
  tabs.setAttribute("role", "group");
  tabs.append(sessionsTab, localTab, accountTab);
  const gear = button("ir-st-action",()=>choose(source === "options" ? "sessions" : "options"));
  const widget = button("ir-st-action",()=>choose(source === "widget" ? "sessions" : "widget"));
  const widgetText = el("span");
  gear.append(icon(document,"gear"));
  widget.append(icon(document,"phone"),widgetText);
  tools.append(gear,widget);
  const syncWidget = widgetPanel(document, phone, actions, l);
  async function configure(feature, enabled) {
    if (saving || !revision) return;
    saving = true;
    preferenceError = false;
    sync(true,lang);
    try { await actions.configureUsage(feature,enabled,revision); }
    catch { preferenceError = true; }
    finally {
      saving = false;
      if (!settings.hidden && page.isConnected) sync(true,lang);
    }
  }
  function choose(next) {
    if (source === next || (["localUsage","accountUsage"].includes(next) && !revision)) return;
    preferenceError = false;
    clear();
    local.hidden = true;
    source = next;
    panel.scrollTop = 0;
    sync(true, lang);
  }

  const stamp = el("span", "ir-st-env"), refresh = button("ir-st-action", () => load("manual"));
  const refreshText = document.createTextNode("");
  refresh.append(icon(document, "refresh"), refreshText);
  localMeta.append(stamp, refresh);
  const filters = el("div", "ir-st-filters"), periods = el("div", "ir-st-pills"), options = el("div", "ir-local-options");
  periods.setAttribute("role", "group");
  for (const id of ["1", "7", "full"]) {
    const b = button("", () => {
      if (period === id) return;
      period = id;
      load();
    });
    b.dataset.period = id;
    periods.append(b);
  }
  function toggle() {
    const input = el("input"), title = el("span"), wrap = el("label");
    input.type = "checkbox";
    input.onchange = () => load();
    wrap.append(input, title);
    options.append(wrap);
    return { input, title, wrap };
  }
  const disabledSwitch = toggle(), checkSwitch = toggle();
  const scopeBar = el("div", "ir-st-scope-bar"), status = el("span", "ir-st-scope");
  const clearDay = button("ir-st-chip", () => { selected = null; paint(); });
  status.setAttribute("role", "status");
  scopeBar.append(status, clearDay);
  const error = el("div", "ir-local-error"), content = el("div");
  error.setAttribute("role", "alert");
  filters.append(periods, options);
  local.append(filters, scopeBar, error, content);

  function labels() {
    heading.textContent = l("用量统计", "Usage statistics");
    gear.title = l("统计选项","Usage options");
    widgetText.textContent = widget.title = l("手机小组件","Phone widget");
    for (const b of [gear,widget]) b.setAttribute("aria-label",b.title);
    tabs.setAttribute("aria-label", l("统计来源", "Usage source"));
    nameButton(sessionsTab, l("T3 会话", "T3 sessions"));
    nameButton(localTab, l("本机用量", "This Mac"));
    nameButton(accountTab, l("账号用量", "Accounts"));
    refreshText.data = refresh.title = l("刷新", "Refresh");
    refresh.setAttribute("aria-label", refresh.title);
    periods.setAttribute("aria-label", l("日期范围", "Date range"));
    nameButton(periods.children[0], l("今天", "Today"));
    nameButton(periods.children[1], l("近 7 天", "7d"), l("近 7 天", "Last 7 days"));
    nameButton(periods.children[2], l("前 7 天", "Prev 7d"), l("过去 7 个完整自然日", "Previous 7 full days"));
    disabledSwitch.title.textContent = l("含已停用实例", "Include disabled");
    disabledSwitch.input.setAttribute("aria-label", l("含已停用实例的历史", "Include disabled instances"));
    checkSwitch.title.textContent = l("核对 Magpie 和 Kaboo", "Check Magpie and Kaboo");
    checkSwitch.wrap.title = l("仅读取本机记录进行核对，不重复计入总量。", "Compare local records without adding their totals.");
  }

  function cancel() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }
  function clear() {
    cancel();
    editor?.remove();
    editor = null;
    report = selected = null;
    stamp.textContent = status.textContent = error.textContent = "";
    stamp.removeAttribute("title");
    clearDay.hidden = error.hidden = true;
    nameButton(clearDay, "");
    content.removeAttribute("aria-busy");
    content.replaceChildren();
  }
  function sync(visible, language) {
    const next = actions.localRevision?.();
    const scopeChanged = revision !== next, translated = lang !== language;
    const options = actions.usageOptions?.() ?? {};
    const prefChanged = ["accountUsage","localUsage","daily","history"].some(k=>preferences[k] !== options[k]);
    preferences = options;
    lang = language;
    if (translated) labels();
    if (cache.revision !== next) {
      cache.entries.clear();
      cache.revision = next;
    }
    if (scopeChanged) {
      clear();
      accountState = {};
      disabledSwitch.input.checked = checkSwitch.input.checked = false;
      revision = next;
      if (source !== "widget" && source !== "options" && !saving) source = "sessions";
    }
    if (!visible && !document.hidden) source = "sessions";
    const isSession = source === "sessions";
    const needsOptIn = !isSession && source !== "widget" && !preferences[source];
    const showOptions = visible && (source === "options" || needsOptIn);
    const optionsKey = [showOptions,source,lang,revision,saving,preferenceError].join("/");
    if (settings.dataset.view !== optionsKey || prefChanged) {
      settings.hidden = !showOptions;
      settings.dataset.view = optionsKey;
      settings.replaceChildren();
      if (showOptions) usagePreferences(document,settings,source,preferences,l,configure,saving,!!revision,preferenceError);
    }
    if (actions.desktopWindow) syncWidget(visible && source === "widget", lang, next);
    for (const [b,kind] of [[gear,"options"],[widget,"widget"]]) {
      const pressed = String(source === kind);
      if (b.getAttribute("aria-pressed") !== pressed) b.setAttribute("aria-pressed",pressed);
    }
    for (const [tab, id] of [[sessionsTab,"sessions"],[localTab,"localUsage"],[accountTab,"accountUsage"]]) {
      const disabled = id !== "sessions" && !revision;
      const title = disabled ? l("请先连接 IrisRail 桌面版", "Connect to IrisRail desktop first") : tab.textContent;
      if (tab.title !== title) tab.title = title;
      if (tab.disabled !== disabled) tab.disabled = disabled;
      const pressed = String(source === id);
      if (tab.getAttribute("aria-pressed") !== pressed) tab.setAttribute("aria-pressed", pressed);
    }
    sessions.hidden = meta.hidden = !isSession;
    const wasVisible = !local.hidden;
    local.hidden = localMeta.hidden = !visible || isSession || showOptions || source === "widget";
    syncSessions(visible && isSession, lang);
    if (local.hidden) {
      if (wasVisible) clear();
      return;
    }
    filters.hidden = scopeBar.hidden = source === "accountUsage";
    if (!wasVisible) load();
    else if (source === "accountUsage" && !request && !aliasRequest && report?.aliasRevision < actions.aliasRevision() &&
        accountState.lastAliasRead !== actions.aliasRevision()) load("aliases");
    else if (translated && (request || report)) paint();
  }

  // Share only projected reports between settings and the modal in this window.
  // Hiding either surface still clears its DOM and cancels work and timers.
  function schedule(deadline) {
    const midnight = new Date();
    midnight.setHours(24,0,0,0);
    timer = setTimeout(() => load("auto"), Math.max(1, Math.min(deadline,midnight.getTime()) - Date.now()));
  }
  async function load(mode = "open") {
    cancel();
    const account = source === "accountUsage";
    const date = new Date().toDateString();
    const includeDisabled = disabledSwitch.input.checked, compare = checkSwitch.input.checked;
    const params = account ? { ordinal:accountState.ordinal } :
      { days:period === "1" ? 1 : 7, completed:period === "full", includeDisabled, compare };
    const key = account ? source : JSON.stringify(params);
    if (cache.date !== date) {
      cache.entries.clear();
      cache.date = date;
    }
    if (reportDate !== date) {
      report = selected = null;
      reportDate = date;
    }
    error.hidden = true;
    const saved = cache.entries.get(key);
    let deadline;
    function remember() {
      const at = Date.now();
      deadline = cacheDeadline(report,at);
      if ((mode === "select" || mode === "aliases") && saved) deadline = Math.min(deadline,saved.deadline);
      cache.entries.set(key, { report, at, deadline });
    }
    if (mode === "open") {
      report = saved?.report;
      selected = null;
      const active = account && report?.accounts.find(a=>a.provider === "codex" &&
        (accountState.ordinal == null || a.ordinal === accountState.ordinal));
      if (saved && Date.now() >= saved.at && Date.now() < saved.deadline && (!preferences.daily || !active || active.activity)) {
        if (account && report.aliasRevision < actions.aliasRevision()) return load("aliases");
        refresh.disabled = false;
        content.removeAttribute("aria-busy");
        paint();
        schedule(saved.deadline);
        return;
      }
    }
    const controller = request = new AbortController();
    refresh.disabled = true;
    content.setAttribute("aria-busy", "true");
    if (account || !report || mode === "open") paint();
    if (report) status.textContent = l("正在更新，仍显示上次读数…", "Refreshing, showing previous values…");
    try {
      const read = async options => {
        const result = await actions.readReport(source, revision, options, controller.signal);
        controller.signal.throwIfAborted();
        if (result?.revision !== revision || actions.localRevision() !== revision) throw Error("usage_scope_changed");
        return result;
      };
      if (account && !report) {
        report = await read({ cachedOnly:true });
        if (date !== new Date().toDateString()) return load();
        paint();
        const now = Date.now()/1000;
        const fresh = report.accounts.every(a=>a.checkedAt && now - a.checkedAt < 300 &&
          !a.pools.some(p=>p.windows.some(w=>w.resetsAt <= now && w.resetsAt > a.checkedAt)));
        const active = report.accounts.find(a=>a.provider === "codex" && (params.ordinal == null || params.ordinal === a.ordinal));
        if (fresh && (!preferences.daily || !active || active.activity)) {
          remember();
          return;
        }
      }
      if (mode === "select") params.activityOnly = true;
      if (mode === "aliases") {
        accountState.lastAliasRead = actions.aliasRevision();
        params.cachedOnly = true;
      }
      if (mode === "manual") params.force = true;
      const result = await read(params);
      if (date !== new Date().toDateString()) return load();
      report = result;
      remember();
      if (!account && !report.days.some(d => d.day === selected)) selected = null;
      paint();
    } catch {
      if (controller.signal.aborted) return;
      error.hidden = false;
      error.textContent = report ? l("刷新失败，仍显示上次读数。", "Refresh failed. Showing previous values.") :
        l("读取失败，请检查本机连接和用量授权。", "Could not read usage. Check the connection and permissions.");
      status.textContent = "";
      if (!report) content.replaceChildren();
      else if (account) paint();
    } finally {
      if (request === controller) {
        request = null;
        refresh.disabled = false;
        content.removeAttribute("aria-busy");
        schedule(deadline ?? Date.now()+reportLifetime);
      }
    }
  }

  function dot(provider, text) {
    const item = el("span", "ir-st-legend-item");
    item.style.setProperty("--dot", fill(provider));
    item.append(el("i", "ir-st-dot"), text);
    return item;
  }
  function placeholder() {
    const node = el("span", "ir-local-placeholder");
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  function tokenText(n, cls) {
    const value = el("span", cls, fmtTokens(n));
    value.title = num(n) + " tokens";
    return value;
  }
  function cards(rows) {
    const grid = el("dl", "ir-st-kpis");
    for (const [name, key] of [[l("Token 合计","Total tokens"),null],[l("累计输入","Total input"),"input"],
      [l("缓存读取","Cache read"),"cached"],[l("累计输出","Total output"),"output"]]) {
      const card = el("div", "ir-st-kpi"), value = el("dd", key ? "" : "ir-local-total");
      if (rows) {
        const n = key ? sum(rows, r=>r[key]) : sum(rows);
        value.textContent = fmtTokens(n);
        card.title = num(n) + " tokens";
      } else value.append(placeholder());
      card.append(el("dt", "", name), value);
      grid.append(card);
    }
    return grid;
  }
  function coverage(rows, open) {
    const details = el("details", "ir-st-coverage"), summary = el("summary"), body = el("div", "ir-st-cov-body");
    details.open = open;
    summary.append(el("span", "ir-st-cov-title", l("统计覆盖", "Coverage")));
    if (rows) {
      const input = sum(rows, r=>r.input), cached = sum(rows, r=>r.cached);
      const output = sum(rows, r=>r.output), reasoning = sum(rows, r=>r.reasoning);
      const history = report.includeDisabled ? l("含停用历史", "Including disabled") :
        report.disabled ? l("不含停用历史", "Disabled excluded") : "";
      summary.append(el("span", "", [report.providers.map(label).join(" + "), history,
        l("推理 ", "Reasoning ") + fmtTokens(reasoning)].filter(Boolean).join(" · ")));
      body.append(el("p", "", l(
        "合计 " + num(input+output) + " tokens。输入 " + num(input) + "，含缓存读取 " + num(cached) + "。输出 " + num(output) + "，含推理 " + num(reasoning) + "。",
        "Total " + num(input+output) + " tokens. Input " + num(input) + " includes " + num(cached) + " cached. Output " + num(output) + " includes " + num(reasoning) + " reasoning.")));
      body.append(el("p", "", l("来自本机获准读取的 Codex 或 AGY 日志，包含 T3 以外的请求。", "Includes requests outside T3 in the authorized local Codex or AGY logs.")));
    } else summary.append(placeholder());
    details.append(summary, body);
    return details;
  }
  function chart(days, active, current) {
    const section = el("div", "ir-st-section"), head = el("div", "ir-st-chart-head"), legend = el("div", "ir-st-legend");
    const single = period === "1";
    head.append(el("h3", "", single ? l("按提供方统计", "By provider") : l("每日 Token", "Daily tokens")), legend);
    const box = el("div", "ir-st-chart-box"), plot = el("div", "ir-st-daily");
    const peak = Math.max(1,...days.map(total));
    for (const p of active) {
      const n = current ? byProvider(current.rows,p) : sum(days, d=>byProvider(d.rows,p));
      const item = dot(p, label(p) + " " + fmtTokens(n));
      item.title = label(p) + " · " + num(n) + " tokens";
      legend.append(item);
    }
    if (single) {
      const meter = el("div", "ir-st-meter");
      for (const p of active) {
        const part = el("i");
        part.style.width = 100 * byProvider(days[0].rows,p) / peak + "%";
        part.style.background = fill(p);
        meter.append(part);
      }
      section.append(head, meter);
      return section;
    }
    for (const d of days.length ? days : Array(7).fill(null)) {
      const track = el("span", "ir-st-day-track"), bar = el("span", "ir-st-bar");
      const col = d ? button("ir-st-day", () => {
        selected = selected === d.day ? null : d.day;
        paint(d.day);
      }) : el("div", "ir-st-day");
      const n = d && total(d);
      if (d) {
        col.dataset.day = d.day;
        col.setAttribute("aria-pressed", String(d.day === selected));
        const breakdown = active.map(p => label(p) + " " + num(byProvider(d.rows,p)));
        col.title = [d.day, num(n)+" tokens", ...breakdown].join(" · ");
        col.setAttribute("aria-label", col.title);
        bar.style.height = Math.max(2,Math.round(barMaxHeight*n/peak)) + "px";
        for (const p of active) {
          const amount = byProvider(d.rows,p);
          if (!amount) continue;
          const part = el("i");
          part.style.height = (100*amount/n) + "%";
          part.style.background = fill(p);
          bar.append(part);
        }
      }
      if (!n) bar.style.background = "var(--ir-soft)";
      if (!d) bar.style.height = "55%";
      track.append(bar);
      col.append(el("span", "ir-st-day-val", d ? fmtTokens(n) : ""), track, el("span", "ir-st-day-lbl", d ? shortDay(d.day) : ""));
      plot.append(col);
    }
    box.append(plot);
    section.append(head, box);
    return section;
  }
  function models(rows) {
    const block = el("div"), head = el("div", "ir-st-chart-head ir-st-table-bar");
    head.append(el("h3", "", l("模型用量", "Usage by model")), el("span","ir-st-count",
      rows ? l(rows.length+" 项", rows.length+" entries") : ""));
    const table = el("div", "ir-st-table"), cols = el("div", "ir-st-row ir-st-head");
    cols.append(el("span","",l("模型","Model")), el("span","ir-local-part",l("输入","Input")),
      el("span","ir-local-part",l("输出","Output")), el("span","",l("合计","Total")));
    table.append(cols);
    const grand = rows && sum(rows);
    for (const r of rows || [null,null,null]) {
      const row = el("div", "ir-st-row");
      if (!r) {
        for (const cell of cols.children) {
          const ph = el("span",cell.className);
          ph.append(placeholder());
          row.append(ph);
        }
      } else {
        const name = lang === "en" ? ({ "未知模型":"Unknown model", "模型待确认":"Conflicting model", "其他":"Other" }[r.model] ?? r.model) : r.model;
        const main = el("div", "ir-st-cell-main"), text = el("span", "ir-st-name");
        text.append(el("i","ir-st-dot"), el("span", "ir-st-name-text", label(r.provider) + " / " + name));
        row.style.setProperty("--dot", fill(r.provider));
        main.append(text);
        if (r.model === "codex-auto-review") main.append(el("span","ir-st-sub",l("自动审查的服务名，实际模型未知。","Auto-review service. Underlying model unknown.")));
        if (r.inferred) {
          const note = el("span","ir-st-sub",l("按编号或网关匹配 ","Matched by ID or gateway "));
          note.append(tokenText(r.inferred));
          main.append(note);
        }
        if (r.conflicts) main.append(el("span","ir-st-sub",l("模型名有分歧，用量只计一次。","Conflicting names. Counted once.")));
        const amount = el("span","ir-st-cell-num ir-st-amount"), mark = el("span","ir-st-mark"), bar = el("i");
        bar.style.width = (grand ? total(r)/grand*100 : 0) + "%";
        mark.append(bar);
        amount.append(tokenText(total(r),"ir-st-amount-val"), mark);
        row.title = l("输入 ","Input ") + num(r.input) + l(" · 输出 "," · Output ") + num(r.output) + l(" · 合计 "," · Total ") + num(total(r));
        row.append(main, tokenText(r.input,"ir-st-cell-num ir-local-part"),tokenText(r.output,"ir-st-cell-num ir-local-part"),amount);
      }
      table.append(row);
    }
    block.append(head,table);
    return block;
  }
  function checks(rows, current) {
    const { magpie, kaboo, days, providers } = report;
    const section = el("div", "ir-st-section ir-local-checks");
    section.append(el("h3", "", l("本机核对", "Local checks")));
    if (providers.includes("codex")) {
      const line = caption(l("Magpie 仅核对总周期。匹配 ", "Magpie over the full range. Matched "));
      if (magpie?.available) {
        line.append(num(magpie.matched) + l(" 条，另有 ", " records. Excluded "), tokenText(magpie.tokens), l(" Token 未纳入。", " additional tokens."));
      } else line.textContent = l("未读到 Magpie 用量。", "Magpie usage unavailable.");
      section.append(line);
    }
    for (const p of providers) {
      const vals = (current ? [current] : days).map(d => kaboo?.days[d.day]?.[p]);
      const diff = vals.every(Number.isFinite) ? byProvider(rows,p) - sum(vals, n=>n) : null;
      const line = caption("Kaboo / " + label(p) + " · " + (diff == null ? l("数据不足", "Missing data") :
        diff ? l("本机减快照 ", "Local minus snapshot ") + signed(diff) : l("总量一致", "Totals match")));
      if (diff) line.title = num(diff) + " tokens";
      section.append(line);
    }
    return section;
  }
  function editAccount(account,id) {
    if (aliasRequest) return;
    editor?.remove();
    const scope = revision, version = report.aliasRevision;
    const { provider,ordinal } = account;
    const close = () => {
      form.remove();
      if (editor !== form) return;
      editor = null;
      content.querySelector('[data-choice="'+id+'"]')?.focus({preventScroll:true});
    };
    const form = aliasEditor(document,account,l,async (alias,showInWidget) => {
      aliasRequest = true;
      let value;
      try {
        value = await actions.saveAccountAlias({revision:scope,aliasRevision:version,provider,ordinal,alias,showInWidget});
      } finally { aliasRequest = false; }
      if (scope !== actions.localRevision() || value.revision !== scope) return close();
      for (const data of new Set([cache.entries.get("accountUsage")?.report,report])) {
        if (data?.revision !== scope || data.aliasRevision !== version) continue;
        const target = data.accounts.find(a=>a.provider===provider && a.ordinal===ordinal);
        if (target) Object.assign(target,{alias:value.alias,showInWidget:value.showInWidget});
        data.aliasRevision = value.aliasRevision;
      }
      if (source === "accountUsage" && !local.hidden) paint();
      close();
    },close);
    editor = form;
    content.before(form);
    const input = form.querySelector("input");
    input.focus();
    input.select();
  }
  function paint(focusDay) {
    if (source === "accountUsage") {
      clearDay.hidden = true;
      stamp.textContent = report ? new Date(report.readAt*1000).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"}) : "";
      stamp.title = stamp.textContent ? l("读取时间 ","Read at ")+stamp.textContent : "";
      const chooseAccount = ordinal => {
        accountState.ordinal = ordinal;
        if (report.accounts.find(a=>a.provider==="codex" && a.ordinal===ordinal)?.activity && !request) paint();
        else load("select");
      };
      const focus = content.getRootNode().activeElement;
      const choice = content.contains(focus) && focus.dataset.choice;
      const chart = content.contains(focus) && focus.matches(".ir-st-daily");
      content.replaceChildren(accountPanel(document, report, accountState, l, num, chooseAccount, paint, editAccount, preferences));
      if (choice || chart) content.querySelector(chart ? ".ir-st-daily" : '[data-choice="'+choice+'"]')?.focus({ preventScroll:true });
      return;
    }
    const { days = [], issues = [], providers = [], excluded = [], disabled } = report ?? {};
    const current = days.find(d => d.day === selected);
    const rows = current?.rows ?? report?.rows;
    const opened = content.querySelector("details")?.open ?? false;
    for (const b of periods.children) b.setAttribute("aria-pressed",String(period === b.dataset.period));
    disabledSwitch.input.disabled = disabled === 0 && !disabledSwitch.input.checked;
    disabledSwitch.wrap.title = disabledSwitch.input.disabled ? l("没有可用的停用实例历史","No disabled instances available") : disabledSwitch.input.getAttribute("aria-label");
    clearDay.hidden = !current;
    if (current) nameButton(clearDay, shortDay(current.day)+" ×", l("清除日期筛选","Clear date filter"));
    const nodes = [];
    if (report) {
      const clock = new Date(report.readAt * 1000).toLocaleTimeString("en-GB", { timeZone:report.timeZone, hour:"2-digit", minute:"2-digit" });
      stamp.textContent = report.timeZone + " · " + clock;
      stamp.title = l("读取时间 ","Read at ") + clock;
      const range = current?.day ?? (days.length === 1 ? days[0].day : days[0].day + " – " + days.at(-1).day);
      status.textContent = range + " · " + num(sum(rows, r=>r.records)) + l(" 条记录", " records");
    } else {
      stamp.textContent = "";
      stamp.removeAttribute("title");
      status.textContent = l("正在读取本机用量…", "Reading local usage…");
    }
    if (report && !providers.length) {
      content.replaceChildren(el("div","ir-st-empty",l("请先在 T3 的提供方设置中允许读取用量。", "Allow usage access in T3 provider settings.")));
      return;
    }
    if (report?.partial) {
      const describe = {
        missing:l("未找到来源", "Source missing"), legacy:l("旧日志缺少请求回执", "Legacy history without receipts"),
        missingId:l("缺少请求标识", "Missing IDs"), missingTime:l("缺少请求时间", "Missing timestamps"),
        duplicate:l("重复记录的用量有差异", "Conflicting duplicate counts"),
        gateway:l("网关记录不完整", "Incomplete gateway log"), gatewayMismatch:l("网关用量不一致", "Gateway counts differ"),
        malformed:l("记录格式异常", "Malformed records"), schema:l("不支持的数据库", "Unsupported database"),
        unreadable:l("文件不可读", "Unreadable files"), compression:l("压缩日志不可读", "Unreadable compressed history")
      };
      const reasons = [...excluded.map(label), ...issues.map(key => describe[key] ?? key)];
      nodes.push(el("div", "ir-local-error", l("数据不完整", "Partial coverage") + " · " + reasons.join(", ")));
      if (!rows.length) { content.replaceChildren(...nodes); return; }
    }
    nodes.push(cards(rows), coverage(rows, opened), chart(days,providers,current), models(rows));
    if (checkSwitch.input.checked && report) nodes.push(checks(rows,current));
    content.replaceChildren(...nodes);
    if (focusDay) content.querySelector('[data-day="' + focusDay + '"]')?.focus({ preventScroll:true });
  }
  return sync;
}
