"use strict";
// Task 2: elevated helper — local net server (one authenticated client) + request dispatch
// through the fixed operation allowlist, plus the testable UAC launch command builder and
// startup diagnostics (denial 1223 distinct from startup timeout).

const net = require("net");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { StringDecoder } = require("string_decoder");
const { describeFridaError } = require("./frida-ctrl");
const proto = require("./elevated-protocol");

const ELEVATED_UAC_DENIAL_CODE = 1223;

function defaultPipeName() {
  const rand = crypto.randomBytes(6).toString("hex");
  return process.platform === "win32" ? "\\\\.\\pipe\\nahook-helper-" + process.pid + "-" + rand : "/tmp/nahook-helper-" + rand + ".sock";
}

/**
 * Elevated helper: owns the local net server waiting for exactly one authenticated client,
 * validates every frame (handshake/version/token, operation allowlist, frame limits) and
 * dispatches validated operations to the injected controller.
 */
class ElevatedHelper {
  constructor({ controller, net: netModule, token, version, pipe, frameLimit, allowed, gameRoot, workDir, initial, connectionTimeoutMs } = {}) {
    this.controller = controller || null;
    this.net = netModule || net;
    this.token = typeof token === "string" ? token : null;
    this.version = Number(version) || proto.ELEVATED_PROTOCOL_VERSION;
    this.pipe = pipe || defaultPipeName();
    this.frameLimit = frameLimit == null ? proto.ELEVATED_FRAME_LIMIT_BYTES : Number(frameLimit);
    // Session allowlist of spawn/attach targets recorded in the launch config; empty means none are allowed.
    this.allowed = Array.isArray(allowed) ? allowed.filter((t) => typeof t === "string") : [];
    // Approved roots for the Unreal mount policy (from the launch config); absent = mount fails closed.
    this.gameRoot = typeof gameRoot === "string" ? gameRoot : null;
    this.workDir = typeof workDir === "string" ? workDir : null;
    // Consented initial operation {kind,target,args}: fixed in kind/target/args and single-use.
    this.initial = initial && typeof initial === "object" ? initial : null;
    this._initialClaimed = false;
    // If no broker connects within this window the server closes so the helper never idles forever.
    this.connectionTimeoutMs = Number(connectionTimeoutMs) > 0 ? Number(connectionTimeoutMs) : 60000;
    this._watchdog = null;
    this.server = null;
    this._authed = false;
    this._client = null;
  }

  async start() {
    if (this.server) throw new Error("elevated helper server already started");
    this._instrumentController();
    const server = this.net.createServer((conn) => { this._onConnection(conn); });
    this.server = server;
    this._watchdog = setTimeout(() => {
      if (!this._client) { try { this.server.close(); } catch (e) {} }
    }, this.connectionTimeoutMs);
    if (typeof this._watchdog.unref === "function") this._watchdog.unref();
    await new Promise((resolve, reject) => {
      const onErr = (e) => { server.removeListener("error", onErr); reject(e); };
      server.once("error", onErr);
      server.listen(this.pipe, () => { server.removeListener("error", onErr); resolve(); });
    });
    return server;
  }

  stop() {
    return new Promise((resolve) => {
      if (this._watchdog) { clearTimeout(this._watchdog); this._watchdog = null; }
      this._client = null;
      this._authed = false;
      if (!this.server) return resolve();
      try { this.server.close(() => resolve()); } catch (e) { resolve(); }
    });
  }

  /** Forward the controller's Frida script messages to the broker as asynchronous event frames. */
  _instrumentController() {
    const c = this.controller;
    if (!c || typeof c._onMessage !== "function" || c.__elevatedWrapped) return;
    const orig = c._onMessage;
    const self = this;
    c._onMessage = function (msg) {
      try { orig.call(c, msg); } catch (e) {}
      self._sendEvent({ event: "frida", message: msg });
    };
    c.__elevatedWrapped = true;
  }

  /** Events (Frida messages, detach notifications) are frames without a request/response envelope. */
  _sendEvent(frame) {
    if (!this._client || !this._authed) return;
    try { this._client.write(proto.encodeFrame(frame)); } catch (e) {}
  }

  /** After spawn/attach: flush one final detached event, then close so no idle elevated process remains. */
  _watchDetached() {
    const c = this.controller;
    if (!c || typeof c.waitDetached !== "function") return;
    Promise.resolve()
      .then(() => c.waitDetached())
      .then((reason) => {
        this._sendEvent({ event: "detached", reason: String(reason) });
        try { if (this.server) this.server.close(); } catch (e) {}
      })
      .catch(() => {});
  }

