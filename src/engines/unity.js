"use strict";
// Unity: translated copies of the game's own asset files (src/py/unity_write.py, needs Python + UnityPy).
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { findPython } = require("../core/fonts");

/** Source label ("TextAsset:<name>@<file>") of a row extracted from Unity assets, else null. */
function assetSource(locator) {
  if (!/^\["(TextAsset|MonoBehaviour):/.test(locator || "")) return null;
  try { return JSON.parse(locator)[0]; } catch { return null; }
}

/** Whether a game folder looks like a Unity build. */
function detect(gameRoot) {
  return fs.readdirSync(gameRoot).some(name => /_data$/i.test(name) && fs.existsSync(path.join(gameRoot, name, "globalgamemanagers"))
    || /_data$/i.test(name) && fs.existsSync(path.join(gameRoot, name, "data.unity3d")));
}

/** Write translated asset files under outDir (game-relative paths). rows: [{id, key, value, source}]. */
function writeAssets(gameRoot, sources, rows, outDir) {
  const python = findPython();
  if (!python) throw new Error("Python 3 not found (set NA_HOOK_PYTHON). Then: pip install UnityPy TypeTreeGeneratorAPI");
  const proc = spawnSync(python[0], python.slice(1).concat(["-X", "utf8", path.join(__dirname, "..", "py", "unity_write.py")]),
    { input: JSON.stringify({ game: gameRoot, sources, rows, out: outDir }), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (proc.error) throw proc.error;
  if (proc.status === 3) throw new Error("UnityPy is not installed: run  " + python.join(" ") + " -m pip install UnityPy TypeTreeGeneratorAPI");
  if (proc.status !== 0) throw new Error("unity_write failed: " + (proc.stderr || proc.stdout || "").trim().slice(-800));
  return JSON.parse(proc.stdout);
}

/** Patch builder: replaces the asset files that hold translated text. */
function buildPatch(project, bySource, write) {
  const rows = [], sources = new Set();
  for (const [source, list] of bySource) for (const row of list) {
    const label = assetSource(row.locator);
    if (!label) continue;
    rows.push({ id: row.id, key: row.key, value: row.value, source: label });
    sources.add(source);
  }
  if (!rows.length) return detect(project.game_root) ? { engine: "Unity", files: [], applied: 0, note: "no translated rows from Unity assets: run project_extract; text captured at runtime ships with a DLL proxy" } : null;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-unity-"));
  try {
    const result = writeAssets(project.game_root, sources.has(".") ? ["."] : [...sources], rows, out);
    const reasons = {};
    for (const item of result.unmatched) reasons[item.reason] = (reasons[item.reason] || 0) + 1;
    return { engine: "Unity", files: result.files.map(file => write(file, fs.readFileSync(path.join(out, ...file.split("/"))))),
      applied: result.applied.length, places: result.places, unmatched: result.unmatched.map(item => item.id), unmatched_reasons: reasons,
      skipped_files: result.skipped_files, type_trees: result.type_trees,
      note: "Fonts are not changed: run font_check. Text built in code is not in the asset files. Test on a copy of the game." };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

module.exports = { assetSource, detect, buildPatch };
