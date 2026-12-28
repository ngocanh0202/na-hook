"use strict";
// Export the project's translations as a subtitle file for ScreenTrans (screen OCR translator).
// Format "screentrans-subtitles" version 1: https://github.com/ngocanh0202/na-hook/issues/38
const fs = require("node:fs");
const path = require("node:path");
const { version } = require("../../package.json");
const { isInside, resolveWithin, writeFileAtomic } = require("../core/project");
const { readTranslations, rowId } = require("../core/project-translation");
const { selectRows, capIds } = require("./release-rows");
const { cleanText, paragraphs } = require("./subs-text");

const FORMAT = "screentrans-subtitles";
const NOTHING = "no translated row can be exported";

const readable = file => { try { return fs.readFileSync(file); } catch { return null; } };

function unityData(project, exe) {
  const names = exe ? [path.basename(exe, path.extname(exe)) + "_Data"] : fs.readdirSync(project.game_root).filter(name => /_Data$/.test(name));
  return names.map(name => path.join(project.game_root, name)).find(dir => fs.existsSync(path.join(dir, "globalgamemanagers")) || fs.existsSync(path.join(dir, "app.info")));
}

/** PlayerSettings.bundleVersion: the one version-like string (length + ASCII) that is not Unity's own. */
function unityVersion(data) {
  const bytes = readable(path.join(data, "globalgamemanagers"));
  if (!bytes) return null;
  const found = new Set();
  for (const match of bytes.toString("latin1").matchAll(/v?\d+(?:\.\d+){1,3}[\w.-]*/g)) {
    const [text] = match;
    if (match.index < 4 || bytes.readUInt32LE(match.index - 4) !== text.length) continue;
    if (!/^\d+\.\d+\.\d+[abfp]\d+/.test(text)) found.add(text);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** File version from the exe's VS_FIXEDFILEINFO, without trailing zeros ("2.3.0.0" -> "2.3.0"). */
function exeVersion(file) {
  const bytes = readable(file);
  const block = bytes ? bytes.indexOf(Buffer.from("VS_VERSION_INFO", "utf16le")) : -1;
  const at = block < 0 ? -1 : bytes.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]), block);
  if (at < 0 || at - block > 64 || at + 16 > bytes.length) return null;
  const parts = [at + 10, at + 8, at + 14, at + 12].map(offset => bytes.readUInt16LE(offset));
  if (!parts.some(Boolean)) return null;
  return (parts[3] ? parts : parts.slice(0, 3)).join(".");
}

/** { engine, title, exe, version }: exe and version are null when they are not certain. */
function gameInfo(project) {
  const root = project.game_root, nikke = fs.existsSync(path.join(root, "nikke.exe"));
  const rpg = require("../engines/rpgmaker").detect(root);
  let exe = project.selected_exe || (nikke ? "nikke.exe" : null);
  if (!exe) {
    const found = require("../core/detect").detect(root).selected_exe;
    if (found && !found.requires_confirmation) exe = found.path;
  }
  const data = unityData(project, exe);
  const engine = rpg ? "rpgmaker" : require("../engines/renpy").detect(root) ? "renpy" : data ? "unity"
    : require("../engines/unreal").paksDir(root) ? "unreal" : "other";
  let title = null;
  if (nikke) title = "NIKKE";
  else if (rpg) { try { title = JSON.parse(fs.readFileSync(path.join(root, rpg.data, "System.json"), "utf8").replace(/^\uFEFF/, "")).gameTitle; } catch { /* folder name below */ } }
  else if (data) title = readable(path.join(data, "app.info"))?.toString("utf8").split(/\r?\n/)[1];
  title = (typeof title === "string" && cleanText(title, engine)) || path.basename(root);
  // The exe of a known engine carries the engine's version, not the game's.
  const known = engine === "unity" ? unityVersion(data) : engine === "other" && exe ? exeVersion(path.join(root, exe)) : null;
  return { engine, title, exe: exe ? path.basename(exe.replace(/\\/g, "/")).toLowerCase() : null, version: known };
}

