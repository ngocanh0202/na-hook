"use strict";
// NIKKE (PC) downloaded locale tables: extract -> import -> check/apply (translated copies behind a
// sqlite3.dll proxy, see nikke-proxy.js) -> restore. Used by the CLI (na-hook nikke ...) and the nikke_* MCP tools.
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readProject, resolveWithin, writeJsonAtomic } = require("../../core/project");
const { mergeSources, readTranslations, rowId } = require("../../core/project-translation");
const { migrateStore, readEntry } = require("../../core/translation-store");
const { capIds, ROLLBACK } = require("../../release/release-rows");
const proxy = require("./nikke-proxy");
const { nikkePython, setupPython } = require("./nikke-python");

const TABLE = /^Locale_[A-Za-z0-9_]+$/;
const SOURCE = /^nikke-locale\/download\/(Locale_[A-Za-z0-9_]+)\.lsc$/;
const PY_DIR = path.join(__dirname, "..", "..", "py");
// Letters only Vietnamese uses (not é/è/à, which English loanwords have).
const VIETNAMESE = /[ăắằẳẵặơớờởỡợưứừửữựđảạẻẹẽỉịỏọủụỷỵỹẫậẩầấềếểễệồốổỗộ]/i;

const sha256 = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const storyFile = (project, name) => resolveWithin(project.root, path.join("story", name));
const backupsDir = project => storyFile(project, "nikke-backups");

/** True when >= 3 texts and more than 5% of the non-empty ones contain Vietnamese-only letters. */
function looksVietnamese(texts) {
  const filled = texts.filter(text => text && text.trim());
  if (filled.length < 3) return false;
  return filled.filter(text => VIETNAMESE.test(text)).length / filled.length > 0.05;
}

function cachePaths(project) {
  const cache = path.resolve(project.game_root, "..", "..", "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus");
  return { cache, raw: path.join(cache, "raw"), catalog: path.join(cache, "catalog.ndb") };
}

/** The installed catalog's sha256, and whether na-hook 0.11.19 or older produced it (a backup folder is named after it). */
function catalogState(project) {
  const { catalog } = cachePaths(project);
  let catalog_sha256;
  // No existsSync first: on Node 20 / Windows it reports false for a file this process may not read.
  try { catalog_sha256 = sha256(catalog); }
  catch (error) {
    if (error.code === "ENOENT") throw new Error("NIKKE catalog not found: " + catalog);
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
    // #35: na-hook 0.11.11 and earlier left catalog.ndb readable only by its owner; after an
    // apply or restore run as Administrator, an ordinary process cannot open it.
    const cache = path.dirname(catalog);
    throw new Error("cannot read the NIKKE catalog (" + error.code + "): " + catalog + ". An earlier nikke_apply or nikke_restore " +
      "run as Administrator by na-hook 0.11.11 or older left it readable by administrators only. Fix once, with NIKKE and its launcher closed: " +
      "update na-hook, then run nikke_restore (na-hook nikke restore <project>) from an Administrator terminal; or reset the folder's " +
      "permissions from an Administrator terminal: icacls \"" + cache + "\" /reset /T /C. Check and apply do not need Administrator.");
  }
  return { catalog_sha256, patched: fs.existsSync(path.join(backupsDir(project), catalog_sha256)) };
}

function readCoverage(project) {
  try { return JSON.parse(fs.readFileSync(storyFile(project, "coverage.json"), "utf8")); } catch (error) { return {}; }
}

function defaultRunPython(script, args, input) {
  const [exe, ...before] = nikkePython();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [...before, "-X", "utf8", path.join(PY_DIR, script), ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; process.stderr.write(chunk); });
    child.on("error", reject);
    child.on("close", status => resolve({ status, stdout, stderr }));
    child.stdin.end(input || "");
  });
}

async function python(runPython, script, args, input) {
  const result = await (runPython || defaultRunPython)(script, args, input);
  if (result.status !== 0) {
    const lines = String(result.stderr || result.stdout || "").trim().split(/\r?\n/).filter(line => !/^table \S+: /.test(line));
    throw new Error(lines.pop() || script + " failed");
  }
  return result.stdout;
}

