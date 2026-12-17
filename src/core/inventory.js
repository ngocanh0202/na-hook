"use strict";
// Game inventory: one async scan of a game root -> full manifest, atomic write to the
// work dir, and a pure bounded query engine over one cached snapshot. Node built-ins only.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const projectFiles = require("./project");

const DEFAULT_CONCURRENCY = 8;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const DEFAULT_MAX_BYTES = 160000;
const DEFAULT_SORT = "size_desc";
const MAX_ERROR_PREVIEW = 10;
const MAX_EXTENSION_PREVIEW = 10;
const MAX_HIGHLIGHT_FILES = 20;
const MAX_HIGHLIGHT_LARGEST = 10;
const SORTS = ["size_desc", "path", "name", "mtime_desc"];

// Extension-based kinds (heuristic only: never claims readability or engine ownership).
const KIND_BY_EXTENSION = {
  ".exe": "executable",
  ".dll": "library",
  ".pak": "archive",
  ".locres": "localization",
  ".json": "config",
  ".ttf": "font",
  ".otf": "font",
  ".ttc": "font",
  ".png": "media",
  ".jpg": "media",
  ".jpeg": "media",
  ".gif": "media",
  ".bmp": "media",
  ".ico": "media",
  ".webp": "media",
  ".svg": "media",
  ".tga": "media",
  ".wav": "media",
  ".mp3": "media",
  ".ogg": "media",
  ".flac": "media",
  ".aac": "media",
  ".m4a": "media",
  ".wma": "media",
  ".mp4": "media",
  ".mov": "media",
  ".avi": "media",
  ".mkv": "media",
  ".webm": "media",
  ".wmv": "media",
  ".m4v": "media",
  ".js": "script",
  ".mjs": "script",
  ".cjs": "script",
  ".lua": "script",
  ".luac": "script",
  ".dat": "data",
  ".bin": "data",
  ".wad": "data",
};

function extOfName(name) { return path.extname(String(name || "")).toLowerCase(); }
function kindForName(name) { const e = extOfName(name); if (!e) return "other"; return KIND_BY_EXTENSION[e] || "other"; }

