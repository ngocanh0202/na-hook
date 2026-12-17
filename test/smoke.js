"use strict";
// Unit + smoke tests for na-hook. Run with:  npm test
const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");
const { isDeepStrictEqual } = require("util");
const { makePeImage, makeTruncatedPeImage } = require("./fixtures/pe-images");

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

// ---- autocomplete ----------------------------------------------------
const a = require("../src/cli/autocomplete");
ok(a.complete("/sc").join() === "/scan", "autocomplete: /sc -> /scan");
ok(a.complete("/h").includes("/hook") && a.complete("/h").includes("/help"), "autocomplete: /h -> hook + help");
ok(a.complete("/prof").join() === "/profile", "autocomplete: /prof -> /profile");
ok(a.complete("/hook l").join() === "/hook lua", "autocomplete: /hook l -> /hook lua (arg)");
ok(a.complete("/inventory").join() === "/inventory", "autocomplete: /inventory -> /inventory");
ok(a.complete("/inv").join() === "/inventory", "autocomplete: /inv -> /inventory");
ok(a.complete("/inventory --ref").join() === "/inventory --refresh", "autocomplete: /inventory --ref -> /inventory --refresh");
ok(a.hintFor("/") === "Tab = complete   /help = all commands", "hint: bare / shows menu hint");
ok(a.hintFor("/zzz") === "no matching command", "hint: no match");

// ---- pe --------------------------------------------------------------
const pe = require("../src/core/pe");
function makePe(bits) {
  const b = Buffer.alloc(0x200); b.write("MZ", 0);
  const lf = 0x80; b.writeUInt32LE(lf, 0x3C); b.write("PE\0\0", lf);
  const o = lf + 4; b.writeUInt16LE(bits === 64 ? 0x8664 : 0x14c, o);
  b.writeUInt16LE(2, o + 2); b.writeUInt16LE(240, o + 16);
  const op = o + 20; b.writeUInt16LE(bits === 64 ? 0x20b : 0x10b, op);
  b.writeUInt16LE(2, bits === 64 ? op + 0x5c : op + 0x2c);
  return b;
}
const tmppe = fs.mkdtempSync(path.join(os.tmpdir(), "nafr-pe-"));
fs.writeFileSync(path.join(tmppe, "a.exe"), makePe(64));
ok(pe.readPeInfo(path.join(tmppe, "a.exe")).bits === 64, "pe: detect x64");
fs.writeFileSync(path.join(tmppe, "b.exe"), makePe(32));
ok(pe.readPeInfo(path.join(tmppe, "b.exe")).bits === 32, "pe: detect x86");
const sfile = path.join(tmppe, "s.bin");
fs.writeFileSync(sfile, Buffer.concat([Buffer.from("HelloTimekeeper"), Buffer.alloc(3), Buffer.from("short")]));
ok(pe.fileStrings(sfile, 5).includes("HelloTimekeeper"), "pe: extract ascii string");

// ---- detect ----------------------------------------------------------
const det = require("../src/core/detect");
const gdir = fs.mkdtempSync(path.join(os.tmpdir(), "nafr-game-"));
fs.mkdirSync(path.join(gdir, "MonoBleedingEdge"));
fs.writeFileSync(path.join(gdir, "game.exe"), makePe(64));
fs.writeFileSync(path.join(gdir, "UnityPlayer.dll"), "x");
fs.writeFileSync(path.join(gdir, "lua53.dll"), "x");
const r = det.detect(gdir);
ok(r.engines.includes("Unity"), "detect: Unity engine");
ok(r.runtimes.includes("Lua"), "detect: Lua runtime");
ok(r.arch === 64, "detect: arch x64 from main exe");

// ---- CLI end-to-end (batch / piped) ----------------------------------
const cli = path.join(__dirname, "..", "bin", "na-hook.js");
let out = "";
try {
  out = execFileSync(process.execPath, [cli, "run", gdir], { input: "/info\n/files\n/quit\n", encoding: "utf8", timeout: 30000 });
} catch (e) { out = (e.stdout || "") + (e.stderr || ""); }
ok(/Engine\s*:\s*Unity/.test(out), "cli: /info reports Unity engine");
ok(/bye\./.test(out), "cli: clean exit (bye.)");

