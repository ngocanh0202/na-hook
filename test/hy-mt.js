"use strict";
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

// Fake OpenAI-compatible server. handler(req, body) -> {status?, body (object|string), delay?, hang?}
function fakeServer({ models = [], chat } = {}) {
  const requests = [];
  let active = 0, maxActive = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", async () => {
      if (req.url === "/v1/models") {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ object: "list", data: models.map(id => ({ id })) }));
      }
      if (req.url === "/v1/chat/completions") {
        const body = JSON.parse(raw);
        requests.push(body);
        active++; maxActive = Math.max(maxActive, active);
        const out = chat ? await chat(body) : { body: { choices: [{ message: { content: "ok" } }] } };
        if (out.hang) return;
        if (out.delay) await new Promise(r => setTimeout(r, out.delay));
        active--;
        res.statusCode = out.status || 200;
        return res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body));
      }
      res.statusCode = 404; res.end("not found");
    });
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    resolve({ server, port, url: "http://127.0.0.1:" + port + "/v1", requests, get maxActive() { return maxActive; },
      close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) });
  }));
}
function unusedPort() {
  return new Promise(resolve => { const s = http.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
const reply = content => ({ body: { choices: [{ message: { content } }], usage: { completion_tokens: 4 } } });

module.exports = { fakeServer, unusedPort, reply };
if (require.main !== module) return;

const hy = require("../src/translation/hy-mt");
const HY = "hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M";

(async () => {
  delete process.env.NA_HOOK_MT_URL;
  delete process.env.NA_HOOK_MT_MODEL;
  const a = await fakeServer({ models: ["other", HY] });
  const q = await fakeServer({ models: ["qwen"] });
  const b = await fakeServer({ models: ["hy-mt3"] });
  try {
    let server = await hy.resolveServer({ url: a.url });
    assert.equal(server.model, HY);
    assert.equal(server.url, a.url);
    server = await hy.resolveServer({ ports: [q.port, b.port] });
    assert.equal(server.url, b.url);
    assert.equal(server.model, "hy-mt3");
    await assert.rejects(hy.resolveServer({ url: "http://10.0.0.5:8080/v1" }), /must point to this machine/);
    await assert.rejects(hy.resolveServer({ ports: [await unusedPort()] }), /No Hy-MT server found[\s\S]*mt setup/);
    await assert.rejects(hy.resolveServer({ ports: [q.port] }), /qwen[\s\S]*NA_HOOK_MT_MODEL/);
    process.env.NA_HOOK_MT_URL = b.url;
    assert.equal((await hy.resolveServer()).url, b.url);
    delete process.env.NA_HOOK_MT_URL;

    const withTerms = hy.buildPrompt({ text: "Hi ⟦1⟧", terms: [{ term: "Shogun", translation: "Tướng quân" }], markers: true });
    assert.ok(withTerms.startsWith("Reference the following translations:\nShogun translates to Tướng quân\n\n"), withTerms);
    assert.ok(withTerms.includes("You must retain the exact same number of delimiters"));
    assert.ok(withTerms.endsWith("\n\nHi ⟦1⟧"));
    assert.equal(hy.buildPrompt({ text: "Hi" }),
      "Translate the following text into Vietnamese. Note that you should only output the translated result without any additional explanation:\n\nHi");

    assert.equal(hy.cleanOutput("\"Xin chào\"", "Hi"), "Xin chào");
    assert.equal(hy.cleanOutput("\"Xin chào\"", "\"Hi\""), "\"Xin chào\"");
    assert.equal(hy.cleanOutput("```\nXin chào\n```", "Hi"), "Xin chào");
    assert.equal(hy.cleanOutput("Translation: Xin chào", "Hi"), "Xin chào");
    assert.equal(hy.cleanOutput("  Xin chào \n", "Hi"), "Xin chào");
    assert.equal(hy.cleanOutput('"Có" hoặc "Không"', 'Choose ⟦1⟧ "Yes" or "No"'), '"Có" hoặc "Không"');
  } finally { await a.close(); await q.close(); await b.close(); }

  const mapping = { Hi: reply("\"Xin chào\""), A: reply("Một"), Boom: { status: 500, body: "server exploded" },
    Html: { body: "<html>nope</html>" }, Slow: { hang: true }, Empty: { body: { choices: [] } } };
  const t = await fakeServer({ models: [HY], chat: body => {
    const text = body.messages[0].content.split("\n\n").pop();
    return mapping[text] || reply(text.toUpperCase());
  } });
  try {
    const server = { url: t.url, model: HY };
    assert.equal(await hy.translateText(server, { text: "Hi" }), "Xin chào");
    assert.deepEqual(t.requests[0], { model: HY, messages: [{ role: "user", content: hy.buildPrompt({ text: "Hi" }) }],
      temperature: 0.7, top_p: 0.6, top_k: 20, repetition_penalty: 1.05, stream: false, max_tokens: 72 });
    assert.equal((await (async () => { await hy.translateText(server, { text: "x".repeat(400) }); return t.requests.at(-1).max_tokens; })()), 1024);
    await assert.rejects(hy.translateText(server, { text: "Boom" }), /500/);
    await assert.rejects(hy.translateText(server, { text: "Html" }), /not JSON/);
    await assert.rejects(hy.translateText(server, { text: "Empty" }), /no translation/i);
    await assert.rejects(hy.translateText(server, { text: "Slow" }, { timeoutMs: 200 }), /timed out/);

    const translate = hy.provider(server);
    const out = await translate([{ text: "A" }, { text: "Boom" }, { text: "Hi ⟦1⟧", terms: [] }]);
    assert.deepEqual(out[0], { value: "Một" });
    assert.match(out[1].error, /500/);
    assert.deepEqual(out[2], { value: "HI ⟦1⟧" });
    assert.ok(t.requests.at(-1).messages[0].content.includes("exact same number of delimiters"));
    assert.equal(t.maxActive <= 2, true); // the hung "Slow" request may still count as active
  } finally { await t.close(); }

  // Review fix: a server that stops answering aborts the batch instead of waiting 120 s per row.
  const hang = await fakeServer({ models: [HY], chat: body => body.messages[0].content.endsWith("Slow") ? { hang: true } : reply("v") });
  try {
    const started = Date.now();
    await assert.rejects(hy.provider({ url: hang.url, model: HY }, { timeoutMs: 200 })([{ text: "A" }, { text: "Slow" }, { text: "B" }, { text: "C" }]),
      /stopped answering/);
    assert.ok(Date.now() - started < 2000);
    assert.equal(hang.requests.length, 2, "nothing sent after the timeout");
  } finally { await hang.close(); }
  const refused = hy.provider({ url: "http://127.0.0.1:" + (await unusedPort()) + "/v1", model: HY });
  await assert.rejects(refused([{ text: "A" }, { text: "B" }]), /stopped answering/);

  const lazy = hy.provider();
  process.env.NA_HOOK_MT_URL = "http://127.0.0.1:" + (await unusedPort()) + "/v1";
  await assert.rejects(lazy([{ text: "A" }]), /No Hy-MT server found/);
  delete process.env.NA_HOOK_MT_URL;

  // Sequential: one request at a time.
  const seq = await fakeServer({ models: [HY], chat: () => ({ ...reply("v"), delay: 30 }) });
  try {
    await hy.provider({ url: seq.url, model: HY })([{ text: "1" }, { text: "2" }, { text: "3" }]);
    assert.equal(seq.maxActive, 1);
  } finally { await seq.close(); }

  // Check mode.
  const { check } = require("../src/translation/machine-translation");
  const good = await fakeServer({ models: [HY], chat: body => reply(body.messages[0].content.split("\n\n").pop().toUpperCase()) });
  try {
    process.env.NA_HOOK_MT_URL = good.url;
    // A local server can answer within the same millisecond: speed must not depend on Date.now resolution.
    const realNow = Date.now;
    Date.now = () => 1000;
    let report;
    try { report = await check(); } finally { Date.now = realNow; }
    assert.equal(report.ok, true, report.advice);
    assert.equal(report.mode, "check");
    assert.equal(report.url, good.url);
    assert.equal(report.model, HY);
    assert.equal(report.samples.length, 3);
    for (const sample of report.samples) { assert.equal(typeof sample.value, "string"); assert.equal(typeof sample.ms, "number"); }
    assert.ok(report.samples.some(x => x.source.includes("<b>") && x.value.includes("<b>") && x.value.includes("{0}")));
    assert.equal(typeof report.tokens_per_second, "number");
    assert.deepEqual([report.scanned, report.saved, report.drafts, report.errors], [3, 0, [], []]);
  } finally { delete process.env.NA_HOOK_MT_URL; await good.close(); }
  const broken = await fakeServer({ models: [HY], chat: () => reply("Mất hết ký hiệu") });
  try {
    process.env.NA_HOOK_MT_URL = broken.url;
    const report = await check();
    assert.equal(report.ok, false);
    assert.equal(report.errors.length, 1);
    assert.match(report.errors[0].error, /Protected tokens changed/);
  } finally { delete process.env.NA_HOOK_MT_URL; await broken.close(); }
  process.env.NA_HOOK_MT_URL = "http://127.0.0.1:" + (await unusedPort()) + "/v1";
  const missing = await check();
  delete process.env.NA_HOOK_MT_URL;
  assert.equal(missing.ok, false);
  assert.equal(missing.url, null);
  assert.match(missing.advice, /mt setup/);

  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.name === "node_modules" ? [] :
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const argos = walk(path.dirname(path.dirname(require.resolve("../src/translation/hy-mt")))).filter(file => /argos/i.test(fs.readFileSync(file, "latin1")));
  assert.deepEqual(argos, [], "no Argos left under src/");

  console.log("Hy-MT client: server resolution, prompts, cleaning, errors and sequential provider passed");
})().catch(err => { console.error(err); process.exitCode = 1; });
