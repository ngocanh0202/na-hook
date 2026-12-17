"use strict";
// Tests for runtime injection + Frida message plumbing, using a fake Frida
// runtime (no real process / frida binary needed). Run: node test/inject.js
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }

const { FridaCtrl, buildInjectScript, buildUnityCaptureScript, buildMountScript, flattenMap } = require("../src/runtime/frida-ctrl");

// ---------------------------------------------------------------------------
// Fake Frida JS runtime: flat memory made of Buffers addressed by integers.
// ---------------------------------------------------------------------------
function makeRuntime(exportNames, impls) {
  impls = impls || {};
  // Flat memory: regions of Buffers; pointers may point inside a region.
  const regions = []; let next = 0x10000;
  const handles = [];
  function alloc(buf) { const a = next; next += buf.length + 16; regions.push({ a, buf }); mem.set(a, buf); return a; }
  const mem = new Map();
  function at(a) {
    for (let i = regions.length - 1; i >= 0; i--) { const r = regions[i]; if (a >= r.a && a < r.a + r.buf.length) return { buf: r.buf, off: a - r.a }; }
    throw new Error("access violation @" + a.toString(16));
  }
  class NativePointer {
    constructor(a) { this.a = Number(a); }
    isNull() { return this.a === 0; }
    toInt32() { return this.a | 0; }
    equals(o) { return o && o.a === this.a; }
    add(n) { return new NativePointer(this.a + Number(n)); }
    readUtf8String(size) {
      const { buf, off } = at(this.a); let end = buf.indexOf(0, off); if (end < 0) end = buf.length;
      if (size != null && size >= 0) end = Math.min(off + size, buf.length);
      return buf.toString("utf8", off, end);
    }
    readUtf16String(len) {
      const { buf, off } = at(this.a); let end = buf.length;
      for (let i = off; i + 1 < buf.length; i += 2) if (buf[i] === 0 && buf[i + 1] === 0) { end = i; break; }
      if (len != null && len >= 0) end = Math.min(off + len * 2, buf.length);
      return buf.toString("utf16le", off, end);
    }
    readUSize() { const { buf, off } = at(this.a); return Number(buf.readBigUInt64LE(off)); }
    writeUSize(v) { const { buf, off } = at(this.a); buf.writeBigUInt64LE(BigInt(v), off); return this; }
    readPointer() { return new NativePointer(this.readUSize()); }
    writePointer(p) { return this.writeUSize(p.a); }
    readS32() { const { buf, off } = at(this.a); return buf.readInt32LE(off); }
    readU32() { const { buf, off } = at(this.a); return buf.readUInt32LE(off); }
    readU64() { const v = this.readUSize(); return { toNumber: () => v }; }
    writeS32(v) { const { buf, off } = at(this.a); buf.writeInt32LE(v | 0, off); return this; }
    writeU32(v) { const { buf, off } = at(this.a); buf.writeUInt32LE(v >>> 0, off); return this; }
    writeU16(v) { const { buf, off } = at(this.a); buf.writeUInt16LE(v, off); return this; }
    writeUtf16String(s) { const { buf, off } = at(this.a); buf.write(s + "\0", off, "utf16le"); return this; }
    toString() { return "0x" + (this.a >>> 0).toString(16); }
  }
  const ptr = (v) => new NativePointer(v);
  const Memory = {
    allocUtf8String(s) { const p = ptr(alloc(Buffer.concat([Buffer.from(s, "utf8"), Buffer.alloc(1)]))); handles.push(p); return p; },
    allocUtf16String(s) { const p = ptr(alloc(Buffer.concat([Buffer.from(s, "utf16le"), Buffer.alloc(2)]))); handles.push(p); return p; },
    alloc(n) { const p = ptr(alloc(Buffer.alloc(Math.max(8, n)))); handles.push(p); return p; },
  };
  const hooks = {}; const sent = []; const timers = [];
  const exportsTbl = {}; exportNames.concat(Object.keys(impls)).forEach((n, i) => { if (!exportsTbl[n]) exportsTbl[n] = ptr(0x1000 + i * 16); });
  const nameOf = (a) => Object.keys(exportsTbl).find((k) => exportsTbl[k].a === a);
  function NativeFunction(p, ret, args) { const n = nameOf(p.a); const f = impls[n]; if (!f) throw new Error("no impl for " + n); return (...a) => f(...a); }
  const sandbox = {
    ptr, Memory, NativePointer, NativeFunction,
    Process: { pointerSize: 8, enumerateModules: () => [] },
    Module: { findExportByName: (m, n) => exportsTbl[n] || null },
    Interceptor: { attach(p, cb) { hooks[nameOf(p.a) || ("@" + p.a)] = cb; } },
    send: (o) => sent.push(o),
    setInterval: () => 0, setImmediate: (f) => f(), setTimeout: (f) => { timers.push(f); return timers.length; },
  };
  const h = {
    sandbox, hooks, sent, mem, ptr, alloc, timers,
    runTimers(n) { for (let i = 0; i < (n || 50) && timers.length; i++) timers.shift()(); },
    cstr: (s) => ptr(alloc(Buffer.concat([Buffer.from(s, "utf8"), Buffer.alloc(1)]))),
    wstr: (s) => ptr(alloc(Buffer.concat([Buffer.from(s, "utf16le"), Buffer.alloc(2)]))),
    sizeT: (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return ptr(alloc(b)); },
    retval: (p) => ({ a: p.a, replace(np) { this.a = np.a; this.ptr = np; }, isNull() { return this.a === 0; },
      readUtf8String: (n) => p.readUtf8String(n) }),
  };
  return h;
}

