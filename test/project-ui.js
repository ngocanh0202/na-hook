"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { spawnSync } = require("node:child_process");

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-ui-")));
process.env.HOME = process.env.USERPROFILE = path.join(temp, "home");
fs.mkdirSync(process.env.HOME);

const { initProject, readProject } = require("../src/core/project");
const { readTranslations } = require("../src/core/project-translation");
const { migrateStore } = require("../src/core/translation-store");
const registry = require("../src/core/project-registry");
const { ProjectUi, inputParser } = require("../src/cli/tui");
const { render } = require("../src/cli/tui-screen");

const listFile = path.join(process.env.HOME, ".na-hook", "projects.json");
const strip = text => text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
const screen = (state, options) => render(state, { depth: 1, ...options }).lines.map(strip).join("\n");

function makeProject(dir, rows, name = path.basename(dir)) {
  const game = path.join(temp, "games", name);
  fs.mkdirSync(game, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
  initProject(dir, game);
  if (rows) writeRows(dir, rows);
  return fs.realpathSync(dir);
}
function writeRows(dir, rows) {
  fs.writeFileSync(path.join(dir, "translations.json"), JSON.stringify({ metadata: { revision: 1 }, glossary: [], strings: rows }));
}
const ROWS = [
  { id: "1", key: "a", value: "A", status: "translated", review: { state: "approved" } },
  { id: "2", key: "b", value: "B", status: "translated", review: { state: "changes_requested" } },
  { id: "3", key: "c", value: "", status: "untranslated" },
  { id: "4", key: "d", value: "", status: "needs_review" },
  { id: "5", key: "gone", value: "x", source_missing: true },
];
const COUNTS = { total: 4, translated: 2, untranslated: 2, needs_review: 2, approved: 1 };

async function main() {
  // ---- list ----
  assert.deepEqual(registry.listProjects(), []);
  assert.equal(fs.existsSync(listFile), false, "listing writes nothing");
  const work = path.join(temp, "work");
  const alpha = makeProject(path.join(work, "Alpha"), ROWS);
  const beta = makeProject(path.join(work, "Beta"));
  const auto = makeProject(path.join(process.env.HOME, ".na-hook", "projects", "Auto"));
  assert.deepEqual(registry.listProjects(), [auto], "default project folder is listed without being added");
  assert.deepEqual(registry.addProjects(path.join(temp, "games")), []);
  assert.deepEqual(registry.addProjects(work).sort(), [alpha, beta], "a parent folder adds its direct projects");
  registry.addProjects(alpha);
  assert.deepEqual(registry.listProjects(), [alpha, auto, beta], "no duplicates");
  registry.hideProject(auto);
  registry.hideProject(beta);
  registry.rememberProject(readProject(beta));
  assert.deepEqual(registry.listProjects(), [alpha], "hidden projects stay hidden when merely opened");
  assert.ok(fs.existsSync(path.join(beta, "na-hook.project.json")), "hiding deletes nothing");
  registry.addProjects(beta);
  assert.deepEqual(registry.listProjects(), [alpha, beta], "adding shows it again");
  const gamma = makeProject(path.join(work, "Gamma"));
  registry.rememberProject(readProject(gamma));
  assert.ok(registry.listProjects().includes(gamma), "opened projects are remembered");
  assert.equal(registry.rememberProject(null), null);
  registry.hideProject(gamma);

  const saved = fs.readFileSync(listFile, "utf8");
  fs.writeFileSync(listFile, "{broken");
  assert.throws(() => registry.listProjects(), /invalid project list/);
  assert.throws(() => registry.addProjects(alpha), /invalid project list/);
  registry.rememberProject(readProject(gamma));
  assert.equal(fs.readFileSync(listFile, "utf8"), "{broken", "a damaged list is never overwritten");
  fs.writeFileSync(listFile, saved);

  // Projects in the temp folder are not remembered when the home folder is a real one.
  const realHome = os.homedir;
  os.homedir = () => path.join(path.parse(temp).root, "na-hook-no-such-home");
  try {
    registry.rememberProject(readProject(gamma));
    assert.equal(fs.existsSync(os.homedir()), false);
  } finally { os.homedir = realHome; }

  // ---- progress ----
  assert.deepEqual(registry.projectProgress(alpha), COUNTS);
  assert.equal(registry.projectProgress(beta).total, 0, "no translation file yet");
  const project = readProject(alpha);
  migrateStore(project, path.join(alpha, "translations.json"), readTranslations, 512);
  assert.deepEqual(registry.projectProgress(alpha), COUNTS, "multipart store counts the same");
  writeRows(alpha, ROWS);
  const stamp = registry.progressStamp(alpha);
  assert.equal(registry.progressStamp(alpha), stamp);

  // ---- screen ----
  const state = { items: [], selected: null, mode: "list", query: "", input: "", message: "" };
  assert.match(screen(state), /Bấm “Thêm project”/);
  const item = (root, progress, error = null) => ({ root, progress, error });
  state.items = [item("/p/Một", { total: 10024, translated: 8120, untranslated: 1904, needs_review: 37, approved: 5200 }),
    item("/p/\x1b[2JEvil\u202e", null, "không thấy thư mục game"), item("/p/日本語ゲーム", { total: 1000, translated: 999, untranslated: 1, needs_review: 0, approved: 0 })];
  state.selected = "/p/Một";
  const shown = screen(state);
  assert.match(shown, /❯ Một +█████████░░░  81% +8\.120\/10\.024/);
  assert.match(shown, /Chưa dịch 1\.904 · Cần xem lại 37 · Đã duyệt 5\.200/);
  assert.match(shown, /99%/, "one row left is not 100%");
  assert.match(shown, /⚠ không thấy thư mục game/);
  assert.doesNotMatch(shown, /[\x1b\u202e]/, "folder names cannot send terminal sequences");
  state.items.push(...Array.from({ length: 50 }, (_, i) => item("/p/" + "Tên rất dài ".repeat(12) + i, null)));
  for (const selected of [0, 25, 52]) for (const [cols, rows] of [[80, 24], [40, 12], [20, 8], [200, 60]]) {
    state.selected = state.items[selected].root;
    const view = render(state, { cols, rows, depth: 1 }), lines = view.lines.map(strip);
    for (const z of view.zones) assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= cols && z.y + z.h <= rows, cols + "x" + rows + " zone " + z.id + " is on screen");
    for (const id of ["open", "edit", "hide", "add", "quit"]) assert.ok(view.zones.some(z => z.id === id), cols + "x" + rows + " has button " + id);
    assert.ok(lines.length <= rows, cols + "x" + rows + " fits the height");
    assert.ok(lines.some(text => text.includes("❯")), cols + "x" + rows + " shows the selection");
    for (const text of lines) {
      const wide = (text.match(/[\u3040-\u9fff]/g) || []).length;
      assert.ok([...text].length + wide < cols, cols + "x" + rows + " fits the width: " + text);
    }
  }

  for (const mode of ["add", "menu"]) for (const [cols, rows] of [[80, 24], [40, 12], [20, 8]]) {
    const view = render({ ...state, mode }, { cols, rows });
    assert.ok(view.lines.length <= rows);
    assert.ok(!view.zones.some(z => ["row", "open", "quit"].includes(z.id)), "a dialog blocks the screen behind it");
  }

  // ---- input parsing ----
  const seen = [];
  const parser = inputParser({ onMouse: e => seen.push(e), onText: t => seen.push(t), onEscape: () => seen.push("ESC") });
  for (const part of ["a\x1b[<0;1", "0;5Mb", "\x1b[<65;1;2M\x1b[B", "\x1b", "[A"]) parser.push(Buffer.from(part));
  const accent = Buffer.from("é");
  parser.push(accent.subarray(0, 1)); parser.push(accent.subarray(1));
  parser.push(Buffer.from("\x1b"));
  await new Promise(r => setTimeout(r, 120));
  assert.deepEqual(seen, ["a", { code: 0, x: 9, y: 4, down: true }, "b", { code: 65, x: 0, y: 1, down: true }, "\x1b[B", "\x1b[A", "é", "ESC"]);

  // ---- keys, through real keypress parsing ----
  const input = new PassThrough(), output = new PassThrough();
  let raw = null, written = "";
  input.setRawMode = value => { raw = value; };
  output.columns = 100; output.rows = 24;
  output.on("data", data => { written += data; });
  const opened = [], edited = [];
  const ui = new ProjectUi({ input, output, open: async target => { opened.push(target); },
    edit: async root => { edited.push(root); return { url: "http://127.0.0.1:1/" }; } });
  const until = async (check, label) => {
    for (const end = Date.now() + 8000; Date.now() < end;) { if (check()) return; await new Promise(r => setTimeout(r, 10)); }
    assert.fail("timed out: " + label + "\n" + strip(written).slice(-1500));
  };
  const send = async text => { input.write(text); await new Promise(r => setTimeout(r, 20)); };
  let ended = false;
  const done = ui.run().then(() => { ended = true; });
  assert.equal(raw, true);
  await until(() => ui.state.items.every(x => x.progress), "progress loads");
  assert.equal(ui.state.selected, alpha);
  await send("\r");
  assert.deepEqual(opened, [alpha]);
  await send("\x1b[B");
  assert.equal(ui.state.selected, beta);
  await send("e"); await send("E");
  assert.deepEqual(edited, [beta], "one editor per project");
  assert.deepEqual(opened.slice(1), ["http://127.0.0.1:1/", "http://127.0.0.1:1/"]);
  await send("/alq");
  assert.equal(ended, false, "letters typed in search are not commands");
  await send("\x7f\x7fl");
  await send("pha\r");
  assert.equal(ui.state.query, "alpha");
  assert.equal(ui.state.selected, alpha);
  await send("/"); await send("\x1b"); await new Promise(r => setTimeout(r, 80));
  assert.equal(ui.state.query, "");

  await send("a"); await send(path.join(temp, "nowhere") + "\r");
  assert.match(ui.state.message, /Không thấy na-hook\.project\.json/);
  await send("a"); await send('"' + gamma + '"\r');
  assert.equal(ui.state.selected, gamma, "a quoted, pasted path is added and selected");
  await send("d");
  assert.ok(!ui.state.items.some(x => x.root === gamma));
  assert.equal(ui.state.selected, beta, "selection moves to a neighbour");

  // ---- mouse ----
  const mouse = async (id, arg, code = 0, end = "M") => {
    const z = [...ui.zones].reverse().find(q => q.id === id && (arg === undefined || q.arg === arg));
    assert.ok(z, "zone " + id + " exists");
    await send("\x1b[<" + code + ";" + (z.x + 2) + ";" + (z.y + 1) + end);
  };
  opened.length = 0;
  await mouse("row", alpha); await mouse("row", alpha, 0, "m");
  assert.equal(ui.state.selected, alpha);
  assert.deepEqual(opened, [], "one click only selects");
  await mouse("row", alpha);
  assert.deepEqual(opened, [alpha], "double click opens");
  await mouse("row", beta); await mouse("open");
  assert.deepEqual(opened, [alpha, beta]);
  await mouse("edit");
  assert.equal(opened.length, 3);
  await send("\x1b[<64;5;5M");
  assert.equal(ui.state.selected, alpha, "wheel moves the selection");
  await mouse("quit", undefined, 35);
  assert.equal(ui.state.hover.id, "quit", "hover does not click");
  assert.equal(ended, false);
  await mouse("row", beta, 2);
  assert.equal(ui.state.mode, "menu", "right click opens commands");
  assert.equal(ui.state.selected, beta);
  await mouse("dialog");
  assert.equal(ui.state.mode, "menu", "clicking inside a dialog keeps it open");
  await send("\x1b[<0;1;1M");
  assert.equal(ui.state.mode, "list", "clicking outside closes it");
  await mouse("add"); await send(gamma); await mouse("confirm");
  assert.equal(ui.state.selected, gamma);
  await mouse("hide");
  assert.ok(!ui.state.items.some(x => x.root === gamma));
  await mouse("search"); await send("beta\r");
  assert.equal(ui.state.selected, beta);
  await send("\x10");
  assert.equal(ui.state.mode, "menu", "ctrl+p opens commands");
  await mouse("close"); await send("/\x15\r");
  assert.equal(ui.state.query, "");

  // Live update, and a game folder that disappears and comes back.
  const alphaItem = ui.state.items.find(x => x.root === alpha);
  writeRows(alpha, ROWS.map(row => ({ ...row, value: "done!" })));
  await until(() => alphaItem.progress?.translated === 4, "progress follows the file");
  fs.renameSync(path.join(temp, "games", "Alpha"), path.join(temp, "games", "Moved"));
  await until(() => alphaItem.error === "không thấy thư mục game", "missing game folder is reported");
  fs.renameSync(path.join(temp, "games", "Moved"), path.join(temp, "games", "Alpha"));
  await until(() => alphaItem.progress, "recovers");

  ui.open = async () => { throw new Error("no file manager"); };
  await send("\r");
  assert.match(ui.state.message, /Lỗi: no file manager/);
  await mouse("quit");
  await done;
  assert.equal(raw, false);
  assert.ok(written.endsWith("\x1b[?1006l\x1b[?1003l\x1b[?1000l\x1b[?25h\x1b[?1049l"), "terminal is restored");

  // ---- command ----
  const cli = args => spawnSync(process.execPath, [path.join(__dirname, "..", "bin", "na-hook.js"), ...args], { encoding: "utf8", timeout: 30000 });
  const piped = cli(["ui"]);
  assert.equal(piped.status, 1);
  assert.match(piped.stderr, /terminal/);
  assert.equal(cli(["ui", "--help"]).status, 0);
  console.log("project UI tests passed");
}

main().then(() => 0, error => { console.error(error); return 1; }).then(code => {
  fs.rmSync(temp, { recursive: true, force: true });
  if (code) process.exit(code);   // a failed run leaves the UI timers alive
});
