import { widgetDesigner } from "./widget-preview.js";
import { element, control, icon } from "./controls.js";

export const widgetStyle = `
.ir-usage-tools, .ir-w-actions, .ir-w-title, .ir-w-options, .ir-w-params, .ir-w-choice { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.ir-usage-tools { margin-inline-start:auto; }
.ir-stats .ir-usage-tools .ir-st-action { min-height:26px; font-size:11.5px; }
.ir-usage-tools button[aria-pressed=true] { color:var(--foreground); background:color-mix(in srgb, var(--st-plain) 15%, var(--popover)); }
.ir-usage-tools .ir-st-action svg { color:inherit; width:14px; height:14px; }
.ir-widget, .ir-usage-options { font-size:12px; line-height:1.48; min-width:0; }
.ir-widget h3, .ir-usage-options h3 { font-weight:600; font-size:13px; }
.ir-w-title { justify-content:space-between; margin:12px 0 7px; }
.ir-widget .ir-st-caption, .ir-usage-options .ir-st-caption { font-size:11.5px; margin:5px 0 8px; }
.ir-w-title .ir-st-caption { margin:0; }
.ir-w-actions { margin-top:10px; }
.ir-widget .ir-w-actions .ir-st-action { white-space:normal; padding:6px 10px; }
.ir-widget .ir-w-actions .ir-w-main { margin-inline-start:auto; background:var(--primary); color:var(--primary-foreground,var(--background)); font-weight:550; }
.ir-widget .ir-w-actions [disabled], .ir-usage-options button:disabled { opacity:.5; cursor:default; }
.ir-widget .ir-w-stop { color:light-dark(#a33732,#f59491); }
.ir-w-options { gap:7px 15px; margin:6px 0; }
.ir-w-choice { cursor:pointer; gap:5px; max-width:100%; }
.ir-w-choice input { margin:0; accent-color:var(--st-accent); }
.ir-w-choice:has(:disabled) { color:var(--ir-dim); cursor:default; }
.ir-widget .ir-setting-row, .ir-usage-options .ir-setting-row { padding:10px 12px; }
.ir-widget .ir-setting-hint, .ir-usage-options .ir-setting-hint { font-size:11.5px; }
.ir-widget .ir-setting-label, .ir-usage-options .ir-setting-label { font-size:12.5px; }
.ir-w-form { min-width:0; border:none; margin:0; padding:0; }
.ir-w-help { color:var(--ir-dim); padding-top:8px; margin-top:11px; border-top:1px solid var(--ir-line); }
.ir-w-help summary { cursor:pointer; font-weight:550; color:var(--foreground); }
.ir-widget .ir-w-params button { display:inline-flex; align-items:center; gap:4px; padding:3px 6px; font-size:11px; border-radius:5px; background:var(--ir-soft); user-select:text; }
.ir-widget .ir-w-params svg { width:12px; height:12px; }
.ir-widget .ir-local-error { margin:7px 0; }
.ir-widget a { color:inherit; text-decoration:underline; text-underline-offset:2px; }
.ir-w-designer { min-width:0; margin:8px 0 12px; }
.ir-w-designer .ir-w-title { margin-top:14px; }
.ir-w-demo { display:grid; grid-template-columns:minmax(0,1.4fr) minmax(180px,1fr); gap:14px; align-items:center; }
.ir-w-stage { display:grid; place-items:center; container-type:inline-size; min-width:0; }
.ir-w-stage .ir-w-preview { font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif; font-variant-numeric:tabular-nums; border-radius:22px; box-shadow:inset 0 0 0 1px var(--ir-line); }
.ir-w-stage .ir-w-preview:not([data-size=small]) { zoom:min(1,calc(100cqi / 334px)); }
.ir-w-designer .ir-st-pills { border-radius:12px; }
.ir-w-designer .ir-st-pills button { font-size:11.5px; padding:4px 7px; }
.ir-w-filters { display:flex; flex-direction:column; align-items:start; gap:7px; min-width:0; }
.ir-w-pools { display:flex; gap:5px; flex-wrap:wrap; max-width:100%; }
.ir-w-pools button { padding:3px 6px; border:1px solid var(--ir-line); font-size:11.5px; border-radius:6px; }
.ir-w-pools button[aria-pressed=true] { border-color:color-mix(in srgb,var(--st-plain) 60%,transparent); background:color-mix(in srgb,var(--st-plain) 13%,transparent); }
.ir-w-pools button:disabled { opacity:.45; }
.ir-w-output { display:flex; align-items:center; gap:8px; margin:12px 0 4px; }
.ir-w-parameter { font-size:11.5px; color:var(--ir-dim); }
.ir-w-output code { flex:1; min-width:0; user-select:all; font-size:12px; color:var(--foreground); font-family:var(--font-mono,monospace); }
.ir-w-output button { flex:none; }
@container ir-stats (max-width:505px) {
  .ir-w-demo { grid-template-columns:1fr; gap:10px; }
  .ir-w-filters { flex-direction:row; flex-wrap:wrap; }
}
@container ir-stats (max-width:690px) {
  .ir-stats .ir-st-top:has(.ir-usage-tools) .ir-st-meta { order:3; width:100%; justify-content:end; }
}
@container ir-stats (max-width:385px) {
  .ir-w-parameter { display:none; }
  .ir-stats .ir-usage-tools { gap:3px; }
  .ir-stats .ir-usage-tools button { padding:4px 6px; }
  .ir-stats .ir-usage-tools button span { display:none; }
  .ir-stats .ir-st-top .ir-usage-scope { width:calc(100% - 70px); }
  .ir-stats .ir-st-top .ir-usage-scope button { font-size:clamp(9px,3.65cqi,11px); padding:4px 0; }
  .ir-widget .ir-setting-copy, .ir-usage-options .ir-setting-copy { flex-basis:115px; }
}
`;

