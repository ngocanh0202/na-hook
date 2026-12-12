"use strict";

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { makePeImage } = require("./fixtures/pe-images");

const entry = path.resolve(__dirname, "../bin/na-hook.js");
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-mcp-"));
const game = path.join(fixture, "Game With Spaces");
const work = path.join(fixture, "Project");
fs.mkdirSync(path.join(game, "Sample_Data"), { recursive: true });
fs.mkdirSync(work);
fs.writeFileSync(path.join(game, "UnityPlayer.dll"), "");
fs.writeFileSync(path.join(game, "Sample.exe"), makePeImage());
fs.writeFileSync(path.join(game, "Sample_Data", "dialogue.dat"), "unique-dialogue-marker");

const request = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
const tool = (id, name, args) => request(id, "tools/call", { name, arguments: args });

async function withServer(version, fn, cwd) {
  const child = spawn(process.execPath, [entry, "mcp"], {
    cwd,
    env: { ...process.env, NA_HOOK_DIR: game, NA_HOOK_WORKDIR: work },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  const finished = new Promise(resolve => child.once("close", resolve));
  const send = message => child.stdin.write(JSON.stringify(message) + "\n");
  const receive = id => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("No MCP reply for " + id)), 2500);
    pending.set(id, (reply, batched) => {
      clearTimeout(timeout);
      pending.delete(id);
      resolve({ reply, batched });
    });
  });
  lines.on("line", line => {
    const message = JSON.parse(line);
    const batched = Array.isArray(message);
    for (const reply of batched ? message : [message]) {
      if (pending.has(reply.id)) pending.get(reply.id)(reply, batched);
    }
  });
  const call = async message => {
    const response = receive(message.id);
    send(message);
    return (await response).reply;
  };
  try {
    const initialize = await call(request(0, "initialize", { protocolVersion: version }));
    assert.equal(initialize.result.protocolVersion, version);
    await fn({ call, send, receive });
  } finally {
    child.stdin.end();
    await finished;
    lines.close();
  }
}

async function isolatedPipelinedCalls() {
  await withServer("2025-06-18", async ({ send, receive }) => {
    const wait = [1, 2, 3, 4].map(receive);
    send(tool(1, "game_profile", { dir: game }));
    send(tool(2, "pe_info", { file: "missing binary.exe" }));
    send(tool(3, "list_files", { subdir: "Sample_Data" }));
    send(tool(4, "extract_strings", { file: "Sample_Data/dialogue.dat" }));
    const [profile, pe, files, extracted] = (await Promise.all(wait)).map(message => message.reply.result);
    assert.equal(profile.isError, false, profile.content[0].text);
    assert.match(profile.content[0].text, /GAME PROFILE.*Game With Spaces/);
    assert.match(profile.content[0].text, /Unity/);
    assert.equal(profile.structuredContent.dir, game);
    assert(profile.structuredContent.engines.includes("Unity"));
    assert.doesNotMatch(profile.content[0].text, /missing binary\.exe|unique-dialogue-marker/);
    assert.equal(pe.isError, true);
    assert.match(pe.content[0].text, /missing binary\.exe/);
    assert.match(files.content[0].text, /dialogue\.dat/);
    assert.doesNotMatch(files.content[0].text, /unique-dialogue-marker/);
    assert.match(extracted.content[0].text, /unique-dialogue-marker/);
  });
}

async function marchBatchReplies() {
  await withServer("2025-03-26", async ({ receive, send }) => {
    const results = [5, 6].map(receive);
    send([
      tool(5, "game_inventory", { dir: game, extension: ".dat", limit: 1 }),
      request(undefined, "notifications/initialized"),
      tool(6, "pe_info", { file: "missing binary.exe" }),
    ]);
    const [inventory, failedPe] = await Promise.all(results);
    assert.equal(inventory.batched, true);
    assert.equal(failedPe.batched, true);
    assert.equal(inventory.reply.result.isError, false);
    assert.equal(inventory.reply.result.structuredContent, undefined);
    assert.deepEqual(JSON.parse(inventory.reply.result.content[0].text).files.map(file => file.name), ["dialogue.dat"]);
    assert.equal(failedPe.reply.result.isError, true);
    assert.match(failedPe.reply.result.content[0].text, /missing binary\.exe/);
  });
}

