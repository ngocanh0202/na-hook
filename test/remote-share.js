"use strict";
// Sharing a project: ways in, the remembered code and port, the tunnel, the lists on both computers, and the command line.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { makeHome, rpgGame, put } = require("./fixtures/app-home");
const { temp, home, clean } = makeHome("na-hook-remote-share-");
const { decodeCode, encodeCode } = require("../src/remote/code");
const { shareProject, lanAddresses, renewCode, portOf } = require("../src/remote/share");
const { startTunnel, findCloudflared, installCloudflared } = require("../src/remote/tunnel");
const store = require("../src/remote/store");
const { RemoteClient } = require("../src/remote/client");
const { initProject } = require("../src/core/project");
const { mergeSourceEntries } = require("../src/core/project-translation");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const code = expected => error => { assert.equal(error.code, expected, error.stack); return true; };
const bin = path.join(__dirname, "..", "bin", "na-hook.js");
const project = (() => { const root = path.join(temp, "GameX"); fs.mkdirSync(root); return initProject(root, rpgGame(path.join(temp, "game"))); })();
mergeSourceEntries(project, "data/Items.json", [{ locator: "1", value: "Hello" }]);
const loopback = { "Wi-Fi": [{ family: "IPv4", address: "127.0.0.1", internal: false }] };
const fake = [process.execPath, path.join(__dirname, "fixtures", "fake-cloudflared.js")];
const tunnel = { command: fake, configDir: path.join(temp, "no-config"), published: async () => true };

