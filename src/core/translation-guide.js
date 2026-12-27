"use strict";

// Per-project translation guide (translation-guide.md): characters, address pairs, style.
// Returned with every project translation batch so the agent never translates without it.

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWithin, withProjectLock, writeFileAtomic } = require("./project");

const GUIDE_FILE = "translation-guide.md";
const GUIDE_LIMIT = 12 * 1024;
const TEMPLATE = path.join(__dirname, "templates", "translation-guide.md");
const GAME_TEMPLATES = { nikke: path.join(__dirname, "templates", "translation-guide-nikke.md") };

const digest = text => createHash("sha256").update(text).digest("hex");
const guidePath = project => resolveWithin(project.root, GUIDE_FILE);

/** game: "nikke" gives that game's starter guide (characters, address pairs, terms). */
function guideTemplate(game) {
  return fs.readFileSync(GAME_TEMPLATES[game] || TEMPLATE, "utf8");
}

/** True while nobody has edited the guide: it still equals a template (line endings aside). */
function isUntouchedGuide(content) {
  const plain = text => text.replace(/\r\n/g, "\n").trim();
  return [undefined, ...Object.keys(GAME_TEMPLATES)].some(game => plain(guideTemplate(game)) === plain(content));
}

function readGuide(project) {
  const filename = guidePath(project);
  let content;
  try { content = fs.readFileSync(filename, "utf8").replace(/^﻿/, ""); }
  catch (err) {
    if (err.code !== "ENOENT") throw err;
    const template = guideTemplate();
    return { path: filename, exists: false, content: template, hash: null, bytes: Buffer.byteLength(template), limit_bytes: GUIDE_LIMIT };
  }
  return { path: filename, exists: true, content, hash: digest(content), bytes: Buffer.byteLength(content), limit_bytes: GUIDE_LIMIT };
}

function ensureGuide(project, { game } = {}) {
  const filename = guidePath(project);
  return withProjectLock(project.root, () => {
    // A guide nobody has filled in yet may still move from the general template to the game's own.
    if (fs.existsSync(filename) && !(GAME_TEMPLATES[game] && isUntouchedGuide(fs.readFileSync(filename, "utf8")))) return { path: filename, created: false };
    writeFileAtomic(filename, guideTemplate(game));
    return { path: filename, created: true };
  });
}

function writeGuide(project, { content, expected_hash } = {}) {
  if (typeof content !== "string") throw new Error("translation guide content must be a string");
  const bytes = Buffer.byteLength(content);
  if (bytes > GUIDE_LIMIT) throw new Error(`translation guide is ${bytes} bytes; the limit is 12 KiB (${GUIDE_LIMIT} bytes): shorten it`);
  return withProjectLock(project.root, () => {
    const current = readGuide(project);
    if ((expected_hash ?? null) !== current.hash) {
      const err = new Error("GUIDE_CONFLICT: the translation guide changed since it was read; reread it and merge your edits");
      err.code = "GUIDE_CONFLICT";
      err.current = current;
      throw err;
    }
    writeFileAtomic(current.path, content);
    return { path: current.path, hash: digest(content), bytes };
  });
}

function guideForBatch(project) {
  const current = readGuide(project);
  if (!current.exists) {
    return { path: current.path, missing: true,
      hint: "This project has no translation guide yet. Call translation_guide to read the template, fill in characters and address pairs, and save it." };
  }
  if (current.bytes <= GUIDE_LIMIT) return { path: current.path, hash: current.hash, content: current.content };
  let content = Buffer.from(current.content).subarray(0, GUIDE_LIMIT).toString("utf8");
  while (content.endsWith("�")) content = content.slice(0, -1);
  // No hash: saving this cut copy would silently drop the tail; edits must start from a full translation_guide read.
  return { path: current.path, content, truncated: true,
    warning: `translation guide is ${current.bytes} bytes; only the first 12 KiB is sent. Read the full guide with translation_guide before editing it, and shorten it.` };
}

module.exports = { GUIDE_FILE, GUIDE_LIMIT, guideTemplate, isUntouchedGuide, ensureGuide, readGuide, writeGuide, guideForBatch };
