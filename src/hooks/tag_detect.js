// FridaGame - Tag detection hook (auto-discovers engine, analyzes strings for UI tags).
// Reports tag patterns found in captured strings via send({type:'tags', text, tags}).
var minLen = 3;
var maxCaptures = 500000;
var count = 0;
var seen = {};

// Tag patterns to detect in game strings.
var tagPatterns = [
  { name: "placeholder_int", re: /\{[0-9]+\}/g },
  { name: "placeholder_printf", re: /%[0-9$.]*[diufFescxX]/g },
  { name: "newline", re: /\\n/g },
  { name: "color_tag", re: /\[[a-z]+=[^\]]*\]/gi },
  { name: "font_tag", re: /\[font=[^\]]*\]/gi },
  { name: "html_br", re: /<br\s*\/?>/gi },
  { name: "html_size", re: /<size\s*=\s*["'][^"']*["']/gi },
  { name: "escape_seq", re: /\\[nrt\\"']/g }
];

function okText(s) {
  if (!s || s.length < minLen) return false;
  if (!/[A-Za-z\u00C0-\u024F]/.test(s)) return false;
  if (/^[\\/.a-zA-Z0-9_\-]+$/.test(s) && s.indexOf(" ") < 0) return false;
  return true;
}

function analyzeTags(s) {
  var tags = [];
  for (var i = 0; i < tagPatterns.length; i++) {
    var p = tagPatterns[i];
    var m;
    var reCopy = new RegExp(p.re.source, p.re.ignoreCase ? "gi" : "g");
    while ((m = reCopy.exec(s)) !== null) {
      tags.push(m[0]);
    }
  }
  return tags.length > 0 ? [...new Set(tags)] : [];
}

function rep(fn, s) {
  if (count >= maxCaptures) return;
  if (seen[s]) return;
  seen[s] = 1;
  count++;
  var tags = analyzeTags(s);
  send({ type: "tags", fn: fn, text: s, tags: tags });
}

function find(n) {
  try { return Module.findExportByName(null, n); } catch (e) { return null; }
}

// ---- Lua hooks ----
(function () {
  var hooked = [];
  var p = find("lua_tolstring");
  if (p) {
    Interceptor.attach(p, {
      onEnter: function (a) { this.len = a[2].toInt32(); },
      onLeave: function (r) {
        try {
          var l = this.len;
          var s = (l > 0) ? r.readUtf8String(l) : r.readUtf8String();
          if (okText(s)) rep("lua_tolstring", s);
        } catch (e) {}
      }
    });
    hooked.push("lua_tolstring");
  }
  p = find("lua_tostring");
  if (p) {
    Interceptor.attach(p, {
      onLeave: function (r) {
        try { var s = r.readUtf8String(); if (okText(s)) rep("lua_tostring", s); } catch (e) {}
      }
    });
    hooked.push("lua_tostring");
  }
  send({ type: "info", text: "Lua tag hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Unity Mono hooks ----
(function () {
  var hooked = [];
  var p = find("mono_string_new");
  if (p) {
    Interceptor.attach(p, {
      onEnter: function (a) {
        try { var s = a[1].readUtf8String(); if (okText(s)) rep("mono_string_new", s); } catch (e) {}
      }
    });
    hooked.push("mono_string_new");
  }
  p = find("mono_string_new_len");
  if (p) {
    Interceptor.attach(p, {
      onEnter: function (a) {
        try { var l = a[2].toInt32(); var s = (l > 0) ? a[1].readUtf8String(l) : a[1].readUtf8String(); if (okText(s)) rep("mono_string_new_len", s); } catch (e) {}
      }
    });
    hooked.push("mono_string_new_len");
  }
  send({ type: "info", text: "Unity/Mono tag hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Unreal FString hooks ----
(function () {
  var hooked = [];
  var p = find("FString:: operator wchar_t const*()");
  if (!p) p = find("_ZNK7FString14GetCStrEv");
  if (p) {
    Interceptor.attach(p, {
      onLeave: function (r) {
        try { var s = r.readUtf16String(); if (okText(s)) rep("FString", s); } catch (e) {}
      }
    });
    hooked.push("FString");
  }
  send({ type: "info", text: "Unreal FString tag hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Generic display hooks ----
(function () {
  var hooked = [];
  // Windows GDI text functions
  var dispFns = ["DrawTextA", "DrawTextW", "TextOutA", "TextOutW", "ExtTextOutA", "ExtTextOutW"];
  for (var i = 0; i < dispFns.length; i++) {
    var p = find(dispFns[i]);
    if (p) {
      Interceptor.attach(p, {
        onEnter: function (fn) {
          return function (args) {
            try {
              // arg[1] is usually the text pointer for DrawText/TextOut
              var s = args[1].readUtf8String();
              if (okText(s)) rep(fn, s);
            } catch (e) {}
          };
        }(dispFns[i])
      });
      hooked.push(dispFns[i]);
    }
  }
  send({ type: "info", text: "Display tag hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Summary ----
setImmediate(function () {
  send({ type: "info", text: "Tag analysis complete: " + count + " strings scanned" });
});
