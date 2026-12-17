"use strict";
// Release row selection (#26): which rows ship, why the others are held, the bounded
// per-source report and the rollback texts every apply-like tool returns.
const assert = require("node:assert/strict");
const { TranslateModule } = require("../src/core/translate");
const { selectRows, sourceReport, capIds, ROLLBACK, REASONS } = require("../src/release/release-rows");

// ---- validate: per-row errors ----
const checked = new TranslateModule().validate([{ key: "Score: {0}", value: "Điểm" }, { key: "A", value: "B" }], { strictTags: true });
assert.equal(checked.row_errors[0].length, 1);
assert.match(checked.row_errors[0][0], /\{0\}/);
assert.equal(checked.row_errors[1], undefined);
assert.equal(checked.errors.length, 1, "errors are unchanged");

// ---- selectRows: one reason per row ----
const rows = [
  { id: "gone", key: "Gone", value: "Mất", source_missing: true },
  { id: "changed", key: "Changed", value: "", status: "needs_review" },
  { id: "empty", key: "Empty", value: "" },
  { id: "asked", key: "Hi {0}", value: "Chào", review: { state: "changes_requested", note: "x" } },
  { id: "pending", key: "Pending", value: "Chờ" },
  { id: "bad", key: "Name {0}", value: "Tên", review: { state: "approved" } },
  { id: "good", key: "Good", value: "Tốt", review: { state: "approved" } },
];
const picked = selectRows(rows, { requireApproved: true });
assert.deepEqual(picked.ship.map(row => row.id), ["good"]);
assert.deepEqual(picked.held.map(item => [item.row.id, item.reason]),
  [["gone", "source_missing"], ["changed", "needs_review"], ["asked", "changes_requested"], ["pending", "not_approved"], ["bad", "invalid"]]);
assert.deepEqual(picked.untranslated.map(row => row.id), ["empty"]);
assert.match(picked.held.find(item => item.reason === "invalid").error, /\{0\}/);
assert.deepEqual(selectRows(rows).ship.map(row => row.id), ["pending", "good"], "without requireApproved pending rows ship");
assert.throws(() => selectRows([{ key: "Same", value: "A" }, { key: "Same", value: "B" }]), /translation validation failed: .*duplicate/);
assert.deepEqual(REASONS, ["invalid", "stale", "unmatched", "changes_requested", "needs_review", "source_missing", "not_approved"]);

// ---- sourceReport: bounded ----
const held = [];
for (let s = 0; s < 60; s++) for (let r = 0; r < 30; r++) held.push({ source: "file" + s, id: s + ":" + r, reason: "invalid", error: "tag {0}" });
let report = sourceReport({ shipped: [], held, untranslated: [] });
assert.equal(report.by_source.length, 50);
assert.ok(report.by_source.every(entry => entry.invalid.count === 30 && entry.invalid.ids.length === 20));
assert.deepEqual(report.by_source[0].invalid.ids[0], { id: "0:0", error: "tag {0}" });
assert.equal(report.sources_clean, 0);
report = sourceReport({ shipped: [{ source: "clean", id: "c" }, { source: "file0", id: "x" }], held, untranslated: [{ source: "clean" }] });
assert.equal(report.sources_clean, 1);
assert.ok(!report.by_source.some(entry => entry.source === "clean"));
const first = report.by_source.find(entry => entry.source === "file0");
assert.equal(first.applied, 1);
assert.equal(first.untranslated, 0);
const mixed = sourceReport({ shipped: [], held: [{ source: "a", id: "1", reason: "stale" }, { source: "b", id: "2", reason: "stale" }, { source: "b", id: "3", reason: "changes_requested" }], untranslated: [{ source: "a" }] });
assert.deepEqual(mixed.by_source.map(entry => entry.source), ["b", "a"], "most held first");
assert.deepEqual(mixed.by_source[1], { source: "a", applied: 0, untranslated: 1, stale: { count: 1, ids: ["1"] } });
assert.deepEqual(capIds(["a", "b", "c"], 2), { count: 3, ids: ["a", "b"] });

// ---- rollback texts ----
assert.match(ROLLBACK.patch, /Gỡ cài đặt/);
assert.match(ROLLBACK.inject, /frida_stop/);
assert.match(ROLLBACK.native, /play\.bat/);
for (const text of Object.values(ROLLBACK)) assert.doesNotMatch(text, /render|hiển thị đúng|verified/i);

// ---- proxy payload: invalid rows are left out of the TSV and reported ----
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { initProject } = require("../src/core/project");
const { proxyPayloads } = require("../src/release/package-release");
const { makePeImage } = require("./fixtures/pe-images");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-release-rows-"));
try {
  const game = path.join(root, "game"), work = path.join(root, "project");
  fs.mkdirSync(game); fs.mkdirSync(work);
  fs.writeFileSync(path.join(game, "Game.exe"), makePeImage(64));
  const project = initProject(work, game, { exe: "Game.exe" });
  const dll = Buffer.from("fake dll");
  fs.mkdirSync(path.join(project.root, "adapter"), { recursive: true });
  fs.writeFileSync(path.join(project.root, "adapter", "version.dll"), dll);
  const verified = { file: "adapter/version.dll", sha256: createHash("sha256").update(dll).digest("hex"), destination: "version.dll" };
  const write = strings => fs.writeFileSync(path.join(project.root, project.outputs.translations), JSON.stringify({ strings }));
  write([{ id: "a", key: "Hi {0}", value: "Chào" }, { id: "b", key: "Bye", value: "Tạm biệt" }]);
  const result = proxyPayloads(project, verified);
  assert.equal(result.payloads.length, 2);
  const tsv = result.payloads[1].data.toString("utf8");
  assert.ok(tsv.includes("Tạm biệt") && !tsv.includes("Chào"), "only the valid row is in the TSV");
  assert.equal(result.invalid.count, 1);
  assert.equal(result.invalid.ids[0].id, "a");
  assert.match(result.invalid.ids[0].error, /\{0\}/);
  write([{ id: "a", key: "Hi {0}", value: "Chào" }]);
  assert.throws(() => proxyPayloads(project, verified), /no reviewed translations/);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log("release rows: per-row validation, one reason per held row, bounded per-source report, rollback texts and proxy payload passed");
