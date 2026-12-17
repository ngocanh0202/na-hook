"use strict";
// Unreal Engine localization resource (.locres) reader / writer.
// Layout follows FTextLocalizationResource::LoadFromArchive / SaveToArchive:
//   [magic FGuid 7574140E-FC034A67-9D90154A-1B7F37C3][uint8 version]   (absent in Legacy)
//   version >= 1 (Compact):         int64 offset of the localized string array
//   version >= 2 (Optimized_CRC32): uint32 total entry count
//   uint32 namespace count, per namespace:
//     [uint32 namespace hash (v>=2)] FString namespace, uint32 key count, per key:
//       [uint32 key hash (v>=2)] FString key, uint32 source string hash,
//       v>=1: int32 index into the string array   | legacy: FString localized text
//   string array (v>=1): int32 count, FString text [+ int32 ref count (v>=2)]
// Hashes are copied through unchanged on write (only localized strings change),
// so no CRC/CityHash implementation is needed.
const fs = require("fs");

const MAGIC = Buffer.from("0E147475674A03FC4A15909DC3377F1B", "hex");
const VERSION_NAMES = ["Legacy", "Compact", "Optimized_CRC32", "Optimized_CityHash64_UTF16"];

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  u8() { return this.b[this.o++]; }
  u32() { const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  i32() { const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  i64() { const v = this.b.readBigInt64LE(this.o); this.o += 8; return Number(v); }
  fstring() {
    const n = this.i32();
    if (n === 0) return "";
    if (n > 0) {   // ANSI/latin1, includes terminator
      if (this.o + n > this.b.length) throw new Error("FString out of range at " + this.o);
      const s = this.b.toString("latin1", this.o, this.o + n - 1); this.o += n; return s;
    }
    const len = -n;  // UTF-16 code units, includes terminator
    if (this.o + len * 2 > this.b.length) throw new Error("FString out of range at " + this.o);
    const s = this.b.toString("utf16le", this.o, this.o + (len - 1) * 2); this.o += len * 2; return s;
  }
}

/** Parse a .locres buffer. Returns { version, versionName, entries:[{namespace,key,text,sourceHash,nsHash,keyHash}] }. */
function parseLocres(buf) {
  const r = new Reader(buf);
  let version = 0;
  if (buf.length >= 17 && buf.subarray(0, 16).equals(MAGIC)) { r.o = 16; version = r.u8(); }
  if (version > 3) throw new Error("unsupported .locres version " + version);
  let strings = null;
  if (version >= 1) {
    const off = r.i64();
    if (off >= 0) {
      const save = r.o; r.o = off;
      const n = r.i32(); strings = [];
      for (let i = 0; i < n; i++) { const t = r.fstring(); if (version >= 2) r.i32(); strings.push(t); }
      r.o = save;
    }
  }
  if (version >= 2) r.u32();   // entry count (recomputed on write)
  const entries = [];
  const nsCount = r.u32();
  for (let i = 0; i < nsCount; i++) {
    const nsHash = version >= 2 ? r.u32() : null;
    const ns = r.fstring();
    const keyCount = r.u32();
    for (let j = 0; j < keyCount; j++) {
      const keyHash = version >= 2 ? r.u32() : null;
      const key = r.fstring();
      const sourceHash = r.u32();
      let text;
      if (version >= 1) { const idx = r.i32(); text = strings && idx >= 0 && idx < strings.length ? strings[idx] : ""; }
      else text = r.fstring();
      entries.push({ namespace: ns, key, text, sourceHash, nsHash, keyHash });
    }
  }
  return { version, versionName: VERSION_NAMES[version], entries };
}

function writeFString(parts, s) {
  if (!s) { const b = Buffer.alloc(4); parts.push(b); return; }
  if (/^[\x00-\x7f]*$/.test(s)) {
    const b = Buffer.alloc(4 + s.length + 1); b.writeInt32LE(s.length + 1, 0); b.write(s, 4, "latin1"); parts.push(b);
  } else {
    const b = Buffer.alloc(4 + (s.length + 1) * 2); b.writeInt32LE(-(s.length + 1), 0); b.write(s, 4, "utf16le"); parts.push(b);
  }
}
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return b; };

/** Serialize { version, entries } back to a .locres buffer (same version as read). */
function buildLocres(res) {
  const v = res.version || 0;
  const parts = [];
  let offsetPos = -1;
  if (v >= 1) { parts.push(MAGIC, Buffer.from([v])); offsetPos = parts.length; parts.push(Buffer.alloc(8)); }
  if (v >= 2) parts.push(u32(res.entries.length));
  // group by namespace, keeping first-seen order
  const order = [], byNs = new Map();
  for (const e of res.entries) { if (!byNs.has(e.namespace)) { byNs.set(e.namespace, []); order.push(e.namespace); } byNs.get(e.namespace).push(e); }
  const strIndex = new Map(), strings = [], refs = [];
  parts.push(u32(order.length));
  for (const ns of order) {
    const list = byNs.get(ns);
    if (v >= 2) parts.push(u32(list[0].nsHash || 0));
    writeFString(parts, ns);
    parts.push(u32(list.length));
    for (const e of list) {
      if (v >= 2) parts.push(u32(e.keyHash || 0));
      writeFString(parts, e.key);
      parts.push(u32(e.sourceHash || 0));
      if (v >= 1) {
        let idx = strIndex.get(e.text);
        if (idx === undefined) { idx = strings.length; strIndex.set(e.text, idx); strings.push(e.text); refs.push(0); }
        refs[idx]++;
        parts.push(i32(idx));
      } else writeFString(parts, e.text);
    }
  }
  if (v >= 1) {
    const off = parts.reduce((n, b) => n + b.length, 0);
    const ob = Buffer.alloc(8); ob.writeBigInt64LE(BigInt(off), 0); parts[offsetPos] = ob;
    parts.push(i32(strings.length));
    strings.forEach((s, i) => { writeFString(parts, s); if (v >= 2) parts.push(i32(refs[i])); });
  }
  return Buffer.concat(parts);
}

function readLocres(file) { return parseLocres(fs.readFileSync(file)); }
function writeLocres(file, res) { fs.writeFileSync(file, buildLocres(res)); }

module.exports = { parseLocres, buildLocres, readLocres, writeLocres, MAGIC, VERSION_NAMES };
