"use strict";

const fs = require("node:fs");
const path = require("node:path");
const multipartStore = require("./translation-store");
const { createHash } = require("node:crypto");
const { TranslateModule } = require("./translate");
const { resolveWithin, withProjectLock } = require("./project");
const { guideForBatch } = require("./translation-guide");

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

function readTranslations(filename, entry) {
  try {
    const data = multipartStore.readStore(filename, entry);
    if (data === null) return { metadata: { tool: "na-hook", language: "vi" }, glossary: [], strings: [] };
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
  const text = fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, "");
  let root;
  try {
    root = JSON.parse(text);
  } catch (error) {
    const encoded = text.replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw error;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded && bytes.toString("base64").replace(/=+$/, "") !== encoded) throw error;
    const decoded = bytes.toString("utf8");
    if (!Buffer.from(decoded, "utf8").equals(bytes) || !/^\s*[\[{]/.test(decoded)) throw error;
    root = JSON.parse(decoded.replace(/^\uFEFF/, ""));
  }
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

function mergeSourceEntries(project, source, entries, destination, options = {}) {
  return mergeSources(project, [{ source, entries }], destination, options)[0];
}

/** Merge several extracted sources ([{source, entries}]) in one locked read/write. */
function mergeSources(project, sources, destination, { complete = true, adapter = "json", update } = {}) {
  destination = translationPath(project, destination);
  return withProjectLock(project.root, () => {
    const translator = new TranslateModule();
    const data = readTranslations(destination);
    data.metadata ||= {};
    const revision = revisionOf(data) + 1;
    if (update && update.expectedRevision !== revision - 1) throw new Error("project changed since update preview; retry");
    const byId = new Map(data.strings.filter(entry => entry.id).map(entry => [entry.id, entry]));
    const legacy = new Map(data.strings.filter(entry => !entry.id).map(entry => [entry.key, entry]));
    const results = [];
    if (!update && sources.length === 1 && !sources[0].entries.length && !data.strings.some(row => row.source_ref?.path === sources[0].source)) {
      throw new Error("no localizable strings in " + sources[0].source);
    }
    for (const { source, entries, complete: sourceComplete = complete } of sources) {
      const observed = new Set();
      let added = 0, retained = 0, needsReview = 0, missing = 0;
      for (const { value, locator, context } of entries) {
        const id = digest(source + "\0" + locator);
        observed.add(id);
        const previous = byId.get(id) || legacy.get(value);
        const metadata = { id, source_ref: { path: source, locator }, source_text_hash: digest(value) };
        if (typeof context === "string") metadata.source_context = context;
        if (previous && previous.key === value) {
          Object.assign(previous, metadata, { status: previous.value ? "translated" : previous.status === "needs_review" ? "needs_review" : "untranslated" });
          delete previous.source_missing;
          if (metadata.source_context === undefined) delete previous.source_context;
          legacy.delete(value);
          retained++;
        } else {
          const replacement = { ...metadata, key: value, value: "", tags: translator.preserveTags(value).tags,
            source_fn: adapter, status: previous ? "needs_review" : "untranslated", source_revision: revision };
          if (previous) {
            replacement.previous_translation = previous.value || previous.previous_translation || "";
            delete previous.source_missing;
            delete previous.review;
            delete previous.source_context;
            Object.assign(previous, replacement);
            needsReview++;
          } else {
            data.strings.push(replacement);
            byId.set(id, replacement);
            added++;
          }
        }
      }
      for (const row of sourceComplete ? data.strings : []) {
        if (row.source_ref?.path !== source || observed.has(row.id) || row.source_missing) continue;
        row.source_missing = true;
        missing++;
        row.source_revision = revision;
      }
      results.push({ source, added, retained, needs_review: needsReview, ...(update ? { missing } : {}), revision, translations_path: destination });
    }
    data.metadata.revision = revision;
    data.metadata.updated = new Date().toISOString();
    data.metadata.extraction = sources.length === 1
      ? { source: sources[0].source, project_id: project.project_id, count: sources[0].entries.length }
      : { sources: sources.length, project_id: project.project_id, count: sources.reduce((n, item) => n + item.entries.length, 0) };
    if (update) {
      data.metadata.extraction_updates = {
        ...data.metadata.extraction_updates,
        [update.locale]: { sources: update.baseline, revision },
      };
      data.metadata.update_revision = revision;
    }
    multipartStore.writeStore(destination, data);
    return results;
  });
}

const REVIEW_STATES = ["approved", "changes_requested"];

/** Whether a row goes into a release (patch files or the proxy translation table). */
function isReleasable(row, { requireApproved = false } = {}) {
  if (!row.value || row.status === "needs_review" || row.source_missing) return false;
  const state = row.review?.state;
  if (state === "changes_requested") return false;
  return !requireApproved || state === "approved";
}

/** Review progress over the translated rows. */
function reviewSummary(strings) {
  const out = { translated: 0, approved: 0, pending: 0, changes_requested: 0 };
  for (const row of strings) {
    if (!row.value || row.source_missing) continue;
    out.translated++;
    const state = row.review?.state;
    if (state === "approved") out.approved++;
    else if (state === "changes_requested") out.changes_requested++;
    else out.pending++;
  }
  return out;
}

/** Per-row validation messages without the "Entry 0 ..." prefix. */
function rowIssues(translator, row, glossary) {
  if (!row.value) return [];
  const check = translator.validate({ strings: [{ key: row.key, value: row.value }], glossary }, { strictTags: true });
  const prefix = `Entry 0 "${row.key.slice(0, 40)}": `;
  return check.errors.concat(check.warnings).map(message => message.startsWith(prefix) ? message.slice(prefix.length) : message);
}

function batchProjectTranslations(project, {
  offset = 0, limit = 50, only = "untranslated", query, file, source, locator, id, cursor, machineDrafts = false, live = false,
} = {}) {
  if (machineDrafts) only = "unreviewed";
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer");
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("limit must be an integer from 1 to 500");
  if (!BATCH_FILTERS.includes(only)) throw new Error("only must be one of: " + BATCH_FILTERS.join(", "));
  if (query != null && typeof query !== "string") throw new Error("query must be a string");
  for (const [label, value] of Object.entries({ source, locator, id, cursor })) {
    if (value != null && typeof value !== "string") throw new Error(label + " must be a string");
  }
  const filename = translationPath(project, file);
  const entry = multipartStore.readEntry(filename);
  const multipart = multipartStore.openMultipart(filename, entry);
  const data = multipart ? { ...multipart.entry.header, strings: multipart.rows } : readTranslations(filename, entry);
  const revision = revisionOf(data);
  const filters = digest(JSON.stringify([project.project_id, filename, only, query, source, locator, id, ...(machineDrafts ? [true] : []), ...(live ? ["live"] : [])]));
  if (cursor) {
    let decoded;
    try { decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); }
    catch { throw new Error("invalid translation cursor"); }
    if (decoded?.revision !== revision || decoded.filters !== filters || !Number.isSafeInteger(decoded.offset) || decoded.offset < 0) {
      throw new Error("stale or incompatible translation cursor");
    }
    offset = decoded.offset;
  }
  // "Table:scene_*" takes every row whose locator starts that way: a whole scene, in file order.
  const prefix = locator?.length > 1 && locator.endsWith("*") ? locator.slice(0, -1) : null;
  const translator = new TranslateModule();
  const page = translator.batch(data, { offset, limit, only, query, live,
    sinceRevision: only === "update_delta" ? data.metadata?.update_revision ?? Infinity : undefined,
    match: row => (!machineDrafts || (!row.source_missing && Boolean(row.machine_provider))) &&
      (source == null || row.source_ref?.path === source) &&
      (locator == null || row.source_ref?.locator === locator || prefix !== null && Boolean(row.source_ref?.locator?.startsWith(prefix))) && (id == null || rowId(row) === id),
  });
  const items = page.items.map(item => {
    const row = multipart ? multipart.rowAt(item.index) : data.strings[item.index];
    return {
      ...item, source_fn: row.source_fn || "",
      ...(row.machine_provider ? { machine_provider: row.machine_provider } : {}),
      id: rowId(row),
      status: row.status || (row.value ? "translated" : "untranslated"),
      source_ref: row.source_ref || null,
      origin: row.origin || null,
      source_text_hash: row.source_text_hash || digest(row.key),
      source_missing: Boolean(row.source_missing),
      ...(row.source_context !== undefined ? { source_context: row.source_context } : {}),
      previous_translation: row.previous_translation || null,
      issues: rowIssues(translator, row, data.glossary),
    };
  });
  const review = reviewSummary(data.strings);
  const guide = guideForBatch(project);
  const response = count => {
    const next = offset + count < page.matched ? offset + count : null;
    return {
      ...page, revision, review, guide, items: items.slice(0, count), next_offset: next,
      ...(multipart || cursor ? { next_cursor: next === null ? null : Buffer.from(JSON.stringify({
        revision, filters, offset: next,
      })).toString("base64url") } : {}),
    };
  };
  let result = response(items.length);
  if (multipart && Buffer.byteLength(JSON.stringify(result)) > 160_000) {
    let low = 1;
    let high = items.length - 1;
    result = null;
    while (low <= high) {
      const count = Math.floor((low + high) / 2);
      const candidate = response(count);
      if (Buffer.byteLength(JSON.stringify(candidate)) <= 160_000) {
        result = candidate;
        low = count + 1;
      } else high = count - 1;
    }
    if (!result) throw new Error("translation row exceeds the batch response byte budget; use a portable export");
  }
  return result;
}

const BATCH_FILTERS = ["untranslated", "all", "flagged", "needs_review", "unreviewed", "changes_requested", "approved", "update_delta"];

/** Validate a review decision: null clears it; otherwise { state, note?, by? }. */
function normalizeReview(review) {
  if (review === null) return null;
  if (!review || typeof review !== "object" || Array.isArray(review)) throw new Error("review must be an object or null");
  if (review.state != null && !REVIEW_STATES.includes(review.state)) throw new Error("review state must be approved or changes_requested");
  for (const field of ["note", "by"]) {
    if (review[field] != null && typeof review[field] !== "string") throw new Error(`review ${field} must be a string`);
  }
  if ((review.note || "").length > 2000) throw new Error("review note exceeds 2000 characters");
  if ((review.by || "").length > 100) throw new Error("reviewer name exceeds 100 characters");
  if (review.state == null) return null;
  const out = { state: review.state };
  if (review.note && review.note.trim()) out.note = review.note.trim();
  if (review.by && review.by.trim()) out.by = review.by.trim();
  return out;
}

function recordIndex(indexes, key, index) {
  indexes.set(key, indexes.has(key) ? -1 : index);
}

function applyProjectTranslations(project, { entries = [], glossary, revision, file } = {}, { machineDraft = false, onChange = () => {}, onSaved = () => {} } = {}) {
  const filename = translationPath(project, file);
  if (!Array.isArray(entries)) throw new Error("translation entries must be an array");
  if (glossary != null && (!Array.isArray(glossary) || glossary.some(entry => typeof entry?.term !== "string" || !entry.term.trim()
      || (entry.translation != null && typeof entry.translation !== "string") || (entry.note != null && typeof entry.note !== "string")))) {
    throw new Error("glossary updates require terms and string values");
  }
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error("revision must be a non-negative integer");
  return withProjectLock(project.root, () => {
    const entry = multipartStore.readEntry(filename);
    const multipart = multipartStore.openMultipart(filename, entry);
    const data = multipart ? { ...multipart.entry.header, strings: multipart.rows } : readTranslations(filename, entry);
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
        if (changed) onChange({ glossary: true, from: JSON.parse(before), to: data.glossary });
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
      const row = multipart ? multipart.rowAt(index) : data.strings[index];
      if (!row) {
        const target = edit?.id ?? edit?.key ?? `#${edit?.index}`;
        result.unknown.push(target);
        result.rejected.push({ id: edit?.id, key: edit?.key, errors: [index === -1 ? "ambiguous translation entry" : "unknown translation entry"] });
        continue;
      }
      const ref = { id: rowId(row), index, key: row.key };
      const expected = edit.expected_value !== undefined;
      const hasValue = edit.value !== undefined;
      const hasReview = edit.review !== undefined;
      let review;
      if (hasReview) {
        try { review = normalizeReview(edit.review); }
        catch (err) {
          result.rejected.push({ ...ref, errors: [err.message] });
          continue;
        }
      }
      if ((!hasValue && !hasReview) || (hasValue && typeof edit.value !== "string") ||
          (byId && revision === undefined && !expected) ||
          (expected && typeof edit.expected_value !== "string") || row.source_missing) {
        result.rejected.push({ ...ref, errors: [row.source_missing ? "source entry is missing" : "provide a text value or review and the revision or value that was read"] });
        continue;
      }
      if (edit.expected_key !== undefined && edit.expected_key !== row.key) {
        result.conflicts.push({ ...ref, value: row.value || "", reason: "source text changed since it was read" });
        continue;
      }
      if ((expected && edit.expected_value !== (row.value || "")) ||
          (stale && (!expected || revision > current || row.source_revision > revision))) {
        result.conflicts.push({ ...ref, value: row.value || "" });
        continue;
      }
      const value = hasValue ? edit.value : (row.value || "");
      const validation = hasValue
        ? translator.validate({ strings: [{ key: row.key, value }], glossary: data.glossary }, { strictTags: true })
        : { valid: true, errors: [], warnings: [] };
      if (!validation.valid) {
        result.rejected.push({ ...ref, errors: validation.errors });
        continue;
      }
      if (review?.state === "approved" && !value) {
        result.rejected.push({ ...ref, errors: ["nothing to approve: the entry has no translation"] });
        continue;
      }
      const previous = { value: row.value || "", review: row.review || null };
      const before = JSON.stringify([previous.value, row.status, previous.review]);
      const valueChanged = value !== (row.value || "");
      if (valueChanged) {
        if (machineDraft && value) row.machine_provider = "hy-mt";
        else delete row.machine_provider;
      }
      row.value = value;
      row.status = value ? "translated" : row.status === "needs_review" ? "needs_review" : "untranslated";
      // A new value invalidates an earlier review decision unless this edit carries one.
      if (hasReview) {
        if (review) row.review = { ...review, at: new Date().toISOString() };
        else delete row.review;
      } else if (valueChanged) delete row.review;
      if (before !== JSON.stringify([row.value, row.status, row.review || null])) {
        changed = true;
        onChange({ id: ref.id, key: row.key, from: previous.value, to: row.value,
          ...(previous.review || row.review ? { review_from: previous.review, review_to: row.review || null } : {}) }, row);
        if (multipart) multipart.markDirty(index);
      }
      result.applied++;
      for (const warning of validation.warnings) result.warnings.push(`#${index} ${warning}`);
    }
    if (changed) {
      data.metadata ||= {};
      data.metadata.revision = ++result.revision;
      data.metadata.updated = new Date().toISOString();
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      if (multipart) {
        const { strings, ...header } = data;
        multipartStore.commitEdits(filename, multipart, header);
      } else multipartStore.writeStore(filename, data);
      onSaved();
    }
    return result;
  });
}

