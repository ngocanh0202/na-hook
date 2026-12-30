"use strict";
// The computer that translates: talks to a project shared by another one.

const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const { randomBytes } = require("node:crypto");
const wire = require("./wire");
const { RemoteError } = require("./errors");
const { isWrite } = require("./operations");
const { PATH } = require("./server");

const HELLO_TIMEOUT = 15000;
const CALL_TIMEOUT = 120000;
/** Cloudflare: 530, the tunnel is not running. ngrok: the endpoint is offline. */
const nobodyThere = res => res.statusCode === 530 || res.headers["ngrok-error-code"] === "ERR_NGROK_3200";
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN"]);

/** -> the reply's bytes, "refused" when na-hook answered but did not accept it, "away" when the tunnel says that nobody is behind it, or null when something else answered. */
function post(address, body, timeout) {
  return new Promise((resolve, reject) => {
    const url = new URL(PATH, address), secure = url.protocol === "https:";
    let connected = false;
    const req = (secure ? https : http).request(url, {
      method: "POST", agent: false,
      // Without this header the free plan of ngrok answers with a warning page.
      headers: { "Content-Type": "application/octet-stream", "Content-Length": body.length, "ngrok-skip-browser-warning": "1", "User-Agent": "na-hook" },
    }, res => {
      if (res.statusCode !== 200) { res.resume(); done(resolve, res.headers["x-na-hook"] ? "refused" : nobodyThere(res) ? "away" : null); return; }
      const parts = [];
      let length = 0;
      res.on("data", part => { length += part.length; if (length > wire.MAX_REPLY) req.destroy(new Error("reply is too large")); else parts.push(part); });
      res.on("end", () => res.complete ? done(resolve, Buffer.concat(parts)) : fail(new Error("reply was cut off")));
      res.on("error", fail);
    });
    const timer = setTimeout(() => req.destroy(new Error("no answer in time")), timeout);
    function done(settle, value) { clearTimeout(timer); settle(value); }
    function fail(error) { done(reject, Object.assign(error, { sent: connected && !NOT_SENT.has(error.code) })); }
    req.on("socket", socket => socket.once(secure ? "secureConnect" : "connect", () => { connected = true; }));
    req.on("error", fail);
    req.end(body);
  });
}

class RemoteClient {
  /** remote: { secret, addresses, who } */
  constructor({ secret, addresses, who }) {
    Object.assign(this, { secret, addresses, who: who || os.hostname(), session: null, starting: null });
  }

  /** Say hello at every address at once; the first right answer wins. */
  async _start() {
    const keys = wire.helloKeys(this.secret);
    const attempt = async address => {
      const part = randomBytes(16);
      const request = wire.sealRequest(keys.up, wire.NO_SESSION, 0, { p: wire.PROTOCOL, v: require("../../package.json").version, c: part.toString("base64url"), who: this.who });
      const bytes = await post(address, request, HELLO_TIMEOUT);
      if (bytes === "refused") throw new RemoteError("REMOTE_CODE");
      if (!Buffer.isBuffer(bytes)) throw new RemoteError("REMOTE_OFFLINE");
      let reply;
      try { reply = wire.openReply(keys.down, request, bytes); } catch { throw new RemoteError("REMOTE_OFFLINE"); }
      if (reply.p !== wire.PROTOCOL) throw new RemoteError(reply.p > wire.PROTOCOL ? "REMOTE_UPDATE_HERE" : "REMOTE_UPDATE_THERE");
      return { address, id: Buffer.from(reply.s, "base64url"), keys: wire.sessionKeys(this.secret, part, Buffer.from(reply.n, "base64url")), number: 0, project: reply.project };
    };
    try { return await Promise.any(this.addresses.map(attempt)); }
    catch (all) {
      const known = (all.errors || []).filter(error => error instanceof RemoteError && error.code !== "REMOTE_OFFLINE");
      throw known[0] || new RemoteError("REMOTE_OFFLINE");
    }
  }

  async connect() {
    if (this.session) return this.session;
    this.starting ||= this._start().finally(() => { this.starting = null; });
    return this.session = await this.starting;
  }

  /** Name of the project and of its computer. */
  async describe() { return (await this.connect()).project; }

  async call(op, params = {}) {
    // JSON drops undefined values, so the other side sees only what was given.
    for (let again = true; ; again = false) {
      const session = await this.connect();
      const request = wire.sealRequest(session.keys.up, session.id, ++session.number, { op, params });
      if (request.length > wire.MAX_REQUEST || Buffer.byteLength(JSON.stringify(params)) > wire.MAX_REQUEST - 1024) throw new RemoteError("REMOTE_TOO_LARGE");
      let bytes, failure;
      try { bytes = await post(session.address, request, CALL_TIMEOUT); } catch (error) { failure = error; }
      if (Buffer.isBuffer(bytes)) {
        let reply;
        try { reply = wire.openReply(session.keys.down, request, bytes); } catch { failure = Object.assign(new Error("unreadable reply"), { sent: true }); }
        if (reply) {
          if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code, details: reply.error.details, remote: true });
          return reply.result;
        }
      }
      // Sharing was started again, or the address changed: a new session. A write goes out a second time only when it was
      // certainly not carried out: refused by na-hook, or never sent.
      if (this.session === session) this.session = null;
      const maybeDone = !["refused", "away"].includes(bytes) && (failure ? failure.sent : true);
      if (isWrite(op) && maybeDone) throw new RemoteError("REMOTE_UNSURE");
      if (!again) throw new RemoteError("REMOTE_OFFLINE");
    }
  }
}

module.exports = { RemoteClient };
