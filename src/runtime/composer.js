import { element, control, featureLabels } from "./controls.js";
import { quotaWindows } from "../adapters/metrics.mjs";

function resetIn(value, now) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.ceil((time - now) / 60000));
  if (!minutes) return "待刷新";
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}天${Math.floor(minutes % 1440 / 60)}时`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}时${minutes % 60}分` : `${minutes}分`;
}

const tokenText = value => value == null ? "—" : value.toLocaleString("zh-CN");
const percentText = value => value == null ? "—" : `${Number(value.toFixed(1))}%`;
const fiveHours = item => item.kind === "session" && (item.windowDurationMins === 300 || /5\s*(?:h|hour|小时)/i.test(`${item.id} ${item.label}`));

function countdown(document, value, now) {
  const remaining = Date.parse(value) - now;
  if (!Number.isFinite(remaining)) return null;
  const time = element(document, "time", "ir-reset", resetIn(value, now));
  time.dateTime = value;
  time.title = `重置时间 ${value}`;
  time.setAttribute("aria-label", time.title);
  const minutes = Math.ceil(remaining / 60000);
  if (minutes > 0) {
    time.dataset.countdown = "";
    time.style.setProperty("--ir-start", String(minutes));
    time.style.animationDuration = `${minutes * 60}s`;
    time.style.animationDelay = `${remaining - minutes * 60000}ms`;
    time.style.animationTimingFunction = `steps(${minutes}, end)`;
  }
  return time;
}