/**
 * Add strings captured at runtime (Frida captures/misses or the native runtime's
 * untranslated.txt) to the project translations. Items: [ts, fn, text].
 * Texts already present as a key (static extraction or an earlier capture) are skipped.
 */
function mergeCaptures(project, items, destination) {
  destination = translationPath(project, destination);
  return withProjectLock(project.root, () => {
    const translator = new TranslateModule();
    const data = readTranslations(destination);
    data.metadata ||= {};
    const revision = revisionOf(data) + 1;
    const keys = new Set(data.strings.map(row => row.key));
    let added = 0, skipped = 0;
    for (const item of items || []) {
      const text = Array.isArray(item) ? item[2] : item?.key;
      const fn = Array.isArray(item) ? item[1] : item?.source_fn;
      if (typeof text !== "string" || !text.trim() || keys.has(text)) { skipped++; continue; }
      keys.add(text);
      data.strings.push({ id: digest("runtime\0" + text), key: text, value: "", tags: translator.preserveTags(text).tags,
        source_fn: fn || "runtime", origin: "runtime", status: "untranslated", source_text_hash: digest(text), source_revision: revision });
      added++;
    }
    if (added) {
      data.metadata.revision = revision;
      data.metadata.updated = new Date().toISOString();
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      multipartStore.writeStore(destination, data);
    }
    return { added, skipped, total: data.strings.length, revision: added ? revision : revision - 1, translations_path: destination };
  });
}

