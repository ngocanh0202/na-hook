"use strict";
// Desktop app: packaging a translation into the installer for players.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { createHash } = require("node:crypto");
const { makeHome, put, snapshot, rpgGame, nikkeGame, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-app-packaging-");
const { createProject } = require("../src/app/projects");
const { packageTranslation, packageOptions, stagingCleaner, explain } = require("../src/app/packaging");
const { makePeImage } = require("./fixtures/pe-images");
const { readProject } = require("../src/core/project");
const { batchProjectTranslations, applyProjectTranslations } = require("../src/core/project-translation");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const quiet = { step: () => {} };
const translate = (root, key, value, review) => {
  const row = batchProjectTranslations(readProject(root), { only: "all" }).items.find(item => item.key === key);
  const result = applyProjectTranslations(readProject(root), { entries: [{ id: row.id, value, expected_value: row.value || "", ...(review ? { review: { state: review } } : {}) }] });
  assert.equal(result.applied, 1, JSON.stringify(result));
};
const installers = root => fs.existsSync(path.join(root, "release")) ? fs.readdirSync(path.join(root, "release")).filter(name => name.endsWith(".exe")) : [];

(async () => {
  const app = client();
  const run = async params => { const { job } = await app.call("jobs.start", params); return (await app.event(item => item.event === "job.done" && item.data.job === job)).data; };
  try {
    const game = rpgGame(path.join(temp, "Trò chơi & bạn"));
    put(path.join(game, "Game.exe"), makePeImage(64));
    const { root } = createProject({ gameDir: game, dir: path.join(temp, "dự án") });

    await test("nothing translated: the options say why, and packaging refuses", async () => {
      assert.equal((await run({ kind: "extract", root })).status, "ok");
      assert.deepEqual(await app.call("package.options", { root }), { supported: false, reason: "no-translations", approved_only: true, risk: null, exe: "Game.exe", exe_candidates: ["Game.exe"] });
      assert.equal((await run({ kind: "package", root, exe: "Game.exe" })).error.code, "NOTHING_TO_PACKAGE");
      assert.deepEqual(installers(root), []);
    });

    translate(root, "Good night", "Ngủ ngon", "approved");
    const before = snapshot(game);
    if (process.platform === "win32") {
      let first;
      await test("an RPG Maker project gives an installer and leaves the game alone", async () => {
        assert.equal((await app.call("package.options", { root })).supported, true);
        const done = await run({ kind: "package", root });
        assert.equal(done.status, "ok", JSON.stringify(done));
        first = done.result;
        const data = fs.readFileSync(first.installer_path);
        assert.deepEqual([first.size_bytes, first.sha256], [data.length, createHash("sha256").update(data).digest("hex")]);
        assert.equal(path.dirname(first.installer_path), path.join(root, "release"));
        assert.equal(first.shipped, 1);
        assert.ok(first.untranslated >= 1);
        assert.deepEqual(first.held, {});
        assert.deepEqual(first.warnings, ["icon"]);
        assert.deepEqual(snapshot(game), before);
      });
      await test("only approved rows ship when asked, and the first installer stays", async () => {
        translate(root, "Hello there", "Xin chào");
        const all = (await run({ kind: "package", root })).result, approved = (await run({ kind: "package", root, requireApproved: true })).result;
        assert.deepEqual([all.shipped, approved.shipped, approved.held], [2, 1, { not_approved: 1 }]);
        assert.equal(installers(root).length, 3);
        assert.ok(fs.existsSync(first.installer_path));
        assert.ok(!fs.readdirSync(path.join(root, "release")).some(name => name.startsWith(".na-hook-package-")));
      });
    } else await test("other systems say that Windows is needed", async () => assert.match((await run({ kind: "package", root, exe: "Game.exe" })).error.message, /Windows/));

    await test("a patch copied into the game is refused", async () => {
      const items = path.join(game, "data", "Items.json"), original = fs.readFileSync(items);
      fs.copyFileSync(path.join(root, "release", "patch", "data", "Items.json"), items);
      try { assert.equal((await run({ kind: "package", root, exe: "Game.exe" })).error.code, "GAME_CHANGED"); } finally { fs.writeFileSync(items, original); }
      assert.equal(explain(new Error("game file a is identical to the patch (patch tested in place?): restore the original game files, then package again")).code, "GAME_FILES_PATCHED");
    });

    await test("an online game is refused", async () => {
      const count = installers(root).length, policy = put(path.join(root, "release-policy.json"), '{"online":true}');
      const { error } = await run({ kind: "package", root, exe: "Game.exe" });
      fs.rmSync(policy);
      assert.equal(error.code, "PACKAGE_BLOCKED");
      assert.ok(error.details.some(item => /official/.test(item)));
      assert.equal(installers(root).length, count);
    });

    await test("no recorded executable gives EXE_REQUIRED; a chosen one is stored", async () => {
      const two = rpgGame(path.join(temp, "Two"));
      for (const name of ["GameA.exe", "GameB.exe"]) put(path.join(two, name), makePeImage(64));
      const project = createProject({ gameDir: two, dir: path.join(temp, "two project") }).root;
      await run({ kind: "extract", root: project });
      const refused = (await run({ kind: "package", root: project })).error;
      assert.deepEqual([refused.code, [...refused.details.exe_candidates].sort()], ["EXE_REQUIRED", ["GameA.exe", "GameB.exe"]]);
      await run({ kind: "package", root: project, exe: "GameB.exe" });
      assert.equal(readProject(project).selected_exe, "GameB.exe");
    });

    const nikke = nikkeGame(path.join(temp, "Nikke")), mine = createProject({ gameDir: nikke.root, dir: path.join(temp, "nikke project") }).root;
    await test("NIKKE needs the accepted risk, before any work", async () => {
      await assert.rejects(app.call("jobs.start", { kind: "package", root: mine }), { code: "RISK_NOT_ACCEPTED" });
      await assert.rejects(packageTranslation({ root: mine }, quiet), { code: "RISK_NOT_ACCEPTED" });
    });
    await test("NIKKE uses packageGame only, after checking the installation again", async () => {
      const calls = [], file = put(path.join(mine, "release", "NIKKE.exe"), "installer");
      const stub = { applyTables: () => calls.push("apply"), packageGame: async () => { calls.push("package"); return { installer_path: file, translated: 7,
        tables: [{ table: "a", translated: 3, untranslated: 2, held: { invalid: { count: 1, ids: ["x"] } } }, { table: "b", translated: 4, untranslated: 1, held: { invalid: { count: 2, ids: [] } } }] }; } };
      const options = { nikke: stub, tools: { nikke: () => true } };
      const result = await packageTranslation({ root: mine, riskAccepted: true }, quiet, options);
      assert.deepEqual([result.shipped, result.untranslated, result.held, result.note, result.size_bytes], [7, 3, { invalid: 3 }, "nikke-data-version", 9]);
      fs.rmSync(path.join(nikke.saus, "raw"), { recursive: true });
      await assert.rejects(packageTranslation({ root: mine, riskAccepted: true }, quiet, options), { code: "NIKKE_NO_TEXT" });
      assert.deepEqual(calls, ["package"]);
    });
    await test("options for NIKKE and unsupported games", () => {
      const options = packageOptions({ root: mine });
      assert.deepEqual([options.approved_only, options.exe, Boolean(options.risk)], [false, "nikke.exe", true]);
      const old = path.join(temp, "R1999");
      put(path.join(old, "reverse1999.exe"), makePeImage(64));
      assert.equal(packageOptions({ root: createProject({ gameDir: old, dir: path.join(temp, "r project") }).root }).reason, "engine");
    });

    await test("a stopped job removes only its own staging folder; cancelling keeps translations and adds no installer", async () => {
      const kept = path.join(root, "release", ".na-hook-package-old"), made = path.join(root, "release", ".na-hook-package-123-new"), other = path.join(root, "release", ".na-hook-package-1234-new");
      put(path.join(kept, "a"));
      const cleanup = stagingCleaner(root);
      put(path.join(made, "a")); put(path.join(other, "a"));   // other: a second program packaging the same project
      cleanup(123);
      assert.deepEqual([kept, made, other].map(dir => fs.existsSync(dir)), [true, false, true]);
      const text = fs.readFileSync(path.join(root, "translations.json")), count = installers(root).length;
      const { job } = await app.call("jobs.start", { kind: "package", root });
      await app.call("jobs.cancel", { job });
      assert.equal((await app.event(item => item.event === "job.done" && item.data.job === job)).data.status, "cancelled");
      assert.deepEqual(fs.readFileSync(path.join(root, "translations.json")), text);
      assert.equal(installers(root).length, count);
    });
  } finally { await app.end(); }
  console.log(passed + " app packaging tests passed");
})().then(clean, error => { console.error(error); clean(); process.exit(1); });
