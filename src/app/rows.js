"use strict";
// The app's "Bản dịch" screen: pages of rows, saving, the translation guide.
// Reading a large project takes seconds, so one worker keeps the open project in memory. It reads again when the
// file changed, and every save still goes through applyProjectTranslations.

const fs = require("node:fs");
const { AppError, describeError } = require("./errors");
const { openProject } = require("./projects");
const store = require("../core/translation-store");
const translation = require("../core/project-translation");
const { TranslateModule } = require("../core/translate");
const { readGuide, writeGuide } = require("../core/translation-guide");

const LOCK_WAIT = 10_000;
const LOCK_RETRY = 250;
const IDLE = 10 * 60 * 1000;
const PAGE = 100;
const CANNOT_WRITE = new Set(["ENOSPC", "EACCES", "EPERM", "EROFS", "EDQUOT"]);

const stampOf = file => {
  try { const { mtimeMs, size } = fs.statSync(file); return mtimeMs + ":" + size; }
  catch (error) { return error.code; }
};

/** A message of the core as { kind, args }, so that the app can say it in Vietnamese. */
function issueOf(message) {
  let match = /tag ([\s\S]+) appears (\d+)x in key but (\d+)x in value$/.exec(message);
  if (match) return { kind: "tag", args: match.slice(1) };
  match = /glossary term "([\s\S]*)" should be translated as "([\s\S]*)"$/.exec(message);
  if (match) return { kind: "glossary", args: match.slice(1) };
  match = /value is ([\d.]+)x longer than key/.exec(message);
  if (match) return { kind: "long", args: [match[1]] };
  if (message === "source entry is missing") return { kind: "missing", args: [] };
  if (message === "unknown translation entry") return { kind: "gone", args: [] };
  if (message.startsWith("nothing to approve")) return { kind: "empty", args: [] };
  return { kind: "other", args: [message] };
}

/** The rows of one project, in memory. */
class RowStore {
  constructor(project) {
    this.project = project;
    this.file = translation.translationPath(project);
    this.translator = new TranslateModule();
    this.view = null;
  }

  open() {
    const stamp = stampOf(this.file);
    if (this.view?.stamp === stamp) return this.view;
    this.view = null;   // let go of the old rows before reading the new ones
    try {
      const entry = store.readEntry(this.file), multipart = store.openMultipart(this.file, entry);
      const data = multipart ? { ...multipart.entry.header, strings: multipart.rows } : translation.readTranslations(this.file, entry);
      const ids = new Map();
      data.strings.forEach((row, index) => ids.set(translation.rowId(row), index));
      this.view = { stamp, data, multipart, ids, revision: translation.revisionOf(data), selections: new Map(), saved: new Map(), flagged: null, sources: null };
    } catch (error) { throw new AppError("TRANSLATIONS_DAMAGED", this.file + ": " + error.message); }
    return this.view;
  }

  select(view, { only = "all", query = "", source = "", locator = "" }) {
    if (!translation.BATCH_FILTERS.includes(only)) throw new AppError("BAD_REQUEST", "unknown filter: " + only);
    const key = JSON.stringify([only, query, source, locator]);
    if (!view.selections.has(key)) {
      if (only === "flagged") view.flagged ||= this.translator.flagged(view.data);
      const starts = text => text.startsWith(locator) || text.slice(text.indexOf(":") + 1).startsWith(locator);
      if (view.selections.size >= 8) view.selections.delete(view.selections.keys().next().value);
      view.selections.set(key, this.translator.select(view.data, {
        only, query, flagged: view.flagged,
        sinceRevision: only === "update_delta" ? view.data.metadata?.update_revision ?? Infinity : undefined,
        match: source || locator ? row => (!source || row.source_ref?.path === source) && (!locator || starts(row.source_ref?.locator || "")) : undefined,
      }));
    }
    return view.selections.get(key);
  }

