"use strict";
// app/runtime/mcp.js: starts the version named in current.json, and nothing else.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawnSync } = require("node:child_process");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-runtime-")), root = path.join(temp, "Trò chơi & bạn");
const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const run = () => spawnSync(process.execPath, [path.join(root, "mcp.js")], { encoding: "utf8" });
const use = text => put(path.join(root, "current.json"), text);
try {
  put(path.join(root, "mcp.js"), fs.readFileSync(path.join(__dirname, "..", "app", "runtime", "mcp.js")));
  for (const version of ["1.0.0", "1.1.0-beta.1"]) put(path.join(root, "versions", version, "bin", "na-hook-mcp.js"), "console.log(" + JSON.stringify(version) + ")");
  put(path.join(root, "bin", "na-hook-mcp.js"), "console.log('outside')");
  use('{"version":"1.0.0"}');
  assert.equal(run().stdout.trim(), "1.0.0");
  use('\uFEFF{"version":"1.1.0-beta.1"}');
  assert.equal(run().stdout.trim(), "1.1.0-beta.1");
  fs.mkdirSync(path.join(root, "versions", "x"), { recursive: true });
  for (const text of ["{", "{}", '{"version":"9.9.9"}', '{"version":".."}', '{"version":"../x"}', '{"version":["1.0.0"]}', null]) {
    if (text === null) fs.rmSync(path.join(root, "current.json")); else use(text);
    const result = run();
    assert.deepEqual([result.status, result.stdout, result.stderr.trim().split("\n").length], [1, "", 1], String(text));
  }

  // The uninstaller's helper: only agents that point at this very app lose na-hook.
  put(path.join(root, "disconnect.js"), fs.readFileSync(path.join(__dirname, "..", "app", "runtime", "disconnect.js")));
  put(path.join(root, "versions", "1.0.0", "src", "cli", "agent-setup.js"), "module.exports = require(" + JSON.stringify(path.join(__dirname, "..", "src", "cli", "agent-setup.js")) + ");");
  use('{"version":"1.0.0"}');
  const home = path.join(temp, "home"), entry = (command, ...args) => JSON.stringify({ keep: 1, mcpServers: { other: { command: "o" }, "na-hook": { command, args } } });
  const cursor = path.join(home, ".cursor", "mcp.json"), gemini = path.join(home, ".gemini", "settings.json");
  put(cursor, entry(process.execPath, path.join(root, "mcp.js")));
  put(gemini, entry("npx", "-y", "na-hook", "mcp"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local") };
  for (const name of Object.keys(env)) if (/^path$/i.test(name)) env[name] = path.join(temp, "empty");
  const helper = (...args) => spawnSync(process.execPath, [path.join(root, "disconnect.js"), ...args], { encoding: "utf8", env });
  assert.equal(helper("--count").status, 11, "one agent");
  const before = fs.readFileSync(gemini, "utf8");
  assert.equal(helper().status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(cursor, "utf8")), { keep: 1, mcpServers: { other: { command: "o" } } });
  assert.equal(fs.readFileSync(gemini, "utf8"), before);
  assert.equal(helper("--count").status, 10);
  console.log("App runtime entry point OK");
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
