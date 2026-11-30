"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { TranslateModule } = require("./translate");
const { resolveWithin, withProjectLock, writeJsonAtomic } = require("./project");

const digest = text => createHash("sha256").update(text).digest("hex");

function revisionOf(data) {
  const revision = data.metadata?.revision;
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
}

function rowId(row) {
  return row.id || digest(`legacy\0${row.key}`);
}

function translationPath(project, file) {
  return resolveWithin(project.root, file ?? project.outputs.translations);
}

function readTranslations(filename) {
  try {
    const data = JSON.parse(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(data?.strings)) throw new Error("translation data requires a strings array");
    if (data.strings.some(row => !row || typeof row.key !== "string" || (row.value != null && typeof row.value !== "string"))) {
      throw new Error("translation entries require a string key and value");
    }
    if (data.metadata != null && (typeof data.metadata !== "object" || Array.isArray(data.metadata))) {
      throw new Error("translation metadata must be an object");
    }
    if (data.glossary != null && (!Array.isArray(data.glossary) || data.glossary.some(entry => typeof entry?.term !== "string"))) {
      throw new Error("translation glossary must contain terms");
    }
    return data;
  } catch (err) {
    if (err.code === "ENOENT") return { metadata: { tool: "na-hook", language: "vi" }, glossary: [], strings: [] };
    throw err;
  }
}

