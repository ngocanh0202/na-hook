"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject, writeJsonAtomic } = require("../src/core/project");
const { migrateStore } = require("../src/core/translation-store");
const { readTranslations, batchProjectTranslations } = require("../src/core/project-translation");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-live-"));
try {
  const game = path.join(root, "game"), dir = path.join(root, "project");
  fs.mkdirSync(game);
  fs.mkdirSync(dir);
  const project = initProject(dir, game);
  const file = path.join(dir, project.outputs.translations);
  const strings = ["Xin chào bạn", "Xin chào", "Xin chào"].map((value, i) => ({
    id: "id-" + i, key: "Hello " + i, value, source_context: "x".repeat(700),
  }));
  writeJsonAtomic(file, { metadata: { revision: 8 }, strings });
  assert.ok(migrateStore(project, file, readTranslations, 1024).parts > 1);
  const find = (query, offset = 0) => batchProjectTranslations(project, { live: true, only: "all", query, offset, limit: 1 });
  const q = " XIN\n chào ".normalize("NFD");
  const first = find(q);
  assert.equal(first.matched, 3);
  assert.equal(first.revision, 8);
  assert.equal(first.items[0].id, "id-1");
  assert.equal(first.items[0].value, "Xin chào");
  assert.equal(first.items[0].context.prev, "Hello 0");
  assert.equal(find(q, 1).items[0].id, "id-2");
  assert.equal(find(q, 2).items[0].id, "id-0");
  assert.equal(find("hello    2").items[0].id, "id-2");
  assert.equal(find(" ").matched, 0);
  assert.equal(batchProjectTranslations(project, { only: "all", query: "Xin chào" }).items[0].id, "id-0");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
