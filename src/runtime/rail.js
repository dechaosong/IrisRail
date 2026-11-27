import { splitKey } from "../adapters/selectors.js";
import { duration, rowStatus } from "./rows.js";
import { element, control, icon, iconButton, shadowHost, loadValue, statusLabels } from "./controls.js";

export const starredKey = "irisrail.starred.v1";

export function starStore(storage) {
  const read = () => {
    const list = loadValue(storage, starredKey, []);
    return Array.isArray(list) ? list.filter(item => item && splitKey(item.key) && typeof item.title === "string") : [];
  };
  const write = list => storage.setItem(starredKey, JSON.stringify(list));
  return {
    read,
    toggle(key, title) {
      if (!splitKey(key)) return;
      const list = read();
      write(list.some(item => item.key === key) ? list.filter(item => item.key !== key) : [...list, { key, title }]);
    },
    move(key, target) {
      const list = read(), from = list.findIndex(item => item.key === key);
      if (from < 0 || !Number.isInteger(target) || target < 0 || target >= list.length || from === target) return;
      const [entry] = list.splice(from, 1);
      list.splice(target, 0, entry);
      write(list);
    }
  };
}

export function createRail(document, { storage, store, jump, update }) {
  const { host, shadow } = shadowHost(document, "rail");
  host.className = "shrink-0";
  const panel = element(document, "section", "ir-rail");
  panel.setAttribute("aria-label", "收藏导轨");
  let expanded;
  const toggle = control(document, "", "展开或折叠收藏导轨", () => {
    expanded = !expanded;
    storage.setItem("irisrail.rail.open.v1", JSON.stringify(expanded));
    update();
  });
  const label = element(document, "strong"), count = element(document, "small");
  toggle.classList.add("ir-rail-toggle");
  toggle.append(icon(document, "star"), label, count, icon(document, "chevron"));
  label.textContent = "收藏";
  const list = element(document, "ol", "ir-stars");
  panel.append(toggle, list);
  shadow.append(panel);
  let signature, dragged;
  const entries = new Map();
  function reorder(key, to) { store.move(key, to); update(); }
  function render(threads, flags, now) {
    const stars = store.read();
    host.hidden = !flags.rail || !stars.length;
    if (host.hidden) return;
    expanded = loadValue(storage, "irisrail.rail.open.v1", false) === true;
    count.textContent = String(stars.length);
    toggle.setAttribute("aria-expanded", String(expanded));
    list.hidden = !expanded;
    const next = JSON.stringify(stars.map(star => star.key));
    if (next !== signature) {
      signature = next;
      const focus = shadow.activeElement;
      const focusKey = focus?.closest?.("[data-star]")?.dataset.star;
      const focusIndex = focusKey ? Array.from(focus.parentElement.children).indexOf(focus) : -1;
      list.replaceChildren();
      entries.clear();
      stars.forEach((star, index) => {
        const item = element(document, "li", "ir-star");
        item.dataset.star = star.key;
        item.draggable = true;
        const open = control(document, "", star.title, () => jump(star.key));
        const dot = element(document, "span", "ir-dot"), title = element(document, "span", "ir-title");
        const elapsed = element(document, "small", "ir-time");
        open.append(dot, title, elapsed);
        const up = iconButton(document, "up", "收藏上移", () => reorder(star.key, index - 1));
        const down = iconButton(document, "down", "收藏下移", () => reorder(star.key, index + 1));
        up.disabled = index === 0;
        down.disabled = index === stars.length - 1;
        const remove = iconButton(document, "close", "移出收藏", () => { store.toggle(star.key, star.title); update(); });
        item.append(open, up, down, remove);
        item.addEventListener("dragstart", event => {
          dragged = star.key;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", "IrisRail");
        });
        item.addEventListener("dragend", () => { dragged = null; });
        item.addEventListener("dragover", event => { if (dragged) event.preventDefault(); });
        item.addEventListener("drop", event => {
          event.preventDefault();
          if (dragged) reorder(dragged, index);
          dragged = null;
        });
        entries.set(star.key, { item, open, dot, title, elapsed });
        list.append(item);
      });
      if (focusKey) entries.get(focusKey)?.item.children[focusIndex]?.focus();
    }
    for (const star of stars) {
      const thread = threads.get(star.key);
      const { open, dot, title, elapsed } = entries.get(star.key);
      const status = rowStatus(thread);
      dot.dataset.status = flags.status && thread ? status : "idle";
      dot.title = thread ? statusLabels[status] : "尚无快照";
      title.textContent = thread?.title ?? star.title;
      open.setAttribute("aria-label", `${title.textContent} · ${dot.title}`);
      elapsed.textContent = flags.duration ? duration(thread, now) : "";
    }
  }
  return {
    render,
    mount(sidebar) {
      const content = sidebar?.querySelector('[data-slot="sidebar-content"]');
      const viewport = content?.closest('[data-slot="scroll-area-viewport"]') ?? content?.querySelector('[data-slot="scroll-area-viewport"]');
      const area = viewport?.parentElement;
      if (!area) { host.remove(); return; }
      if (area.previousElementSibling !== host) area.before(host);
    }, dispose: () => host.remove()
  };
}
