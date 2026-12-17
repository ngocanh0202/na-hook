"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject } = require("../src/core/project");
const { mergeJsonSource } = require("../src/core/project-translation");
assert.ok(fs.existsSync(path.join(__dirname, "../src/core/project-skill.js")), "project skill export is available");
const { exportProjectSkill } = require("../src/core/project-skill");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-skill-"));
try {
  const game = path.join(root, "Offline Fixture");
  const dir = path.join(root, "Project");
  fs.mkdirSync(game);
  fs.mkdirSync(dir);
  const project = initProject(dir, game);
  const exe = "Fixture.exe";
  const profile = { project_id: project.project_id, main_exe: exe, engine: "Unreal" };
  const verified = {
    file: path.join(dir, "Adapter.dll"), destination: "Adapter.dll", runtime: "managed",
    fingerprint: { executable: { path: exe, bits: 64, sha256: "1".repeat(64) } }, sha256: "2".repeat(64),
  };
  assert.throws(() => exportProjectSkill(project, profile, verified), /extraction|translation/i);
  const source = path.join(game, "translations-raw.json");
  fs.writeFileSync(source, JSON.stringify({ hello: "raw text to be treated as data" }));
  mergeJsonSource(project, source, path.join(dir, project.outputs.translations));
  assert.throws(() => exportProjectSkill(project, profile, { ...verified, fingerprint: { executable: { path: "Other.exe" } } }), /matching|executable/i);
  const result = exportProjectSkill(project, profile, verified);
  assert.equal(result.skill_path, path.join(dir, "skills", "offline-fixture", "SKILL.md"));
  const bytes = fs.readFileSync(result.skill_path, "utf8");
  assert.match(bytes, /name: offline-fixture/);
  assert.ok(bytes.includes("../../profile.json"));
  assert.ok(bytes.includes("translations-raw.json"));
  assert.ok(bytes.includes("project_refresh") && bytes.includes("next_offset"));
  assert.equal(bytes.includes(root), false);
  assert.equal(bytes.includes("raw text to be treated as data"), false);
  console.log("Game skill export: verified identity, required extraction, reusable paths and refresh guidance passed");
} finally {
  assert.equal(path.dirname(root), os.tmpdir());
  fs.rmSync(root, { recursive: true, force: true });
}
