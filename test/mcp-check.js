"use strict";
// checkMcp: a working server, and every way a configured command can fail.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-mcp-check-");
const { checkMcp, TIMEOUT } = require("../src/app/mcp-check");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const real = [process.execPath, path.join(__dirname, "..", "bin", "na-hook-mcp.js")];
const script = (name, body) => [process.execPath, put(path.join(temp, "Trò chơi & bạn", name), body)];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  await test("the real server answers", async () => {
    const result = await checkMcp(real);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.version, require("../package.json").version);
    assert.ok(result.tools > 10);
  });
  await test("a silent process gives TIMEOUT and is gone afterwards, with its child", async () => {
    const mark = path.join(temp, "pids");
    const silent = script("silent.js", "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(" + JSON.stringify(mark) + ",process.pid+' '+c.pid);setInterval(()=>{},1000);");
    assert.equal((await checkMcp(silent, { timeoutMs: 1500 })).code, "TIMEOUT");
    for (const pid of fs.readFileSync(mark, "utf8").split(" ").map(Number)) {
      let alive = true;
      for (let i = 0; i < 100 && alive; i++) { try { process.kill(pid, 0); await wait(50); } catch { alive = false; } }
      assert.equal(alive, false);
    }
  });
  await test("garbage, a wrong answer, an early exit and a missing program have their own codes", async () => {
    assert.equal((await checkMcp(script("noise.js", "console.log('hello');setInterval(()=>{},1000)"))).code, "BAD_REPLY");
    assert.equal((await checkMcp(script("wrong.js", "process.stdin.once('data',()=>console.log('{\"id\":1,\"error\":{}}'));setInterval(()=>{},1000)"))).code, "BAD_REPLY");
    const exited = await checkMcp(script("exit.js", "console.error('no licence');process.exit(1)"));
    assert.deepEqual([exited.code, exited.detail], ["EXITED", "no licence"]);
    assert.equal((await checkMcp([path.join(temp, "none.exe")])).code, "NOT_FOUND");
    assert.equal((await checkMcp(["na-hook-no-such-program"])).code, "NOT_FOUND");
    assert.equal((await checkMcp([])).code, "NOT_FOUND");
  });
  await test("the entry's env reaches the command, and .cmd shims start on Windows", async () => {
    const env = script("env.js", "console.error(process.env.MY_NAME);process.exit(1)");
    assert.equal((await checkMcp(env, { env: { MY_NAME: "Đường" } })).detail, "Đường");
    if (process.platform !== "win32") return;
    put(path.join(temp, "bin", "shim.cmd"), "@\"" + real[0] + "\" \"" + real[1] + "\" %*\r\n");
    const kept = process.env.PATH;
    process.env.PATH = path.join(temp, "bin") + path.delimiter + kept;
    try { assert.equal((await checkMcp(["shim", "a b"])).ok, true); } finally { process.env.PATH = kept; }
  });
  await test("the default limit is 15000", () => assert.equal(TIMEOUT, 15000));
  await test("agents.check runs the command from the config", async () => {
    const app = client();
    try {
      put(path.join(process.env.USERPROFILE, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { "na-hook": { command: real[0], args: [real[1]] } } }));
      assert.equal((await app.call("agents.check", { id: "cursor" })).ok, true);
      await assert.rejects(app.call("agents.check", { id: "windsurf" }), { code: "NOT_CONNECTED" });
    } finally { await app.end(); }
  });
  console.log(passed + " MCP check tests passed");
})().then(clean, error => { console.error(error); clean(); process.exit(1); });
