"use strict";
// Desktop app: inspecting a game folder, creating, listing and relinking projects.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, snapshot, rpgGame, nikkeGame, client } = require("./fixtures/app-home");
const { temp, home, clean } = makeHome("na-hook-app-projects-");
const { inspectGame, createProject, setGame } = require("../src/app/projects");
const { createUnityLayout, createUnrealLayout } = require("./fixtures/game-layouts");
const { makePeImage } = require("./fixtures/pe-images");
const registry = require("../src/core/project-registry");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const none = { python: () => false, unity: () => false, unitySetup: () => false, nikke: () => false, nikkeSetup: () => false, repak: () => false };
const all = Object.fromEntries(Object.keys(none).map(key => [key, () => true]));
const games = path.join(temp, "Trò chơi & bạn");
const inspect = (dir, tools = all) => inspectGame(dir, { tools });
const manifest = root => JSON.parse(fs.readFileSync(path.join(root, "na-hook.project.json"), "utf8"));
const images = { gameImage: makePeImage(64), decoyImage: makePeImage(32) };

(async () => {
  const rpg = rpgGame(path.join(games, "Rpg"));
  const nikke = nikkeGame(path.join(games, "Nikke"));

  await test("each engine is recognised", () => {
    const unity = path.join(games, "Unity"), unreal = path.join(games, "Unreal"), renpy = path.join(games, "Renpy"), reverse = path.join(games, "R1999"), plain = path.join(games, "Plain");
    createUnityLayout(unity, images); createUnrealLayout(unreal, images);
    put(path.join(renpy, "renpy", "a.py")); put(path.join(renpy, "game", "script.rpyc"));
    put(path.join(reverse, "reverse1999.exe")); fs.mkdirSync(path.join(reverse, "reverse1999_Data")); put(path.join(reverse, "UnityPlayer.dll"));
    put(path.join(plain, "readme.txt"));
    const seen = dir => { const r = inspect(dir); return [r.engine, r.support, r.note]; };
    assert.deepEqual(seen(rpg), ["rpgmaker", "auto", null]);
    assert.deepEqual(seen(renpy), ["renpy", "auto", null]);
    assert.deepEqual(seen(unity), ["unity", "auto", null]);
    assert.deepEqual(seen(unreal), ["unreal", "auto", "unreal-may-need-aes"]);
    assert.deepEqual(seen(nikke.root), ["nikke", "auto", null]);
    assert.deepEqual(seen(reverse), ["other", "agent", null]);
    assert.deepEqual(seen(plain), ["other", "agent", null]);
  });

  await test("NIKKE is corrected to its game folder and checked", () => {
    const result = inspect(nikke.root);
    assert.equal(result.game_dir, nikke.game);
    assert.equal(result.exe, "nikke.exe");
    assert.equal(path.basename(result.default_dir), "NIKKE");
    assert.deepEqual(result.checks.map(check => check.ok), [true, true, true, true]);
    assert.deepEqual(inspect(rpg).checks, []);
  });

  await test("missing tools are listed and nothing is installed", () => {
    const missing = (name, tools = none) => inspect(path.join(games, name), tools).missing;
    assert.deepEqual(["Rpg", "Renpy", "Unity", "Unreal", "Nikke", "Plain"].map(name => missing(name)), [[], ["python"], ["python"], ["repak"], ["python-311"], []]);
    assert.deepEqual(missing("Unity", { ...none, unitySetup: () => true }), ["unity-packages"]);
    assert.deepEqual(missing("Nikke", { ...none, nikkeSetup: () => true }), ["nikke-packages"]);
    assert.ok(!fs.existsSync(path.join(home, ".na-hook")));
  });

  await test("a missing game folder gives GAME_MISSING", () => {
    assert.throws(() => inspect(path.join(games, "nope")), { code: "GAME_MISSING" });
    assert.throws(() => createProject({ gameDir: "", dir: path.join(temp, "p") }), { code: "GAME_MISSING" });
  });

  await test("a project inside or around the game folder is refused and leaves nothing behind", () => {
    const before = snapshot(games);
    const inside = [path.join(rpg, "new", "project"), rpg, games];
    if (process.platform === "win32") inside.push(path.join(rpg.toUpperCase(), "x"));
    for (const dir of inside) assert.throws(() => createProject({ gameDir: rpg, dir }), { code: "PROJECT_IN_GAME" }, dir);
    assert.deepEqual(snapshot(games), before);
  });

  await test("nor anywhere in a NIKKE installation: its text and launcher are outside NIKKE\\game", () => {
    const install = nikkeGame(path.join(temp, "NIKKE install")), before = snapshot(install.root);
    for (const dir of [path.join(install.root, "viethoa"), path.join(install.saus, "project"), install.root]) assert.throws(() => createProject({ gameDir: install.game, dir }), { code: "PROJECT_IN_GAME" }, dir);
    assert.deepEqual(snapshot(install.root), before);
  });

  const first = createProject({ gameDir: rpg, dir: inspect(rpg).default_dir });
  await test("a created project is ready for an AI and appears in the list", () => {
    assert.equal(first.created, true);
    for (const file of ["AGENTS.md", "translation-guide.md", ".agents/skills/game-translation-workflow/SKILL.md"]) assert.ok(fs.existsSync(path.join(first.root, file)), file);
    assert.ok(registry.listProjects().includes(first.root));
    const made = createProject({ gameDir: nikke.root, dir: path.join(temp, "nikke project") });
    assert.equal(manifest(made.root).game_root, nikke.game);
    assert.equal(fs.readFileSync(path.join(made.root, "translation-guide.md"), "utf8").replace(/\r\n/g, "\n"),
      fs.readFileSync(path.join(__dirname, "..", "src", "core", "templates", "translation-guide-nikke.md"), "utf8").replace(/\r\n/g, "\n"));
  });

  await test("a second game with the same folder name gets PROJECT_EXISTS and a free suggestion", () => {
    const other = rpgGame(path.join(temp, "elsewhere", "Rpg")), before = manifest(first.root);
    assert.throws(() => createProject({ gameDir: other, dir: first.root }), { code: "PROJECT_EXISTS" });
    assert.deepEqual(manifest(first.root), before);
    assert.equal(inspect(other).default_dir, first.root + "-2");
    assert.equal(inspect(rpg).default_dir, first.root);
    assert.equal(createProject({ gameDir: rpg, dir: first.root }).created, false);
  });

  await test("two likely executables wait for a choice, which is stored", () => {
    const game = rpgGame(path.join(games, "Two"));
    for (const name of ["GameA.exe", "GameB.exe"]) put(path.join(game, name), images.gameImage);
    const seen = inspect(game);
    assert.equal(seen.exe, null);
    assert.deepEqual([...seen.exe_candidates].sort(), ["GameA.exe", "GameB.exe"]);
    assert.equal(manifest(createProject({ gameDir: game, dir: path.join(temp, "two"), exe: "GameB.exe" }).root).selected_exe, "GameB.exe");
  });

  await test("create refuses a wrong NIKKE folder, but accepts missing data", () => {
    const loose = path.join(temp, "loose"), dir = path.join(temp, "loose project");
    put(path.join(loose, "nikke.exe"));
    assert.throws(() => createProject({ gameDir: loose, dir }), { code: "NIKKE_NOT_FOUND" });
    fs.mkdirSync(path.join(loose, "nikke_Data"));
    assert.throws(() => createProject({ gameDir: loose, dir }), { code: "NIKKE_LAYOUT" });
    assert.ok(!fs.existsSync(dir));
    const empty = nikkeGame(path.join(temp, "Fresh"));
    fs.rmSync(empty.saus, { recursive: true });
    assert.ok(createProject({ gameDir: empty.root, dir }).created);
  });

  await test("setGame changes only game_root, also when the old folder is gone", () => {
    const old = rpgGame(path.join(temp, "old", "Moved")), dir = path.join(temp, "moved project");
    put(path.join(old, "Game.exe"), images.gameImage);
    const { root } = createProject({ gameDir: old, dir, exe: "Game.exe" });
    const text = JSON.stringify({ metadata: { revision: 1 }, glossary: [], strings: [{ id: "1", key: "a", value: "A" }] });
    fs.writeFileSync(path.join(root, "translations.json"), text);
    const before = manifest(root), target = path.join(temp, "new", "Moved");
    fs.mkdirSync(path.dirname(target));
    fs.renameSync(old, target);
    assert.deepEqual(setGame({ root, gameDir: target }), { root, game_root: target });
    assert.deepEqual(manifest(root), { ...before, game_root: target });
    assert.equal(fs.readFileSync(path.join(root, "translations.json"), "utf8"), text);
  });

  await test("setGame refuses another game", () => {
    assert.throws(() => setGame({ root: path.join(temp, "moved project"), gameDir: rpg }), { code: "GAME_MISMATCH" });
    const mine = path.join(temp, "nikke project");
    fs.writeFileSync(path.join(mine, "translations.json"), JSON.stringify({ metadata: { revision: 1 }, glossary: [], strings: [{ id: "1", key: "a", value: "", source_fn: "nikke-nkdb" }] }));
    assert.throws(() => setGame({ root: mine, gameDir: rpg, confirmed: true }), { code: "GAME_MISMATCH" });
    assert.throws(() => setGame({ root: first.root, gameDir: path.join(games, "Unity") }), error => error.code === "CONFIRM_GAME" && error.details.engine === "unity");
    assert.equal(manifest(first.root).game_root, rpg);
    assert.equal(setGame({ root: first.root, gameDir: rpg, confirmed: true }).game_root, rpg);
    assert.throws(() => setGame({ root: first.root, gameDir: path.dirname(first.root), confirmed: true }), { code: "PROJECT_IN_GAME" });
  });

  await test("the server lists, counts, watches, hides and opens the editor", async () => {
    const { projectMethods } = require("../src/app/projects");
    const app = client({ methods: projectMethods({ pollMs: 100 }) });
    try {
      const gone = rpgGame(path.join(temp, "gone")), broken = createProject({ gameDir: gone, dir: path.join(temp, "broken") }).root;
      fs.rmSync(gone, { recursive: true });
      const list = await app.call("projects.list");
      assert.equal(list.find(item => item.root === broken).error, "GAME_MISSING");
      assert.equal(list.find(item => item.root === first.root).error, null);
      await assert.rejects(app.call("projects.progress", { root: broken }), { code: "GAME_MISSING" });

      const write = value => fs.writeFileSync(path.join(first.root, "translations.json"), JSON.stringify({ metadata: { revision: 1 }, glossary: [], strings: [{ id: "1", key: "a", value }, { id: "2", key: "b", value: "" }] }));
      write("");
      await app.event(item => item.event === "project.changed" && item.data.root === first.root, 5000);
      assert.equal((await app.call("projects.progress", { root: first.root })).translated, 0);
      const at = Date.now();
      await app.call("projects.progress", { root: first.root });
      assert.ok(Date.now() - at < 100, "the second answer comes from the cache");
      write("A!");
      assert.deepEqual(await app.call("projects.progress", { root: first.root }), { total: 2, translated: 1, untranslated: 1, needs_review: 0, approved: 0 });

      const { url } = await app.call("editor.open", { root: first.root });
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
      assert.equal((await app.call("editor.open", { root: first.root })).url, url);

      const files = snapshot(first.root);
      await app.call("projects.hide", { root: first.root });
      assert.ok(!(await app.call("projects.list")).some(item => item.root === first.root));
      assert.deepEqual(snapshot(first.root), files);
      assert.deepEqual(await app.call("projects.add", { dir: first.root }), { added: [first.root] });
      assert.deepEqual(await app.call("projects.add", { dir: games }), { added: [] });
      const seen = await app.call("projects.inspect", { gameDir: rpg });
      assert.equal(seen.engine, "rpgmaker");
    } finally { await app.end(); }
  });

  console.log(passed + " app project tests passed");
})().then(clean, error => { console.error(error); clean(); process.exit(1); });
