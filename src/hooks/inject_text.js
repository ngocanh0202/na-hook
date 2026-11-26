// FridaGame - Text injection hook (replaces game strings with translations at runtime).
// Placeholders replaced by frida-ctrl.js before loading:
//   __TRANSLATION_MAP__ — JSON string of translation map { "original": "translated", ... }
//   __ENC_MODE__         — "utf8" or "utf16"

var TRANSLATION_MAP = {}; // populated from host via placeholder replacement
var ENC_MODE = "utf8";    // or "utf16"
var count = 0;
var replaced = 0;
var minLen = 3;
var okText = function(s) {
  if (!s || s.length < minLen) return false;
  if (!/[A-Za-z\u00C0-\u024F]/.test(s)) return false;
  if (/^[\\/.a-zA-Z0-9_\-]+$/.test(s) && s.indexOf(" ") < 0) return false;
  return true;
};

// Build translation map from JSON string (injected by host).
function buildMap(jsonStr) {
  try {
    var data = JSON.parse(jsonStr);
    if (!data || !Array.isArray(data.strings)) return;
    for (var i = 0; i < data.strings.length; i++) {
      var s = data.strings[i];
      if (s.key && s.value && s.value.length > 0) {
        TRANSLATION_MAP[s.key] = s.value;
      }
    }
    send({ type: "info", text: "Translation map loaded: " + Object.keys(TRANSLATION_MAP).length + " entries" });
  } catch (e) {
    send({ type: "info", text: "Error loading translation map: " + e.message });
  }
}

// Allocate new memory and write translated string. Returns pointer.
function allocTranslated(original, translated) {
  if (ENC_MODE === "utf16") {
    // Calculate UTF-16 length (code units, not bytes)
    var len = 0;
    for (var i = 0; i < translated.length; i++) {
      var code = translated.charCodeAt(i);
      len += (code >= 0xD800 && code < 0xDC00) ? 2 : 1; // surrogate pairs
    }
    var buf = Memory.alloc((len + 1) * 2);
    buf.writeUtf16String(translated);
    return buf;
  } else {
    var buf = Memory.alloc(translated.length + 1);
    buf.writeUtf8String(translated);
    return buf;
  }
}

// Read string from pointer. Returns null on failure.
function readStr(ptr, len) {
  try {
    if (ENC_MODE === "utf16") {
      return ptr.readUtf16String();
    }
    return (len > 0) ? ptr.readUtf8String(len) : ptr.readUtf8String();
  } catch (e) {
    return null;
  }
}

// Hook a function with read_len mode (onEnter captures length, onLeave reads + replaces).
function h_read_len(fnName, enc) {
  var p = null;
  try { p = Module.findExportByName(null, fnName); } catch (e) { return false; }
  if (!p) return false;
  Interceptor.attach(p, {
    onEnter: function(args) { this.len = args[2].toInt32(); },
    onLeave: function(retval) {
      try {
        var l = this.len;
        var orig = readStr(retval, l);
        if (!okText(orig)) return;
        if (TRANSLATION_MAP[orig]) {
          var translated = TRANSLATION_MAP[orig];
          var newPtr = allocTranslated(orig, translated);
          retval.replace(newPtr);
          replaced++;
        }
        count++;
      } catch (e) {}
    }
  });
  return true;
}

// Hook a function with read mode (onLeave reads result + replaces).
function h_read(fnName) {
  var p = null;
  try { p = Module.findExportByName(null, fnName); } catch (e) { return false; }
  if (!p) return false;
  Interceptor.attach(p, {
    onLeave: function(retval) {
      try {
        var orig = readStr(retval, 0);
        if (!okText(orig)) return;
        if (TRANSLATION_MAP[orig]) {
          var translated = TRANSLATION_MAP[orig];
          var newPtr = allocTranslated(orig, translated);
          retval.replace(newPtr);
          replaced++;
        }
        count++;
      } catch (e) {}
    }
  });
  return true;
}

