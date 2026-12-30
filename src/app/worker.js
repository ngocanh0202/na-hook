"use strict";
// Forked by worker-client.js: runs one named task and sends its result back over IPC.
// The payload never goes through the command line (it may hold an AES key).

const { describeError, AppError } = require("./errors");

/** name -> async (payload, { log, step, receive }) => result. Task files load heavy modules only when a task needs them. */
const TASK_FILES = ["./projects", "./jobs", "./agents", "./packaging", "./subs", "./site", "./remote", "./rows"];
const TASKS = Object.assign({}, ...TASK_FILES.map(file => require(file).tasks));

async function handle({ name, payload }) {
  const tasks = process.env.NA_HOOK_APP_TEST_TASKS ? { ...TASKS, ...require(process.env.NA_HOOK_APP_TEST_TASKS) } : TASKS;
  const task = Object.prototype.hasOwnProperty.call(tasks, name) && tasks[name];
  if (!task) throw new AppError("UNKNOWN_METHOD", "unknown task: " + name);
  return task(payload || {}, { log: line => console.error(line), step: step => process.send({ step }), receive: listener => process.on("message", listener) });
}

if (require.main === module) {
  process.once("message", async message => {
    let reply;
    try { reply = { result: (await handle(message)) ?? null }; }
    catch (error) { reply = { error: describeError(error) }; }
    process.send(reply, () => process.exit(0));
  });
  process.on("disconnect", () => process.exit(1));
}

module.exports = { TASKS };
