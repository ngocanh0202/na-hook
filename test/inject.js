"use strict";
// Tests for runtime injection + Frida message plumbing, using a fake Frida
// runtime (no real process / frida binary needed). Run: node test/inject.js
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

const { FridaCtrl, buildInjectScript, flattenMap } = require("../src/frida-ctrl");

// ---------------------------------------------------------------------------
// Fake Frida JS runtime: flat memory made of Buffers addressed by integers.
// ---------------------------------------------------------------------------
function makeRuntime(exportNames) {
  const mem = new Map(); let next = 0x10000;
  const handles = [];
  function alloc(buf) { const a = next; next += buf.length + 16; mem.set(a, buf); return a; }
  function bufAt(a) { const b = mem.get(a); if (!b) throw new Error("access violation @" + a.toString(16)); return b; }
  class NativePointer {
    constructor(a) { this.a = Number(a); }
    isNull() { return this.a === 0; }
    toInt32() { return this.a | 0; }
    equals(o) { return o && o.a === this.a; }
    readUtf8String(size) {
      const b = bufAt(this.a); let end = b.indexOf(0); if (end < 0) end = b.length;
      if (size != null && size >= 0) end = Math.min(size, b.length);
      return b.toString("utf8", 0, end);
    }
    readUtf16String(len) {
      const b = bufAt(this.a); let end = b.length;
      for (let i = 0; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) { end = i; break; }
      if (len != null && len >= 0) end = Math.min(len * 2, b.length);
      return b.toString("utf16le", 0, end);
    }
    readUSize() { return Number(bufAt(this.a).readBigUInt64LE(0)); }
    writeUSize(v) { bufAt(this.a).writeBigUInt64LE(BigInt(v), 0); return this; }
  }
  const ptr = (v) => new NativePointer(v);
  const Memory = {
    allocUtf8String(s) { const p = ptr(alloc(Buffer.concat([Buffer.from(s, "utf8"), Buffer.alloc(1)]))); handles.push(p); return p; },
    allocUtf16String(s) { const p = ptr(alloc(Buffer.concat([Buffer.from(s, "utf16le"), Buffer.alloc(2)]))); handles.push(p); return p; },
    alloc(n) { const p = ptr(alloc(Buffer.alloc(n))); handles.push(p); return p; },
  };
  const hooks = {}; const sent = [];
  const exportsTbl = {}; exportNames.forEach((n, i) => { exportsTbl[n] = ptr(0x1000 + i * 16); });
  const sandbox = {
    ptr, Memory, NativePointer,
    Process: { enumerateModules: () => [] },
    Module: { findExportByName: (m, n) => exportsTbl[n] || null },
    Interceptor: { attach(p, cb) { const name = Object.keys(exportsTbl).find((k) => exportsTbl[k].a === p.a); hooks[name] = cb; } },
    send: (o) => sent.push(o),
    setInterval: () => 0, setImmediate: (f) => f(),
  };
  // helpers for tests
  const h = {
    sandbox, hooks, sent, mem,
    cstr: (s) => ptr(alloc(Buffer.concat([Buffer.from(s, "utf8"), Buffer.alloc(1)]))),
    wstr: (s) => ptr(alloc(Buffer.concat([Buffer.from(s, "utf16le"), Buffer.alloc(2)]))),
    sizeT: (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return ptr(alloc(b)); },
    retval: (p) => ({ a: p.a, replace(np) { this.a = np.a; this.ptr = np; }, isNull() { return this.a === 0; },
      readUtf8String: (n) => p.readUtf8String(n) }),
  };
  return h;
}
function run(js, rt) { vm.runInNewContext(js, rt.sandbox, { filename: "inject_text.js" }); }
function call(cb, args, retval) {
  const ctx = {};
  if (cb.onEnter) cb.onEnter.call(ctx, args);
  if (cb.onLeave) cb.onLeave.call(ctx, retval);
  return ctx;
}

const MAP = { metadata: { language: "vi" }, strings: [
  { key: "Start Game", value: "Bắt đầu trò chơi" },
  { key: "Options", value: "Tuỳ chọn" },
  { key: "Gold: $1", value: "Vàng: $' $& $$ $C$" },     // replacement-pattern chars
  { key: "Empty", value: "" },                          // untranslated -> skipped
  { key: "Quit", value: "Quit game" },                  // ASCII translation
  { key: "Score: %d", value: "Điểm: %d" },              // template
  { key: "{0} joined {1}", value: "{0} đã vào {1}" },   // template
]};

