"use strict";
// Find the NIKKE installation from whatever folder a person picked, and say what is missing.
// The game is in <install>\NIKKE\game, its text in <install>\Unity\...\saus. Only reads.
const fs = require("node:fs");
const path = require("node:path");
const { isNikke, cachePaths } = require("./nikke");
const { hasNkdbHeader } = require("./nikke-locale");

const PARENTS = 7;   // <install>\Unity\com_proximabeta_NIKKE\com.shiftup.patch\saus\raw is five below
const INSTALLED = ["nikke", "unity", "launcher"];
const nikkeAt = dir => isNikke({ game_root: dir });

/** The NIKKE\game folder for dir, a folder above it or one inside the same installation; null when there is none. */
function findNikke(dir) {
  const start = path.resolve(dir);
  for (const candidate of [start, path.join(start, "game"), path.join(start, "NIKKE", "game")]) if (nikkeAt(candidate)) return candidate;
  let root = path.dirname(start);
  for (let i = 0; i < PARENTS; i++) {
    // Only folders that belong to the installation: a neighbour of it is another game.
    if (INSTALLED.includes(path.relative(root, start).split(path.sep)[0].toLowerCase()) && nikkeAt(path.join(root, "NIKKE", "game"))) return path.join(root, "NIKKE", "game");
    if (path.dirname(root) === root) break;
    root = path.dirname(root);
  }
  return null;
}

function openProblem(file, open) {
  try { fs.closeSync(open(file, "r")); return null; }
  catch (error) { return error.code === "ENOENT" || error.code === "ENOTDIR" ? "NIKKE_CATALOG_MISSING" : "NIKKE_CATALOG_DENIED"; }
}

function hasText(folder) {
  let names;
  try { names = fs.readdirSync(folder); } catch { return false; }
  return names.some(name => {
    if (!/\.lsc$/i.test(name)) return false;
    try { return hasNkdbHeader(path.join(folder, name)); } catch { return false; }
  });
}

/** [{id, ok, code}] for files, layout, catalog, text. ok is null for a check that could not run after a failed one. */
function checkNikke(gameRoot, { open = fs.openSync } = {}) {
  const cache = cachePaths({ game_root: gameRoot });
  const steps = [
    ["files", () => nikkeAt(gameRoot) ? null : "NIKKE_NOT_FOUND"],
    ["layout", () => /[\\/]nikke[\\/]game$/i.test(path.resolve(gameRoot)) ? null : "NIKKE_LAYOUT"],
    ["catalog", () => openProblem(cache.catalog, open)],
    ["text", () => hasText(cache.raw) ? null : "NIKKE_NO_TEXT"],
  ];
  let failed = false;
  return steps.map(([id, check]) => {
    if (failed) return { id, ok: null, code: null };
    const code = check();
    failed = code !== null;
    return { id, ok: !failed, code };
  });
}

module.exports = { findNikke, checkNikke };
