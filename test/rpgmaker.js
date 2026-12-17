"use strict";
// RPG Maker MV/MZ: extract -> translate -> patch build -> release manifest.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject } = require("../src/core/project");
const { makePeImage } = require("./fixtures/pe-images");
const rpgmaker = require("../src/engines/rpgmaker");
const { TranslateModule } = require("../src/core/translate");
const { vietnameseTtf, latinTtf } = require("./fixtures/fonts");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-rpgmaker-"));
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data)); };
const say = lines => lines.map(text => ({ code: 401, indent: 0, parameters: [text] }));

function makeGame(dir, kind) {
  const base = kind === "MV" ? path.join(dir, "www") : dir;
  write(path.join(dir, "Game.exe"), makePeImage(64));
  write(path.join(base, "js", kind === "MV" ? "rpg_core.js" : "rmmz_core.js"), "//");
  if (kind === "MV") write(path.join(base, "fonts", "mplus-1m-regular.woff"), "woff");
  if (kind === "MV") write(path.join(base, "fonts", "gamefont.css"), '@font-face {\n    font-family: GameFont;\n    src: url("mplus-1m-regular.woff");\n}\n');
  write(path.join(base, "data", "System.json"), {
    gameTitle: "Hero Quest", currencyUnit: "G", elements: ["", "Fire"], skillTypes: ["", "Magic"], weaponTypes: ["", "Sword"],
    armorTypes: ["", "Shield"], equipTypes: ["", "Weapon"], terms: { basic: ["Level"], commands: ["Fight", "Escape"], params: ["Max HP"],
      messages: { actionFailure: "There was no effect on %1!" } }, advanced: { mainFontFilename: "mplus-1m-regular.woff" },
  });
  write(path.join(base, "data", "Actors.json"), [null, { id: 1, name: "Harold", nickname: "", profile: "A brave man.", note: "<plugin tag>" }]);
  write(path.join(base, "data", "Items.json"), [null, { id: 1, name: "Potion", description: "Heals \\C[2]500\\C[0] HP.", note: "" }]);
  write(path.join(base, "data", "MapInfos.json"), [null, { id: 1, name: "Editor only" }]);
  write(path.join(base, "data", "Map001.json"), {
    displayName: "Village", note: "",
    events: [null, { id: 1, name: "EV001", pages: [{ list: [
      { code: 101, indent: 0, parameters: ["Actor1", 0, 0, 2, "Old man"] },
      ...say(["Welcome, \\N[1]!", "The castle is north."]),
      { code: 102, indent: 0, parameters: [["Yes", "No"], 1, 0, 2, 0] },
      { code: 402, indent: 0, parameters: [0, "Yes"] },
      { code: 101, indent: 1, parameters: ["", 0, 0, 2] },
      { code: 401, indent: 1, parameters: ["Good luck."] },
      { code: 355, indent: 1, parameters: ["$gameVariables.setValue(1, 'not text')"] },
      { code: 0, indent: 1, parameters: [] },
      { code: 402, indent: 0, parameters: [1, "No"] },
      { code: 0, indent: 1, parameters: [] },
      { code: 404, indent: 0, parameters: [] },
      { code: 0, indent: 0, parameters: [] },
    ] }] }],
  });
  write(path.join(base, "data", "CommonEvents.json"), [null, { id: 1, list: [...say(["Saved."]), { code: 0, indent: 0, parameters: [] }] }]);
}

