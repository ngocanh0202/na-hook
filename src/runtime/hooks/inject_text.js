// na-hook - Text injection hook (replaces game strings with translations at runtime).
// The host (frida-ctrl.js buildInjectScript) substitutes these placeholders:
//   __TRANSLATION_MAP__ -> flat JSON object { "original": "translated", ... }
//   __ENC_MODE__        -> "utf8" or "utf16" (encoding of engine-level strings)

var TRANSLATION_MAP = __TRANSLATION_MAP__;
var ENC_MODE = __ENC_MODE__;
// Keys with placeholders ("Score: %d", "{0} joined") also match dynamic text.
// nahookCompileTemplates/nahookMatchTemplate come from src/core/template-match.js,
// prepended by buildInjectScript.
var TEMPLATES = nahookCompileTemplates(TRANSLATION_MAP);
var count = 0;
var replaced = 0;
var minLen = 1;

// Memory.alloc*() buffers are freed when their JS handle is garbage-collected.
// Every pointer we hand to the game must stay referenced for the lifetime of the
// script, so we cache one buffer per (encoding, text). This also avoids
// allocating on every call.
var ALLOC_CACHE = {};
// Results of template matches ("Điểm: 120") are unbounded, so they live in a
// separate cache that evicts the oldest entries after DYN_MAX distinct strings.
var DYN_CACHE = {};
var DYN_ORDER = [];
var DYN_MAX = 20000;

// Strings that passed through a hooked function but have no translation yet.
// Reported once each so the host can grow the translation file while playing.
var MISSED = {};
var missCount = 0;
var MAX_MISSES = 100000;
function reportMiss(fn, s) {
  if (MISSED[s] || missCount >= MAX_MISSES) return;
  MISSED[s] = 1; missCount++;
  send({ type: "miss", fn: fn, text: s });
}

function okText(s) {
  if (!s || s.length < minLen) return false;
  if (!/[A-Za-z\u00C0-\u024F\u0370-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF21-\uFF5A]/.test(s)) return false;
  return true;
}

function lookup(s) {
  return Object.prototype.hasOwnProperty.call(TRANSLATION_MAP, s) ? TRANSLATION_MAP[s] : null;
}

