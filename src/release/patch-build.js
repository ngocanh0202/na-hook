"use strict";
// Build <project>/release/patch: translated game files that the installer adds or
// replaces (see package-release.js). Rebuilt from scratch on every run; files placed
// by hand in <project>/release/patch-extra are copied in last.
const fs = require("node:fs");
const path = require("node:path");
const { resolveWithin, withProjectLock, writeJsonAtomic } = require("../core/project");
const { readTranslations, reviewSummary, rowId } = require("../core/project-translation");
const { selectRows, sourceReport, ROLLBACK, MAX_IDS } = require("./release-rows");
const { patchRoot, generatedPath, collectPatch, describePatch } = require("./package-release");
const rpgmaker = require("../engines/rpgmaker");
const fonts = require("../core/fonts");
const unreal = require("../engines/unreal");
const renpy = require("../engines/renpy");
const unity = require("../engines/unity");
const adapters = require("../games");

const FONT_EXT = /\.(ttf|otf|woff2?)$/i;

/**
 * Rows of source files split for a release: bySource = Map(path -> [{id, locator, key, value}])
 * holds the rows that ship; held / untranslated are [{source, id, reason?, error?}].
 */
function releaseRows(project, { requireApproved = false } = {}) {
  const data = readTranslations(resolveWithin(project.root, project.outputs.translations));
  const { ship, held, untranslated } = selectRows(data.strings.filter(row => row.source_ref?.path), { requireApproved, strictTags: true });
  const bySource = new Map();
  for (const row of ship) {
    const list = bySource.get(row.source_ref.path) || [];
    list.push({ id: rowId(row), locator: row.source_ref.locator, key: row.key, value: row.value });
    bySource.set(row.source_ref.path, list);
  }
  return {
    bySource,
    held: held.map(item => ({ source: item.row.source_ref.path, id: rowId(item.row), reason: item.reason, ...(item.error ? { error: item.error } : {}) })),
    untranslated: untranslated.map(row => ({ source: row.source_ref.path, id: rowId(row) })),
  };
}

/** Translations that ship, grouped by source file: Map(path -> [{id, locator, key, value}]). */
function approvedBySource(project, options = {}) {
  return releaseRows(project, options).bySource;
}