// A fake IL2CPP or Mono runtime exposing the embedding API used by unity_text.js.
// Managed string layout: [16-byte header][int32 length][UTF-16 chars].
function fakeUnity(kind, opts) {
  opts = opts || {};
  const classes = opts.classes || {
    "UnityEngine.UI": [["UnityEngine.UI", "Text"]],
    "Unity.TextMeshPro": [["TMPro", "TMP_Text"], ["TMPro", "TextMeshProUGUI"], ["TMPro", "TMP_FontAsset"], ["TMPro", "TMP_Settings"]],
    "UnityEngine.CoreModule": [["UnityEngine", "Object"]],
    "UnityEngine.TextRenderingModule": [["UnityEngine", "TextMesh"], ["UnityEngine", "Font"]],
  };
  const impls = {}; let rt;
  const M = {};               // methodKey -> code address
  const strings = [];
  const newStr = (bufPtr, len) => {
    const b = Buffer.alloc(20 + len * 2); b.writeInt32LE(len, 16);
    if (len) rt.mem.get(bufPtr.a) ? rt.mem.get(bufPtr.a).copy(b, 20, 0, len * 2) : null;
    const p = rt.ptr(rt.alloc(b)); strings.push(p); return p;
  };
  const objs = {};          // name -> pointer
  const mk = (tag) => { const p = rt.cstr(tag); objs[tag] = p; return p; };
  const methodInfo = (key, paramType) => {
    const code = rt.ptr(0x900000 + Object.keys(M).length * 0x100); M[key] = code;
    const b = Buffer.alloc(16); b.writeBigUInt64LE(BigInt(code.a)); const mi = rt.ptr(rt.alloc(b)); mi.key = key; mi.paramType = paramType || "System.String"; return mi;
  };
  const images = {}; const classPtrs = {}; const methodPtrs = {};
  const ARGC = { set_text: 1, get_text: 0, OnEnable: 0, CreateDynamicFontFromOSFont: 2, set_font: 1,
    CreateFontAsset: 1, get_fallbackFontAssets: 0, set_name: 1, get_name: 0, Add: 1, get_Count: 0, get_Item: 1 };
  const objFont = {}; let fontPtr = null, fontCreated = 0;
  // TMP fallback list persists across run()s on the same rt (the game's global list survives a script reload).
  const fallbackList = [], tmpName = {}; let listPtr = null, listCls = null, nTmp = 0;
  function getMethod(cls, name, argc) {
    const n = name.readUtf8String(), k = cls.readUtf8String().slice(4) + "::" + n;
    if (!(n in ARGC) || ARGC[n] !== argc) return rt.ptr(0);
    if (opts.noCreateFontAsset && n === "CreateFontAsset") return rt.ptr(0);
    if (opts.noListAdd && n === "Add") return rt.ptr(0);
    return methodPtrs[k] = methodPtrs[k] || methodInfo(k, (opts.paramTypes || {})[k] || (n === "CreateFontAsset" ? "UnityEngine.Font" : undefined));
  }
  // Components: object pointer -> current managed text. set_text through
  // runtime_invoke runs the (possibly hooked) setter like the real runtime.
  const objText = {};
  function runtimeInvoke(m, o, params, exc) {
    const k = Object.keys(methodPtrs).find((x) => methodPtrs[x].a === m.a) || "";
    const name = k.split("::")[1];
    if (opts.throwOn === name) { const e = rt.cstr("exception"); exc.writePointer(e); return rt.ptr(0); }
    if (name === "get_text") return objText[o.a] || rt.ptr(0);
    if (name === "set_text") {
      const args = [o, params.readPointer(), m];
      const hook = rt.hooks["@" + M[k].a]; if (hook && hook.onEnter) hook.onEnter.call({}, args);
      objText[o.a] = args[1]; return rt.ptr(0);
    }
    if (name === "CreateDynamicFontFromOSFont") { fontCreated++; rt.fontCreated = fontCreated; return fontPtr = fontPtr || mk("font"); }
    if (name === "set_font") { objFont[o.a] = params.readPointer().a; return rt.ptr(0); }
    if (name === "CreateFontAsset") { const a = mk("tmpasset" + (++nTmp)); rt.tmpCreated = nTmp; return a; }
    if (name === "get_fallbackFontAssets") return listPtr = listPtr || mk("list");
    if (name === "set_name") { tmpName[o.a] = rt.readManaged(params.readPointer()); return rt.ptr(0); }
    if (name === "get_name") return tmpName[o.a] ? rt.managed(tmpName[o.a]) : rt.ptr(0);
    if (name === "Add") { fallbackList.push(params.readPointer()); return rt.ptr(0); }
    if (name === "get_Count") { const b = Buffer.alloc(24); b.writeInt32LE(opts.badCount ? 0x7fffffff : fallbackList.length, 16); return rt.ptr(rt.alloc(b)); }
    if (name === "get_Item") return fallbackList[params.readPointer().readS32()] || rt.ptr(0);
    return rt.ptr(0);
  }
  const objClass = (o) => (listPtr && o.a === listPtr.a) ? (listCls = listCls || (classPtrs["System.Collections.Generic.List"] = mk("cls:System.Collections.Generic.List"))) : rt.ptr(0);
  if (kind === "il2cpp") {
    Object.assign(impls, {
      il2cpp_domain_get: () => objs.domain || mk("domain"),
      il2cpp_thread_attach: () => rt.ptr(1),
      il2cpp_domain_get_assemblies: (dom, sizeP) => {
        const names = Object.keys(classes); sizeP.writeUSize(names.length);
        const arr = Buffer.alloc(8 * names.length);
        names.forEach((n, i) => { images[n] = images[n] || mk("img:" + n); arr.writeBigUInt64LE(BigInt(images[n].a), i * 8); });
        return rt.ptr(rt.alloc(arr));
      },
      il2cpp_assembly_get_image: (a) => a,
      il2cpp_image_get_name: (img) => rt.cstr(img.readUtf8String().slice(4) + ".dll"),
      il2cpp_class_from_name: (img, ns, name) => {
        const asm = img.readUtf8String().slice(4), k = ns.readUtf8String() + "." + name.readUtf8String();
        if (!(classes[asm] || []).some(([a, b]) => a + "." + b === k)) return rt.ptr(0);
        return classPtrs[k] = classPtrs[k] || mk("cls:" + k);
      },
      il2cpp_class_get_method_from_name: (cls, name, argc) => getMethod(cls, name, argc),
      il2cpp_method_get_param: (m) => rt.cstr((Object.values(methodPtrs).find((x) => x.a === m.a) || {}).paramType || "System.String"),
      il2cpp_type_get_name: (t) => t,
      il2cpp_string_new_utf16: (buf, len) => newStr(buf, len),
      il2cpp_string_chars: (s) => s.add(20),
      il2cpp_string_length: (s) => s.add(16).readS32(),
      il2cpp_gchandle_new: () => 1,
      il2cpp_object_get_class: objClass,
      il2cpp_runtime_invoke: (m, o, params, exc) => runtimeInvoke(m, o, params, exc),
    });
  } else {
    const loaded = Object.keys(classes).concat("UnityEngine.CoreModule");
    Object.assign(impls, {
      mono_get_root_domain: () => objs.domain || mk("domain"),
      mono_thread_attach: () => rt.ptr(1),
      mono_image_loaded: (n) => { const nm = n.readUtf8String(); if (!loaded.includes(nm)) return rt.ptr(0); return images[nm] = images[nm] || mk("img:" + nm); },
      mono_class_from_name: impls.il2cpp_class_from_name,
      mono_class_get_method_from_name: null,
      mono_compile_method: (m) => M[Object.keys(methodPtrs).find((k) => methodPtrs[k].a === m.a)],
      mono_string_new_utf16: (dom, buf, len) => newStr(buf, len),
      mono_string_chars: (s) => s.add(20),
      mono_string_length: (s) => s.add(16).readS32(),
      mono_gchandle_new: () => 1,
      mono_object_get_class: objClass,
      mono_method_signature: (m) => m,
      mono_signature_get_params: (sg, it) => {   // param 0 = declared type, param 1 = int, then end
        const n = it.readPointer().a, ty = (Object.values(methodPtrs).find((x) => x.a === sg.a) || {}).paramType || "System.String";
        if (n >= 2) return rt.ptr(0);
        it.writePointer(rt.ptr(n + 1)); return rt.cstr(n === 0 ? ty : "System.Int32");
      },
      mono_type_get_name: (t) => t,
    });
    impls.mono_class_from_name = (img, ns, name) => {
      const asm = img.readUtf8String().slice(4), k = ns.readUtf8String() + "." + name.readUtf8String();
      if (!(classes[asm] || []).some(([a, b]) => a + "." + b === k)) return rt.ptr(0);
      return classPtrs[k] = classPtrs[k] || mk("cls:" + k);
    };
    impls.mono_class_get_method_from_name = (cls, name, argc) => getMethod(cls, name, argc);
    impls.mono_runtime_invoke = (m, o, params, exc) => runtimeInvoke(m, o, params, exc);
  }
  if (opts.noMonoSig) { delete impls.mono_method_signature; delete impls.mono_signature_get_params; delete impls.mono_type_get_name; }
  rt = makeRuntime(opts.exports || [], impls);
  rt.managed = (s) => { const buf = rt.sandbox.Memory.allocUtf16String(s); return newStr(buf, s.length); };
  rt.readManaged = (p) => p.add(20).readUtf16String(p.add(16).readS32());
  rt.setter = (key) => rt.hooks["@" + (M[key] || { a: -1 }).a];
  let nObj = 0;
  rt.component = (text) => { const o = rt.ptr(0x500000 + (++nObj) * 64); objText[o.a] = rt.managed(text); return o; };
  rt.tmpCreated = 0; rt.tmpFallback = () => fallbackList.map((p) => tmpName[p.a]);
  rt.fontCreated = 0; rt.fontOf = (o) => objFont[o.a] || 0;
  rt.textOf = (o) => rt.readManaged(objText[o.a]);
  return rt;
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

// ---- font option plumbing ---------------------------------------------------
const { normalizeFontSpec } = require("../src/runtime/frida-ctrl");
ok(normalizeFontSpec() === null && normalizeFontSpec(false) === null, "normalizeFontSpec: off by default");
ok(JSON.stringify(normalizeFontSpec(true)) === '{"name":"Segoe UI","tmp":true}', "normalizeFontSpec: true -> default font");
ok(JSON.stringify(normalizeFontSpec("Arial")) === '{"name":"Arial","tmp":true}', "normalizeFontSpec: string name");
ok(normalizeFontSpec({name:"X",tmp:false}).tmp === false, "normalizeFontSpec: tmp opt-out");
let t=false; try{normalizeFontSpec({name:""});}catch(e){t=true;} ok(t, "normalizeFontSpec: rejects empty name");
ok(/var NAHOOK_FONT = null;/.test(buildInjectScript(MAP,"utf8").js), "buildInjectScript: NAHOOK_FONT null by default");
ok(/var NAHOOK_FONT = \{"name":"Segoe UI","tmp":true\};/.test(buildInjectScript(MAP,"utf8",true).js), "buildInjectScript: NAHOOK_FONT set when requested");
ok(/var NAHOOK_VI = "[^"]*đ[^"]*";/.test(buildInjectScript(MAP,"utf8").js), "buildInjectScript: NAHOOK_VI letters emitted");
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
  const tm = require("../src/core/template-match");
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
  run(fs.readFileSync(path.join(__dirname, "..", "src", "runtime", "hooks", "lua.js"), "utf8"), r2);
  call(r2.hooks.lua_tolstring, [ptr0(r2), ptr0(r2), r2.sizeT(11)], r2.retval(r2.cstr("Hello worldXXXX")));
  const cap = r2.sent.find((m) => m.type === "string");
  ok(cap && cap.text === "Hello world", "lua.js: capture length read from size_t* out-param");
}