  async dispatch(request) {
    if (!this._authed) {
      const r = proto.validateHandshake(request, { token: this.token, version: this.version });
      if (!r.ok) return { ok: false, error: r.error };
      this._authed = true;
      return { ok: true, result: { accepted: true, protocolVersion: this.version } };
    }
    // With a consented initial operation, the allowlist is exactly its target (fail closed otherwise).
    const allow = this.allowed.length ? this.allowed : (this.initial && this.initial.target ? [this.initial.target] : []);
    const r = proto.validateOperation(request, { allowed: allow });
    if (!r.ok) return { ok: false, error: r.error };
    const op = r.op;
    if (op === "spawn" || op === "attach") {
      const init = proto.validateInitialOperation(request, this.initial);
      if (!init.ok) return { ok: false, error: init.error };
      if (this._initialClaimed) {
        return { ok: false, error: { code: proto.ERROR_INITIAL_TARGET_USED, message: "the consented initial " + op + " was already used; start a new elevated session for another target" } };
      }
      // Claim atomically BEFORE any await so pipelined frames cannot slip a second start through.
      this._initialClaimed = true;
    }
    if (op === "mountUnreal") {
      const m = proto.validateMountPaths({ paksDir: r.params.paksDir, vfiles: r.params.vfiles, gameRoot: this.gameRoot, workDir: this.workDir });
      if (!m.ok) return { ok: false, error: m.error };
      // Use the canonical paths that were actually authorized, not the original symlink spellings.
      r.params.paksDir = m.value.paksDir;
      r.params.vfiles = m.value.vfiles;
    }
    const fn = this.controller ? this.controller[op] : null;
    if (typeof fn !== "function") return { ok: false, error: { code: "DISPATCH_ERROR", message: "controller has no operation: " + op } };
    const argsMap = {
      spawn: (p) => [p.exe, p.args],
      attach: (p) => [p.target],
      resume: () => [], detach: () => [], stop: () => [], modules: () => [], stopInject: () => [],
      loadHook: (p) => [p.hook],
      hookExports: (p) => [p.names, p.enc, p.argindex],
      injectData: (p) => [p.map, p.enc, null, p.font || null],
      mountUnreal: (p) => [p.paksDir, p.vfiles],
    };
    try {
      const result = await fn.apply(this.controller, argsMap[op](r.params) || []);
      if (op === "spawn" || op === "attach") this._watchDetached();
      return { ok: true, result };
    } catch (e) {
      const mapped = describeFridaError(e, { operation: op });
      let code = mapped.fridaErrorCode != null ? mapped.fridaErrorCode : "DISPATCH_ERROR";
      let message = mapped.message;
      // Keep elevation/timeout failures distinct and actionable instead of collapsing to DISPATCH_ERROR.
      if (isUacDenial(e)) {
        code = ELEVATED_UAC_DENIAL_CODE;
        message = "UAC elevation was declined (Windows error " + ELEVATED_UAC_DENIAL_CODE + "); the elevated helper was not started: " + String((e && e.message) || "");
      } else if (e && e.code === "ELEVATED_STARTUP_TIMEOUT") {
        code = "ELEVATED_STARTUP_TIMEOUT";
        message = e.message;
      } else if (op === "spawn" || op === "attach") {
        // Preserve the underlying Frida error while making the elevated execution path explicit.
        message = "elevated helper " + op + " failed: " + message;
      }
      return { ok: false, error: { code, message, operation: op, fridaError: mapped } };
    }
  }

  _onConnection(conn) {
    const reply = (envelope) => { try { conn.write(proto.encodeFrame(envelope)); } catch (e) {} };
    if (this._client) {
      // Single-client rule: only one helper client is accepted.
      reply({ ok: false, error: { code: proto.ERROR_EXCESS_CLIENT, message: "helper accepts a single client" } });
      try { conn.destroy(); } catch (e) {}
      return;
    }
    this._client = conn;
    if (this._watchdog) { clearTimeout(this._watchdog); this._watchdog = null; }
    let buffer = "";
    // Split on the newline BYTE via StringDecoder: a multibyte character may straddle two chunks.
    const decoder = new StringDecoder("utf8");
    let queue = Promise.resolve();
    const enqueue = (frameText) => { queue = queue.then(() => this._processFrame(conn, frameText)).catch(() => {}); return queue; };
    const onClientClose = () => {
      // Client disconnected: release the single-client slot so a later client may reconnect,
      // and close the server so bin/na-hook-helper.js can stop the controller and exit.
      if (this._client === conn) { this._client = null; }
      this._authed = false;
      try { if (this.server) this.server.close(); } catch (e) {}
    };
    const onData = (chunk) => {
      buffer += decoder.write(chunk);
      if (Buffer.byteLength(buffer, "utf8") > this.frameLimit) {
        reply({ ok: false, error: { code: proto.FRAME_ERROR_TOO_LARGE, message: "frame exceeds limit of " + this.frameLimit + " bytes" } });
        try { conn.destroy(); } catch (e) {}
        buffer = "";
        return;
      }
      let idx = buffer.indexOf("\n");
      while (idx >= 0) {
        const frameText = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf("\n");
        enqueue(frameText);
      }
    };
    conn.on("data", onData);
    conn.on("end", () => { buffer += decoder.end(); if (buffer && buffer.trim()) enqueue(buffer); });
    conn.on("error", () => { /* client error: drop */ });
    conn.on("close", onClientClose);
  }

  async _processFrame(conn, frameText) {
    const parsed = proto.parseFrame(frameText);
    if (!parsed.ok) {
      this._reply(conn, { ok: false, error: parsed.error });
      if (!this._authed) { try { conn.end(); } catch (e) {} }
      return;
    }
    const res = await this.dispatch(parsed.value);
    this._reply(conn, res);
    if (!res.ok && !this._authed) { try { conn.end(); } catch (e) {} }
  }

