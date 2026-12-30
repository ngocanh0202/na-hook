"use strict";
// Translation I/O module for na-hook game translation workflow.
// JSON (working format) / CSV / PO / proxy-TSV export, tag extraction, validation.
const multipartStore = require("./translation-store");
const fs = require("fs");
const path = require("path");

// One regex for every kind of token that must survive translation unchanged.
//   {0} {1:N0} {name}            .NET / Unreal FText placeholders
//   %s %d %5.2f %1$s %%          printf
//   \n \r \t (literal escapes)   escape sequences stored in the text
//   [color=red] [/color] [b]     BBCode (Godot RichTextLabel, many engines)
//   <color=#fff> </size> <br/>   Unity rich text / HTML-like; Unreal "</>"
const TAG_SOURCES = [
  "\\{[0-9]+(?::[^}]*)?\\}",
  "\\{[A-Za-z_][A-Za-z0-9_]*\\}",
  "%(?:[0-9]+\\$)?[-+0#]*[0-9]*(?:\\.[0-9]+)?(?:hh|h|ll|l|L|z|j|t)?[diuoxXeEfFgGcsp]",
  "%%",
  "\\{\\/?[A-Za-z_][A-Za-z0-9_]*=[^{}]*\\}",   // Ren'Py {w=0.5} {color=#f00} {a=url}
  "\\{\\/[A-Za-z_][A-Za-z0-9_]*\\}",           // Ren'Py closing {/b} {/i}
  "\\[[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)+(?:![a-z]+)?\\]",   // Ren'Py [player.name] [x!t]
  "\\\\[A-Za-z]{1,2}\\[[0-9A-Za-z_]*\\]",   // RPG Maker style \C[2] \N[1] \V[3]
  "\\\\[{}.|!><^$G]",                       // RPG Maker \{ \} \. \| \! \> \< \^ \$ \G
  "\\\\[nrt]",
  "\\[\\/?[A-Za-z_][A-Za-z0-9_]*(?:=[^\\]]*)?\\]",
  "<\\/?[A-Za-z][^<>]*>",
  "<\\/>",
];
const TAG_RE_SRC = TAG_SOURCES.join("|");
// printf-like tokens: a mismatch here can crash the game's formatter.
const FORMAT_RE = /^(%|\{)/;

function newMetadata(lang) {
  return { tool: "na-hook", created: new Date().toISOString(), language: lang || "", format_version: "1.0" };
}

class TranslateModule {
  constructor() {}

  /** All tag tokens in order of appearance (duplicates kept). */
  extractTags(text) {
    const out = [];
    const re = new RegExp(TAG_RE_SRC, "g");
    let m;
    while ((m = re.exec(String(text || ""))) !== null) out.push(m[0]);
    return out;
  }

  /** Extract engine tags/placeholders from source text. Returns { text, tags } (unique). */
  preserveTags(sourceText) {
    return { text: sourceText, tags: [...new Set(this.extractTags(sourceText))] };
  }

  /** Create an empty translation map file in gameDir. Returns { path, map }. */
  createMap(gameDir) {
    const filePath = path.join(gameDir, "translations.json");
    const map = { metadata: newMetadata(""), strings: [] };
    fs.writeFileSync(filePath, JSON.stringify(map, null, 2), "utf8");
    return { path: filePath, map };
  }

  /** Read and sanity-check a translation file. Returns the parsed object. */
  readFile(jsonPath) {
    const data = multipartStore.readStore(jsonPath);
    if (!data || !Array.isArray(data.strings)) throw new Error("Missing strings array in translation map");
    return data;
  }

  /** Load a translation map from JSON. Returns [{ key, value }, ...]. */
  loadMap(jsonPath) {
    return this.readFile(jsonPath).strings.map(s => ({ key: s.key || "", value: s.value || "" }));
  }

  /** Load translation pairs from JSON; returns only non-empty translations. */
  importJSON(jsonPath) {
    return this.readFile(jsonPath).strings
      .filter(s => s.key && s.value && s.value.length > 0)
      .map(s => ({ key: s.key, value: s.value }));
  }

  /**
   * Export captured strings to a JSON translation map. Deduplicates by text.
   * If `mergeFrom` (path) exists, existing entries/values are kept and only new
   * strings are appended — so re-exporting never loses finished translations.
   * Returns { total, added, kept }.
   */
  exportJSON(captures, outputPath, opts) {
    opts = opts || {};
    let base = null;
    const mergePath = opts.mergeFrom === undefined ? null : opts.mergeFrom;
    if (mergePath && fs.existsSync(mergePath)) base = this.readFile(mergePath);
    const map = base || { metadata: newMetadata(opts.language), strings: [] };
    if (opts.language) map.metadata = Object.assign({}, map.metadata, { language: opts.language });
    const index = new Set(map.strings.map(s => s.key));
    const kept = map.strings.length;
    let added = 0;
    for (const [, fn, text] of captures) {
      if (!text || index.has(text)) continue;
      index.add(text);
      map.strings.push({ key: text, value: "", tags: this.preserveTags(text).tags, source_fn: fn });
      added++;
    }
    if (map.metadata) map.metadata.updated = new Date().toISOString();
    fs.writeFileSync(outputPath, JSON.stringify(map, null, 2), "utf8");
    return { total: map.strings.length, added, kept };
  }

  /**
   * Normalise captures ([ts,fn,text]) or map entries ({key,value,source_fn,id,review}) to entries.
   * Deduplicated by key, or by id when byId is set (project rows may share a source text).
   */
  _entries(items, { byId = false } = {}) {
    const seen = new Set(); const out = [];
    for (const it of items) {
      const e = Array.isArray(it) ? { key: it[2], value: "", source_fn: it[1] }
        : { key: it.key, value: it.value || "", source_fn: it.source_fn || "", id: it.id || "", review: it.review || null };
      const identity = byId && e.id ? "id\0" + e.id : "key\0" + e.key;
      if (!e.key || seen.has(identity)) continue;
      seen.add(identity); out.push(e);
    }
    return out;
  }

  /**
   * Export to CSV (key,value,tags,source_function,id,review,note). Accepts captures or map entries.
   * The file can be edited (value / review / note columns) and imported back with translation_import.
   */
  exportCSV(items, outputPath) {
    const lines = ["key,value,tags,source_function,id,review,note"];
    for (const e of this._entries(items, { byId: true })) {
      lines.push([e.key, e.value, this.preserveTags(e.key).tags.join(" "), e.source_fn, e.id || "",
        (e.review && e.review.state) || "", (e.review && e.review.note) || ""].map(f => this._csvField(f)).join(","));
    }
    fs.writeFileSync(outputPath, "﻿" + lines.join("\r\n") + "\r\n", "utf8"); // BOM: Excel opens UTF-8 correctly
    return lines.length - 1;
  }

  /** Export to gettext PO. Accepts captures or map entries (value -> msgstr). */
  exportPO(items, outputPath, lang, project) {
    let po = `# ${project || "na-hook"} translation file\n# Generated by na-hook\n`;
    po += `msgid ""\nmsgstr ""\n`;
    po += `"Project-Id-Version: ${project || "na-hook"}\\n"\n`;
    po += `"Language: ${lang || "vi"}\\n"\n`;
    po += `"MIME-Version: 1.0\\n"\n`;
    po += `"Content-Type: text/plain; charset=UTF-8\\n"\n`;
    po += `"Content-Transfer-Encoding: 8bit\\n"\n`;
    po += `"X-Generator: na-hook\\n"\n\n`;
    let n = 0;
    for (const e of this._entries(items, { byId: true })) {
      if (e.review && e.review.note) po += `# ${String(e.review.note).replace(/\r?\n/g, " ")}\n`;
      if (e.source_fn) po += `#: ${String(e.source_fn).replace(/\r?\n/g, " ")}\n`;
      if (e.id) po += `msgctxt "${this._escapePO(e.id)}"\n`;
      po += `msgid "${this._escapePO(e.key)}"\nmsgstr "${this._escapePO(e.value)}"\n\n`;
      n++;
    }
    fs.writeFileSync(outputPath, po, "utf8");
    return n;
  }

  /**
   * Export translated pairs as the line format read by the generated DLL proxy:
   *   key<TAB>value   (UTF-8, `\\` `\t` `\n` `\r` escaped). Returns number of lines.
   */
  exportProxyTSV(entries, outputPath) {
    const result = this.proxyTSV(entries);
    fs.writeFileSync(outputPath, result.text, "utf8");
    return result.count;
  }

  proxyTSV(entries) {
    const esc = s => String(s).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
    const lines = [];
    for (const e of this._entries(entries)) if (e.value) lines.push(esc(e.key) + "\t" + esc(e.value));
    return { text: lines.join("\n") + (lines.length ? "\n" : ""), count: lines.length };
  }

  /**
   * Validate a translation map ([{key,value}] or {strings:[...]}).
   * Errors   : empty/duplicate key; placeholder ({0} %s ...) missing or extra in value.
   * Warnings : markup tag ([color], <b>, \n) missing/extra; likely UI overflow.
   * Untranslated entries (empty value) are counted, not treated as errors.
   */
  validate(map, { strictTags = false } = {}) {
    const list = Array.isArray(map) ? map : (map && map.strings) || [];
    const glossary = (!Array.isArray(map) && map && Array.isArray(map.glossary)) ? map.glossary : [];
    const errors = [], warnings = [];
    const rowErrors = {};
    const seen = new Set();
    let translated = 0;
    const count = arr => arr.reduce((m, t) => (m[t] = (m[t] || 0) + 1, m), {});
    list.forEach((entry, i) => {
      const key = entry.key || "", value = entry.value || "";
      const label = `Entry ${i} "${key.slice(0, 40)}"`;
      if (!key) { errors.push(`Entry ${i}: empty key`); return; }
      const identity = entry.id ? `id\0${entry.id}` : `key\0${key}`;
      if (seen.has(identity)) errors.push(`${label}: duplicate ${entry.id ? "id" : "key"}`);
      seen.add(identity);
      if (!value) return;
      translated++;
      const k = count(this.extractTags(key)), v = count(this.extractTags(value));
      for (const t of new Set([...Object.keys(k), ...Object.keys(v)])) {
        const a = k[t] || 0, b = v[t] || 0;
        if (a === b) continue;
        const msg = `${label}: tag ${t} appears ${a}x in key but ${b}x in value`;
        if (strictTags || (FORMAT_RE.test(t) && t !== "%%")) { errors.push(msg); (rowErrors[i] = rowErrors[i] || []).push(msg); }
        else warnings.push(msg);
      }
      for (const g of this._glossaryHits(key, glossary)) {
        if (g.translation && value.toLowerCase().indexOf(g.translation.toLowerCase()) < 0) {
          warnings.push(`${label}: glossary term "${g.term}" should be translated as "${g.translation}"`);
        }
      }
      if (value.length > Math.max(key.length * 2, key.length + 10)) {
        warnings.push(`${label}: value is ${(value.length / key.length).toFixed(1)}x longer than key — possible UI overflow`);
      }
    });
    return { valid: errors.length === 0, errors, warnings, row_errors: rowErrors,
             stats: { total: list.length, translated, untranslated: list.length - translated } };
  }

  /**
   * Next slice of work for a translator (human or AI).
   * opts: { offset=0, limit=50, only, query }
   *   only: untranslated (default) | all
   *       | flagged           validation errors/warnings, source changed (needs_review) or source gone
   *       | needs_review      source text changed since it was translated (value was reset)
   *       | unreviewed        translated, no review decision yet
   *       | changes_requested a reviewer asked for changes (see review.note)
   *       | approved          a reviewer approved it
   *   query: case-insensitive substring over key and value
   * Returns { total, untranslated, matched, offset, items:[{index,key,value,tags,source_fn,
   *           context:{prev,next}, glossary:[{term,translation,note}], hint, review}] }
   */
  batch(data, opts) {
    opts = opts || {};
    const list = data.strings || [], glossary = data.glossary || [];
    const only = opts.only || "untranslated";
    const limit = Math.max(1, Math.min(500, opts.limit || 50)), offset = Math.max(0, opts.offset || 0);
    const ranked = this.select(data, { ...opts, only });
    const items = ranked.slice(offset, offset + limit).map((i) => {
      const e = list[i], key = e.key || "";
      const hint = [];
      if (key.length <= 24 && !/[.!?。]$/.test(key) && key.indexOf("\n") < 0) hint.push("short UI label: keep it short");
      if (/%|\{/.test(key)) hint.push("template: keep placeholders, numbers/names are filled in at runtime");
      return { index: i, key, value: e.value || "", tags: this.preserveTags(key).tags, source_fn: e.source_fn || "",
        context: { prev: i > 0 ? list[i - 1].key : null, next: i + 1 < list.length ? list[i + 1].key : null },
        glossary: this._glossaryHits(key, glossary), hint: hint.join("; "), review: e.review || null };
    });
    return { total: list.length, untranslated: list.filter((e) => !e.value).length, matched: ranked.length, offset, items };
  }

  /** Indexes of the rows that validate() has something to say about. */
  flagged(data) {
    const found = new Set(), v = this.validate({ strings: data.strings || [], glossary: data.glossary || [] });
    for (const m of v.errors.concat(v.warnings)) { const n = /^Entry (\d+)/.exec(m); if (n) found.add(+n[1]); }
    return found;
  }

  isFlagged(row, glossary) { return this.flagged({ strings: [row], glossary }).size > 0; }

  /** Indexes of the rows that batch() pages through, in order. opts.flagged: a kept result of flagged(). */
  select(data, opts) {
    const list = data.strings || [], { only } = opts;
    const query = typeof opts.query === "string" ? opts.query.trim().toLowerCase() : "";
    const flagged = only === "flagged" ? opts.flagged || this.flagged(data) : null;
    const state = e => (e.review && e.review.state) || null;
    const normalize = text => String(text || "").normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
    const needle = opts.live ? normalize(query) : "";
    const exact = [], idx = [];
    list.forEach((e, i) => {
      if (opts.match && !opts.match(e)) return;
      if (opts.sinceRevision != null && !(e.source_revision === opts.sinceRevision)) return;
      if (only === "untranslated" && (e.value || e.source_missing)) return;
      if (only === "flagged" && !flagged.has(i) && e.status !== "needs_review" && !e.source_missing) return;
      if (only === "needs_review" && e.status !== "needs_review") return;
      if (only === "unreviewed" && (!e.value || e.source_missing || state(e))) return;
      if (only === "changes_requested" && state(e) !== "changes_requested") return;
      if (only === "approved" && state(e) !== "approved") return;
      if (opts.live) {
        if (!needle) return;
        const key = normalize(e.key), value = normalize(e.value);
        if (key === needle || value === needle) return exact.push(i);
        if (!key.includes(needle) && !value.includes(needle)) return;
      } else if (query && String(e.key || "").toLowerCase().indexOf(query) < 0 && String(e.value || "").toLowerCase().indexOf(query) < 0) return;
      idx.push(i);
    });
    return exact.length ? exact.concat(idx) : idx;
  }

  /**
   * Apply translations [{key, value}] (or {index, value}) and glossary updates
   * [{term, translation, note}] to `data` in place. Entries whose value breaks a
   * placeholder are rejected (not written). Returns { applied, rejected, warnings, unknown }.
   */
  apply(data, entries, glossaryUpdates) {
    data.strings = data.strings || [];
    const byKey = new Map(data.strings.map((e, i) => [e.key, i]));
    if (Array.isArray(glossaryUpdates) && glossaryUpdates.length) {
      data.glossary = data.glossary || [];
      for (const g of glossaryUpdates) {
        if (!g || !g.term) continue;
        const ex = data.glossary.find((x) => x.term.toLowerCase() === String(g.term).toLowerCase());
        if (ex) Object.assign(ex, { translation: g.translation != null ? g.translation : ex.translation, note: g.note != null ? g.note : ex.note });
        else data.glossary.push({ term: String(g.term), translation: String(g.translation || ""), note: g.note ? String(g.note) : "" });
      }
    }
    let applied = 0; const rejected = [], warnings = [], unknown = [];
    for (const it of entries || []) {
      const i = it.index != null && data.strings[it.index] ? it.index : byKey.get(it.key);
      if (i === undefined) { unknown.push(it.key != null ? it.key : "#" + it.index); continue; }
      const e = data.strings[i], value = String(it.value == null ? "" : it.value);
      const v = this.validate({ strings: [{ key: e.key, value }], glossary: data.glossary || [] });
      if (!v.valid) { rejected.push({ index: i, key: e.key, errors: v.errors.map((m) => m.replace(/^Entry 0 "[^"]*": /, "")) }); continue; }
      e.value = value; applied++;
      for (const w of v.warnings) warnings.push(`#${i} ` + w.replace(/^Entry 0 /, ""));
    }
    if (data.metadata) data.metadata.updated = new Date().toISOString();
    return { applied, rejected, warnings, unknown };
  }

  /** Glossary entries whose term occurs in `text` (case-insensitive, whole word for Latin terms). */
  _glossaryHits(text, glossary) {
    const out = [];
    const low = String(text || "").toLowerCase();
    for (const g of glossary || []) {
      if (!g || !g.term) continue;
      const t = String(g.term).toLowerCase();
      const word = /^[a-z0-9 '\-]+$/.test(t);
      const hit = word ? new RegExp("(^|[^a-z0-9])" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^a-z0-9])").test(low) : low.indexOf(t) >= 0;
      if (hit) out.push({ term: g.term, translation: g.translation || "", note: g.note || "" });
    }
    return out;
  }

  /** Write JSON atomically (temp file + rename) so a crash never truncates the translation file. */
  writeFile(filePath, data) {
    const tmp = filePath + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, filePath);
  }

  // ---- internal helpers ----
  _csvField(field) {
    const str = String(field == null ? "" : field);
    return /[",\r\n]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
  }
  _escapePO(str) {
    return String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
  }
}

module.exports = { TranslateModule, TAG_RE_SRC };
