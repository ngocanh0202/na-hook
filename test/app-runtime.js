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
  console.log("App runtime entry point OK");
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