function sourceEntries(filename) {
  if (fs.statSync(filename).size > 64 * 1024 * 1024) throw new Error("JSON source exceeds the 64 MiB extraction limit");
  const root = JSON.parse(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, ""));
  const pending = [[root, ""]];
  const result = [];
  while (pending.length) {
    const [value, locator] = pending.pop();
    if (typeof value === "string" && value.trim()) result.push({ value, locator });
    else if (value && typeof value === "object") {
      const children = Object.entries(value);
      for (let index = children.length - 1; index >= 0; index--) {
        const [part, child] = children[index];
        pending.push([child, locator + "/" + part.replace(/~/g, "~0").replace(/\//g, "~1")]);
      }
    }
  }
  return result;
}

function mergeJsonSource(project, filename, destination) {
  filename = resolveWithin(project.game_root, filename);
  destination = translationPath(project, destination);
  const source = path.relative(project.game_root, filename).split(path.sep).join("/");
  return mergeSourceEntries(project, source, sourceEntries(filename), destination);
}

function mergeSourceEntries(project, source, entries, destination, { complete = true, adapter = "json" } = {}) {
  destination = translationPath(project, destination);
  return withProjectLock(project.root, () => {
    const translator = new TranslateModule();
    const data = readTranslations(destination);
    if (!entries.length && !data.strings.some(row => row.source_ref?.path === source)) {
      throw new Error("no localizable strings in " + source);
    }
    data.metadata ||= {};
    const revision = revisionOf(data) + 1;
    const byId = new Map(data.strings.filter(entry => entry.id).map(entry => [entry.id, entry]));
    const legacy = new Map(data.strings.filter(entry => !entry.id).map(entry => [entry.key, entry]));
    const observed = new Set();
    let added = 0, retained = 0, needsReview = 0;
    for (const { value, locator } of entries) {
      const id = digest(source + "\0" + locator);
      observed.add(id);
      const previous = byId.get(id) || legacy.get(value);
      const metadata = { id, source_ref: { path: source, locator }, source_text_hash: digest(value) };
      if (previous && previous.key === value) {
        Object.assign(previous, metadata, { status: previous.value ? "translated" : previous.status === "needs_review" ? "needs_review" : "untranslated" });
        delete previous.source_missing;
        legacy.delete(value);
        retained++;
      } else {
        const replacement = { ...metadata, key: value, value: "", tags: translator.preserveTags(value).tags,
          source_fn: adapter, status: previous ? "needs_review" : "untranslated", source_revision: revision };
        if (previous) {
          replacement.previous_translation = previous.value || previous.previous_translation || "";
          delete previous.source_missing;
          Object.assign(previous, replacement);
          needsReview++;
        } else {
          data.strings.push(replacement);
          added++;
        }
      }
    }
    for (const row of complete ? data.strings : []) {
      if (row.source_ref?.path !== source || observed.has(row.id) || row.source_missing) continue;
      row.source_missing = true;
      row.source_revision = revision;
    }
    data.metadata.revision = revision;
    data.metadata.updated = new Date().toISOString();
    data.metadata.extraction = { source, project_id: project.project_id, count: entries.length };
    writeJsonAtomic(destination, data);
    return { source, added, retained, needs_review: needsReview, revision: data.metadata.revision, translations_path: destination };
  });
}

function batchProjectTranslations(project, { offset = 0, limit = 50, only = "untranslated", file } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer");
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("limit must be an integer from 1 to 500");
  if (!["untranslated", "all", "flagged"].includes(only)) throw new Error("only must be untranslated, all, or flagged");
  const data = readTranslations(translationPath(project, file));
  const page = new TranslateModule().batch(data, { offset, limit, only });
  return {
    ...page,
    revision: revisionOf(data),
    next_offset: offset + page.items.length < page.matched ? offset + page.items.length : null,
    items: page.items.map(item => {
      const row = data.strings[item.index];
      return {
        ...item,
        id: rowId(row),
        status: row.status || (row.value ? "translated" : "untranslated"),
        source_ref: row.source_ref || null,
        source_text_hash: row.source_text_hash || digest(row.key),
        source_missing: Boolean(row.source_missing),
      };
    }),
  };
}

function recordIndex(indexes, key, index) {
  indexes.set(key, indexes.has(key) ? -1 : index);
}

function applyProjectTranslations(project, { entries = [], glossary, revision, file } = {}) {
  const filename = translationPath(project, file);
  if (!Array.isArray(entries)) throw new Error("translation entries must be an array");
  if (glossary != null && (!Array.isArray(glossary) || glossary.some(entry => typeof entry?.term !== "string" || !entry.term.trim()
      || (entry.translation != null && typeof entry.translation !== "string") || (entry.note != null && typeof entry.note !== "string")))) {
    throw new Error("glossary updates require terms and string values");
  }
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error("revision must be a non-negative integer");
  return withProjectLock(project.root, () => {
    const data = readTranslations(filename);
    const current = revisionOf(data);
    const result = { applied: 0, rejected: [], conflicts: [], warnings: [], unknown: [], revision: current };
    const idIndexes = new Map(), keyIndexes = new Map();
    data.strings.forEach((row, index) => {
      recordIndex(idIndexes, rowId(row), index);
      recordIndex(keyIndexes, row.key, index);
    });
    const translator = new TranslateModule();
    let changed = false;
    const stale = revision !== undefined && revision !== current;
    if (glossary?.length) {
      if (stale) result.conflicts.push({ field: "glossary", value: data.glossary || [] });
      else {
        const before = JSON.stringify(data.glossary || []);
        translator.apply(data, [], glossary);
        changed = before !== JSON.stringify(data.glossary);
      }
    }

    for (const edit of entries) {
      const byId = edit?.id !== undefined;
      if (byId && (typeof edit.id !== "string" || !edit.id)) {
        result.rejected.push({ id: edit.id, errors: ["translation ID must be a non-empty string"] });
        continue;
      }
      const index = byId ? idIndexes.get(edit.id)
        : Number.isInteger(edit?.index) && data.strings[edit.index] ? edit.index : keyIndexes.get(edit?.key);
      const row = data.strings[index];
      if (!row) {
        const target = edit?.id ?? edit?.key ?? `#${edit?.index}`;
        result.unknown.push(target);
        result.rejected.push({ id: edit?.id, key: edit?.key, errors: [index === -1 ? "ambiguous translation entry" : "unknown translation entry"] });
        continue;
      }
      const ref = { id: rowId(row), index, key: row.key };
      const expected = edit.expected_value !== undefined;
      if ((byId && (typeof edit.value !== "string" || (revision === undefined && !expected))) ||
          (expected && typeof edit.expected_value !== "string") || row.source_missing) {
        result.rejected.push({ ...ref, errors: [row.source_missing ? "source entry is missing" : "provide a text value and the revision or value that was read"] });
        continue;
      }
      if ((expected && edit.expected_value !== (row.value || "")) ||
          (stale && (!expected || revision > current || row.source_revision > revision))) {
        result.conflicts.push({ ...ref, value: row.value || "" });
        continue;
      }
      const value = String(edit.value ?? "");
      const validation = translator.validate({ strings: [{ key: row.key, value }], glossary: data.glossary }, { strictTags: true });
      if (!validation.valid) {
        result.rejected.push({ ...ref, errors: validation.errors });
        continue;
      }
      const status = value ? "translated" : row.status === "needs_review" ? "needs_review" : "untranslated";
      changed ||= value !== (row.value || "") || status !== row.status;
      row.value = value;
      row.status = status;
      result.applied++;
      for (const warning of validation.warnings) result.warnings.push(`#${index} ${warning}`);
    }
    if (changed) {
      data.metadata ||= {};
      data.metadata.revision = ++result.revision;
      data.metadata.updated = new Date().toISOString();
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      writeJsonAtomic(filename, data);
    }
    return result;
  });
}

module.exports = { readTranslations, mergeJsonSource, mergeSourceEntries, batchProjectTranslations, applyProjectTranslations };
