"use strict";
// Export a subtitle file for ScreenTrans from the desktop app. Works for every engine: the game is only read.

const path = require("node:path");
const { AppError } = require("./errors");
const { openProject } = require("./projects");

function subsOptions({ root }) {
  const { title, version } = require("../release/subs-export").gameInfo(openProject(root));
  return { title, version };
}

function exportSubtitles({ root, approvedOnly, title, gameVersion }, { step }) {
  const project = openProject(root), { exportSubs, NOTHING } = require("../release/subs-export");
  step("subs");
  try {
    const result = exportSubs(project, { approvedOnly, title, gameVersion });
    return { file: result.file, size_bytes: result.size_bytes, entries: result.entries, untranslated: result.untranslated,
      held: Object.fromEntries(Object.entries(result.held).map(([reason, item]) => [reason, item.count])),
      several_translations: result.several_translations.count, paragraph_mismatch: result.paragraph_mismatch.count,
      version: result.game.version || null };
  } catch (error) {
    if (error.message.startsWith(NOTHING)) throw new AppError("NOTHING_TO_EXPORT", error.message);
    throw error;
  }
}

const tasks = { "job.subs": exportSubtitles, "subs.options": subsOptions };

const subsKind = ({ root, approvedOnly, title, gameVersion }) => {
  if (typeof root !== "string" || !root) throw new AppError("BAD_REQUEST", "root is required");
  for (const value of [title, gameVersion]) if (value != null && typeof value !== "string") throw new AppError("BAD_REQUEST", "title and gameVersion must be text");
  return { key: root, payload: { root: path.resolve(root), approvedOnly: approvedOnly === true, title: title || undefined, gameVersion: gameVersion || undefined } };
};

const subsMethods = () => ({ "subs.options": (params, ctx) => ctx.run("subs.options", params).promise });

module.exports = { tasks, subsMethods, subsKind };
