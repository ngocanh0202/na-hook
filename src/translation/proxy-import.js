"use strict";

// Read translations that an installed proxy (na-hook's or another team's) keeps in text
// files next to the game, so a project can continue from them (#32). Read only.

const fs = require("node:fs");
const path = require("node:path");
const { parseCsv } = require("../core/review");
const { resolveWithin } = require("../core/project");

const FORMATS = ["nahook_tsv", "nahook_untranslated", "xunity", "tsv", "csv", "json"];
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_CANDIDATES = 50;
const MAX_DEPTH = 4;
const SKIP_DIRS = new Set(["node_modules", ".git", "streamingassets"]);
const XUNITY_SKIP = new Set(["_substitutions.txt", "_preprocessors.txt", "_postprocessors.txt"]);
const VIETNAMESE = /[ăắằẳẵặơớờởỡợưứừửữựđảạẻẹẽỉịỏọủụỷỵỹẫậẩầấềếểễệồốổỗộ]/i;

const lines = text => String(text).replace(/^﻿/, "").split(/\r?\n/);
const unescape = text => text.replace(/\\(.)/g, (m, c) => c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c);

/** Index of the first `sep` not preceded by an escaping backslash, or -1. */
function unescapedIndex(line, sep) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") { i++; continue; }
    if (line[i] === sep) return i;
  }
  return -1;
}

function rawPairs(text, format) {
  const out = [];
  let skipped = 0;
  if (format === "json") {
    const data = JSON.parse(String(text).replace(/^﻿/, ""));
    const list = Array.isArray(data) ? data : data && typeof data === "object" ? Object.entries(data) : null;
    if (!list) throw new Error("JSON must be an object of key to value or an array of pairs");
    for (const item of list) {
      const pair = Array.isArray(item) ? item : item && typeof item === "object" ? [item.key, item.value] : [];
      if (typeof pair[0] === "string" && typeof pair[1] === "string") out.push([pair[0], pair[1]]);
      else skipped++;
    }
    return { out, skipped };
  }
  if (format === "csv") {
    const rows = parseCsv(text);
    const header = (rows[0] || []).map(name => name.trim().toLowerCase());
    let key = ["key", "source", "original", "msgid"].map(n => header.indexOf(n)).find(i => i >= 0);
    let value = ["value", "translation", "vi", "msgstr"].map(n => header.indexOf(n)).find(i => i >= 0);
    let body = rows.slice(1);
    if (key === undefined || value === undefined) { key = 0; value = 1; body = rows; }
    for (const row of body) {
      if (row.length <= Math.max(key, value)) { skipped++; continue; }
      out.push([row[key], row[value]]);
    }
    return { out, skipped };
  }
  for (const line of lines(text)) {
    if (!line.trim()) continue;
    if (format === "nahook_untranslated") { out.push([unescape(line), ""]); continue; }
    if (format === "xunity") {
      const t = line.trimStart();
      if (t.startsWith("//") || /^#(?:un)?set\b/i.test(t)) continue;
      if (/^s?r:"/.test(t)) { skipped++; continue; }
      const at = unescapedIndex(line, "=");
      if (at < 0) { skipped++; continue; }
      out.push([unescape(line.slice(0, at)), unescape(line.slice(at + 1))]);
      continue;
    }
    const at = line.indexOf("\t");
    if (at < 0) { skipped++; continue; }
    const key = line.slice(0, at), value = line.slice(at + 1);
    out.push(format === "nahook_tsv" ? [unescape(key), unescape(value)] : [key, value]);
  }
  return { out, skipped };
}

/** Parse a translation file: { pairs: [{key, value}], skipped, duplicates }. The first value of a key wins. */
function parsePairs(text, format) {
  if (!FORMATS.includes(format)) throw new Error("unknown format " + format + " (use " + FORMATS.join(", ") + ")");
  const { out, skipped: raw } = rawPairs(text, format);
  const seen = new Set(), pairs = [];
  let skipped = raw, duplicates = 0;
  for (const [key, value] of out) {
    if (!key) { skipped++; continue; }
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    pairs.push({ key, value });
  }
  return { pairs, skipped, duplicates };
}

/** Guess the format from the file name and content, or null when it does not look like a translation file. */
function detectFormat(fileName, text) {
  const name = path.basename(fileName).toLowerCase(), ext = path.extname(name);
  if (name === "na-hook-translations.tsv") return "nahook_tsv";
  if (name === "untranslated.txt") return "nahook_untranslated";
  if (XUNITY_SKIP.has(name)) return null;
  const has = format => { try { return parsePairs(text, format).pairs.length > 0; } catch { return false; } };
  if (ext === ".json") return has("json") ? "json" : null;
  if (ext === ".csv") return has("csv") ? "csv" : null;
  if (ext !== ".txt" && ext !== ".tsv") return null;
  const sample = lines(text).filter(line => line.trim()).slice(0, 200);
  if (!sample.length) return null;
  const share = test => sample.filter(test).length / sample.length;
  if (share(line => line.split("\t").length === 2) >= 0.6) return "tsv";
  const body = sample.filter(line => !/^\s*(?:\/\/|#(?:un)?set\b)/i.test(line));
  if (body.length && body.filter(line => unescapedIndex(line, "=") > 0).length / body.length >= 0.6) return "xunity";
  return null;
}

/** Which side looks Vietnamese: "value" (normal), "key" (swap needed) or "none". */
function vietnameseSide(pairs) {
  const looks = texts => {
    const filled = texts.filter(text => text && text.trim());
    return filled.length >= 3 && filled.filter(text => VIETNAMESE.test(text)).length / filled.length > 0.05;
  };
  if (looks(pairs.map(pair => pair.value))) return "value";
  if (looks(pairs.map(pair => pair.key))) return "key";
  return "none";
}

const clip = text => text.length > 120 ? text.slice(0, 120) + "…" : text;

/** List translation files in the game folder that a proxy or plugin could be reading. */
function scanGame(gameRoot) {
  const candidates = [];
  let truncated = false;
  function visit(dir, depth, rel) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const hasDll = entries.some(entry => entry.isFile() && /\.dll$/i.test(entry.name));
    const inTranslation = rel.some(part => part.toLowerCase() === "translation");
    for (const entry of entries) {
      if (truncated) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name.toLowerCase())) visit(full, depth + 1, [...rel, entry.name]);
        continue;
      }
      if (!entry.isFile() || !/\.(?:txt|tsv|csv|json)$/i.test(entry.name)) continue;
      const own = /^(?:na-hook-translations\.tsv|untranslated\.txt)$/i.test(entry.name);
      if (!own && !hasDll && !inTranslation) continue;
      let size;
      try { size = fs.statSync(full).size; } catch { continue; }
      if (size > MAX_BYTES) continue;
      let text;
      try { text = fs.readFileSync(full, "utf8"); } catch { continue; }   // locked or no read access: skip, keep scanning
      const format = detectFormat(entry.name, text);
      if (!format) continue;
      const parsed = parsePairs(text, format);
      if (!parsed.pairs.length) continue;
      if (candidates.length >= MAX_CANDIDATES) { truncated = true; return; }
      const file = [...rel, entry.name].join("/");
      const item = { file, format, pairs: parsed.pairs.length,
        sample: parsed.pairs.slice(0, 3).map(pair => ({ key: clip(pair.key), value: clip(pair.value) })),
        vietnamese_side: format === "nahook_untranslated" ? "none" : vietnameseSide(parsed.pairs) };
      if (format === "nahook_untranslated") item.next = `Texts the proxy showed without a translation: proxy_import {file: "${file}", apply: true} adds them as untranslated rows.`;
      candidates.push(item);
    }
  }
  visit(gameRoot, 0, []);
  return { candidates, truncated };
}