try {
  // ---- extraction picks only player-visible text ----
  const mvGame = path.join(root, "mv-game");
  makeGame(mvGame, "MV");
  assert.deepEqual(rpgmaker.detect(mvGame), { kind: "MV", data: "www/data", fonts: "www/fonts", css: "www/fonts/gamefont.css" });
  const { sources } = rpgmaker.extract(mvGame);
  const all = Object.fromEntries(sources.map(item => [item.source, item.entries]));
  assert.deepEqual(Object.keys(all).sort(), ["www/data/Actors.json", "www/data/CommonEvents.json", "www/data/Items.json", "www/data/Map001.json", "www/data/System.json"]);
  assert.deepEqual(all["www/data/Actors.json"].map(e => e.value), ["Harold", "A brave man."]);
  const map = all["www/data/Map001.json"].map(e => e.value);
  assert.deepEqual(map, ["Village", "Old man", "Welcome, \\N[1]!\nThe castle is north.", "Yes", "No", "Yes", "Good luck.", "No"]);
  assert.ok(all["www/data/System.json"].some(e => e.value === "There was no effect on %1!"));
  const contextOf = value => all["www/data/Map001.json"].find(e => e.value === value).context;
  assert.equal(contextOf("Welcome, \\N[1]!\nThe castle is north."), "Speaker: Old man");
  assert.equal(contextOf("Good luck."), undefined, "an unnamed 101 clears the speaker");
  assert.equal(contextOf("Yes"), undefined, "choices carry no speaker");
  const named = rpgmaker.fileEntries("Map001.json", { events: [null, { pages: [{ list: [
    { code: 101, indent: 0, parameters: ["", 0, 0, 2, "\\n[1] Jr."] }, { code: 401, indent: 0, parameters: ["Hi."] },
    { code: 101, indent: 0, parameters: ["", 0, 0, 2, "\\N[9]"] }, { code: 401, indent: 0, parameters: ["Yo."] },
    { code: 0, indent: 0, parameters: [] }] }] }] }, ["", "Harold"]);
  assert.equal(named.find(e => e.value === "Hi.").context, "Speaker: Harold Jr.");
  assert.equal(named.find(e => e.value === "Yo.").context, "Speaker: \\N[9]", "unknown actors keep the code");
  assert.deepEqual(new TranslateModule().extractTags("\\C[2]Hi\\C[0]\\. \\| done\\!\\G"), ["\\C[2]", "\\C[0]", "\\.", "\\|", "\\!", "\\G"]);

  // ---- project flow: extract -> translate -> patch build -> release manifest ----
  fs.mkdirSync(path.join(root, "project-mv"));
  const project = initProject(path.join(root, "project-mv"), mvGame, { exe: "Game.exe" });
  process.env.NA_HOOK_WORKDIR = project.root;
  const { App } = require("../src/cli/cli");
  const { readTranslations } = require("../src/core/project-translation");
  const { prepareRelease } = require("../src/release/package-release");
  const app = new App();
  return (async () => {
    const extracted = await app.projectExtract({});
    assert.equal(extracted.engine, "RPG Maker MV");
    assert.equal(extracted.files, 5);
    const file = path.join(project.root, project.outputs.translations);
    const data = readTranslations(file);
    const vi = {
      "Welcome, \\N[1]!\nThe castle is north.": "Chào mừng, \\N[1]!\nLâu đài ở phía bắc.\nHãy cẩn thận.",
      "Old man": "Ông lão", "Yes": "Có", "No": "Không", "Potion": "Thuốc hồi phục",
      "Heals \\C[2]500\\C[0] HP.": "Hồi \\C[2]500\\C[0] HP.", "Hero Quest": "Hành trình anh hùng",
      "Good luck.": "Chúc may mắn.\nThêm 1\nThêm 2\nThêm 3\nThêm 4",
    };
    for (const row of data.strings) if (vi[row.key]) { row.value = vi[row.key]; row.status = "translated"; }
    fs.writeFileSync(file, JSON.stringify(data));
    fs.writeFileSync(path.join(project.root, "Latin.ttf"), latinTtf());
    await assert.rejects(app.patchBuild({ font: "Latin.ttf" }), /lacks 134 of 134 Vietnamese letters/);
    fs.writeFileSync(path.join(project.root, "BeVietnam.ttf"), vietnameseTtf());
    const built = await app.patchBuild({ font: "BeVietnam.ttf" });
    const report = built.engines[0];
    assert.equal(report.engine, "RPG Maker MV");
    assert.deepEqual(report.stale, []);
    assert.equal(report.long_messages.length, 1, "a 5-line Show Text block is reported");
    const patchDir = built.patch_dir;
    const patchedMap = JSON.parse(fs.readFileSync(path.join(patchDir, "www/data/Map001.json"), "utf8"));
    const list = patchedMap.events[1].pages[0].list;
    assert.equal(patchedMap.displayName, "Village", "untranslated fields stay as they are");
    assert.equal(list[0].parameters[4], "Ông lão");
    assert.deepEqual(list.slice(1, 4).map(c => [c.code, c.parameters[0]]), [[401, "Chào mừng, \\N[1]!"], [401, "Lâu đài ở phía bắc."], [401, "Hãy cẩn thận."]]);
    assert.deepEqual(list[4].parameters[0], ["Có", "Không"]);
    assert.equal(list[5].parameters[1], "Có");
    assert.deepEqual(list.slice(7, 12).map(c => [c.indent, c.parameters[0]]), [[1, "Chúc may mắn."], [1, "Thêm 1"], [1, "Thêm 2"], [1, "Thêm 3"], [1, "Thêm 4"]]);
    assert.equal(list[12].code, 355, "commands after a message keep their order");
    assert.equal(list[14].parameters[1], "Không");
    assert.deepEqual(fs.readFileSync(path.join(patchDir, "www/fonts/BeVietnam.ttf")), vietnameseTtf());
    assert.match(fs.readFileSync(path.join(patchDir, "www/fonts/gamefont.css"), "utf8"), /font-family: GameFont;\s+src: url\("BeVietnam\.ttf"\)/);
    assert.equal(fs.existsSync(path.join(patchDir, "www/data/Actors.json")), false, "files without translations are not shipped");
    const release = prepareRelease(project, null);
    assert.deepEqual(release.manifest.files.map(f => [f.path, Boolean(f.replace_sha256)]).sort(), [
      ["www/data/Items.json", true], ["www/data/Map001.json", true], ["www/data/System.json", true],
      ["www/fonts/BeVietnam.ttf", false], ["www/fonts/gamefont.css", true],
    ]);
    assert.deepEqual(fs.readdirSync(mvGame).sort(), ["Game.exe", "www"], "nothing is written into the game");
    assert.match(built.rollback, /Gỡ cài đặt/);
    assert.deepEqual(built.by_source, [], "nothing held back");

    // A row with a broken placeholder is left out (keeps the original text), not fatal.
    const { rowId, batchProjectTranslations } = require("../src/core/project-translation");
    const good = fs.readFileSync(file);
    const broken = readTranslations(file);
    const potion = broken.strings.find(row => row.key === "Potion");
    potion.value = "Thuốc \\C[2]";
    fs.writeFileSync(file, JSON.stringify(broken));
    const partial = await app.patchBuild({});
    assert.equal(partial.counts.invalid, 1);
    const items = partial.by_source.find(entry => entry.source === "www/data/Items.json");
    assert.equal(items.invalid.ids[0].id, rowId(potion));
    assert.match(items.invalid.ids[0].error, /\\C\[2\]/);
    assert.match(partial.next, /translation_batch/);
    const partialItems = JSON.parse(fs.readFileSync(path.join(partial.patch_dir, "www/data/Items.json"), "utf8"));
    assert.ok(JSON.stringify(partialItems).includes("\"Potion\""), "the invalid row keeps the original text");
    assert.ok(JSON.stringify(partialItems).includes("Hồi \\\\C[2]500"), "other rows of the file still ship");
    // Two shipping rows with the same id still abort: that is a broken file, not a bad row.
    const duplicated = readTranslations(file);
    duplicated.strings.push({ ...duplicated.strings.find(row => row.key === "Yes") });
    fs.writeFileSync(file, JSON.stringify(duplicated));
    await assert.rejects(app.patchBuild({}), /translation validation failed/);
    fs.writeFileSync(file, good);

    // Game data changed after translation: the old row is stale, never written over new text.
    const mapFile = path.join(mvGame, "www/data/Map001.json");
    const changed = JSON.parse(fs.readFileSync(mapFile, "utf8"));
    changed.events[1].pages[0].list[0].parameters[4] = "Old woman";
    fs.writeFileSync(mapFile, JSON.stringify(changed));
    const rebuilt = await app.patchBuild({});
    assert.deepEqual(rebuilt.engines[0].stale, ["www/data/Map001.json/events/1/pages/0/list/0/parameters/4"]);
    const staleEntry = rebuilt.by_source.find(entry => entry.source === "www/data/Map001.json");
    assert.equal(staleEntry.stale.count, 1);
    const fetched = batchProjectTranslations(project, { id: staleEntry.stale.ids[0], only: "all" });
    assert.equal(fetched.items[0].key, "Old man", "the reported id fetches the row with translation_batch {id}");
    assert.equal(rebuilt.counts.stale, 1);
    assert.equal(fs.existsSync(path.join(rebuilt.patch_dir, "www/fonts/gamefont.css")), false, "patch is rebuilt from scratch");
    assert.deepEqual(rebuilt.engines[0].game_fonts.fonts, [{ file: "www/fonts/mplus-1m-regular.woff", ok: null, note: "woff: cannot verify offline" }]);
    assert.match(rebuilt.engines[0].game_fonts.advice, /--font/);

    // ---- MZ: font goes through System.json advanced.mainFontFilename ----
    const mzGame = path.join(root, "mz-game");
    makeGame(mzGame, "MZ");
    fs.mkdirSync(path.join(root, "project-mz"));
    const mzProject = initProject(path.join(root, "project-mz"), mzGame, { exe: "Game.exe" });
    process.env.NA_HOOK_WORKDIR = mzProject.root;
    const mz = new App();
    assert.equal((await mz.projectExtract({ source: "data/Items.json" })).files, 1);
    fs.writeFileSync(path.join(mzProject.root, "vi.otf"), vietnameseTtf());
    const mzBuilt = await mz.patchBuild({ font: "vi.otf" });
    const system = JSON.parse(fs.readFileSync(path.join(mzBuilt.patch_dir, "data/System.json"), "utf8"));
    assert.equal(system.advanced.mainFontFilename, "vi.otf");
    assert.equal(system.gameTitle, "Hero Quest");
    assert.ok(fs.existsSync(path.join(mzBuilt.patch_dir, "fonts/vi.otf")));
    console.log("RPG Maker MV/MZ extraction, message re-flow, stale detection, font patch and release manifest passed");
  })().finally(() => {
    delete process.env.NA_HOOK_WORKDIR;
    fs.rmSync(root, { recursive: true, force: true });
  }).catch(error => { console.error(error); process.exitCode = 1; });
} catch (error) {
  fs.rmSync(root, { recursive: true, force: true });
  throw error;
}
