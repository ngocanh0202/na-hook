"use strict";
// Task 2: local elevated helper protocol — newline-delimited JSON frames, handshake
// validation (protocol version + timing-safe session token), and the fixed operation
// allowlist. Pure module: no sockets, no controller. The ElevatedHelper (src/runtime/elevated-helper.js)
// and bin/na-hook-helper.js consume these validators; Frida failures are mapped to actionable
// errors through describeFridaError from src/frida-ctrl.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ELEVATED_PROTOCOL_VERSION = 1;
const ELEVATED_FRAME_LIMIT_BYTES = 128 * 1024 * 1024; // 128 MiB

const HANDSHAKE_OP = "handshake";
const FRAME_ERROR_MALFORMED = "MALFORMED_FRAME";
const FRAME_ERROR_TOO_LARGE = "FRAME_TOO_LARGE";
const ERROR_BAD_TOKEN = "BAD_TOKEN";
const ERROR_BAD_VERSION = "BAD_VERSION";
const ERROR_UNKNOWN_OP = "UNKNOWN_OP";
const ERROR_INVALID_PARAMS = "INVALID_PARAMS";
const ERROR_EXCESS_CLIENT = "EXCESS_CLIENT";
const ERROR_TARGET_NOT_ALLOWED = "TARGET_NOT_ALLOWED";
const ERROR_INITIAL_TARGET_USED = "INITIAL_TARGET_USED";
const ERROR_MAP_TOO_LARGE = "MAP_TOO_LARGE";

// Translation-map limits (independent of the 128 MiB frame cap), enforced on BOTH sides
// before encoding/flattening and before any script source is built.
const ELEVATED_MAP_MAX_ENTRIES = 200000;
const ELEVATED_MAP_MAX_BYTES = 16 * 1024 * 1024;      // aggregate key+value bytes
const ELEVATED_MAP_MAX_FIELD_BYTES = 256 * 1024;      // per key or value

// Fixed operation set accepted by the elevated helper (design: elevated-side command policy).
const ALLOWED_OPERATIONS = Object.freeze([
  "spawn", "attach", "resume", "detach", "stop",
  "modules", "loadHook", "hookExports", "injectData", "mountUnreal", "stopInject",
]);

// Fields accepted on a handshake frame (plus "op" which must be "handshake").
const HANDSHAKE_FIELDS = Object.freeze(["op", "version", "token", "pkg", "pid"]);
// Fields accepted per operation (plus "op" which names the operation).
const OP_FIELDS = Object.freeze({
  spawn: { required: ["op", "exe"], optional: ["args"] },
  attach: { required: ["op", "target"], optional: [] },
  resume: { required: ["op"], optional: [] },
  detach: { required: ["op"], optional: [] },
  stop: { required: ["op"], optional: [] },
  modules: { required: ["op"], optional: [] },
  stopInject: { required: ["op"], optional: [] },
  loadHook: { required: ["op", "hook"], optional: [] },
  hookExports: { required: ["op", "names"], optional: ["enc", "argindex"] },
  injectData: { required: ["op", "map"], optional: ["enc", "font"] },
  mountUnreal: { required: ["op", "paksDir", "vfiles"], optional: [] },
});

function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }

/** Encode a response/request envelope as one newline-delimited JSON frame. */
function encodeFrame(value) { return JSON.stringify(value) + "\n"; }

/**
 * Parse one newline-delimited frame. Strict: the payload must be a single JSON object.
 * Returns { ok: true, value } or { ok: false, error: { code, message } }.
 */
function parseFrame(text) {
  if (typeof text !== "string") return { ok: false, error: { code: FRAME_ERROR_MALFORMED, message: "frame must be a string" } };
  let value = null;
  try { value = JSON.parse(text); } catch (e) { return { ok: false, error: { code: FRAME_ERROR_MALFORMED, message: "frame is not valid JSON" } }; }
  if (!isPlainObject(value)) return { ok: false, error: { code: FRAME_ERROR_MALFORMED, message: "frame must be a JSON object" } };
  return { ok: true, value };
}