function writePatchFile(root, relative, data) {
  const target = resolveWithin(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
  return relative;
}

function fontFile(project, font) {
  if (!font) return null;
  const file = resolveWithin(project.root, font);
  if (!FONT_EXT.test(file) || !fs.statSync(file).isFile()) throw new Error("--font must be a .ttf/.otf/.woff/.woff2 file inside the project");
  if (/\.(ttf|otf)$/i.test(file)) {
    let result;
    try { result = fonts.checkFont(file); } catch (error) { throw new Error("--font is not a readable TrueType/OpenType font: " + error.message); }
    if (result.covered < result.total) {
      throw new Error(`--font lacks ${result.total - result.covered} of ${result.total} Vietnamese letters (e.g. ${result.missing.slice(0, 12).join("")}): text would show boxes; pick a font with Vietnamese support`);
    }
  }
  return file;
}

/** Vietnamese coverage of the game's own loose fonts under dir (game-relative), for the build report. */
function gameFonts(project, dir) {
  const root = path.join(project.game_root, dir);
  if (!fs.existsSync(root)) return { fonts: [], advice: null };
  const checked = fonts.checkFonts(root).map(item => ({ ...item, file: path.posix.join(dir, item.file.split(path.sep).join("/")) }));
  const web = fs.readdirSync(root).filter(name => /\.woff2?$/i.test(name)).map(name => ({ file: dir + "/" + name, ok: null, note: "woff: cannot verify offline" }));
  const all = checked.concat(web);
  const bad = all.filter(item => item.ok !== true);
  return { fonts: all, advice: bad.length ? "some game fonts are missing or unverified for Vietnamese: rebuild with --font <a .ttf/.otf with Vietnamese letters>" : null };
}

function buildRpgMaker(project, root, bySource, { font } = {}) {
  const info = rpgmaker.detect(project.game_root);
  if (!info) return null;
  const report = { engine: "RPG Maker " + info.kind, files: [], applied: 0, stale: [], long_messages: [] };
  const docs = new Map();
  for (const [source, rows] of bySource) {
    if (!source.startsWith(info.data + "/")) continue;
    const json = JSON.parse(fs.readFileSync(resolveWithin(project.game_root, source), "utf8").replace(/^﻿/, ""));
    const result = rpgmaker.applyRows(json, rows);
    report.applied += result.applied;
    report.stale.push(...result.stale.map(locator => source + locator));
    report.long_messages.push(...result.long.map(locator => source + locator));
    if (result.applied) docs.set(source, json);
  }
  const fontPath = fontFile(project, font);
  if (fontPath) {
    const name = path.basename(fontPath);
    const fontData = fs.readFileSync(fontPath);
    const shipped = path.join(project.game_root, info.fonts, name);
    // The game already has this exact font: only point the game at it.
    if (!(fs.existsSync(shipped) && fs.readFileSync(shipped).equals(fontData)))
      report.files.push(writePatchFile(root, info.fonts + "/" + name, fontData));
    if (info.kind === "MV") {
      const cssFile = path.join(project.game_root, info.css);
      const original = fs.existsSync(cssFile) ? fs.readFileSync(cssFile, "utf8") : "";
      const css = rpgmaker.fontCss(original, name);
      if (css !== original) report.files.push(writePatchFile(root, info.css, css));
    } else {
      const source = info.data + "/System.json";
      const system = docs.get(source) || JSON.parse(fs.readFileSync(path.join(project.game_root, source), "utf8").replace(/^﻿/, ""));
      if (docs.has(source) || (system.advanced || {}).mainFontFilename !== name) {
        system.advanced = { ...(system.advanced || {}), mainFontFilename: name };
        docs.set(source, system);
      }
    }
    report.font = name;
  } else report.game_fonts = gameFonts(project, info.fonts);
  for (const [source, json] of docs) report.files.push(writePatchFile(root, source, JSON.stringify(json)));
  return report;
}

function buildRenpy(project, root, bySource, { font } = {}) {
  if (!renpy.detect(project.game_root)) return null;
  const rows = [];
  for (const [source, list] of bySource) if (source.startsWith("game/")) rows.push(...list);
  const fontPath = fontFile(project, font);
  if (!rows.length && !fontPath) return { engine: "Ren'Py", files: [], applied: 0 };
  const report = { engine: "Ren'Py", files: [], applied: rows.length, generated: renpy.GENERATED,
    stale_check: "not available at build time: run project_update to detect changed source text" };
  let fontName = null;
  if (fontPath) {
    fontName = "na_hook_vi" + path.extname(fontPath).toLowerCase();
    report.files.push(writePatchFile(root, "game/" + fontName, fs.readFileSync(fontPath)));
    report.font = fontName;
  } else report.game_fonts = gameFonts(project, "game");
  report.files.push(writePatchFile(root, renpy.SCRIPT, renpy.script(rows, fontName)));
  return report;
}

// Unreal: translated .locres packed into one patch pak, installed as <Paks>/~mods/zz_na-hook_P.pak
// (Unreal mounts every pak under Content/Paks; the _P suffix wins over the game's own text).
function buildUnreal(project, root, bySource) {
  const paks = unreal.paksDir(project.game_root);
  if (!paks) return null;
  const extractRoot = path.join(project.root, "unreal", "extract");
  if (!fs.existsSync(extractRoot)) return { engine: "Unreal", files: [], applied: 0, note: "run project_extract first (it unpacks the .locres files)" };
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(project.root, "unreal", "extract.json"), "utf8")); } catch (error) { /* defaults */ }
  const rows = bySource.get("Content/Paks") || [];
  const text = new Map();
  for (const row of rows) text.set(row.key, row.value);
  if (!text.size) return { engine: "Unreal", files: [], applied: 0 };
  const seen = new Set();
  const built = unreal.buildPatch({ workDir: project.root, culture: meta.culture || "en", version: meta.version,
    translate: source => { seen.add(source); return text.has(source) ? text.get(source) : null; } });
  const target = path.relative(project.game_root, paks).split(path.sep).join("/") + "/~mods/" + unreal.PATCH_NAME;
  // A row whose text is in no .locres entry: the game text changed (re-extract) or it is from another culture.
  const unmatched = rows.filter(row => !seen.has(row.key)).map(row => row.id);
  return { engine: "Unreal", files: [writePatchFile(root, target, fs.readFileSync(built.pakPath))], applied: built.translated, total: built.total,
    unmatched, culture: meta.culture || "en", pak_version: meta.version || "V11" };
}

