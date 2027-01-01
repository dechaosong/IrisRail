import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, readlink, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { freshLaunch, foregroundLaunch, promptDock, writeResumeLauncher } from "../src/desktop/macos.mjs";
import { temporary } from "./fixtures.mjs";

const run = promisify(execFile);

test("silent relaunch only applies to a fresh T3 process with a valid start time", () => {
  const start = "Fri Dec  4 14:00:00 2026", id = "701|" + start;
  for (const age of [0, 5999]) assert.equal(freshLaunch(id, Date.parse(start) + age), true);
  for (const age of [-1, 6000, 3600000]) assert.equal(freshLaunch(id, Date.parse(start) + age), false);
  assert.equal(freshLaunch("701|invalid"), false);
});

test("only a recently started, frontmost T3 process can trigger the startup prompt", async t => {
  const started = "Fri Dec  4 14:00:00 2026", identity = "701|" + started, start = Date.parse(started);
  const exec = t.mock.fn(async () => ({ stdout: "701\n" }));
  assert.equal(await foregroundLaunch(identity, { now: start + 5000, exec }), true);
  exec.mock.mockImplementation(async () => ({ stdout: "702\n" }));
  assert.equal(await foregroundLaunch(identity, { now: start + 6000, exec }), false);
  for (const age of [-1000, 30000, 3600000]) assert.equal(await foregroundLaunch(identity, { now: start + age, exec }), false);
  assert.equal(exec.mock.callCount(), 2);
});

test("the installed Finder app opens the stable recovery command across upgrades", { skip: process.platform !== "darwin" }, async t => {
  const dir = await temporary(t), apps = join(dir, "Applications"), state = join(dir, "Application Support", "IrisRail");
  await mkdir(state, { recursive: true });
  await writeResumeLauncher(state, apps);
  const bundle = join(apps, "IrisRail.app"), command = join(state, "Enable IrisRail.command");
  assert.equal(await readlink(join(bundle, "Contents/MacOS/resume")), command);
  assert.match(await readFile(command, "utf8"), /irisrail\.mjs' resume\n$/);
  assert.match((await run("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", join(bundle, "Contents/Info.plist")])).stdout, /io\.github\.dechaosong\.irisrail\.launcher/);
  const displayName = 'ObjC.import("Foundation"); function run(args) { return ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(args[0])); }';
  assert.equal((await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", displayName, bundle])).stdout.trim(), "Iris");
  const icon = (await run("/usr/bin/plutil", ["-extract", "CFBundleIconFile", "raw", join(bundle, "Contents/Info.plist")])).stdout.trim();
  assert.equal((await readFile(join(bundle, "Contents/Resources", icon))).toString("ascii", 0, 4), "icns");
  const first = await stat(bundle);
  await writeResumeLauncher(state, apps);
  assert.equal((await stat(bundle)).ino, first.ino);
  // LaunchServices runs only the fixture command, even if the user has T3 open.
  await writeFile(command + ".next", '#!/bin/sh\ncommand=$(/usr/bin/readlink "$0")\nprintf reopened > "${command%/*}/observed"\n', { mode: 0o700 });
  await rename(command + ".next", command);
  await run("/usr/bin/open", ["-g", "-n", "-W", bundle], { timeout: 10000 });
  assert.equal(await readFile(join(state, "observed"), "utf8"), "reopened");
});

test("the native dialog uses the saved language and appearance and reserves reopening for the explicit button", { skip: process.platform !== "darwin" }, async t => {
  const source = await readFile(new URL("../packaging/macos/launcher/Contents/Resources/dialog.js", import.meta.url), "utf8");
  const settings = join(await temporary(t), "activation.json");
  await writeFile(settings, JSON.stringify({ language: "en", appearance: "dark" }));
  // Inspect the actual AppKit controls offscreen. Never activate a window or run a modal alert.
  const inspect = `
    function run(args) {
      const rows = [], app = $.NSApplication.sharedApplication;
      const themeOf = view => ObjC.unwrap(view.effectiveAppearance.bestMatchFromAppearancesWithNames(
        ["NSAppearanceNameAqua", "NSAppearanceNameDarkAqua"]));
      const systemTheme = themeOf(app);
      const standard = $.NSAlert.alloc.init, standardButton = standard.addButtonWithTitle("OK");
      standard.layout;
      const autoZh = /^zh/i.test(ObjC.unwrap($.NSLocale.preferredLanguages.firstObject));
      for (const language of ["zh", "en", "auto"]) for (const appearance of ["light", "dark", "system"]) {
        const alert = enableDialog(language, appearance);
        alert.layout;
        const later = alert.buttons.objectAtIndex(0), reopen = alert.buttons.objectAtIndex(1);
        rows.push({ language, appearance, autoZh, title: ObjC.unwrap(alert.messageText), later: ObjC.unwrap(later.title),
          reopen: ObjC.unwrap(reopen.title), laterKey: ObjC.unwrap(later.keyEquivalent), reopenKey: ObjC.unwrap(reopen.keyEquivalent),
          defaultReopen: !alert.window.defaultButtonCell.isNil() && alert.window.defaultButtonCell.isEqual(reopen.cell),
          nativeFont: later.font.isEqual(standardButton.font) && reopen.font.isEqual(standardButton.font),
          theme: themeOf(alert.window), system: app.appearance.isNil() });
      }
      const failure = unavailableDialog(args[0]);
      return JSON.stringify({ rows, systemTheme, failure: ObjC.unwrap(failure.messageText), failureTheme: themeOf(failure.window) });
    }`;
  const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", source + "\n" + inspect, settings]);
  const { rows, systemTheme, failure, failureTheme } = JSON.parse(stdout);
  const themes = { light: "NSAppearanceNameAqua", dark: "NSAppearanceNameDarkAqua", system: systemTheme };
  assert.match(failure, /Iris couldn’t open/);
  assert.equal(failureTheme, themes.dark);
  // The real presenter must decline before activation if foreground changed.
  assert.equal(await promptDock({ foregroundPid: "-1" }), null);
  assert.equal(rows.length, 9);
  for (const row of rows) {
    const zh = row.language === "zh" || (row.language === "auto" && row.autoZh);
    assert.match(row.title, zh ? /启用 Iris/ : /enable Iris/);
    assert.deepEqual([row.later, row.reopen], zh ? ["稍后", "重新打开 T3"] : ["Later", "Reopen T3"]);
    assert.deepEqual([row.laterKey, row.reopenKey, row.defaultReopen], ["\u001b", "", false]);
    assert.equal(row.nativeFont, true);
    assert.equal(row.system, row.appearance === "system");
    assert.equal(row.theme, themes[row.appearance]);
  }
});
