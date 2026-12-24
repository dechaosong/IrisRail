import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { antigravityProfile, instanceRoute } from "../quota-probes.mjs";

// Resolve only the paths declared by the paired host. Never accept a path from
// a window, a widget selection, or a remote environment.
export function historyRoots(info, id, stateDir) {
  const expand = p => p?.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
  if (info.driver === "codex") {
    const route = instanceRoute(info);
    const home = expand(route.home || process.env.CODEX_HOME || join(homedir(), ".codex"));
    // Managed instances can keep separate rollouts in their shadow home.
    return [...new Set([home, route.shadowHome].filter(p => p && isAbsolute(p)))];
  }
  const env = info.environment ?? info.config?.environment;
  const raw = Array.isArray(env) ? env.find(item => item.name === "ANTIGRAVITY_DATA_DIR")?.value : env?.ANTIGRAVITY_DATA_DIR;
  const dirs = typeof raw === "string" && raw.trim() ? raw.split(",").map(p => expand(p.trim())).filter(isAbsolute) :
    ["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"].map(name => join(homedir(), ".gemini", name))
      .concat(join(homedir(), ".config/antigravity"));
  return [antigravityProfile(id, stateDir), ...dirs].map(p => p.endsWith("/conversations") ? p : join(p, "conversations"));
}