export function createComposer(document, root, actions) {
  const bar = element(document, "section", "ir-hud");
  bar.setAttribute("aria-label", "IrisRail 输入框仪表条");
  const summary = control(document, "", "打开用量明细", () => expand(panel.hidden));
  const tube = element(document, "span", "ir-tube"), fill = element(document, "i");
  tube.append(fill);
  const context = element(document, "span"), quota = element(document, "span"), rate = element(document, "span");
  summary.append(tube, context, quota, rate);
  const gear = control(document, "⚙", "IrisRail 设置", () => expand(panel.hidden));
  const panel = element(document, "section", "ir-panel");
  panel.setAttribute("aria-label", "用量明细与设置");
  panel.hidden = true;
  function expand(open) {
    panel.hidden = !open;
    gear.setAttribute("aria-expanded", String(open));
    summary.setAttribute("aria-expanded", String(open));
    if (open) actions.refresh();
  }
  const heading = element(document, "header");
  heading.append(element(document, "strong", "", "IrisRail"), control(document, "×", "关闭设置", () => expand(false)));
  const details = element(document, "div", "ir-details");
  const settings = element(document, "fieldset");
  settings.append(element(document, "legend", "", "显示与操作"));
  const checkboxes = new Map();
  for (const [key, label] of Object.entries(featureLabels)) {
    const text = element(document, "label");
    const input = element(document, "input");
    input.type = "checkbox";
    input.addEventListener("change", () => actions.set(key, input.checked));
    text.append(input, document.createTextNode(label));
    settings.append(text);
    checkboxes.set(key, input);
  }
  const pairing = element(document, "details", "ir-pair");
  pairing.append(element(document, "summary", "", "环境配对"));
  const form = element(document, "form");
  const environment = element(document, "output");
  const origin = element(document, "input"), code = element(document, "input");
  origin.type = "url"; origin.required = true; origin.placeholder = "https://example.com";
  code.type = "password"; code.required = true; code.autocomplete = "off";
  const originLabel = element(document, "label", "", "T3 服务地址"), codeLabel = element(document, "label", "", "IrisRail 专用配对码");
  originLabel.append(origin);
  codeLabel.append(code);
  const submit = element(document, "button", "ir-button", "连接当前环境");
  submit.type = "submit";
  const disconnect = control(document, "断开配对", "断开当前环境的 IrisRail 连接", actions.disconnect);
  form.append(environment, originLabel, codeLabel, submit, disconnect);
  pairing.append(form);
  let selectedEnvironment, quotaSignature, connecting = false;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const secret = code.value;
    code.value = "";
    connecting = submit.disabled = true;
    try { await actions.pair(origin.value, secret, selectedEnvironment); }
    catch (error) { actions.notify(error.message); }
    finally { connecting = false; submit.disabled = !selectedEnvironment; }
  });
  panel.append(heading, details, settings, pairing);
  bar.append(summary, gear, panel);
  root.append(bar);
  return {
    render(frame, thread, tpm, flags, now, isPaired) {
      const detail = frame?.detail, value = detail?.context;
      const provider = detail?.providerInstanceId ?? thread?.providerInstanceId;
      const windows = quotaWindows(frame?.config, provider, detail?.model ?? thread?.model);
      const windowLabel = item => {
        if (fiveHours(item)) return "5h";
        return item.kind === "weekly" ? "Weekly" : item.label;
      };
      const windowText = item => `${windowLabel(item)} ${percentText(item.usedPercent)}${item.resetsAt ? ` · ${resetIn(item.resetsAt, now)}` : ""}`;
      const short = [windows.find(fiveHours) ?? windows.find(item => item.kind === "session"), windows.find(item => item.kind === "weekly")].filter(Boolean);
      const source = frame?.detailSource ?? frame?.shellSource;
      context.textContent = `上下文 ${percentText(value?.usedPercent)}`;
      tube.dataset.known = String(value?.usedPercent != null);
      fill.style.width = `${value?.usedPercent ?? 0}%`;
      const signature = JSON.stringify(short);
      if (quotaSignature !== signature) {
        quotaSignature = signature;
        quota.replaceChildren();
        if (!short.length) quota.textContent = "额度 —";
        short.forEach((item, index) => {
          quota.append(`${index ? "  /  " : ""}${windowLabel(item)} ${percentText(item.usedPercent)}`);
          const time = countdown(document, item.resetsAt, now);
          if (time) quota.append(" · ", time);
        });
      }
      rate.textContent = tpm ? `${tpm.estimated ? "≈" : ""}${Math.round(tpm.value).toLocaleString()} TPM` : "TPM —";
      tube.hidden = context.hidden = !flags.context;
      quota.hidden = !flags.quota;
      rate.hidden = !flags.tpm;
      summary.hidden = !flags.hud || !(flags.context || flags.quota || flags.tpm);
      bar.dataset.source = source ?? "unavailable";
      summary.title = source === "cached" ? "缓存快照，点开查看明细" : "查看用量明细";
      const lines = [provider ? `Provider  ${provider}` : "尚无当前会话的 Provider",
        `会话数据  ${source === "cached" ? "缓存（cached）" : source === "live" ? "已同步" : "等待快照"}`];
      if (flags.context) lines.push(`上下文  ${tokenText(value?.usedTokens)} / ${tokenText(value?.maxTokens)} tokens${value?.compacted ? "（压缩后）" : ""}`,
        `缓存输入  ${tokenText(value?.cachedInputTokens)} tokens`);
      if (flags.quota) lines.push(...windows.map(item => `${item.account ? item.account + " · " : ""}${windowText(item)}${item.resetsAt ? `  ${item.resetsAt}` : ""}`));
      if (flags.tpm && tpm) lines.push(`${tpm.estimated ? "流式估算" : "本轮主 Agent 平均输出"}  ${rate.textContent}`);
      if (frame?.error) lines.push(frame.error);
      details.textContent = lines.join("\n");
      for (const [key, checkbox] of checkboxes) checkbox.checked = flags[key];
      const environmentId = frame?.ref.environmentId;
      if (selectedEnvironment !== environmentId) { origin.value = ""; code.value = ""; }
      selectedEnvironment = environmentId;
      environment.textContent = environmentId ? `环境 ${environmentId}${isPaired ? "（已配对）" : ""}` : "请先打开目标环境的会话";
      submit.disabled = connecting || !environmentId;
      disconnect.hidden = !isPaired;
    },
    position(box, fallback, page) {
      const anchor = box ?? fallback;
      bar.hidden = !anchor;
      if (!anchor) return;
      bar.style.right = `${Math.max(6, page.innerWidth - Math.min(page.innerWidth, anchor.right) + 6)}px`;
      bar.style.maxWidth = `${Math.max(40, Math.min(anchor.width - 12, page.innerWidth - 16))}px`;
      if (box && box.top > 42) {
        bar.style.top = "auto";
        bar.style.bottom = `${Math.max(0, page.innerHeight - box.top + 3)}px`;
        panel.dataset.side = "above";
      } else {
        bar.style.bottom = "auto";
        bar.style.top = `${Math.max(4, Math.min(page.innerHeight - 36, anchor.bottom + 2))}px`;
        panel.dataset.side = "below";
      }
    }
  };
}
