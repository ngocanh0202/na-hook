"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { compileOfflineApp } = require("./fixtures/offline-localization");
const { initProject, writeJsonAtomic } = require("../src/core/project");
const { verifyProxy, gameFingerprint, hashFile } = require("../src/release/release");
const { buildProxy, TSV_NAME } = require("../src/runtime/native-gen");
const { packageRelease, patchPreflight } = require("../src/release/package-release");

const compiler = path.join(process.env.SystemRoot || "C:/Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
if (process.platform !== "win32" || !fs.existsSync(compiler)) {
  console.log("Skipped packaged installer fixture (Windows .NET Framework compiler required)");
  process.exit(0);
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-package-e2e-"));
function inspect(executable, args, cwd) {
  const result = spawnSync(executable, args, { cwd, windowsHide: true, encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  return result.stdout.trim();
}
function snapshot(directory) {
  return fs.readdirSync(directory).sort().map(name => [name, hashFile(path.join(directory, name))]);
}

function writeGameIcon(filename) {
  const bitmapSize = 40 + 32 * 32 * 4 + 32 * 4;
  const ico = Buffer.alloc(22 + bitmapSize);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(1, 4);
  ico[6] = ico[7] = 32;
  ico.writeUInt16LE(1, 10);
  ico.writeUInt16LE(32, 12);
  ico.writeUInt32LE(bitmapSize, 14);
  ico.writeUInt32LE(22, 18);
  ico.writeUInt32LE(40, 22);
  ico.writeUInt32LE(32, 26);
  ico.writeUInt32LE(64, 30);
  ico.writeUInt16LE(1, 34);
  ico.writeUInt16LE(32, 36);
  ico.writeUInt32LE(32 * 32 * 4, 42);
  for (let i = 0; i < 32 * 32; i++) ico.writeUInt32LE(0xff23764e, 62 + 4 * i);
  fs.writeFileSync(filename, ico);
}

try {
  const projectRoot = path.join(root, "Localization Project");
  const game = path.join(root, "Offline Game");
  const wrong = path.join(root, "Different Game");
  const journal = path.join(root, "Journal");
  const smoke = path.join(root, "Smoke Test");
  for (const dir of [projectRoot, game, wrong, journal, smoke]) fs.mkdirSync(dir);

  const basename = "OfflineLocalizationApp.exe";
  const icon = path.join(root, "game.ico");
  writeGameIcon(icon);
  const exe = compileOfflineApp(path.join(game, basename), { icon });
  const adapterName = "OfflineLocalizationAdapter.dll";
  fs.writeFileSync(path.join(game, "original.dat"), "owned by game");
  fs.writeFileSync(path.join(wrong, basename), "not this game's PE");
  const project = initProject(projectRoot, game, { exe: basename });
  fs.copyFileSync(path.join(__dirname, "fixtures", "offline-localization-adapter.cs"), path.join(projectRoot, "adapter.cs"));
  writeJsonAtomic(path.join(projectRoot, "recipe.json"), { source: "adapter.cs", output: adapterName, runtime: "managed", bits: 64 });
  const built = buildProxy(project, "recipe.json");
  fs.copyFileSync(exe, path.join(smoke, basename));
  fs.copyFileSync(built.file, path.join(smoke, adapterName));
  fs.writeFileSync(path.join(smoke, TSV_NAME), "Hello\tXin chao\n", "utf8");
  const observed = inspect(path.join(smoke, basename), [], smoke);
  assert.equal(observed, "Xin chao");
  const evidence = { fingerprint: gameFingerprint(project), sha256: hashFile(built.file), runtime: "managed", smoke: { passed: true, observed } };
  const reused = path.join(projectRoot, "Reused.dll");
  fs.copyFileSync(built.file, reused);
  writeJsonAtomic(built.file + ".compatibility.json", evidence);
  writeJsonAtomic(reused + ".compatibility.json", { ...evidence, destination: adapterName });
  writeJsonAtomic(path.join(projectRoot, project.outputs.translations), { strings: [{ key: "Hello", value: "Xin chao" }] });
  const testHarness = path.join(root, "PackagedReleaseCheck.exe");
  const installerSources = path.join(__dirname, "../src/runtime/native/installer");
  inspect(compiler, ["/nologo", "/out:" + testHarness, "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll",
    path.join(installerSources, "InstallTransaction.cs"), path.join(__dirname, "fixtures/packaged-release-check.cs")], root);

  const before = snapshot(game);
  const wrongBefore = snapshot(wrong);
  assert.equal(inspect(exe, [], game), "Hello");
  const store = path.join(projectRoot, project.outputs.translations);
  const releaseRoot = path.join(projectRoot, project.outputs.release);
  const tty = path.join(root, "pretend-tty.cjs");
  fs.writeFileSync(tty, 'Object.defineProperty(process.stdin, "isTTY", { value: true });');
  const cli = path.resolve(__dirname, "../bin/na-hook.js");
  const partialRows = [
    { key: "Hello", value: "Xin chao" },
    { key: "<Red:Important>", value: "<Red:Quan trong>" },
    { key: "Untranslated", value: "" },
    { key: "Removed", value: "", source_missing: true },
  ];
  writeJsonAtomic(store, { metadata: { revision: 1 }, strings: partialRows });
  const runPackage = (answer, proxy = built.file, interactive = true) => spawnSync(process.execPath,
    [...(interactive ? ["-r", tty] : []), cli, "package", "--proxy", proxy], {
      cwd: projectRoot, env: { ...process.env, NA_HOOK_WORKDIR: projectRoot }, input: answer,
      encoding: "utf8", windowsHide: true, timeout: 30000,
    });
  const confirmation = "1 rows are untranslated. Continue packaging? [y/N]";
  const canceled = runPackage("n\n", "missing.dll");
  assert.equal(canceled.status, 0, canceled.stderr);
  assert.ok(canceled.stdout.includes(confirmation));
  assert.match(canceled.stdout, /Packaging canceled/);
  assert.ok(!fs.existsSync(releaseRoot) || !fs.readdirSync(releaseRoot).some(name => name.endsWith(".exe")));
  const noninteractive = runPackage("yes\n", built.file, false);
  assert.notEqual(noninteractive.status, 0);
  assert.match(noninteractive.stderr, /verify adapter compatibility before packaging/);
  assert.doesNotMatch(noninteractive.stdout, /Continue packaging/);
  const missing = runPackage("y\n", "missing.dll");
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /missing.dll/);
  const approved = runPackage("yes\n");
  assert.equal(approved.status, 0, approved.error?.message || approved.stderr);
  assert.equal(approved.stdout.split(confirmation).length, 2);
  const testPackage = JSON.parse(approved.stdout.slice(approved.stdout.indexOf("{")));
  assert.equal(testPackage.manifest.test_installer, true);
  assert.match(path.basename(testPackage.installer_path), /^na-hook-test-/);
  inspect(testHarness, ["install", testPackage.installer_path, game, journal], root);
  const table = fs.readFileSync(path.join(game, TSV_NAME), "utf8");
  assert.doesNotMatch(table, /Untranslated|Removed/);
  assert.match(table, /<Red:Important>\t<Red:Quan trong>/);
  assert.equal(inspect(exe, [], game), "Xin chao");
  inspect(testHarness, ["uninstall", testPackage.installer_path, game, journal], root);
  assert.deepEqual(snapshot(game), before);
  writeJsonAtomic(store, { metadata: { revision: 2 }, strings: [...partialRows, { key: "Still pending", value: "" }] });
  assert.match(runPackage("\n").stdout, /2 rows are untranslated/);
  writeJsonAtomic(store, { strings: [{ key: "Hello", value: "Xin chao" }] });
  for (const input of [built.file, reused]) {
    const verified = verifyProxy(project, input);
    assert.equal(verified.origin, input === built.file ? "build" : "reuse");
    const policy = path.join(projectRoot, "release-policy.json");
    writeJsonAtomic(policy, { online: true });
    assert.equal(patchPreflight(project, { proxy: input }).route, null);
    assert.throws(() => packageRelease(project, input), /documented permission/);
    writeJsonAtomic(policy, { online: true, proxy_allowed: true, evidence: "Fixture policy permits its adapter" });
    assert.equal(patchPreflight(project, { proxy: input }).route, "dll-proxy");
    const { installer_path: output } = packageRelease(project, input);
    fs.unlinkSync(policy);
    const wrongResult = spawnSync(testHarness, ["install", output, wrong, journal], { encoding: "utf8", windowsHide: true, timeout: 10000 });
    assert.notEqual(wrongResult.status, 0);
    assert.deepEqual(snapshot(wrong), wrongBefore);
    inspect(testHarness, ["install", output, game, journal], root);
    assert.equal(inspect(exe, [], game), "Xin chao");
    const originalExe = fs.readFileSync(exe);
    fs.appendFileSync(exe, Buffer.from("updated"));
    inspect(testHarness, ["uninstall", output, game, journal], root);
    assert.deepEqual(fs.readFileSync(exe), Buffer.concat([originalExe, Buffer.from("updated")]));
    fs.writeFileSync(exe, originalExe);
    assert.deepEqual(snapshot(game), before);
    assert.equal(inspect(exe, [], game), "Hello");
  }
  // Patch-only release: replaces a game file (original restored on uninstall) and adds a new one.
  const patchDir = path.join(projectRoot, project.outputs.release, "patch");
  fs.mkdirSync(path.join(patchDir, "tl", "vietnamese"), { recursive: true });
  fs.writeFileSync(path.join(patchDir, "original.dat"), "translated data");
  fs.writeFileSync(path.join(patchDir, "tl", "vietnamese", "script.rpy"), "new file");
  const patched = packageRelease(project, null);
  assert.deepEqual(patched.summary, { added: ["tl/vietnamese/script.rpy"], replaced: ["original.dat"] });
  fs.writeFileSync(path.join(game, "original.dat"), "modified original");
  assert.notEqual(spawnSync(testHarness, ["install", patched.installer_path, game, journal], { windowsHide: true }).status, 0);
  assert.equal(fs.existsSync(path.join(game, "tl", "vietnamese", "script.rpy")), false);
  assert.equal(fs.readFileSync(path.join(game, "original.dat"), "utf8"), "modified original");
  fs.writeFileSync(path.join(game, "original.dat"), "owned by game");
  inspect(testHarness, ["install", patched.installer_path, game, journal], root);
  assert.equal(fs.readFileSync(path.join(game, "original.dat"), "utf8"), "translated data");
  assert.equal(fs.readFileSync(path.join(game, "tl", "vietnamese", "script.rpy"), "utf8"), "new file");
  inspect(testHarness, ["uninstall", patched.installer_path, game, journal], root);
  assert.deepEqual(snapshot(game), before);
  assert.equal(fs.readFileSync(path.join(game, "original.dat"), "utf8"), "owned by game");
  assert.equal(patchPreflight(project).verified, false);
  const passed = patchPreflight(project, { observed: {
    dialogue: "Fixture replacement bytes matched", menus: "Fixture added script bytes matched",
    vietnamese_glyphs: "Fixture observation field", uninstall: "Fixture original hash restored",
  } });
  assert.equal(passed.verified, true);
  fs.appendFileSync(path.join(patchDir, "original.dat"), " changed");
  assert.equal(patchPreflight(project).verified, false);
  console.log("Packaged installer verified for built and reused adapters, patch-only releases, icon, incompatible targets, translated output and full rollback");
} finally {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
}