(async () => {
  await test("Wi-Fi addresses: real adapters first, no loopback or self-assigned ones", () => {
    const item = (address, internal = false) => ({ family: "IPv4", address, internal });
    assert.deepEqual(lanAddresses({ "vEthernet (WSL)": [item("172.20.0.1")], lo: [item("127.0.0.1", true)], Ethernet: [item("169.254.3.4")], "Wi-Fi": [{ family: "IPv6", address: "fe80::1", internal: false }, item("192.168.1.5")] }), ["192.168.1.5", "172.20.0.1"]);
  });

  await test("the code and the port stay the same until the code is renewed", async () => {
    await assert.rejects(shareProject(project, { mode: "wifi", interfaces: {} }), code("SHARE_NO_NETWORK"));
    await assert.rejects(shareProject(project, { mode: "address", address: "ngrok http 80" }), code("SHARE_ADDRESS"));
    const first = await shareProject(project, { mode: "wifi", interfaces: loopback });
    const remote = await store.addRemote(first.code, " Lan ");
    assert.deepEqual([remote.name, remote.who], ["GameX", "Lan"]);
    await first.close();
    const second = await shareProject(project, { mode: "wifi", interfaces: loopback });
    assert.equal(second.code, first.code);
    await second.close();
    await renewCode(project);
    const third = await shareProject(project, { mode: "address", address: "https://me.ngrok.app/x/" });
    assert.equal(third.port, first.port);
    assert.deepEqual(decodeCode(third.code).addresses, ["https://me.ngrok.app"]);
    await assert.rejects(new RemoteClient(remote).call("progress"), code("REMOTE_CODE"));
    // A new code for the same project renews the entry and keeps the name; a code that does not work changes nothing.
    const now = encodeCode({ ...decodeCode(third.code), addresses: ["http://127.0.0.1:" + third.port] });
    await store.addRemote(now);
    assert.deepEqual(store.listRemotes().map(item => item.who), ["Lan"]);
    const saved = fs.readFileSync(path.join(home, ".na-hook", "remotes.json"), "utf8");
    await assert.rejects(store.addRemote(encodeCode({ ...decodeCode(now), secret: Buffer.alloc(16).toString("base64url") })), code("REMOTE_CODE"));
    assert.equal(fs.readFileSync(path.join(home, ".na-hook", "remotes.json"), "utf8"), saved);
    assert.equal(store.renameUser(remote.id, "Mai").who, "Mai");
    await third.close();
    store.removeRemote(remote.id);
    assert.throws(() => store.remoteOf(remote.id), code("REMOTE_UNKNOWN"));
  });

  await test("Cloudflare: the address is used once it works; every failure leaves nothing running", async () => {
    process.env.FAKE_TUNNEL = "ok";
    const share = await shareProject(project, { mode: "cloudflare", tunnel });
    assert.deepEqual(decodeCode(share.code).addresses, ["https://two-words-here.trycloudflare.com"]);
    await share.close(); await share.ended;
    process.env.FAKE_TUNNEL = "fail";
    await assert.rejects(shareProject(project, { mode: "cloudflare", tunnel }), error => error.code === "TUNNEL_FAILED" && /no such host/.test(error.message));
    process.env.FAKE_TUNNEL = "silent";
    await assert.rejects(startTunnel(1, { ...tunnel, timeout: 300 }), code("TUNNEL_FAILED"));
    process.env.FAKE_TUNNEL = "ok";
    const asked = [];
    await assert.rejects(startTunnel(1, { ...tunnel, publishTimeout: 200, published: async name => { asked.push(name); return false; } }), code("TUNNEL_NOT_PUBLISHED"));
    assert(asked.length > 1 && asked[0] === "two-words-here.trycloudflare.com");
    const late = await startTunnel(1, { ...tunnel, publishTimeout: 2000, published: async () => asked.push("") > 5 });
    await late.close();
    process.env.FAKE_TUNNEL = "drop";
    await assert.rejects(startTunnel(1, { ...tunnel, publishTimeout: 8000, published: async () => false }), code("TUNNEL_FAILED"));
    const lost = await shareProject(project, { mode: "cloudflare", tunnel });
    await lost.ended; await lost.close();
    // Another program sits on the port: refused, until a new code picks another one.
    const port = await portOf(project), taken = require("node:net").createServer();
    await new Promise(resolve => taken.listen({ port, host: "0.0.0.0", exclusive: true }, resolve));
    await assert.rejects(shareProject(project, { mode: "wifi", interfaces: loopback }), code("SHARE_PORT"));
    await renewCode(project);
    assert.notEqual(await portOf(project), port);
    await new Promise(resolve => taken.close(resolve));
    put(path.join(temp, "config", "config.yml"));
    await assert.rejects(startTunnel(1, { command: fake, configDir: path.join(temp, "config") }), code("TUNNEL_CONFIG"));
    // The port is free again after all of this.
    await (await shareProject(project, { mode: "wifi", interfaces: loopback })).close();
  });

  await test("cloudflared is found in its install folder, and a failed install says why", async () => {
    const file = put(path.join(temp, "pf", "cloudflared", "cloudflared.exe"));
    assert.equal(findCloudflared({ PATH: "", ProgramFiles: path.join(temp, "pf") }, "win32"), file);
    assert.equal(findCloudflared({ PATH: "" }, "win32"), null);
    await assert.rejects(installCloudflared({ command: [process.execPath, "-e", "console.log('no luck');process.exit(3)"], find: () => null }), error => error.code === "TUNNEL_INSTALL" && /3: no luck/.test(error.message));
    assert.equal(await installCloudflared({ command: [process.execPath, "-e", ""], find: () => "x" }), "x");
  });

  await test("the command line shares, adds and lists", async () => {
    const run = (...args) => spawnSync(process.execPath, [bin, ...args], { cwd: temp, encoding: "utf8", timeout: 20000 });
    const child = spawn(process.execPath, [bin, "share", "--project", project.root], { cwd: temp });
    try {
      const text = await new Promise((resolve, reject) => {
        let all = ""; const timer = setTimeout(() => reject(new Error(all)), 20000);
        for (const stream of [child.stdout, child.stderr]) stream.on("data", part => { all += part; if (/nahook1-\S+\s[\s\S]*Ctrl\+C/.test(all)) { clearTimeout(timer); resolve(all); } });
      });
      const share = decodeCode(text.match(/nahook1-\S+/)[0]);
      const here = encodeCode({ ...share, addresses: [share.addresses[0].replace(/\/\/[^:]+/, "//127.0.0.1")] });
      const added = run("remote", "add", here, "--name", "Lan");
      assert.equal(added.status, 0, added.stderr);
      const list = run("remote", "list");
      assert.deepEqual(JSON.parse(list.stdout).remotes.map(item => [item.id, item.name, item.your_name]), [[share.id, "GameX", "Lan"]]);
      assert(!list.stdout.includes(share.secret));
      assert.equal(run("remote", "remove", share.id).status, 0);
      const bad = run("remote", "add", "abc");
      assert.deepEqual([bad.status, /^Mã kết nối không đúng dạng/.test(bad.stderr)], [1, true]);
    } finally { child.kill(); }
  });

  console.log("\n" + passed + " remote share tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { clean(); process.exit(); });
