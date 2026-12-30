"use strict";
// Desktop app: the "Bản dịch" screen, through the real app-server and its worker, for both storage formats.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, rpgGame, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-app-rows-");
const { rowsMethods } = require("../src/app/rows");
const { initProject } = require("../src/core/project");
const { mergeSourceEntries, applyProjectTranslations, batchProjectTranslations, readTranslations } = require("../src/core/project-translation");
const { migrateStore } = require("../src/core/translation-store");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const code = expected => error => { assert.equal(error.code, expected, error.message); return true; };
const keys = page => page.items.map(item => item.key);
const edit = (item, change) => ({ id: item.id, expected_key: item.key, expected_value: item.value, ...change });

function makeProject(name, split) {
  const root = path.join(temp, name);
  fs.mkdirSync(root);
  const project = initProject(root, rpgGame(path.join(temp, name + "-game")));
  mergeSourceEntries(project, "Scene.lsc", [
    { locator: "Scene:one_01", value: "Hello {0}", context: "Speaker: Rapi" }, { locator: "Scene:one_02", value: "All clear." }, { locator: "Scene:two_01", value: "<b>Encounter!</b>" }]);
  mergeSourceEntries(project, "Menu.lsc", [{ locator: "Menu:start", value: "Start" }]);
  const file = path.join(root, project.outputs.translations);
  if (split) migrateStore(project, file, readTranslations, 1500);
  return { root, project, file };
}