/** Constant-time string comparison for equal-length tokens (length mismatch short-circuits safely). */
function tokenMatches(provided, expected) {
  const a = Buffer.from(String(provided == null ? "" : provided), "utf8");
  const b = Buffer.from(String(expected == null ? "" : expected), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Validate a handshake frame against the expected protocol version + session token. */
function validateHandshake(request, { token, version } = {}) {
  const req = isPlainObject(request) ? request : null;
  if (!req) return { ok: false, error: { code: ERROR_INVALID_PARAMS, message: "handshake frame must be a JSON object" } };
  for (const k of Object.keys(req)) {
    if (HANDSHAKE_FIELDS.indexOf(k) < 0) return { ok: false, error: { code: ERROR_INVALID_PARAMS, message: "unknown handshake field: " + k } };
  }
  const reqVersion = Number(req.version);
  if (!Number.isInteger(reqVersion) || reqVersion !== Number(version)) {
    return { ok: false, error: { code: ERROR_BAD_VERSION, message: "unsupported protocol version: " + String(req.version) } };
  }
  if (typeof req.token !== "string" || typeof token !== "string" || !token || !tokenMatches(req.token, token)) {
    return { ok: false, error: { code: ERROR_BAD_TOKEN, message: "invalid session token" } };
  }
  if ("pkg" in req && typeof req.pkg !== "string") return { ok: false, error: { code: ERROR_INVALID_PARAMS, message: "handshake pkg must be a string" } };
  if ("pid" in req && (!Number.isInteger(req.pid) || req.pid <= 0)) return { ok: false, error: { code: ERROR_INVALID_PARAMS, message: "handshake pid must be a positive integer" } };
  if (req.op !== HANDSHAKE_OP) return { ok: false, error: { code: ERROR_INVALID_PARAMS, message: "handshake op mismatch" } };
  return { ok: true, request: req };
}

function badParams(message) { return { ok: false, error: { code: ERROR_INVALID_PARAMS, message } }; }

/**
 * Validate an operation frame against the fixed allowlist + parameter shapes.
 * options.allowed: array of permitted spawn/attach targets recorded in the launch config;
 * when omitted (or empty), no executable/target is allowed (fail closed at the boundary).
 * Returns { ok: true, op, params } or { ok: false, error }.
 */
function validateOperation(request, { allowed } = {}) {
  const req = isPlainObject(request) ? request : null;
  if (!req) return badParams("request must be a JSON object");
  const op = req.op;
  if (typeof op !== "string" || ALLOWED_OPERATIONS.indexOf(op) < 0) {
    return { ok: false, error: { code: ERROR_UNKNOWN_OP, message: "unknown operation: " + String(op) } };
  }
  const spec = OP_FIELDS[op];
  const keys = Object.keys(req);
  const allowedFields = new Set([...spec.required, ...spec.optional]);
  for (const k of keys) if (!allowedFields.has(k)) return badParams("operation " + op + " got unknown field: " + k);
  for (const k of spec.required) if (!(k in req)) return badParams("operation " + op + " missing required field: " + k);

  const params = {};
  const allowedList = Array.isArray(allowed) ? allowed : [];
  if (op === "spawn") {
    if (typeof req.exe !== "string" || !req.exe.trim()) return badParams("spawn requires a non-empty exe");
    const args = ("args" in req) ? req.args : [];
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) return badParams("spawn args must be an array of strings");
    if (allowedList.indexOf(req.exe) < 0) {
      return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "spawn exe not in elevated allowlist: " + req.exe } };
    }
    params.exe = req.exe; params.args = args;
  } else if (op === "attach") {
    if (typeof req.target !== "string" || !req.target.trim()) return badParams("attach requires a target");
    if (allowedList.indexOf(req.target) < 0) {
      return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "attach target not in elevated allowlist: " + req.target } };
    }
    params.target = req.target;
  } else if (op === "loadHook") {
    if (typeof req.hook !== "string" || !req.hook.trim()) return badParams("loadHook requires a hook name");
    params.hook = req.hook;
  } else if (op === "hookExports") {
    if (!Array.isArray(req.names) || req.names.length === 0 || req.names.some((n) => typeof n !== "string" || !n.trim())) {
      return badParams("hookExports requires a non-empty names[]");
    }
    let enc = "utf8";
    if ("enc" in req) { if (req.enc !== "utf8" && req.enc !== "utf16") return badParams("hookExports enc must be utf8 or utf16"); enc = req.enc; }
    let argindex = 1;
    if ("argindex" in req) { const n = Number(req.argindex); if (!Number.isInteger(n) || n < 0) return badParams("hookExports argindex must be a non-negative integer"); argindex = n; }
    params.names = req.names.map((n) => n.trim()); params.enc = enc; params.argindex = argindex;
  } else if (op === "injectData") {
    if (!isPlainObject(req.map) || !Array.isArray(req.map.strings)) return badParams("injectData requires map.strings[]");
    const lim = validateMapLimits(req.map);
    if (!lim.ok) return lim;
    let enc = "utf8";
    if ("enc" in req) { if (req.enc !== "utf8" && req.enc !== "utf16") return badParams("injectData enc must be utf8 or utf16"); enc = req.enc; }
    let font = null;
    if ("font" in req && req.font !== null) {
      const f = req.font;
      if (!isPlainObject(f) || typeof f.name !== "string" || !f.name.trim()) return badParams("injectData font must be null or {name: non-empty string, tmp?: boolean}");
      if ("tmp" in f && typeof f.tmp !== "boolean") return badParams("injectData font.tmp must be a boolean");
      font = { name: f.name, tmp: f.tmp !== false };
    }
    // Strip local-file metadata and per-entry extras before the controller or script builder.
    params.map = { strings: req.map.strings.map((s) => ({ key: s.key, value: s.value })) };
    params.enc = enc;
    params.font = font;
  } else if (op === "mountUnreal") {
    if (typeof req.paksDir !== "string" || !req.paksDir.trim()) return badParams("mountUnreal requires paksDir");
    if (!Array.isArray(req.vfiles) || req.vfiles.some((v) => !isPlainObject(v) || typeof v.name !== "string" || typeof v.real !== "string")) {
      return badParams("mountUnreal requires vfiles[] of {name, real}");
    }
    params.paksDir = req.paksDir; params.vfiles = req.vfiles.map((v) => ({ name: v.name, real: v.real }));
  }
  // ops that take no parameters (resume/detach/stop/modules/stopInject) keep params = {}.
  return { ok: true, op, params };
}

