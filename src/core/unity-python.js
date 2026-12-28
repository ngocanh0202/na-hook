"use strict";
// Python for Unity assets (UnityPy). Order: NA_HOOK_PYTHON, na-hook's own environment
// (~/.na-hook/python-unity, made by setupUnityPython), then the system's Python 3.
// Separate from NIKKE's environment: making that one again would drop these packages.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const env3 = require("./python-env");

const PACKAGES = ["UnityPy==1.25.4", "TypeTreeGeneratorAPI==0.0.10"];
const PYTHON3 = "import sys; assert sys.version_info[0] == 3";
const VERSION = "import sys; assert sys.version_info >= (3, 8)";
const READY = VERSION + "; import UnityPy, TypeTreeGeneratorAPI";

const environment = (home = os.homedir()) => path.join(home, ".na-hook", "python-unity");

function unityPython({ env = process.env, home, run = env3.spawn } = {}) {
  if (env.NA_HOOK_PYTHON) return env3.works(run, [env.NA_HOOK_PYTHON], PYTHON3) ? [env.NA_HOOK_PYTHON] : null;
  const own = env3.environmentPython(environment(home));
  if (fs.existsSync(own) && env3.works(run, [own], PYTHON3)) return [own];   // it stops working when its base Python goes away
  return env3.findSystemPython(PYTHON3, run);
}

const unityReady = ({ env = process.env, home, run = env3.spawn } = {}) => {
  const python = unityPython({ env, home, run });
  return Boolean(python) && env3.works(run, python, READY);
};

const canSetup = (run = env3.spawn) => env3.hasUv(run) || Boolean(env3.findSystemPython(VERSION, run));

/** Make na-hook's own environment for Unity when no usable Python exists. */
function setupUnityPython({ env = process.env, home, run = env3.spawn } = {}) {
  if (unityReady({ env, home, run })) return { status: "ready", python: unityPython({ env, home, run }).join(" ") };
  if (env.NA_HOOK_PYTHON) throw new Error("NA_HOOK_PYTHON points to a Python without UnityPy: " + env.NA_HOOK_PYTHON + ". Fix or unset it, then run setup again.");
  const own = env3.createEnvironment(environment(home), PACKAGES, { run, version: VERSION,
    missing: "Python 3 was not found. Install it from https://www.python.org/downloads/ and run setup again." });
  if (!env3.works(run, [own], READY)) throw new Error("the new Python environment does not work: " + own);
  return { status: "installed", python: own };
}

module.exports = { PACKAGES, environment, unityPython, unityReady, canSetup, setupUnityPython };
