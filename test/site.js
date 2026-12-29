"use strict";
// Player website: progress grouping, the generated page, images.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { summarize } = require("../src/site/progress");
const { layoutFor } = require("../src/site/layouts");
const { buildSite, siteFiles } = require("../src/site/build");
const { colors, readConfig } = require("../src/site/content");
const { findImages, importImage } = require("../src/site/images");
const { initProject, readProject } = require("../src/core/project");

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-site-")));
const put = (file, data = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
const row = (file, locator, key, value = "", more) => ({ id: file + locator, key, value, source_ref: { path: file, locator }, ...more });
let count = 0;
function project(rows, files = {}, extra = {}) {
  const base = path.join(temp, "p" + ++count), game = path.join(base, "Some Game"), root = path.join(base, "work");
  fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(game, { recursive: true });
  for (const [name, data] of Object.entries(files)) put(path.join(game, name), data);
  initProject(root, game, {});
  put(path.join(root, "translations.json"), JSON.stringify({ metadata: { language: "vi" }, strings: rows }));
  for (const [name, data] of Object.entries(extra)) put(path.join(root, name), data);
  return readProject(root);
}
const mz = { "data/System.json": JSON.stringify({ gameTitle: "Hero Quest" }), "js/rmmz_core.js": "", "Game.exe": "MZ" };
const progress = (work, rows) => summarize(rows, layoutFor(work, rows));
const find = (result, section, name) => result.sections.find(item => item.id === section)?.items.find(item => item.name === name);

test("NIKKE: chapters, events and tables go where the hand-made page put them", () => {
  const nikke = (table, key, value, text = "Hello") => row("nikke-locale/download/" + table + ".lsc", table + ":" + key, text, value);
  const rows = [
    nikke("Locale_MainScenario", "d_main_35bf_01_s_1", "Chào"), nikke("Locale_MainScenario", "d_main_02_01_s_1", ""),
    nikke("Locale_MainScenario", "event_usphere_1", "Chào"), nikke("Locale_SubScenario", "event_ce001_1", ""),
    nikke("Locale_System", "a", "Chào"), nikke("Locale_System", "b", "", "<b>{0}</b> 12"), nikke("Locale_Event", "event_neverland_x", "Chào"),
    nikke("Locale_MainScenario", "m_main_1", "Chào"), nikke("Locale_MainScenario", "snowfall_1", ""), nikke("Locale_MainScenario", "zzz", ""),
    nikke("Locale_MainScenario", "event_brandnewthing_1", ""), nikke("Locale_System", "gone", "Chào", "Bye"),
  ];
  rows[rows.length - 1].source_missing = true;
  const result = progress(project(rows, { "nikke.exe": "MZ" }), rows);
  assert.deepEqual(result.total, { n: 10, d: 5 });
  assert.deepEqual(result.sections.map(item => [item.id, item.style]), [["story", "grid"], ["ui", "rows"], ["char", "rows"], ["event", "rows"]]);
  assert.deepEqual(result.sections[0].items.map(item => [item.name, item.n, item.d]), [["2", 1, 0], ["35", 1, 1]]);
  assert.deepEqual([find(result, "event", "UNBREAKABLE SPHERE").d, find(result, "ui", "Màn hình sự kiện").d, find(result, "char", "Tin nhắn").d], [1, 1, 1]);
  for (const name of ["SNOWFALL OASIS", "BRANDNEWTHING", "Các sự kiện hợp tác với game, anime khác"]) assert.ok(find(result, "event", name), name);
  assert.equal(result.sections[3].items[0].name, "UNBREAKABLE SPHERE", "events: most translated first");
  assert.ok(!find(result, "ui", "Kỹ năng"), "a group without text is not shown");
});
test("RPG Maker: maps carry their translated name, the database is split by kind", () => {
  const rows = [
    row("data/Map001.json", "/displayName", "Old Town", "Phố cổ"), row("data/Map001.json", "/events/1/pages/0/list/0#401x1", "Hi", "Chào"),
    row("data/Map002.json", "/events/1/pages/0/list/0#401x1", "Yo", ""), row("data/Skills.json", "/1/name", "Fire", "Lửa"),
    row("data/Items.json", "/1/name", "Potion", ""), row("data/System.json", "/terms/commands/0", "Fight", "Đánh"), row("data/CommonEvents.json", "/1/0", "Hey", ""),
  ];
  const result = progress(project(rows, mz), rows);
  assert.deepEqual(find(result, "ban-do", "Phố cổ"), { name: "Phố cổ", desc: "", n: 2, d: 2 });
  assert.ok(find(result, "ban-do", "Bản đồ 2") && find(result, "ban-do", "Sự kiện chung"));
  assert.ok(find(result, "nhan-vat", "Kỹ năng") && find(result, "vat-pham", "Vật phẩm") && find(result, "menu", "Menu và thông báo"));
});
test("Ren'Py: interface text is separate from the scripts", () => {
  const rows = [row("game/chapter_one.rpyc", "say@1", "Hi", "Chào"), row("game/screens.rpyc", "ui@1", "Save", "")];
  const result = progress(project(rows, { "renpy/x": "", "game/chapter_one.rpyc": "" }), rows);
  assert.ok(find(result, "loi-thoai", "chapter one") && find(result, "giao-dien", "Nút và menu"));
});
test("any other game: by source file, small ones merged", () => {
  const rows = [row("", "", "loose", "")];
  for (let i = 0; i < 60; i++) for (let n = 0; n <= i; n++) rows.push(row("text/file" + i + ".json", "/" + n, "word", "từ"));
  const { items } = progress(project(rows), rows).sections[0];
  assert.equal(items.length, 40);
  assert.equal(items[39].name, "Các phần nhỏ khác");
  assert.equal(items.reduce((sum, item) => sum + item.n, 0), rows.length);
});
test("website.groups.json decides the groups; the rest is counted", () => {
  const rows = [row("a/ch1.json", "/x", "One", "Một"), row("a/ch1.json", "/ui/1", "Two", ""), row("b/other.json", "/x", "Three", "")];
  const groups = { sections: [{ id: "truyen", title: "Truyện", items: [{ name: "Giao diện", match: [{ locator: "/ui/*" }] }, { name: "Chương 1", match: [{ source: "a/ch1.*" }] }] }] };
  const work = project(rows, {}, { "website.groups.json": "\ufeff" + JSON.stringify(groups) });
  const result = progress(work, rows);
  assert.deepEqual([find(result, "truyen", "Giao diện").n, find(result, "truyen", "Chương 1").n, result.unmatched, find(result, "khac", "Phần khác").n], [1, 1, 1, 1]);
  put(path.join(work.root, "website.groups.json"), JSON.stringify({ sections: [{ id: "Có dấu", title: "x", items: [] }] }));
  assert.throws(() => layoutFor(work, rows), /website\.groups\.json/);
});

const windows = process.platform === "win32";
const text = file => fs.readFileSync(file, "utf8");
const site = (work, name) => path.join(work.root, "website", name);
const load = work => { const window = {}; new Function("window", text(site(work, "config.js")) + text(site(work, "data.js")))(window); return window; };
// A 2x1 bitmap header followed by any size: enough for System.Drawing.
const bmp = (width, height) => { const stride = Math.ceil(width * 3 / 4) * 4, data = Buffer.alloc(54 + stride * height, 0x40); data.write("BM"); data.writeUInt32LE(data.length, 2); data.writeUInt32LE(0, 6); data.writeUInt32LE(54, 10); data.writeUInt32LE(40, 14); data.writeInt32LE(width, 18); data.writeInt32LE(height, 22); data.writeUInt16LE(1, 26); data.writeUInt16LE(24, 28); data.fill(0, 30, 54); return data; };
const sample = [row("data/Map001.json", "/displayName", "Old Town", "Phố </script><b>cổ</b>"), row("data/System.json", "/gameTitle", "Hero Quest", "")];

test("a new site has the game's name, its progress and nothing about this computer", () => {
  const work = project(sample, { ...mz, "data/System.json": JSON.stringify({ gameTitle: "Hero <Quest> & \"Co\"" }) });
  const result = buildSite(work, { auto: false, now: new Date(2026, 11, 30) });
  assert.deepEqual([result.created, result.backup, result.kept, result.progress.total], [true, null, [], { n: 2, d: 1 }]);
  assert.match(text(site(work, "index.html")), /<title>Hero &#60;Quest&#62; &#38; &#34;Co&#34; Việt hóa<\/title>/);
  const page = load(work);
  assert.deepEqual([page.CAU_HINH.ten, page.TIEN_DO.updated, page.TIEN_DO.sections[0].items[0].name], ["Hero <Quest> & \"Co\"", "30/12/2026", "Phố </script><b>cổ</b>"]);
  assert.deepEqual(siteFiles(work), [".gitignore", ".nojekyll", "README.md", "app.js", "config.js", "data.js", "index.html", "style.css"]);
  const secrets = [temp, temp.replaceAll("\\", "/"), temp.replaceAll("\\", "\\\\"), work.root, os.userInfo().username + "\\"];
  for (const name of siteFiles(work)) for (const secret of secrets) assert.ok(!text(site(work, name)).includes(secret), name + " holds " + secret);
  assert.ok(!text(site(work, "index.html")).includes("{{") && !text(site(work, "README.md")).includes("{{"));
});
test("building again updates the numbers and keeps the owner's changes", () => {
  const work = project(sample, mz);
  buildSite(work, { auto: false });
  const config = text(site(work, "config.js")).replace("Hero Quest", "Tên mới");
  fs.writeFileSync(site(work, "config.js"), config);
  fs.appendFileSync(site(work, "style.css"), "/* mine */");
  put(path.join(work.root, "translations.json"), JSON.stringify({ strings: [{ ...sample[0] }, { ...sample[1], value: "Anh hùng" }] }));
  const result = buildSite(work, { auto: false });
  assert.deepEqual([result.created, result.kept, result.progress.total.d], [false, ["style.css"], 2]);
  assert.equal(text(site(work, "config.js")), config);
  assert.ok(text(site(work, "style.css")).endsWith("/* mine */"));
  assert.match(text(site(work, "index.html")), /<title>Tên mới Việt hóa/);
});
test("a broken config.js stops the build before anything changes", () => {
  const work = project(sample, mz);
  buildSite(work, { auto: false });
  for (const broken of ["window.CAU_HINH = { ten: 'x' }", "window.CAU_HINH = {}", "", 'window.CAU_HINH = {"ten":"x","anh":{"bia":"../secret.png"}}']) {
    fs.writeFileSync(site(work, "config.js"), broken);
    const before = text(site(work, "data.js"));
    fs.writeFileSync(site(work, "data.js"), before);
    assert.throws(() => buildSite(work, { auto: false, now: new Date(2030, 1, 1) }), /website\/config\.js/, broken);
    assert.equal(text(site(work, "data.js")), before);
    assert.equal(text(site(work, "config.js")), broken);
  }
});
test("a hand-made site is only taken over on request, after a copy", () => {
  const work = project([row("nikke-locale/x", "Locale_System:a", "Hi", "Chào")], { "nikke.exe": "MZ" }, {
    "website/index.html": "old", "website/cap-nhat.mjs": "old", "website/anh/dau-trang.webp": "RIFF....WEBP", "website/.git/HEAD": "ref", "website/config.js": "window.CAU_HINH = {\n  repo: '',\n  linkTai: 'https://x/y',\n}" });
  assert.throws(() => buildSite(work, { auto: false }), /--adopt/);
  assert.equal(text(site(work, "index.html")), "old");
  const result = buildSite(work, { adopt: true });
  assert.equal(text(path.join(work.root, result.backup, "cap-nhat.mjs")), "old");
  assert.ok(!fs.existsSync(path.join(work.root, result.backup, ".git")) && fs.existsSync(site(work, ".git/HEAD")) && !fs.existsSync(site(work, "cap-nhat.mjs")));
  const config = readConfig(site(work, "config.js"));
  assert.deepEqual([config.ten, config.linkTai, config.anh.bia], ["NIKKE", "https://x/y", "dau-trang.webp"]);
  assert.match(config.canhBao[0].ten, /bị khóa/);
  assert.ok(siteFiles(work).includes("anh/dau-trang.webp"));
});
test("a project without text gets no site", () => {
  const work = project([], mz);
  assert.throws(() => buildSite(work), /no text/);
  assert.ok(!fs.existsSync(path.join(work.root, "website")));
});
test("white text stays readable on any accent colour", () => {
  assert.deepEqual([colors("#d5122b").accent, colors("#d5122b").deep], ["#d5122b", "#a20e21"]);
  const luminance = hex => { const [r, g, b] = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  for (const color of ["#ffff00", "#ffffff", "#00ff88", "nonsense", undefined]) assert.ok(1.05 / (luminance(colors(color).accent) + 0.05) >= 4.5, String(color));
});
test("pictures come from the game when it does not encrypt them", () => {
  const work = project(sample, { ...mz, "img/titles1/Castle.bmp": bmp(2400, 1200), "img/titles1/Lake.rpgmvp": "RPGMV", "img/titles2/Fake.png": "not a picture" });
  const found = findImages(work);
  assert.deepEqual(found.images.filter(item => item.slot === "bia"), [{ file: "website-images/titles1-Castle.bmp", slot: "bia", from: "img/titles1/Castle.bmp" }]);
  assert.equal(found.notes.filter(note => /encrypted/.test(note)).length, 2);
  assert.throws(() => importImage(work, "../Some Game/img/titles1/Castle.bmp", "bia", temp), /outside/);
  put(path.join(work.root, "note.png"), "hello, not a picture");
  assert.throws(() => importImage(work, "note.png", "bia", temp), /not a picture/);
  if (!windows) return;
  assert.equal(buildSite(work).images.bia, "bia.jpg");
  const jpg = fs.readFileSync(site(work, "anh/bia.jpg"));
  let at = 2; while (jpg[at + 1] < 0xc0 || jpg[at + 1] > 0xc2) at += 2 + jpg.readUInt16BE(at + 2);
  assert.deepEqual([jpg.readUInt16BE(at + 7), jpg.readUInt16BE(at + 5)], [1920, 960]);
  assert.throws(() => buildSite(work, { images: { nowhere: "website-images/titles1-Castle.bmp" } }), /unknown picture place/);
  assert.equal(buildSite(work, { images: { "ban-do": "website-images/titles1-Castle.bmp" } }).images["ban-do"], "ban-do.jpg");
});

(async () => {
  try {
    for (const [name, fn] of tests) { await fn(); passed++; console.log("ok - " + name); }
    console.log("Website: " + passed + " tests passed");
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
