"use strict";

// The list of translation projects shown by `na-hook ui`, and their progress.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isInside, resolveWithin, readProject, writeJsonAtomic } = require("./project");
const { readEntry, openMultipart } = require("./translation-store");
const { readTranslations } = require("./project-translation");

const MANIFEST = "na-hook.project.json";
const home = () => path.join(os.homedir(), ".na-hook");
const registryFile = () => path.join(home(), "projects.json");
const same = (a, b) => path.relative(a, b) === "";
const without = (list, root) => list.filter(item => !same(item, root));
const hasManifest = dir => fs.existsSync(path.join(dir, MANIFEST));

function realDirectory(dir) {
  try { return fs.realpathSync(dir); }
  catch { return path.resolve(dir); }
}

function load() {
  let text;
  try { text = fs.readFileSync(registryFile(), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return { schema_version: 1, projects: [], hidden: [] };
    throw error;
  }
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { /* reported below */ }
  const paths = list => Array.isArray(list) && list.every(item => typeof item === "string" && path.isAbsolute(item));
  if (data?.schema_version !== 1 || !paths(data.projects) || !paths(data.hidden)) {
    throw new Error("invalid project list: " + registryFile());
  }
  return data;
}

function save(data) {
  fs.mkdirSync(home(), { recursive: true });
  writeJsonAtomic(registryFile(), data);
}

/** Folders that hold projects directly under dir. */
function childProjects(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  return entries.filter(entry => entry.isDirectory() || entry.isSymbolicLink())
    .map(entry => path.join(dir, entry.name)).filter(hasManifest).map(realDirectory);
}

function listProjects() {
  const { projects, hidden } = load();
  const roots = [];
  for (const root of [...projects, ...childProjects(path.join(home(), "projects"))]) {
    if (![...roots, ...hidden].some(item => same(item, root))) roots.push(root);
  }
  return roots.sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b));
}

/** Add a project folder, or every project directly inside dir. Returns the project folders. */
function addProjects(dir) {
  const target = realDirectory(dir);
  const found = hasManifest(target) ? [target] : childProjects(target);
  if (!found.length) return [];
  const data = load();
  for (const root of found) {
    data.projects = [...without(data.projects, root), root];
    data.hidden = without(data.hidden, root);
  }
  save(data);
  return found;
}

/** Take a project off the list. Its files are not touched. */
function hideProject(root) {
  const data = load();
  data.projects = without(data.projects, root);
  data.hidden = [...without(data.hidden, root), root];
  save(data);
}

/** Note a project na-hook just opened. The list is a convenience: failing to write it never fails the command. */
function rememberProject(project) {
  if (!project) return project;
  try {
    const temp = realDirectory(os.tmpdir());
    if (isInside(temp, project.root) && !isInside(temp, realDirectory(os.homedir()))) return project;
    const data = load();
    if (![...data.projects, ...data.hidden].some(item => same(item, project.root))) {
      data.projects.push(project.root);
      save(data);
    }
  } catch { /* see above */ }
  return project;
}

function countRows(rows) {
  const out = { total: 0, translated: 0, untranslated: 0, needs_review: 0, approved: 0 };
  for (const row of rows) {
    if (row.source_missing) continue;
    out.total++;
    if (row.value) out.translated++; else out.untranslated++;
    if (row.status === "needs_review" || row.review?.state === "changes_requested") out.needs_review++;
    else if (row.value && row.review?.state === "approved") out.approved++;
  }
  return out;
}

/** Changes whenever the project's manifest, game folder or translation file does. */
function progressStamp(root) {
  const stamp = file => {
    try { const stat = fs.statSync(file); return stat.isDirectory() ? "dir" : stat.mtimeMs + ":" + stat.size; }
    catch (error) { return error.code; }
  };
  const manifest = stamp(path.join(root, MANIFEST));
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8"));
    return [manifest, stamp(data.game_root), stamp(path.resolve(root, data.outputs?.translations || "translations.json"))].join("|");
  } catch { return manifest; }
}

function projectProgress(root) {
  if (!fs.existsSync(root)) throw Object.assign(new Error("project folder is missing"), { code: "PROJECT_MISSING" });
  const project = readProject(root);
  if (!project) throw Object.assign(new Error("not a na-hook project"), { code: "PROJECT_MISSING" });
  const filename = resolveWithin(project.root, project.outputs.translations);
  const entry = readEntry(filename);
  const multipart = openMultipart(filename, entry);
  return countRows(multipart ? multipart.rows : readTranslations(filename, entry).strings);
}

/** Manifest facts of one known project; error says why it cannot be opened now. */
function projectFacts(root) {
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8").replace(/^\uFEFF/, "")); }
  catch (error) { return { project_dir: root, game: null, game_root: null, error: "project file unreadable: " + error.message }; }
  const game = typeof data?.game_root === "string" ? data.game_root : "";
  const found = Boolean(game) && fs.existsSync(game);
  // NIKKE's own folder is only called "game".
  const nikke = /(^|[\\/])nikke[\\/]game[\\/]?$/i.test(game) || (found && fs.existsSync(path.join(game, "nikke.exe")));
  return { project_dir: root, game: nikke ? "NIKKE" : path.basename(game), game_root: game || null, ...(found ? {} : { error: "game folder not found: ask the user where the game is now" }) };
}

/** Every known project with its progress, most recently translated first. */
function describeProjects() {
  return listProjects().map(root => {
    const facts = projectFacts(root);
    if (facts.error) return facts;
    try {
      const project = readProject(root), file = resolveWithin(project.root, project.outputs.translations);
      return { ...facts, ...projectProgress(root), updated: fs.existsSync(file) ? fs.statSync(file).mtime.toISOString() : null };
    } catch (error) { return { ...facts, error: error.message }; }
  }).sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
}

/** Known projects bound to this game folder. */
function projectsOfGame(dir) {
  const game = realDirectory(dir);
  return listProjects().filter(root => { const bound = projectFacts(root); return !bound.error && same(realDirectory(bound.game_root), game); });
}

module.exports = { describeProjects, projectFacts, projectsOfGame, listProjects, addProjects, hideProject, rememberProject, progressStamp, projectProgress };
