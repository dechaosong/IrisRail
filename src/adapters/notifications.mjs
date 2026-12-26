import { navigateChecked } from "./navigation.js";
import { splitKey } from "./selectors.js";

const permissionEvent = "irisrail:notification-permission:v1";
const permissionResult = "irisrail:notification-permission-result:v1";
const deliveryEvent = "irisrail:notify:v1";

export async function notificationPermission(page) {
  const Notification = page.Notification;
  if (!Notification) return "unavailable";
  return Notification.permission === "default" ? Notification.requestPermission() : Notification.permission;
}

export function requestNotificationPermission(page, report, signal) {
  const doc = page.document, result = event => {
    if (["default", "granted", "denied", "unavailable"].includes(event.detail)) report(event.detail);
  };
  doc.addEventListener(permissionResult, result, { once: true, signal });
  if (doc.dispatchEvent(new page.Event(permissionEvent, { cancelable: true }))) {
    doc.removeEventListener(permissionResult, result);
    void notificationPermission(page).then(report, () => report("unavailable"));
  }
}

export function showNotification(page, { key, title, body }, onError, reveal) {
  if (!splitKey(key) || page.Notification?.permission !== "granted") return;
  const item = new page.Notification(title, { body, tag: `irisrail:${key}`, silent: false });
  item.addEventListener("click", () => {
    item.close();
    page.focus();
    if (reveal) void Promise.resolve().then(reveal).catch(onError);
    void navigateChecked(key, page).catch(onError);
  });
}

export function hostHandlesAlert(mode, quietCompletion = false) {
  return mode === "notifications" || mode === "notifications-and-sound" || (mode === "sound" && quietCompletion);
}

export function deliverNotification(page, value, onError) {
  const event = new page.CustomEvent(deliveryEvent, { detail: JSON.stringify(value), cancelable: true });
  if (!page.document.dispatchEvent(event)) return;
  // The isolated desktop runtime cannot read T3 preferences without its bridge.
  if (page.location.protocol === "t3code:" && value.hostAlert) return;
  showNotification(page, value, onError);
}

export function bindNotifications(page, signal, reveal, readSettings) {
  const doc = page.document;
  doc.addEventListener(permissionEvent, event => {
    event.preventDefault();
    const reply = detail => {
      if (!signal.aborted) doc.dispatchEvent(new page.CustomEvent(permissionResult, { detail }));
    };
    void notificationPermission(page).then(reply, () => reply("unavailable"));
  }, { signal });
  doc.addEventListener(deliveryEvent, async event => {
    event.preventDefault();
    const unavailable = () => doc.dispatchEvent(new page.Event("irisrail:notification-error:v1"));
    try {
      const value = JSON.parse(event.detail);
      if (typeof value?.title !== "string" || typeof value.body !== "string") return;
      // Electron stores settings outside localStorage. Read them only for new
      // background events that T3 can deliver. Keep the settings in this world.
      if (value.hostAlert && readSettings) {
        let settings;
        try { settings = await readSettings(); }
        catch { return; }
        const quiet = value.hostAlert === "completion" && settings?.notificationsOnlyWhenNeeded === true;
        if (signal.aborted || (!doc.hidden && doc.hasFocus()) || hostHandlesAlert(settings?.notificationMode, quiet)) return;
      }
      showNotification(page, value, unavailable, reveal);
    } catch { unavailable(); }
  }, { signal });
}
