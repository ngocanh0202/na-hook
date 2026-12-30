"use strict";
// MCP tools while the session works on a project of another computer.

const { isRemote, openRemote, startRemoteEditor, PREFIX } = require("./project");
const { listRemotes } = require("./store");

const NEXT = "Translate with translation_batch and translation_apply, following the guide above. The files are on the other computer: there is no project folder to open here. " +
  "Extracting, installing into the game, packaging and publishing are done there.";
const AGENTS = " agents_md is the project's AGENTS.md: read it first, above all its hand-over section (what the user decided, who works on what, what comes next); call project_init again to reread it. " +
  "It cannot be changed from here: before stopping, give the user a short hand-over note to add to it on the other computer.";
const NO_AGENTS = " AGENTS.md, with the hand-over notes, could not be read: na-hook on the other computer is older or the project has none. Ask the user what was decided and which part to work on.";
const HERE = new Set(["mt_setup"]);   // about this computer, not about a project

const remoteProjects = () => listRemotes().map(item => ({ project_dir: PREFIX + item.id, game: item.game, name: item.name, on_computer: item.machine }));

function noFile(args) {
  if (args.translation_file) throw new Error("translation_file cannot be used with a project of another computer: leave it out");
}

const TOOLS = {
  async project_status(remote) {
    return { project_dir: remote.dir, name: remote.name, game: remote.game, on_computer: remote.machine, progress: await remote.client.call("progress") };
  },
  translation_batch(remote, args) {
    noFile(args);
    const { only, query, source, locator, id, cursor } = args;
    return remote.client.call("batch", { offset: Number(args.offset) || 0, limit: Number(args.limit) || 50, only: only || "untranslated", query: query || undefined, source, locator, id, cursor });
  },
  translation_apply(remote, args) {
    noFile(args);
    if (!Array.isArray(args.entries) && !Array.isArray(args.glossary)) throw new Error("give entries and/or glossary");
    if ((args.entries || []).some(entry => entry && entry.review !== undefined)) throw new Error("review decisions come from the human: use translation_editor");
    return remote.client.call("apply", { entries: args.entries || [], glossary: args.glossary || undefined, revision: args.revision });
  },
  async translation_guide(remote, args) {
    if (args.content === undefined) return remote.client.call("guide.read");
    if (typeof args.content !== "string") throw new Error("content must be a string");
    try { return await remote.client.call("guide.write", { content: args.content, expected_hash: args.expected_hash ?? null }); }
    catch (error) {
      if (error.code === "GUIDE_CONFLICT") error.message += "\nCurrent guide (hash " + error.details.hash + "):\n" + error.details.content;
      throw error;
    }
  },
  validate_translations: remote => remote.client.call("validate"),
};

/** AGENTS.md of the project, or null; na-hook before 0.21.1 does not know this request. */
async function readAgents(remote) {
  try { return await remote.client.call("agents.read"); }
  catch (error) {
    if (error.code === "REMOTE_BAD_REQUEST") return { content: null };
    throw error;
  }
}

async function closeEditor(app) {
  const running = app.editor;
  app.editor = null;
  if (running) await running.close();
  return Boolean(running);
}

/** The result of a tool for a remote project, or null when the call is an ordinary local one. */
async function remoteTool(app, name, args) {
  if (name === "project_init") {
    if (!isRemote(args.project_dir)) { app.remote = null; return null; }
    if (args.game_dir) throw new Error("a project of another computer has no game_dir here: pass project_dir only");
    const remote = openRemote(args.project_dir);
    const progress = await remote.client.call("progress"), guide = await remote.client.call("guide.read"), agents = await readAgents(remote);
    if (app.editor) await closeEditor(app);
    app.remote = remote;
    return { ok: true, data: { project_dir: remote.dir, name: remote.name, game: remote.game, on_computer: remote.machine, progress, guide, agents_md: agents.content,
      ...(agents.truncated ? { agents_md_truncated: true } : {}), next: NEXT + (agents.content === null ? NO_AGENTS : AGENTS) } };
  }
  const remote = app.remote;
  if (!remote || name === "project_list" || HERE.has(name)) return null;
  if (name === "translation_editor") {
    if (args.stop) return { ok: true, data: { stopped: await closeEditor(app) } };
    app.editor ||= await startRemoteEditor(remote);
    return { ok: true, data: { url: app.editor.url, project_dir: remote.dir, next: "Give this URL to the user to open in a browser on this computer. Saving goes to " + remote.machine + "." } };
  }
  if (!Object.prototype.hasOwnProperty.call(TOOLS, name)) {
    throw new Error(name + " is not available: this project is on another computer (" + remote.machine + "). Do it there. Here: project_status, translation_batch, translation_apply, translation_guide, validate_translations, translation_editor. For a local project call project_init first.");
  }
  const data = await TOOLS[name](remote, args);
  return name === "validate_translations" ? { ok: data.valid, data } : { ok: true, data };
}

module.exports = { remoteTool, remoteProjects };
