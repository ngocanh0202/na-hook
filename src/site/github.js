"use strict";
// Everything the website feature asks of git and GitHub's own command line tool (gh). Sign-in stays with gh:
// na-hook never reads or stores a token.
const { spawn } = require("node:child_process");

class SiteError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Run a program: { status, stdout, stderr }. No window, no questions. */
function run(command, args, { cwd, input, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" } });
    const out = [], err = [];
    child.stdout.on("data", part => out.push(part));
    child.stderr.on("data", part => err.push(part));
    child.on("error", reject);
    child.on("close", status => resolve({ status, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
    child.stdin.on("error", () => {});
    child.stdin.end(input || "");
  });
}

async function fetchText(url) {
  if (typeof fetch !== "function") return null;
  try { const reply = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) }); return reply.ok ? await reply.text() : null; } catch { return null; }
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function connect(deps = {}) {
  const exec = deps.run || run;
  async function tool(command, args, options) {
    try { return await exec(command, args, options); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      throw new SiteError("GITHUB_TOOLS_MISSING", command === "gh" ? "GitHub CLI (gh) was not found: install it from https://cli.github.com, then run gh auth login" : "git was not found: install it from https://git-scm.com");
    }
  }
  const failed = (what, result) => new SiteError("GITHUB_FAILED", what + " failed: " + (result.stderr || result.stdout).trim().slice(0, 600));
  async function api(path, { method = "GET", body, missing } = {}) {
    const result = await tool("gh", ["api", "-X", method, path, ...(body ? ["--input", "-"] : [])], { input: body && JSON.stringify(body) });
    if (result.status === 0) return result.stdout.trim() ? JSON.parse(result.stdout) : {};
    if (missing !== undefined && /HTTP 404/.test(result.stderr)) return missing;
    throw failed("GitHub " + method + " " + path, result);
  }
  async function gh(args, options) {
    const result = await tool("gh", args, options);
    if (result.status !== 0) throw failed("gh " + args.slice(0, 2).join(" "), result);
    return result.stdout;
  }
  async function git(dir, args, { allow = [], timeout } = {}) {
    // gh signs git in as well, so a computer where only gh is set up works too.
    const result = await tool("git", ["-C", dir, "-c", "core.autocrlf=false", "-c", "core.quotepath=false", "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", ...args], { timeout });
    if (result.status !== 0 && !allow.includes(result.status)) throw failed("git " + args.find(arg => !arg.startsWith("-")), result);
    return allow.length ? { ok: result.status === 0, text: result.stdout } : result.stdout;
  }
  async function account() {
    const result = await tool("gh", ["api", "-X", "GET", "user"]);
    if (result.status !== 0) throw new SiteError("GITHUB_SIGN_IN", "not signed in to GitHub: run gh auth login in a terminal (" + result.stderr.trim().slice(0, 200) + ")");
    const { login, id } = JSON.parse(result.stdout);
    return { login, email: id + "+" + login + "@users.noreply.github.com" };
  }
  return { api, gh, git, account, fetchText: deps.fetchText || fetchText, wait: deps.wait || wait };
}

module.exports = { connect, run, SiteError };
