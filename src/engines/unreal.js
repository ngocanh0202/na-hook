"use strict";
// Unreal Engine translation pipeline (UE4 + UE5), files only in the na-hook work dir:
//   extract : repak unpacks */Content/Localization/** from the game's .pak files
//   import  : .locres of the source culture -> translations.json
//   build   : translated .locres (same paths) -> one patch pak (repak pack)
//   mount   : the patch pak is shown to the engine in RAM (hooks/unreal_mount.js
//             or the native runtime DLL); nothing is copied into the game folder.
// UE5 games keep packages in IoStore (.utoc/.ucas) but non-asset files such as
// .locres still live in the .pak files, so repak is enough for text.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { readLocres, writeLocres } = require("./locres");

const PATCH_NAME = "zz_na-hook_P.pak";

/** Locate the repak executable: NA_HOOK_REPAK, <workDir>/tools, or PATH. */
function findRepak(workDir) {
  const exe = process.platform === "win32" ? "repak.exe" : "repak";
  const cands = [process.env.NA_HOOK_REPAK, workDir && path.join(workDir, "..", "..", "tools", exe), workDir && path.join(workDir, "tools", exe)].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  const r = spawnSync(process.platform === "win32" ? "where" : "which", ["repak"], { encoding: "utf8" });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split(/\r?\n/)[0];
  return null;
}

