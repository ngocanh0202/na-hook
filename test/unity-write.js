"use strict";
// Unity text written back into asset files: Python rules, then extract -> patch build with a stand-in UnityPy.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { findPython } = require("../src/core/fonts");

const py = findPython();
if (!py) { console.log("  skip unity_write tests: no Python 3"); process.exit(0); }
const unit = spawnSync(py[0], py.slice(1).concat(["-X", "utf8", path.join(__dirname, "unity_write_test.py")]), { stdio: "inherit" });
assert.equal(unit.status, 0);

process.env.PYTHONPATH = path.join(__dirname, "fixtures", "unitypy");
process.env.PYTHONDONTWRITEBYTECODE = "1";
const { App } = require("../src/cli/cli");
const { initProject, readProject } = require("../src/core/project");
const { buildPatch } = require("../src/release/patch-build");
const { buildInstaller } = require("../src/release/game-installer");
const { routeGuidance } = require("../src/release/release-route");
const { makePeImage } = require("./fixtures/pe-images");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-unity-write-"));
const cwd = process.cwd();
(async () => {
  const game = path.join(root, "game"), work = path.join(root, "project"), data = path.join(game, "Any Game_Data");
  for (const dir of [data, work]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(game, "Any Game.exe"), makePeImage());
  fs.writeFileSync(path.join(game, "UnityPlayer.dll"), "x");
  fs.writeFileSync(path.join(data, "globalgamemanagers"), "[]");
  const assets = [
    { type: "TextAsset", name: "Loc", text: "ID\tEN\tDE\nmenu_start\tStart Game\tSpiel starten\nmenu_opt\tOptions\tOptionen\n" },
    { type: "TextAsset", name: "Binary", text: "\udcff\udc00 raw data" },
    { type: "MonoBehaviour", tree: { m_Name: "", trigger: "Options", m_Text: "Options", kind: "ColorBoost, Assembly-CSharp, Version=0.0.0.0" } },
    { type: "Texture2D", name: "logo" },
  ];
  const file = path.join(data, "resources.assets");
  fs.writeFileSync(file, JSON.stringify(assets).replace(/[\ud800-\udfff]/g, ch => "\\u" + ch.charCodeAt(0).toString(16)));
  const original = fs.readFileSync(file);
  fs.writeFileSync(path.join(data, "level0"), JSON.stringify([{ type: "TextAsset", name: "Other", text: "Nothing to change here" }]));
  initProject(work, game, { exe: "Any Game.exe" });
  process.chdir(work);
  const extracted = await new App().projectExtract();
  assert.ok(extracted.added >= 5, "a binary TextAsset does not stop extraction");

  const store = path.join(work, "translations.json");
  const translations = JSON.parse(fs.readFileSync(store, "utf8"));
  assert.ok(!translations.strings.some(row => /Assembly-CSharp/.test(row.key)), ".NET type names are not text");
  const vi = { "Start Game": "Bắt đầu", Options: "Tuỳ chọn" };
  for (const row of translations.strings) if (vi[row.key]) { row.value = vi[row.key]; row.status = "translated"; }
  fs.writeFileSync(store, JSON.stringify(translations));
  const project = readProject(work);
  const result = buildPatch(project);
  const report = result.engines.find(item => item.engine === "Unity");
  assert.deepEqual(report.files, ["Any Game_Data/resources.assets"], "only files that change are shipped");
  assert.equal(result.counts.applied, 2);
  assert.equal(report.places, 3);
  const written = JSON.parse(fs.readFileSync(path.join(work, "release", "patch", "Any Game_Data", "resources.assets"), "utf8"));
  assert.equal(written[0].text, "ID\tEN\tDE\nmenu_start\tBắt đầu\tSpiel starten\nmenu_opt\tTuỳ chọn\tOptionen\n");
  assert.deepEqual(written[2].tree, { m_Name: "", trigger: "Options", m_Text: "Tuỳ chọn", kind: "ColorBoost, Assembly-CSharp, Version=0.0.0.0" });
  assert.deepEqual(written[3], assets[3]);
  assert.ok(fs.readFileSync(file).equals(original), "the game folder is not changed");
  assert.equal(routeGuidance(project).builder, "unity");

  // A verified DLL proxy stays a route of its own for a Unity game without staged files.
  const release = require("../src/release/release"), routePath = require.resolve("../src/release/release-route");
  const real = release.getVerifiedProxy;
  try {
    release.getVerifiedProxy = () => ({ destination: "version.dll", sha256: "x", evidence: "seen" });
    delete require.cache[routePath];
    const { routeGuidance: guidance } = require(routePath);
    assert.equal(guidance(project, { proxy: "adapter/version.dll" }).route, "dll-proxy");
    assert.equal(guidance(project, { proxy: "adapter/version.dll", files: ["x"] }).route, "file-patch");
  } finally { release.getVerifiedProxy = real; }

  // A row that is gone from the game is reported, not silently counted.
  translations.strings.find(row => row.key === "Options").key = "Removed text";
  fs.writeFileSync(store, JSON.stringify(translations));
  const stale = buildPatch(project);
  assert.equal(stale.counts.unmatched, 1);
  assert.deepEqual(stale.engines[0].unmatched_reasons, { "not found": 1 });
  await assert.rejects(() => buildInstaller(project, "shadow"), /Choose offline/, "no game-specific mode is needed");
  console.log("unity write tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
});