  _reply(conn, envelope) { try { conn.write(proto.encodeFrame(envelope)); } catch (e) {} }
}

// ---------------- UAC launch command + startup diagnostics ----------------

function encodePsCommand(command) { return Buffer.from(command, "utf16le").toString("base64"); }
function decodePsCommand(encoded) { return Buffer.from(encoded, "base64").toString("utf16le"); }
function psQuote(p) { return "'" + String(p).replace(/'/g, "''") + "'"; }

/**
 * Quote ONE argument for the Windows command line (CommandLineToArgvW rules):
 * Start-Process -ArgumentList joins its array with spaces, so each path must arrive pre-quoted.
 * Backslashes preceding a quote (and at the very end) are doubled; embedded quotes are escaped.
 */
function winQuoteArg(value) {
  const s = String(value);
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

/** Build the Windows UAC launch command (powershell.exe -NoProfile -NonInteractive -EncodedCommand). */
function buildElevatedLaunchCommand({ helperPath, configPath, nodePath, verb = "RunAs", platform = process.platform } = {}) {
  if (platform !== "win32") throw new Error("UAC elevation (Start-Process -Verb RunAs) is only supported on Windows; refusing to launch on platform: " + platform);
  const pathApi = platform === "win32" ? path.win32 : path; // Windows paths must validate on any host
  if (!helperPath || !pathApi.isAbsolute(helperPath)) throw new Error("elevated helper requires an absolute helper path");
  if (!configPath || !pathApi.isAbsolute(configPath)) throw new Error("elevated helper requires an absolute helper config path");
  const nodeExe = nodePath || process.execPath;
  // One pre-quoted argument string: Start-Process would otherwise split paths containing spaces.
  const argLine = winQuoteArg(helperPath) + " " + winQuoteArg(configPath);
  // UAC denial surfaces as a Win32Exception with NativeErrorCode 1223, not as powershell's exit
  // code; map it deliberately so the broker can distinguish denial from a generic launch failure.
  const psCommand = [
    "$ErrorActionPreference = 'Stop'",
    "try { Start-Process -FilePath " + psQuote(nodeExe) + " -ArgumentList " + psQuote(argLine) + " -Verb " + verb + " -ErrorAction Stop } catch { $c = $null; if ($_.Exception -is [System.ComponentModel.Win32Exception]) { $c = $_.Exception.NativeErrorCode } elseif ($_.Exception.InnerException -is [System.ComponentModel.Win32Exception]) { $c = $_.Exception.InnerException.NativeErrorCode }; if ($c -eq 1223) { exit 1223 }; Write-Error $_; exit 1 }",
  ].join("; ");
  const encodedCommand = encodePsCommand(psCommand);
  return { file: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand], command: psCommand, encodedCommand };
}

function isUacDenial(error) {
  const code = error && typeof error === "object" ? (error.code != null ? error.code : error.fridaErrorCode) : null;
  if (code === ELEVATED_UAC_DENIAL_CODE) return true;
  const msg = String((error && error.message) || error || "");
  return /1223|user (declined|denied)|declined the|consent prompt|prompt was declined/i.test(msg);
}

function createUacDenialError(context) {
  const err = new Error("UAC elevation was declined (Windows error 1223); the elevated helper was not started");
  err.code = ELEVATED_UAC_DENIAL_CODE;
  err.elevated = true;
  err.uacDenial = true;
  err.context = context || {};
  return err;
}

function createStartupTimeoutError(context, timeoutMs) {
  const err = new Error("elevated helper startup timed out after " + (timeoutMs || 30000) + "ms");
  err.code = "ELEVATED_STARTUP_TIMEOUT";
  err.elevated = true;
  err.timeoutMs = timeoutMs;
  err.context = context || {};
  return err;
}

/** Start a child process with an injected spawn implementation; bounded wait with timeout/cleanup. */
function startElevatedProcess({ command, spawnFn, timeoutMs = 30000 } = {}) {
  const impl = spawnFn || ((file, args) => spawn(file, args, { stdio: ["ignore", "ignore", "ignore"] }));
  return new Promise((resolve, reject) => {
    let child = null;
    try { child = impl(command.file, command.args); } catch (e) { return reject(e); }
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      try { child.removeListener("exit", onExit); } catch (e) {}
      try { child.removeListener("error", onError); } catch (e) {}
    };
    const onExit = (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ child, code, signal });
    };
    const onError = (err) => { if (settled) return; settled = true; cleanup(); reject(err); };
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try { child.kill && child.kill(); } catch (e) {}
      reject(createStartupTimeoutError({ command }, timeoutMs));
    }, timeoutMs);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

module.exports = {
  ElevatedHelper,
  ELEVATED_UAC_DENIAL_CODE,
  encodePsCommand,
  decodePsCommand,
  winQuoteArg,
  buildElevatedLaunchCommand,
  isUacDenial,
  createUacDenialError,
  createStartupTimeoutError,
  startElevatedProcess,
};
