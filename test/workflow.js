"use strict";
// Translation workflow tests: export/validate/inject via App, native runtime generator,
// and the MCP tools end-to-end (no real game / frida needed). Run: node test/workflow.js
const fs = require("fs"), os = require("os"), path = require("path");
const { spawn, spawnSync } = require("child_process");
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }
async function throwsAsync(fn) { try { await fn(); return null; } catch (e) { return e; } }

const { App, splitArgs } = require("../src/cli/cli");
const nativeGen = require("../src/runtime/native-gen");
const pe = require("../src/core/pe");
const { makePeImage } = require("./fixtures/pe-images");
const { createUnrealLayout, createUnityLayout, writeDlcSources } = require("./fixtures/game-layouts");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nahook wf "));     // note the space
const game = path.join(root, "My Game");
fs.mkdirSync(game);
const FIXTURE = path.join(__dirname, "fixtures", "lua51.dll");
const work = path.join(root, "work dir");               // na-hook output location (outside the game)
process.env.NA_HOOK_WORKDIR = work;                     // also inherited by the MCP child process
fs.copyFileSync(FIXTURE, path.join(game, "lua51.dll"));

function quiet(fn) { const o = console.log; console.log = () => {}; try { return fn(); } finally { console.log = o; } }
async function quietAsync(fn) { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } }

function runCli(args, cwd, env = process.env) {
  return spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "na-hook.js"), ...args], {
    cwd, env, encoding: "utf8", timeout: 10000, windowsHide: true,
  });
}

function treeContents(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map((entry) => {
    const p = path.join(dir, entry.name);
    return [entry.name, entry.isDirectory() ? treeContents(p) : fs.readFileSync(p).toString("base64")];
  });
}

function fakeSession() {
  const scripts = [];
  return { scripts, pid: 1,
    async createScript(src) { const s = { src, handlers: [], unloaded: false, message: { connect: (h) => s.handlers.push(h) },
      async load() {}, async unload() { s.unloaded = true; }, emit(p) { s.handlers.forEach((h) => h({ type: "send", payload: p })); } };
      scripts.push(s); return s; },
    async detach() {} };
}

