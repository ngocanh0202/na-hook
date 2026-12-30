"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWithin, withProjectLock, writeFileAtomic } = require("./project");

const FORMAT = "na-hook-multipart";
const CAP = 120_000_000;
const digest = value => createHash("sha256").update(value).digest("hex");
const json = value => Buffer.from(JSON.stringify(value), "utf8");
const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function readEntry(filename) {
  try { return JSON.parse(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/, "")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function validateManifest(entry) {
  if (entry.version !== 1 || !Number.isSafeInteger(entry.cap) || entry.cap < 512 || entry.cap > CAP ||
      !Array.isArray(entry.parts) || !entry.header || typeof entry.header !== "object" || Array.isArray(entry.header) ||
      entry.header.strings !== undefined ||
      entry.parts.some(part => !part || !validHash(part.rows) || !validHash(part.index) ||
        !Number.isSafeInteger(part.count) || part.count < 1 ||
        !Number.isSafeInteger(part.bytes) || part.bytes < 3 || part.bytes > entry.cap)) {
    throw new Error("invalid multipart translation manifest");
  }
}

function partPath(filename, name) {
  const dir = path.dirname(filename);
  return resolveWithin(dir, path.basename(filename) + ".parts/" + name + ".json");
}

function readPart(filename, hash, count, cap, expectedSize) {
  let bytes;
  try { bytes = fs.readFileSync(partPath(filename, hash)); }
  catch (error) { throw new Error("translation part " + hash + ": " + error.message); }
  if (bytes.length > cap || (expectedSize !== undefined && bytes.length !== expectedSize) || digest(bytes) !== hash) {
    throw new Error("translation part integrity mismatch: " + hash);
  }
  const rows = JSON.parse(bytes);
  if (!Array.isArray(rows) || rows.length !== count) throw new Error("invalid translation part: " + hash);
  return rows;
}

function effectiveId(row) {
  return row.id || digest("legacy\0" + row.key);
}

function requireUnique(rows) {
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.key !== "string" || (row.value != null && typeof row.value !== "string")) {
      throw new Error("invalid translation row in multipart store");
    }
    const id = effectiveId(row);
    if (typeof id !== "string" || seen.has(id)) throw new Error("duplicate or invalid translation ID: " + id);
    seen.add(id);
  }
}

function openMultipart(filename, entry) {
  if (entry?.format !== FORMAT) return null;
  validateManifest(entry);
  const groups = [];
  const rows = [];
  for (const part of entry.parts) {
    const index = readPart(filename, part.index, part.count, entry.cap);
    const file = partPath(filename, part.rows);
    let stat;
    try { stat = fs.statSync(file); }
    catch (error) { throw new Error("translation part " + part.rows + ": " + error.message); }
    if (!stat.isFile() || stat.size !== part.bytes) throw new Error("translation part size mismatch: " + part.rows);
    groups.push({ part, start: rows.length, end: rows.length + part.count });
    for (const row of index) rows.push(row);
  }
  requireUnique(rows);

  function load(group) {
    if (!group.loaded) {
      group.loaded = readPart(filename, group.part.rows, group.part.count, entry.cap, group.part.bytes);
      for (let i = 0; i < group.loaded.length; i++) {
        if (JSON.stringify(indexRow(group.loaded[i])) !== JSON.stringify(rows[group.start + i])) {
          throw new Error("translation index mismatch: " + group.part.rows);
        }
      }
    }
    return group.loaded;
  }

  function groupAt(index) {
    let low = 0;
    let high = groups.length - 1;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const group = groups[mid];
      if (index < group.start) high = mid - 1;
      else if (index >= group.end) low = mid + 1;
      else return group;
    }
    return undefined;
  }

  return {
    entry, groups, rows, load,
    markDirty(index) { groupAt(index).dirty = true; },
    rowAt(index) {
      const group = groupAt(index);
      return group && load(group)[index - group.start];
    },
  };
}