function row(document,label,hint,action) {
  const item = element(document,"div","ir-setting-row"), copy = element(document,"div","ir-setting-copy");
  copy.append(element(document,"div","ir-setting-label",label));
  if (hint) copy.append(element(document,"div","ir-setting-hint",hint));
  item.append(copy);
  if (action) item.append(action);
  return item;
}

export function usagePreferences(document,root,source,options,l,configure,saving,ready,failed) {
  const el = (tag, cls, value) => element(document, tag, cls, value);
  const all = source === "options";
  const head = el("div","ir-w-title");
  head.append(el("h3","",all ? l("统计选项","Usage options") : source === "localUsage" ?
    l("查看这台 Mac 的模型用量","See model usage on this Mac") : l("按账号查看额度","View quota by account")));
  root.append(head);
  const section = el("div","ir-setting-section");
  function toggle(key,label,hint,disabled = false) {
    const button = control(document,"",label,()=>configure(key,!options[key]));
    button.className = "ir-switch";
    button.dataset.feature = key;
    button.setAttribute("role","switch");
    button.setAttribute("aria-checked",String(!!options[key]));
    button.disabled = !ready || saving || disabled;
    button.append(el("span"));
    section.append(row(document,label,hint,button));
  }
  if (all || source === "localUsage") toggle("localUsage",l("本机用量","This Mac"),
    l("打开时读取已授权的 Codex、AGY 本机记录，按模型统计 Token。结果缓存 5 分钟。",
      "Read authorized Codex and AGY logs on demand. Model totals are cached for 5 minutes."));
  if (all || source === "accountUsage") {
    toggle("accountUsage",l("账号用量","Accounts"),
      l("查看 5 小时和每周剩余额度、重置时间。点击账号名可设置别名。",
        "View 5-hour and weekly limits and reset times. Click a name to edit it."));
    if (all) {
      toggle("history",l("记录额度走势","Record quota history"),
        l("开启账号用量后可选。仅在本机保存最近 7 天的额度读数，无需额外查询。",
          "Requires Accounts. Keep seven days of existing quota readings on this Mac without extra requests."),!options.accountUsage);
      toggle("daily",l("Codex 官方日报","Codex daily reports"),
        l("在账号页查询所选 Codex 的每日 Token，缓存 1 小时。与本机用量有重叠。",
          "Fetch daily tokens for the selected Codex account. Cached for an hour. Overlaps local usage."),!options.accountUsage);
    }
  }
  root.append(section);
  root.append(el("p","ir-st-caption",all ?
    l("这些设置只影响这台 Mac 的统计页。手机小组件的同步内容需单独选择。","These settings affect the Mac views only. Choose widget exports separately.") :
    l("默认关闭。可在右上角「统计选项」随时调整，开启后不会自动同步到手机。",
      "Off by default. Change this under Usage options at any time. Phone sync stays off.")));
  if (!ready || failed) {
    const error = el("div","ir-local-error",ready ? l("保存失败，请重新检查连接和选项。","Could not save. Check the connection and options.") :
      l("请先在「本机连接」完成配对。","Pair this Mac under Local connection first."));
    error.setAttribute("role","alert");
    root.append(error);
  }
}

