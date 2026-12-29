"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { resolveWithin, withProjectLock, writeJsonAtomic } = require("../core/project");
const { getVerifiedProxy, inspectTestProxy, gameFingerprint, hashFile } = require("./release");
const { readTranslations, rowId } = require("../core/project-translation");
const { selectRows, capIds, ROLLBACK } = require("./release-rows");
const { TranslateModule } = require("../core/translate");
const { routeGuidance } = require("./release-route");
const { TSV_NAME } = require("../runtime/native-gen");

const INSTALLER_SOURCES = ["InstallTransaction.cs", "InstallerForm.cs"];
// Files under <project>/release/patch mirror the game folder: each one is added to the
// game, or replaces the game file at the same relative path (original backed up by the installer).
const PATCH_DIR = "patch";
const MAX_PATCH_BYTES = 1024 * 1024 * 1024;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const slash = p => p.split(path.sep).join("/");

/** release/patch.json: files the game creates from patch files (e.g. Ren'Py .rpyc), removed on uninstall. */
function generatedPath(project) {
  return resolveWithin(project.root, path.join(project.outputs.release, "patch.json"));
}

function readGenerated(project) {
  const file = generatedPath(project);
  if (!fs.existsSync(file)) return [];
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(data.generated) || data.generated.some(item => typeof item !== "string")) throw new Error("invalid " + file);
  return data.generated;
}

function patchRoot(project) {
  return resolveWithin(project.root, path.join(project.outputs.release, PATCH_DIR));
}

/** List the patch files staged for the release: [{path, source, replace_sha256?}]. */
// Files only na-hook creates (Ren'Py script, Unreal patch pak, bundled font).
const KNOWN_OUTPUT = /^(zz_na_hook_vi\.rpyc?|zz_na-hook_P\.pak|na_hook_vi\.[a-z0-9]+)$/i;

function collectPatch(project) {
  const root = patchRoot(project);
  if (!fs.existsSync(root)) return [];
  const out = [];
  let total = 0;
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error("links are not allowed in the release patch: " + full);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile()) continue;
      const relative = slash(path.relative(root, full));
      total += fs.statSync(full).size;
      if (total > MAX_PATCH_BYTES) throw new Error("release patch exceeds 1 GiB");
      const gameFile = resolveWithin(project.game_root, relative);
      const item = { path: relative, source: full };
      if (fs.existsSync(gameFile)) {
        if (!fs.statSync(gameFile).isFile()) throw new Error("patch file collides with a game folder: " + relative);
        // The game folder must hold the ORIGINAL files: the installer restores them on uninstall.
        if (KNOWN_OUTPUT.test(path.basename(relative)))
          throw new Error("the game folder already contains na-hook output " + relative + " (patch tested in place?): restore the original game files, then package again");
        item.replace_sha256 = hashFile(gameFile);
        if (item.replace_sha256 === hashFile(full))
          throw new Error("game file " + relative + " is identical to the patch (patch tested in place?): restore the original game files, then package again");
      }
      out.push(item);
    }
  })(root);
  return out;
}

function checkPatchBuild(project, files) {
  const buildFile = generatedPath(project);
  if (!fs.existsSync(buildFile)) return null;
  const build = JSON.parse(fs.readFileSync(buildFile, "utf8"));
  if (build.files && JSON.stringify(build.files) !== JSON.stringify(files)) {
    throw new Error("staged patch or original files have changed since patch build; rebuild the patch");
  }
  return build;
}

function describePatch(patch) {
  return patch.map(item => ({
    path: item.path, operation: item.replace_sha256 ? "replace" : "add",
    original_sha256: item.replace_sha256 || null, patch_sha256: hashFile(item.source),
  }));
}

function patchPreflight(project, { observed, proxy } = {}) {
  const patch = collectPatch(project);
  const files = describePatch(patch);
  const build = checkPatchBuild(project, files);
  const guidance = routeGuidance(project, { proxy, files });
  const blockers = [...guidance.blockers];
  if (!files.length) blockers.push("no staged offline patch files");
  if (build?.counts?.stale) blockers.push("source values are stale; refresh translations before verifying");
  try {
    for (const adapter of require("../games")) adapter.validateRelease?.(patch, null);
  } catch (error) { blockers.push(error.message); }
  const evidence = resolveWithin(project.root, path.join(project.outputs.release, "patch-evidence.json"));
  const snapshot = { files, fingerprint: guidance.fingerprint };
  const checks = ["dialogue", "menus", "vietnamese_glyphs", "uninstall"];
  if (observed !== undefined) {
    if (blockers.length) throw new Error(blockers.join("; "));
    if (checks.some(key => typeof observed?.[key] !== "string" || !observed[key].trim())) {
      throw new Error("record game-copy observations for dialogue, menus, Vietnamese glyphs, and uninstall");
    }
    const observations = Object.fromEntries(checks.map(key => [key, observed[key].trim()]));
    withProjectLock(project.root, () => writeJsonAtomic(evidence, { ...snapshot, observations }));
  }
  const saved = fs.existsSync(evidence) ? JSON.parse(fs.readFileSync(evidence, "utf8")) : null;
  const verified = !blockers.length && Boolean(saved) &&
    JSON.stringify({ files: saved.files, fingerprint: saved.fingerprint }) === JSON.stringify(snapshot) &&
    checks.every(key => typeof saved.observations?.[key] === "string" && saved.observations[key].trim());
  return {
    ...guidance, files, counts: build?.counts || null, verified,
    packaging_blockers: blockers,
    observations: verified ? saved.observations : null,
    blockers: verified ? [] : [...blockers, "verify dialogue, menus, Vietnamese glyphs, and install/uninstall on a game copy"],
  };
}

