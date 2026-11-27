const kinds = new Set(["session", "weekly", "monthly", "other"]);
export const quotaLimit = 1048576;

function record(value, fields, path) {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new TypeError(`${path} 包含未知字段或类型错误`);
  }
}

function text(value, path) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${path} 需要非空字符串`);
  return value.trim();
}

function array(value, path) {
  if (!Array.isArray(value)) throw new TypeError(`${path} 需要数组`);
  return value;
}

export function validReset(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

function windowData(value, path) {
  record(value, ["id", "label", "kind", "usedPercent", "resetsAt"], path);
  const { kind, usedPercent, resetsAt } = value;
  if (!kinds.has(kind)) throw new TypeError(`${path}.kind 无效`);
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) throw new TypeError(`${path}.usedPercent 超出范围`);
  if (Object.hasOwn(value, "resetsAt") && !validReset(resetsAt)) throw new TypeError(`${path}.resetsAt 需要 UTC ISO-8601 时间`);
  return { id: text(value.id, `${path}.id`), label: text(value.label, `${path}.label`), kind, usedPercent, ...(resetsAt ? { resetsAt } : {}) };
}

export function validateQuota(value) {
  record(value, ["version", "accounts"], "quota");
  if (value.version !== 1) throw new TypeError("quota.version 必须是数值 1");
  const accounts = array(value.accounts, "accounts").map((account, index) => {
    const path = `accounts[${index}]`;
    record(account, ["id", "label", "providerInstanceId", "windows"], path);
    const { providerInstanceId } = account;
    if (Object.hasOwn(account, "providerInstanceId") &&
        (typeof providerInstanceId !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(providerInstanceId))) {
      throw new TypeError(`${path}.providerInstanceId 无效`);
    }
    return {
      id: text(account.id, `${path}.id`), label: text(account.label, `${path}.label`),
      ...(providerInstanceId ? { providerInstanceId } : {}),
      windows: array(account.windows, `${path}.windows`).map((item, position) => windowData(item, `${path}.windows[${position}]`))
    };
  });
  return { version: 1, accounts };
}
