"use strict";
// Runs the synthetic NIKKE catalog tests (test/nikke_patch.py, test/nikke_header_probe.py);
// skipped without Python 3.11+ and PyCryptodome.
const { spawnSync } = require("node:child_process");

const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { nikkePython, setupPython, environment, environmentPython } = require("../src/games/nikke/nikke-python");

// ---- choosing and setting up Python, with a fake process runner ----
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nikke-py-"));
  const own = environmentPython(environment(home));
  const calls = [];
  const runner = usable => (command, args) => {
    calls.push([command, ...args].join(" "));
    if (args.includes("venv")) { fs.mkdirSync(path.dirname(own), { recursive: true }); fs.writeFileSync(own, ""); return { status: 0 }; }
    return { status: usable(command, args) ? 0 : 1, stderr: "no" };
  };
  try {
    assert.deepEqual(nikkePython({ env: { NA_HOOK_PYTHON: "X:/py.exe" }, home, run: runner(() => false) }), ["X:/py.exe"]);
    assert.throws(() => nikkePython({ env: {}, home, run: runner(() => false) }), /na-hook nikke setup/);
    assert.throws(() => setupPython({ env: {}, home, run: runner(() => false) }), /python\.org/);
    assert.throws(() => setupPython({ env: { NA_HOOK_PYTHON: "X:/old.exe" }, home, run: runner(() => false) }), /X:\/old\.exe/);
    // uv is there, no usable system Python: na-hook's own environment is made, then preferred.
    const uv = runner(command => command === "uv" || command === own);
    assert.deepEqual(setupPython({ env: {}, home, run: uv }), { status: "installed", python: own });
    assert.ok(calls.some(line => line.startsWith("uv pip install --python " + own + " pycryptodome")));
    assert.deepEqual(nikkePython({ env: {}, home, run: uv }), [own]);
    assert.equal(setupPython({ env: {}, home, run: uv }).status, "ready");
    console.log("NIKKE Python lookup and setup OK");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

const python = process.env.NA_HOOK_PYTHON || process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const probe = spawnSync(python, ["-c", "import sys, Crypto; assert sys.version_info >= (3, 11)"], { encoding: "utf8" });
if (probe.status !== 0) {
  console.log("Skipped NIKKE Python checks (Python 3.11+ with PyCryptodome required)");
  process.exit(0);
}
for (const [script, passed] of [
  ["nikke_patch.py", "NIKKE table build: translated copies, held rows, failed tables and old catalog restore passed"],
  ["nikke_header_probe.py", "NIKKE catalog probe: Hash128, counter-only test catalog, install, status and restore passed"],
]) {
  const result = spawnSync(python, ["-X", "utf8", "-B", script], { cwd: __dirname, encoding: "utf8" });
  process.stdout.write(result.stderr.replace(/table \S+: \S+ \d+\r?\n/g, ""));
  if (result.status !== 0) { process.stdout.write(result.stdout); process.exitCode = 1; }
  else console.log(passed);
}
