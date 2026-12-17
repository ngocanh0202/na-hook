"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { readProject, resolveWithin } = require("../../core/project");
const { mergeSources, readTranslations } = require("../../core/project-translation");
const { migrateStore, readEntry } = require("../../core/translation-store");

function importTable(project, filename, table) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(resolveWithin(project.root, "story/locale.sqlite3"), { readOnly: true });
  const source = "download/" + table + ".lsc";
  const entries = [];
  try {
    const query = db.prepare("SELECT locale_key,scene,ordinal,en FROM text WHERE source=? AND table_name=? ORDER BY scene,ordinal,locale_key");
    for (const row of query.iterate(source, table)) {
      if (!row.en?.trim()) continue;
      entries.push({
        locator: table + ":" + row.locale_key, value: row.en,
        context: row.scene ? `Scene ${row.scene}, line ${row.ordinal}, source language en` : "Source language en",
      });
    }
  } finally { db.close(); }
  if (!entries.length) throw new Error("No downloaded English rows for " + table);
  if (readEntry(filename)?.format !== "na-hook-multipart") {
    migrateStore(project, filename, readTranslations, 16_000_000);
  }
  return mergeSources(project, [{ source: "nikke-locale/" + source, entries }], filename,
    { adapter: "nikke-nkdb", complete: false });
}

function editsFor(rows, table) {
  const source = "nikke-locale/download/" + table + ".lsc";
  const edits = [];
  for (const row of rows) {
    if (row.source_fn !== "nikke-nkdb" || row.source_ref?.path !== source ||
        row.source_missing || row.status !== "translated" || row.review?.state === "changes_requested" ||
        !row.value?.trim() || row.key === row.value) continue;
    const locator = row.source_ref.locator;
    if (!locator?.startsWith(table + ":")) throw new Error("Invalid NIKKE locator");
    edits.push([locator.slice(table.length + 1), row.key, row.value]);
  }
  if (!edits.length) throw new Error("No translated rows for " + table);
  return edits;
}

function run([action, root, table, ...extra]) {
  const usage = "na-hook nikke extract|restore <project> OR na-hook nikke import|check|apply <project> Locale_Table";
  if (action === "--help" || !action) { console.log(usage); return 0; }
  if (!root || extra.length || !(["extract","restore"].includes(action) ? table === undefined :
      ["import","check","apply"].includes(action) && /^Locale_[A-Za-z0-9_]+$/.test(table))) throw new Error(usage);
  const project = readProject(path.resolve(root));
  const filename = resolveWithin(project.root, project.outputs.translations);
  const story = resolveWithin(project.root, "story");
  if (action === "import") {
    console.log(JSON.stringify(importTable(project, filename, table)));
    return 0;
  }
  let args, input;
  if (action === "extract") {
    fs.mkdirSync(story, { recursive: true });
    args = ["extract_story.py", "--game", project.game_root, "--out", resolveWithin(story,"locale.sqlite3"),
      "--report", resolveWithin(story,"coverage.json")];
  } else {
    args = ["nikke_patch.py", action, project.game_root, resolveWithin(project.root,"story/nikke-backups")];
    if (table) {
      args.push(table);
      input = JSON.stringify(editsFor(readTranslations(filename).strings, table));
    }
  }
  const script = path.join(__dirname, "..", "..", "py", args.shift());
  const result = spawnSync(process.env.NA_HOOK_PYTHON || process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["-X", "utf8", script, ...args], { input, stdio: ["pipe","inherit","inherit"] });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

module.exports = { run, editsFor };
