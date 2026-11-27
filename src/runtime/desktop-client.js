export function desktopClient(page, changed) {
  let key, endpoint, polling, stopped = false;
  let state = { daemon: "offline", desktop: "waiting", connection: "disconnected" };
  const abort = new AbortController();
  async function request(path, body, signal) {
    if (!key) throw new Error("请先启用 IrisRail 本机守护");
    const reply = await page.fetch(endpoint + "/v1/" + path, { method: body === undefined ? "GET" : "POST",
      credentials: "omit", cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([abort.signal, signal]) : abort.signal,
      headers: { "x-irisrail-window": key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!reply.ok) throw new Error(reply.status === 401 ? "窗口授权已过期，正在等待守护续期" : "守护请求未完成，请检查本机连接或配额源");
    return reply.json();
  }
  async function poll() {
    while (!stopped) {
      try {
        const next = await request(state.daemon === "ready" ? `changes?after=${state.revision}` : "status");
        const update = state.daemon !== next.daemon || state.revision !== next.revision;
        state = next;
        if (update) changed();
      } catch {
        if (stopped) return;
        if (state.daemon !== "offline") { state = { ...state, daemon: "offline", connection: "disconnected" }; changed(); }
        await new Promise(resolve => page.setTimeout(resolve, 1500));
      }
    }
  }
  const receive = (address, credential) => {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(address) || typeof credential !== "string") return false;
    endpoint = address; key = credential;
    polling ??= poll();
    return true;
  };
  const symbol = Symbol.for("irisrail.desktop.v2");
  if (page.location.protocol === "t3code:") page[symbol] = receive;
  return {
    status: () => state, request,
    connection(environmentId) {
      if (!key || state.connection !== "connected" || state.environmentId !== environmentId) return null;
      return { environmentId, view: (ref, signal) => request("view", ref, signal),
        dispatch: command => request("command", { environmentId, command }) };
    },
    close() { stopped = true; key = null; abort.abort(); if (page[symbol] === receive) delete page[symbol]; }
  };
}