// ---- one-shot profile (for AI) ------------------------------------
let profOut = "";
try {
  profOut = execFileSync(process.execPath, [cli, "profile", gdir, "--json"], { encoding: "utf8", timeout: 30000 });
} catch (e) { profOut = (e.stdout || "") + (e.stderr || ""); }
let prof = null;
try { prof = JSON.parse(profOut); } catch (e) {}
ok(!!prof, "profile: one-shot --json emits valid JSON");
ok(!!prof && Array.isArray(prof.engines) && prof.engines.includes("Unity"), "profile: engines includes Unity");
ok(!!prof && Array.isArray(prof.advice) && prof.advice.length > 0, "profile: advice non-empty");

// ---- MCP server (stdio JSON-RPC) ------------------------------------
const { spawn: spawnProc } = require("child_process");
function mcpTest() {
  return new Promise((resolve) => {
    let done = false;
    const child = spawnProc(process.execPath, [path.join(__dirname, "..", "bin", "na-hook-mcp.js")], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    const queue = [], waiters = [];
    child.stdout.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        if (m.id != null) { const w = waiters.shift(); if (w) w(m); else queue.push(m); }
      }
    });
    const next = () => new Promise((res) => { if (queue.length) res(queue.shift()); else waiters.push(res); });
    const sendReq = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => { if (!done) { done = true; child.kill(); resolve(); } }, 20000); // watchdog
    (async () => {
      try {
        sendReq(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
        const init = await next();
        ok(init.result && init.result.serverInfo && init.result.serverInfo.name === "na-hook", "mcp: initialize returns serverInfo");
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
        sendReq(2, "tools/list", {});
        const tl = await next();
        const names = ((tl.result && tl.result.tools) || []).map((t) => t.name);
        ok(names.includes("game_profile") && names.includes("load_hook"), "mcp: tools/list exposes na-hook tools");
        sendReq(3, "tools/call", { name: "game_profile", arguments: { dir: gdir } });
        const tc = await next();
        const text = ((tc.result && tc.result.content) || []).map((c) => c.text).join("");
        ok(/Unity/.test(text), "mcp: game_profile reports Unity engine");
      } catch (e) { fail++; console.log("  FAIL mcp: " + e.message); }
      if (!done) { done = true; child.kill(); resolve(); }
    })();
  });
}

mcpTest().then(async () => {
  const file = path.join(tmppe, "metadata.dll");
  try {
    for (const bits of [32, 64]) {
      fs.writeFileSync(file, makePeImage(bits));
      const tables = pe.inspectPe?.(file);
      ok(tables?.header?.bits === bits && tables.header.subsystem === "Windows CUI", `pe: reads PE${bits} architecture and subsystem`);
      ok(tables?.imports?.status === "parsed" && isDeepStrictEqual(tables.imports.modules, [
        { name: "fixture_first.dll", symbols: [{ name: "fixture_open" }, { ordinal: 17 }] },
        { name: "fixture_second.dll", symbols: [{ name: "fixture_second" }] },
      ]), `pe: reads PE${bits} imports at the directory RVA, including ordinal and fallback lookup`);
      ok(tables?.exports?.status === "parsed" && tables.exports.dll === "fixture.dll"
        && isDeepStrictEqual(tables.exports.entries, [{ name: "fixture_export", ordinal: 7, forwarder: null }])
        && isDeepStrictEqual(tables.exports.noname, [8]), `pe: reads PE${bits} named and ordinal-only exports`);
      const [names, err] = await pe.getImports(file);
      ok(isDeepStrictEqual(names, ["fixture_first.dll", "fixture_second.dll"]) && err === null, `pe: getImports returns PE${bits} module names without an optional parser`);
    }

    fs.writeFileSync(file, makeTruncatedPeImage());
    const truncated = pe.inspectPe?.(file);
    ok(truncated?.imports?.status === "unavailable" && typeof truncated.imports.error === "string"
      && truncated?.exports?.status === "parsed", "pe: a truncated import directory preserves available exports");
  } finally {
    fs.unlinkSync(file);
  }
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
});
