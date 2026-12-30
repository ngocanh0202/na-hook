"use strict";
// `na-hook app-server`: the desktop app's backend. One JSON message per line on stdin/stdout.
// Request {id, method, params}; reply {id, result} or {id, error:{code, message, details}};
// event {event, data}. It only dispatches: slow work runs in worker processes.

const readline = require("node:readline");
const { version } = require("../../package.json");
const { AppError, describeError } = require("./errors");
const { runTask } = require("./worker-client");

const PROTOCOL = 1;

const builtin = {
  hello({ mcpCommand }, ctx) {
    if (mcpCommand !== undefined) {
      if (!Array.isArray(mcpCommand) || !mcpCommand.length || mcpCommand.some(part => typeof part !== "string" || !part)) throw new AppError("BAD_REQUEST", "mcpCommand must be a list of strings");
      ctx.state.mcpCommand = mcpCommand;
    }
    return { protocol: PROTOCOL, version };
  },
};

/** Every method of the real app-server. */
function appMethods() {
  return { ...require("./projects").projectMethods(), ...require("./jobs").jobMethods(), ...require("./agents").agentMethods(),
    ...require("./packaging").packageMethods(), ...require("./subs").subsMethods(), ...require("./site").siteMethods(), ...require("./remote").remoteMethods(),
    ...require("./rows").rowsMethods() };
}

function runAppServer({ input = process.stdin, output = process.stdout, methods = appMethods() } = {}) {
  // stdout belongs to the protocol: na-hook code that prints goes to stderr.
  const kept = {};
  for (const name of ["log", "info", "warn", "debug"]) { kept[name] = console[name]; console[name] = (...args) => console.error(...args); }
  // An inherited binding must not choose a project for the app.
  delete process.env.NA_HOOK_WORKDIR;
  delete process.env.NA_HOOK_DIR;

  const table = { ...builtin, ...methods };
  const send = message => { if (!output.destroyed && !output.writableEnded) output.write(JSON.stringify(message) + "\n"); };
  const running = new Set(), closers = [];
  const ctx = {
    state: {},
    emit: (event, data) => send({ event, data }),
    /** Run a worker task; it is stopped when the app goes away, unless options.finish is set. */
    run(name, payload, options) {
      const task = runTask(name, payload, options);
      running.add(task);
      const done = () => running.delete(task);
      task.promise.then(done, done);
      return task;
    },
    onClose: action => closers.push(action),
  };

  async function handle(line) {
    let message;
    try { message = JSON.parse(line.replace(/^\uFEFF/, "")); } catch { /* reported below */ }
    const id = message && message.id !== undefined ? message.id : null;
    try {
      if (!message || typeof message !== "object" || id === null || typeof message.method !== "string") throw new AppError("BAD_REQUEST", "expected {id, method, params}");
      if (message.params != null && (typeof message.params !== "object" || Array.isArray(message.params))) throw new AppError("BAD_REQUEST", "params must be an object");
      if (!Object.prototype.hasOwnProperty.call(table, message.method)) throw new AppError("UNKNOWN_METHOD", "unknown method: " + message.method);
      const result = await table[message.method](message.params || {}, ctx);
      send({ id, result: result === undefined ? null : result });
    } catch (error) { send({ id, error: describeError(error) }); }
  }

  return new Promise(resolve => {
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    output.on("error", () => lines.close());
    lines.on("line", line => { if (line.trim()) handle(line); });
    lines.on("close", async () => {
      const tasks = [...running];
      for (const task of tasks) if (!task.finish) Promise.resolve(task.idle()).then(() => task.cancel());
      await Promise.all(tasks.map(task => task.promise.catch(() => {})));
      for (const close of closers) { try { await close(); } catch { /* the app is gone */ } }
      Object.assign(console, kept);
      resolve();
    });
  });
}

module.exports = { runAppServer, PROTOCOL };
