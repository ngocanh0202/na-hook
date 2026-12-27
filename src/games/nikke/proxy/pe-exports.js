"use strict";
/** Named exports of a PE file: [{name, ordinal}]. */
function peExports(data) {
  const pe = data.readUInt32LE(0x3c);
  if (data.toString("latin1", 0, 2) !== "MZ" || data.toString("latin1", pe, pe + 4) !== "PE\0\0") throw new Error("not a PE file");
  const optional = pe + 24, count = data.readUInt16LE(pe + 6), sections = optional + data.readUInt16LE(pe + 20);
  const directory = optional + (data.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const offset = rva => {
    for (let i = 0; i < count; i++) {
      const at = sections + i * 40, start = data.readUInt32LE(at + 12);
      if (rva >= start && rva < start + Math.max(data.readUInt32LE(at + 8), data.readUInt32LE(at + 16)))
        return rva - start + data.readUInt32LE(at + 20);
    }
    throw new Error("PE address outside every section");
  };
  if (!data.readUInt32LE(directory)) return [];
  const table = offset(data.readUInt32LE(directory));
  const base = data.readUInt32LE(table + 16), named = data.readUInt32LE(table + 24);
  const names = offset(data.readUInt32LE(table + 32)), ordinals = offset(data.readUInt32LE(table + 36));
  return Array.from({ length: named }, (_, i) => {
    const at = offset(data.readUInt32LE(names + i * 4));
    return { name: data.toString("latin1", at, data.indexOf(0, at)), ordinal: base + data.readUInt16LE(ordinals + i * 2) };
  });
}

module.exports = { peExports };
