"use strict";
// Projects for the desktop app: look at a game folder, create a project, point it at a moved game.
// These functions run in a worker process (see worker.js); projectMethods() is the app-server side.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AppError } = require("./errors");
const { isInside, resolveWithin, relinkGame } = require("../core/project");
const registry = require("../core/project-registry");

const MANIFEST = "na-hook.project.json";
const same = (a, b) => path.relative(a, b) === "";
const isFolder = dir => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const toolsDir = () => path.join(os.homedir(), ".na-hook", "tools");

/** The real path of dir, also when its last parts do not exist yet. */
function realPath(dir) {
  const target = path.resolve(dir);
  let parent = target;
  while (!fs.existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
  try { return path.join(fs.realpathSync(parent), path.relative(parent, target)); } catch { return target; }
}

function requireGame(dir) {
  if (typeof dir !== "string" || !dir.trim() || !isFolder(dir)) throw new AppError("GAME_MISSING", "game folder not found: " + dir);
  return fs.realpathSync(dir);
}

/** NIKKE's text and launcher sit next to NIKKE\game: the whole installation counts as the game. */
function gameFolder(game) {
  const install = path.dirname(path.dirname(game));
  return isFile(path.join(game, "nikke.exe")) && /[\\/]nikke[\\/]game$/i.test(game) && path.dirname(install) !== install ? install : game;
}

function requireSeparate(root, game) {
  const project = realPath(root), folder = gameFolder(game);
  if (isInside(project, folder) || isInside(folder, project)) throw new AppError("PROJECT_IN_GAME", "the project and the game must be separate folders");
  return project;
}

function readManifest(root) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8").replace(/^\uFEFF/, ""));
    return data && typeof data.game_root === "string" ? data : null;
  } catch { return null; }
}

/** A project's manifest and what is wrong with it: null | "PROJECT_MISSING" | "GAME_MISSING". */
function projectState(root) {
  const manifest = isFolder(root) ? readManifest(root) : null;
  return { manifest, error: !manifest ? "PROJECT_MISSING" : isFolder(manifest.game_root) ? null : "GAME_MISSING" };
}

/** readProject with codes the app knows. */
function openProject(root) {
  const { error } = projectState(root);
  if (error) throw new AppError(error, (error === "GAME_MISSING" ? "game folder not found for " : "project not found: ") + root);
  return require("../core/project").readProject(root);
}

/** "rpgmaker" | "renpy" | "nikke" | "unity" | "unreal" | "other" (Reverse:1999 is on hold: other). */
function gameEngine(dir, detected) {
  if (isFile(path.join(dir, "nikke.exe"))) return "nikke";
  if (isFile(path.join(dir, "reverse1999.exe"))) return "other";
  if (require("../engines/rpgmaker").detect(dir)) return "rpgmaker";
  if (require("../engines/renpy").detect(dir)) return "renpy";
  const { engines } = detected || require("../core/detect").detect(dir);
  return engines.includes("Unity") ? "unity" : engines.includes("Unreal") ? "unreal" : "other";
}

/** repak.exe in ~/.na-hook/tools serves every project. */
function useSharedRepak() {
  const shared = path.join(toolsDir(), "repak.exe");
  if (!process.env.NA_HOOK_REPAK && isFile(shared)) process.env.NA_HOOK_REPAK = shared;
}

const realTools = {
  python: () => Boolean(require("../core/fonts").findPython()),
  unity: () => require("../core/unity-python").unityReady(),
  unitySetup: () => Boolean(process.env.NA_HOOK_PYTHON) || require("../core/unity-python").canSetup(),
  nikke: () => { try { require("../games/nikke/nikke-python").nikkePython(); return true; } catch { return false; } },
  nikkeSetup: () => require("../games/nikke/nikke-python").canSetup(),
  repak: () => { useSharedRepak(); return Boolean(require("../engines/unreal").findRepak()); },
};

function missingTools(engine, tools) {
  if (engine === "renpy") return tools.python() ? [] : ["python"];
  if (engine === "unity") return tools.unity() ? [] : [tools.unitySetup() ? "unity-packages" : "python"];
  if (engine === "nikke") return tools.nikke() ? [] : [tools.nikkeSetup() ? "nikke-packages" : "python-311"];
  if (engine === "unreal") return tools.repak() ? [] : ["repak"];
  return [];
}