// ---- Unity UI text setters (IL2CPP + Mono) ----------------------------------
for (const kind of ["il2cpp", "mono"]) {
  // capture mode
  const u = fakeUnity(kind);
  run(buildUnityCaptureScript(), u);
  u.runTimers(20);
  const tSet = u.setter("UnityEngine.UI.Text::set_text"), tmpSet = u.setter("TMPro.TMP_Text::set_text"), meshSet = u.setter("UnityEngine.TextMesh::set_text");
  ok(tSet && tmpSet && meshSet, kind + ": Text / TMP_Text / TextMesh setters hooked by name");
  const rep = u.sent.find((m) => /setters:/.test(m.text || ""));
  ok(rep && rep.text.indexOf(kind) >= 0 && /capture hook/.test(rep.text), kind + ": hook reports runtime + setters");
  const a1 = [u.ptr(0x77), u.managed("New Game"), u.ptr(0)];
  call(tmpSet, a1);
  call(tmpSet, [u.ptr(0x77), u.managed("New Game"), u.ptr(0)]);
  call(tSet, [u.ptr(0x77), u.managed("12345"), u.ptr(0)]);
  const caps = u.sent.filter((m) => m.type === "string");
  ok(caps.length === 1 && caps[0].text === "New Game" && caps[0].fn === "TMPro.TMP_Text::set_text", kind + ": capture sends UI text once (dedup, numbers ignored)");

  // inject mode (same map as the Lua/Mono tests + Unity strings)
  const u2 = fakeUnity(kind);
  run(buildInjectScript({ strings: MAP.strings.concat([{ key: "New Game", value: "Trò chơi mới" }, { key: "HP: {0}/{1}", value: "Máu: {0}/{1}" }]) }, "utf8").js, u2);
  u2.runTimers(20);
  const set2 = u2.setter("TMPro.TMP_Text::set_text");
  const a2 = [u2.ptr(0x77), u2.managed("New Game"), u2.ptr(0)];
  call(set2, a2);
  ok(u2.readManaged(a2[1]) === "Trò chơi mới", kind + ": inject replaces the managed string argument");
  const a3 = [u2.ptr(0x77), u2.managed("HP: 40/100"), u2.ptr(0)];
  call(u2.setter("UnityEngine.UI.Text::set_text"), a3);
  ok(u2.readManaged(a3[1]) === "Máu: 40/100", kind + ": templates work for Unity text");
  const a4 = [u2.ptr(0x77), u2.managed("Brand new line"), u2.ptr(0)];
  const before = a4[1].a; call(set2, a4);
  ok(a4[1].a === before && u2.sent.some((m) => m.type === "miss" && m.text === "Brand new line"), kind + ": untranslated UI text reported as miss, left unchanged");
  const a5 = [u2.ptr(0x77), u2.managed("New Game"), u2.ptr(0)]; call(set2, a5);
  ok(a5[1].a === a2[1].a, kind + ": translated managed string pinned + reused");

  // prefab/scene text: OnEnable -> get_text -> set_text(translation)
  const en2 = u2.setter("TMPro.TextMeshProUGUI::OnEnable");
  ok(!!en2, kind + ": TextMeshProUGUI.OnEnable hooked");
  const comp = u2.component("New Game");
  call(en2, [comp]);
  ok(u2.textOf(comp) === "Trò chơi mới", kind + ": OnEnable translates text that never went through set_text");
  const missesBefore = u2.sent.filter((m) => m.type === "miss").length;
  call(en2, [comp]);   // already translated: no change, no miss for the Vietnamese text
  ok(u2.textOf(comp) === "Trò chơi mới" && u2.sent.filter((m) => m.type === "miss").length === missesBefore, kind + ": translated text is not re-translated nor reported as untranslated");
  const c2 = u.component("Options Menu"); call(u.setter("TMPro.TextMeshProUGUI::OnEnable"), [c2]);
  ok(u.sent.some((m) => m.type === "string" && m.text === "Options Menu" && /OnEnable/.test(m.fn)), kind + ": capture mode reports prefab text via OnEnable");
}
{
  const u = fakeUnity("il2cpp", { throwOn: "get_text" });
  run(buildInjectScript({ strings: [{ key: "New Game", value: "Trò chơi mới" }] }, "utf8").js, u); u.runTimers(20);
  const comp = u.component("New Game");
  let threw = false; try { call(u.setter("TMPro.TextMeshProUGUI::OnEnable"), [comp]); } catch (e) { threw = true; }
  ok(!threw && u.textOf(comp) === "New Game", "il2cpp: managed exception in get_text is contained (text unchanged)");
}
{
  // il2cpp: overload whose parameter is not System.String must not be hooked
  const u = fakeUnity("il2cpp", { paramTypes: { "TMPro.TMP_Text::set_text": "System.Char[]" } });
  run(buildUnityCaptureScript(), u); u.runTimers(20);
  ok(!u.setter("TMPro.TMP_Text::set_text") && u.setter("UnityEngine.UI.Text::set_text"), "il2cpp: non-string parameter overload skipped");
  // no Unity runtime at all: reports NONE after polling, no crash
  const n = makeRuntime([]);
  run(buildUnityCaptureScript(), n); n.runTimers(200);
  ok(n.sent.some((m) => /no Unity runtime found .*NONE/.test(m.text || "")), "unity hook without a Unity runtime reports NONE");
  // late-loading assembly (TextMeshPro appears after first report)
  const late = fakeUnity("il2cpp", { classes: { "UnityEngine.UI": [["UnityEngine.UI", "Text"]] } });
  run(buildUnityCaptureScript(), late); late.runTimers(15);
  ok(late.setter("UnityEngine.UI.Text::set_text") && !late.setter("TMPro.TMP_Text::set_text"), "unity: partial setup when only UnityEngine.UI is loaded");
}

