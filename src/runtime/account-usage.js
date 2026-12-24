import { element, control, icon, svgNode } from "./controls.js";
import { validAccountAlias } from "../adapters/account-alias.mjs";
import { fmtTokens, shortDay } from "./usage-analysis-stats.js";

export const accountStyle = `
.ir-usage-account { --ac-week:var(--st-agy); --ac-five:var(--st-plain); }
.ir-usage-account .ir-st-chart-head { margin-bottom:6px; }
.ir-usage-account .ir-st-caption { margin:4px 0 6px; }
.ir-usage-account-grid { display:grid; grid-template-columns:minmax(92px,1.4fr) repeat(2,minmax(72px,1fr)) minmax(93px,1.1fr); gap:6px 16px; align-items:center; padding:10px 3px; border-bottom:1px solid var(--ir-line); }
.ir-usage-account[data-history=false] .ir-usage-account-grid { grid-template-columns:minmax(88px,1.45fr) repeat(2,minmax(64px,1fr)); }
.ir-usage-account[data-history=false] .ir-usage-account-grid > :last-child { display:none; }
.ir-usage-account-grid.ir-st-head { padding-block:4px 7px; text-align:end; }
.ir-usage-account-grid.ir-st-head span:first-child { text-align:start; }
.ir-usage-account-grid .ir-st-legend-item { justify-content:flex-end; }
.ir-usage-account-grid .ir-st-cell-main { gap:4px; }
.ir-usage-account-grid .ir-usage-identity { display:flex; align-items:center; gap:8px; min-width:0; }
.ir-usage-identity .ir-rel-mark { font-size:17px; }
.ir-usage-identity .ir-st-sub { line-height:1.25; }
.ir-quota-view .ir-quota-heading { margin:14px 0 7px; }
.ir-quota-heading .ir-st-action { min-height:24px; }
.ir-quota-heading .ir-st-action[aria-pressed=true] { color:var(--foreground); background:color-mix(in srgb, var(--st-plain) 14%, var(--popover)); }
.ir-quota-heading .ir-st-action[aria-pressed=true] svg { color:var(--st-plain); }
.ir-usage-account-grid .ir-st-pills { justify-self:end; }
.ir-usage-account-grid .ir-st-pills button { padding:3px 6px; font-size:10.5px; }
.ir-usage-account-grid:has(.ir-st-name:hover) { background:color-mix(in srgb,var(--foreground) 3%,transparent); }
.ir-usage-account-grid .ir-st-name { font-size:12px; }
.ir-usage-account-grid button.ir-st-name { text-align:start; width:fit-content; border-radius:4px; gap:4px; font-weight:580; line-height:1.35; }
.ir-usage-account-grid button.ir-st-name svg { opacity:.45; }
.ir-usage-account-grid button.ir-st-name:is(:hover,:focus-visible) svg { opacity:1; color:var(--st-accent); }
.ir-usage-account-grid button.ir-st-name span { min-width:0; overflow-wrap:anywhere; }
.ir-usage-account .ir-st-pills button { overflow:hidden; text-overflow:ellipsis; }
.ir-alias-edit { background:var(--ir-soft); padding:9px 10px; border-radius:8px; margin-bottom:9px; font-size:11.5px; }
.ir-alias-fields { display:flex; gap:6px 10px; flex-wrap:wrap; align-items:center; }
.ir-alias-actions { display:flex; gap:6px; margin-inline-start:auto; }
.ir-alias-fields label { display:flex; align-items:center; gap:6px; min-width:0; }
.ir-alias-fields label:first-child { flex:1 1 185px; font-weight:550; }
.ir-alias-fields input[type=text] { flex:1; min-width:65px; padding:4px 7px; border-radius:5px; border:1px solid var(--ir-line); background:var(--popover); font-weight:400; }
.ir-alias-fields input[type=checkbox] { margin:0; accent-color:var(--st-accent); }
.ir-alias-fields button { padding:4px 7px; border-radius:5px; }
.ir-alias-fields .ir-alias-save { background:var(--popover); box-shadow:inset 0 0 0 1px var(--ir-line); font-weight:600; }
.ir-alias-edit .ir-st-caption { margin:5px 0 0; }
.ir-alias-edit .ir-local-error { margin:4px 0 0; }
.ir-usage-account-grid strong { font-weight:620; font-size:14px; line-height:1.2; }
.ir-usage-account-grid .ir-st-sub { font-size:10.5px; }
.ir-usage-account-grid .ir-st-meter { width:100%; height:4px; }
.ir-usage-account-grid .ir-st-cell-num:has(.ir-st-meter) { grid-template-columns:minmax(0,1fr) 42px; align-items:center; column-gap:9px; }
.ir-usage-account-grid .ir-st-cell-num .ir-st-meter { grid-row:1; }
.ir-usage-account-grid .ir-st-cell-num .ir-st-sub { grid-column:1/-1; }
.ir-usage-account-grid .ir-st-meter i { background:var(--dot); border-radius:inherit; }
.ir-usage-account .ir-usage-account-stale { color:light-dark(#98511b,#f4b972); }
.ir-usage-account-spark { display:block; width:100%; height:37px; }
.ir-usage-account-wait { text-align:end; color:var(--ir-dim); font-size:11px; }
.ir-usage-account .ir-st-section { padding-top:6px; }
.ir-usage-account .ir-st-chart-box { margin-top:7px; padding-block:3px; }
.ir-usage-account .ir-st-day-track { height:57px; }
.ir-usage-account .ir-st-daily { gap:clamp(1px,1.2cqi,8px); }
.ir-usage-account .ir-st-daily.ir-st-daily-dense { gap:1px; }
.ir-usage-account .ir-st-daily-dense .ir-st-day-val { padding:0; }
.ir-usage-account .ir-st-day[data-active] { background:var(--ir-soft); }
.ir-usage-account .ir-st-daily:focus-visible { outline:1px solid var(--st-accent); border-radius:4px; }
.ir-usage-account-detail { position:absolute; inset:0 0 auto; pointer-events:none; text-align:center; font-size:10.5px; color:var(--foreground); }
@container ir-stats (max-width:535px) {
  .ir-usage-account .ir-reset-label { display:none; }
}
@container ir-stats (max-width:440px) {
  .ir-usage-account-grid { grid-template-columns:minmax(68px,1fr) repeat(2,minmax(58px,.85fr)); gap:4px 8px; }
  .ir-usage-account-grid > :last-child { grid-column:1/-1; }
  .ir-usage-account-grid.ir-st-head > :last-child { grid-row:1; }
  .ir-usage-account-wait { display:none; }
  .ir-usage-account-grid .ir-usage-identity { gap:4px; }
  .ir-usage-identity .ir-rel-mark { display:none; }
  .ir-usage-account-grid .ir-st-cell-num:has(.ir-st-meter) { display:flex; flex-direction:column; align-items:end; }
  .ir-usage-account[data-history=false] .ir-usage-account-grid { grid-template-columns:minmax(68px,1.25fr) repeat(2,minmax(53px,1fr)); }
  .ir-account-meta .ir-st-env { display:none; }
  .ir-usage-account-grid .ir-st-name { font-size:11.5px; }
  .ir-usage-account-grid .ir-st-sub { font-size:10px; }
  .ir-usage-account-spark { height:26px; }
  .ir-usage-account .ir-st-daily.ir-st-daily-dense { gap:0; }
}
@container ir-stats (max-width:230px) {
  .ir-usage-account[data-history] .ir-usage-account-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; padding-inline:0; }
  .ir-usage-account-grid > :first-child { grid-column:1/-1; }
  .ir-usage-account-grid.ir-st-head > :first-child { display:none; }
  .ir-usage-identity .ir-rel-mark { display:inline-grid; font-size:14px; flex-basis:16px; }
  .ir-usage-account-grid .ir-st-sub { font-size:clamp(9px,6.6cqi,10px); }
}
`;

