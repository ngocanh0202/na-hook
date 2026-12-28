"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const MANIFEST = "na-hook.project.json";
const OUTPUTS = Object.freeze({ profile: "profile.json", inventory: "inventory.json", translations: "translations.json", editor: "editor", skills: "skills", release: "release" });

function isInside(root, filename) {
  const relative = path.relative(root, filename);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function existingDirectory(dir, label) {
  if (typeof dir !== "string" || !dir.trim()) throw new Error(`${label} is required`);
  try {
    const resolved = fs.realpathSync(dir);
    if (fs.statSync(resolved).isDirectory()) return resolved;
  } catch (err) {
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
  }
  throw new Error(`${label} is not a directory: ${dir}`);
}

function resolveWithin(root, filename) {
  if (typeof filename !== "string" || !filename || filename.includes("\0")) throw new Error("a path is required");
  const base = fs.realpathSync(root);
  const target = path.resolve(base, filename);
  if (!isInside(base, target)) throw new Error(`path outside ${base}: ${filename}`);
  if (process.platform === "win32" && path.relative(base, target).includes(":")) throw new Error(`invalid Windows path: ${filename}`);
  let parent = target;
  while (true) {
    try {
      fs.lstatSync(parent);
      break;
    } catch (err) {
      if (err.code !== "ENOENT" || parent === base) throw err;
      parent = path.dirname(parent);
    }
  }
  const realTarget = path.join(fs.realpathSync(parent), path.relative(parent, target));
  if (!isInside(base, realTarget)) throw new Error(`path outside ${base}: ${filename}`);
  return realTarget;
}

function assertSeparate(project, game) {
  if (isInside(project, game) || isInside(game, project)) throw new Error("project and game root must be separate directories");
}

function readProject(dir) {
  const target = path.resolve(dir, MANIFEST);
  if (!fs.existsSync(target)) return null;
  const root = existingDirectory(dir, "project root");
  const data = JSON.parse(fs.readFileSync(resolveWithin(root, MANIFEST), "utf8"));
  if (data?.schema_version !== 1) throw new Error(`unsupported project schema version in ${target}`);
  if (typeof data.project_id !== "string" || !data.project_id || typeof data.game_root !== "string" || !path.isAbsolute(data.game_root)) {
    throw new Error(`invalid project identity in ${target}`);
  }
  const game = existingDirectory(data.game_root, "game root");
  assertSeparate(root, game);
  const outputs = { ...OUTPUTS, ...data.outputs };
  for (const value of Object.values(outputs)) {
    if (typeof value !== "string" || path.isAbsolute(value) || resolveWithin(root, value) === root) {
      throw new Error(`project output must be a relative child path: ${value}`);
    }
  }
  if (data.selected_exe != null && (typeof data.selected_exe !== "string" || path.isAbsolute(data.selected_exe))) {
    throw new Error("selected executable must be relative to the game root");
  }
  if (data.selected_exe) resolveWithin(game, data.selected_exe);
  return { ...data, root, game_root: game, outputs };
}

function initProject(dir, gameDir, { exe = null } = {}) {
  const root = existingDirectory(dir, "project root");
  const game = existingDirectory(gameDir, "game root");
  assertSeparate(root, game);
  let selected = null;
  if (exe != null) {
    if (typeof exe !== "string" || path.isAbsolute(exe)) throw new Error("selected executable must be relative to the game root");
    const filename = resolveWithin(game, exe);
    if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) throw new Error(`selected executable does not exist: ${exe}`);
    selected = path.relative(game, filename).split(path.sep).join("/");
  }
  const manifest = { schema_version: 1, project_id: randomUUID(), game_root: game, selected_exe: selected, outputs: { ...OUTPUTS } };
  return withProjectLock(root, () => {
    if (fs.existsSync(path.join(root, MANIFEST))) throw new Error(`project already exists at ${root}`);
    writeJsonAtomic(resolveWithin(root, MANIFEST), manifest);
    return { ...manifest, root };
  });
}