/** Run the offline extractor into story/locale.sqlite3; refuses a catalog na-hook patched. */
async function extractLocale(project, { runPython } = {}) {
  const state = catalogState(project);
  if (state.patched) throw new Error("the game still has the Vietnamese patch: nikke_restore first, or extract from an unmodified install");
  fs.mkdirSync(storyFile(project, ""), { recursive: true });
  await python(runPython, "extract_story.py", ["--game", project.game_root, "--out", storyFile(project, "locale.sqlite3"),
    "--report", storyFile(project, "coverage.json")]);
  const coverage = { ...readCoverage(project), catalog_sha256: state.catalog_sha256 };
  writeJsonAtomic(storyFile(project, "coverage.json"), coverage);
  const { sources, ...summary } = coverage;
  const vietnamese_tables = Object.entries(localeTables(project)).filter(([, entries]) => looksVietnamese(entries.map(entry => entry.value))).map(([table]) => table);
  return { ...summary, vietnamese_tables };
}

/** {Locale_X: [{locator, value, context}]} from story/locale.sqlite3 (downloaded tables, non-empty English). */
function localeTables(project, tables) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(storyFile(project, "locale.sqlite3"), { readOnly: true });
  const out = {};
  try {
    const names = tables || db.prepare("SELECT DISTINCT table_name FROM text WHERE source = 'download/' || table_name || '.lsc' ORDER BY table_name")
      .all().map(row => row.table_name).filter(name => TABLE.test(name));
    const query = db.prepare("SELECT locale_key,scene,ordinal,en FROM text WHERE source=? AND table_name=? ORDER BY scene,ordinal,locale_key");
    for (const table of names) {
      const entries = [];
      for (const row of query.iterate("download/" + table + ".lsc", table)) {
        if (!row.en?.trim()) continue;
        entries.push({ locator: table + ":" + row.locale_key, value: row.en,
          context: row.scene ? `Scene ${row.scene}, line ${row.ordinal}, source language en` : "Source language en" });
      }
      out[table] = entries;
    }
  } finally { db.close(); }
  return out;
}

/** Import tables (default: every downloaded table) in one write; rows gone from a table become source_missing. */
function importTables(project, { tables } = {}) {
  for (const table of tables || []) if (!TABLE.test(table)) throw new Error("invalid locale table: " + table);
  const coverage = readCoverage(project);
  const state = catalogState(project);
  if (coverage.catalog_sha256 && fs.existsSync(path.join(backupsDir(project), coverage.catalog_sha256)))
    throw new Error("story/locale.sqlite3 was extracted from a patched catalog: nikke_restore, then nikke_extract from the unmodified game");
  const found = localeTables(project, tables);
  for (const [table, entries] of Object.entries(found)) {
    if (!entries.length) throw new Error("No downloaded English rows for " + table);
    if (looksVietnamese(entries.map(entry => entry.value)))
      throw new Error(table + " has Vietnamese text in its English column (extracted from a patched game?): extract from an unmodified install");
  }
  if (!Object.keys(found).length) throw new Error("no downloaded locale tables in story/locale.sqlite3: run nikke_extract");
  const filename = resolveWithin(project.root, project.outputs.translations);
  if (readEntry(filename)?.format !== "na-hook-multipart") migrateStore(project, filename, readTranslations, 16_000_000);
  const results = mergeSources(project, Object.entries(found).map(([table, entries]) => ({ source: "nikke-locale/download/" + table + ".lsc", entries })),
    filename, { adapter: "nikke-nkdb", complete: true });
  const report = { tables: results.map(result => ({ table: SOURCE.exec(result.source)[1], added: result.added, retained: result.retained,
    needs_review: result.needs_review })) };
  if (!coverage.catalog_sha256 || (coverage.catalog_sha256 !== state.catalog_sha256 && !state.patched))
    report.warning = "the game changed since extraction: run nikke_extract";
  return report;
}

/** Rows of one table split into edits sent to the game and rows held back, by reason. */
function selectTable(rows, table) {
  const source = "nikke-locale/download/" + table + ".lsc";
  const edits = [], held = {}, byKey = new Map();
  const hold = (reason, row) => (held[reason] = held[reason] || []).push(row);
  for (const row of rows) {
    if (row.source_fn !== "nikke-nkdb" || row.source_ref?.path !== source) continue;
    const locator = row.source_ref.locator;
    if (!locator?.startsWith(table + ":")) throw new Error("Invalid NIKKE locator");
    if (row.source_missing) hold("source_missing", row);
    else if (row.status === "needs_review") hold("needs_review", row);
    else if (!row.value?.trim()) hold("untranslated", row);
    else if (row.review?.state === "changes_requested") hold("changes_requested", row);
    else if (row.status === "translated" && row.key !== row.value) {
      const key = locator.slice(table.length + 1);
      edits.push([key, row.key, row.value]);
      byKey.set(key, row);
    }
  }
  return { edits, held, byKey };
}

