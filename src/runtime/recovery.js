import { RECOVERY_MAX_BATCH, RECOVERY_MAX_PROMPT, recoveryCandidates, recoveryPresets } from "../adapters/recovery.mjs";
import { boxOf, element, icon, iconButton, shadowHost } from "./controls.js";

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatClock(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatRowTime(ms, now, lang) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms), current = new Date(now);
  const clock = formatClock(ms);
  if (date.getFullYear() === current.getFullYear() && date.getMonth() === current.getMonth() && date.getDate() === current.getDate()) {
    return clock;
  }
  const yesterday = new Date(current.getFullYear(), current.getMonth(), current.getDate() - 1);
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) {
    return lang === "en" ? `Yesterday ${clock}` : `昨天 ${clock}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}

function countLabel(n, lang) {
  return lang === "en" ? `${n} thread${n === 1 ? "" : "s"}` : `${n} 个会话`;
}

function outcomeBadge(outcome, lang) {
  const map = lang === "en" ? {
    dispatched: ["Dispatched", "rich"],
    skipped_running: ["Running", "ok"],
    skipped_changed: ["State changed", "neutral"],
    skipped_duplicate: ["Already sent", "neutral"],
    skipped_blocked: ["Blocked", "low"],
    failed: ["Failed", "critical"]
  } : {
    dispatched: ["已派发", "rich"],
    skipped_running: ["运行中", "ok"],
    skipped_changed: ["状态已变更", "neutral"],
    skipped_duplicate: ["已派发过", "neutral"],
    skipped_blocked: ["有待确认项", "low"],
    failed: ["派发失败", "critical"]
  };
  return map[outcome] ?? null;
}

function summarizeResults(results, { probe, remainingCount, lang }) {
  const counts = { dispatched: 0, skipped_running: 0, skipped_changed: 0, skipped_duplicate: 0, skipped_blocked: 0, failed: 0 };
  for (const item of results ?? []) if (Object.hasOwn(counts, item.outcome)) counts[item.outcome]++;
  const skipped = counts.skipped_running + counts.skipped_changed + counts.skipped_duplicate + counts.skipped_blocked;
  if (probe && counts.dispatched === 1 && skipped === 0 && counts.failed === 0 && remainingCount > 0) {
    return {
      tone: "ok",
      text: lang === "en"
        ? "Dispatched 1 thread to verify. Recover the rest once it looks healthy."
        : "已先派发 1 个会话，可观察恢复情况后再处理剩余项。"
    };
  }
  const parts = [];
  if (counts.dispatched > 0) {
    parts.push(lang === "en" ? `Dispatched ${counts.dispatched}` : `已派发 ${counts.dispatched} 个`);
  }
  if (skipped > 0) {
    const reasons = [];
    if (counts.skipped_running) reasons.push(lang === "en" ? `${counts.skipped_running} running` : `${counts.skipped_running} 个运行中`);
    if (counts.skipped_changed) reasons.push(lang === "en" ? `${counts.skipped_changed} state changed` : `${counts.skipped_changed} 个状态已变更`);
    if (counts.skipped_duplicate) reasons.push(lang === "en" ? `${counts.skipped_duplicate} already sent` : `${counts.skipped_duplicate} 个已派发过`);
    if (counts.skipped_blocked) reasons.push(lang === "en" ? `${counts.skipped_blocked} blocked` : `${counts.skipped_blocked} 个待确认或无模型配置`);
    parts.push(lang === "en" ? `skipped ${skipped} (${reasons.join(", ")})` : `跳过 ${skipped} 个（${reasons.join("、")}）`);
  }
  if (counts.failed > 0) {
    parts.push(lang === "en" ? `${counts.failed} failed` : `失败 ${counts.failed} 个`);
  }
  if (!parts.length) {
    return { tone: "neutral", text: lang === "en" ? "No threads were dispatched." : "本次未派发任何会话。" };
  }
  return {
    tone: counts.failed > 0 ? "warning" : counts.dispatched > 0 ? "ok" : "neutral",
    text: lang === "en" ? parts.join(", ") + "." : parts.join("，") + "。"
  };
}

export function createRecovery(page, { sidebar, openThread, readDetail, dispatchBatch, afterDispatch }) {
  const document = page.document;
  const { host, shadow } = shadowHost(document, "recovery");
  host.hidden = true;

  const banner = element(document, "div", "ir-recovery-banner");
  banner.translate = false;
  const dot = element(document, "span", "ir-recovery-dot");
  dot.setAttribute("aria-hidden", "true");
  const summary = element(document, "span", "ir-recovery-summary");
  const toggleButton = element(document, "button", "ir-button ir-recovery-toggle");
  toggleButton.type = "button";
  toggleButton.setAttribute("aria-haspopup", "dialog");
  toggleButton.setAttribute("aria-expanded", "false");
  banner.append(dot, summary, toggleButton);

  const panel = element(document, "section", "ir-detail ir-recovery-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "false");
  panel.popover = "manual";
  panel.translate = false;

  const head = element(document, "header", "ir-recovery-head");
  const headText = element(document, "div", "ir-recovery-head-text");
  const titleNode = element(document, "strong", "ir-recovery-heading");
  const metaNode = element(document, "p", "ir-recovery-meta");
  headText.append(titleNode, metaNode);
  const closeButton = iconButton(document, "close", "", () => close());
  closeButton.classList.add("ir-recovery-close");
  head.append(headText, closeButton);

  const body = element(document, "div", "ir-recovery-body");
  const doneBox = element(document, "div", "ir-recovery-done");
  doneBox.hidden = true;
  const doneTitle = element(document, "p", "ir-recovery-done-title");
  const doneDetail = element(document, "p", "ir-recovery-done-detail");
  const doneClose = element(document, "button", "ir-button ir-recovery-secondary");
  doneClose.type = "button";
  doneClose.addEventListener("click", () => close());
  doneBox.append(doneTitle, doneDetail, doneClose);

  const primarySection = element(document, "div", "ir-recovery-group");
  const primaryBar = element(document, "div", "ir-recovery-bar");
  const primaryHeading = element(document, "span", "ir-recovery-section-label");
  const selectAllButton = element(document, "button", "ir-button ir-recovery-link");
  selectAllButton.type = "button";
  primaryBar.append(primaryHeading, selectAllButton);
  const primaryList = element(document, "ul", "ir-recovery-list");
  primarySection.append(primaryBar, primaryList);

  const earlierDetails = element(document, "details", "ir-recovery-earlier");
  earlierDetails.hidden = true;
  const earlierSummary = element(document, "summary");
  const earlierChevron = icon(document, "chevron");
  const earlierLabel = element(document, "span");
  earlierSummary.append(earlierChevron, earlierLabel);
  const earlierList = element(document, "ul", "ir-recovery-list");
  earlierDetails.append(earlierSummary, earlierList);
  earlierDetails.addEventListener("toggle", () => { layout(); if (earlierDetails.open) queueDetails(); });

  body.append(doneBox, primarySection, earlierDetails);

  const promptSection = element(document, "div", "ir-recovery-prompt");
  const promptHead = element(document, "div", "ir-recovery-prompt-head");
  const promptLabel = element(document, "label", "ir-recovery-section-label");
  promptLabel.htmlFor = "ir-recovery-prompt-input";
  const presetGroup = element(document, "div", "ir-pills ir-recovery-presets");
  presetGroup.setAttribute("role", "radiogroup");
  const presetIds = ["safe", "short", "custom"];
  const presetButtons = presetIds.map((id, index) => {
    const btn = element(document, "button", "ir-button");
    btn.type = "button";
    btn.dataset.preset = id;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(id === "safe"));
    btn.tabIndex = id === "safe" ? 0 : -1;
    btn.addEventListener("click", () => selectPreset(id));
    btn.addEventListener("keydown", event => {
      const next = { ArrowLeft: (index + presetIds.length - 1) % presetIds.length, ArrowRight: (index + 1) % presetIds.length,
        Home: 0, End: presetIds.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      presetButtons[next].focus();
      selectPreset(presetIds[next]);
    });
    presetGroup.append(btn);
    return btn;
  });
  promptHead.append(promptLabel, presetGroup);
  const textarea = element(document, "textarea", "ir-recovery-input");
  textarea.id = "ir-recovery-prompt-input";
  textarea.rows = 2;
  textarea.maxLength = RECOVERY_MAX_PROMPT;
  textarea.addEventListener("input", () => {
    if (presetMode !== "custom") {
      presetMode = "custom";
      syncPresetControls();
    }
    syncFooter();
  });
  promptSection.append(promptHead, textarea);

  const footer = element(document, "footer", "ir-recovery-foot");
  const statusOutput = element(document, "output", "ir-recovery-status");
  statusOutput.setAttribute("aria-live", "polite");
  const actions = element(document, "div", "ir-recovery-actions");
  const probeButton = element(document, "button", "ir-button ir-recovery-secondary ir-recovery-probe");
  probeButton.type = "button";
  probeButton.addEventListener("click", () => void runRecovery(true));
  const submitButton = element(document, "button", "ir-button ir-recovery-primary ir-recovery-submit");
  submitButton.type = "button";
  submitButton.addEventListener("click", () => void runRecovery(false));
  actions.append(probeButton, submitButton);
  footer.append(statusOutput, actions);

  panel.append(head, body, promptSection, footer);
  shadow.append(banner, panel);

  let currentLang = "zh";
  let currentEnv = null, currentGeneration = null, canDispatch = false, currentNow = Date.now();
  let model = { all: [], primary: [], earlier: [], wave: [], isBurst: false, waveAt: null, commonProvider: null };
  let open = false, dispatching = false;
  let presetMode = "safe";
  let lastResult = null; // { results, probe, remainingCount } | { error }
  let lastRenderSignature = "";
  const seenTokens = new Map(); // key -> token
  const selected = new Set(); // token
  const detailCache = new Map(); // cacheKey -> { status, failure }
  const detailQueue = [];
  const rowOutcomes = new Map(); // token -> outcome string
  let detailInFlight = 0;
  let detailAbort = null, dispatchAbort = null;
  let disposed = false;

  textarea.value = recoveryPresets(currentLang).safe.text;

  function cacheKeyFor(item) {
    return `${currentEnv}:${currentGeneration}:${item.token}`;
  }

  function isBlockedByDetail(item) {
    return detailCache.get(cacheKeyFor(item))?.failure?.hasPendingRequest === true;
  }

  function selectableCandidates() {
    return model.all.filter(item => !isBlockedByDetail(item) && rowOutcomes.get(item.token) !== "dispatched");
  }

  function selectedCandidates() {
    return selectableCandidates().filter(item => selected.has(item.token));
  }

  function selectPreset(mode) {
    presetMode = mode;
    const presets = recoveryPresets(currentLang);
    if (mode === "safe" || mode === "short") {
      textarea.value = presets[mode].text;
    } else {
      textarea.focus();
    }
    syncPresetControls();
    syncFooter();
  }

  function syncPresetControls() {
    const presets = recoveryPresets(currentLang);
    promptLabel.textContent = currentLang === "en" ? "Recovery prompt" : "恢复消息";
    presetGroup.setAttribute("aria-label", currentLang === "en" ? "Recovery prompt presets" : "恢复消息预设");
    textarea.placeholder = currentLang === "en"
      ? "Enter the message to send to selected threads…"
      : "输入要发送到选中会话的消息…";
    for (const btn of presetButtons) {
      const id = btn.dataset.preset;
      btn.textContent = presets[id].label;
      btn.setAttribute("aria-checked", String(presetMode === id));
      btn.tabIndex = presetMode === id ? 0 : -1;
      btn.disabled = dispatching;
    }
    textarea.disabled = dispatching;
  }

  function syncFooter() {
    const chosen = selectedCandidates();
    const promptText = textarea.value.trim();
    const disabled = dispatching || !chosen.length || !promptText;
    const batchCount = Math.min(chosen.length, RECOVERY_MAX_BATCH);
    probeButton.hidden = chosen.length < 2;
    probeButton.disabled = disabled;
    probeButton.textContent = currentLang === "en" ? "Try 1 first" : "先试 1 个";
    submitButton.disabled = disabled;
    if (chosen.length === 1) {
      submitButton.textContent = currentLang === "en" ? "Recover 1 thread" : "恢复这 1 个";
    } else if (chosen.length > 1) {
      submitButton.textContent = currentLang === "en"
        ? `Recover selected (${batchCount})`
        : `恢复选中 (${batchCount})`;
    } else {
      submitButton.textContent = currentLang === "en" ? "Recover selected" : "恢复选中";
    }
    if (dispatching) {
      statusOutput.dataset.tone = "neutral";
      statusOutput.textContent = currentLang === "en" ? "Checking and dispatching…" : "正在逐条校验并派发…";
    } else if (lastResult?.error) {
      statusOutput.dataset.tone = "warning";
      statusOutput.textContent = lastResult.error;
    } else if (lastResult?.results) {
      const info = summarizeResults(lastResult.results, {
        probe: lastResult.probe,
        remainingCount: model.all.filter(item => rowOutcomes.get(item.token) !== "dispatched").length,
        lang: currentLang
      });
      statusOutput.dataset.tone = info.tone;
      statusOutput.textContent = info.text;
    } else if (chosen.length > RECOVERY_MAX_BATCH) {
      statusOutput.dataset.tone = "neutral";
      statusOutput.textContent = currentLang === "en"
        ? `Up to ${RECOVERY_MAX_BATCH} threads per batch; the first ${RECOVERY_MAX_BATCH} will be sent.`
        : `每次最多派发 ${RECOVERY_MAX_BATCH} 个会话，本次将先处理前 ${RECOVERY_MAX_BATCH} 个。`;
    } else {
      statusOutput.dataset.tone = "neutral";
      statusOutput.textContent = currentLang === "en"
        ? "Each thread is rechecked before staggered dispatch."
        : "派发前会逐条复核状态，并错峰发送。";
    }
  }

  function renderRow(item, inPrimary) {
    const li = element(document, "li", "ir-recovery-item");
    li.dataset.threadId = item.threadId;
    const detailState = detailCache.get(cacheKeyFor(item));
    const failure = detailState?.failure;
    const outcome = rowOutcomes.get(item.token);
    const blocked = failure?.hasPendingRequest === true;
    const alreadySent = outcome === "dispatched";

    const checkbox = element(document, "input", "ir-recovery-check");
    checkbox.type = "checkbox";
    checkbox.checked = !blocked && !alreadySent && selected.has(item.token);
    checkbox.disabled = dispatching || blocked || alreadySent;
    checkbox.setAttribute("aria-label", currentLang === "en" ? `Select ${item.title}` : `选择 ${item.title}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(item.token);
      else selected.delete(item.token);
      syncHeaderAndControls();
      syncFooter();
    });

    const content = element(document, "div", "ir-recovery-item-body");
    const top = element(document, "div", "ir-recovery-item-top");
    const titleButton = element(document, "button", "ir-recovery-title", item.title);
    titleButton.type = "button";
    titleButton.title = item.title;
    titleButton.setAttribute("aria-label", currentLang === "en" ? `Open ${item.title} to inspect` : `打开会话「${item.title}」查看`);
    titleButton.addEventListener("click", () => openThread(item.key));

    const timeNode = element(document, "span", "ir-recovery-time", formatRowTime(item.failedAt, currentNow, currentLang));
    top.append(titleButton);
    if (outcome) {
      const badgeInfo = outcomeBadge(outcome, currentLang);
      if (badgeInfo) {
        const chip = element(document, "span", "ir-source ir-recovery-outcome", badgeInfo[0]);
        if (badgeInfo[1] !== "neutral") chip.dataset.tone = badgeInfo[1];
        top.append(chip);
      }
    }
    if (timeNode.textContent) top.append(timeNode);

    const meta = element(document, "div", "ir-recovery-item-meta");
    const showProvider = item.providerLabel && (!inPrimary || !model.commonProvider);
    if (showProvider) {
      meta.append(element(document, "span", "ir-recovery-provider", item.providerLabel));
    }
    const errNode = element(document, "span", "ir-recovery-error");
    if (!detailState || detailState.status === "loading") {
      errNode.textContent = currentLang === "en" ? "Loading failure details…" : "正在读取失败详情…";
      errNode.dataset.loading = "true";
    } else if (detailState.status === "error") {
      errNode.textContent = currentLang === "en" ? "Could not load failure details" : "暂无法读取失败详情";
    } else if (failure?.error) {
      errNode.textContent = failure.error;
      errNode.title = failure.error;
    } else {
      errNode.textContent = currentLang === "en" ? "No error details recorded" : "未记录具体错误";
    }
    meta.append(errNode);
    content.append(top, meta);

    const tags = [];
    if (failure?.hasFileChange) tags.push([currentLang === "en" ? "Edited files" : "含文件改动", "low"]);
    if (failure?.hasCommandOrTool) tags.push([currentLang === "en" ? "Ran tools" : "含命令/工具", "low"]);
    if (item.hasActiveChild) tags.push([currentLang === "en" ? "Active subtask" : "含活跃子任务", "low"]);
    if (failure?.hasPendingRequest) tags.push([currentLang === "en" ? "Pending request" : "待确认请求", "low"]);
    if (item.viewed) tags.push([currentLang === "en" ? "Viewed" : "已查看", "neutral"]);
    if (tags.length) {
      const tagRow = element(document, "div", "ir-recovery-tags");
      for (const [label, tone] of tags) {
        const tag = element(document, "span", "ir-source", label);
        if (tone !== "neutral") tag.dataset.tone = tone;
        tagRow.append(tag);
      }
      content.append(tagRow);
    }

    li.append(checkbox, content);
    return li;
  }

  function syncHeaderAndControls() {
    titleNode.textContent = currentLang === "en" ? "Recover failed threads" : "批量恢复失败会话";
    const closeLabel = currentLang === "en" ? "Close recovery panel" : "关闭批量恢复面板";
    closeButton.setAttribute("aria-label", closeLabel);
    closeButton.dataset.irTip = closeLabel;
    doneClose.textContent = currentLang === "en" ? "Close" : "关闭";

    const waveClock = formatClock(model.waveAt);
    if (model.all.length === 0) {
      metaNode.textContent = currentLang === "en" ? "No failed threads remaining" : "当前已无待恢复的失败会话";
    } else if (model.isBurst) {
      const base = model.commonProvider
        ? (currentLang === "en"
          ? `${waveClock} burst · ${model.primary.length} from ${model.commonProvider}`
          : `${waveClock} 集中失败 · ${model.primary.length} 个来自 ${model.commonProvider}`)
        : (currentLang === "en"
          ? `${waveClock} burst · ${countLabel(model.primary.length, "en")}`
          : `${waveClock} 集中失败 · ${countLabel(model.primary.length, "zh")}`);
      const extra = model.earlier.length
        ? (currentLang === "en" ? ` · ${model.earlier.length} earlier` : ` · 另有 ${model.earlier.length} 个更早`)
        : "";
      metaNode.textContent = base + extra;
    } else if (model.earlier.length) {
      metaNode.textContent = currentLang === "en"
        ? `${model.primary.length} in last 24h · ${model.earlier.length} earlier`
        : `近 24 小时 ${model.primary.length} 个 · 另有 ${model.earlier.length} 个更早`;
    } else {
      metaNode.textContent = currentLang === "en"
        ? `${model.all.length} failed thread${model.all.length === 1 ? "" : "s"}`
        : `共 ${model.all.length} 个失败会话`;
    }

    const primarySelectable = model.primary.filter(item => !isBlockedByDetail(item) && rowOutcomes.get(item.token) !== "dispatched");
    const primaryAllSelected = primarySelectable.length > 0 && primarySelectable.every(item => selected.has(item.token));
    primaryHeading.textContent = model.isBurst
      ? (currentLang === "en" ? `Latest burst (${model.primary.length})` : `本波失败 (${model.primary.length})`)
      : (currentLang === "en" ? `Failed threads (${model.primary.length})` : `当前失败 (${model.primary.length})`);
    selectAllButton.textContent = primaryAllSelected
      ? (currentLang === "en" ? "Clear selection" : "取消全选")
      : (currentLang === "en" ? "Select all" : "全选");
    selectAllButton.disabled = dispatching || primarySelectable.length === 0;
    selectAllButton.onclick = () => {
      if (primaryAllSelected) {
        for (const item of primarySelectable) selected.delete(item.token);
      } else {
        for (const item of primarySelectable) selected.add(item.token);
      }
      renderLists(true);
      syncHeaderAndControls();
      syncFooter();
    };
    earlierLabel.textContent = currentLang === "en"
      ? `Earlier failures (${model.earlier.length}, unchecked by default)`
      : `更早失败（${model.earlier.length} 个，默认不勾选）`;
  }

  function buildListSignature() {
    return JSON.stringify([
      currentLang,
      dispatching,
      model.isBurst,
      model.commonProvider,
      model.primary.map(item => [item.token, item.title, item.failedAt, item.viewed, item.hasActiveChild,
        detailCache.get(cacheKeyFor(item))?.status, detailCache.get(cacheKeyFor(item))?.failure,
        rowOutcomes.get(item.token), selected.has(item.token)]),
      model.earlier.map(item => [item.token, item.title, item.failedAt, item.viewed, item.hasActiveChild,
        detailCache.get(cacheKeyFor(item))?.status, detailCache.get(cacheKeyFor(item))?.failure,
        rowOutcomes.get(item.token), selected.has(item.token)])
    ]);
  }

  function renderLists(force = false) {
    const empty = model.all.length === 0;
    doneBox.hidden = !empty;
    primarySection.hidden = empty;
    earlierDetails.hidden = empty || model.earlier.length === 0;
    promptSection.hidden = empty;
    footer.hidden = empty;
    if (empty) {
      doneTitle.textContent = currentLang === "en"
        ? "All failed threads in this batch have been handled"
        : "本批失败会话已全部处理";
      doneDetail.textContent = lastResult?.results
        ? summarizeResults(lastResult.results, { probe: lastResult.probe, remainingCount: 0, lang: currentLang }).text
        : (lastResult?.error ?? "");
      lastRenderSignature = "empty:" + currentLang + ":" + doneDetail.textContent;
      return;
    }
    const signature = buildListSignature();
    if (!force && signature === lastRenderSignature) return;
    lastRenderSignature = signature;
    primaryList.replaceChildren(...model.primary.map(item => renderRow(item, true)));
    earlierList.replaceChildren(...model.earlier.map(item => renderRow(item, false)));
  }

  function syncBanner() {
    const waveClock = formatClock(model.waveAt);
    if (model.isBurst) {
      summary.textContent = currentLang === "en"
        ? `${waveClock} · ${model.primary.length} failed`
        : `${waveClock} 集中失败 · ${model.primary.length} 个`;
      summary.title = model.earlier.length
        ? (currentLang === "en"
          ? `${waveClock} burst: ${model.primary.length} failed, plus ${model.earlier.length} earlier`
          : `${waveClock} 集中失败 ${model.primary.length} 个，另有 ${model.earlier.length} 个更早失败`)
        : summary.textContent;
    } else if (model.all.length === 1) {
      summary.textContent = currentLang === "en" ? "1 failed thread left" : "剩余 1 个失败会话";
      summary.title = summary.textContent;
    } else if (model.all.length >= 2) {
      summary.textContent = currentLang === "en"
        ? `${model.all.length} failed threads`
        : `失败会话 · ${model.all.length} 个`;
      summary.title = summary.textContent;
    } else {
      summary.textContent = currentLang === "en" ? "Batch recovery" : "批量恢复";
      summary.title = summary.textContent;
    }
    toggleButton.textContent = open
      ? (currentLang === "en" ? "Hide" : "收起")
      : (currentLang === "en" ? "Recover" : "恢复");
    toggleButton.setAttribute("aria-expanded", String(open));
    banner.dataset.open = String(open);
  }

  function layout() {
    if (!open || !panel.matches(":popover-open")) return;
    const box = boxOf(banner);
    const rect = panel.getBoundingClientRect();
    const width = rect.width || Math.min(420, page.innerWidth - 16);
    const height = rect.height || 300;
    let left = 8, top = 8;
    if (box) {
      if (box.right + 8 + width + 8 <= page.innerWidth) {
        left = box.right + 8;
        top = Math.max(8, Math.min(box.top, page.innerHeight - height - 8));
      } else {
        left = Math.max(8, Math.min(box.left, page.innerWidth - width - 8));
        top = Math.max(8, Math.min(box.bottom + 6, page.innerHeight - height - 8));
      }
    }
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function pumpDetails() {
    if (!open || disposed || !currentEnv || !readDetail) return;
    while (detailInFlight < 3 && detailQueue.length) {
      const { item, env, generation, key } = detailQueue.shift();
      if (!open || disposed || env !== currentEnv || generation !== currentGeneration) continue;
      if (detailCache.get(key)?.status !== "loading") continue;
      detailInFlight++;
      const signal = detailAbort ? AbortSignal.any([detailAbort.signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
      Promise.resolve().then(() => readDetail(env, item.threadId, signal)).then(detail => {
        if (disposed || env !== currentEnv || generation !== currentGeneration) return;
        const failure = detail?.latestFailure && detail.latestFailure.runId === item.expectedRunId
          ? detail.latestFailure
          : detail?.latestFailure ?? null;
        detailCache.set(key, { status: "ready", failure });
        if (failure?.hasPendingRequest) selected.delete(item.token);
      }).catch(() => {
        if (disposed || env !== currentEnv || generation !== currentGeneration) return;
        if (!signal.aborted) detailCache.set(key, { status: "error", failure: null });
        else detailCache.delete(key);
      }).finally(() => {
        detailInFlight--;
        if (!disposed && open && env === currentEnv && generation === currentGeneration) {
          renderLists();
          syncHeaderAndControls();
          syncFooter();
          layout();
          pumpDetails();
        }
      });
    }
  }

  function queueDetails() {
    if (!open || !currentEnv || !readDetail) return;
    const targets = earlierDetails.open ? model.all : model.primary;
    for (const item of targets) {
      const key = cacheKeyFor(item);
      if (detailCache.has(key)) continue;
      detailCache.set(key, { status: "loading", failure: null });
      detailQueue.push({ item, env: currentEnv, generation: currentGeneration, key });
    }
    pumpDetails();
  }

  function openPanel() {
    if (open || !canDispatch || host.hidden) return;
    open = true;
    detailAbort?.abort();
    detailAbort = new AbortController();
    syncBanner();
    syncHeaderAndControls();
    syncPresetControls();
    renderLists(true);
    syncFooter();
    if (!panel.matches(":popover-open")) panel.showPopover();
    layout();
    queueDetails();
    closeButton.focus({ preventScroll: true });
  }

  function close() {
    if (!open) return;
    open = false;
    detailAbort?.abort();
    detailAbort = null;
    detailQueue.length = 0;
    if (panel.matches(":popover-open")) panel.hidePopover();
    if (model.all.length < 2) {
      lastResult = null;
      host.hidden = true;
    }
    syncBanner();
  }

  async function runRecovery(probe) {
    if (dispatching || !canDispatch || !currentEnv) return;
    const text = textarea.value.trim();
    if (!text) return;
    const chosen = selectedCandidates();
    if (!chosen.length) return;
    const targets = probe ? chosen.slice(0, 1) : chosen.slice(0, RECOVERY_MAX_BATCH);
    dispatching = true;
    lastResult = null;
    dispatchAbort?.abort();
    dispatchAbort = new AbortController();
    const env = currentEnv, generation = currentGeneration;
    syncPresetControls();
    renderLists(true);
    syncHeaderAndControls();
    syncFooter();
    try {
      const response = await dispatchBatch(env, targets.map(({ threadId, expectedRunId }) => ({ threadId, expectedRunId })), text, dispatchAbort.signal);
      if (disposed || env !== currentEnv || generation !== currentGeneration) return;
      const results = Array.isArray(response?.results) ? response.results : [];
      for (const item of results) {
        const token = `${env}:${item.threadId}:${item.expectedRunId}`;
        rowOutcomes.set(token, item.outcome);
        if (item.outcome !== "failed") selected.delete(token);
      }
      lastResult = { results, probe };
      afterDispatch?.();
    } catch (error) {
      if (disposed || env !== currentEnv || generation !== currentGeneration) return;
      lastResult = {
        error: currentLang === "en"
          ? "Could not dispatch batch recovery. Check the local daemon connection and try again."
          : (error?.message || "批量恢复请求未完成，请检查本机连接后重试。")
      };
    } finally {
      dispatching = false;
      dispatchAbort = null;
      if (!disposed) {
        syncPresetControls();
        renderLists(true);
        syncHeaderAndControls();
        syncFooter();
        layout();
      }
    }
  }

  toggleButton.addEventListener("click", event => {
    event.stopPropagation();
    if (open) close();
    else openPanel();
  });
  banner.addEventListener("click", event => {
    if (event.target === toggleButton || toggleButton.contains(event.target)) return;
    if (open) close();
    else openPanel();
  });

  function onKeydown(event) {
    if (open && event.key === "Escape") {
      event.preventDefault();
      close();
      toggleButton.focus({ preventScroll: true });
    }
  }
  function onPointerDown(event) {
    if (!open) return;
    if (!event.composedPath().includes(host)) close();
  }
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("pointerdown", onPointerDown, true);

  function resetEnvironment() {
    detailAbort?.abort();
    detailAbort = null;
    dispatchAbort?.abort();
    dispatchAbort = null;
    detailQueue.length = 0;
    detailCache.clear();
    rowOutcomes.clear();
    selected.clear();
    seenTokens.clear();
    lastResult = null;
    lastRenderSignature = "";
    dispatching = false;
    if (open) close();
  }

  function findMountTarget(side) {
    const scrollArea = side.querySelector('[data-slot="scroll-area"]') ??
      side.querySelector('[data-slot="scroll-area-viewport"]')?.parentElement;
    if (scrollArea && scrollArea !== side && scrollArea.parentElement && side.contains(scrollArea.parentElement)) {
      return { parent: scrollArea.parentElement, before: scrollArea };
    }
    const content = side.querySelector('[data-slot="sidebar-content"]');
    if (content && side.contains(content)) {
      return { parent: content, before: content.firstElementChild };
    }
    return null;
  }

  function mount() {
    if (disposed) return;
    const side = sidebar();
    if (!side) return;
    const target = findMountTarget(side);
    if (!target) {
      host.remove();
      return;
    }
    if (host.parentNode !== target.parent || host.nextElementSibling !== target.before) {
      target.parent.insertBefore(host, target.before);
    }
    layout();
  }

  function render({ threads, environmentId, generation, providers, lang = "zh", canRecover = false, now = Date.now() }) {
    if (disposed) return;
    const nextLang = lang === "en" ? "en" : "zh";
    if (nextLang !== currentLang) {
      currentLang = nextLang;
      if (presetMode === "safe" || presetMode === "short") {
        textarea.value = recoveryPresets(currentLang)[presetMode].text;
      }
    }
    currentNow = now;
    if (environmentId !== currentEnv || generation !== currentGeneration) {
      currentEnv = environmentId ?? null;
      currentGeneration = generation ?? null;
      resetEnvironment();
    }
    canDispatch = Boolean(canRecover && currentEnv);
    if (!canDispatch) {
      if (open) close();
      host.hidden = true;
      return;
    }
    mount();
    model = recoveryCandidates(threads, currentEnv, { now, providers });
    const activeTokens = new Set(model.all.map(item => item.token));
    for (const token of [...selected]) if (!activeTokens.has(token)) selected.delete(token);
    for (const [key, token] of [...seenTokens]) if (!activeTokens.has(token)) seenTokens.delete(key);
    for (const item of model.all) {
      if (seenTokens.get(item.key) !== item.token) {
        seenTokens.set(item.key, item.token);
        if (item.defaultChecked && !isBlockedByDetail(item)) selected.add(item.token);
        else selected.delete(item.token);
      }
    }
    const visible = model.all.length >= 2 || (open && (model.all.length >= 1 || lastResult !== null || dispatching));
    host.hidden = !visible;
    if (!visible) {
      if (open) close();
      return;
    }
    syncBanner();
    if (open) {
      syncHeaderAndControls();
      syncPresetControls();
      renderLists();
      syncFooter();
      queueDetails();
      layout();
    }
  }

  function dispose() {
    disposed = true;
    detailAbort?.abort();
    dispatchAbort?.abort();
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("pointerdown", onPointerDown, true);
    if (panel.matches(":popover-open")) panel.hidePopover();
    host.remove();
  }

  return { mount, render, layout, close, dispose, isOpen: () => open };
}
