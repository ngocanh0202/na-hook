"use strict";
// Structure safety net: catches what moving files around can break and the
// behaviour tests miss — lost exports, stale __dirname resources, unresolved
// relative requires (including lazy ones inside functions), files missing from
// the npm package, and references to old paths. Run with: node test/structure.js
// Regenerate the module-surface fixture (only when exports change on purpose):
//   node test/structure.js --write-surface
const fs = require("fs"), path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const SURFACE_FILE = path.join(__dirname, "fixtures", "module-surface.json");
// The src/ restructure of issue #34 (old -> new, relative to src/). Directories end in "/".
const MOVES = [
  ["cli.js", "cli/cli.js"], ["autocomplete.js", "cli/autocomplete.js"], ["agent-setup.js", "cli/agent-setup.js"],
  ["mcp-server.js", "mcp/mcp-server.js"],
  ["project.js", "core/project.js"], ["project-translation.js", "core/project-translation.js"],
  ["project-update.js", "core/project-update.js"], ["project-extractor.js", "core/project-extractor.js"],
  ["project-skill.js", "core/project-skill.js"], ["translation-store.js", "core/translation-store.js"],
  ["translate.js", "core/translate.js"], ["review.js", "core/review.js"], ["routes.js", "core/routes.js"],
  ["detect.js", "core/detect.js"], ["inventory.js", "core/inventory.js"], ["profile.js", "core/profile.js"],
  ["fonts.js", "core/fonts.js"], ["pe.js", "core/pe.js"], ["template-match.js", "core/template-match.js"],
  ["unreal.js", "engines/unreal.js"], ["locres.js", "engines/locres.js"],
  ["rpgmaker.js", "engines/rpgmaker.js"], ["renpy.js", "engines/renpy.js"],
  ["game-adapters/index.js", "games/index.js"], ["game-adapters/reverse1999.js", "games/reverse1999/adapter.js"],
  ["reverse1999.js", "games/reverse1999/reverse1999.js"],
  ["nikke.js", "games/nikke/nikke.js"], ["nikke-locale.js", "games/nikke/nikke-locale.js"],
  ["frida-ctrl.js", "runtime/frida-ctrl.js"], ["elevated-ctrl.js", "runtime/elevated-ctrl.js"],
  ["elevated-helper.js", "runtime/elevated-helper.js"], ["elevated-protocol.js", "runtime/elevated-protocol.js"],
  ["native-gen.js", "runtime/native-gen.js"],
  ["hooks/", "runtime/hooks/"], ["native/", "runtime/native/"], ["vendor/", "runtime/vendor/"],
  ["release.js", "release/release.js"], ["release-route.js", "release/release-route.js"],
  ["package-release.js", "release/package-release.js"], ["patch-build.js", "release/patch-build.js"],
  ["proxy-template.js", "release/proxy-template.js"], ["game-installer.js", "release/game-installer.js"],
  ["machine-translation.js", "translation/machine-translation.js"],
];
// Paths that must no longer appear anywhere after the restructure (see OLD_PATH_SCAN):
// "src/<old>" and, for modules, the extension-less require form "src/<old>" + quote.
const OLD_PATHS = MOVES.flatMap(([from]) => from.endsWith("/") ? ["src/" + from, "src/game-adapters"]
  : ["src/" + from, "src/" + from.slice(0, -3) + '"']).filter((p, i, a) => a.indexOf(p) === i);
const OLD_PATH_SCAN = ["src/**/*.js", "bin/*.js", "test/*.js", "test/fixtures/*.js", "test/*.py", "package.json",
  ".claude-plugin/plugin.json", ".github/workflows/*.yml", "README.md", "docs/project-maintenance.md", "src/skills/**/*.md"];

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }
const rel = p => path.relative(ROOT, p).split(path.sep).join("/");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules" && e.name !== "__pycache__") walk(full, out); }
    else out.push(full);
  }
  return out;
}
// Node modules under src/: hooks are Frida scripts, vendor is C, skills are docs,
// editor/editor.js and the website template run in the browser.
const NOT_MODULE = /(^|\/)(hooks|vendor|skills)\/|(^|\/)(editor\/editor|site\/template\/app)\.js$/;
function srcModules() {
  return walk(SRC).filter(f => f.endsWith(".js") && !NOT_MODULE.test(rel(f).slice(4)))
    .map(f => rel(f).slice(4, -3)).sort();
}
function surfaceOf(mod) {
  return { type: Array.isArray(mod) ? "array" : typeof mod, keys: Object.keys(mod).sort() };
}

