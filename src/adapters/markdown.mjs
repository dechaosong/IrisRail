const titleText = value => value?.replace(/\s+/g, " ").trim() || "Conversation";

export function historyMessages(snapshot, threadId) {
  const { projection } = snapshot ?? {};
  if (projection?.thread?.id !== threadId || !Array.isArray(projection.messages)) return null;
  return { title: projection.thread.title, messages: projection.messages.flatMap(message => {
    const text = message.content ?? message.text;
    const content = typeof text === "string" ? text : Array.isArray(text) ?
      text.filter(part => typeof part.text === "string").map(part => part.text).join("\n\n") : "";
    return content.trim() ? [{ role: message.role, time: message.createdAt, content }] : [];
  }) };
}

export function conversationMarkdown(title, messages) {
  const headings = { user: "User", assistant: "Assistant", system: "System", tool: "Tool" };
  return [`# ${titleText(title)}`, ...messages.map(({ role, time, content }) => {
    const at = new Date(time ?? NaN);
    return `## ${headings[role] ?? "Message"}${Number.isFinite(at.getTime()) ? " · " + at.toISOString() : ""}\n\n${content.trim()}`;
  })].join("\n\n") + "\n";
}

function visibleMarkdown(node) {
  const copy = node.cloneNode(true);
  for (const item of copy.querySelectorAll("button, [role=button], [aria-hidden=true], [hidden], svg")) item.remove();
  for (const pre of copy.querySelectorAll("pre")) {
    const code = pre.querySelector("code"), text = code?.textContent ?? pre.textContent;
    const language = /\blanguage-([\w+-]+)\b/.exec(code?.className ?? "")?.[1] ?? "";
    const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(match => match[0].length + 1)));
    pre.replaceWith(copy.ownerDocument.createTextNode("\n\n" + fence + language + "\n" + text.trimEnd() + "\n" + fence + "\n\n"));
  }
  for (const heading of copy.querySelectorAll("h1,h2,h3,h4,h5,h6")) heading.prepend("#".repeat(Number(heading.tagName[1])) + " ");
  for (const line of copy.querySelectorAll("p,li,blockquote,br,h1,h2,h3,h4,h5,h6")) {
    if (line.matches("li,blockquote")) line.prepend(line.matches("li") ? "- " : "> ");
    line.after("\n");
  }
  return copy.textContent.trim();
}

export function visibleMessages(timelines) {
  const seen = new Set();
  return timelines.flatMap(timeline => [...timeline.querySelectorAll("[data-message-id]")].flatMap(node => {
    const id = node.dataset.messageId;
    if (seen.has(id) || node.closest("[hidden], [inert]")) return [];
    const content = visibleMarkdown(node);
    if (!content) return [];
    seen.add(id);
    return [{ role: node.dataset.messageRole, time: node.querySelector("time")?.dateTime ?? node.dataset.createdAt, content }];
  }));
}

export function markdownFilename(title) {
  return titleText(title).replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 100) + ".md";
}

export function downloadMarkdown(page, name, content) {
  const url = page.URL.createObjectURL(new page.Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = page.document.createElement("a");
  link.download = name;
  link.href = url;
  page.document.body.append(link);
  link.click();
  link.remove();
  page.setTimeout(() => page.URL.revokeObjectURL(url), 1000);
}