function resolveProject({ cwd = process.cwd(), workdir, gameDir } = {}) {
  const local = readProject(cwd);
  const configured = workdir ? readProject(path.resolve(cwd, workdir)) : null;
  if (local && configured && path.relative(local.root, configured.root) !== "") {
    throw new Error(`project location conflict: ${local.root} and ${configured.root}`);
  }
  const project = local || configured;
  if (project && gameDir) {
    const given = existingDirectory(path.resolve(cwd, gameDir), "game root");
    if (path.relative(project.game_root, given) !== "") throw new Error(`project is already bound to game root ${project.game_root}, received ${given}`);
  }
  return project;
}

function selectProjectExecutable(project, relative) {
  return withProjectLock(project.root, () => {
    const { root, ...manifest } = readProject(project.root);
    const target = resolveWithin(manifest.game_root, relative);
    manifest.selected_exe = path.relative(manifest.game_root, target).split(path.sep).join("/");
    writeJsonAtomic(resolveWithin(root, MANIFEST), manifest);
    return { ...manifest, root };
  });
}

/** Point a project at its game's new folder; nothing else in the manifest changes. Works when the old folder is gone. */
function relinkGame(dir, gameDir) {
  const root = existingDirectory(dir, "project root");
  const game = existingDirectory(gameDir, "game root");
  assertSeparate(root, game);
  return withProjectLock(root, () => {
    const file = resolveWithin(root, MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    writeJsonAtomic(file, { ...manifest, game_root: game });
    return readProject(root);
  });
}

function writeJsonAtomic(filename, data) {
  return writeFileAtomic(filename, `${JSON.stringify(data, null, 2)}\n`);
}

function writeFileAtomic(filename, contents) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = fs.openSync(temporary, "wx");
    fs.writeFileSync(handle, contents, "utf8");
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(temporary, filename);
  } catch (err) {
    if (handle !== undefined) fs.closeSync(handle);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw err;
  }
}

function withProjectLock(root, action) {
  const filename = path.join(root, ".na-hook.lock");
  let handle;
  try {
    handle = fs.openSync(filename, "wx");
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    if (!clearAbandonedLock(filename)) throw new Error(`project write is locked: ${filename}`);
    try { handle = fs.openSync(filename, "wx"); }
    catch (retry) {
      if (retry.code === "EEXIST") throw new Error(`project write is locked: ${filename}`);
      throw retry;
    }
  }
  const release = () => {
    fs.closeSync(handle);
    fs.unlinkSync(filename);
  };
  let result;
  try {
    fs.writeFileSync(handle, String(process.pid));
    result = action();
  } catch (err) {
    release();
    throw err;
  }
  if (result && typeof result.then === "function") return Promise.resolve(result).finally(release);
  release();
  return result;
}

function clearAbandonedLock(filename) {
  const recovery = `${filename}.recover`;
  try { fs.mkdirSync(recovery); }
  catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
  try {
    let owner, stat;
    try {
      stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.size > 24) return false;
      owner = fs.readFileSync(filename, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return true;
      throw err;
    }
    if (/^[1-9][0-9]{0,9}$/.test(owner) && Number(owner) <= 2147483647) {
      try { process.kill(Number(owner), 0); return false; }
      catch (err) { if (err.code !== "ESRCH") return false; }
    } else if (stat.size > 0 || Date.now() - stat.mtimeMs < 30000) return false;
    try { fs.unlinkSync(filename); }
    catch (err) { if (err.code !== "ENOENT") throw err; }
    return true;
  } finally {
    fs.rmdirSync(recovery);
  }
}

module.exports = { relinkGame, isInside, resolveWithin, readProject, initProject, resolveProject, selectProjectExecutable, writeJsonAtomic, writeFileAtomic, withProjectLock };
