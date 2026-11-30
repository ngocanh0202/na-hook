"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject, writeJsonAtomic } = require("../src/project");

assert.ok(fs.existsSync(path.join(__dirname, "../src/package-release.js")), "package manifest is available");
const { prepareRelease } = require("../src/package-release");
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
  console.log("Release manifest rejects bad translations and changed DLLs, and stages valid project output");
} finally {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
}
