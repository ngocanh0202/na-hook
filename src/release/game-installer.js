"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { resolveWithin } = require("../core/project");
const { gameFingerprint, hashFile } = require("./release");
const { assemble, compile, packageRelease } = require("./package-release");
const { approvedBySource, buildPatch } = require("./patch-build");
const { isReleasable, readTranslations } = require("../core/project-translation");
const { TranslateModule } = require("../core/translate");
const reverse = require("../games/reverse1999/reverse1999");

function python(args, edits) {
  const result = execFileSync(process.env.NA_HOOK_PYTHON || process.env.PYTHON || "python",
    ["-X", "utf8", path.join(__dirname, "..", "py", "game_payload.py"), ...args],
    { input: JSON.stringify(edits), encoding: "utf8", windowsHide: true });
  return JSON.parse(result).result;
}

function shadow(project, options) {
  const relative = "Shadow Tactics_Data/resources.assets";
  const source = resolveWithin(project.game_root, relative);
  const original = hashFile(source);
  const edits = Object.create(null);
  const validator = new TranslateModule();
  let invalid = 0;
  for (const row of readTranslations(resolveWithin(project.root, project.outputs.translations)).strings) {
    if (!isReleasable(row, options) || row.source_fn !== "unity" || !row.value.trim()) continue;
    const [locator, key] = JSON.parse(row.source_ref.locator);
    const name = /^TextAsset:(.+)@resources\.assets$/.exec(locator)?.[1];
    if (!name || key !== row.key) continue;
    if (!validator.validate([row], { strictTags: true }).valid) { invalid++; continue; }
    (edits[name] ??= Object.create(null))[key] = row.value;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "na-unity-"));
  try {
    const target = path.join(tmp, "resources.assets");
    const applied = python(["unity", source, target], edits);
    return { applied, invalid, entries: [{ path: relative, data: fs.readFileSync(target), replace_sha256: original }] };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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

function nikke(project) {
  const folder = resolveWithin(project.root, "story/UI-vi");
  const root = path.resolve(project.game_root, "../..");
  const cache = "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus/";
  const before = hashFile(resolveWithin(folder, "catalog.before"));
  const after = hashFile(resolveWithin(folder, "package/catalog.ndb"));
  const current = hashFile(resolveWithin(root, cache + "catalog.ndb"));
  if (before === after || ![before, after].includes(current))
    throw new Error("NIKKE catalog does not match the UI snapshot. Rebuild it from the current game version.");
  const { names, originals } = python(["nikke", folder, resolveWithin(root, cache + "raw")]);
  const entries = names.map(name => ({
    path: cache + "raw/" + name, data: fs.readFileSync(resolveWithin(folder, "package/" + name)),
  }));
  // Switch the catalog last so reverse-order uninstall restores it first.
  entries.push({ path: cache + "catalog.ndb", data: fs.readFileSync(resolveWithin(folder, "package/catalog.ndb")),
    replace_sha256: before });
  const exe = path.relative(root, path.join(project.game_root, "nikke.exe"));
  if (exe.replaceAll("\\", "/").toLowerCase() !== "nikke/game/nikke.exe") throw new Error("Unexpected NIKKE installation layout");
  const prerequisites = originals.map(file => ({ ...file, path: cache + "raw/" + file.path }));
  return { entries, prerequisites, previous: fs.readFileSync(resolveWithin(folder, "catalog.before")), project: { ...project, game_root: root, selected_exe: exe } };
}

function buildInstaller(project, mode, requireApproved = false) {
  const options = { requireApproved };
  if (mode === "offline") {
    const { counts } = buildPatch(project, options);
    if (!counts.applied) throw new Error("No matching translated rows to package");
    return { ...packageRelease(project, null, { ...options, testTranslations: true }), counts };
  }
  const exe = gameFingerprint(project).executable.path.toLowerCase();
  const expected = { shadow: "shadow tactics.exe", reverse1999: "reverse1999.exe", nikke: "nikke.exe" };
  if (expected[mode] !== exe) throw new Error("Choose shadow, reverse1999, nikke or offline for the matching project");
  if (mode === "nikke" && requireApproved) throw new Error("NIKKE snapshot has no row approval metadata");
  const result = { shadow, reverse1999: reverseFiles, nikke }[mode](project, options);
  const target = result.project || project;
  const prepared = assemble(target, result.entries, null, false, true);
  prepared.manifest.game_mode = mode;
  if (result.previous) {
    prepared.manifest.prerequisites = result.prerequisites;
    prepared.previous = result.previous;
  }
  return { ...compile(target, prepared), applied: result.applied, invalid: result.invalid };
}

module.exports = { buildInstaller };
