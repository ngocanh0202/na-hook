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

  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("  FAIL " + (e.stack || e)); process.exit(1); });