(async () => {
  for (const split of [false, true]) {
    const kind = split ? " (parts)" : " (one file)";
    const { root, project, file } = makeProject(split ? "Parts" : "Single", split);
    const app = client({ methods: rowsMethods({ lockWaitMs: 1500 }) });
    const page = params => app.call("rows.page", { root, ...params });
    const apply = (...entries) => app.call("rows.apply", { root, entries });

    await test("pages, filters, search, source and scene agree with the core" + kind, async () => {
      const all = await page({ limit: 3 });
      assert.deepEqual([all.total, all.matched, all.offset, keys(all)], [4, 4, 0, ["Hello {0}", "All clear.", "<b>Encounter!</b>"]]);
      assert.deepEqual(keys(await page({ limit: 3, offset: 3 })), ["Start"]);
      // A page that is gone becomes the last one.
      const last = await page({ limit: 3, offset: 90 });
      assert.deepEqual([last.offset, keys(last)], [3, ["Start"]]);
      assert.deepEqual(keys(await page({ query: "ALL clear" })), ["All clear."]);
      assert.deepEqual(keys(await page({ locator: "one_" })), ["Hello {0}", "All clear."]);
      assert.deepEqual(keys(await page({ locator: "Scene:two" })), ["<b>Encounter!</b>"]);
      assert.deepEqual(keys(await page({ source: "Menu.lsc" })), ["Start"]);
      assert.deepEqual((await page({ query: "nothing like this" })).items, []);
      assert.deepEqual(await app.call("rows.sources", { root }), [{ path: "Menu.lsc", count: 1 }, { path: "Scene.lsc", count: 3 }]);
      assert.deepEqual(all.items[2].tags, ["<b>", "</b>"]);
      for (const only of ["all", "untranslated", "flagged", "needs_review", "unreviewed", "changes_requested", "approved", "update_delta"]) {
        assert.deepEqual(keys(await page({ only })), batchProjectTranslations(project, { only }).items.map(item => item.key), only);
      }
      await assert.rejects(page({ only: "everything" }), code("BAD_REQUEST"));
    });

    await test("one row comes with its scene, neighbours and context" + kind, async () => {
      const [first, second] = (await page({})).items;
      const detail = await app.call("rows.detail", { root, id: second.id });
      assert.deepEqual([detail.prev, detail.next, detail.scene], [{ key: "Hello {0}", value: "" }, { key: "<b>Encounter!</b>", value: "" }, "Scene:one_"]);
      assert.equal((await app.call("rows.detail", { root, id: first.id })).context, readTranslations(file).strings[0].source_context ?? null);
      assert.equal(await app.call("rows.detail", { root, id: "gone" }), null);
    });

    await test("saving updates the open rows, and filters follow" + kind, async () => {
      const [first, second, third] = (await page({})).items;
      const saved = await apply(edit(first, { value: "Chào {0}", review: { state: "approved" } }), edit(second, { value: "An toàn." }));
      assert.deepEqual([saved.applied, saved.conflicts, saved.rejected], [2, [], []]);
      assert.deepEqual(keys(await page({ only: "approved" })), ["Hello {0}"]);
      assert.deepEqual(keys(await page({ only: "unreviewed" })), ["All clear."]);
      assert.deepEqual(keys(await page({ query: "an toàn" })), ["All clear."]);
      assert.equal((await page({})).revision, saved.revision);
      assert.equal((await app.call("rows.detail", { root, id: first.id })).item.value, "Chào {0}");
      assert.deepEqual(readTranslations(file).strings.map(row => row.value || ""), ["Chào {0}", "An toàn.", "", ""]);
      const refused = await apply(edit(third, { value: "Chạm địch!" }));
      assert.deepEqual([refused.applied, refused.rejected[0].issues[0]], [0, { kind: "tag", args: ["<b>", "1", "0"] }]);
      assert.equal((await apply(edit(third, { review: { state: "approved" } }))).rejected[0].issues[0].kind, "empty");
      await assert.rejects(app.call("rows.apply", { root, entries: [{ id: first.id, value: "x" }] }), code("BAD_REQUEST"));
      // An edit of an approved row loses the approval.
      await apply(edit({ ...first, value: "Chào {0}" }, { value: "Xin chào {0}" }));
      assert.deepEqual(keys(await page({ only: "approved" })), []);
    });

    await test("a row changed by someone else is never overwritten, and is seen at once" + kind, async () => {
      const [, second] = (await page({})).items;
      applyProjectTranslations(project, { entries: [{ id: second.id, expected_value: second.value, value: "Đã sạch bóng." }] });
      const result = await apply(edit(second, { value: "Ổn cả." }));
      assert.deepEqual([result.applied, result.conflicts], [0, [second.id]]);
      assert.equal((await app.call("rows.detail", { root, id: second.id })).item.value, "Đã sạch bóng.");
      const moved = await apply({ ...edit({ ...second, value: "Đã sạch bóng." }, { value: "Ổn cả." }), expected_key: "Another text" });
      assert.deepEqual([moved.applied, moved.conflicts], [0, [second.id]]);
      // Two saves by two programs, with no read in between.
      applyProjectTranslations(project, { entries: [{ id: second.id, expected_value: "Đã sạch bóng.", value: "Yên rồi." }] });
      await apply(edit((await page({})).items[3], { value: "Bắt đầu" }));
      assert.deepEqual((await page({})).items.map(item => item.value), ["Xin chào {0}", "Yên rồi.", "", "Bắt đầu"]);
    });

    await test("a busy project is waited for, its lock stays, and a damaged file is named" + kind, async () => {
      const busy = path.join(root, ".na-hook.lock");
      const [first] = (await page({})).items;
      fs.writeFileSync(busy, JSON.stringify({ pid: process.pid, created: Date.now() }));
      await assert.rejects(apply(edit(first, { value: "Chào bạn {0}" })), code("PROJECT_LOCKED"));
      assert.ok(fs.existsSync(busy));
      setTimeout(() => fs.unlinkSync(busy), 400);
      assert.equal((await apply(edit(first, { value: "Chào bạn {0}" }))).applied, 1);
      const good = fs.readFileSync(file);
      fs.writeFileSync(file, "{ broken");
      await assert.rejects(page({}), error => code("TRANSLATIONS_DAMAGED")(error) && error.message.includes(file));
      fs.writeFileSync(file, good);
      assert.equal((await page({})).items[0].value, "Chào bạn {0}");
    });

    await test("closing the app finishes a save that has started" + kind, async () => {
      const [first] = (await page({})).items;
      const saving = apply(edit(first, { value: "Lưu cuối {0}" }));
      await app.end();
      assert.equal((await saving).applied, 1);
      assert.equal(readTranslations(file).strings[0].value, "Lưu cuối {0}");
    });
  }

  await test("another project replaces the one in memory; a missing one is refused", async () => {
    const app = client({ methods: rowsMethods() });
    const [a, b] = ["Single", "Parts"].map(name => path.join(temp, name));
    const [first] = (await app.call("rows.page", { root: a })).items;
    const saving = app.call("rows.apply", { root: a, entries: [edit(first, { value: "Kịp lưu {0}" })] });
    assert.equal((await app.call("rows.page", { root: b })).total, 4);
    assert.equal((await saving).applied, 1);
    assert.equal((await app.call("rows.page", { root: a })).items[0].value, "Kịp lưu {0}");
    await assert.rejects(app.call("rows.page", { root: path.join(temp, "none") }), code("PROJECT_MISSING"));
    await assert.rejects(app.call("rows.page", {}), code("BAD_REQUEST"));
    await app.end();
  });

  await test("a project nobody looks at leaves the memory and comes back when asked for", async () => {
    const app = client({ methods: rowsMethods({ idleMs: 50 }) }), root = path.join(temp, "Parts");
    assert.equal((await app.call("rows.page", { root })).total, 4);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await app.call("rows.page", { root })).total, 4);
    await app.end();
  });

  await test("the guide is saved only over the version that was read", async () => {
    const app = client({ methods: rowsMethods() }), root = path.join(temp, "Single");
    const guide = await app.call("guide.read", { root });
    const saved = await app.call("guide.write", { root, content: "# Mới", expectedHash: guide.hash });
    assert.equal((await app.call("guide.read", { root })).hash, saved.hash);
    const late = await app.call("guide.write", { root, content: "# Khác", expectedHash: guide.hash });
    assert.deepEqual(late, { conflict: { content: "# Mới", hash: saved.hash } });
    assert.equal((await app.call("guide.read", { root })).content, "# Mới");
    await app.end();
  });

  console.log("\n" + passed + " translation screen tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { clean(); process.exit(); });
