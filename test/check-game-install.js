"use strict";
// Run with a project path and the JSON output of package --game.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readProject, resolveWithin } = require("../src/core/project");
const { hashFile } = require("../src/release/release");
const project = readProject(path.resolve(process.argv[2]));
const { installer_path: installer, manifest } = JSON.parse(fs.readFileSync(process.argv[3], "utf8").replace(/^\uFEFF/, ""));
const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "na-install-test-"));
const game = path.join(tmp, "game");
const journal = path.join(tmp, "journal");
const harness = path.join(tmp, "check.exe");
const run = action => execFileSync(harness, [action, installer, game, journal], { windowsHide: true, encoding: "utf8" }).trim();
const nikke = manifest.game_mode === "nikke";
const root = nikke ? path.resolve(project.game_root, "../..") : project.game_root;
function copy(relative, source) {
  const dest = resolveWithin(game, relative);
  fs.mkdirSync(path.dirname(dest), { recursive:true });
  fs.copyFileSync(source || resolveWithin(root, relative), dest);
}
try {
  fs.mkdirSync(game);
  execFileSync(path.join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
    ["/nologo", "/out:" + harness, path.join(__dirname,"fixtures/game-install-check.cs")]);
  copy(manifest.fingerprint.executable.path);
  for (const file of manifest.files) if (file.replace_sha256)
    copy(file.path, nikke ? path.join(project.root,"story/UI-vi/catalog.before") : undefined);
  for (const file of manifest.prerequisites || []) copy(file.path);
  if (nikke) {
    const catalog = manifest.files.at(-1);
    for (const file of manifest.files)
      copy(file.path, path.join(project.root, "story/UI-vi/package", path.basename(file.path)));
    assert.equal(run("uninstall"), "removed");
    assert.equal(hashFile(resolveWithin(game, catalog.path)), catalog.replace_sha256);
    for (const file of manifest.files) if (!file.replace_sha256) fs.unlinkSync(resolveWithin(game,file.path));
  }
  for (const reuse of nikke ? [false, true] : [false]) {
    if (reuse) for (const file of manifest.files) if (!file.replace_sha256)
      copy(file.path, path.join(project.root,"story/UI-vi/package",path.basename(file.path)));
    assert.equal(run("install"), "installed");
    assert.equal(run("install"), "already_installed");
    for (const file of manifest.files) assert.equal(hashFile(resolveWithin(game,file.path)),file.sha256);
    assert.equal(run("uninstall"),"removed");
    assert.equal(run("uninstall"),"not_installed");
    for (const file of manifest.files) {
      const dest = resolveWithin(game,file.path);
      if (file.replace_sha256 || reuse) assert.equal(hashFile(dest), file.replace_sha256 || file.sha256);
      else assert.ok(!fs.existsSync(dest));
    }
  }
  console.log("Verified",installer);
} finally {
  fs.rmSync(tmp, { recursive:true, force:true });
}
