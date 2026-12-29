"use strict";
// A new installer over an older translation: it removes the old one and installs itself, or changes nothing.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { makePeImage } = require("./fixtures/pe-images");

if (process.platform !== "win32") {
  console.log("Installer upgrade checks require Windows.");
  process.exit(0);
}
const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", process.arch === "ia32" ? "Framework" : "Framework64", "v4.0.30319", "csc.exe");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-upgrade-"));
const harness = path.join(scratch, "Harness.exe");
const hash = data => createHash("sha256").update(data).digest("hex");
const image = makePeImage(64);

// files: { path: [content, original content of the replaced game file] }
function release(id, files, generated = []) {
  const dir = path.join(scratch, id);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    release_id: id, generated, fingerprint: { executable: { path: "Game.exe", sha256: hash(image), bits: 64 } },
    files: Object.entries(files).map(([file, [content, original]], index) => {
      fs.writeFileSync(path.join(dir, "payload." + index), content);
      return { path: file, sha256: hash(content), resource: "payload." + index, ...(original ? { replace_sha256: hash(original) } : {}) };
    }),
  }));
  return dir;
}

let count = 0;
function player() {
  const root = path.join(scratch, "player" + ++count), game = path.join(root, "game"), state = path.join(root, "state");
  fs.mkdirSync(path.join(game, "data"), { recursive: true });
  const write = (name, text) => { fs.mkdirSync(path.dirname(path.join(game, name)), { recursive: true }); fs.writeFileSync(path.join(game, name), text); };
  write("Game.exe", image);
  write("data/a.json", "original a");
  write("data/b.json", "original b");
  const run = (action, dir) => spawnSync(harness, [action, dir, game, state], { encoding: "utf8" });
  return {
    game, state, write,
    ok(action, dir) { const r = run(action, dir); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); },
    fail(action, dir, pattern) { const r = run(action, dir); assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, pattern); },
    files() {
      const out = {};
      for (const entry of fs.readdirSync(game, { recursive: true, withFileTypes: true })) {
        const full = path.join(entry.parentPath || entry.path, entry.name);
        if (entry.name !== "Game.exe") out[path.relative(game, full).replaceAll("\\", "/")] = entry.isDirectory() ? "dir" : fs.readFileSync(full, "utf8");
      }
      return out;
    },
    stateFile(name) { return path.join(state, fs.readdirSync(state)[0], name); },
  };
}

