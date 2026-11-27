// na-hook - Godot capture hook (EXPERIMENTAL).
// Godot exposes its API to GDNative/GDExtension through function-pointer tables,
// not DLL exports, so there is no exported text function to hook. This only
// watches the C runtime printf family and user32 MessageBoxW. For real
// translation work use the game's .translation / CSV resources in the .pck.
var count = 0, maxCaptures = 500000, seen = {};
function okText(s) {
  if (!s || s.length < 3) return false;
  if (!/[A-Za-z\u00C0-\u024F\u1100-\uFFFF]/.test(s)) return false;
  return true;
}
function rep(fn, s) { if (count >= maxCaptures || seen[s]) return; seen[s] = 1; count++; send({ type: 'string', fn: fn, text: s }); }
function find(n) { try { return Module.findExportByName(null, n); } catch (e) { return null; } }
var hooked = [];
[["printf", 0, "a"], ["sprintf", 1, "a"], ["fprintf", 1, "a"], ["wprintf", 0, "w"], ["MessageBoxW", 1, "w"]].forEach(function (d) {
  var p = find(d[0]);
  if (!p) return;
  Interceptor.attach(p, { onEnter: function (a) {
    try { var s = d[2] === "w" ? a[d[1]].readUtf16String() : a[d[1]].readUtf8String(); if (okText(s)) rep(d[0], s); } catch (e) {}
  } });
  hooked.push(d[0]);
});
send({ type: 'info', text: "Godot hook (experimental, no engine text API exported). fns: " + (hooked.join(", ") || "NONE") + " | prefer .translation/CSV files in the .pck" });
