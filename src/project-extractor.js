"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { resolveWithin } = require("./project");

function stringList(value, label) {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || item.includes("\0"))) {
    throw new Error(label + " must be an array of strings");
  }
  return value;
}

function relativeFile(root, name) {
  if (!name || path.isAbsolute(name)) throw new Error("expected a relative file path: " + name);
  const file = resolveWithin(root, name);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error("missing file: " + name);
  return file;
}

function loadConfig(project) {
  const file = resolveWithin(project.root, "extractor.json");
  const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (typeof config?.executable !== "string" || !config.executable.trim() || config.executable.includes("\0")) {
    throw new Error("extractor.json requires an executable");
  }
  const executable = path.isAbsolute(config.executable)
    ? config.executable
    : config.executable.includes("/") || config.executable.includes("\\")
      ? relativeFile(project.root, config.executable)
      : config.executable;
  const args = stringList(config.args, "args");
  const preflight = stringList(config.preflight_args, "preflight_args");
  for (const dependency of stringList(config.dependencies ?? [], "dependencies")) {
    relativeFile(project.root, dependency);
  }
  const inputs = new Map();
  for (const input of stringList(config.inputs, "inputs")) {
    const file = relativeFile(project.game_root, input);
    const source = path.relative(project.game_root, file).split(path.sep).join("/");
    if (inputs.has(source)) throw new Error("duplicate input: " + source);
    inputs.set(source, file);
  }
  if (!inputs.size) throw new Error("extractor.json must declare at least one game input");
  return { executable, args, preflight, inputs };
}

function execute(project, config, args, timeout) {
  const result = spawnSync(config.executable, args, {
    cwd: project.root,
    env: {
      ...process.env,
      NA_HOOK_EXTRACTOR_INPUTS: JSON.stringify([...config.inputs.values()]),
    },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
    timeout,
    windowsHide: true,
  });
  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) {
    const details = result.stderr.trim().slice(0, 2000);
    throw new Error("process exited with " + (result.signal || result.status) + (details ? ": " + details : ""));
  }
  return result.stdout;
}

function parseOutput(text, inputs) {
  const output = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!Array.isArray(output?.sources) || !Array.isArray(output?.diagnostics)) {
    throw new Error("stdout JSON requires sources and diagnostics arrays");
  }
  const sourceNames = new Set();
  for (const item of output.sources) {
    if (!inputs.has(item?.source) || sourceNames.has(item.source) || !Array.isArray(item.entries)) {
      throw new Error("invalid, duplicate, or undeclared source: " + item?.source);
    }
    sourceNames.add(item.source);
    const locators = new Set();
    for (const entry of item.entries) {
      if (typeof entry?.locator !== "string" || !entry.locator || entry.locator.includes("\0") ||
          locators.has(entry.locator) || typeof entry.value !== "string" ||
          (entry.context != null && typeof entry.context !== "string")) {
        throw new Error("invalid or duplicate entry in " + item.source + ": " + entry?.locator);
      }
      locators.add(entry.locator);
    }
  }
  for (const diagnostic of output.diagnostics) {
    if (!inputs.has(diagnostic?.source) || typeof diagnostic.stage !== "string" || !diagnostic.stage ||
        typeof diagnostic.message !== "string" || !diagnostic.message) {
      throw new Error("diagnostics require stage, declared source, and message");
    }
  }
  const diagnostics = output.diagnostics.map(({ stage, source, message }) => ({ stage, source, message }));
  const reported = new Set(diagnostics.map(item => item.source));
  for (const source of inputs.keys()) {
    if (!sourceNames.has(source) && !reported.has(source)) {
      diagnostics.push({ stage: "output", source, message: "Extractor did not report this input" });
    }
  }
  const statistics = output.statistics;
  if (statistics !== undefined && (!Array.isArray(statistics) || statistics.some(item =>
    !inputs.has(item?.source) || typeof item.table !== "string" ||
    !Number.isSafeInteger(item.readable) || item.readable < 0 ||
    !Number.isSafeInteger(item.unresolved) || item.unresolved < 0))) {
    throw new Error("invalid extractor table statistics");
  }
  return { sources: output.sources, diagnostics, ...(statistics === undefined ? {} : { statistics }) };
}

function runProjectExtractor(project, mode) {
  if (mode !== "check" && mode !== "run") throw new Error("project_extractor must be check or run");
  let config;
  try {
    config = loadConfig(project);
    execute(project, config, config.preflight, 30_000);
  } catch (error) {
    throw new Error("project extractor preflight: " + error.message + ". Check extractor.json and install dependencies in the project environment.");
  }
  const inputs = [...config.inputs.keys()];
  if (mode === "check") return { status: "ready", inputs };
  let stdout;
  try {
    stdout = execute(project, config, config.args, 120_000);
  } catch (error) {
    throw new Error("project extractor execution (" + inputs.join(", ") + "): " + error.message);
  }
  try {
    return parseOutput(stdout, config.inputs);
  } catch (error) {
    throw new Error("project extractor output (" + inputs.join(", ") + "): " + error.message);
  }
}

module.exports = { runProjectExtractor };
