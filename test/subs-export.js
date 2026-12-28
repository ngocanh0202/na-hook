"use strict";
// Subtitle export for ScreenTrans (#38): text cleaning, the file format, row selection, the CLI.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { cleanText, paragraphs } = require("../src/release/subs-text");
const { exportSubs, gameInfo } = require("../src/release/subs-export");
const { initProject, readProject } = require("../src/core/project");
const { migrateStore } = require("../src/core/translation-store");
const { readTranslations } = require("../src/core/project-translation");
const { version } = require("../package.json");

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok - " + name); };
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-subs-")));
const put = (file, data = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
const clean = (cases, engine) => { for (const [input, expected] of cases) assert.equal(cleanText(input, engine), expected, JSON.stringify(input)); };

test("BBCode and rich text go away", () => clean([
  ["[b]Run[/b] [color=#ff0000]now[/color]", "Run now"],
  ["[wave amp=50.0 freq=5]Hi[/wave][url=http://x]link[/url]", "Hilink"],
  ["Look [img]res://icon.png[/img]here", "Look here"],
  ["<color=#00AEFF>Deals <b>5</b></color> <size=20>big</size>", "Deals 5 big"],
  ["the <word_group=10025>final</word_group> ATK", "the final ATK"],
  ["<Rich.Gold>Gold</> and <img id=\"a\"/><#fff>white", "Gold and white"],
]));
test("words in brackets that the player reads stay", () => clean([
  ["[Stop.]", "[Stop.]"], ["use [it].", "use [it]."], ["[x = 5]", "[x = 5]"], ["<Quest Complete>", "<Quest Complete>"], ["I <3 you, a < b", "I <3 you, a < b"],
]));
test("line breaks and tabs become real; placeholders stay", () => {
  clean([
    ["One\\nTwo\\r\\nThree<br/>Four<br>Five\r\nSix", "One\nTwo\nThree\nFour\nFive\nSix"],
    ["A\\tB\tC", "A B C"],
    [" One. \n \n\n\nTwo. ", "One.\n\nTwo."],
    ["{0} {1:N0} {name} {AccountData.NickName} %d %s %5.2f%%", "{0} {1:N0} {name} {AccountData.NickName} %d %s %5.2f%%"],
  ]);
  assert.equal(paragraphs(cleanText("One.\\n\\nTwo.\nstill two")), 2);
});
test("RPG Maker codes: effects go, values become placeholders", () => clean([
  ["\\C[2]Hello\\C[0], \\n[1]!\\.\\| \\I[5]Potion x\\V[3]\\G\nnext", "Hello, {N1}! Potion x{V3}{G}\nnext"],
  ["%1 takes %2 damage!", "{1} takes {2} damage!"],
], "rpgmaker"));
test("Ren'Py tags go, interpolations become placeholders", () => clean([
  ["{i}Hi{/i} [player.name!t]{w=0.5}, {color=#f00}[[ok]{/color}{p}bye", "Hi {player.name}, [ok]\nbye"],
], "renpy"));

let count = 0;
function project(strings, { files = {}, exe, metadata } = {}) {
  const base = path.join(temp, "p" + ++count), game = path.join(base, "Some Game"), root = path.join(base, "work");
  fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(game, { recursive: true });
  for (const [name, data] of Object.entries(files)) put(path.join(game, name), data);
  initProject(root, game, { exe });
  put(path.join(root, "translations.json"), JSON.stringify({ metadata: { language: "vi", ...metadata }, strings }));
  return readProject(root);
}
const row = (id, key, value, more) => ({ id, key, value, ...more });
const load = result => { const text = fs.readFileSync(result.file, "utf8"); assert.notEqual(text.charCodeAt(0), 0xfeff); return JSON.parse(text); };
const str = text => { const size = Buffer.alloc(4); size.writeUInt32LE(text.length); return Buffer.concat([size, Buffer.from(text)]); };
const unity = { "nikke.exe": "MZ", "nikke_Data/app.info": "studio\nIdle: Quest?\n", "nikke_Data/globalgamemanagers": Buffer.concat([Buffer.from("junk 9.9.9 "), str("154.8.6"), str("2021.3.56f2")]) };

test("the file has the agreed format, also from a multipart store", () => {
  const files = { "Quest.exe": "MZ", "Quest_Data/app.info": unity["nikke_Data/app.info"], "Quest_Data/globalgamemanagers": unity["nikke_Data/globalgamemanagers"] };
  const work = project([row("a", "<b>Go.</b>\\n\\nRun {0}.", "<b>Đi.</b>\\n\\nChạy {0}."), row("b", "Later", "")], { files, exe: "Quest.exe" });
  const expected = { format: "screentrans-subtitles", version: 1, game: { title: "Idle: Quest?", exe: "quest.exe", version: "154.8.6" },
    source_lang: "en", target_lang: "vi", generator: "na-hook " + version, entries: [{ en: "Go.\n\nRun {0}.", vi: "Đi.\n\nChạy {0}." }] };
  const result = exportSubs(work);
  assert.equal(result.file, path.join(work.root, "release", "Idle Quest.screentrans.json"));
  assert.deepEqual(load(result), expected);
  assert.deepEqual([result.entries, result.untranslated, result.warnings, result.size_bytes], [1, 1, [], fs.statSync(result.file).size]);
  migrateStore(work, path.join(work.root, "translations.json"), readTranslations);
  assert.deepEqual(load(exportSubs(work)), expected);
});
test("NIKKE is recognised without a chosen executable", () => {
  const info = gameInfo(project([], { files: unity }));
  assert.deepEqual([info.title, info.exe, info.version], ["NIKKE", "nikke.exe", "154.8.6"]);
});
test("an uncertain version is left out with a warning; the exe version counts only for unknown engines", () => {
  const words = [0, 2, 0, 3].flatMap(value => [value & 255, value >> 8]);   // minor, major, revision, build: 2.0.3.0
  const exe = Buffer.concat([Buffer.from("MZ..VS_VERSION_INFO".slice(0, 4)), Buffer.from("VS_VERSION_INFO", "utf16le"), Buffer.alloc(4), Buffer.from([0xbd, 4, 0xef, 0xfe, 0, 0, 1, 0, ...words])]);
  assert.equal(gameInfo(project([], { files: { "Game.exe": exe }, exe: "Game.exe" })).version, "2.0.3");
  const work = project([row("a", "Hello", "Chào")], { files: { "Game.exe": exe, "Game_Data/globalgamemanagers": Buffer.concat([str("1.2"), str("3.4")]) }, exe: "Game.exe" });
  const result = exportSubs(work);
  assert.deepEqual(load(result).game, { title: "Some Game", exe: "game.exe" });
  assert.match(result.warnings.join(), /game version unknown/);
  assert.deepEqual(load(exportSubs(work, { title: " My Game ", gameVersion: "7" })).game, { title: "My Game", exe: "game.exe", version: "7" });
});
test("rows: held ones are counted, different markup does not matter, equal texts are merged", () => {
  const approved = { review: { state: "approved" } };
  const work = project([
    row("1", "Yes", "Vâng"), row("2", "<b>Yes</b>", "Có"), row("3", "Yes", "Có"),
    row("4", "No", "Không"), row("5", "No", "Không"), row("6", "No", "Đừng", approved),
    row("7", "A\n\nB", "A B"), row("8", "Pay {0}", "Trả"), row("9", "Old", "Cũ", { status: "needs_review" }),
    row("10", "Gone", "Mất", { source_missing: true }), row("11", "Fix", "Sửa", { review: { state: "changes_requested" } }), row("12", "<b></b>", "<b></b>"),
  ]);
  const result = exportSubs(work);
  assert.deepEqual(load(result).entries, [{ en: "Yes", vi: "Có" }, { en: "No", vi: "Không" }, { en: "A\n\nB", vi: "A B" }].map(item => item.en === "No" ? { en: "No", vi: "Đừng" } : item));
  assert.deepEqual(Object.fromEntries(Object.entries(result.held).map(([reason, item]) => [reason, item.ids])),
    { invalid: ["8"], needs_review: ["9"], source_missing: ["10"], changes_requested: ["11"] });
  assert.deepEqual([result.markup_only, result.several_translations.count, result.paragraph_mismatch], [1, 2, { count: 1, ids: ["7"] }]);
  assert.match(result.warnings.join(), /paragraphs/);
  assert.deepEqual(load(exportSubs(work, { approvedOnly: true })).entries, [{ en: "No", vi: "Đừng" }]);
});
test("nothing to export writes nothing", () => {
  const work = project([row("a", "Hello", "Chào")]);
  assert.throws(() => exportSubs(work, { approvedOnly: true }), /no translated row can be exported \(approved rows only\)/);
  assert.equal(fs.existsSync(path.join(work.root, "release")), false);
});
test("the game folder and other files are never written", () => {
  const work = project([row("a", "Hello", "Chào")]), translations = path.join(work.root, "translations.json"), before = fs.readFileSync(translations);
  assert.throws(() => exportSubs(work, { out: path.join(work.game_root, "new", "x.json") }), /game folder/);
  assert.throws(() => exportSubs(work, { out: translations }), /not a ScreenTrans subtitle file/);
  assert.deepEqual(fs.readFileSync(translations), before);
});
test("CLI: na-hook subs export", () => {
  const work = project([row("a", "Hello", "Chào", { review: { state: "approved" } }), row("b", "Bye", "Tạm biệt")]);
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, "../bin/na-hook.js"), "subs", ...args], { cwd: temp, encoding: "utf8" });
  const done = run("export", "--project", work.root, "--out", "cli.json", "--approved-only", "--game-version", "1.5");
  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(done.stdout);
  assert.equal(result.file, path.join(temp, "cli.json"));
  assert.deepEqual([load(result).entries.length, load(result).game.version], [1, "1.5"]);
  assert.notEqual(run("export", "extra", "--project", work.root).status, 0);
  assert.match(run("--help").stdout, /na-hook subs export/);
});

fs.rmSync(temp, { recursive: true, force: true });
console.log("\n" + passed + " passed");