/** One entry per English text: an approved translation first, then the most frequent, then the first. */
function mergeRows(rows, engine) {
  const groups = new Map();
  let empty = 0;
  for (const row of rows) {
    const en = cleanText(row.key, engine), vi = cleanText(row.value, engine);
    if (!en || !vi) { empty++; continue; }
    if (!groups.has(en)) groups.set(en, new Map());
    const options = groups.get(en);
    if (!options.has(vi)) options.set(vi, { vi, id: rowId(row), count: 0, approved: false });
    const option = options.get(vi);
    option.count++;
    option.approved ||= row.review?.state === "approved";
  }
  const entries = [], conflicts = [], mismatched = [];
  for (const [en, options] of groups) {
    const best = [...options.values()].reduce((a, b) => (b.approved - a.approved || b.count - a.count) > 0 ? b : a);
    entries.push({ en, vi: best.vi });
    if (options.size > 1) conflicts.push(best.id);
    if (paragraphs(en) !== paragraphs(best.vi)) mismatched.push(best.id);
  }
  return { entries, conflicts, mismatched, empty };
}

const fileName = title => (title.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "") || "game") + ".screentrans.json";

/** Never write into the game, or over a file that is not a subtitle file. */
function checkTarget(project, file) {
  const parent = path.dirname(file);
  let existing = parent;
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  if (isInside(project.game_root, path.join(fs.realpathSync(existing), path.relative(existing, file)))) throw new Error("the subtitle file must not be written into the game folder: " + file);
  if (!fs.existsSync(file)) return;
  let format = null;
  try { format = JSON.parse(fs.readFileSync(file, "utf8")).format; } catch { /* another file */ }
  if (format !== FORMAT) throw new Error("the file exists and is not a ScreenTrans subtitle file: " + file);
}

/** options.out is a full path; by default release/<game title>.screentrans.json in the project. */
function exportSubs(project, { out, approvedOnly = false, title, gameVersion } = {}) {
  const info = gameInfo(project);
  const game = { title: title?.trim() || info.title, exe: info.exe, version: gameVersion?.trim() || info.version };
  const file = out || resolveWithin(project.root, path.join(project.outputs.release, fileName(game.title)));
  checkTarget(project, file);
  const data = readTranslations(resolveWithin(project.root, project.outputs.translations));
  // Different markup on the two sides does not matter here: it is removed.
  const { ship, held, untranslated } = selectRows(data.strings, { requireApproved: approvedOnly, strictTags: false });
  const { entries, conflicts, mismatched, empty } = mergeRows(ship, info.engine);
  if (!entries.length) throw new Error(NOTHING + (approvedOnly ? " (approved rows only)" : ""));
  const reasons = {};
  for (const { row, reason } of held) (reasons[reason] = reasons[reason] || []).push(rowId(row));
  const content = JSON.stringify({
    format: FORMAT, version: 1,
    game: Object.fromEntries(Object.entries(game).filter(([, value]) => value)),
    source_lang: "en", target_lang: data.metadata?.language || "vi",
    generator: "na-hook " + version, entries,
  }, null, 1) + "\n";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, content);
  const warnings = [];
  if (!game.version) warnings.push("game version unknown: pass it with --game-version (MCP: game_version) so players can pick the right file");
  if (!game.exe) warnings.push("game executable unknown: choose it with na-hook profile --exe, so ScreenTrans can match the file to the game");
  if (mismatched.length) warnings.push(mismatched.length + " entries have a different number of paragraphs in en and vi: ScreenTrans scrolls them less precisely");
  return {
    file, size_bytes: Buffer.byteLength(content), game, entries: entries.length, untranslated: untranslated.length,
    held: Object.fromEntries(Object.entries(reasons).map(([reason, ids]) => [reason, capIds(ids)])),
    markup_only: empty, several_translations: capIds(conflicts), paragraph_mismatch: capIds(mismatched), warnings,
  };
}

module.exports = { exportSubs, gameInfo, NOTHING };
