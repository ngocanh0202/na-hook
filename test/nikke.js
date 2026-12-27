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
{
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { isNikke, packageSummary } = require("../src/games/nikke/nikke");
  const { freeName } = require("../src/release/package-release");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nikke-package-"));
  try {
    fs.writeFileSync(path.join(dir, "nikke.exe"), "");
    assert.equal(isNikke({ game_root: dir }), false);
    fs.mkdirSync(path.join(dir, "nikke_Data"));
    assert.equal(isNikke({ game_root: dir }), true);
    assert.equal(path.basename(freeName(dir, "NIKKE-Viet-hoa-2026-01-02")), "NIKKE-Viet-hoa-2026-01-02.exe");
    fs.writeFileSync(path.join(dir, "NIKKE-Viet-hoa-2026-01-02.exe"), "given to players");
    assert.equal(path.basename(freeName(dir, "NIKKE-Viet-hoa-2026-01-02")), "NIKKE-Viet-hoa-2026-01-02-2.exe", "an earlier installer is kept");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const invalid = { count: 1, ids: ["a"] };
  assert.deepEqual(packageSummary([{ table: "Locale_A", changes: 3, held: { untranslated: { count: 9, ids: ["b"] }, invalid } }, { table: "Locale_B", changes: 2, held: {} }]),
    [{ table: "Locale_A", translated: 3, untranslated: 9, held: { invalid } }, { table: "Locale_B", translated: 2, untranslated: 0 }]);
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
    const { paths, BUNDLED, RISK } = require("../src/games/nikke/nikke-proxy");
    const { defFile } = require("../src/games/nikke/proxy/build");
    const { peExports } = require("../src/games/nikke/proxy/pe-exports");
    const bundled = fs.readFileSync(BUNDLED);
    assert.equal(fs.readFileSync(path.join(path.dirname(BUNDLED), "nikke_sqlite_proxy.def"), "utf8").replace(/\r\n/g, "\n"), defFile(peExports(bundled)),
      "the committed DLL exports what the .def file lists");
    // A stand-in for the game's library: same exports as the proxy, without its marker.
    const own = Buffer.from(bundled);
    own.write("another library....", own.indexOf("na-hook NIKKE proxy "));
    const at = paths(game);
    fs.mkdirSync(at.folder, { recursive: true });
    fs.writeFileSync(at.library, own);
    const log = path.join(tmp, "proxy.log");
    const closed = () => {};
    const [a, b, old] = ["a", "b", "c"].map(c => c.repeat(32));
    let input = null, current = [a, b];
    const fake = async (script, args, stdin) => {
      input = JSON.parse(stdin);
      assert.equal(args[0], "build");
      fs.writeFileSync(path.join(args[2], a + ".db"), "vi");
      return { status: 0, stderr: "", stdout: JSON.stringify({ current, changes: 1, tables: [
        { table, status: "nothing_to_apply", verified: 0, changes: 0, held: { invalid: ["OK"], stale: [] } },
        { table: "Locale_Other", status: "ready", verified: 1, changes: 1, held: { invalid: [], stale: [] }, file: a + ".db" }] }) };
    };
    const options = { runPython: fake, closed, log };
    const installedFiles = () => fs.readdirSync(at.folder, { recursive: true }).map(name => String(name).replaceAll("\\", "/")).sort();

    // check writes nothing; apply needs the risk confirmed
    const checked = await nikke.applyTables(project, options);
    assert.deepEqual(installedFiles(), ["sqlite3.dll"]);
    assert.equal(checked.installed, false);
    assert.equal(checked.risk, RISK);
    await assert.rejects(nikke.applyTables(project, { ...options, apply: true }), /accept-ban-risk/);
    await assert.rejects(run(["apply", root, table]), /accept-ban-risk/);
    assert.deepEqual(installedFiles(), ["sqlite3.dll"]);

    const apply = { ...options, apply: true, acceptRisk: true };
    const applied = await nikke.applyTables(project, apply);
    assert.deepEqual(Object.keys(input.tables).sort(), ["Locale_Other", "Locale_System"]);
    assert.deepEqual(input.tables[table], [["OK", "Confirm", "Đã dịch"]], "only translated rows are sent");
    const okRow = readTranslations(file).strings.find(r => r.source_ref.locator === "Locale_System:OK");
    const system = applied.tables.find(item => item.table === table);
    assert.deepEqual(system.held.invalid, { count: 1, ids: [rowId(okRow)] });
    assert.equal(system.held.source_missing.count, 1);
    assert.match(applied.rollback, /nikke_restore/);
    assert.equal(applied.installed, true);
    assert.equal(applied.in_game_verified, false, "the game has not run yet");
    const installed = ["na-hook-vi", "na-hook-vi/" + a + ".db", "sqlite3.dll", "sqlite3_orig.dll"];
    assert.deepEqual(installedFiles(), installed);
    assert.ok(fs.readFileSync(at.library).equals(bundled));
    assert.ok(fs.readFileSync(at.original).equals(own));
    assert.ok(!fs.readdirSync(path.join(root, "story")).some(name => name.startsWith("nikke-build-")), "the build folder is removed");

    // again on top: no restore needed, the original is not lost, tables of an older game version go
    fs.writeFileSync(path.join(at.tables, old + ".db"), "old game version");
    await nikke.applyTables(project, apply);
    assert.deepEqual(installedFiles(), installed);
    assert.ok(fs.readFileSync(at.original).equals(own));

    // the proxy's log says whether the game used the translation
    fs.writeFileSync(log, "loaded na-hook NIKKE proxy 1\r\nopened " + a + "\r\nopened " + a + "\r\n");
    fs.utimesSync(log, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    const seen = await nikke.applyTables(project, options);
    assert.equal(seen.proxy.last_run.opened, 1);
    assert.equal(seen.in_game_verified, true);
    assert.equal(seen.last_apply.changes, 1);
    assert.equal(seen.catalog_patched, false);
    fs.utimesSync(log, new Date(0), new Date(0));
    assert.equal((await nikke.applyTables(project, options)).proxy.last_run, undefined, "a log older than the install proves nothing");

    // A failed apply is recorded and leaves the game alone.
    await assert.rejects(nikke.applyTables(project, { ...apply, closed: () => { throw new Error("Close NIKKE and launcher first"); } }), /Close NIKKE/);
    let during = null;
    await assert.rejects(nikke.applyTables(project, { ...apply, runPython: async () => {
      during = JSON.parse(fs.readFileSync(path.join(root, "story/nikke-last-apply.json"), "utf8"));
      return { status: 1, stdout: "", stderr: "broken table" };
    } }), /broken table/);
    assert.equal(during.in_progress, true);
    const afterFail = await nikke.applyTables(project, options);
    assert.match(afterFail.last_apply.error, /broken table/);
    assert.equal(afterFail.last_apply.installed, undefined, "the earlier successful apply is not shown as the last one");

    // restore: the game's own library, byte for byte, and nothing left behind
    await assert.rejects(nikke.restoreGame(project, { closed: () => { throw new Error("Close NIKKE and launcher first"); } }), /Close NIKKE/);
    assert.deepEqual(installedFiles(), installed);
    assert.deepEqual(await nikke.restoreGame(project, { closed }), { restored: true, removed: "proxy" });
    assert.deepEqual(installedFiles(), ["sqlite3.dll"]);
    assert.ok(fs.readFileSync(at.library).equals(own));
    await assert.rejects(nikke.restoreGame(project, { closed }), /nothing to restore/);

    // A game update replaced the library: restore only cleans up, apply takes the new one as the original.
    await nikke.applyTables(project, apply);
    const updated = Buffer.concat([own, Buffer.from("update")]);
    fs.writeFileSync(at.library, updated);
    await nikke.applyTables(project, apply);
    assert.ok(fs.readFileSync(at.original).equals(updated));
    fs.writeFileSync(at.library, own);
    await nikke.restoreGame(project, { closed });
    assert.ok(fs.readFileSync(at.library).equals(own));
    // ... and one with other exports is refused before anything is written.
    const other = Buffer.from(own.toString("latin1").replaceAll("sqlite3_step\0", "sqlite3_stop\0"), "latin1");
    fs.writeFileSync(at.library, other);
    await assert.rejects(nikke.applyTables(project, apply), /update na-hook/);
    assert.deepEqual(installedFiles(), ["sqlite3.dll"]);
    fs.writeFileSync(at.library, own);

    // The catalog patch of na-hook 0.11.19 and older: restore first.
    const patched = nikke.catalogState(project).catalog_sha256;
    fs.mkdirSync(path.join(root, "story/nikke-backups", patched), { recursive: true });
    let ran = [];
    const legacy = { closed, runPython: async (script, args) => { ran.push(args[0]); return { status: 0, stdout: "{}", stderr: "" }; } };
    const onPatched = await nikke.applyTables(project, legacy);
    assert.equal(onPatched.catalog_patched, true);
    assert.deepEqual(onPatched.tables, []);
    assert.match(onPatched.note, /nikke_restore/);
    await assert.rejects(nikke.applyTables(project, { ...legacy, apply: true, acceptRisk: true }), /nikke_restore first/);
    assert.deepEqual(ran, []);
    assert.deepEqual(await nikke.restoreGame(project, legacy), { restored: true, removed: "catalog patch" });
    assert.deepEqual(ran, ["restore"]);
    console.log("NIKKE import, update guards, batch apply report and restore message OK");
  })().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
}
