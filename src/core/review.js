"use strict";
// Review round trip for people who do not run na-hook:
//   export : one self-contained HTML file (editor UI + embedded entries). The reviewer opens it
//            in a browser, edits / approves / asks for changes, and downloads a result .json.
//   import : that result .json, or a CSV / PO file a translator filled in, back into the
//            translation file (project mode: with conflict checks against the current text).
const fs = require("node:fs");
const path = require("node:path");
const { TranslateModule, TAG_RE_SRC } = require("./translate");
const { rowId, rowIssues, revisionOf, REVIEW_STATES } = require("./project-translation");

const REVIEW_FORMAT = "na-hook-review";
const EDITOR_DIR = path.join(__dirname, "..", "editor");
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

// ---- CSV --------------------------------------------------------------------------------
/** RFC 4180 CSV -> array of rows (arrays of fields). Accepts a UTF-8 BOM, CRLF or LF. */
function parseCsv(text) {
  text = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", quoted = false, i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { quoted = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (quoted) throw new Error("CSV: unterminated quoted field");
  row.push(field);
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

const STATE_ALIASES = {
  approved: "approved", approve: "approved", ok: "approved", yes: "approved", "duyệt": "approved", "đã duyệt": "approved",
  changes_requested: "changes_requested", "changes requested": "changes_requested", reject: "changes_requested", rejected: "changes_requested",
  fix: "changes_requested", "cần sửa": "changes_requested", "sửa": "changes_requested",
};

function reviewFrom(state, note) {
  const raw = String(state || "").trim().toLowerCase();
  if (!raw) return undefined;   // a note without a decision is ignored
  const mapped = STATE_ALIASES[raw];
  if (!mapped) throw new Error("unknown review state: " + state + " (use approved or changes_requested)");
  const out = { state: mapped };
  if (note && String(note).trim()) out.note = String(note).trim();
  return out;
}

function csvEntries(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const header = rows[0].map(name => name.trim().toLowerCase());
  const col = (...names) => names.map(name => header.indexOf(name)).find(index => index >= 0);
  const key = col("key", "source", "msgid", "original"), value = col("value", "translation", "msgstr", "vi");
  if (key === undefined || value === undefined) throw new Error("CSV needs a header with key and value columns");
  const id = col("id"), state = col("review", "state"), note = col("note", "comment");
  return rows.slice(1).map((row, line) => {
    const entry = { key: row[key] ?? "", value: row[value] ?? "" };
    if (id !== undefined && row[id]) entry.id = row[id];
    try {
      const review = reviewFrom(state !== undefined ? row[state] : "", note !== undefined ? row[note] : "");
      if (review) entry.review = review;
    } catch (err) { throw new Error(`CSV line ${line + 2}: ${err.message}`); }
    return entry;
  }).filter(entry => entry.key);
}

// ---- PO ---------------------------------------------------------------------------------
function unescapePo(text) {
  return text.replace(/\\(.)/g, (match, ch) => ({ n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" })[ch] ?? ch);
}

/** gettext PO -> [{ id?, key, value, fuzzy }]; msgctxt carries the na-hook entry id. */
function poEntries(text) {
  const out = [];
  let current = null, field = null;
  const flush = () => {
    if (current && current.msgid !== undefined && current.msgid !== "") {
      out.push({ ...(current.msgctxt ? { id: current.msgctxt } : {}), key: current.msgid, value: current.msgstr || "", fuzzy: current.fuzzy });
    }
    current = null; field = null;
  };
  for (const raw of String(text).replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    if (line.startsWith("#")) {
      if (current && current.msgid !== undefined) flush();
      current ||= {};
      if (/^#,.*\bfuzzy\b/.test(line)) current.fuzzy = true;
      continue;
    }
    const m = /^(msgctxt|msgid|msgstr)\s+"(.*)"$/.exec(line);
    if (m) {
      if (m[1] === "msgctxt" && current && current.msgid !== undefined) flush();
      if (m[1] === "msgid" && current && current.msgid !== undefined) flush();
      current ||= {};
      field = m[1];
      current[field] = unescapePo(m[2]);
      continue;
    }
    const cont = /^"(.*)"$/.exec(line);
    if (cont && current && field) { current[field] += unescapePo(cont[1]); continue; }
    if (/^msgid_plural|^msgstr\[/.test(line)) throw new Error("PO plural forms are not supported");
    throw new Error("PO: cannot read line: " + raw.slice(0, 80));
  }
  flush();
  return out;
}

// ---- review result JSON -----------------------------------------------------------------
function reviewJsonEntries(data) {
  if (data?.format !== REVIEW_FORMAT || !Array.isArray(data.entries)) throw new Error("not a na-hook review result (format " + REVIEW_FORMAT + ")");
  const by = typeof data.reviewer === "string" && data.reviewer.trim() ? data.reviewer.trim().slice(0, 100) : null;
  return data.entries.map(entry => {
    if (!entry || typeof entry.key !== "string") throw new Error("review entries need a key");
    const out = { key: entry.key };
    if (typeof entry.id === "string" && entry.id) out.id = entry.id;
    if (typeof entry.value === "string") out.value = entry.value;
    if (typeof entry.expected_value === "string") out.expected_value = entry.expected_value;
    if (entry.review === null) out.review = null;
    else if (entry.review) {
      if (!REVIEW_STATES.includes(entry.review.state)) throw new Error("unknown review state: " + entry.review.state);
      out.review = { state: entry.review.state, ...(entry.review.note ? { note: String(entry.review.note) } : {}), ...(by ? { by } : {}) };
    }
    return out;
  });
}

/** Read a CSV / PO / review-result JSON file: { format, entries, fuzzy_skipped, meta }. */
function readImportFile(filename) {
  const stat = fs.statSync(filename);
  if (!stat.isFile()) throw new Error("not a file: " + filename);
  if (stat.size > MAX_IMPORT_BYTES) throw new Error("import file exceeds 64 MiB");
  const text = fs.readFileSync(filename, "utf8");
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".csv") return { format: "csv", entries: csvEntries(text), fuzzy_skipped: 0 };
  if (ext === ".po") {
    const all = poEntries(text);
    return { format: "po", entries: all.filter(entry => !entry.fuzzy).map(({ fuzzy, ...entry }) => entry), fuzzy_skipped: all.filter(entry => entry.fuzzy).length };
  }
  if (ext === ".json") {
    const data = JSON.parse(text.replace(/^﻿/, ""));
    return { format: "review", entries: reviewJsonEntries(data), fuzzy_skipped: 0,
      meta: { project_id: data.project_id || null, revision: data.revision ?? null, reviewer: data.reviewer || null } };
  }
  throw new Error("unsupported import file (use .csv, .po or a na-hook review .json): " + filename);
}

/** Import into a plain translations.json (no project): by key, values and review decisions. */
function importIntoFile(filename, entries) {
  const translator = new TranslateModule();
  const data = translator.readFile(filename);
  const byKey = new Map(data.strings.map((row, index) => [row.key, index]));
  const result = { applied: 0, skipped: 0, rejected: [], conflicts: [], unknown: [], warnings: [] };
  for (const entry of entries) {
    const hasValue = typeof entry.value === "string" && entry.value !== "";
    if (!hasValue && entry.review === undefined) { result.skipped++; continue; }
    const index = byKey.get(entry.key);
    if (index === undefined) { result.unknown.push(entry.key); continue; }
    const row = data.strings[index];
    if (entry.expected_value !== undefined && entry.expected_value !== (row.value || "")) { result.conflicts.push({ index, key: row.key, value: row.value || "" }); continue; }
    if (hasValue) {
      const check = translator.validate({ strings: [{ key: row.key, value: entry.value }], glossary: data.glossary || [] }, { strictTags: true });
      if (!check.valid) { result.rejected.push({ index, key: row.key, errors: check.errors }); continue; }
      if (entry.value !== row.value && entry.review === undefined) delete row.review;
      row.value = entry.value;
      for (const warning of check.warnings) result.warnings.push(`#${index} ${warning}`);
    }
    if (entry.review === null) delete row.review;
    else if (entry.review) row.review = { ...entry.review, at: new Date().toISOString() };
    result.applied++;
  }
  if (result.applied) {
    data.metadata ||= {};
    data.metadata.updated = new Date().toISOString();
    translator.writeFile(filename, data);
  }
  return result;
}

// ---- standalone review HTML -------------------------------------------------------------
const clip = (text, max = 300) => text == null ? null : String(text).length > max ? String(text).slice(0, max) + "…" : String(text);

/** Entries for the review page: every row matching `only` / `query`, with context for the reviewer. */
function reviewItems(data, { only = "all", query, source } = {}) {
  const translator = new TranslateModule();
  const items = [];
  for (let offset = 0; ;) {
    const page = translator.batch(data, { offset, limit: 500, only, query,
      sinceRevision: only === "update_delta" ? data.metadata?.update_revision ?? Infinity : undefined,
      match: row => source == null || row.source_ref?.path === source });
    for (const item of page.items) {
      const row = data.strings[item.index];
      items.push({
        id: rowId(row), key: row.key, value: row.value || "",
        status: row.status || (row.value ? "translated" : "untranslated"), review: row.review || null,
        source_ref: row.source_ref || null, source_fn: row.source_fn || "", origin: row.origin || null,
        source_missing: Boolean(row.source_missing), previous_translation: row.previous_translation || null,
        tags: item.tags, glossary: item.glossary, hint: item.hint,
        context: { prev: clip(item.context.prev), next: clip(item.context.next) },
        issues: rowIssues(translator, row, data.glossary),
      });
    }
    offset += page.items.length;
    if (!page.items.length || offset >= page.matched) break;
  }
  return items;
}

/** One HTML file with the editor UI inlined and the entries embedded (works from file://). */
function buildReviewHtml(data, { title, projectId, only = "all", query, source } = {}) {
  const payload = {
    title: title || "Duyệt bản Việt hóa",
    project_id: projectId || null,
    revision: revisionOf(data),
    language: data.metadata?.language || "vi",
    exported_at: new Date().toISOString(),
    filter: only,
    tag_re: TAG_RE_SRC,
    items: reviewItems(data, { only, query, source }),
  };
  const json = JSON.stringify(payload).replace(/</g, "\\u003c");   // data block, not JS: only </script matters
  const script = fs.readFileSync(path.join(EDITOR_DIR, "editor.js"), "utf8");
  if (/<\/script/i.test(script)) throw new Error("editor.js must not contain a closing script tag");
  let html = fs.readFileSync(path.join(EDITOR_DIR, "index.html"), "utf8");
  const tag = '<script src="/editor.js" defer></script>';
  if (!html.includes(tag) || !html.includes("</body>")) throw new Error("editor template is missing its script tag");
  html = html
    .replace(/<meta name="na-hook-token"[^>]*>\r?\n?/, "")
    .replace(/<title>[^<]*<\/title>/, () => "<title>" + escapeHtml(payload.title) + "</title>")
    .replace(tag, () => '<script id="na-hook-data" type="application/json">' + json + "</script>")
    .replace("</body>", () => "<script>\n" + script + "\n</script>\n</body>");
  return { html, count: payload.items.length, revision: payload.revision };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
}

module.exports = { parseCsv, csvEntries, poEntries, reviewJsonEntries, readImportFile, importIntoFile, reviewItems, buildReviewHtml, REVIEW_FORMAT };