function sparkline(document, windows, end, hours, label) {
  const start = end-hours*3600;
  const svg = svgNode(document,"svg",{viewBox:"0 0 150 40", preserveAspectRatio:"none",
    class:"ir-usage-account-spark",role:"img","aria-label":label});
  const title = svgNode(document,"title",{});
  title.textContent = label;
  svg.append(title);
  for (const win of windows) {
    const points = (win.history ?? []).filter(([at])=>at>=start && at<=end);
    if (points.length < 2) continue;
    let path = "", prev;
    for (const [at, value, reset] of points) {
      const x = 2 + 146*(at-start)/(end-start), y = 37 - value*.34;
      // Never connect separate windows, a reset or a long gap in observations.
      const gap = !prev || at-prev.at>1800 || prev.reset && at>=prev.reset ||
        (prev.reset && reset && Math.abs(prev.reset-reset)>60) || value>prev.value;
      path += (gap ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(1) + (gap ? "h0.01" : "");
      prev = { at, value, reset };
    }
    svg.append(svgNode(document,"path",{d:path, fill:"none",stroke:win.id === "week" ? "var(--ac-week)" : "var(--ac-five)",
      "stroke-width":1.7,"stroke-linecap":"round","stroke-linejoin":"round","vector-effect":"non-scaling-stroke"}));
  }
  return svg.children.length > 1 ? svg : null;
}

const defaultName = a => (a.provider === "antigravity" ? "AGY " : "Codex ") + a.ordinal;
const accountName = a => a.alias || defaultName(a);

export function aliasEditor(document, account, l, save, close) {
  const el = (tag,cls,text) => element(document,tag,cls,text);
  const form = el("form","ir-alias-edit"), fields = el("div","ir-alias-fields");
  const label = el("label","",defaultName(account)), input = el("input");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = l("自定义名称","Custom name");
  input.value = account.alias || "";
  label.append(input);
  const share = el("label"), checkbox = el("input");
  checkbox.type = "checkbox";
  checkbox.checked = !!account.showInWidget;
  share.append(checkbox,l("在小组件显示","Show in widget"));
  const reset = control(document,l("恢复默认","Reset"),l("恢复默认名称","Restore default name"),()=>submit(""));
  reset.hidden = !account.alias;
  const cancel = control(document,l("取消","Cancel"),l("取消","Cancel"),close);
  const confirm = el("button","ir-alias-save",l("保存","Save"));
  confirm.type = "submit";
  const hint = el("div","ir-st-caption",l("最多 16 个字符。勾选后，下次同步会将名称写入小组件摘要。",
    "Up to 16 characters. If checked, the next sync includes this name in the widget file."));
  const error = el("div","ir-local-error");
  error.setAttribute("role","alert");
  error.hidden = true;
  const actions = el("div","ir-alias-actions");
  actions.append(reset,cancel,confirm);
  fields.append(label,share,actions);
  form.append(fields,hint,error);
  async function submit(name) {
    if (confirm.disabled) return;
    const widget = !!name && checkbox.checked;
    if (!validAccountAlias(name,widget)) {
      error.textContent = validAccountAlias(name,false)
        ? l("小组件名称不能包含邮箱或路径。","Remove email addresses and paths from the widget name.")
        : l("请使用不超过 16 个字符的单行名称。","Use a single line of up to 16 characters.");
      error.hidden = false;
      input.focus();
      return;
    }
    error.hidden = true;
    for (const node of form.elements) node.disabled = true;
    try { await save(name,widget); }
    catch (reason) {
      for (const node of form.elements) node.disabled = false;
      error.textContent = reason.status === 409 ? l("账号或名称已变化，请取消后重新编辑。","Account or name changed. Cancel and edit again.") :
        l("保存失败，请检查本机连接并重试。","Could not save. Check the local connection and try again.");
      error.hidden = false;
      input.focus();
    }
  }
  form.onsubmit = event => { event.preventDefault(); submit(input.value.trim()); };
  form.onkeydown = event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (event.isComposing) return;
    event.preventDefault();
    if (!confirm.disabled) close();
  };
  return form;
}

