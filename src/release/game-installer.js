"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWithin } = require("../core/project");
const { gameFingerprint, hashFile } = require("./release");
const { assemble, compile, packageRelease } = require("./package-release");
const { approvedBySource, buildPatch } = require("./patch-build");
const reverse = require("../games/reverse1999/reverse1999");
const nikkeGame = require("../games/nikke/nikke");
const proxy = require("../games/nikke/nikke-proxy");

const sha256 = data => createHash("sha256").update(data).digest("hex");

/** Local date as YYYY-MM-DD. */
function today(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
}

function reverseFiles(project, options) {
  let applied = 0;
  const entries = [];
  for (const [relative, rows] of approvedBySource(project, options)) {
    const login = relative === reverse.LOGIN_SOURCE;
    if (!login && !/^reverse1999_Data\/StreamingAssets\/(Windows|PersistentRoot)\/configs\/language\/json_language_(server_)?en\.json\.dat$/.test(relative)) continue;
    const source = resolveWithin(project.game_root, relative);
    const original = hashFile(source);
    const changes = rows.filter(row => row.key !== row.value && row.value.trim());
    const patch = login ? reverse.buildLoginSidecar(source, changes)
      : reverse.patchLanguage(fs.readFileSync(source), reverse.languageTableName(source), changes);
    if (!patch.applied) continue;
    applied += patch.applied;
    entries.push({ path: relative, data: login ? Buffer.from(patch.payload) : patch.data, replace_sha256: original });
  }
  return { entries, applied };
}

async function nikke(project) {
  const root = path.resolve(project.game_root, "../..");
  const inRoot = file => path.relative(root, file).replaceAll("\\", "/");
  const exe = inRoot(path.join(project.game_root, "nikke.exe"));
  if (exe.toLowerCase() !== "nikke/game/nikke.exe") throw new Error("Unexpected NIKKE installation layout");
  if (nikkeGame.catalogState(project).patched) throw new Error("the game has an old na-hook catalog patch: nikke_restore first");
  const at = proxy.paths(project.game_root);
  const original = proxy.gameLibrary(project.game_root);
  return nikkeGame.withBuildFolder(project, async folder => {
    const { result, reports } = await nikkeGame.buildTables(project, folder);
    const failed = reports.filter(item => item.status === "failed");
    if (failed.length) throw new Error("not packaged, these tables could not be built: " + failed.map(item => item.table + " (" + item.error + ")").join("; "));
    const ready = result.tables.filter(item => item.status === "ready");
    if (!ready.length) throw new Error("No matching translated rows to package");
    const { raw } = nikkeGame.cachePaths(project);
    const entries = ready.map(item => ({ path: inRoot(path.join(at.tables, item.file)), data: fs.readFileSync(path.join(folder, item.file)) }));
    entries.push({ path: inRoot(at.original), data: original });
    // The library is switched last, so uninstall (reverse order) puts it back first.
    entries.push({ path: inRoot(at.library), data: fs.readFileSync(proxy.BUNDLED), replace_sha256: sha256(original) });
    // The tables this package was built from: another game version would ignore the translation.
    const prerequisites = ready.map(item => ({ path: inRoot(path.join(raw, item.source)), sha256: hashFile(path.join(raw, item.source)) }));
    return { entries, prerequisites, applied: result.changes, tables: reports, name: "NIKKE-Viet-hoa-" + today(), project: { ...project, game_root: root, selected_exe: exe } };
  });
}

async function buildInstaller(project, mode, requireApproved = false) {
  const options = { requireApproved };
  if (mode === "offline") {
    const { counts } = buildPatch(project, options);
    if (!counts.applied) throw new Error("No matching translated rows to package");
    return { ...packageRelease(project, null, { ...options, testTranslations: true }), counts };
  }
  // NIKKE has one known executable: no need to pick it with profile --exe first.
  const exe = gameFingerprint(mode === "nikke" && !project.selected_exe ? { ...project, selected_exe: "nikke.exe" } : project).executable.path.toLowerCase();
  const expected = { reverse1999: "reverse1999.exe", nikke: "nikke.exe" };
  if (expected[mode] !== exe) throw new Error("Choose offline, or reverse1999 / nikke for the matching game");
  if (mode === "nikke" && requireApproved) throw new Error("--require-approved is not supported for NIKKE");
  const result = await { reverse1999: reverseFiles, nikke }[mode](project, options);
  const target = result.project || project;
  const prepared = assemble(target, result.entries, null, false, mode !== "nikke");
  prepared.manifest.game_mode = mode;
  if (result.prerequisites) prepared.manifest.prerequisites = result.prerequisites;
  return { ...compile(target, prepared, undefined, result.name), applied: result.applied, ...(result.tables ? { tables: result.tables } : {}) };
}

module.exports = { buildInstaller };
