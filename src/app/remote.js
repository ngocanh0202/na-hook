"use strict";
// The desktop app's side of remote projects: share a project of this computer, and use projects of other computers.
// Sharing and the editor run in worker processes; both end with the app.

const { AppError, describeError } = require("./errors");
const { openProject } = require("./projects");
const store = require("../remote/store");

const REFRESH = 5 * 60 * 1000;
const AFTER_SAVE = 10 * 1000;

/** Runs until the app stops it. Steps: { ready: {mode, port, code} }, then { clients: [names] }. */
async function shareTask({ root, mode, address }, { step }) {
  const share = await require("../remote/share").shareProject(openProject(root), { mode, address, onClients: clients => step({ clients }) });
  step({ ready: { mode: share.mode, port: share.port, code: share.code } });
  await share.ended;
  await share.close();
  throw new AppError("TUNNEL_LOST", "cloudflared stopped");
}

/** Steps: { url }, then { saved: true } after every save. */
async function editorTask({ id }, { step }) {
  const { openRemote, startRemoteEditor } = require("../remote/project"), remote = openRemote(id);
  await remote.client.connect();
  const { url } = await startRemoteEditor(remote, { onSaved: () => step({ saved: true }) });
  step({ url });
  await new Promise(() => {});
}

const tasks = {
  "share.run": shareTask,
  "share.install": async () => { await require("../remote/tunnel").installCloudflared(); return null; },
  "remotes.editor": editorTask,
};

const text = (value, name) => {
  if (typeof value !== "string" || !value.trim()) throw new AppError("BAD_REQUEST", name + " is required");
  return value;
};
const shown = ({ id, name, game, machine, who }) => ({ id, name, game, machine, who });

function remoteMethods({ refreshMs = REFRESH, afterSaveMs = AFTER_SAVE } = {}) {
  const shares = new Map();    // root -> { task, ready: Promise, state }
  const clients = new Map();   // remote id -> { key, client }
  const editors = new Map();   // remote id -> { task, url: Promise }
  const pending = new Map();   // remote id -> timer
  let timer = null;

  const { RemoteClient } = require("../remote/client");
  function clientOf(id) {
    const remote = store.remoteOf(text(id, "id")), key = JSON.stringify(remote);
    if (clients.get(id)?.key !== key) clients.set(id, { key, client: new RemoteClient(remote) });
    return clients.get(id).client;
  }
  function forget(id) {
    clients.delete(id);
    editors.get(id)?.task.cancel();
    editors.delete(id);
  }
  function watch(ctx) {
    if (timer) return;
    timer = setInterval(() => { try { for (const { id } of store.listRemotes()) ctx.emit("remote.changed", { id }); } catch { /* shown when the list is read */ } }, refreshMs);
    ctx.onClose(() => { clearInterval(timer); for (const wait of pending.values()) clearTimeout(wait); });
  }

  function start({ root, mode, address }, ctx) {
    if (shares.has(text(root, "root"))) throw new AppError("BAD_REQUEST", "already shared");
    const entry = { state: null };
    const tell = error => ctx.emit("share.changed", { root, share: entry.state, error: error ? describeError(error) : null });
    entry.ready = new Promise((resolve, reject) => {
      entry.task = ctx.run("share.run", { root, mode, address }, { onStep: ({ ready, clients: names }) => {
        if (ready) resolve(entry.state = { ...ready, clients: [] });
        else if (entry.state) { entry.state = { ...entry.state, clients: names }; tell(); }
      } });
      entry.task.promise.catch(error => {
        if (shares.get(root) === entry) shares.delete(root);
        const wasOn = Boolean(entry.state);
        entry.state = null;
        if (wasOn) tell(error.code === "CANCELLED" ? null : error); else reject(error);
      });
    });
    shares.set(root, entry);
    return entry.ready;
  }
  async function stop(root) {
    const entry = shares.get(text(root, "root"));
    if (!entry) return;
    entry.task.cancel();
    await entry.task.promise.catch(() => {});
  }

  return {
    async "share.options"({ root }) {
      const project = openProject(text(root, "root")), tunnel = require("../remote/tunnel"), kept = store.shareOf(project);
      return { mode: kept.mode, address: kept.address, port: await require("../remote/share").portOf(project), tunnel: Boolean(tunnel.findCloudflared()), download_page: tunnel.DOWNLOAD_PAGE };
    },
    "share.start": start,
    "share.stop": async ({ root }) => { await stop(root); return null; },
    /** Cuts everyone off; goes on sharing in the same way when it was on. */
    async "share.renew"({ root }, ctx) {
      const project = openProject(text(root, "root")), on = shares.has(root);
      await stop(root);
      await require("../remote/share").renewCode(project);
      const { mode, address } = store.shareOf(project);
      return on ? start({ root, mode, address }, ctx) : null;
    },
    "share.install": (params, ctx) => {
      if (!require("../remote/tunnel").canInstall()) throw new AppError("TUNNEL_NO_WINGET", "winget is not available");
      return ctx.run("share.install", {}, { finish: true }).promise;
    },

    "remotes.list"(params, ctx) { watch(ctx); return store.listRemotes().map(shown); },
    async "remotes.add"({ code, who }) { const remote = await store.addRemote(code, who); forget(remote.id); return shown(remote); },
    "remotes.rename"({ id, who }) { const remote = store.renameUser(text(id, "id"), text(who, "who")); forget(id); return shown(remote); },
    "remotes.remove"({ id }) { store.removeRemote(text(id, "id")); forget(id); return null; },
    "remotes.progress": ({ id }) => clientOf(id).call("progress"),
    "remotes.editor"({ id }, ctx) {
      store.remoteOf(text(id, "id"));
      if (!editors.has(id)) {
        const entry = {};
        entry.url = new Promise((resolve, reject) => {
          entry.task = ctx.run("remotes.editor", { id }, { onStep({ url, saved }) {
            if (url) resolve(url);
            if (saved && !pending.has(id)) pending.set(id, setTimeout(() => { pending.delete(id); ctx.emit("remote.changed", { id }); }, afterSaveMs));
          } });
          entry.task.promise.catch(error => { if (editors.get(id) === entry) editors.delete(id); reject(error); });
        });
        editors.set(id, entry);
      }
      return editors.get(id).url.then(url => ({ url }));
    },
  };
}

module.exports = { tasks, remoteMethods };