/** {edits: [[locale_key, english, vietnamese]], held: {reason: count}} for one table. */
function editsFor(rows, table) {
  const { edits, held } = selectTable(rows, table);
  return { edits, held: Object.fromEntries(Object.entries(held).map(([reason, list]) => [reason, list.length])) };
}

function lastApplyFile(project) { return storyFile(project, "nikke-last-apply.json"); }

/** Build the translated tables into folder: the report of nikke_patch.py plus the row ids it holds back. */
async function buildTables(project, folder, { tables, runPython } = {}) {
  const rows = readTranslations(resolveWithin(project.root, project.outputs.translations)).strings;
  const names = tables || [...new Set(rows.filter(row => row.source_fn === "nikke-nkdb").map(row => SOURCE.exec(row.source_ref?.path || "")?.[1]).filter(Boolean))].sort();
  if (!names.length) throw new Error("no NIKKE tables in this project: nikke_import first");
  const picked = {};
  for (const table of names) {
    if (!TABLE.test(table)) throw new Error("invalid locale table: " + table);
    picked[table] = selectTable(rows, table);
  }
  const send = Object.fromEntries(Object.entries(picked).filter(([, pick]) => pick.edits.length).map(([table, pick]) => [table, pick.edits]));
  const result = Object.keys(send).length
    ? JSON.parse(await python(runPython, "nikke_patch.py", ["build", project.game_root, folder], JSON.stringify({ tables: send })))
    : { tables: [], current: [], changes: 0 };
  const reports = names.map(table => {
    const pick = picked[table];
    const done = result.tables.find(item => item.table === table) ||
      { table, status: "nothing_to_apply", verified: 0, changes: 0, held: { invalid: [], stale: [] } };
    const held = {};
    for (const reason of ["invalid", "stale"]) {
      const ids = (done.held?.[reason] || []).map(key => pick.byKey.has(key) ? rowId(pick.byKey.get(key)) : key);
      if (ids.length) held[reason] = capIds(ids);
    }
    for (const [reason, list] of Object.entries(pick.held)) held[reason] = capIds(list.map(rowId));
    return { table, status: done.status, verified: done.verified, changes: done.changes, held, ...(done.error ? { error: done.error } : {}) };
  });
  return { result, reports };
}

