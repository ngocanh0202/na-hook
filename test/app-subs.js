"use strict";
// Desktop app: exporting a subtitle file for ScreenTrans.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, snapshot, rpgGame, nikkeGame, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-app-subs-");
const { createProject } = require("../src/app/projects");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const rows = (root, strings) => put(path.join(root, "translations.json"), JSON.stringify({ metadata: { language: "vi" }, strings }));

(async () => {
  const app = client();
  const run = async params => { const { job } = await app.call("jobs.start", { kind: "subs", ...params }); return (await app.event(item => item.event === "job.done" && item.data.job === job)).data; };
  try {
    const game = rpgGame(path.join(temp, "Trò chơi & bạn"), ["Hero Quest", "Potion"]);
    const { root } = createProject({ gameDir: game, dir: path.join(temp, "dự án") });
    await test("the options carry what the game says about itself", async () =>
      assert.deepEqual(await app.call("subs.options", { root }), { title: "Hero Quest", version: null }));
    await test("nothing translated is a known error", async () => assert.equal((await run({ root })).error.code, "NOTHING_TO_EXPORT"));
    await test("the file is written to the project, with the given name and version", async () => {
      rows(root, [{ id: "a", key: "Hello\\C[1]", value: "Chào\\C[1]", review: { state: "approved" } }, { id: "b", key: "Pay %1 {0}", value: "Trả" }, { id: "c", key: "A\n\nB", value: "A B" }, { id: "d", key: "x", value: "" }]);
      const before = snapshot(game);
      const { status, result } = await run({ root, title: "Anh hùng", gameVersion: "1.2" });
      assert.equal(status, "ok");
      assert.equal(result.file, path.join(root, "release", "Anh hùng.screentrans.json"));
      assert.deepEqual([result.entries, result.untranslated, result.held, result.several_translations, result.paragraph_mismatch, result.version, result.size_bytes],
        [2, 1, { invalid: 1 }, 0, 1, "1.2", fs.statSync(result.file).size]);
      const data = JSON.parse(fs.readFileSync(result.file, "utf8"));
      assert.deepEqual([data.game, data.entries[0]], [{ title: "Anh hùng", version: "1.2" }, { en: "Hello", vi: "Chào" }]);
      assert.equal((await run({ root, approvedOnly: true })).result.entries, 1);
      assert.deepEqual(snapshot(game), before);
    });
    await test("NIKKE needs no accepted risk: the game is only read", async () => {
      const nikke = createProject({ gameDir: nikkeGame(path.join(temp, "Nikke")).root, dir: path.join(temp, "nikke project") }).root;
      rows(nikke, [{ id: "a", key: "Hi", value: "Chào" }]);
      const { result } = await run({ root: nikke });
      assert.deepEqual([path.basename(result.file), result.entries, result.version], ["NIKKE.screentrans.json", 1, null]);
    });
    await test("bad requests are refused", async () => {
      await assert.rejects(app.call("jobs.start", { kind: "subs" }), { code: "BAD_REQUEST" });
      await assert.rejects(app.call("jobs.start", { kind: "subs", root, title: 5 }), { code: "BAD_REQUEST" });
    });
  } finally { await app.end(); clean(); }
  console.log("\n" + passed + " passed");
})().catch(error => { console.error(error); process.exit(1); });
