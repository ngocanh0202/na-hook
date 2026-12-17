"use strict";
// Task 3: ElevatedFridaCtrl — the normal-side broker + remote controller.
// Owns the helper session lifecycle (random pipe/token, session config, UAC launch, bounded
// connect + handshake) and mirrors FridaCtrl so App code keeps working unchanged: operations
// are dispatched over the authenticated IPC channel, Frida script messages are applied through
// the inherited _onMessage handler, and captures/misses/events stay queryable after the
// session ends. Only explicit elevated starts create a helper; there is no silent elevation.

const fs = require("fs");
const path = require("path");
const net = require("net");
const crypto = require("crypto");
const { StringDecoder } = require("string_decoder");
const { FridaCtrl, flattenMap, normalizeFontSpec } = require("./frida-ctrl");
const proto = require("./elevated-protocol");
const helperMod = require("./elevated-helper");

const CONFIG_NAME = "elevated-helper.json";

function randomPipeName() {
  const rand = crypto.randomBytes(6).toString("hex");
  return process.platform === "win32" ? "\\\\.\\pipe\\nahook-helper-" + process.pid + "-" + rand : path.join(require("os").tmpdir(), "nahook-helper-" + rand + ".sock");
}

class ElevatedFridaCtrl extends FridaCtrl {
  /**
   * options (all injectable for tests):
   *  pipe, token, version, pkg        — IPC endpoint + credentials (random when omitted)
   *  workDir, gameRoot                — approved roots (config location + mount policy)
   *  launcher({kind,target,args,pipe,token,configPath}) — starts the elevated helper
   *  connect(pipe) -> Promise<conn>   — transport (default: net.connect)
   *  startupTimeoutMs                 — bounded helper startup wait (default 30000)
   *  helperPath, nodePath, platform   — UAC launch inputs
   */
  constructor(options = {}) {
    super();
    this.pipe = options.pipe || null;
    this.token = typeof options.token === "string" ? options.token : null;
    this.version = Number(options.version) || proto.ELEVATED_PROTOCOL_VERSION;
    this.pkg = options.pkg || null;
    this.workDir = options.workDir || null;
    this.gameRoot = options.gameRoot || null;
    this.startupTimeoutMs = Number(options.startupTimeoutMs) > 0 ? Number(options.startupTimeoutMs) : 30000;
    this.helperPath = options.helperPath || path.join(__dirname, "..", "..", "bin", "na-hook-helper.js");
    this.nodePath = options.nodePath || process.execPath;
    this.platform = options.platform || process.platform;
    this._net = options.net || net;
    this._connectFn = options.connect || null;
    this._launcher = options.launcher || ((info) => this._launchUac(info));
    this._client = null;
    this._buffer = "";
    this._pending = [];
    this._chain = Promise.resolve();
    this._detachWaiters = [];
    this._closing = false;
    this._starting = false;
    this._decoder = new StringDecoder("utf8");
    this._configFile = null;
  }

  // ---------------- session startup (config + UAC launch + connect) ----------------

  _configPath() {
    if (!this.workDir) throw new Error("elevated helper requires a work dir for its session config");
    return path.join(this.workDir, this._configFile || CONFIG_NAME);
  }

  _writeConfig(info) {
    // A fresh App may have no work dir yet, and two App processes may share one: create the
    // directory and use a per-session config filename so startup configs never clobber each other.
    fs.mkdirSync(this.workDir, { recursive: true });
    this._configFile = "elevated-helper-" + process.pid + "-" + crypto.randomBytes(4).toString("hex") + ".json";
    const configPath = this._configPath();
    const config = {
      token: this.token,
      pipe: this.pipe,
      version: this.version,
      pkg: this.pkg,
      // Initial-target lock: exactly the requested spawn exe / attach target, nothing else.
      allowed: [info.target],
      // Consented initial operation: kind + target + argument list, single-use (helper enforces).
      initial: { kind: info.kind, target: info.target, args: info.args || [] },
      gameRoot: this.gameRoot,
      workDir: this.workDir,
      log: path.join(this.workDir, "elevated-helper.log"),
    };
    fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    return configPath;
  }

  _removeConfig() {
    try { if (this.workDir) fs.unlinkSync(this._configPath()); } catch (e) {}
  }

