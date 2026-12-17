"use strict";

const fs = require("node:fs");
const path = require("node:path");

function hasNkdbHeader(filename) {
  const fd = fs.openSync(filename, "r");
  try {
    const header = Buffer.alloc(4);
    return fs.readSync(fd, header) === 4 && header.toString("ascii") === "NKDB";
  } finally {
    fs.closeSync(fd);
  }
}

function inspectNikkeLocaleCache(gameRoot) {
  if (!fs.existsSync(path.join(gameRoot, "nikke.exe")) ||
      !fs.existsSync(path.join(gameRoot, "nikke_Data"))) return null;
  const installRoot = path.resolve(gameRoot, "..", "..");
  const directory = path.join(installRoot, "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus", "raw");
  let files;
  try {
    files = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    return { directory, status: "unverified", errors: [{ code: error.code }] };
  }
  const candidates = files.filter(file => file.isFile() && path.extname(file.name).toLowerCase() === ".lsc");
  let nkdbFiles = 0;
  const errors = [];
  for (const file of candidates) {
    try {
      if (hasNkdbHeader(path.join(directory, file.name))) nkdbFiles++;
    } catch (error) {
      errors.push({ file: file.name, code: error.code });
    }
  }
  return {
    directory, lsc_files: candidates.length, nkdb_files: nkdbFiles, errors,
    status: nkdbFiles ? "unsupported_nkdb" : "unverified",
  };
}

module.exports = { hasNkdbHeader, inspectNikkeLocaleCache };
