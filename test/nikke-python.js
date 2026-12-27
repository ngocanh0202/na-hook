"use strict";
// Runs the synthetic NIKKE catalog tests (test/nikke_patch.py, test/nikke_header_probe.py);
// skipped without Python 3.11+ and PyCryptodome.
const { spawnSync } = require("node:child_process");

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
