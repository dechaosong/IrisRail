// A blank name restores the provider's numbered label. Never derive this
// value from a provider's display name, login or workspace metadata.
export function validAccountAlias(name, widget) {
  return typeof name === "string" && name === name.trim() && [...name].length <= 16 &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(name) &&
    (!widget || !/[@＠/\\]/.test(name));
}
