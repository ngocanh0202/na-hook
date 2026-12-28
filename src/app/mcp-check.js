"use strict";
// Does a configured MCP command start and answer? Runs exactly what the agent would run,
// asks for its tools, then stops everything it started.

const { spawn } = require("node:child_process");
const readline = require("node:readline");
const { killTree } = require("./worker-client");

const TIMEOUT = 15000, DETAIL = 2000;

function attempt([command, ...args], { env, timeoutMs, shell }) {
  return new Promise(resolve => {
    const quote = part => /^[\w@+=:,./\\-]+$/.test(part) ? part : '"' + part.replace(/"/g, '\\"') + '"';
    const options = { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" };
    let child, stderr = "", version = null, settled = false, timer;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!child?.pid || child.exitCode !== null) return resolve(result);
      child.once("exit", () => resolve(result));
      killTree(child);
    };
    const fail = (code, detail) => finish({ ok: false, code, detail: String(detail || "").trim().slice(-DETAIL) });
    try { child = shell ? spawn([command, ...args].map(quote).join(" "), { ...options, shell: true }) : spawn(command, args, options); }
    catch (error) { return fail(error.code === "ENOENT" || error.code === "EINVAL" ? "NOT_FOUND" : "EXITED", error.message); }
    timer = setTimeout(() => fail("TIMEOUT", stderr), timeoutMs);
    child.on("error", error => fail(error.code === "ENOENT" ? "NOT_FOUND" : "EXITED", error.message));
    child.on("close", code => fail("EXITED", stderr || "exit " + code));
    child.stdin.on("error", () => {});   // reported by "close"
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", text => { stderr = (stderr + text).slice(-DETAIL); });
    const send = message => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    readline.createInterface({ input: child.stdout }).on("line", line => {
      if (!line.trim()) return;
      let message;
      try { message = JSON.parse(line); } catch { return fail("BAD_REPLY", line); }
      if (message?.id === 1) {
        if (!message.result?.serverInfo) return fail("BAD_REPLY", line);
        version = message.result.serverInfo.version || null;
        send({ method: "notifications/initialized" });
        send({ id: 2, method: "tools/list", params: {} });
      } else if (message?.id === 2) {
        if (!Array.isArray(message.result?.tools)) return fail("BAD_REPLY", line);
        finish({ ok: true, version, tools: message.result.tools.length });
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "na-hook-studio", version: "1" } } });
  });
}

/** {ok:true, version, tools} | {ok:false, code: NOT_FOUND|TIMEOUT|EXITED|BAD_REPLY, detail}. */
async function checkMcp(command, { env = {}, timeoutMs = TIMEOUT } = {}) {
  if (!command?.length) return { ok: false, code: "NOT_FOUND", detail: "" };
  const started = Date.now(), first = await attempt(command, { env, timeoutMs });
  // npx and other .cmd shims start only through cmd on Windows.
  const bare = !/[\\/]/.test(command[0]) && !/\.exe$/i.test(command[0]);
  if (first.ok || first.code !== "NOT_FOUND" || process.platform !== "win32" || !bare || !onPath(command[0])) return first;
  return attempt(command, { env, timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)), shell: true });
}

function onPath(name) {
  const fs = require("node:fs"), path = require("node:path");
  return (process.env.PATH || "").split(path.delimiter).some(dir => dir && [".cmd", ".bat"].some(ext => fs.existsSync(path.join(dir, name + ext))));
}

module.exports = { checkMcp, TIMEOUT };
