"use strict";
// The player website from the desktop app: build it, preview what would become public, publish, take down.
// The same two steps as the command line: only the code of a preview the user saw starts the work.

const fs = require("node:fs");
const path = require("node:path");
const { AppError } = require("./errors");
const { openProject } = require("./projects");

/** Refusals of the publisher keep their code. */
async function known(action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof require("../site/github").SiteError) throw new AppError(error.code, error.message);
    if (/website\/config\.js/.test(error.message)) throw new AppError("SITE_CONFIG", error.message);
    if (/^the project has no text yet/.test(error.message)) throw new AppError("SITE_NO_TEXT", error.message);
    throw error;
  }
}

function siteOptions({ root }) {
  const project = openProject(root), { siteDir, readState } = require("../site/build");
  const dir = siteDir(project), state = readState(project), index = path.join(dir, "index.html");
  const files = fs.existsSync(dir) && fs.readdirSync(dir).some(name => name !== ".git"), publish = state?.publish;
  return { built: Boolean(state) && fs.existsSync(index), foreign: !state && files, index, url: publish?.url && !publish.down ? publish.url : null, repo: publish?.repo || null };
}

const buildTask = ({ root, adopt }, { step }) => known(() => {
  step("site");
  const { index, backup, kept, progress, notes } = require("../site/build").buildSite(openProject(root), { adopt });
  return { index, backup, kept, total: progress.total.n, translated: progress.total.d, notes };
});

const publishOptions = ({ repo, version, noInstaller, useExisting }) => ({ repo: repo || undefined, version: version || undefined, noInstaller: noInstaller === true, useExisting: useExisting === true });

const planTask = ({ root, down, ...options }, _, deps) => known(async () => {
  const site = require("../site/publish"), project = openProject(root);
  const plan = down ? await site.planUnpublish(project, deps) : await site.planPublish(project, publishOptions(options), deps);
  return { code: plan.code, preview: plan.preview, nothing_to_do: plan.nothing_to_do, repo: plan.repo };
});

const publishTask = ({ root, down, confirm, ...options }, { step }, deps) => known(async () => {
  const site = require("../site/publish"), project = openProject(root);
  if (down) { step("unpublish"); return { ...await site.unpublish(project, { confirm }, deps), url: null, live: false, version: null }; }
  const { repo, url, live, version } = await site.publish(project, { ...publishOptions(options), confirm, onStep: name => step("site_" + name) }, deps);
  return { repo, url, live, version, down: false };
});

const tasks = { "job.site": buildTask, "job.site-publish": publishTask, "site.options": siteOptions, "site.plan": planTask };

function request({ root, repo, version, noInstaller, useExisting, down }) {
  if (typeof root !== "string" || !root) throw new AppError("BAD_REQUEST", "root is required");
  for (const value of [repo, version]) if (value != null && typeof value !== "string") throw new AppError("BAD_REQUEST", "repo and version must be text");
  return { root: path.resolve(root), repo: repo || null, version: version || null, noInstaller: noInstaller === true, useExisting: useExisting === true, down: down === true };
}
const siteKind = params => { const { root } = request(params); return { key: params.root, payload: { root, adopt: params.adopt === true } }; };
const publishKind = params => {
  if (typeof params.confirm !== "string" || !params.confirm) throw new AppError("BAD_REQUEST", "confirm is required");
  return { key: params.root, payload: { ...request(params), confirm: params.confirm } };
};

const siteMethods = () => ({
  "site.options": (params, ctx) => ctx.run("site.options", params).promise,
  "site.plan": (params, ctx) => ctx.run("site.plan", request(params)).promise,
});

module.exports = { tasks, siteMethods, siteKind, publishKind };
