"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject } = require("../src/core/project");
const { readTranslations } = require("../src/core/project-translation");
const { readEntry, migrateStore } = require("../src/core/translation-store");
const { importFromProject, readSource } = require("../src/core/project-import");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-import-")));
const game = path.join(tmp, "game");
fs.mkdirSync(game);
function makeProject(name, store, { guide } = {}) {
  const root = path.join(tmp, name);
  fs.mkdirSync(root);
  const project = initProject(root, game);
  const file = path.join(root, project.outputs.translations);
  fs.writeFileSync(file, JSON.stringify(store));
  if (guide != null) fs.writeFileSync(path.join(root, "translation-guide.md"), guide);
  return { project, file, root };
}
const row = (id, key, value = "", extra = {}) => ({ ...(id ? { id } : {}), key, value, status: value ? "translated" : "untranslated",
  source_ref: { path: "data/ui.json", locator: "/" + (id || key) }, ...extra });
const approved = { state: "approved", at: "2026-01-01T00:00:00.000Z" };

const old = makeProject("old", { metadata: { revision: 9 }, glossary: [{ term: "Nikke", translation: "Nikke" }, { term: "Ark", translation: "Ark" }], strings: [
  row("a", "Hello", "Xin chào", { review: approved }),
  row("b", "Yes", "Có"),
  row("c", "No", "Không"),
  row("d", "Old text", "Chữ cũ"),
  row(null, "Menu", "Thực đơn", { review: approved }),
  row("e", "{0} gold", "vàng"),
  row("f", "Only old", "Chỉ cũ"),
  { id: "g", key: "Captured", value: "", status: "untranslated", origin: "runtime" },
  row("h", "Untranslated"),
] }, { guide: "# Old guide\n" });
const current = makeProject("current", { metadata: { revision: 3 }, glossary: [{ term: "Ark", translation: "Thánh địa" }], strings: [
  row("a", "Hello"), row("b", "Yes", "Có"), row("c", "No", "Chẳng"), row("d", "New text"), row("m", "Menu"), row("e", "{0} gold"),
] });

const counts = r => ({ copied: r.copied, unchanged: r.unchanged, conflicts: r.conflicts_total, needs_review: r.needs_review,
  copied_by_text: r.copied_by_text, rejected: r.rejected_total, added: r.added, glossary_added: r.glossary_added });
const expected = { copied: 1, unchanged: 1, conflicts: 1, needs_review: 1, copied_by_text: 1, rejected: 1, added: 2, glossary_added: 1 };

const before = fs.readFileSync(current.file, "utf8");
const preview = importFromProject(current.project, old.root);
assert.deepEqual(counts(preview), expected);
assert.equal(preview.applied, false);
assert.equal(preview.guide, "copied");
assert.equal(preview.glossary_conflicts[0].term, "Ark");
assert.equal(fs.readFileSync(current.file, "utf8"), before, "preview writes nothing");
assert.ok(!fs.existsSync(path.join(current.root, "translation-guide.md")));

const applied = importFromProject(current.project, old.root, { apply: true });
assert.deepEqual(counts(applied), expected);
assert.equal(applied.applied, true);
const data = readTranslations(current.file);
const by = id => data.strings.find(r => r.id === id);
assert.equal(data.metadata.revision, 4);
assert.equal(by("a").value, "Xin chào");
assert.equal(by("a").review.state, "approved");
assert.equal(by("c").value, "Chẳng", "conflicts are never overwritten");
assert.equal(by("d").status, "needs_review");
assert.equal(by("d").value, "");
assert.equal(by("d").previous_translation, "Chữ cũ");
assert.equal(by("m").value, "Thực đơn");
assert.equal(by("m").review, undefined, "no review for rows matched by text");
assert.equal(by("e").value, "");
assert.deepEqual(by("f").source_ref, { path: "data/ui.json", locator: "/f" });
assert.equal(by("f").value, "Chỉ cũ");
assert.equal(by("g").origin, "runtime");
assert.equal(by("h"), undefined, "extracted untranslated rows come back with extraction");
assert.deepEqual(data.glossary.map(g => g.term).sort(), ["Ark", "Nikke"]);
assert.equal(data.glossary.find(g => g.term === "Ark").translation, "Thánh địa");
assert.equal(fs.readFileSync(path.join(current.root, "translation-guide.md"), "utf8"), "# Old guide\n");
assert.equal(applied.old_project_deletable, false);
assert.match(applied.keep_reasons.join(" "), /conflict/);
assert.match(applied.keep_reasons.join(" "), /rejected/);

