"use strict";
// Desktop app jobs: extraction, cancelling, secrets and the NIKKE order of work.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, snapshot, rpgGame, nikkeGame, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-app-jobs-");
const { createProject } = require("../src/app/projects");
const { extractText } = require("../src/app/jobs");
const { createUnrealLayout } = require("./fixtures/game-layouts");
const { makePeImage } = require("./fixtures/pe-images");
const { readProject } = require("../src/core/project");
const { batchProjectTranslations, applyProjectTranslations } = require("../src/core/project-translation");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const rows = root => batchProjectTranslations(readProject(root), { only: "all" }).items;

(async () => {
  const game = rpgGame(path.join(temp, "Trò chơi & bạn"));
  const { root } = createProject({ gameDir: game, dir: path.join(temp, "dự án") });
  const unreal = path.join(temp, "Unreal");
  createUnrealLayout(unreal, { gameImage: makePeImage(64), decoyImage: makePeImage(32) });
  const pak = path.join(unreal, "Client", "Content", "Paks", "Example-Windows.pak");
  const slow = createProject({ gameDir: unreal, dir: path.join(temp, "unreal project") }).root;
  process.env.NA_HOOK_TEST_MARK = path.join(temp, "started");

  const app = client();
  const run = async params => { const { job } = await app.call("jobs.start", params); return (await app.event(item => item.event === "job.done" && item.data.job === job)).data; };
  try {
    await test("RPG Maker text is extracted; a second run keeps translations", async () => {
      const before = snapshot(game);
      const first = await run({ kind: "extract", root });
      assert.equal(first.status, "ok", JSON.stringify(first));
      assert.ok(first.result.added >= 2);
      assert.deepEqual([first.result.complete, first.result.errors], [true, []]);
      assert.deepEqual(snapshot(game), before);
      const row = rows(root).find(item => item.key === "Good night");
      applyProjectTranslations(readProject(root), { entries: [{ id: row.id, value: "Ngủ ngon", expected_value: "" }] });
      const second = await run({ kind: "extract", root });
      assert.equal(second.result.added, 0);
      assert.equal(rows(root).find(item => item.id === row.id).value, "Ngủ ngon");
    });

    await test("bad requests and unsupported games are refused", async () => {
      await assert.rejects(app.call("jobs.start", { kind: "nope" }), { code: "BAD_REQUEST" });
      await assert.rejects(app.call("jobs.start", { kind: "extract" }), { code: "BAD_REQUEST" });
      await assert.rejects(app.call("jobs.start", { kind: "setup-python", target: "x" }), { code: "BAD_REQUEST" });
      const plain = path.join(temp, "Plain");
      put(path.join(plain, "a.txt"));
      const other = createProject({ gameDir: plain, dir: path.join(temp, "plain project") }).root;
      assert.equal((await run({ kind: "extract", root: other })).error.code, "ENGINE_UNSUPPORTED");
    });

    await test("one job per project; cancelling leaves the translations and the project usable", async () => {
      const file = path.join(slow, "translations.json");
      fs.writeFileSync(file, JSON.stringify({ metadata: { revision: 1 }, glossary: [], strings: [{ id: "1", key: "Hi", value: "" }] }));
      const bytes = fs.readFileSync(file);
      process.env.NA_HOOK_REPAK = path.join(__dirname, "fixtures", "slow-repak.js");
      const { job } = await app.call("jobs.start", { kind: "extract", root: slow });
      for (let i = 0; !fs.existsSync(process.env.NA_HOOK_TEST_MARK); i++) { assert.ok(i < 600, "repak started"); await new Promise(resolve => setTimeout(resolve, 50)); }
      await assert.rejects(app.call("jobs.start", { kind: "extract", root: slow }), { code: "JOB_RUNNING" });
      assert.equal((await run({ kind: "extract", root })).status, "ok", "another project may run");
      await app.call("jobs.cancel", { job });
      assert.equal((await app.event(item => item.event === "job.done" && item.data.job === job)).data.status, "cancelled");
      const pid = Number(fs.readFileSync(process.env.NA_HOOK_TEST_MARK, "utf8"));
      for (let i = 0; ; i++) { try { process.kill(pid, 0); } catch { break; } assert.ok(i < 100, "repak stopped"); await new Promise(resolve => setTimeout(resolve, 50)); }
      assert.deepEqual(fs.readFileSync(file), bytes);
      assert.equal(applyProjectTranslations(readProject(slow), { entries: [{ id: "1", value: "Chào", expected_value: "" }] }).applied, 1);
      await app.call("jobs.cancel", { job: "job-999" });
    });

    await test("the AES key appears in no event", async () => {
      const key = "0x" + "A".repeat(64);
      process.env.NA_HOOK_REPAK = put(path.join(temp, "echo-repak.js"), "console.error('bad key ' + process.argv.join(' ')); process.exit(1);");
      const failed = await run({ kind: "extract", root: slow, aesKey: key });
      assert.equal(failed.status, "failed");
      assert.ok(app.events.some(item => /bad key .*\*\*\*/.test(JSON.stringify(item))), "the message itself is kept");
      process.env.NA_HOOK_REPAK = path.join(__dirname, "fixtures", "fake-repak.js");
      fs.writeFileSync(pak, JSON.stringify({ version: "V11", aes: key, files: {} }));
      await run({ kind: "extract", root: slow, aesKey: key });
      assert.ok(!JSON.stringify(app.events).includes("A".repeat(64)));
      const files = fs.readdirSync(slow, { recursive: true }).map(name => path.join(slow, name)).filter(name => fs.statSync(name).isFile());
      assert.ok(files.length && files.every(name => !/A{20}/i.test(fs.readFileSync(name, "latin1"))), "nor in the project folder");
    });

    await test("a pak that cannot be read is reported, and old text is never passed off as new", async () => {
      const { buildLocres } = require("../src/engines/locres");
      const text = value => ({ "Client/Content/Localization/Game/en/Game.locres": buildLocres({ version: 3, entries: [{ namespace: "", key: "K", text: value, sourceHash: 1, nsHash: 0, keyHash: 0 }] }).toString("base64") });
      const key = "0x" + "B".repeat(64), second = path.join(path.dirname(pak), "Second.pak");
      fs.writeFileSync(pak, JSON.stringify({ version: "V11", files: text("Old text") }));
      const first = await run({ kind: "extract", root: slow });
      assert.deepEqual([first.status, first.result?.complete, first.result?.errors], ["ok", true, []], JSON.stringify(first));
      fs.writeFileSync(second, JSON.stringify({ version: "V11", aes: key, files: {} }));
      const partial = (await run({ kind: "extract", root: slow, aesKey: "0x" + "C".repeat(64) })).result;
      assert.equal(partial.complete, false);
      assert.match(partial.errors.join(), /^Second\.pak: .*encrypted/);
      fs.writeFileSync(pak, JSON.stringify({ version: "V11", aes: key, files: {} }));
      const kept = path.join(slow, "unreal", "extract", "Client", "Content", "Localization", "Game", "en", "Game.locres");
      assert.equal((await run({ kind: "extract", root: slow, aesKey: "0x" + "C".repeat(64) })).status, "failed");
      assert.ok(fs.existsSync(kept), "the last good text stays for packaging");
    });
  } finally { await app.end(); }

  const nikke = nikkeGame(path.join(temp, "Nikke"));
  const mine = createProject({ gameDir: nikke.root, dir: path.join(temp, "nikke project") }).root;
  const ready = { nikke: () => true, nikkeSetup: () => true };
  const fake = (calls, extra = {}) => ({
    extractLocale: async () => { calls.push("extract"); },
    importTables: () => { calls.push("import"); return { tables: [{ added: 2, retained: 1, needs_review: 0 }, { added: 3, retained: 0, needs_review: 1 }] }; },
    applyTables: () => { calls.push("apply"); }, restoreGame: () => { calls.push("restore"); }, ...extra,
  });
  const extract = (stub, tools = ready) => extractText({ root: mine }, { step: () => {} }, { nikke: stub, tools });

  await test("NIKKE runs extractLocale, then importTables, and nothing else", async () => {
    const calls = [];
    assert.deepEqual(await extract(fake(calls)), { added: 5, retained: 1, needs_review: 1, complete: true, errors: [] });
    assert.deepEqual(calls, ["extract", "import"]);
  });
  await test("both NIKKE refusals give NIKKE_PATCHED", async () => {
    const no = message => () => { throw new Error(message); };
    await assert.rejects(extract(fake([], { extractLocale: no("the game still has the Vietnamese patch: nikke_restore first, or extract from an unmodified install") })), { code: "NIKKE_PATCHED" });
    await assert.rejects(extract(fake([], { importTables: no("Locale_System has Vietnamese text in its English column (extracted from a patched game?): extract from an unmodified install") })), { code: "NIKKE_PATCHED" });
    await assert.rejects(extract(fake([], { extractLocale: no("disk full") })), { message: "disk full" });
  });
  await test("NIKKE is checked again before extraction, and missing Python is named", async () => {
    const calls = [];
    await assert.rejects(extract(fake(calls), { nikke: () => false, nikkeSetup: () => true }), error => error.code === "TOOLS_MISSING" && error.details[0] === "nikke-packages");
    fs.rmSync(path.join(nikke.saus, "catalog.ndb"));
    await assert.rejects(extract(fake(calls)), { code: "NIKKE_CATALOG_MISSING" });
    assert.deepEqual(calls, []);
  });
  console.log(passed + " app job tests passed");
})().then(clean, error => { console.error(error); clean(); process.exit(1); });