(async () => {
  const images = { gameImage: makePeImage(64), decoyImage: makePeImage(32) };
  const unrealLayout = createUnrealLayout(path.join(root, "Unreal Windows Game"), images);
  const unityLayout = createUnityLayout(path.join(root, "Unity --json Game"), images);

  // ---- splitArgs ----
  ok(JSON.stringify(splitArgs('"C:\\Games\\Reverse 1999\\tr.json" utf16')) === JSON.stringify(["C:\\Games\\Reverse 1999\\tr.json", "utf16"]), "splitArgs: quoted path with spaces");

  const app = new App(game);
  app.fc.captures = [[0, "lua_tolstring", "Start Game"], [0, "lua_tolstring", "Score: %d"], [0, "lua_tolstring", "Start Game"]];
  const trPath = path.join(work, "translations.json");

  // ---- export json (create + merge) ----
  let e0 = await throwsAsync(() => quiet(() => app.exportTranslations({ out: path.join(game, "translations.json") })));
  ok(e0 && /refusing to write inside the game folder/.test(e0.message) && !fs.existsSync(path.join(game, "translations.json")), "zero-file: writing into the game folder is refused");
  quiet(() => app.exportTranslations({ out: "translations.json", lang: "vi" }));
  ok(fs.existsSync(trPath), "zero-file: relative output goes to the work dir");
  {
    // MCP started in a parent folder (e.g. home) before any game was selected: the work dir lives
    // under the "game dir" but writes there must still be allowed, everything else refused.
    const homeApp = new App(root);
    ok(!homeApp._inGame(path.join(work, "x.json")) && homeApp._inGame(path.join(game, "x.json")), "zero-file: work dir nested in the game dir is allowed, the rest is not");
  }
  let tr = JSON.parse(fs.readFileSync(trPath, "utf8"));
  ok(tr.strings.length === 2 && tr.metadata.language === "vi", "export json: dedup captures, language set");
  ok(tr.strings[1].tags.includes("%d"), "export json: tags recorded per entry");
  tr.strings[0].value = "Bắt đầu trò chơi";
  fs.writeFileSync(trPath, JSON.stringify(tr));
  app.fc.captures = [[0, "lua_tolstring", "Options"], [0, "lua_tolstring", "Start Game"]];
  quiet(() => app.exportTranslations({ out: trPath }));
  tr = JSON.parse(fs.readFileSync(trPath, "utf8"));
  ok(tr.strings.length === 3 && tr.strings[0].value === "Bắt đầu trò chơi", "export json: merge keeps finished values, appends new strings");

  // ---- validate ----
  tr.strings[1].value = "Điểm: %s %d";                       // extra placeholder -> error
  fs.writeFileSync(trPath, JSON.stringify(tr));
  let e = await throwsAsync(() => quiet(() => app.cmd_validate('"' + trPath + '"')));
  ok(e && /validation error/.test(e.message), "validate: extra printf placeholder is an error (throws)");
  tr.strings[1].value = "Điểm: %d"; tr.strings[2].value = "Tuỳ chọn";
  fs.writeFileSync(trPath, JSON.stringify(tr));
  e = await throwsAsync(() => quiet(() => app.cmd_validate(trPath)));
  ok(!e, "validate: fixed file passes");

  // ---- csv / po / proxy_tsv from the translation file ----
  quiet(() => app.exportTranslations({ out: path.join(work, "tr.csv"), from: trPath }));
  const csv = fs.readFileSync(path.join(work, "tr.csv"), "utf8").replace(/^\uFEFF/, "").trim().split(/\r\n/);
  ok(csv[0] === "key,value,tags,source_function,id,review,note" && csv[1].startsWith("Start Game,Bắt đầu trò chơi,"), "export csv: key/value columns first, then id/review/note for re-import");
  quiet(() => app.exportTranslations({ out: path.join(work, "tr.po"), from: trPath, lang: "vi" }));
  const po = fs.readFileSync(path.join(work, "tr.po"), "utf8");
  ok(!/\\n";/.test(po) && /msgstr "Tuỳ chọn"/.test(po), "export po: valid header lines, msgstr filled");
  e = await throwsAsync(() => quiet(() => app.exportTranslations({ out: path.join(work, "x.tsv") })));
  ok(e && /translated pairs/.test(e.message), "export proxy_tsv from raw captures is rejected");
  const n = quiet(() => app.exportTranslations({ out: path.join(work, "x.tsv"), from: trPath }));
  ok(fs.readFileSync(path.join(work, "x.tsv"), "utf8").split("\n").filter(Boolean).length === 3, "export proxy_tsv: one line per translated pair");

  // ---- inject keeps capture running; misses collected ----
  app.fc.session = fakeSession(); app.fc._spawned = false;
  await quietAsync(() => app.cmd_hook("lua"));
  await quietAsync(() => app.injectFile(trPath));
  const [cap, inj] = app.fc.session.scripts;
  ok(!cap.unloaded && app.fc.scripts.capture === cap && app.fc.scripts.inject === inj, "inject: capture script stays loaded alongside inject script");
  cap.emit({ type: "string", fn: "lua_tolstring", text: "New quest line" });
  inj.emit({ type: "miss", fn: "lua_tolstring", text: "New quest line" });
  ok(app.fc.captures.some((c) => c[2] === "New quest line") && app.fc.misses.length === 1, "inject: captures + untranslated misses both recorded");
  quiet(() => app.exportTranslations({ out: trPath, from: "untranslated" }));
  ok(JSON.parse(fs.readFileSync(trPath, "utf8")).strings.some((s) => s.key === "New quest line" && s.value === ""), "export --from untranslated appends missing strings");
  await quietAsync(() => app.cmd_hook("tag_detect"));
  ok(app.fc.scripts.inject === inj && !inj.unloaded, "reloading capture hook keeps translations injected");
  // A row with a broken placeholder is left out of the injection (original text stays), not fatal.
  const injectedBefore = app.fc.injected.count;
  const goodTr = fs.readFileSync(trPath);
  const badTr = JSON.parse(goodTr);
  badTr.strings[1].value = "Điểm: %s %d";
  fs.writeFileSync(trPath, JSON.stringify(badTr));
  const printed = [];
  const log = console.log; console.log = (...args) => printed.push(args.join(" "));
  let injected;
  try { injected = await app.injectFile(trPath); } finally { console.log = log; }
  const text = printed.join("\n");
  ok(app.fc.injected.count === injectedBefore - 1 && injected.left_out.count === 1 && injected.left_out.by_reason.invalid === 1,
    "inject: a row with a broken placeholder is left out, the rest is injected");
  ok(/left out 1: invalid 1/.test(text) && /frida_stop/.test(text), "inject: prints what was left out and how to undo");
  const legacyId = require("../src/core/project-translation").rowId(badTr.strings[1]);
  ok(!badTr.strings[1].id && injected.left_out.ids[0].id === legacyId && text.includes(legacyId),
    "inject: a row without id is reported by the id translation_batch {id} accepts");
  badTr.strings.push({ ...badTr.strings[0] });
  fs.writeFileSync(trPath, JSON.stringify(badTr));
  e = await throwsAsync(() => quietAsync(() => app.injectFile(trPath)));
  ok(e && /validation error/.test(e.message), "inject: a duplicate key still refuses the file");
  fs.writeFileSync(trPath, goodTr);
  e = await throwsAsync(() => app.cmd_resume());
  ok(e && /attached, not spawned/.test(e.message), "resume: clear error when process was attached");
  e = await throwsAsync(() => app.cmd_hook("inject_text"));
  ok(e && /translate_inject/.test(e.message), "load_hook inject_text is refused");

  // ---- PE exports ----
  const ex = pe.getExports(FIXTURE);
  ok(ex.bits === 64 && ex.exports.map((x) => x.name).join() === "lua_gettop,lua_pushnumber,lua_tolstring", "pe.getExports: names + bits from real DLL");

  // ---- native runtime project (launcher + DLL) ----
  fs.copyFileSync(FIXTURE, path.join(game, "MyGame.exe"));
  const reviewed = JSON.parse(fs.readFileSync(trPath, "utf8"));
  reviewed.strings[0].review = { state: "changes_requested", note: "x" };
  fs.writeFileSync(trPath, JSON.stringify(reviewed));
  const held = quiet(() => app.nativeBuild({ exe: "MyGame.exe" }));
  ok(held.translations === 2 && held.left_out.by_reason.changes_requested === 1 && /play\.bat/.test(held.rollback),
    "native: rows marked 'changes requested' are left out; rollback returned");
  delete reviewed.strings[0].review;
  fs.writeFileSync(trPath, JSON.stringify(reviewed));
  const nr = quiet(() => app.nativeBuild({ exe: "MyGame.exe" }));
  ok(nr.outDir === path.join(work, "native", "64bit") && !app._inGame(nr.outDir), "native: project generated in the work dir (64-bit from the exe header)");
  ok(["nahook_rt.cpp", "nahook_launch.cpp", "template_match.inc", "build.bat", "play.bat", "nahook.cfg", "README.txt", "na-hook-translations.tsv"].every((f) => fs.existsSync(path.join(nr.outDir, f)))
    && fs.existsSync(path.join(nr.outDir, "minhook", "include", "MinHook.h")) && fs.existsSync(path.join(nr.outDir, "minhook", "LICENSE.txt")), "native: sources, MinHook (+license), scripts, config, translation table");
  const bat = fs.readFileSync(path.join(nr.outDir, "build.bat"), "utf8"), play = fs.readFileSync(path.join(nr.outDir, "play.bat"), "utf8");
  ok(/vcvarsall\.bat" x64/.test(bat) && /x86_64-w64-mingw32-g\+\+/.test(bat) && /\r\n/.test(bat), "native: build.bat targets x64 (MSVC or MinGW), CRLF");
  ok(play.indexOf('"' + path.join(game, "MyGame.exe") + '"') >= 0 && /nahook_launch\.exe/.test(play), "native: play.bat launches the game exe through the launcher");
  ok(/hooks=unity,lua,unreal/.test(fs.readFileSync(path.join(nr.outDir, "nahook.cfg"), "utf8")) && nr.translations === 3, "native: config + 3 translated pairs");
  ok(fs.readdirSync(game).sort().join() === ["MyGame.exe", "lua51.dll"].sort().join(), "zero-file: native project leaves the game folder untouched");
  const cppSrc = fs.readFileSync(path.join(nr.outDir, "nahook_rt.cpp"), "utf8");
  ok(/il2cpp_runtime_invoke/.test(cppSrc) && /mono_compile_method/.test(cppSrc) && /FindNextFileW/.test(cppSrc) && /lua_tolstring/.test(cppSrc), "native: runtime covers Unity IL2CPP/Mono, Lua and Unreal mount");
  // untranslated.txt from the native runtime can be merged back
  fs.writeFileSync(path.join(work, "untranslated.txt"), "Brand new quest\nLine\\nTwo\n");
  quiet(() => app.exportTranslations({ out: "translations.json", from: "untranslated.txt" }));
  const tr2 = JSON.parse(fs.readFileSync(trPath, "utf8"));
  ok(tr2.strings.some((x) => x.key === "Brand new quest") && tr2.strings.some((x) => x.key === "Line\nTwo"), "export --from untranslated.txt (native runtime) merges new strings");

  // ---- detect: main exe ranking, IL2CPP, engine false positives ----
  {
    const det = require("../src/core/detect");
    const mk = (f, extra) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.concat([fs.readFileSync(FIXTURE), Buffer.alloc(extra || 0)])); };
    const u = path.join(root, "Unity Game");
    mk(path.join(u, "Unity Game.exe")); mk(path.join(u, "UnityCrashHandler64.exe"), 2000000); mk(path.join(u, "_CommonRedist", "vc_redist.x64.exe"), 9000000);
    mk(path.join(u, "UnityPlayer.dll")); mk(path.join(u, "Unity Game_Data", "Managed", "Assembly-CSharp.dll")); fs.mkdirSync(path.join(u, "MonoBleedingEdge"));
    let r = det.detect(u);
    ok(path.basename(r.main_exe) === "Unity Game.exe", "detect: Unity exe beats bigger crash handler / vc_redist");
    ok(r.engines.join() === "Unity" && r.il2cpp === false, "detect: Unity Mono from layout");
    const i = path.join(root, "Il2"); mk(path.join(i, "Il2.exe")); mk(path.join(i, "GameAssembly.dll")); mk(path.join(i, "UnityPlayer.dll")); fs.mkdirSync(path.join(i, "Il2_Data", "il2cpp_data"), { recursive: true });
    ok(det.detect(i).il2cpp === true, "detect: IL2CPP from GameAssembly.dll / il2cpp_data");
    const cef = path.join(root, "CEF Game");
    mk(path.join(cef, "CEF Game.exe")); mk(path.join(cef, "UnityPlayer.dll")); mk(path.join(cef, "GameAssembly.dll")); mk(path.join(cef, "CEF Game_Data", "Managed", "Assembly-CSharp.dll")); mk(path.join(cef, "CEF Game_Data", "Plugins", "zf_cef.dll")); mk(path.join(cef, "CEF Game_Data", "Plugins", "ffmpeg.dll"));
    let er = det.detect(cef);
    ok(er.engines.join() === "Unity" && !er.engines.includes("Electron"), "detect: CEF plugin DLLs (zf_cef/ffmpeg) are not flagged as Electron");
    const hl = path.join(root, "HybridCLR Game");
    mk(path.join(hl, "HybridCLR Game.exe")); mk(path.join(hl, "UnityPlayer.dll")); mk(path.join(hl, "GameAssembly.dll")); fs.mkdirSync(path.join(hl, "HybridCLR Game_Data", "il2cpp_data"), { recursive: true }); mk(path.join(hl, "HybridCLR Game_Data", "Plugins", "ToLuaAttribute.dll")); mk(path.join(hl, "HybridCLR Game_Data", "Plugins", "HybridCLR.Runtime.dll"));
    let hr = det.detect(hl);
    ok(hr.engines.join() === "Unity" && hr.il2cpp === true && hr.runtimes.includes("Lua"), "detect: HybridCLR/tolua Lua runtime detected for IL2CPP+Lua game");
    const n = path.join(root, "Native"); mk(path.join(n, "native.exe")); fs.mkdirSync(path.join(n, "content")); fs.mkdirSync(path.join(n, "config"));
    ok(!det.detect(n).engines.includes("Unreal"), "detect: content/ + config/ alone is not Unreal");
    const ue = path.join(root, "UE"); mk(path.join(ue, "Hero.exe")); mk(path.join(ue, "Hero", "Binaries", "Win64", "Hero-Win64-Shipping.exe"), 50000); mk(path.join(ue, "Hero", "Content", "Paks", "Hero-WindowsNoEditor.pak"));
    r = det.detect(ue);
    ok(r.engines.includes("Unreal") && /Hero-Win64-Shipping\.exe$/.test(r.main_exe), "detect: Unreal shipping exe chosen over root launcher stub");
    ok(Array.isArray(r.exe_candidates) && r.exe_candidates.length === 2, "detect: exe_candidates exposed for the agent");
  }

  // Controlled layout fixtures carry different PE architectures and distinct runtime evidence.
  {
    const det = require("../src/core/detect");
    const { recommendRoutes } = require("../src/core/routes");
    const unreal = det.detect(unrealLayout.root);
    ok(unreal.engines.includes("Unreal") && unreal.main_exe === unrealLayout.executable && unreal.arch === 64,
      "detect: Unreal PE32+ shipping client beats x86 uninstaller and launcher");
    const selected = det.detect(unrealLayout.root, { exe: path.relative(unrealLayout.root, unrealLayout.launcher) });
    ok(selected.main_exe === unrealLayout.launcher && selected.arch === 32 && selected.selected_exe?.reasons.length > 0,
      "detect: explicit candidate controls PE architecture and selection evidence");
    const outside = await throwsAsync(() => det.detect(unrealLayout.root, { exe: path.relative(unrealLayout.root, unityLayout.executable) }));
    ok(outside && /outside|within/i.test(outside.message), "detect: explicit executable must remain inside the game root");

    const unity = det.detect(unityLayout.root);
    const runtimeKinds = (unity.runtime_signals || []).map((signal) => signal.kind);
    ok(unity.engines.join() === "Unity" && unity.main_exe === unityLayout.executable && unity.arch === 64 && unity.il2cpp === true,
      "detect: Unity IL2CPP selects the real game executable without treating CEF as Electron");
    ok(["IL2CPP", "HybridCLR", "Lua"].every((kind) => runtimeKinds.includes(kind))
      && unity.runtime_signals.every((signal) => signal.source && signal.detail && signal.confidence)
      && unity.runtimes.includes("Lua"), "detect: manifest tolua and HybridCLR produce distinct runtime evidence");
    const hybridOnly = createUnityLayout(path.join(root, "HybridCLR only"), { ...images, tolua: false });
    const hybrid = det.detect(hybridOnly.root);
    ok(hybrid.runtimes.includes("HybridCLR") && !hybrid.runtimes.includes("Lua"), "detect: HybridCLR alone is not Lua evidence");
    const unknownLayout = createUnityLayout(path.join(root, "Unity backend unknown"), {
      ...images, backend: "unknown", tolua: false, hybridCLR: false,
    });
    const unknown = det.detect(unknownLayout.root);
    ok(unknown.engines.includes("Unity") && unknown.il2cpp === null && !recommendRoutes(unknown).some((route) => route.engine === "Unity-Mono"),
      "routes: Unity with unknown scripting backend does not select Mono hooks");

    const cli = runCli(["profile", unityLayout.root, "--json"], root);
    let profile;
    try { profile = JSON.parse(cli.stdout); } catch (e) { /* CLI failure is asserted below. */ }
    ok(cli.status === 0 && profile?.dir === unityLayout.root && profile.arch === 64 && profile.il2cpp === true,
      "profile CLI: a literal --json component is kept as part of the directory");
    const cliSelected = runCli(["profile", unrealLayout.root, "--exe", path.relative(unrealLayout.root, unrealLayout.launcher), "--json"], root);
    let chosen;
    try { chosen = JSON.parse(cliSelected.stdout); } catch (e) { /* CLI failure is asserted below. */ }
    ok(cliSelected.status === 0 && chosen?.selected_exe?.path === path.relative(unrealLayout.root, unrealLayout.launcher)
      && chosen.selected_exe.architecture === 32, "profile CLI: --exe is analyzed instead of the inferred executable");

    const project = path.join(root, "Unreal localization project");
    fs.mkdirSync(project);
    const env = { ...process.env };
    delete env.NA_HOOK_DIR;
    delete env.NA_HOOK_WORKDIR;
    const { existing: source } = writeDlcSources(unrealLayout.root, 1);
    const before = JSON.stringify(treeContents(unrealLayout.root));
    const init = runCli(["project", "init", "--game", unrealLayout.root], project, env);
    const extracted = runCli(["extract", "--source", source], project, env);
    const translations = path.join(project, "translations.json");
    const strings = fs.existsSync(translations) ? JSON.parse(fs.readFileSync(translations, "utf8")).strings : [];
    ok(init.status === 0 && extracted.status === 0 && strings.some((entry) => entry.key === "Start game"),
      "project extract: stores source strings in the localization project");
    ok(before === JSON.stringify(treeContents(unrealLayout.root)), "project extract: game files and tree stay unchanged");
  }

  // ---- fonts: Vietnamese coverage from the cmap table ----
  {
    const fonts = require("../src/core/fonts");
    // Minimal sfnt with only a cmap (format 4): one segment per code point -> glyph 1.
    function buildFont(chars, ttc) {
      const cps = [...new Set(Array.from(chars).map((c) => c.codePointAt(0)))].sort((x, y) => x - y).concat(0xFFFF);
      const seg = cps.length, sub = Buffer.alloc(16 + seg * 8);
      sub.writeUInt16BE(4, 0); sub.writeUInt16BE(sub.length, 2); sub.writeUInt16BE(seg * 2, 6);
      cps.forEach((cp, i) => {
        sub.writeUInt16BE(cp, 14 + i * 2);                               // endCode
        sub.writeUInt16BE(cp, 16 + seg * 2 + i * 2);                     // startCode
        sub.writeUInt16BE(cp === 0xFFFF ? 1 : (1 - cp) & 0xFFFF, 16 + seg * 4 + i * 2); // idDelta
      });
      const cmap = Buffer.concat([Buffer.from([0, 0, 0, 1, 0, 3, 0, 1, 0, 0, 0, 12]), sub]);
      const dir = Buffer.alloc(28); dir.writeUInt32BE(0x00010000, 0); dir.writeUInt16BE(1, 4);
      dir.write("cmap", 12, "latin1"); dir.writeUInt32BE(28, 20); dir.writeUInt32BE(cmap.length, 24);
      let font = Buffer.concat([dir, cmap]);
      if (ttc) {   // TrueType collection header pointing at the font
        const h = Buffer.alloc(16); h.write("ttcf", 0, "latin1"); h.writeUInt32BE(0x00010000, 4); h.writeUInt32BE(1, 8); h.writeUInt32BE(16, 12);
        font = Buffer.concat([h, font]); font.writeUInt32BE(28 + 16, 16 + 20);
      }
      return font;
    }
    const fdir = path.join(root, "Fonts Game", "fonts"); fs.mkdirSync(fdir, { recursive: true });
    const ascii = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    fs.writeFileSync(path.join(fdir, "latin.ttf"), buildFont(ascii + "àé"));
    fs.writeFileSync(path.join(fdir, "full.otf"), buildFont(ascii + fonts.VI_CHARS.join("")));
    fs.writeFileSync(path.join(fdir, "col.ttc"), buildFont(ascii + fonts.VI_CHARS.join(""), true));
    fs.writeFileSync(path.join(fdir, "broken.ttf"), Buffer.from("not a font at all, really"));
    const res = Object.fromEntries(fonts.checkFonts(path.join(root, "Fonts Game")).map((f) => [path.basename(f.file), f]));
    ok(res["latin.ttf"] && !res["latin.ttf"].ok && res["latin.ttf"].covered === 2 && /ả/.test(res["latin.ttf"].missing_sample), "fonts: Latin-only font flagged (2/134), missing letters listed");
    ok(res["full.otf"] && res["full.otf"].ok && res["full.otf"].covered === 134, "fonts: full Vietnamese coverage recognised");
    ok(res["col.ttc"] && res["col.ttc"].ok, "fonts: TrueType collection (.ttc) parsed");
    ok(res["broken.ttf"] && res["broken.ttf"].error, "fonts: corrupt file reported, not thrown");
  }

  // ---- routes per engine ----
  {
    const { recommendRoutes } = require("../src/core/routes");
    const r1 = recommendRoutes({ engines: ["Unity"], il2cpp: true, runtimes: [] });
    ok(r1[0].engine === "Unity-IL2CPP" && /XUnity/.test(r1[0].tools.join()), "routes: IL2CPP -> XUnity.AutoTranslator");
    const r2 = recommendRoutes({ engines: ["RPG Maker MZ"], runtimes: [] });
    ok(r2[0].route === "files" && /\\C\[2\]/.test(r2[0].steps.join(" ")), "routes: RPG Maker -> translate data/*.json, keep \\C[n] codes");
    ok(recommendRoutes({ engines: [], runtimes: ["Lua"] })[0].engine === "Lua" && recommendRoutes({ engines: [], runtimes: [] })[0].engine === "Native", "routes: Lua / Native fallbacks");
    const det = require("../src/core/detect");
    const rp = path.join(root, "RenPy"); fs.mkdirSync(path.join(rp, "renpy"), { recursive: true }); fs.mkdirSync(path.join(rp, "game")); fs.writeFileSync(path.join(rp, "game", "script.rpyc"), "x");
    ok(det.detect(rp).engines.includes("Ren'Py"), "detect: Ren'Py");
  }

  // ---- mcp-config never destroys a config ----
  {
    const { mergeMcpConfig, normalizeMcpCommand, detectMcpClients } = require("../src/cli/cli");
    const m = mergeMcpConfig('{"mcpServers":{"other":{"command":"x"}},"theme":"dark"}', { type: "mcpServers", configPath: "c.json" }, ["node", "C:\\a b\\na-hook-mcp.js"]);
    const j = JSON.parse(m.text);
    ok(m.ok && j.theme === "dark" && j.mcpServers.other && j.mcpServers["na-hook"].args[0] === "C:\\a b\\na-hook-mcp.js", "mcp-config: merge keeps other servers/settings, path with spaces intact");
    const bad = mergeMcpConfig('// comment\n{"mcp":{}}', { type: "opencode", configPath: "o.json" }, ["na-hook", "mcp"]);
    ok(!bad.ok && /Not modified/.test(bad.error) && /"na-hook"/.test(bad.snippet), "mcp-config: unparsable (JSONC) config is refused, snippet offered");
    ok(JSON.parse(mergeMcpConfig("", { type: "opencode", configPath: "o" }, ["na-hook", "mcp"]).text).mcp["na-hook"].command.join(" ") === "na-hook mcp", "mcp-config: opencode format");
    ok(normalizeMcpCommand(["na-hook"]).join(" ") === "na-hook mcp" && normalizeMcpCommand(["node", "x/na-hook-mcp.js"]).length === 2, "mcp-config: 'mcp' appended only when needed");
    const h = path.join(root, "home"); fs.mkdirSync(path.join(h, ".cursor"), { recursive: true }); fs.mkdirSync(path.join(h, ".config", "opencode"), { recursive: true });
    const ids = detectMcpClients(h, { APPDATA: path.join(h, "none"), LOCALAPPDATA: path.join(h, "none") }, "win32").map((c) => c.id + ":" + path.relative(h, c.configPath).split(path.sep).join("/"));
    ok(ids.join() === "cursor:.cursor/mcp.json,opencode:.config/opencode/opencode.json", "mcp-config: opencode/cursor global config paths");
  }

  // ---- MCP end-to-end ----
  await mcp(unityLayout);
  fs.rmSync(root, { recursive: true, force: true });
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("  FAIL " + (e.stack || e)); process.exit(1); });

