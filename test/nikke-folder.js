"use strict";
// Finding and checking a NIKKE installation from any folder a person may pick.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { findNikke, checkNikke } = require("../src/games/nikke/nikke-folder");

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nikke-folder-")));
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok - " + name); };
const put = (file, data = "x") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
function install(name) {
  const root = path.join(temp, name), game = path.join(root, "NIKKE", "game"), saus = path.join(root, "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus");
  put(path.join(game, "nikke.exe"));
  fs.mkdirSync(path.join(game, "nikke_Data"));
  put(path.join(root, "Launcher", "launcher.exe"));
  put(path.join(saus, "catalog.ndb"));
  put(path.join(saus, "raw", "a.lsc"), "NKDB....");
  return { root, game, saus };
}
const failed = (game, options) => checkNikke(game, options).find(check => check.ok === false)?.code || null;

try {
  const a = install("Trò chơi/A");
  test("finds NIKKE from the install root, NIKKE, game, nikke_Data, Launcher and the saus folder", () => {
    for (const dir of [a.root, path.join(a.root, "NIKKE"), a.game, path.join(a.game, "nikke_Data"), path.join(a.root, "Launcher"), path.join(a.root, "Unity"), a.saus, path.join(a.saus, "raw")]) {
      assert.equal(findNikke(dir), a.game, dir);
    }
  });
  test("an unrelated folder and a drive root give null", () => {
    fs.mkdirSync(path.join(temp, "other"));
    assert.equal(findNikke(path.join(temp, "other")), null);
    assert.equal(findNikke(path.join(temp, "not there")), null);
    if (!fs.existsSync(path.join(path.parse(temp).root, "NIKKE", "game"))) assert.equal(findNikke(path.parse(temp).root), null);
  });
  test("picks no neighbour", () => {
    install("Trò chơi/B");
    assert.equal(findNikke(path.join(temp, "Trò chơi")), null);
    const mine = path.join(a.root, "Another game");
    fs.mkdirSync(mine);
    assert.equal(findNikke(mine), null);
  });
  test("a complete installation passes four checks", () => {
    assert.deepEqual(checkNikke(a.game), ["files", "layout", "catalog", "text"].map(id => ({ id, ok: true, code: null })));
  });
  test("each check fails with its own code", () => {
    assert.equal(failed(a.game, { open: () => { throw Object.assign(new Error("no"), { code: "EACCES" }); } }), "NIKKE_CATALOG_DENIED");
    put(path.join(a.saus, "raw", "a.lsc"), "text");
    assert.equal(failed(a.game), "NIKKE_NO_TEXT");
    fs.rmSync(path.join(a.saus, "raw"), { recursive: true });
    assert.equal(failed(a.game), "NIKKE_NO_TEXT");
    fs.rmSync(path.join(a.saus, "catalog.ndb"));
    assert.deepEqual(checkNikke(a.game).slice(2), [{ id: "catalog", ok: false, code: "NIKKE_CATALOG_MISSING" }, { id: "text", ok: null, code: null }]);
    const loose = path.join(temp, "loose");
    put(path.join(loose, "nikke.exe"));
    assert.equal(failed(loose), "NIKKE_NOT_FOUND");
    fs.mkdirSync(path.join(loose, "nikke_Data"));
    assert.equal(findNikke(loose), loose);
    assert.equal(failed(loose), "NIKKE_LAYOUT");
  });
  console.log(passed + " NIKKE folder tests passed");
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
