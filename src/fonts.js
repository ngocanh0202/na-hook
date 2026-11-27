"use strict";
// Font coverage check: does a TTF/OTF/TTC shipped with the game contain the
// glyphs Vietnamese needs? Reads only the sfnt table directory + cmap table.
// Missing glyphs are the #1 reason translated text shows boxes (□) in game.
const fs = require("fs");
const path = require("path");

// All Vietnamese letters with diacritics, lower + upper case (134 chars).
const VI_LOWER = "àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ";
const VI_CHARS = Array.from(VI_LOWER + VI_LOWER.toUpperCase());

/** Parse the cmap of an sfnt buffer. Returns { has(cp) } or throws. */
function readCmap(buf, fontIndex = 0) {
  let base = 0;
  const tag = buf.toString("latin1", 0, 4);
  if (tag === "ttcf") {
    const n = buf.readUInt32BE(8);
    if (fontIndex >= n) throw new Error("font index out of range");
    base = buf.readUInt32BE(12 + fontIndex * 4);
  }
  const numTables = buf.readUInt16BE(base + 4);
  let cmapOff = -1;
  for (let i = 0; i < numTables; i++) {
    const r = base + 12 + i * 16;
    if (buf.toString("latin1", r, r + 4) === "cmap") { cmapOff = buf.readUInt32BE(r + 8); break; }
  }
  if (cmapOff < 0) throw new Error("no cmap table");
  const nSub = buf.readUInt16BE(cmapOff + 2);
  const subs = [];
  for (let i = 0; i < nSub; i++) {
    const r = cmapOff + 4 + i * 8;
    const plat = buf.readUInt16BE(r), enc = buf.readUInt16BE(r + 2), off = cmapOff + buf.readUInt32BE(r + 4);
    subs.push({ plat, enc, off, format: buf.readUInt16BE(off) });
  }
  // Prefer full-Unicode format 12, then BMP format 4 (Windows or Unicode platform).
  const pick = subs.find(s => s.format === 12 && (s.plat === 3 || s.plat === 0)) ||
               subs.find(s => s.format === 4 && ((s.plat === 3 && (s.enc === 1 || s.enc === 10)) || s.plat === 0));
  if (!pick) throw new Error("no Unicode cmap subtable (formats: " + subs.map(s => s.format).join(",") + ")");
  const o = pick.off;
  if (pick.format === 12) {
    const n = buf.readUInt32BE(o + 12), groups = [];
    for (let i = 0; i < n; i++) { const g = o + 16 + i * 12; groups.push([buf.readUInt32BE(g), buf.readUInt32BE(g + 4), buf.readUInt32BE(g + 8)]); }
    return { format: 12, has: cp => groups.some(([s, e, gid]) => cp >= s && cp <= e && !(gid === 0 && cp === s)) };
  }
  const segX2 = buf.readUInt16BE(o + 6), seg = segX2 / 2;
  const endO = o + 14, startO = endO + segX2 + 2, deltaO = startO + segX2, rangeO = deltaO + segX2;
  return { format: 4, has: cp => {
    if (cp > 0xFFFF) return false;
    for (let i = 0; i < seg; i++) {
      const end = buf.readUInt16BE(endO + i * 2);
      if (cp > end) continue;
      const start = buf.readUInt16BE(startO + i * 2);
      if (cp < start) return false;
      const delta = buf.readInt16BE(deltaO + i * 2), ro = buf.readUInt16BE(rangeO + i * 2);
      let gid;
      if (ro === 0) gid = (cp + delta) & 0xFFFF;
      else {
        const gAddr = rangeO + i * 2 + ro + (cp - start) * 2;
        gid = buf.readUInt16BE(gAddr); if (gid) gid = (gid + delta) & 0xFFFF;
      }
      return gid !== 0;
    }
    return false;
  } };
}

/** Vietnamese coverage of one font file. */
function checkFont(file) {
  const buf = fs.readFileSync(file);
  const cmap = readCmap(buf);
  const missing = VI_CHARS.filter(ch => !cmap.has(ch.codePointAt(0)));
  const ascii = Array.from("AaZz09").every(ch => cmap.has(ch.codePointAt(0)));
  return { covered: VI_CHARS.length - missing.length, total: VI_CHARS.length, missing, ascii };
}

/** Find and check fonts under root. Returns [{file, ok, covered, total, missing_sample, error?}]. */
function checkFonts(root, maxDepth = 6) {
  const out = [];
  (function walk(dp, d) {
    let es; try { es = fs.readdirSync(dp, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of es) {
      const full = path.join(dp, ent.name);
      if (ent.isDirectory()) { if (d < maxDepth) walk(full, d + 1); continue; }
      if (!/\.(ttf|otf|ttc)$/i.test(ent.name)) continue;
      const rel = path.relative(root, full);
      try {
        const r = checkFont(full);
        out.push({ file: rel, ok: r.covered === r.total, covered: r.covered, total: r.total, missing_sample: r.missing.slice(0, 12).join("") });
      } catch (e) { out.push({ file: rel, ok: false, error: e.message }); }
    }
  })(root, 0);
  return out;
}

const FONT_ADVICE = [
  "Loose font files can be replaced by a font with full Vietnamese coverage (e.g. Noto Sans/Serif, Be Vietnam Pro, Roboto) under the SAME file name; keep a backup.",
  "No loose fonts usually means fonts are inside engine assets: Unity -> XUnity.AutoTranslator OverrideFont / TMP font asset; Unreal -> font assets in the .pak; Godot -> FontFile in the .pck; RPG Maker -> fonts/ + gamefont.css / System.json.",
  "Bitmap fonts (.fnt + .png atlases) cannot gain glyphs by swapping files; the atlas must be regenerated.",
];

module.exports = { checkFont, checkFonts, readCmap, VI_CHARS, FONT_ADVICE };
