"use strict";
const assert = require("node:assert/strict");
const { editsFor, run } = require("../src/games/nikke/nikke");
const table = "Locale_System";
const row = {
  source_fn: "nikke-nkdb", source_ref: { path: "nikke-locale/download/Locale_System.lsc", locator: "Locale_System:OK" },
  key: "Confirm", value: "Xác nhận", status: "translated",
};
const selected = editsFor([row, { ...row, status: "needs_review", value: "" }, { ...row, source_fn: "unity" },
  { ...row, review: { state: "changes_requested" } }, { ...row, value: "" }, { ...row, source_missing: true }], table);
assert.deepEqual(selected.edits, [["OK", "Confirm", "Xác nhận"]]);
assert.deepEqual(selected.held, { needs_review: 1, changes_requested: 1, untranslated: 1, source_missing: 1 });
assert.deepEqual(editsFor([row], "Locale_MainScenario").edits, [], "no rows for a table is not an error any more");
assert.rejects(Promise.resolve().then(() => run(["apply", ".", "../bad"])), /na-hook nikke/);
assert.rejects(Promise.resolve().then(() => run(["restore", ".", table])), /na-hook nikke/);
// #35: a catalog this process may not read gets an explanation and the recovery, not a bare EPERM.
{
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { catalogState } = require("../src/games/nikke/nikke");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nikke-acl-"));
  const game = path.join(root, "NIKKE", "game");
  const saus = path.join(root, "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus");
  fs.mkdirSync(game, { recursive: true });
  fs.mkdirSync(saus, { recursive: true });
  const catalog = path.join(saus, "catalog.ndb");
  assert.throws(() => catalogState({ root, game_root: game }), /NIKKE catalog not found/);
  fs.writeFileSync(catalog, "catalog");
  const user = os.userInfo().username;
  const { execFileSync } = require("node:child_process");
  if (process.platform === "win32") execFileSync("icacls", [catalog, "/deny", user + ":R"], { stdio: "ignore" });
  else fs.chmodSync(catalog, 0);
  try {
    // Only where the deny really blocks reading (not as root or with a backup privilege).
    let blocked = false;
    try { fs.readFileSync(catalog); } catch (error) { blocked = error.code === "EPERM" || error.code === "EACCES"; }
    if (!blocked) console.log("skip: this account can still read a denied file");
    else {
      assert.throws(() => catalogState({ root, game_root: game }), error =>
        /cannot read the NIKKE catalog/.test(error.message) && /Administrator/.test(error.message) &&
        /nikke_restore/.test(error.message) && /icacls/.test(error.message) && error.message.includes(saus));
    }
  } finally {
    if (process.platform === "win32") execFileSync("icacls", [catalog, "/remove:d", user], { stdio: "ignore" });
    else fs.chmodSync(catalog, 0o644);
    fs.rmSync(root, { recursive: true, force: true });
  }
}
console.log("NIKKE project selection OK");

