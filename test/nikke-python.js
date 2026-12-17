"use strict";
// Runs the synthetic NIKKE catalog test (test/nikke_patch.py); skipped without Python 3.11+ and PyCryptodome.
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const python = process.env.NA_HOOK_PYTHON || process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const probe = spawnSync(python, ["-c", "import sys, Crypto; assert sys.version_info >= (3, 11)"], { encoding: "utf8" });
if (probe.status !== 0) {
  console.log("Skipped NIKKE Python checks (Python 3.11+ with PyCryptodome required)");
  process.exit(0);
}
const result = spawnSync(python, ["-X", "utf8", "nikke_patch.py"], { cwd: __dirname, encoding: "utf8" });
process.stdout.write(result.stderr.replace(/table \S+: \S+ \d+\r?\n/g, ""));
if (result.status !== 0) { process.stdout.write(result.stdout); process.exitCode = 1; }
else console.log("NIKKE batch apply: one catalog switch, held rows, failed tables and restore passed");
