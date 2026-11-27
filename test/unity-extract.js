"use strict";
// Runs test/unity_extract_test.py with Python 3 (skipped when Python is missing).
const { spawnSync } = require("child_process");
const path = require("path");
const cands = process.platform === "win32" ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
const py = cands.find((c) => { const r = spawnSync(c[0], c.slice(1).concat(["-c", "import sys;assert sys.version_info[0]==3"]), { stdio: "ignore" }); return r.status === 0; });
if (!py) { console.log("  skip unity_extract tests: no Python 3\n\n0 passed, 0 failed"); process.exit(0); }
const r = spawnSync(py[0], py.slice(1).concat([path.join(__dirname, "unity_extract_test.py")]), { stdio: "inherit", env: Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8" }) });
process.exit(r.status || 0);
