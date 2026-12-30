"use strict";
// A project of another computer through the MCP server and the browser editor.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");
const { makeHome, rpgGame } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-remote-mcp-");
const { shareProject } = require("../src/remote/share");
const store = require("../src/remote/store");
const { openRemote, startRemoteEditor } = require("../src/remote/project");
const { runOperation } = require("../src/remote/operations");
const { initProject } = require("../src/core/project");
const { mergeSourceEntries, readTranslations } = require("../src/core/project-translation");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const make = name => { const root = path.join(temp, name); fs.mkdirSync(root); const project = initProject(root, rpgGame(path.join(temp, name + "-game"))); mergeSourceEntries(project, "a.json", [{ locator: "1", value: "Hello from " + name }]); return project; };
const project = make("Shared"), local = make("Local");
const rows = () => readTranslations(path.join(project.root, "translations.json")).strings;

(async () => {
  const notes = "## Tiến độ và bàn giao\n- Seven Arbiters = Thất Phán Quan\n";
  fs.writeFileSync(path.join(project.root, "AGENTS.md"), notes + "- Thư mục: " + project.root + "\n");
  let share = await shareProject(project, { mode: "wifi", interfaces: { lan: [{ family: "IPv4", address: "127.0.0.1" }] } });
  const { id } = await store.addRemote(share.code, "Lan"), dir = "remote:" + id;

  await test("an agent finds the project, translates it, and is told what cannot be done from here", async () => {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "bin", "na-hook.js"), "mcp"], { cwd: temp });
    let rest = "", last = 0; const waiting = new Map();
    child.stdout.setEncoding("utf8").on("data", text => { const lines = (rest + text).split("\n"); rest = lines.pop(); for (const line of lines) { const reply = JSON.parse(line); waiting.get(reply.id)(reply.result); } });
    const send = (method, params) => new Promise(resolve => { waiting.set(++last, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: last, method, params }) + "\n"); });
    const tool = async (name, args = {}) => { const { isError, content } = await send("tools/call", { name, arguments: args }); let data = null; try { data = JSON.parse(content[0].text); } catch { /* an error message */ } return { isError, text: content[0].text, data }; };
    try {
      await send("initialize", { protocolVersion: "2025-06-18" });
      const listed = (await tool("project_list")).data.on_other_computers;
      assert.deepEqual(listed.map(item => [item.project_dir, item.name]), [[dir, "Shared"]]);
      const opened = await tool("project_init", { project_dir: dir });
      assert.equal(opened.data.progress.total, 1, opened.text);
      assert(opened.data.guide.content.length > 0);
      assert.equal(opened.data.agents_md, notes + "- Thư mục: …\n");
      assert.match(opened.data.next, /agents_md is the project's AGENTS\.md/);
      const batch = (await tool("translation_batch", { limit: 5 })).data;
      assert.equal(batch.items[0].key, "Hello from Shared");
      const entry = { id: batch.items[0].id, value: "Xin chào" };
      assert.match((await tool("translation_apply", { revision: batch.revision, entries: [{ ...entry, review: { state: "approved" } }] })).text, /come from the human/);
      assert.equal((await tool("translation_apply", { revision: batch.revision, entries: [entry] })).data.applied, 1);
      assert.equal(rows()[0].value, "Xin chào");
      assert.equal((await tool("project_status")).data.progress.translated, 1);
      assert.equal((await tool("validate_translations", { translation_file: "x" })).data.valid, true);
      assert.equal((await tool("translation_batch", { translation_file: "C:/x.json" })).isError, true);
      const stale = await tool("translation_guide", { content: "x", expected_hash: "old" });
      assert(stale.isError && /Current guide \(hash/.test(stale.text), stale.text);
      for (const name of ["project_extract", "patch_build", "nikke_apply", "frida_spawn", "list_files", "site_publish", "translation_machine"]) {
        const refused = await tool(name);
        assert(refused.isError && /is on another computer/.test(refused.text), name + ": " + refused.text);
      }
      const editor = (await tool("translation_editor")).data;
      assert.match(editor.url, /^http:\/\/127\.0\.0\.1:/);
      assert.equal((await tool("translation_editor", { stop: true })).data.stopped, true);
      // Back to a project of this computer.
      assert.equal((await tool("project_init", { project_dir: local.root })).isError, false);
      assert.equal((await tool("translation_batch", {})).data.items[0].key, "Hello from Local");
      assert.equal((await tool("project_init", { project_dir: "remote:0000000000000000" })).isError, true);
    } finally { child.kill(); }
  });

  await test("without AGENTS.md, or with an older na-hook on the other side, the project still opens", async () => {
    const { remoteTool } = require("../src/remote/mcp"), file = path.join(project.root, "AGENTS.md");
    const open = async () => (await remoteTool({}, "project_init", { project_dir: dir })).data;
    fs.unlinkSync(file);
    assert.deepEqual([(await open()).agents_md, /could not be read/.test((await open()).next)], [null, true]);
    fs.writeFileSync(file, "x".repeat(70000));
    assert.deepEqual([(await open()).agents_md.length, (await open()).agents_md_truncated], [65536, true]);
    const { RemoteClient } = require("../src/remote/client"), call = RemoteClient.prototype.call;
    // What a version without this request answers.
    const { error } = await runOperation(project, "agents.unknown", {}, {});
    RemoteClient.prototype.call = function (op, params) { return op === "agents.read" ? Promise.reject(Object.assign(new Error(error.message), { code: error.code, remote: true })) : call.call(this, op, params); };
    try { const old = await open(); assert.deepEqual([old.agents_md, old.progress.total], [null, 1]); } finally { RemoteClient.prototype.call = call; }
  });

  await test("the editor reads and saves on the other computer, and never claims a save that failed", async () => {
    let saves = 0;
    const editor = await startRemoteEditor(openRemote(dir), { onSaved: () => saves++ });
    const get = async () => (await fetch(editor.url + "translations?only=all")).json();
    const patch = body => fetch(editor.url + "translations", { method: "PATCH", headers: { "Content-Type": "application/json", Origin: editor.url.slice(0, -1), "X-Na-Hook-Token": editor.token }, body: JSON.stringify(body) });
    assert.match(await (await fetch(editor.url)).text(), /editor\.js/);
    const data = await get(), [row] = data.items;
    const saved = await patch({ revision: data.revision, entries: [{ id: row.id, expected_value: row.value, value: "Chào", review: { state: "approved" } }] });
    assert.equal((await saved.json()).applied, 1);
    assert.deepEqual([rows()[0].value, rows()[0].review.by, saves], ["Chào", "Lan", 1]);
    await share.close();
    const failed = await patch({ revision: data.revision + 1, entries: [{ id: row.id, expected_value: "Chào", value: "Mất" }] });
    assert.equal(failed.status, 400);
    assert.match((await failed.json()).error, /^Không kết nối được/);
    assert.equal(saves, 1);
    share = await shareProject(project, { mode: "wifi", interfaces: { lan: [{ family: "IPv4", address: "127.0.0.1" }] } });
    assert.equal((await get()).items[0].value, "Chào");
    await editor.close(); await share.close();
  });

  console.log("\n" + passed + " remote MCP and editor tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { clean(); process.exit(); });