// ---- buildInjectScript ------------------------------------------------------
const built = buildInjectScript(MAP, "utf8");
ok(built.count === 6, "buildInjectScript: counts only entries with a value (6)");
ok(!/__TRANSLATION_MAP__|__ENC_MODE__/.test(built.js), "buildInjectScript: all placeholders substituted");
ok(flattenMap(MAP)["Gold: $1"] === "Vàng: $' $& $$ $C$", "flattenMap: keeps $-sequences verbatim");
let threw = false; try { buildInjectScript({ nope: 1 }); } catch (e) { threw = true; } ok(threw, "buildInjectScript: rejects file without strings[]");
threw = false; try { buildInjectScript(MAP, "latin1"); } catch (e) { threw = true; } ok(threw, "buildInjectScript: rejects unknown encoding");

// ---- script evaluates and loads the map (C3, C4) ----------------------------
const ALL = ["lua_tolstring", "mono_string_new", "mono_string_new_len", "DrawTextW", "TextOutW", "ExtTextOutW", "TextOutA"];
const rt = makeRuntime(ALL);
let evalErr = null; try { run(built.js, rt); } catch (e) { evalErr = e; }
ok(!evalErr, "inject script evaluates without syntax error" + (evalErr ? ": " + evalErr.message : ""));
ok(rt.sent.some((m) => /6 entries, 2 templates/.test(m.text || "")), "inject script reports 6 entries, 2 templates");
ok(ALL.every((n) => rt.hooks[n]), "inject script hooks every available export");

// ---- lua_tolstring: return value + *len updated, UTF-8 sized (C3, C5, C7) ----
{
  const src = rt.cstr("Start Game"); const len = rt.sizeT(10); const rv = rt.retval(src);
  call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), len], rv);
  const out = rv.ptr ? rv.ptr.readUtf8String() : null;
  ok(out === "Bắt đầu trò chơi", "lua_tolstring: return value replaced with translation");
  ok(len.readUSize() === Buffer.byteLength("Bắt đầu trò chơi"), "lua_tolstring: *len updated to UTF-8 byte length (" + len.readUSize() + ")");
  ok(rt.mem.get(rv.ptr.a).length === Buffer.byteLength("Bắt đầu trò chơi") + 1, "allocation sized in UTF-8 bytes + NUL (no overflow)");

  // second call returns the same cached buffer (kept alive -> no use-after-free, C6)
  const rv2 = rt.retval(rt.cstr("Start Game")); call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), rt.sizeT(10)], rv2);
  ok(rv2.ptr && rv2.ptr.a === rv.ptr.a, "translated buffer is cached and reused (stays referenced)");

  // length-bounded read: string not NUL-terminated at len
  const raw = rt.cstr("OptionsXXXX"); const rv3 = rt.retval(raw);
  call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), rt.sizeT(7)], rv3);
  ok(rv3.ptr && rv3.ptr.readUtf8String() === "Tuỳ chọn", "lua_tolstring: honours *len when reading the original");

  // NULL len pointer is allowed by the Lua API
  const rv4 = rt.retval(rt.cstr("Options")); call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), ptr0(rt)], rv4);
  ok(rv4.ptr && rv4.ptr.readUtf8String() === "Tuỳ chọn", "lua_tolstring: works with NULL len pointer");

  // untranslated / empty-value strings are left alone
  const rv5 = rt.retval(rt.cstr("Empty")); call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), rt.sizeT(5)], rv5);
  ok(!rv5.ptr, "lua_tolstring: entries with empty value are not injected");

  const rv6 = rt.retval(rt.cstr("Gold: $1")); call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), rt.sizeT(8)], rv6);
  ok(rv6.ptr && rv6.ptr.readUtf8String() === "Vàng: $' $& $$ $C$", "translation with $-sequences injected verbatim");
}
function ptr0(r) { return r.sandbox.ptr(0); }

