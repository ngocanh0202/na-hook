"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { initProject } = require("../src/core/project");
const { applyProjectTranslations } = require("../src/core/project-translation");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-extractor-"));
try {
  const game = path.join(root, "game");
  const projectDir = path.join(root, "project");
  fs.mkdirSync(game);
  fs.mkdirSync(projectDir);
  fs.writeFileSync(path.join(game, "locale.dat"), '{"a":"Café","b":"Other"}');
  const project = initProject(projectDir, game);
  const store = path.join(projectDir, project.outputs.translations);
  const read = () => JSON.parse(fs.readFileSync(store, "utf8"));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [
    path.resolve(__dirname, "../bin/na-hook.js"), "extract", "--project-extractor", ...args,
  ], { cwd: projectDir, env: { ...process.env, NA_HOOK_WORKDIR: projectDir }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const config = {
    executable: process.execPath, args: ["extract.js"],
    preflight_args: ["--version"], inputs: ["locale.dat"],
    dependencies: ["extract.js", "decoder.js"],
  };
  fs.writeFileSync(path.join(projectDir, "extractor.json"), JSON.stringify(config));
  fs.writeFileSync(path.join(projectDir, "extract.js"), `
    const fs = require("node:fs");
    const text = fs.readFileSync(JSON.parse(process.env.NA_HOOK_EXTRACTOR_INPUTS)[0], "utf8");
    const { entries, diagnostics } = require("./decoder")(text);
    console.log(JSON.stringify({ sources: [{ source: "locale.dat", entries }], diagnostics }));
  `);
  assert.throws(() => run("--check"), /preflight.*decoder\.js/s);
  fs.writeFileSync(path.join(projectDir, "decoder.js"), `
    module.exports = text => {
      const data = JSON.parse(text);
      return {
        entries: Object.entries(data).filter(([key]) => key !== "partial")
          .map(([locator, value]) => ({ locator, value, context: "UI" })),
        diagnostics: data.partial ? [{ stage: "decode", source: "locale.dat", message: "Unreadable record" }] : [],
      };
    };
  `);
  assert.equal(run("--check").status, "ready");
  assert.equal(fs.existsSync(store), false);
  assert.equal(run().added, 2);
  const original = read();
  const [first, second] = original.strings;
  assert.equal(first.source_context, "UI");
  const edits = applyProjectTranslations(project, {
    revision: original.metadata.revision, entries: [{ id: first.id, value: "Cà phê", review: { state: "approved" } }],
  });
  assert.equal(edits.rejected.length, 0);
  assert.equal(read().strings[0].review.state, "approved");
  assert.equal(run().retained, 2);
  assert.equal(read().strings[0].id, first.id);
  assert.equal(read().strings[0].review.state, "approved");
  fs.writeFileSync(path.join(game, "locale.dat"), '{"a":"Changed","partial":true}');
  const partial = run();
  assert.equal(partial.status, "partial");
  assert.equal(partial.diagnostics[0].stage, "decode");
  const [changed, omitted] = read().strings;
  assert.equal(changed.previous_translation, "Cà phê");
  assert.equal(changed.review, undefined);
  assert.equal(omitted.id, second.id);
  assert.equal(omitted.source_missing, undefined);
  fs.writeFileSync(path.join(game, "locale.dat"), '{"a":"Changed"}');
  run();
  assert.equal(read().strings[1].source_missing, true);
  const previousStore = fs.readFileSync(store, "utf8");
  fs.writeFileSync(path.join(game, "locale.dat"), "{}");
  assert.equal(run().status, "empty");
  assert.equal(fs.readFileSync(store, "utf8"), previousStore);
  console.log("Project extractor preflight, stable review, partial diagnostics and removals passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