/**
 * Import source/translation pairs read from an installed proxy (#32). Matched by exact
 * source text against every row with that key: empty rows are filled, equal values are
 * unchanged, different values are conflicts (never overwritten), source_missing rows are
 * held, and texts the project lacks become runtime rows. keysOnly adds keys without values
 * (the proxy's untranslated.txt). Nothing is approved; nothing is written without apply.
 */
function importPairs(project, pairs, { apply = false, importedFrom, keysOnly = false, file } = {}) {
  const destination = translationPath(project, file);
  return withProjectLock(project.root, () => {
    const translator = new TranslateModule();
    const data = readTranslations(destination);
    const revision = revisionOf(data);
    const byKey = new Map();
    data.strings.forEach(row => { if (!byKey.has(row.key)) byKey.set(row.key, []); byKey.get(row.key).push(row); });
    const clip = text => text.length > 120 ? text.slice(0, 120) + "…" : text;
    const result = { filled: 0, unchanged: 0, added: 0, held: 0, conflicts: [], conflicts_total: 0, rejected: [], rejected_total: 0 };
    const additions = [], fills = [], pending = new Map();
    for (const { key, value } of pairs || []) {
      if (typeof key !== "string" || !key.trim() || typeof value !== "string") continue;
      const rows = byKey.get(key) || [];
      if (!keysOnly) {
        if (!value) continue;
        const check = translator.validate({ strings: [{ key, value }], glossary: data.glossary || [] }, { strictTags: true });
        if (!check.valid) {
          if (result.rejected.length < 20) result.rejected.push({ key: clip(key), errors: check.errors.slice(0, 3) });
          result.rejected_total++;
          continue;
        }
      }
      if (!rows.length) {
        const row = { id: digest("runtime\0" + key), key, value: keysOnly ? "" : value, tags: translator.preserveTags(key).tags,
          source_fn: "proxy", origin: "runtime", status: keysOnly ? "untranslated" : "translated",
          source_text_hash: digest(key), source_revision: revision + 1 };
        if (!keysOnly && importedFrom) row.imported_from = importedFrom;
        additions.push(row);
        byKey.set(key, [row]);
        result.added++;
        continue;
      }
      for (const row of rows) {
        if (keysOnly) { result.unchanged++; continue; }
        if (row.source_missing) { result.held++; continue; }
        // A row filled earlier in this import keeps its first value (duplicate source texts, e.g. after swap).
        const current = row.value || pending.get(row) || "";
        if (!current) { fills.push([row, value]); pending.set(row, value); result.filled++; continue; }
        if (current === value) { result.unchanged++; continue; }
        if (result.conflicts.length < 20) result.conflicts.push({ id: rowId(row), key: clip(row.key), current: clip(current), imported: clip(value) });
        result.conflicts_total++;
      }
    }
    result.applied = Boolean(apply && (fills.length || additions.length));
    result.revision = revision;
    result.translations_path = destination;
    if (result.applied) {
      for (const [row, value] of fills) {
        row.value = value;
        row.status = "translated";
        delete row.machine_provider;
        delete row.review;
        if (importedFrom) row.imported_from = importedFrom;
      }
      data.strings.push(...additions);
      data.metadata ||= {};
      data.metadata.revision = result.revision = revision + 1;
      data.metadata.updated = new Date().toISOString();
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      multipartStore.writeStore(destination, data);
    }
    return result;
  });
}

