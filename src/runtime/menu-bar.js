import { quotaFreshUntil } from "../adapters/quota-cache.mjs";
import { validAccountAlias } from "../adapters/account-alias.mjs";
import { control, element, icon } from "./controls.js";
import { t } from "./i18n.js";

const maxSources = 16;
export const menuIntervals = [1, 2, 5, 10];
export const defaultMenuInterval = 5;
const sourceKey = ({ environment, instance, scope, brand, pool }) => JSON.stringify([environment, instance, scope, brand, pool]);
const periodOn = (ref, kind, flags) => ref[kind] ?? (kind === "five" ? flags.menuFive : flags.menuWeek);
const hasPeriod = (ref, flags) => periodOn(ref, "five", flags) || periodOn(ref, "week", flags);
function brandFor(driver) {
  if (["claude-code", "claudeAgent"].includes(driver)) return "claude";
  if (driver === "antigravity-acp") return "antigravity";
  return Object.hasOwn(brands, driver) ? driver : "other";
}
const brands = { codex: "Codex", antigravity: "AGY", claude: "Claude", opencode: "OpenCode", other: "其他" };
const pools = { default: "", gemini: "Gemini", "claude-gpt": "Claude / GPT" };
const used = flags => (flags.menuPercent === "inherit" ? flags.quotaMode : flags.menuPercent) === "used";

// Keep only the binding and explicit menu preferences, never the provider's account label.
export function menuSources(saved) {
  const unique = new Map();
  for (const item of Array.isArray(saved) ? saved : []) {
    const { environment, instance, scope, brand, pool } = item ?? {};
    if (![environment, instance, scope, brand, pool].every(v => typeof v === "string" && v.length <= 512) ||
        !environment || !instance || !Object.hasOwn(brands, brand) || !Object.hasOwn(pools, pool) ||
        (brand !== "antigravity" && pool !== "default")) continue;
    const ref = { environment, instance, scope, brand, pool };
    if (item.alias && validAccountAlias(item.alias, false)) ref.alias = item.alias;
    for (const period of ["five", "week"]) if (typeof item[period] === "boolean") ref[period] = item[period];
    unique.set(sourceKey(ref), ref);
    if (unique.size === maxSources) break;
  }
  return [...unique.values()];
}

// Older pins used the credential revision. Upgrade only while that exact login
// is still present. An instance alone can be reused by a different account.
export function upgradeMenuSources(saved, environment, quotas) {
  let result = saved;
  for (const [i, ref] of saved.entries()) {
    if (ref.brand !== "antigravity" || ref.environment !== environment || !ref.scope || ref.scope.startsWith("agy:")) continue;
    const account = quotas?.[ref.instance];
    if (!account?.menuScope || account.quotaScope !== ref.scope || brandFor(account.driver) !== ref.brand) continue;
    if (result === saved) result = saved.slice();
    result[i] = { ...ref, scope: account.menuScope };
  }
  return result;
}

function choices({ id, list }) {
  const rows = new Map();
  if (!id) return rows;
  const groups = new Map();
  for (const account of list) {
    if (account.other || !account.pools?.length ||
        !["ready", "loading", "idle", "unavailable", "failed"].includes(account.status)) continue;
    const brand = brandFor(account.brand);
    const available = account.pools.filter(pool => {
      if (!Object.hasOwn(pools, pool.id) || (brand !== "antigravity" && pool.id !== "default")) return false;
      return (account.refreshable && (brand !== "antigravity" || pool.id !== "default")) ||
        [pool.five, pool.week].some(w => w && !w.supplemental);
    });
    if (!available.length) continue;
    if (!groups.has(brand)) groups.set(brand, []);
    groups.get(brand).push({ account, available });
  }
  for (const [brand, accounts] of groups) {
    accounts.sort((a, b) => a.account.instanceId.localeCompare(b.account.instanceId));
    for (const [i, { account, available }] of accounts.entries()) {
      const scope = account.menuScope ?? account.quotaScope ?? "";
      for (const pool of available) {
        const ref = { environment: id, instance: account.instanceId, scope, brand, pool: pool.id };
        rows.set(sourceKey(ref), { ref, account, pool, number: accounts.length > 1 ? i + 1 : 0 });
      }
    }
  }
  return rows;
}