{
  // UGUI font override (opt-in)
  for (const kind of ["il2cpp", "mono"]) {
    const uf = fakeUnity(kind);
    run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"},{key:"Quit",value:"Quit game"}]},"utf8",true).js, uf);
    uf.runTimers(20);
    const c = uf.ptr(0x111); const aF=[c, uf.managed("New Game"), uf.ptr(0)]; call(uf.setter("UnityEngine.UI.Text::set_text"), aF);
    ok(uf.fontOf(c) && uf.fontCreated === 1, kind+": UGUI diacritic label gets the override font (created once)");
    const c2 = uf.ptr(0xABC); const a2=[c2, uf.managed("Quit"), uf.ptr(0)]; call(uf.setter("UnityEngine.UI.Text::set_text"), a2);
    ok(!uf.fontOf(c2), kind+": ASCII-only translation keeps the original font");
    const c5 = uf.component("New Game"); call(uf.setter("UnityEngine.UI.Text::OnEnable"), [c5]);
    ok(uf.fontOf(c5) === uf.fontOf(c) && uf.fontCreated === 1, kind+": OnEnable path shares the one font");
    const uoff = fakeUnity(kind); run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8").js, uoff); uoff.runTimers(20);
    const c3=uoff.component("New Game"); call(uoff.setter("UnityEngine.UI.Text::set_text"),[c3,uoff.managed("New Game"),uoff.ptr(0)]);
    ok(!uoff.fontOf(c3), kind+": font off by default -> no set_font");
    const unofont = fakeUnity(kind,{classes:{"UnityEngine.UI":[["UnityEngine.UI","Text"]]}});
    run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, unofont); unofont.runTimers(20);
    const c4=unofont.component("New Game"); let thr=false; try{ const a4=[c4,unofont.managed("New Game"),unofont.ptr(0)]; call(unofont.setter("UnityEngine.UI.Text::set_text"),a4); ok(unofont.readManaged(a4[1])==="Trò chơi mới", kind+": text injected even without Font API"); }catch(e){thr=true;} ok(!thr && !unofont.fontOf(c4), kind+": UGUI override no-ops when Font API missing");
  }
}

