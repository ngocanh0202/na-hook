// FridaGame - Tag detection hook (auto-discovers engine, analyzes strings for UI tags).
// Reports tag patterns found in captured strings via send({type:'tags', text, tags}).
var minLen = 3;
var maxCaptures = 500000;
var count = 0;
var seen = {};

// Tag patterns to detect in game strings.
var tagPatterns = [
  { name: "placeholder_brace", re: /\{[0-9]+(?::[^}]*)?\}|\{[A-Za-z_][A-Za-z0-9_]*\}/g },
  { name: "placeholder_printf", re: /%(?:[0-9]+\$)?[-+0#]*[0-9]*(?:\.[0-9]+)?(?:hh|h|ll|l|L|z|j|t)?[diuoxXeEfFgGcsp]|%%/g },
  { name: "escape_seq", re: /\\[nrt]/g },
  { name: "bbcode", re: /\[\/?[A-Za-z_][A-Za-z0-9_]*(?:=[^\]]*)?\]/g },
  { name: "rich_text", re: /<\/?[A-Za-z][^<>]*>|<\/>/g }
];

function okText(s) {
  if (!s || s.length < minLen) return false;
  if (!/[A-Za-z\u00C0-\u024F\u0370-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF21-\uFF5A]/.test(s)) return false;
  // single tokens: keep words like "Options"; drop paths, snake_case, dotted ids, camelCase
  if (s.indexOf(" ") < 0 && /[\\/._]|[a-z][A-Z]|^[a-z0-9]+$/.test(s)) return false;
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
      // arg 2 is an OUT pointer (size_t *len), filled in by the time we leave.
      onEnter: function (a) { this.lenPtr = a[2]; },
      onLeave: function (r) {
        try {
          if (r.isNull()) return;
          var lp = this.lenPtr;
          var l = (lp && !lp.isNull()) ? lp.readUSize() : 0;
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

// ---- Generic display hooks (Windows GDI) ----
// DrawText(hdc, text, cch, ...) text=1 len=2 | TextOut(hdc, x, y, text, cch) text=3 len=4
// ExtTextOut(hdc, x, y, opts, rect, text, cch, dx) text=5 len=6.  W = UTF-16, A = ANSI.
(function () {
  var hooked = [];
  [["DrawTextA", 1, 2, "a"], ["DrawTextW", 1, 2, "w"], ["TextOutA", 3, 4, "a"], ["TextOutW", 3, 4, "w"],
   ["ExtTextOutA", 5, 6, "a"], ["ExtTextOutW", 5, 6, "w"]].forEach(function (d) {
    var p = find(d[0]);
    if (!p) return;
    Interceptor.attach(p, {
      onEnter: function (args) {
        try {
          var t = args[d[1]]; if (t.isNull()) return;
          var l = args[d[2]].toInt32();
          var s = d[3] === "w" ? (l > 0 ? t.readUtf16String(l) : t.readUtf16String())
                               : (l > 0 ? t.readUtf8String(l) : t.readUtf8String());
          if (okText(s)) rep(d[0], s);
        } catch (e) {}
      }
    });
    hooked.push(d[0]);
  });
  send({ type: "info", text: "Display tag hook. fns: " + (hooked.join(", ") || "none") });
})();

// ---- Summary ----
setImmediate(function () {
  send({ type: "info", text: "Tag analysis complete: " + count + " strings scanned" });
});
