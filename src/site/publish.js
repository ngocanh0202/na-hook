"use strict";
// Put the website and the installer on GitHub (Pages + Releases), or take them down.
// Two steps, always: the plan shows what becomes public and returns a code; only that code starts the work.
// Each step first looks at what GitHub already has, so running again after a failure continues.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWithin } = require("../core/project");
const { hashFile } = require("../release/release");
const { gameInfo } = require("../release/subs-export");
const { buildSite, siteFiles, siteDir, readState, writeState } = require("./build");
const { readConfig } = require("./content");
const { connect, SiteError } = require("./github");

const LIMIT = 2 * 1024 ** 3;
const UPLOAD_TIME = 3 * 60 * 60 * 1000;
const VERSION = /^\d+\.\d+\.\d+$/;
const slug = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "game";
const isoDate = time => { const now = new Date(time); return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-"); };
const vnDate = time => isoDate(time).split("-").reverse().join("/");
const megabytes = size => Math.max(1, Math.round(size / 1048576)).toLocaleString("vi-VN") + " MB";
const blob = data => createHash("sha1").update("blob " + data.length + "\0").update(data).digest("hex");
const codeOf = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 10);
const remoteUrl = repo => "https://github.com/" + repo + ".git";
const pageUrl = repo => { const [owner, name] = repo.split("/"), host = owner.toLowerCase() + ".github.io"; return "https://" + host + "/" + (name.toLowerCase() === host ? "" : name + "/"); };
const hasGit = dir => fs.existsSync(path.join(dir, ".git"));

/** The repository this site already belongs to: published before, or website/.git points there. */
async function knownRepo(project, git) {
  const dir = siteDir(project), state = readState(project);
  let origin = null;
  if (hasGit(dir)) origin = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec((await git(dir, ["config", "--get", "remote.origin.url"], { allow: [1] })).text.trim())?.[1] || null;
  const recorded = state?.publish?.repo || null;
  if (recorded && origin && recorded.toLowerCase() !== origin.toLowerCase()) throw new SiteError("SITE_REPO_CONFLICT", "website/.git points to " + origin + " but the site was published to " + recorded);
  return recorded || origin;
}

function pickInstaller(project, file) {
  const release = resolveWithin(project.root, project.outputs.release);
  let target;
  if (file) {
    target = resolveWithin(project.root, file);
    if (!/\.exe$/i.test(target) || !fs.existsSync(target) || !fs.statSync(target).isFile()) throw new SiteError("INSTALLER_MISSING", "no installer at " + file);
  } else {
    const all = fs.existsSync(release) ? fs.readdirSync(release).filter(name => /\.exe$/i.test(name) && !/^na-hook-test-/i.test(name)).map(name => path.join(release, name)) : [];
    target = all.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (!target) return null;
  }
  const { size, mtimeMs } = fs.statSync(target);
  if (size >= LIMIT) throw new SiteError("INSTALLER_TOO_LARGE", "GitHub takes files under 2 GiB: " + path.basename(target));
  const base = path.basename(target), title = slug(gameInfo(project).title);
  return { path: target, file: base, name: /^na-hook-/i.test(base) || slug(base.slice(0, -4)) !== base.slice(0, -4) ? title + "-Viet-hoa-" + isoDate(mtimeMs) + ".exe" : base, size, mtimeMs, sha256: hashFile(target), test: /^na-hook-test-/i.test(base) };
}

function nextVersion(tags) {
  const versions = tags.map(tag => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number)).filter(Boolean).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
  return versions.length ? versions[0][0] + "." + (versions[0][1] + 1) + ".0" : "0.1.0";
}

