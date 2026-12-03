// Executed by the macOS JavaScript for Automation runtime.
ObjC.import("AppKit");

function enableDialog(language, appearance) {
  const app = $.NSApplication.sharedApplication;
  if (appearance === "dark" || appearance === "light") {
    app.appearance = $.NSAppearance.appearanceNamed(appearance === "dark" ? $.NSAppearanceNameDarkAqua : $.NSAppearanceNameAqua);
  }
  const effectiveLanguage = language === "auto" ? ObjC.unwrap($.NSLocale.preferredLanguages.firstObject) : language;
  const zh = /^zh/i.test(effectiveLanguage);
  const alert = $.NSAlert.alloc.init;
  alert.icon = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription("sidebar.left", "IrisRail");
  alert.messageText = zh ? "重新打开 T3 以启用 IrisRail？" : "Reopen T3 to enable IrisRail?";
  alert.informativeText = zh ? "IrisRail 需要通过本机调试端口连接 T3。请先保存工作，再重新打开。" :
    "IrisRail connects to T3 through a local debugging port. Save your work before reopening.";
  const reopen = alert.addButtonWithTitle(zh ? "重新打开 T3" : "Reopen T3");
  const cancel = alert.addButtonWithTitle(zh ? "取消" : "Cancel");
  reopen.keyEquivalent = "";
  cancel.keyEquivalent = "\u001b";
  return alert;
}

function run(args) {
  const alert = enableDialog(args[0], args[1]);
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
  return alert.runModal === $.NSAlertFirstButtonReturn ? "reopen" : "cancel";
}
