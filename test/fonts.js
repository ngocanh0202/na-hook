"use strict";
const fs = require("fs");
const fonts = require("../src/core/fonts");
let passed = 0, failed = 0;
function ok(c, m) { if (c) { passed++; console.log("  ok   " + m); } else { failed++; console.log("  FAIL " + m); } }
const all = fonts.VI_CHARS.map(c => c.codePointAt(0));
ok(fonts.coverageFromCodepoints(all).covered === fonts.VI_CHARS.length, "coverageFromCodepoints: full set -> fully covered");
const miss = fonts.coverageFromCodepoints(all.slice(0, -5));
ok(miss.covered === fonts.VI_CHARS.length - 5 && miss.missing.length === 5, "coverageFromCodepoints: missing letters counted");
const cl = fonts.classifyPackedFonts([{ source: "F:dyn", kind: "dynamic", os_font: "Arial" }, { source: "F:tmp", kind: "tmp", codepoints: all }, { source: "F:tmp0", kind: "tmp", codepoints: [] }]);
ok(cl.find(r => r.kind === "dynamic").verifiable === false && cl.find(r => r.source === "F:tmp").ok === true, "classifyPackedFonts: dynamic unverifiable, full TMP ok");
ok(cl.find(r => r.source === "F:tmp0").verifiable === false, "classifyPackedFonts: empty TMP table unverifiable");
const sys = ["segoeui.ttf", "arial.ttf", "times.ttf", "tahoma.ttf"].map(f => "C:/Windows/Fonts/" + f).find(p => fs.existsSync(p));
if (sys) {
  const buf = fs.readFileSync(sys);
  ok(fonts.coverageFromTtf(buf).covered > 0, "coverageFromTtf: system font has Vietnamese glyphs");
  const tmp = require("path").join(require("os").tmpdir(), "nahook-font-test.ttf"); fs.writeFileSync(tmp, buf);
  const r = fonts.classifyPackedFonts([{ source: "F:emb", kind: "embedded", ttf_file: tmp }])[0];
  ok(r.verifiable === true && r.covered > 0 && !fs.existsSync(tmp), "classifyPackedFonts: embedded read + temp unlinked");
} else console.log("  skip coverageFromTtf (no system font)");
const none = fonts.checkPackedFonts(require("os").tmpdir() + "/nahook-no-such-game", {});
ok(Array.isArray(none) && Array.isArray(none.notes), "checkPackedFonts: returns array (+ .notes) without throwing");
console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