  item(view, index) {
    const row = view.data.strings[index], value = row.value || "";
    return {
      id: translation.rowId(row), key: row.key, value,
      status: row.source_missing ? "missing" : row.status || (value ? "translated" : "untranslated"),
      review: row.review?.state || null, note: row.review?.note || null, by: row.review?.by || null,
      source: row.source_ref?.path || null, locator: row.source_ref?.locator || null, machine: Boolean(row.machine_provider),
      tags: this.translator.preserveTags(row.key).tags, value_tags: this.translator.preserveTags(value).tags,
      issues: translation.rowIssues(this.translator, row, view.data.glossary).map(issueOf),
    };
  }

  page({ offset = 0, limit = PAGE, ...filter }) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) throw new AppError("BAD_REQUEST", "bad page");
    const view = this.open(), rows = this.select(view, filter);
    // The last page may have become shorter, or gone, since it was shown.
    if (offset >= rows.length) offset = Math.max(0, Math.ceil(rows.length / limit) - 1) * limit;
    return { revision: view.revision, total: view.data.strings.length, matched: rows.length, offset, items: rows.slice(offset, offset + limit).map(index => this.item(view, index)) };
  }

  sources() {
    const view = this.open();
    if (!view.sources) {
      const counts = new Map();
      for (const row of view.data.strings) if (row.source_ref?.path) counts.set(row.source_ref.path, (counts.get(row.source_ref.path) || 0) + 1);
      view.sources = [...counts].map(([path, count]) => ({ path, count })).sort((a, b) => a.path < b.path ? -1 : 1);
    }
    return view.sources;
  }

  /** One row with what helps to translate it, or null when the project no longer has it. */
  detail({ id }) {
    const view = this.open(), index = view.ids.get(id);
    if (index === undefined) return null;
    const row = view.saved.get(id) || (view.multipart ? view.multipart.rowAt(index) : view.data.strings[index]);
    const near = other => {
      const found = view.data.strings[other];
      return found && found.source_ref?.path === row.source_ref?.path ? { key: found.key, value: found.value || "" } : null;
    };
    const context = row.source_context;
    return {
      item: this.item(view, index), prev: near(index - 1), next: near(index + 1),
      context: context == null || context === "" ? null : typeof context === "string" ? context : JSON.stringify(context),
      previous: row.previous_translation || null,
      glossary: this.translator._glossaryHits(row.key, view.data.glossary),
      scene: /\D\d+$/.test(row.source_ref?.locator || "") ? row.source_ref.locator.replace(/\d+$/, "") : null,
    };
  }

  /** entries: { id, expected_key, expected_value, value?, review? }. Nothing is written over a row that changed. */
  apply({ entries }) {
    if (!Array.isArray(entries) || !entries.length || entries.some(entry => typeof entry?.id !== "string" || typeof entry.expected_value !== "string")) {
      throw new AppError("BAD_REQUEST", "each entry needs an id and the value that was read");
    }
    const changed = [];
    let stamp = null, result;
    try {
      result = translation.applyProjectTranslations(this.project, { entries }, {
        onChange: ({ id }, row) => { if (id) changed.push([id, row]); },
        onSaved: () => { stamp = stampOf(this.file); },
      });
    } catch (error) { throw CANNOT_WRITE.has(error.code) ? new AppError("CANNOT_WRITE", error.message) : error; }
    if (stamp) this.keep(stamp, result.revision, changed);
    return {
      revision: result.revision, applied: result.applied, unknown: result.unknown.length,
      conflicts: result.conflicts.map(({ id }) => id), rejected: result.rejected.map(({ id, errors }) => ({ id: id ?? null, issues: errors.map(issueOf) })),
    };
  }

  /** Take over what was just saved; when something else was saved in between, the next read starts again. */
  keep(stamp, revision, changed) {
    const view = this.view;
    if (!view) return;
    if (revision !== view.revision + 1 || changed.some(([id]) => !view.ids.has(id))) { this.view = null; return; }
    Object.assign(view, { stamp, revision });
    view.selections.clear();
    for (const [id, row] of changed) {
      const index = view.ids.get(id);
      view.data.strings[index] = view.multipart ? store.indexRow(row) : row;
      view.saved.set(id, row);
      if (view.flagged) { if (this.translator.isFlagged(row, view.data.glossary)) view.flagged.add(index); else view.flagged.delete(index); }
    }
  }
}

