"use strict";
// ~/.na-hook/shares.json: the code and port of every project this computer has shared.
// ~/.na-hook/remotes.json: the projects of other computers. Both hold secrets: never print or log them.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { writeJsonAtomic } = require("../core/project");
const { decodeCode } = require("./code");
const { RemoteError } = require("./errors");

const home = () => path.join(os.homedir(), ".na-hook");

function load(name, key, empty) {
  const file = path.join(home(), name);
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return empty; throw error; }
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { /* reported below */ }
  if (data?.schema_version !== 1 || !data[key] || typeof data[key] !== "object" || Array.isArray(data[key]) !== Array.isArray(empty)) throw new Error("invalid file: " + file);
  return data[key];
}
function save(name, key, value) {
  fs.mkdirSync(home(), { recursive: true });
  writeJsonAtomic(path.join(home(), name), { schema_version: 1, [key]: value });
}

const newSecret = () => randomBytes(16).toString("base64url");

/** { id, secret, port, mode, address } of a project; made on first use. */
function shareOf(project) {
  const shares = load("shares.json", "shares", {});
  if (!shares[project.project_id]) save("shares.json", "shares", { ...shares, [project.project_id]: { id: randomBytes(8).toString("hex"), secret: newSecret(), port: 0, mode: "wifi", address: null } });
  return load("shares.json", "shares", {})[project.project_id];
}
function updateShare(project, change) {
  const share = { ...shareOf(project), ...change };
  save("shares.json", "shares", { ...load("shares.json", "shares", {}), [project.project_id]: share });
  return share;
}
/** Everyone who has the old code is cut off. */
const renewSecret = project => updateShare(project, { secret: newSecret() });

const listRemotes = () => load("remotes.json", "remotes", []);
function remoteOf(id) {
  const remote = listRemotes().find(item => item.id === id);
  if (!remote) throw new RemoteError("REMOTE_UNKNOWN");
  return remote;
}
function saveRemote(remote) {
  const list = listRemotes(), at = list.findIndex(item => item.id === remote.id);
  if (at < 0) list.push(remote); else list[at] = remote;
  save("remotes.json", "remotes", list);
  return remote;
}
const removeRemote = id => save("remotes.json", "remotes", listRemotes().filter(item => item.id !== id));

const nameOf = (who, fallback) => (typeof who === "string" && who.trim() ? who.trim() : fallback || os.hostname()).slice(0, 60);

/** Add a project by its code, or renew the entry that has the same project. Saved only when the other computer answers. */
async function addRemote(code, who) {
  const share = decodeCode(code), kept = listRemotes().find(item => item.id === share.id);
  const remote = { ...share, who: nameOf(who, kept?.who) };
  const { RemoteClient } = require("./client");
  const { name, game, machine } = await new RemoteClient(remote).describe();
  return saveRemote({ ...remote, name, game, machine });
}
const renameUser = (id, who) => saveRemote({ ...remoteOf(id), who: nameOf(who) });

module.exports = { shareOf, updateShare, renewSecret, listRemotes, remoteOf, addRemote, removeRemote, renameUser };