/**
 * proxy_import: no file → list candidates; file → preview; apply → write into the project.
 * Never writes into the game folder, never overwrites or approves.
 */
function proxyImport(project, { file, format, swap = false, apply = false } = {}) {
  if (!file) {
    const scan = scanGame(project.game_root);
    return { ...scan, next: scan.candidates.length
      ? "Pick a file and preview it with proxy_import {file}. Use swap:true when vietnamese_side is key."
      : "No translation files found next to DLLs or in a Translation folder. Translations embedded inside a DLL cannot be read." };
  }
  let full;
  try { full = resolveWithin(project.game_root, file); }   // real path, so junctions and links cannot lead outside
  catch (err) { throw /outside|invalid Windows/.test(err.message) ? new Error("file must be inside the game folder: " + file) : err; }
  const rel = path.relative(fs.realpathSync(project.game_root), full);
  if (!rel) throw new Error("file must be inside the game folder: " + file);
  const stat = fs.statSync(full);
  if (!stat.isFile()) throw new Error("not a file: " + file);
  if (stat.size > MAX_BYTES) throw new Error("file exceeds 64 MiB: " + file);
  const text = fs.readFileSync(full, "utf8");
  const relative = rel.split(path.sep).join("/");
  const chosen = format || detectFormat(full, text);
  if (!chosen) throw new Error("cannot tell the format of " + relative + ": pass format (" + FORMATS.join(", ") + ")");
  const parsed = parsePairs(text, chosen);
  const keysOnly = chosen === "nahook_untranslated";
  const pairs = swap && !keysOnly ? parsed.pairs.map(pair => ({ key: pair.value, value: pair.key })) : parsed.pairs;
  const { importPairs } = require("../core/project-translation");
  const result = importPairs(project, pairs, { apply, keysOnly, importedFrom: chosen + ":" + relative });
  return { file: relative, format: chosen, pairs: parsed.pairs.length, skipped: parsed.skipped, duplicates: parsed.duplicates,
    vietnamese_side: keysOnly ? "none" : vietnameseSide(parsed.pairs), swapped: Boolean(swap && !keysOnly), ...result,
    next: result.applied
      ? "Review imported rows with translation_batch {only: \"unreviewed\"}, then continue with only: \"untranslated\"."
      : apply ? "Nothing new to write." : "Preview only. Run again with apply:true to write." };
}

module.exports = { FORMATS, MAX_BYTES, parsePairs, detectFormat, vietnameseSide, scanGame, proxyImport };