/** Throws TOOLS_MISSING, with the list, when the engine's tools are not there yet. */
function requireTools(engine, tools = realTools) {
  const missing = missingTools(engine, tools);
  if (missing.length) throw new AppError("TOOLS_MISSING", "missing tools: " + missing.join(", "), missing);
}

/** A folder under ~/.na-hook/projects that is free, or already holds this game's project. */
function suggestFolder(name, game) {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "game";
  const base = path.join(os.homedir(), ".na-hook", "projects", clean);
  for (let i = 1; ; i++) {
    const dir = i === 1 ? base : base + "-" + i;
    if (!fs.existsSync(dir)) return dir;
    const manifest = readManifest(dir);
    if (manifest ? same(realPath(manifest.game_root), game) : isFolder(dir) && !fs.readdirSync(dir).length) return dir;
  }
}

function inspectGame(gameDir, { tools = realTools } = {}) {
  let game = requireGame(gameDir);
  const { findNikke, checkNikke } = require("../games/nikke/nikke-folder");
  const nikke = findNikke(game);
  if (nikke) game = nikke;
  const detected = require("../core/detect").detect(game);
  const engine = gameEngine(game, detected);
  const isNikke = engine === "nikke";
  const candidates = isNikke ? ["nikke.exe"] : detected.exe_candidates.map(item => item.exe.split(path.sep).join("/"));
  const chosen = isNikke ? "nikke.exe" : detected.selected_exe && !detected.selected_exe.requires_confirmation ? detected.selected_exe.path.split(path.sep).join("/") : null;
  const name = isNikke ? "NIKKE" : path.basename(game) || "game";
  return {
    game_dir: game, name, engine, support: engine === "other" ? "agent" : "auto",
    missing: missingTools(engine, tools), note: engine === "unreal" ? "unreal-may-need-aes" : null,
    default_dir: suggestFolder(name, game), exe: chosen, exe_candidates: candidates,
    checks: isNikke ? checkNikke(game) : [], tools_dir: toolsDir(),
  };
}

/** Throws when a NIKKE folder fails a check. Without text, only files and layout count. */
function requireNikke(game, { text = false } = {}) {
  const failed = require("../games/nikke/nikke-folder").checkNikke(game).find(check => check.ok === false && (text || ["files", "layout"].includes(check.id)));
  if (failed) throw new AppError(failed.code, "NIKKE folder check failed (" + failed.id + "): " + game);
}

function createProject({ gameDir, dir, exe }) {
  let game = requireGame(gameDir);
  game = require("../games/nikke/nikke-folder").findNikke(game) || game;
  if (gameEngine(game, { engines: [] }) === "nikke") requireNikke(game);
  if (typeof dir !== "string" || !path.isAbsolute(dir)) throw new AppError("BAD_REQUEST", "the project folder must be a full path");
  const root = requireSeparate(dir, game);   // before anything is created
  const manifest = readManifest(root);
  if (manifest ? !same(realPath(manifest.game_root), game) : fs.existsSync(path.join(root, MANIFEST))) throw new AppError("PROJECT_EXISTS", "the folder already holds another project: " + root);
  const { App } = require("../cli/cli");
  const made = new App(game).projectInit({ game, dir: root, exe: exe || undefined });
  registry.addProjects(made.project_root);   // also shows a project that was hidden before
  return { root: made.project_root, created: made.created };
}

function isNikkeProject(root, manifest) {
  if (/(^|[\\/])nikke\.exe$/i.test(manifest.selected_exe || "")) return true;
  const { readTranslations } = require("../core/project-translation");
  const file = resolveWithin(root, manifest.outputs?.translations || "translations.json");
  return fs.existsSync(file) && readTranslations(file).strings.some(row => row.source_fn === "nikke-nkdb");
}

