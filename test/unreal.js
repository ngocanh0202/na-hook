"use strict";
// Unreal pipeline tests: .locres format, extract/import/build orchestration and
// the zero-file rule. Uses test/fixtures/fake-repak.js unless NA_HOOK_REPAK is set
// (point it at a real repak to run the same flow against real .pak files).
const fs = require("fs"), os = require("os"), path = require("path");
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }
const L = require("../src/engines/locres");

// ---- .locres format ----
const E = (ns, k, t, h) => ({ namespace: ns, key: k, text: t, sourceHash: h, nsHash: 7, keyHash: h + 1 });
const entries = [E("", "Start", "Start Game", 10), E("UI", "Dup", "Start Game", 11), E("UI", "Vi", "Tiếng Việt ✓", 12), E("UI", "Empty", "", 13)];
for (const v of [0, 1, 2, 3]) {
  const b = L.buildLocres({ version: v, entries });
  const r = L.parseLocres(b);
  const expect = entries.map((e) => (v >= 2 ? e : Object.assign({}, e, { nsHash: null, keyHash: null })));
  ok(r.version === v && JSON.stringify(r.entries) === JSON.stringify(expect) && L.buildLocres(r).equals(b), "locres v" + v + " (" + L.VERSION_NAMES[v] + "): round-trip, UTF-16 + empty strings, hashes kept");
  ok(v === 0 ? !b.subarray(0, 16).equals(L.MAGIC) : b.subarray(0, 16).equals(L.MAGIC) && b[16] === v, "locres v" + v + ": magic/version header");
}
{
  // Compact+ deduplicates identical strings in the string table with ref counts
  const b = L.buildLocres({ version: 2, entries });
  const off = Number(b.readBigInt64LE(17));
  ok(b.readInt32LE(off) === 3, "locres v2: string table deduplicated (4 entries, 3 strings)");
  const bad = Buffer.concat([L.MAGIC, Buffer.from([9])]);
  let threw = false; try { L.parseLocres(bad); } catch (e) { threw = /unsupported/.test(e.message); } ok(threw, "locres: unknown version rejected");
}

// ---- pipeline ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), "nahook ue "));
const game = path.join(root, "My UE Game");
const work = path.join(root, "work");
process.env.NA_HOOK_WORKDIR = work;
const real = !!process.env.NA_HOOK_REPAK;
if (!real) process.env.NA_HOOK_REPAK = path.join(__dirname, "fixtures", "fake-repak.js");
const paks = path.join(game, "MyGame", "Content", "Paks");
fs.mkdirSync(paks, { recursive: true }); fs.mkdirSync(path.join(game, "MyGame", "Binaries", "Win64"), { recursive: true });
const files = {
  "MyGame/Content/Localization/Game/en/Game.locres": L.buildLocres({ version: 3, entries: [E("", "Start", "Start Game", 1), E("UI", "Score", "Score: {0}", 2), E("UI", "Quit", "Quit", 3)] }),
  "MyGame/Content/Localization/Game/de/Game.locres": L.buildLocres({ version: 3, entries: [E("", "Start", "Spiel starten", 1)] }),
  "Engine/Content/Localization/Engine/en/Engine.locres": L.buildLocres({ version: 2, entries: [E("Core", "Yes", "Yes", 4)] }),
  "MyGame/Content/Maps/Level.umap": Buffer.from("x"),
};
const pakFile = path.join(paks, "MyGame-WindowsNoEditor.pak");
if (real) {
  const src = path.join(root, "src");
  for (const [rel, b] of Object.entries(files)) { const f = path.join(src, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); }
  require("child_process").execFileSync(process.env.NA_HOOK_REPAK, ["pack", src, pakFile, "--version", "V11", "-q"]);
} else {
  fs.writeFileSync(pakFile, JSON.stringify({ version: "V11", files: Object.fromEntries(Object.entries(files).map(([k, b]) => [k, b.toString("base64")])) }));
}
const before = fs.readdirSync(game, { recursive: true }).sort().join("|");

const { App } = require("../src/cli/cli");
const quiet = (fn) => { const o = console.log; console.log = () => {}; try { return fn(); } finally { console.log = o; } };
const app = new App(game);
const unreal = require("../src/engines/unreal");
ok(unreal.paksDir(game) === paks, "unreal: Paks folder located");
const ex = quiet(() => app.unrealExtract({}));
ok(ex.version === "V11" && ex.cultures.en === 4 && ex.cultures.de === 1, "unreal_extract: pak version + cultures counted (" + (real ? "real repak" : "fake repak") + ")");
quiet(() => app.unrealImport({ culture: "en" }));
const tr = JSON.parse(fs.readFileSync(path.join(work, "translations.json"), "utf8"));
ok(tr.strings.length === 4 && tr.strings.some((s) => s.key === "Score: {0}" && s.source_fn === "locres:Game/UI/Score"), "unreal_import: en texts with namespace/key context");
quiet(() => app.translationApply({ file: "translations.json", entries: [{ key: "Start Game", value: "Bắt đầu trò chơi" }, { key: "Score: {0}", value: "Điểm: {0}" }, { key: "Yes", value: "Có" }] }));
const br = quiet(() => app.unrealBuild({ culture: "en" }));
ok(br.translated === 3 && br.total === 4 && fs.existsSync(br.pakPath) && br.pakPath.startsWith(work), "unreal_build: patch pak in the work dir");
const out = L.readLocres(path.join(work, "unreal", "build", "root", "MyGame", "Content", "Localization", "Game", "en", "Game.locres"));
ok(out.version === 3 && out.entries.map((e) => e.text).join("|") === "Bắt đầu trò chơi|Điểm: {0}|Quit" && out.entries[1].sourceHash === 2, "unreal_build: translated .locres keeps version, keys and hashes");
let e = null; try { quiet(() => app.unrealBuild({ culture: "fr" })); } catch (x) { e = x; }
ok(e && /no \.locres for culture 'fr'.*cultures: .*en/.test(e.message), "unreal_build: unknown culture explained");
ok(fs.readdirSync(game, { recursive: true }).sort().join("|") === before, "zero-file: the game folder is unchanged after the whole Unreal pipeline");
fs.rmSync(root, { recursive: true, force: true });
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
