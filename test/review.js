"use strict";
// Review round trip: project_init over MCP, review decisions, batch filters, CSV / PO / review-HTML
// import, runtime captures into the project, release selection and the MCP translation_editor.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { initProject, readProject, writeJsonAtomic } = require("../src/core/project");
const pt = require("../src/core/project-translation");
const review = require("../src/core/review");
const { TranslateModule } = require("../src/core/translate");
const { App } = require("../src/cli/cli");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-review-"));
const game = path.join(root, "Game");
const dir = path.join(root, "Project");
fs.mkdirSync(game);
fs.writeFileSync(path.join(game, "Game.exe"), "MZ");

const get = url => new Promise((resolve, reject) => {
  http.get(url, res => { let text = ""; res.setEncoding("utf8"); res.on("data", c => { text += c; }); res.on("end", () => resolve({ status: res.statusCode, text })); }).on("error", reject);
});
const quiet = fn => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };

function seed(project) {
  const file = path.join(project.root, project.outputs.translations);
  writeJsonAtomic(file, { metadata: { revision: 3 }, glossary: [], strings: [
    { id: "a", key: "Hello {0}", value: "", tags: ["{0}"], status: "untranslated", source_ref: { path: "data/a.json", locator: "/0" } },
    { id: "b", key: "Start", value: "Bắt đầu", status: "translated", source_ref: { path: "data/a.json", locator: "/1" } },
    { id: "c", key: "Quit", value: "Thoát", status: "translated", source_ref: { path: "data/a.json", locator: "/2" } },
  ] });
  return file;
}

