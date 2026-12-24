import { element, control, icon } from "./controls.js";
import { widgetLayout, widgetPalette, widgetSample } from "./widget-layout.js";

// Use the phone's layout tree, including its size-specific content and spacing.
// Only the native labels and SF Symbols are approximated in the browser.
export function widgetSurface(document,layout) {
  const paint = key => "light-dark("+widgetPalette[key].join(",")+")";
  function build(node,axis) {
    const item = document.createElement("div"), s = item.style;
    s.boxSizing = "border-box";
    s.minWidth = "0";
    if (node.kind==="space") {
      s.flex = node.n==null ? "1 0 0" : "0 0 "+node.n+"px";
    } else if (node.kind==="meter") {
      s.flex = "none";
      s.height = node.h+"px";
      s.borderRadius = node.h/2+"px";
      s.background = paint("track");
      const amount = document.createElement("div");
      Object.assign(amount.style,{width:node.ratio*100+"%",height:"100%",borderRadius:"inherit",background:paint(node.color)});
      item.append(amount);
    } else if (node.kind==="text" || node.kind==="icon") {
      const glyph = node.kind==="icon";
      item.textContent = glyph ? ({"terminal.fill":"⌘", "sparkles":"✦","sun.max.fill":"☀","arrow.triangle.2.circlepath":"↻"}[node.symbol]) : node.value;
      s.fontSize = node.size+"px";
      s.fontWeight = glyph ? "600" : ["400","600","700"][node.weight];
      s.letterSpacing = node.size>=18 ? "-.025em" : "0";
      s.color = paint(node.color);
      s.lineHeight = "1.16";
      s.whiteSpace = "pre";
      s.overflow = "hidden";
      s.textOverflow = "ellipsis";
      s.flex = axis==="column" || glyph ? "none" : "0 1 auto";
      if (glyph) { s.width = node.size+"px"; s.textAlign = "center"; }
    } else {
      s.display = "flex";
      s.flexDirection = node.kind;
      if (node.kind==="row") s.alignItems = node.top ? "flex-start" : "center";
      if (node.w) s.width = node.w+"px";
      if (node.h) s.height = node.h+"px";
      if (node.bg) s.background = paint(node.bg);
      if (node.radius) s.borderRadius = node.radius+"px";
      if (node.padding) s.padding = node.padding.join("px ")+"px";
      if (node.chart) item.className = "ir-w-bars";
      if (node.grow) s.flex = "1 1 0";
      else if (axis==="column" || node.w) s.flex = "none";
      for (const n of node.children) item.append(build(n,node.kind));
    }
    return item;
  }
  const card = build(layout);
  card.className = "ir-w-preview";
  return card;
}

