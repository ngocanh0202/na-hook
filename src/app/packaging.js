"use strict";
// Build the installer that players run, from the desktop app. Uses the same builders and the same
// checks as `na-hook package` and MCP release_prepare; there is no way to skip a blocker here.

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { AppError } = require("./errors");
const { openProject, gameEngine, requireNikke, requireTools } = require("./projects");
const { appFor } = require("./jobs");

const PACKABLE = ["rpgmaker", "renpy", "unity", "unreal", "nikke"];
const STAGING = [["release", ".na-hook-package-"], ["story", "nikke-build-"]];   // followed by the process id of the builder

/** Known refusals of the builders, as codes the app can explain. */
function explain(error) {
  if (error instanceof AppError) return error;
  const message = String(error.message || error);
  if (/patch tested in place|already contains na-hook output/.test(message)) return new AppError("GAME_FILES_PATCHED", message);
  if (/old na-hook catalog patch/.test(message)) return new AppError("NIKKE_PATCHED", message);
  if (/No matching translated rows|nothing to package|No translated files|nikke_import first/i.test(message)) return new AppError("NOTHING_TO_PACKAGE", message);
  return error;
}

function findExecutable(project) {
  if (project.selected_exe) return { exe: project.selected_exe, candidates: [project.selected_exe] };
  if (gameEngine(project.game_root, { engines: [] }) === "nikke") return { exe: "nikke.exe", candidates: ["nikke.exe"] };
  const found = require("../core/detect").detect(project.game_root), slash = file => file.split(path.sep).join("/");
  return { exe: found.selected_exe && !found.selected_exe.requires_confirmation ? slash(found.selected_exe.path) : null, candidates: found.exe_candidates.map(item => slash(item.exe)) };
}

function packageOptions({ root }) {
  const project = openProject(root), engine = gameEngine(project.game_root);
  const supported = PACKABLE.includes(engine);
  const reason = !supported ? "engine" : require("../core/project-registry").projectProgress(root).translated ? null : "no-translations";
  const { exe, candidates } = supported ? findExecutable(project) : { exe: null, candidates: [] };
  return { supported: reason === null, reason, approved_only: supported && engine !== "nikke",
    risk: engine === "nikke" ? require("../games/nikke/nikke-proxy").RISK : null, exe, exe_candidates: candidates };
}

function countReasons(list) {
  const out = {};
  for (const reason of list) out[reason] = (out[reason] || 0) + 1;
  return out;
}

const fileInfo = file => ({ installer_path: file, size_bytes: fs.statSync(file).size, sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex") });

async function packageNikke(project, nikke) {
  requireNikke(project.game_root, { text: true });
  const built = await nikke.packageGame(project), held = {};
  for (const table of built.tables) for (const [reason, item] of Object.entries(table.held || {})) held[reason] = (held[reason] || 0) + item.count;
  return { ...fileInfo(built.installer_path), shipped: built.translated, untranslated: built.tables.reduce((total, table) => total + table.untranslated, 0), held, warnings: [], note: "nikke-data-version" };
}

async function packageTranslation({ root, requireApproved, exe, riskAccepted }, { step }, { nikke, tools } = {}) {
  let project = openProject(root);
  const engine = gameEngine(project.game_root);
  if (!PACKABLE.includes(engine)) throw new AppError("ENGINE_UNSUPPORTED", "no installer builder for this game: " + project.game_root);
  if (engine === "nikke" && riskAccepted !== true) throw new AppError("RISK_NOT_ACCEPTED", "the NIKKE risk was not accepted");
  requireTools(engine, tools);
  const found = exe ? { exe } : findExecutable(project);
  if (!found.exe) throw new AppError("EXE_REQUIRED", "choose the program that starts the game", { exe_candidates: found.candidates });
  if (found.exe !== project.selected_exe) project = require("../core/project").selectProjectExecutable(project, found.exe);
  try {
    step("build");
    if (engine === "nikke") return await packageNikke(project, nikke || require("../games/nikke/nikke"));
    const { releaseRows } = require("../release/patch-build");
    const { patchPreflight, packageRelease } = require("../release/package-release");
    const selection = releaseRows(project, { requireApproved });
    if (![...selection.bySource.values()].some(rows => rows.length)) throw new AppError("NOTHING_TO_PACKAGE", "no translated row can be packaged", { held: countReasons(selection.held.map(item => item.reason)) });
    const build = await appFor(project).patchBuild({ requireApproved });
    const preflight = patchPreflight(project);
    // The game's text is no longer what was extracted: it was updated, or the patch was copied into it.
    if (preflight.packaging_blockers.some(item => /source values are stale/.test(item))) throw new AppError("GAME_CHANGED", preflight.packaging_blockers.join("; "), preflight.packaging_blockers);
    if (preflight.packaging_blockers.length) throw new AppError("PACKAGE_BLOCKED", preflight.packaging_blockers.join("; "), preflight.packaging_blockers);
    step("package");
    const installer = packageRelease(project, null, { requireApproved, iconOptional: true });
    const held = countReasons(selection.held.map(item => item.reason));
    for (const reason of ["stale", "unmatched"]) if (build.counts[reason]) held[reason] = (held[reason] || 0) + build.counts[reason];
    return { ...fileInfo(installer.installer_path), shipped: build.counts.applied, untranslated: selection.untranslated.length, held,
      warnings: [...(build.engines.some(report => report.game_fonts?.advice) ? ["fonts"] : []), ...(installer.default_icon ? ["icon"] : [])], note: null };
  } catch (error) { throw explain(error); }
}

/** Remember which staging folders exist, so that a stopped job can remove the ones its own process made. */
function stagingCleaner(root) {
  const list = (pid = "") => STAGING.flatMap(([folder, name]) => {
    try { return fs.readdirSync(path.join(root, folder)).filter(item => item.startsWith(name + pid)).map(item => path.join(root, folder, item)); } catch { return []; }
  });
  const before = new Set(list());
  return pid => { for (const dir of pid ? list(pid + "-") : []) if (!before.has(dir)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };
}

const tasks = { "job.package": packageTranslation, "package.options": packageOptions };

const packageKind = ({ root, requireApproved, exe, riskAccepted }) => {
  if (typeof root !== "string" || !root) throw new AppError("BAD_REQUEST", "root is required");
  // Also refused here, before a worker starts: the app is not the only guard.
  if (fs.existsSync(path.join(openProject(root).game_root, "nikke.exe")) && riskAccepted !== true) throw new AppError("RISK_NOT_ACCEPTED", "the NIKKE risk was not accepted");
  return { key: root, payload: { root, requireApproved: requireApproved === true, exe: exe || null, riskAccepted: riskAccepted === true }, cleanup: stagingCleaner(root) };
};

const packageMethods = () => ({ "package.options": (params, ctx) => ctx.run("package.options", params).promise });

module.exports = { tasks, packageMethods, packageKind, packageTranslation, packageOptions, stagingCleaner, explain };
