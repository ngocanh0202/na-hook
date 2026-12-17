"use strict";

const fs = require("node:fs");
const path = require("node:path");
const detect = require("./detect");
const pe = require("./pe");
const fonts = require("./fonts");
const { recommendRoutes } = require("./routes");
const { resolveWithin, withProjectLock, writeJsonAtomic } = require("./project");

function fingerprint(root, relativeExe) {
  let executable = null;
  if (relativeExe) {
    const target = resolveWithin(root, relativeExe);
    try {
      const stat = fs.statSync(target);
      executable = { path: relativeExe, size: stat.size, mtime_ms: stat.mtimeMs, ctime_ms: stat.ctimeMs };
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  return { executable, root_mtime_ms: fs.statSync(root).mtimeMs };
}

function readProfile(project) {
  const filename = resolveWithin(project.root, project.outputs.profile);
  try {
    const saved = JSON.parse(fs.readFileSync(filename, "utf8"));
    return saved?.schema_version === 1 && saved.project_id === project.project_id && typeof saved.dir === "string" &&
      path.relative(project.game_root, saved.dir) === "" && Array.isArray(saved.engines) && Array.isArray(saved.runtimes) &&
      Array.isArray(saved.advice) && Array.isArray(saved.routes) && Array.isArray(saved.data_files) && Array.isArray(saved.fonts)
      ? saved : null;
  } catch (err) {
    if (err.code === "ENOENT" || err instanceof SyntaxError) return null;
    throw err;
  }
}

function largeFiles(root) {
  const files = [];
  const queue = [{ dir: root, depth: 0 }];
  let inspected = 0;
  for (const { dir, depth } of queue) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (++inspected > 10000) break;
      const filename = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) queue.push({ dir: filename, depth: depth + 1 });
      if (!entry.isFile() || /\.(exe|dll|so|bin|pak|b3d|md5)$/i.test(entry.name)) continue;
      try {
        const stat = fs.statSync(filename);
        if (stat.size >= 50 * 1024) files.push({ file: path.relative(root, filename), size_kb: Math.round(stat.size / 1024) });
      } catch { /* The game may have removed a file during the scan. */ }
    }
    if (inspected > 10000) break;
  }
  return files.sort((a, b) => b.size_kb - a.size_kb || a.file.localeCompare(b.file)).slice(0, 15);
}

function buildProfile(root, { project = null, exe = null, advice = () => [] } = {}) {
  const dir = fs.realpathSync(root);
  if (!fs.statSync(dir).isDirectory()) throw new Error("not a directory: " + dir);
  const chosen = exe || project?.selected_exe;
  if (project) {
    const saved = readProfile(project);
    if (saved && (!chosen || path.relative(chosen, saved.main_exe || "") === "") &&
        JSON.stringify(saved.fingerprint) === JSON.stringify(fingerprint(dir, saved.main_exe))) {
      return saved;
    }
  }
  const scan = detect.detect(dir, { exe: chosen });
  const main = scan.main_exe ? path.relative(dir, scan.main_exe) : null;
  const details = scan.main_exe ? pe.inspectPe(scan.main_exe) : null;
  const allSymbols = details ? details.imports.modules.flatMap(module => module.symbols).filter(symbol => symbol.name).map(symbol => symbol.name) : [];
  const imports = details ? {
    status: details.imports.status,
    total: allSymbols.length,
    lua: allSymbols.filter(name => /^lua/i.test(name)).slice(0, 40),
    mono: allSymbols.filter(name => /^mono/i.test(name)).slice(0, 20),
    ...(details.imports.error ? { error: details.imports.error } : {}),
  } : null;
  const warnings = [...(scan.notes || [])];
  if (!main) warnings.push("Main executable is not established. Confirm the executable explicitly.");
  if (main && !details.header.bits) warnings.push("Executable architecture could not be read. Confirm the executable and PE header.");
  const profile = {
    tool: "na-hook", schema_version: 1, project_id: project?.project_id || null, dir,
    engines: scan.engines, engine: scan.engines[0] || null, engine_evidence: scan.engine_evidence || [],
    il2cpp: scan.il2cpp ?? null, scripting_backend: scan.scripting_backend || null, runtimes: scan.runtimes,
    runtime_signals: scan.runtime_signals || [], architecture: details?.header.bits ?? null, arch: scan.arch || null,
    main_exe: main, selected_exe: scan.selected_exe || (main ? { path: main, architecture: details.header.bits } : null),
    exe_candidates: scan.exe_candidates || [], exe_bits: details?.header.bits ?? null, imports,
    data_files: largeFiles(dir), notes: warnings, warnings,
    fingerprint: fingerprint(dir, main), generated_at: new Date().toISOString(),
  };
  profile.routes = recommendRoutes(profile);
  try { profile.fonts = fonts.checkFonts(dir).slice(0, 20); } catch { profile.fonts = []; }
  profile.advice = advice(profile).map(line => main ? line.replaceAll("<main_exe>", JSON.stringify(main)) : line);
  if (project) {
    const filename = resolveWithin(project.root, project.outputs.profile);
    withProjectLock(project.root, () => {
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      writeJsonAtomic(filename, profile);
    });
  }
  return profile;
}

module.exports = { buildProfile, readProfile, fingerprint };
