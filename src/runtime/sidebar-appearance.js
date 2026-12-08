import { control, element } from "./controls.js";

export const appearanceDefaults = {
  rowTintStrength: 100, rowStripeStrength: 100, taskTintStrength: 100, taskStripeStrength: 100,
  projectTintStrength: 100, projectColor: "warm", sideChatColors: false
};

const ranges = {
  status: ["rowTintStrength", "会话底色深浅"], rowStripe: ["rowStripeStrength", "会话亮条亮度"],
  subtaskTint: ["taskTintStrength", "子任务底色深浅"], subtaskStripe: ["taskStripeStrength", "子任务亮条亮度"],
  projectHeaderHighlight: ["projectTintStrength", "项目标题底色深浅"]
};
const swatches = [["warm", "暖灰", "#93867b"], ["#788897", "蓝灰", "#788897"], ["#798b83", "青灰", "#798b83"]];

export function normalizeAppearance(settings) {
  for (const [key] of Object.values(ranges)) {
    const value = settings[key];
    settings[key] = Number.isFinite(value) ? Math.min(175, Math.max(25, Math.round(value / 5) * 5)) : 100;
  }
  settings.projectColor = /^#[0-9a-f]{6}$/i.test(settings.projectColor) ? settings.projectColor.toLowerCase() : "warm";
  settings.sideChatColors = settings.sideChatColors === true;
  return settings;
}

function projectFill(color, strength, expanded) {
  const warm = expanded ? "light-dark(#ece9e6, #24211f)" : "light-dark(#f3f1ef, #1a1817)";
  const toned = lightness => `oklch(from ${color} ${lightness} min(c, .085) h)`;
  const base = color === "warm" ? warm : `light-dark(${toned(expanded ? ".91" : ".95")},${toned(expanded ? ".31" : ".25")})`;
  if (strength === 100) return base;
  if (strength < 100) return `color-mix(in srgb, ${base} ${strength}%, var(--sidebar, var(--background, Canvas)))`;
  return `color-mix(in srgb, ${base}, var(--foreground, CanvasText) ${(strength - 100) / 4}%)`;
}

// The sidebar and the relation shadow hosts are siblings of the plugin root.
// Keep overrides in its removable stylesheet so all of them inherit the same preferences.
export function paintSidebar(style, settings) {
  const declarations = [];
  for (const [key, name] of [["rowTintStrength", "row-tint"], ["rowStripeStrength", "row-stripe"],
    ["taskTintStrength", "task-tint"], ["taskStripeStrength", "task-stripe"]]) {
    if (settings[key] !== 100) declarations.push(`--ir-${name}-scale:${settings[key] / 100}`);
  }
  if (settings.projectColor !== "warm" || settings.projectTintStrength !== 100) {
    for (const [state, expanded] of [["open", true], ["closed", false]]) {
      declarations.push(`--ir-project-${state}:${projectFill(settings.projectColor, settings.projectTintStrength, expanded)}`);
    }
  }
  const rules = declarations.length ? `body{${declarations.join(";")}}` : "";
  if (style.textContent !== rules) style.textContent = rules;
}

export function appearanceControl(parent, enabled, store, preview, syncers) {
  const document = parent.ownerDocument, [key, label] = ranges[enabled];
  const project = enabled === "projectHeaderHighlight";
  const box = element(document, "div", "ir-appearance-detail");
  const range = element(document, "input"), output = element(document, "output");
  range.type = "range"; range.min = "25"; range.max = "175"; range.step = "5";
  range.dataset.strength = key; range.setAttribute("aria-label", label);
  const rangeLabel = element(document, "label", "ir-appearance-range");
  rangeLabel.append(element(document, "span", "", label), range, output);
  const reset = control(document, "恢复默认", "恢复默认", () => store.set(project ? { [key]: 100, projectColor: "warm" } : { [key]: 100 }));
  reset.className = "ir-appearance-reset";
  const line = element(document, "div", "ir-appearance-line");
  line.append(rangeLabel, reset);
  const selectColor = color => store.set({ projectColor: color });
  let colorInput, swatchButtons;
  if (project) {
    const palette = element(document, "div", "ir-project-palette");
    palette.setAttribute("role", "group"); palette.setAttribute("aria-label", "项目标题颜色");
    swatchButtons = swatches.map(([value, name, sample]) => {
      const button = control(document, name, name, () => selectColor(value));
      button.style.setProperty("--ir-swatch", sample);
      button.dataset.color = value; palette.append(button); return button;
    });
    const picker = element(document, "label", "ir-project-picker");
    colorInput = element(document, "input"); colorInput.type = "color"; colorInput.setAttribute("aria-label", "自选颜色");
    // A native color picker can emit input before the user cancels it.
    colorInput.addEventListener("change", () => selectColor(colorInput.value));
    picker.append(colorInput, element(document, "span", "", "自选颜色")); palette.append(picker); box.append(palette);
  }
  const readout = value => { output.textContent = `${value}%`; range.setAttribute("aria-valuetext", `${value}%`); };
  range.addEventListener("input", () => { readout(range.valueAsNumber); preview({ [key]: range.valueAsNumber }); });
  range.addEventListener("change", () => store.set({ [key]: range.valueAsNumber }));
  range.addEventListener("pointercancel", () => {
    const saved = store.get()[key];
    range.value = String(saved);
    readout(saved);
    preview({});
  });
  box.append(line); parent.append(box);
  syncers.push(flags => {
    box.hidden = !flags[enabled];
    // Keep a live drag intact if an unrelated host reading refreshes the settings.
    if (box.getRootNode().activeElement !== range || range.dataset.saved !== String(flags[key])) {
      if (range.value !== String(flags[key])) range.value = String(flags[key]);
      if (output.textContent !== `${flags[key]}%`) readout(flags[key]);
    }
    range.dataset.saved = String(flags[key]);
    reset.disabled = flags[key] === 100 && (!project || flags.projectColor === "warm");
    if (!project) return;
    const color = flags.projectColor;
    const selected = swatches.find(([value]) => value === color);
    for (const button of swatchButtons) button.setAttribute("aria-pressed", String(button.dataset.color === color));
    if (box.getRootNode().activeElement !== colorInput || colorInput.dataset.saved !== color) colorInput.value = selected?.[2] ?? color;
    colorInput.dataset.saved = color;
    colorInput.parentElement.toggleAttribute("data-custom", !selected);
  });
}
