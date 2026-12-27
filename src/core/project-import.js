"use strict";

// Move what an old project holds into the current one (project_import_from): translations,
// review decisions, glossary, translation guide and NIKKE backups. Upgrading a project from an
// older na-hook = new project + this import. Reads the old project, never writes to it.

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isInside, resolveWithin, withProjectLock, writeFileAtomic } = require("./project");
const { readTranslations, rowId, revisionOf } = require("./project-translation");
const { TranslateModule } = require("./translate");
const multipartStore = require("./translation-store");
const { GUIDE_FILE, isUntouchedGuide, readGuide } = require("./translation-guide");

const MANIFEST = "na-hook.project.json";
const CAP = 20;
const clip = text => (text = String(text ?? "")).length > 120 ? text.slice(0, 120) + "…" : text;
const sha256 = data => createHash("sha256").update(data).digest("hex");
const COPIED_FIELDS = ["machine_provider", "imported_from"];

/** The old project's store: a project folder (its outputs.translations) or a translations .json file. */
function readSource(project, from) {
  if (typeof from !== "string" || !from.trim()) throw new Error("from must be the old project folder or its translations .json");
  const given = path.resolve(project.root, from);
  const refuse = () => { throw new Error("from points into the current project: give the OLD project folder"); };
  const native = target => fs.realpathSync.native(target);
  const currentRoot = native(project.root);
  const same = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const within = target => same(target, currentRoot) || isInside(currentRoot, target) ||
    (process.platform === "win32" && isInside(currentRoot.toLowerCase(), target.toLowerCase()));
  if (within(path.resolve(given)) || same(path.resolve(given), path.resolve(project.root)) || isInside(path.resolve(project.root), given)) refuse();
  if (!fs.existsSync(given)) throw new Error("old project not found: " + given);
  // Expand 8.3 short names, junctions and links before comparing; then compare file identity too.
  const real = native(given);
  if (within(real)) refuse();
  const isDir = fs.statSync(real).isDirectory();
  let root = isDir ? real : null;
  if (!isDir) {
    // A translations file inside an old project stands for that whole project (guide, NIKKE backups).
    for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, MANIFEST))) { root = dir; break; }
      if (path.dirname(dir) === dir) break;
    }
  }
  if (root) {
    const a = fs.statSync(root, { bigint: true }), b = fs.statSync(currentRoot, { bigint: true });
    if (within(root) || (a.ino && a.dev === b.dev && a.ino === b.ino)) refuse();
  }
  if (isDir) {
    const manifestFile = path.join(real, MANIFEST);
    if (!fs.existsSync(manifestFile)) throw new Error("not a na-hook project (no " + MANIFEST + "): " + real);
  }
  const manifest = root ? JSON.parse(fs.readFileSync(path.join(root, MANIFEST), "utf8").replace(/^﻿/, "")) : {};
  const file = isDir ? resolveWithin(real, manifest.outputs?.translations || "translations.json") : real;
  return { root, game_root: manifest.game_root || null, file, data: readTranslations(file) };
}

function push(result, name, item) {
  if (result[name].length < CAP) result[name].push(item);
  result[name + "_total"]++;
}

/**
 * Apply the old rows to `data` in memory. Returns true when something changed.
 * Pass 1 matches by row id; pass 2 matches the rest by source text, only against current rows
 * no old row matched by id and this import did not touch. A current row with its own review
 * decision counts as decided: a different old value is then not a conflict.
 */