if (process.argv.includes("--write-surface")) {
  const surface = {};
  for (const k of srcModules()) surface[k] = surfaceOf(require(path.join(SRC, k)));
  fs.writeFileSync(SURFACE_FILE, JSON.stringify(surface, null, 2) + "\n");
  console.log("wrote " + rel(SURFACE_FILE) + " (" + Object.keys(surface).length + " modules)");
  process.exit(0);
}

// ---- 1. module surface ------------------------------------------------
const surface = JSON.parse(fs.readFileSync(SURFACE_FILE, "utf8"));
for (const [k, want] of Object.entries(surface)) {
  let got;
  try { got = surfaceOf(require(path.join(SRC, k))); }
  catch (e) { ok(false, "surface: src/" + k + " loads (" + e.message.split("\n")[0] + ")"); continue; }
  const missing = want.keys.filter(n => !got.keys.includes(n)), extra = got.keys.filter(n => !want.keys.includes(n));
  ok(got.type === want.type && !missing.length && !extra.length,
    "surface: src/" + k + " exports " + want.type + " [" + want.keys.length + "]"
    + (missing.length ? " missing " + missing.join(",") : "") + (extra.length ? " extra " + extra.join(",") : "")
    + (got.type !== want.type ? " type " + got.type : ""));
}
const unlisted = srcModules().filter(k => !(k in surface));
ok(!unlisted.length, "surface: every src module is in the fixture" + (unlisted.length ? " (missing " + unlisted.join(",") + ")" : ""));

