"use strict";
// The Python that reads NIKKE's tables: 3.11+ with PyCryptodome. Order: NA_HOOK_PYTHON / PYTHON (as given),
// na-hook's own environment (~/.na-hook/python, made by `na-hook nikke setup`), then the system's Python.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { environmentPython, spawn, works, hasUv, findSystemPython, createEnvironment } = require("../../core/python-env");

const PACKAGE = "pycryptodome==3.23.0";
const VERSION = "import sys; assert sys.version_info >= (3, 11)";
const ready = VERSION + "; import Crypto.Cipher.AES";

const environment = (home = os.homedir()) => path.join(home, ".na-hook", "python");

/** [command, ...args] of a usable Python; throws with the one command that fixes it. */
function nikkePython({ env = process.env, home, run = spawn } = {}) {
  const chosen = env.NA_HOOK_PYTHON || env.PYTHON;
  if (chosen) return [chosen];
  const own = environmentPython(environment(home));
  const found = fs.existsSync(own) && works(run, [own], ready) ? [own] : findSystemPython(ready, run);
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
  const own = createEnvironment(environment(home), [PACKAGE], { run, version: VERSION,
    missing: "Python 3.11+ was not found. Install it from https://www.python.org/downloads/ and run na-hook nikke setup again." });
  if (!works(run, [own], ready)) throw new Error("the new Python environment does not work: " + own);
  return { status: "installed", python: own };
}

/** Whether setupPython can make an environment here (uv, or a system Python 3.11+). */
const canSetup = (run = spawn) => hasUv(run) || Boolean(findSystemPython(VERSION, run));

module.exports = { canSetup, nikkePython, setupPython, environment, environmentPython };
