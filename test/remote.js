"use strict";
// Remote projects: the connection code, the sealed messages, what the host accepts, and what happens when the network fails.
const assert = require("node:assert/strict");
const fs = require("node:fs"), http = require("node:http"), path = require("node:path");
const { makeHome, rpgGame } = require("./fixtures/app-home");
const { temp, clean } = makeHome("na-hook-remote-");
const { encodeCode, decodeCode } = require("../src/remote/code");
const wire = require("../src/remote/wire");
const { startShare } = require("../src/remote/server");
const { RemoteClient } = require("../src/remote/client");
const { initProject, withProjectLock } = require("../src/core/project");
const { mergeSourceEntries, readTranslations, applyProjectTranslations } = require("../src/core/project-translation");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const secret = Buffer.alloc(16, 7).toString("base64url"), other = Buffer.alloc(16, 8).toString("base64url");
const code = expected => error => { assert.equal(error.code, expected, error.stack); return true; };

const game = rpgGame(path.join(temp, "Trò chơi")), root = path.join(temp, "Dự án");
fs.mkdirSync(root);
const project = initProject(root, game);
const file = path.join(root, "translations.json");
mergeSourceEntries(project, "data/Items.json", [{ locator: "1", value: "Hello {name}" }, { locator: "2", value: "Good night" }, { locator: "3", value: "Bye" }]);
const rows = () => readTranslations(file).strings;
const edits = () => fs.readFileSync(path.join(root, "remote-edits.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));

/** Passes requests on; change(request, forward) decides what the client gets. */
async function between(port, change) {
  const seen = [];
  const send = body => new Promise((resolve, reject) => {
    const req = http.request({ port, host: "127.0.0.1", path: "/na-hook", method: "POST" }, res => {
      const parts = []; res.on("data", part => parts.push(part)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on("error", reject); req.end(body);
  });
  const server = http.createServer(async (req, res) => {
    const parts = []; for await (const part of req) parts.push(part);
    const body = Buffer.concat(parts); seen.push(body);
    const reply = await change({ body, count: seen.length, send, req });
    if (!reply) return req.socket.destroy();
    res.writeHead(reply.status, reply.status === 200 || !reply.headers?.["x-na-hook"] ? {} : { "X-Na-Hook": "1" }); res.end(reply.body);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { seen, send, address: "http://127.0.0.1:" + server.address().port, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }) };
}

(async () => {
  let names = [];
  const share = await startShare(project, { secret, onClients: list => { names = list; }, lockWait: 300 });
  const address = "http://127.0.0.1:" + share.port;
  const connect = (options = {}) => new RemoteClient({ secret, addresses: [address], who: "Máy của Lan", ...options });

  await test("the code survives chat programs and refuses anything else", () => {
    const share = { id: "0123456789abcdef", secret, addresses: ["http://192.168.1.5:5000", "https://a.example"] };
    const text = encodeCode(share);
    assert.deepEqual(decodeCode(text), share);
    assert.deepEqual(decodeCode(' "' + text.slice(0, 40) + "\r\n" + text.slice(40) + '" '), share);
    for (const bad of [undefined, "", "nahook1-", text.slice(0, -9), "nahook2-" + text.slice(8), encodeCode({ ...share, addresses: [] }), encodeCode({ ...share, addresses: ["file:///c:/x"] }), encodeCode({ ...share, secret: "AAAA" })]) {
      assert.throws(() => decodeCode(bad), code("REMOTE_CODE_INVALID"));
    }
  });

  await test("a client reads, translates and reviews; the host keeps a log", async () => {
    const client = connect();
    assert.deepEqual((await client.describe()).name, "Dự án");
    assert.deepEqual(names, []);   // a hello alone may be a recording
    const batch = await client.call("batch", { limit: 2 });
    assert.deepEqual(names, ["Máy của Lan"]);
    assert.deepEqual(batch.items.map(item => item.key), ["Hello {name}", "Good night"]);
    const [first, second] = batch.items;
    const saved = await client.call("apply", { revision: batch.revision, entries: [{ id: first.id, value: "Chào {name}" }, { id: second.id, value: "Ngủ ngon", review: { state: "approved", by: "Người khác" } }] });
    assert.equal(saved.applied, 2);
    assert.deepEqual(rows().map(row => row.value || ""), ["Chào {name}", "Ngủ ngon", ""]);
    assert.equal(rows()[1].review.by, "Máy của Lan");
    assert.equal((await client.call("progress")).translated, 2);
    assert.deepEqual(edits().map(edit => [edit.by, edit.from, edit.to]), [["Máy của Lan", "", "Chào {name}"], ["Máy của Lan", "", "Ngủ ngon"]]);
    const refused = await client.call("apply", { revision: saved.revision, entries: [{ id: first.id, value: "Mất thẻ" }] });
    assert.equal(refused.rejected.length, 1);
    assert.equal(edits().length, 2);
    assert.equal((await client.call("validate")).valid, true);
  });

  await test("two computers editing the same row: the second is told, nothing is overwritten", async () => {
    const [a, b] = [connect(), connect({ who: "B" })];
    const read = await a.call("batch", { only: "all" }), row = read.items[2];
    assert.equal((await a.call("apply", { revision: read.revision, entries: [{ id: row.id, expected_value: "", value: "Tạm biệt" }] })).applied, 1);
    const late = await b.call("apply", { revision: read.revision, entries: [{ id: row.id, expected_value: "", value: "Chào nhé" }] });
    assert.equal(late.conflicts[0].value, "Tạm biệt");
    applyProjectTranslations(project, { entries: [{ id: row.id, expected_value: "Tạm biệt", value: "Sửa tại chỗ" }] });
    assert.equal((await a.call("apply", { revision: read.revision, entries: [{ id: row.id, expected_value: "Tạm biệt", value: "x" }] })).conflicts.length, 1);
    assert.equal(rows()[2].value, "Sửa tại chỗ");
    assert.deepEqual(names, ["B", "Máy của Lan"]);
  });

  await test("only the listed operations and parameters exist, and no path leaves the host", async () => {
    const client = connect();
    for (const [op, params] of [["package", {}], ["constructor", {}], ["batch", { file: "C:/Windows/win.ini" }], ["apply", { file: "x.json", entries: [] }], ["progress", { root: "C:/" }], ["batch", []]]) {
      await assert.rejects(client.call(op, params), code("REMOTE_BAD_REQUEST"));
    }
    const answers = JSON.stringify([await client.describe(), await client.call("agents.read"), await client.call("batch", { only: "all" }), await client.call("guide.read"), await client.call("validate"), await client.call("progress")]);
    const folder = path.basename(temp);
    assert(!answers.includes(folder), answers);
    fs.renameSync(file, file + ".gone"); fs.mkdirSync(file);
    try { await assert.rejects(client.call("batch"), error => { assert(!error.message.includes(folder), error.message); return true; }); }
    finally { fs.rmdirSync(file); fs.renameSync(file + ".gone", file); }
  });

  await test("the guide can be read and saved, and a stale copy is refused", async () => {
    const client = connect(), guide = await client.call("guide.read");
    assert.equal(guide.path, undefined);
    const saved = await client.call("guide.write", { content: "# Hướng dẫn", expected_hash: guide.hash });
    await assert.rejects(client.call("guide.write", { content: "cũ", expected_hash: guide.hash }), error => error.code === "GUIDE_CONFLICT" && error.details.content === "# Hướng dẫn" && error.details.hash === saved.hash);
  });

  await test("a busy project is waited for, then reported", async () => {
    const client = connect(), [row] = (await client.call("batch", { only: "all" })).items;
    let release;
    let held = withProjectLock(root, () => new Promise(resolve => { release = resolve; }));
    setTimeout(release, 120);
    assert.equal((await client.call("apply", { entries: [{ id: row.id, expected_value: row.value, value: "Xin chào {name}" }] })).applied, 1);
    await held;
    held = withProjectLock(root, () => new Promise(resolve => { release = resolve; }));
    await assert.rejects(client.call("apply", { entries: [{ id: row.id, expected_value: "Xin chào {name}", value: "" }] }), code("PROJECT_LOCKED"));
    release(); await held;
  });

  await test("a wrong code, another program and nobody at all are told apart", async () => {
    await assert.rejects(connect({ secret: other }).call("progress"), code("REMOTE_CODE"));
    const web = await between(share.port, () => ({ status: 401, body: "login" }));
    await assert.rejects(connect({ addresses: [web.address] }).call("progress"), code("REMOTE_OFFLINE"));
    await web.close();
    await assert.rejects(connect({ addresses: [web.address] }).call("progress"), code("REMOTE_OFFLINE"));
    // One of several network adapters is enough.
    assert.equal((await connect({ addresses: [web.address, address] }).call("progress")).total, 3);
  });

  await test("a changed, repeated or swapped message is refused", async () => {
    let first;
    const relay = await between(share.port, async ({ body, count, send }) => { const reply = await send(body); if (count === 2) first = reply; return reply; });
    const client = connect({ addresses: [relay.address] });
    await client.call("progress");
    const [hello, call] = relay.seen;
    assert(!Buffer.concat(relay.seen).includes("progress"));
    assert.equal((await relay.send(call)).status, 401);
    for (const at of [0, 20, 30, 45, call.length - 1]) { const changed = Buffer.from(call); changed[at] ^= 1; assert.equal((await relay.send(changed)).status, 401); }
    assert.equal((await relay.send(Buffer.alloc(0))).status, 401);
    // A recorded hello opens a session nobody can use, and is no client.
    assert.equal((await relay.send(hello)).status, 200);
    await relay.close();
    const swap = await between(share.port, async ({ body, count, send }) => { const reply = await send(body); return count === 1 || count === 3 ? reply : first; });
    await assert.rejects(connect({ addresses: [swap.address] }).call("progress"), code("REMOTE_OFFLINE"));
    await swap.close();
  });

  await test("requests that are too large are stopped on both sides", async () => {
    const entries = [{ id: "x", value: "a".repeat(wire.MAX_REQUEST) }];
    await assert.rejects(connect().call("apply", { entries }), code("REMOTE_TOO_LARGE"));
    const status = await new Promise(resolve => {
      const req = http.request(address + "/na-hook", { method: "POST" }, res => { res.resume(); resolve(res.statusCode); });
      req.on("error", () => resolve("closed")); req.end(Buffer.alloc(wire.MAX_REQUEST + 1));
    });
    assert([401, "closed"].includes(status));
  });

  await test("a write whose reply was lost is not sent again; a read is", async () => {
    let lose = 0;
    const relay = await between(share.port, async ({ body, send }) => { const reply = await send(body); return lose-- > 0 ? null : reply; });
    const client = connect({ addresses: [relay.address] });
    const [row] = (await client.call("batch", { only: "all" })).items;
    lose = 1;
    const before = relay.seen.length;
    await assert.rejects(client.call("apply", { entries: [{ id: row.id, expected_value: row.value, value: "Đã lưu {name}" }] }), code("REMOTE_UNSURE"));
    assert.equal(relay.seen.length, before + 1);
    assert.equal(rows()[0].value, "Đã lưu {name}");
    await client.call("progress");
    lose = 1;
    assert.equal((await client.call("progress")).total, 3);
    await relay.close();
  });

  await test("sharing again with the same code goes on; a new code or the end of sharing cuts everyone off", async () => {
    const client = connect(), { port } = share;
    const [row] = (await client.call("batch", { only: "all" })).items;
    await share.close();
    await assert.rejects(client.call("apply", { entries: [{ id: row.id, expected_value: row.value, value: "" }] }), code("REMOTE_OFFLINE"));
    let again = await startShare(project, { secret, port });
    assert.equal((await client.call("apply", { entries: [{ id: row.id, expected_value: row.value, value: "Lại chào {name}" }] })).applied, 1);
    await assert.rejects(startShare(project, { secret, port }), code("SHARE_PORT"));
    // The host started again between two writes: refused as an unknown session, so it is safe to send again.
    await again.close(); again = await startShare(project, { secret, port });
    assert.equal((await client.call("apply", { entries: [{ id: row.id, expected_value: "Lại chào {name}", value: "Chào {name}" }] })).applied, 1);
    await again.close(); again = await startShare(project, { secret: other, port });
    await assert.rejects(client.call("progress"), code("REMOTE_CODE"));
    await again.close();
  });

  await test("a client that stays away is no longer shown", async () => {
    let time = 1000;
    const share = await startShare(project, { secret, now: () => time });
    await connect({ addresses: ["http://127.0.0.1:" + share.port], who: "A\u0000\n" + "x".repeat(200) }).call("progress");
    assert.equal(share.clients()[0].length, 60);
    time += 6 * 60 * 1000;
    assert.deepEqual(share.clients(), []);
    await share.close();
  });

  console.log("\n" + passed + " remote tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { clean(); process.exit(); });