  /** Default production launcher: PowerShell Start-Process -Verb RunAs (Windows only, UAC visible). */
  async _launchUac(info) {
    const command = helperMod.buildElevatedLaunchCommand({
      helperPath: this.helperPath, configPath: info.configPath, nodePath: this.nodePath, platform: this.platform,
    });
    const outcome = await helperMod.startElevatedProcess({ command, timeoutMs: this.startupTimeoutMs });
    if (outcome && outcome.code) {
      if (outcome.code === helperMod.ELEVATED_UAC_DENIAL_CODE) throw helperMod.createUacDenialError({ target: info.target });
      const err = new Error("elevated helper launcher exited with code " + outcome.code + (outcome.signal ? " (" + outcome.signal + ")" : ""));
      err.code = "ELEVATED_LAUNCH_FAILED";
      throw err;
    }
  }

  _connectOnce() {
    if (this._connectFn) return Promise.resolve(this._connectFn(this.pipe));
    return new Promise((resolve, reject) => {
      const conn = this._net.connect(this.pipe, () => { conn.removeListener("error", reject); resolve(conn); });
      conn.once("error", reject);
    });
  }

  async _startSession(info) {
    if (this._client) this._teardown(); // a disconnected previous session never blocks a fresh start
    this.pipe = this.pipe || randomPipeName();
    this.token = this.token || crypto.randomBytes(32).toString("hex");
    const configPath = this._writeConfig(info);
    this._closing = false;
    try {
      await this._launcher({ kind: info.kind, target: info.target, args: info.args || [], pipe: this.pipe, token: this.token, configPath });
      const deadline = Date.now() + this.startupTimeoutMs;
      let conn = null, lastErr = null;
      for (;;) {
        try { conn = await this._connectOnce(); break; } catch (e) {
          lastErr = e;
          if (Date.now() >= deadline) throw helperMod.createStartupTimeoutError({ target: info.target, cause: String((e && e.message) || e) }, this.startupTimeoutMs);
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      void lastErr;
      this._adoptConnection(conn);
      // The startup deadline covers the handshake too, not just the connect loop.
      const remaining = Math.max(1, deadline - Date.now());
      const hs = await this._request({ op: "handshake", version: this.version, token: this.token, pkg: this.pkg || undefined, pid: process.pid }, { timeoutMs: remaining });
      if (!hs || hs.accepted !== true) throw new Error("elevated helper handshake was not accepted");
      this._removeConfig(); // config (with the token) only lives until the channel is authenticated
    } catch (e) {
      this._removeConfig();
      this._teardown();
      throw e;
    }
  }

  _adoptConnection(conn) {
    this._client = conn;
    this._buffer = "";
    this._decoder = new StringDecoder("utf8");
    conn.on("data", (chunk) => this._onData(chunk));
    conn.on("close", () => this._onDisconnect());
    conn.on("error", () => {});
  }

  _onData(chunk) {
    // StringDecoder keeps a multibyte character split across two chunks intact.
    this._buffer += this._decoder.write(chunk);
    if (Buffer.byteLength(this._buffer, "utf8") > proto.ELEVATED_FRAME_LIMIT_BYTES) {
      this._failPending({ code: proto.FRAME_ERROR_TOO_LARGE, message: "helper frame exceeds the protocol limit" });
      try { this._client.destroy(); } catch (e) {}
      return;
    }
    let idx = this._buffer.indexOf("\n");
    while (idx >= 0) {
      const text = this._buffer.slice(0, idx);
      this._buffer = this._buffer.slice(idx + 1);
      idx = this._buffer.indexOf("\n");
      if (!text.trim()) continue;
      const parsed = proto.parseFrame(text);
      if (!parsed.ok) { this._failPending(parsed.error); continue; }
      const frame = parsed.value;
      if (typeof frame.event === "string") this._onEvent(frame);
      else this._settle(frame);
    }
  }

  _onEvent(frame) {
    if (frame.event === "frida") { try { this._onMessage(frame.message); } catch (e) {} return; }
    if (frame.event === "detached") {
      this.session = null;
      this._spawned = false;
      this.injected = null;
      const waiters = this._detachWaiters.splice(0);
      for (const w of waiters) { try { w(String(frame.reason)); } catch (e) {} }
      // The helper closes itself after the final detach event; drop the channel, keep the captures.
      this._dropConnection();
    }
  }

  _settle(frame) {
    const p = this._pending.shift();
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    if (frame.ok) p.resolve(frame.result);
    else {
      const e = frame.error || {};
      const err = new Error(e.message || "elevated helper operation failed");
      if (e.code != null) err.code = e.code;
      if (e.operation) err.operation = e.operation;
      p.reject(err);
    }
  }

  _failPending(error) {
    const p = this._pending.shift();
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    const err = new Error(error.message || "elevated helper protocol error");
    if (error.code != null) err.code = error.code;
    p.reject(err);
  }

  /** Serialized request/response: one outstanding operation, FIFO responses, async events interleave freely. */
  _request(frame, opts = {}) {
    const run = () => new Promise((resolve, reject) => {
      if (!this._client) return reject(new Error("elevated helper is not connected"));
      const entry = { resolve, reject, timer: null };
      if (opts.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          const i = this._pending.indexOf(entry);
          if (i >= 0) this._pending.splice(i, 1);
          const err = new Error("elevated helper did not answer within " + opts.timeoutMs + "ms");
          err.code = "ELEVATED_STARTUP_TIMEOUT";
          reject(err);
        }, opts.timeoutMs);
        if (typeof entry.timer.unref === "function") entry.timer.unref();
      }
      this._pending.push(entry);
      try { this._client.write(proto.encodeFrame(frame)); } catch (e) {
        const i = this._pending.indexOf(entry);
        if (i >= 0) this._pending.splice(i, 1);
        if (entry.timer) clearTimeout(entry.timer);
        reject(e);
      }
    });
    const p = this._chain.then(run, run);
    this._chain = p.catch(() => {});
    return p;
  }

