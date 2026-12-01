import { conversationMarkdown, downloadMarkdown, markdownFilename } from "../adapters/markdown.mjs";
import { control, element, shadowHost } from "./controls.js";

export function markdownExport(page, load, notify, lifetime) {
  let active;
  lifetime.addEventListener("abort", () => active?.close(), { once: true });
  return async function open(ref) {
    if (active?.open) return;
    const document = page.document;
    const { host, shadow } = shadowHost(document, "export");
    const dialog = element(document, "dialog", "ir-export");
    active = dialog;
    dialog.setAttribute("aria-labelledby", "ir-export-heading");
    const heading = element(document, "h2", "", "导出 Markdown");
    heading.id = "ir-export-heading";
    const file = element(document, "div", "ir-export-file");
    file.translate = false;
    const status = element(document, "p", "", "正在读取会话…");
    status.setAttribute("role", "status");
    const actions = element(document, "div", "ir-export-actions");
    const cancel = control(document, "取消", "取消", () => dialog.close());
    let usePicker = typeof page.showSaveFilePicker === "function";
    const saveLabel = () => usePicker ? "选择保存位置…" : "下载 Markdown";
    const save = control(document, saveLabel(), saveLabel(), write);
    save.disabled = true;
    const selection = new AbortController();
    const signal = AbortSignal.any([lifetime, selection.signal]);
    let content, name, writing = false;
    actions.append(cancel, save);
    dialog.append(heading, file, status, actions); shadow.append(dialog); document.body.append(host);
    dialog.addEventListener("cancel", event => { if (writing) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      selection.abort(); host.remove();
      if (active === dialog) active = null;
    }, { once: true });
    dialog.showModal();
    try {
      const history = await load(ref, signal);
      if (signal.aborted || !dialog.open) return;
      if (!history.messages.length) { status.textContent = "此会话没有可导出的消息"; return; }
      name = markdownFilename(history.title);
      content = conversationMarkdown(history.title, history.messages);
      file.textContent = name;
      status.textContent = history.visible ? "仅导出当前可见消息" : `共 ${history.messages.length} 条消息`;
      save.disabled = false;
    } catch {
      if (!signal.aborted) status.textContent = "无法读取此会话的消息";
    }
    async function write() {
      if (writing || signal.aborted) return;
      writing = true; cancel.disabled = save.disabled = true;
      try {
        if (usePicker) {
          const handle = await page.showSaveFilePicker({ suggestedName: name, types: [
            { description: "Markdown", accept: { "text/markdown": [".md"] } }
          ] });
          if (signal.aborted || !dialog.open) return;
          const stream = await handle.createWritable();
          try { await stream.write(content); await stream.close(); }
          catch (error) { await stream.abort().catch(() => {}); throw error; }
        } else downloadMarkdown(page, name, content);
        if (!signal.aborted) { dialog.close(); notify(usePicker ? "Markdown 已保存" : "已请求下载 Markdown"); }
      } catch (error) {
        if (error.name === "AbortError") { dialog.close(); return; }
        if (["SecurityError", "NotSupportedError"].includes(error.name)) {
          usePicker = false;
          save.textContent = save.title = saveLabel();
          save.setAttribute("aria-label", saveLabel());
          status.textContent = "此窗口无法打开保存选择器，可通过下载保存。";
        } else status.textContent = "保存失败，请重试或选择其他位置。";
      } finally {
        writing = false; cancel.disabled = save.disabled = false;
      }
    }
  };
}