const accountId = a => a.provider+":"+a.ordinal;
const providerName = p => p === "codex" ? "Codex" : "AGY";
const label = a => providerName(a.provider)+" "+a.ordinal;

export function widgetPanel(document,root,actions,l) {
  const el = (tag, cls, text) => element(document,tag,cls,text);
  const caption = text => el("p","ir-st-caption",text);
  const button = (text,run,style = "") => {
    const b = control(document,text,text,run);
    b.className = "ir-st-action "+style;
    return b;
  };
  let open,scope,language,request,data,choice,error,draft,confirm,notice,screen,helpOpen = false;
  const design = {size:"medium",view:"quota",pools:[],period:"week",grouping:""};
  function explain(code) {
    const errors = {
      choosing:l("请先完成另一个窗口中的文件夹选择。","Finish selecting a folder in the other window."),
      folder:l("无法访问文件夹。请检查 iCloud Drive 和 Mac 文件权限。","Check iCloud Drive and folder access on the Mac."),
      conflict:l("已有其他来源的摘要，请先在原 Mac 上停止同步。","A summary already exists. Stop sync on the original Mac first."),
      legacy:l("旧版使用单独的登录项。确认设置后将交给 IrisRail 更新。","Review your settings to move the old login item into IrisRail."),
      disconnected:l("请运行 T3，在「本机连接」完成配对，然后重试。","Start T3, pair under Local connection and try again."),
      changed:l("账号或配置已变化，请重新选择。","An account or setting changed. Select again."),
      cleanup:l("已停止同步。无法清除旧摘要，请手动检查 iCloud 中的 IrisRail-usage.json。","Stopped. Check IrisRail-usage.json in iCloud and remove any old data."),
      modified:l("已有修改过的脚本。请先将原 IrisRail.js 改名备份，再安装新版。","Rename the edited IrisRail.js before installing a new copy."),
      update:l("请先更新小组件脚本，升级时会备份原文件。","Update the widget script first. The previous copy will be backed up."),
      invalid_config:l("无法读取本机配置，请检查 IrisRail 文件权限。","Check IrisRail permissions on this Mac."),
      widget_unavailable:l("同步未完成，请检查本机连接、账号授权和 iCloud 文件权限。","Check pairing, account access and iCloud permissions.")
    };
    return errors[code] ?? errors.widget_unavailable;
  }
  function guide() {
    const detail = el("details","ir-w-help");
    detail.open = helpOpen;
    detail.ontoggle = ()=>{ if (detail.isConnected) helpOpen = detail.open; };
    detail.append(el("summary","",l("如何添加到 iPhone","Add to iPhone")),
      caption(l("打开 Scriptable，运行一次 IrisRail。长按主屏幕添加 Scriptable 小组件，在「编辑小组件」中选择 IrisRail。",
        "Run IrisRail once in Scriptable. Add a Scriptable widget on your Home Screen. Edit the widget and select IrisRail.")),
      caption(l("When Interacting 选 Run Script。同时收到 Codex 和 AGY 时，Parameter 留空看两者周额度，填 all 看全部额度池。每个组件可单独设置。",
        "Choose Run Script for When Interacting. With both Codex and AGY, leave Parameter blank for weekly limits or enter all for all pools. Each widget is independent.")),
      caption(l("若摘要未下载，请确认 iPhone 的 iCloud 云盘和 Scriptable 同步已开启。在「文件 → iCloud 云盘 → Scriptable」长按 IrisRail-usage.json，选择「保留下载」。",
        "If the download stalls, enable iCloud Drive and Scriptable in iCloud settings. In Files → iCloud Drive → Scriptable, hold IrisRail-usage.json and choose Keep Downloaded.")));
    const params = el("div","ir-w-params"), feedback = caption("");
    feedback.setAttribute("role","status");
    function add(value,description) {
      const b = control(document,value,description,async()=>{
        try {
          await document.defaultView.navigator.clipboard.writeText(value);
          feedback.textContent = l("已复制 ","Copied ")+value;
        } catch { feedback.textContent = l("请手动复制参数 ","Copy this parameter manually ")+value; }
      });
      b.append(icon(document,"copy"));
      params.append(b);
    }
    if (data.selected) {
      add("all",l("全部额度池","All pools"));
      add("week",l("全部额度池的周额度","Weekly limits for all pools"));
    }
    for (const a of data.accounts.filter(a=>a.selected && a.eligible)) {
      const id = (a.provider==="codex" ? "codex" : "agy")+":"+a.slot;
      add(id,l("单账号额度 · ","Quota · ")+(a.alias || label(a)));
      if (data.accountUsage && a.provider==="codex") add("account "+id,l("账号日报 · ","Daily usage · ")+(a.alias || label(a)));
    }
    if (data.usageProviders.length) {
      add("usage",l("本机 Token 和模型","Local tokens and models"));
      add("usage agents",l("按提供方看本机 Token","Local tokens by agent"));
    }
    add("demo",l("预览示例","Preview sample data"));
    detail.append(params,feedback,caption(l("Mac 唤醒、登录且 T3 已连接时才能写入新数据。iOS 决定实际刷新时间，手机可能仍显示上次读数。",
      "The Mac must be awake, signed in and connected to T3. iOS schedules refreshes and may still show the last reading.")));
    return detail;
  }
  function edit() {
    draft = { accounts:data.accounts.filter(a=>a.selected && a.eligible).map(accountId), usage:[...data.usageProviders],
      accountUsage:data.accountUsage, compare:data.compare, includeDisabled:data.includeDisabled, auto:data.auto };
    error = notice = null;
    screen = "edit";
    draw();
  }
  function form() {
    const fields = el("fieldset","ir-w-form");
    const help = el("div","ir-st-caption");
    const link = el("a","", "Scriptable");
    link.href = "https://scriptable.app/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    help.append(l("先在 iPhone 安装并打开 ","Install and open "),link,
      l("，两端启用同一 Apple 账号的 iCloud Drive。"," on iPhone. Use iCloud Drive with the same Apple Account on both devices."));
    if (!data.configured) fields.append(help);
    const choices = el("div","ir-setting-section");
    const group = (title,hint) => {
      const entry = row(document,title,hint);
      const line = el("div","ir-w-options");
      entry.firstChild.append(line);
      choices.append(entry);
      return line;
    };
    const inputs = [];
    function check(parent,name,value,checked,change) {
      const wrap = el("label","ir-w-choice"), input = el("input");
      input.type = "checkbox";
      input.value = value;
      input.checked = checked;
      input.onchange = ()=>{ change(input.checked); update(); };
      wrap.append(input,name);
      parent.append(wrap);
      return input;
    }
    function selection(key,value,on) {
      draft[key] = draft[key].filter(n=>n !== value);
      if (on) draft[key].push(value);
    }
    const quota = group(l("账号额度","Account limits"),
      l("最多选 4 个。仅同步勾选了「在小组件显示」的别名。","Choose up to four. Names appear only if marked Show in widget."));
    for (const a of data.accounts) {
      const id = accountId(a);
      const name = a.alias ? a.alias+" ("+label(a)+")" : label(a);
      const b = check(quota,name,id,draft.accounts.includes(id),on=>selection("accounts",id,on));
      inputs.push([a,b]);
      if (!a.eligible) b.parentNode.title = a.reason === "duplicate" ? l("已列出相同账号","Duplicate account") :
        l("请登录并允许读取用量","Sign in and allow usage access");
    }
    if (!data.accounts.some(a=>a.eligible)) quota.append(l("请在 T3 提供方设置中登录并允许读取用量。","Sign in and allow usage access in T3 provider settings."));
    const daily = check(quota,l("Codex 官方日报","Codex daily reports"),"daily",draft.accountUsage,on=>draft.accountUsage=on);
    const usage = group(l("本机 Token 与模型","Tokens and models on this Mac"),
      l("可选。会读取所选提供方的本机日志，可能包含其他登录的用量。与日报有重叠。","Optional. Reads local logs, possibly from other logins. Totals overlap daily reports."));
    const historical = ["codex","antigravity"].map(p=>check(usage,providerName(p),p,draft.usage.includes(p),on=>selection("usage",p,on)));
    const disabled = check(usage,l("含已停用实例","Include disabled"),"disabled",draft.includeDisabled,on=>draft.includeDisabled=on);
    const compare = check(usage,l("核对 Magpie 和 Kaboo","Check Magpie and Kaboo"),"compare",draft.compare,on=>draft.compare=on);
    const automatic = group(l("更新频率","Updates"),l("关闭自动更新时，仅在保存或点击「立即同步」时写入。","When off, only saving or Sync now writes a summary."));
    check(automatic,l("约每 5 分钟同步","Sync about every 5 minutes"),"auto",draft.auto,on=>draft.auto=on);
    fields.append(choices,caption(l("仅在允许同步到个人 iCloud 的 Mac 上启用。所选摘要为明文，不含对话或登录凭据。只用一台 Mac 写入。",
      "Use one Mac allowed to export to personal iCloud. The summary is plain text. Chats and credentials stay out.")));
    const footer = el("div","ir-w-actions");
    if (data.configured) footer.append(button(l("取消","Cancel"),()=>{ screen="status"; error=null; draw(); }));
    else footer.append(button(choice ? l("已选择 · 重新选择","Selected · Change") : l("选择 Scriptable 文件夹","Choose Scriptable folder"),
      ()=>run("choose",{language})));
    const upgrade = choice?.script?.state === "update";
    const modified = choice?.script?.state === "modified";
    if (modified || upgrade) fields.append(caption(explain(choice.script.state)));
    const submit = button(data.configured ? l("保存并同步","Save and sync") : upgrade ?
      l("备份更新并启用","Back up, update and enable") : l("启用并同步","Enable and sync"),()=>{
      run("setup",{ choice:choice?.choice,...(upgrade && {upgrade:true}),accounts:draft.accounts.join(","),usage:draft.usage.join(","),auto:draft.auto,
        accountUsage:draft.accountUsage,compare:draft.compare,includeDisabled:draft.usage.length>0 && draft.includeDisabled,
        scope:data.scope,aliasRevision:data.aliasRevision });
    },"ir-w-main");
    function update() {
      for (const [a,b] of inputs) b.disabled = !a.eligible || (!b.checked && draft.accounts.length>=4);
      daily.disabled = !draft.accounts.some(id=>id.startsWith("codex:"));
      if (daily.disabled) daily.checked = draft.accountUsage = false;
      disabled.disabled = !data.historyWithDisabled.length;
      const allowed = draft.includeDisabled ? data.historyWithDisabled : data.history;
      for (const b of historical) {
        b.disabled = !allowed.includes(b.value);
        if (b.disabled) { b.checked = false; selection("usage",b.value,false); }
      }
      compare.disabled = !draft.usage.length;
      if (compare.disabled) compare.checked = draft.compare = false;
      submit.disabled = modified || (!data.configured && !choice) || (!draft.accounts.length && !draft.usage.length) || !scope || scope !== data.scope;
    }
    update();
    footer.append(submit);
    fields.append(footer);
    return fields;
  }

  function overview() {
    const group = el("div","ir-setting-section");
    const missing = data.selected - data.accounts.filter(a=>a.eligible && a.selected).length;
    const names = data.accounts.filter(a=>a.selected && a.eligible).map(a=>a.alias || label(a));
    if (missing) names.push(l(missing+" 个需重选",missing+" to reselect"));
    if (data.accountUsage) names.push(l("Codex 日报","Codex reports"));
    if (data.usageProviders.length) names.push(l("本机用量","Mac usage")+" ("+data.usageProviders.map(providerName).join(", ")+")");
    const timestamp = data.lastAt ? new Date(data.lastAt).toLocaleString(language==="en"?"en-GB":"zh-CN",
      {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}) : "—";
    group.append(row(document,l("这台 Mac","This Mac"),data.auto ? l("约每 5 分钟同步","Sync about every 5 minutes") : l("手动同步","Manual sync"),
      el("span","",l("上次写入 ","Last write ")+timestamp)),
      row(document,l("同步内容","Shared data"),names.join(" · ")));
    if (data.script) {
      const { state,installed,available } = data.script;
      const version = installed ? "v"+installed : "—";
      const upgrade = state === "update" || state === "missing";
      const text = state === "modified" ? explain("modified") : state === "update" ? explain("update") : "";
      group.append(row(document,"IrisRail.js  "+version,text,upgrade ?
        button((installed ? l("备份并更新至 v","Back up and update to v") : l("安装 v","Install v"))+available,()=>run("upgrade")) : null));
    }
    const footer = el("div","ir-w-actions");
    if (confirm) {
      group.append(row(document,l("停止同步并清除已发布的读数？","Stop sync and clear the published readings?"),
        l("保留桌面统计和手机脚本。手机刷新前可能仍显示上次读数。","Keeps desktop reports and the widget script. The previous reading may remain until iOS refreshes.")));
      footer.append(button(l("取消","Cancel"),()=>{confirm=false;draw();}),button(l("确认停止","Confirm stop"),()=>run("stop"),"ir-w-stop"));
    } else {
      const sync = button(l("立即同步","Sync now"),()=>run("sync"),"ir-w-main");
      sync.disabled = !scope || !data.binding || data.scope !== scope;
      const change = button(l("修改配置","Edit settings"),edit);
      change.disabled = !scope || data.scope !== scope;
      footer.append(button(l("停止同步","Stop sync"),()=>{ confirm=true;draw(); },"ir-w-stop"),change,sync);
    }
    root.append(group);
    const partial = data.summary && (data.summary.partial || data.summary.unavailable || data.summary.usageState ||
      (data.accountUsage && data.summary.accountReports < data.accounts.filter(a=>a.provider==="codex" && a.selected).length));
    if (missing || partial) root.append(caption(l("部分数据缺失，请检查 T3 的账号登录与用量权限。","Some data is missing. Check sign-in and usage access in T3.")));
    root.append(footer);
  }
  function draw() {
    if (!open) return;
    const head = el("div","ir-w-title");
    const state = !data?.configured ? l("未启用","Off") : data.issue || !scope ? l("需检查","Check setup") :
      data.auto ? l("已开启自动同步","Auto sync on") : l("手动同步","Manual sync");
    const message = request ? l("处理中…","Working…") : notice || (data ? state : "");
    const live = el("span","ir-st-caption",message);
    live.setAttribute("role","status");
    head.append(el("h3","",l("iPhone 小组件 · Beta","iPhone widget · Beta")),live);
    root.replaceChildren(head);
    if (data) {
      if (screen === "status") overview();
      if (!data.configured || screen === "status") root.append(widgetDesigner(document,data,l,language==="en",design));
      if (screen === "edit") root.append(form());
    }
    const code = error || data?.issue || (data && (!scope || data.scope !== scope) ? "disconnected" : "");
    if (code) {
      const alert = el("div","ir-local-error",explain(code));
      alert.setAttribute("role","alert");
      if (error) alert.append(" ",button(l("重新检查","Check again"),()=>run("status")));
      root.append(alert);
    }
    if (data) root.append(guide());
    for (const b of root.querySelectorAll("button,input")) if (request) b.disabled = true;
  }
  async function run(action,extra = {}) {
    if (!open || request) return;
    const controller = request = new AbortController();
    notice = error = null;
    draw();
    try {
      const result = await actions.widgetAction({ action,binding:data?.binding ?? null,...extra },controller.signal);
      if (controller.signal.aborted) return;
      if (action === "choose") { choice = result; return; }
      data = result;
      choice = null;
      screen = data.configured ? "status" : "edit";
      confirm = false;
      if (screen === "edit") edit();
      if (["setup","sync"].includes(action)) {
        helpOpen = action === "setup" || helpOpen;
        notice = l("已写入摘要","Summary written");
      }
      if (action === "upgrade") notice = l("脚本已更新","Script updated");
      if (action === "stop") notice = l("已停止","Stopped");
    } catch (e) {
      if (!controller.signal.aborted && e.code !== "cancelled") error = e.code || "widget_unavailable";
    } finally {
      if (request === controller) { request = null; draw(); }
    }
  }
  return (visible,lang,next) => {
    const first = !open;
    const translated = lang !== language;
    open = visible;
    if (translated) notice = null;
    language = lang;
    if (root.hidden === visible) root.hidden = !visible;
    if (!visible || scope !== next) {
      request?.abort();
      data = draft = choice = request = error = notice = null;
      helpOpen = confirm = false;
      scope = next;
      if (root.childNodes.length) root.replaceChildren();
      if (!visible) return;
    }
    if (first || (!data && !error) || (data && !confirm && screen === "status" && actions.widgetRevision() > data.revision)) {
      void run("status");
    } else if (translated) draw();
  };
}