function mergeRows(data, oldData, result) {
  const translator = new TranslateModule();
  const byId = new Map(), byKey = new Map();
  const index = (map, key, row) => { if (!map.has(key)) map.set(key, []); map.get(key).push(row); };
  for (const row of data.strings) { index(byId, rowId(row), row); index(byKey, row.key, row); }
  const valid = (key, value) => translator.validate({ strings: [{ key, value }], glossary: data.glossary || [] }, { strictTags: true });
  const matched = new Set(), touched = new Set();
  let changed = false;
  const reject = (old, errors) => push(result, "rejected", { id: rowId(old), key: clip(old.key), errors: errors.slice(0, 3) });
  const conflict = (target, value) => target.review ? result.kept_current++
    : push(result, "conflicts", { id: rowId(target), key: clip(target.key), current: clip(target.value), old: clip(value) });
  const markReview = (target, carry) => {
    if (target.status === "needs_review" && target.previous_translation === carry) { result.unchanged++; return; }
    target.status = "needs_review";
    target.previous_translation = carry;
    target.value = "";
    delete target.review;
    touched.add(target);
    result.needs_review++;
    changed = true;
  };
  const fill = (target, old, withReview) => {
    target.value = old.value;
    target.status = "translated";
    delete target.previous_translation;
    for (const field of COPIED_FIELDS) { if (old[field] !== undefined) target[field] = old[field]; else delete target[field]; }
    if (withReview && old.review) target.review = old.review; else delete target.review;
    touched.add(target);
    changed = true;
  };
  const byIdMatch = (target, old, value, previous) => {
    if (target.key !== old.key) {
      const carry = value || previous;
      if (!carry || target.value) result.unchanged++;
      else markReview(target, carry);
    } else if (!target.value) {
      if (value) {
        const check = valid(old.key, value);
        if (!check.valid) return reject(old, check.errors);
        fill(target, old, true);
        result.copied++;
      } else if (previous) markReview(target, previous);
      else if (old.review && !target.review && old.review.state !== "approved") { target.review = old.review; changed = true; result.copied++; }
      else result.unchanged++;
    } else if (value === target.value) {
      if (old.review && !target.review) { target.review = old.review; changed = true; result.copied++; }
      else result.unchanged++;
    } else if (value) conflict(target, value);
    else if (old.review && !target.review) result.reviews_not_copied++;
    else result.unchanged++;
  };
  const byText = (target, old, value, previous) => {
    if (!target.value) {
      if (value) {
        const check = valid(target.key, value);
        if (!check.valid) return reject(old, check.errors);
        fill(target, old, false);
        result.copied_by_text++;
        if (old.review) result.reviews_not_copied++;
      } else if (previous) markReview(target, previous);
      else result.unchanged++;
    } else if (value === target.value || !value) {
      if (old.review && !target.review) result.reviews_not_copied++;
      else result.unchanged++;
    } else conflict(target, value);
  };
  const pending = [];
  for (const old of oldData.strings || []) {
    if (!old || typeof old.key !== "string" || !old.key) continue;
    const value = typeof old.value === "string" ? old.value : "";
    const previous = typeof old.previous_translation === "string" ? old.previous_translation : "";
    if (!(value || previous || old.review || old.origin === "runtime")) continue;
    const targets = byId.get(rowId(old));
    if (!targets) { pending.push([old, value, previous]); continue; }
    for (const target of targets) { matched.add(target); byIdMatch(target, old, value, previous); }
  }
  for (const [old, value, previous] of pending) {
    const sameText = byKey.get(old.key) || [];
    const free = sameText.filter(target => !matched.has(target) && !touched.has(target));
    if (free.length) { for (const target of free) byText(target, old, value, previous); continue; }
    if (sameText.length) { result.superseded++; continue; }   // its text is a row another old row already answered
    if (value) {
      const check = valid(old.key, value);
      if (!check.valid) { reject(old, check.errors); continue; }
    }
    const added = JSON.parse(JSON.stringify(old));
    data.strings.push(added);
    index(byId, rowId(added), added);
    index(byKey, added.key, added);
    touched.add(added);
    result.added++;
    changed = true;
  }
  return changed;
}

function mergeGlossary(data, oldData, result) {
  data.glossary ||= [];
  const current = new Map(data.glossary.map(entry => [String(entry.term).toLowerCase(), entry]));
  for (const entry of oldData.glossary || []) {
    if (!entry || typeof entry.term !== "string" || !entry.term.trim()) continue;
    const have = current.get(entry.term.toLowerCase());
    if (!have) { data.glossary.push({ ...entry }); current.set(entry.term.toLowerCase(), entry); result.glossary_added++; }
    else if ((have.translation || "") !== (entry.translation || "")) {
      if (result.glossary_conflicts.length < CAP) result.glossary_conflicts.push({ term: entry.term, current: have.translation || "", old: entry.translation || "" });
    }
  }
  return result.glossary_added > 0;
}

function planGuide(project, source) {
  const oldFile = source.root && path.join(source.root, GUIDE_FILE);
  if (!oldFile || !fs.existsSync(oldFile)) return { status: "none" };
  const oldContent = fs.readFileSync(oldFile, "utf8");
  const current = readGuide(project);
  if (current.exists && current.content === oldContent) return { status: "kept" };
  if (!current.exists || isUntouchedGuide(current.content)) return { status: "copied", content: oldContent, path: current.path };
  return { status: "kept", current_hash: current.hash, old_hash: sha256(oldContent) };
}

/** NIKKE backups (story/nikke-backups/<hash>/catalog.ndb + sha256) the current project lacks. */
function planBackups(project, source, result) {
  if (!source.root) return [];
  const from = path.join(source.root, "story", "nikke-backups");
  if (!fs.existsSync(from)) return [];
  const to = resolveWithin(project.root, path.join("story", "nikke-backups"));
  const copies = [];
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (fs.existsSync(target)) continue;
    let reason = null;
    try {
      const expected = fs.readFileSync(path.join(dir, "sha256"), "utf8").trim();
      if (sha256(fs.readFileSync(path.join(dir, "catalog.ndb"))) !== expected) reason = "sha256 file does not match catalog.ndb (damaged backup)";
    } catch (error) { reason = "unreadable backup: " + error.code; }
    if (reason) { if (result.backups_skipped.length < CAP) result.backups_skipped.push({ hash: entry.name, reason }); continue; }
    copies.push({ dir, target });
  }
  result.backups_copied = copies.length;
  return copies;
}

function copyBackup({ dir, target }) {
  const stage = target + ".na-hook-tmp";
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(dir, stage, { recursive: true });
  fs.renameSync(stage, target);
}

