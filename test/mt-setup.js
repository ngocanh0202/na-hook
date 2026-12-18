"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const setup = require("../src/translation/mt-setup");

const WINGET = ["winget", "install", "--id", "Ollama.Ollama", "-e", "--silent", "--accept-source-agreements", "--accept-package-agreements"];
const noServer = () => Promise.reject(new Error("No Hy-MT server found"));

(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "na-mt-setup-"));
  try {
    assert.equal(setup.DEFAULT_MODEL, "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M");

    const ready = await setup.planSetup({ resolve: async () => ({ url: "http://127.0.0.1:11434/v1", model: "hy-mt3" }) });
    assert.equal(ready.state, "ready");
    assert.deepEqual(ready.steps, []);

    const withOllama = await setup.planSetup({ resolve: noServer, findOllama: () => "C:/x/ollama.exe", ollamaUp: async () => false });
    assert.equal(withOllama.state, "setup");
    assert.deepEqual(withOllama.steps.map(s => s.id), ["start", "pull"]);
    assert.deepEqual(withOllama.steps[1].command, ["C:/x/ollama.exe", "pull", setup.DEFAULT_MODEL]);
    assert.match(withOllama.download, /1\.4 GB/);
    const running = await setup.planSetup({ resolve: noServer, findOllama: () => "C:/x/ollama.exe", ollamaUp: async () => true });
    assert.deepEqual(running.steps.map(s => s.id), ["pull"]);

    const winget = await setup.planSetup({ resolve: noServer, findOllama: () => null, platform: "win32", hasWinget: () => true, ollamaUp: async () => false });
    assert.deepEqual(winget.steps.map(s => s.id), ["install", "start", "pull"]);
    assert.deepEqual(winget.steps[0].command, WINGET);

    const manual = await setup.planSetup({ resolve: noServer, findOllama: () => null, platform: "linux", hasWinget: () => false, ollamaUp: async () => false });
    assert.equal(manual.state, "manual");
    assert.deepEqual(manual.steps, []);
    assert.match(manual.manual, /ollama\.com\/download/);
    assert.match(manual.reason, /No Hy-MT server found/);

    await assert.rejects(setup.planSetup({ model: "bad; rm -rf", resolve: noServer }), /model/);
    await assert.rejects(setup.planSetup({ model: "--insecure", resolve: noServer }), /model/);

    // Runner: failure stops at the failing step and keeps the output tail.
    const ran = [];
    let started = false;
    const failing = await setup.runSetup(withOllama, {
      exec: async (file, args) => { ran.push(args[0]); return args[0] === "pull" ? { code: 1, output: "pulling...\ndisk full" } : { code: 0, output: "" }; },
      ollamaUp: async () => started, startServer: () => { ran.push("serve"); started = true; }, waitMs: 2000, checkFn: async () => assert.fail("no check after failure"),
    });
    assert.deepEqual(failing.ok, false);
    assert.equal(failing.step, "pull");
    assert.equal(failing.code, 1);
    assert.match(failing.output, /disk full/);
    assert.match(failing.manual, /ollama/);
    assert.match(failing.error, /pull/);
    assert.deepEqual(ran, ["serve", "pull"]);

    // Start step: server comes up after serve.
    let up = false;
    const logged = [];
    const success = await setup.runSetup(winget, {
      exec: async (file, args) => { ran.push(file); return { code: 0, output: "ok" }; },
      findOllama: () => "D:/new/ollama.exe",
      ollamaUp: async () => up, startServer: file => { assert.equal(file, "D:/new/ollama.exe"); up = true; }, waitMs: 2000,
      checkFn: async () => ({ ok: true, advice: "fine" }), log: line => logged.push(line),
    });
    assert.equal(success.ok, true, JSON.stringify(success));
    assert.equal(success.check.ok, true);
    assert.ok(ran.includes("winget") && ran.includes("D:/new/ollama.exe"), ran.join(","));
    assert.ok(logged.some(line => /install/.test(line)));

    const lost = await setup.runSetup(winget, { exec: async () => ({ code: 0, output: "" }), findOllama: () => null,
      ollamaUp: async () => false, startServer: () => {}, waitMs: 50, checkFn: async () => ({ ok: true }) });
    assert.equal(lost.ok, false);
    assert.equal(lost.step, "install");
    assert.match(lost.error, /not found/);

    const neverUp = await setup.runSetup(withOllama, { exec: async () => ({ code: 0, output: "" }),
      ollamaUp: async () => false, startServer: () => {}, waitMs: 100, checkFn: async () => ({ ok: true }) });
    assert.equal(neverUp.step, "start");
    assert.match(neverUp.error, /did not start/);

    // Status file.
    const paths = setup.statusPaths(home);
    assert.equal(paths.json, path.join(home, ".na-hook", "mt-setup.json"));
    assert.equal(paths.log, path.join(home, ".na-hook", "mt-setup.log"));
    assert.equal(setup.readStatus(home), null);
    setup.writeStatus(home, { state: "running", pid: process.pid, step: "pull" });
    assert.equal(setup.readStatus(home).state, "running");
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    setup.writeStatus(home, { state: "running", pid: dead, step: "pull" });
    const stale = setup.readStatus(home);
    assert.equal(stale.state, "failed");
    assert.equal(stale.error, "setup stopped");
    // Review fix: a reused pid cannot keep an abandoned job "running" forever.
    setup.writeStatus(home, { state: "running", pid: process.pid, step: "pull" });
    const old = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(paths.json, old, old);
    assert.equal(setup.readStatus(home).state, "failed");
    assert.match(setup.readStatus(home).error, /stopped responding/);
    fs.writeFileSync(paths.log, "x".repeat(5000) + "last line");
    assert.ok(setup.readStatus(home).log_tail.endsWith("last line"));
    assert.ok(setup.readStatus(home).log_tail.length <= 2000);

    assert.equal(setup.consentAllowed({ NA_HOOK_NO_AUTOINSTALL: "1" }), false);
    assert.equal(setup.consentAllowed({}), true);
    // CLI and MCP, with a temp home so the real ~/.na-hook is untouched. Never runs an install:
    // every call that could install either lacks consent or has NA_HOOK_NO_AUTOINSTALL.
    const bin = path.resolve(__dirname, "../bin/na-hook.js");
    const env = { ...process.env, HOME: home, USERPROFILE: home, NA_HOOK_MT_URL: "http://127.0.0.1:1/v1" };
    delete env.NA_HOOK_NO_AUTOINSTALL;
    const cli = (args, extra = {}) => spawnSync(process.execPath, [bin, "mt", "setup", ...args], { env: { ...env, ...extra }, encoding: "utf8", input: "" });
    fs.rmSync(setup.statusPaths(home).json, { force: true });
    fs.rmSync(setup.statusPaths(home).log, { force: true });
    const status = cli(["--status"]);
    assert.equal(status.status, 0, status.stderr);
    const statusJson = JSON.parse(status.stdout);
    assert.ok(["setup", "manual"].includes(statusJson.plan.state), statusJson.plan.state);
    assert.equal(statusJson.job, null);
    const noConsent = cli([]);
    assert.equal(noConsent.status, 1);
    if (statusJson.plan.state === "setup") assert.match(noConsent.stderr, /--yes/);
    else assert.match(noConsent.stderr, /ollama\.com\/download/);
    const blocked = cli(["--yes"], { NA_HOOK_NO_AUTOINSTALL: "1" });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, statusJson.plan.state === "setup" ? /NA_HOOK_NO_AUTOINSTALL/ : /ollama\.com\/download/);
    assert.match(cli(["--model", "a b", "--status"]).stderr, /model/);
    const hiddenJob = cli(["--job"], { NA_HOOK_NO_AUTOINSTALL: "1" });
    assert.equal(hiddenJob.status, 1);
    assert.match(hiddenJob.stderr, /--yes/);
    assert.equal(setup.readStatus(home), null, "no job was started");

    const mcp = (args, extra = {}) => {
      const out = spawnSync(process.execPath, [bin, "mcp"], { env: { ...env, ...extra }, encoding: "utf8",
        input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: args ? "tools/call" : "tools/list", params: args ? { name: "mt_setup", arguments: args } : {} }) + "\n" });
      return JSON.parse(out.stdout.trim().split("\n").pop()).result;
    };
    const listed = mcp(null).tools.find(tool => tool.name === "mt_setup");
    assert.ok(listed, "mt_setup listed");
    assert.equal(listed.inputSchema.properties.confirm.type, "boolean");
    assert.match(listed.description, /ASK THE USER FIRST/);
    const plain = mcp({});
    assert.equal(plain.isError, false, plain.content[0].text);
    const plainData = JSON.parse(plain.content[0].text);
    assert.ok(plainData.plan && "job" in plainData);
    assert.match(mcp({ model: "a b" }).content[0].text, /model/);
    assert.match(mcp({ confirm: "yes" }).content[0].text, /confirm must be boolean/);
    if (plainData.plan.state === "setup") {
      const refused = mcp({ confirm: true }, { NA_HOOK_NO_AUTOINSTALL: "1" });
      assert.equal(refused.isError, true);
      assert.match(refused.content[0].text, /NA_HOOK_NO_AUTOINSTALL/);
    }
    setup.writeStatus(home, { state: "running", pid: process.pid, step: "pull" });
    const again = JSON.parse(mcp({ confirm: true }).content[0].text);
    assert.equal(again.started, false);
    assert.equal(again.job.state, "running");
    assert.equal(again.job.pid, process.pid);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  console.log("mt setup: plans, runner, status file, consent, CLI and MCP passed");
})().catch(err => { console.error(err); process.exitCode = 1; });
