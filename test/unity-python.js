"use strict";
// Python for Unity: lookup order and na-hook's own environment, with a fake process runner.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { PACKAGES, environment, unityPython, unityReady, setupUnityPython } = require("../src/core/unity-python");
const { environmentPython } = require("../src/core/python-env");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "unity-py-"));
const own = environmentPython(environment(home));
let calls = [];
const runner = usable => (command, args) => {
  calls.push([command, ...args]);
  if (args.includes("venv")) { fs.mkdirSync(path.dirname(own), { recursive: true }); fs.writeFileSync(own, ""); return { status: 0 }; }
  return { status: usable(command, args) ? 0 : 1, stderr: "no" };
};
const system = process.platform === "win32" ? ["py", "-3"] : ["python3"];
const needsPackages = args => args.some(arg => /UnityPy,/.test(arg));
try {
  assert.deepEqual(unityPython({ env: { NA_HOOK_PYTHON: "X:/py.exe" }, home, run: runner(() => true) }), ["X:/py.exe"]);
  assert.equal(unityPython({ env: { NA_HOOK_PYTHON: "X:/gone.exe" }, home, run: runner(command => command !== "X:/gone.exe") }), null);
  assert.equal(unityPython({ env: {}, home, run: runner(() => false) }), null);
  assert.equal(unityReady({ env: {}, home, run: runner(() => false) }), false);
  assert.throws(() => setupUnityPython({ env: {}, home, run: runner(() => false) }), /python\.org/);
  assert.throws(() => setupUnityPython({ env: { NA_HOOK_PYTHON: "X:/old.exe" }, home, run: runner(() => false) }), /X:\/old\.exe/);

  // A system Python without UnityPy is found, but na-hook installs into its own folder only.
  const bare = runner((command, args) => command === own || (command === system[0] && !needsPackages(args)));
  assert.deepEqual(unityPython({ env: {}, home, run: bare }), system);
  calls = [];
  assert.deepEqual(setupUnityPython({ env: {}, home, run: bare }), { status: "installed", python: own });
  const changes = calls.filter(call => call.includes("install") || call.includes("venv"));
  assert.deepEqual(changes, [[...system, "-m", "venv", "--clear", environment(home)], [own, "-m", "pip", "install", ...PACKAGES]]);
  assert.ok(PACKAGES.every(name => /==\d/.test(name)), "exact versions");
  assert.deepEqual(unityPython({ env: {}, home, run: bare }), [own]);
  assert.equal(setupUnityPython({ env: {}, home, run: bare }).status, "ready");
  // Its base Python was uninstalled: the system's one is used, not the dead one.
  assert.deepEqual(unityPython({ env: {}, home, run: runner((command, args) => command === system[0] && !needsPackages(args)) }), system);
  assert.deepEqual(fs.readdirSync(path.join(home, ".na-hook")), ["python-unity"]);
  console.log("Unity Python lookup and setup OK");
} finally { fs.rmSync(home, { recursive: true, force: true }); }
