"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");
const { initProject, writeJsonAtomic } = require("../src/core/project");

assert.ok(fs.existsSync(path.join(__dirname, "../src/editor/server.js")), "project editor server is available");
const { startEditor } = require("../src/editor/server");

function request(url, route, method = "GET", payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const body = payload == null ? "" : JSON.stringify(payload);
    const req = http.request(new URL(route, url), { method, headers: { "Content-Length": Buffer.byteLength(body), ...headers } }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

function tool(cwd, name, args) {
  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } },
  ];
  const child = spawnSync(process.execPath, [path.join(__dirname, "../bin/na-hook.js"), "mcp"], {
    cwd, input: requests.map(value => JSON.stringify(value)).join("\n") + "\n", encoding: "utf8", timeout: 5000,
  });
  assert.equal(child.status, 0, child.stderr);
  const reply = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(value => value.id === 2)?.result;
  assert.ok(reply && !reply.isError, JSON.stringify(reply));
  return JSON.parse(reply.content[0].text);
}

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-editor-"));
  const game = path.join(root, "game");
  const dir = path.join(root, "project");
  for (const target of [game, dir]) fs.mkdirSync(target);
  let editor;
  try {
    const project = initProject(dir, game);
    const filename = path.join(dir, project.outputs.translations);
    writeJsonAtomic(filename, { metadata: { revision: 6 }, strings: [
      { id: "id-a", key: "Hello {0}", value: "", tags: ["{0}"], status: "untranslated" },
      { id: "id-b", key: "Welcome", value: "Chào mừng", tags: [], status: "translated" },
    ] });
    editor = await startEditor(project);
    assert.equal(new URL(editor.url).hostname, "127.0.0.1");
    const page = await request(editor.url, "/");
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(editor.token));
    const batch = await request(editor.url, "/translations?limit=1&only=all");
    assert.equal(batch.status, 200, batch.text);
    assert.equal(JSON.parse(batch.text).items.length, 1);
    assert.equal(JSON.parse(batch.text).revision, 6);
    const payload = { revision: 6, entries: [{ id: "id-a", value: "Xin chào {0}" }] };
    assert.equal((await request(editor.url, "/translations", "PATCH", payload)).status, 403);
    const authorized = { Origin: new URL(editor.url).origin, "X-Na-Hook-Token": editor.token, "Content-Type": "application/json" };
    const rejected = await request(editor.url, "/translations", "PATCH", { revision: 6, entries: [{ id: "id-a", value: "Thiếu biến" }] }, authorized);
    assert.equal(JSON.parse(rejected.text).rejected.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(filename, "utf8")).strings[0].value, "");
    const allowed = await request(editor.url, "/translations", "PATCH", payload, authorized);
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal(JSON.parse(allowed.text).applied, 1);
    assert.equal(JSON.parse(fs.readFileSync(filename, "utf8")).strings[0].value, "Xin chào {0}");
    const observed = tool(dir, "translation_batch", { only: "all" });
    assert.equal(observed.items.find(item => item.id === "id-a").value, "Xin chào {0}");
    const agentWrite = tool(dir, "translation_apply", { revision: observed.revision, entries: [{ id: "id-b", value: "Chào bạn" }] });
    assert.equal(agentWrite.applied, 1);
    const afterAgent = JSON.parse((await request(editor.url, "/translations?only=all")).text);
    assert.equal(afterAgent.items.find(item => item.id === "id-b").value, "Chào bạn");
    assert.equal((await request(editor.url, "/na-hook.project.json")).status, 404);
    console.log("Editor paging, token/origin, validation, and saved translation checks passed");
  } finally {
    if (editor) await editor.close();
    assert.equal(path.dirname(root), os.tmpdir());
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const CLI = path.join(__dirname, "..", "bin", "na-hook.js");
const cliEnv = () => { const env = { ...process.env }; delete env.NA_HOOK_WORKDIR; return env; };

/** `na-hook translate edit --project <dir>` serves the editor until stopped. */
function cliEditorUrl(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, "translate", "edit", ...args], { cwd, env: cliEnv() });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("no URL within 15s: " + out + err)); }, 15000);
    child.stdout.on("data", chunk => {
      out += chunk;
      const url = /^http:\/\/127\.0\.0\.1:\d+\/$/m.exec(out);
      if (url && /Ctrl\+C/.test(out)) { clearTimeout(timer); resolve({ url: url[0], out, child }); }
    });
    child.stderr.on("data", chunk => { err += chunk; });
    child.once("exit", code => { clearTimeout(timer); reject(new Error("exited " + code + ": " + out + err)); });
  });
}

async function runCli() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-editor-cli-"));
  const game = path.join(root, "game"), dir = path.join(root, "project"), empty = path.join(root, "empty");
  for (const target of [game, dir, empty]) fs.mkdirSync(target);
  let child;
  try {
    initProject(dir, game);
    const started = await cliEditorUrl(["--project", dir], empty);
    child = started.child;
    assert.equal((await request(started.url, "/")).status, 200);
    assert.match(started.out, /Ctrl\+C/);
    await new Promise(resolve => { child.once("exit", resolve); child.kill(); });

    // --project wins over the project of the current folder.
    const otherGame = path.join(root, "other-game"), other = path.join(root, "other");
    for (const target of [otherGame, other]) fs.mkdirSync(target);
    initProject(other, otherGame);
    const fromOther = await cliEditorUrl(["--project", dir], other);
    child = fromOther.child;
    assert.equal((await request(fromOther.url, "/")).status, 200);

    for (const args of [[], ["--project", empty]]) {
      const r = spawnSync(process.execPath, [CLI, "translate", "edit", ...args], { cwd: empty, env: cliEnv(), encoding: "utf8" });
      assert.equal(r.status, 1, "translate edit " + args.join(" ") + ": " + r.stdout + r.stderr);
      assert.match(r.stderr, /Không tìm thấy project/);
      assert.doesNotMatch(r.stderr, /\n\s+at /);
    }
    console.log("CLI translate edit --project, friendly missing-project error passed");
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) await new Promise(resolve => { child.once("exit", resolve); child.kill(); });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

run().then(runCli).catch(error => { console.error(error); process.exitCode = 1; });
