import { configData, modelPreferences, protocolHeader } from "./snapshots.mjs";
import { paletteBinding } from "./native-menu.mjs";

function requestFailure(exit) {
  const error = new Error("T3 请求被拒绝");
  if (Array.isArray(exit?.cause) && exit.cause.some(reason => {
    const failure = reason.error;
    return reason._tag === "Fail" && failure?._tag === "OrchestrationV2DispatchCommandError" &&
      failure.commandType === "thread.fork" && failure.message === "No stable source run was found for fork source latest_stable.";
  })) error.code = "fork_no_checkpoint";
  return error;
}

export function applyConfig(current, event) {
  if (event.type === "snapshot") {
    const next = configData(event.config);
    if (current && !event.config.usageLimitSources) next.usageLimitSources = current.usageLimitSources;
    return next;
  }
  if (!current) return current;
  if (event.type === "settingsPatched" || event.type === "settingsUpdated") {
    const full = event.type === "settingsUpdated";
    const settings = (full ? event.payload.settings : event.payload.set) ?? {};
    const changed = key => full || Object.hasOwn(settings, key) || event.payload.reset?.includes(key);
    const favorites = changed("favorites"), providers = changed("providerModelPreferences");
    if (!favorites && !providers) return current;
    const next = modelPreferences(settings, current.providers);
    const previous = current.modelPreferences;
    return { ...current, modelPreferences: {
      favorites: favorites ? next.favorites : previous?.favorites ?? [],
      providers: providers ? next.providers : previous?.providers ?? {}
    } };
  }
  if (event.type === "usageLimitSourcesUpdated") {
    return { ...current, usageLimitSources: configData({ usageLimitSources: event.payload.sources }).usageLimitSources };
  }
  if (event.type === "providerStatuses") return { ...current, providers: configData(event.payload).providers };
  if (event.type === "providerStatusDeltas") {
    const updates = new Map(configData(event.payload).providers.map(provider => [provider.instanceId, provider]));
    return { ...current, providers: current.providers.map(provider => updates.get(provider.instanceId) ?? provider)
      .concat([...updates.values()].filter(update => !current.providers.some(provider => provider.instanceId === update.instanceId))) };
  }
  if (event.type === "keybindingsUpdated") return { ...current, paletteBinding: paletteBinding(event.payload.keybindings) };
  return current;
}

export function createRpc({ origin, fetcher = fetch, Socket = WebSocket, headers = {}, credentials = "omit", disconnected = () => {} }) {
  let socket, opening, closed = false, sequence = 0;
  const pending = new Map();
  async function open() {
    const reply = await fetcher(new URL("/api/auth/websocket-ticket", origin), { method: "POST",
      headers: { ...protocolHeader, ...headers }, credentials, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!reply.ok) throw Object.assign(new Error(`连接票据 HTTP ${reply.status}`), { status: reply.status });
    const { ticket } = await reply.json();
    if (!ticket || closed) throw new Error("独立连接不可用");
    const url = new URL("/ws", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.search = new URLSearchParams({ wsTicket: ticket, orchestrationProtocol: "2" });
    const peer = new Socket(url.href);
    peer.binaryType = "arraybuffer";
    socket = peer;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error("连接 T3 超时")); peer.close(); }, 5000);
      peer.onopen = () => { clearTimeout(timeout); resolve(peer); };
      peer.onerror = () => { clearTimeout(timeout); reject(new Error("连接 T3 失败")); };
      peer.onclose = () => {
        clearTimeout(timeout);
        const error = new Error("T3 连接已关闭");
        reject(error);
        if (socket !== peer) return;
        socket = null;
        for (const item of pending.values()) item.finish(error);
        if (!closed) disconnected(error);
      };
      peer.onmessage = message => {
        if (socket !== peer) return;
        try {
          const payload = JSON.parse(typeof message.data === "string" ? message.data : new TextDecoder().decode(message.data));
          for (const frame of Array.isArray(payload) ? payload : [payload]) {
            const request = pending.get(String(frame.requestId));
            if (!request) continue;
            if (frame._tag === "Chunk" && request.first) {
              if (frame.values.length) request.interrupt(null, frame.values[0]);
              else peer.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
              continue;
            }
            if (frame._tag === "Chunk" && request.chunk) {
              clearTimeout(request.timeout);
              for (const value of frame.values) request.chunk(value);
              peer.send(JSON.stringify({ _tag: "Ack", requestId: frame.requestId }));
            }
            if (frame._tag === "Exit") request.finish(frame.exit?._tag === "Success" ? null : requestFailure(frame.exit), frame.exit?.value);
          }
        } catch { peer.close(); }
      };
    });
  }
  async function ready() {
    if (closed) throw new Error("连接已结束");
    if (!opening && socket?.readyState !== 1) opening = open().finally(() => { opening = null; });
    return opening ?? socket;
  }
  async function request(tag, payload, chunk, first = false, signal) {
    signal?.throwIfAborted();
    const peer = await ready();
    signal?.throwIfAborted();
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      const abort = () => item.interrupt(signal.reason);
      const item = { chunk, first, finish(error, value) {
        pending.delete(id);
        clearTimeout(item.timeout);
        signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve(value);
      }, interrupt(error, value) {
        item.finish(error, value);
        if (peer.readyState === 1) peer.send(JSON.stringify({ _tag: "Interrupt", requestId: id, interruptors: [] }));
      } };
      item.timeout = setTimeout(() => item.interrupt(new Error("等待 T3 响应超时")), 15000);
      signal?.addEventListener("abort", abort, { once: true });
      pending.set(id, item);
      try { peer.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] })); }
      catch (error) { item.finish(error); }
    });
  }
  return { ready, request, first: (tag, payload, signal) => request(tag, payload, null, true, signal),
    close() { closed = true; socket?.close(); } };
}
