"use strict";
// Cross-checks the C++ template matcher of the native runtime
// (src/runtime/native/template_match.inc) against the JS one (src/core/template-match.js).
// Needs a native C++ compiler (g++ / clang++); skipped when none is found.
const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync, spawnSync } = require("child_process");
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

const cxx = ["g++", "clang++"].find((c) => spawnSync(c, ["--version"], { stdio: "ignore", shell: false }).status === 0);
if (!cxx) { console.log("  skip proxy-cpp: no g++/clang++ on PATH\n\n0 passed, 0 failed"); process.exit(0); }

const tm = require("../src/core/template-match");
const MATCHER_CPP_PATH = require("path").join(require("../src/runtime/native-gen").NATIVE_DIR, "template_match.inc");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nahook-cpp-"));
fs.writeFileSync(path.join(dir, "harness.cpp"), `#include <string>
#include <vector>
#include <map>
#include <algorithm>
#include <cstring>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include "${MATCHER_CPP_PATH.replace(/\\/g, "/")}"
int main(int, char** argv) {
  std::ifstream tf(argv[1]); std::string line;
  while (std::getline(tf, line)) { size_t t = line.find('\\t'); if (t != std::string::npos) tplAdd(line.substr(0, t), line.substr(t + 1)); }
  tplFinalize();
  std::ifstream inf(argv[2]);
  while (std::getline(inf, line)) { std::string out; std::cout << (tplTranslate(line, out) ? out : std::string("<null>")) << "\\n"; }
}
`);
const exe = path.join(dir, "harness" + (process.platform === "win32" ? ".exe" : ""));
const build = spawnSync(cxx, ["-std=c++11", "-O1", "-Wall", "-o", exe, path.join(dir, "harness.cpp")], { encoding: "utf8" });
ok(build.status === 0, "C++ matcher compiles with " + cxx + (build.status ? ": " + build.stderr.slice(0, 400) : ""));
if (build.status === 0) {
  // deterministic pseudo-random corpus
  let seed = 4242; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = (a) => a[rnd(a.length)];
  const toks = ["%d", "%s", "%i", "%u", "%x", "%f", "%.2f", "%c", "%1$s", "%2$d", "%%", "{0}", "{1}", "{name}", "{0:N0}", "%5.1f", "%lld"];
  const lits = ["Score: ", "Gold ", "x", "Lv.", "(", ") ", "Bạn có ", ": ", "-", " joined ", "%", "Điểm ", " ", "€", "日本", "{", "}"];
  const map = { "Score: %d": "Điểm: %d", "{0} joined {1}": "{0} đã vào {1}", "%2$s gives %1$d gold": "%2$s tặng %1$d vàng",
    "Progress: %d%%": "Tiến độ: %d%%", "%s%s": "[%s|%s]", "Price %.2f€": "Giá %.2f€", "Hex %x": "Hex %x", "%c-%c": "%c+%c",
    "{name} has {0} hp": "{name} còn {0} máu", "Missing %s": "Thiếu {0}", "Plain": "Thường" };
  for (let i = 0; i < 150; i++) { let k = ""; for (let j = 0, n = 1 + rnd(4); j < n; j++) { k += pick(lits); if (rnd(3)) k += pick(toks); } map[k] = "VI<" + k + ">"; }
  const vals = ["120", "-5", "+7", "3.14", "1e5", ".5", "ff", "Alice", "Team 2", "Bắt đầu", "日本語", "x", "%", "", "0", "12ab", " "];
  const inputs = ["Score: 120", "Score: abc", "Alice joined Team 2", "Bob gives 50 gold", "Progress: 40%", "Price 3.50€", "Hex ff", "a-b", "Bob has 30 hp", "Missing key", "Plain"];
  const keys = Object.keys(map);
  for (let i = 0; i < 4000; i++) {
    let s = pick(keys).replace(/%(?:[0-9]+\$)?[-+0#]*[0-9]*(?:\.[0-9]+)?[a-zA-Z]+|\{[^}]*\}/g, () => pick(vals)).replace(/%%/g, "%");
    if (rnd(5) === 0) s = s.slice(0, rnd(s.length + 1));
    if (!/[\r\n]/.test(s)) inputs.push(s);
  }
  fs.writeFileSync(path.join(dir, "t.tsv"), Object.entries(map).map(([k, v]) => k + "\t" + v).join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "in.txt"), inputs.join("\n") + "\n");
  const cpp = execFileSync(exe, [path.join(dir, "t.tsv"), path.join(dir, "in.txt")], { encoding: "utf8", maxBuffer: 1e8 }).split(/\r?\n/);   // Windows text-mode stdout writes CRLF
  const L = tm.compileTemplates(map);
  let agree = 0, translated = 0; const dis = [];
  inputs.forEach((s, i) => { const js = tm.matchTemplate(L, s); if (js !== null) translated++; const j = js === null ? "<null>" : js; if (j === cpp[i]) agree++; else dis.push([s, j, cpp[i]]); });
  ok(translated > 1000, "corpus exercises templates (" + translated + "/" + inputs.length + " translated)");
  ok(agree === inputs.length, "C++ and JS matchers agree on all " + inputs.length + " inputs" + (dis.length ? " — first diff: " + JSON.stringify(dis[0]) : ""));
}
const uiFixture = path.join(__dirname, "fixtures", "ui-translation-lookup.cpp");
const uiExe = path.join(dir, "ui-lookup" + (process.platform === "win32" ? ".exe" : ""));
const uiBuild = spawnSync(cxx, ["-std=c++11", "-Wall", "-I", path.dirname(MATCHER_CPP_PATH), "-o", uiExe, uiFixture], { encoding: "utf8" });
ok(uiBuild.status === 0, "Unity UI lookup fixture compiles" + (uiBuild.status ? ": " + uiBuild.stderr.slice(0, 400) : ""));
if (uiBuild.status === 0) {
  const uiResult = spawnSync(uiExe, [], { encoding: "utf8" });
  ok(uiResult.status === 0, "Unity exact lookup handles captured variants and rejects ambiguous keys" + (uiResult.stderr ? ": " + uiResult.stderr : ""));
}

// Full native runtime build (launcher + DLL + MinHook) when a MinGW-w64 cross/native compiler exists.
const nativeGen = require("../src/runtime/native-gen");
for (const [bits, tri] of [[64, "x86_64-w64-mingw32"], [32, "i686-w64-mingw32"]]) {
  if (spawnSync(tri + "-g++", ["--version"], { stdio: "ignore" }).status !== 0) { console.log("  skip native build " + bits + "-bit: no " + tri + "-g++"); continue; }
  const out = path.join(dir, "native" + bits);
  nativeGen.generate({ outDir: out, gameExe: "C:\\Games\\X\\Game.exe", bits });
  const mh = ["src/buffer.c", "src/hook.c", "src/trampoline.c", "src/hde/hde32.c", "src/hde/hde64.c"].map((f) => path.join("minhook", f));
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: out, encoding: "utf8" });
  const c1 = run(tri + "-gcc", ["-O2", "-c", "-Iminhook/include"].concat(mh));
  const c2 = run(tri + "-g++", ["-std=c++11", "-O2", "-Wall", "-Wextra", "-shared", "-static", "-Iminhook/include", "-o", "nahook_rt.dll", "nahook_rt.cpp", "buffer.o", "hook.o", "trampoline.o", "hde32.o", "hde64.o"]);
  const c3 = run(tri + "-g++", ["-std=c++11", "-O2", "-Wall", "-municode", "-static", "-o", "nahook_launch.exe", "nahook_launch.cpp"]);
  const warn = (c2.stderr + c3.stderr).split("\n").filter((l) => /warning|error/.test(l));
  ok(c1.status === 0 && c2.status === 0 && c3.status === 0 && fs.existsSync(path.join(out, "nahook_rt.dll")) && fs.existsSync(path.join(out, "nahook_launch.exe")),
    "native runtime builds with MinGW (" + bits + "-bit)" + (c1.status || c2.status || c3.status ? ": " + (c1.stderr + c2.stderr + c3.stderr).slice(0, 600) : ""));
  ok(!warn.length, "native runtime: no compiler warnings with -Wall -Wextra (" + bits + "-bit)" + (warn.length ? ": " + warn.slice(0, 3).join(" | ") : ""));
}

fs.rmSync(dir, { recursive: true, force: true });
console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