// Number of bytes `s` takes in UTF-8 (without terminator).
function utf8ByteLength(s) {
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// Returns { ptr, units } where units = bytes (utf8) or UTF-16 code units (utf16),
// excluding the NUL terminator.
function makeEntry(text, enc) {
  return (enc === "utf16")
    ? { ptr: Memory.allocUtf16String(text), units: text.length }
    : { ptr: Memory.allocUtf8String(text), units: utf8ByteLength(text) };
}
function allocText(text, enc) {
  var k = enc + "\u0000" + text;
  var hit = ALLOC_CACHE[k];
  if (hit) return hit;
  var entry = makeEntry(text, enc);
  ALLOC_CACHE[k] = entry;
  return entry;
}
function allocDynamic(text, enc) {
  var k = enc + "\u0000" + text;
  var hit = ALLOC_CACHE[k] || DYN_CACHE[k];
  if (hit) return hit;
  var entry = makeEntry(text, enc);
  DYN_CACHE[k] = entry; DYN_ORDER.push(k);
  if (DYN_ORDER.length > DYN_MAX) delete DYN_CACHE[DYN_ORDER.shift()];
  return entry;
}

function readText(p, enc, units) {
  try {
    if (!p || p.isNull()) return null;
    if (enc === "utf16") return (units > 0) ? p.readUtf16String(units) : p.readUtf16String();
    return (units > 0) ? p.readUtf8String(units) : p.readUtf8String();
  } catch (e) { return null; }
}

function find(n) {
  try { return Module.findExportByName(null, n); } catch (e) { return null; }
}

// Translate `orig`; returns allocated entry or null (and reports a miss).
function translate(orig, enc, fn) {
  if (!okText(orig)) return null;
  count++;
  var t = lookup(orig);
  if (t !== null) { replaced++; return allocText(t, enc); }
  if (TEMPLATES.length) {
    var d = nahookMatchTemplate(TEMPLATES, orig);
    if (d !== null) { replaced++; return allocDynamic(d, enc); }
  }
  reportMiss(fn, orig);
  return null;
}

// ---- Lua: const char *lua_tolstring(lua_State *L, int idx, size_t *len) ----
// Lua strings are always byte strings (UTF-8), independent of ENC_MODE.
(function () {
  var hooked = [];
  var p = find("lua_tolstring");
  if (p) {
    Interceptor.attach(p, {
      onEnter: function (args) { this.lenPtr = args[2]; },
      onLeave: function (retval) {
        try {
          var lp = this.lenPtr;
          var hasLen = lp && !lp.isNull();
          var l = hasLen ? lp.readUSize() : 0;
          var e = translate(readText(retval, "utf8", l), "utf8", "lua_tolstring");
          if (!e) return;
          retval.replace(e.ptr);
          if (hasLen) lp.writeUSize(e.units);
        } catch (err) {}
      }
    });
    hooked.push("lua_tolstring");
  }
  send({ type: "info", text: "Lua inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Unity Mono ----
// MonoString* mono_string_new(MonoDomain*, const char *utf8)
// MonoString* mono_string_new_len(MonoDomain*, const char *utf8, guint32 byte_len)
// Both take UTF-8 input; the runtime copies it, so replacing the argument is safe.
(function () {
  var hooked = [];
  var p = find("mono_string_new");
  if (p) {
    Interceptor.attach(p, {
      onEnter: function (args) {
        try {
          var e = translate(readText(args[1], "utf8", 0), "utf8", "mono_string_new");
          if (e) args[1] = e.ptr;
        } catch (err) {}
      }
    });
    hooked.push("mono_string_new");
  }
  p = find("mono_string_new_len");
  if (p) {
    Interceptor.attach(p, {
      onEnter: function (args) {
        try {
          var l = args[2].toInt32();
          var e = translate(readText(args[1], "utf8", l), "utf8", "mono_string_new_len");
          if (!e) return;
          args[1] = e.ptr;
          args[2] = ptr(e.units);
        } catch (err) {}
      }
    });
    hooked.push("mono_string_new_len");
  }
  send({ type: "info", text: "Unity/Mono inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Windows GDI (fallback for native games) ----
// A-variants take ANSI text: only safe when the translation is representable
// in the game's code page. W-variants take UTF-16 and handle Vietnamese.
//   DrawText(hdc, text, cch, rect, fmt)                 text=1 len=2 (-1 = NUL-terminated)
//   TextOut(hdc, x, y, text, cch)                       text=3 len=4
//   ExtTextOut(hdc, x, y, opts, rect, text, cch, dx)    text=5 len=6
(function () {
  var hooked = [];
  var dispFns = [
    { name: "DrawTextW",   ti: 1, li: 2, enc: "utf16" },
    { name: "TextOutW",    ti: 3, li: 4, enc: "utf16" },
    { name: "ExtTextOutW", ti: 5, li: 6, enc: "utf16" },
    { name: "DrawTextA",   ti: 1, li: 2, enc: "utf8" },
    { name: "TextOutA",    ti: 3, li: 4, enc: "utf8" },
    { name: "ExtTextOutA", ti: 5, li: 6, enc: "utf8" }
  ];
  dispFns.forEach(function (df) {
    var p = find(df.name);
    if (!p) return;
    Interceptor.attach(p, {
      onEnter: function (args) {
        try {
          var l = args[df.li].toInt32();
          var orig = readText(args[df.ti], df.enc, l);
          // ANSI APIs cannot render UTF-8: only swap in pure-ASCII translations there.
          if (df.enc === "utf8" && okText(orig)) {
            var t = lookup(orig);
            if (t === null && TEMPLATES.length) t = nahookMatchTemplate(TEMPLATES, orig);
            if (t === null) { count++; reportMiss(df.name, orig); return; }
            if (!/^[\x00-\x7F]*$/.test(t)) { count++; return; }
          }
          var e = translate(orig, df.enc, df.name);
          if (!e) return;
          // ExtTextOut with a per-glyph dx array cannot take a different length safely.
          if (df.name.indexOf("ExtTextOut") === 0 && !args[7].isNull() && e.units !== l) return;
          args[df.ti] = e.ptr;
          if (l !== -1) args[df.li] = ptr(e.units);
        } catch (err) {}
      }
    });
    hooked.push(df.name);
  });
  send({ type: "info", text: "Display inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Summary ----
send({ type: "info", text: "Injection ready (" + ENC_MODE + "): " + Object.keys(TRANSLATION_MAP).length + " entries, " + TEMPLATES.length + " templates" });
var lastStats = "";
setInterval(function () {
  var st = "inject stats: scanned " + count + ", replaced " + replaced;
  if (st !== lastStats) { lastStats = st; send({ type: "info", text: st }); }
}, 30000);
