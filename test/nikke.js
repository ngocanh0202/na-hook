"use strict";
const assert = require("node:assert/strict");
const { editsFor, run } = require("../src/games/nikke/nikke");
const table = "Locale_System";
const row = {
  source_fn: "nikke-nkdb", source_ref: { path: "nikke-locale/download/Locale_System.lsc", locator: "Locale_System:OK" },
  key: "Confirm", value: "Xác nhận", status: "translated",
};
assert.deepEqual(editsFor([row, { ...row, status: "needs_review" }, { ...row, source_fn: "unity" },
  { ...row, review: { state: "changes_requested" } }], table), [["OK", "Confirm", "Xác nhận"]]);
assert.throws(() => editsFor([row], "Locale_MainScenario"), /No translated/);
assert.throws(() => run(["apply", ".", "../bad"]), /na-hook nikke/);
assert.throws(() => run(["restore", ".", table]), /na-hook nikke/);
console.log("NIKKE project selection OK");
if (Number(process.versions.node.split(".")[0]) >= 22 && require("node:module").isBuiltin("node:sqlite")) {
  const fs = require("node:fs");
  const path = require("node:path");
  const { DatabaseSync } = require("node:sqlite");
  const { initProject } = require("../src/core/project");
  const { readTranslations } = require("../src/core/project-translation");
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nikke-import-"));
  try {
    const game = path.join(tmp, "game");
    fs.mkdirSync(game);
    const project = path.join(tmp, "project");
    fs.mkdirSync(project);
    initProject(project, game);
    fs.mkdirSync(path.join(project,"story"));
    const db = new DatabaseSync(path.join(project,"story/locale.sqlite3"));
    db.exec("CREATE TABLE text(source, table_name, locale_key, scene, ordinal, en)");
    const add = db.prepare("INSERT INTO text VALUES(?,?,?,NULL,NULL,?)");
    add.run("download/Locale_System.lsc",table,"OK","Confirm");
    add.run("download/Locale_System.lsc",table,"OK2","Confirm");
    add.run("download/Locale_System.lsc",table,"EMPTY","");
    add.run("loose/Locale_System.lsc",table,"OTHER","Ignored");
    db.close();
    assert.equal(run(["import",project,table]),0);
    const imported = readTranslations(path.join(project,"translations.json")).strings;
    assert.deepEqual(imported.map(r=>r.source_ref.locator).sort(),["Locale_System:OK","Locale_System:OK2"]);
  } finally { fs.rmSync(tmp, { recursive:true, force:true }); }
}
