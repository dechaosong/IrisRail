const count = n => Number.isSafeInteger(n) && n >= 0;

// Read the protobuf fields used by the native SQLite format. Length-delimited
// fields are slices: prompt bodies, tool arguments and headers are never decoded.
export function varint(bytes, cursor) {
  let n = 0;
  for (let i = 0; i < 10 && cursor.pos < bytes.length; i++) {
    const b = bytes[cursor.pos++];
    n += (b & 127) * 2 ** (7 * i);
    if (b < 128) return n;
  }
  throw Error("Invalid Antigravity record");
}

export function fields(bytes) {
  const out = new Map(), cursor = { pos:0 };
  while (cursor.pos < bytes.length) {
    const tag = varint(bytes, cursor), id = Math.floor(tag / 8), wire = tag % 8;
    if (!id || id > 0x1fffffff) throw Error("Invalid Antigravity field");
    let value;
    if (wire === 0) value = varint(bytes, cursor);
    else {
      const size = wire === 2 ? varint(bytes, cursor) : wire === 5 ? 4 : wire === 1 ? 8 : -1;
      if (size < 0 || size > bytes.length - cursor.pos) throw Error("Invalid Antigravity field length");
      value = bytes.subarray(cursor.pos, cursor.pos + size);
      cursor.pos += size;
    }
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(value);
  }
  return out;
}

function one(message, id) {
  const values = message.get(id);
  if (values?.length > 1) throw Error("Ambiguous Antigravity field");
  return values?.[0];
}

export function number(message, id, missing = 0) {
  const value = one(message, id);
  if (value === undefined) return missing;
  if (!count(value)) throw Error("Invalid Antigravity count");
  return value;
}

export function sub(message, id) {
  const bytes = one(message, id);
  if (bytes === undefined) return new Map();
  if (!(bytes instanceof Uint8Array)) throw Error("Invalid Antigravity message");
  return fields(bytes);
}

export function text(message, id) {
  const bytes = one(message, id);
  return bytes instanceof Uint8Array && bytes.length <= 512 ? bytes.toString("utf8") : undefined;
}
