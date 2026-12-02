export function desktopClient(page, changed) {
  let key, endpoint, polling, wakePoll, longPoll, probe, stopped = false;
  const waiting = { daemon: "waiting", desktop: "waiting", connection: "disconnected" };
  let state = waiting;
  const abort = new AbortController();
  async function request(path, body, signal) {
    if (!key) throw new Error("请先启用 IrisRail 本机守护");
    const usedKey = key, address = endpoint, generation = state.connectionGeneration;
    const method = body === undefined ? "GET" : "POST";
    const lifetime = signal ? AbortSignal.any([abort.signal, signal]) : abort.signal;
    async function send(credential) {
      const reply = await page.fetch(address + "/v1/" + path, { method,
        credentials: "omit", cache: "no-store", redirect: "error", signal: lifetime,
        headers: { "x-irisrail-window": credential, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!reply.ok) {
        const code = ["host-privacy", "command", "source"].includes(path) && (await reply.json().catch(() => null))?.error;
        throw Object.assign(new Error(reply.status === 401 ? "窗口授权已过期，正在等待守护续期" :
          "守护请求未完成，请检查本机连接或配额源"), { status: reply.status, code });
      }
      return reply.json();
    }
    try { return await send(usedKey); }
    catch (error) {
      const quotaRead = path === "refresh-quota" && generation === state.connectionGeneration && body?.environmentId === state.environmentId;
      if (!lifetime.aborted && endpoint === address && key && key !== usedKey &&
          (method === "GET" || ((path === "view" || quotaRead) && error.status === 401))) return send(key);
      throw error;
    }
  }
  function publish(next, currentRequest = false) {
    if (!currentRequest && state.daemon === "ready" && next.revision < state.revision) return;
    const update = ["daemon", "desktop", "revision", "connection", "environmentId", "connectionGeneration", "shellRevision"]
      .some(field => state[field] !== next[field]);
    state = next;
    if (update) changed();
  }
  function waitForPoll() {
    return new Promise(resolve => {
      wakePoll = () => { page.clearTimeout(timer); wakePoll = null; resolve(); };
      const timer = page.setTimeout(wakePoll, 1500);
    });
  }
  async function poll() {
    let rejectedKey;
    while (!stopped) {
      const usedKey = key, address = endpoint, activeProbe = probe;
      longPoll = !activeProbe && state.daemon === "ready" ? new AbortController() : null;
      try {
        const next = await request(longPoll ? `changes?after=${state.revision}` : "status", undefined, longPoll?.signal);
        rejectedKey = null;
        if (!stopped && address === endpoint) publish(next, usedKey === key);
        if (activeProbe) { probe = null; activeProbe.resolve(address === endpoint ? next : null); }
      } catch (error) {
        if (stopped) return;
        if (longPoll?.signal.aborted || (key && key !== usedKey) || (probe && !activeProbe)) continue;
        if (activeProbe) { probe = null; activeProbe.resolve(null); }
        if (error.status === 401 && state.daemon === "ready" && rejectedKey !== usedKey) {
          // A rotation can invalidate admission just before CDP delivers the new key.
          rejectedKey = usedKey;
          await waitForPoll();
          continue;
        }
        if (state.daemon !== "offline") { state = { ...state, daemon: "offline", connection: "disconnected" }; changed(); }
        await waitForPoll();
      }
    }
  }
  function wake() {
    if (!key || stopped) return Promise.resolve(null);
    probe ??= Promise.withResolvers();
    longPoll?.abort(); wakePoll?.();
    return probe.promise;
  }
  const receive = (address, credential, initialStatus) => {
    if (stopped || !/^http:\/\/127\.0\.0\.1:\d+$/.test(address) || typeof credential !== "string") return false;
    const previous = endpoint, rotated = credential !== key || address !== previous;
    endpoint = address; key = credential;
    if (address !== previous) state = waiting;
    if (initialStatus?.daemon === "ready" && Number.isSafeInteger(initialStatus.revision)) publish(initialStatus);
    if (rotated) wakePoll?.();
    polling ??= poll();
    return true;
  };
  const symbol = Symbol.for("irisrail.desktop.v2");
  if (page.location.protocol === "t3code:") page[symbol] = receive;
  return {
    status: () => state, request, wake,
    connection(environmentId) {
      if (!key || state.connection !== "connected" || state.environmentId !== environmentId) return null;
      return { environmentId, generation: state.connectionGeneration, view: (ref, signal) => request("view", ref, signal),
        listScheduledTasks: signal => request(`scheduled-tasks?environmentId=${encodeURIComponent(environmentId)}`, undefined, signal),
        history: (threadId, signal) => request("thread-history", { environmentId, threadId }, signal),
        dispatch: command => request("command", { environmentId, command }) };
    },
    close() { stopped = true; key = null; probe?.resolve(null); abort.abort(); wakePoll?.(); if (page[symbol] === receive) delete page[symbol]; }
  };
}