function proxyPayloads(project, verified, { requireApproved = false, testTranslations } = {}) {
  const translations = testTranslations || readTranslations(resolveWithin(project.root, project.outputs.translations));
  const translator = new TranslateModule();
  const { ship: current, held } = selectRows(translations.strings, { requireApproved, strictTags: !testTranslations });
  const invalid = capIds(held.filter(item => item.reason === "invalid").map(item => ({ id: rowId(item.row), error: item.error })));
  const selected = new Map();
  for (const row of current) {
    if (selected.has(row.key) && selected.get(row.key).value !== row.value) throw new Error("conflicting translations for the same runtime key: " + row.key);
    selected.set(row.key, row);
  }
  if (!selected.size) throw new Error("no reviewed translations to package");
  const stub = fs.readFileSync(resolveWithin(project.root, verified.file));
  if (hash(stub) !== verified.sha256) throw new Error("verified DLL changed before packaging");
  if (!/^[^/\\:\x00-\x1f]+\.dll$/i.test(verified.destination)) throw new Error("invalid verified DLL destination");
  return { invalid, payloads: [
    { path: verified.destination, data: stub },
    { path: TSV_NAME, data: Buffer.from(translator.proxyTSV([...selected.values()]).text, "utf8") },
  ] };
}

/**
 * Build the release manifest and payloads.
 * verified: result of getVerifiedProxy (or null for a patch-only release).
 * patch: result of collectPatch (defaults to the project's release/patch folder).
 */
function prepareRelease(project, verified, patch = collectPatch(project), { requireApproved = false, testTranslations } = {}) {
  for (const adapter of require("../games")) adapter.validateRelease?.(patch, testTranslations && !verified?.evidence ? null : verified);
  if (patch.length) checkPatchBuild(project, describePatch(patch));
  const proxy = verified ? proxyPayloads(project, verified, { requireApproved, testTranslations }) : null;
  const entries = proxy ? proxy.payloads : [];
  for (const item of patch) entries.push({ path: item.path, data: fs.readFileSync(item.source), replace_sha256: item.replace_sha256 });
  if (!entries.length) throw new Error("nothing to package: verify a DLL adapter (--proxy) or build engine patch files into " + path.join(project.outputs.release, PATCH_DIR));
  return { ...assemble(project, entries, verified, patch.length, testTranslations), ...(proxy ? { invalid: proxy.invalid } : {}) };
}

function assemble(project, entries, verified, staged, testTranslations) {
  if (!entries.length) throw new Error("No translated files to package");
  const seen = new Set();
  for (const entry of entries) {
    const key = entry.path.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) throw new Error("the release contains the same file twice: " + entry.path);
    seen.add(key);
  }
  const fingerprint = verified ? verified.fingerprint : gameFingerprint(project);
  const generated = staged ? readGenerated(project).filter(item => !seen.has(item.toLowerCase())) : [];
  if (seen.has(fingerprint.executable.path.toLowerCase())) throw new Error("the release must not replace the game executable");
  const manifest = {
    release_id: randomUUID(),
    fingerprint,
    ...(testTranslations ? { test_installer: true } : {}),
    ...(verified ? { proxy: { sha256: verified.sha256, runtime: verified.runtime } } : {}),
    ...(generated.length ? { generated } : {}),
    files: entries.map((entry, index) => ({
      path: entry.path, sha256: hash(entry.data), resource: "payload." + index,
      ...(entry.replace_sha256 ? { replace_sha256: entry.replace_sha256 } : {}),
    })),
  };
  return { manifest, payloads: entries.map(entry => entry.data) };
}

function execute(exe, args, options) {
  const proc = spawnSync(exe, args, { windowsHide: true, encoding: "utf8", timeout: 300000, ...options });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(path.basename(exe) + " failed: " + (proc.stderr || proc.stdout || proc.status));
}

