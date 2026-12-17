"use strict";
// Runs test/unity_extract_test.py with Python 3 (skipped when Python is missing).
const { spawnSync } = require("child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("path");
const { App } = require("../src/cli/cli");
const { inspectNikkeLocaleCache } = require("../src/games/nikke/nikke-locale");

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "nahook-nikke-"));
try {
  const game = path.join(fixture, "NIKKE", "game");
  const data = path.join(game, "nikke_Data");
  const cache = path.join(fixture, "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus", "raw");
  fs.mkdirSync(data, { recursive: true });
  const loose = path.join(data, "Locale_BeforeInstall.lsc");
  fs.writeFileSync(loose, "NKDB\0");
  assert.throws(() => App.prototype.unityExtract.call({
    _resolve: source => source,
    _python: () => assert.fail("NKDB diagnostics should work without Python"),
  }, { source: loose, raw: true }), /unsupported NKDB locale format/);
  fs.writeFileSync(path.join(game, "nikke.exe"), "");
  assert.equal(inspectNikkeLocaleCache(game), null);
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "locale.LSC"), "NKDB\0");
  fs.writeFileSync(path.join(cache, "unknown.lsc"), "N");
  fs.writeFileSync(path.join(cache, "ignored.bin"), "NKDB\0");
  assert.deepEqual(inspectNikkeLocaleCache(game), {
    directory: cache, lsc_files: 2, nkdb_files: 1, errors: [], status: "unsupported_nkdb",
  });
} finally {
  const resolvedFixture = fs.realpathSync(fixture);
  if (path.dirname(resolvedFixture) === fs.realpathSync(os.tmpdir())) {
    fs.rmSync(resolvedFixture, { recursive: true, force: true });
  }
}

const cands = process.platform === "win32" ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
const py = cands.find((c) => { const r = spawnSync(c[0], c.slice(1).concat(["-c", "import sys;assert sys.version_info[0]==3"]), { stdio: "ignore" }); return r.status === 0; });
if (!py) { console.log("  skip unity_extract tests: no Python 3\n\n0 passed, 0 failed"); process.exit(0); }
const r = spawnSync(py[0], py.slice(1).concat([path.join(__dirname, "unity_extract_test.py")]), { stdio: "inherit", env: Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8" }) });
process.exit(r.status || 0);
