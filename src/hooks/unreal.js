// FridaGame - Unreal Engine (C++ / FString) string hook.
// Hooks common Unreal exports that handle Unicode/Wide strings.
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
  if (mode === "utf16_onenter") {
    Interceptor.attach(p, {
      onEnter: function(a) {
        try {
          var s = a[1].readUtf16String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  } else if (mode === "utf16_onleave") {
    Interceptor.attach(p, {
      onEnter: function(a) { this.str = a[1]; },
      onLeave: function(r) {
        try {
          var s = this.str.readUtf16String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  } else if (mode === "utf16_arg2") {
    Interceptor.attach(p, {
      onEnter: function(a) {
        try {
          var len = a[2].toInt32();
          var s = (len > 0) ? a[1].readUtf16String(len) : a[1].readUtf16String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  } else if (mode === "ansi_onenter") {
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
  } else if (mode === "fstring_tostr") {
    // FString::ToString() — returns const TCHAR* (UTF-16 wide string)
    Interceptor.attach(p, {
      onLeave: function(r) {
        try {
          var s = r.readUtf16String();
          if (okText(s)) rep(fnName, s);
        } catch(e) {}
      }
    });
  } else if (mode === "fstring_assign") {
    // FString::operator=(const TCHAR*) — UTF-16 assignment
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
// FString class methods (UE4/UE5 C++ exports)
if(h("FString::ToString","fstring_tostr")) hooked.push("FString::ToString");
if(h("FString::operator=","fstring_assign")) hooked.push("FString::operator=");
// UE string conversion helpers
if(h("FString::Append","utf16_onenter")) hooked.push("FString::Append");
// Common C-runtime strings (Unreal games often use these for logging)
if(h("printf","ansi_onenter")) hooked.push("printf");
if(h("sprintf","ansi_onenter2")) hooked.push("sprintf");
if(h("fprintf","ansi_onenter2")) hooked.push("fprintf");
if(h("swprintf","utf16_onenter2")) hooked.push("swprintf");
// UE platform message box (dialog text)
if(h("FPlatformProcess::MessageBoxW","utf16_onenter")) hooked.push("FPlatformProcess::MessageBoxW");
if(h("FMessageDialog::Open","utf16_onenter")) hooked.push("FMessageDialog::Open");
// FText conversion (UE5 FText → FString)
if(h("FText::ToString","fstring_tostr")) hooked.push("FText::ToString");
send({type:'info',text:"Unreal hook active. fns: "+(hooked.join(", ")||"NONE - no Unreal exports found in this process (IL2CPP or custom engine?)")});