function cmpStr(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function mtimeMsOf(f) { const t = f && f.mtime ? Date.parse(f.mtime) : 0; return isNaN(t) ? 0 : t; }

/** Deterministic sort; the relative path is always the tie-breaker. */
function sortEntries(list, sort) {
  const arr = list.slice();
  if (sort === "path") { arr.sort((a, b) => cmpStr(a.path || "", b.path || "")); return arr; }
  if (sort === "name") { arr.sort((a, b) => { const c = cmpStr(a.name || "", b.name || ""); return c || cmpStr(a.path || "", b.path || ""); }); return arr; }
  if (sort === "mtime_desc") { arr.sort((a, b) => (mtimeMsOf(b) - mtimeMsOf(a)) || cmpStr(a.path || "", b.path || "")); return arr; }
  arr.sort((a, b) => ((b.size_bytes || 0) - (a.size_bytes || 0)) || cmpStr(a.path || "", b.path || ""));
  return arr;
}

/**
 * Scan `root` asynchronously into a full inventory manifest.
 * Iterative directory queue + worker pool (at most `concurrency` active ops), no symlink
 * following, per-entry errors recorded instead of failing the scan, deterministic ordering.
 */
async function scanInventory(root, options) {
  const opts = options || {};
  const requested = Number(opts.concurrency);
  const concurrency = Number.isFinite(requested) && requested > 0 ? Math.max(1, Math.floor(requested)) : DEFAULT_CONCURRENCY;
  const resolved = path.resolve(root);
  let st = null;
  try { st = await fs.promises.lstat(resolved); } catch (e) { throw new Error("not a directory: " + resolved); }
  if (!st || !st.isDirectory()) throw new Error("not a directory: " + resolved);

  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const files = [];
  const dirSet = new Set();
  const errors = [];
  const queue = [{ abs: resolved, rel: "", depth: 0 }];
  let active = 0, maxActive = 0;
  let nextJob = 0;

  async function processDir(job) {
    let entries;
    active++; maxActive = Math.max(maxActive, active);
    try { entries = await fs.promises.readdir(job.abs, { withFileTypes: true }); }
    catch (e) { errors.push({ path: job.rel, error: (e && e.message) || String(e) }); return; }
    finally { active--; }
    for (const ent of entries) {
      const abs = path.join(job.abs, ent.name);
      const rel = job.rel ? job.rel + "/" + ent.name : ent.name;
      if (ent.isDirectory()) { dirSet.add(rel); queue.push({ abs, rel, depth: job.depth + 1 }); continue; }
      if (ent.isSymbolicLink()) {
        let lst = null, lerr = null;
        active++; maxActive = Math.max(maxActive, active);
        try { lst = await fs.promises.lstat(abs); } catch (e) { lerr = e; } finally { active--; }
        if (lerr) { errors.push({ path: rel, error: (lerr && lerr.message) || String(lerr) }); continue; }
        files.push({ name: ent.name, path: rel, extension: extOfName(ent.name), kind: "symlink", size_bytes: lst ? lst.size : 0, mtime: lst ? new Date(lst.mtimeMs).toISOString() : null, depth: job.depth });
        continue;
      }
      if (!ent.isFile()) continue; // sockets / fifos / devices are not inventory files
      let lst = null, lerr = null;
      active++; maxActive = Math.max(maxActive, active);
      try { lst = await fs.promises.lstat(abs); } catch (e) { lerr = e; } finally { active--; }
      if (lerr) { errors.push({ path: rel, error: (lerr && lerr.message) || String(lerr) }); continue; }
      files.push({ name: ent.name, path: rel, extension: extOfName(ent.name), kind: kindForName(ent.name), size_bytes: lst ? lst.size : 0, mtime: new Date(lst.mtimeMs).toISOString(), depth: job.depth });
    }
  }

  await new Promise((resolve, reject) => {
    let running = 0;
    let failed = false;
    const schedule = () => {
      if (failed) return;
      while (running < concurrency && nextJob < queue.length) {
        const job = queue[nextJob];
        queue[nextJob++] = null;
        running++;
        processDir(job).then(() => {
          running--;
          schedule();
        }, error => {
          failed = true;
          reject(error);
        });
      }
      if (running === 0) resolve();
    };
    schedule();
  });

  files.sort((a, b) => cmpStr(a.path || "", b.path || ""));
  const directoryList = Array.from(dirSet).sort(cmpStr);
  errors.sort((a, b) => cmpStr(a.path || "", b.path || ""));

  const completedAt = new Date().toISOString();
  return {
    schema_version: 1,
    scan_id: crypto.randomUUID(),
    root: resolved,
    started_at: startedAt,
    completed_at: completedAt,
    duration_ms: Date.now() - startedMs,
    summary: summarize(files, directoryList),
    directories: directoryList,
    files,
    errors,
  };
}

function summarize(files, directories) {
  const kinds = Object.create(null);
  const extensions = Object.create(null);
  let regularCount = 0, symlinkCount = 0, totalBytes = 0;
  for (const file of files) {
    const size = typeof file.size_bytes === "number" ? file.size_bytes : 0;
    if (file.kind === "symlink") symlinkCount++;
    else { regularCount++; totalBytes += size; }
    const kind = kinds[file.kind] || (kinds[file.kind] = { count: 0, bytes: 0 });
    kind.count++;
    kind.bytes += size;
    const extension = file.extension || "";
    const ext = extensions[extension] || (extensions[extension] = { count: 0, bytes: 0 });
    ext.count++;
    ext.bytes += size;
  }
  return { files: regularCount, symlinks: symlinkCount, directories: directories.length, total_bytes: totalBytes,
    kinds: { ...kinds }, extensions: { ...extensions } };
}

/** Atomic UTF-8 JSON write: temporary file + rename, no temp file left behind. Returns the manifest with manifest_file set. */
async function writeInventory(manifest, outFile) {
  const out = path.resolve(outFile);
  const payload = Object.assign({}, manifest, { manifest_file: out });
  const tmp = out + ".tmp-" + process.pid;
  const text = JSON.stringify(payload, null, 2);
  try {
    await fs.promises.writeFile(tmp, text, "utf8");
    await fs.promises.rename(tmp, out);
  } catch (e) {
    try { await fs.promises.rm(tmp, { force: true }); } catch (e2) { /* best effort */ }
    throw e;
  }
  return payload;
}

function projectSnapshot(project, fingerprint) {
  const filename = projectFiles.resolveWithin(project.root, project.outputs.inventory);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(filename, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return { filename, reason: "missing_snapshot" };
    if (err instanceof SyntaxError) return { filename, reason: "invalid_snapshot" };
    throw err;
  }
  if (manifest?.schema_version !== 1 || typeof manifest.scan_id !== "string" || !Array.isArray(manifest.files) ||
      !Array.isArray(manifest.directories) || !Array.isArray(manifest.errors) || !manifest.summary) {
    return { filename, reason: "invalid_snapshot" };
  }
  if (manifest.project_id !== project.project_id || typeof manifest.root !== "string" || path.relative(project.game_root, manifest.root)) {
    return { filename, reason: "project_mismatch" };
  }
  const reason = JSON.stringify(manifest.fingerprint) === JSON.stringify(fingerprint) ? null : "fingerprint_changed";
  return { filename, manifest: { ...manifest, manifest_file: filename }, reason };
}

async function projectInventory(project, fingerprint, options = {}) {
  const snapshot = projectSnapshot(project, fingerprint);
  if (!options.refresh && snapshot.manifest && !snapshot.reason) {
    return queryInventory(snapshot.manifest, { ...options, projectState: "reused" });
  }
  const reason = options.refreshReason || (options.refresh ? "requested_refresh" : snapshot.reason);
  const data = await scanInventory(project.game_root);
  if (data.errors.length && snapshot.manifest) {
    return queryInventory(snapshot.manifest, { ...options, projectState: "stale", refreshReason: "scan_failed" });
  }
  return saveProjectInventory(project, fingerprint, data, { ...options, refreshReason: reason });
}

function scopedPaths(root, sources) {
  const paths = new Map();
  for (const source of sources) {
    if (typeof source !== "string" || !source.trim() || path.isAbsolute(source)) throw new Error("source requires a relative path");
    const lexical = path.resolve(root, source);
    const real = projectFiles.resolveWithin(root, source);
    if (path.relative(lexical, real)) throw new Error("source resolves through a link: " + source);
    const relative = path.relative(root, real).split(path.sep).join("/");
    if (!relative) throw new Error("source must be below the game root");
    const key = process.platform === "win32" ? relative.toLowerCase() : relative;
    paths.set(key, { real, relative });
  }
  const contains = (root, name) => root === name || name.startsWith(root + "/");
  return [...paths].filter(([key]) => ![...paths.keys()].some(parent => parent !== key && contains(parent, key)))
    .map(([, scope]) => scope);
}

async function readScope({ real, relative }) {
  const depth = relative.split("/").length - 1;
  let stat;
  try { stat = await fs.promises.lstat(real); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return { files: [], directories: [] };
    throw error;
  }
  if (stat.isDirectory()) {
    const subtree = await scanInventory(real);
    if (subtree.errors.length) throw new Error("unable to scan source: " + relative);
    return {
      files: subtree.files.map(f => ({ ...f, path: relative + "/" + f.path, depth: depth + 1 + f.depth })),
      directories: [relative, ...subtree.directories.map(d => relative + "/" + d)],
    };
  }
  if (stat.isSymbolicLink()) throw new Error("source is a link: " + relative);
  if (!stat.isFile()) return { files: [], directories: [] };
  const name = path.basename(real);
  return { files: [{ name, path: relative, extension: extOfName(name), kind: kindForName(name),
    size_bytes: stat.size, mtime: new Date(stat.mtimeMs).toISOString(), depth }], directories: [] };
}

async function refreshProjectInventory(project, fingerprint, { sources = [], ...options } = {}) {
  if (!Array.isArray(sources) || sources.length > 100) throw new Error("expected at most 100 relative sources");
  const scopes = scopedPaths(project.game_root, sources);
  const snapshot = projectSnapshot(project, fingerprint);
  const previous = snapshot.manifest;
  const fallback = reason => projectInventory(project, fingerprint, { ...options, refresh: true, refreshReason: reason });
  if (!previous) return fallback(snapshot.reason);
  if (!scopes.length) return fallback("requested_refresh");
  if (JSON.stringify(previous.fingerprint?.executable) !== JSON.stringify(fingerprint?.executable)) {
    return fallback("executable_changed");
  }
  if (previous.errors.length) return fallback("snapshot_incomplete");

  const start = Date.now();
  const fold = process.platform === "win32" ? value => value.toLowerCase() : value => value;
  const selected = name => scopes.some(scope => {
    const prefix = fold(scope.relative), key = fold(name);
    return key === prefix || key.startsWith(prefix + "/");
  });
  const files = previous.files.filter(file => !selected(file.path));
  const directoryMap = new Map(previous.directories.filter(dir => !selected(dir)).map(dir => [fold(dir), dir]));
  try {
    for (const scope of scopes) {
      const patch = await readScope(scope);
      files.push(...patch.files);
      for (const dir of patch.directories) directoryMap.set(fold(dir), dir);
      if (patch.files.length || patch.directories.length) {
        for (let parent = path.posix.dirname(scope.relative); parent !== "."; parent = path.posix.dirname(parent)) {
          directoryMap.set(fold(parent), parent);
        }
      }
    }
  } catch {
    return queryInventory(previous, { ...options, scopeFilter: selected, projectState: "stale", refreshReason: "scoped_refresh_failed" });
  }
  const directories = [...directoryMap.values()].sort(cmpStr);
  files.sort((a, b) => cmpStr(a.path, b.path));
  const data = { ...previous, files, directories, summary: summarize(files, directories),
    scan_id: crypto.randomUUID(), started_at: new Date(start).toISOString(), completed_at: new Date().toISOString(),
    duration_ms: Date.now() - start };
  return saveProjectInventory(project, fingerprint, data, { ...options, scopeFilter: selected, previousScanId: previous.scan_id,
    projectState: "partial", refreshReason: "scoped_refresh" });
}

function saveProjectInventory(project, fingerprint, data, options = {}) {
  const filename = projectFiles.resolveWithin(project.root, project.outputs.inventory);
  const manifest = { ...data, project_id: project.project_id, fingerprint, manifest_file: filename };
  const projectState = options.projectState || (data.errors.length ? "partial" : "fresh");
  const result = queryInventory(manifest, { ...options, projectState });
  projectFiles.withProjectLock(project.root, () => {
    if (options.previousScanId && projectSnapshot(project, fingerprint).manifest?.scan_id !== options.previousScanId) {
      throw new Error("inventory changed during refresh, retry using the latest snapshot");
    }
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    projectFiles.writeJsonAtomic(filename, manifest);
  });
  return result;
}

function boundExtensions(exts, cap) {
  const out = {};
  const max = cap == null ? MAX_EXTENSION_PREVIEW : cap;
  const keys = Object.keys(exts || {}).sort();
  const sorted = keys.map((k) => [k, exts[k]]).sort((a, b) => (b[1].count || 0) - (a[1].count || 0));
  for (const [k, v] of sorted) { if (Object.keys(out).length >= max) break; out[k] = v; }
  return out;
}

function boundErrors(errors, cap) {
  const list = Array.isArray(errors) ? errors : [];
  return { total: list.length, preview: list.slice(0, cap == null ? MAX_ERROR_PREVIEW : cap) };
}

function buildHighlights(files) {
  const byKind = (kind) => {
    const list = files.filter((f) => String(f.kind || "").toLowerCase() === kind);
    return { kind, total: list.length, files: list.slice(0, MAX_HIGHLIGHT_FILES).map((f) => ({ name: f.name, path: f.path, extension: f.extension, kind: f.kind, size_bytes: f.size_bytes })) };
  };
  const ranked = sortEntries(files, "size_desc").slice(0, MAX_HIGHLIGHT_LARGEST);
  return {
    executables: byKind("executable"),
    archives: byKind("archive"),
    localization: byKind("localization"),
    fonts: byKind("font"),
    largest: { kind: "largest", total: files.length, files: ranked.map((f) => ({ name: f.name, path: f.path, extension: f.extension, kind: f.kind, size_bytes: f.size_bytes })) },
  };
}

/**
 * Pure query over a cached manifest: validate options, filter, stable sort, page, bounded
 * response previews, highlights, and byte-budget trimming. Never rescans.
 */
function queryInventory(manifest, options) {
  options = options || {};
  const offset = (() => { const n = Number(options.offset == null ? 0 : options.offset); if (!Number.isInteger(n) || n < 0) throw new Error("invalid offset: " + options.offset + " (must be a non-negative integer)"); return n; })();
  const limit = (() => { const n = Number(options.limit == null ? DEFAULT_LIMIT : options.limit); if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) throw new Error("invalid limit: " + options.limit + " (must be an integer from 1 through " + MAX_LIMIT + ")"); return n; })();
  const sort = options.sort == null || options.sort === "" ? DEFAULT_SORT : String(options.sort);
  if (SORTS.indexOf(sort) < 0) throw new Error("invalid sort: " + sort + " (use size_desc, path, name or mtime_desc)");
  const kind = options.kind == null ? null : String(options.kind).trim().toLowerCase();
  const extension = options.extension == null || options.extension === "" ? null : (String(options.extension).trim().toLowerCase()[0] === "." ? String(options.extension).trim().toLowerCase() : "." + String(options.extension).trim().toLowerCase());
  const nameContains = options.name_contains == null ? null : String(options.name_contains).trim().toLowerCase();
  const minSize = options.min_size == null ? 0 : Number(options.min_size);
  if (!Number.isFinite(minSize) || minSize < 0) throw new Error("invalid min_size: " + options.min_size);
  const maxBytes = options.maxBytes == null ? DEFAULT_MAX_BYTES : Number(options.maxBytes);
  if (!Number.isFinite(maxBytes) || maxBytes < 0) throw new Error("invalid maxBytes: " + options.maxBytes);

  const files = Array.isArray(manifest && manifest.files) ? manifest.files : [];
  const matches = files.filter((f) => {
    if (options.scopeFilter && !options.scopeFilter(f.path)) return false;
    if (kind && String(f.kind || "").toLowerCase() !== kind) return false;
    if (extension && String(f.extension || "") !== extension) return false;
    if (nameContains && !String(f.name || "").toLowerCase().includes(nameContains)) return false;
    if (minSize > 0 && (typeof f.size_bytes !== "number" || f.size_bytes < minSize)) return false;
    return true;
  });
  const sorted = sortEntries(matches, sort);
  const page = sorted.slice(offset, offset + limit);

  // Preview levels: shrink highlights/errors/extension previews BEFORE dropping page files,
  // so a response always keeps at least one file and paging can never stall.
  // level 0 = full previews (unchanged default); 1/2 = reduced; 3 = no previews; 4 = barebones metadata.
  const PREVIEWS = [null, { cap: 2, largest: 3, errors: 2, exts: 10 }, { cap: 1, largest: 1, errors: 1, exts: 5 }, { cap: 0, largest: 0, errors: 0, exts: 0 }, { cap: 0, largest: 0, errors: 0, exts: 0 }];
  const highlights = buildHighlights(matches);
  const build = (pageFiles, level) => {
    const lv = level || 0;
    const p = PREVIEWS[lv];
    const base = {
      schema_version: 1,
      scan_id: (manifest && manifest.scan_id) || null,
      root: (manifest && manifest.root) || null,
      cached: false,
      filters: { kind, extension, name_contains: nameContains, min_size: minSize, sort, offset, limit },
      total: matches.length,
      offset,
      count: pageFiles.length,
      next_offset: offset + pageFiles.length,
      truncated: false,
      files: pageFiles,
      manifest_file: (manifest && manifest.manifest_file) || null,
    };
    if (options.projectState) {
      base.inventory_state = options.projectState;
      base.refresh_reason = options.refreshReason || null;
      base.cached = options.projectState === "reused" || options.projectState === "stale";
    }
    if (lv >= 4) return base; // last resort: keep one file, drop every optional preview/metadata field
    base.started_at = (manifest && manifest.started_at) || null;
    base.completed_at = (manifest && manifest.completed_at) || null;
    base.duration_ms = (manifest && typeof manifest.duration_ms === "number") ? manifest.duration_ms : null;
    base.summary = Object.assign({}, (manifest && manifest.summary) || {}, { extensions: boundExtensions((manifest && manifest.summary) ? manifest.summary.extensions : {}, p && p.exts) });
    base.highlights = { ...highlights };
    if (p) {
      for (const [key, value] of Object.entries(highlights)) {
        base.highlights[key] = { ...value, files: value.files.slice(0, key === "largest" ? p.largest : p.cap) };
      }
    }
    base.errors = boundErrors(manifest ? manifest.errors : null, p && p.errors);
    return base;
  };
  const fits = (r) => Buffer.byteLength(JSON.stringify(r), "utf8") <= maxBytes;

  let response = build(page, 0);
  let trimmed = false;
  if (!fits(response)) {
    trimmed = true;
    let chosen = null;
    for (const level of [1, 2, 3]) {
      const preview = build([], level);
      let low = 1;
      let high = page.length;
      while (low <= high) {
        const n = Math.floor((low + high) / 2);
        const cand = { ...preview, files: page.slice(0, n), count: n, next_offset: offset + n };
        if (fits(cand)) {
          chosen = cand;
          low = n + 1;
        } else {
          high = n - 1;
        }
      }
      if (chosen) break;
    }
    if (!chosen) {
      // Nothing fit (e.g. previews alone exceed the budget): barebones metadata + one file,
      // so the response stays small, valid JSON and next_offset still advances.
      chosen = build(page.slice(0, Math.min(1, page.length)), 4);
      if (!fits(chosen)) throw new Error("inventory response metadata exceeds maxBytes: " + maxBytes);
    }
    response = chosen;
  }
  const count = response.files.length;
  response.count = count;
  response.next_offset = offset + count;
  response.truncated = trimmed || (offset + count) < matches.length;
  return response;
}

module.exports = { scanInventory, writeInventory, queryInventory, projectInventory, projectSnapshot, saveProjectInventory, refreshProjectInventory, KIND_BY_EXTENSION, DEFAULT_CONCURRENCY, DEFAULT_LIMIT, MAX_LIMIT, DEFAULT_MAX_BYTES };
