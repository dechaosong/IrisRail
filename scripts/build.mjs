import { readFile, writeFile, mkdir, copyFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist"), edge = join(dist, "edge-mv3");
const source = name => readFile(join(root, name), "utf8");
const { version } = JSON.parse(await source("package.json"));
const states = await source("src/runtime/states.css");
let relationsCss = await source("src/runtime/relations.css");
for (const name of ["codex.svg", "claude.svg", "antigravity.png"]) {
  const data = await readFile(join(root, "src/runtime/providers", name));
  const type = name.endsWith(".svg") ? "image/svg+xml" : "image/png";
  relationsCss = relationsCss.replace(`./providers/${name}`, `data:${type};base64,${data.toString("base64")}`);
}
const css = (await source("src/runtime/runtime.css")) + relationsCss + states;
const rows = (await source("src/runtime/rows.css")) + states.replaceAll(/,\[data-status="[^"]+"\]/g, "");
const modules = new Map();
const imports = /^import \{ ([\w, ]+) \} from "(\.[^"]+)";$/gm;
const declarations = /^export ((?:async )?function|const|class) (\w+)/gm;

async function bundle(path) {
  const id = relative(root, path);
  if (modules.has(id)) return id;
  let body = await readFile(path, "utf8");
  if (id === "src/version.mjs") body = `export const version = ${JSON.stringify(version)};`;
  const dependencies = [...body.matchAll(imports)];
  for (const match of dependencies) {
    const dependency = await bundle(resolve(dirname(path), match[2]));
    body = body.replace(match[0], () => `const { ${match[1]} } = modules[${JSON.stringify(dependency)}];`);
  }
  const names = [...body.matchAll(declarations)].map(match => match[2]);
  body = body.replace(declarations, "$1 $2").replace('"__IRISRAIL_CSS__"', () => JSON.stringify(css))
    .replace('"__IRISRAIL_ROWS_CSS__"', () => JSON.stringify(rows));
  if (/^(?:import|export)\s/m.test(body)) throw new Error(`无法打包 ${id} 中的模块语法`);
  modules.set(id, `modules[${JSON.stringify(id)}] = (() => {\n${body}\nreturn { ${names.join(", ")} };\n})();`);
  return id;
}

const entry = await bundle(join(root, "src/runtime/index.js"));
const runtime = `(() => {\n"use strict";\nconst modules = Object.create(null);\n${[...modules.values()].join("\n")}\nmodules[${JSON.stringify(entry)}].boot();\n})();\n`;
modules.clear();
const bridgeEntry = await bundle(join(root, "packaging/edge/navigation-bridge.js"));
const bridge = `(() => {\n"use strict";\nconst modules = Object.create(null);\n${[...modules.values()].join("\n")}\nmodules[${JSON.stringify(bridgeEntry)}].startBridge();\n})();\n`;
modules.clear();
const workerEntry = await bundle(join(root, "packaging/edge/update-worker.js"));
const worker = `(() => {\n"use strict";\nconst modules = Object.create(null);\n${[...modules.values()].join("\n")}\nmodules[${JSON.stringify(workerEntry)}].startUpdates();\n})();\n`;
const manifest = JSON.parse(await source("packaging/edge/manifest.json"));
manifest.version = version;
const userscript = `// ==UserScript==
// @name         IrisRail
// @namespace    io.github.dechaosong.irisrail
// @version      ${version}
// @description  T3 Code 会话导轨与输入框仪表条
${manifest.host_permissions.map(pattern => `// @match        ${pattern}`).join("\n")}
// @grant        none
// @noframes
// @run-at       document-idle
// ==/UserScript==
${runtime}`;
// Scriptable imports one standalone file. Keep its layout in sync with the desktop preview.
const widgetLayout = (await source("src/runtime/widget-layout.js")).replace(/^export /gm, "");
const scriptable = (await source("src/scriptable/phone.js")).replace("// __WIDGET_LAYOUT__", () => widgetLayout);
await mkdir(join(root,"packaging/scriptable"),{recursive:true});
await mkdir(edge, { recursive: true });
await Promise.all([
  writeFile(join(root, "packaging/scriptable/IrisRail.js"), scriptable),
  writeFile(join(dist, "ui-runtime.js"), runtime),
  writeFile(join(edge, "ui-runtime.js"), runtime),
  writeFile(join(dist, "irisrail.user.js"), userscript),
  writeFile(join(edge, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n"),
  writeFile(join(edge, "navigation-bridge.js"), bridge),
  writeFile(join(edge, "update-worker.js"), worker),
  ...(await readdir(join(root, "packaging/edge"))).filter(name => !["manifest.json", "navigation-bridge.js", "update-worker.js"].includes(name))
    .map(name => copyFile(join(root, "packaging/edge", name), join(edge, name)))
]);
console.log(`IrisRail ${version} · desktop / Edge MV3 / userscript`);