function quotaReading(window, remaining, stale) {
  if (!window || window.supplemental || !Number.isFinite(remaining) || remaining < 0 || remaining > 100) return null;
  return { remaining, reset: Math.max(0, Date.parse(window.resetsAt) || 0), stale: !!(window.stale || stale) };
}
function quota(row, kind) {
  // A saved binding stays removable even when its account or pool has gone away.
  if (!row?.pool) return null;
  const window = row.pool[kind];
  return quotaReading(window, window?.remaining, row.account.refreshFailed);
}

export function menuBarSettings(document, parent, store, actions, settingRow, choiceGroup, openStats) {
  const el = (tag, cls, text) => element(document, tag, cls, text);
  function switchFor(key, name) {
    const button = control(document, "", name, () => store.set({ [key]: !store.get()[key] }));
    button.className = "ir-switch"; button.dataset.setting = key;
    button.setAttribute("role", "switch"); button.append(el("span"));
    return button;
  }
  const toggle = switchFor("menuBar", "在菜单栏显示 T3");
  const line = settingRow(parent, "在菜单栏显示 T3", "", toggle);
  const details = el("div", "ir-menu-display");
  const source = choiceGroup(document, "额度来源", [[false, "跟随当前模型"], [true, "指定来源"]], menuFixed => {
    if (menuFixed !== store.get().menuFixed) store.set({ menuFixed });
  });
  const percent = choiceGroup(document, "百分比", [["inherit", "跟随套餐设置"], ["remaining", "剩余"], ["used", "已用"]],
    menuPercent => store.set({ menuPercent }));
  const mark = choiceGroup(document, "鸢尾花图标", [["static", "静态"], ["dynamic", "动态"], ["hidden", "隐藏"]],
    menuMark => store.set({ menuMark }));
  const interval = choiceGroup(document, "更新间隔", menuIntervals.map(minutes => [minutes, minutes + " 分钟"]),
    menuInterval => store.set({ menuInterval }));
  const fields = el("div", "ir-menu-fields");
  const checks = [];
  for (const [key, name, period] of [["menuFive", "5 小时", "five"], ["menuWeek", "7 天", "week"], ["menuTokens", "今日 Token"]]) {
    const box = el("input", "ir-check"), label = el("label");
    box.type = "checkbox"; box.dataset.setting = key;
    box.addEventListener("change", () => {
      const patch = { [key]: box.checked };
      if (period && store.get().menuFixed) {
        patch.menuSources = store.get().menuSources.map(ref => {
          const { [period]: override, ...rest } = ref;
          return rest;
        });
      }
      store.set(patch);
    });
    label.append(box, el("span", "", name)); fields.append(label);
    checks.push([key, box, period]);
  }
  const picker = el("section", "ir-menu-picker"), list = el("div", "ir-menu-sources");
  picker.popover = "auto";
  picker.setAttribute("aria-label", "指定来源");
  const title = el("div", "ir-menu-picker-head"), help = el("div", "ir-setting-hint");
  const clear = control(document, "清空选择", "清空选择", () => store.set({ menuSources: [] }));
  title.append(el("span", "", "菜单栏订阅"), clear);
  picker.append(title, list, help);
  const trigger = source.buttons[1], summary = el("span");
  trigger.replaceChildren(summary, icon(document, "chevron"));
  trigger.classList.add("ir-menu-trigger"); trigger.popoverTargetElement = picker;
  const labels = switchFor("menuLabels", "显示周期标记");
  const preview = el("output", "ir-setting-hint"), stats = control(document, "打开统计选项", "打开统计选项", openStats);
  function row(name, node) {
    const wrap = el("div", "ir-menu-row");
    wrap.append(el("span", "ir-setting-label", name), node); details.append(wrap);
    return wrap;
  }
  const markLabel = row("鸢尾花图标", mark.group).firstChild;
  markLabel.classList.add("ir-flower-label");
  markLabel.prepend(icon(document, "iris"));
  row("额度来源", source.group);
  row("显示内容", fields);
  const labelRow = row("显示周期标记", labels);
  const percentRow = row("百分比", percent.group);
  row("更新间隔", interval.group);
  const caption = el("div", "ir-menu-caption");
  caption.append(preview, stats); details.append(caption, picker);
  parent.append(details);
  const changeText = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const open = () => picker.matches(":popover-open");
  let layout, lifetime, editing;
  const page = document.defaultView;
  const settingsPage = parent.closest(".ir-settings-page");
  function place() {
    if (!open()) return;
    const r = trigger.getBoundingClientRect(), gap = 6;
    const bounds = settingsPage.getBoundingClientRect(), center = r.top + r.height / 2;
    if (center >= bounds.bottom || center <= bounds.top) {
      picker.hidePopover();
      return;
    }
    const above = r.top - 2 * gap, below = page.innerHeight - r.bottom - 2 * gap;
    const up = below < picker.scrollHeight + 2 && above > below;
    picker.style.maxHeight = Math.max(0, up ? above : below) + "px";
    picker.style.left = Math.max(gap, Math.min(r.right - picker.offsetWidth, page.innerWidth - picker.offsetWidth - gap)) + "px";
    picker.style.top = Math.max(gap, up ? r.top - gap - picker.offsetHeight : r.bottom + gap) + "px";
    picker.style.visibility = "visible";
  }
  function reset() {
    editing = layout = null;
    list.replaceChildren();
    lifetime?.abort(); lifetime = null;
  }
  picker.addEventListener("beforetoggle", event => {
    if (event.newState === "closed") { reset(); return; }
    // A pointer click can run microtasks before the popover enters the top layer.
    // Measure the open popover before painting, including on subsequent opens.
    picker.style.visibility = "hidden";
    if (!store.get().menuFixed) store.set({ menuFixed: true });
    syncList(store.get());
    lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    const frame = page.requestAnimationFrame(place);
    const resize = new page.ResizeObserver(place);
    resize.observe(picker);
    resize.observe(trigger);
    lifetime.signal.addEventListener("abort", () => {
      page.cancelAnimationFrame(frame);
      resize.disconnect();
    });
    page.addEventListener("resize", place, options);
    page.addEventListener("scroll", place, options);
    const root = parent.getRootNode();
    root.addEventListener("scroll", place, { ...options, capture: true });
    // Focus can still be on the trigger. Dismiss the popover before the surrounding settings dialog.
    root.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault(); event.stopPropagation();
      if (editing) { editing.cancel(); return; }
      picker.hidePopover(); trigger.focus({ preventScroll: true });
    }, { ...options, capture: true });
  });
  picker.addEventListener("keydown", event => event.stopPropagation());
  function rename(id, button, fallback) {
    const saved = store.get().menuSources.find(item => sourceKey(item) === id);
    if (!saved) return;
    editing?.cancel();
    const editor = el("div", "ir-menu-editor"), input = el("input");
    input.autocomplete = "off"; input.spellcheck = false;
    input.setAttribute("aria-label", "菜单栏名称");
    input.placeholder = fallback; input.value = saved.alias ?? "";
    function cancel() {
      editing = null;
      editor.remove();
      button.focus({ preventScroll: true });
    }
    function save() {
      const alias = input.value.trim();
      if (!validAccountAlias(alias, false)) {
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      cancel();
      store.set({ menuSources: store.get().menuSources.map(item => sourceKey(item) === id ? { ...item, alias } : item) });
    }
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); save(); }
    });
    const hint = el("small", "", "仅用于本机菜单栏，最多 16 个字符。留空恢复默认。");
    hint.id = "ir-menu-name-help";
    input.setAttribute("aria-describedby", hint.id);
    editor.append(input, control(document, "取消", "取消", cancel), control(document, "保存", "保存", save), hint);
    editing = { id, cancel };
    button.parentElement.prepend(editor);
    place();
    input.focus({ preventScroll: true }); input.select();
  }
  function syncList(flags) {
    const rows = choices(actions.accounts({ menu: true }));
    const picked = new Map(flags.menuSources.map(ref => [sourceKey(ref), ref]));
    for (const [key, ref] of picked) if (!rows.has(key)) rows.set(key, { ref, number: 0 });
    const key = JSON.stringify([...rows].map(([id, r]) => [id, r.number, r.account?.label]));
    if (layout !== key) {
      editing?.cancel();
      layout = key;
      list.replaceChildren();
      for (const [id, { ref }] of rows) {
        const row = el("div", "ir-menu-account"), label = el("label"), box = el("input", "ir-check");
        box.type = "checkbox";
        box.onchange = () => {
          const saved = store.get().menuSources;
          store.set({ menuSources: box.checked ? [...saved, ref] : saved.filter(item => sourceKey(item) !== id) });
        };
        const mark = el("span", "ir-rel-mark");
        if (["other", "opencode"].includes(ref.brand)) mark.append(icon(document, "grid"));
        else mark.dataset.brand = ref.brand;
        const name = el("span", "ir-menu-name");
        const primary = el("span"), detail = el("small");
        name.translate = false;
        name.append(primary, detail);
        label.append(box, mark, name);
        const edit = control(document, "", "修改菜单栏名称", () => rename(id, edit, t(document, brands[ref.brand]) +
          (pools[ref.pool] ? " · " + pools[ref.pool] : "")));
        edit.classList.add("ir-icon", "ir-menu-rename");
        edit.append(icon(document, "rename"));
        const values = el("span", "ir-menu-values");
        for (const [kind, short] of [["five", "5h"], ["week", "7d"]]) {
          const button = control(document, "", short, () => {
            const flags = store.get();
            store.set({ menuSources: flags.menuSources.map(item => sourceKey(item) !== id ? item :
              { ...item, [kind]: !periodOn(item, kind, flags) }) });
          });
          button.translate = false;
          button.append(el("span", "", short), el("span"));
          values.append(button);
        }
        row.append(label, edit, values); list.append(row);
      }
    }
    clear.disabled = !picked.size;
    let i = 0;
    for (const [id, row] of rows) {
      const node = list.children[i++], box = node.querySelector(".ir-check"), selected = picked.get(id);
      const edit = node.querySelector(".ir-menu-rename"), { ref, account, number } = row;
      const [primary, detail] = node.querySelector(".ir-menu-name").children;
      const pool = pools[ref.pool] ? " · " + pools[ref.pool] : "";
      const brand = t(document, brands[ref.brand]);
      const duplicate = selected && number && flags.menuSources.some(other => other !== selected && !other.alias &&
        other.brand === ref.brand && other.pool === ref.pool);
      const title = selected?.alias || brand + (duplicate ? " " + number : "") + pool;
      const label = account && (number || ref.brand === "other") ? account.label : "";
      const subtitle = !account ? t(document, "来源不可用，取消勾选可移除") :
        selected?.alias ? (label || brand) + pool : label === title ? "" : label;
      changeText(primary, title); changeText(detail, subtitle);
      detail.hidden = !subtitle;
      if (detail.title !== subtitle) detail.title = subtitle;
      edit.hidden = !selected || !account;
      if (edit.hidden && editing?.id === id) editing.cancel();
      box.checked = !!selected;
      box.disabled = !selected && picked.size >= maxSources;
      const [five, week] = node.lastChild.children;
      for (const [kind, cell] of [["five", five], ["week", week]]) {
        cell.disabled = !selected || !row.account;
        cell.setAttribute("aria-pressed", String(!!selected && periodOn(selected, kind, flags)));
        const w = quota(row, kind);
        const valid = w && (!w.reset || w.reset > Date.now());
        const text = valid ? Math.round(used(flags) ? 100 - w.remaining : w.remaining) + "%" : "—";
        const description = [title, cell.firstChild.textContent, valid && w.stale && t(document, "上次读数")].filter(Boolean).join(" ");
        if (cell.title !== description) {
          cell.title = description; cell.setAttribute("aria-label", description);
        }
        changeText(cell.lastChild, text);
      }
    }
    const hint = !rows.size ? "暂无可选来源，请先在「套餐配额」中检查账号。" :
      picked.size >= maxSources ? "最多选择 16 个来源。" : "勾选订阅后可单独切换 5h 和 7d。两个周期都关掉时只显示订阅图标。";
    changeText(help, t(document, hint));
  }
  return (flags, visible) => {
    const state = actions.status(), enabled = flags.menuBar === true;
    toggle.disabled = !enabled && !state.menuBar;
    toggle.setAttribute("aria-checked", String(enabled));
    const hint = !state.menuBar ? "需要支持菜单栏的 Iris 本机服务。" : "点击图标查看订阅明细和重置时间。";
    changeText(line.querySelector(".ir-setting-hint"), t(document, hint));
    details.hidden = !enabled;
    if (!visible || !enabled || !flags.menuFixed) {
      if (open()) picker.hidePopover();
      if (!visible || !enabled) return;
    }
    const pinned = flags.menuFixed ? flags.menuSources : [];
    for (const [key, box, period] of checks) {
      const active = period && pinned.length ? pinned.map(ref => periodOn(ref, period, flags)) : [flags[key]];
      box.checked = active.every(Boolean);
      box.indeterminate = !box.checked && active.some(Boolean);
    }
    labelRow.hidden = percentRow.hidden = !checks.slice(0, 2).some(([, box]) => box.checked || box.indeterminate);
    labels.setAttribute("aria-checked", String(flags.menuLabels));
    mark.sync(flags.menuMark); interval.sync(flags.menuInterval);
    source.sync(flags.menuFixed); percent.sync(flags.menuPercent);
    changeText(summary, pinned.length ? t(document, "已选订阅") + " " + pinned.length : t(document, "指定来源"));
    if (open()) { syncList(flags); place(); }
    const missing = flags.menuTokens && !state.usageOptions?.localUsage;
    stats.hidden = !missing;
    const description = flags.menuFixed && !pinned.length ? "选择要显示的账号或模型池，可多选。" :
      pinned.length > 3 ? "菜单栏显示前三项，点击图标可查看全部。" : "";
    const tokens = missing ? "今日 Token 需要开启「本机 Token 与模型」。" :
      flags.menuTokens ? "Σ 表示本机今日 Token，按本机自然日统计，含缓存输入。" : "";
    const motion = flags.menuMark === "dynamic" ? "当前会话工作时，鸢尾花会轻轻开合。" : "";
    changeText(preview, [motion, description, tokens].filter(Boolean).map(text => t(document, text)).join(" "));
    caption.hidden = !preview.textContent;
  };
}