{
  // il2cpp: CreateDynamicFontFromOSFont(string[], int) overload must not be used
  const ua = fakeUnity("il2cpp", { paramTypes: { "UnityEngine.Font::CreateDynamicFontFromOSFont": "System.String[]" } });
  run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, ua); ua.runTimers(20);
  const ca = ua.component("New Game"); const aa = [ca, ua.managed("New Game"), ua.ptr(0)];
  call(ua.setter("UnityEngine.UI.Text::set_text"), aa);
  ok(ua.fontCreated === 0 && !ua.fontOf(ca) && ua.readManaged(aa[1]) === "Trò chơi mới", "il2cpp: string[] font overload skipped, text still injected");
  // mono: same overload gap, closed via mono signature introspection
  const um = fakeUnity("mono", { paramTypes: { "UnityEngine.Font::CreateDynamicFontFromOSFont": "System.String[]" } });
  run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, um); um.runTimers(20);
  const cm = um.component("New Game"); const am = [cm, um.managed("New Game"), um.ptr(0)];
  call(um.setter("UnityEngine.UI.Text::set_text"), am);
  ok(um.fontCreated === 0 && !um.fontOf(cm) && um.readManaged(am[1]) === "Trò chơi mới", "mono: string[] font overload skipped, text still injected");
  // mono without signature APIs: fail closed for the font, text still injected
  const un = fakeUnity("mono", { noMonoSig: true });
  run(buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",true).js, un); un.runTimers(20);
  const cn = un.component("New Game"); const an = [cn, un.managed("New Game"), un.ptr(0)];
  call(un.setter("UnityEngine.UI.Text::set_text"), an);
  ok(!un.fontCreated && !un.fontOf(cn) && un.readManaged(an[1]) === "Trò chơi mới", "mono: no signature APIs -> font fails closed, text still injected");
}