async function mcpSession(env, cwd, fn) {
  const child = spawn(process.execPath, [path.resolve(__dirname, "../bin/na-hook.js"), "mcp"], { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  lines.on("line", line => { const reply = JSON.parse(line); pending.get(reply.id)?.(reply); });
  let next = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error("no MCP reply to " + method)), 10000);
    pending.set(id, reply => { clearTimeout(timer); pending.delete(id); resolve(reply); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tool = async (name, args, expectError = false) => {
    const result = (await call("tools/call", { name, arguments: args || {} })).result;
    assert.equal(result.isError, expectError, name + ": " + result.content[0].text);
    return expectError ? result.content[0].text : (result.structuredContent ?? JSON.parse(result.content[0].text));
  };
  const closed = new Promise(resolve => child.once("close", resolve));
  try {
    await call("initialize", { protocolVersion: "2025-06-18" });
    await fn(tool, call);
  } finally {
    child.stdin.end();
    await closed;
  }
}

async function run() {
  // ---- project_init over MCP (no project, no NA_HOOK_WORKDIR) ----
  const env = { NA_HOOK_WORKDIR: "", NA_HOOK_DIR: "" };
  await mcpSession(env, root, async (tool, call) => {
    const names = (await call("tools/list", {})).result.tools.map(t => t.name);
    for (const name of ["project_init", "translation_editor", "translation_review_export", "translation_import", "project_import_captures"]) assert.ok(names.includes(name), name);
    assert.match(await tool("project_status", {}, true), /project_init/);
    const created = await tool("project_init", { game_dir: game, project_dir: dir });
    assert.equal(created.created, true);
    assert.equal(created.project_root, fs.realpathSync(dir));
    assert.equal((await tool("project_status")).game_root, fs.realpathSync(game));
    const again = await tool("project_init", { project_dir: dir });
    assert.equal(again.created, false);
    const other = path.join(root, "Other");
    fs.mkdirSync(other);
    assert.match(await tool("project_init", { game_dir: other, project_dir: dir }, true), /already bound/);
  });
  const project = readProject(dir);
  const file = seed(project);

  // ---- review decisions ----
  let r = pt.applyProjectTranslations(project, { revision: 3, entries: [{ id: "a", review: { state: "approved" } }] });
  assert.match(r.rejected[0].errors[0], /nothing to approve/);
  r = pt.applyProjectTranslations(project, { revision: 3, entries: [
    { id: "b", review: { state: "approved", by: "Lan" } },
    { id: "c", review: { state: "changes_requested", note: "Dùng 'Thoát game'" } },
    { id: "a", review: { state: "bogus" } },
  ] });
  assert.equal(r.applied, 2);
  assert.match(r.rejected[0].errors[0], /approved or changes_requested/);
  let data = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(data.strings[1].review.state, "approved");
  assert.equal(data.strings[1].review.by, "Lan");
  assert.equal(data.strings[2].review.note, "Dùng 'Thoát game'");
  assert.deepEqual(pt.reviewSummary(data.strings), { translated: 2, approved: 1, pending: 0, changes_requested: 1 });
  assert.equal(pt.isReleasable(data.strings[2]), false, "changes requested is never shipped");
  assert.equal(pt.isReleasable(data.strings[1], { requireApproved: true }), true);

  // filters + query
  const only = name => pt.batchProjectTranslations(project, { only: name, limit: 50 }).items.map(item => item.id);
  assert.deepEqual(only("changes_requested"), ["c"]);
  assert.deepEqual(only("approved"), ["b"]);
  assert.deepEqual(only("unreviewed"), []);
  assert.deepEqual(pt.batchProjectTranslations(project, { only: "all", query: "THOÁT" }).items.map(i => i.id), ["c"]);
  assert.throws(() => pt.batchProjectTranslations(project, { only: "nope" }), /only must be one of/);

  // a new value clears the earlier decision
  const rev = JSON.parse(fs.readFileSync(file, "utf8")).metadata.revision;
  r = pt.applyProjectTranslations(project, { revision: rev, entries: [{ id: "c", value: "Thoát game" }] });
  assert.equal(r.applied, 1);
  data = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(data.strings[2].review, undefined);
  assert.deepEqual(only("unreviewed"), ["c"]);

  // ---- CSV round trip (translator) ----
  const app = new App();
  app.project = project; app.gameDir = project.game_root;
  quiet(() => app.exportTranslations({ out: "tr.csv", from: project.outputs.translations }));
  const csvText = fs.readFileSync(path.join(dir, "tr.csv"), "utf8");
  const csvRows = review.parseCsv(csvText);
  assert.deepEqual(csvRows[0], ["key", "value", "tags", "source_function", "id", "review", "note"]);
  const edited = csvRows.map((row, i) => i === 0 ? row : row[4] === "a" ? [row[0], "Xin chào {0}", ...row.slice(2)] : row[4] === "c" ? [row[0], "", ...row.slice(2)] : row);
  const csvOut = "﻿" + edited.map(row => row.map(f => /[",\r\n]/.test(f) ? '"' + f.replace(/"/g, '""') + '"' : f).join(",")).join("\r\n");
  fs.writeFileSync(path.join(dir, "tr-done.csv"), csvOut);
  r = quiet(() => app.importTranslations({ file: "tr-done.csv" }));
  assert.equal(r.format, "csv");
  assert.equal(r.rejected.length, 0, JSON.stringify(r));
  data = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(data.strings[0].value, "Xin chào {0}");
  assert.equal(data.strings[2].value, "Thoát game", "an empty CSV value never clears a translation");
  // broken placeholder in CSV is rejected
  fs.writeFileSync(path.join(dir, "bad.csv"), "key,value,id\nHello {0},Xin chào,a\n");
  r = quiet(() => app.importTranslations({ file: "bad.csv" }));
  assert.equal(r.rejected.length, 1);

  // ---- PO round trip: msgctxt = id, fuzzy skipped, source changed -> conflict ----
  quiet(() => app.exportTranslations({ out: "tr.po", from: project.outputs.translations }));
  const po = fs.readFileSync(path.join(dir, "tr.po"), "utf8");
  assert.match(po, /msgctxt "a"\nmsgid "Hello \{0\}"/);
  fs.writeFileSync(path.join(dir, "tr-done.po"), [
    'msgid ""', 'msgstr ""', '"Language: vi\\n"', "",
    'msgctxt "b"', 'msgid "Start"', 'msgstr "Bắt "', '"đầu chơi"', "",
    "#, fuzzy", 'msgctxt "c"', 'msgid "Quit"', 'msgstr "Bỏ"', "",
    'msgctxt "a"', 'msgid "Hello {0} old"', 'msgstr "Chào {0}"', "",
  ].join("\n"));
  r = quiet(() => app.importTranslations({ file: "tr-done.po" }));
  assert.equal(r.fuzzy_skipped, 1);
  assert.equal(r.applied, 1);
  assert.equal(r.conflicts.length, 1);
  assert.match(r.conflicts[0].reason, /source text changed/);
  data = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(data.strings[1].value, "Bắt đầu chơi");
  assert.equal(data.strings[1].review, undefined, "translator edit clears the approval");

  // ---- standalone review HTML ----
  data.strings.push({ id: "d", key: "Tip: </script> here", value: "Mẹo: </script> đây", status: "translated" });
  writeJsonAtomic(file, data);
  const exported = quiet(() => app.exportReview({ out: "review/r.html", only: "all" }));
  assert.equal(exported.entries, 4);
  const html = fs.readFileSync(exported.html_path, "utf8");
  const block = /<script id="na-hook-data" type="application\/json">([^]*?)<\/script>/.exec(html);
  assert.ok(block, "data block embedded");
  assert.ok(!/<\/script/i.test(block[1]), "data cannot close the script element");
  const payload = JSON.parse(block[1]);
  assert.equal(payload.project_id, project.project_id);
  assert.equal(payload.items.find(item => item.id === "d").value, "Mẹo: </script> đây");
  assert.ok(!html.includes("{{NA_HOOK_SESSION_TOKEN}}"));
  assert.ok(!html.includes('src="/editor.js"'));
  const inline = /<script>\n([^]*)\n<\/script>\n<\/body>/.exec(html);
  assert.ok(inline, "editor script inlined");
  new Function(inline[1]);   // parses
  assert.throws(() => quiet(() => app.exportReview({ out: "review/x.html", only: "approved" })), /no entries match/);

  // the reviewer's result file -> import
  const current = JSON.parse(fs.readFileSync(file, "utf8"));
  const result = { format: "na-hook-review", version: 1, project_id: project.project_id, revision: payload.revision, reviewer: "Minh", entries: [
    { id: "a", key: "Hello {0}", expected_value: "Xin chào {0}", review: { state: "approved" } },
    { id: "c", key: "Quit", expected_value: "Thoát game", value: "Thoát trò chơi", review: { state: "approved", note: "đã sửa" } },
    { id: "b", key: "Start", expected_value: "stale value", review: { state: "approved" } },
  ] };
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result));
  r = quiet(() => app.importTranslations({ file: "result.json" }));
  assert.equal(r.format, "review");
  assert.equal(r.applied, 2);
  assert.equal(r.conflicts.length, 1, "value changed since export");
  data = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(data.strings[0].review.by, "Minh");
  assert.equal(data.strings[2].value, "Thoát trò chơi");
  assert.equal(data.strings[2].review.state, "approved");
  assert.equal(data.strings[2].review.note, "đã sửa");
  assert.ok(current.metadata.revision < data.metadata.revision);
  fs.writeFileSync(path.join(dir, "foreign.json"), JSON.stringify({ ...result, project_id: "other" }));
  assert.throws(() => quiet(() => app.importTranslations({ file: "foreign.json" })), /another project/);

  // ---- runtime captures into the project ----
  app.fc.captures.push([1, "TMP_Text.set_text", "New Game"], [2, "TMP_Text.set_text", "Start"], [3, "x", "New Game"]);
  r = quiet(() => app.importCaptures({ from: "captures" }));
  assert.equal(r.added, 1);
  assert.equal(r.skipped, 2);
  quiet(() => app.exportTranslations({ out: "translations.json", from: "captures" }));
  data = JSON.parse(fs.readFileSync(file, "utf8"));
  const runtime = data.strings.filter(row => row.origin === "runtime");
  assert.equal(runtime.length, 1, "export_translations in project mode merges like project_import_captures");
  assert.ok(runtime[0].id);
  assert.equal(pt.batchProjectTranslations(project, { only: "untranslated" }).items[0].origin, "runtime");

  // ---- plain translations.json (no project) import ----
  const plain = path.join(root, "plain.json");
  fs.writeFileSync(plain, JSON.stringify({ strings: [{ key: "Yes", value: "" }] }));
  const pr = review.importIntoFile(plain, review.csvEntries("key,value,review\nYes,Có,approved\nNo,Không,\n"));
  assert.equal(pr.applied, 1);
  assert.deepEqual(pr.unknown, ["No"]);
  assert.equal(JSON.parse(fs.readFileSync(plain, "utf8")).strings[0].review.state, "approved");

  // ---- MCP translation_editor + agent cannot approve ----
  await mcpSession({ NA_HOOK_WORKDIR: dir, NA_HOOK_DIR: game }, root, async tool => {
    const started = await tool("translation_editor");
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const again = await tool("translation_editor");
    assert.equal(again.url, started.url, "reused");
    const page = await get(started.url);
    assert.equal(page.status, 200);
    assert.match(page.text, /Duyệt/);
    const rows = JSON.parse((await get(started.url + "translations?only=approved&q=" + encodeURIComponent("TRÒ"))).text);
    assert.deepEqual(rows.items.map(item => item.id), ["c"]);
    const batch = await tool("translation_batch", { only: "approved" });
    assert.ok(batch.items.length >= 2);
    assert.match(await tool("translation_apply", { revision: batch.revision, entries: [{ id: "a", value: "x {0}", review: { state: "approved" } }] }, true), /come from the human/);
    assert.deepEqual(await tool("translation_editor", { stop: true }), { stopped: true });
    await assert.rejects(get(started.url));
  });

  // stale project editor assets are refreshed
  const { materializeEditor } = require("../src/editor/server");
  fs.writeFileSync(path.join(dir, "editor", "editor.js"), "old");
  materializeEditor(project);
  assert.equal(fs.readFileSync(path.join(dir, "editor", "editor.js"), "utf8"), fs.readFileSync(path.join(__dirname, "../src/editor/editor.js"), "utf8"));

  assert.deepEqual(fs.readdirSync(game), ["Game.exe"], "nothing written into the game");
  console.log("Review: project_init, review decisions, filters, CSV/PO/review-HTML import, runtime captures, translation_editor passed");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) {}
});
