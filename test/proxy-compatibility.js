"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { initProject } = require("../src/core/project");
const native = require("../src/runtime/native-gen");
const { compileOfflineApp } = require("./fixtures/offline-localization");

if (process.platform !== "win32") {
  console.log("Skipped offline adapter fixture (Windows compiler required)");
  process.exit(0);
}

assert.equal(typeof native.buildProxy, "function", "project proxy builds should be supported");
const { verifyProxy, getVerifiedProxy } = require("../src/release/release");
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-proxy-fixture-"));
const game = path.join(sandbox, "Game Fixture");
const work = path.join(sandbox, "Translation Work");
const adapter = "OfflineLocalizationAdapter.dll";
const executable = path.join(game, "OfflineLocalizationApp.exe");
const digest = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");

try {
  fs.mkdirSync(game);
  fs.mkdirSync(work);
  compileOfflineApp(executable);
  const project = initProject(work, game, { exe: path.basename(executable) });
  fs.copyFileSync(path.join(__dirname, "fixtures", "offline-localization-adapter.cs"), path.join(work, "adapter.cs"));
  const recipe = path.join(work, "recipe.json");
  fs.writeFileSync(recipe, JSON.stringify({ source: "adapter.cs", output: adapter, runtime: "managed", bits: 64 }));
  assert.throws(() => native.buildProxy(project, "../recipe.json"), /outside/);
  const built = native.buildProxy(project, "recipe.json");
  assert.equal(built.file, path.join(work, adapter));
  assert.equal(built.bits, 64);
  assert.throws(() => getVerifiedProxy(project, built.file), /verify|compatibility/);
  assert.throws(() => verifyProxy(project, built.file), /evidence/);

  const stage = path.join(sandbox, "Smoke Stage");
  fs.mkdirSync(stage);
  fs.copyFileSync(executable, path.join(stage, path.basename(executable)));
  fs.copyFileSync(built.file, path.join(stage, adapter));
  fs.writeFileSync(path.join(stage, native.TSV_NAME), "Hello\tXin chao\n");
  const smoke = spawnSync(path.join(stage, path.basename(executable)), { encoding: "utf8", cwd: stage });
  assert.equal(smoke.status, 0, smoke.error?.message || smoke.stderr);
  assert.equal(smoke.stdout.trim(), "Xin chao");
  assert.deepEqual(fs.readdirSync(game), [path.basename(executable)]);
  const evidence = {
    fingerprint: { executable: { path: path.basename(executable), sha256: digest(executable), bits: 64 } },
    sha256: digest(built.file), runtime: "managed", smoke: { passed: true, observed: smoke.stdout.trim() },
  };
  const sidecar = built.file + ".compatibility.json";
  fs.writeFileSync(sidecar, JSON.stringify({ ...evidence, sha256: "f".repeat(64) }));
  assert.throws(() => verifyProxy(project, built.file), /hash/);
  fs.writeFileSync(sidecar, JSON.stringify(evidence));
  assert.equal(verifyProxy(project, built.file).file, built.file);
  assert.deepEqual(getVerifiedProxy(project, adapter).fingerprint, evidence.fingerprint);
  assert.equal(getVerifiedProxy(project).destination, adapter);
  assert.equal(getVerifiedProxy(project).origin, "build");
  const reuseDirectory = path.join(work, "reuse");
  fs.mkdirSync(reuseDirectory);
  const reused = path.join(reuseDirectory, adapter);
  fs.copyFileSync(built.file, reused);
  fs.writeFileSync(reused + ".compatibility.json", JSON.stringify(evidence));
  assert.equal(verifyProxy(project, reused).origin, "reuse");
  verifyProxy(project, built.file);

  const wrongBitsRecipe = path.join(work, "recipe-x86.json");
  fs.writeFileSync(wrongBitsRecipe, JSON.stringify({ source: "adapter.cs", output: "wrong-architecture.dll", runtime: "managed", bits: 32 }));
  const wrongBits = native.buildProxy(project, wrongBitsRecipe);
  fs.writeFileSync(wrongBits.file + ".compatibility.json", JSON.stringify({ ...evidence, sha256: digest(wrongBits.file) }));
  assert.throws(() => verifyProxy(project, wrongBits.file), /architecture/);
  const disguisedExe = path.join(work, "wrong-kind.dll");
  fs.copyFileSync(executable, disguisedExe);
  fs.writeFileSync(disguisedExe + ".compatibility.json", JSON.stringify({ ...evidence, sha256: digest(disguisedExe) }));
  assert.throws(() => verifyProxy(project, disguisedExe), /DLL image/);

  fs.appendFileSync(executable, "different game version");
  assert.throws(() => getVerifiedProxy(project, adapter), /fingerprint/);
  console.log("Project adapter build, offline smoke, and current fingerprint verification passed");
} finally {
  if (path.dirname(sandbox) === fs.realpathSync(os.tmpdir()) && path.basename(sandbox).startsWith("na-hook-proxy-fixture-")) {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
}
