export function appUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "t3code:" || url.host !== "app" || !url.pathname.startsWith("/") || url.username || url.password) return false;
    const auxiliary = /(?:^|[/#?&=])(?:preview|pip|picture-in-picture|oauth2?|auth|callback|authorize|login|sign-?in|pair|connect|connect-agent|approve-agent|guest)(?:$|[/#?&=.]|-(?:window|popup))/i;
    const route = decodeURIComponent(url.pathname + url.search + url.hash);
    return !auxiliary.test(route) && !/[\\\x00-\x1f]/.test(route) && !route.includes("://");
  } catch { return false; }
}

export function mainTarget(target) {
  return target?.type === "page" && !target.subtype && !target.openerId && !target.parentId &&
    !target.parentFrameId && !target.openerFrameId && appUrl(target.url) &&
    !/^(?:t3 code\s*[-·|]\s*)?(?:preview|picture.in.picture|pip|oauth)(?:\s*[-·|]|$)/i.test(target.title ?? "");
}

export function portRecord(text) {
  const [number, browser, ...rest] = text.trim().split(/\r?\n/);
  const port = Number(number);
  if (!/^\d+$/.test(number) || port < 1 || port > 65535 || rest.length || !/^\/devtools\/browser\/[\w-]+$/.test(browser)) {
    throw new Error("DevToolsActivePort 内容无效");
  }
  return { port, browser };
}

export function localSocket(value, port, path) {
  try {
    const url = new URL(value);
    return url.protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      Number(url.port || 80) === port && !url.username && !url.password && !url.search && !url.hash && url.pathname === path;
  } catch { return false; }
}
