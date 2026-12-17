"use strict";
// Minimal TrueType file with only a cmap (format 12) for coverage checks. Not renderable.
const { VI_CHARS } = require("../../src/core/fonts");

function makeTtf(codepoints) {
  const cps = [...new Set(codepoints)].sort((a, b) => a - b);
  const sub = Buffer.alloc(16 + cps.length * 12);
  sub.writeUInt16BE(12, 0);
  sub.writeUInt32BE(sub.length, 4);
  sub.writeUInt32BE(cps.length, 12);
  cps.forEach((cp, i) => { sub.writeUInt32BE(cp, 16 + i * 12); sub.writeUInt32BE(cp, 20 + i * 12); sub.writeUInt32BE(i + 1, 24 + i * 12); });
  const cmap = Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 3, 0, 10, 0, 0, 0, 12]), sub]);
  const head = Buffer.alloc(28);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt16BE(1, 4);
  head.write("cmap", 12, "latin1");
  head.writeUInt32BE(28, 20);
  head.writeUInt32BE(cmap.length, 24);
  return Buffer.concat([head, cmap]);
}

const ASCII = Array.from({ length: 95 }, (_, i) => 32 + i);
/** A font covering ASCII plus every Vietnamese letter. */
const vietnameseTtf = () => makeTtf(ASCII.concat(VI_CHARS.map(ch => ch.codePointAt(0))));
/** A font covering ASCII only. */
const latinTtf = () => makeTtf(ASCII);

module.exports = { makeTtf, vietnameseTtf, latinTtf };
