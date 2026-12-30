"use strict";
// The computer that holds the project: one HTTP server per shared project.

const http = require("node:http");
const { randomBytes } = require("node:crypto");
const wire = require("./wire");
const { RemoteError } = require("./errors");
const { runOperation, describeShare } = require("./operations");

const PATH = "/na-hook";
const CLIENT_SEEN = 6 * 60 * 1000;
const MAX_SESSIONS = 64;
const NUMBER_WINDOW = 1024;

async function readBody(req, limit) {
  const parts = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > limit) throw new Error("request is too large");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const cleanName = name => (typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60) : "") || "?";

/** Each number once, in any order; numbers far behind the newest are refused. */
function takeNumber(session, number) {
  if (!Number.isSafeInteger(number) || number < 1 || number <= session.newest - NUMBER_WINDOW || session.seen.has(number)) return false;
  session.seen.add(number);
  if (number > session.newest) {
    session.newest = number;
    for (const old of session.seen) if (old <= number - NUMBER_WINDOW) session.seen.delete(old);
  }
  return true;
}

/**
 * share: { secret, port (0 = any), host }. onClients gets the names seen in the last 6 minutes whenever they change.
 * -> { port, clients(), close() }
 */
async function startShare(project, { secret, port = 0, host = "127.0.0.1", onClients = () => {}, now = Date.now, lockWait } = {}) {
  const hello = wire.helloKeys(secret), sessions = new Map();
  let shown = "[]";
  const clients = () => [...new Set([...sessions.values()].filter(session => now() - session.at < CLIENT_SEEN).map(session => session.who))].sort();
  const report = () => { const names = clients(), text = JSON.stringify(names); if (text !== shown) { shown = text; onClients(names); } };

  function greet(request) {
    const { p, v, c, who } = wire.openRequest(hello.up, request);
    const answer = { p: wire.PROTOCOL, v: require("../../package.json").version };
    if (p !== wire.PROTOCOL) return wire.sealReply(hello.down, request, answer);
    const clientPart = Buffer.from(String(c), "base64url");
    if (clientPart.length !== 16) throw new Error("bad hello");
    const id = randomBytes(16), serverPart = randomBytes(16);
    // The oldest goes first; its owner says hello again without noticing.
    if (sessions.size >= MAX_SESSIONS) sessions.delete([...sessions].reduce((a, b) => a[1].at <= b[1].at ? a : b)[0]);
    // Not a client yet: a recorded hello can be sent by anyone.
    sessions.set(id.toString("hex"), { keys: wire.sessionKeys(secret, clientPart, serverPart), who: cleanName(who), newest: 0, seen: new Set(), at: -Infinity });
    return wire.sealReply(hello.down, request, { ...answer, s: id.toString("base64url"), n: serverPart.toString("base64url"), project: describeShare(project), client_version: v });
  }

  async function answer(request) {
    const { session: id, number } = wire.requestHead(request);
    if (id.equals(wire.NO_SESSION)) return greet(request);
    const session = sessions.get(id.toString("hex"));
    if (!session) throw new Error("unknown session");
    const { op, params } = wire.openRequest(session.keys.up, request);
    if (!takeNumber(session, number)) throw new Error("this number was used");
    session.at = now();
    report();
    return wire.sealReply(session.keys.down, request, await runOperation(project, op, params ?? {}, { who: session.who, lockWait }));
  }

  const server = http.createServer(async (req, res) => {
    let reply = null;
    if (req.method === "POST" && req.url === PATH) {
      try { reply = await answer(await readBody(req, wire.MAX_REQUEST)); } catch { /* the same refusal for every reason */ }
    }
    if (res.destroyed) return;
    res.writeHead(reply ? 200 : 401, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Na-Hook": "1", ...(reply ? {} : { Connection: "close" }) });
    res.end(reply || undefined);
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 60000;
  server.maxConnections = 64;
  await new Promise((resolve, reject) => {
    server.once("error", error => reject(["EADDRINUSE", "EACCES"].includes(error.code) ? new RemoteError("SHARE_PORT", String(port)) : error));
    server.listen({ port, host, exclusive: true }, resolve);
  });
  const timer = setInterval(report, 30000);
  timer.unref();
  const open = new Set();
  server.on("connection", socket => { open.add(socket); socket.on("close", () => open.delete(socket)); });
  return {
    port: server.address().port, clients,
    close: () => new Promise(resolve => {
      clearInterval(timer);
      sessions.clear();
      server.close(() => resolve());
      for (const socket of open) socket.destroy();
    }),
  };
}

module.exports = { startShare, PATH };