/** project_import_from: preview by default; apply writes the current project once. */
function importFromProject(project, from, { apply = false } = {}) {
  const source = readSource(project, from);
  const file = resolveWithin(project.root, project.outputs.translations);
  const oldEntry = source.root || source.file ? multipartStore.readEntry(source.file) : null;
  const oldMultipart = oldEntry?.format === "na-hook-multipart";
  const result = { from: source.root || source.file, copied: 0, copied_by_text: 0, unchanged: 0, needs_review: 0, added: 0,
    kept_current: 0, superseded: 0, reviews_not_copied: 0,
    conflicts: [], conflicts_total: 0, rejected: [], rejected_total: 0, glossary_added: 0, glossary_conflicts: [],
    guide: "none", backups_copied: 0, backups_skipped: [], warnings: [], applied: false };
  if (source.game_root && path.resolve(source.game_root).toLowerCase() !== path.resolve(project.game_root).toLowerCase()) {
    result.warnings.push("the old project is bound to another game folder (" + source.game_root + "): fine if the game moved, otherwise check the matches");
  }
  const guide = planGuide(project, source);
  result.guide = guide.status;
  if (guide.old_hash) result.guide_differs = { current_hash: guide.current_hash, old_hash: guide.old_hash, old_path: path.join(source.root, GUIDE_FILE) };
  const backups = planBackups(project, source, result);
  // Probe first so a preview never migrates or locks for long.
  const probe = readTranslations(file);
  if (oldMultipart && multipartStore.readEntry(file)?.format !== "na-hook-multipart") {
    const seen = new Set();
    for (const row of probe.strings) {
      const id = rowId(row);
      if (seen.has(id)) throw new Error("the current project has duplicate row id " + id + " (key " + clip(row.key) + "): it cannot become a multipart store. Remove the duplicate rows (or start a fresh project) and run project_import_from again.");
      seen.add(id);
    }
  }
  const wouldChange = mergeRows(probe, source.data, { ...result, conflicts: [], rejected: [], conflicts_total: 0, rejected_total: 0 }) ||
    mergeGlossary(probe, source.data, { ...result, glossary_added: 0, glossary_conflicts: [] });
  if (apply && wouldChange && oldMultipart && multipartStore.readEntry(file)?.format !== "na-hook-multipart") {
    if (!fs.existsSync(file)) multipartStore.writeStore(file, { metadata: { tool: "na-hook", language: "vi" }, glossary: [], strings: [] });
    multipartStore.migrateStore(project, file, readTranslations, oldEntry.cap);
  }
  return withProjectLock(project.root, () => {
    const data = readTranslations(file);
    const revision = revisionOf(data);
    const rowsChanged = mergeRows(data, source.data, result);
    const glossaryChanged = mergeGlossary(data, source.data, result);
    result.revision = revision;
    if (apply && (rowsChanged || glossaryChanged)) {
      data.metadata ||= {};
      data.metadata.revision = result.revision = revision + 1;
      data.metadata.updated = new Date().toISOString();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      multipartStore.writeStore(file, data);
      result.applied = true;
    }
    if (apply && guide.status === "copied") { writeFileAtomic(guide.path, guide.content); result.applied = true; }
    if (apply && backups.length) { backups.forEach(copyBackup); result.applied = true; }
    verdict(result, apply, rowsChanged || glossaryChanged || guide.status === "copied" || backups.length > 0);
    result.translations_path = file;
    return result;
  });
}

function verdict(result, apply, pending) {
  const reasons = [];
  if (result.conflicts_total) reasons.push(result.conflicts_total + " conflict(s): the old project holds translations that differ from the current ones");
  if (result.rejected_total) reasons.push(result.rejected_total + " rejected value(s) with broken placeholders exist only in the old project");
  if (result.glossary_conflicts.length) reasons.push(result.glossary_conflicts.length + " glossary term(s) differ");
  if (result.reviews_not_copied) reasons.push(result.reviews_not_copied + " review decision(s) from the old project could not be copied (rows matched by text or holding another value): review those rows in the current project");
  if (result.guide_differs) reasons.push("translation-guide.md differs from the old one (" + result.guide_differs.old_path + "): merge what the current guide lacks with translation_guide");
  if (result.backups_skipped.length) reasons.push(result.backups_skipped.length + " NIKKE backup(s) could not be copied");
  if (!apply && pending) reasons.push("preview only: run again with apply:true first");
  result.old_project_deletable = reasons.length === 0;
  result.keep_reasons = reasons;
  result.next = result.old_project_deletable
    ? "Everything the old project holds is in this project. Next: project_extract (NIKKE: nikke_extract, nikke_import) to reconcile with the game; the old folder can be deleted once the user agrees."
    : apply ? "Resolve keep_reasons before deleting the old folder. A conflict or a review not copied is settled once the current row has its own review decision (approve or request changes in translation_editor); fix rejected rows with translation_batch {id} + translation_apply."
      : "Preview only. Run again with apply:true to write.";
}

module.exports = { readSource, importFromProject };