/**
 * Import translator / reviewer work (parsed by review.js) into the project.
 * entries: [{ id?, key?, value?, expected_value?, review? }]. Empty values without a
 * review are skipped (an import never clears a translation). With an id, the key must
 * still match the source text, otherwise the row is reported as a conflict.
 */
function importProjectTranslations(project, entries, { file } = {}) {
  const data = readTranslations(translationPath(project, file));
  const edits = [];
  let skipped = 0;
  for (const entry of entries) {
    const hasValue = typeof entry.value === "string" && entry.value !== "";
    if (!hasValue && entry.review === undefined) { skipped++; continue; }
    const edit = entry.id ? { id: entry.id } : { key: entry.key };
    if (entry.id && typeof entry.key === "string") edit.expected_key = entry.key;
    if (hasValue) edit.value = entry.value;
    if (entry.expected_value !== undefined) edit.expected_value = entry.expected_value;
    if (entry.review !== undefined) edit.review = entry.review;
    edits.push(edit);
  }
  const result = applyProjectTranslations(project, { entries: edits, revision: revisionOf(data), file });
  return { ...result, skipped };
}

module.exports = { readTranslations, sourceEntries, mergeJsonSource, mergeSourceEntries, mergeSources, batchProjectTranslations, applyProjectTranslations,
  mergeCaptures, importPairs, importProjectTranslations, isReleasable, reviewSummary, normalizeReview, rowIssues, revisionOf, rowId, translationPath, REVIEW_STATES, BATCH_FILTERS };