  _dropConnection() {
    const c = this._client;
    this._client = null;
    this._buffer = "";
    if (c) { try { c.end(); } catch (e) {} try { c.destroy(); } catch (e) {} }
  }

  _onDisconnect() {
    this._client = null;
    this.session = null;
    this._spawned = false;
    this.injected = null; // the helper (and its injection) is gone: never report a stale injection
    const waiters = this._detachWaiters.splice(0);
    for (const w of waiters) { try { w("helper-disconnected"); } catch (e) {} }
    const pending = this._pending.splice(0);
    for (const p of pending) p.reject(new Error("elevated helper disconnected"));
  }

  _teardown() {
    if (this._closing) return;
    this._closing = true;
    this._dropConnection();
    this.session = null;
    this._spawned = false;
    this.injected = null;
    const waiters = this._detachWaiters.splice(0);
    for (const w of waiters) { try { w("session-ended"); } catch (e) {} }
  }

  // ---------------- FridaCtrl-compatible operations ----------------

  /** The initial spawn/attach is part of startup: if it fails, tear down broker AND helper. */
  async _initialOperation(frame) {
    // Startup must settle even when the authenticated helper never answers Frida spawn/attach.
    try { return await this._request(frame, { timeoutMs: this.startupTimeoutMs }); } catch (e) { this._teardown(); throw e; }
  }

  async attach(target) {
    if (this.session || this._starting) throw new Error("an elevated session is already active; stop/detach it before starting another target");
    const name = String(target);
    this._starting = true;
    try {
      await this._startSession({ kind: "attach", target: name });
      const pid = await this._initialOperation({ op: "attach", target: name });
      this.session = { remote: true };
      this.pid = typeof pid === "number" ? pid : null;
      this.target_name = name;
      this._spawned = false;
      return this.pid;
    } catch (e) {
      // A helper-side Frida/target failure happens after authentication, so it needs
      // the same broker cleanup as launch, connect, and handshake failures.
      this._removeConfig();
      this._teardown();
      throw e;
    } finally {
      this._starting = false;
    }
  }

  async spawn(exe, args = []) {
    if (this.session || this._starting) throw new Error("an elevated session is already active; stop/detach it before starting another target");
    this._starting = true;
    try {
      await this._startSession({ kind: "spawn", target: exe, args });
      const pid = await this._initialOperation({ op: "spawn", exe, args });
      this.session = { remote: true };
      this.pid = typeof pid === "number" ? pid : null;
      this.target_name = path.basename(exe);
      this._spawned = true;
      return this.pid;
    } catch (e) {
      this._removeConfig();
      this._teardown();
      throw e;
    } finally {
      this._starting = false;
    }
  }

