"use strict";
// The Python that reads NIKKE's tables: 3.11+ with PyCryptodome. Order: NA_HOOK_PYTHON / PYTHON (as given),
// na-hook's own environment (~/.na-hook/python, made by `na-hook nikke setup`), then the system's Python.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const PACKAGE = "pycryptodome==3.23.0";
const VERSION = "import sys; assert sys.version_info >= (3, 11)";
const ready = VERSION + "; import Crypto.Cipher.AES";

const environment = (home = os.homedir()) => path.join(home, ".na-hook", "python");
const environmentPython = dir => process.platform === "win32" ? path.join(dir, "Scripts", "python.exe") : path.join(dir, "bin", "python3");
const system = () => process.platform === "win32" ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
const spawn = (command, args) => spawnSync(command, args, { encoding: "utf8", windowsHide: true });
const works = (run, [command, ...args], code) => run(command, [...args, "-c", code]).status === 0;

/** [command, ...args] of a usable Python; throws with the one command that fixes it. */
function nikkePython({ env = process.env, home, run = spawn } = {}) {
  const chosen = env.NA_HOOK_PYTHON || env.PYTHON;
  if (chosen) return [chosen];
  const own = environmentPython(environment(home));
  const found = [...(fs.existsSync(own) ? [[own]] : []), ...system()].find(item => works(run, item, ready));
  if (!found) throw new Error("NIKKE needs Python 3.11+ with PyCryptodome. Run once: na-hook nikke setup");
  return found;
}

/** Make na-hook's own Python environment when no usable Python exists. Never touches the system's Python. */
function setupPython({ env = process.env, home, run = spawn } = {}) {
  try {
    const python = nikkePython({ env, home, run });
    if (works(run, python, ready)) return { status: "ready", python: python.join(" ") };
    throw new Error("NA_HOOK_PYTHON / PYTHON points to a Python without version 3.11+ and PyCryptodome: " + python[0] + ". Fix or unset it, then run setup again.");
  } catch (error) { if (env.NA_HOOK_PYTHON || env.PYTHON) throw error; }
  const dir = environment(home), own = environmentPython(dir);
  const step = (command, args) => {
    const result = run(command, args);
    if (result.status !== 0) throw new Error(command + " " + args.join(" ") + " failed: " + String(result.stderr || result.error?.message || "").trim().slice(-600));
  };
  const base = system().find(item => works(run, item, VERSION));
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  if (run("uv", ["--version"]).status === 0) {
    step("uv", ["venv", "--clear", "--python", "3.12", dir]);
    step("uv", ["pip", "install", "--python", own, PACKAGE]);
  } else if (base) {
    step(base[0], [...base.slice(1), "-m", "venv", "--clear", dir]);
    step(own, ["-m", "pip", "install", PACKAGE]);
  } else throw new Error("Python 3.11+ was not found. Install it from https://www.python.org/downloads/ and run na-hook nikke setup again.");
  if (!works(run, [own], ready)) throw new Error("the new Python environment does not work: " + own);
  return { status: "installed", python: own };
}

module.exports = { nikkePython, setupPython, environment, environmentPython };
