"use strict";

// Install the offline Hy-MT translator: Ollama (winget on Windows) and the model.
// Plans are read-only. Running a plan happens only after the user agreed.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const DEFAULT_MODEL = "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M";
const MODEL_RE = /^[\w.][\w.:/-]*$/;
const OLLAMA_URL = "http://127.0.0.1:11434/v1";
const WINGET = ["winget", "install", "--id", "Ollama.Ollama", "-e", "--silent", "--accept-source-agreements", "--accept-package-agreements"];
const TAIL = 2000;
const STALE_MS = 15 * 60 * 1000;

function manualText(model) {
  return "Install Ollama from https://ollama.com/download, then run: ollama pull " + model +
    ". Or load Hy-MT3-1.8B (GGUF Q4_K_M) in LM Studio and start its local server, or run llama serve -hf tencent/Hy-MT3-1.8B-GGUF:Q4_K_M." +
    " Then check with: na-hook translate machine --check.";
}

function findOllama(env = process.env, platform = process.platform) {
  const names = platform === "win32" ? ["ollama.exe"] : ["ollama"];
  for (const dir of String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const file = path.join(dir, name);
      try { if (fs.statSync(file).isFile()) return file; } catch {}
    }
  }
  const known = platform === "win32"
    ? path.join(env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "Ollama", "ollama.exe")
    : platform === "darwin" ? "/Applications/Ollama.app/Contents/Resources/ollama" : null;
  try { if (known && fs.statSync(known).isFile()) return known; } catch {}
  return null;
}

function hasWinget() {
  const r = spawnSync("winget", ["--version"], { windowsHide: true, timeout: 15000, encoding: "utf8" });
  return !r.error && r.status === 0;
}

async function ollamaUp() {
  try { await require("./hy-mt").listModels(OLLAMA_URL, 1500); return true; }
  catch { return false; }
}

async function planSetup({ model = DEFAULT_MODEL, env = process.env, platform = process.platform,
  resolve, findOllama: find = findOllama, hasWinget: winget = hasWinget, ollamaUp: up = ollamaUp } = {}) {
  if (typeof model !== "string" || !MODEL_RE.test(model)) throw new Error("model must be an Ollama or hf.co model name (letters, digits, . : / - _): " + model);
  const manual = manualText(model);
  let reason;
  try {
    const server = await (resolve ? resolve() : require("./hy-mt").resolveServer());
    return { state: "ready", model, server: { url: server.url, model: server.model }, steps: [], download: null, manual };
  } catch (err) { reason = err.message; }
  let ollama = find(env, platform);
  const steps = [];
  if (!ollama) {
    if (platform !== "win32" || !winget()) return { state: "manual", model, reason, steps: [], download: null, manual };
    steps.push({ id: "install", command: WINGET, note: "Install Ollama with winget (about 1 GB, may show a Windows prompt)" });
    ollama = "ollama";
  }
  if (!steps.length && await up()) {
    // Ollama already serving.
  } else steps.push({ id: "start", command: [ollama, "serve"], note: "Start the Ollama server in the background" });
  steps.push({ id: "pull", command: [ollama, "pull", model], note: "Download the Hy-MT model " + model });
  return { state: "setup", model, reason, steps, download: "about 1.4 GB for the model", manual };
}

function defaultExec(file, args, { onOutput } = {}) {
  return new Promise(resolve => {
    let output = "";
    let child;
    try { child = spawn(file, args, { shell: false, windowsHide: true }); }
    catch (err) { return resolve({ code: -1, output: err.message }); }
    const take = chunk => { const text = chunk.toString("utf8"); output = (output + text).slice(-20000); onOutput?.(text); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", err => resolve({ code: -1, output: output + err.message }));
    child.on("close", code => resolve({ code: code ?? -1, output }));
  });
}

function defaultStart(file) {
  const child = spawn(file, ["serve"], { detached: true, stdio: "ignore", windowsHide: true, shell: false });
  child.on("error", () => {});
  child.unref();
}

async function runSetup(plan, { exec = defaultExec, startServer = defaultStart, ollamaUp: up = ollamaUp,
  findOllama: find = findOllama, checkFn, waitMs = 30000, log = () => {}, env = process.env, platform = process.platform } = {}) {
  const fail = (step, error, extra = {}) => ({ ok: false, step, error, manual: plan.manual, ...extra });
  let ollama = null;
  for (const step of plan.steps) {
    let [file, ...args] = step.command;
    if (step.id !== "install" && ollama) file = ollama;
    log("step " + step.id + ": " + [file, ...args].join(" "));
    if (step.id === "start") {
      if (await up()) continue;
      try { startServer(file); } catch (err) { return fail("start", "Ollama did not start: " + err.message); }
      const until = Date.now() + waitMs;
      let ready = false;
      while (Date.now() < until) {
        if (await up()) { ready = true; break; }
        await new Promise(r => setTimeout(r, Math.min(500, waitMs)));
      }
      if (!ready) return fail("start", "Ollama did not start within " + Math.round(waitMs / 1000) + " s at " + OLLAMA_URL);
      continue;
    }
    const result = await exec(file, args, { onOutput: text => log(text.trimEnd()) });
    const output = String(result.output || "").slice(-TAIL);
    if (result.code !== 0) return fail(step.id, step.id + " failed with exit code " + result.code, { code: result.code, output });
    if (step.id === "install") {
      ollama = find(env, platform);
      if (!ollama) return fail("install", "Ollama was installed but ollama.exe was not found. Open a new terminal (or sign out and in), then run na-hook mt setup again.");
    }
  }
  log("check");
  const check = await (checkFn ? checkFn() : require("./machine-translation").check());
  return { ok: Boolean(check.ok), check, ...(check.ok ? {} : { step: "check", error: check.advice, manual: plan.manual }) };
}

function statusPaths(home = os.homedir()) {
  const dir = path.join(home, ".na-hook");
  return { dir, json: path.join(dir, "mt-setup.json"), log: path.join(dir, "mt-setup.log") };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === "EPERM"; }
}

function readStatus(home = os.homedir()) {
  const paths = statusPaths(home);
  let status;
  try { status = JSON.parse(fs.readFileSync(paths.json, "utf8")); } catch { return null; }
  if (!status || typeof status !== "object") return null;
  if (status.state === "running" && !(Number.isInteger(status.pid) && alive(status.pid))) {
    status = { ...status, state: "failed", error: "setup stopped" };
  } else if (status.state === "running") {
    // Windows reuses pids: a job that stopped touching its files is gone even if its pid is alive.
    const touched = [paths.json, paths.log].map(file => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } });
    if (Date.now() - Math.max(...touched) > STALE_MS) status = { ...status, state: "failed", error: "setup stopped responding (no progress for 15 min)" };
  }
  try { status.log_tail = fs.readFileSync(paths.log, "utf8").slice(-TAIL); } catch {}
  return status;
}

function writeStatus(home, status) {
  const paths = statusPaths(home);
  fs.mkdirSync(paths.dir, { recursive: true });
  const tmp = paths.json + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(status, null, 2));
  fs.renameSync(tmp, paths.json);
}

function consentAllowed(env = process.env) {
  return !env.NA_HOOK_NO_AUTOINSTALL;
}

module.exports = { DEFAULT_MODEL, MODEL_RE, WINGET, manualText, findOllama, hasWinget, ollamaUp, planSetup, runSetup,
  statusPaths, readStatus, writeStatus, consentAllowed };