const line = text => String(text ?? "").replace(/\s+/g, " ").replace(/[\\`*_[\]<>|]/g, "\\$&").trim();

function releaseText(project, config, progress, installer, version, url) {
  const game = gameInfo(project), done = [];
  for (const section of progress.sections) {
    const items = section.items.filter(item => item.d / item.n >= 0.995);
    if (items.length === section.items.length) done.push(line(section.title) + ": đủ " + items.length + " mục");
    else if (items.length) done.push(line(section.title) + ": " + items.length + "/" + section.items.length + " mục (" + items.slice(0, 8).map(item => line(item.name)).join(", ") + (items.length > 8 ? "…" : "") + ")");
  }
  const name = "Việt hóa " + version + " cho " + config.ten + (game.version ? " " + game.version : "");
  const body = [
    "| | |", "|---|---|",
    "| **Phiên bản bản dịch** | " + version + " (đóng gói ngày " + vnDate(installer.mtimeMs) + ") |",
    ...(game.version ? ["| **Phiên bản game** | " + line(config.ten) + " " + line(game.version) + " |"] : []), "",
    ...(config.canhBao || []).flatMap(item => ["> " + (item.ten ? "**" + line(item.ten) + "** " : "") + line(item.noiDung), ""]),
    "## Tiến độ bản dịch",
    ...done.map(text => "- " + text),
    "- Tính chung khoảng " + Math.floor(progress.total.d / progress.total.n * 100) + "% chữ trong game. Phần còn lại vẫn là chữ gốc. Xem chi tiết ở [trang tiến độ](" + url + ").",
    ...(installer.stale ? ["- Bản cài được đóng gói trước lần dịch mới nhất nên có thể thiếu phần vừa dịch."] : []), "",
    "## Cài đặt",
    ...(config.buocCai || []).map((step, index) => (index + 1) + ". **" + line(step.ten) + ".** " + line(step.noiDung)), "",
    "Giữ lại file `.exe` để gỡ về sau.", "",
    "SHA-256: `" + installer.sha256 + "`", "",
  ].join("\n");
  return { name, body };
}

/**
 * What local git and GitHub's main branch hold. removed: old pictures; others: files the owner committed that would become public.
 * Files of the owner that are public already (a licence, a domain name) stay as they are.
 */
async function compare(dir, repo, exists, files, { api, git }) {
  const remote = exists ? (await api("repos/" + repo + "/branches/main", { missing: null }))?.commit.sha || null : null;
  let head = null, tree = new Map(), unpushed = [];
  if (hasGit(dir)) head = (await git(dir, ["rev-parse", "--verify", "-q", "HEAD"], { allow: [1] })).text.trim() || null;
  const log = async range => (await git(dir, ["log", "--format=%h%x09%ae%x09%s", ...range])).split("\n").filter(Boolean).map(text => { const [id, email, subject] = text.split("\t"); return { id, email, subject }; });
  if (remote) {
    if (!head) throw new SiteError("SITE_HISTORY", repo + " already has files, and website/ has no git history to continue from. Clone that repository into website/ first, or choose another name");
    await git(dir, ["fetch", "-q", remoteUrl(repo), "main"], { timeout: 600000 });
    if (!(await git(dir, ["merge-base", "--is-ancestor", remote, "HEAD"], { allow: [1] })).ok) throw new SiteError("SITE_HISTORY", repo + " has commits that website/ does not have. Run git pull in website/, then try again");
    for (const entry of (await git(dir, ["ls-tree", "-r", "-z", remote])).split("\0").filter(Boolean)) { const [meta, name] = entry.split("\t"); tree.set(name, meta.split(" ")[2]); }
    unpushed = await log([remote + "..HEAD"]);
  } else if (head) unpushed = await log(["HEAD"]);
  const ours = new Set(files.map(file => file.name));
  const others = unpushed.length ? (await git(dir, ["ls-tree", "-r", "-z", "--name-only", "HEAD"])).split("\0").filter(name => name && !ours.has(name) && !tree.has(name)) : [];
  return { head, remote, unpushed, others, changed: files.filter(file => tree.get(file.name) !== file.blob).map(file => file.name), removed: [...tree.keys()].filter(name => name.startsWith("anh/") && !ours.has(name)) };
}

function describe(plan) {
  const { installer, release } = plan;
  const list = names => names.length > 12 ? names.slice(0, 12).join(", ") + " và " + (names.length - 12) + " file khác" : names.join(", ");
  return [
    "Sẽ công khai trên GitHub, ai cũng xem được:",
    "- Tài khoản: " + plan.login,
    "- Repo: " + plan.repo + (!plan.exists ? " (tạo mới)" : plan.private ? " (đang riêng tư, sẽ chuyển thành công khai)" : " (đã có)"),
    "- Trang: " + plan.url + (plan.pages ? "" : " (sẽ bật GitHub Pages)"),
    plan.changed.length ? "- File trang thêm hoặc đổi: " + list(plan.changed) : "- Trang: không có gì mới",
    ...(plan.removed.length ? ["- Ảnh cũ sẽ bỏ khỏi repo (vẫn còn trong lịch sử): " + list(plan.removed)] : []),
    ...(plan.unpushed.length ? ["- Commit bạn tự tạo, chưa đăng: " + plan.unpushed.map(item => item.id + " " + item.subject + " <" + item.email + ">").join("; ")] : []),
    ...(plan.others.length ? ["- File khác nằm trong các commit đó: " + list(plan.others)] : []),
    !installer ? "- Bộ cài: không có"
      : release.published ? "- Bộ cài: " + installer.file + " đã đăng ở " + release.tag
      : "- Bộ cài: " + installer.name + ", " + megabytes(installer.size) + ", đóng gói ngày " + vnDate(installer.mtimeMs) + "\n- Bản phát hành: " + release.tag + " · " + release.name,
    ...(plan.warnings.length ? ["", "Lưu ý:", ...plan.warnings.map(text => "- " + text)] : []),
    "", plan.nothing_to_do ? "Mọi thứ đã được đăng." : "Mã xác nhận: " + plan.code,
  ].join("\n");
}

/**
 * Nothing is sent. options: repo (name or owner/name), version (x.y.z), installer (project file), noInstaller, useExisting;
 * rebuild: false keeps website/ as it is.
 */
async function planPublish(project, { repo, version, installer: file, noInstaller = false, useExisting = false, rebuild = true } = {}, deps) {
  const github = connect(deps), { api, git, account } = github;
  if (version != null && !VERSION.test(version)) throw new SiteError("BAD_REQUEST", "the version must look like 0.2.0");
  const { login } = await account(), dir = siteDir(project);
  const known = await knownRepo(project, git);
  let full = repo ? (repo.includes("/") ? repo : login + "/" + repo) : known || login + "/" + slug(gameInfo(project).title).toLowerCase() + "-viet-hoa";
  if (!/^[\w.-]+\/[\w.-]+$/.test(full)) throw new SiteError("BAD_REQUEST", "not a repository name: " + full);
  if (known && full.toLowerCase() !== known.toLowerCase()) throw new SiteError("SITE_REPO_CONFLICT", "this site already belongs to " + known);
  const info = await api("repos/" + full, { missing: null });
  if (info) {
    full = info.full_name;
    if (!known && !useExisting) throw new SiteError("SITE_REPO_TAKEN", full + " already exists and this project did not publish it. Choose another name, or allow the existing one");
    if (!info.permissions?.push) throw new SiteError("SITE_REPO_TAKEN", login + " cannot write to " + full);
  }
  const notes = rebuild ? buildSite(project, { repo: full }).notes : [];
  if (!readState(project)) throw new SiteError("SITE_PLAN_CHANGED", "the site was not built yet: look at the preview first");
  const files = siteFiles(project).map(name => { const data = fs.readFileSync(path.join(dir, name)); return { name, size: data.length, blob: blob(data) }; });
  const config = readConfig(path.join(dir, "config.js")), dataText = fs.readFileSync(path.join(dir, "data.js"), "utf8");
  const progress = JSON.parse(dataText.slice(dataText.indexOf("{"))), exists = Boolean(info);
  const history = await compare(dir, full, exists, files, github);
  const pages = exists ? await api("repos/" + full + "/pages", { missing: null }) : null, url = pages?.html_url || pageUrl(full);

  const installer = noInstaller ? null : pickInstaller(project, file), warnings = [];
  let release = null;
  if (installer) {
    const translations = resolveWithin(project.root, project.outputs.translations);
    installer.stale = fs.statSync(translations).mtimeMs > installer.mtimeMs;
    const releases = exists ? await api("repos/" + full + "/releases?per_page=100") : [], tags = exists ? (await api("repos/" + full + "/tags?per_page=100")).map(tag => tag.name) : [];
    const holds = item => item.assets.some(asset => asset.digest === "sha256:" + installer.sha256) || (item.body || "").includes(installer.sha256);
    const same = releases.find(item => !item.draft && holds(item)), draft = same ? null : releases.find(item => item.draft && holds(item) && (!version || item.tag_name === "v" + version));
    if (same) release = { published: true, tag: same.tag_name, name: same.name };
    else {
      const taken = [...tags, ...releases.map(item => item.tag_name)], number = version || (draft ? draft.tag_name.slice(1) : nextVersion(taken));
      if (!draft && taken.includes("v" + number)) throw new SiteError("SITE_VERSION_TAKEN", "version " + number + " was already released: choose a higher one");
      release = { published: false, tag: "v" + number, id: draft?.id || null, ...releaseText(project, config, progress, installer, number, url) };
      if (installer.stale) warnings.push("Bộ cài được đóng gói trước lần dịch mới nhất. Muốn người chơi có phần mới dịch thì đóng gói lại trước.");
      if (installer.test) warnings.push("Đây là bộ cài thử (na-hook-test).");
    }
  } else if (!noInstaller) warnings.push("Chưa có bộ cài trong thư mục release: trang sẽ ghi là bản tải chưa được đăng.");
  if (Object.keys(config.anh || {}).length) warnings.push("Trang dùng hình của game. Bản dịch và hình ảnh thuộc quyền của chủ sở hữu game: họ có thể yêu cầu gỡ, và GitHub có thể khóa repo.");
  else warnings.push("Bản dịch dựa trên nội dung thuộc quyền của chủ sở hữu game: họ có thể yêu cầu gỡ, và GitHub có thể khóa repo.");
  if (gameInfo(project).title === "NIKKE" && installer) warnings.push("NIKKE là game online có chống gian lận: người cài có thể bị khóa tài khoản. Bộ cài cũng chứa bảng chữ và một file gốc của game.");
  if (history.unpushed.some(item => !/@users\.noreply\.github\.com$/.test(item.email))) warnings.push("Commit bạn tự tạo có ghi email thật, email đó sẽ công khai.");

  const plan = {
    login, repo: full, exists, private: Boolean(info?.private), url, pages: Boolean(pages), files: files.map(({ name, size }) => ({ name, size })),
    changed: history.changed, removed: history.removed, unpushed: history.unpushed, others: history.others, installer, release, warnings, notes, index: path.join(dir, "index.html"),
  };
  plan.nothing_to_do = exists && !plan.private && plan.pages && !plan.changed.length && !plan.removed.length && !plan.unpushed.length && (!release || release.published);
  plan.code = codeOf([login, full, exists, plan.private, plan.pages, files, history.head, history.remote, plan.removed, installer && [installer.name, installer.sha256], release && [release.tag, release.published, release.body]]);
  plan.preview = describe(plan);
  return plan;
}

const record = (project, values) => { const state = readState(project); writeState(project, { ...state, publish: { ...state.publish, ...values } }); };
function checkCode(plan, confirm) {
  if (typeof confirm !== "string" || confirm.trim() !== plan.code) throw new SiteError("SITE_PLAN_CHANGED", "the confirmation code does not match what would be sent now: look at the preview again and confirm its new code");
}

async function pushFiles(project, plan, { git, account }) {
  const dir = siteDir(project), names = plan.files.map(file => file.name), { login, email } = await account();
  if (!hasGit(dir)) await git(dir, ["init", "-q", "-b", "main"]);
  if (!(await git(dir, ["config", "--get", "remote.origin.url"], { allow: [1] })).ok) await git(dir, ["remote", "add", "origin", remoteUrl(plan.repo)]);
  // Only the files in the preview go into the commit, whatever the owner had staged.
  if ((await git(dir, ["rev-parse", "--verify", "-q", "HEAD"], { allow: [1] })).ok) await git(dir, ["reset", "-q"]);
  await git(dir, ["add", "--force", "--", ...names]);
  const extra = (await git(dir, ["ls-files", "-z"])).split("\0").filter(name => name.startsWith("anh/") && !names.includes(name));
  if (extra.length) await git(dir, ["rm", "-q", "--cached", "--", ...extra]);
  if (!(await git(dir, ["diff", "--cached", "--quiet"], { allow: [1] })).ok) {
    await git(dir, ["-c", "user.name=" + login, "-c", "user.email=" + email, "-c", "commit.gpgsign=false", "commit", "-q", "-m", plan.pages ? "Cập nhật trang và tiến độ" : "Trang tiến độ và tải bản Việt hóa"]);
  }
  await git(dir, ["push", "-q", remoteUrl(plan.repo), "HEAD:refs/heads/main"], { timeout: 600000 });
}

async function publishRelease(project, plan, { api, gh }) {
  const { installer, release } = plan, base = "repos/" + plan.repo + "/releases";
  const id = release.id || (await api(base, { method: "POST", body: { tag_name: release.tag, target_commitish: "main", name: release.name, body: release.body, draft: true } })).id;
  const good = item => { const asset = item.assets.find(entry => entry.name === installer.name); return Boolean(asset) && asset.state === "uploaded" && asset.size === installer.size && (!asset.digest || asset.digest === "sha256:" + installer.sha256); };
  if (!good(await api(base + "/" + id))) {
    // The file name is the name players see, so upload it under that name.
    const near = path.dirname(installer.path);
    for (const name of fs.readdirSync(near)) {   // left by an upload that was stopped
      const old = path.join(near, name);
      if (/^\.upload-/.test(name) && Date.now() - fs.statSync(old).mtimeMs > UPLOAD_TIME) fs.rmSync(old, { recursive: true, force: true });
    }
    const folder = fs.mkdtempSync(path.join(near, ".upload-")), target = path.join(folder, installer.name);
    try {
      try { fs.linkSync(installer.path, target); } catch { fs.copyFileSync(installer.path, target); }
      await gh(["release", "upload", release.tag, target, "--clobber", "-R", plan.repo], { timeout: UPLOAD_TIME });
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
    if (!good(await api(base + "/" + id))) throw new SiteError("GITHUB_FAILED", "the uploaded installer differs from the one here. It stays an unpublished draft: run publish again");
  }
  return (await api(base + "/" + id, { method: "PATCH", body: { name: release.name, body: release.body, draft: false, make_latest: "true" } })).html_url;
}

/** Do what the plan with this code says. onStep(name): repo, site, installer, pages, check. */
async function publish(project, { confirm, onStep = () => {}, ...options } = {}, deps) {
  const github = connect(deps), { api, gh, fetchText, wait } = github;
  const plan = await planPublish(project, { ...options, rebuild: false }, deps);
  checkCode(plan, confirm);
  onStep("repo");
  record(project, { repo: plan.repo });   // from here on the name is ours, also if the next step is interrupted
  if (!plan.exists) await gh(["repo", "create", plan.repo, "--public", "--description", gameInfo(project).title + " Việt hóa: tiến độ và bản tải", "--homepage", plan.url]);
  else if (plan.private) await gh(["repo", "edit", plan.repo, "--visibility", "public", "--accept-visibility-change-consequences"]);
  onStep("site");
  if (plan.changed.length || plan.removed.length || plan.unpushed.length) await pushFiles(project, plan, github);
  let release_url = null;
  if (plan.release && !plan.release.published) { onStep("installer"); release_url = await publishRelease(project, plan, github); }
  onStep("pages");
  let url = plan.url;
  if (!plan.pages) url = (await api("repos/" + plan.repo + "/pages", { method: "POST", body: { build_type: "legacy", source: { branch: "main", path: "/" } } })).html_url || url;
  onStep("check");
  const wanted = fs.readFileSync(path.join(siteDir(project), "data.js"), "utf8");
  let live = false;
  for (let attempt = 0; attempt < 18 && !live; attempt++) {
    if (attempt) await wait(10000);
    live = await fetchText(url + "data.js?v=" + plan.code + attempt) === wanted;
  }
  record(project, { url, ...(plan.release ? { version: plan.release.tag, installer_sha256: plan.installer.sha256 } : {}), at: new Date().toISOString(), down: false });
  return { repo: plan.repo, url, live, version: plan.release?.tag || null, release_url, installer: plan.installer?.name || null,
    ...(live ? {} : { note: "Đã đăng xong, nhưng GitHub còn đang dựng trang. Mở lại địa chỉ trang sau vài phút." }) };
}

/** Nothing is changed. */
async function planUnpublish(project, deps) {
  const { api, git, account } = connect(deps), { login } = await account(), repo = await knownRepo(project, git);
  const info = repo && await api("repos/" + repo, { missing: null });
  if (!info) throw new SiteError("SITE_NOT_PUBLISHED", "this project has no published site");
  const pages = Boolean(await api("repos/" + repo + "/pages", { missing: null }));
  const plan = { login, repo: info.full_name, private: info.private, pages, nothing_to_do: info.private && !pages };
  plan.code = codeOf(["unpublish", login, plan.repo, plan.private, pages]);
  plan.preview = plan.nothing_to_do ? plan.repo + " đã được gỡ xuống." : ["Sẽ gỡ " + plan.repo + " xuống:", "- Tắt trang web và chuyển repo thành riêng tư. Người khác không còn xem trang hay tải bộ cài.",
    "- Không xóa gì: đăng lại được. Lượt sao và người theo dõi repo có thể mất.", "- Bản người khác đã tải hoặc sao chép (fork) không bị ảnh hưởng.", "", "Mã xác nhận: " + plan.code].join("\n");
  return plan;
}

async function unpublish(project, { confirm } = {}, deps) {
  const { api, gh } = connect(deps), plan = await planUnpublish(project, deps);
  checkCode(plan, confirm);
  if (plan.pages) await api("repos/" + plan.repo + "/pages", { method: "DELETE", missing: {} });
  if (!plan.private) await gh(["repo", "edit", plan.repo, "--visibility", "private", "--accept-visibility-change-consequences"]);
  if (readState(project)) record(project, { repo: plan.repo, down: true });
  return { repo: plan.repo, down: true };
}

module.exports = { planPublish, publish, planUnpublish, unpublish, SiteError };