try {
  const code = path.join(scratch, "Harness.cs");
  fs.writeFileSync(code, `using System; using System.IO; using NaHook.Installer;
class Harness { static int Main(string[] a) { Console.OutputEncoding = new System.Text.UTF8Encoding(false); try {
  var manifest = ReleaseManifest.Parse(File.ReadAllText(Path.Combine(a[1], "manifest.json")));
  var opened = 0;
  // Preflight opens every payload once; the copy that follows stops at the second file.
  var tx = new InstallTransaction(a[2], manifest, delegate(string name) {
    if (a[0] == "interrupt" && ++opened > manifest.files.Count + 1) throw new IOException("simulated interruption");
    return File.OpenRead(Path.Combine(a[1], name)); }, a[3]);
  Console.WriteLine(a[0] == "uninstall" ? tx.Uninstall() : a[0] == "status" ? tx.Status() : tx.Install());
  return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; } } }`);
  const built = spawnSync(compiler, ["/nologo", "/codepage:65001", "/r:System.Web.Extensions.dll", "/out:" + harness,
    path.join(__dirname, "../src/runtime/native/installer/InstallTransaction.cs"), code], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stdout + built.stderr);

  const v1 = release("v1", { "data/a.json": ["a1", "original a"], "data/b.json": ["b1", "original b"], "tl/old.rpy": ["old"], "font.ttf": ["font1"] }, ["tl/old.rpyc"]);
  const v2 = release("v2", { "data/a.json": ["a2", "original a"], "font.ttf": ["font2"], "new/n.txt": ["n2"] });
  const clean = { data: "dir", "data/a.json": "original a", "data/b.json": "original b" };
  const second = { ...clean, "data/a.json": "a2", "font.ttf": "font2", new: "dir", "new/n.txt": "n2" };

  // The new installer replaces the old translation, and its uninstall gives the originals back.
  let p = player();
  p.ok("install", v1);
  p.write("tl/old.rpyc", "compiled by the game");
  assert.equal(p.ok("status", v2), "other_installed");
  assert.equal(p.ok("install", v2), "updated");
  assert.deepEqual(p.files(), second);
  assert.equal(p.ok("status", v2), "already_installed");
  assert.equal(p.ok("install", v2), "already_installed");
  assert.equal(p.ok("uninstall", v2), "removed");
  assert.deepEqual(p.files(), clean);

  // A player who lost the old installer can uninstall with the new one.
  p = player();
  p.ok("install", v1);
  assert.equal(p.ok("uninstall", v2), "removed");
  assert.deepEqual(p.files(), clean);

  // Refused updates leave the old translation complete.
  const refuse = (dir, pattern, prepare = () => {}) => {
    const q = player();
    q.ok("install", v1);
    prepare(q);
    const before = q.files();
    q.fail("install", dir, pattern);
    assert.deepEqual(q.files(), before);
    assert.equal(q.ok("status", v1), "already_installed");
  };
  refuse(v2, /exists/, q => q.write("new/n.txt", "user file"));
  refuse(v2, /modified/, q => q.write("data/b.json", "user edit"));
  refuse(release("other-original", { "data/a.json": ["x", "another original"] }), /a\.json/);
  refuse(release("from-patched", { "data/a.json": ["x", "a1"] }), /a\.json/);
  refuse(release("adds-game-file", { "data/a.json": ["x"] }), /exists/);
  refuse(release("replaces-added", { "font.ttf": ["x", "font1"] }), /font\.ttf/);
  const damaged = release("damaged", { "data/a.json": ["x", "original a"] });
  fs.writeFileSync(path.join(damaged, "payload.0"), "broken");
  refuse(damaged, /checksum/);
  refuse(v2, /sao lưu/, q => {
    const dir = q.stateFile("backup");
    for (const name of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, name), "damaged");
  });

  // The game updated a replaced file: the installer made for that version takes the file on disk as the original.
  p = player();
  p.ok("install", v1);
  p.write("data/a.json", "original a, game 1.1");
  const v3 = release("v3", { "data/a.json": ["a3", "original a, game 1.1"] });
  assert.equal(p.ok("install", v3), "updated");
  assert.deepEqual(p.files(), { ...clean, "data/a.json": "a3" });
  assert.equal(p.ok("uninstall", v3), "removed");
  assert.deepEqual(p.files(), { ...clean, "data/a.json": "original a, game 1.1" });

  // An update cut off while copying is undone by the new installer, then installs.
  p = player();
  p.ok("install", v1);
  p.fail("interrupt", v2, /simulated interruption/);
  assert.equal(p.ok("status", v2), "interrupted");
  assert.equal(p.ok("uninstall", v2), "removed");
  assert.deepEqual(p.files(), clean);
  assert.equal(p.ok("install", v2), "installed");

  // Another installer can also undo an old installation that was cut off.
  p = player();
  p.fail("interrupt", v1, /simulated interruption/);
  assert.equal(p.ok("status", v2), "interrupted");
  p.fail("install", v2, /gián đoạn/);
  assert.equal(p.ok("uninstall", v2), "removed");
  assert.deepEqual(p.files(), clean);

  // Installed before file records existed, or a record of another release: only the old installer knows the files.
  for (const spoil of [file => fs.unlinkSync(file), file => fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"v1"', '"v0"'))]) {
    p = player();
    p.ok("install", v1);
    spoil(p.stateFile("installed.json"));
    const before = p.files();
    for (const action of ["status", "install", "uninstall"]) p.fail(action, v2, /bộ cài cũ/);
    assert.deepEqual(p.files(), before);
    assert.equal(p.ok("uninstall", v1), "removed");
    assert.deepEqual(p.files(), clean);
  }
  console.log("Installer upgrade, refusal, game update, interruption and old journal checks passed");
} finally {
  assert.equal(path.dirname(scratch), os.tmpdir());
  fs.rmSync(scratch, { recursive: true, force: true });
}
