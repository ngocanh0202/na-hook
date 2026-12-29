"use strict";
// Pictures for the website, from the game's own files. Candidates go to website-images/ in the project;
// only the ones chosen reach website/anh/. Pictures the game encrypts are left alone.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { resolveWithin } = require("../core/project");
const { gameEngine } = require("../app/projects");

const FOLDER = "website-images";
const COPY_LIMIT = 1024 * 1024;
const IMAGE = /\.(png|jpe?g|webp|bmp)$/i;

function powershell(args, timeout = 60000) {
  if (process.platform !== "win32") throw new Error("Windows is required to prepare pictures");
  const proc = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "images.ps1"), ...args], { encoding: "utf8", windowsHide: true, timeout });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error("picture could not be read: " + String(proc.stderr).trim().split(/\r?\n/)[0]);
  return proc.stdout.trim();
}

function kind(file) {
  const handle = fs.openSync(file, "r"), head = Buffer.alloc(12);
  try { fs.readSync(handle, head, 0, 12, 0); } finally { fs.closeSync(handle); }
  const start = head.toString("latin1");
  return start.startsWith("\x89PNG") ? "png" : start.startsWith("\xff\xd8\xff") ? "jpg" : start.startsWith("BM") ? "bmp"
    : start.startsWith("RIFF") && start.slice(8) === "WEBP" ? "webp" : head.readUInt32LE(0) === 0x10000 ? "ico" : null;
}

/** Put a project picture into website/anh as <slot>.<ext>. Returns { name, color? } (color: icons only). */
function importImage(project, source, slot, dir) {
  const file = resolveWithin(project.root, source);
  const type = kind(file), icon = slot === "bieu-tuong";
  if (!type || type === "ico" && !icon) throw new Error("not a picture the website can use (png, jpg, bmp, webp): " + source);
  fs.mkdirSync(dir, { recursive: true });
  const copy = type === "webp" || type === "ico";
  if (copy && fs.statSync(file).size > COPY_LIMIT) throw new Error("the picture is over 1 MB and cannot be made smaller here, save it as png or jpg first: " + source);
  const name = slot + "." + (copy ? type : icon ? "png" : "jpg"), target = path.join(dir, name);
  if (copy) { if (path.relative(file, target)) fs.copyFileSync(file, target); }
  else {
    const temporary = path.join(dir, ".new-" + name);
    try { powershell(["-Mode", "resize", "-In", file, "-Out", temporary, "-Max", icon ? "256" : "1920"]); fs.renameSync(temporary, target); }
    finally { fs.rmSync(temporary, { force: true }); }
  }
  let color = null;
  if (icon) { try { color = powershell(["-Mode", "color", "-In", target]) || null; } catch { /* the default colour stays */ } }
  return { name, color };
}

const list = dir => { try { return fs.readdirSync(dir); } catch { return []; } };

function python(project, mode, out) {
  const unity = mode === "unity", helper = require("../core/unity-python");
  const command = helper.unityPython();
  if (!command || unity && !helper.unityReady()) throw new Error(unity ? "UnityPy is needed to look for pictures in Unity files" : "Python 3 is needed to look inside .rpa files");
  const proc = spawnSync(command[0], [...command.slice(1), path.join(__dirname, "..", "py", "site_images.py"), mode, project.game_root, out], { encoding: "utf8", windowsHide: true, timeout: 600000, maxBuffer: 16 * 1024 * 1024 });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(String(proc.stderr).trim().split(/\r?\n/).pop());
  return JSON.parse(proc.stdout);
}

/** { dir, images: [{ file, slot, from }], notes }. The first picture of a slot is the suggestion for it. */
function findImages(project) {
  const game = project.game_root, engine = gameEngine(game), out = resolveWithin(project.root, FOLDER);
  const images = [], notes = [];
  fs.mkdirSync(out, { recursive: true });
  const add = (file, slot, from) => images.push({ file: FOLDER + "/" + file, slot, from });
  const attempt = fn => { try { fn(); } catch (error) { notes.push(error.message); } };
  /** Copy loose pictures of one game folder. */
  const take = (folder, filter, slot) => {
    for (const name of list(path.join(game, folder)).filter(item => IMAGE.test(item) && filter.test(item)).sort().slice(0, 12)) attempt(() => {
      const from = path.join(game, folder, name), target = path.basename(folder) + "-" + name;
      if (!kind(from)) return void notes.push("encrypted by the game, left alone: " + folder + "/" + name);
      fs.copyFileSync(from, path.join(out, target));
      add(target, slot, folder + "/" + name);
    });
  };
  if (engine === "nikke") {
    const videos = "nikke_Data/StreamingAssets";
    const titles = list(path.join(game, videos)).filter(name => /^mov_title_.*\.mp4$/i.test(name)).sort().reverse();
    for (const [video, frames] of [...titles.map(name => [name, 1]), ["install_mov_wide.mp4", 12]]) {
      const file = path.join(game, videos, video);
      if (fs.existsSync(file)) attempt(() => {
        for (const name of powershell(["-Mode", "stills", "-In", path.resolve(file), "-Out", out, "-Name", path.parse(video).name, "-Count", String(frames)], 180000).split(/\r?\n/).filter(Boolean)) add(name, "bia", videos + "/" + video);
      });
    }
  } else if (engine === "rpgmaker") {
    const web = fs.existsSync(path.join(game, "www", "data")) ? "www/" : "";
    for (const folder of ["img/titles1", "img/titles2"]) {
      take(web + folder, /./, "bia");
      const locked = list(path.join(game, web + folder)).filter(name => /\.(rpgmvp|png_)$/i.test(name)).length;
      if (locked) notes.push(locked + " pictures in " + folder + " are encrypted by the game, left alone");
    }
    take(web + "icon", /^icon\.png$/i, "bieu-tuong");
  } else if (engine === "renpy") {
    take("game/gui", /^(main_menu|game_menu)\./i, "bia");
    take("game/gui", /^window_icon\./i, "bieu-tuong");
    if (list(path.join(game, "game")).some(name => /\.rpa$/i.test(name))) attempt(() => { for (const item of python(project, "renpy", out)) add(item.file, /window_icon/.test(item.file) ? "bieu-tuong" : "bia", item.from); });
  } else if (engine === "unity") {
    attempt(() => { for (const item of python(project, "unity", out)) add(item.file, "bia", item.from); });
  } else if (engine === "unreal") {
    for (const name of list(game)) take(name + "/Content/Splash", /./, "bia");
  }
  if (!images.some(item => item.slot === "bia")) take(".", /title|cover|splash|logo|key.?art|banner/i, "bia");
  if (!images.some(item => item.slot === "bieu-tuong") && process.platform === "win32") attempt(() => {
    const exe = engine === "nikke" ? "nikke.exe" : project.selected_exe || require("../core/detect").detect(game).selected_exe?.path;
    if (!exe) return;
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-icon-"));
    try { require("../release/package-release").copyIcon(resolveWithin(game, exe), path.join(out, "bieu-tuong.ico"), stage); }
    finally { fs.rmSync(stage, { recursive: true, force: true }); }
    add("bieu-tuong.ico", "bieu-tuong", exe);
  });
  return { dir: out, images, notes };
}

module.exports = { findImages, importImage, FOLDER };
