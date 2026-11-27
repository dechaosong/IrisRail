const form = document.querySelector("#site-form");
const origin = document.querySelector("#origin");
const list = document.querySelector("#sites");
const status = document.querySelector("#status");
const defaults = new Set(chrome.runtime.getManifest().host_permissions);

async function display() {
  const scripts = await chrome.scripting.getRegisteredContentScripts();
  list.replaceChildren();
  for (const script of scripts.filter(entry => entry.id.endsWith("-ui"))) {
    const [pattern] = script.matches;
    const row = document.createElement("li"), remove = document.createElement("button");
    remove.textContent = "移除";
    remove.addEventListener("click", async () => {
      try {
        await chrome.scripting.unregisterContentScripts({ ids: [script.id, script.id.replace(/-ui$/, "-nav")] });
        await chrome.permissions.remove({ origins: [pattern] });
        await display();
        status.textContent = "已移除。刷新该站点后生效。";
      } catch (error) { status.textContent = error.message; }
    });
    row.append(pattern, remove);
    list.append(row);
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const url = new URL(origin.value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("请输入仅含协议、主机和可选端口的地址");
    }
    const pattern = `${url.protocol}//${url.hostname}/*`;
    if (defaults.has(pattern)) throw new Error("该站点已内置");
    if (!await chrome.permissions.request({ origins: [pattern] })) throw new Error("此站点尚未授权");
    const registered = await chrome.scripting.getRegisteredContentScripts();
    if (!registered.some(script => script.matches.includes(pattern))) {
      const id = `irisrail-${crypto.randomUUID()}`;
      const base = { matches: [pattern], runAt: "document_idle", allFrames: false, persistAcrossSessions: true };
      await chrome.scripting.registerContentScripts([
        { ...base, id: `${id}-nav`, js: ["navigation-bridge.js"], world: "MAIN" },
        { ...base, id: `${id}-ui`, js: ["ui-runtime.js"], world: "ISOLATED" }
      ]);
    }
    await display(); origin.value = ""; status.textContent = "已添加。请刷新目标 T3 页面。";
  } catch (error) { status.textContent = error.message; }
});
display().catch(error => { status.textContent = error.message; });
