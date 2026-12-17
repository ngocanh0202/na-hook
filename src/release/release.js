"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { readPeInfo } = require("../core/pe");
const { resolveWithin, withProjectLock, writeJsonAtomic } = require("../core/project");
const { readProfile } = require("../core/profile");

function hashFile(filename) {
  const hash = createHash("sha256");
  const descriptor = fs.openSync(filename, "r");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  try {
    let count;
    while ((count = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest("hex");
  } finally { fs.closeSync(descriptor); }
}

function dllRuntime(filename) {
  const descriptor = fs.openSync(filename, "r");
  try {
    const dos = Buffer.alloc(64);
    if (fs.readSync(descriptor, dos, 0, dos.length, 0) !== dos.length || dos.toString("ascii", 0, 2) !== "MZ") return null;
    const header = Buffer.alloc(24);
    const offset = dos.readUInt32LE(0x3c);
    if (fs.readSync(descriptor, header, 0, header.length, offset) !== header.length || header.toString("ascii", 0, 4) !== "PE\0\0") return null;
    if (!(header.readUInt16LE(22) & 0x2000)) throw new Error("adapter must be a DLL image");
    const size = header.readUInt16LE(20);
    const optional = Buffer.alloc(size);
    if (size < 2 || fs.readSync(descriptor, optional, 0, size, offset + 24) !== size) return null;
    const magic = optional.readUInt16LE(0);
    if (magic !== 0x10b && magic !== 0x20b) return null;
    const directories = magic === 0x20b ? 112 : 96;
    if (size < directories) return null;
    const clr = directories + 14 * 8;
    return size >= clr + 8 && optional.readUInt32LE(directories - 4) >= 15 && optional.readUInt32LE(clr) && optional.readUInt32LE(clr + 4) ? "managed" : "native";
  } finally { fs.closeSync(descriptor); }
}

function gameFingerprint(project) {
  const selection = project.selected_exe || readProfile(project)?.main_exe;
  if (!selection) throw new Error("select the game executable with na-hook profile --exe before verifying a DLL");
  const filename = resolveWithin(project.game_root, selection);
  const image = readPeInfo(filename);
  if (!image.is_pe || !image.bits) throw new Error("selected game executable has no supported PE architecture");
  return { executable: { path: path.relative(project.game_root, filename).split(path.sep).join("/"), sha256: hashFile(filename), bits: image.bits } };
}

function checkEvidence(project, filename, evidence) {
  const fingerprint = gameFingerprint(project);
  const selection = evidence?.fingerprint?.executable;
  if (!selection || typeof selection.path !== "string" || selection.path.replace(/\\/g, "/").toLowerCase() !== fingerprint.executable.path.toLowerCase() ||
      selection.sha256 !== fingerprint.executable.sha256 || selection.bits !== fingerprint.executable.bits) throw new Error("game fingerprint differs from compatibility evidence");
  const image = readPeInfo(filename);
  if (!image.is_pe || image.bits !== fingerprint.executable.bits) throw new Error("adapter architecture does not match the selected game executable");
  const sha256 = hashFile(filename);
  if (sha256 !== evidence.sha256) throw new Error("adapter hash differs from compatibility evidence");
  if (!["managed", "native"].includes(evidence.runtime) || dllRuntime(filename) !== evidence.runtime) throw new Error("adapter runtime differs from compatibility evidence");
  if (evidence.smoke?.passed !== true || typeof evidence.smoke.observed !== "string" || !evidence.smoke.observed.trim()) throw new Error("compatibility evidence must record a successful offline localization smoke test");
  const destination = evidence.destination ?? path.basename(filename);
  if (typeof destination !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N}._ -]*\.dll$/iu.test(destination) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(destination)) {
    throw new Error("adapter destination must be a valid DLL filename");
  }
  const buildPath = resolveWithin(project.root, filename + ".build.json");
  let origin = "reuse";
  if (fs.existsSync(buildPath)) {
    const build = JSON.parse(fs.readFileSync(buildPath, "utf8"));
    if (build.schema_version === 1 && build.sha256 === sha256 && build.bits === image.bits && build.runtime === evidence.runtime) origin = "build";
  }
  return { file: filename, fingerprint, sha256, runtime: evidence.runtime, destination, origin, evidence: { passed: true, observed: evidence.smoke.observed } };
}

function proxyFile(project, file) {
  const filename = resolveWithin(project.root, file);
  if (path.extname(filename).toLowerCase() !== ".dll" || !fs.statSync(filename).isFile()) throw new Error("select a DLL file inside the localization project");
  return filename;
}

function inspectTestProxy(project, file) {
  const filename = proxyFile(project, file);
  const fingerprint = gameFingerprint(project);
  const image = readPeInfo(filename);
  if (!image.is_pe || image.bits !== fingerprint.executable.bits) {
    throw new Error("adapter architecture does not match the selected game executable");
  }
  const runtime = dllRuntime(filename);
  if (!runtime) throw new Error("adapter must be a DLL image");
  return { file: filename, fingerprint, runtime, sha256: hashFile(filename), destination: path.basename(filename) };
}

function recordPath(project) {
  return resolveWithin(project.root, path.join(project.outputs.release, "verified-proxy.json"));
}

function verifyProxy(project, file) {
  const filename = proxyFile(project, file);
  const sidecar = resolveWithin(project.root, filename + ".compatibility.json");
  if (!fs.existsSync(sidecar)) throw new Error(`missing compatibility evidence: ${sidecar}`);
  const result = checkEvidence(project, filename, JSON.parse(fs.readFileSync(sidecar, "utf8")));
  const record = recordPath(project);
  withProjectLock(project.root, () => {
    fs.mkdirSync(path.dirname(record), { recursive: true });
    writeJsonAtomic(record, { ...result, file: path.relative(project.root, filename), schema_version: 1 });
  });
  return result;
}

function getVerifiedProxy(project, file) {
  const record = recordPath(project);
  if (!fs.existsSync(record)) throw new Error("verify adapter compatibility before packaging");
  const saved = JSON.parse(fs.readFileSync(record, "utf8"));
  if (saved.schema_version !== 1 || typeof saved.file !== "string") throw new Error("verify compatibility for the selected adapter before packaging");
  const filename = proxyFile(project, file ?? saved.file);
  if (path.relative(filename, proxyFile(project, saved.file))) throw new Error("verify compatibility for the selected adapter before packaging");
  return checkEvidence(project, filename, { ...saved, smoke: saved.evidence });
}

module.exports = { verifyProxy, getVerifiedProxy, inspectTestProxy, gameFingerprint, hashFile };
