import { slots } from "../adapters/selectors.js";

const heading = 'button[data-sidebar-row^="folder:"][aria-expanded]';

export function folderDropTargets(page, list, row, pins, folder) {
  const homeButton = () => [...list.querySelectorAll(heading)].find(button =>
    !button.closest("[inert]") && button.dataset.sidebarRow === folder.name);
  const moreButton = () => [...list.querySelectorAll("button[data-sidebar-parent]")].find(button =>
    button.dataset.sidebarParent === folder.name && button.dataset.sidebarRow === `${folder.name}:more` && !button.closest("[inert]"));
  let hoverTimer, temporary, marked, expandedMore;

  function restore() {
    if (expandedMore) {
      expandedMore = false;
      const more = moreButton();
      if (more?.querySelector("svg.rotate-180")) more.click();
    }
    if (!temporary) return;
    temporary = false;
    const button = homeButton();
    if (button?.getAttribute("aria-expanded") === "true") button.click();
  }
  function mark(node) {
    if (marked === node) return;
    marked?.removeAttribute("data-irisrail-unpin-target");
    marked = node;
    marked?.setAttribute("data-irisrail-unpin-target", "");
  }
  function show(target) {
    const onHeader = target?.kind === "header";
    const button = onHeader && target.button;
    if (button && button.getAttribute("aria-expanded") === "false") {
      hoverTimer ??= page.setTimeout(() => {
        hoverTimer = undefined;
        if (button.isConnected && button.getAttribute("aria-expanded") === "false") {
          temporary = true;
          button.click();
        }
      }, 500);
    } else {
      page.clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
    if (!onHeader && target?.kind !== "slot") restore();
    mark(onHeader ? button : null);
  }
  return {
    at(y, baseline, previous) {
      // Hit-test layout slots. Transforms on the lifted card and on moving
      // neighbours describe their animation, not a change of destination.
      const local = y - (pins.header.getBoundingClientRect().top - pins.header.offsetTop);
      if (local < pins.divider.offsetTop) return;
      let hit = baseline.find(item => !item.inert && item.offsetHeight && local >= item.offsetTop - 1 &&
        local < item.offsetTop + item.offsetHeight);
      // A card can lose its pinned padding as it crosses the boundary. Keep the
      // trailing edge of a visible folder row droppable throughout that shift.
      if (!hit) hit = baseline.find(item => {
        if (!item.matches(slots.row) || !item.querySelector(slots.button)?.dataset.sidebarParent?.startsWith("folder:")) return false;
        const bottom = item.offsetTop + item.offsetHeight;
        return item.offsetHeight && local >= bottom && local < bottom + 8;
      });
      if (!hit) return;
      if (hit === row && previous?.kind === "slot") return previous;
      const button = hit.querySelector(heading);
      const parent = button?.dataset.sidebarRow ?? hit.querySelector(slots.button)?.dataset.sidebarParent;
      if (!parent?.startsWith("folder:")) return;
      if (parent !== folder.name) return { kind: "foreign" };
      const header = button ?? homeButton();
      if (button || header?.getAttribute("aria-expanded") !== "true") return { kind: "header", button: header };
      const peers = baseline.filter(item => item.matches(slots.row) && item !== row &&
        item.querySelector(slots.button)?.dataset.sidebarParent === folder.name && item.checkVisibility({ visibilityProperty: true }));
      const index = peers.indexOf(hit);
      if (index < 0) return;
      const head = hit.querySelector(slots.button);
      const middle = hit.offsetTop + (head.getBoundingClientRect().top - hit.getBoundingClientRect().top) + head.offsetHeight / 2;
      return { kind: "slot", peers, to: local < middle ? index : index + 1 };
    },
    show,
    restore,
    showMore() {
      if (homeButton()?.getAttribute("aria-expanded") !== "true") return false;
      const more = moreButton();
      if (!more || more.disabled || more.querySelector("svg.rotate-180")) return false;
      expandedMore = true;
      more.click();
      return true;
    },
    end(keepOpen) {
      page.clearTimeout(hoverTimer);
      mark(null);
      if (!keepOpen) restore();
    }
  };
}
