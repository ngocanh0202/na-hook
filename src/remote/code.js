"use strict";
// The connection code: one line that holds the addresses, the share and its secret.

const { RemoteError } = require("./errors");

const PREFIX = "nahook1-";
const MAX_ADDRESSES = 8;

/** share: { id, secret (16 bytes, base64url), addresses: ["http://192.168.1.5:50123", ...] } */
function encodeCode({ id, secret, addresses }) {
  return PREFIX + Buffer.from(JSON.stringify({ i: id, s: secret, a: addresses.slice(0, MAX_ADDRESSES) })).toString("base64url");
}

/** http(s) origin of an address, or null. Paths, accounts and other schemes are not addresses. */
function originOf(address) {
  let url;
  try { url = new URL(String(address).trim()); } catch { return null; }
  return ["http:", "https:"].includes(url.protocol) && url.hostname && !url.username && !url.password ? url.origin : null;
}

function decodeCode(text) {
  // Chat programs wrap long lines and add quotes.
  const plain = typeof text === "string" ? text.replace(/[\s"'`<>]+/g, "") : "";
  if (!plain.startsWith(PREFIX) || plain.length > 4096) throw new RemoteError("REMOTE_CODE_INVALID");
  let data;
  try { data = JSON.parse(Buffer.from(plain.slice(PREFIX.length), "base64url").toString("utf8")); } catch { /* reported below */ }
  const addresses = Array.isArray(data?.a) ? data.a.map(originOf) : [];
  if (!/^[a-f0-9]{16}$/.test(data?.i) || typeof data.s !== "string" || Buffer.from(data.s, "base64url").length !== 16 ||
      !addresses.length || addresses.length > MAX_ADDRESSES || addresses.includes(null)) throw new RemoteError("REMOTE_CODE_INVALID");
  return { id: data.i, secret: data.s, addresses };
}

module.exports = { encodeCode, decodeCode, originOf };
