"use strict";
// Shared by the app-*.js tests: a temporary home, sample games, and an in-memory app-server.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createHash } = require("node:crypto");
const { PassThrough } = require("node:stream");

/** Call before loading any na-hook module that reads the home folder. */
function makeHome(prefix) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const home = path.join(temp, "home");
  fs.mkdirSync(home);
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local") });
  for (const name of ["NA_HOOK_WORKDIR", "NA_HOOK_DIR", "NA_HOOK_PYTHON", "NA_HOOK_REPAK"]) delete process.env[name];
  return { temp, home, clean: () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }) };
}
const put = (file, data = "x") => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };

/** relative path -> hash (or "dir") for everything under dir. */
function snapshot(dir, base = dir, out = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name), name = path.relative(base, full);
    if (entry.isDirectory()) { out[name] = "dir"; snapshot(full, base, out); }
    else out[name] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  return out;
}

function rpgGame(dir, texts = ["Hello there", "Good night"]) {
  put(path.join(dir, "data", "System.json"), JSON.stringify({ gameTitle: texts[0], terms: { basic: [], commands: [], params: [], messages: {} }, elements: [], skillTypes: [], weaponTypes: [], armorTypes: [], equipTypes: [] }));
  put(path.join(dir, "data", "Items.json"), JSON.stringify([null, { id: 1, name: texts[1], description: "", note: "" }]));
  put(path.join(dir, "js", "rmmz_core.js"));
  return dir;
}
function nikkeGame(root) {
  const game = path.join(root, "NIKKE", "game"), saus = path.join(root, "Unity", "com_proximabeta_NIKKE", "com.shiftup.patch", "saus");
  put(path.join(game, "nikke.exe"));
  fs.mkdirSync(path.join(game, "nikke_Data"));
  put(path.join(saus, "catalog.ndb"));
  put(path.join(saus, "raw", "a.lsc"), "NKDB....");
  return { root, game, saus };
}

/** Talk to runAppServer: call(method, params) and events. */
function client(options = {}) {
  const { runAppServer } = require("../../src/app/server");
  const input = new PassThrough(), output = new PassThrough();
  const waiting = new Map(), events = [], listeners = new Set();
  let rest = "", id = 0;
  output.setEncoding("utf8");
  output.on("data", text => {
    const parts = (rest + text).split("\n");
    rest = parts.pop();
    for (const part of parts) {
      const message = JSON.parse(part);
      if (message.event) { events.push(message); for (const listener of [...listeners]) listener(); continue; }
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(Object.assign(new Error(message.error.message), message.error)); else resolve(message.result);
    }
  });
  const done = runAppServer({ input, output, ...options });
  return {
    events,
    call: (method, params) => new Promise((resolve, reject) => { waiting.set(++id, { resolve, reject }); input.write(JSON.stringify({ id, method, params }) + "\n"); }),
    event: (test, ms = 60000) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { listeners.delete(look); reject(new Error("no such event; got " + JSON.stringify(events))); }, ms);
      const look = () => { const found = events.find(test); if (found) { clearTimeout(timer); listeners.delete(look); resolve(found); } };
      listeners.add(look); look();
    }),
    end: () => { input.end(); return done; },
  };
}

module.exports = { makeHome, put, snapshot, rpgGame, nikkeGame, client };
