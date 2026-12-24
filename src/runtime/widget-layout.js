// Shared by the phone script and the Mac preview. Units are iOS points.
// Each widget reads its own Parameter. Display preferences never change export permissions.
export const widgetPalette = {
  paper:["#FFFFFF","#131416"], ink:["#17181B","#F6F6F7"], muted:["#60636A","#B3B5BA"],
  panel:["#F2F3F6","#232427"], track:["#E0E3E8","#3B3D42"], line:["#DADDE2","#353639"],
  blue:["#1769C9","#62ACFF"], iris:["#6B4ED0","#AE98FF"], orange:["#B24F22","#F5A174"],
  warning:["#AC4C08","#FFB369"], blueSoft:["#EAF3FF","#172C44"], irisSoft:["#F1EDFF","#2C2544"],
  orangeSoft:["#FFF1E9","#3A271F"]
};

function parseParameter(parameter) {
  const tokens = String(parameter || "").trim().toLowerCase().split(/[\s,，]+/).filter(Boolean);
  const picks = [], modes = new Set(), periods = new Set(), styles = new Set();
  let invalid = false;
  for (const token of new Set(tokens)) {
    if (token === "demo") continue;
    if (["rows","cards","bars"].includes(token)) styles.add(token);
    else if (["week","5h"].includes(token)) periods.add(token);
    else if (["usage","account","all"].includes(token)) modes.add(token);
    else if (["agents","models"].includes(token)) continue;
    else {
      const match = /^(codex|antigravity|agy|gemini|claude|3p)(?::([1-9]\d*))?$/.exec(token);
      if (!match) { invalid = true; continue; }
      const [,name,n] = match;
      picks.push({ provider:name === "codex" ? "codex" : "antigravity", ordinal:n && Number(n),
        pool:name === "gemini" ? "gemini" : name === "claude" || name === "3p" ? "3p" : null });
    }
  }
  const [mode] = modes, [period] = periods, [style = "bars"] = styles;
  const agents = tokens.includes("agents"), models = tokens.includes("models");
  if (modes.size > 1 || periods.size > 1 || styles.size > 1 || (mode && period) ||
      ((agents || models) && (mode !== "usage" || (agents && models))) ||
      (mode === "account" && (picks.length > 1 || picks.some(p=>p.provider !== "codex"))) ||
      ((mode === "usage" || mode === "all") && picks.length)) invalid = true;
  return { picks,mode,period,style,agents,invalid,demo:tokens.includes("demo"),
    defaultView:tokens.every(token=>token==="demo") };
}