function indexRow(row) {
  const indexed = {};
  for (const field of ["id", "key", "value", "source_ref", "status", "review", "machine_provider", "source_missing", "source_revision"]) {
    if (row[field] !== undefined) indexed[field] = row[field];
  }
  return indexed;
}

function writePart(filename, bytes) {
  const hash = digest(bytes);
  const file = partPath(filename, hash);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) writeFileAtomic(file, bytes);
  return hash;
}

function packRows(filename, rows, cap) {
  const parts = [];
  let buffer = [];
  let size = 2;
  const flush = () => {
    if (!buffer.length) return;
    const payload = json(buffer);
    const index = json(buffer.map(indexRow));
    parts.push({ rows: writePart(filename, payload), index: writePart(filename, index), count: buffer.length, bytes: payload.length });
    buffer = [];
    size = 2;
  };
  for (const row of rows) {
    const bytes = json(row).length;
    if (bytes + 2 > cap) throw new Error("translation row exceeds multipart byte cap: " + effectiveId(row));
    if (size + bytes + (buffer.length ? 1 : 0) > cap) flush();
    size += bytes + (buffer.length ? 1 : 0);
    buffer.push(row);
  }
  flush();
  return parts;
}

function writeManifest(filename, header, parts, cap) {
  const manifest = { format: FORMAT, version: 1, cap, header, parts };
  const bytes = json(manifest);
  if (bytes.length > cap) throw new Error("multipart translation manifest exceeds byte cap");
  writeFileAtomic(filename, bytes);
}

function writeStore(filename, data) {
  const prior = readEntry(filename);
  if (prior?.format !== FORMAT) {
    writeFileAtomic(filename, JSON.stringify(data, null, 2) + "\n");
    return;
  }
  validateManifest(prior);
  const { strings, ...header } = data;
  requireUnique(strings);
  writeManifest(filename, header, packRows(filename, strings, prior.cap), prior.cap);
}

function commitEdits(filename, multipart, header) {
  const cap = multipart.entry.cap;
  const parts = multipart.groups.flatMap(group =>
    group.dirty ? packRows(filename, group.loaded, cap) : [group.part]);
  writeManifest(filename, header, parts, cap);
}

function migrateStore(project, filename, dataReader, cap = CAP) {
  if (!Number.isSafeInteger(cap) || cap < 512 || cap > CAP) throw new Error("store cap must be an integer between 512 and " + CAP);
  return withProjectLock(project.root, () => {
    if (readEntry(filename)?.format === FORMAT) throw new Error("translation store is already multipart");
    const { strings, ...header } = dataReader(filename);
    requireUnique(strings);
    const parts = packRows(filename, strings, cap);
    writeManifest(filename, header, parts, cap);
    return { parts: parts.length, rows: strings.length, cap };
  });
}

function readStore(filename, entry = readEntry(filename)) {
  const multipart = openMultipart(filename, entry);
  if (!multipart) return entry;
  return { ...entry.header, strings: multipart.groups.flatMap(group => multipart.load(group)) };
}

function storeInfo(filename) {
  const entry = readEntry(filename);
  if (entry?.format !== FORMAT) return { format: "single" };
  try {
    const multipart = openMultipart(filename, entry);
    const counts = Object.create(null);
    for (const row of multipart.rows) {
      const status = row.source_missing ? "missing" :
        (row.review?.state || row.status || (row.value ? "translated" : "untranslated"));
      counts[status] = (counts[status] || 0) + 1;
    }
    return { format: FORMAT, revision: entry.header.metadata?.revision ?? 0,
      parts: entry.parts.map(part => ({ rows: part.count, bytes: part.bytes })), counts, diagnostics: [] };
  } catch (error) {
    return { format: FORMAT, diagnostics: [error.message] };
  }
}

module.exports = { storeInfo, readEntry, readStore, openMultipart, writeStore, commitEdits, migrateStore, indexRow };
