"use strict";
// Font coverage check: does a TTF/OTF/TTC shipped with the game contain the
// glyphs Vietnamese needs? Reads only the sfnt table directory + cmap table.
// Missing glyphs are the #1 reason translated text shows boxes (□) in game.
const fs = require("fs");
const path = require("path");
const os = require("os");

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

const cov = has => { const missing = VI_CHARS.filter(c => !has(c.codePointAt(0))); return { covered: VI_CHARS.length - missing.length, total: VI_CHARS.length, missing }; };
/** Vietnamese coverage of a codepoint list (e.g. a TMP character table). */
function coverageFromCodepoints(cps) { const set = new Set(cps || []); return cov(cp => set.has(cp)); }
/** Vietnamese coverage of an in-memory TTF/OTF/TTC buffer. */
function coverageFromTtf(buf) { const cm = readCmap(buf); return cov(cp => cm.has(cp)); }

/** Classify python scan records. Embedded temp TTFs are read then unlinked. */
function classifyPackedFonts(records) {
  const rep = (source, kind, c) => ({ source, kind, verifiable: true, ok: c.covered === c.total, covered: c.covered, total: c.total, missing_sample: c.missing.slice(0, 12).join("") });
  return (records || []).map(r => {
    try {
      if (r.kind === "embedded") {
        let buf; try { buf = fs.readFileSync(r.ttf_file); } finally { try { fs.unlinkSync(r.ttf_file); } catch (e) {} }
        return rep(r.source, r.kind, coverageFromTtf(buf));
      }
      if (r.kind === "tmp") {
        if (!r.codepoints || !r.codepoints.length) return { source: r.source, kind: r.kind, verifiable: false, note: r.note || "TMP character table empty/unreadable offline" };
        return rep(r.source, r.kind, coverageFromCodepoints(r.codepoints));
      }
      if (r.kind === "dynamic") return { source: r.source, kind: r.kind, verifiable: false, note: "dynamic OS font" + (r.os_font ? " (" + r.os_font + ")" : "") + ": glyphs come from the system" };
      return { source: r.source, kind: r.kind, verifiable: false, note: "bitmap/unknown font" };
    } catch (e) { return { source: r.source, kind: r.kind, verifiable: false, note: "unreadable: " + e.message }; }
  });
}

function findPython() {
  const { spawnSync } = require("child_process");
  const cands = process.env.NA_HOOK_PYTHON ? [[process.env.NA_HOOK_PYTHON]] : (process.platform === "win32" ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]]);
  for (const c of cands) { const r = spawnSync(c[0], c.slice(1).concat(["-c", "import sys;print(sys.version_info[0])"]), { encoding: "utf8" }); if (r.status === 0 && /3/.test(r.stdout)) return c; }
  return null;
}

const packedCache = new Map();
/** Fonts packed in Unity assets (UnityPy, offline). Returns an array of classified fonts with a `.notes`
 *  array (python/UnityPy missing, scan errors). Never throws. Cached per game root; refresh:true rescans. */
function checkPackedFonts(root, { refresh = false } = {}) {
  const key = process.platform === "win32" ? path.resolve(root).toLowerCase() : path.resolve(root);
  if (!refresh && packedCache.has(key)) return packedCache.get(key);
  const done = (list, notes, cache = true) => { list.notes = notes; if (cache) packedCache.set(key, list); return list; };
  const { spawnSync } = require("child_process");
  const py = findPython();
  if (!py) return done([], ["packed fonts skipped: Python 3 not found (set NA_HOOK_PYTHON; pip install UnityPy)"], false);
  let tmp;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nahook-fonts-"));
    const outJson = path.join(tmp, "fonts.json");
    const r = spawnSync(py[0], py.slice(1).concat([path.join(__dirname, "..", "py", "unity_extract.py"), root, outJson, "--fonts", "--out-dir", path.join(tmp, "ttf")]), { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 600000 });
    if (r.error) return done([], ["packed font scan failed: " + (r.error.code === "ETIMEDOUT" ? "timed out after 10 min" : r.error.message)], false);
    if (r.status === 3) return done([], ["packed fonts skipped: UnityPy not installed (" + py.join(" ") + " -m pip install UnityPy)"], false);
    if (r.status === 4) return done([], []);
    if (r.status !== 0) return done([], ["packed font scan failed: " + (r.stderr || r.stdout || "").trim().slice(0, 300)], false);
    const res = JSON.parse(fs.readFileSync(outJson, "utf8"));
    const list = classifyPackedFonts(res.fonts);
    return done(list, res.errors && res.errors.length ? [res.errors.length + " font object(s) unreadable"] : []);
  } catch (e) { return done([], ["packed font scan failed: " + e.message], false); }
  finally { if (tmp) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {} }
}

const FONT_ADVICE = [
  "Loose font files can be replaced by a font with full Vietnamese coverage (e.g. Noto Sans/Serif, Be Vietnam Pro, Roboto) under the SAME file name; keep a backup.",
  "No loose fonts usually means fonts are inside engine assets: Unity -> XUnity.AutoTranslator OverrideFont / TMP font asset; Unreal -> font assets in the .pak; Godot -> FontFile in the .pck; RPG Maker -> fonts/ + gamefont.css / System.json.",
  "Runtime override (Unity): pass a font name/path (`font` in translate_inject, `--font` in the CLI) to force a Vietnamese-capable font onto UGUI/TextMeshPro text without editing game files.",
  "Bitmap fonts (.fnt + .png atlases) cannot gain glyphs by swapping files; the atlas must be regenerated.",
];

module.exports = { checkFont, checkFonts, readCmap, coverageFromCodepoints, coverageFromTtf, classifyPackedFonts, checkPackedFonts, findPython, VI_CHARS, FONT_ADVICE };