// Root containment check (Windows paths compare case-insensitively).
function insideRoot(root, candidate) {
  if (typeof root !== "string" || !root || typeof candidate !== "string" || !candidate) return false;
  const r = path.resolve(root);
  const c = path.resolve(candidate);
  const norm = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
  const rr = norm(r), cc = norm(c);
  return cc === rr || cc.indexOf(rr + path.sep) === 0;
}

/**
 * Unreal mount policy, enforced on BOTH the normal and the elevated side (design):
 * the engine Paks dir must be below the approved game root, every real patch file below the
 * approved work dir, and virtual names plain basenames. Fails closed when roots are missing.
 * Returns { ok: true } or { ok: false, error: { code, message } }.
 */
function validateMountPaths({ paksDir, vfiles, gameRoot, workDir } = {}) {
  if (!gameRoot || !workDir) return badParams("mountUnreal requires the launch config game root and work dir");
  if (!insideRoot(gameRoot, paksDir)) {
    return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "paks dir is outside the approved game root: " + paksDir } };
  }
  for (const v of vfiles || []) {
    if (!v || path.basename(v.name) !== v.name || /[\\/]/.test(v.name) || v.name === "." || v.name === "..") {
      return badParams("mountUnreal virtual names must be plain basenames: " + (v && v.name));
    }
    if (!insideRoot(workDir, v.real)) {
      return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "patch file is outside the approved work dir: " + (v && v.real) } };
    }
  }

  // Lexical containment alone is insufficient: symlinks and Windows junctions can resolve outside
  // an approved root. Canonicalize every existing path, then repeat containment and type checks.
  const realPath = (p) => fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p);
  let realGame, realWork, realPaks, gameStat, workStat, paksStat;
  try {
    realGame = realPath(gameRoot); realWork = realPath(workDir); realPaks = realPath(paksDir);
    gameStat = fs.statSync(realGame); workStat = fs.statSync(realWork); paksStat = fs.statSync(realPaks);
  } catch (e) {
    return badParams("mountUnreal roots and paks dir must exist and be readable: " + String((e && e.message) || e));
  }
  if (!gameStat.isDirectory() || !workStat.isDirectory()) return badParams("mountUnreal game/work roots must be directories");
  if (!insideRoot(realGame, realPaks)) {
    return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "paks dir resolves outside the approved game root: " + paksDir } };
  }
  if (!paksStat.isDirectory()) return badParams("mountUnreal paks path must be a directory");

  const realFiles = [];
  for (const v of vfiles || []) {
    let real, stat;
    try { real = realPath(v.real); stat = fs.statSync(real); } catch (e) {
      return badParams("mountUnreal patch file must exist and be readable: " + v.real);
    }
    if (!insideRoot(realWork, real)) {
      return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "patch file resolves outside the approved work dir: " + v.real } };
    }
    if (!stat.isFile()) return badParams("mountUnreal patch path must be a regular file: " + v.real);
    realFiles.push({ name: v.name, real });
  }
  return { ok: true, value: { paksDir: realPaks, vfiles: realFiles } };
}