const today = () => new Date().toLocaleDateString("sv-SE");
export function todayTokens(report, day) {
  const row = report?.days?.find(item => item.day === day);
  if (!report?.providers?.length || !row || ![row.input, row.output, row.input + row.output].every(n => Number.isSafeInteger(n) && n >= 0)) {
    return "unavailable";
  }
  return { total: row.input + row.output, partial: !!report.partial };
}

// Only an explicit menu alias may accompany the figures. Keep account labels and IDs in settings.
export function menuBarPublisher(page, desktop, usage, failed, providers) {
  let timer, interval, working, enabled = false, last, flags, subscription, scan, reading, stopped = false, unavailable;
  function forget() {
    scan?.abort();
    scan = reading = null;
  }
  function tokens(periodic) {
    const revision = usage.usageOptions()?.localUsage && usage.localRevision();
    if (!revision) { forget(); return usage.usageOptions()?.localUsage ? "unavailable" : "off"; }
    const day = today();
    if (reading?.revision !== revision || reading?.day !== day) {
      forget();
      reading = { day, revision, value: "loading" };
    }
    if (!scan && (periodic || reading.value === "loading")) {
      const current = scan = new AbortController();
      // Reuse the existing report on open. Scheduled reads can be faster than
      // the five-minute shared cache and must actually sample today's usage.
      usage.readReport("localUsage", revision, { days: 1, ...(periodic && { force: true }) }, current.signal)
        .then(report => todayTokens(report, day), () => "unavailable")
        .then(value => {
          if (current !== scan) return;
          scan = null;
          reading.value = value;
          publish();
        });
    }
    return reading.value;
  }
  // A render can occur on every output fragment. Sample new bindings once,
  // then only on the menu timer. Both AGY pools share one account request.
  const attempts = new Set(), queued = new Set();
  function sample(data, row, periodic) {
    const { account, ref } = row;
    if (!data.generation || !account.refreshable || account.refreshing) return;
    // Re-sample after renewal even when the pinned account has not changed.
    const { quotaScope } = account;
    const key = JSON.stringify([data.generation, ref.environment, ref.instance, quotaScope]);
    if (attempts.has(key) || queued.has(key)) return;
    attempts.add(key);
    if (!periodic && !account.needsRefresh) return;
    const fixed = flags.menuFixed, generation = data.generation;
    // Keep the service's failure backoff and avoid a second probe if the
    // composer just refreshed this account. Otherwise honor short intervals.
    const age = Date.now() - Date.parse(account.checkedAt);
    const ifStale = !periodic || account.needsRefresh || account.status !== "ready" ||
      !!account.refreshFailed || age < interval / 2;
    queued.add(key);
    queueMicrotask(() => {
      queued.delete(key);
      if (stopped || !enabled || flags.menuFixed !== fixed) return;
      const current = providers.accounts({ menu: true });
      if (current.id !== ref.environment || current.generation !== generation) return;
      const bound = choices(current).get(sourceKey(ref));
      if (!bound?.account.refreshable || bound.account.refreshing || bound.account.quotaScope !== quotaScope) return;
      const selected = fixed ? flags.menuSources.some(item => hasPeriod(item, flags) && sourceKey(item) === sourceKey(ref)) :
        (flags.menuFive || flags.menuWeek) && subscription?.account?.instanceId === ref.instance &&
          subscription.account.quotaScope === quotaScope;
      if (selected) void providers.refreshQuota(ref.instance, ifStale, current.id);
    });
  }
  let previous = new Map();
  function selectedSources(periodic) {
    if (!flags.menuSources.length) { previous.clear(); return []; }
    const data = providers.accounts({ menu: true, pinned: true }), available = choices(data), selected = [];
    const next = new Map();
    for (const ref of flags.menuSources) {
      const key = sourceKey(ref), row = available.get(key);
      const entry = { brand: ref.brand, pool: ref.pool, number: row?.number ?? 0 };
      if (ref.alias) entry.alias = ref.alias;
      const account = row?.account;
      const transient = account && (account.refreshing || account.refreshFailed ||
        ["idle", "loading", "failed", "unavailable"].includes(account.status));
      for (const kind of ["five", "week"]) {
        if (!periodOn(ref, kind, flags)) continue;
        entry[kind] = quota(row, kind);
        const old = previous.get(key)?.[kind];
        if (!entry[kind] && transient && old && !row.pool[kind]) entry[kind] = { ...old, stale: true };
      }
      if (row && ref.scope) next.set(key, entry);
      selected.push(entry);
      if (row && hasPeriod(ref, flags)) sample(data, row, periodic);
    }
    previous = next;
    return selected;
  }
  function publish(periodic = false) {
    if (stopped) return;
    const { daemon, menuBar, menuBarRevision } = desktop.status();
    if (daemon !== "ready" || !menuBar) return;
    // Losing the native item invalidates the last delivery, even when the
    // figures are identical. Recovery must not force quota or usage reads.
    if (unavailable && !periodic && enabled && unavailable.revision === menuBarRevision) return;
    if (periodic) attempts.clear();
    const state = { enabled };
    if (enabled) {
      const account = subscription?.account;
      state.focused = page.document.hasFocus();
      state.used = used(flags);
      state.english = usage.lang() === "en";
      if (flags.menuMark === "hidden") state.hideMark = true;
      else if (working && flags.menuMark === "dynamic" && !flags.powerSave) state.active = true;
      if (flags.menuLabels === false) state.labels = false;
      if (flags.menuFixed) {
        state.sources = selectedSources(periodic);
      } else {
        if (periodic && account?.instanceId && (flags.menuFive || flags.menuWeek)) {
          const data = providers.accounts({ menu: true });
          for (const row of choices(data).values()) {
            if (row.ref.instance === account.instanceId && row.account.quotaScope === account.quotaScope) {
              sample(data, row, true);
              break;
            }
          }
        }
        if (account?.driver && (flags.menuFive || flags.menuWeek)) state.icon = brandFor(account.driver);
        const stale = account && (account.stale || account.refreshFailed || quotaFreshUntil(account) <= Date.now());
        if (flags.menuFive) state.five = quotaReading(subscription?.five, subscription?.five?.remainingPercent, stale);
        if (flags.menuWeek) state.week = quotaReading(subscription?.week, subscription?.week?.remainingPercent, stale);
      }
      if (flags.menuTokens) state.tokens = tokens(periodic);
    }
    const key = JSON.stringify([menuBarRevision, state]);
    if (last === key && !periodic) return;
    last = key;
    desktop.request("menu-bar", state).then(() => {
      if (last === key) unavailable = null;
    }, error => {
      if (stopped || last !== key) return;
      last = null;
      if (!enabled || error.status === 401 || desktop.status().daemon !== "ready") return;
      if (!unavailable) failed(error);
      unavailable = { revision: menuBarRevision };
    });
  }
  return {
    sync(options, data, active = false) {
      const on = options.menuBar === true;
      if (stopped || (!enabled && !on)) return;
      enabled = on;
      working = active;
      flags = options;
      subscription = enabled ? data : null;
      if (!enabled || !flags.menuFixed) previous.clear();
      if (!enabled || !flags.menuTokens) forget();
      const next = enabled ? (flags.menuInterval ?? defaultMenuInterval) * 60000 : 0;
      if (interval !== next) {
        if (timer != null) page.clearInterval(timer);
        interval = next;
        timer = enabled ? page.setInterval(() => publish(true), interval) : null;
      }
      if (!enabled) { unavailable = null; attempts.clear(); }
      publish();
    },
    close() { stopped = true; page.clearInterval(timer); forget(); subscription = null; }
  };
}
