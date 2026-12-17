"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

assert.ok(fs.existsSync(require.resolve("../package.json").replace(/package\.json$/, "src/core/project.js")), "project support is available");
const projectApi = require("../src/core/project");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-project-"));
const work = path.join(root, "Vietnamese project");
const alternate = path.join(root, "Alternate project");
const game = path.join(root, "games", "Same name");
const otherGame = path.join(root, "other", "Same name");
for (const dir of [work, alternate, game, otherGame]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(game, "Game.exe"), "fixture");

try {
  assert.throws(() => projectApi.initProject(work, work), /distinct|separate/i);
  assert.throws(() => projectApi.initProject(work, game, { exe: "../Game.exe" }), /outside/i);
  const created = projectApi.initProject(work, game, { exe: "Game.exe" });
  assert.equal(created.game_root, fs.realpathSync(game));
  assert.equal(created.selected_exe, "Game.exe");
  assert.equal(projectApi.readProject(work).project_id, created.project_id);
  assert.throws(() => projectApi.initProject(work, otherGame), /already/i);
  assert.throws(() => projectApi.resolveProject({ cwd: work, gameDir: otherGame }), /game root|already bound/i);
  const other = projectApi.initProject(alternate, otherGame);
  assert.notEqual(other.project_id, created.project_id);
  assert.throws(() => projectApi.resolveProject({ cwd: work, workdir: alternate }), /conflict/i);

  const legacy = path.join(root, "legacy");
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, "na-hook.project.json"), JSON.stringify({ schema_version: 999 }));
  assert.throws(() => projectApi.readProject(legacy), /schema version/i);

  const linked = path.join(root, "linked");
  try {
    fs.symlinkSync(game, linked, "junction");
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOSYS"].includes(error.code)) throw error;
  }
  if (fs.existsSync(linked)) {
    const nested = path.join(linked, "nested project");
    fs.mkdirSync(nested);
    assert.throws(() => projectApi.initProject(nested, game), /distinct|separate/i);
    fs.symlinkSync(game, path.join(work, "outside"), "junction");
    assert.throws(() => projectApi.resolveWithin(work, "outside/New.json"), /outside/i);
  }

  const output = path.join(work, "profile.json");
  projectApi.withProjectLock(work, () => {
    assert.throws(() => projectApi.withProjectLock(work, () => {}), /locked|busy/i);
    projectApi.writeJsonAtomic(output, { previous: true });
  });
  const originalRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === output) throw new Error("simulated interrupted rename");
    return originalRename(from, to);
  };
  try {
    assert.throws(() => projectApi.withProjectLock(work, () => {
      projectApi.writeJsonAtomic(output, { next: true });
    }), /interrupted rename/);
  } finally {
    fs.renameSync = originalRename;
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(output, "utf8")), { previous: true });
  assert.equal(fs.readdirSync(work).some(name => name.endsWith(".tmp")), false);
  projectApi.withProjectLock(work, () => projectApi.writeJsonAtomic(output, { next: true }));
  assert.deepEqual(JSON.parse(fs.readFileSync(output, "utf8")), { next: true });
  const deadPid = 2147483647;
  let abandoned = false;
  try { process.kill(deadPid, 0); } catch (error) { abandoned = error.code === "ESRCH"; }
  if (abandoned) {
    fs.writeFileSync(path.join(work, ".na-hook.lock"), String(deadPid));
    projectApi.withProjectLock(work, () => projectApi.writeJsonAtomic(output, { recovered: true }));
    assert.deepEqual(JSON.parse(fs.readFileSync(output, "utf8")), { recovered: true });
  }
  console.log("Project manifest, path isolation, and atomic write checks passed");
} finally {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
}
