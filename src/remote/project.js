"use strict";
// A project of another computer, used here: the browser editor, and what an agent needs.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("./store");
const { RemoteClient } = require("./client");

const PREFIX = "remote:";
const isRemote = dir => typeof dir === "string" && dir.startsWith(PREFIX);

/** dir: "remote:<id>" or the id alone. */
function openRemote(dir) {
  const remote = store.remoteOf(isRemote(dir) ? dir.slice(PREFIX.length) : dir);
  return { id: remote.id, dir: PREFIX + remote.id, name: remote.name, game: remote.game, machine: remote.machine, client: new RemoteClient(remote) };
}

/** The usual editor on this computer; it reads and saves on the other one. */
function startRemoteEditor(remote, { onSaved = () => {} } = {}) {
  const root = path.join(os.homedir(), ".na-hook", "remotes", remote.id);
  fs.mkdirSync(root, { recursive: true });
  const backend = {
    batch: query => remote.client.call("batch", query),
    async apply(edit) {
      const result = await remote.client.call("apply", edit);
      if (result.applied) onSaved();
      return result;
    },
  };
  return require("../editor/server").startEditor({ root: fs.realpathSync(root), outputs: { editor: "editor" }, game_root: remote.game, selected_exe: null }, { backend });
}

module.exports = { PREFIX, isRemote, openRemote, startRemoteEditor };