{
  // TextMeshPro global fallback (B2)
  for (const kind of ["il2cpp", "mono"]) {
    const J = (o) => buildInjectScript({strings:[{key:"New Game",value:"Trò chơi mới"}]},"utf8",o).js;
    const ut = fakeUnity(kind);
    run(J(true), ut); ut.runTimers(20);
    const ct = ut.component("New Game"); call(ut.setter("TMPro.TMP_Text::set_text"),[ct,ut.managed("New Game"),ut.ptr(0)]);
    ok(ut.tmpFallback().length === 1 && ut.tmpFallback()[0] === "NAHOOK-VI" && ut.tmpCreated === 1, kind+": TMP fallback asset added once, tagged");
    run(J(true), ut); ut.runTimers(20);
    call(ut.setter("TMPro.TMP_Text::set_text"),[ut.component("New Game"),ut.managed("New Game"),ut.ptr(0)]);
    ok(ut.tmpFallback().length === 1 && ut.tmpCreated === 1, kind+": second inject does not duplicate the fallback");
    const un = fakeUnity(kind,{noCreateFontAsset:true});
    run(J(true), un); un.runTimers(20);
    const a=[un.ptr(0x222),un.managed("New Game"),un.ptr(0)]; call(un.setter("TMPro.TMP_Text::set_text"),a);
    ok(un.readManaged(a[1])==="Trò chơi mới" && un.tmpFallback().length===0, kind+": TMP override no-ops when CreateFontAsset is missing");
    const ul = fakeUnity(kind,{noListAdd:true}); run(J(true), ul); ul.runTimers(20);
    const al=[ul.ptr(0x333),ul.managed("New Game"),ul.ptr(0)]; call(ul.setter("TMPro.TMP_Text::set_text"),al);
    ok(ul.readManaged(al[1])==="Trò chơi mới" && ul.tmpFallback().length===0 && ul.tmpCreated===0, kind+": TMP no-ops (no asset created) when List.Add is missing");
    const ub = fakeUnity(kind,{badCount:true}); run(J(true), ub); ub.runTimers(20);
    const ab=[ub.ptr(0x444),ub.managed("New Game"),ub.ptr(0)]; call(ub.setter("TMPro.TMP_Text::set_text"),ab);
    ok(ub.readManaged(ab[1])==="Trò chơi mới" && ub.tmpFallback().length===0 && ub.tmpCreated===0, kind+": TMP no-ops on implausible list count (no unbounded loop)");
    if (kind==="il2cpp") { const uw = fakeUnity(kind,{paramTypes:{"TMPro.TMP_FontAsset::CreateFontAsset":"UnityEngine.Material"}}); run(J(true), uw); uw.runTimers(20);
      call(uw.setter("TMPro.TMP_Text::set_text"),[uw.component("New Game"),uw.managed("New Game"),uw.ptr(0)]);
      ok(uw.tmpCreated===0 && uw.tmpFallback().length===0, "il2cpp: wrong CreateFontAsset overload param type -> TMP no-ops"); }
    const u0 = fakeUnity(kind); run(J({name:"Segoe UI",tmp:false}), u0); u0.runTimers(20);
    call(u0.setter("TMPro.TMP_Text::set_text"),[u0.component("New Game"),u0.managed("New Game"),u0.ptr(0)]);
    ok(u0.tmpFallback().length===0 && u0.tmpCreated===0, kind+": tmp:false skips the TMP fallback");
  }
}

