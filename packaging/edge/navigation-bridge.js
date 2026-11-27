(() => {
  if (self !== top || self.opener) return;
  const key = Symbol.for("irisrail.navigation.v2");
  if (globalThis[key]) return;
  globalThis[key] = true;
  document.addEventListener("irisrail:navigate:v1", event => {
    if (!document.querySelector("body > #irisrail-root") || !self.__TSR_ROUTER__?.navigate) return;
    let ref;
    try { ref = JSON.parse(event.detail); } catch { return; }
    if (!ref || ![ref.environmentId, ref.threadId].every(value => typeof value === "string" && value.length > 0)) return;
    event.preventDefault();
    void self.__TSR_ROUTER__.navigate({
      to: "/$environmentId/$threadId", params: { environmentId: ref.environmentId, threadId: ref.threadId }
    });
  });
})();