const again = importFromProject(current.project, old.root, { apply: true });
assert.deepEqual([again.copied, again.added, again.applied], [0, 0, false]);
assert.equal(again.guide, "kept");
assert.equal(readTranslations(current.file).metadata.revision, 4);

// multipart old store → current store becomes multipart, only live parts
const bigRows = Array.from({ length: 300 }, (_, i) => row("r" + i, "Line " + i, "Dòng " + i));
const oldBig = makeProject("old-big", { metadata: { revision: 1 }, glossary: [], strings: bigRows });
migrateStore(oldBig.project, oldBig.file, readTranslations, 8192);
const fresh = makeProject("fresh", { metadata: { revision: 0 }, glossary: [], strings: [] });
const big = importFromProject(fresh.project, oldBig.root, { apply: true });
assert.equal(big.added, 300);
assert.equal(readEntry(fresh.file).format, "na-hook-multipart");
assert.equal(readTranslations(fresh.file).strings.length, 300);
const live = new Set(readEntry(fresh.file).parts.flatMap(p => [p.rows, p.index]));
assert.equal(fs.readdirSync(fresh.file + ".parts").length, live.size, "only live parts");

// sources
assert.throws(() => readSource(current.project, current.root), /current project/);
assert.throws(() => readSource(current.project, path.join(current.root, "x")), /current project/);
assert.throws(() => readSource(current.project, path.join(tmp, "missing")), /not found/);
assert.equal(readSource(current.project, old.file).data.strings.length, 9);
console.log("project import rows OK");

// NIKKE backups and the delete verdict
{
  const { createHash } = require("node:crypto");
  const hex = text => createHash("sha256").update(text).digest("hex");
  const clean = makeProject("old-nikke", { metadata: { revision: 1 }, glossary: [], strings: [row("n1", "Confirm", "Xác nhận")] });
  const backups = path.join(clean.root, "story", "nikke-backups");
  const good = path.join(backups, hex("patched-1"));
  fs.mkdirSync(good, { recursive: true });
  fs.writeFileSync(path.join(good, "catalog.ndb"), "cat-1");
  fs.writeFileSync(path.join(good, "sha256"), hex("cat-1") + "\n");
  const target = makeProject("new-nikke", { metadata: { revision: 0 }, glossary: [], strings: [] });
  const copiedTo = path.join(target.root, "story", "nikke-backups", hex("patched-1"));

  const look = importFromProject(target.project, clean.root);
  assert.equal(look.backups_copied, 1);
  assert.ok(!fs.existsSync(copiedTo), "preview copies nothing");
  assert.equal(look.old_project_deletable, false);
  assert.match(look.keep_reasons.join(" "), /apply/);
  const done = importFromProject(target.project, clean.root, { apply: true });
  assert.equal(done.backups_copied, 1);
  assert.equal(fs.readFileSync(path.join(copiedTo, "catalog.ndb"), "utf8"), "cat-1");
  assert.equal(fs.readFileSync(path.join(copiedTo, "sha256"), "utf8").trim(), hex("cat-1"));
  assert.equal(done.old_project_deletable, true, JSON.stringify(done.keep_reasons));
  const twice = importFromProject(target.project, clean.root, { apply: true });
  assert.equal(twice.backups_copied, 0);
  assert.equal(twice.old_project_deletable, true);

  const bad = path.join(backups, hex("patched-2"));
  fs.mkdirSync(bad);
  fs.writeFileSync(path.join(bad, "catalog.ndb"), "cat-2");
  fs.writeFileSync(path.join(bad, "sha256"), hex("something else"));
  const damaged = importFromProject(target.project, clean.root, { apply: true });
  assert.equal(damaged.backups_skipped.length, 1);
  assert.match(damaged.backups_skipped[0].reason, /sha256/);
  assert.ok(!fs.existsSync(path.join(target.root, "story", "nikke-backups", hex("patched-2"))));
  assert.equal(damaged.old_project_deletable, false);
  assert.match(damaged.keep_reasons.join(" "), /backup/);

  const elsewhere = path.join(tmp, "moved-game");
  fs.mkdirSync(elsewhere);
  const manifest = path.join(clean.root, "na-hook.project.json");
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), game_root: elsewhere }));
  assert.match(importFromProject(target.project, clean.root).warnings.join(" "), /game folder/);
  console.log("project import NIKKE backups OK");
}


module.exports = { tmp, game, makeProject, row };
