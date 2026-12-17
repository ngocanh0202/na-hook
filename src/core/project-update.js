"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWithin } = require("./project");
const { hashFile } = require("../release/release");
const { runProjectExtractor } = require("./project-extractor");
const { readTranslations, sourceEntries, mergeSources, revisionOf } = require("./project-translation");

const version = require("../../package.json").version;
const digest = value => createHash("sha256").update(value).digest("hex");

function discover(root, directory, sources) {
  for (const entry of fs.readdirSync(resolveWithin(root, directory), { withFileTypes: true })) {
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) discover(root, relative, sources);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".json")) sources.add(relative);
  }
}

function plan(project, locale) {
  if (typeof locale !== "string" || !/^[a-z][a-z0-9-]{0,39}$/i.test(locale)) throw new Error("invalid locale");
  const configFile = resolveWithin(project.root, "update-" + locale + ".json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8").replace(/^\uFEFF/, ""));
  const useExtractor = config.extractor === "project";
  const lists = [config.sources ?? [], config.directories ?? []];
  if (lists.some(list => !Array.isArray(list) || list.some(name =>
    typeof name !== "string" || !name || path.isAbsolute(name) || name.includes("\\")))) {
    throw new Error("update sources and directories must be game-relative paths with forward slashes");
  }
  if (useExtractor && lists.some(list => list.length)) throw new Error("project mode gets its inputs from extractor.json");
  const sources = new Set(lists[0]);
  const files = [];
  const failed = [];
  if (useExtractor) {
    const extractorFile = resolveWithin(project.root, "extractor.json");
    files.push(hashFile(extractorFile));
    const configuration = JSON.parse(fs.readFileSync(extractorFile, "utf8").replace(/^\uFEFF/, ""));
    for (const name of configuration.inputs) sources.add(name.replace(/\\/g, "/"));
    for (const name of configuration.dependencies || []) {
      files.push(hashFile(resolveWithin(project.root, name)));
    }
  } else {
    for (const directory of lists[1]) {
      try { discover(project.game_root, directory, sources); }
      catch (error) { failed.push({ source: directory, error: error.message }); }
    }
  }
  const filename = resolveWithin(project.root, project.outputs.translations);
  const data = readTranslations(filename);
  const previous = data.metadata?.extraction_updates?.[locale];
  const configuredHash = digest(JSON.stringify([version, config, files]));
  const states = [];
  const names = new Set([...sources, ...Object.keys(previous?.sources || {})]);
  for (const source of [...names].sort()) {
    const old = previous?.sources && Object.prototype.hasOwnProperty.call(previous.sources, source) ? previous.sources[source] : null;
    if (!sources.has(source) && failed.length) continue;
    try {
      const file = resolveWithin(project.game_root, source);
      let hash = null;
      try { hash = hashFile(file); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (!sources.has(source) && hash !== null) {
        failed.push({ source, error: "source is outside the current discovery scope" });
        continue;
      }
      const status = hash === null ? (old ? "missing" : "failed") :
        !old ? "added" : old.hash !== hash || old.config !== configuredHash ? "changed" : "unchanged";
      if (status === "failed") failed.push({ source, error: "input does not exist" });
      else states.push({ source, file, hash, status, previousHash: old?.hash });
    } catch (error) {
      failed.push({ source, error: error.message });
    }
  }
  return { filename, data, previous, configuredHash, states, failed, useExtractor };
}

function updateProject(project, { locale = "en", apply = false } = {}) {
  const { filename, data, previous, configuredHash, states, failed, useExtractor } = plan(project, locale);
  const sources = states.map(({ source, status }) => ({ source, status }));
  const addedByHash = new Map();
  for (const item of states.filter(item => item.status === "added")) {
    const targets = addedByHash.get(item.hash) || [];
    targets.push(item.source);
    addedByHash.set(item.hash, targets);
  }
  const possible_moves = states.filter(item => item.status === "missing" && addedByHash.has(item.previousHash))
    .map(item => ({ from: item.source, candidates: addedByHash.get(item.previousHash) }));
  const result = { locale, sources, failed, possible_moves, applied: apply, revision: revisionOf(data) };
  const pending = states.filter(item => item.status !== "unchanged");
  if (!apply || !pending.length) return result;

  let extracted = null;
  let unavailable = new Set();
  if (useExtractor && pending.some(item => item.status !== "missing")) {
    try {
      const output = runProjectExtractor(project, "run");
      extracted = new Map(output.sources.map(item => [item.source, item.entries]));
      unavailable = new Set(output.diagnostics.map(item => item.source));
      failed.push(...output.diagnostics.map(item => ({ source: item.source, stage: item.stage, error: item.message })));
    } catch (error) {
      extracted = new Map();
      for (const item of pending.filter(item => item.hash !== null)) {
        failed.push({ source: item.source, error: error.message });
        unavailable.add(item.source);
      }
    }
  }
  const completed = [];
  const baseline = new Map(Object.entries(previous?.sources || {}));
  for (const item of pending) {
    if (unavailable.has(item.source)) continue;
    try {
      const entries = item.status === "missing" ? [] : extracted ? extracted.get(item.source) : sourceEntries(item.file);
      if (!entries) throw new Error("extractor did not report the source");
      if (item.hash !== null && hashFile(item.file) !== item.hash) throw new Error("source changed during extraction; retry");
      if (item.hash === null && fs.existsSync(item.file)) throw new Error("source returned during extraction; retry");
      completed.push({ source: item.source, entries });
      if (item.hash === null) baseline.delete(item.source);
      else baseline.set(item.source, { hash: item.hash, config: configuredHash });
    } catch (error) {
      failed.push({ source: item.source, error: error.message });
    }
  }
  if (!completed.length) return result;
  const delta = mergeSources(project, completed, filename, {
    adapter: useExtractor ? "project-extractor" : "json",
    update: { locale, expectedRevision: revisionOf(data), baseline: Object.fromEntries(baseline) },
  });
  return { ...result, revision: delta[0].revision, delta };
}

module.exports = { updateProject };