/** Point a project at its game's new folder, refusing another game. */
function setGame({ root, gameDir, confirmed }) {
  const { manifest } = projectState(root);
  if (!manifest) throw new AppError("PROJECT_MISSING", "project not found: " + root);
  let game = requireGame(gameDir);
  if (isNikkeProject(root, manifest)) {
    game = require("../games/nikke/nikke-folder").findNikke(game);
    if (!game) throw new AppError("GAME_MISMATCH", "this is a NIKKE project and the folder is not NIKKE: " + gameDir);
    requireSeparate(root, game);
    requireNikke(game);
  } else {
    requireSeparate(root, game);
    if (manifest.selected_exe) {
      if (!isFile(path.join(game, manifest.selected_exe))) throw new AppError("GAME_MISMATCH", manifest.selected_exe + " is not in " + game);
    } else if (confirmed !== true) throw new AppError("CONFIRM_GAME", "the project does not record its executable", { engine: gameEngine(game) });
  }
  const project = relinkGame(root, game);
  return { root: project.root, game_root: project.game_root };
}

function projectProgress({ root }) {
  openProject(root);
  return registry.projectProgress(root);
}

/** Keep the browser editor running until the worker is stopped; its address comes back as a step. */
async function runEditor({ root }, { step }) {
  const { url } = await require("../editor/server").startEditor(openProject(root));
  step(url);
  await new Promise(() => {});
}

const tasks = {
  "projects.inspect": ({ gameDir }) => inspectGame(gameDir),
  "projects.create": createProject,
  "projects.setGame": setGame,
  "projects.progress": projectProgress,
  "editor.run": runEditor,
};

function listProjects() {
  return registry.listProjects().map(root => {
    const { manifest, error } = projectState(root);
    return { root, name: path.basename(root), game_root: manifest?.game_root || null, error };
  });
}

function projectMethods({ pollMs = 2000 } = {}) {
  const known = new Map();      // root -> stamp last seen
  const progress = new Map();   // root -> { stamp, value: Promise }
  const editors = new Map();    // root -> Promise<url>
  let timer = null;
  const watch = ctx => {
    if (timer) return;
    timer = setInterval(() => {
      for (const [root, stamp] of known) {
        const now = registry.progressStamp(root);
        if (now !== stamp) { known.set(root, now); ctx.emit("project.changed", { root }); }
      }
    }, pollMs);
    ctx.onClose(() => clearInterval(timer));
  };
  const text = (value, name) => {
    if (typeof value !== "string" || !value.trim()) throw new AppError("BAD_REQUEST", name + " is required");
    return value;
  };
  return {
    "projects.list"(params, ctx) {
      const items = listProjects();
      const roots = new Set(items.map(item => item.root));
      for (const root of known.keys()) if (!roots.has(root)) known.delete(root);
      for (const root of roots) if (!known.has(root)) known.set(root, registry.progressStamp(root));
      watch(ctx);
      return items;
    },
    "projects.add": ({ dir }) => ({ added: registry.addProjects(text(dir, "dir")) }),
    "projects.hide": ({ root }) => { registry.hideProject(text(root, "root")); known.delete(root); return null; },
    "projects.progress"({ root }, ctx) {
      const stamp = registry.progressStamp(text(root, "root"));
      const kept = progress.get(root);
      if (kept?.stamp === stamp) return kept.value;
      const value = ctx.run("projects.progress", { root }).promise;
      progress.set(root, { stamp, value });
      value.catch(() => { if (progress.get(root)?.value === value) progress.delete(root); });
      return value;
    },
    "projects.inspect": (params, ctx) => ctx.run("projects.inspect", params).promise,
    "projects.create": (params, ctx) => ctx.run("projects.create", params).promise,
    "projects.setGame": (params, ctx) => ctx.run("projects.setGame", params).promise,
    "editor.open"({ root }, ctx) {
      if (!editors.has(text(root, "root"))) {
        const url = new Promise((resolve, reject) => {
          ctx.run("editor.run", { root }, { onStep: resolve }).promise.catch(error => { editors.delete(root); reject(error); });
        });
        editors.set(root, url);
      }
      return editors.get(root).then(url => ({ url }));
    },
  };
}

module.exports = { tasks, projectMethods, inspectGame, createProject, setGame, openProject, projectState, gameEngine, requireNikke, requireTools, realPath };
