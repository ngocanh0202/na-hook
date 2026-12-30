"use strict";
// Desktop app: sharing a project and using one of another computer, through the real app-server and its workers.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, rpgGame, client } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-app-remote-");
const { remoteMethods } = require("../src/app/remote");
const { decodeCode, encodeCode } = require("../src/remote/code");
const { RemoteClient } = require("../src/remote/client");
const { initProject } = require("../src/core/project");
const { mergeSourceEntries } = require("../src/core/project-translation");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const code = expected => error => { assert.equal(error.code, expected, error.message); return true; };
const root = path.join(temp, "GameX");
fs.mkdirSync(root);
mergeSourceEntries(initProject(root, rpgGame(path.join(temp, "game"))), "a.json", [{ locator: "1", value: "Hello" }]);
const here = share => { const parts = decodeCode(share.code); return encodeCode({ ...parts, addresses: ["http://127.0.0.1:" + share.port] }); };

(async () => {
  const app = client({ methods: remoteMethods({ afterSaveMs: 50 }) });
  let share, id;

  await test("sharing starts with one code, refuses a bad request, and says who is connected", async () => {
    const options = await app.call("share.options", { root });
    assert.deepEqual([options.mode, options.address, options.port > 0], ["wifi", null, true]);
    await assert.rejects(app.call("share.start", { root, mode: "address", address: "x" }), code("SHARE_ADDRESS"));
    // Listens on this computer only, so that no firewall asks during a test.
    share = await app.call("share.start", { root, mode: "address", address: "https://me.example" });
    assert.deepEqual([share.port, share.clients], [options.port, []]);
    await assert.rejects(app.call("share.start", { root, mode: "wifi" }), code("BAD_REQUEST"));
    const remote = await app.call("remotes.add", { code: here(share), who: "Lan" });
    id = remote.id;
    assert.deepEqual(Object.keys(remote).sort(), ["game", "id", "machine", "name", "who"]);
    assert.equal((await app.call("remotes.progress", { id })).total, 1);
    const { data } = await app.event(message => message.event === "share.changed");
    assert.deepEqual([data.root, data.share.clients, data.error], [root, ["Lan"], null]);
  });

  await test("a save in the editor updates the progress on this computer", async () => {
    const [first, second] = await Promise.all([app.call("remotes.editor", { id }), app.call("remotes.editor", { id })]);
    assert.equal(first.url, second.url);
    const origin = first.url.slice(0, -1), data = await (await fetch(first.url + "translations?only=all")).json();
    const token = (await (await fetch(first.url)).text()).match(/[a-f0-9]{48}/)[0];
    const saved = await fetch(first.url + "translations", { method: "PATCH", headers: { "Content-Type": "application/json", Origin: origin, "X-Na-Hook-Token": token }, body: JSON.stringify({ revision: data.revision, entries: [{ id: data.items[0].id, expected_value: "", value: "Chào" }] }) });
    assert.equal((await saved.json()).applied, 1);
    await app.event(message => message.event === "remote.changed" && message.data.id === id);
    assert.equal((await app.call("remotes.progress", { id })).translated, 1);
  });

  await test("a new code cuts the old one off and renews the entry; stopping ends it for everyone", async () => {
    const renewed = await app.call("share.renew", { root });
    assert.notEqual(renewed.code, share.code);
    await assert.rejects(app.call("remotes.progress", { id }), code("REMOTE_CODE"));
    await app.call("remotes.add", { code: here(renewed) });
    assert.deepEqual((await app.call("remotes.list")).map(item => [item.id, item.who]), [[id, "Lan"]]);
    assert.equal((await app.call("remotes.progress", { id })).translated, 1);
    assert.equal((await app.call("remotes.rename", { id, who: "Mai" })).who, "Mai");
    await app.call("share.stop", { root });
    await assert.rejects(app.call("remotes.progress", { id }), code("REMOTE_OFFLINE"));
    await assert.rejects(app.call("remotes.editor", { id }), code("REMOTE_OFFLINE"));
    await app.call("remotes.remove", { id });
    await assert.rejects(app.call("remotes.progress", { id }), code("REMOTE_UNKNOWN"));
  });

  await test("closing the app ends the sharing", async () => {
    const last = await app.call("share.start", { root, mode: "address", address: "https://me.example" });
    const other = new RemoteClient(decodeCode(here(last)));
    assert.equal((await other.call("progress")).total, 1);
    await app.end();
    await assert.rejects(other.call("progress"), code("REMOTE_OFFLINE"));
  });

  console.log("\n" + passed + " remote app tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { clean(); process.exit(); });