function compiler() {
  const systemRoot = process.env.SystemRoot || "C:/Windows";
  for (const framework of ["Framework64", "Framework"]) {
    const exe = path.join(systemRoot, "Microsoft.NET", framework, "v4.0.30319", "csc.exe");
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error("Windows .NET Framework C# compiler is unavailable");
}

function copyIcon(gameExe, target, stage) {
  const source = path.join(__dirname, "..", "runtime", "native", "installer", "GameIconReader.cs");
  execute(compiler(), ["/nologo", "/out:icon-reader.exe", source], { cwd: stage });
  execute(path.join(stage, "icon-reader.exe"), [gameExe, target]);
}

/** proxy: project-relative DLL (optional when release/patch has files). iconOptional: a game without an icon gets Windows' default one. */
function packageRelease(project, proxy, { icon, requireApproved = false, testTranslations, iconOptional = false } = {}) {
  if (process.platform !== "win32") throw new Error("Windows is required to build the installer");
  let verified = null;
  if (proxy) {
    const guidance = routeGuidance(project, { proxy });
    if (guidance.online && !guidance.proxy) throw new Error(guidance.blockers.join("; "));
    verified = testTranslations && !guidance.online && !guidance.proxy
      ? inspectTestProxy(project, proxy)
      : getVerifiedProxy(project, proxy);
  }
  const prepared = prepareRelease(project, verified, undefined, { requireApproved, testTranslations });
  return { ...compile(project, prepared, icon, undefined, { iconOptional }), ...(prepared.invalid ? { invalid: prepared.invalid } : {}), rollback: ROLLBACK.patch };
}

/** <release>/<name>.exe, or <name>-2.exe ...: an installer already given to players is never overwritten: versions without an installed-file record can only be removed with it. */
function freeName(release, name) {
  for (let n = 1; ; n++) {
    const file = path.join(release, name + (n > 1 ? "-" + n : "") + ".exe");
    if (!fs.existsSync(file)) return file;
  }
}

function compile(project, { manifest, payloads }, icon, name, { iconOptional = false } = {}) {
  const testTranslations = manifest.test_installer;
  const release = resolveWithin(project.root, project.outputs.release);
  fs.mkdirSync(release, { recursive: true });
  const stage = fs.mkdtempSync(path.join(release, ".na-hook-package-" + process.pid + "-"));
  try {
    for (const source of INSTALLER_SOURCES) fs.copyFileSync(path.join(__dirname, "..", "runtime", "native", "installer", source), path.join(stage, source));
    const iconFile = path.join(stage, "game.ico");
    let hasIcon = true;
    if (icon) fs.copyFileSync(resolveWithin(project.root, icon), iconFile);
    else {
      try { copyIcon(resolveWithin(project.game_root, manifest.fingerprint.executable.path), iconFile, stage); }
      catch (error) {
        if (!iconOptional || !/no embedded icon/.test(error.message)) throw error;
        hasIcon = false;
      }
    }

    fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest), "utf8");
    for (const [index, payload] of payloads.entries()) fs.writeFileSync(path.join(stage, "payload." + index), payload);
    const args = [
      "/nologo", "/codepage:65001", "/target:winexe", "/main:NaHook.Installer.InstallerForm", "/out:installer.exe", ...(hasIcon ? ["/win32icon:game.ico"] : []),
      "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll", "/resource:manifest.json,manifest.json",
      ...manifest.files.map(entry => "/resource:" + entry.resource + "," + entry.resource), ...INSTALLER_SOURCES,
    ];
    // A response file keeps large patch releases under the Windows command-line limit.
    fs.writeFileSync(path.join(stage, "build.rsp"), args.map(arg => '"' + arg + '"').join("\r\n"), "utf8");
    execute(compiler(), ["@build.rsp"], { cwd: stage });
    const finalPath = name ? freeName(release, name) : resolveWithin(project.root, path.join(release, (testTranslations ? "na-hook-test-" : "na-hook-") + manifest.release_id + ".exe"));
    fs.renameSync(path.join(stage, "installer.exe"), finalPath);
    return {
      installer_path: finalPath, release_id: manifest.release_id, manifest, ...(hasIcon ? {} : { default_icon: true }),
      summary: { added: manifest.files.filter(f => !f.replace_sha256).map(f => f.path), replaced: manifest.files.filter(f => f.replace_sha256).map(f => f.path) },
    };
  } finally {
    if (path.dirname(fs.realpathSync(stage)) !== fs.realpathSync(release)) throw new Error("unexpected package staging path");
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { assemble, compile, copyIcon, freeName, prepareRelease, packageRelease, proxyPayloads, collectPatch, describePatch, patchPreflight, patchRoot, generatedPath, PATCH_DIR };