/** Run action with an empty folder under story/, removed afterwards. */
async function withBuildFolder(project, action) {
  fs.mkdirSync(storyFile(project, ""), { recursive: true });
  const folder = fs.mkdtempSync(storyFile(project, "nikke-build-" + process.pid + "-"));
  try { return await action(folder); }
  finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

/** Check (default) or install the translated tables behind the sqlite3.dll proxy. */
async function applyTables(project, { tables, apply = false, acceptRisk = false, runPython, closed, log } = {}) {
  if (apply && !acceptRisk) throw new Error(proxy.RISK + " To install, confirm this risk: --accept-ban-risk (CLI) or accept_ban_risk: true (nikke_apply)");
  const readLast = () => fs.existsSync(lastApplyFile(project)) ? JSON.parse(fs.readFileSync(lastApplyFile(project), "utf8")) : undefined;
  if (catalogState(project).patched) {
    const note = "the game has a catalog patch from na-hook 0.11.19 or older, which NIKKE refuses: nikke_restore first (repeat until catalog_patched is false)";
    if (apply) throw new Error(note);
    return { tables: [], changes: 0, installed: false, catalog_patched: true, note, last_apply: readLast(), in_game_verified: false, rollback: ROLLBACK.nikke };
  }
  return withBuildFolder(project, async folder => {
    let built;
    if (apply) {
      (closed || proxy.requireClosed)();
      writeJsonAtomic(lastApplyFile(project), { at: new Date().toISOString(), in_progress: true });
    }
    try {
      built = await buildTables(project, folder, { tables, runPython });
      if (apply && built.reports.some(item => item.status === "ready")) proxy.installProxy(project.game_root, folder, built.result.current, { closed });
    } catch (error) {
      if (apply) writeJsonAtomic(lastApplyFile(project), { at: new Date().toISOString(), error: error.message });
      throw error;
    }
    const status = proxy.proxyStatus(project.game_root, { log });
    const out = { tables: built.reports, changes: built.result.changes, installed: status.installed, proxy: status,
      catalog_patched: false, in_game_verified: Boolean(status.last_run?.opened), risk: proxy.RISK, rollback: ROLLBACK.nikke };
    if (apply) writeJsonAtomic(lastApplyFile(project), { at: new Date().toISOString(), ...out });
    else if (readLast()) out.last_apply = readLast();
    return out;
  });
}

/** Remove the proxy and the translated tables; without them, undo a catalog patch of na-hook 0.11.19 or older. */
async function restoreGame(project, { runPython, closed } = {}) {
  const removed = proxy.removeProxy(project.game_root, { closed });
  if (!catalogState(project).patched) {
    if (!removed) throw new Error("no na-hook translation is installed in this game: nothing to restore");
    return { restored: true, removed: "proxy" };
  }
  await python(runPython, "nikke_patch.py", ["restore", project.game_root, backupsDir(project)]);
  return { restored: true, removed: removed ? "proxy and catalog patch" : "catalog patch" };
}

/** Whether a project's game folder is NIKKE PC. */
function isNikke(project) {
  return fs.existsSync(path.join(project.game_root, "nikke.exe")) && fs.existsSync(path.join(project.game_root, "nikke_Data"));
}

/** Per table: how many rows ship, how many stay English, and the rows held back for a problem (with ids to fix). */
function packageSummary(reports) {
  return reports.map(({ table, changes, held }) => {
    const { untranslated, ...problems } = held;
    return { table, translated: changes, untranslated: untranslated?.count || 0, ...(Object.keys(problems).length ? { held: problems } : {}) };
  });
}

/** Build the installer EXE for other players and report what a person needs to know about it. */
async function packageGame(project) {
  const built = await require("../../release/game-installer").buildInstaller(project, "nikke");
  return { installer_path: built.installer_path, size_mb: Math.round(fs.statSync(built.installer_path).size / 1e6), translated: built.applied, tables: packageSummary(built.tables),
    note: "Works only on the game data version it was built from: package again after a game update. Players uninstall the old version with its own EXE before installing a new one.",
    risk: proxy.RISK };
}

async function run([action, root, ...rest]) {
  if (action === "setup" && root === undefined) { console.log(JSON.stringify(setupPython(), null, 2)); return 0; }
  if (action === "package" && !rest.length) { console.log(JSON.stringify(await packageGame(readProject(path.resolve(root || "."))), null, 2)); return 0; }
  const acceptRisk = action === "apply" && rest.includes("--accept-ban-risk");
  if (acceptRisk) rest = rest.filter(item => item !== "--accept-ban-risk");
  const usage = "na-hook nikke extract|restore <project> OR na-hook nikke import|check|apply <project> <Locale_Table...|--all> (apply also needs --accept-ban-risk) OR na-hook nikke package [project] (installer EXE for other players) OR na-hook nikke setup (once: Python for NIKKE)";
  if (action === "--help" || !action) { console.log(usage); return 0; }
  const many = ["import", "check", "apply"].includes(action);
  if (!root || !(["extract", "restore"].includes(action) ? !rest.length :
      many && rest.length && (rest.length === 1 && rest[0] === "--all" || rest.every(table => TABLE.test(table))))) throw new Error(usage);
  const project = readProject(path.resolve(root));
  const tables = rest[0] === "--all" ? undefined : rest;
  let result;
  if (action === "extract") result = await extractLocale(project);
  else if (action === "restore") result = await restoreGame(project);
  else if (action === "import") result = importTables(project, { tables });
  else result = await applyTables(project, { tables, apply: action === "apply", acceptRisk });
  console.log(JSON.stringify(result, null, 2));
  return result.tables?.some(item => item.status === "failed") ? 1 : 0;
}

module.exports = { run, editsFor, looksVietnamese, cachePaths, catalogState, extractLocale, importTables, buildTables, withBuildFolder, applyTables, restoreGame, isNikke, packageGame, packageSummary };
