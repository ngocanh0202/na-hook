"use strict";
// app-server: line protocol, clean stdout, worker processes and cancelling.
const assert = require("node:assert/strict");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { spawn } = require("node:child_process");

process.env.NA_HOOK_APP_TEST_TASKS = path.join(__dirname, "fixtures", "app-tasks.js");
const { runAppServer } = require("../src/app/server");
const { AppError } = require("../src/app/errors");
const { runTask } = require("../src/app/worker-client");

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }

function connect(methods) {
  const input = new PassThrough(), output = new PassThrough();
  const lines = [], waiting = [];
  let rest = "";
  output.setEncoding("utf8");
  output.on("data", text => {
    rest += text;
    const parts = rest.split("\n");
    rest = parts.pop();
    for (const part of parts) { lines.push(part); if (waiting.length) waiting.shift()(); }
  });
  const done = runAppServer({ input, output, methods });
  return {
    lines, done, raw: text => input.write(text + "\n"),
    send: (id, method, params) => input.write(JSON.stringify({ id, method, params }) + "\n"),
    async next(count) { while (lines.length < count) await new Promise(resolve => waiting.push(resolve)); return lines.map(line => JSON.parse(line)); },
    end: () => { input.end(); return done; },
  };
}

(async () => {
  await test("hello returns protocol 1 and the package version", async () => {
    const app = connect();
    app.send(1, "hello", { mcpCommand: ["node", "mcp.js"] });
    assert.deepEqual((await app.next(1))[0], { id: 1, result: { protocol: 1, version: require("../package.json").version } });
    await app.end();
  });

  await test("replies carry their request id when a slow call finishes after a fast one", async () => {
    const app = connect({ slow: async () => { await wait(60); return "slow"; }, fast: () => "fast" });
    app.send("a", "slow"); app.send("b", "fast");
    assert.deepEqual(await app.next(2), [{ id: "b", result: "fast" }, { id: "a", result: "slow" }]);
    await app.end();
  });

  await test("console.log inside a method never reaches stdout", async () => {
    const errors = [], original = console.error;
    console.error = (...args) => errors.push(args.join(" "));
    try {
      const app = connect({ noisy: () => { console.log("noise"); return 1; } });
      app.send(1, "noisy");
      assert.deepEqual(await app.next(1), [{ id: 1, result: 1 }]);
      await app.end();
    } finally { console.error = original; }
    assert.deepEqual(errors, ["noise"]);
  });

  await test("a bad line answers BAD_REQUEST and the server keeps going", async () => {
    const app = connect();
    app.raw("{oops"); app.raw("[]"); app.raw('{"id":3,"method":"hello","params":[]}'); app.send(4, "hello");
    const replies = await app.next(4);
    assert.deepEqual(replies.slice(0, 3).map(reply => [reply.id, reply.error.code]), [[null, "BAD_REQUEST"], [null, "BAD_REQUEST"], [3, "BAD_REQUEST"]]);
    assert.equal(replies[3].result.protocol, 1);
    await app.end();
  });

  await test("unknown method answers UNKNOWN_METHOD", async () => {
    const app = connect();
    app.send(1, "nope"); app.send(2, "toString");
    assert.deepEqual((await app.next(2)).map(reply => reply.error.code), ["UNKNOWN_METHOD", "UNKNOWN_METHOD"]);
    await app.end();
  });

  await test("errors keep their code; others become INTERNAL with the message and no stack", async () => {
    const app = connect({
      plain: () => { throw new Error("it broke"); },
      coded: () => { throw new AppError("MINE", "text", ["x"]); },
      locked: () => { throw new Error("project write is locked: C:\\p"); },
    });
    app.send(1, "plain"); app.send(2, "coded"); app.send(3, "locked");
    assert.deepEqual((await app.next(3)).map(reply => reply.error), [
      { code: "INTERNAL", message: "it broke" }, { code: "MINE", message: "text", details: ["x"] },
      { code: "PROJECT_LOCKED", message: "project write is locked: C:\\p" }]);
    await app.end();
  });

  await test("text with Vietnamese and & survives a round trip through a worker", async () => {
    const text = "D:\\Trò chơi & bạn\\Đường";
    const app = connect({ echo: (params, ctx) => ctx.run("echo", params).promise });
    app.send(1, "echo", { text });
    assert.equal((await app.next(1))[0].result.text, text);
    await app.end();
  });

  await test("a worker that dies gives WORKER_FAILED with its last output", async () => {
    await assert.rejects(runTask("crash", {}).promise, error => error.code === "WORKER_FAILED" && /boom detail/.test(error.details));
  });

  const gone = async pid => {
    for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { return true; } await wait(50); }
    return false;
  };
  const sleeper = start => new Promise(resolve => { const task = start(line => { const m = /child (\d+)/.exec(line); if (m) resolve({ task, pid: Number(m[1]) }); }); });

  await test("cancel kills the worker and its child process", async () => {
    const { task, pid } = await sleeper(onLog => runTask("sleep", {}, { onLog }));
    task.cancel();
    await assert.rejects(task.promise, { code: "CANCELLED" });
    assert.ok(await gone(pid));
  });

  await test("closing stdin stops running workers", async () => {
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const app = connect({ sleep: (params, ctx) => ctx.run("sleep", {}, { onLog: line => started(Number(/\d+/.exec(line)[0])) }).promise });
    app.send(1, "sleep");
    const pid = await ready;
    await app.end();
    assert.ok(await gone(pid));
  });

  await test("closing stdin ends the real command", async () => {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "bin", "na-hook.js"), "app-server"], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", data => { out += data; });
    const exit = new Promise(resolve => child.on("close", resolve));
    child.stdin.write('{"id":1,"method":"hello"}\n');
    while (!out.includes("\n")) await wait(20);
    const at = Date.now();
    child.stdin.end();
    assert.equal(await exit, 0);
    assert.ok(Date.now() - at < 5000);
    assert.equal(JSON.parse(out).result.protocol, 1);
  });

  console.log(passed + " app-server tests passed");
})().catch(error => { console.error(error); process.exit(1); });
