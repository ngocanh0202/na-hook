"use strict";
// Build <project>/website: a static page with the translation's progress, download link and instructions.
// The template belongs to na-hook, config.js and changed files belong to the project's owner.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWithin, withProjectLock, writeFileAtomic, writeJsonAtomic } = require("../core/project");
const { readTranslations } = require("../core/project-translation");
const { gameEngine } = require("../app/projects");
const { summarize } = require("./progress");
const { layoutFor } = require("./layouts");
const { defaults, readConfig, writeConfig, colors } = require("./content");
const { findImages, importImage } = require("./images");

const FOLDER = "website", STATE = "website.state.json", IMAGES = "anh";
const TEMPLATE = ["style.css", "app.js", "README.md", "index.html"];   // index.html last: it names the version of the first two
const sha256 = data => createHash("sha256").update(data).digest("hex");
const html = text => String(text ?? "").replace(/[&<>"']/g, char => "&#" + char.charCodeAt(0) + ";");
const date = now => [now.getDate(), now.getMonth() + 1, now.getFullYear()].map(part => String(part).padStart(2, "0")).join("/");
const read = file => { try { return fs.readFileSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };

const siteDir = project => resolveWithin(project.root, FOLDER);
function readState(project) {
  const data = read(resolveWithin(project.root, STATE));
  if (!data) return null;
  try { const state = JSON.parse(data); if (state.schema_version === 1 && state.files) return state; } catch { /* reported below */ }
  throw new Error(STATE + " is damaged: restore it, or delete it and build again with --adopt");
}
const writeState = (project, state) => writeJsonAtomic(resolveWithin(project.root, STATE), state);

function render(name, config, repo, version) {
  const { accent, deep, bright } = colors(config.mau), icon = config.anh?.["bieu-tuong"];
  const letter = [...config.ten.trim()][0].toUpperCase();
  const fallback = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M4 0h28v28l-4 4H0V4z" fill="${accent}"/><text x="16" y="23" text-anchor="middle" font-family="Arial" font-weight="bold" font-size="20" fill="#fff">${html(letter)}</text></svg>`);
  const markdown = text => String(text ?? "").replace(/[\\`*_[\]<>#|]/g, "\\$&").replace(/\s+/g, " ");
  const clean = name === "README.md" ? markdown : html;
  const [owner, page] = (repo || "").split("/");
  const values = {
    TEN: clean(config.ten), MO_TA: clean(config.moTa), CHU_SO_HUU: clean(config.chuSoHuu), MAU: accent, MAU_DAM: deep, MAU_CHU: bright, V: version,
    NEN: /^#[0-9a-f]{6}$/i.test(config.nen || "") ? config.nen : "#1b1718", BIEU_TUONG: html(icon ? IMAGES + "/" + icon : fallback),
    LINK: repo ? `**[Xem tiến độ và tải về](https://${owner.toLowerCase()}.github.io/${page}/)**` : "Mở `index.html` để xem trang.",
  };
  return fs.readFileSync(path.join(__dirname, "template", name), "utf8").replace(/\r\n/g, "\n").replace(/\{\{([A-Z_]+)\}\}/g, (all, key) => values[key]);
}

function backUp(project, dir, now) {
  const base = "website-backup-" + date(now).split("/").reverse().join("-");
  let name = base;
  for (let n = 2; fs.existsSync(path.join(project.root, name)); n++) name = base + "-" + n;
  const target = resolveWithin(project.root, name);
  const entries = fs.readdirSync(dir).filter(entry => entry !== ".git");
  fs.mkdirSync(target);
  for (const entry of entries) fs.cpSync(path.join(dir, entry), path.join(target, entry), { recursive: true });
  for (const entry of entries) if (entry !== IMAGES) fs.rmSync(path.join(dir, entry), { recursive: true });
  return name;
}

/** First build: pictures of an adopted page, then what the game offers. */
function firstImages(project, dir, config, notes) {
  const own = fs.existsSync(path.join(dir, IMAGES)) ? fs.readdirSync(path.join(dir, IMAGES)) : [];
  const names = gameEngine(project.game_root) === "nikke" ? require("../games/nikke/nikke-site").IMAGES : {};
  for (const [slot, name] of Object.entries(names)) { const file = own.find(item => path.parse(item).name === name && /\.(webp|png|jpe?g)$/i.test(item)); if (file) config.anh[slot] = file; }
  let found;
  try { found = findImages(project); } catch (error) { notes.push("no pictures from the game: " + error.message); return; }
  notes.push(...found.notes);
  for (const slot of ["bia", "bieu-tuong"]) {
    const pick = !config.anh[slot] && found.images.find(item => item.slot === slot);
    if (pick) { try { setImage(project, dir, config, slot, pick.file, true); } catch (error) { notes.push(error.message); } }
  }
}

function setImage(project, dir, config, slot, file, first) {
  const { name, color } = importImage(project, file, slot, path.join(dir, IMAGES));
  config.anh = { ...config.anh, [slot]: name };
  if (first && color && gameEngine(project.game_root) !== "nikke") config.mau = color;
}

/**
 * options.images: { slot: project file }; slots: bia (cover), canh-bao, bieu-tuong, or a section id.
 * options.adopt: take over a website folder na-hook did not make (backed up first). options.auto: false skips looking for pictures.
 */
function buildSite(project, { adopt = false, images = {}, repo, now = new Date(), auto = true } = {}) {
  return withProjectLock(project.root, () => {
    const dir = siteDir(project), notes = [], kept = [];
    let state = readState(project), backup = null;
    const foreign = !state && fs.existsSync(dir) && fs.readdirSync(dir).some(name => name !== ".git");
    if (foreign && !adopt) throw new Error("website/ was not made by na-hook. Build again with --adopt: the old files are copied to website-backup-<date>/ first, website/.git and website/anh/ stay");
    const configFile = path.join(dir, "config.js");
    // Everything that can fail on bad input is read before anything is written.
    let config = !foreign && fs.existsSync(configFile) ? readConfig(configFile) : null;
    const rows = readTranslations(resolveWithin(project.root, project.outputs.translations)).strings;
    const progress = summarize(rows, layoutFor(project, rows));
    if (!progress.total.n) throw new Error("the project has no text yet: extract the game's text first");
    const slots = ["bia", "canh-bao", "bieu-tuong", ...progress.sections.map(section => section.id)];
    for (const slot of Object.keys(images)) if (!slots.includes(slot)) throw new Error("unknown picture place " + slot + ": use " + slots.join(", "));

    const created = !config;
    if (foreign) {
      const old = String(read(configFile) || ""), value = key => new RegExp("^\\s*" + key + "\\s*:\\s*['\"]([^'\"]*)['\"]", "m").exec(old)?.[1] || "";
      backup = backUp(project, dir, now);
      config = { ...defaults(project), repo: value("repo"), linkTai: value("linkTai") };
    }
    fs.mkdirSync(dir, { recursive: true });
    config = config || defaults(project);
    if (created) { config.anh = {}; if (auto) firstImages(project, dir, config, notes); }
    for (const [slot, file] of Object.entries(images)) setImage(project, dir, config, slot, file);
    if (created || Object.keys(images).length) writeConfig(configFile, config);

    state = state || { schema_version: 1, files: {} };
    if (repo) state.repo = repo;
    for (const name of TEMPLATE) {
      const file = path.join(dir, name), version = name === "index.html" ? sha256(Buffer.concat([read(path.join(dir, "style.css")), read(path.join(dir, "app.js"))])).slice(0, 8) : "",
        wanted = render(name, config, state.repo, version), current = read(file);
      if (current && sha256(current) !== state.files[name] && sha256(current) !== sha256(wanted)) { kept.push(name); continue; }
      writeFileAtomic(file, wanted);
      state.files[name] = sha256(wanted);
    }
    writeFileAtomic(path.join(dir, ".nojekyll"), "");
    if (!fs.existsSync(path.join(dir, ".gitignore"))) writeFileAtomic(path.join(dir, ".gitignore"), "*.exe\n*.zip\n");
    writeFileAtomic(path.join(dir, "data.js"), "window.TIEN_DO = " + JSON.stringify({ updated: date(now), ...(state.repo ? { repo: state.repo } : {}), total: progress.total, sections: progress.sections }, null, 1) + "\n");
    writeState(project, state);
    if (kept.length) notes.push("changed by you, so the new template was not applied: " + kept.join(", "));
    for (const [slot, name] of Object.entries(config.anh || {})) if (!fs.existsSync(path.join(dir, IMAGES, name))) notes.push("picture missing for " + slot + ": website/anh/" + name);
    if (progress.unmatched) notes.push(progress.unmatched + " texts match no group and are shown as \"Phần khác\"");
    return { dir, index: path.join(dir, "index.html"), created, backup, kept, images: config.anh || {}, slots, progress: { total: progress.total, sections: progress.sections.map(({ id, title, items }) => ({ id, title, items: items.length })) }, notes };
  });
}

/** The files that may be published, relative to website/. Anything else in the folder stays here. */
function siteFiles(project) {
  const dir = siteDir(project), config = readConfig(path.join(dir, "config.js"));
  const names = [".nojekyll", ".gitignore", ...TEMPLATE, "config.js", "data.js", ...new Set(Object.values(config.anh || {}).map(name => IMAGES + "/" + name))];
  const missing = names.filter(name => !fs.existsSync(path.join(dir, name)));
  if (missing.length) throw new Error("website/ is incomplete, build it again: " + missing.join(", "));
  return names.sort();
}

module.exports = { buildSite, siteFiles, siteDir, readState, writeState, STATE };
