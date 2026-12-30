"use strict";
// Run a task in its own process, so that slow or synchronous work never blocks the app-server.

const path = require("node:path");
const readline = require("node:readline");
const { fork, execFile } = require("node:child_process");
const { AppError } = require("./errors");

const DETAILS = 2000;

/** Stop a process this program started, together with everything it started. */
function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  }
}

/** -> { promise, cancel(), send(), pid, finish, idle }. onLog gets each output line, onStep the names passed to step().
 *  finish: a task that must not be cut off when the app goes away. idle(): a promise to wait for before it is cut off.
 *  send(message): for a task that goes on and listens with receive(). */
function runTask(name, payload, { onLog = () => {}, onStep = () => {}, finish = false, idle = () => null } = {}) {
  const child = fork(path.join(__dirname, "worker.js"), [], { silent: true, execArgv: [], windowsHide: true, detached: process.platform !== "win32" });
  let cancelled = false, reply, tail = "";
  const promise = new Promise((resolve, reject) => {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", text => { tail = (tail + text).slice(-DETAILS); });
    for (const stream of [child.stdout, child.stderr]) readline.createInterface({ input: stream }).on("line", line => onLog(line));
    child.on("message", message => {
      if (message.step) onStep(message.step);
      else reply = message;
    });
    child.on("error", error => reject(new AppError("WORKER_FAILED", error.message)));
    child.on("close", code => {
      if (reply && !reply.error && !cancelled) return resolve(reply.result);
      if (cancelled) return reject(new AppError("CANCELLED", "cancelled"));
      if (reply) return reject(new AppError(reply.error.code, reply.error.message, reply.error.details));
      reject(new AppError("WORKER_FAILED", name + " stopped without a result (exit " + code + ")", tail));
    });
    child.send({ name, payload }, error => { if (error) tail += error.message; });
  });
  return { promise, pid: child.pid, finish, idle, send: message => child.send(message, () => { /* "close" reports a dead process */ }), cancel() { if (!reply && !cancelled) { cancelled = true; killTree(child); } } };
}

module.exports = { runTask, killTree };
