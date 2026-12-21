export const tabSelector = "[data-right-panel-tab-list] [data-active-tab]";
export const chipSelector = ".chat-markdown-file-link";
// T3 renders a custom Markdown label as a text link without the file chip class.
export const fileLinkSelector = `${chipSelector}, .chat-markdown a[href][data-markdown-copy]`;
export const fileTargetSelector = `${tabSelector}, ${fileLinkSelector}`;
export const localRequest = "irisrail:local-html:v1";
export const localResult = "irisrail:local-html-result:v1";

export function webUrl(value) {
  if (typeof value !== "string") return null;
  const url = URL.parse(value);
  return url && ["https:", "http:"].includes(url.protocol) ? url.href : null;
}

// The desktop credential stays in the isolated world. Accept one request for
// the exact file link or tab that received a physical context click, while enabled.
export function bindLocalHtmlClient(page, desktop, enabled, signal) {
  if (!desktop) return;
  let clicked;
  page.document.addEventListener("contextmenu", event => {
    clicked = event.isTrusted && enabled() ? event.target.closest?.(fileTargetSelector) : null;
  }, { capture: true, signal });
  page.document.addEventListener(localRequest, event => {
    if (!clicked || clicked !== event.target || !enabled() || event.defaultPrevented) return;
    clicked = null;
    let request;
    try { request = JSON.parse(event.detail); } catch { return; }
    if (!request || !desktop.connection(request.environmentId) || !webUrl(request.url)) return;
    event.preventDefault();
    const { id, url, environmentId } = request;
    const reply = status => page.document.dispatchEvent(new page.CustomEvent(localResult, {
      detail: JSON.stringify({ id, status })
    }));
    void desktop.request("open-local-html", { url, environmentId }, signal).then(
      result => reply(result.handled ? "opened" : "web"), () => reply("failed"));
  }, { signal });
}