function displayAlias(a) {
  const name = a.alias;
  return a.status !== "revoked" && typeof name === "string" && name === name.trim() &&
    Array.from(name).length <= 16 && !/[@＠/\\\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(name) ? name : "";
}

function quotaColumns(accounts,picks) {
  const columns = [], seen = new Set();
  for (const pick of picks.length ? picks : [{}]) {
    for (const account of accounts) {
      const { provider,ordinal } = account;
      if ((pick.provider && pick.provider !== provider) || (pick.ordinal && ordinal !== pick.ordinal)) continue;
      // A missing pool must not silently substitute another pool from the same login.
      const pools = pick.pool ? [account.pools.find(p=>p.id===pick.pool) || {id:pick.pool,windows:[]}] :
        account.pools.length ? account.pools : [{id:"default",windows:[]}];
      for (const pool of pools) {
        const key = provider+":"+ordinal+":"+pool.id;
        if (seen.has(key)) continue;
        seen.add(key);
        const kind = provider === "codex" ? "codex" : pool.id;
        const name = {codex:"Codex",gemini:"Gemini","3p":"Claude/GPT"}[kind] || "AGY";
        const numbered = ordinal > 1 || accounts.filter(a=>a.provider===provider).length > 1;
        const alias = displayAlias(account);
        columns.push({ account, windows:pool.windows, kind,
          title:alias || name+(numbered ? " "+ordinal : ""),
          pool:alias && provider !== "codex" && pool.id !== "default" ? name : "",
          color:kind === "codex" ? "blue" : kind === "3p" ? "orange" : "iris" });
      }
    }
  }
  return columns;
}

const short = n => {
  for (const [unit, suffix] of [[1e9,"B"],[1e6,"M"],[1e3,"k"]]) {
    if (n >= unit) return Number((n / unit).toFixed(1)) + suffix;
  }
  return String(n);
};
const two = n => String(n).padStart(2,"0");
function clock(ts,now) {
  const date = new Date(ts*1000);
  const time = two(date.getHours())+":"+two(date.getMinutes());
  return date.toDateString() === new Date(now*1000).toDateString() ? time :
    two(date.getMonth()+1)+"/"+two(date.getDate())+" "+time;
}

function rankedUsage(rows,agents) {
  const groups = new Map();
  for (const row of rows) {
    const key = agents ? row.provider : row.provider+"/"+row.model;
    if (!groups.has(key)) groups.set(key,{provider:row.provider,models:new Map(),tokens:0});
    const group = groups.get(key);
    group.tokens += row.tokens;
    group.models.set(row.model,(group.models.get(row.model) || 0)+row.tokens);
  }
  return [...groups.values()].map(({provider,tokens,models})=>({
    provider,tokens,model:[...models].sort((a,b)=>b[1]-a[1])[0][0],more:models.size-1
  })).sort((a,b)=>b.tokens-a.tokens);
}

export function widgetSample(now) {
  const date = new Date(now*1000);
  const day = date.getFullYear()+"-"+two(date.getMonth()+1)+"-"+two(date.getDate());
  const accounts = ["codex","codex","antigravity"].map((provider,n) => ({
    provider, ordinal:n === 1 ? 2 : 1, checkedAt:now-120, status:"ready",
    pools:(n === 2 ? ["gemini","3p"] : ["default"]).map((id,i) => ({ id, windows:[
      { id:"5h", remaining:[84,42,68,12][n+i], resetsAt:now+2200*(n+i+1) },
      { id:"week", remaining:[57,39,74,29][n+i], resetsAt:now+91600*(n+i+1) }
    ] }))
  }));
  for (const [i,a] of accounts.slice(0,2).entries()) {
    a.activity = { status:"ready", readAt:now-300, days:[3,0,6,null,2,9,12].flatMap((n,j) => n == null ? [] : [{
      day:new Date(Date.parse(day)-(8-j)*86400000).toISOString().slice(0,10), tokens:n*1000000/(i+1)
    }]) };
  }
  return { writtenAt:now-60, accounts, usage:{ day, tokens:24300000, expiresAt:now+50000, readAt:now-60,
    trend:[18,12,16,31,23,14,24.3].map(n=>({ tokens:n*1000000 })), rows:[
      { provider:"codex", model:"gpt-6.3-astra", tokens:14300000 },
      { provider:"antigravity", model:"gemini-4-neon", tokens:6800000 },
      { provider:"codex", model:"gpt-6-luna", tokens:3200000 }
    ] } };
}

// Build seven slots only for display. A missing report has no token value.
function accountReport(a,data,now,t) {
  if (!a) return { message:!data.accounts.length && data.usageState === "revoked" ? t("授权已撤回","Access revoked") : t("未选择此 Codex 账号","Select this account on Mac") };
  if (a.status === "revoked") return { message:t("授权已撤回，请重选","Recheck access on Mac") };
  const r = a.activity;
  if (!r) return { message:t("请在 Mac 小组件设置勾选官方日报","Enable daily reports for this widget on Mac") };
  if (r.status === "mismatch") return { message:t("账号不匹配，请重选","Account changed. Reselect on Mac.") };
  if (r.status === "unsupported") return { message:t("暂不支持账号日报","Reports not supported") };
  const missing = { message:t("账号日报暂不可用","Daily report unavailable") };
  if (r.status !== "ready" || !Number.isFinite(r.readAt) || r.readAt <= 0 ||
      !Array.isArray(r.days) || !r.days.length || r.days.length > 7) return missing;
  const readAt = Math.min(r.readAt,data.writtenAt);
  if (now-readAt >= 86400) return { readAt, message:t("账号日报已过期，等待同步","Report expired. Waiting for sync.") };
  let previous = "";
  for (const row of r.days) {
    const day = row?.day;
    if (typeof day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || day <= previous ||
        !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day ||
        !Number.isSafeInteger(row.tokens) || row.tokens < 0) return missing;
    previous = day;
  }
  const last = r.days[r.days.length-1];
  const start = Date.parse(last.day) - 6*86400000;
  if (Date.parse(r.days[0].day) < start) return missing;
  const days = Array.from({ length:7 }, (_,i) => {
    const day = new Date(start+i*86400000).toISOString().slice(0,10);
    return r.days.find(row => row.day === day) || { day };
  });
  return { readAt, last, days, stale:r.stale === true };
}

// Native stacks and the preview use the same sizes, colors, labels and selection.
export function widgetLayout(snapshot, { parameter="", family="medium", english=false, width=338, now=Date.now()/1000, syncIssue }={}) {
  const options = parseParameter(parameter);
  const { mode, style, agents, invalid, demo } = options;
  const data = demo ? widgetSample(now) : snapshot;
  const accounts = data?.accounts || [];
  // A blank mixed-provider widget matches the weekly preview. Explicit filters
  // (including the old overview via "all") never depend on current readings.
  const weekly = options.defaultView && accounts.some(a=>a.provider==="codex") &&
    accounts.some(a=>a.provider==="antigravity");
  const { picks, period } = weekly ? parseParameter("week codex gemini") : options;
  const small = family === "small", large = family === "large" || family === "extraLarge";
  const narrow = !small && width < 320;
  const t = (zh,en)=>english ? en : zh;
  const token = n =>short(n)+t(" Token"," tokens");
  const codexName = a => displayAlias(a) || "Codex "+a.ordinal;
  const list = invalid ? [] : quotaColumns(accounts,picks);
  const capacity = small ? (picks.length ? 2 : 1) : 4;
  const visible = list.slice(0,capacity);
  const accountOnly = mode === "account";
  const usageOnly = mode === "usage" || (!accountOnly && !list.length && !picks.length);
  const usage = data?.usage?.expiresAt > now ? data.usage : null;
  const hasUsage = usage && (!usage.partial || usage.rows.length);
  let selected, report;
  if (data && !invalid && (accountOnly || (!usageOnly && !small && !hasUsage))) {
    for (const {account} of list) {
      if (account.provider !== "codex") continue;
      const candidate = accountReport(account,data,now,t);
      if (accountOnly || candidate.last) { selected = account; report = candidate; break; }
    }
    if (accountOnly && !report) report = accountReport(null,data,now,t);
  }
  const readings = accountOnly || usageOnly ? [] : visible.map(c => c.account.checkedAt || now);
  if (!accountOnly && (usageOnly || !small) && hasUsage) readings.push(usage.readAt);
  const synced = Math.min(data?.writtenAt || now, ...readings);
  const updated = Math.min(synced, report?.readAt || now);
  const stale = report?.stale || now - synced > 1800 || now - updated >= 3600;
  const times = [now+900];
  if (!accountOnly && (usageOnly || !small)) times.push(usage?.expiresAt);
  if (!accountOnly && !usageOnly) {
    for (const c of visible) for (const w of c.windows) {
      if (!period || w.id===period || (small && visible.length===1)) times.push(w.resetsAt);
    }
  }
  if (report?.last) times.push(report.readAt+86400);

  // Screen width is only a hint. iOS may give a wide display a much smaller
  // widget. Bound fixed artwork, leaving the enclosing stacks free to fit.
  const pad = small ? 12 : narrow ? 14 : 16;
  const inner = Math.min(width,small ? 148 : 324)-2*pad;
  const insetY = narrow ? (large ? 11 : 8) : large ? 17 : 12;
  const root = {kind:"column",children:[],bg:"paper",padding:[insetY,pad,insetY,pad],
    refresh:Math.min(...times.filter(v=>v>now))};
  function add(parent,node) { parent.children.push(node); return node; }
  const box = (parent,kind,attrs)=>add(parent,{kind,children:[],...attrs});
  const row = (parent,attrs)=>box(parent,"row",attrs);
  const col = (parent,attrs)=>box(parent,"column",attrs);
  const space = (parent,n)=>add(parent,{kind:"space",n});
  const text = (parent,value,size=11,color="ink",weight=0)=>add(parent,{kind:"text",value,size,color,weight});
  const icon = (parent,symbol,size,color)=>add(parent,{kind:"icon",symbol,size,color});
  function label(parent,c,size,available) {
    const name = c.pool ? c.title+" "+c.pool : c.title;
    const compact = available && available < (name.length*.58+1.5)*size;
    if (!compact) {
      icon(parent,c.kind==="codex" ? "terminal.fill" : c.kind==="3p" ? "sun.max.fill" : "sparkles",size,c.color);
      space(parent,4);
    }
    text(parent,name,compact?9:size,compact?c.color:"ink",1);
  }
  function line(parent,w,color,h=3) { return row(parent,{w,h,bg:color,radius:Math.min(h/2,3)}); }
  function divider() {
    const rule = row(root,{h:1,bg:"line"});
    space(rule);
  }
  function fill(parent,w,ratio,color,h=4) {
    add(parent,{kind:"meter",ratio,color,h,span:w});
  }
  function ticks(parent,w,value,color,h,stretch=false) {
    const count = w < 75 ? 14 : w < 110 || small ? 18 : 25;
    const gap = stretch ? (small?4:4.5) : w < 110 ? 1.5 : 2.25;
    const span = (w-(count-1)*gap)/count;
    const amount = value == null ? 0 : Math.round(value*count/100);
    const bars = row(parent);
    for (let i=0;i<count;i++) {
      if (i) space(bars,stretch?undefined:gap);
      col(bars,{w:span,h,bg:i<amount ? color : "track",radius:1});
    }
  }
  function trend(parent,days,h,w,daily=false) {
    const chart = row(parent,{chart:true});
    const max = Math.max(1,...days.map(r=>r.tokens || 0));
    for (const [index,d] of days.entries()) {
      if (index) space(chart,3);
      const bar = col(chart,{w,h});
      space(bar);
      if (daily && !d.tokens) text(bar,d.tokens===0?"0":"–",9,"muted");
      else line(bar,w,index===6?"blue":d.tokens ? "muted":"track",Math.max(2,Math.round(h*(d.tokens || 0)/max)));
    }
  }
  function reset(win,compact=false) {
    if (!win?.resetsAt) return "";
    if (win.resetsAt <= now) return t("待更新","Pending");
    const m = Math.ceil((win.resetsAt-now)/60);
    if (m < 60) return m+"m";
    if (m < 1440) return Math.floor(m/60)+"h "+m%60+"m";
    return compact ? Math.floor(m/1440)+"d "+Math.floor(m%1440/60)+"h" : clock(win.resetsAt,now);
  }
  const windowValue = win => !win || (win.resetsAt && win.resetsAt<=now) ? null : Math.round(win.remaining);
  const titleFor = id=>id==="week" ? t("每周","Week") : "5h";
  function reading(c) {
    const main = c.windows.find(w=>w.id===(period || "5h")) || (!period ? c.windows[0] : null);
    const other = main && c.windows.find(w=>w!==main);
    const value = windowValue(main);
    const hint = main ? "" : c.account.status==="revoked" ? t("需重选","Reselect") :
      c.windows.length ? t("未提供","No data") : t("暂不可用","Unavailable");
    const brief = (small && visible.length===2) || (narrow && visible.length===4);
    const secondary = other && (!period || (small && visible.length===1)) ?
      (other.id==="week" ? t(brief?"周 ":"周剩余 ","Week ") : t(brief?"5h ":"5h 剩余 ","5h "))+
        (windowValue(other)==null?"—":windowValue(other)+"%") : "";
    return {...c,main,other,secondary,value,hint,amount:value==null?"—":value+"%",
      tint:value==null?"muted":value<=15?"warning":c.color};
  }
  const cells = visible.map(reading);
  const singlePeriod = period || (cells.length && cells.every(c=>c.main?.id===cells[0].main?.id) && cells[0].main?.id);
  const title = !data && options.defaultView ? "IrisRail" : accountOnly ? t("账号用量","Account") : usageOnly ? t("今日用量","Today") :
    singlePeriod==="week" ? t("每周剩余","Weekly left") : singlePeriod==="5h" ? t("5h 剩余","5h left") : t("剩余额度","Quota left");
  const head = row(root);
  text(head,demo ? t("演示","Demo") : title,small?11:12,"ink",1);
  const ranking = usageOnly && !small && !large && hasUsage ? row(head) : null;
  if (list.length>capacity && !usageOnly && !accountOnly && !small) text(head,"  +"+(list.length-capacity),10,"muted");
  space(head);
  if (!invalid && data && !stale && !syncIssue) { icon(head,"arrow.triangle.2.circlepath",10,"muted"); space(head,4); }
  const prefix = syncIssue ? t("缓存 ","Cached ") : stale ? t("旧数据 ","Stale ") : "";
  text(head,invalid ? t("参数有误","Check input") : !data ? t("未同步","No sync") :
    prefix+clock(updated,now),small?9:10,stale||syncIssue?"warning":"muted");
  function note(message) { space(root); text(root,message,11,"muted"); space(root); }
  function deadline(c,compact) {
    if (c.hint) return c.hint;
    const prefix = singlePeriod ? "" : titleFor(c.main.id)+" ";
    const when = reset(c.main,compact);
    if (!when) return prefix.trim() || t("未提供时间","No reset time");
    if (c.value==null || prefix || compact) return prefix+when;
    return t(when+" 重置","Resets "+when);
  }
  function quotaRows() {
    const tight = cells.length>=3;
    for (const c of cells) {
      space(root);
      const item = row(root);
      label(item,c,small||tight?11:13);
      space(item);
      if (!small) {
        text(item,deadline(c,tight),tight?10:11,"muted");
        space(item,10);
      }
      text(item,c.amount,tight?14:small?17:21,c.value===null?"muted":"ink",2);
      if (!tight || cells.length===3) {
        space(root,2);
        fill(root,inner,(c.value||0)/100,c.tint,small||tight?3:5);
      }
      if (small) {
        space(root,2);
        text(root,deadline(c,true),10,"muted");
      }
      if (large && !tight && c.secondary) {
        space(root,3);
        text(root,c.secondary,10,"muted");
      }
    }
    space(root);
  }
  function singleQuota(c) {
    space(root);
    const heading = row(root);
    label(heading,c,small?12:15,small ? inner-58 : undefined);
    space(heading);
    text(heading,c.amount,small?(c.amount.length>3?20:22):30,"ink",2);
    space(root,5);
    if (style==="bars") ticks(root,inner,c.value,c.tint,small?12:14,true);
    else fill(root,inner,(c.value||0)/100,c.tint,7);
    space(root,6);
    const info = row(root);
    if (c.value!=null) {
      text(info,t("已用 ","Used ")+(100-c.value)+"%",10,"muted"); space(info);
    }
    text(info,deadline(c,small),10,"muted");
    if (c.secondary) {
      space(root,6);
      text(root,c.secondary,11,"ink",1);
    }
    space(root);
  }
  function quotaPanel() {
    if (!cells.length) { note(t("未找到所选账号或模型池","Selected account or pool not found")); return; }
    if (cells.length===1 && (small || style!=="cards")) { singleQuota(cells[0]); return; }
    if (style==="rows" || (small && style==="cards")) { quotaRows(); return; }
    space(root);
    const strip = row(root,{top:true});
    const count = cells.length, cards = style==="cards", tight = small || count>=3;
    const gap = cards ? (tight?5:8) : tight ? 10 : 22;
    const w = Math.floor((inner-gap*(count-1))/count);
    const inset = !cards ? 0 : count===4 ? 3 : tight ? 6 : 10;
    const showOther = cells.some(c=>c.secondary);
    const condensed = tight || (!large && showOther);
    for (const [i,c] of cells.entries()) {
      if (i) {
        if (!cards && count===2) {
          space(strip); col(strip,{w:1,h:large?90:76,bg:"line"}); space(strip);
        } else space(strip);
      }
      const py = condensed && showOther ? 4 : 7;
      const cell = col(strip,cards ? {w:count>1?w:0,grow:count===1,bg:c.color+"Soft",radius:13,padding:[py,inset,py,inset]} : {});
      const title = row(cell,{w:count>1?w-2*inset:0,h:condensed?14:16});
      const n = w-2*inset;
      label(title,c,tight?10:condensed?12:13,n);
      space(cell,large&&!narrow?7:cards?2:3);
      const amount = row(cell,{h:condensed?27:cards?31:35});
      text(amount,c.amount,condensed?(small||count===4?19:23):cards?26:30,c.value==null?"muted":cards?c.tint:"ink",2);
      if (cards && !tight && c.value!=null) {
        space(amount);
        text(amount,t("已用 ","Used ")+(100-c.value)+"%",10,"muted");
      }
      space(cell,cards?3:4);
      if (cards) fill(cell,n,(c.value||0)/100,c.tint,6);
      else ticks(cell,n,c.value,c.tint,condensed?9:12);
      space(cell,large&&!tight?7:5);
      text(cell,deadline(c,tight),tight?10:11,"muted");
      if (showOther) {
        space(cell,2);
        text(cell,c.secondary || " ",small?9:10,"muted");
      }
    }
    space(root);
  }
  function usageFooter() {
    if (small) return;
    const footer = row(root);
    if (report) {
      text(footer,codexName(selected)+t(" 账号 · 截至 "," · Through ")+report.last.day+t(" · 有延迟"," · Delayed"),10,"muted");
      space(footer);
      text(footer,t("当日 ","")+token(report.last.tokens),11,"ink",1);
    } else if (hasUsage) {
      text(footer,t("本机今日 ","Mac today ")+token(usage.tokens),11,"ink",1);
      space(footer);
      if (usage.partial) text(footer,t("部分数据","Partial"),10,"warning");
      else trend(footer,usage.trend,14,5);
    } else if (data.usage) text(footer,t("今日待同步","Sync pending"),10,"muted");
  }
  function accountPanel() {
    if (!report?.last) { note(report?.message || t("暂无日报","No report")); return; }
    if (large && !accountOnly) space(root,12);
    else space(root);
    const caption = row(root);
    icon(caption,"terminal.fill",12,"blue"); space(caption,5);
    text(caption,codexName(selected)+t(" · 官方日报",small?" · Daily":" · Daily report"),small?10:12,"ink",1);
    const body = row(root);
    const left = col(body);
    space(left,4);
    text(left,token(report.last.tokens),small?19:26,"ink",2);
    space(left,2);
    text(left,t("截至 ","Through ")+report.last.day+(small?"":t(" · 有延迟"," · Delayed")),10,"muted");
    if (small) { space(root,8); trend(root,report.days,25,10,true); }
    else {
      space(body);
      trend(body,report.days,43,narrow?10:13,true);
      space(root,8);
      const summary = row(root);
      const reported = report.days.filter(r=>r.tokens!=null);
      text(summary,reported.length===7 ? t("近 7 天","7 days") :
        t("近 7 天已报 "+reported.length+" 天 · 短横线为缺报",reported.length+"/7 days · Dash = no report"),10,"muted");
      space(summary);
      text(summary,token(reported.reduce((n,r)=>n+r.tokens,0)),11,"ink",1);
    }
    if (large && accountOnly) {
      space(root,10);
      divider();
      for (const d of report.days) {
        space(root);
        const item = row(root);
        text(item,d.day,12,"muted"); space(item);
        text(item,d.tokens == null ? "–" : d.tokens+t(" Token"," tokens"),12,"ink",1);
      }
    }
    space(root);
  }
  function tokenPanel() {
    if (!hasUsage) {
      note(data?.usageState==="revoked" ? t("用量授权已撤回","Access revoked") : data?.usage ?
        t("等待读取今日用量","Waiting for today’s data") : t("尚无用量摘要","No usage summary"));
      return;
    }
    const rows = rankedUsage(usage.rows,agents);
    const parts = key => usage.rows.reduce((sum,r)=>sum+(r[key]||0),0);
    const inferred = parts("inferred"), conflicts = parts("conflicts");
    const warning = [inferred && t("推断 ","Inferred ")+short(inferred),
      conflicts && t("模型待确认 ","Unconfirmed ")+short(conflicts)].filter(Boolean).join(" · ");
    const daily = "Mac · "+(usage.partial?t("部分数据","Partial"):usage.day.slice(5));
    const scope = agents?t("按提供方","By agent"):t("按模型","By model");
    const seven = usage.trend.reduce((n,r)=>n+r.tokens,0);
    const maximum = small?1:large?(usageOnly?6:4):2;
    const items = rows.slice(0,maximum);
    const extra = rows.length-items.length;
    const extraLabel = t("另 "+extra+" 项","+"+extra+" more");
    const compact = small || (large && !usageOnly);
    const split = !large && !small && style==="bars";
    const solo = split && items.length===1;
    const roomy = large && !usageOnly && !narrow && items.length<=2;
    const cards = style==="cards" && items.length===2 && !large;
    const total = token(usage.tokens);
    const leftWidth = Math.floor(inner*.4);
    const titleSize = small || split ?
      Math.min(small?18:22,Math.floor((small?inner:leftWidth)/(total.length*.57))) :
      roomy?26:compact?22:24;
    const details = r=>{
      const model = english ? ({"其他":"Other","模型待确认":"Unconfirmed","未知模型":"Unknown"}[r.model] || r.model) : r.model;
      const name = r.provider==="codex" ? "Codex" : "AGY";
      const ratio = usage.tokens ? r.tokens/usage.tokens : 0;
      return {name,model:model+(r.more?" +"+r.more:""),color:name==="Codex"?"blue":"iris",
        pct:usage.tokens?Math.round(ratio*100)+"%":"—",ratio};
    };
    if (ranking) text(ranking,"  ·  "+scope+(extra?"  "+items.length+"/"+rows.length:""),10,"muted");
    if (!large || usageOnly) space(root);
    if (roomy) {
      const title = row(root);
      text(title,t("今日用量","Today"),12,"ink",1);
      space(title);
      text(title,daily,10,usage.partial?"warning":"muted");
      space(root,9);
    }
    const header = row(root,{top:!split && !roomy});
    const left = col(header,split?{w:leftWidth}:{});
    text(left,total,titleSize,"ink",2);
    if (!roomy) {
      if (split) space(left,2);
      text(left,daily,10,usage.partial?"warning":"muted");
    }
    if (small || split) {
      space(left,small?6:9);
      trend(left,usage.trend,small?16:21,small?9:11);
      space(left,3);
      text(left,t("近 7 天 ","7 days ")+short(seven)+(usage.partial?" *":""),10,"muted");
    } else {
      space(header);
      const activity = col(header);
      trend(activity,usage.trend,large&&usageOnly?40:roomy?32:compact&&narrow?18:23,12);
      space(activity,2);
      text(activity,t("近 7 天 ","7 days ")+short(seven)+(usage.partial?" *":""),10,"muted");
    }
    if (split) space(header,narrow?9:12);
    else if (!small) space(root,narrow?5:roomy?14:8);
    const w = split?inner-leftWidth-(narrow?9:12):inner;
    const panel = split ? col(header,{grow:true,bg:"panel",radius:13,padding:solo?[11,11,11,11]:[8,10,8,10]}) :
      cards ? row(root) : root;
    if (large && usageOnly) {
      space(root,8);
      const hint = row(root);
      text(hint,scope,12,"muted",1);
      space(hint);
      text(hint,t("今日占比","Today’s share"),10,"muted");
    }
    if (!items.length) {
      space(panel,6);
      const empty = row(panel);
      text(empty,t("今日暂无记录","No activity today"),11,"muted");
      space(empty);
    }
    for (const [idx,r] of items.entries()) {
      const { name,model,color,pct,ratio } = details(r);
      if (cards) {
        if (idx) space(panel);
        const half = Math.floor((inner-8)/2);
        const card = col(panel,{w:half,bg:color+"Soft",radius:10,padding:[6,8,6,8]});
        const heading = row(card);
        text(heading,agents?name:model,10,"ink",1); space(heading);
        text(heading,pct,10,color,1);
        space(card,1);
        const values = row(card);
        text(values,short(r.tokens),14,"ink",2);
        space(values);
        text(values,agents ? (r.more ? t((r.more+1)+" 个模型",(r.more+1)+" models") : model) : name,9,"muted");
        space(card,3);
        fill(card,half-16,ratio,color);
      } else if (solo) {
        text(panel,agents?name:model,12,"ink",1);
        space(panel,2);
        text(panel,agents?model:name,10,"muted");
        space(panel,9);
        const values = row(panel);
        text(values,short(r.tokens),12,"ink",1);
        space(values);
        text(values,pct,11,color,1);
        space(panel,4);
        fill(panel,w-22,ratio,color,4);
      } else if (split) {
        if (idx) space(panel,7);
        const entry = row(panel);
        text(entry,agents?name:model,11,"ink",1); space(entry);
        text(entry,short(r.tokens),11,"ink",1);
        const meta = row(panel);
        text(meta,agents?model:name,10,"muted"); space(meta);
        text(meta,pct,10,"muted");
        space(panel,3);
        fill(panel,w-20,ratio,color,3);
      } else {
        if (small || large && usageOnly) space(panel);
        else if (idx) space(panel,compact&&narrow?3:roomy?9:compact?5:7);
        const entry = row(panel);
        if (!small) {
          icon(entry,r.provider==="codex"?"terminal.fill":"sparkles",11,color);
          space(entry,5);
        }
        text(entry,agents?name:model,small?10:12,"ink",1);
        if (!small) text(entry,"  "+(agents?model:name),10,"muted");
        space(entry);
        text(entry,small?pct:short(r.tokens)+"   "+pct,small?10:12,"ink",1);
        if (!small) { space(panel,roomy?5:2); fill(panel,inner,ratio,color,roomy?4:3); }
      }
    }
    if (!small && (warning || (large && extra))) {
      space(root,4);
      const footer = row(root);
      if (warning) text(footer,warning+t(" Token"," tokens"),9,"warning");
      if (large && extra) { space(footer); text(footer,extraLabel,10,"muted"); }
    }
    space(root);
  }

  if (invalid) note(t("请检查小组件参数","Check the widget parameter"));
  else if (!data) {
    const [message,help] = {
      cloud:[t("iCloud 不可用","iCloud unavailable"),t("检查云盘和 Scriptable 权限","Check iCloud Drive settings")],
      missing:[t("未找到同步文件","File not found"),t("检查 Scriptable 文件夹","Check the Scriptable folder")],
      download:[t("摘要尚未下载","Download pending"),t("在「文件」中选「保留下载」","Choose Keep Downloaded in Files")],
      read:[t("摘要读取失败","Read failed"),t("请在 Scriptable 中重试","Run IrisRail in Scriptable")],
      format:[t("摘要格式异常","Invalid summary"),t("请在 Mac 上重新同步","Sync again on Mac")]
    }[syncIssue] || [t("等待 Mac 同步","Waiting for Mac"),t("请检查 iCloud 和 IrisRail","Check iCloud and IrisRail")];
    space(root);
    text(root,message,14,"ink",1);
    space(root,5);
    text(root,help,10,"muted");
    space(root);
  } else if (accountOnly) accountPanel();
  else if (usageOnly) tokenPanel();
  else {
    quotaPanel();
    if (!large) usageFooter();
    else if (report || data.usage || data.usageState) {
      divider();
      if (report) accountPanel();
      else { space(root); tokenPanel(); }
    }
  }
  return root;
}