async function juneUtf8Inventory() {
  for (let i = 0; i < 500; i++) {
    const name = "語".repeat(75) + "-" + i + ".dat";
    fs.writeFileSync(path.join(game, "Sample_Data", name), "");
  }
  await withServer("2025-06-18", async ({ call }) => {
    const { result: listing } = await call(request(7, "tools/list"));
    assert.equal(listing.tools.find(entry => entry.name === "game_inventory").outputSchema?.type, "object");
    const { result } = await call(tool(8, "game_inventory", { dir: game, extension: ".dat", limit: 500, refresh: true }));
    assert.equal(result.isError, false);
    const text = result.content[0].text;
    assert(Buffer.byteLength(text, "utf8") <= 160000);
    const page = JSON.parse(text);
    assert.deepEqual(result.structuredContent, page);
    assert(page.count > 1 && page.count < 500);
    assert.equal(page.total, 501);
    assert.equal(page.next_offset, page.count);
    assert.match(page.files[1].name, /語/);
  });
}

async function projectStatusAndPeDetails() {
  const init = spawnSync(process.execPath, [entry, "project", "init", "--game", game, "--exe", "Sample.exe"], {
    cwd: work, encoding: "utf8",
  });
  assert.equal(init.status, 0, init.stderr || init.stdout);
  await withServer("2025-06-18", async ({ call }) => {
    const { result: status } = await call(tool(9, "project_status", {}));
    assert.equal(status.isError, false, status.content[0].text);
    assert.equal(status.structuredContent.project_root, work);
    assert.equal(status.structuredContent.game_root, game);

    const { result: pe } = await call(tool(10, "pe_info", { file: "Sample.exe" }));
    assert.equal(pe.isError, false, pe.content[0].text);
    assert.deepEqual(JSON.parse(pe.content[0].text), pe.structuredContent);
    assert.equal(pe.structuredContent.file, "Sample.exe");
    assert.equal(pe.structuredContent.header.bits, 64);
  });
}

async function extractWritesToProject() {
  const source = path.join(game, "Sample_Data", "text.json");
  const contents = JSON.stringify({ dialogue: "Hello there" });
  fs.writeFileSync(source, contents);
  await withServer("2025-06-18", async ({ call }) => {
    const { result } = await call(tool(11, "project_extract", { source: "Sample_Data/text.json" }));
    assert.equal(result.isError, false, result.content[0].text);
    const payload = result.structuredContent;
    assert.equal(payload.added, 1);
    const saved = JSON.parse(fs.readFileSync(payload.translations_path, "utf8"));
    assert.equal(path.dirname(payload.translations_path), work);
    assert.equal(saved.strings[0].key, "Hello there");
    assert.equal(fs.readFileSync(source, "utf8"), contents);
  });
}

async function approvedProjectExtractorUsesMcp() {
  fs.writeFileSync(path.join(work, "extractor.json"), JSON.stringify({
    executable: process.execPath,
    preflight_args: ["--version"],
    args: ["extract.js"],
    inputs: ["Sample_Data/dialogue.dat"],
  }));
  fs.writeFileSync(path.join(work, "extract.js"), `
    const fs = require("node:fs");
    const [input] = JSON.parse(process.env.NA_HOOK_EXTRACTOR_INPUTS);
    console.log(JSON.stringify({
      sources: [{source: "Sample_Data/dialogue.dat", entries: [{locator: "line", value: fs.readFileSync(input, "utf8")}]}],
      diagnostics: [],
    }));
  `);
  await withServer("2025-06-18", async ({ call }) => {
    const { result: check } = await call(tool(30, "project_extract", { project_extractor: "check" }));
    assert.equal(check.isError, false, check.content[0].text);
    assert.equal(check.structuredContent.status, "ready");
    const { result: run } = await call(tool(31, "project_extract", { project_extractor: "run" }));
    assert.equal(run.isError, false, run.content[0].text);
    assert.equal(run.structuredContent.status, "complete");
    assert.equal(run.structuredContent.added, 1);
  });
}

async function projectConflictStaysOnWire() {
  const other = path.join(fixture, "Different Project");
  fs.mkdirSync(other);
  const init = spawnSync(process.execPath, [entry, "project", "init", "--game", game, "--exe", "Sample.exe"], {
    cwd: other, encoding: "utf8",
  });
  assert.equal(init.status, 0, init.stderr || init.stdout);
  await withServer("2025-06-18", async ({ call }) => {
    const { result } = await call(tool(12, "project_status", {}));
    assert.equal(result.isError, true);
    assert(result.content[0].text.includes(work));
    assert(result.content[0].text.includes(other));
  }, other);
}

(async () => {
  let failures = 0;
  try {
    for (const test of [
      isolatedPipelinedCalls,
      marchBatchReplies,
      juneUtf8Inventory,
      projectStatusAndPeDetails,
      extractWritesToProject,
      projectConflictStaysOnWire,
      approvedProjectExtractorUsesMcp,
    ]) {
      try {
        await test();
        console.log("ok", test.name);
      } catch (error) {
        failures++;
        console.error(test.name, error);
      }
    }
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
  if (failures) process.exitCode = 1;
})();