// Hook a function with push mode (onEnter reads arg[1] + replaces).
function h_push(fnName) {
  var p = null;
  try { p = Module.findExportByName(null, fnName); } catch (e) { return false; }
  if (!p) return false;
  Interceptor.attach(p, {
    onEnter: function(args) {
      try {
        var orig = readStr(args[1], 0);
        if (!okText(orig)) return;
        if (TRANSLATION_MAP[orig]) {
          var translated = TRANSLATION_MAP[orig];
          var newPtr = allocTranslated(orig, translated);
          args[1] = newPtr;
          replaced++;
        }
        count++;
      } catch (e) {}
    }
  });
  return true;
}

// Hook a function with push_len mode (onEnter reads arg[1] with length from arg[2]).
function h_push_len(fnName) {
  var p = null;
  try { p = Module.findExportByName(null, fnName); } catch (e) { return false; }
  if (!p) return false;
  Interceptor.attach(p, {
    onEnter: function(args) {
      try {
        var l = args[2].toInt32();
        var orig = readStr(args[1], l);
        if (!okText(orig)) return;
        if (TRANSLATION_MAP[orig]) {
          var translated = TRANSLATION_MAP[orig];
          var newPtr = allocTranslated(orig, translated);
          args[1] = newPtr;
          replaced++;
        }
        count++;
      } catch (e) {}
    }
  });
  return true;
}

// ---- Lua hooks ----
(function () {
  var hooked = [];
  if (h_read_len("lua_tolstring", ENC_MODE)) hooked.push("lua_tolstring");
  if (h_read("lua_tostring")) hooked.push("lua_tostring");
  send({ type: "info", text: "Lua inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Unity Mono hooks ----
(function () {
  var hooked = [];
  if (h_push("mono_string_new")) hooked.push("mono_string_new");
  if (h_push_len("mono_string_new_len")) hooked.push("mono_string_new_len");
  send({ type: "info", text: "Unity/Mono inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Unreal FString hooks ----
(function () {
  var hooked = [];
  // Attempt to hook FString constructor / ToString
  var p = Module.findExportByName(null, "_ZNK7FString6ToWideEv");
  if (!p) p = Module.findExportByName(null, "_ZNK7FString8ToANSIEv");
  if (p) {
    Interceptor.attach(p, {
      onLeave: function (retval) {
        try {
          var orig = retval.readUtf16String();
          if (okText(orig)) {
            if (TRANSLATION_MAP[orig]) {
              var translated = TRANSLATION_MAP[orig];
              var newPtr = allocTranslated(orig, translated);
              retval.replace(newPtr);
              replaced++;
            }
            count++;
          }
        } catch (e) {}
      }
    });
    hooked.push("FString");
  }
  send({ type: "info", text: "Unreal FString inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Generic display hooks (Windows GDI) ----
(function () {
  var hooked = [];
  var dispFns = [
    { name: "DrawTextA", mode: "push_len_utf8" },
    { name: "TextOutA", mode: "push_ptr_utf8" },
    { name: "ExtTextOutA", mode: "push_ptr_utf8" }
  ];
  for (var i = 0; i < dispFns.length; i++) {
    var df = dispFns[i];
    var p = null;
    try { p = Module.findExportByName(null, df.name); } catch (e) {}
    if (!p) continue;
    Interceptor.attach(p, {
      onEnter: function (fnName, mode) {
        return function (args) {
          try {
            var orig = null;
            // arg[1] is text pointer for DrawText/TextOut/ExtTextOut
            if (mode === "push_len_utf8") {
              orig = readStr(args[1], args[2].toInt32());
            } else {
              orig = readStr(args[1], 0);
            }
            if (!okText(orig)) return;
            if (TRANSLATION_MAP[orig]) {
              var translated = TRANSLATION_MAP[orig];
              var newPtr = allocTranslated(orig, translated);
              args[1] = newPtr;
              replaced++;
            }
            count++;
          } catch (e) {}
        };
      }(df.name, df.mode)
    });
    hooked.push(df.name);
  }
  send({ type: "info", text: "Display inject hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Summary ----
setImmediate(function () {
  send({ type: "info", text: "Injection ready. Scanned: " + count + ", replaced: " + replaced });
});
