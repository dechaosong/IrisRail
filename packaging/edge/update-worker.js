import { createReleaseTracker } from "../../src/adapters/plugin-releases.mjs";

export function startUpdates() {
  const key = "irisrail.pluginUpdates.v1";
  let ready;
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== key) return;
    ready ??= chrome.storage.local.get(key).then(data => createReleaseTracker({ saved: data[key], save: state => chrome.storage.local.set({ [key]: state }) }));
    ready.then(tracker => message.action === "status" ? tracker.status() : tracker.act(message))
      .then(value => reply({ value }), () => reply({ error: true }));
    return true;
  });
}
