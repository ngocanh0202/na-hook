"use strict";
// Tests for src/core/translate.js — Task 1: Translation I/O Module
const fs = require("fs"), os = require("os"), path = require("path");
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

const { TranslateModule } = require("../src/core/translate");
ok(typeof TranslateModule === "function", "export: TranslateModule is a constructor");
const t = new TranslateModule();
ok(typeof t.createMap === "function", "api: createMap is function");
ok(typeof t.loadMap === "function", "api: loadMap is function");
ok(typeof t.exportJSON === "function", "api: exportJSON is function");
ok(typeof t.exportCSV === "function", "api: exportCSV is function");
ok(typeof t.exportPO === "function", "api: exportPO is function");
ok(typeof t.importJSON === "function", "api: importJSON is function");
ok(typeof t.validate === "function", "api: validate is function");
ok(typeof t.preserveTags === "function", "api: preserveTags is function");

// ---- createMap / loadMap ----
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), "nafr-t1-"));
const result = t.createMap(tmpdir);
ok(result.path && fs.existsSync(result.path), "createMap: creates file at returned path");
ok(Array.isArray(result.map.strings), "createMap: map has strings array");
ok(result.map.metadata && result.map.metadata.tool === "na-hook", "createMap: metadata.tool = na-hook");

const loaded = t.loadMap(result.path);
ok(Array.isArray(loaded) && loaded.length === 0, "loadMap: empty map returns []");

// loadMap throws on missing file
let threw = false;
try { t.loadMap(path.join(tmpdir, "nonexistent.json")); } catch (e) { threw = true; }
ok(threw, "loadMap: throws on missing file");

// ---- preserveTags ----
const pt1 = t.preserveTags("Hello {0}, your score is %d points\\n");
ok(Array.isArray(pt1.tags), "preserveTags: returns tags array");
ok(pt1.tags.includes("{0}"), "preserveTags: detects {0} placeholder");
ok(pt1.tags.includes("%d"), "preserveTags: detects %d printf placeholder");
ok(pt1.tags.includes("\\n"), "preserveTags: detects \\n escape");

const pt2 = t.preserveTags("[color=red]Warning![/color] <size=24>Big!</size>");
ok(pt2.tags.includes("[color=red]"), "preserveTags: detects [color=...] tag");
ok(pt2.tags.includes("<size=24>"), "preserveTags: detects <size=...> tag");

const pt3 = t.preserveTags("Plain text no tags here");
ok(Array.isArray(pt3.tags) && pt3.tags.length === 0, "preserveTags: plain text has no tags");

// ---- exportJSON ----
const captures = [
  ["2026-01-01T00:00:00Z", "lua_tolstring", "Hello {0}"],
  ["2026-01-01T00:00:01Z", "mono_string_new", "Hello {0}"], // duplicate
  ["2026-01-01T00:00:02Z", "draw_text", "Score: %d"],
];
const jsonOut = path.join(tmpdir, "out.json");
t.exportJSON(captures, jsonOut);
ok(fs.existsSync(jsonOut), "exportJSON: creates output file");
const jData = JSON.parse(fs.readFileSync(jsonOut, "utf8"));
ok(jData.strings.length === 2, "exportJSON: deduplicates (3 captures -> 2 unique)");
ok(jData.strings[0].tags && jData.strings[0].tags.includes("{0}"), "exportJSON: preserves tags in export");

// ---- exportCSV ----
const csvOut = path.join(tmpdir, "out.csv");
t.exportCSV(captures, csvOut);
ok(fs.existsSync(csvOut), "exportCSV: creates output file");
const csvLines = fs.readFileSync(csvOut, "utf8").trim().split("\n");
ok(csvLines.length === 3, "exportCSV: header + 2 data rows");
ok(csvLines[0].includes("key") && csvLines[0].includes("source_function"), "exportCSV: has correct headers");

// ---- exportPO ----
const poOut = path.join(tmpdir, "out.po");
t.exportPO(captures, poOut, "vi", "na-hook-project");
ok(fs.existsSync(poOut), "exportPO: creates output file");
const poContent = fs.readFileSync(poOut, "utf8");
ok(poContent.includes("Language: vi"), "exportPO: sets Language header");
ok(poContent.includes("X-Generator: na-hook"), "exportPO: sets X-Generator header");
ok(poContent.includes("msgid \"Hello {0}\""), "exportPO: includes msgid with tags preserved");

// ---- importJSON ----
const impJson = path.join(tmpdir, "import.json");
fs.writeFileSync(impJson, JSON.stringify({
  metadata: { tool: "na-hook", created: new Date().toISOString(), language: "vi", format_version: "1.0" },
  strings: [
    { key: "Hello {0}", value: "Xin chào {0}", tags: ["{0}"], source_fn: "lua_tolstring" },
    { key: "Score: %d", value: "", tags: ["%d"], source_fn: "draw_text" } // empty value should be skipped
  ]
}));
const imported = t.importJSON(impJson);
ok(imported.length === 1, "importJSON: only returns non-empty translations");
ok(imported[0].key === "Hello {0}" && imported[0].value === "Xin chào {0}", "importJSON: correct key/value pair");

// ---- validate ----
const goodMap = [
  { key: "Hello", value: "Xin chào", tags: [] },
  { key: "Score: %d", value: "Điểm: %d", tags: ["%d"] }
];
const vGood = t.validate(goodMap);
ok(vGood.valid === true, "validate: valid map returns true");
ok(Array.isArray(vGood.errors) && vGood.errors.length === 0, "validate: no errors on valid map");

const badMap = [
  { key: "", value: "empty key", tags: [] },
  { key: "Hello", value: "", tags: [] },
  { key: "Hello", value: "Duplicate", tags: [] }
];
const vBad = t.validate(badMap);
ok(vBad.valid === false, "validate: invalid map returns false");
ok(vBad.errors.length > 0, "validate: reports errors");

const warnMap = [
  { key: "Hi", value: "This is an extremely long translated string that will definitely overflow any reasonable UI bounds in the game display area", tags: [] }
];
const vWarn = t.validate(warnMap);
ok(vWarn.warnings.length > 0, "validate: warns on potential overflow");

// ---- cleanup ----
fs.rmSync(tmpdir, { recursive: true });

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
