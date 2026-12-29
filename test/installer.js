"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { makePeImage } = require("./fixtures/pe-images");

if (process.platform !== "win32") {
  console.log("Installer transaction checks require Windows.");
  process.exit(0);
}
const framework = path.join(process.env.SystemRoot, "Microsoft.NET", process.arch === "ia32" ? "Framework" : "Framework64", "v4.0.30319");
const compiler = path.join(framework, "csc.exe");
assert.ok(fs.existsSync(compiler), "Windows C# compiler is available");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-installer-"));
const game = path.join(scratch, "game");
const journal = path.join(scratch, "journal");
const source = path.join(__dirname, "..", "src", "runtime", "native", "installer");
const fixture = path.join(scratch, "manifest.json");
const harness = path.join(scratch, "Harness.exe");
const hash = data => createHash("sha256").update(data).digest("hex");

try {
  fs.mkdirSync(game);
  const image = makePeImage(64);
  fs.writeFileSync(path.join(game, "Game.exe"), image);
  fs.writeFileSync(path.join(game, "untouched.txt"), "original");
  fs.mkdirSync(path.join(game, "data"));
  const systemJson = path.join(game, "data", "System.json");
  fs.writeFileSync(systemJson, "original json");
  fs.writeFileSync(fixture, JSON.stringify({
    release_id: "fixture-v1", fingerprint: { executable: { path: "Game.exe", sha256: hash(image), bits: 64 } },
    files: [
      { path: "locale/strings.txt", sha256: hash("translated"), resource: "payload.0" },
      { path: "data/System.json", sha256: hash("patched json"), resource: "payload.2", replace_sha256: hash("original json") },
      { path: "extra.txt", sha256: hash("extra"), resource: "payload.1" },
    ],
    generated: ["locale/strings.cache"],
  }));
  const fixturePath = path.join(scratch, "Harness.cs");
  fs.writeFileSync(fixturePath, [
    "using System; using System.IO; using System.Reflection; using System.Text; using NaHook.Installer;",
    "class Harness { static int Main(string[] a) { Console.OutputEncoding = new UTF8Encoding(false); try {",
    "if (a[3] == \"package\") { var package = Assembly.LoadFile(a[1]);",
    "using (var reader = new StreamReader(package.GetManifestResourceStream(\"manifest.json\"))) {",
    "var embedded = new InstallTransaction(a[0], ReleaseManifest.Parse(reader.ReadToEnd()), package.GetManifestResourceStream, a[2]);",
    "Console.WriteLine(embedded.Install()); return 0; } }",
    "var tx = new InstallTransaction(a[0], ReleaseManifest.Parse(File.ReadAllText(a[1])), delegate(string name) {",
    "string value = name == \"payload.0\" ? \"translated\" : name == \"payload.2\" ? \"patched json\" : \"extra\";",
    "if (a[3] == \"interrupt\" && name == \"payload.1\" && File.Exists(Path.Combine(a[0], \"locale\", \"strings.txt\"))) throw new IOException(\"simulated interruption\");",
    "return new MemoryStream(Encoding.UTF8.GetBytes(value)); }, a[2]);",
    "Console.WriteLine(a[3] == \"uninstall\" ? tx.Uninstall() : a[3] == \"status\" ? tx.Status() : tx.Install());",
    "return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; } }}"
  ].join("\n"));
  const compilation = spawnSync(compiler, ["/nologo", "/target:exe", "/r:System.Web.Extensions.dll", "/out:" + harness,
    path.join(source, "InstallTransaction.cs"), fixturePath], { encoding: "utf8" });
  assert.equal(compilation.status, 0, compilation.stdout + compilation.stderr);
  const execute = (action, root = game) => spawnSync(harness, [root, fixture, journal, action], { encoding: "utf8" });
  const success = (action, root) => {
    const result = execute(action, root);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const fail = (action, pattern, root) => {
    const result = execute(action, root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
  };
  const installed = path.join(game, "locale", "strings.txt");
  const extra = path.join(game, "extra.txt");
  fail("install", /game|t[eệ]p/i, scratch);
  fs.writeFileSync(extra, "user");
  fail("install", /exists/i);
  assert.equal(fs.existsSync(installed), false);
  assert.equal(fs.readFileSync(extra, "utf8"), "user");
  fs.unlinkSync(extra);

  const outside = path.join(scratch, "outside");
  fs.mkdirSync(outside);
  const alias = path.join(game, "locale");
  fs.symlinkSync(outside, alias, "junction");
  fail("install", /reparse|link/i);
  assert.equal(fs.readdirSync(outside).length, 0);
  fs.rmdirSync(alias);

  fail("interrupt", /simulated interruption/);
  assert.equal(success("status"), "interrupted");
  assert.equal(fs.readFileSync(installed, "utf8"), "translated");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "patched json");
  assert.equal(success("uninstall"), "removed");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "original json");
  assert.deepEqual(fs.readdirSync(game).sort(), ["Game.exe", "data", "untouched.txt"]);

  fs.writeFileSync(systemJson, "modded json");
  fail("install", /kh[aá]c|differs/i);
  assert.equal(fs.readFileSync(systemJson, "utf8"), "modded json");
  assert.equal(fs.existsSync(installed), false);
  fs.writeFileSync(systemJson, "original json");

  fs.mkdirSync(path.join(game, "locale"));
  fs.writeFileSync(path.join(game, "locale", "strings.cache"), "stale");
  fail("install", /exists/i);
  fs.rmSync(path.join(game, "locale"), { recursive: true });
  assert.equal(success("install"), "installed");
  fs.writeFileSync(path.join(game, "locale", "strings.cache"), "created by the game");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "patched json");
  assert.equal(success("install"), "already_installed");
  fs.writeFileSync(systemJson, "user edit");
  fail("uninstall", /modified/i);
  assert.equal(fs.readFileSync(systemJson, "utf8"), "user edit");
  fs.writeFileSync(systemJson, "patched json");
  fs.chmodSync(installed, 0o444);
  try {
    fail("uninstall", /access|read.only/i);
    assert.equal(fs.readFileSync(extra, "utf8"), "extra");
  } finally {
    fs.chmodSync(installed, 0o666);
  }
  fs.writeFileSync(installed, "user revision");
  fail("uninstall", /modified/i);
  assert.equal(fs.readFileSync(installed, "utf8"), "user revision");
  assert.equal(fs.readFileSync(extra, "utf8"), "extra");
  fs.writeFileSync(installed, "translated");
  assert.equal(success("uninstall"), "removed");
  assert.equal(success("uninstall"), "not_installed");
  assert.deepEqual(fs.readdirSync(game).sort(), ["Game.exe", "data", "untouched.txt"]);
  assert.equal(fs.readFileSync(path.join(game, "untouched.txt"), "utf8"), "original");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "original json");
  assert.equal(success("status"), "not_installed");
  fail("status", /game|t[eệ]p/i, path.join(scratch, "outside"));

  // An uninstall interrupted after restoring an original and deleting its backup (before the journal
  // was saved) must still finish: the original is back, so the missing backup is not an error.
  assert.equal(success("install"), "installed");
  const findFile = (dir, name) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { const hit = findFile(full, name); if (hit) return hit; } else if (entry.name === name) return full;
    }
    return null;
  };
  const journalFile = findFile(journal, "journal.json");
  const state = JSON.parse(fs.readFileSync(journalFile, "utf8"));
  assert.equal(state.backups.length, 1);
  state.owned = state.owned.filter(item => item !== state.backups[0]);
  fs.writeFileSync(journalFile, JSON.stringify(state));
  fs.writeFileSync(systemJson, "original json");
  const backupDir = path.join(path.dirname(journalFile), "backup");
  for (const file of fs.readdirSync(backupDir)) fs.unlinkSync(path.join(backupDir, file));
  assert.equal(success("uninstall"), "removed");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "original json");
  assert.deepEqual(fs.readdirSync(game).sort(), ["Game.exe", "data", "untouched.txt"]);
  assert.equal(success("status"), "not_installed");

  const installer = path.join(scratch, "fixture-installer.exe");
  const resourceFiles = ["translated", "extra", "patched json"].map((value, index) => {
    const resourceFile = path.join(scratch, "payload." + index);
    fs.writeFileSync(resourceFile, value);
    return resourceFile;
  });
  const icon = Buffer.alloc(70);
  icon.writeUInt16LE(1, 2);
  icon.writeUInt16LE(1, 4);
  icon[6] = icon[7] = 1;
  icon.writeUInt16LE(1, 10);
  icon.writeUInt16LE(32, 12);
  icon.writeUInt32LE(48, 14);
  icon.writeUInt32LE(22, 18);
  icon.writeUInt32LE(40, 22);
  icon.writeUInt32LE(1, 26);
  icon.writeUInt32LE(2, 30);
  icon.writeUInt16LE(1, 34);
  icon.writeUInt16LE(32, 36);
  icon.writeUInt32LE(4, 42);
  icon.writeUInt32LE(0xff36712a, 62);
  const iconPath = path.join(scratch, "fixture.ico");
  fs.writeFileSync(iconPath, icon);
  const uiCompilation = spawnSync(compiler, ["/nologo", "/codepage:65001", "/target:winexe",
    "/main:NaHook.Installer.InstallerForm", "/out:" + installer, "/win32icon:" + iconPath,
    "/r:System.Web.Extensions.dll", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
    "/resource:" + fixture + ",manifest.json",
    ...resourceFiles.map((file, idx) => "/resource:" + file + ",payload." + idx),
    path.join(source, "InstallTransaction.cs"), path.join(source, "InstallerForm.cs")], { encoding: "utf8" });
  assert.equal(uiCompilation.status, 0, uiCompilation.stdout + uiCompilation.stderr);
  assert.equal(require("../src/core/pe").readPeInfo(installer).subsystem, "Windows GUI");
  assert.ok(fs.readFileSync(installer).includes(icon.subarray(22)), "The fixture icon is embedded");
  const runtime = spawnSync(harness, [game, installer, journal, "package"], { encoding: "utf8" });
  assert.equal(runtime.status, 0, runtime.stderr);
  assert.equal(runtime.stdout.trim(), "installed");
  assert.equal(fs.readFileSync(installed, "utf8"), "translated");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "patched json");
  assert.equal(success("uninstall"), "removed");
  assert.equal(fs.readFileSync(systemJson, "utf8"), "original json");
  assert.deepEqual(fs.readdirSync(game).sort(), ["Game.exe", "data", "untouched.txt"]);
  console.log("Installer identity, preflight, junction, interruption, rollback and file ownership checks passed");
} finally {
  assert.equal(path.dirname(scratch), os.tmpdir());
  fs.rmSync(scratch, { recursive: true, force: true });
}
