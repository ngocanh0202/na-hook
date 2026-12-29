"use strict";
// Publishing the website and the installer: a fake GitHub (gh), real git with a local repository as the remote.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { run } = require("../src/site/github");
const { planPublish, publish, planUnpublish, unpublish } = require("../src/site/publish");
const { buildSite, readState } = require("../src/site/build");
const { initProject, readProject } = require("../src/core/project");

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-publish-")));
const put = (file, data = "") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
const git = (dir, ...args) => { const result = spawnSync("git", ["-C", dir, "-c", "user.name=Me", "-c", "user.email=me@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); return result.stdout; };
let count = 0, hubs = 0;
function project({ installer = true } = {}) {
  const base = path.join(temp, "p" + ++count), game = path.join(base, "Game"), root = path.join(base, "work");
  put(path.join(game, "data/System.json"), JSON.stringify({ gameTitle: "Hero Đêm" })); put(path.join(game, "js/rmmz_core.js")); put(path.join(game, "Game.exe"), "MZ");
  fs.mkdirSync(root); initProject(root, game, {});
  put(path.join(root, "translations.json"), JSON.stringify({ metadata: { language: "vi" }, strings: [
    { id: "a", key: "Hello", value: "Chào", source_ref: { path: "data/Map001.json", locator: "/1" } }, { id: "b", key: "Sword", value: "", source_ref: { path: "data/Items.json", locator: "/1" } }] }));
  if (installer) { put(path.join(root, "release", "na-hook-abc.exe"), "installer one"); put(path.join(root, "release", "na-hook-test-abc.exe"), "test"); }
  const work = readProject(root);
  buildSite(work, { auto: false });   // looking for pictures is tested in site.js
  return work;
}

/** GitHub as the publisher sees it. breakAt: fail once when this command starts. */
function github({ login = "Someone", repos = {} } = {}) {
  const hub = { repos, log: [], breakAt: null, live: true };
  const own = ++hubs, bare = repo => path.join(temp, "remote-" + own, repo.replace("/", "_") + ".git");
  hub.bare = bare;
  hub.add = (repo, data = {}) => { hub.repos[repo] = { full_name: repo, private: false, permissions: { push: true }, pages: false, releases: [], ...data }; fs.mkdirSync(bare(repo), { recursive: true }); git(bare(repo), "init", "-q", "--bare", "-b", "main"); };
  const ok = value => ({ status: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" }), missing = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  let id = 0;
  function api(method, route, body) {
    if (route === "user") return login ? ok({ login, id: 42 }) : { status: 4, stdout: "", stderr: "not logged in" };
    const [, name, rest = ""] = /^repos\/([^/]+\/[^/?]+)\/?(.*)$/.exec(route), repo = hub.repos[name];
    if (!repo) return missing;
    if (!rest) return ok(repo);
    if (rest === "branches/main") { const head = spawnSync("git", ["-C", bare(name), "rev-parse", "--verify", "-q", "main"], { encoding: "utf8" }).stdout.trim(); return head ? ok({ commit: { sha: head } }) : missing; }
    if (rest === "pages") {
      if (method === "POST") repo.pages = true; else if (method === "DELETE") { repo.pages = false; return ok(""); }
      return repo.pages ? ok({ html_url: "https://someone.github.io/" + name.split("/")[1] + "/" }) : missing;
    }
    if (rest.startsWith("tags")) return ok(repo.releases.filter(item => !item.draft).map(item => ({ name: item.tag_name })));
    if (rest.startsWith("releases?")) return ok(repo.releases);
    if (rest === "releases") { const item = { id: ++id, assets: [], html_url: "https://github.com/" + name + "/releases/" + body.tag_name, ...body }; repo.releases.push(item); return ok(item); }
    const release = repo.releases.find(item => item.id === Number(rest.split("/")[1]));
    return ok(method === "PATCH" ? Object.assign(release, body) : release);
  }
  hub.run = async (command, args, options = {}) => {
    const words = command === "git" ? "git " + args.find((arg, index) => index > 1 && !arg.startsWith("-") && args[index - 1] !== "-c") : "gh " + (args[0] === "api" ? args[2] + " " + args[3].replace(/repos\/[^/]+\/[^/]+/, "repo") : args.slice(0, 2).join(" "));
    hub.log.push(words);
    if (hub.breakAt && words.startsWith(hub.breakAt)) { hub.breakAt = null; return { status: 1, stdout: "", stderr: "connection lost" }; }
    if (command === "git") return run("git", args.map(arg => { const found = /^https:\/\/github\.com\/(.+)\.git$/.exec(arg); return found && /push|fetch/.test(words) ? bare(found[1]) : arg; }), options);
    if (args[0] === "api") return api(args[2], args[3], options.input && JSON.parse(options.input));
    if (args[1] === "create") { hub.add(args[2]); return ok(""); }
    if (args[1] === "edit") { hub.repos[args[2]].private = args[4] === "private"; return ok(""); }
    if (args[1] === "upload") {
      const release = hub.repos[args[6]].releases.find(item => item.tag_name === args[2]), data = fs.readFileSync(args[3]), name = path.basename(args[3]);
      release.assets = [...release.assets.filter(item => item.name !== name), { name, state: "uploaded", size: data.length, digest: "sha256:" + createHash("sha256").update(hub.corrupt ? "x" : data).digest("hex") }];
      return ok("");
    }
    throw new Error("unexpected: " + args.join(" "));
  };
  hub.deps = work => ({ run: hub.run, wait: async () => {}, fetchText: async () => hub.live ? fs.readFileSync(path.join(work.root, "website/data.js"), "utf8") : null });
  hub.files = repo => git(bare(repo), "ls-tree", "-r", "--name-only", "main").trim().split("\n");
  return hub;
}
const writes = hub => hub.log.filter(item => /push|commit|create|edit|upload|POST|PATCH|DELETE/.test(item));
const code = value => error => { assert.equal(error.code, value, error.message); return true; };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const REPO = "Someone/hero-dem-viet-hoa";

test("the preview sends nothing; the confirmed plan publishes page, release and Pages", async () => {
  const work = project(), hub = github(), deps = hub.deps(work);
  const plan = await planPublish(work, {}, deps);
  assert.deepEqual(writes(hub), []);
  assert.equal(plan.repo, REPO);
  assert.match(plan.preview, /Hero-Dem-Viet-hoa-\d{4}-\d\d-\d\d\.exe/);
  for (const text of [plan.code, "(tạo mới)", "v0.1.0 · Việt hóa 0.1.0 cho Hero Đêm", "https://someone.github.io/hero-dem-viet-hoa/"]) assert.ok(plan.preview.includes(text), text);
  assert.ok(!plan.preview.includes(work.root));
  const result = await publish(work, { confirm: plan.code }, deps);
  assert.deepEqual([result.live, result.version, result.url], [true, "v0.1.0", "https://someone.github.io/hero-dem-viet-hoa/"]);
  assert.deepEqual(hub.files(REPO).sort(), plan.files.map(file => file.name).sort());
  assert.equal(git(hub.bare(REPO), "log", "-1", "--format=%an <%ae>", "main").trim(), "Someone <42+Someone@users.noreply.github.com>");
  const [release] = hub.repos[REPO].releases;
  assert.equal(release.draft, false);
  assert.match(release.body, /SHA-256: `[0-9a-f]{64}`/);
  assert.ok(!release.body.includes(work.root));
  assert.ok(hub.repos[REPO].pages);
  assert.deepEqual(fs.readdirSync(path.join(work.root, "release")).sort(), ["na-hook-abc.exe", "na-hook-test-abc.exe"], "no staging folder stays");

  hub.log = [];
  const again = await planPublish(work, {}, deps);
  assert.ok(again.nothing_to_do, again.preview);
  await publish(work, { confirm: again.code }, deps);
  assert.deepEqual(writes(hub), []);

  put(path.join(work.root, "release", "na-hook-def.exe"), "installer two"); fs.utimesSync(path.join(work.root, "release", "na-hook-def.exe"), new Date(), new Date(Date.now() + 5000));
  const next = await planPublish(work, {}, deps);
  assert.equal(next.release.tag, "v0.2.0");
  await publish(work, { confirm: next.code }, deps);
  assert.deepEqual(hub.repos[REPO].releases.map(item => item.tag_name), ["v0.1.0", "v0.2.0"]);
  await assert.rejects(planPublish(work, { version: "0.2.0", installer: "release/na-hook-test-abc.exe" }, deps), code("SITE_VERSION_TAKEN"));
});
test("an interruption at any step is continued by the next run", async () => {
  await Promise.all(["gh repo create", "git init", "git commit", "git push", "gh POST repo/releases", "gh release upload", "gh PATCH", "gh POST repo/pages"].map(async step => {
    const work = project(), hub = github(), deps = hub.deps(work);
    const first = await planPublish(work, {}, deps);
    hub.breakAt = step;
    await assert.rejects(publish(work, { confirm: first.code }, deps), code("GITHUB_FAILED"), step);
    const second = await planPublish(work, {}, deps);
    assert.equal((await publish(work, { confirm: second.code }, deps)).live, true, step);
    assert.deepEqual(hub.repos[REPO].releases.map(item => [item.tag_name, item.draft, item.assets.length]), [["v0.1.0", false, 1]], step);
    assert.ok(hub.repos[REPO].pages, step);
  }));
});
test("a code is only good for what was shown", async () => {
  const work = project(), hub = github(), deps = hub.deps(work);
  const plan = await planPublish(work, {}, deps);
  put(path.join(work.root, "website/config.js"), fs.readFileSync(path.join(work.root, "website/config.js"), "utf8").replace("Thoát game", "Tắt game"));
  await assert.rejects(publish(work, { confirm: plan.code }, deps), code("SITE_PLAN_CHANGED"));
  await assert.rejects(publish(work, {}, deps), code("SITE_PLAN_CHANGED"));
  await assert.rejects(publish(project(), { confirm: plan.code }, deps), code("SITE_PLAN_CHANGED"));
  assert.deepEqual(writes(hub), []);
});
test("a repository of someone else, a missing sign-in and a missing tool stop", async () => {
  const work = project(), hub = github(), deps = hub.deps(work);
  hub.add(REPO);
  await assert.rejects(planPublish(work, {}, deps), code("SITE_REPO_TAKEN"));
  assert.equal((await planPublish(work, { useExisting: true }, deps)).exists, true);
  assert.equal((await planPublish(work, { repo: "another-name" }, deps)).repo, "Someone/another-name");
  await assert.rejects(planPublish(work, { repo: "a b" }, deps), code("BAD_REQUEST"));
  await assert.rejects(planPublish(work, {}, github({ login: null }).deps(work)), code("GITHUB_SIGN_IN"));
  await assert.rejects(planPublish(work, {}, { run: async () => { throw Object.assign(new Error("x"), { code: "ENOENT" }); } }), code("GITHUB_TOOLS_MISSING"));
});
test("an existing site keeps its repository, history and other files; own commits are shown", async () => {
  const work = project({ installer: false }), hub = github(), deps = hub.deps(work), dir = path.join(work.root, "website"), name = "Someone/My-Page";
  hub.add(name, { pages: true });
  fs.rmSync(dir, { recursive: true }); fs.rmSync(path.join(work.root, "website.state.json"));
  put(path.join(dir, "index.html"), "old"); put(path.join(dir, "CNAME"), "example.com"); put(path.join(dir, "anh/old.webp"), "x"); put(path.join(dir, "config.js"), "window.CAU_HINH = {}");
  git(dir, "init", "-q", "-b", "main"); git(dir, "add", "."); git(dir, "commit", "-q", "-m", "first"); git(dir, "remote", "add", "origin", "git@github.com:" + name + ".git"); git(dir, "push", "-q", hub.bare(name), "main");
  buildSite(work, { adopt: true, auto: false });
  put(path.join(dir, "notes.txt"), "mine"); git(dir, "add", "notes.txt"); git(dir, "commit", "-q", "-m", "my note"); put(path.join(dir, "staged.txt"), "s"); git(dir, "add", "staged.txt");
  const plan = await planPublish(work, {}, deps);
  assert.deepEqual([plan.repo, plan.removed, plan.others, plan.unpushed.map(item => item.subject)], [name, ["anh/old.webp"], ["CNAME", "notes.txt"].slice(1), ["my note"]]);
  assert.match(plan.preview, /my note <me@example\.com>/);
  assert.match(plan.preview, /email thật/);
  assert.match(plan.preview, /Chưa có bộ cài/);
  const result = await publish(work, { confirm: plan.code }, deps);
  assert.deepEqual([result.repo, result.version], [name, null]);
  const files = hub.files(name);
  assert.ok(files.includes("CNAME") && files.includes("notes.txt") && !files.includes("staged.txt") && !files.includes("anh/old.webp"), files.join());
  assert.equal(git(hub.bare(name), "rev-list", "--count", "main").trim(), "3");

  const other = path.join(temp, "other-clone");
  spawnSync("git", ["clone", "-q", hub.bare(name), other]); put(path.join(other, "web-edit.txt"), "x"); git(other, "add", "."); git(other, "commit", "-q", "-m", "edited on GitHub"); git(other, "push", "-q", "origin", "HEAD:main");
  await assert.rejects(planPublish(work, {}, deps), code("SITE_HISTORY"));
  await assert.rejects(planPublish(work, { repo: "elsewhere" }, deps), code("SITE_REPO_CONFLICT"));
});
test("a damaged upload stays a draft; a page GitHub is still building is not called live", async () => {
  const work = project(), hub = github(), deps = hub.deps(work);
  hub.corrupt = true;
  await assert.rejects(publish(work, { confirm: (await planPublish(work, {}, deps)).code }, deps), code("GITHUB_FAILED"));
  assert.equal(hub.repos[REPO].releases[0].draft, true);
  hub.corrupt = false; hub.live = false;
  const result = await publish(work, { confirm: (await planPublish(work, {}, deps)).code }, deps);
  assert.equal(result.live, false);
  assert.match(result.note, /đang dựng trang/);
});
test("installers: 2 GiB and files outside the project are refused, an old one is pointed out", async () => {
  const work = project(), hub = github(), deps = hub.deps(work), big = path.join(work.root, "release/big.exe");
  fs.utimesSync(path.join(work.root, "release/na-hook-abc.exe"), new Date(0), new Date(2020, 1, 1));
  const plan = await planPublish(work, {}, deps);
  assert.match(plan.preview, /đóng gói trước lần dịch mới nhất/);
  assert.match(plan.release.body, /có thể thiếu phần vừa dịch/);
  put(big); fs.truncateSync(big, 2 * 1024 ** 3);
  await assert.rejects(planPublish(work, {}, deps), code("INSTALLER_TOO_LARGE"));
  fs.rmSync(big);
  await assert.rejects(planPublish(work, { installer: "../Game/Game.exe" }, deps));
  await assert.rejects(planPublish(work, { installer: "release/none.exe" }, deps), code("INSTALLER_MISSING"));
  assert.equal((await planPublish(work, { noInstaller: true }, deps)).installer, null);
});
test("taking it down hides everything and can be undone", async () => {
  const work = project(), hub = github(), deps = hub.deps(work);
  await assert.rejects(planUnpublish(work, deps), code("SITE_NOT_PUBLISHED"));
  await publish(work, { confirm: (await planPublish(work, {}, deps)).code }, deps);
  const plan = await planUnpublish(work, deps);
  await assert.rejects(unpublish(work, { confirm: "nope" }, deps), code("SITE_PLAN_CHANGED"));
  assert.equal(hub.repos[REPO].private, false);
  await unpublish(work, { confirm: plan.code }, deps);
  assert.deepEqual([hub.repos[REPO].private, hub.repos[REPO].pages, readState(work).publish.down], [true, false, true]);
  assert.ok((await planUnpublish(work, deps)).nothing_to_do);
  const back = await planPublish(work, {}, deps);
  assert.match(back.preview, /chuyển thành công khai/);
  await publish(work, { confirm: back.code }, deps);
  assert.deepEqual([hub.repos[REPO].private, hub.repos[REPO].pages, hub.repos[REPO].releases.length], [false, true, 1]);
});
test("the command line answers help and refuses wrong use", async () => {
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, "../bin/na-hook.js"), "site", ...args], { encoding: "utf8", env: { ...process.env, USERPROFILE: temp, HOME: temp } });
  assert.match(cli("--help").stdout, /site publish/);
  assert.notEqual(cli("nope").status, 0);
  const work = project({ installer: false }), built = JSON.parse(cli("build", "--project", work.root).stdout);
  assert.ok(fs.existsSync(built.index));
  assert.match(cli("build", "--project", work.root, "--image", "bia").stderr, /--image needs/);
});

(async () => {
  try { for (const [name, fn] of tests) { await fn(); console.log("ok - " + name); } }
  finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); }
  console.log("Website publishing: " + tests.length + " tests passed");
})().catch(error => { console.error(error); process.exit(1); });
