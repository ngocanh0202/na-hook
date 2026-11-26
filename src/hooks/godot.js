// FridaGame - Godot engine string hook.
// Hooks Godot's GDNative/GDExtension print and error functions.
var count = 0;
var maxCaptures = 500000;
var seen = {};
function okText(s) {
  if (!s || s.length < 3) return false;
  if (!/[A-Za-z\u00C0-\u024F\u1100-\uFFFF]/.test(s)) return false;
  return true;
}
function rep(fn, s) {
  if (count >= maxCaptures) return;
  if (seen[s]) return;
  seen[s] = 1;
  count++;
  send({ type: 'string', fn: fn, text: s });
}
function find(n) {
  try { return Module.findExportByName(null, n); } catch(e) { return null; }
}
function h(fnName, mode) {
  var p = find(fnName);
  if (!p) return false;
  if (mode === "ansi_onenter") {
    Interceptor.attach(p, {
      onEnter: function(a) {
        try {
          var s = a[1].readUtf8String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  } else if (mode === "ansi_onenter2") {
    Interceptor.attach(p, {
      onEnter: function(a) {
        try {
          var len = a[2].toInt32();
          var s = (len > 0) ? a[1].readUtf8String(len) : a[1].readUtf8String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  } else if (mode === "utf16_onenter") {
    Interceptor.attach(p, {
      onEnter: function(a) {
        try {
          var s = a[1].readUtf16String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  }
  return true;
}
var hooked = [];
// Godot GDNative/GDExtension print functions (core API)
if(h("godot_print","ansi_onenter")) hooked.push("godot_print");
if(h("godot_printerr","ansi_onenter")) hooked.push("godot_printerr");
if(h("godot_vprint","utf16_onenter")) hooked.push("godot_vprint");
if(h("godot_push_error","ansi_onenter2")) hooked.push("godot_push_error");
if(h("godot_push_warning","ansi_onenter")) hooked.push("godot_push_warning");
// Godot 4.x GDExtension API
if(h("godot_print_rich","ansi_onenter")) hooked.push("godot_print_rich");
// Common C-runtime strings (Godot games may use these)
if(h("printf","ansi_onenter")) hooked.push("printf");
if(h("sprintf","ansi_onenter2")) hooked.push("sprintf");
if(h("fprintf","ansi_onenter2")) hooked.push("fprintf");
// Godot OS debug print (Windows-specific)
if(h("OS::print_error","ansi_onenter")) hooked.push("OS::print_error");
send({type:'info',text:"Godot hook active. fns: "+(hooked.join(", ")||"NONE - no Godot exports found in this process (custom engine?)")});
