import { control, element, icon, iconButton, tooltip } from "./controls.js";
import { locale } from "./i18n.js";
import { formatCredits, observed, resetTime } from "../adapters/usage.mjs";

// The Appearance page and settings dialog can render the same account independently.
const wakeupChanges = new WeakMap();

export function quotaSettings(document, panel, actions, preferences, statusText, { openConnection, setResetTimes }) {
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const button = (text, run) => control(document, text, text, run);
  const plain = (tag, text) => { const node = el(tag, "", text); node.translate = false; return node; };
  const head = el("div", "ir-page-head"), copy = el("div", "ir-setting-copy");
  const intro = el("span", "ir-setting-hint");
  copy.append(el("h3", "", "账号额度"), intro);
  const refresh = button("刷新全部", () => refreshAccounts(visibleList));
  const refreshLabel = el("span");
  refresh.replaceChildren(icon(document, "refresh"), refreshLabel); head.append(copy, refresh);
  const toolbar = el("div", "ir-quota-tools"), filters = el("div", "ir-pills");
  filters.setAttribute("role", "group"); filters.setAttribute("aria-label", "按提供方筛选");
  const resetOption = el("label", "ir-reset-option", "显示重置时间");
  const resets = control(document, "", "显示重置时间", () => setResetTimes(!settings.showQuotaResetTimes));
  resets.className = "ir-switch"; resets.setAttribute("role", "switch");
  resets.append(el("span")); resetOption.append(resets); toolbar.append(filters, resetOption);
  const list = el("div", "ir-accounts"), empty = el("div", "ir-setting-section ir-setting-row ir-quota-empty");
  const emptyCopy = el("div", "ir-setting-copy"), emptyTitle = el("span", "ir-setting-label"), emptyHint = el("span", "ir-setting-hint");
  const emptyAction = button("查看本机连接", () => {
    if (emptyAction.dataset.action === "connection") openConnection();
    else void check();
  });
  emptyCopy.append(emptyTitle, emptyHint); empty.append(emptyCopy, emptyAction);
  const figures = el("div", "ir-figures"), others = el("details", "ir-settings-drawer"), otherTitle = el("summary"), otherList = el("ul", "ir-other-list");
  const otherCount = el("small", "ir-note");
  otherTitle.append(el("strong", "", "其他提供方"), otherCount); others.append(otherTitle, otherList);
  panel.append(head, toolbar, empty, list, figures, others, el("h3", "ir-section-title", "显示偏好"), preferences);

  const source = el("details", "ir-settings-drawer"), summary = el("summary"), sourceState = el("small", "ir-note");
  summary.append(el("strong", "", "自定义 HTTP 配额源"), sourceState);
  const content = el("div", "ir-source-body"), reason = el("span", "ir-setting-hint");
  const form = el("form", "ir-source-form"), url = el("input");
  url.type = "url"; url.required = true; url.placeholder = "https://quota.example/v1"; url.autocomplete = "off"; url.spellcheck = false;
  url.setAttribute("aria-label", "自定义 HTTP 配额源 URL");
  const save = el("button", "ir-button", "保存并验证"); save.type = "submit"; form.append(url, save);
  const sourceActions = el("div", "ir-source-actions");
  const retry = button("重新读取", () => writeSource({ retry: true }));
  const remove = button("移除来源", () => writeSource({ url: "" }));
  sourceActions.append(retry, remove);
  const sourceFeedback = el("output", "ir-note"); sourceFeedback.setAttribute("aria-live", "polite");
  const help = el("details", "ir-format-help");
  help.append(el("summary", "", "接口格式与账号匹配"), el("p", "ir-setting-hint",
    "服务需返回 IrisRail v1 配额 JSON，按 providerInstanceId 匹配实例。内置来源优先，仅补充缺少的窗口。"));
  content.append(el("span", "", "已有自己的额度统计服务时，可在这里补充账号缺少的读数。"), reason, form, sourceActions, sourceFeedback, help);
  source.append(summary, content); panel.append(source);
  let sourceBusy = false, checking, checkFailed = false;
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!/^https?:\/\//i.test(url.value.trim())) { sourceFeedback.textContent = "请输入 HTTP 或 HTTPS 地址。"; return; }
    void writeSource({ url: url.value.trim() });
  });
  async function writeSource(body) {
    if (sourceBusy) return;
    sourceBusy = true; sourceFeedback.textContent = ""; update();
    try {
      await actions.source(body);
      if (body.url !== undefined) url.value = "";
      sourceFeedback.textContent = body.url === "" ? "已移除来源" : "读取完成";
    } catch (error) {
      if (error.code === "source_read_failed") url.value = "";
      sourceFeedback.textContent = error.code === "source_read_failed" ? "读取失败，已保留地址。" : "操作未完成，请检查地址或本机连接。";
    } finally { sourceBusy = false; update(); }
  }
  function updateSource(status, data, accounts) {
    source.hidden = !status.desktopWindow || data.differentEnvironment;
    if (source.hidden) return;
    const available = status.daemon === "ready", upstream = status.source, present = !!upstream?.origin;
    const matched = accounts.filter(account => data.matched.includes(account.instanceId));
    let label = "可选", hint = "";
    if (present) {
      if (upstream.state === "failed") { label = "读取失败"; hint = "地址已保留，可以重新读取或替换。"; }
      else if (upstream.state !== "ready") label = "等待读取";
      else if (!data.generation || !accounts.length) { label = "等待可用账号"; hint = "服务可读取，待当前环境的账号就绪后匹配。"; }
      else if (!data.sourceRead) label = "正在匹配…";
      else if (!matched.length) { label = "尚未匹配实例"; hint = "请核对服务返回的 providerInstanceId 与 T3 实例标识。"; }
      else { label = "已匹配"; hint = matched.map(account => account.label).join(" · "); }
    }
    sourceState.replaceChildren(document.createTextNode(label), ...(present ? [plain("span", ` · ${new URL(upstream.origin).host}`)] : []));
    reason.translate = !(matched.length && label === "已匹配" && available);
    reason.textContent = available ? hint : "启动本机服务后可设置此来源。"; reason.hidden = !reason.textContent;
    save.textContent = present ? "替换并验证" : "保存并验证";
    url.disabled = save.disabled = retry.disabled = remove.disabled = sourceBusy || !available;
    sourceActions.hidden = !present || !available;
  }

  let active = false, filter = "", scope, visibleList = [], last, settings;
  const attempts = new Map(), articles = new Map(), filterButtons = new Map();
  if (!wakeupChanges.has(actions)) wakeupChanges.set(actions, { accounts: new Map(), panels: new Set() });
  const changes = wakeupChanges.get(actions);
  function redrawWakeup(id) { articles.get(id)?.wakeup.draw(); }
  async function check() {
    const target = scope;
    if (checking === target) return;
    checking = target; checkFailed = false; update();
    try { await actions.checkAccounts(); }
    catch { if (scope === target) checkFailed = true; }
    finally { if (checking === target) { checking = null; update(); } }
  }
  function refreshAccounts(accounts, automatic = false) {
    for (const account of accounts) {
      if (!account.refreshable || account.refreshing) continue;
      if (automatic) {
        if (!account.needsRefresh || !active) continue;
        const key = JSON.stringify([account.instanceId, account.quotaScope]);
        if (Date.now() < (attempts.get(key) ?? 0)) continue;
        attempts.set(key, Date.now() + 60000);
      }
      void actions.refreshQuota(account.instanceId, automatic, scope.id);
    }
  }
  function cell(reading, mode, origin) {
    const cell = el("td");
    if (!reading) { cell.textContent = "—"; cell.title = "此来源未提供这个窗口的额度"; return cell; }
    const value = mode === "used" ? 100 - reading.remaining : reading.remaining;
    const meter = el("div", "ir-account-meter"), track = el("span", "ir-account-track"), fill = el("i");
    meter.dataset.tone = reading.stale ? "stale" : reading.remaining <= 5 ? "critical" : reading.remaining <= 20 ? "low" : "normal";
    fill.style.width = `${value}%`; track.append(fill); track.setAttribute("aria-hidden", "true");
    meter.append(el("span", "", `${Number(value.toFixed(1))}%`), track); cell.append(meter);
    const countdown = settings.showQuotaResetTimes && resetTime(reading.resetsAt, Date.now());
    if (countdown) {
      const reset = el("time", "ir-account-reset");
      reset.dateTime = new Date(reading.resetsAt).toISOString();
      reset.setAttribute("aria-label", countdown === "等待重置" ? countdown : `距重置 ${countdown}`);
      reset.append(icon(document, "snooze"), document.createTextNode(countdown));
      reset.title = new Date(reading.resetsAt).toLocaleString(locale(document, settings.lang)); cell.append(reset);
    }
    if (reading.supplemental) { const tag = el("small", "ir-supplement", "补充来源"); tag.title = origin ?? ""; cell.append(tag); }
    return cell;
  }
  function appendResetCards(body, account) {
    const line = el("tr"), label = el("th", "", "额度重置卡"), count = el("td", "ir-reset-cards", `${account.resetCredits} 张`);
    label.scope = "row"; count.colSpan = 2; line.append(label, count); body.append(line);
    if (!settings.showQuotaResetTimes || account.resetCredits === 0) return;

    const detail = el("tr"), cell = el("td"), block = el("div", "ir-card-expiries");
    cell.colSpan = 3;
    const expiries = account.resetCreditExpiries ?? [];
    if (expiries.length) {
      const dates = el("ul"); dates.setAttribute("aria-label", "重置卡到期时间");
      const lang = locale(document, settings.lang);
      const dateFormat = new Intl.DateTimeFormat(lang, { year: "numeric", month: "short", day: "numeric" });
      const timeFormat = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
      for (const expires of expiries) {
        const item = el("li");
        if (expires === null) item.textContent = "永不过期";
        else {
          const date = new Date(expires), time = plain("time");
          time.dateTime = expires;
          time.append(el("span", "", dateFormat.format(date)), document.createTextNode(" "), el("span", "", timeFormat.format(date)));
          item.append(time);
        }
        dates.append(item);
      }
      block.append(el("span", "ir-expiry-heading", "到期时间"), dates);
    }
    const missing = account.resetCredits - expiries.length;
    if (missing > 0) block.append(el("small", "", `有 ${missing} 张未提供到期时间`));
    cell.append(block); detail.append(cell); body.append(detail);
  }
  function wakeupControls() {
    const box = el("details", "ir-wakeup"), title = el("summary");
    title.append(el("span", "ir-setting-label", "重置后激活额度窗口"), icon(document, "chevron"));
    const hint = el("p", "ir-setting-hint", "窗口到期后，本机会用所选模型池的额度发送一个简短任务。任务会出现在左栏，同时到期只发送一次。");
    const pools = el("div", "ir-wakeup-pools"), message = el("output", "ir-note");
    message.setAttribute("aria-live", "polite");
    box.append(title, hint, pools, message);
    let current, key;
    const views = new Map();
    const statusNames = { watching: "等待窗口到期", alreadyUsed: "窗口已由正常使用激活", submitted: "任务已发送，等待新的截止时间",
      confirmed: "已读到新的截止时间", uncertain: "发送结果待确认，本次不再重发" };
    for (const pool of ["gemini", "claude-gpt"]) {
      const group = el("fieldset"), caption = el("legend", "", pool === "gemini" ? "Gemini" : "Claude / GPT");
      const options = el("div", "ir-wakeup-options"), state = el("small", "ir-note");
      const buttons = {};
      for (const [window, label] of [["week", "7 天"], ["five", "5 小时"]]) {
        const line = el("label", "ir-reset-option"), toggle = control(document, "", label, () => saveWindow(pool, window));
        toggle.className = "ir-switch"; toggle.dataset.window = window; toggle.setAttribute("role", "switch");
        toggle.append(el("span")); line.append(el("span", "", label), toggle); options.append(line);
        buttons[window] = toggle;
      }
      group.dataset.pool = pool; group.append(caption, options, state); pools.append(group);
      views.set(pool, { group, state, buttons });
    }
    async function saveWindow(pool, window) {
      const policy = current?.wakeup?.[pool], previous = changes.accounts.get(key);
      if (!active || !box.isConnected || !policy || previous?.pending) return;
      const target = { environmentId: scope.id, generation: scope.generation, instanceId: current.instanceId,
        quotaScope: current.quotaScope, pool, window, enabled: !checked(policy, previous, pool, window) };
      const requestKey = key, change = { pending: target, confirmed: previous?.confirmed ?? [] };
      changes.accounts.set(requestKey, change);
      for (const redraw of changes.panels) redraw(target.instanceId);
      try {
        const saved = await actions.configureWakeup(target);
        if (saved?.instanceId === target.instanceId && saved.quotaScope === target.quotaScope && saved.wakeup?.[pool]?.[window] === target.enabled) {
          change.confirmed = change.confirmed.filter(item => item.pool !== pool || item.window !== window);
          change.confirmed.push(target);
        }
      } catch {
        change.error = "未保存，请刷新此账号后重试。";
      } finally {
        change.pending = null;
        const data = actions.accounts();
        const account = data.id === target.environmentId && data.generation === target.generation &&
          data.list.find(item => item.instanceId === target.instanceId && item.quotaScope === target.quotaScope);
        if (account) reconcile(requestKey, account);
        else changes.accounts.delete(requestKey);
        for (const redraw of changes.panels) redraw(target.instanceId);
      }
    }
    function reconcile(accountKey, account) {
      const change = changes.accounts.get(accountKey);
      if (!change) return;
      // A read issued before a write may still contain the old setting. Keep only
      // the acknowledged windows until this account's view reflects each change.
      change.confirmed = change.confirmed.filter(({ pool, window, enabled }) => account.wakeup?.[pool]?.[window] !== enabled);
      if (!change.pending && !change.error && !change.confirmed.length) changes.accounts.delete(accountKey);
    }
    function checked(policy, change, pool, window) {
      const target = change?.pending;
      if (target?.pool === pool && target.window === window) return target.enabled;
      const confirmed = change?.confirmed.find(item => item.pool === pool && item.window === window);
      return confirmed?.enabled ?? (policy[window] === true);
    }
    function sync(account) {
      const next = account && JSON.stringify([scope.id, scope.generation, account.instanceId, account.quotaScope]);
      if (key !== next) box.open = false;
      key = next; current = account;
      if (account) reconcile(key, account);
      draw();
    }
    function draw() {
      const change = changes.accounts.get(key);
      box.hidden = !current || !Object.keys(current.wakeup ?? {}).some(pool => views.has(pool));
      const feedback = change?.pending ? "正在保存…" : change?.error ?? "";
      if (message.dataset.feedback !== feedback) {
        message.dataset.feedback = feedback; message.textContent = feedback;
        message.dataset.warning = String(!!change?.error);
      }
      for (const [pool, { group, state, buttons }] of views) {
        const policy = current?.wakeup?.[pool];
        group.hidden = !policy;
        if (!policy) continue;
        const reading = current.pools.find(item => item.id === pool);
        for (const [window, toggle] of Object.entries(buttons)) {
          const saving = change?.pending?.pool === pool && change.pending.window === window;
          const enabled = checked(policy, change, pool, window);
          toggle.parentElement.hidden = !saving && !enabled && (!reading?.[window] || reading[window].supplemental);
          toggle.setAttribute("aria-checked", String(enabled));
          toggle.setAttribute("aria-disabled", String(!!change?.pending));
          toggle.setAttribute("aria-busy", String(saving));
        }
        state.textContent = statusNames[policy.status] ?? "";
        state.hidden = !state.textContent;
      }
    }
    return { box, sync, draw };
  }
  function syncArticle(account, index, mode, current, origin, canRefresh) {
    const id = account.instanceId;
    let view = articles.get(id);
    if (!view) {
      const article = el("article", "ir-account"), identity = el("div", "ir-account-identity");
      article.dataset.account = id;
      const mark = el("span", "ir-rel-mark"), name = plain("strong", account.label), currentTag = el("small", "ir-note", "当前会话");
      const stamp = el("small", "ir-account-stamp"), state = el("small", "ir-account-status");
      const read = iconButton(document, "refresh", `立即刷新 ${account.label}`, () => refreshAccounts(visibleList.filter(item => item.instanceId === id)));
      const copy = el("div", "ir-setting-copy"), title = el("div", "ir-account-name");
      title.append(name, currentTag); copy.append(title, state, stamp); identity.append(mark, copy, read);
      const table = el("table"), body = el("tbody"), headers = el("tr");
      for (const text of ["模型池", "5 小时", "周额度"]) {
        const heading = el("th", "", text); heading.scope = "col"; headers.append(heading);
      }
      table.createTHead().append(headers); table.append(body);
      const wakeup = wakeupControls();
      article.append(identity, table, wakeup.box); view = { article, mark, name, currentTag, stamp, state, read, body, table, wakeup }; articles.set(id, view);
    }
    if (list.children[index] !== view.article) list.insertBefore(view.article, list.children[index] ?? null);
    if (view.name.textContent !== account.label) {
      view.name.textContent = account.label;
      const refreshName = `立即刷新 ${account.label}`;
      view.read.setAttribute("aria-label", refreshName); tooltip(view.read, refreshName);
    }
    view.article.setAttribute("aria-label", account.label);
    view.mark.hidden = !["codex", "antigravity", "claude"].includes(account.brand);
    if (!view.mark.hidden) view.mark.dataset.brand = account.brand;
    view.currentTag.hidden = current !== id;
    view.read.hidden = !canRefresh || !account.refreshable; view.read.disabled = account.refreshing;
    view.read.setAttribute("aria-busy", String(account.refreshing));
    view.wakeup.sync(canRefresh && account.brand === "antigravity" && account.quotaScope ? account : null);
    view.table.hidden = account.status === "needsUsageAccess";
    const status = account.status === "needsUsageAccess" ? statusText(account.status) :
      account.refreshing ? "正在读取…" : account.refreshFailed ? "刷新失败" : account.stale ? "上次读数" :
      account.status === "idle" ? "待首次读取" : "";
    view.state.textContent = status; view.state.hidden = !status;
    view.state.dataset.warning = String(account.refreshFailed && !account.refreshing);
    const stamp = observed(account.checkedAt, account.stale && account.refreshFailed);
    view.stamp.textContent = stamp; view.stamp.hidden = !stamp; view.stamp.title = account.checkedAt ?? "";
    const suffix = mode === "used" ? "已用" : "剩余";
    view.table.tHead.rows[0].cells[1].textContent = `5 小时${suffix}`;
    view.table.tHead.rows[0].cells[2].textContent = `周额度${suffix}`;
    view.body.replaceChildren(...account.pools.map(pool => {
      const line = el("tr"), name = pool.id === "default" ? account.pools.length > 1 ? "账号级" : account.plan || "订阅" :
        pool.id === "claude-gpt" ? "Claude / GPT" : "Gemini";
      const th = el("th", "", name); th.scope = "row"; line.append(th, cell(pool.five, mode, origin), cell(pool.week, mode, origin));
      return line;
    }));
    if (account.resetCredits != null) appendResetCards(view.body, account);
    if (account.creditsBalance != null) {
      const balance = account.creditsBalance;
      const line = el("tr"), th = el("th", "", "可用点数"), td = el("td", "", formatCredits(balance));
      td.title = String(balance);
      th.scope = "row"; td.colSpan = 2; line.append(th, td); view.body.append(line);
    }
  }
  function update() {
    if (!active) return;
    const data = actions.accounts(), status = actions.status();
    if (!scope || scope.id !== data.id || scope.generation !== data.generation) {
      scope = { id: data.id, generation: data.generation }; filter = ""; attempts.clear(); sourceFeedback.textContent = "";
      checking = null; checkFailed = false;
    }
    const accounts = data.list.filter(item => !item.other), groups = [...new Set(accounts.map(item => item.group))];
    if (!groups.includes(filter)) filter = "";
    visibleList = accounts.filter(item => !filter || item.group === filter);
    const signature = JSON.stringify([data, status.desktopWindow, status.daemon, status.connection, status.source, settings.quotaMode, filter,
      settings.showQuotaResetTimes, locale(document, settings.lang), sourceBusy, !!checking, checkFailed, Math.floor(Date.now() / 60000)]);
    if (signature === last) return;
    last = signature;
    const desktop = status.desktopWindow, canRefresh = desktop && !!data.generation;
    intro.hidden = data.differentEnvironment;
    intro.textContent = desktop ? "使用当前 T3 环境已有的订阅登录，可跨会话查看。" : "额度来自当前 T3 站点。";
    for (const [id, node] of filterButtons) if (id && !groups.includes(id)) { node.remove(); filterButtons.delete(id); }
    for (const group of ["", ...groups]) {
      if (!filterButtons.has(group)) {
        const node = button(group || "全部", () => { filter = group; update(); });
        if (group) node.translate = false;
        filters.append(node); filterButtons.set(group, node);
      }
      filterButtons.get(group).setAttribute("aria-pressed", String(filter === group));
    }
    filters.hidden = groups.length < 2; toolbar.hidden = !accounts.length;
    resets.setAttribute("aria-checked", String(settings.showQuotaResetTimes));
    const refreshable = visibleList.filter(account => account.refreshable);
    refresh.hidden = !canRefresh || !refreshable.length; refresh.disabled = refreshable.every(account => account.refreshing);
    refresh.setAttribute("aria-busy", String(refreshable.some(account => account.refreshing)));
    const refreshText = refresh.disabled ? "刷新中…" : filter ? "刷新本组" : "刷新全部";
    refreshLabel.textContent = refreshText; refresh.setAttribute("aria-label", refreshText); refresh.title = refreshText;
    empty.hidden = !!accounts.length;
    const needsConnection = desktop && !data.generation && !data.differentEnvironment;
    const signIn = data.list.some(item => ["unauthenticated", "interactionRequired"].includes(item.status));
    emptyTitle.textContent = data.differentEnvironment ? "当前选择的是远端环境" : checkFailed ? "读取失败" : needsConnection ? "连接后即可读取账号额度" : statusText(data.state);
    emptyHint.textContent = data.differentEnvironment ? (desktop ? "请在对应机器的 IrisRail 查看远端额度。切回本机环境即可查看本机账号。" :
      "请在所选环境的 T3 站点查看账号额度。") : needsConnection ? "在本机连接中查看服务和配对状态。" :
      signIn ? "请在 T3 提供方设置中完成登录，然后重新检查。" : "";
    emptyHint.hidden = !emptyHint.textContent;
    const action = needsConnection ? "查看本机连接" : checking ? "正在读取…" : "重新检查";
    emptyAction.textContent = action; emptyAction.setAttribute("aria-label", action); emptyAction.title = action;
    emptyAction.dataset.action = needsConnection ? "connection" : "check"; emptyAction.disabled = !needsConnection && !!checking;
    emptyAction.hidden = data.differentEnvironment;
    for (const [id, view] of articles) if (!visibleList.some(account => account.instanceId === id)) { view.article.remove(); articles.delete(id); }
    visibleList.forEach((account, index) => syncArticle(account, index, settings.quotaMode, data.current, status.source?.origin, canRefresh));
    const low = visibleList.flatMap(account => account.pools.flatMap(pool => [pool.five, pool.week]))
      .filter(window => window && !window.stale && window.remaining <= 20).length;
    figures.hidden = !visibleList.length;
    figures.textContent = `${visibleList.length} 个账号实例 · ${low} 个低余量窗口`;
    figures.title = "按最近有效读数统计剩余额度不超过 20% 的窗口。";
    const other = data.list.filter(account => account.other); others.hidden = !other.length;
    otherCount.textContent = String(other.length);
    otherList.replaceChildren(...other.map(account => {
      const line = el("li"); line.append(plain("span", account.label), el("span", "ir-note",
        account.status === "disabled" ? "已停用" : statusText(account.status))); return line;
    }));
    updateSource(status, data, accounts);
    if (canRefresh) document.defaultView.queueMicrotask(() => { if (active && last === signature) refreshAccounts(visibleList, true); });
  }
  return (flags, visible) => {
    const opened = !active && visible;
    active = visible; settings = flags;
    if (!active) { changes.panels.delete(redrawWakeup); attempts.clear(); last = undefined; return; }
    changes.panels.add(redrawWakeup);
    update();
    if (opened) void check();
  };
}
