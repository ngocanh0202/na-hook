"use strict";
// Install / remove the sqlite3.dll proxy and the translated tables it serves (see proxy/nikke_sqlite_proxy.c).
// Game folder: nikke_Data/Plugins/x86_64/{sqlite3.dll (proxy), sqlite3_orig.dll (the game's), na-hook-vi/<hash>.db}.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { peExports } = require("./proxy/pe-exports");

const BUNDLED = path.join(__dirname, "proxy", "sqlite3.dll");
const MARKER = Buffer.from("na-hook NIKKE proxy ");
const TABLES = "na-hook-vi";
const TABLE_FILE = /^[0-9a-f]{32}\.db$/;
const RISK = "This replaces sqlite3.dll of an online game with anti-cheat (ACE). It may break the game's terms and get the account banned; " +
  "try it on a spare account first.";

const sha256 = data => createHash("sha256").update(data).digest("hex");
const read = file => { try { return fs.readFileSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };
const isProxy = data => Boolean(data) && data.includes(MARKER);

function paths(gameRoot) {
  const folder = path.join(gameRoot, "nikke_Data", "Plugins", "x86_64");
  return { folder, library: path.join(folder, "sqlite3.dll"), original: path.join(folder, "sqlite3_orig.dll"), tables: path.join(folder, TABLES) };
}

function translatedTables(dir) {
  try { return fs.readdirSync(dir).filter(name => TABLE_FILE.test(name)).sort(); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}

/** Which translated tables the game opened, from the log the proxy starts again at every launch. */
function gameLog(file = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "na-hook", "nikke-proxy.log")) {
  let text, modified;
  try { text = fs.readFileSync(file, "utf8"); modified = fs.statSync(file).mtime; } catch (error) { return null; }
  const pick = word => new Set([...text.matchAll(new RegExp("^" + word + " ([0-9a-f]{32})\\r?$", "gm"))].map(match => match[1]));
  return { at: modified.toISOString(), opened: pick("opened"), failed: pick("failed") };
}

/** {installed, tables, last_run}: last_run says what the game opened since the proxy was installed. */
function proxyStatus(gameRoot, { log } = {}) {
  const at = paths(gameRoot);
  const installed = isProxy(read(at.library));
  const tables = translatedTables(at.tables);
  const out = { installed, tables: tables.length };
  const run = installed ? gameLog(log) : null;
  if (run && Date.parse(run.at) > Math.max(...[at.library, ...tables.map(name => path.join(at.tables, name))].map(file => fs.statSync(file).ctimeMs))) {
    const count = set => tables.filter(name => set.has(name.slice(0, 32))).length;
    out.last_run = { at: run.at, opened: count(run.opened), failed: count(run.failed) };
  }
  return out;
}

/** The game's own library, after checking that the bundled proxy offers everything it exports. */
function gameLibrary(gameRoot, bundled = fs.readFileSync(BUNDLED)) {
  const at = paths(gameRoot);
  const current = read(at.library);
  if (!current) throw new Error("the game's sqlite3.dll was not found: " + at.library);
  const original = isProxy(current) ? read(at.original) : current;
  if (!original || isProxy(original)) throw new Error("the game's original sqlite3.dll is missing: repair the game with its launcher, then apply again");
  const shape = data => peExports(data).map(item => item.name + "@" + item.ordinal).sort().join();
  if (shape(original) !== shape(bundled))
    throw new Error("this game version has another sqlite3.dll than the na-hook proxy was built for: update na-hook");
  return original;
}

function requireClosed() {
  if (process.platform !== "win32") return;
  const tasklist = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tasklist.exe");
  const names = execFileSync(tasklist, ["/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true }).toLowerCase();
  if (/^"nikke(_launcher)?\.exe"/m.test(names)) throw new Error("Close NIKKE and launcher first");
}

function put(file, write) {
  const stage = file + ".na-hook-tmp";
  try { write(stage); fs.renameSync(stage, file); }
  finally { fs.rmSync(stage, { force: true }); }
}

/**
 * Copy the built tables next to the game's library, then switch the library last.
 * built: folder with <hash>.db files; current: hashes of the game's present locale files.
 */
function installProxy(gameRoot, built, current, { closed = requireClosed } = {}) {
  closed();
  const at = paths(gameRoot);
  const bundled = fs.readFileSync(BUNDLED);
  const original = gameLibrary(gameRoot, bundled);
  fs.mkdirSync(at.tables, { recursive: true });
  for (const name of translatedTables(built)) put(path.join(at.tables, name), stage => fs.copyFileSync(path.join(built, name), stage));
  const known = new Set(current);
  for (const name of translatedTables(at.tables)) if (!known.has(name.slice(0, 32))) fs.rmSync(path.join(at.tables, name));
  const saved = read(at.original);
  if (!saved || sha256(saved) !== sha256(original)) put(at.original, stage => fs.writeFileSync(stage, original));
  const now = fs.readFileSync(at.library);
  if (sha256(now) !== sha256(bundled)) {
    closed();
    put(at.library, stage => fs.writeFileSync(stage, bundled));
  }
  return { tables: translatedTables(at.tables).length };
}

/** Put the game's library back first, then remove what na-hook added. False when nothing was installed. */
function removeProxy(gameRoot, { closed = requireClosed } = {}) {
  const at = paths(gameRoot);
  const proxied = isProxy(read(at.library));
  const saved = read(at.original);
  if (!proxied && !saved && !fs.existsSync(at.tables)) return false;
  closed();
  if (proxied) {
    if (!saved || isProxy(saved)) throw new Error("the game's original sqlite3.dll is missing: repair the game with its launcher");
    put(at.library, stage => fs.writeFileSync(stage, saved));
  }
  fs.rmSync(at.original, { force: true });
  for (const name of translatedTables(at.tables)) fs.rmSync(path.join(at.tables, name));
  if (fs.existsSync(at.tables) && !fs.readdirSync(at.tables).length) fs.rmdirSync(at.tables);
  return true;
}

module.exports = { BUNDLED, TABLES, RISK, paths, proxyStatus, gameLibrary, installProxy, removeProxy, requireClosed };
