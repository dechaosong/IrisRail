import { readFile, writeFile, mkdir, copyFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist"), edge = join(dist, "edge-mv3");
const source = name => readFile(join(root, name), "utf8");
const { version } = JSON.parse(await source("package.json"));
const css = await source("src/runtime/runtime.css");
const modules = new Map();
const imports = /^import \{ ([\w, ]+) \} from "(\.[^"]+)";$/gm;
const declarations = /^export ((?:async )?function|const|class) (\w+)/gm;

async function bundle(path) {
  const id = relative(root, path);
  if (modules.has(id)) return id;
  let body = await readFile(path, "utf8");
  const dependencies = [...body.matchAll(imports)];
  for (const match of dependencies) {
    const dependency = await bundle(resolve(dirname(path), match[2]));
    body = body.replace(match[0], () => `const { ${match[1]} } = modules[${JSON.stringify(dependency)}];`);
  }
  const names = [...body.matchAll(declarations)].map(match => match[2]);
  body = body.replace(declarations, "$1 $2").replace('"__IRISRAIL_CSS__"', () => JSON.stringify(css));
  if (/^(?:import|export)\s/m.test(body)) throw new Error(`无法打包 ${id} 中的模块语法`);
  modules.set(id, `modules[${JSON.stringify(id)}] = (() => {\n${body}\nreturn { ${names.join(", ")} };\n})();`);
  return id;
}

const entry = await bundle(join(root, "src/runtime/index.js"));
const runtime = `(() => {\n"use strict";\nconst modules = Object.create(null);\n${[...modules.values()].join("\n")}\nmodules[${JSON.stringify(entry)}].boot();\n})();\n`;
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
const themeCss = await source("packaging/theme.css");
if (themeCss.length >= 100000) throw new Error("主题 CSS 超过 T3 上限");
const theme = { version: 1, name: "IrisRail", appearance: "dark", canvas: "#192530", accent: "#78c4cf", css: themeCss };
await mkdir(edge, { recursive: true });
await Promise.all([
  writeFile(join(dist, "ui-runtime.js"), runtime),
  writeFile(join(edge, "ui-runtime.js"), runtime),
  writeFile(join(dist, "irisrail.user.js"), userscript),
  writeFile(join(dist, "irisrail.json"), JSON.stringify(theme, null, 2) + "\n"),
  writeFile(join(edge, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n"),
  ...(await readdir(join(root, "packaging/edge"))).filter(name => name !== "manifest.json")
    .map(name => copyFile(join(root, "packaging/edge", name), join(edge, name)))
]);
console.log(`IrisRail ${version} · ${modules.size} 个运行时模块 · desktop / Edge MV3 / userscript / theme`);