// ---- template matching for dynamic strings ----------------------------------
{
  const rv = rt.retval(rt.cstr("Score: 120")); const len = rt.sizeT(10);
  call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), len], rv);
  ok(rv.ptr && rv.ptr.readUtf8String() === "Điểm: 120" && len.readUSize() === Buffer.byteLength("Điểm: 120"), "template: 'Score: %d' translates 'Score: 120' (len updated)");
  const a = [ptr0(rt), rt.cstr("Alice joined Team 2")]; call(rt.hooks.mono_string_new, a);
  ok(a[1].readUtf8String() === "Alice đã vào Team 2", "template: '{0} joined {1}' fills both slots");
  const rv2 = rt.retval(rt.cstr("Score: lots")); call(rt.hooks.lua_tolstring, [ptr0(rt), ptr0(rt), rt.sizeT(11)], rv2);
  ok(!rv2.ptr, "template: %d does not match non-numbers");
  ok(rt.sent.some((m) => m.type === "miss" && m.text === "Score: lots"), "unmatched dynamic text is reported as untranslated");
}
{
  const tm = require("../src/template-match");
  const L = tm.compileTemplates({ "%2$s gives %1$d gold": "%2$s tặng %1$d vàng", "Progress: %d%%": "Tiến độ: %d%%", "Plain": "Thường" });
  ok(L.length === 2, "template-match: keys without placeholders are not templates");
  ok(tm.matchTemplate(L, "Bob gives 50 gold") === "Bob tặng 50 vàng", "template-match: positional printf (%1$d/%2$s)");
  ok(tm.matchTemplate(L, "Progress: 40%") === "Tiến độ: 40%", "template-match: %% literal");
}

// ---- Mono ---------------------------------------------------------------------
{
  const args = [ptr0(rt), rt.cstr("Start Game")]; call(rt.hooks.mono_string_new, args);
  ok(args[1].readUtf8String() === "Bắt đầu trò chơi", "mono_string_new: argument replaced");
  const args2 = [ptr0(rt), rt.cstr("Options"), rt.sandbox.ptr(7)]; call(rt.hooks.mono_string_new_len, args2);
  ok(args2[1].readUtf8String(args2[2].toInt32()) === "Tuỳ chọn", "mono_string_new_len: argument + byte length replaced");
}

// ---- GDI ----------------------------------------------------------------------
{
  const a = [ptr0(rt), rt.wstr("Start Game"), rt.sandbox.ptr(-1)]; call(rt.hooks.DrawTextW, a);
  ok(a[1].readUtf16String() === "Bắt đầu trò chơi" && a[2].toInt32() === -1, "DrawTextW: text replaced, -1 length kept");
  const t = [ptr0(rt), ptr0(rt), ptr0(rt), rt.wstr("Options"), rt.sandbox.ptr(7)]; call(rt.hooks.TextOutW, t);
  ok(t[3].readUtf16String(t[4].toInt32()) === "Tuỳ chọn", "TextOutW: text is arg 3, count arg 4 updated");
  const x = [ptr0(rt), ptr0(rt), ptr0(rt), ptr0(rt), ptr0(rt), rt.wstr("Options"), rt.sandbox.ptr(7), ptr0(rt)]; call(rt.hooks.ExtTextOutW, x);
  ok(x[5].readUtf16String(x[6].toInt32()) === "Tuỳ chọn", "ExtTextOutW: text is arg 5, count arg 6 updated");
  const ta = [ptr0(rt), ptr0(rt), ptr0(rt), rt.cstr("Options"), rt.sandbox.ptr(7)]; call(rt.hooks.TextOutA, ta);
  ok(ta[3].readUtf8String(7) === "Options", "TextOutA: non-ASCII translation NOT pushed into ANSI API");
  const tq = [ptr0(rt), ptr0(rt), ptr0(rt), rt.cstr("Quit"), rt.sandbox.ptr(4)]; call(rt.hooks.TextOutA, tq);
  ok(tq[3].readUtf8String(tq[4].toInt32()) === "Quit game", "TextOutA: ASCII translation is injected");
}

// ---- Lua capture hook reads *len correctly (C7) --------------------------------
{
  const r2 = makeRuntime(["lua_tolstring"]);
  run(fs.readFileSync(path.join(__dirname, "..", "src", "hooks", "lua.js"), "utf8"), r2);
  call(r2.hooks.lua_tolstring, [ptr0(r2), ptr0(r2), r2.sizeT(11)], r2.retval(r2.cstr("Hello worldXXXX")));
  const cap = r2.sent.find((m) => m.type === "string");
  ok(cap && cap.text === "Hello world", "lua.js: capture length read from size_t* out-param");
}

