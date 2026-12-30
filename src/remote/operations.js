"use strict";
// What another computer may do with a shared project. Nothing else is reachable: no files, no commands, no other project.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { batchProjectTranslations, applyProjectTranslations, readTranslations } = require("../core/project-translation");
const { projectProgress, projectFacts, progressStamp } = require("../core/project-registry");
const { readGuide, writeGuide } = require("../core/translation-guide");
const { readAgents } = require("../core/agents-file");
const { TranslateModule } = require("../core/translate");
const { resolveWithin } = require("../core/project");

const EDIT_LOG = "remote-edits.jsonl";
const LOCK_WAIT = 5000;
const MAX_MESSAGES = 50;
const MAX_AGENTS = 64 * 1024;
const progressCache = new Map();   // root -> { stamp, value }

class Refusal extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}

/** Another program is writing: wait for it instead of failing at once. */
async function whenUnlocked(action, wait = LOCK_WAIT) {
  const end = Date.now() + wait;
  for (;;) {
    try { return action(); }
    catch (error) {
      if (!/^project write is locked/.test(error.message)) throw error;
      if (Date.now() >= end) throw new Refusal("PROJECT_LOCKED", "Project đang được chương trình khác ghi. Hãy thử lại sau ít giây.");
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** The translation is already saved: a log that cannot be written must not turn that into an error. */
function log(project, who, changes) {
  if (!changes.length) return;
  const at = new Date().toISOString();
  try { fs.appendFileSync(resolveWithin(project.root, EDIT_LOG), changes.map(change => JSON.stringify({ at, by: who, ...change }) + "\n").join("")); }
  catch (error) { console.error("na-hook: " + EDIT_LOG + " could not be written: " + error.message); }
}

const withoutPath = ({ path: _, ...rest }) => rest;

const OPERATIONS = {
  progress: { params: [], run(project) {
    const stamp = progressStamp(project.root), kept = progressCache.get(project.root);
    if (kept?.stamp === stamp) return kept.value;
    const value = projectProgress(project.root);
    progressCache.set(project.root, { stamp, value });
    return value;
  } },
  batch: { params: ["offset", "limit", "only", "query", "source", "locator", "id", "cursor", "live"], run(project, params) {
    const result = batchProjectTranslations(project, { ...params, machineDrafts: params.only === "machine_drafts" });
    return { ...result, guide: withoutPath(result.guide) };
  } },
  apply: { params: ["entries", "glossary", "revision"], write: true, async run(project, { entries = [], glossary, revision }, { who, lockWait }) {
    if (!Array.isArray(entries)) throw new Error("translation entries must be an array");
    // The reviewer is whoever is connected, not a name inside the request.
    const named = entries.map(entry => entry?.review && typeof entry.review === "object" ? { ...entry, review: { ...entry.review, by: who } } : entry);
    let changes;
    const result = await whenUnlocked(() => { changes = []; return applyProjectTranslations(project, { entries: named, glossary, revision }, { onChange: change => changes.push(change) }); }, lockWait);
    log(project, who, changes);
    return result;
  } },
  // AGENTS.md: the rules, and what the agents before this one left to know. Read only.
  "agents.read": { params: [], run(project) {
    const text = readAgents(project);
    if (text === null) return { content: null };
    const content = withoutFolders(text, project);
    return content.length > MAX_AGENTS ? { content: content.slice(0, MAX_AGENTS), truncated: true } : { content };
  } },
  "guide.read": { params: [], run: project => withoutPath(readGuide(project)) },
  "guide.write": { params: ["content", "expected_hash"], write: true, async run(project, params, { who, lockWait }) {
    const before = readGuide(project);
    try {
      const saved = await whenUnlocked(() => writeGuide(project, params), lockWait);
      log(project, who, [{ guide: true, from: before.exists ? before.content : "", to: params.content }]);
      return withoutPath(saved);
    } catch (error) {
      if (error.code === "GUIDE_CONFLICT") throw new Refusal("GUIDE_CONFLICT", error.message, withoutPath(error.current));
      throw error;
    }
  } },
  validate: { params: [], run(project) {
    const { valid, stats, errors, warnings } = new TranslateModule().validate(readTranslations(resolveWithin(project.root, project.outputs.translations)));
    return { valid, stats, errors: errors.slice(0, MAX_MESSAGES), warnings: warnings.slice(0, MAX_MESSAGES), error_count: errors.length, warning_count: warnings.length };
  } },
};

/** What the other computer shows about this project. */
function describeShare(project) {
  const game = projectFacts(project.root).game;
  return { name: path.basename(project.root), game: game || path.basename(project.game_root), machine: os.hostname() };
}

/** Messages of the core may name folders of this computer. */
function withoutFolders(message, project) {
  let text = String(message);
  for (const dir of [project.root, project.game_root, os.homedir()]) {
    for (const form of new Set([dir, dir.replace(/\\/g, "/"), JSON.stringify(dir).slice(1, -1)])) {
      for (let at; (at = text.toLowerCase().indexOf(form.toLowerCase())) >= 0;) text = text.slice(0, at) + "…" + text.slice(at + form.length);
    }
  }
  return text;
}

/** -> { result } or { error: { code, message, details? } }; never throws. */
async function runOperation(project, name, params, context) {
  try {
    const operation = Object.prototype.hasOwnProperty.call(OPERATIONS, name) && OPERATIONS[name];
    if (!operation) throw new Refusal("REMOTE_BAD_REQUEST", "unknown operation");
    if (!params || typeof params !== "object" || Array.isArray(params)) throw new Refusal("REMOTE_BAD_REQUEST", "params must be an object");
    const extra = Object.keys(params).find(key => !operation.params.includes(key));
    if (extra !== undefined) throw new Refusal("REMOTE_BAD_REQUEST", "unknown parameter: " + extra.slice(0, 40));
    return { result: await operation.run(project, params, context) };
  } catch (error) {
    return { error: { code: error instanceof Refusal ? error.code : "REMOTE_REFUSED", message: withoutFolders(error.message, project), ...(error.details ? { details: error.details } : {}) } };
  }
}

const isWrite = name => Boolean(OPERATIONS[name]?.write);

module.exports = { EDIT_LOG, runOperation, describeShare, isWrite };