// ---- Unreal virtual pak mount (kernel32 hooks) --------------------------------
{
  const realDir = fs.mkdtempSync(path.join(os.tmpdir(), "nahook-mount-"));
  const real = path.join(realDir, "zz_na-hook_P.pak"); fs.writeFileSync(real, Buffer.alloc(1234));
  const CWD = "C:\\Games\\X\\MyGame\\Binaries\\Win64";
  const k32 = ["FindFirstFileW", "FindFirstFileExW", "FindNextFileW", "FindClose", "CreateFileW", "CreateFile2", "GetFileAttributesW", "GetFileAttributesExW"];
  let rtm;
  rtm = makeRuntime(k32, { GetCurrentDirectoryW: (n, buf) => { buf.writeUtf16String(CWD); return CWD.length; } });
  run(buildMountScript("C:\\Games\\X\\MyGame\\Content\\Paks", [{ name: "zz_na-hook_P.pak", real }]), rtm);
  ok(k32.every((n) => rtm.hooks[n]), "mount: all kernel32 file hooks installed");
  const ret = (v) => ({ v, equals(p) { return p.a === v; }, toString() { return "0x" + (v >>> 0).toString(16); }, toInt32() { return v | 0; }, replace(p) { this.v = p.a; } });
  // engine lists the Paks folder with a relative path (cwd = Binaries/Win64)
  const data = rtm.sandbox.Memory.alloc(600);
  call(rtm.hooks.FindFirstFileW, [rtm.wstr("..\\..\\Content\\Paks\\*.pak"), data], ret(0x4444));
  const ctx = {}, r1 = ret(0);
  rtm.hooks.FindNextFileW.onEnter.call(ctx, [rtm.ptr(0x4444), data]); rtm.hooks.FindNextFileW.onLeave.call(ctx, r1);
  ok(r1.v === 1 && ctx.lastError === 0 && data.add(44).readUtf16String() === "zz_na-hook_P.pak" && data.add(32).readU32() === 1234 && data.readU32() === 0x80,
    "mount: virtual pak appended to the Paks listing (name, size, attributes)");
  const ctx2 = {}, r2 = ret(0);
  rtm.hooks.FindNextFileW.onEnter.call(ctx2, [rtm.ptr(0x4444), data]); rtm.hooks.FindNextFileW.onLeave.call(ctx2, r2);
  ok(r2.v === 0, "mount: listing ends after the virtual entries");
  call(rtm.hooks.FindFirstFileW, [rtm.wstr("C:/Games/X/MyGame/Content/Paks/*.utoc"), data], ret(0x5555));
  const ctx3 = {}, r3 = ret(0); rtm.hooks.FindNextFileW.onEnter.call(ctx3, [rtm.ptr(0x5555), data]); rtm.hooks.FindNextFileW.onLeave.call(ctx3, r3);
  ok(r3.v === 0, "mount: patterns that do not match the virtual name are untouched");
  call(rtm.hooks.FindFirstFileW, [rtm.wstr("C:\\Games\\X\\MyGame\\Content\\Movies\\*"), data], ret(0x6666));
  const ctx4 = {}, r4 = ret(0); rtm.hooks.FindNextFileW.onEnter.call(ctx4, [rtm.ptr(0x6666), data]); rtm.hooks.FindNextFileW.onLeave.call(ctx4, r4);
  ok(r4.v === 0, "mount: other folders are untouched");
  for (const fnName of ["CreateFileW", "GetFileAttributesExW", "CreateFile2"]) {
    const a = [rtm.wstr("\\\\?\\C:\\Games\\X\\MyGame\\Binaries\\Win64\\..\\..\\Content\\Paks\\ZZ_NA-HOOK_P.PAK")];
    call(rtm.hooks[fnName], a);
    ok(a[0].readUtf16String() === real, "mount: " + fnName + " redirected to the real pak (\\\\?\\ prefix, .., case-insensitive)");
  }
  const other = [rtm.wstr("C:\\Games\\X\\MyGame\\Content\\Paks\\MyGame-WindowsNoEditor.pak")]; const before = other[0].a;
  call(rtm.hooks.CreateFileW, other);
  ok(other[0].a === before, "mount: real game paks are opened unchanged");
  fs.rmSync(realDir, { recursive: true, force: true });
}

// ---- capture hooks: tag_detect GDI arguments, honest unreal/godot reports ----
{
  const hooksDir = path.join(__dirname, "..", "src", "runtime", "hooks");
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