if (Number(process.versions.node.split(".")[0]) >= 22 && require("node:module").isBuiltin("node:sqlite")) {
  const fs = require("node:fs");
  const path = require("node:path");
  const { createHash } = require("node:crypto");
  const { DatabaseSync } = require("node:sqlite");
  const { initProject, readProject } = require("../src/core/project");
  const { readTranslations, rowId } = require("../src/core/project-translation");
  const nikke = require("../src/games/nikke/nikke");
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nikke-import-"));
  (async () => {
    const game = path.join(tmp, "NIKKE", "game");
    fs.mkdirSync(path.join(game, "nikke_Data"), { recursive: true });
    fs.writeFileSync(path.join(game, "nikke.exe"), "");
    const saus = path.join(tmp, "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus");
    fs.mkdirSync(path.join(saus, "raw"), { recursive: true });
    fs.writeFileSync(path.join(saus, "catalog.ndb"), "catalog-v1");
    const catalogHash = createHash("sha256").update("catalog-v1").digest("hex");
    const root = path.join(tmp, "project");
    fs.mkdirSync(root);
    initProject(root, game);
    const project = readProject(root);
    fs.mkdirSync(path.join(root, "story"));
    const dbFile = path.join(root, "story/locale.sqlite3");
    const db = new DatabaseSync(dbFile);
    db.exec("CREATE TABLE text(source, table_name, locale_key, scene, ordinal, en)");
    const add = db.prepare("INSERT INTO text VALUES(?,?,?,NULL,NULL,?)");
    add.run("download/Locale_System.lsc", table, "OK", "Confirm");
    add.run("download/Locale_System.lsc", table, "OK2", "Confirm");
    add.run("download/Locale_System.lsc", table, "EMPTY", "");
    add.run("loose/Locale_System.lsc", table, "OTHER", "Ignored");
    add.run("download/Locale_Other.lsc", "Locale_Other", "HI", "Hello");
    db.close();
    fs.writeFileSync(path.join(root, "story/coverage.json"), JSON.stringify({ locale_rows: 4, catalog_sha256: catalogHash }));

    // ---- import: every table in one call; complete per table ----
    const imported = nikke.importTables(project, {});
    assert.deepEqual(imported.tables.map(item => item.table).sort(), ["Locale_Other", "Locale_System"]);
    assert.equal(imported.warning, undefined, "extracted from the current catalog");
    const file = path.join(root, "translations.json");
    let strings = readTranslations(file).strings;
    assert.deepEqual(strings.map(r => r.source_ref.locator).sort(), ["Locale_Other:HI", "Locale_System:OK", "Locale_System:OK2"]);
    assert.equal(run(["import", root, table]) instanceof Promise, true, "the CLI returns a promise");
    // A key gone after a game update becomes source_missing and is held back.
    const update = new DatabaseSync(dbFile);
    update.exec("DELETE FROM text WHERE locale_key = 'OK2'");
    update.close();
    nikke.importTables(project, { tables: [table] });
    strings = readTranslations(file).strings;
    assert.equal(strings.find(r => r.source_ref.locator === "Locale_System:OK2").source_missing, true);
    assert.equal(editsFor(strings, table).held.source_missing, 1);

    // ---- Vietnamese in the English column is refused ----
    const vi = new DatabaseSync(dbFile);
    const addVi = vi.prepare("INSERT INTO text VALUES(?,?,?,NULL,NULL,?)");
    for (const [k, text] of [["V1", "Xác nhận"], ["V2", "Hủy bỏ"], ["V3", "Đồng ý"]]) addVi.run("download/Locale_Bad.lsc", "Locale_Bad", k, text);
    vi.close();
    assert.equal(nikke.looksVietnamese(["Xác nhận", "Hủy bỏ", "Đồng ý"]), true);
    assert.equal(nikke.looksVietnamese(["Café", "naïve", "Résumé", "Hello"]), false);
    assert.throws(() => nikke.importTables(project, { tables: ["Locale_Bad"] }), /Locale_Bad/);

    // ---- catalog state and the update guards ----
    assert.deepEqual(nikke.catalogState(project), { catalog_sha256: catalogHash, patched: false });
    fs.mkdirSync(path.join(root, "story/nikke-backups", catalogHash), { recursive: true });
    assert.equal(nikke.catalogState(project).patched, true);
    let called = false;
    await assert.rejects(nikke.extractLocale(project, { runPython: async () => { called = true; return { status: 0, stdout: "{}", stderr: "" }; } }), /Vietnamese patch/);
    assert.equal(called, false, "extract never starts on a patched catalog");
    assert.throws(() => nikke.importTables(project, { tables: [table] }), /patched catalog/);
    fs.rmSync(path.join(root, "story/nikke-backups"), { recursive: true });
    fs.writeFileSync(path.join(saus, "catalog.ndb"), "catalog-v2");
    assert.match(nikke.importTables(project, { tables: [table] }).warning, /nikke_extract/, "the game changed since extraction");

    // ---- apply: maps held locale keys to row ids, records the last apply ----
    let data = readTranslations(file);
    for (const r of data.strings) if (r.source_ref.locator === "Locale_System:OK" || r.source_ref.locator === "Locale_Other:HI") { r.value = "Đã dịch"; r.status = "translated"; }
    fs.writeFileSync(file, JSON.stringify(data));
    let input = null;
    const fake = async (script, args, stdin) => {
      input = JSON.parse(stdin);
      return { status: 0, stderr: "", stdout: JSON.stringify({ tables: [
        { table, status: "ready", verified: 0, changes: 0, held: { invalid: ["OK"], stale: [] } },
        { table: "Locale_Other", status: "ready", verified: 1, changes: 1, held: { invalid: [], stale: [] } }],
      changes: 1, installed: true, catalog_sha256: "f".repeat(64), in_game_verified: false }) };
    };
    const applied = await nikke.applyTables(project, { apply: true, runPython: fake });
    assert.deepEqual(Object.keys(input.tables).sort(), ["Locale_Other", "Locale_System"]);
    assert.deepEqual(input.tables[table], [["OK", "Confirm", "Đã dịch"]], "only translated rows are sent");
    const okRow = readTranslations(file).strings.find(r => r.source_ref.locator === "Locale_System:OK");
    const system = applied.tables.find(item => item.table === table);
    assert.deepEqual(system.held.invalid, { count: 1, ids: [rowId(okRow)] });
    assert.equal(system.held.source_missing.count, 1);
    assert.match(applied.rollback, /nikke_restore/);
    assert.equal(applied.in_game_verified, false);
    assert.ok(fs.existsSync(path.join(root, "story/nikke-last-apply.json")));
    const checked = await nikke.applyTables(project, { runPython: async () => ({ status: 0, stderr: "", stdout: JSON.stringify({ tables: [], changes: 0, installed: false, catalog_sha256: "0", in_game_verified: false }) }) });
    assert.equal(checked.last_apply.changes, 1);
    assert.equal(checked.catalog_patched, false);
    await assert.rejects(nikke.restoreCatalog(project, { runPython: async () => ({ status: 1, stdout: "", stderr: "No matching backup for this catalog" }) }), /not produced by na-hook/);
    // A failed apply is recorded (the client may have timed out); a started apply shows as in progress.
    let during = null;
    await assert.rejects(nikke.applyTables(project, { apply: true, runPython: async () => {
      during = JSON.parse(fs.readFileSync(path.join(root, "story/nikke-last-apply.json"), "utf8"));
      return { status: 1, stdout: "", stderr: "Close NIKKE and launcher first" };
    } }), /Close NIKKE/);
    assert.equal(during.in_progress, true);
    assert.deepEqual(during.tables.sort(), ["Locale_Other", "Locale_System"]);
    const afterFail = await nikke.applyTables(project, { runPython: async () => ({ status: 0, stderr: "", stdout: JSON.stringify({ tables: [], changes: 0, installed: false, catalog_sha256: "0", in_game_verified: false }) }) });
    assert.match(afterFail.last_apply.error, /Close NIKKE/);
    assert.equal(afterFail.last_apply.installed, undefined, "the earlier successful apply is not shown as the last one");

    // On a catalog na-hook already patched, revised rows would look stale: restore first.
    const current = nikke.catalogState(project).catalog_sha256;
    fs.mkdirSync(path.join(root, "story/nikke-backups", current), { recursive: true });
    let ran = false;
    const onPatched = await nikke.applyTables(project, { runPython: async () => { ran = true; return { status: 0, stdout: "{}", stderr: "" }; } });
    assert.equal(ran, false);
    assert.equal(onPatched.catalog_patched, true);
    assert.deepEqual(onPatched.tables, []);
    assert.match(onPatched.note, /nikke_restore/);
    await assert.rejects(nikke.applyTables(project, { apply: true, runPython: async () => { ran = true; return { status: 0, stdout: "{}", stderr: "" }; } }), /nikke_restore first/);
    assert.equal(ran, false);
    console.log("NIKKE import, update guards, batch apply report and restore message OK");
  })().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
}