// ---- 2a. __dirname resources ------------------------------------------
const scanJs = walk(SRC).filter(f => f.endsWith(".js") && !/(^|\/)(hooks|vendor)\//.test(rel(f).slice(4)))
  .concat(walk(path.join(ROOT, "bin")).filter(f => f.endsWith(".js")));
const STR = /^\s*(["'])((?:(?!\1).)*)\1\s*$/;
function splitArgs(s) { // top-level commas of a call's argument list (no nested calls expected in literals)
  const out = []; let depth = 0, cur = "", q = null;
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { q = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    if (ch === ")" || ch === "]" || ch === "}") { if (!depth) break; depth--; }
    if (ch === "," && !depth) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}
const FIXTURES = path.join(__dirname, "fixtures");
const testJs = fs.readdirSync(__dirname).filter(f => f.endsWith(".js")).map(f => path.join(__dirname, f))
  .concat(fs.readdirSync(FIXTURES).filter(f => f.endsWith(".js")).map(f => path.join(FIXTURES, f)));
let dirnameCount = 0;
for (const file of scanJs.concat(testJs)) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/path\.(?:join|resolve)\(\s*__dirname\s*,/g)) {
    const args = splitArgs(text.slice(m.index + m[0].length));
    const lits = [];
    for (const a of args) { const s = STR.exec(a); if (!s) break; lits.push(s[2]); }
    if (!lits.length) continue;
    dirnameCount++;
    const target = path.join(path.dirname(file), ...lits);
    const line = text.slice(0, m.index).split("\n").length;
    // Nothing needs bare src/: a path landing there climbed one level too few (e.g. the package root).
    ok(fs.existsSync(target) && target !== SRC, "resource: " + rel(file) + ":" + line + " -> " + (rel(target) || "."));
  }
}
ok(dirnameCount >= 15, "resource: found " + dirnameCount + " literal __dirname paths (expected >= 15)");

// template-match.js is read verbatim into the Frida scripts.
{
  const tm = fs.readFileSync(require.resolve(path.join(SRC, surfaceKey("template-match"))), "utf8");
  const firstFn = /^function [^\n]+/m.exec(tm)[0];
  const frida = require(path.join(SRC, surfaceKey("frida-ctrl")));
  const attempt = fn => { try { return fn(); } catch (e) { return "ERR " + e.message; } };
  const asText = r => typeof r === "string" ? r : r.js;
  const inject = attempt(() => asText(frida.buildInjectScript({ strings: [] })));
  const unity = attempt(() => asText(frida.buildUnityCaptureScript()));
  ok(inject.includes(firstFn), "resource: frida inject script embeds template-match.js");
  ok(unity.includes(firstFn), "resource: frida unity capture script embeds template-match.js");
}
function surfaceKey(base) {
  const k = Object.keys(surface).find(x => x === base || x.endsWith("/" + base));
  if (!k) throw new Error("no module " + base + " in fixture");
  return k;
}

// ---- 2b. relative requires resolve ------------------------------------
const requireFiles = scanJs.concat(testJs);
// Requires that live inside generated-code strings, not real requires of the file.
const GENERATED_REQUIRES = new Set(["test/project-extractor.js ./decoder"]);
let requireCount = 0;
for (const file of requireFiles) {
  const text = fs.readFileSync(file, "utf8");
  for (const m of text.matchAll(/require\(\s*(["'])(\.{1,2}\/[^"']+)\1\s*\)/g)) {
    if (GENERATED_REQUIRES.has(rel(file) + " " + m[2])) continue;
    requireCount++;
    let resolved = true;
    try { require.resolve(path.join(path.dirname(file), m[2])); } catch { resolved = false; }
    if (!resolved) ok(false, "require: " + rel(file) + ":" + text.slice(0, m.index).split("\n").length + " resolves " + m[2]);
    else pass++;
  }
}
ok(requireCount > 100, "require: checked " + requireCount + " relative requires");

// ---- 3. npm package ---------------------------------------------------
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const npm = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--dry-run", "--json"],
  { cwd: ROOT, encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 });
let packed = [];
try { packed = JSON.parse(npm.stdout)[0].files.map(f => f.path); } catch (e) { ok(false, "pack: npm pack --dry-run --json parses (" + (npm.stderr || e.message).trim().split("\n")[0] + ")"); }
const tracked = spawnSync("git", ["ls-files", "src", "bin"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
const notPacked = tracked.filter(f => path.basename(f) !== ".npmignore" && !packed.includes(f));
ok(packed.length && !notPacked.length, "pack: all " + tracked.length + " tracked src/bin files are packed" + (notPacked.length ? " (missing " + notPacked.slice(0, 10).join(", ") + ")" : ""));
for (const p of [pkg.main, ...Object.values(pkg.bin)]) ok(packed.includes(p.replace(/^\.\//, "")), "pack: " + p + " is packed");
const node = args => spawnSync(process.execPath, [path.join(ROOT, "bin", "na-hook.js"), ...args], { cwd: ROOT, encoding: "utf8" });
const help = node(["--help"]);
ok(help.status === 0, "bin: na-hook --help exits 0" + (help.status ? " (" + (help.stderr || "").trim().split("\n")[0] + ")" : ""));
const ver = node(["--version"]);
ok(ver.status === 0 && ver.stdout.trim() === pkg.version, "bin: na-hook --version prints " + pkg.version);

// Claude plugin manifest points at bundled folders.
{
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  const local = [].concat(plugin.skills || []).filter(p => typeof p === "string" && p.startsWith("./"));
  ok(local.length > 0, "plugin: plugin.json lists bundled skills");
  for (const p of local) ok(fs.existsSync(path.join(ROOT, p)), "plugin: " + p + " exists");
}

// ---- 4. no references to old paths ------------------------------------
function globFiles(pattern) {
  const [dir, rest] = pattern.includes("/") ? [pattern.slice(0, pattern.lastIndexOf("/")), pattern.slice(pattern.lastIndexOf("/") + 1)] : [".", pattern];
  const deep = dir.endsWith("/**");
  const base = path.join(ROOT, deep ? dir.slice(0, -3) : dir);
  if (!fs.existsSync(base)) return [];
  if (!rest.includes("*")) return fs.existsSync(path.join(base, rest)) ? [path.join(base, rest)] : [];
  const re = new RegExp("^" + rest.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$");
  const files = deep ? walk(base) : fs.readdirSync(base).map(f => path.join(base, f)).filter(f => fs.statSync(f).isFile());
  return files.filter(f => re.test(path.basename(f)) && !/(^|\/)vendor\//.test(rel(f)));
}
if (OLD_PATHS.length) {
  for (const file of [...new Set(OLD_PATH_SCAN.flatMap(globFiles))]) {
    if (file === __filename) continue;
    const text = fs.readFileSync(file, "utf8");
    const hits = OLD_PATHS.filter(p => text.includes(p));
    ok(!hits.length, "old paths: " + rel(file) + (hits.length ? " still mentions " + hits.join(", ") : ""));
  }
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
