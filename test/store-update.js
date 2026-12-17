"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject, withProjectLock } = require("../src/core/project");
const { updateProject } = require("../src/core/project-update");
const { migrateStore, readEntry } = require("../src/core/translation-store");
const { applyProjectTranslations, readTranslations, batchProjectTranslations } = require("../src/core/project-translation");
const { TranslateModule } = require("../src/core/translate");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-store-update-"));
try {
  const game = path.join(root, "game");
  const work = path.join(root, "work");
  fs.mkdirSync(path.join(game, "data"), { recursive: true });
  fs.mkdirSync(work);
  const project = initProject(work, game);
  const store = path.join(work, project.outputs.translations);
  const config = path.join(work, "update-en.json");
  fs.writeFileSync(config, JSON.stringify({ directories: ["data"] }));
  const write = (name, data) => fs.writeFileSync(path.join(game, "data", name), JSON.stringify(data));
  const repeated = Object.fromEntries(Array.from({ length: 50 }, (_, i) => ["line" + i, "Café " + i + " " + "ệ".repeat(30)]));
  write("a.json", { ...repeated, edited: "Before", removed: "Remove me", unchanged: "Keep me" });
  write("b.json", { partial: "Old source" });
  const rootMtime = fs.statSync(game).mtimeMs;
  assert.ok(updateProject(project).sources.every(item => item.status === "added"));
  assert.equal(fs.existsSync(store), false);
  updateProject(project, { apply: true });
  const before = readTranslations(store);
  const keep = before.strings.find(row => row.key === "Keep me");
  const edit = before.strings.find(row => row.key === "Before");
  applyProjectTranslations(project, { revision: before.metadata.revision, entries: [
    { id: keep.id, value: "Giữ tôi", review: { state: "approved" } },
    { id: edit.id, value: "Bản cũ", review: { state: "approved" } },
  ], glossary: [{ term: "Café", translation: "Cà phê" }] });
  const portable = readTranslations(store);
  const cap = 4096;
  assert.ok(migrateStore(project, store, readTranslations, cap).parts > 1);
  assert.deepEqual(new TranslateModule().readFile(store), portable);
  const fixtureParts = path.join(work, "translations.json.parts");
  for (const file of fs.readdirSync(fixtureParts)) {
    assert.ok(fs.statSync(path.join(fixtureParts, file)).size <= cap);
  }

  const readFile = fs.readFileSync;
  const manifest = readEntry(store);
  const payloads = new Set(manifest.parts.map(part => part.rows + ".json"));
  let reads = 0;
  fs.readFileSync = (filename, ...args) => {
    if (typeof filename === "string" && payloads.has(path.basename(filename))) reads++;
    return readFile(filename, ...args);
  };
  let first;
  try {
    first = batchProjectTranslations(project, { query: "CAFÉ", only: "all", limit: 3 });
    assert.equal(first.matched, 50);
    assert.ok(first.next_cursor);
    const seen = first.items.map(row => row.id);
    let cursor = first.next_cursor;
    assert.ok(reads < manifest.parts.length);
    while (cursor) {
      const page = batchProjectTranslations(project, { query: "CAFÉ", only: "all", limit: 3, cursor });
      seen.push(...page.items.map(row => row.id));
      cursor = page.next_cursor;
    }
    assert.equal(new Set(seen).size, 50);
    const picked = batchProjectTranslations(project, { only: "all", id: keep.id });
    assert.equal(picked.items[0].key, "Keep me");
    reads = 0;
    withProjectLock(project.root, () => {
      assert.throws(() => applyProjectTranslations(project, { entries: [] }), /locked/);
    });
    const other = before.strings[0];
    applyProjectTranslations(project, { revision: first.revision, entries: [{ id: other.id, value: "Một" }] });
    assert.equal(reads, 1);
    assert.throws(() => batchProjectTranslations(project, { query: "CAFÉ", only: "all", cursor: first.next_cursor }), /stale/);
  } finally {
    fs.readFileSync = readFile;
  }

  write("a.json", { ...repeated, edited: "After", unchanged: "Keep me", added: "New line" });
  fs.writeFileSync(path.join(game, "data", "b.json"), "{");
  assert.equal(fs.statSync(game).mtimeMs, rootMtime);
  assert.deepEqual(updateProject(project).sources.map(item => item.status), ["changed", "changed"]);
  const refreshed = updateProject(project, { apply: true });
  assert.equal(refreshed.failed[0].source, "data/b.json");
  assert.equal(refreshed.delta[0].missing, 1);
  const changed = readTranslations(store);
  const kept = changed.strings.find(row => row.id === keep.id);
  assert.equal(kept.review.state, "approved");
  assert.equal(changed.strings.find(row => row.id === edit.id).previous_translation, "Bản cũ");
  assert.ok(changed.strings.some(row => row.key === "Old source" && !row.source_missing));
  assert.deepEqual(batchProjectTranslations(project, { only: "update_delta" }).items.map(row => row.key).sort(),
    ["After", "New line", "Remove me"]);
  assert.equal(updateProject(project, { apply: true }).revision, refreshed.revision);

  const snapshot = fs.readFileSync(store);
  assert.throws(() => applyProjectTranslations(project, { revision: refreshed.revision, entries: [
    { id: keep.id, value: "ệ".repeat(cap) },
  ] }), /exceeds multipart byte cap/);
  assert.deepEqual(fs.readFileSync(store), snapshot);
  const part = readEntry(store).parts[0];
  fs.unlinkSync(path.join(fixtureParts, part.rows + ".json"));
  assert.throws(() => readTranslations(store), /translation part/);
  console.log("Multipart migration, Unicode cap, cursor, selective edits, integrity and source update passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
