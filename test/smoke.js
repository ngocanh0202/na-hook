"use strict";
// Unit + smoke tests for na-hook. Run with:  npm test
const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

// ---- autocomplete ----------------------------------------------------
const a = require("../src/autocomplete");
ok(a.complete("/sc").join() === "/scan", "autocomplete: /sc -> /scan");
ok(a.complete("/h").includes("/hook") && a.complete("/h").includes("/help"), "autocomplete: /h -> hook + help");
ok(a.complete("/prof").join() === "/profile", "autocomplete: /prof -> /profile");
ok(a.complete("/hook l").join() === "/hook lua", "autocomplete: /hook l -> /hook lua (arg)");
ok(a.hintFor("/") === "Tab = complete   /help = all commands", "hint: bare / shows menu hint");
ok(a.hintFor("/zzz") === "no matching command", "hint: no match");

// ---- pe --------------------------------------------------------------
const pe = require("../src/pe");
function makePe(bits) {
  const b = Buffer.alloc(0x200); b.write("MZ", 0);
  const lf = 0x80; b.writeUInt32LE(lf, 0x3C); b.write("PE\0\0", lf);
  const o = lf + 4; b.writeUInt16LE(bits === 64 ? 0x8664 : 0x14c, o);
  b.writeUInt16LE(2, o + 2); b.writeUInt16LE(240, o + 16);
  const op = o + 20; b.writeUInt16LE(bits === 64 ? 0x20b : 0x10b, op);
  b.writeUInt16LE(2, bits === 64 ? op + 0x5c : op + 0x2c);
  return b;
}
const tmppe = fs.mkdtempSync(path.join(os.tmpdir(), "nafr-pe-"));
fs.writeFileSync(path.join(tmppe, "a.exe"), makePe(64));
ok(pe.readPeInfo(path.join(tmppe, "a.exe")).bits === 64, "pe: detect x64");
fs.writeFileSync(path.join(tmppe, "b.exe"), makePe(32));
ok(pe.readPeInfo(path.join(tmppe, "b.exe")).bits === 32, "pe: detect x86");
const sfile = path.join(tmppe, "s.bin");
fs.writeFileSync(sfile, Buffer.concat([Buffer.from("HelloTimekeeper"), Buffer.alloc(3), Buffer.from("short")]));
ok(pe.fileStrings(sfile, 5).includes("HelloTimekeeper"), "pe: extract ascii string");

// ---- detect ----------------------------------------------------------
const det = require("../src/detect");
const gdir = fs.mkdtempSync(path.join(os.tmpdir(), "nafr-game-"));
fs.mkdirSync(path.join(gdir, "MonoBleedingEdge"));
fs.writeFileSync(path.join(gdir, "game.exe"), makePe(64));
fs.writeFileSync(path.join(gdir, "UnityPlayer.dll"), "x");
fs.writeFileSync(path.join(gdir, "lua53.dll"), "x");
const r = det.detect(gdir);
ok(r.engines.includes("Unity"), "detect: Unity engine");
ok(r.runtimes.includes("Lua"), "detect: Lua runtime");
ok(r.arch === 64, "detect: arch x64 from main exe");

// ---- CLI end-to-end (batch / piped) ----------------------------------
const cli = path.join(__dirname, "..", "bin", "na-hook.js");
let out = "";
try {
  out = execFileSync(process.execPath, [cli, "run", gdir], { input: "/info\n/files\n/quit\n", encoding: "utf8", timeout: 30000 });
} catch (e) { out = (e.stdout || "") + (e.stderr || ""); }
ok(/Engine\s*:\s*Unity/.test(out), "cli: /info reports Unity engine");
ok(/bye\./.test(out), "cli: clean exit (bye.)");

// ---- one-shot profile (for AI) ------------------------------------
let profOut = "";
try {
  profOut = execFileSync(process.execPath, [cli, "profile", gdir, "--json"], { encoding: "utf8", timeout: 30000 });
} catch (e) { profOut = (e.stdout || "") + (e.stderr || ""); }
let prof = null;
try { prof = JSON.parse(profOut); } catch (e) {}
ok(!!prof, "profile: one-shot --json emits valid JSON");
ok(!!prof && Array.isArray(prof.engines) && prof.engines.includes("Unity"), "profile: engines includes Unity");
ok(!!prof && Array.isArray(prof.advice) && prof.advice.length > 0, "profile: advice non-empty");

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
