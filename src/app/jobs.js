"use strict";
// Long work started from the desktop app: extract text, set up Python, package (packaging.js), export subtitles (subs.js), website (site.js). One job per project at a time.
// tasks run in a worker process; jobMethods() is the app-server side.

const { AppError, describeError } = require("./errors");
const { openProject, gameEngine, requireNikke, requireTools } = require("./projects");

const MAX_ERRORS = 50;
const text = value => typeof value === "string" ? value : value?.message || value?.error || JSON.stringify(value);
const sum = (list, key) => list.reduce((total, item) => total + (item[key] || 0), 0);

/** A na-hook session bound to one project, without looking at the current folder. */
function appFor(project) {
  const { App } = require("../cli/cli");
  const app = new App(project.game_root);
  app.project = project;
  app.gameDir = project.game_root;
  return app;
}

async function extractNikke(project, step, nikke) {
  requireNikke(project.game_root, { text: true });
  try {
    await nikke.extractLocale(project);
    step("merge");
    const report = nikke.importTables(project);
    return { added: sum(report.tables, "added"), retained: sum(report.tables, "retained"), needs_review: sum(report.tables, "needs_review"),
      complete: !report.warning, errors: report.warning ? [report.warning] : [] };
  } catch (error) {
    if (/Vietnamese (patch|text)|patched catalog/.test(error.message)) throw new AppError("NIKKE_PATCHED", error.message);
    throw error;
  }
}

async function extractText({ root, aesKey }, { step }, { nikke, tools } = {}) {
  const project = openProject(root), engine = gameEngine(project.game_root);
  if (engine === "other") throw new AppError("ENGINE_UNSUPPORTED", "no automatic extraction for this game: " + project.game_root);
  step("read");
  if (engine === "nikke") requireNikke(project.game_root, { text: true });
  requireTools(engine, tools);
  if (engine === "nikke") return extractNikke(project, step, nikke || require("../games/nikke/nikke"));
  const result = await appFor(project).projectExtract(aesKey ? { aesKey } : {});
  const errors = [...(result.errors || []), ...(result.diagnostics || [])];
  if (result.monobehaviours_without_typetree) errors.push(result.monobehaviours_without_typetree + " MonoBehaviours without a type tree");
  return { added: result.added || 0, retained: result.retained || 0, needs_review: result.needs_review || 0,
    complete: !errors.length, errors: errors.slice(0, MAX_ERRORS).map(text) };
}

function setupPython({ target }, { step }) {
  step("install");
  if (target === "nikke") return require("../games/nikke/nikke-python").setupPython();
  return require("../core/unity-python").setupUnityPython();
}

const tasks = { "job.extract": extractText, "job.setup-python": setupPython };

/** kind -> check the request, return { key, payload, secrets, cleanup }. key: only one job with it at a time. */
const KINDS = {
  extract: ({ root, aesKey }) => ({ key: root, payload: { root, ...(aesKey ? { aesKey } : {}) }, secrets: aesKey ? [aesKey] : [] }),
  "setup-python"({ target }) {
    if (!["nikke", "unity"].includes(target)) throw new AppError("BAD_REQUEST", "target must be nikke or unity");
    return { key: "setup:" + target, payload: { target } };
  },
  package: params => require("./packaging").packageKind(params),
  subs: params => require("./subs").subsKind(params),
  site: params => require("./site").siteKind(params),
  "site-publish": params => require("./site").publishKind(params),
};

function jobMethods({ kinds = KINDS } = {}) {
  const running = new Map();   // job id -> { key, task }
  let last = 0;
  return {
    "jobs.start"(params, ctx) {
      const kind = Object.prototype.hasOwnProperty.call(kinds, params.kind) && kinds[params.kind];
      if (!kind) throw new AppError("BAD_REQUEST", "unknown job kind: " + params.kind);
      const { key, payload, secrets = [], cleanup = () => {} } = kind(params);
      if (typeof key !== "string" || !key) throw new AppError("BAD_REQUEST", "root is required");
      const same = process.platform === "win32" ? key.toLowerCase() : key;
      if ([...running.values()].some(item => item.key === same)) throw new AppError("JOB_RUNNING", "a job is already running for " + key);
      const job = "job-" + ++last;
      let step = null;
      // An AES key may come back in a tool's error text: it never leaves this process.
      const clean = value => secrets.length ? JSON.parse(secrets.reduce((all, secret) => all.split(JSON.stringify(secret).slice(1, -1)).join("***"), JSON.stringify(value))) : value;
      const progress = line => ctx.emit("job.progress", clean({ job, step, line }));
      const task = ctx.run("job." + params.kind, payload, { onLog: progress, onStep: name => { step = name; progress(null); } });
      running.set(job, { key: same, task });
      const done = message => { running.delete(job); ctx.emit("job.done", { job, ...message }); };
      task.promise.then(result => done({ status: "ok", result: clean(result) }),
        error => {
          try { cleanup(task.pid); } catch { /* a leftover staging folder is harmless */ }
          done(error.code === "CANCELLED" ? { status: "cancelled" } : { status: "failed", error: clean(describeError(error)) });
        });
      return { job };
    },
    "jobs.cancel": ({ job }) => { running.get(job)?.task.cancel(); return null; },
  };
}

module.exports = { tasks, jobMethods, KINDS, appFor, extractText };
