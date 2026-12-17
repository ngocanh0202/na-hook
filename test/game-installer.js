"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const reverse = require("../src/games/reverse1999/reverse1999");
const table = ["language_en", [["language_1","Start"],["language_2",""]]];
const cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from("@_#*&Reverse2806                "), Buffer.from("!_#@2022_Skyfly)"));
const input = Buffer.concat([Buffer.alloc(48, 7), cipher.update(JSON.stringify(table)), cipher.final()]);
const rows = [{locator:"/language_1",key:"Start",value:"Bắt đầu"}];
const result = reverse.patchLanguage(input, "language_en", rows);
assert.equal(result.applied, 1);
assert.deepEqual(result.data.subarray(0,48),input.subarray(0,48));
assert.deepEqual(reverse.decodeLanguage(result.data,"language_en")[1], [["language_1","Bắt đầu"],["language_2",""]]);
assert.equal(reverse.patchLanguage(result.data,"language_en",rows).applied,0);
assert.throws(()=>reverse.patchLanguage(input,"language_fr",rows));

const fs = require("node:fs");
const path = require("node:path");
const { buildInstaller } = require("../src/release/game-installer");
const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "nikke-version-"));
try {
  const project = { root: path.join(tmp,"project"), game_root: path.join(tmp,"NIKKE/game"), selected_exe: "nikke.exe" };
  const snapshot = path.join(project.root,"story/UI-vi");
  const cache = path.join(tmp,"Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus");
  for (const dir of [project.game_root, path.join(snapshot,"package"), cache]) fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(project.game_root,"nikke.exe"), require("./fixtures/pe-images").makePeImage());
  fs.writeFileSync(path.join(snapshot,"catalog.before"),"before");
  fs.writeFileSync(path.join(snapshot,"package/catalog.ndb"),"after");
  fs.writeFileSync(path.join(cache,"catalog.ndb"),"game update");
  assert.throws(() => buildInstaller(project,"nikke"), /catalog does not match/);
  assert.equal(fs.readFileSync(path.join(cache,"catalog.ndb"),"utf8"), "game update");
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