const buildUnity = (project, root, bySource) => unity.buildPatch(project, bySource, (relative, data) => writePatchFile(root, relative, data));

const BUILDERS = [buildRpgMaker, buildRenpy, buildUnreal, buildUnity];

/** Rebuild release/patch from the project's translations. */
function buildPatch(project, options = {}) {
  return withProjectLock(project.root, () => {
    const root = patchRoot(project);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const requireApproved = options.requireApproved === true;
    const selection = releaseRows(project, { requireApproved });
    const bySource = selection.bySource;
    const reports = BUILDERS.map(build => build(project, root, bySource, options)).filter(Boolean);
    for (const adapter of adapters) {
      const report = adapter.buildPatch?.(project, bySource, (relative, data) => writePatchFile(root, relative, data));
      if (report) reports.push(report);
    }
    const extra = resolveWithin(project.root, path.join(project.outputs.release, "patch-extra"));
    if (fs.existsSync(extra)) fs.cpSync(extra, root, { recursive: true });
    if (!reports.length && !fs.readdirSync(root).length) throw new Error("no patch builder supports this game (RPG Maker MV/MZ, Ren'Py, Unreal, Unity) and release/patch-extra is empty");
    const generated = [...new Set(reports.flatMap(report => report.generated || []))];
    const files = describePatch(collectPatch(project));
    const applied = reports.reduce((count, report) => count + report.applied, 0);
    const stale = reports.reduce((count, report) => count + (report.stale?.length || 0), 0);
    const unmatched = reports.reduce((count, report) => count + (report.unmatched?.length || 0), 0);
    const eligible = [...bySource.values()].reduce((count, rows) => count + rows.length, 0);
    const invalid = selection.held.filter(item => item.reason === "invalid").length;
    const counts = { applied, stale, unmatched, invalid, skipped: Math.max(0, eligible - applied - stale - unmatched) };
    writeJsonAtomic(generatedPath(project), { schema_version: 1, generated, files, counts });
    // Builders report stale rows as source + locator and unmatched rows by id: map both to rows.
    const byLocator = new Map(), byId = new Map();
    for (const [source, rows] of bySource) for (const row of rows) { byLocator.set(source + row.locator, { source, id: row.id }); byId.set(row.id, source); }
    const lost = new Set();
    const held = [...selection.held];
    for (const report of reports) {
      for (const where of report.stale || []) {
        const row = byLocator.get(where);
        if (row) { held.push({ ...row, reason: "stale" }); lost.add(row.id); }
      }
      for (const id of report.unmatched || []) if (byId.has(id)) { held.push({ source: byId.get(id), id, reason: "unmatched" }); lost.add(id); }
    }
    // Engine reports keep at most MAX_IDS entries per list (the full sets are in by_source counts).
    for (const report of reports) for (const field of ["stale", "unmatched"]) {
      if (!Array.isArray(report[field]) || report[field].length <= MAX_IDS) continue;
      report[field + "_total"] = report[field].length;
      report[field] = report[field].slice(0, MAX_IDS);
    }
    const shipped = [];
    for (const [source, rows] of bySource) for (const row of rows) if (!lost.has(row.id)) shipped.push({ source, id: row.id });
    const { by_source, sources_clean } = sourceReport({ shipped, held, untranslated: selection.untranslated });
    const review = reviewSummary(readTranslations(resolveWithin(project.root, project.outputs.translations)).strings);
    return { patch_dir: root, engines: reports, generated, files, counts, by_source, sources_clean,
      ...(held.length ? { next: "Fetch the listed ids with translation_batch {id} (or {source, only}), fix them with translation_apply, then run patch_build again. Untranslated rows ship as the original text." } : {}),
      rollback: ROLLBACK.patch,
      review: { ...review, require_approved: requireApproved,
        note: review.changes_requested ? review.changes_requested + " entries marked 'changes requested' were left out" : null } };
  });
}

module.exports = { buildPatch, approvedBySource, releaseRows, BUILDERS };