/** Lives until the app stops it. Answers { call, op, params } with the step { call, result } or { call, error }. */
async function rowsTask({ root }, { step, receive }) {
  const rows = new RowStore(openProject(root));
  receive(({ call, op, params }) => {
    let answer;
    try { answer = { call, result: rows[op](params) }; }
    catch (error) { answer = { call, error: describeError(error) }; }
    step(answer);
  });
  await new Promise(() => {});
}

function rowsMethods({ lockWaitMs = LOCK_WAIT, idleMs = IDLE } = {}) {
  let session = null;   // { root, task, calls: Map, writing: Promise }
  let rest = null;
  const close = used => {
    if (session === used) session = null;
    used.writing.then(() => used.task.cancel());
  };

  function open(root, ctx) {
    if (typeof root !== "string" || !root.trim()) throw new AppError("BAD_REQUEST", "root is required");
    if (session?.root === root) return session;
    // Only one project stays in memory. A save that is under way ends first.
    if (session) close(session);
    const next = session = { root, calls: new Map(), writing: Promise.resolve(), last: 0 };
    next.task = ctx.run("rows.run", { root }, {
      onStep({ call, result, error }) {
        const waiting = next.calls.get(call);
        next.calls.delete(call);
        if (error) waiting?.reject(new AppError(error.code, error.message, error.details)); else waiting?.resolve(result);
      },
      idle: () => next.writing,
    });
    next.task.promise.catch(error => {
      if (session === next) session = null;
      next.ended = error;
      for (const { reject } of next.calls.values()) reject(error);
    });
    return next;
  }
  const ask = (used, op, params) => new Promise((resolve, reject) => {
    if (used.ended) return reject(used.ended);
    // A large project takes hundreds of MB: let go of it when nobody looks.
    clearTimeout(rest);
    const call = ++used.last;
    used.calls.set(call, { resolve, reject });
    used.task.send({ call, op, params });
  }).finally(() => {
    if (used !== session || used.calls.size) return;
    clearTimeout(rest);
    rest = setTimeout(() => close(used), idleMs);
    rest.unref();
  });
  /** Another program is writing: wait for it instead of failing at once. Its lock is never removed here. */
  async function whenUnlocked(action) {
    const end = Date.now() + lockWaitMs;
    for (;;) {
      try { return await action(); }
      catch (error) { if (describeError(error).code !== "PROJECT_LOCKED" || Date.now() >= end) throw error; }
      await new Promise(resolve => setTimeout(resolve, LOCK_RETRY));
    }
  }

  return {
    "rows.page": ({ root, ...params }, ctx) => ask(open(root, ctx), "page", params),
    "rows.sources": ({ root }, ctx) => ask(open(root, ctx), "sources"),
    "rows.detail": ({ root, id }, ctx) => ask(open(root, ctx), "detail", { id }),
    "rows.apply"({ root, entries }, ctx) {
      const used = open(root, ctx), saving = whenUnlocked(() => ask(used, "apply", { entries }));
      used.writing = Promise.allSettled([used.writing, saving]);
      return saving;
    },
    "guide.read"({ root }) {
      const { content, hash, exists, limit_bytes } = readGuide(openProject(root));
      return { content, hash, exists, limit_bytes };
    },
    /** -> { hash } or, when someone else saved first, { conflict: { content, hash } }. */
    "guide.write": ({ root, content, expectedHash = null }) => whenUnlocked(() => {
      try { return { hash: writeGuide(openProject(root), { content, expected_hash: expectedHash }).hash }; }
      catch (error) {
        if (error.code === "GUIDE_CONFLICT") return { conflict: { content: error.current.exists ? error.current.content : "", hash: error.current.hash } };
        throw CANNOT_WRITE.has(error.code) ? new AppError("CANNOT_WRITE", error.message) : error;
      }
    }),
  };
}

module.exports = { tasks: { "rows.run": rowsTask }, rowsMethods, RowStore };
