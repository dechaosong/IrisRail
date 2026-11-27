import { httpReader, protocolHeader } from "./snapshots.mjs";
import { buildCommand } from "./native-actions.mjs";

const scopes = ["orchestration:read", "orchestration:operate"];

export function pairOrigin(value) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("请输入环境的 HTTPS 源地址；本机回环地址也支持 HTTP");
  }
  return url.origin;
}

export function sameOriginConnection(page, fetcher = page.fetch.bind(page)) {
  let identity;
  return async (environmentId, signal) => {
    if (!["https:", "http:"].includes(page.location.protocol)) return null;
    const reader = httpReader(page.location.origin, fetcher);
    if (identity === undefined) {
      const descriptor = await reader.descriptor(signal);
      if (signal.aborted) return null;
      identity = descriptor.environmentId ?? null;
      if (descriptor.orchestrationProtocolVersion !== 2) identity = null;
    }
    return identity === environmentId ? { ...reader, environmentId } : null;
  };
}

export async function pairConnection({ origin: input, environmentId, code, fetcher = fetch, Socket = WebSocket }) {
  const origin = pairOrigin(input);
  const descriptor = await httpReader(origin, fetcher, { credentials: "omit" }).descriptor();
  if (!environmentId || descriptor.environmentId !== environmentId || descriptor.orchestrationProtocolVersion !== 2) {
    throw new Error("环境标识或协议版本不匹配");
  }
  const exchange = await fetcher(`${origin}/oauth/token`, {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      subject_token: code, scope: scopes.join(" "), client_label: "IrisRail"
    })
  });
  if (!exchange.ok) throw new Error(`配对失败（HTTP ${exchange.status}）`);
  const grant = await exchange.json();
  const granted = new Set(grant.scope?.split(/\s+/));
  if (grant.token_type !== "Bearer" || !grant.access_token || granted.size !== scopes.length || !scopes.every(scope => granted.has(scope))) {
    throw new Error("配对返回的凭据类型或权限与请求不符");
  }
  const headers = { ...protocolHeader, Authorization: `Bearer ${grant.access_token}` };
  const reader = httpReader(origin, fetcher, { headers, credentials: "omit" });

  async function rpc(tag, payload, signal, onChunk) {
    const response = await fetcher(`${origin}/api/auth/websocket-ticket`, {
      method: "POST", headers, credentials: "omit", redirect: "error", cache: "no-store", signal
    });
    if (!response.ok) throw new Error(`请求独立连接失败（HTTP ${response.status}）`);
    const { ticket } = await response.json();
    if (!ticket) throw new Error("环境未返回连接票据");
    signal?.throwIfAborted();
    const address = new URL("/ws", origin);
    address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
    address.search = new URLSearchParams({ orchestrationProtocol: "2", wsTicket: ticket });
    return new Promise((resolve, reject) => {
      const socket = new Socket(address.href);
      socket.binaryType = "arraybuffer";
      const abort = () => finish(signal.reason ?? new Error("连接已取消"));
      let done = false;
      const deadline = setTimeout(() => finish(new Error("等待 T3 响应超时，请先核对会话状态")), 15000);
      function finish(error, value) {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        signal?.removeEventListener("abort", abort);
        if (socket.readyState < 2) socket.close();
        if (error) reject(error);
        else resolve(value);
      }
      signal?.addEventListener("abort", abort, { once: true });
      socket.onopen = () => socket.send(JSON.stringify({ _tag: "Request", id: 1, tag, payload, headers: [] }));
      socket.onerror = () => finish(new Error("独立连接失败"));
      socket.onclose = () => finish(new Error("连接已关闭，请核对会话状态"));
      socket.onmessage = message => {
        try {
          const frame = JSON.parse(typeof message.data === "string" ? message.data : new TextDecoder().decode(message.data));
          for (const item of Array.isArray(frame) ? frame : [frame]) {
            if (Number(item.requestId) !== 1) continue;
            if (item._tag === "Exit") {
              if (item.exit?._tag !== "Success") finish(new Error("T3 拒绝了请求，请核对权限和当前会话状态"));
              else finish(null, item.exit.value);
            }
            if (item._tag === "Chunk" && onChunk) {
              clearTimeout(deadline);
              for (const value of item.values) onChunk(value);
              if (!done) socket.send(JSON.stringify({ _tag: "Ack", requestId: 1 }));
            }
          }
        } catch { finish(new Error("无法解析 T3 RPC 响应")); }
      };
    });
  }
  return {
    ...reader, environmentId, version: descriptor.serverVersion, migration: descriptor.databaseMigration ?? null,
    config: signal => rpc("server.getConfig", {}, signal),
    dispatch: command => rpc("orchestration.dispatchCommand", buildCommand(command.type, command.threadId, command.orderKey, command.commandId)),
    subscribe(sequence, receive, fail, signal, omissions) {
      const stop = new AbortController();
      const combined = AbortSignal.any([signal, stop.signal]);
      void rpc("orchestration.subscribeShell", { afterSequence: sequence, httpSnapshotFallback: true, ...omissions }, combined, receive)
        .catch(error => { if (!combined.aborted) fail(error); });
      return () => stop.abort();
    }
  };
}
