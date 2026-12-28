"use strict";
// An agent that is told "continue translating X" must find the existing project instead of asking for the game folder.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, rpgGame, nikkeGame } = require("./fixtures/app-home");
const { temp, home, clean } = makeHome("na-hook-project-list-");
const { App } = require("../src/cli/cli");
const registry = require("../src/core/project-registry");
const { initProject } = require("../src/core/project");

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok - " + name); };
const bin = path.join(__dirname, "..", "bin", "na-hook.js");
const project = (name, game, strings = []) => {
  const root = path.join(temp, name);
  fs.mkdirSync(root);
  initProject(root, game);
  put(path.join(root, "translations.json"), JSON.stringify({ strings }));
  registry.addProjects(root);
  return root;
};
const session = () => { const app = new App(temp); app.project = null; return app; };
/** Several MCP calls in one session without a project; returns the results in order. */
const mcp = (...calls) => {
  const lines = [{ method: "initialize", params: { protocolVersion: "2025-06-18" } }, ...calls.map(([name, args]) => ({ method: "tools/call", params: { name, arguments: args || {} } }))];
  const run = spawnSync(process.execPath, [bin, "mcp"], { cwd: temp, encoding: "utf8", input: lines.map((line, id) => JSON.stringify({ jsonrpc: "2.0", id, ...line })).join("\n") + "\n" });
  const replies = run.stdout.trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  return replies.map(reply => reply.result);
};

try {
  const nikke = nikkeGame(path.join(temp, "Nikke")), hero = rpgGame(path.join(temp, "Hero"));

  test("no projects: the message only asks for a new one", () => {
    assert.throws(() => session().requireProject(), error => /project_init \{game_dir\}/.test(error.message) && !/project_dir/.test(error.message));
    assert.deepEqual(registry.describeProjects(), []);
  });

  const work = project("Nikke-viethoa", nikke.game, [{ id: "a", key: "Hi", value: "Chào" }, { id: "b", key: "Bye", value: "" }]);
  test("tools without a project name the existing ones and how to reopen them", () => {
    const [, status, list, opened, after] = mcp(["project_status"], ["project_list"], ["project_init", { project_dir: work }], ["project_status"]);
    assert.equal(status.isError, true);
    assert.ok(status.content[0].text.includes(work) && /NIKKE/.test(status.content[0].text) && /project_init \{project_dir\}/.test(status.content[0].text), status.content[0].text);
    const { projects, next } = list.structuredContent;
    assert.deepEqual(projects.map(({ updated, ...item }) => item), [{ project_dir: work, game: "NIKKE", game_root: nikke.game, total: 2, translated: 1, untranslated: 1, needs_review: 0, approved: 0 }]);
    assert.ok(!Number.isNaN(Date.parse(projects[0].updated)));
    assert.match(next, /project_init \{project_dir\}/);
    assert.equal(opened.structuredContent.created, false);
    assert.equal(after.structuredContent.project_root, work);
  });
  test("the server instructions start with looking for an existing project", () => {
    const [init] = mcp();
    assert.match(init.instructions.slice(0, 600), /project_list.*do not ask/s);
  });
  test("giving the game folder reopens its project instead of making an empty second one", () => {
    for (const game of [nikke.game, nikke.root]) {
      const made = session().projectInit({ game });
      assert.deepEqual([made.created, made.project_root], [false, work]);
    }
    assert.equal(fs.existsSync(path.join(home, ".na-hook", "projects")), false);
  });
  test("a named project folder still makes a new project; then the choice is the user's", () => {
    const second = path.join(temp, "second");
    assert.equal(session().projectInit({ game: nikke.game, dir: second }).created, true);
    assert.throws(() => session().projectInit({ game: nikke.game }), error => error.message.includes(work) && error.message.includes(second) && /project_dir/.test(error.message));
    registry.hideProject(second);
  });
  test("a game without a project gets a new one", () => assert.equal(session().projectInit({ game: hero }).created, true));
  test("a project whose game is gone or whose file is broken stays in the list, with the reason", () => {
    const gone = rpgGame(path.join(temp, "Gone")), lost = project("lost", gone);
    fs.rmSync(gone, { recursive: true });
    const broken = project("broken", hero);
    fs.writeFileSync(path.join(broken, "translations.json"), "{");
    const items = Object.fromEntries(registry.describeProjects().map(item => [path.basename(item.project_dir), item]));
    assert.match(items.lost.error, /game folder/);
    assert.equal(items.lost.project_dir, lost);
    assert.ok(items.broken.error);
    assert.equal(items["Nikke-viethoa"].translated, 1);
  });
  test("CLI: na-hook project list", () => {
    const run = spawnSync(process.execPath, [bin, "project", "list"], { cwd: temp, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(JSON.parse(run.stdout).projects.some(item => item.project_dir === work));
  });
} finally { clean(); }
console.log("\n" + passed + " passed");
