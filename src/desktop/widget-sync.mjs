import { randomUUID } from "node:crypto";
import { realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { atomicJson, fileState } from "./host-privacy.mjs";
import { publishSummary, selectSources, summaryName } from "./scriptable.mjs";
import { checkFolder, chooseFolder, clearPublished, retireTimer, scriptInfo, widgetError } from "./widget-files.mjs";

const interval = 300000;
const idOf = a => a.provider + ":" + a.ordinal;
const changedError = () => widgetError("changed","授权或设置已更新，请重新检查");
const unavailable = () => widgetError("disconnected","请连接 T3 并完成本机配对");
const errorCode = e => e.widgetCode ?? (["ENOENT","EACCES","EPERM","EROFS","ENOTDIR"].includes(e.code) ? "folder" : "widget_unavailable");

// One owner for the window, private CLI and automatic timer. Only settings
// live across releases. Nothing schedules a second process or a path into a tag.
export function widgetSync({ dir, request, changed = () => {}, active = () => true, choose = chooseFolder,
  retire = retireTimer, now = Date.now, later = setTimeout }) {
  const file = join(dir,"scriptable.json");
  const lifetime = new AbortController();
  let config, info, timer, issue, pending, lastAttempt = 0, serial = Promise.resolve(), revision = 0;
  function notify() { revision++; changed(); }
  async function restore() {
    try {
      const saved = await fileState(file);
      if (!saved.info) return;
      if (saved.info.uid !== BigInt(process.getuid()) || (saved.info.mode & 0o077n) ||
          typeof saved.value.folder !== "string" || !Array.isArray(saved.value.selections) ||
          !Array.isArray(saved.value.usageProviders)) throw Error("invalid_config");
      info = saved.info;
      config = saved.value;
      if (!config.binding) issue = "legacy";
      schedule();
    } catch { issue = "invalid_config"; }
  }
  async function save(value) {
    await atomicJson(file,value,0o600,info ?? null);
    info = (await fileState(file)).info;
    config = value;
  }
  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!active() || !config?.binding || config.auto !== true || lifetime.signal.aborted) return;
    const elapsed = now() - Math.max(config.lastAt ?? 0,lastAttempt);
    const binding = config.binding;
    const ticket = later(() => act({action:"sync",binding},{ scheduled:ticket }).catch(() => {}),
      Math.max(0,interval - Math.max(0,elapsed)));
    timer = ticket;
    timer.unref?.();
  }
  async function status() {
    const catalog = active() ? await request("widgets-config").catch(() => null) : null;
    const accounts = (catalog?.accounts ?? []).map(({key,provider,ordinal,reason,eligible,alias,showInWidget}) => {
      const selection = config?.selections.find(a => a.key === key);
      return { provider,ordinal,reason,eligible,alias,showInWidget,selected:!!selection,slot:selection?.ordinal };
    });
    let script, warning = issue;
    if (config) {
      try {
        await checkFolder(config.folder);
        script = (await scriptInfo(config.folder,config.scriptHash)).summary;
      } catch { warning = "folder"; }
    }
    return { revision, scope:catalog?.revision, aliasRevision:catalog?.aliasRevision, binding:config?.binding ?? null,
      configured:!!config, issue:warning, script, accounts, selected:config?.selections.length ?? 0,
      history:catalog?.history ?? [], historyWithDisabled:catalog?.historyWithDisabled ?? [],
      usageProviders:config?.usageProviders ?? [], accountUsage:config?.accountUsage === true,
      compare:config?.compare === true, includeDisabled:config?.includeDisabled === true,
      auto:config?.auto === true, lastAt:config?.lastAt, summary:config?.summary };
  }

  function ensure(ctx) {
    if (!active() || lifetime.signal.aborted || (ctx.valid && !ctx.valid())) throw changedError();
  }
  async function publish(next,ctx,setup) {
    const summary = await publishSummary(next,request,now,async () => {
      ensure(ctx);
      if (setup) {
        const catalog = await request("widgets");
        if (catalog.revision !== setup.revision || catalog.aliasRevision !== setup.aliasRevision) throw changedError();
      }
    });
    await save({ ...next, summary, lastAt:now() });
    issue = undefined;
    return summary;
  }
  async function setup(input,ctx) {
    const catalog = await request("widgets").catch(() => { throw unavailable(); });
    if (!ctx.cli && (input.scope !== catalog.revision || input.aliasRevision !== catalog.aliasRevision)) throw changedError();
    const {accounts,usage,accountUsage,includeDisabled,compare,auto} = input;
    if ([accounts,usage].some(v => v !== undefined && typeof v !== "string") ||
        [auto,compare,includeDisabled,accountUsage].some(v => v !== undefined && typeof v !== "boolean")) throw changedError();
    const selected = selectSources(catalog,{ accounts,usage,accountUsage,includeDisabled,compare });
    // Retain parameter numbers across provider reordering. Never silently
    // redirect an existing widget when the same account is still selected.
    const retained = new Set();
    for (const a of selected.selections) {
      const saved = config?.selections.find(s => a.key === s.key);
      if (saved) { Object.assign(a,saved); retained.add(a); }
    }
    for (const a of selected.selections) {
      if (retained.has(a)) continue;
      while (selected.selections.some(s => s !== a && idOf(s) === idOf(a))) a.ordinal++;
    }
    let folder = config?.folder;
    if (ctx.cli && input.folder) {
      const path = await realpath(input.folder);
      if (folder && folder !== path) throw widgetError("conflict","切换目录前请先停止同步");
      folder = path;
    } else if (!folder) {
      if (!pending?.id || pending.window !== ctx.windowId || pending.id !== input.choice || now() > pending.expires) throw changedError();
      folder = pending.folder;
    }
    await checkFolder(folder);
    const saved = await fileState(join(folder,summaryName));
    const empty = saved.value.usageState === "revoked" && saved.value.accounts?.length === 0 && !saved.value.usage;
    if (saved.info && (saved.value.schema !== "irisrail/1" || (!config && !empty))) {
      throw widgetError("conflict","目标目录已有用量文件，请先确认来源并在原机器上停止同步");
    }
    const script = await scriptInfo(folder,config?.scriptHash);
    ensure(ctx);
    await script.install(input.upgrade === true);
    if (config && !config.binding) await retire();
    // Persist manual-only first. A failed initial export or an interrupted
    // reconfiguration must never start/resume an older automatic selection.
    const next = { folder,...selected,binding:randomUUID(),scriptHash:script.current,auto:false };
    ensure(ctx);
    await save(next);
    pending = null;
    return publish({ ...next,auto:auto === true },ctx,catalog);
  }

  async function perform(input,ctx) {
    const { action } = input;
    if (issue === "invalid_config") throw widgetError("invalid_config","私人配置不可用，请检查文件权限");
    if (!ctx.cli && input.binding !== (config?.binding ?? null)) throw changedError();
    if (action !== "stop" || !ctx.cli) ensure(ctx);
    if (action === "stop") {
      pending = null;
      if (config) {
        if (!config.binding) await retire();
        await save({ ...config,auto:false });
        try { await clearPublished(config.folder); issue = undefined; }
        catch { issue = "cleanup"; }
        await rm(file);
        info = config = null;
      }
      return { issue };
    }
    if (action === "setup") return setup(input,ctx);
    if (!config) throw widgetError("missing_config","未找到有效的私人配置，请先运行 setup");
    await checkFolder(config.folder);
    if (action === "upgrade") {
      const script = await scriptInfo(config.folder,config.scriptHash);
      ensure(ctx);
      await script.install(true);
      await save({ ...config,scriptHash:script.current });
      if (issue === "modified" || issue === "update") issue = config.binding ? undefined : "legacy";
      return {};
    }
    if (action !== "sync") throw changedError();
    if (ctx.scheduled && !config.auto) throw changedError();
    if (!config.binding) throw widgetError("legacy","请先确认新版同步设置");
    await request("widgets").catch(() => { throw unavailable(); });
    return publish(config,ctx);
  }

  async function act(input,ctx = {}) {
    if (!ctx.cli && Object.hasOwn(input,"folder")) throw changedError();
    if (input.action === "choose") {
      ensure(ctx);
      if (pending?.choosing) throw widgetError("choosing","已有窗口在选择文件夹");
      pending = { choosing:true };
      try {
        const signal = ctx.signal ? AbortSignal.any([lifetime.signal,ctx.signal]) : lifetime.signal;
        const folder = await realpath(await choose(input.language === "en",signal));
        await checkFolder(folder);
        const script = (await scriptInfo(folder)).summary;
        ensure(ctx);
        pending = { window:ctx.windowId,id:randomUUID(),folder,expires:now()+600000 };
        return { choice:pending.id,script };
      } finally { if (pending?.choosing) pending = null; }
    }
    const run = serial.then(async () => {
      // A manual write or pause can supersede a callback already waiting in
      // the queue. The replacement timer owns the next automatic run.
      if (ctx.scheduled && (timer !== ctx.scheduled || input.binding !== config?.binding || !active() || !config?.auto)) return;
      if (input.action === "status") return status();
      try {
        const result = await perform(input,ctx);
        notify();
        return ctx.cli || ctx.scheduled ? result : status();
      } catch (e) {
        if (e.widgetCode !== "changed" && ["setup","sync"].includes(input.action) && config) {
          issue = errorCode(e);
          notify();
        }
        if (!e.widgetCode) e.widgetCode = errorCode(e);
        throw e;
      } finally {
        if (input.action === "sync") lastAttempt = now();
        schedule();
      }
    });
    serial = run.catch(() => {});
    return run;
  }
  return { act,restore,schedule,revision:() => revision,
    close() { lifetime.abort(); clearTimeout(timer); pending = null; return serial; } };
}
