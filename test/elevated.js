"use strict";
// Task 3: Frida error diagnostics (describeFridaError) + injectable translation
// injection (FridaCtrl.injectData). Uses a fake FridaCtrl session (no real frida).
// Run: node test/elevated.js
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

const { FridaCtrl, describeFridaError } = require("../src/runtime/frida-ctrl");

// ---- describeFridaError (pure Windows error mapping) ---------------------
ok(typeof describeFridaError === "function", "describeFridaError: exported from src/runtime/frida-ctrl");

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
  const spawnError = describeFridaError(new Error("Unable to spawn executable at 'My Game.exe': 0x000002e4"), { operation: "spawn" });
  ok(spawnError.diagnostic.os_code === 740, "describeFridaError: Frida spawn message preserves Windows error 740");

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

  // issue #3: Frida agent injection refused / target terminated during injection -> actionable error
  const er = describeFridaError(new Error("Process with pid 17836 either refused to load frida-agent, or terminated during injection"), { operation: "inject", target: "17836" });
  ok(/refused/i.test(er.message) && /terminated/i.test(er.message), "describeFridaError: injection refused/terminated -> message names the failure");
  ok(/next step/i.test(er.message) || /retry/i.test(er.message), "describeFridaError: injection refused -> actionable next-step hint");
  ok(er.elevated !== true, "describeFridaError: injection-refused error is not flagged elevated");
  ok(er.operation === "inject" && er.target === "17836", "describeFridaError: injection-refused error keeps context");

  ok(e740hex.diagnostic?.code === "ELEVATION_REQUIRED" && e740hex.diagnostic.os_code === 740
    && e740hex.diagnostic.target.input === "My Game.exe", "diagnostic: confirmed elevation requirement retains executable target and OS code");
  ok(e5.diagnostic?.code === "ACCESS_DENIED" && e5.diagnostic.os_code === 5
    && e5.diagnostic.evidence.confidence === "uncertain", "diagnostic: access denied leaves the underlying cause uncertain");
  ok(er.diagnostic?.code === "RUNTIME_REFUSED" && er.diagnostic.os_code === null
    && er.diagnostic.evidence.confidence === "uncertain", "diagnostic: combined agent refusal or termination reports uncertainty without using the PID as an OS code");
  const exited = describeFridaError(new Error("Process 48 exited before attach"), { operation: "attach", target: 48 });
  ok(exited.diagnostic?.code === "PROCESS_EXITED" && exited.diagnostic.os_code === null
    && exited.diagnostic.target.pid === 48, "diagnostic: explicitly exited process is distinct from load refusal");

  async function observeError(promise) {
    try { await promise; return null; } catch (error) { return error; }
  }

  const missingPidCtrl = new FridaCtrl({ frida: { async attach(pid) { throw new Error(`Process with pid ${pid} not found`); } } });
  const missingPid = await observeError(missingPidCtrl.attach(5));
  ok(missingPid?.diagnostic?.code === "PROCESS_NOT_FOUND" && missingPid.diagnostic.os_code === null
    && missingPid.diagnostic.phase === "lookup", "diagnostic: PID 5 not found is not access denied");

  const spawnFailure = new FridaCtrl({ frida: { async spawn() { throw new Error("Windows error 740"); } } });
  const failedStart = await observeError(spawnFailure.spawn("Authorized App.exe"));
  ok(failedStart?.diagnostic?.phase === "spawn" && failedStart.diagnostic.operation === "spawn", "diagnostic: spawn failure carries operation and failing phase");

  if (process.platform === "win32") {
    let selected = null;
    const listed = [
      { name: "App Tool.exe", pid: 4242 },
      { name: "Another.exe", pid: 96 },
    ];
    const fakeLocal = {
      async enumerateProcesses() { return listed; },
      async attach(target) { selected = target; return { pid: 4242 }; },
    };
    let ctrl = new FridaCtrl({ frida: fakeLocal });
    ok(await ctrl.attach("APP TOOL") === 4242 && selected === 4242,
      "process selection: Windows literal name matches case-insensitively without .exe");
    ctrl = new FridaCtrl({ frida: fakeLocal });
    ok(await ctrl.attach("app tool.EXE") === 4242 && selected === 4242,
      "process selection: Windows literal name matches case-insensitively with .exe");

    selected = null;
    listed.push({ name: "APP TOOL.EXE", pid: 5151 });
    ctrl = new FridaCtrl({ frida: fakeLocal });
    const ambiguous = await observeError(ctrl.attach("App Tool"));
    ok(ambiguous?.diagnostic?.code === "PROCESS_AMBIGUOUS" && selected === null
      && ambiguous.diagnostic.evidence.candidates.map(match => match.pid).join(",") === "4242,5151",
    "process selection: ambiguity returns matching PIDs without attaching");

    ctrl = new FridaCtrl({ frida: {
      async enumerateProcesses() { throw Object.assign(new Error("Access is denied"), { code: 5 }); },
      async attach(target) { selected = target; return { pid: 4242 }; },
    } });
    const lookupDenied = await observeError(ctrl.attach("App Tool.exe"));
    ok(lookupDenied?.diagnostic?.code === "LOOKUP_DENIED" && lookupDenied.diagnostic.phase === "lookup"
      && lookupDenied.diagnostic.os_code === 5 && selected === null, "diagnostic: a denied lookup is distinct from a denied attach");

    ctrl = new FridaCtrl({ frida: {
      async enumerateProcesses() { return listed.slice(0, 1); },
      async attach() { throw new Error("Process exited after selection"); },
    } });
    const selectionExited = await observeError(ctrl.attach("App Tool"));
    ok(selectionExited?.diagnostic?.code === "PROCESS_EXITED" && selectionExited.diagnostic.phase === "attach"
      && selectionExited.diagnostic.target.input === "App Tool" && selectionExited.diagnostic.target.pid === 4242,
    "diagnostic: an attach error retains the selected PID and the user-supplied name");
  }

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
    const s = { scripts, pid: 4242, _detachHandlers: [],
      detached: { connect: (h) => { s._detachHandlers.push(h); } },
      emitDetached(reason) { s._detachHandlers.forEach((h) => h(reason || "process-terminated")); },
      async createScript(src) { const sc = { src, handlers: [], unloaded: false, message: { connect: (h) => sc.handlers.push(h) },
        async load() {}, async unload() { sc.unloaded = true; }, emit(p) { sc.handlers.forEach((h) => h({ type: "send", payload: p })); } };
        scripts.push(sc); return sc; },
      async detach() {} };
    return s;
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
  const proto = require("../src/runtime/elevated-protocol");
  const helperMod = require("../src/runtime/elevated-helper");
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
  {
    const m = { strings: [{ key: "A", value: "B" }] };
    const good = proto.validateOperation({ op: "injectData", map: m, font: { name: "Segoe UI", tmp: true } });
    ok(good.ok && good.params.font && good.params.font.name === "Segoe UI" && good.params.font.tmp === true, "elevated protocol: injectData accepts a well-formed font");
    ok(proto.validateOperation({ op: "injectData", map: m, font: null }).ok, "elevated protocol: injectData accepts font null");
    ok(proto.validateOperation({ op: "injectData", map: m }).ok, "elevated protocol: injectData font is optional");
    ok(!proto.validateOperation({ op: "injectData", map: m, font: 123 }).ok, "elevated protocol: injectData rejects non-object font");
    ok(!proto.validateOperation({ op: "injectData", map: m, font: { tmp: true } }).ok, "elevated protocol: injectData rejects font without name");
    ok(!proto.validateOperation({ op: "injectData", map: m, font: { name: "X", tmp: "yes" } }).ok, "elevated protocol: injectData rejects non-boolean font.tmp");
  }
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
  ok(helper instanceof helperMod.ElevatedHelper, "ElevatedHelper: exported from src/runtime/elevated-helper");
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
  try { helperMod.buildElevatedLaunchCommand({ helperPath: "/tmp/opencode/na-hook-helper.js", configPath: "/tmp/opencode/helper-config.json", platform: "linux" }); } catch (e) { buildErr = e; }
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

  // ---------------- Task 3: remote controller (ElevatedFridaCtrl) + broker lifecycle ----------------
  const elevatedMod = require("../src/runtime/elevated-ctrl");
  const netReal = require("net");
  const fsReal = require("fs");
  const pathReal = require("path");
  const osReal = require("os");
  ok(typeof elevatedMod.ElevatedFridaCtrl === "function", "ElevatedFridaCtrl: exported from src/runtime/elevated-ctrl");

  class FakeCtrl extends FridaCtrl {
    // Its own frida: super.stop() with the real one would kill whatever runs here as 4242 (in CI: npm itself).
    constructor() { super({ frida: { async kill() {} } }); this.calls = []; }
    async attach(t) { this.calls.push(["attach", t]); this.session = fakeSession(); this.pid = this.session.pid; this.target_name = t; this._spawned = false; return this.pid; }
    async spawn(exe, args = []) { this.calls.push(["spawn", exe, args]); this.session = fakeSession(); this.pid = this.session.pid; this.target_name = exe; this._spawned = true; return this.pid; }
    async resume() { this.calls.push(["resume"]); }
    async modules() { this.calls.push(["modules"]); if (!this.session) throw new Error("not attached."); return ["mod_a"]; }
    async detach() { this.calls.push(["detach"]); await super.detach(); }
    async stop() { this.calls.push(["stop"]); await super.stop(); }
  }

  let pairSeq = 0;
  const tmpRoots = [];
  function tmpDir(prefix) { const d = fsReal.mkdtempSync(pathReal.join(osReal.tmpdir(), prefix)); tmpRoots.push(d); return d; }
  function testPipe(name) { return process.platform === "win32" ? "\\\\.\\pipe\\" + name : pathReal.join(osReal.tmpdir(), name + ".sock"); }
  async function makePair(opts = {}) {
    pairSeq++;
    const pipe = testPipe("nahook-ectrl-" + process.pid + "-" + pairSeq);
    const token = "secret-" + pairSeq;
    const ctl = new FakeCtrl();
    const helper = new helperMod.ElevatedHelper({ controller: ctl, net: netReal, token, version: 1, pipe,
      allowed: opts.allowed || ["Some Game.exe"], gameRoot: opts.gameRoot, workDir: opts.workDir });
    await helper.start();
    const launches = [];
    const ctrl = new elevatedMod.ElevatedFridaCtrl({
      pipe, token, workDir: opts.workDir || tmpDir("nahook-ectrl-work-"), gameRoot: opts.gameRoot,
      startupTimeoutMs: opts.startupTimeoutMs || 5000,
      launcher: opts.launcher || (async (info) => { launches.push(info); }),
    });
    return { pipe, token, ctl, helper, ctrl, launches };
  }

  // -- explicit elevated start: attach reaches the helper with the initial-target lock --
  {
    const P = await makePair();
    ok(P.ctrl instanceof FridaCtrl, "ElevatedFridaCtrl: mirrors FridaCtrl (instanceof)");
    const pid = await P.ctrl.attach("Some Game.exe");
    ok(pid === 4242, "remote attach: returns the helper controller pid");
    ok(P.launches.length === 1, "remote attach: elevated helper launched exactly once");
    ok(P.launches[0] && P.launches[0].kind === "attach" && P.launches[0].target === "Some Game.exe", "remote attach: launcher received the initial target");
    ok(P.ctrl.pid === 4242 && P.ctrl._spawned === false && !!P.ctrl.session, "remote attach: session state refreshed from the response");
    ok(P.ctrl.target_name === "Some Game.exe", "remote attach: target name kept");
    ok(JSON.stringify(P.ctl.calls[0]) === JSON.stringify(["attach", "Some Game.exe"]), "remote attach: helper controller invoked with the target");
    const cfgPath = P.ctrl._configPath();
    ok(!fsReal.existsSync(cfgPath), "remote attach: session config deleted after connect");

    let busy = null; try { await P.ctrl.attach("Some Game.exe"); } catch (e) { busy = e; }
    ok(busy && /already active/i.test(busy.message), "remote attach: second start while active is rejected");

    await P.ctrl.resume();
    ok(P.ctl.calls.some((c) => c[0] === "resume"), "remote resume: dispatched to the helper controller");
    const mods = await P.ctrl.modules();
    ok(JSON.stringify(mods) === JSON.stringify(["mod_a"]), "remote modules: returns helper module list");

    const hk = await P.ctrl.loadHook("lua");
    ok(hk === "lua" && !!P.ctl.scripts.capture, "remote loadHook: capture script loaded on the helper");
    let badHook = null; try { await P.ctrl.loadHook("not a hook!"); } catch (e) { badHook = e; }
    ok(badHook && /invalid hook name/i.test(badHook.message), "remote loadHook: invalid hook name rejected before dispatch");

    // incremental Frida messages: helper script -> broker state, no full snapshot
    P.ctl.scripts.capture.emit({ type: "string", fn: "lua_tolstring", text: "Hello elevated" });
    await sleep(50);
    ok(P.ctrl.captures.some((c) => c[2] === "Hello elevated"), "remote events: captured string forwarded incrementally to the broker");
    ok(P.ctl.captures.some((c) => c[2] === "Hello elevated"), "remote events: helper controller keeps its own captures too");
    P.ctl.scripts.capture.emit({ type: "info", text: "hooked exports: x" });
    await sleep(50);
    ok(P.ctrl.events.some((e) => e[2] === "hooked exports: x"), "remote events: info events forwarded through the existing handler");

    const n = await P.ctrl.injectData(MAP, "utf8");
    ok(n === 5 && !!P.ctl.scripts.inject, "remote injectData: helper loaded the inject script and returned the count");
    ok(P.ctrl.injected && P.ctrl.injected.count === 5 && P.ctrl.injected.enc === "utf8", "remote injectData: broker injected state refreshed");

    // Task 6: font override crosses the elevated IPC
    {
      const seen = [];
      const origInject = P.ctl.injectData.bind(P.ctl);
      P.ctl.injectData = async (...a) => { seen.push(a); return origInject(...a); };
      await P.ctrl.injectData(MAP, "utf8", null, { name: "Segoe UI", tmp: true });
      ok(seen[0] && seen[0][3] && seen[0][3].name === "Segoe UI" && seen[0][3].tmp === true, "remote injectData: font spec reaches the helper controller");
      await P.ctrl.injectData(MAP, "utf8");
      ok(seen[1] && (seen[1][3] === null || seen[1][3] === undefined), "remote injectData: no font -> helper receives none (default unchanged)");
      let badFont = null; try { await P.ctrl.injectData(MAP, "utf8", null, { tmp: true }); } catch (e) { badFont = e; }
      ok(!!badFont, "remote injectData: malformed font rejected by the controller before sending");
      ok(seen.length === 2, "remote injectData: malformed font never reaches the helper");
      P.ctl.injectData = origInject;
    }
    P.ctl.scripts.inject.emit({ type: "miss", fn: "lua_tolstring", text: "Untranslated line" });
    await sleep(50);
    ok(P.ctrl.misses.some((m) => m[2] === "Untranslated line"), "remote events: untranslated misses forwarded to the broker");
    await P.ctrl.stopInject();
    ok(P.ctrl.injected === null && P.ctl.scripts.inject === null, "remote stopInject: injection unloaded on both sides");

    const trFile = pathReal.join(tmpDir("nahook-ectrl-map-"), "translations.json");
    fsReal.writeFileSync(trFile, JSON.stringify(MAP));
    const nFile = await P.ctrl.injectFromMap(trFile, "utf8");
    ok(nFile === 5 && P.ctrl.injected.file === trFile, "remote injectFromMap: normal side reads the file, helper receives data only");

    const denied = await P.helper.dispatch({ op: "attach", target: "C:\\Windows\\System32\\cmd.exe" });
    ok(denied.ok === false && denied.error.code === "TARGET_NOT_ALLOWED", "remote: target outside the initial allowlist is rejected by the helper");
    await P.ctrl.stop();
    ok(P.ctrl.session === null && P.ctrl._spawned === false, "remote stop: session state cleared");
    ok(P.ctrl.captures.some((c) => c[2] === "Hello elevated"), "remote stop: captures retained after the session ends");
    await P.ctrl.stop(); // idempotent
    ok(true, "remote stop: idempotent during shutdown");
    let dead = null; try { await P.ctrl.modules(); } catch (e) { dead = e; }
    ok(dead && /not attached/i.test(dead.message), "remote stop: later operations report not attached");
    await P.helper.stop();
  }

  // -- spawn: argument list + _spawned state --
  {
    const P = await makePair();
    const pid = await P.ctrl.spawn("Some Game.exe", ["-windowed"]);
    ok(pid === 4242 && P.ctrl._spawned === true, "remote spawn: spawned state set");
    const sp = P.ctl.calls.find((c) => c[0] === "spawn");
    ok(sp && sp[1] === "Some Game.exe" && JSON.stringify(sp[2]) === JSON.stringify(["-windowed"]), "remote spawn: exe + argument list forwarded");
    await P.ctrl.detach();
    ok(P.ctrl.session === null, "remote detach: session ended");
    await P.helper.stop();
  }

  // -- helper-side start failure: no stale broker or controller execution --
  {
    const P = await makePair();
    let startErr = null;
    try { await P.ctrl.attach("Other Game.exe"); } catch (e) { startErr = e; }
    ok(startErr && startErr.code === "TARGET_NOT_ALLOWED", "remote start failure: helper target policy is surfaced");
    ok(P.ctl.calls.length === 0, "remote start failure: rejected target never reaches the controller");
    ok(P.ctrl.session === null && P.ctrl._client === null, "remote start failure: broker closes instead of leaving stale session state");
    await P.ctrl.stop(); await P.helper.stop();

    const P2 = await makePair();
    startErr = null;
    try { await P2.ctrl.spawn("Other Game.exe", ["-different"]); } catch (e) { startErr = e; }
    ok(startErr && startErr.code === "TARGET_NOT_ALLOWED", "remote spawn failure: helper target policy is surfaced");
    ok(P2.ctrl.session === null && P2.ctrl._client === null, "remote spawn failure: broker closes instead of leaving stale session state");
    await P2.ctrl.stop(); await P2.helper.stop();
  }

  // -- concurrent starts: the startup window is already an active-session state --
  {
    let launches = 0;
    const P = await makePair({ launcher: async () => { launches++; await sleep(40); } });
    const first = P.ctrl.attach("Some Game.exe").then((pid) => ({ pid }), (error) => ({ error }));
    await sleep(5);
    let busy = null;
    try { await P.ctrl.attach("Some Game.exe"); } catch (e) { busy = e; }
    const firstResult = await first;
    ok(busy && /already active/i.test(busy.message), "remote concurrent start: second request rejected while the first is starting");
    ok(launches === 1, "remote concurrent start: rejected request does not launch another helper");
    ok(firstResult.pid === 4242 && !!P.ctrl.session, "remote concurrent start: rejection does not tear down the original start");
    await P.ctrl.stop();
    if (P.helper._client) P.helper._client.destroy();
    await P.helper.stop();
  }

  // -- unexpected target detach: final event + helper closes, broker retains state --
  {
    const P = await makePair();
    await P.ctrl.attach("Some Game.exe");
    const wd = P.ctrl.waitDetached();
    P.ctl.session.emitDetached("process-terminated");
    const reason = await wd;
    ok(/process-terminated/.test(String(reason)), "remote waitDetached: resolves with the helper detach reason");
    await sleep(50);
    ok(P.ctrl.session === null, "remote detach notification: session cleared");
    await P.helper.stop();
  }

  // -- broker disconnect: retained state, fresh session can start --
  {
    const P = await makePair();
    await P.ctrl.attach("Some Game.exe");
    P.ctl.scripts.capture ? null : await P.ctrl.loadHook("lua");
    P.ctl.scripts.capture.emit({ type: "string", fn: "lua_tolstring", text: "kept after disconnect" });
    await sleep(50);
    await P.ctrl.detach();
    ok(P.ctrl.captures.some((c) => c[2] === "kept after disconnect"), "broker disconnect: captures remain queryable");
    const P2 = await makePair();
    const pid2 = await P2.ctrl.attach("Some Game.exe");
    ok(pid2 === 4242 && P2.ctrl.captures.length === 0, "fresh session: a new helper starts with clean capture state");
    await P2.ctrl.stop(); await P.helper.stop(); await P2.helper.stop();
  }

  // -- UAC denial + startup timeout + bad token: actionable errors, no residue --
  {
    const P = await makePair({ launcher: async () => { throw helperMod.createUacDenialError({}); } });
    let e1 = null; try { await P.ctrl.attach("Some Game.exe"); } catch (e) { e1 = e; }
    ok(e1 && e1.code === 1223, "remote start: UAC denial surfaced as 1223");
    ok(P.ctrl.session === null, "remote start: UAC denial leaves no active session");
    ok(!fsReal.existsSync(P.ctrl._configPath()), "remote start: UAC denial cleans up the session config");
    await P.helper.stop();
  }
  {
    const pipe = testPipe("nahook-ectrl-dead-" + process.pid);
    const ctrl = new elevatedMod.ElevatedFridaCtrl({ pipe, token: "x", workDir: tmpDir("nahook-ectrl-timeout-"), startupTimeoutMs: 200, launcher: async () => {} });
    let e2 = null; try { await ctrl.attach("Some Game.exe"); } catch (e) { e2 = e; }
    ok(e2 && e2.code === "ELEVATED_STARTUP_TIMEOUT", "remote start: connect failure becomes a startup timeout");
    ok(ctrl.session === null, "remote start: timeout leaves no active session");
  }
  {
    const P = await makePair();
    P.ctrl.token = "wrong-token";
    let e3 = null; try { await P.ctrl.attach("Some Game.exe"); } catch (e) { e3 = e; }
    ok(e3 && /BAD_TOKEN|token/i.test(String(e3.code || "") + " " + e3.message), "remote start: wrong session token rejected at handshake");
    ok(P.ctrl.session === null, "remote start: bad token leaves no active session");
    await P.helper.stop();
  }

  // -- Unreal mount: path policy on BOTH sides --
  {
    const gameRoot = tmpDir("nahook-egame-");
    const paks = pathReal.join(gameRoot, "Game", "Content", "Paks");
    fsReal.mkdirSync(paks, { recursive: true });
    const workDir = tmpDir("nahook-ework-");
    const realPak = pathReal.join(workDir, "zz_na-hook_P.pak");
    fsReal.writeFileSync(realPak, "PAK");
    const P = await makePair({ gameRoot, workDir });
    await P.ctrl.spawn("Some Game.exe", []);
    let outside = null;
    try { await P.ctrl.mountUnreal(pathReal.join(osReal.tmpdir(), "elsewhere"), [{ name: "zz_na-hook_P.pak", real: realPak }]); } catch (e) { outside = e; }
    ok(outside && /paks/i.test(outside.message), "remote mount: paks dir outside the game root rejected locally");
    let badReal = null;
    try { await P.ctrl.mountUnreal(paks, [{ name: "zz_na-hook_P.pak", real: pathReal.join(gameRoot, "in-game.pak") }]); } catch (e) { badReal = e; }
    ok(badReal && /work/i.test(badReal.message), "remote mount: patch file outside the work dir rejected locally");
    let badName = null;
    try { await P.ctrl.mountUnreal(paks, [{ name: "../evil.pak", real: realPak }]); } catch (e) { badName = e; }
    ok(badName && /basename|name/i.test(badName.message), "remote mount: virtual name with traversal rejected locally");
    await P.ctrl.mountUnreal(paks, [{ name: "zz_na-hook_P.pak", real: realPak }]);
    ok(!!P.ctl.scripts.mount, "remote mount: validated inputs build the standard mount script on the helper");

    // Canonical containment: a path lexically below an approved root must not escape through a link.
    const outsideRoot = tmpDir("nahook-emount-outside-");
    const outsidePak = pathReal.join(outsideRoot, "outside.pak");
    fsReal.writeFileSync(outsidePak, "OUTSIDE");
    const linkedPaks = pathReal.join(gameRoot, "Game", "Content", "LinkedPaks");
    const linkedPak = pathReal.join(workDir, "linked-patch.pak");
    let linkedDirs = true, linkedFiles = true;
    try { fsReal.symlinkSync(outsideRoot, linkedPaks, "junction"); } catch (e) { linkedDirs = false; }
    try { fsReal.symlinkSync(outsidePak, linkedPak, "file"); } catch (e) { linkedFiles = false; }
    if (linkedDirs) {
      const linked = proto.validateMountPaths({ paksDir: linkedPaks, vfiles: [{ name: "zz_na-hook_P.pak", real: realPak }], gameRoot, workDir });
      ok(!linked.ok && linked.error.code === "TARGET_NOT_ALLOWED", "remote mount: paks symlink/junction escaping the game root is rejected");
    }
    if (linkedFiles) {
      const linked = proto.validateMountPaths({ paksDir: paks, vfiles: [{ name: "zz_na-hook_P.pak", real: linkedPak }], gameRoot, workDir });
      ok(!linked.ok && linked.error.code === "TARGET_NOT_ALLOWED", "remote mount: patch symlink escaping the work dir is rejected");
    }
    const notDirectory = proto.validateMountPaths({ paksDir: realPak, vfiles: [{ name: "zz_na-hook_P.pak", real: realPak }], gameRoot: workDir, workDir });
    ok(!notDirectory.ok, "remote mount: paks path must be a real directory");
    const notFile = proto.validateMountPaths({ paksDir: paks, vfiles: [{ name: "zz_na-hook_P.pak", real: workDir }], gameRoot, workDir });
    ok(!notFile.ok, "remote mount: patch path must be a regular file");

    const noRoots = new helperMod.ElevatedHelper({ controller: new FakeCtrl(), net: { createServer: () => null }, token: "secret", version: 1, allowed: ["Some Game.exe"] });
    await noRoots.dispatch({ op: "handshake", version: 1, token: "secret" });
    const mDenied = await noRoots.dispatch({ op: "mountUnreal", paksDir: paks, vfiles: [{ name: "zz_na-hook_P.pak", real: realPak }] });
    ok(mDenied.ok === false, "helper mount: fails closed when the launch config has no game/work roots");
    await P.ctrl.stop(); await P.helper.stop();
  }

  // ---------------- Task 4: App orchestration (explicit elevation only) + CLI flags ----------------
  const { App } = require("../src/cli/cli");
  {
    // Default: the ordinary local controller, no helper.
    const app = new App(tmpDir("nahook-app-"));
    ok(app.fc instanceof FridaCtrl && !(app.fc instanceof elevatedMod.ElevatedFridaCtrl), "app: default controller is the local FridaCtrl (no elevation)");
    const localFc = app.fc;
    app.fc.attach = async (t) => { app.fc.session = {}; app.fc.pid = 1; app.fc.target_name = t; return 1; };
    await app.attachTarget("Game.exe");
    ok(app.fc === localFc, "app: ordinary attach keeps the local controller");
    const busyErr = await (async () => { try { await app.attachTarget("Game.exe", { elevated: true }); return null; } catch (e) { return e; } })();
    ok(busyErr && /already active/i.test(busyErr.message), "app: an active local session rejects an elevated start (one target session)");
  }
  {
    // Explicit elevated start -> remote controller; after it ends, ordinary start -> fresh local.
    const P = await makePair();
    const app = new App(tmpDir("nahook-app-"));
    let factoryCalls = 0;
    app._newElevatedCtrl = () => { factoryCalls++; return new elevatedMod.ElevatedFridaCtrl({ pipe: P.pipe, token: P.token, workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: async () => {} }); };
    const pid = await app.attachTarget("Some Game.exe", { elevated: true });
    ok(pid === 4242 && app.fc instanceof elevatedMod.ElevatedFridaCtrl, "app: elevated:true swaps in the remote controller");
    ok(factoryCalls === 1, "app: the helper is created only for the explicit elevated request");
    await app.fc.loadHook("lua");
    P.ctl.scripts.capture.emit({ type: "string", fn: "lua_tolstring", text: "retained text" });
    await sleep(50);
    const retained = app.fc;
    const busyErr = await (async () => { try { await app.spawnGame("Some Game.exe", [], { elevated: true }); return null; } catch (e) { return e; } })();
    ok(busyErr && /already active/i.test(busyErr.message), "app: an active remote session rejects a new start");
    await app.fc.stop();
    ok(app.fc === retained, "app: after stop the disconnected remote controller is retained (captures stay queryable)");
    ok(app.fc.captures.some((c) => c[2] === "retained text"), "app: retained captures readable through App.fc after the session ends");
    const localAgain = await (async () => { try { await app.attachTarget("Game.exe"); return null; } catch (e) { return e; } })();
    ok(!!localAgain, "app: ordinary start after an elevated session uses the local Frida path (frida missing here)");
    ok(app.fc === retained, "app: a FAILED start keeps the retained controller (captures are not discarded)");
    app._newLocalCtrl = () => { const c = new FridaCtrl(); c.attach = async (t) => { c.session = {}; c.pid = 1; c.target_name = t; return 1; }; return c; };
    await app.attachTarget("Game.exe");
    ok(app.fc instanceof FridaCtrl && !(app.fc instanceof elevatedMod.ElevatedFridaCtrl), "app: a successful ordinary start switches to a fresh local controller (no silent elevation)");
    await P.helper.stop();
  }
  {
    // A second elevated session creates a NEW helper; quoted CLI targets keep working.
    const P1 = await makePair();
    const P2 = await makePair();
    const pairs = [P1, P2];
    const app = new App(tmpDir("nahook-app-"));
    app._newElevatedCtrl = () => { const P = pairs.shift(); return new elevatedMod.ElevatedFridaCtrl({ pipe: P.pipe, token: P.token, workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: async () => {} }); };
    await app.cmd_attach('"Some Game.exe" --elevated');
    ok(app.fc.pid === 4242, "app: /attach <name> --elevated reaches the helper");
    ok(JSON.stringify(P1.ctl.calls[0]) === JSON.stringify(["attach", "Some Game.exe"]), "app: quoted process name survives splitArgs with --elevated");
    await app.fc.stop();
    await app.cmd_attach("Some Game.exe --elevated");
    ok(P2.ctl.calls.length > 0 && app.fc.pid === 4242, "app: the next elevated start creates a fresh helper session");
    await app.fc.stop();
    await P1.helper.stop(); await P2.helper.stop();
  }
  {
    // /spawn <exe> [args] --elevated with a quoted exe path.
    const dir = tmpDir("nahook-app-spawn-");
    const exePath = pathReal.join(dir, "My Game.exe");
    fsReal.writeFileSync(exePath, "MZ");
    // In production the broker writes allowed=[exe] into the launch config; mirror that here.
    const P = await makePair({ allowed: [exePath] });
    const app = new App(dir);
    app._newElevatedCtrl = () => new elevatedMod.ElevatedFridaCtrl({ pipe: P.pipe, token: P.token, workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: async () => {} });
    await app.cmd_spawn('"My Game.exe" --elevated -windowed');
    const sp = P.ctl.calls.find((c) => c[0] === "spawn");
    ok(sp && /My Game\.exe$/.test(sp[1]) && JSON.stringify(sp[2]) === JSON.stringify(["-windowed"]), "app: /spawn quoted exe + args + --elevated forwarded correctly");
    ok(app.fc._spawned === true, "app: elevated spawn marks the session spawned (frida_resume works)");
    await app.fc.stop(); await P.helper.stop();
  }
  {
    // Elevated start failures carry user-safe next steps.
    const app = new App(tmpDir("nahook-app-"));
    app._newElevatedCtrl = () => new elevatedMod.ElevatedFridaCtrl({ pipe: testPipe("nahook-none-" + process.pid), token: "x", workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: async () => { throw helperMod.createUacDenialError({}); } });
    const err = await (async () => { try { await app.attachTarget("Some Game.exe", { elevated: true }); return null; } catch (e) { return e; } })();
    ok(err && err.code === 1223 && /declined/i.test(err.message), "app: UAC denial explains the denial instead of a generic failure");
  }

  // ---------------- Review fix pass (Critical/Important findings) ----------------
  async function throwsAsync2(fn) { try { await fn(); return null; } catch (e) { return e; } }

  // C2/I3: Windows argument quoting + PowerShell-side UAC denial mapping
  {
    const l2 = helperMod.buildElevatedLaunchCommand({ helperPath: "C:\\work dir\\na-hook-helper.js", configPath: "C:\\work dir\\cfg with space.json", nodePath: "C:\\Program Files\\nodejs\\node.exe", platform: "win32" });
    const dec2 = helperMod.decodePsCommand(l2.args[3]);
    const am = dec2.match(/-ArgumentList '((?:[^']|'')*)'/);
    ok(!!am, "UAC launcher: -ArgumentList is passed as one Windows command-line string");
    const argLine = am ? am[1].replace(/''/g, "'") : "";
    ok(argLine.indexOf('"C:\\work dir\\na-hook-helper.js" "C:\\work dir\\cfg with space.json"') === 0, "UAC launcher: helper+config args are individually Windows-quoted (spaces survive Start-Process joining)");
    ok(helperMod.winQuoteArg("C:\\dir with space\\") === '"C:\\dir with space\\\\"', "UAC launcher: a trailing backslash is doubled inside quotes");
    ok(helperMod.winQuoteArg('a"b') === '"a\\"b"', "UAC launcher: embedded quotes are escaped for CommandLineToArgvW");
    ok(/NativeErrorCode/.test(dec2) && /exit 1223/.test(dec2), "UAC launcher: PowerShell maps Win32 error 1223 (declined) to exit code 1223");
  }

  // C3: initial-target lock = operation kind + exact args + single use
  {
    const fcLock = new FakeCtrl();
    const hLock = new helperMod.ElevatedHelper({ controller: fcLock, net: { createServer: () => null }, token: "secret", version: 1, initial: { kind: "spawn", target: "Some Game.exe", args: ["-a"] } });
    await hLock.dispatch({ op: "handshake", version: 1, token: "secret" });
    const wrongKind = await hLock.dispatch({ op: "attach", target: "Some Game.exe" });
    ok(!wrongKind.ok && wrongKind.error.code === "TARGET_NOT_ALLOWED", "initial lock: an approved spawn target cannot be reused for attach");
    const wrongArgs = await hLock.dispatch({ op: "spawn", exe: "Some Game.exe", args: ["-evil"] });
    ok(!wrongArgs.ok && wrongArgs.error.code === "TARGET_NOT_ALLOWED", "initial lock: replacement spawn arguments rejected");
    const okSpawn = await hLock.dispatch({ op: "spawn", exe: "Some Game.exe", args: ["-a"] });
    ok(okSpawn.ok === true, "initial lock: the exact consented operation is accepted");
    const again = await hLock.dispatch({ op: "spawn", exe: "Some Game.exe", args: ["-a"] });
    ok(!again.ok && again.error.code === "INITIAL_TARGET_USED", "initial lock: the initial operation is single-use");
    ok(fcLock.calls.filter((c) => c[0] === "spawn").length === 1, "initial lock: the controller only ever sees one spawn");
  }

  // I4: translation map limits, enforced helper-side before the controller
  {
    ok(proto.ELEVATED_MAP_MAX_ENTRIES > 0 && proto.ELEVATED_MAP_MAX_BYTES > 0 && proto.ELEVATED_MAP_MAX_FIELD_BYTES > 0, "protocol: translation map limits exported");
    ok(proto.validateMapLimits({ strings: [{ key: "a", value: "b" }] }).ok, "protocol: a small map passes the limits");
    ok(!proto.validateMapLimits({ strings: Array.from({ length: proto.ELEVATED_MAP_MAX_ENTRIES + 1 }, () => ({ key: "a", value: "b" })) }).ok, "protocol: too many entries rejected");
    const tooBig = { strings: [{ key: "k", value: "x".repeat(proto.ELEVATED_MAP_MAX_FIELD_BYTES + 1) }] };
    ok(!proto.validateMapLimits(tooBig).ok, "protocol: an oversized value rejected");
    const hMap = new helperMod.ElevatedHelper({ controller: new FakeCtrl(), net: { createServer: () => null }, token: "secret", version: 1, allowed: ["Some Game.exe"] });
    await hMap.dispatch({ op: "handshake", version: 1, token: "secret" });
    const dMap = await hMap.dispatch({ op: "injectData", map: tooBig });
    ok(!dMap.ok && dMap.error.code === "MAP_TOO_LARGE", "helper: an oversized translation map is rejected before the controller");

    // A length rejection must happen before flattenMap iterates the entries or any frame is encoded.
    const cLimits = new elevatedMod.ElevatedFridaCtrl({ workDir: tmpDir("nahook-map-limit-") });
    cLimits.session = { remote: true };
    const rejectedFrames = [];
    cLimits._client = { write: (s) => rejectedFrames.push(s), end: () => {}, destroy: () => {} };
    const manyStrings = Array.from({ length: proto.ELEVATED_MAP_MAX_ENTRIES + 1 }, () => ({ key: "a", value: "b" }));
    let flattenIterations = 0;
    const originalIterator = manyStrings[Symbol.iterator];
    manyStrings[Symbol.iterator] = function () { flattenIterations++; return originalIterator.call(this); };
    const mapErr = await throwsAsync2(() => cLimits.injectData({ strings: manyStrings }));
    ok(mapErr && mapErr.code === "MAP_TOO_LARGE" && flattenIterations === 0 && rejectedFrames.length === 0, "normal map: oversized entries are rejected before flattening or encoding");

    // Metadata and per-entry extras are local-file concerns; only key/value pairs cross IPC.
    const cPayload = new elevatedMod.ElevatedFridaCtrl({ workDir: tmpDir("nahook-map-payload-") });
    cPayload.session = { remote: true };
    const sentFrames = [];
    cPayload._client = {
      write: (s) => { sentFrames.push(s); setImmediate(() => cPayload._onData(Buffer.from(JSON.stringify({ ok: true, result: 1 }) + "\n", "utf8"))); },
      end: () => {}, destroy: () => {},
    };
    const withMetadata = {
      metadata: "m".repeat(proto.ELEVATED_MAP_MAX_BYTES + 1),
      extra: "not part of injection",
      strings: [{ key: "A", value: "B", extra: "x".repeat(1024) }],
    };
    const injectedCount = await cPayload.injectData(withMetadata);
    const sent = sentFrames.length ? JSON.parse(sentFrames[0]) : null;
    ok(injectedCount === 1 && sent && JSON.stringify(sent.map) === JSON.stringify({ strings: [{ key: "A", value: "B" }] }), "normal map: IPC strips metadata and per-entry extra fields");
    ok(sentFrames.length === 1 && Buffer.byteLength(sentFrames[0], "utf8") < 1024, "normal map: oversized metadata cannot create an oversized IPC frame");

    // A direct/malicious client gets the same sanitized controller payload helper-side.
    let helperReceived = null;
    const hSanitize = new helperMod.ElevatedHelper({ controller: { injectData: async (map) => { helperReceived = map; return 1; } }, net: { createServer: () => null }, token: "secret", version: 1 });
    await hSanitize.dispatch({ op: "handshake", version: 1, token: "secret" });
    await hSanitize.dispatch({ op: "injectData", map: { metadata: { huge: "ignored" }, strings: [{ key: "A", value: "B", extra: "ignored" }] } });
    ok(JSON.stringify(helperReceived) === JSON.stringify({ strings: [{ key: "A", value: "B" }] }), "helper map: metadata and per-entry extras never reach the controller");
  }

  // I5: UTF-8 multibyte frames split at every byte, both directions
  {
    const netU = makeFakeNet();
    const fcU = new FakeCtrl();
    const hU = new helperMod.ElevatedHelper({ controller: fcU, net: netU.net, token: "secret", version: 1, allowed: ["Some Game.exe"] });
    await hU.start();
    const connU = makeFakeConn(); netU.handler()(connU);
    const frames = JSON.stringify({ op: "handshake", version: 1, token: "secret" }) + "\n"
      + JSON.stringify({ op: "attach", target: "Some Game.exe" }) + "\n"
      + JSON.stringify({ op: "injectData", map: { strings: [{ key: "Xin chào", value: "Bắt đầu trò chơi" }] }, enc: "utf8" }) + "\n";
    const bytes = Buffer.from(frames, "utf8");
    for (let i = 0; i < bytes.length; i++) connU.emit("data", bytes.slice(i, i + 1));
    await sleep(150);
    ok(fcU.scripts.inject && fcU.scripts.inject.src.indexOf("Bắt đầu trò chơi") >= 0, "utf8: Vietnamese text survives byte-split frames unchanged");
    ok(fcU.scripts.inject && !/�/.test(fcU.scripts.inject.src), "utf8: no replacement characters from split multibyte sequences");
    await hU.stop();

    const cB = new elevatedMod.ElevatedFridaCtrl({ workDir: tmpDir("nahook-utf8-"), token: "x" });
    cB._client = { write: () => {}, on: () => {}, end: () => {}, destroy: () => {} };
    const respP = cB._request({ op: "modules" });
    await sleep(0); // let the serialized request register before feeding the response bytes
    const respBytes = Buffer.from(JSON.stringify({ ok: true, result: ["mô-đun", "模块"] }) + "\n", "utf8");
    for (let i = 0; i < respBytes.length; i++) cB._onData(respBytes.slice(i, i + 1));
    const mods = await respP;
    ok(JSON.stringify(mods) === JSON.stringify(["mô-đun", "模块"]), "utf8: the broker reassembles multibyte responses split across chunks");
  }

  // I2: helper first-connection watchdog
  {
    const netW = makeFakeNet();
    const hW = new helperMod.ElevatedHelper({ controller: new FakeCtrl(), net: netW.net, token: "secret", version: 1, connectionTimeoutMs: 40 });
    await hW.start();
    await sleep(140);
    ok(netW.server.closed === true, "helper: no broker within the connection watchdog -> the server closes (helper can exit)");
  }

  // I2: the initial Frida operation inherits the bounded startup policy.
  {
    const cStart = new elevatedMod.ElevatedFridaCtrl({ workDir: tmpDir("nahook-start-timeout-"), startupTimeoutMs: 25 });
    cStart._startSession = async () => {}; // handshake already succeeded; isolate the initial attach response
    cStart._client = { write: () => {}, end: () => {}, destroy: () => {} };
    const outcome = await Promise.race([
      throwsAsync2(() => cStart.attach("Some Game.exe")),
      sleep(250).then(() => new Error("test watchdog: initial attach remained unsettled")),
    ]);
    ok(outcome && outcome.code === "ELEVATED_STARTUP_TIMEOUT", "initial op timeout: an unanswered attach rejects instead of hanging");
    ok(cStart._client === null && cStart.session === null && cStart._starting === false, "initial op timeout: broker state and the start guard are cleaned up");
    cStart._teardown();
  }

  // C4: initial Frida operation failure cleans up broker AND helper
  {
    const P = await makePair();
    P.ctl.attach = async () => { throw new Error("attach failed: no such process"); };
    const e = await throwsAsync2(() => P.ctrl.attach("Some Game.exe"));
    ok(e && /no such process/.test(e.message), "initial op failure: the Frida error surfaces");
    ok(e && /elevated helper attach failed/i.test(e.message), "initial op failure: the elevated operation context remains actionable");
    ok(P.ctrl.session === null && P.ctrl._client === null, "initial op failure: the broker closes its channel");
    await sleep(60);
    ok(P.helper.server && P.helper.server.listening === false, "initial op failure: the helper shuts down instead of idling");
  }
  {
    const P = await makePair();
    P.ctl.spawn = async () => { throw new Error("spawn failed: 0x2E4"); };
    const e = await throwsAsync2(() => P.ctrl.spawn("Some Game.exe", []));
    ok(e && P.ctrl.session === null && P.ctrl._client === null, "initial op failure (spawn): broker + session cleaned up");
    await sleep(60);
    ok(P.helper.server && P.helper.server.listening === false, "initial op failure (spawn): the helper shuts down");
  }

  // C4b: a successfully spawned PID is rolled back when frida.attach fails
  {
    const killed = [];
    const fakeFrida = { spawn: async () => 555, attach: async () => { throw new Error("attach denied"); }, kill: async (p) => { killed.push(p); } };
    const fcRoll = new FridaCtrl({ frida: fakeFrida });
    const eRoll = await throwsAsync2(() => fcRoll.spawn("Game.exe", []));
    ok(eRoll && /attach denied/.test(eRoll.message), "spawn rollback: attach failure after a successful spawn surfaces");
    ok(JSON.stringify(killed) === JSON.stringify([555]), "spawn rollback: the spawned (paused) process is killed, not orphaned");
    ok(fcRoll._spawned === false && fcRoll.session === null, "spawn rollback: controller state reset");
  }

  // I6: remote reset ordering matches the real controller; injected cleared on disconnect
  {
    const P = await makePair();
    await P.ctrl.attach("Some Game.exe");
    const origCreate = P.ctl.session.createScript;
    P.ctl.session.createScript = async (src) => { const s = await origCreate(src); const origLoad = s.load; s.load = async () => { await origLoad(); s.emit({ type: "string", fn: "lua", text: "load-time text" }); }; return s; };
    await P.ctrl.loadHook("lua");
    await sleep(60);
    ok(P.ctrl.captures.some((c) => c[2] === "load-time text"), "remote parity: messages emitted during script load are not erased by a late reset");
    await P.ctrl.injectData(MAP, "utf8");
    ok(P.ctrl.injected && P.ctrl.injected.count === 5, "remote parity: injection active before the drop");
    P.helper._client.destroy();
    await sleep(60);
    ok(P.ctrl.injected === null, "remote parity: injected state cleared when the helper disconnects");
    await P.helper.stop();
  }
  {
    const P = await makePair();
    await P.ctrl.attach("Some Game.exe");
    await P.ctrl.loadHook("lua");
    P.ctl.scripts.capture.emit({ type: "string", fn: "lua", text: "before failed load" });
    await sleep(60);
    ok(P.ctrl.captures.length === 1, "remote parity: capture present before the failed load");
    P.ctl.loadHook = async () => { throw new Error("boom"); };
    const e = await throwsAsync2(() => P.ctrl.loadHook("lua"));
    ok(!!e, "remote parity: a failed load rejects");
    ok(P.ctrl.captures.length === 0, "remote parity: a failed load clears remote state just like the real controller");
    await P.ctrl.stop(); await P.helper.stop();
  }

  // I1: App start transitions are atomic + guarded against concurrent starts
  {
    const P = await makePair();
    const app = new App(tmpDir("nahook-app-"));
    app._newElevatedCtrl = () => new elevatedMod.ElevatedFridaCtrl({ pipe: P.pipe, token: P.token, workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: async () => {} });
    await app.attachTarget("Some Game.exe", { elevated: true });
    const before = app.fc;
    await app.fc.stop();
    app._newElevatedCtrl = () => new elevatedMod.ElevatedFridaCtrl({ pipe: P.pipe, token: "bad", workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: async () => {} });
    const err = await throwsAsync2(() => app.attachTarget("Some Game.exe", { elevated: true }));
    ok(!!err && app.fc === before, "app: a failed elevated start retains the previous controller");
    await P.helper.stop();
  }
  {
    const P = await makePair();
    const app = new App(tmpDir("nahook-app-"));
    let release;
    app._newElevatedCtrl = () => new elevatedMod.ElevatedFridaCtrl({ pipe: P.pipe, token: P.token, workDir: tmpDir("nahook-app-w-"), gameRoot: app.gameDir, launcher: () => new Promise((r) => { release = r; }) });
    const first = app.attachTarget("Some Game.exe", { elevated: true });
    const second = await throwsAsync2(() => app.attachTarget("Some Game.exe", { elevated: true }));
    ok(second && /in progress/i.test(second.message), "app: concurrent starts are rejected by the start-in-progress guard");
    release();
    await first;
    ok(app.fc.pid === 4242, "app: the guarded start completes normally");
    await app.fc.stop(); await P.helper.stop();
  }

  // I7: stop/detach are exposed on the REPL surface
  {
    const app = new App(tmpDir("nahook-app-"));
    ok(typeof app.cmd_stop === "function" && typeof app.cmd_detach === "function", "app: /stop and /detach commands exist");
    const calls = [];
    app.fc.stop = async () => { calls.push("stop"); };
    app.fc.detach = async () => { calls.push("detach"); };
    await app.cmd_stop(); await app.cmd_detach();
    ok(JSON.stringify(calls) === JSON.stringify(["stop", "detach"]), "app: /stop and /detach reach the current controller");
  }

  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("  FAIL " + (e.stack || e)); process.exit(1); });