// ---- capture hooks: tag_detect GDI arguments, honest unreal/godot reports ----
{
  const hooksDir = path.join(__dirname, "..", "src", "hooks");
  const r3 = makeRuntime(["TextOutW", "lua_tolstring"]);
  run(fs.readFileSync(path.join(hooksDir, "tag_detect.js"), "utf8"), r3);
  call(r3.hooks.TextOutW, [ptr0(r3), ptr0(r3), ptr0(r3), r3.wstr("Score: {0} points"), r3.sandbox.ptr(17)]);
  const tg = r3.sent.find((m) => m.type === "tags");
  ok(tg && tg.text === "Score: {0} points" && tg.tags.includes("{0}"), "tag_detect: TextOutW text read from arg 3 as UTF-16, {0} tagged");
  call(r3.hooks.lua_tolstring, [ptr0(r3), ptr0(r3), r3.sizeT(7)], r3.retval(r3.cstr("Options")));
  ok(r3.sent.some((m) => m.type === "tags" && m.text === "Options"), "capture filter keeps single-word UI labels");
  call(r3.hooks.lua_tolstring, [ptr0(r3), ptr0(r3), r3.sizeT(14)], r3.retval(r3.cstr("ui_main_button")));
  ok(!r3.sent.some((m) => m.text === "ui_main_button"), "capture filter drops snake_case identifiers");
  for (const h of ["unreal", "godot"]) {
    const r4 = makeRuntime([]);
    run(fs.readFileSync(path.join(hooksDir, h + ".js"), "utf8"), r4);
    ok(/fns: NONE/.test(r4.sent[r4.sent.length - 1].text) && Object.keys(r4.hooks).length === 0, h + ".js: reports NONE when nothing is hookable");
  }
  const r5 = makeRuntime(["printf"]);
  run(fs.readFileSync(path.join(hooksDir, "unreal.js"), "utf8"), r5);
  call(r5.hooks.printf, [r5.cstr("Loading level Forest"), ptr0(r5)]);
  ok(r5.sent.some((m) => m.type === "string" && m.text === "Loading level Forest"), "unreal.js: printf format read from arg 0");
}

// ---- FridaCtrl message plumbing with a fake session (C1, C2, C8) ----------------
(async () => {
  function fakeSession() {
    const scripts = [];
    return { scripts, pid: 4242,
      async createScript(src) {
        const handlers = [];
        const s = { src, handlers, unloaded: false,
          message: { connect: (h) => handlers.push(h) },
          async load() {}, async unload() { this.unloaded = true; },
          emit(payload) { handlers.forEach((h) => h({ type: "send", payload }, null)); } };
        scripts.push(s); return s;
      },
      async detach() {} };
  }
  const fc = new FridaCtrl(); fc.session = fakeSession();
  try {
    await fc.loadHook("lua");
    const s = fc.session.scripts[0];
    ok(s.handlers.length === 1, "FridaCtrl: uses script.message.connect (frida 16 API)");
    s.emit({ type: "string", fn: "lua_tolstring", text: "The clock has stopped." });
    s.emit({ type: "string", fn: "lua_tolstring", text: "The clock has stopped." });
    s.emit({ type: "info", text: "Lua hook active" });
    ok(fc.captures.length === 1 && fc.captures[0][2] === "The clock has stopped.", "FridaCtrl: captures stored with bound handler (dedup)");
    ok(fc.events.length === 1, "FridaCtrl: info events stored");

    await fc.loadHook("tag_detect");
    ok(fc.session.scripts[0].unloaded, "FridaCtrl: previous script unloaded on reload");
    fc.session.scripts[1].emit({ type: "tags", fn: "lua_tolstring", text: "Score: {0}", tags: ["{0}"] });
    ok(fc.captures.length === 1 && fc.tags["Score: {0}"] && fc.tags["Score: {0}"][0] === "{0}", "FridaCtrl: tag_detect 'tags' messages are captured");

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nahook-inj-"));
    const f = path.join(tmp, "translations.json"); fs.writeFileSync(f, JSON.stringify(MAP));
    const n = await fc.injectFromMap(f, "utf8");
    ok(n === 6, "FridaCtrl.injectFromMap: returns usable entry count");
    ok(/"Start Game":"Bắt đầu trò chơi"/.test(fc.session.scripts[2].src), "FridaCtrl.injectFromMap: flat map embedded in script");
    fs.rmSync(tmp, { recursive: true });

    let bad = false; try { await fc.loadHook("../../evil"); } catch (e) { bad = true; } ok(bad, "FridaCtrl: rejects path-like hook names");
  } catch (e) { fail++; console.log("  FAIL FridaCtrl: " + (e.stack || e)); }

  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();
