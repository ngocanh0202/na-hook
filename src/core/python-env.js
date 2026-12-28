"use strict";
// na-hook's own Python environments (folders under ~/.na-hook): the system's Python is never changed.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const environmentPython = dir => process.platform === "win32" ? path.join(dir, "Scripts", "python.exe") : path.join(dir, "bin", "python3");
const systemPythons = () => process.platform === "win32" ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
const spawn = (command, args) => spawnSync(command, args, { encoding: "utf8", windowsHide: true });
const works = (run, [command, ...args], code) => run(command, [...args, "-c", code]).status === 0;
const hasUv = run => run("uv", ["--version"]).status === 0;
/** The first system Python that accepts `code`, as [command, ...args]. */
const findSystemPython = (code, run = spawn) => systemPythons().find(item => works(run, item, code)) || null;

/** Make (or remake) the environment in dir with these packages. Returns its Python. */
function createEnvironment(dir, packages, { run = spawn, version, missing }) {
  const own = environmentPython(dir);
  const step = (command, args) => {
    const result = run(command, args);
    if (result.status !== 0) throw new Error(command + " " + args.join(" ") + " failed: " + String(result.stderr || result.error?.message || "").trim().slice(-600));
  };
  const base = findSystemPython(version, run);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  if (hasUv(run)) {
    step("uv", ["venv", "--clear", "--python", "3.12", dir]);
    step("uv", ["pip", "install", "--python", own, ...packages]);
  } else if (base) {
    step(base[0], [...base.slice(1), "-m", "venv", "--clear", dir]);
    step(own, ["-m", "pip", "install", ...packages]);
  } else throw new Error(missing);
  return own;
}

module.exports = { environmentPython, spawn, works, hasUv, findSystemPython, createEnvironment };