export function accountPanel(document, report, state, options, { l, num, chooseAccount, repaint, edit, toggleDaily }) {
  const el = (tag, cls, value) => element(document,tag,cls,value);
  const root = el("div","ir-usage-account");
  if (!report) root.setAttribute("aria-busy","true");
  const clock = sec => new Date(sec*1000).toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"});
  const stamp = sec => {
    const d = new Date(sec*1000);
    return d.getMonth()+1+"/"+d.getDate()+" "+clock(sec);
  };
  const current = Date.now()/1000;
  function group(key, label, options, selected, pick) {
    const wrap = el("div","ir-st-pills");
    wrap.setAttribute("role","group");
    wrap.setAttribute("aria-label",label);
    for (const [id, name] of options) {
      const btn = control(document,name,name,() => {
        if (selected !== id) pick(id);
      });
      btn.dataset.choice = key+"-"+id;
      btn.setAttribute("aria-pressed",String(selected === id));
      wrap.append(btn);
    }
    return wrap;
  }
  function legend(label, color) {
    const item = el("span","ir-st-legend-item");
    item.style.setProperty("--dot",color);
    item.append(el("i","ir-st-dot"),label);
    return item;
  }
  const hours = state.hours ?? 24;
  const showHistory = options.history && state.history;
  root.dataset.history = String(!!showHistory);
  if (report && !report.accounts.length) {
    root.append(el("div","ir-st-empty",l("请登录 Codex 或 AGY，并在 T3 中允许读取用量。",
      "Sign in to Codex or AGY and allow usage access in T3.")));
    return root;
  }
  const headers = el("div","ir-usage-account-grid ir-st-head");
  headers.append(el("span","",l("账号 / 模型池","Account / pool")),
    legend(l("5 小时","5h"),"var(--ac-five)"),legend(l("每周","Weekly"),"var(--ac-week)"),
    showHistory ? group("hours",l("额度走势","Quota history"),
      [[24,l("24 小时","24h")],[168,l("7 天","7d")]],hours,id=>{ state.hours=id; repaint(); }) : el("span"));
  root.append(headers);
  function limit(w) {
    const cell = el("div","ir-st-cell-main ir-st-cell-num");
    const expired = w?.resetsAt && w.resetsAt <= current;
    const pct = w && !expired ? Math.round(w.remaining) : null;
    const meter = el("span","ir-st-meter");
    const bar = el("i");
    bar.style.setProperty("--dot",w?.id === "week" ? "var(--ac-week)" : "var(--ac-five)");
    bar.style.width = (pct ?? 0)+"%";
    meter.append(bar);
    const reset = expired ? l("待刷新","Pending") : w?.resetsAt ? stamp(w.resetsAt) : "—";
    cell.append(el("strong","",pct == null ? "—" : pct+"%"));
    if (w) {
      const hint = el("span","ir-st-sub",reset);
      if (!expired && w.resetsAt) hint.prepend(el("span","ir-reset-label",l("重置 ","Resets ")));
      cell.append(meter,hint);
    }
    if (pct != null) cell.title = l("剩余 ","Remaining ")+pct+"%"+(w.resetsAt ? l(" · 重置 "," · Resets ")+reset : "");
    return cell;
  }
  let hasHistory = false;
  const accounts = report?.accounts ?? [];
  for (const account of accounts) {
    const {provider,checkedAt,pools} = account;
    const agy = provider==="antigravity";
    const title = accountName(account);
    const stale = checkedAt && current-checkedAt>=1800;
    const info = checkedAt ? (stale ? l("旧数据 ","Stale ") + stamp(checkedAt) : l("更新 ","Read ") + clock(checkedAt)) :
      account.status==="unsupported" ? l("暂不支持","Unsupported") : l("暂不可用","Unavailable");
    for (const pool of pools.length ? pools : [{windows:[]}]) {
      const name = agy && pool.id ? title+" · "+(pool.id==="gemini"?"Gemini":"Claude/GPT") : title;
      const row = el("div","ir-usage-account-grid"), main = el("div","ir-st-cell-main");
      const sub = el("span","ir-st-sub"+(stale ? " ir-usage-account-stale":""),info);
      sub.title = checkedAt ? stamp(checkedAt) : info;
      if (Number.isInteger(report.aliasRevision)) {
        const id = provider+"-"+account.ordinal+"-"+(pool.id ?? "none");
        const original = account.alias ? " ("+defaultName(account)+")" : "";
        const button = control(document,"",l("修改账号名称 · ","Edit account name · ")+name+original,()=>edit(account,id));
        button.className = "ir-st-name";
        button.dataset.choice = id;
        button.append(el("span","",name),icon(document,"rename"));
        main.append(button);
      } else main.append(el("span","ir-st-name",name));
      if (stale || !checkedAt || current-checkedAt>=300) main.append(sub);
      else main.title = info;
      const graph = showHistory && sparkline(document,pool.windows,current,hours,name + l(" · 过去 "," · Last ")+hours+"h");
      if (graph) hasHistory = true;
      const identity = el("div","ir-usage-identity"), mark = el("span","ir-rel-mark");
      mark.dataset.brand = provider;
      mark.setAttribute("aria-hidden","true");
      identity.append(mark,main);
      row.append(identity,limit(pool.windows.find(w=>w.id==="5h")),limit(pool.windows.find(w=>w.id==="week")),
        graph || el("span","ir-usage-account-wait",checkedAt ? l("积累中","Collecting") : "—"));
      root.append(row);
    }
  }
  if (!report) {
    for (let i=0;i<3;i++) {
      const row = el("div","ir-usage-account-grid");
      for (let j=0;j<4;j++) row.append(el("span","ir-local-placeholder"));
      row.style.minHeight="56px";
      root.append(row);
    }
  }
  if (showHistory && report && (!hasHistory || report.historyFailed)) {
    root.append(el("div","ir-st-caption",report.historyFailed ?
      l("暂时无法读取额度走势。","Quota history is unavailable.") :
      l("积累两次读数后显示走势。","History starts after two readings.")));
  }
  if (!options.daily || !report) return root;
  const codex = accounts.filter(a=>a.provider==="codex");
  if (!codex.length) return root;
  const selected = codex.find(a=>a.ordinal===state.ordinal) ?? codex[0];
  state.ordinal = selected.ordinal;
  const label = l("Codex 官方日报","Codex daily reports");
  const daily = control(document,"",label,toggleDaily);
  daily.className = "ir-report-fold";
  daily.dataset.choice = "daily";
  daily.setAttribute("aria-expanded",String(!!state.daily));
  daily.append(icon(document,"chart"),label,icon(document,"chevron"));
  root.append(daily);
  if (!state.daily) return root;
  const activity = selected?.activity;
  const section = el("div","ir-st-section");
  const top = el("div","ir-st-chart-head");
  const range = state.range ?? 7;
  if (codex.length>1) top.append(group("codex",l("Codex 账号","Codex account"),
    codex.map(a=>[a.ordinal,accountName(a)]),selected.ordinal,chooseAccount));
  else top.append(el("span","ir-st-scope",selected ? accountName(selected) : "Codex"));
  const days = activity?.days ?? [];
  const last = days.at(-1)?.day;
  const asOf = last ? l("截至 ","Through ")+last : !activity ? l("正在读取…","Reading…") : "";
  const time = el("span","ir-st-env"+(activity?.stale ? " ir-usage-account-stale":""),asOf);
  if (activity?.readAt) time.title = l("读取时间 ","Read at ")+stamp(activity.readAt);
  top.append(time,group("days",l("统计天数","Number of days"),
    [7,30,90].map(n=>[n,l(n+" 天",n+"d")]),range,id=>{ state.range=id; repaint(); }));
  section.append(top);
  root.append(section);
  if (activity?.stale) section.append(el("div","ir-st-caption ir-usage-account-stale",l(
    "日报更新失败，显示上次读数。","Could not refresh daily usage. Showing the previous report.")));
  if (activity && !last) {
    const hint = activity.status==="mismatch" ? l("登录与工作区无法核对，请检查该账号。","Check the selected login and workspace.") :
      activity.status==="unsupported" ? l("当前 Codex 登录或 CLI 不支持账号用量。","This login or CLI does not support account usage.") :
        l("官方暂未返回每日用量，请稍后刷新。","Daily activity unavailable. Try refreshing later.");
    section.append(el("div","ir-st-empty",hint));
    return root;
  }
  const counts = new Map(days.map(d=>[d.day,d.tokens]));
  const series = Array.from({length:range},(_,i)=>{
    const day = last && new Date(Date.parse(last)-(range-1-i)*86400000).toISOString().slice(0,10);
    return { day,tokens:counts.get(day) };
  });
  const reported = series.filter(s=>s.tokens!=null);
  const sum = reported.reduce((v,d)=>v+d.tokens,0), peak = Math.max(0,...reported.map(d=>d.tokens));
  const kpis = el("dl","ir-st-kpis");
  for (const [name,value] of [[l("最新报告日","Latest day"),days.at(-1)?.tokens],[l("已报合计","Reported total"),sum],
    [l("已报日均","Daily average"),Math.round(sum/(reported.length||1))],[l("单日最高","Peak day"),peak]]) {
    const card = el("div","ir-st-kpi"),val = el("dd");
    if (last) {
      val.textContent = fmtTokens(value);
      card.title = num(value)+" tokens";
    } else val.append(el("span","ir-local-placeholder"));
    card.append(el("dt","",name),val);
    kpis.append(card);
  }
  const box = el("div","ir-st-chart-box"), plot = el("div","ir-st-daily"+(range>7?" ir-st-daily-dense":""));
  for (const [i,{day,tokens}] of series.entries()) {
    const col = el("div","ir-st-day"), track = el("span","ir-st-day-track");
    const bar = el("span",day && tokens==null ? "ir-st-bar-missing" : "ir-st-bar");
    if (day) {
      col.title = day+" · "+(tokens==null ? l("无读数","No data") : num(tokens)+" tokens");
      if (tokens!=null) {
        bar.style.height = tokens ? 100*tokens/peak+"%" : "2px";
        bar.style.minHeight = "2px";
        bar.style.background = tokens ? "var(--st-plain)" : "var(--ir-soft)";
      }
    } else {
      bar.style.height="55%";
      bar.style.background="var(--ir-soft)";
    }
    const tick = el("span","ir-st-day-lbl");
    let visible = true;
    if (range>7) {
      visible = i===0 || i===range-1 || (i%Math.ceil(range/4)===0 && i<range-4);
      if (i===0 || i===range-1) col.dataset.edge=i===0?"start":"end";
    }
    if (day && visible) tick.textContent = shortDay(day);
    track.append(bar);
    col.append(el("span","ir-st-day-val",day && range===7?fmtTokens(tokens):""),track,tick);
    plot.append(col);
  }
  box.append(plot);
  if (last && range>7) {
    const detail = el("div","ir-usage-account-detail");
    detail.setAttribute("aria-live","polite");
    box.style.position = "relative";
    box.append(detail);
    plot.tabIndex = 0;
    plot.setAttribute("role","group");
    plot.setAttribute("aria-label",l("左右方向键查看每日 Token","Use arrow keys to inspect daily tokens"));
    let index = range-1;
    function highlight(i) {
      plot.children[index].removeAttribute("data-active");
      index = i;
      plot.children[index].dataset.active = "";
      detail.textContent = plot.children[index].title;
    }
    function reset() {
      plot.children[index].removeAttribute("data-active");
      detail.textContent = "";
    }
    plot.addEventListener("pointerover",event=>{
      const col = event.target.closest(".ir-st-day");
      if (col) highlight(Array.prototype.indexOf.call(plot.children,col));
    });
    plot.addEventListener("pointerleave",()=>{ if (!plot.matches(":focus")) reset(); });
    plot.addEventListener("focus",()=>highlight(index));
    plot.addEventListener("blur",reset);
    plot.addEventListener("keydown",event=>{
      if (!["ArrowLeft","ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      highlight(Math.min(range-1,Math.max(0,index+(event.key==="ArrowLeft"?-1:1))));
    });
  }
  section.append(kpis,box);
  if (last) section.append(el("div","ir-st-caption",l(
    "官方已报告 "+reported.length+"/"+range+" 天。数据可能延迟，缺失日不计入日均。请勿与本机统计相加。",
    reported.length+"/"+range+" days reported. Data may lag. Missing days are excluded from averages. Overlaps local usage.")));
  return root;
}
