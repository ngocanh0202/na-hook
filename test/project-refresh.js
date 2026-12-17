"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const inv = require("../src/core/inventory");
const { initProject } = require("../src/core/project");
const { writeDlcSources } = require("./fixtures/game-layouts");
const { mergeJsonSource, readTranslations } = require("../src/core/project-translation");

async function run() {
  assert.equal(typeof inv.refreshProjectInventory, "function", "scoped refresh is available");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nahook-refresh-"));
  try {
    const work = path.join(root, "work");
    const game = path.join(root, "game");
    fs.mkdirSync(work);
    fs.mkdirSync(game);
    const project = initProject(work, game);
    const { existing } = writeDlcSources(game, 1);
    const translationPath = path.join(work, "translations.json");
    mergeJsonSource(project, existing, translationPath);
    const translation = readTranslations(translationPath);
    for (const entry of translation.strings) entry.value = "Translated " + entry.key;
    fs.writeFileSync(translationPath, JSON.stringify(translation));
    const fp = { executable: { path: "Game.exe", size: 100 }, root_mtime_ms: 1 };
    await inv.projectInventory(project, fp);
    const before = inv.projectSnapshot(project, fp).manifest;
    const { changedSources } = writeDlcSources(game, 2);
    const untouched = path.join(game, "not-requested.txt");
    fs.writeFileSync(untouched, "not in scope");
    const refreshed = await inv.refreshProjectInventory(project, fp, { sources: changedSources });
    assert.equal(refreshed.inventory_state, "partial");
    assert.equal(refreshed.refresh_reason, "scoped_refresh");
    assert.notEqual(refreshed.scan_id, before.scan_id);
    assert.ok(refreshed.files.some(f => f.path.endsWith("dlc.json")));
    assert.ok(!refreshed.files.some(f => f.path === "not-requested.txt"));
    assert.equal(refreshed.summary.files, before.summary.files + 1);
    for (const source of changedSources) mergeJsonSource(project, path.join(game, source), translationPath);
    const rows = readTranslations(translationPath).strings;
    assert.ok(rows.some(entry => entry.status === "needs_review"));
    assert.ok(rows.some(entry => entry.value === "Translated Start game"));
    await assert.rejects(() => inv.refreshProjectInventory(project, fp, { sources: ["../work"] }), /outside|relative/i);
    const orig = fs.promises.lstat;
    fs.promises.lstat = async function(filename, ...args) {
      if (String(filename).endsWith("dlc.json")) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return orig.call(this, filename, ...args);
    };
    try {
      const failed = await inv.refreshProjectInventory(project, fp, { sources: changedSources });
      assert.equal(failed.inventory_state, "stale");
      assert.equal(inv.projectSnapshot(project, fp).manifest.scan_id, refreshed.scan_id);
    } finally {
      fs.promises.lstat = orig;
    }
    assert.equal(fs.readFileSync(untouched, "utf8"), "not in scope");
    const changedExe = { ...fp, executable: { ...fp.executable, size: 101 } };
    const full = await inv.refreshProjectInventory(project, changedExe, { sources: changedSources });
    assert.equal(full.refresh_reason, "executable_changed");
    assert.ok(full.files.some(f => f.path === "not-requested.txt"));
    const cliPath = path.join(__dirname, "..", "bin", "na-hook.js");
    const cli = args => JSON.parse(execFileSync(process.execPath, [cliPath, ...args], {
      cwd: work, encoding: "utf8", env: { ...process.env, NA_HOOK_WORKDIR: work, NA_HOOK_DIR: game },
    }));
    cli(["inventory"]);
    const cliRefresh = cli(["project", "refresh", ...changedSources.flatMap(source => ["--source", source])]);
    assert.equal(cliRefresh.inventory_state, "partial");
    assert.equal(cliRefresh.files.length, 2);
    if (process.argv.includes("--benchmark")) await benchmark(project, changedSources);
    console.log("Scoped inventory, out-of-root rejection, stale preservation, and full fallback passed");
  } finally {
    assert.equal(path.dirname(root), os.tmpdir());
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function benchmark(project, changedSources) {
  const { buildProfile } = require("../src/core/profile");
  const assets = path.join(project.game_root, "Content", "Archive");
  fs.mkdirSync(assets, { recursive: true });
  const filler = Buffer.from("fixture");
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(assets, "asset-" + i + ".bin"), filler);
  let profile = buildProfile(project.game_root, { project });
  await inv.projectInventory(project, profile.fingerprint, { refresh: true });
  const raw = payload => Buffer.byteLength(JSON.stringify(payload), "utf8");
  const now = () => Number(process.hrtime.bigint()) / 1e6;
  const fullTime = [], partialTime = [], fullBytes = [], partialBytes = [];
  const median = values => values.slice().sort((a, b) => a - b)[1];
  for (let trial = 0; trial < 3; trial++) {
    let start = now();
    const uncached = buildProfile(project.game_root);
    const full = await inv.projectInventory(project, uncached.fingerprint, { refresh: true });
    fullTime.push(now() - start);
    fullBytes.push(raw(uncached) + raw(full));
    start = now();
    profile = buildProfile(project.game_root, { project });
    const partial = await inv.refreshProjectInventory(project, profile.fingerprint, { sources: changedSources });
    partialTime.push(now() - start);
    partialBytes.push(raw(profile) + raw(partial));
    assert.equal(partial.inventory_state, "partial");
    assert.equal(partial.files.length, 2);
  }
  const elapsed = 1 - median(partialTime) / median(fullTime);
  const content = 1 - median(partialBytes) / median(fullBytes);
  console.log(`SC-002 medians: ${median(fullTime).toFixed(1)} → ${median(partialTime).toFixed(1)} ms, ${median(fullBytes)} → ${median(partialBytes)} UTF-8 bytes`);
  console.log(`SC-002 reductions: ${(elapsed * 100).toFixed(1)}% time, ${(content * 100).toFixed(1)}% UTF-8 bytes`);
  assert.ok(elapsed >= 0.3 && content >= 0.3, "scoped discovery meets the representative fixture threshold");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
