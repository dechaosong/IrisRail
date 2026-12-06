import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const defaultBrowser = 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.invalid")).path.js';

export async function openHtmlInDefaultBrowser(fileUrl, valid, execute = exec) {
  const { stdout } = await execute("/usr/bin/osascript", ["-l", "JavaScript", "-e", defaultBrowser], { timeout: 5000 });
  const browser = stdout.trim();
  if (!isAbsolute(browser) || !browser.endsWith(".app") || !valid()) throw Error("Browser unavailable");
  await execute("/usr/bin/open", ["-a", browser, fileUrl.href], { timeout: 10000 });
}

// T3's own asset endpoint verifies the signature, expiry and filesystem access.
// Only after that check interpret the signed version 1 file claims. A remote server's
// paths, attachment names and caller-supplied filesystem paths have no authority here.
export async function openLocalHtml(body, session, admission, launch = openHtmlInDefaultBrowser) {
  const state = session.status(), origin = session.origin();
  const url = typeof body.url === "string" && URL.parse(body.url);
  const base = origin && URL.parse(origin);
  if (!url || !base || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
      !["http:", "https:"].includes(base.protocol) || url.origin !== base.origin || url.username || url.password ||
      state.connection !== "connected" || !state.connectionGeneration || state.environmentId !== body.environmentId) return { handled: false };
  const parts = /^\/api\/assets\/([\w-]+)\.([\w-]+)\/([^/]+)$/u.exec(url.pathname);
  if (!parts) return { handled: false };
  const name = decodeURIComponent(parts[3]);
  if (basename(name) !== name || !/\.html?$/i.test(name)) return { handled: false };
  const valid = () => {
    const current = session.status();
    return admission.valid() && current.connection === "connected" && current.environmentId === state.environmentId &&
      current.connectionGeneration === state.connectionGeneration && session.origin() === origin;
  };
  if (!valid()) throw Error("Window or environment changed");
  const response = await fetch(url, { redirect: "error", credentials: "omit", signal: AbortSignal.any([admission.signal, AbortSignal.timeout(5000)]) });
  await response.body?.cancel();
  if (response.status !== 200) throw Error("HTML unavailable");
  if (/^attachment\b/i.test(response.headers.get("content-disposition") ?? "") ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/html") return { handled: false };
  const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (claims.version !== 1 || !(claims.expiresAt > Date.now())) throw Error("HTML access expired");
  let path;
  if (claims.kind === "workspace-file" && claims.entryFileName === name) {
    if (!isAbsolute(claims.workspaceRoot)) throw Error("Invalid workspace");
    const directory = resolve(claims.workspaceRoot, claims.baseRelativePath);
    path = await realpath(resolve(directory, name));
    const inside = relative(claims.workspaceRoot, path);
    if (inside.startsWith("../") || inside === ".." || !inside || !/\.html?$/i.test(path) || !(await stat(path)).isFile()) {
      throw Error("Invalid workspace HTML");
    }
  } else if (claims.kind === "media-file-exact" && basename(claims.filePath) === name && !claims.download) {
    if (!isAbsolute(claims.filePath)) throw Error("Invalid media file");
    path = await realpath(claims.filePath);
    const file = await stat(path, { bigint: true });
    if (path !== claims.filePath || !file.isFile() || String(file.dev) !== claims.device || String(file.ino) !== claims.inode) throw Error("HTML file changed");
  } else return { handled: false };
  const fileUrl = pathToFileURL(path);
  fileUrl.search = url.search;
  fileUrl.hash = url.hash;
  if (!valid()) throw Error("Window or environment changed");
  await launch(fileUrl, valid);
  return { handled: true };
}
