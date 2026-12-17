"use strict";
// Ren'Py: offline extraction from .rpyc/.rpa/.rpy -> translate -> patch script -> release manifest.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { initProject } = require("../src/core/project");
const { makePeImage } = require("./fixtures/pe-images");

const python = process.env.NA_HOOK_PYTHON ? [process.env.NA_HOOK_PYTHON] : process.platform === "win32" ? ["py", "-3"] : ["python3"];
const probe = spawnSync(python[0], python.slice(1).concat(["-c", "import sys;print(sys.version_info[0])"]), { encoding: "utf8" });
if (probe.status !== 0 || !/3/.test(probe.stdout)) {
  console.log("Skipped Ren'Py checks (Python 3 required)");
  process.exit(0);
}
const run = args => {
  const result = spawnSync(python[0], python.slice(1).concat(["-I", ...args]), { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-renpy-"));
(async () => {
  const game = path.join(root, "Visual Novel");
  run([path.join(__dirname, "fixtures", "renpy_fixture.py"), game]);
  fs.writeFileSync(path.join(game, "VisualNovel.exe"), makePeImage(64));
  const before = fs.readdirSync(path.join(game, "game")).sort();
  fs.mkdirSync(path.join(root, "project"));
  const project = initProject(path.join(root, "project"), game, { exe: "VisualNovel.exe" });
  process.env.NA_HOOK_WORKDIR = project.root;
  const { App } = require("../src/cli/cli");
  const { readTranslations } = require("../src/core/project-translation");
  const { prepareRelease } = require("../src/release/package-release");
  const app = new App();

  const extracted = await app.projectExtract({});
  assert.equal(extracted.engine, "Ren'Py");
  assert.deepEqual(extracted.errors, []);
  const file = path.join(project.root, project.outputs.translations);
  const data = readTranslations(file);
  const keys = data.strings.map(row => row.key).sort();
  assert.deepEqual(keys, ["Bye.", "Chapter One begins", "Go home", "Hello, [player]!", "It is {b}late{/b}.", "Left",
    "Literal speaker line.", "Mai", "Narration with \"quotes\".", "Plain script line.", "Preferences", "Saved!", "Start Game", "Stay", "Unknown var line.", "and still talking."]);
  assert.ok(!keys.includes("Bonjour"), "existing translations into other languages are skipped");
  const speakerOf = key => data.strings.find(row => row.key === key).source_context;
  assert.equal(speakerOf("Hello, [player]!"), "Speaker: Eileen", "compiled define Character()");
  assert.equal(speakerOf("Bye."), "Speaker: Eileen");
  assert.equal(speakerOf("It is {b}late{/b}."), undefined, "narration has no speaker");
  assert.equal(speakerOf("Narration with \"quotes\"."), undefined);
  assert.equal(speakerOf("Plain script line."), "Speaker: Mai", ".rpy define with _()");
  assert.equal(speakerOf("Literal speaker line."), "Speaker: Lan", "string literal speaker");
  assert.equal(speakerOf("Unknown var line."), "Speaker: x", "undefined variable keeps its name");
  assert.equal(speakerOf("Go home"), undefined, "menu choices have no speaker");
  assert.equal(speakerOf("and still talking."), "Speaker: Mai", "extend continues the previous speaker");
  assert.equal(speakerOf("Chapter One begins"), undefined, "built-in centered is not a character");

  const vi = { "Hello, [player]!": "Xin chào, [player]!", "It is {b}late{/b}.": "Đã {b}muộn{/b} rồi.", "Go home": "Về nhà",
    "Start Game": "Bắt đầu", "Narration with \"quotes\".": "Lời dẫn có \"ngoặc\"." };
  for (const row of data.strings) if (vi[row.key]) { row.value = vi[row.key]; row.status = "translated"; }
  data.strings.find(row => row.key === "Stay").value = "Ở lại {/i}";  // broken tag: left out, keeps the original text
  data.strings.find(row => row.key === "Stay").status = "translated";
  fs.writeFileSync(file, JSON.stringify(data));
  const partial = await app.patchBuild({});
  assert.equal(partial.counts.invalid, 1);
  assert.ok(!fs.readFileSync(path.join(partial.patch_dir, "game", "zz_na_hook_vi.rpy"), "utf8").includes("{/i}"), "the broken row is not in the script");
  assert.match(partial.engines.find(item => item.engine === "Ren'Py").stale_check, /project_update/);
  const fixed = readTranslations(file);
  fixed.strings.find(row => row.key === "Stay").value = "Ở lại";
  fs.writeFileSync(file, JSON.stringify(fixed));

  const plain = await app.patchBuild({});
  const fontsReport = plain.engines.find(item => item.engine === "Ren'Py").game_fonts;
  assert.deepEqual(fontsReport.fonts.map(item => [item.file, item.ok]), [["game/fonts/Story.ttf", false]], "unreadable game font is flagged");
  assert.match(fontsReport.advice, /--font/);
  fs.writeFileSync(path.join(project.root, "BeVietnam.TTF"), require("./fixtures/fonts").vietnameseTtf());
  const built = await app.patchBuild({ font: "BeVietnam.TTF" });
  const report = built.engines.find(item => item.engine === "Ren'Py");
  assert.deepEqual(report.files.sort(), ["game/na_hook_vi.ttf", "game/zz_na_hook_vi.rpy"]);
  assert.deepEqual(built.generated, ["game/zz_na_hook_vi.rpyc"]);
  const scriptFile = path.join(built.patch_dir, "game", "zz_na_hook_vi.rpy");
  const script = fs.readFileSync(scriptFile, "utf8");
  assert.match(script, /^init 999 python:$/m);

  // Execute the generated init block against stand-ins for Ren'Py's config/renpy objects.
  const check = path.join(root, "check.py");
  fs.writeFileSync(check, [
    "import sys, textwrap, json",
    "src = open(sys.argv[1], encoding='utf-8').read()",
    "body = textwrap.dedent(src.split('init 999 python:\\n', 1)[1])",
    "class Config(object): pass",
    "config = Config(); config.say_menu_text_filter = lambda s: s.replace('[player]', '[player]'); config.replace_text = None; config.font_replacement_map = {}",
    "class R(object):",
    "    @staticmethod",
    "    def list_files(): return ['fonts/Story.ttf', 'fonts/Title.otf', 'na_hook_vi.ttf', 'gui/logo.png']",
    "scope = {'config': config, 'renpy': R}",
    "exec(compile(body, 'zz_na_hook_vi.rpy', 'exec'), scope)",
    "out = {",
    "  'say': config.say_menu_text_filter('Hello, [player]!'),",
    "  'tagged': config.say_menu_text_filter('It is {b}late{/b}.'),",
    "  'menu': config.say_menu_text_filter('Go home'),",
    "  'quoted': config.say_menu_text_filter('Narration with \"quotes\".'),",
    "  'missing': config.say_menu_text_filter('Bye.'),",
    "  'ui': config.replace_text('Start Game'),",
    "  'fonts': sorted('%s|%s|%s' % (k[0], k[1], k[2]) for k in config.font_replacement_map if config.font_replacement_map[k][0] == 'na_hook_vi.ttf'),",
    "}",
    "print(json.dumps(out))",
  ].join("\n"));
  const result = JSON.parse(run([check, scriptFile]));
  assert.equal(result.say, "Xin chào, [player]!");
  assert.equal(result.tagged, "Đã {b}muộn{/b} rồi.");
  assert.equal(result.menu, "Về nhà");
  assert.equal(result.quoted, "Lời dẫn có \"ngoặc\".");
  assert.equal(result.missing, "Bye.", "untranslated text is left alone");
  assert.equal(result.ui, "Bắt đầu");
  assert.ok(result.fonts.includes("fonts/Story.ttf|False|False") && result.fonts.includes("fonts/Title.otf|True|True"));
  assert.ok(!result.fonts.some(item => item.startsWith("na_hook_vi.ttf")), "the bundled font is not remapped onto itself");

  const release = prepareRelease(project, null);
  assert.deepEqual(release.manifest.files.map(item => [item.path, Boolean(item.replace_sha256)]).sort(),
    [["game/na_hook_vi.ttf", false], ["game/zz_na_hook_vi.rpy", false]]);
  assert.deepEqual(release.manifest.generated, ["game/zz_na_hook_vi.rpyc"]);
  assert.deepEqual(fs.readdirSync(path.join(game, "game")).sort(), before, "nothing is written into the game");
  console.log("Ren'Py rpyc/rpa/rpy extraction, sandboxed unpickling, tag validation, runtime patch script, font map and release manifest passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  delete process.env.NA_HOOK_WORKDIR;
  fs.rmSync(root, { recursive: true, force: true });
});
