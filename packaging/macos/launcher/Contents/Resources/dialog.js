// Executed by the macOS JavaScript for Automation runtime.
ObjC.import("AppKit");

function nativeAlert(language, appearance) {
  const app = $.NSApplication.sharedApplication;
  app.appearance = appearance === "system" ? $() :
    $.NSAppearance.appearanceNamed(appearance === "dark" ? $.NSAppearanceNameDarkAqua : $.NSAppearanceNameAqua);
  const effectiveLanguage = language === "auto" ? ObjC.unwrap($.NSLocale.preferredLanguages.firstObject) : language;
  const zh = /^zh/i.test(effectiveLanguage);
  const alert = $.NSAlert.alloc.init;
  return { alert, zh };
}

function enableDialog(language, appearance) {
  const { alert, zh } = nativeAlert(language, appearance);
  alert.messageText = zh ? "重新打开 T3 以启用 IrisRail？" : "Reopen T3 to enable IrisRail?";
  alert.informativeText = zh ? "请先保存工作。选「稍后」可继续使用当前窗口，之后可在聚焦搜索中打开 IrisRail。" :
    "Save your work before reopening. Choose Later to keep using this window. You can open IrisRail from Spotlight at any time.";
  const later = alert.addButtonWithTitle(zh ? "稍后" : "Later");
  const reopen = alert.addButtonWithTitle(zh ? "重新打开 T3" : "Reopen T3");
  reopen.keyEquivalent = "";
  later.keyEquivalent = "\u001b";
  return alert;
}

function unavailableDialog(settingsFile) {
  const saved = $.NSString.stringWithContentsOfFileEncodingError(settingsFile, $.NSUTF8StringEncoding, null);
  let settings = {};
  if (!saved.isNil()) {
    try { settings = JSON.parse(ObjC.unwrap(saved)) || {}; } catch {}
  }
  const { alert, zh } = nativeAlert(settings.language || "auto", settings.appearance || "system");
  alert.messageText = zh ? "暂时无法打开 IrisRail" : "IrisRail couldn’t open";
  alert.informativeText = zh ? "请在原安装目录运行 node bin/irisrail.mjs enable，然后再试一次。" :
    "Run node bin/irisrail.mjs enable in the original installation folder, then try again.";
  alert.addButtonWithTitle(zh ? "好" : "OK");
  return alert;
}

function run(args) {
  const alert = args[0] === "unavailable" ? unavailableDialog(args[1]) : enableDialog(args[0], args[1]);
  alert.icon = $.NSImage.alloc.initWithContentsOfFile(args[2]);
  if (args[3] && $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== Number(args[3])) return "background";
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
  return alert.runModal === $.NSAlertSecondButtonReturn ? "reopen" : "cancel";
}