export function widgetDesigner(document,settings,l,english,state) {
  const el = (tag,cls,text)=>element(document,tag,cls,text);
  const wrap = el("section","ir-w-designer");
  const sizes = [["small",l("小","S")],["medium",l("中","M")],["large",l("大","L")]];
  const now = Date.now()/1000, sample = widgetSample(now);
  const active = settings.accounts.filter(a=>a.selected && a.eligible);
  const examples = sample.accounts;
  const accounts = active.length ? active : [examples[0],examples[2]];
  const pools = [], reports = [];
  sample.accounts = accounts.map(a=>{
    const cx = a.provider==="codex", slot = a.slot || a.ordinal;
    const many = accounts.filter(b=>a.provider===b.provider).length>1;
    const suffix = many || slot!==1 || settings.selected>active.length ? ":"+slot : "";
    const alias = a.showInWidget ? a.alias : "";
    const name = (pool)=>alias ? (cx ? alias : alias+" · "+pool) : pool+(suffix?" "+slot:"");
    if (cx) {
      pools.push(["codex"+suffix,name("Codex")]);
      reports.push(["codex:"+slot,name("Codex")]);
    } else pools.push(["gemini"+suffix,name("Gemini")],["claude"+suffix,name("Claude/GPT")]);
    const source = examples[cx ? (slot-1)%2 : 2];
    return {...source,ordinal:slot,alias};
  });
  // Keep the overview representative of what this Mac actually exports.
  // Dedicated examples remain available even with their export disabled.
  if (settings.usageProviders.length===1) {
    sample.usage.rows = sample.usage.rows.filter(r=>settings.usageProviders.includes(r.provider));
    sample.usage.tokens = sample.usage.rows.reduce((sum,r)=>sum+r.tokens,0);
    sample.usage.trend.at(-1).tokens = sample.usage.tokens;
  }
  const overview = settings.configured ? {
    ...sample,usage:settings.usageProviders.length ? sample.usage : null,
    accounts:settings.accountUsage ? sample.accounts : sample.accounts.map(a=>({...a,activity:null}))
  } : sample;
  if (!reports.length && state.view==="account") state.view="quota";
  if (!reports.some(([id])=>id===state.report)) state.report=reports[0]?.[0];
  state.pools = state.pools.filter(id=>pools.some(([key])=>key===id));
  if (!state.pools.length) {
    state.pools = ["codex","gemini"].flatMap(pool=>pools.filter(([id])=>id.startsWith(pool)).map(([id])=>id)).slice(0,4);
  }
  const heading = el("div","ir-w-title"), sizesRow = el("div");
  const demo = el("div","ir-w-demo"), stage = el("div","ir-w-stage"), choices = el("div","ir-w-filters");
  const output = el("div","ir-w-output"), value = el("code"), feedback = el("div","ir-st-caption");
  feedback.setAttribute("role","status");
  heading.append(el("h3","",l("显示预览","Widget preview")),sizesRow);
  const copyLabel = l("复制参数","Copy parameter");
  const copy = control(document,copyLabel,copyLabel,async()=>{
    const p = value.textContent;
    try {
      await document.defaultView.navigator.clipboard.writeText(p);
      feedback.textContent = l("已复制 ","Copied ")+p;
    } catch { feedback.textContent = l("请手动复制 ","Copy manually ")+p; }
  });
  copy.className = "ir-st-action";
  copy.prepend(icon(document,"copy"));
  output.append(el("span","ir-w-parameter","Parameter"),value,copy);
  demo.append(stage,choices);
  wrap.append(heading,demo,output,feedback);
  function group(parent,name,items,key) {
    const multi = key==="pools";
    const controls = el("div",multi?"ir-w-pools":"ir-st-pills");
    controls.setAttribute("role","group");
    controls.setAttribute("aria-label",name);
    for (const [id,title] of items) {
      const active = multi ? state.pools.includes(id) : state[key]===id;
      const b = control(document,title,title,()=>{
        if (multi) {
          if (active && state.pools.length===1) return;
          state.pools = active ? state.pools.filter(x=>x!==id) : [...state.pools,id];
        } else state[key]=id;
        draw();
        wrap.querySelector('[data-option="'+key+'"][data-value="'+id+'"]')?.focus({preventScroll:true});
      });
      b.dataset.option = key;
      b.dataset.value = id;
      b.setAttribute("aria-pressed",String(active));
      if (multi && !active && state.pools.length>=4) b.disabled = true;
      controls.append(b);
    }
    parent.append(controls);
  }
  function draw() {
    const {size,view,period,grouping} = state;
    choices.replaceChildren();
    sizesRow.replaceChildren();
    group(sizesRow,l("预览尺寸","Preview size"),sizes,"size");
    group(choices,l("内容","Content"),[["quota",l("额度","Quota")],["usage",l("今日用量","Tokens")],
      ...(reports.length?[["account",l("官方日报","Daily")]]:[])],"view");
    if (view==="quota") {
      group(choices,l("周期","Window"),[["week",l("每周","Week")],["5h",l("5 小时","5 hours")],["",l("自动","Auto")]],"period");
      group(choices,l("显示内容，按点击顺序排列","Show in selection order"),pools,"pools");
    } else if (view==="usage") {
      group(choices,l("分组","Breakdown"),[["",l("按模型","Models")],["agents",l("按提供方","Agents")]],"grouping");
    } else if (reports.length>1) group(choices,l("日报账号","Report account"),reports,"report");
    const ids = state.pools.slice(0,size==="small"?2:4);
    const options = view==="account"?["account",state.report]:view==="usage"?["usage",grouping]:[period,...ids];
    const parameter = options.filter(Boolean).join(" ");
    const width = size==="small"?154:334;
    const layout = widgetLayout(view==="quota"?overview:sample,{parameter,family:size,english,now,width});
    const screen = widgetSurface(document,layout);
    screen.dataset.size=size;
    screen.style.width = width+"px";
    screen.style.height = (size==="large"?350:158)+"px";
    stage.replaceChildren(screen);
    value.textContent=parameter;
    const missing = settings.configured && (view==="account" ? !settings.accountUsage :
      view==="usage" ? !settings.usageProviders.length : !active.length);
    feedback.textContent = l("示例数据。","Sample data. ")+(missing ?
      l("需先在同步设置中勾选对应数据。","Enable the corresponding data in sync settings.") :
      settings.script && settings.script.state!=="current" ? l("请先更新小组件脚本。","Update the widget script first.") :
      view==="quota" && ids.length<state.pools.length ? l("小号最多显示前两项。","Small shows only the first two selections.") :
      parameter==="week codex gemini" ?
        l("同时同步 Codex 和 AGY 时，iPhone 的 Parameter 留空即可看这两项周额度。预览不改变同步范围。",
          "With Codex and AGY synced, leave Parameter blank on iPhone for these weekly limits. Previewing does not change sync.") :
        l("将参数粘贴到 iPhone 的「编辑小组件」中。按选择顺序显示，预览不改变同步范围。",
          "Paste into Edit Widget on iPhone. Selection order is preserved. Previewing does not change sync."));
  }
  draw();
  return wrap;
}
