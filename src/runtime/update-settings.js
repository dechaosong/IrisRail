import { element, icon } from "./controls.js";
import { locale } from "./i18n.js";
import { newerVersion, releasePage } from "../adapters/plugin-releases.mjs";
import { version } from "../version.mjs";

export function updateSettings(document, panel, prefix, client, language) {
  const el = (tag, cls) => element(document, tag, cls);
  const button = (cls, click) => {
    const node = el("button", cls); node.type = "button"; node.addEventListener("click", click); return node;
  };
  const section = el("section", "ir-updates"); section.translate = false;
  const heading = el("h3", "ir-section-title");
  heading.id = `${prefix}-updates`; heading.tabIndex = -1; section.setAttribute("aria-labelledby", heading.id);
  const checkRow = el("div", "ir-update-check");
  const lastCheck = el("small", "ir-setting-hint"), check = button("ir-update-link", () => run({ action: "check" }));
  const checkText = el("span"); check.append(icon(document, "refresh"), checkText); checkRow.append(lastCheck, check);
  const box = el("div", "ir-setting-section"), brief = el("div", "ir-update-brief"), top = el("div", "ir-update-top");
  const glyph = el("span", "ir-update-glyph"), copy = el("div"), title = el("span", "ir-setting-label ir-update-title"), installed = el("p", "ir-setting-hint");
  title.setAttribute("role", "status"); copy.append(title, installed); glyph.append(icon(document, "export"));
  const apply = button("ir-update-apply", () => {
    const target = client.status()?.release?.version;
    if (client.channel === "desktop") void run({ action: "apply", version: target });
    else { guide.hidden = !guide.hidden; sync(); }
  });
  top.append(glyph, copy, apply);
  const summary = el("p", "ir-update-summary"), links = el("div", "ir-update-links");
  const details = button("ir-update-link", () => { notes.hidden = !notes.hidden; sync(); });
  const skip = button("ir-update-link", () => {
    const state = client.status(); void run({ action: "skip", version: state.release.version, skipped: state.skipped !== state.release.version });
  });
  links.append(details, skip);
  const notes = el("div", "ir-update-notes"), noteText = el("p"), releaseLink = el("a", "ir-update-link");
  releaseLink.target = "_blank"; releaseLink.rel = "noopener noreferrer"; notes.append(noteText, releaseLink); notes.hidden = true;
  const guide = el("ol", "ir-update-guide"); guide.hidden = true;
  const steps = Array.from({ length: 3 }, () => guide.appendChild(el("li")));
  notes.id = `${prefix}-release-notes`; guide.id = `${prefix}-update-guide`; details.setAttribute("aria-controls", notes.id);
  brief.append(top, summary, links, notes, guide, checkRow);
  const row = el("div", "ir-setting-row"), dailyCopy = el("div", "ir-setting-copy"), dailyLabel = el("span", "ir-setting-label"), hint = el("span", "ir-setting-hint");
  const daily = button("ir-switch", () => run({ action: "daily", enabled: !client.status()?.daily }));
  daily.setAttribute("role", "switch"); dailyLabel.id = `${prefix}-update-daily`; daily.setAttribute("aria-labelledby", dailyLabel.id);
  daily.append(el("span")); dailyCopy.append(dailyLabel, hint); row.append(dailyCopy, daily); box.append(brief, row); section.append(heading, box); panel.prepend(section);
  let pending, failed = false, lastRelease, signature;
  async function run(body) {
    if (pending) return;
    if (body.action === "apply") section.dataset.applying = body.version;
    pending = body.action; failed = false; sync();
    try { await client.act(body); } catch { failed = true; delete section.dataset.applying; }
    finally { pending = null; sync(); }
  }
  function sync() {
    const state = client.status(), release = state?.release, lang = locale(document, language());
    if (lastRelease !== release?.tag) { notes.hidden = guide.hidden = true; lastRelease = release?.tag; }
    const key = JSON.stringify([state, lang, pending, failed, notes.hidden, guide.hidden]);
    if (key === signature) return;
    signature = key;
    const text = (zh, en) => lang === "en" ? en : zh;
    const target = release?.version, offer = newerVersion(target, version), desktop = client.channel === "desktop";
    const skipped = offer && state.skipped === target, checking = state?.checking || pending === "check";
    const install = state?.install?.phase && state.install.version === target ? state.install.phase : null;
    if (["done", "failed"].includes(install) && !pending) delete section.dataset.applying;
    const busy = ["downloading", "loading", "verifying"].includes(install) || pending === "apply";
    const error = failed || state?.error;
    heading.textContent = text("IrisRail 更新", "IrisRail updates");
    checkText.textContent = checking ? text("正在检查…", "Checking…") : text("检查更新", "Check for updates");
    lastCheck.textContent = state?.checkedAt ? text("上次检查 ", "Last checked ") + new Date(state.checkedAt).toLocaleString(lang, {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"}) : "";
    const unavailable = desktop && !state;
    check.disabled = daily.disabled = busy || !!pending || !!checking || unavailable;
    let description = "", label;
    if (unavailable) label = text("等待本机更新服务", "Waiting for the desktop updater");
    else if (checking) label = text("正在检查正式版", "Checking stable releases");
    else if (error) {
      label = failed ? text("操作未完成", "Action failed") : text("检查更新失败", "Update check failed");
      description = error === "rate_limit" ? text("GitHub 请求已达限额，请稍后再检查。", "GitHub’s rate limit was reached. Check again later.") :
        text("请检查连接后重试。", "Check your connection and try again.") + (/^HTTP \d+$/.test(error) ? ` (${error})` : "");
    } else if (install === "done" && target === version) label = text("当前窗口已更新", "Window updated");
    else if (install === "failed") {
      label = text("更新未完成", "Update failed");
      description = state.install.error === "download" ? text("下载或校验失败，可重新尝试。", "The download or verification failed. You can retry.") :
        state.install.error === "recovery" ? text("请重新启动 IrisRail 本机服务。", "Restart the IrisRail desktop service.") :
        text("新版未能在发起更新的窗口完成加载，已恢复上一版本。", "The requesting window could not load the update. The previous version was restored.");
    } else if (busy) label = install === "verifying" ? text("正在确认窗口版本", "Checking the window version") : install === "loading" ? text("正在加载新版", "Loading the update") : text("正在下载并校验", "Downloading and verifying");
    else if (offer) label = skipped ? text(`已跳过 v${target}`, `Skipped v${target}`) : text(`可更新至 v${target}`, `v${target} is available`);
    else if (!state?.checkedAt) label = text("尚未检查更新", "No check yet");
    else if (!release) label = text("尚无正式发布版本", "No stable release published");
    else label = newerVersion(version, target) ? text("当前窗口版本高于正式版", "This window is ahead of the stable release") : text("已是最新版本", "Up to date");
    title.textContent = label;
    installed.textContent = text(`当前窗口 v${version}`, `This window v${version}`) + (offer && !error ? " · " + (desktop ? text("无需重启 T3", "No T3 restart needed") : client.channel === "edge" ? text("本地加载的扩展", "Unpacked extension") : text("用户脚本", "Userscript")) : "");
    box.dataset.offer = String(offer && !skipped && !error);
    const lines = release?.notes?.split("\n").map(line => line.trim()).filter(Boolean) ?? [];
    summary.textContent = description || (offer && !busy && !checking ? (lines.find(line => !line.startsWith("#")) ?? "").replace(/^[-*]\s+/, "") : "");
    summary.hidden = !summary.textContent;
    apply.hidden = !offer || checking || !!error; apply.disabled = busy || !!pending;
    apply.textContent = desktop ? busy ? text("更新中…", "Updating…") : install === "failed" ? text("重试更新", "Retry update") : text("立即更新", "Update now") :
      guide.hidden ? text("查看更新步骤", "View update steps") : text("收起步骤", "Hide steps");
    if (!desktop) { apply.setAttribute("aria-controls", guide.id); apply.setAttribute("aria-expanded", String(!guide.hidden)); }
    links.hidden = !offer || !!error || checking || busy;
    if (links.hidden) { notes.hidden = true; guide.hidden = true; }
    skip.textContent = skipped ? text("恢复此版提醒", "Restore reminder") : text("跳过此版", "Skip this version");
    details.textContent = text("更新说明", "Release notes"); details.setAttribute("aria-expanded", String(!notes.hidden));
    noteText.textContent = release?.notes ?? ""; noteText.hidden = !noteText.textContent;
    if (release) releaseLink.href = `${releasePage}/tag/${encodeURIComponent(release.tag)}`;
    releaseLink.textContent = text("在 GitHub 查看正式版", "View release on GitHub");
    const edge = client.channel === "edge";
    steps[0].textContent = edge ? text("将已加载的 dist/edge-mv3 目录更新到此正式版。", "Update the loaded dist/edge-mv3 folder to this release.") : text("从此正式版获取 dist/irisrail.user.js。", "Get dist/irisrail.user.js from this release.");
    steps[1].textContent = edge ? text("在 edge://extensions 找到 IrisRail 并点击「重新加载」。", "Find IrisRail in edge://extensions and select Reload.") : text("在用户脚本管理器中安装新版脚本。", "Install the new script in your userscript manager.");
    steps[2].textContent = text("刷新 T3 页面，在设置中核对当前窗口版本。", "Refresh the T3 page and check the window version in settings.");
    dailyLabel.textContent = text("每天检查插件更新", "Check for plugin updates daily");
    daily.setAttribute("aria-checked", String(state?.daily ?? true));
    hint.textContent = state?.daily === false ? text("后台检查已关闭，仍可手动检查更新。", "Background checks are off. You can still check manually.") :
      text("向 GitHub 检查 IrisRail 正式版，有新版时在用量明细提示。", "Check GitHub for stable IrisRail releases and show updates in Usage details.");
  }
  return { sync, focus(target) { if (target) section.dataset.applying = target; heading.focus({ preventScroll: true }); heading.scrollIntoView({ block: "nearest" }); } };
}
