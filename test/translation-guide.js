"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject } = require("../src/core/project");
const guide = require("../src/core/translation-guide");

const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, "na-hook-translation-guide-"));
let n = 0;
function freshProject() {
  const game = path.join(root, "game" + n), dir = path.join(root, "project" + n++);
  fs.mkdirSync(game);
  fs.mkdirSync(dir);
  return initProject(dir, game);
}
function test(name, fn) {
  try { fn(); console.log("ok - " + name); }
  catch (e) { console.error("FAIL - " + name); throw e; }
}

try {
  test("template has the required sections", () => {
    const t = guide.guideTemplate();
    for (const heading of ["## Quy tắc chung", "## Nhân vật", "## Xưng hô", "## Giọng văn", "## Chờ người dùng xác nhận", "## Ghi chú khác"]) {
      assert.ok(t.includes(heading), heading);
    }
    assert.ok(t.includes("| Tên | Giới tính |"));
    assert.ok(t.includes("| Người nói | Người nghe | Gọi người nghe là | Tự xưng là |"));
  });

  test("ensureGuide creates once and never overwrites", () => {
    const project = freshProject();
    const first = guide.ensureGuide(project);
    assert.equal(first.created, true);
    assert.equal(first.path, path.join(project.root, "translation-guide.md"));
    fs.writeFileSync(first.path, "custom");
    assert.equal(guide.ensureGuide(project).created, false);
    assert.equal(fs.readFileSync(first.path, "utf8"), "custom");
  });

  test("readGuide on a missing file", () => {
    const r = guide.readGuide(freshProject());
    assert.equal(r.exists, false);
    assert.equal(r.hash, null);
    assert.equal(r.content, guide.guideTemplate());
    assert.equal(r.limit_bytes, 12288);
  });

  test("writeGuide guards with the hash", () => {
    const project = freshProject();
    const w1 = guide.writeGuide(project, { content: "one", expected_hash: null });
    assert.equal(guide.readGuide(project).hash, w1.hash);
    assert.throws(() => guide.writeGuide(project, { content: "two", expected_hash: "stale" }), e => {
      assert.equal(e.code, "GUIDE_CONFLICT");
      assert.equal(e.current.content, "one");
      return true;
    });
    assert.throws(() => guide.writeGuide(project, { content: "two", expected_hash: null }), e => e.code === "GUIDE_CONFLICT");
    guide.writeGuide(project, { content: "two", expected_hash: w1.hash });
    assert.equal(guide.readGuide(project).content, "two");
  });

  test("writeGuide rejects oversize and non-strings", () => {
    const project = freshProject();
    guide.writeGuide(project, { content: "keep", expected_hash: null });
    const hash = guide.readGuide(project).hash;
    assert.throws(() => guide.writeGuide(project, { content: "a".repeat(12289), expected_hash: hash }), /12 KiB|12288/);
    assert.throws(() => guide.writeGuide(project, { content: 5, expected_hash: hash }), /string/);
    assert.equal(guide.readGuide(project).content, "keep");
  });

  test("BOM and CRLF are read as-is and the hash is stable", () => {
    const project = freshProject();
    fs.writeFileSync(path.join(project.root, "translation-guide.md"), "﻿# A\r\nB\r\n");
    const a = guide.readGuide(project), b = guide.readGuide(project);
    assert.equal(a.content, "# A\r\nB\r\n");
    assert.equal(a.hash, b.hash);
    guide.writeGuide(project, { content: "# C\r\n", expected_hash: a.hash });
  });

  test("guideForBatch truncates on a character boundary", () => {
    const project = freshProject();
    fs.writeFileSync(path.join(project.root, "translation-guide.md"), "ệ".repeat(4400));
    const g = guide.guideForBatch(project);
    assert.equal(g.truncated, true);
    assert.ok(Buffer.byteLength(g.content) <= 12288);
    assert.ok(!g.content.includes("�"));
    assert.equal(g.hash, undefined, "a truncated guide has no hash: saving from it would drop the tail");
    assert.match(g.warning, /translation_guide/);
  });

  test("guideForBatch on a missing file", () => {
    const g = guide.guideForBatch(freshProject());
    assert.equal(g.missing, true);
    assert.match(g.hint, /translation_guide/);
  });

  const { spawnSync } = require("node:child_process");
  const bin = path.join(__dirname, "..", "bin", "na-hook.js");
  delete process.env.NA_HOOK_WORKDIR;
  const { App } = require("../src/cli/cli");
  const quiet = fn => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };

  test("project_init creates the guide", () => {
    const game = path.join(root, "init-game"), dir = path.join(root, "init-project");
    fs.mkdirSync(game);
    const result = quiet(() => new App().projectInit({ game, dir }));
    assert.equal(result.translation_guide, path.join(dir, "translation-guide.md"));
    assert.ok(fs.existsSync(result.translation_guide));
  });

  test("project_init on an old project adds the guide only", () => {
    const project = freshProject();
    const manifest = path.join(project.root, "na-hook.project.json");
    const before = fs.readFileSync(manifest);
    const result = quiet(() => new App().projectInit({ dir: project.root }));
    assert.ok(fs.existsSync(path.join(project.root, "translation-guide.md")));
    assert.equal(result.translation_guide, path.join(project.root, "translation-guide.md"));
    assert.deepEqual(fs.readFileSync(manifest), before);
  });

  const { ensureAgents, agentsBlock } = require("../src/core/agents-file");
  const readIn = (project, name) => fs.readFileSync(path.join(project.root, name), "utf8");

  test("ensureAgents creates both files, refreshes only its own block", () => {
    const project = freshProject();
    const first = ensureAgents(project);
    assert.deepEqual([first.status, first.claude.status], ["created", "created"]);
    assert.equal(readIn(project, "CLAUDE.md"), "@AGENTS.md\n");
    const created = readIn(project, "AGENTS.md");
    assert.match(created, /translation_batch[\s\S]*translation_apply[\s\S]*## Tiến độ và bàn giao/);
    assert.doesNotMatch(created, /NIKKE/);
    assert.equal(ensureAgents(project).status, "unchanged");
    // Notes around the block survive a refresh byte for byte, "$&" included, in a CRLF file too.
    const edited = ("# Của tôi $&\n\n" + created.replace("## Trước khi dịch", "## Cũ") + "- ghi chú $1\n").replace(/\n/g, "\r\n");
    fs.writeFileSync(first.path, edited);
    assert.equal(ensureAgents(project, { game: "nikke" }).status, "updated");
    const after = readIn(project, "AGENTS.md");
    assert.ok(after.startsWith("# Của tôi $&\r\n\r\n<!-- na-hook:start"));
    assert.ok(after.endsWith("- Bước kế tiếp:\r\n- ghi chú $1\r\n"));
    assert.ok(after.includes(agentsBlock("nikke").replace(/\n/g, "\r\n")));
    assert.doesNotMatch(after, /[^\r]\n/);
    assert.equal(ensureAgents(project, { game: "nikke" }).status, "unchanged");
  });

  test("ensureAgents keeps files the user wrote", () => {
    const project = freshProject();
    fs.writeFileSync(path.join(project.root, "AGENTS.md"), "mine");
    fs.writeFileSync(path.join(project.root, "CLAUDE.md"), "mine too");
    const r = ensureAgents(project);
    assert.deepEqual([r.status, r.claude.status], ["kept", "kept"]);
    assert.equal(readIn(project, "AGENTS.md"), "mine");
    assert.equal(readIn(project, "CLAUDE.md"), "mine too");
  });

  test("a NIKKE guide replaces only an untouched template", () => {
    const project = freshProject();
    const { path: file } = guide.ensureGuide(project);
    guide.ensureGuide(project, { game: "nikke" });
    assert.equal(fs.readFileSync(file, "utf8"), guide.guideTemplate("nikke"));
    assert.ok(Buffer.byteLength(guide.guideTemplate("nikke")) < guide.GUIDE_LIMIT / 2, "leaves room to grow");
    for (const heading of ["## Nhân vật", "## Xưng hô", "## Giọng văn", "## Chờ người dùng xác nhận"]) assert.ok(guide.guideTemplate("nikke").includes(heading), heading);
    fs.appendFileSync(file, "- của tôi\n");
    const mine = fs.readFileSync(file, "utf8");
    guide.ensureGuide(project, { game: "nikke" });
    assert.equal(fs.readFileSync(file, "utf8"), mine);
  });

  test("CLI and project_init write the NIKKE files for a NIKKE game", () => {
    const game = path.join(root, "nikke-game"), dir = path.join(root, "nikke-project");
    fs.mkdirSync(path.join(game, "nikke_Data"), { recursive: true });
    fs.writeFileSync(path.join(game, "nikke.exe"), "MZ");
    fs.mkdirSync(dir);
    const cli = (...args) => spawnSync(process.execPath, [bin, "project", ...args], { cwd: dir, encoding: "utf8", timeout: 15000 });
    const init = cli("init", "--game", game);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /AI instructions: .*AGENTS\.md \(created\)/);
    assert.match(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), /## Riêng cho NIKKE/);
    assert.match(fs.readFileSync(path.join(dir, "translation-guide.md"), "utf8"), /sư phụ/);
    fs.rmSync(path.join(dir, "AGENTS.md"));
    const agents = cli("agents");
    assert.equal(agents.status, 0, agents.stderr);
    assert.ok(fs.existsSync(path.join(dir, "AGENTS.md")));
    assert.equal(quiet(() => new App().projectInit({ dir })).agents_file.status, "unchanged");
  });

  test("CLI project init creates the guide", () => {
    const game = path.join(root, "cli-game"), dir = path.join(root, "cli-project");
    fs.mkdirSync(game);
    fs.mkdirSync(dir);
    const run = spawnSync(process.execPath, [bin, "project", "init", "--game", game, "--no-skills"], { cwd: dir, encoding: "utf8", timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Translation guide:/);
    assert.ok(!fs.existsSync(path.join(dir, "AGENTS.md")), "--no-skills leaves out the AI files");
    assert.ok(fs.existsSync(path.join(dir, "translation-guide.md")));
  });

  const { batchProjectTranslations, mergeSourceEntries } = require("../src/core/project-translation");

  test("translation_batch locator takes a prefix ending in *", () => {
    const project = freshProject();
    mergeSourceEntries(project, "s.json", ["a_1", "a_2", "ab_1", "a*"].map(locator => ({ locator, value: "Text " + locator })));
    const got = locator => batchProjectTranslations(project, { locator }).items.map(i => i.source_ref.locator);
    assert.deepEqual(got("a_*"), ["a_1", "a_2"]);
    assert.deepEqual(got("a_1"), ["a_1"]);
    assert.deepEqual(got("a_"), []);
  });
  const withRow = project => mergeSourceEntries(project, "data.json", [{ locator: "a", value: "Hello." }]);

  test("batch includes the guide", () => {
    const project = freshProject();
    withRow(project);
    guide.ensureGuide(project);
    const batch = batchProjectTranslations(project, {});
    assert.equal(batch.items.length, 1);
    assert.equal(batch.guide.hash, guide.readGuide(project).hash);
    assert.equal(batch.guide.content, guide.readGuide(project).content);
  });

  test("batch on an old project reports the missing guide", () => {
    const project = freshProject();
    withRow(project);
    assert.equal(batchProjectTranslations(project, {}).guide.missing, true);
  });

  test("translate ai prints the guide", () => {
    const project = freshProject();
    withRow(project);
    guide.ensureGuide(project);
    const run = spawnSync(process.execPath, [bin, "translate", "ai", "--project", project.root, "--limit", "1"], { encoding: "utf8", timeout: 15000 });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(JSON.parse(run.stdout).guide.content.includes("## Xưng hô"));
  });

  test("README lists 57 tools including translation_guide, the NIKKE tools, proxy_import, project_import_from and mt_setup", () => {
    const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
    assert.ok(readme.includes("#### Tools (57)"));
    assert.ok(readme.includes("`mt_setup` {"));
    assert.ok(!/argos/i.test(readme), "README no longer mentions Argos");
    assert.ok(readme.includes("na-hook mt setup") && readme.includes("translate machine --check"));
    assert.ok(readme.includes("`translation_guide` {"));
    assert.ok(!/\b50 tools\b/.test(readme));
    for (const name of ["nikke_extract", "nikke_import", "nikke_apply", "nikke_restore", "proxy_import", "project_import_from"]) assert.ok(readme.includes("`" + name + "` {"), name);
  });

  console.log("translation guide passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
