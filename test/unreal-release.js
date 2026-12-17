"use strict";
// Unreal project flow: encrypted pak (AES key) -> extract .locres -> translate ->
// patch build -> <Paks>/~mods/zz_na-hook_P.pak in the release patch.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const L = require("../src/engines/locres");
const { initProject } = require("../src/core/project");
const { makePeImage } = require("./fixtures/pe-images");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-ue-release-"));
const E = (ns, k, t, h) => ({ namespace: ns, key: k, text: t, sourceHash: h, nsHash: 7, keyHash: h + 1 });
(async () => {
  process.env.NA_HOOK_REPAK = path.join(__dirname, "fixtures", "fake-repak.js");
  const game = path.join(root, "UE Game");
  const paks = path.join(game, "MyGame", "Content", "Paks");
  const bin = path.join(game, "MyGame", "Binaries", "Win64");
  fs.mkdirSync(paks, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "MyGame-Win64-Shipping.exe"), makePeImage(64));
  const files = {
    "MyGame/Content/Localization/Game/en/Game.locres": L.buildLocres({ version: 3, entries: [E("", "Start", "Start Game", 1), E("UI", "Score", "Score: {0}", 2), E("UI", "Quit", "Quit", 3)] }),
  };
  fs.writeFileSync(path.join(paks, "MyGame-Windows.pak"), JSON.stringify({ version: "V11", aes: "0x1234",
    files: Object.fromEntries(Object.entries(files).map(([k, b]) => [k, b.toString("base64")])) }));
  fs.mkdirSync(path.join(root, "project"));
  const project = initProject(path.join(root, "project"), game, { exe: "MyGame/Binaries/Win64/MyGame-Win64-Shipping.exe" });
  process.env.NA_HOOK_WORKDIR = project.root;
  const { App } = require("../src/cli/cli");
  const { readTranslations } = require("../src/core/project-translation");
  const { prepareRelease } = require("../src/release/package-release");
  const app = new App();
  const quiet = async fn => { const log = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = log; } };

  await assert.rejects(quiet(() => app.projectExtract({})), /encrypted: pass the game's AES key/);
  const extracted = await quiet(() => app.projectExtract({ aesKey: "0x1234" }));
  assert.equal(extracted.added, 3);
  const file = path.join(project.root, project.outputs.translations);
  const data = readTranslations(file);
  const vi = { "Start Game": "Bắt đầu", "Score: {0}": "Điểm: {0}" };
  for (const row of data.strings) if (vi[row.key]) { row.value = vi[row.key]; row.status = "translated"; }
  // A translated row whose text no longer exists in the game's .locres.
  const removed = { ...data.strings.find(row => row.key === "Start Game"), id: "removed-row", key: "Removed text", value: "Đã bỏ" };
  data.strings.push(removed);
  for (let i = 0; i < 30; i++) data.strings.push({ ...removed, id: "gone-" + i, key: "Gone " + i });
  fs.writeFileSync(file, JSON.stringify(data));

  const built = await app.patchBuild({});
  const report = built.engines.find(item => item.engine === "Unreal");
  assert.equal(report.applied, 2);
  assert.equal(report.unmatched.length, 20, "the engine report lists at most 20 ids");
  assert.equal(report.unmatched[0], "removed-row");
  assert.equal(report.unmatched_total, 31);
  assert.equal(built.counts.unmatched, 31);
  const paksEntry = built.by_source.find(entry => entry.source === "Content/Paks").unmatched;
  assert.equal(paksEntry.count, 31);
  assert.equal(paksEntry.ids.length, 20);
  assert.deepEqual(report.files, ["MyGame/Content/Paks/~mods/zz_na-hook_P.pak"]);
  const pak = JSON.parse(fs.readFileSync(path.join(built.patch_dir, ...report.files[0].split("/")), "utf8"));
  assert.equal(pak.version, "V11");
  assert.equal(pak.aes, undefined, "the patch pak is not encrypted");
  const locres = L.parseLocres(Buffer.from(pak.files["MyGame/Content/Localization/Game/en/Game.locres"], "base64"));
  assert.deepEqual(locres.entries.map(e => e.text), ["Bắt đầu", "Điểm: {0}", "Quit"]);
  const release = prepareRelease(project, null);
  assert.deepEqual(release.manifest.files.map(f => [f.path, Boolean(f.replace_sha256)]), [["MyGame/Content/Paks/~mods/zz_na-hook_P.pak", false]]);
  assert.deepEqual(fs.readdirSync(paks), ["MyGame-Windows.pak"], "nothing is written into the game");
  console.log("Unreal release: AES-encrypted pak extraction, project translations, ~mods patch pak and release manifest passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  delete process.env.NA_HOOK_WORKDIR;
  fs.rmSync(root, { recursive: true, force: true });
});
