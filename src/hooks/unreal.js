// na-hook - Unreal Engine capture hook (EXPERIMENTAL).
// Shipping games are usually monolithic and export no engine symbols, so this
// often finds little. What it tries, honestly reported:
//   1. Modular builds (UE4-*.dll / UnrealEditor-*.dll) export MSVC-mangled
//      FText::ToString (returns const FString&; FString.Data -> TCHAR* UTF-16).
//   2. C runtime printf family (format string) and user32 MessageBoxW.
// Prefer localization files (Content/Paks/*.locres) for Unreal games.
var count = 0, maxCaptures = 500000, seen = {};
function okText(s) {
  if (!s || s.length < 3) return false;
  if (!/[A-Za-z\u00C0-\u024F\u1100-\uFFFF]/.test(s)) return false;
  return true;
}
function rep(fn, s) { if (count >= maxCaptures || seen[s]) return; seen[s] = 1; count++; send({ type: 'string', fn: fn, text: s }); }
function find(n) { try { return Module.findExportByName(null, n); } catch (e) { return null; } }
var hooked = [];

// 1. FText::ToString in modular builds
try {
  Process.enumerateModules().forEach(function (m) {
    if (!/^(UE4|UE5|UnrealEditor)-Core(UObject)?\.dll$/i.test(m.name)) return;
    m.enumerateExports().forEach(function (e) {
      if (!/^\?ToString@FText@@/.test(e.name)) return;
      Interceptor.attach(e.address, {
        onLeave: function (r) {
          try { var data = r.readPointer(); if (!data.isNull()) { var s = data.readUtf16String(); if (okText(s)) rep("FText::ToString", s); } } catch (err) {}
        }
      });
      hooked.push(m.name + "!FText::ToString");
    });
  });
} catch (e) {}

// 2. C runtime / Win32 text sinks: [name, index of the text argument, encoding]
[["printf", 0, "a"], ["sprintf", 1, "a"], ["fprintf", 1, "a"], ["wprintf", 0, "w"], ["MessageBoxW", 1, "w"]].forEach(function (d) {
  var p = find(d[0]);
  if (!p) return;
  Interceptor.attach(p, { onEnter: function (a) {
    try { var s = d[2] === "w" ? a[d[1]].readUtf16String() : a[d[1]].readUtf8String(); if (okText(s)) rep(d[0], s); } catch (e) {}
  } });
  hooked.push(d[0]);
});

send({ type: 'info', text: "Unreal hook (experimental). fns: " + (hooked.join(", ") || "NONE") +
  (hooked.some(function (h) { return h.indexOf("FText") >= 0; }) ? "" : " | no FText export (monolithic shipping build): use .locres files instead") });
