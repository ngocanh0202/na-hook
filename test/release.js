"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject, writeJsonAtomic } = require("../src/core/project");

assert.ok(fs.existsSync(path.join(__dirname, "../src/release/package-release.js")), "package manifest is available");
const { prepareRelease } = require("../src/release/package-release");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-release-"));
try {
  const game = path.join(root, "game");
  const dir = path.join(root, "project");
  for (const target of [game, dir]) fs.mkdirSync(target);
  const project = initProject(dir, game);
  const translations = path.join(dir, project.outputs.translations);
  const exe = path.join(game, "Game.exe");
  const dll = path.join(dir, "Adapter.dll");
  fs.writeFileSync(exe, "fixture executable");
  fs.writeFileSync(dll, "fixture DLL");
  const verified = {
    file: dll, destination: "Adapter.dll", sha256: "4c2d6799f0784edb9936c740e43d041222d07947dd76a6c98c80265ef7cd3c5c", runtime: "managed",
    fingerprint: { executable: { path: "Game.exe", sha256: "2".repeat(64), bits: 64 } },
  };
  const sha = require("node:crypto").createHash("sha256").update("fixture DLL").digest("hex");
  verified.sha256 = sha;
  writeJsonAtomic(translations, { strings: [{ key: "Hello {0}", value: "Xin chào" }] });
  assert.throws(() => prepareRelease(project, verified), /translation/i);
  writeJsonAtomic(translations, { strings: [
    { key: "Hello {0}", value: "Xin chào {0}" },
    { key: "Changed source", value: "Bản cũ", status: "needs_review" },
  ] });
  assert.throws(() => prepareRelease(project, { ...verified, sha256: "0".repeat(64) }), /changed/i);
  const prepared = prepareRelease(project, verified);
  assert.equal(prepared.manifest.fingerprint.executable.path, "Game.exe");
  assert.deepEqual(prepared.manifest.files.map(item => [item.path, item.resource]), [["Adapter.dll", "payload.0"], ["na-hook-translations.tsv", "payload.1"]]);
  assert.equal(prepared.manifest.files[0].sha256, sha);
  assert.equal(prepared.payloads[1].toString("utf8"), "Hello {0}\tXin chào {0}\n");
  assert.deepEqual(fs.readdirSync(game), ["Game.exe"]);

  // Patch files mirror the game folder: new files are added, existing ones are replaced.
  const { collectPatch } = require("../src/release/package-release");
  const { makePeImage } = require("./fixtures/pe-images");
  fs.writeFileSync(exe, makePeImage(64));
  project.selected_exe = "Game.exe";
  fs.mkdirSync(path.join(game, "data"));
  fs.writeFileSync(path.join(game, "data", "Map001.json"), "original map");
  const patch = path.join(dir, project.outputs.release, "patch");
  fs.mkdirSync(path.join(patch, "data"), { recursive: true });
  fs.writeFileSync(path.join(patch, "data", "Map001.json"), "translated map");
  fs.writeFileSync(path.join(patch, "fonts.css"), "new file");
  const staged = collectPatch(project);
  assert.deepEqual(staged.map(item => [item.path, Boolean(item.replace_sha256)]), [["data/Map001.json", true], ["fonts.css", false]]);
  const patchOnly = prepareRelease(project, null);
  assert.equal(patchOnly.manifest.proxy, undefined);
  assert.equal(patchOnly.manifest.files[0].replace_sha256, require("node:crypto").createHash("sha256").update("original map").digest("hex"));
  assert.equal(patchOnly.payloads[0].toString(), "translated map");
  const combined = prepareRelease(project, verified);
  assert.deepEqual(combined.manifest.files.map(item => item.path), ["Adapter.dll", "na-hook-translations.tsv", "data/Map001.json", "fonts.css"]);
  // The game folder must hold the originals: a patch tested in place is refused.
  fs.writeFileSync(path.join(game, "data", "Map001.json"), "translated map");
  assert.throws(() => collectPatch(project), /identical to the patch/);
  fs.writeFileSync(path.join(game, "data", "Map001.json"), "original map");
  fs.writeFileSync(path.join(patch, "zz_na_hook_vi.rpy"), "init 999 python: pass");
  fs.writeFileSync(path.join(game, "zz_na_hook_vi.rpy"), "older patch");
  assert.throws(() => collectPatch(project), /already contains na-hook output/);
  fs.unlinkSync(path.join(game, "zz_na_hook_vi.rpy"));
  fs.unlinkSync(path.join(patch, "zz_na_hook_vi.rpy"));
  fs.writeFileSync(path.join(patch, "Game.exe"), "no");
  assert.throws(() => prepareRelease(project, null), /executable/);
  fs.rmSync(patch, { recursive: true });
  assert.throws(() => prepareRelease(project, null), /nothing to package/);
  console.log("Release manifest rejects bad translations and changed DLLs, and stages valid project output");
} finally {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
}
