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
    assert.equal(g.hash, guide.readGuide(project).hash);
  });

  test("guideForBatch on a missing file", () => {
    const g = guide.guideForBatch(freshProject());
    assert.equal(g.missing, true);
    assert.match(g.hint, /translation_guide/);
  });

  console.log("translation guide passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
