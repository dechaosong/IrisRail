import { modelChoice } from "../adapters/collaboration.mjs";
import { control, element, icon } from "./controls.js";
import { t } from "./i18n.js";

function optionName(id) {
  return ({ xhigh: "Extra High", priority: "Fast", default: "Standard", ultrathink: "Ultrathink" })[id] ??
    id.charAt(0).toUpperCase() + id.slice(1);
}

function providerMark(document, model) {
  const mark = element(document, "span", "ir-rel-mark ir-model-mark");
  mark.setAttribute("aria-hidden", "true");
  if (["codex", "claude", "antigravity"].includes(model.brand)) mark.dataset.brand = model.brand;
  else mark.append(icon(document, "context"));
  if (model.badge) mark.append(element(document, "small", "", model.badge));
  mark.translate = false;
  return mark;
}

export function modelField(document, panel, models, label, value, change, back, position) {
  const el = (tag, cls, text) => element(document, tag, cls, text);
  const literal = (cls, text) => {
    const node = el("span", cls, text);
    node.translate = false;
    return node;
  };
  const button = (name, run, cls) => {
    const node = control(document, "", name, run);
    node.classList.add(cls);
    return node;
  };
  const saved = modelChoice(value, models);
  const trigger = button(label, open, "ir-team-select");
  trigger.setAttribute("aria-haspopup", "dialog");
  const name = saved ? [saved.model.name, ...Object.values(saved.options).map(optionName)].join(" · ") :
    t(document, value ? "已不可用，请重选" : "自动选择");
  trigger.title = saved ? saved.model.provider + " · " + name : name;
  if (saved) trigger.append(providerMark(document, saved.model));
  trigger.append(literal("ir-team-grow", name), icon(document, "chevron"));
  return trigger;

  function open() {
    const slot = [...panel.querySelectorAll(".ir-team-select")].indexOf(trigger);
    const rows = [...models].filter(([, model]) => model.reason !== "已停用");
    const providers = new Map(rows.map(([, m]) => [m.instanceId, m]));
    const favorites = rows.filter(([, m]) => m.favorite != null).sort((a, b) => a[1].favorite - b[1].favorite);
    const all = Symbol(), starred = Symbol();
    let scope = saved && saved.model.favorite == null ? saved.model.instanceId : favorites.length ? starred : all;
    let selected = saved?.id, options = { ...saved?.options };
    const rail = el("div", "ir-model-rail"), middle = el("div", "ir-model-middle"), detail = el("div", "ir-model-detail");
    const body = el("div", "ir-model-body"), footer = el("div", "ir-model-footer");
    const searchBox = el("div", "ir-model-search"), search = el("input", "ir-team-search"), results = el("div", "ir-team-results");
    const apply = button("选用模型", commit, "ir-model-apply");
    apply.textContent = "选用模型";
    const railButtons = new Map();
    const tabs = (id, text, mark) => {
      const item = button(text, () => {
        scope = id;
        search.value = "";
        render();
        search.focus();
      }, "ir-model-tab");
      item.append(mark);
      if (typeof id === "string") item.translate = false;
      rail.append(item); railButtons.set(id, item);
    };
    if (favorites.length) tabs(starred, "收藏模型", icon(document, "star"));
    tabs(all, "全部模型", icon(document, "grid"));
    for (const [id, model] of providers) {
      tabs(id, model.provider, providerMark(document, model));
    }
    function returnToForm() {
      back();
      panel.querySelectorAll(".ir-team-select")[slot]?.focus({ preventScroll: true });
    }
    function commit() {
      if (!selected || models.get(selected)?.reason) return;
      const { instanceId, model } = models.get(selected);
      change(Object.keys(options).length ? JSON.stringify([instanceId, model, options]) : selected);
      returnToForm();
    }
    function pick(id) {
      if (selected !== id) {
        selected = id;
        options = id === saved?.id ? { ...saved.options } : {};
      }
      for (const item of results.querySelectorAll(".ir-team-option")) item.setAttribute("aria-pressed", String(item.value === id));
      describe();
    }
    function describe() {
      const model = models.get(selected);
      apply.disabled = !model || !!model.reason;
      detail.replaceChildren();
      if (!model) return;
      const head = el("div", "ir-model-head");
      head.append(literal("", model.name), literal("", model.provider));
      head.title = model.provider + " · " + model.name;
      head.translate = false;
      detail.append(head);
      if (!model.options.length) detail.append(el("p", "ir-team-hint", "使用模型默认设置"));
      for (const opt of model.options) {
        const speed = opt.id === "serviceTier";
        const group = el("div", speed ? "ir-model-speed" : "ir-model-effort");
        const caption = speed ? "服务速度" : "推理强度";
        group.setAttribute("role", "group"); group.setAttribute("aria-label", caption);
        detail.append(el("span", "ir-model-caption", caption), group);
        const warning = el("small", "ir-team-hint", "Fast 会增加用量");
        if (speed) detail.append(warning);
        function sync() {
          for (const item of group.children) item.setAttribute("aria-pressed", String((options[opt.id] ?? opt.preferred) === item.value));
          warning.hidden = (options[opt.id] ?? opt.preferred) !== "priority";
        }
        for (const id of opt.values) {
          const item = button(optionName(id), () => {
            if (options[opt.id] === id) delete options[opt.id];
            else options[opt.id] = id;
            sync();
          }, "ir-model-setting");
          item.value = id;
          item.append(literal("", optionName(id)));
          if (!speed && opt.preferred === id) item.append(el("small", "", "默认"));
          if (!speed) item.append(icon(document, "settle"));
          group.append(item);
        }
        sync();
      }
    }
    function render() {
      const query = search.value.trim().toLowerCase();
      const words = query.split(/\s+/).filter(Boolean);
      const source = query || scope === all ? rows : scope === starred ? favorites : rows.filter(([, m]) => m.instanceId === scope);
      const matches = source.filter(([, m]) => {
        const text = [m.name, m.model, m.instanceId, m.provider].join(" ").toLowerCase();
        return words.every(word => text.includes(word));
      });
      for (const [id, item] of railButtons) item.setAttribute("aria-pressed", String(id === (query ? all : scope)));
      results.replaceChildren(); results.scrollTop = 0;
      if (!matches.some(([key, m]) => key === selected && !m.reason)) {
        const next = matches.find(([, m]) => !m.reason)?.[0];
        if (next !== selected) { selected = next; options = selected === saved?.id ? { ...saved.options } : {}; }
      }
      // Keep a previously chosen model visible even when it is beyond the first page.
      if (!query && selected === saved?.id) {
        const index = matches.findIndex(([id]) => id === selected);
        if (index >= 32) matches.unshift(...matches.splice(index, 1));
      }
      let cursor = 0;
      function appendPage() {
        for (const [id, model] of matches.slice(cursor, cursor + 32)) {
          const item = button(model.name + " · " + model.provider, () => pick(id), "ir-team-option");
          item.value = id; item.translate = false;
          item.setAttribute("aria-pressed", String(id === selected));
          item.append(providerMark(document, model), literal("ir-team-grow", model.name));
          if (model.reason) item.append(el("small", "", t(document, model.reason)));
          else item.append(icon(document, "settle"));
          item.disabled = !!model.reason;
          results.append(item);
        }
        cursor += 32;
        if (cursor < matches.length) {
          const more = button("显示更多", () => {
            const index = cursor;
            more.remove(); appendPage(); results.children[index]?.focus();
          }, "ir-team-more");
          more.textContent = "显示更多"; results.append(more);
        }
      }
      appendPage();
      if (!query) results.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
      if (!matches.length) results.append(el("p", "ir-team-hint", "没有匹配项"));
      describe();
    }
    search.type = "search";
    search.placeholder = t(document, "搜索所有模型");
    search.setAttribute("aria-label", "搜索所有模型");
    search.oninput = render;
    search.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === "Enter") { event.preventDefault(); commit(); }
      if (event.key === "ArrowDown") { event.preventDefault(); results.querySelector("button:enabled")?.focus(); }
    };
    results.onkeydown = event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      const items = [...results.querySelectorAll("button:enabled")];
      const next = items.indexOf(event.target) + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0) search.focus();
      else items[next]?.focus();
    };
    const exit = button("返回", returnToForm, "ir-model-back");
    exit.append(icon(document, "chevron"), el("span", "", "返回"));
    const auto = button("自动选择", () => { change(""); returnToForm(); }, "ir-model-auto");
    auto.textContent = "自动选择";
    searchBox.append(icon(document, "search"), search);
    middle.append(searchBox, results); body.append(rail, middle, detail);
    footer.append(exit, el("span", "ir-team-grow", label), auto, apply);
    panel.replaceChildren(body, footer);
    render(); position(); search.focus();
  }
}