/** Aggregate translation-map size/shape limits. Returns { ok: true } or { ok: false, error }. */
function validateMapLimits(map) {
  if (!isPlainObject(map) || !Array.isArray(map.strings)) return badParams("injectData requires map.strings[]");
  if (map.strings.length > ELEVATED_MAP_MAX_ENTRIES) {
    return { ok: false, error: { code: ERROR_MAP_TOO_LARGE, message: "translation map has too many entries: " + map.strings.length + " (max " + ELEVATED_MAP_MAX_ENTRIES + ")" } };
  }
  let total = 0;
  for (const s of map.strings) {
    if (!isPlainObject(s)) return badParams("translation map entries must be objects");
    const kb = typeof s.key === "string" ? Buffer.byteLength(s.key, "utf8") : 0;
    const vb = typeof s.value === "string" ? Buffer.byteLength(s.value, "utf8") : 0;
    if (kb > ELEVATED_MAP_MAX_FIELD_BYTES || vb > ELEVATED_MAP_MAX_FIELD_BYTES) {
      return { ok: false, error: { code: ERROR_MAP_TOO_LARGE, message: "translation key/value exceeds " + ELEVATED_MAP_MAX_FIELD_BYTES + " bytes" } };
    }
    total += kb + vb;
    if (total > ELEVATED_MAP_MAX_BYTES) {
      return { ok: false, error: { code: ERROR_MAP_TOO_LARGE, message: "translation map exceeds " + ELEVATED_MAP_MAX_BYTES + " bytes of text" } };
    }
  }
  return { ok: true };
}

/**
 * Initial-operation lock: the consented spawn/attach is fixed in kind, target AND argument list.
 * `initial` = { kind: "spawn"|"attach", target, args } from the launch config; when absent the
 * legacy allowlist-only check applies. Single-use claiming is the helper's job (atomic).
 */
function validateInitialOperation(request, initial) {
  const op = request.op;
  if (op !== "spawn" && op !== "attach") return { ok: true };
  if (!initial) return { ok: true };
  if (op !== initial.kind) {
    return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "the launch config consented to " + initial.kind + " only, not " + op } };
  }
  if (op === "spawn") {
    if (request.exe !== initial.target) {
      return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "spawn exe differs from the consented target: " + request.exe } };
    }
    const args = Array.isArray(request.args) ? request.args : [];
    const fixed = Array.isArray(initial.args) ? initial.args : [];
    if (JSON.stringify(args) !== JSON.stringify(fixed)) {
      return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "spawn arguments are fixed by the launch config" } };
    }
  } else if (request.target !== initial.target) {
    return { ok: false, error: { code: ERROR_TARGET_NOT_ALLOWED, message: "attach target differs from the consented target: " + request.target } };
  }
  return { ok: true };
}

module.exports = {
  ELEVATED_PROTOCOL_VERSION,
  ELEVATED_FRAME_LIMIT_BYTES,
  ALLOWED_OPERATIONS,
  HANDSHAKE_OP,
  FRAME_ERROR_MALFORMED,
  FRAME_ERROR_TOO_LARGE,
  ERROR_BAD_TOKEN,
  ERROR_BAD_VERSION,
  ERROR_UNKNOWN_OP,
  ERROR_INVALID_PARAMS,
  ERROR_EXCESS_CLIENT,
  ERROR_TARGET_NOT_ALLOWED,
  ERROR_INITIAL_TARGET_USED,
  ERROR_MAP_TOO_LARGE,
  ELEVATED_MAP_MAX_ENTRIES,
  ELEVATED_MAP_MAX_BYTES,
  ELEVATED_MAP_MAX_FIELD_BYTES,
  validateMapLimits,
  validateInitialOperation,
  encodeFrame,
  parseFrame,
  tokenMatches,
  validateHandshake,
  validateOperation,
  validateMountPaths,
  insideRoot,
};