function mcp(unityLayout) {
  return new Promise((resolve) => {
    const setup = `
      const { App } = require(${JSON.stringify(require.resolve("../src/cli/cli"))});
      App.prototype._newElevatedCtrl = function () {
        return { attach: async () => { throw new Error("Windows elevated helper declined"); }, stop: async () => {} };
      };
      require(${JSON.stringify(require.resolve("../src/mcp/mcp-server"))}).runMcpServer();
    `;
    const child = spawn(process.execPath, ["-e", setup], { env: Object.assign({}, process.env, { NA_HOOK_DIR: game }), stdio: ["pipe", "pipe", "pipe"] });
    let buf = ""; const waiters = {}; let id = 0;
    child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if (waiters[m.id]) waiters[m.id](m); } catch (e) {} } });
    const call = (method, params) => new Promise((r) => { const k = ++id; waiters[k] = r; child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: k, method, params }) + "\n"); });
    const tool = async (name, args) => { const r = await call("tools/call", { name, arguments: args || {} }); return { err: r.result.isError, text: r.result.content.map((c) => c.text).join(""), structured: r.result.structuredContent }; };
    const timer = setTimeout(() => { fail++; console.log("  FAIL mcp: timeout"); child.kill(); resolve(); }, 30000);
    (async () => {
      await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } });
      const tl = (await call("tools/list", {})).result.tools;
      const names = tl.map((t) => t.name);
      ok(["export_translations", "validate_translations", "native_build", "unreal_extract", "unreal_mount"].every((n) => names.includes(n)) && !names.some((n) => /dll_proxy/.test(n)), "mcp: tools listed (native_build, unreal_*), rename-based dll_proxy removed");
      ok(tl.find((t) => t.name === "load_hook").inputSchema.properties.target.enum.includes("tag_detect"), "mcp: load_hook enum includes tag_detect/unreal/godot");
      let r = await tool("load_hook", { target: "lua" });
      ok(r.err === true && /not attached/.test(r.text), "mcp: load_hook without a session reports isError");
      const spawnTool = tl.find((t) => t.name === "frida_spawn"), attachTool = tl.find((t) => t.name === "frida_attach");
      ok(spawnTool.inputSchema.properties.elevated && spawnTool.inputSchema.properties.elevated.type === "boolean" && attachTool.inputSchema.properties.elevated && attachTool.inputSchema.properties.elevated.type === "boolean", "mcp: frida_spawn/frida_attach expose an optional elevated boolean");
      r = await tool("frida_attach", { target: "no-such-process", elevated: true });
      const actionableElevationError = r.err === true && /windows|UAC|elevated/i.test(r.text);
      ok(actionableElevationError, "mcp: elevated start failure is actionable (explicit elevation only, no silent fallback)" + (actionableElevationError ? "" : "; response=" + JSON.stringify(r)));
      ok(names.includes("frida_stop") && names.includes("frida_detach"), "mcp: frida_stop/frida_detach exposed so the target can be changed");
      r = await tool("frida_detach", {});
      ok(r.err === false && /detached/i.test(r.text), "mcp: frida_detach without a session is a safe no-op");
      r = await tool("validate_translations", { translation_file: "translations.json" });
      ok(r.err === false && /translated/.test(r.text), "mcp: validate_translations (relative path inside dir with spaces)");
      r = await tool("export_translations", { out_file: "team sheet.csv", source: "translations.json" });
      ok(r.err === false && fs.existsSync(path.join(work, "team sheet.csv")), "mcp: export_translations csv to a path with spaces");
      r = await tool("game_profile", {});
      ok(r.err === false && /GAME PROFILE/.test(r.text) && /My Game/.test(r.text), "mcp: game_profile on a dir with spaces");
      r = await tool("game_profile", { dir: unityLayout.root, exe: path.basename(unityLayout.executable) });
      ok(r.err === false && r.structured?.dir === unityLayout.root && r.structured?.selected_exe?.architecture === 64
        && r.structured?.il2cpp === true, "mcp: game_profile keeps the literal --json in a directory with explicit EXE");
      await tool("game_profile", { dir: game });
      // issue #3: concurrent tool calls must not share / cross their output buffers
      {
        const [pe1, pe2, lf, es] = await Promise.all([
          tool("pe_info", { file: "lua51.dll" }),
          tool("pe_info", { file: "MyGame.exe" }),
          tool("list_files", { subdir: "" }),
          tool("extract_strings", { file: "MyGame.exe", minlen: 2 }),
        ]);
        ok(!/\(no output\)/.test(pe1.text) && pe1.text.includes("lua51.dll"), "mcp: concurrent tool calls keep per-call output (pe_info lua51.dll)");
        ok(!/\(no output\)/.test(pe2.text) && pe2.text.includes("MyGame.exe"), "mcp: concurrent tool calls keep per-call output (pe_info MyGame.exe)");
        ok(!/strings in/.test(lf.text), "mcp: concurrent tool calls keep per-call output (list_files does not get extract_strings text)");
        ok(/strings in/.test(es.text) && !/top [0-9]+ files by size/.test(es.text), "mcp: concurrent tool calls keep per-call output (extract_strings does not get list_files text)");
      }
      const invTool = tl.find((t) => t.name === "game_inventory");
      ok(!!invTool, "mcp: game_inventory is listed");
      ok(["dir", "refresh", "offset", "limit", "kind", "extension", "name_contains", "min_size", "sort"].every((k) => k in (invTool.inputSchema.properties || {})), "mcp: game_inventory schema exposes dir/refresh/offset/limit/kind/extension/name_contains/min_size/sort");
      r = await tool("game_inventory", { dir: game, limit: 5 });
      ok(!r.err, "mcp: game_inventory succeeds");
      ok(!/\r?\n/.test(r.text.trim()), "mcp: game_inventory delivers single-line compact JSON (no pretty-print / truncation)");
      const inv = JSON.parse(r.text);
      ok(Array.isArray(inv.files) && inv.summary && typeof inv.next_offset === "number", "mcp: game_inventory returns files + summary + next_offset");
      ok(typeof inv.manifest_file === "string" && path.isAbsolute(inv.manifest_file), "mcp: game_inventory returns an absolute manifest_file");
      ok(inv.manifest_file.indexOf(game) !== 0, "mcp: game_inventory manifest_file is outside the game folder");
      const rNext = await tool("game_inventory", { dir: game, limit: 5, offset: inv.next_offset });
      ok(!rNext.err, "mcp: game_inventory follows next_offset paging");
      const invNext = JSON.parse(rNext.text);
      ok(invNext.offset === inv.next_offset, "mcp: game_inventory second page uses the next offset");
      ok(JSON.stringify(invNext.files) !== JSON.stringify(inv.files) || invNext.count === 0, "mcp: game_inventory next page does not overlap the previous page");
      r = await tool("game_inventory", { dir: game, limit: 0 });
      ok(r.err === true && /invalid limit/.test(r.text), "mcp: game_inventory invalid args -> isError with a useful argument error");
      // batch -> apply loop (client without file access)
      const bf = path.join(root, "batch tr.json");
      fs.writeFileSync(bf, JSON.stringify({ metadata: {}, strings: [
        { key: "Start Game", value: "" }, { key: "The Timekeeper waits.", value: "" }, { key: "Score: %d", value: "" }, { key: "\\C[2]Warning\\C[0]", value: "" } ] }));
      r = await tool("translation_batch", { translation_file: bf, limit: 2 });
      const bj = JSON.parse(r.text.slice(0, r.text.lastIndexOf("}") + 1));
      ok(r.err === false && bj.items.length === 2 && bj.items[0].context.next === "The Timekeeper waits." && /more: .*offset=2/.test(r.text), "mcp: translation_batch returns items with context + paging hint");
      r = await tool("translation_apply", { translation_file: bf,
        glossary: [{ term: "Timekeeper", translation: "Người Giữ Thời Gian" }],
        entries: [{ key: "Start Game", value: "Bắt đầu" }, { index: 1, value: "Thủ thư đang chờ." }, { key: "Score: %d", value: "Điểm: %s" }, { key: "\\C[2]Warning\\C[0]", value: "Cảnh báo" }] });
      const saved = JSON.parse(fs.readFileSync(bf, "utf8"));
      ok(r.err === true && /1 rejected/.test(r.text) && saved.strings[0].value === "Bắt đầu" && saved.strings[2].value === "" && /tag \\C\[2\] appears 1x/.test(r.text), "mcp: translation_apply writes valid entries, rejects broken placeholders (isError), warns on dropped \\C[n] codes");
      ok(/glossary term "Timekeeper"/.test(r.text) && saved.glossary.length === 1, "mcp: glossary stored and checked against translations");
      r = await tool("translation_batch", { translation_file: bf, only: "flagged" });
      const fl = JSON.parse(r.text.slice(0, r.text.lastIndexOf("}") + 1)).items.map((x) => x.index);
      ok(fl.join() === "1,3", "mcp: translation_batch only=flagged lists entries with warnings (glossary, dropped tags)");
      r = await tool("font_check", { dir: path.join(root, "Fonts Game") });
      ok(r.err === false && /✗ fonts.latin\.ttf/.test(r.text) && /✓ fonts.full\.otf/.test(r.text), "mcp: font_check reports per-font coverage");
      r = await tool("native_build", { exe: "MyGame.exe" });
      ok(r.err === false && /native runtime project \(64-bit\)/.test(r.text), "mcp: native_build generates the project");
      r = await tool("translate_inject", { translation_file: "translations.json" });
      ok(r.err === true, "mcp: translate_inject without a session reports isError");
      clearTimeout(timer); child.kill(); resolve();
    })().catch((e) => { fail++; console.log("  FAIL mcp: " + e.message); clearTimeout(timer); child.kill(); resolve(); });
  });
}
