"use strict";
// Sealed messages between two na-hook programs. Whoever carries them (Wi-Fi, Cloudflare, ngrok) can neither read nor change them.
//
// request  = session (16) | number (8) | iv (12) | tag (16) | encrypted, gzipped JSON
// reply    = iv (12) | tag (16) | encrypted, gzipped JSON
//
// A session starts with a hello: session 0, sealed with the key of the connection code. Both sides add a random part, and
// every session gets its own keys, so a recorded message is useless later. Inside a session each number is accepted once.
// A reply is bound to the tag of its request, so replies cannot be swapped.

const { createCipheriv, createDecipheriv, createHmac, randomBytes } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");

const PROTOCOL = 1;
const MAX_REQUEST = 1024 * 1024;
const MAX_REPLY = 64 * 1024 * 1024;
const HEAD = 24, SEAL = 28;
const NO_SESSION = Buffer.alloc(16);

const derive = (key, label, ...parts) => createHmac("sha256", key).update("na-hook remote " + PROTOCOL + " " + label + "\0").update(Buffer.concat(parts)).digest();

const helloKeys = secret => { const key = Buffer.from(secret, "base64url"); return { up: derive(key, "hello up"), down: derive(key, "hello down") }; };
const sessionKeys = (secret, clientPart, serverPart) => {
  const key = Buffer.from(secret, "base64url");
  return { up: derive(key, "session up", clientPart, serverPart), down: derive(key, "session down", clientPart, serverPart) };
};

function seal(key, value, bound) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(bound);
  const body = Buffer.concat([cipher.update(gzipSync(JSON.stringify(value))), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** Throws unless the bytes were sealed with this key for exactly this place. */
function open(key, bytes, bound, limit) {
  if (bytes.length < SEAL) throw new Error("sealed message is too short");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(bound);
  decipher.setAuthTag(bytes.subarray(12, SEAL));
  const plain = Buffer.concat([decipher.update(bytes.subarray(SEAL)), decipher.final()]);
  return JSON.parse(gunzipSync(plain, { maxOutputLength: limit }).toString("utf8"));
}

function sealRequest(key, session, number, value) {
  const head = Buffer.alloc(HEAD);
  session.copy(head);
  head.writeBigUInt64BE(BigInt(number), 16);
  return Buffer.concat([head, seal(key, value, head)]);
}

function requestHead(bytes) {
  if (bytes.length < HEAD + SEAL) throw new Error("request is too short");
  return { session: bytes.subarray(0, 16), number: Number(bytes.readBigUInt64BE(16)) };
}
const openRequest = (key, bytes) => open(key, bytes.subarray(HEAD), bytes.subarray(0, HEAD), MAX_REQUEST);

/** What a reply is bound to: the tag of its request. */
const tagOf = request => request.subarray(HEAD + 12, HEAD + SEAL);
const sealReply = (key, request, value) => seal(key, value, tagOf(request));
const openReply = (key, request, bytes) => open(key, bytes, tagOf(request), MAX_REPLY);

module.exports = { PROTOCOL, MAX_REQUEST, MAX_REPLY, NO_SESSION, helloKeys, sessionKeys, sealRequest, requestHead, openRequest, sealReply, openReply };
