"use strict";
// Desktop app: the player website.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, snapshot, rpgGame, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-app-site-");
const { createProject } = require("../src/app/projects");
const { tasks } = require("../src/app/site");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }

(async () => {
  const app = client();
  const run = async params => { const { job } = await app.call("jobs.start", params); return (await app.event(item => item.event === "job.done" && item.data.job === job)).data; };
  try {
    const game = rpgGame(path.join(temp, "Trò chơi & bạn"), ["Hero Quest", "Potion"]);
    const { root } = createProject({ gameDir: game, dir: path.join(temp, "dự án") });
    const index = path.join(root, "website", "index.html");
    await test("a project without text is a known error", async () => assert.equal((await run({ kind: "site", root })).error.code, "SITE_NO_TEXT"));
    put(path.join(root, "translations.json"), JSON.stringify({ metadata: { language: "vi" }, strings: [{ id: "a", key: "Hello", value: "Chào", source_ref: { path: "data/Map001.json", locator: "/1" } }, { id: "b", key: "Bye", value: "", source_ref: { path: "data/Map001.json", locator: "/2" } }] }));
    await test("a page made elsewhere needs a yes", async () => {
      put(index, "mine");
      assert.deepEqual(await app.call("site.options", { root }), { built: false, foreign: true, index, url: null, repo: null });
      assert.equal((await run({ kind: "site", root })).status, "failed");
      assert.equal(fs.readFileSync(index, "utf8"), "mine");
      const before = snapshot(game), { status, result } = await run({ kind: "site", root, adopt: true });
      assert.equal(status, "ok");
      assert.deepEqual([result.index, result.total, result.translated, result.kept], [index, 2, 1, []]);
      assert.equal(fs.readFileSync(path.join(root, result.backup, "index.html"), "utf8"), "mine");
      assert.deepEqual(snapshot(game), before);
      assert.equal((await app.call("site.options", { root })).built, true);
    });
    await test("the preview and its confirmation go through the publisher", async () => {
      const sent = [], repos = {}, deps = { wait: async () => {}, fetchText: async () => null, run: async (command, args) => {
        sent.push([command, ...args].join(" "));
        if (args[3] === "user") return { status: 0, stdout: "{\"login\":\"Me\",\"id\":1}", stderr: "" };
        if (command === "gh" && args[0] === "api" && !repos.made) return { status: 1, stdout: "", stderr: "HTTP 404" };
        return { status: 1, stdout: "", stderr: "offline" };
      } };
      const plan = await tasks["site.plan"]({ root }, {}, deps);
      assert.deepEqual([plan.repo, plan.nothing_to_do], ["Me/hero-quest-viet-hoa", false]);
      assert.ok(plan.preview.includes(plan.code));
      const steps = [], step = name => steps.push(name);
      await assert.rejects(tasks["job.site-publish"]({ root, confirm: "wrong" }, { step }, deps), { code: "SITE_PLAN_CHANGED" });
      assert.ok(!sent.some(line => /create|push|POST/.test(line)));
      await assert.rejects(tasks["job.site-publish"]({ root, confirm: plan.code }, { step }, deps), { code: "GITHUB_FAILED" });
      assert.deepEqual(steps, ["site_repo"]);
      assert.ok(sent.some(line => /^gh repo create Me\/hero-quest-viet-hoa --public/.test(line)));
      const none = { ...deps, run: async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); } };
      await assert.rejects(tasks["site.plan"]({ root }, {}, none), { code: "GITHUB_TOOLS_MISSING" });
    });
    await test("a broken config.js is a known error", async () => {
      put(path.join(root, "website", "config.js"), "window.CAU_HINH = {");
      assert.equal((await run({ kind: "site", root })).error.code, "SITE_CONFIG");
    });
    await test("bad requests are refused", async () => {
      await assert.rejects(app.call("jobs.start", { kind: "site" }), { code: "BAD_REQUEST" });
      await assert.rejects(app.call("jobs.start", { kind: "site-publish", root }), { code: "BAD_REQUEST" });
      await assert.rejects(app.call("site.plan", { root, repo: 5 }), { code: "BAD_REQUEST" });
    });
  } finally { await app.end(); clean(); }
  console.log("\n" + passed + " passed");
})().catch(error => { console.error(error); process.exit(1); });
