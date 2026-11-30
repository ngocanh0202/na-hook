"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { resolveWithin } = require("./project");
const { getVerifiedProxy } = require("./release");
const { readTranslations } = require("./project-translation");
const { TranslateModule } = require("./translate");
const { TSV_NAME } = require("./native-gen");

const INSTALLER_SOURCES = ["InstallTransaction.cs", "InstallerForm.cs"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function prepareRelease(project, verified) {
  const translations = readTranslations(resolveWithin(project.root, project.outputs.translations));
  const translator = new TranslateModule();
  const current = translations.strings.filter(row => row.status !== "needs_review" && !row.source_missing);
  const validation = translator.validate({ ...translations, strings: current }, { strictTags: true });
  if (!validation.valid) throw new Error("translation validation failed: " + validation.errors.join(" | "));
  const selected = new Map();
  for (const row of current) {
    if (!row.value) continue;
    if (selected.has(row.key) && selected.get(row.key).value !== row.value) throw new Error("conflicting translations for the same runtime key: " + row.key);
    selected.set(row.key, row);
  }
  if (!selected.size) throw new Error("no reviewed translations to package");
  const stub = fs.readFileSync(resolveWithin(project.root, verified.file));
  if (hash(stub) !== verified.sha256) throw new Error("verified DLL changed before packaging");
  if (!/^[^/\\:\x00-\x1f]+\.dll$/i.test(verified.destination)) throw new Error("invalid verified DLL destination");
  const payloads = [stub, Buffer.from(translator.proxyTSV([...selected.values()]).text, "utf8")];
  const manifest = {
    release_id: randomUUID(),
    fingerprint: verified.fingerprint,
    proxy: { sha256: verified.sha256, runtime: verified.runtime },
    files: [verified.destination, TSV_NAME].map((filename, index) => ({
      path: filename, sha256: hash(payloads[index]), resource: "payload." + index,
    })),
  };
  return { manifest, payloads };
}

function execute(exe, args, options) {
  const proc = spawnSync(exe, args, { windowsHide: true, encoding: "utf8", timeout: 120000, ...options });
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
  const source = path.join(__dirname, "native", "installer", "GameIconReader.cs");
  execute(compiler(), ["/nologo", "/out:icon-reader.exe", source], { cwd: stage });
  execute(path.join(stage, "icon-reader.exe"), [gameExe, target]);
}

function packageRelease(project, proxy, { icon } = {}) {
  if (process.platform !== "win32") throw new Error("Windows is required to build the installer");
  const verified = getVerifiedProxy(project, proxy);
  const { manifest, payloads } = prepareRelease(project, verified);
  const release = resolveWithin(project.root, project.outputs.release);
  fs.mkdirSync(release, { recursive: true });
  const stage = fs.mkdtempSync(path.join(release, ".na-hook-package-"));
  try {
    for (const source of INSTALLER_SOURCES) fs.copyFileSync(path.join(__dirname, "native", "installer", source), path.join(stage, source));
    const iconFile = path.join(stage, "game.ico");
    if (icon) fs.copyFileSync(resolveWithin(project.root, icon), iconFile);
    else copyIcon(resolveWithin(project.game_root, manifest.fingerprint.executable.path), iconFile, stage);

    fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(manifest), "utf8");
    for (const [index, payload] of payloads.entries()) fs.writeFileSync(path.join(stage, "payload." + index), payload);
    const args = [
      "/nologo", "/codepage:65001", "/target:winexe", "/main:NaHook.Installer.InstallerForm", "/out:installer.exe", "/win32icon:game.ico",
      "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll", "/resource:manifest.json,manifest.json",
      ...manifest.files.map(entry => "/resource:" + entry.resource + "," + entry.resource), ...INSTALLER_SOURCES,
    ];
    execute(compiler(), args, { cwd: stage });
    const finalPath = resolveWithin(project.root, path.join(release, "na-hook-" + manifest.release_id + ".exe"));
    fs.renameSync(path.join(stage, "installer.exe"), finalPath);
    return { installer_path: finalPath, release_id: manifest.release_id, manifest };
  } finally {
    if (path.dirname(fs.realpathSync(stage)) !== fs.realpathSync(release)) throw new Error("unexpected package staging path");
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { prepareRelease, packageRelease };