  async resume() { await this._request({ op: "resume" }); }

  async stop() {
    try { if (this._client && this.session) await this._request({ op: "stop" }); } catch (e) {}
    this._teardown();
  }

  async detach() {
    try { if (this._client && this.session) await this._request({ op: "detach" }); } catch (e) {}
    this._teardown();
  }

  async modules() {
    if (!this.session) throw new Error("not attached.");
    const names = await this._request({ op: "modules" });
    return Array.isArray(names) ? names : (names != null ? [names] : []);
  }

  async loadHook(target) {
    if (!/^[a-z0-9_]+$/i.test(target)) throw new Error("invalid hook name: " + target);
    if (target === "inject_text") throw new Error("inject_text is loaded by /inject (translate_inject), not /hook");
    if (!this.session) throw new Error("not attached. use /attach or /spawn first.");
    if (target !== "unity" && this.availableHooks().indexOf(target) < 0) {
      throw new Error("no hook script: " + target + " (available: " + this.availableHooks().join(", ") + ")");
    }
    // Mirror FridaCtrl._loadJs: clear capture state BEFORE the script loads, so strings emitted
    // during load are never erased by a late reset (and a failed load leaves both sides cleared).
    this.captures = []; this._seen = new Set(); this.tags = {};
    await this._request({ op: "loadHook", hook: target });
    return target;
  }

  async hookExports(names, enc = "ansi", argindex = 1) {
    if (!this.session) throw new Error("not attached. use /attach or /spawn first.");
    if (typeof names === "string") names = names.split(",").map((s) => s.trim()).filter(Boolean);
    this.captures = []; this._seen = new Set(); this.tags = {};
    await this._request({ op: "hookExports", names, enc: enc === "utf16" ? "utf16" : "utf8", argindex: parseInt(argindex, 10) });
  }

  async injectData(mapData, encMode = "utf8", filePath = null, font = null) {
    if (!this.session) throw new Error("not attached. use /attach or /spawn first.");
    if (encMode !== "utf8" && encMode !== "utf16") throw new Error("encoding must be utf8 or utf16");
    const fontSpec = normalizeFontSpec(font); // validate before sending; null when off
    const lim = proto.validateMapLimits(mapData); // reject oversized entry lists before flattening
    if (!lim.ok) { const err = new Error(lim.error.message); err.code = lim.error.code; throw err; }
    flattenMap(mapData); // retain the local controller's schema validation and usable-entry semantics
    // Only injection data crosses IPC. Metadata and per-entry extras can be arbitrarily large and
    // are irrelevant to buildInjectScript, so never allocate an encoded frame containing them.
    const wireMap = { strings: mapData.strings.map((s) => ({ key: s.key, value: s.value })) };
    this.misses = []; this._missSeen = new Set(); // reset ordering mirrors the real controller
    const count = await this._request({ op: "injectData", map: wireMap, enc: encMode, font: fontSpec });
    this.injected = { file: filePath || null, count, enc: encMode };
    return count;
  }

  async injectFromMap(filePath, encMode = "utf8", font = null) {
    // The normal process reads the translation file; the elevated helper only ever receives data.
    const mapData = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return this.injectData(mapData, encMode, filePath, font);
  }

  async mountUnreal(paksDirPath, vfiles) {
    const m = proto.validateMountPaths({ paksDir: paksDirPath, vfiles, gameRoot: this.gameRoot, workDir: this.workDir });
    if (!m.ok) { const err = new Error(m.error.message); err.code = m.error.code; throw err; }
    if (this.session && !this._spawned) this.events.push([Date.now() / 1000, "info", "warning: attached to a running game — paks are mounted at startup, use frida_spawn + unreal_mount + frida_resume"]);
    await this._request({ op: "mountUnreal", paksDir: paksDirPath, vfiles });
  }

  async stopInject() {
    if (this._client) { try { await this._request({ op: "stopInject" }); } catch (e) {} }
    this.injected = null;
  }

  waitDetached() {
    if (!this.session) return Promise.resolve("not attached");
    return new Promise((res) => { this._detachWaiters.push(res); });
  }
}

module.exports = { ElevatedFridaCtrl, randomPipeName, CONFIG_NAME };