/** repak may print its arguments: the AES key must not reach a log or a project file. */
function hideKey(text, aesKey) {
  const digits = String(aesKey || "").trim().replace(/^0x/i, "");
  return digits ? String(text).split(new RegExp(digits.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")).join("***") : text;
}

function runRepak(repak, args, aesKey) {
  // NA_HOOK_REPAK may point to a .js shim (tests): run it with node.
  const [cmd, argv] = /\.js$/i.test(repak) ? [process.execPath, [repak].concat(args)] : [repak, args];
  const r = spawnSync(cmd, argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error("repak failed to start: " + r.error.message);
  if (r.status !== 0) throw new Error("repak " + args[args.indexOf("unpack") >= 0 ? args.indexOf("unpack") : 0] + " failed: " + hideKey(r.stderr || r.stdout || "", aesKey).trim().slice(0, 600));
  return r.stdout || "";
}

/** All .pak files of the game (Content/Paks, any project), excluding our patch name. */
function findPaks(gameDir) {
  const out = [];
  (function walk(dp, d) {
    let es; try { es = fs.readdirSync(dp, { withFileTypes: true }); } catch (e) { return; }
    for (const e of es) {
      const full = path.join(dp, e.name);
      if (e.isDirectory()) { if (d < 6) walk(full, d + 1); }
      else if (/\.pak$/i.test(e.name) && e.name !== PATCH_NAME && /[\\/]paks([\\/]|$)/i.test(path.dirname(full))) out.push(full);
    }
  })(gameDir, 0);
  return out.sort();
}

/** Directory the engine mounts paks from (the folder of the main game paks). */
function paksDir(gameDir) {
  const paks = findPaks(gameDir);
  if (!paks.length) return null;
  const counts = {};
  for (const p of paks) { const d = path.dirname(p); counts[d] = (counts[d] || 0) + 1; }
  // prefer <Project>/Content/Paks over Engine paks / ~mods subfolders
  return Object.keys(counts).sort((a, b) => (/[\\/]engine[\\/]/i.test(a) - /[\\/]engine[\\/]/i.test(b)) || (/~mods/i.test(a) - /~mods/i.test(b)) || counts[b] - counts[a])[0];
}

/**
 * Unpack Localization folders from every pak into <workDir>/unreal/extract. The folder is made again, so that
 * it never mixes two versions of the game; when no pak can be read, the earlier one stays.
 * Returns { repak, paks:[{pak, version, ok, error}], locres:[{file, rel, target, culture}] }.
 */
function extract({ gameDir, workDir, aesKey }) {
  const repak = findRepak(workDir);
  if (!repak) throw new Error("repak not found. Download it from https://github.com/trumank/repak/releases and put repak.exe on PATH, in " + path.join(workDir, "tools") + ", or set NA_HOOK_REPAK.");
  const paks = findPaks(gameDir);
  if (!paks.length) throw new Error("no .pak files under " + gameDir + " (is this an Unreal game folder?)");
  const root = path.join(workDir, "unreal", "extract");
  const fresh = root + ".new";
  fs.rmSync(fresh, { recursive: true, force: true });
  fs.mkdirSync(fresh, { recursive: true });
  const key = aesKey ? ["--aes-key", aesKey] : [];
  const results = [];
  for (const pak of paks) {
    const r = { pak, version: null, ok: false, error: null };
    try {
      const info = runRepak(repak, key.concat(["info", pak]), aesKey);
      const m = /^version:\s*(\S+)/m.exec(info); r.version = m ? m[1] : null;
      runRepak(repak, key.concat(["unpack", pak, "-o", fresh, "-f", "-q", "-i", "*/Content/Localization/**"]), aesKey);
      r.ok = true;
    } catch (e) { r.error = e.message; }
    results.push(r);
  }
  if (!results.some(item => item.ok)) {
    fs.rmSync(fresh, { recursive: true, force: true });
    return { repak, paks: results, locres: [], root };
  }
  fs.rmSync(root, { recursive: true, force: true });
  fs.renameSync(fresh, root);
  return { repak, paks: results, locres: listLocres(root), root };
}

/** .locres under an extract root: <Project>/Content/Localization/<Target>/<culture>/<Target>.locres */
function listLocres(root) {
  const out = [];
  (function walk(dp) {
    let es; try { es = fs.readdirSync(dp, { withFileTypes: true }); } catch (e) { return; }
    for (const e of es) {
      const full = path.join(dp, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.locres$/i.test(e.name)) {
        const rel = path.relative(root, full).split(path.sep).join("/");
        const parts = rel.split("/");
        out.push({ file: full, rel, target: parts[parts.length - 3] || "", culture: parts[parts.length - 2] || "" });
      }
    }
  })(root);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** Cultures available in the extract, with entry counts. */
function cultures(root) {
  const c = {};
  for (const l of listLocres(root)) { try { c[l.culture] = (c[l.culture] || 0) + readLocres(l.file).entries.length; } catch (e) {} }
  return c;
}

/**
 * Add the texts of `culture` to a translations.json structure (merge, keeps values).
 * Returns { added, total, files }.
 */
function importToMap(root, culture, data, {retainIdentity=false} = {}) {
  data.strings = data.strings || [];
  const have = new Set(data.strings.map((s) => s.key));
  let added = 0, files = 0;
  for (const l of listLocres(root).filter((x) => x.culture.toLowerCase() === culture.toLowerCase())) {
    files++;
    for (const e of readLocres(l.file).entries) {
      const source = retainIdentity ? JSON.stringify([path.relative(root,l.file),e.namespace,e.key]) : "locres:" + l.target + "/" + (e.namespace ? e.namespace + "/" : "") + e.key;
      const identity = retainIdentity ? source : e.text;
      if (!e.text || have.has(identity)) continue;
      have.add(identity);
      data.strings.push({ key: e.text, value: "", source_fn: source });
      added++;
    }
  }
  return { added, total: data.strings.length, files };
}

/**
 * Write translated copies of every `culture` .locres to <workDir>/unreal/build/root
 * (same relative paths) and pack them into <workDir>/unreal/zz_na-hook_P.pak.
 * translate(text) -> translated text or null. Returns stats + pak path.
 */
function buildPatch({ workDir, culture, translate, version, pack = true }) {
  const root = path.join(workDir, "unreal", "extract");
  const buildRoot = path.join(workDir, "unreal", "build", "root");
  fs.rmSync(path.join(workDir, "unreal", "build"), { recursive: true, force: true });
  const files = listLocres(root).filter((x) => x.culture.toLowerCase() === culture.toLowerCase());
  if (!files.length) throw new Error("no .locres for culture '" + culture + "' in " + root + " (run unreal_extract first; cultures: " + Object.keys(cultures(root)).join(", ") + ")");
  let total = 0, translated = 0;
  for (const l of files) {
    const res = readLocres(l.file);
    for (const e of res.entries) { total++; const t = e.text ? translate(e.text) : null; if (t !== null && t !== undefined && t !== e.text) { e.text = t; translated++; } }
    const out = path.join(buildRoot, ...l.rel.split("/"));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    writeLocres(out, res);
  }
  const pakPath = path.join(workDir, "unreal", PATCH_NAME);
  let packed = false;
  if (pack) {
    const repak = findRepak(workDir);
    if (!repak) throw new Error("repak not found (needed to pack " + PATCH_NAME + "); translated .locres are in " + buildRoot);
    fs.rmSync(pakPath, { force: true });
    runRepak(repak, ["pack", buildRoot, pakPath, "--version", version || "V11", "-m", "../../../", "-q"]);
    packed = true;
  }
  return { files: files.length, total, translated, buildRoot, pakPath: packed ? pakPath : null };
}

/** Most common pak version among extract results (repak names like V11). */
function pickVersion(paks) {
  const c = {};
  for (const p of paks || []) if (p.version) c[p.version] = (c[p.version] || 0) + 1;
  return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || null;
}

module.exports = { PATCH_NAME, findRepak, findPaks, paksDir, extract, listLocres, cultures, importToMap, buildPatch, pickVersion };
