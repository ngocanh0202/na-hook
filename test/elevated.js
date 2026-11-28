"use strict";
// Task 3: Frida error diagnostics (describeFridaError) + injectable translation
// injection (FridaCtrl.injectData). Uses a fake FridaCtrl session (no real frida).
// Run: node test/elevated.js
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

const { FridaCtrl, describeFridaError } = require("../src/frida-ctrl");

// ---- describeFridaError (pure Windows error mapping) ---------------------
ok(typeof describeFridaError === "function", "describeFridaError: exported from src/frida-ctrl");

(async () => {
  const e740 = describeFridaError(Object.assign(new Error("Cannot attach to pid 1234: access denied"), { code: 740 }), { operation: "attach", target: "My Game.exe" });
  ok(e740 instanceof Error, "describeFridaError: returns an error");
  ok(e740.elevated === true, "describeFridaError: error 740 -> reports elevation required and offers elevated:true");
  ok(/elevation required/i.test(e740.message), "describeFridaError: error 740 -> message reports elevation required");
  ok(/elevated:\s*true/.test(e740.message), "describeFridaError: error 740 -> message offers elevated:true");
  ok(e740.code === 740, "describeFridaError: error 740 -> windows error code kept");
  ok(e740.operation === "attach", "describeFridaError: error context operation recorded");

  const e740hex = describeFridaError(new Error("spawn failed: 0x2E4"), { operation: "spawn", exe: "My Game.exe" });
  ok(e740hex.elevated === true, "describeFridaError: hex windows error 0x2E4 -> elevation required");
  ok(/0x2E4/i.test(e740hex.message), "describeFridaError: error 740 -> hex code surfaced in message");

  const e5 = describeFridaError(Object.assign(new Error("Access is denied"), { code: 5 }), { operation: "inject", target: "4242" });
  ok(/access denied/i.test(e5.message), "describeFridaError: error 5 -> reports access denied");
  ok(/likely causes/i.test(e5.message), "describeFridaError: error 5 -> lists likely causes");
  ok(!/elevation required/i.test(e5.message), "describeFridaError: error 5 -> does not state elevation as fact");
  ok(e5.elevated !== true, "describeFridaError: error 5 -> elevated is not asserted");

  const e5dec = describeFridaError(new Error("OpenProcessToken denied: error 5"), { operation: "attach", target: "My Game.exe" });
  ok(/access denied/i.test(e5dec.message), "describeFridaError: decimal error 5 (from message) -> access denied");

  const eg = describeFridaError(new Error("Cannot spawn: no such file"), { operation: "spawn", exe: "My Game.exe" });
  ok(/Cannot spawn: no such file/.test(eg.message), "describeFridaError: generic errors keep the concise message");
  ok(eg.code == null, "describeFridaError: generic errors carry no windows code");
  ok(eg.operation === "spawn" && eg.target === "My Game.exe", "describeFridaError: context (operation/target) recorded");

  // ---- FridaCtrl.injectData against a fake session ------------------------
  const MAP = { metadata: { language: "vi" }, strings: [
    { key: "Start Game", value: "Bắt đầu trò chơi" },
    { key: "Options", value: "Tuỳ chọn" },
    { key: "Gold: $1", value: "Vàng: $' $& $$ $C$" },
    { key: "Empty", value: "" },
    { key: "Quit", value: "Quit game" },
    { key: "Score: %d", value: "Điểm: %d" },
  ] };

  function fakeSession() {
    const scripts = [];
    return { scripts, pid: 4242,
      async createScript(src) { const s = { src, handlers: [], unloaded: false, message: { connect: (h) => s.handlers.push(h) },
        async load() {}, async unload() { s.unloaded = true; }, emit(p) { s.handlers.forEach((h) => h({ type: "send", payload: p })); } };
        scripts.push(s); return s; },
      async detach() {} };
  }

  const fc = new FridaCtrl();
  ok(typeof fc.injectData === "function", "FridaCtrl.injectData: exists on the controller");
  fc.session = fakeSession();

  const n = await fc.injectData(MAP, "utf8");
  ok(n === 5, "injectData: valid map/encoding returns the existing usable count (6 entries, 1 empty -> 5)");
  ok(!!fc.scripts.inject, "injectData: script is loaded into the inject slot");
  ok(fc.session.scripts.length === 1, "injectData: loads exactly one script (inject slot)");
  ok(fc.injected.enc === "utf8", "injectData: controller records injection encoding");
  ok(/"Start Game":"Bắt đầu trò chơi"/.test(fc.session.scripts[0].src), "injectData: flat map embedded in script");

  const nEmpty = await fc.injectData({ strings: [{ key: "A", value: "B" }, { key: "C", value: "" }] }, "utf8");
  ok(nEmpty === 1, "injectData: empty values are excluded from the usable count");

  const n16 = await fc.injectData(MAP, "utf16");
  ok(n16 === 5 && fc.injected.enc === "utf16", "injectData: accepts utf16 encoding and records it");

  await fc.injectData(MAP, "utf8");
  ok(fc.injected.file === null, "injectData: file path is optional and never required");
  await fc.injectData(MAP, "utf8", "/tmp/opencode/translations.json");
  ok(fc.injected.file === "/tmp/opencode/translations.json", "injectData: file path recorded when given");

  let threw = false; try { await fc.injectData({ metadata: {} }, "utf8"); } catch (e) { threw = true; }
  ok(threw, "injectData: missing strings[] rejects");
  ok(fc.session.scripts.length === 5, "injectData: missing strings[] rejects before script load");

  threw = false; try { await fc.injectData(MAP, "latin1"); } catch (e) { threw = true; }
  ok(threw, "injectData: unknown encoding rejects");
  ok(fc.session.scripts.length === 5, "injectData: unknown encoding rejects before script load");

  // ---------------- Task 2: local helper protocol + operation allowlist ----------------
  const proto = require("../src/elevated-protocol");
  const helperMod = require("../src/elevated-helper");
  const { EventEmitter } = require("events");

  ok(proto && proto.ELEVATED_PROTOCOL_VERSION === 1, "elevated protocol: ELEVATED_PROTOCOL_VERSION is 1");
  ok(proto.ELEVATED_FRAME_LIMIT_BYTES === 128 * 1024 * 1024, "elevated protocol: ELEVATED_FRAME_LIMIT_BYTES is 128 MiB");
  ok(Array.isArray(proto.ALLOWED_OPERATIONS) && proto.ALLOWED_OPERATIONS.length > 2, "elevated protocol: ALLOWED_OPERATIONS exported");
  ok(typeof proto.encodeFrame === "function", "elevated protocol: encodeFrame exported");
  ok(proto.encodeFrame({ op: "ping" }) === '{"op":"ping"}\n', "elevated protocol: encodeFrame newline-delimits JSON");
  ok(proto.parseFrame('{"op":"ping"}\n').ok, "elevated protocol: parseFrame accepts newline-delimited JSON object");
  ok(!proto.parseFrame("{oops").ok, "elevated protocol: parseFrame rejects malformed JSON");
  ok(!proto.parseFrame(JSON.stringify([1])).ok, "elevated protocol: parseFrame rejects arrays");
  ok(!proto.parseFrame("42").ok, "elevated protocol: parseFrame rejects non-objects");
  ok(proto.tokenMatches("secret", "secret") && !proto.tokenMatches("secret", "wrong") && !proto.tokenMatches("secret", "sec"), "elevated protocol: token comparison handles mismatches");

  ok(proto.validateHandshake({ op: "handshake", version: 1, token: "secret" }, { token: "secret", version: 1 }).ok, "elevated protocol: valid handshake accepted");
  let rh = proto.validateHandshake({ op: "handshake", version: 2, token: "secret" }, { token: "secret", version: 1 });
  ok(!rh.ok && rh.error && rh.error.code === "BAD_VERSION", "elevated protocol: wrong version rejected (BAD_VERSION)");
  let rt = proto.validateHandshake({ op: "handshake", version: 1, token: "bad" }, { token: "secret", version: 1 });
  ok(!rt.ok && rt.error && rt.error.code === "BAD_TOKEN", "elevated protocol: wrong token rejected (BAD_TOKEN)");
  ok(!proto.validateHandshake({ op: "handshake", version: 1 }, { token: "secret", version: 1 }).ok, "elevated protocol: handshake requires token");

  ok(!proto.validateOperation({ op: "eval", code: "x" }).ok, "elevated protocol: unknown op rejected");
  ok(proto.validateOperation({ op: "resume" }).ok, "elevated protocol: resume allowed");
  ok(!proto.validateOperation({ op: "spawn" }).ok, "elevated protocol: spawn requires exe");
  ok(!proto.validateOperation({ op: "spawn", exe: "Game.exe", evil: true }).ok, "elevated protocol: unknown field rejected");
  ok(!proto.validateOperation({ op: "injectData", map: { metadata: {} } }).ok, "elevated protocol: injectData requires map.strings[]");
  ok(proto.ERROR_TARGET_NOT_ALLOWED === "TARGET_NOT_ALLOWED", "elevated protocol: TARGET_NOT_ALLOWED error code exported");
  ok(proto.validateOperation({ op: "spawn", exe: "Some Game.exe", args: [] }, { allowed: ["Some Game.exe"] }).ok, "elevated protocol: spawn exe within allowlist accepted");
  const deniedSpawn = proto.validateOperation({ op: "spawn", exe: "C:\\Windows\\System32\\cmd.exe", args: [] }, { allowed: ["Some Game.exe"] });
  ok(!deniedSpawn.ok && deniedSpawn.error && deniedSpawn.error.code === "TARGET_NOT_ALLOWED", "elevated protocol: spawn exe outside allowlist rejected");
  const deniedAttach = proto.validateOperation({ op: "attach", target: "Other Game.exe" }, { allowed: ["Some Game.exe"] });
  ok(!deniedAttach.ok && deniedAttach.error && deniedAttach.error.code === "TARGET_NOT_ALLOWED", "elevated protocol: attach target outside allowlist rejected");
  ok(!proto.validateOperation({ op: "spawn", exe: "Some Game.exe", args: [] }).ok, "elevated protocol: spawn rejected when no allowlist configured");

  function makeFakeController() {
    const calls = [];
    const c = {
      calls,
      async modules() { calls.push("modules"); return ["mod_a"]; },
      async resume() { calls.push("resume"); },
      async stop() { calls.push("stop"); },
      async attach(t) { calls.push(["attach", t]); return 77; },
    };
    return c;
  }
  function makeFakeNet() {
    const server = new EventEmitter();
    server.path = null;
    server.listen = (t, cb) => { server.path = t; server.emit("listening"); if (typeof cb === "function") cb(); return server; };
    server.closed = false;
    server.close = (cb) => { server.closed = true; server.emit("close"); if (typeof cb === "function") cb(); return server; };
    let handler = null;
    const net = { createServer: (h) => { handler = h; return server; } };
    return { net, server, handler: () => handler };
  }
  function makeFakeConn() {
    const conn = new EventEmitter();
    conn.writes = [];
    conn.destroyed = false;
    conn.write = (s) => { conn.writes.push(s); return true; };
    conn.end = () => { conn.emit("end"); };
    conn.destroy = () => { conn.destroyed = true; };
    return conn;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const fakeCtl = makeFakeController();
  const helper = new helperMod.ElevatedHelper({ controller: fakeCtl, net: { createServer: () => null }, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION });
  ok(helper instanceof helperMod.ElevatedHelper, "ElevatedHelper: exported from src/elevated-helper");
  let dh = await helper.dispatch({ op: "handshake", version: proto.ELEVATED_PROTOCOL_VERSION, token: "bad" });
  ok(dh.ok === false && dh.error && dh.error.code === "BAD_TOKEN", "ElevatedHelper: dispatch rejects wrong token");
  ok(fakeCtl.calls.length === 0, "ElevatedHelper: wrong token never reaches controller");
  dh = await helper.dispatch({ op: "handshake", version: 99, token: "secret" });
  ok(dh.ok === false && dh.error && dh.error.code === "BAD_VERSION", "ElevatedHelper: dispatch rejects wrong version");
  dh = await helper.dispatch({ op: "handshake", version: proto.ELEVATED_PROTOCOL_VERSION, token: "secret" });
  ok(dh.ok === true, "ElevatedHelper: dispatch accepts valid handshake (version/token)");
  dh = await helper.dispatch({ op: "bogus" });
  ok(dh.ok === false && dh.error && dh.error.code === "UNKNOWN_OP", "ElevatedHelper: dispatch rejects unknown op");
  ok(fakeCtl.calls.length === 0, "ElevatedHelper: unknown op cannot invoke controller methods");
  dh = await helper.dispatch({ op: "modules" });
  ok(dh.ok === true && JSON.stringify(dh.result) === JSON.stringify(["mod_a"]), "ElevatedHelper: dispatch calls controller for allowed op");
  ok(JSON.stringify(fakeCtl.calls[0]) === JSON.stringify("modules"), "ElevatedHelper: controller invoked for allowed op");
  dh = await helper.dispatch({ op: "spawn", exe: "Game.exe", evil: true });
  ok(dh.ok === false, "ElevatedHelper: invalid op params rejected");
  fakeCtl.modules = async () => { const e = new Error("spawn failed: 0x2E4"); e.code = 740; throw e; };
  dh = await helper.dispatch({ op: "modules" });
  ok(dh.ok === false && dh.error && dh.error.code === 740, "ElevatedHelper: controller frida error mapped via describeFridaError");
  fakeCtl.modules = async () => { const e = new Error("elevation prompt failed"); e.code = 1223; throw e; };
  const dhUac = await helper.dispatch({ op: "modules" });
  ok(dhUac.ok === false && dhUac.error && dhUac.error.code === 1223, "ElevatedHelper: UAC denial surfaced distinctly (1223) in dispatch error");
  ok(/declined/i.test(String(dhUac.error && dhUac.error.message)), "ElevatedHelper: UAC denial error explains the denial");
  fakeCtl.modules = async () => { throw helperMod.createStartupTimeoutError({}, 30000); };
  const dhTimeout = await helper.dispatch({ op: "modules" });
  ok(dhTimeout.ok === false && dhTimeout.error && dhTimeout.error.code === "ELEVATED_STARTUP_TIMEOUT", "ElevatedHelper: startup timeout surfaced distinctly in dispatch error");

  const netA = makeFakeNet();
  const hServer = new helperMod.ElevatedHelper({ controller: makeFakeController(), net: netA.net, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION });
  await hServer.start();
  const connA = makeFakeConn(); netA.handler()(connA);
  connA.emit("data", JSON.stringify({ op: "handshake", version: proto.ELEVATED_PROTOCOL_VERSION, token: "secret" }) + "\n");
  await sleep(20);
  ok(connA.writes.length === 1 && connA.writes[0] && JSON.parse(connA.writes[0]).ok === true, "ElevatedHelper: net server accepts valid handshake");
  ok(JSON.parse(connA.writes[0]).result.accepted === true, "ElevatedHelper: handshake response accepted:true");
  connA.emit("data", JSON.stringify({ op: "modules" }) + "\n");
  await sleep(20);
  ok(connA.writes.length === 2 && connA.writes[1] && JSON.parse(connA.writes[1]).ok === true, "ElevatedHelper: net server dispatches allowed op");
  ok(connA.writes[1] && JSON.parse(connA.writes[1]).result[0] === "mod_a", "ElevatedHelper: allowed op returns controller result");
  connA.emit("data", "not-json\n");
  await sleep(20);
  ok(connA.writes.length === 3 && connA.writes[2] && JSON.parse(connA.writes[2]).ok === false && JSON.parse(connA.writes[2]).error && JSON.parse(connA.writes[2]).error.code === "MALFORMED_FRAME", "ElevatedHelper: malformed frame rejected with MALFORMED_FRAME");
  await hServer.stop();

  const netB = makeFakeNet();
  const hBad = new helperMod.ElevatedHelper({ controller: makeFakeController(), net: netB.net, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION });
  await hBad.start();
  const connB = makeFakeConn(); netB.handler()(connB);
  connB.emit("data", JSON.stringify({ op: "handshake", version: 99, token: "secret" }) + "\n");
  await sleep(20);
  ok(connB.writes.length === 1 && connB.writes[0] && JSON.parse(connB.writes[0]).ok === false && JSON.parse(connB.writes[0]).error && JSON.parse(connB.writes[0]).error.code === "BAD_VERSION", "ElevatedHelper: wrong version over net rejected");
  await hBad.stop();

  const netC = makeFakeNet();
  const hBig = new helperMod.ElevatedHelper({ controller: makeFakeController(), net: netC.net, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION, frameLimit: 64 });
  await hBig.start();
  const connC = makeFakeConn(); netC.handler()(connC);
  connC.emit("data", JSON.stringify({ op: "handshake", version: 1, token: "secret", pad: "x".repeat(200) }) + "\n");
  await sleep(20);
  ok(connC.writes.length === 1 && connC.writes[0] && JSON.parse(connC.writes[0]).ok === false && JSON.parse(connC.writes[0]).error && JSON.parse(connC.writes[0]).error.code === "FRAME_TOO_LARGE", "ElevatedHelper: oversized frame rejected with FRAME_TOO_LARGE");
  ok(connC.destroyed === true, "ElevatedHelper: oversized frame closes the client");
  await hBig.stop();

  const netD = makeFakeNet();
  const hSc = new helperMod.ElevatedHelper({ controller: makeFakeController(), net: netD.net, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION });
  await hSc.start();
  const hs1 = makeFakeConn(); netD.handler()(hs1); hs1.emit("data", JSON.stringify({ op: "handshake", version: 1, token: "secret" }) + "\n"); hs1.emit("end"); await sleep(20);
  ok(hs1.writes.length === 1 && JSON.parse(hs1.writes[0]).ok === true, "ElevatedHelper: first client handshake ok over net");
  const hs2 = makeFakeConn(); netD.handler()(hs2); hs2.emit("data", JSON.stringify({ op: "handshake", version: 1, token: "secret" }) + "\n"); hs2.emit("end"); await sleep(20);
  ok(hs2.writes.length === 1 && hs2.writes[0] && JSON.parse(hs2.writes[0]).ok === false, "ElevatedHelper: second client rejected");
  ok(hs2.destroyed === true, "ElevatedHelper: second client connection closed");
  ok(hs1.writes.length === 1, "ElevatedHelper: first client unaffected by second client rejection");
  await hSc.stop();

  // ---- Client disconnect: single-client state released + server closes (helper can exit) ----
  const netE = makeFakeNet();
  const hE = new helperMod.ElevatedHelper({ controller: makeFakeController(), net: netE.net, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION });
  await hE.start();
  const connE = makeFakeConn(); netE.handler()(connE);
  connE.emit("data", JSON.stringify({ op: "handshake", version: proto.ELEVATED_PROTOCOL_VERSION, token: "secret" }) + "\n");
  await sleep(20);
  ok(connE.writes.length === 1 && JSON.parse(connE.writes[0]).ok === true, "ElevatedHelper: disconnect lifecycle: first client handshake ok");
  ok(hE._client === connE, "ElevatedHelper: accepted client is tracked");
  connE.emit("close");
  await sleep(20);
  ok(hE._client === null, "ElevatedHelper: single-client state released on disconnect");
  ok(hE._authed === false, "ElevatedHelper: auth state released on disconnect");
  ok(netE.server.closed === true, "ElevatedHelper: server closed after client disconnect (helper can clean up/exit)");
  const connF = makeFakeConn(); netE.handler()(connF);
  connF.emit("data", JSON.stringify({ op: "handshake", version: proto.ELEVATED_PROTOCOL_VERSION, token: "secret" }) + "\n");
  await sleep(20);
  ok(connF.writes.length === 1 && JSON.parse(connF.writes[0]).ok === true, "ElevatedHelper: a new client can handshake after the previous one disconnected");
  await hE.stop();

  const hAttach = new helperMod.ElevatedHelper({ controller: fakeCtl, net: { createServer: () => null }, token: "secret", version: proto.ELEVATED_PROTOCOL_VERSION, allowed: ["Some Game.exe"] });
  await hAttach.dispatch({ op: "handshake", version: proto.ELEVATED_PROTOCOL_VERSION, token: "secret" });
  const dAllowed = await hAttach.dispatch({ op: "attach", target: "Some Game.exe" });
  ok(dAllowed.ok === true, "ElevatedHelper: attach target within allowlist accepted");
  const callsBeforeDenied = fakeCtl.calls.length;
  const dDenied = await hAttach.dispatch({ op: "attach", target: "C:\\Windows\\System32\\cmd.exe" });
  ok(dDenied.ok === false && dDenied.error && dDenied.error.code === "TARGET_NOT_ALLOWED", "ElevatedHelper: attach target outside allowlist rejected");
  ok(fakeCtl.calls.length === callsBeforeDenied, "ElevatedHelper: rejected target never reaches the controller");

  // ---------------- Task 2: UAC launch command + denial/timeout diagnostics ----------------
  ok(typeof helperMod.buildElevatedLaunchCommand === "function", "elevated helper: buildElevatedLaunchCommand exported");
  ok(typeof helperMod.startElevatedProcess === "function", "elevated helper: startElevatedProcess exported");
  ok(typeof helperMod.isUacDenial === "function", "elevated helper: isUacDenial exported");
  ok(typeof helperMod.encodePsCommand === "function" && typeof helperMod.decodePsCommand === "function", "elevated helper: ps encode/decode exported");
  let buildErr = null;
  try { helperMod.buildElevatedLaunchCommand({ helperPath: "/tmp/opencode/na-hook-helper.js", configPath: "/tmp/opencode/helper-config.json" }); } catch (e) { buildErr = e; }
  ok(buildErr && /windows/i.test(buildErr.message), "UAC launcher: non-Windows platform refused");
  let launch = null;
  try { launch = helperMod.buildElevatedLaunchCommand({ helperPath: "/tmp/opencode/na-hook-helper.js", configPath: "/tmp/opencode/helper-config.json", nodePath: "C:\\Program Files\\nodejs\\node.exe", platform: "win32" }); } catch (e) { ok(false, "UAC launcher: windows command built -> " + e.message); }
  if (launch) {
    ok(launch.file === "powershell.exe", "UAC launcher: powershell.exe selected");
    ok(Array.isArray(launch.args) && launch.args[0] === "-NoProfile" && launch.args[1] === "-NonInteractive" && launch.args[2] === "-EncodedCommand" && typeof launch.args[3] === "string", "UAC launcher: powershell -NoProfile -NonInteractive -EncodedCommand");
    const decoded = helperMod.decodePsCommand(launch.args[3]);
    ok(/Start-Process/.test(decoded) && /-Verb RunAs/.test(decoded), "UAC launcher: encoded command runs Start-Process -Verb RunAs");
    ok(decoded.indexOf("/tmp/opencode/na-hook-helper.js") >= 0, "UAC launcher: helper absolute path present");
    ok(decoded.indexOf("/tmp/opencode/helper-config.json") >= 0, "UAC launcher: config path present");
    ok(decoded.indexOf("C:\\Games\\Some Tracking Data\\game.exe") < 0, "UAC launcher: no target/tracking data interpolated into PowerShell source");
    ok(helperMod.encodePsCommand(decoded) === launch.args[3], "UAC launcher: ps encode/decode round trip");
  }
  const uacErr = helperMod.createUacDenialError({});
  ok(uacErr && uacErr.code === 1223, "UAC launcher: denial error carries code 1223");
  ok(helperMod.isUacDenial(uacErr), "UAC launcher: denial mapped for error 1223");
  const tErr = helperMod.createStartupTimeoutError({}, 30000);
  ok(tErr && tErr.code === "ELEVATED_STARTUP_TIMEOUT", "UAC launcher: startup timeout error distinct");
  ok(!helperMod.isUacDenial(tErr), "UAC launcher: startup timeout is not a UAC denial");

  function fakeChild() {
    const c = new EventEmitter();
    c.pid = 4242;
    c.killed = false;
    c.kill = () => { c.killed = true; return true; };
    return c;
  }
  let spErr = null;
  try { await helperMod.startElevatedProcess({ command: { file: "powershell.exe", args: ["-EncodedCommand", "x"] }, spawnFn: () => fakeChild(), timeoutMs: 20 }); } catch (e) { spErr = e; }
  ok(spErr && spErr.code === "ELEVATED_STARTUP_TIMEOUT", "UAC launcher: startup timeout error mapped");
  ok(!helperMod.isUacDenial(spErr), "UAC launcher: timeout error is not a UAC denial");
  const child2 = fakeChild();
  const p2 = helperMod.startElevatedProcess({ command: { file: "powershell.exe", args: [] }, spawnFn: () => child2, timeoutMs: 3000 });
  setTimeout(() => { child2.emit("exit", 1223, null); }, 5);
  const outcome = await p2;
  ok(outcome && outcome.code === 1223, "UAC launcher: helper exit code 1223 (denial) surfaced");

  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("  FAIL " + (e.stack || e)); process.exit(1); });
