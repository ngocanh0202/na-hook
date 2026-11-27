// na-hook - Unreal virtual pak mount (RAM only).
// Makes the engine see translation paks inside its Paks folder while the real
// files stay in the na-hook work dir. Hooks the Win32 file API the engine uses:
//   FindFirstFileW / FindFirstFileExW / FindNextFileW / FindClose  -> extra directory entries
//   CreateFileW / CreateFile2 / GetFileAttributesW / GetFileAttributesExW -> path redirect
// Must be loaded BEFORE the engine mounts paks: frida_spawn -> unreal_mount -> frida_resume.
// Host placeholders:
//   __PAKS_DIR__  absolute path of <Project>/Content/Paks
//   __VFILES__    [{ name: "zz_na-hook_P.pak", real: "C:\\...\\zz_na-hook_P.pak", size: 1234 }]
var PAKS_DIR = __PAKS_DIR__;
var VFILES = __VFILES__;
(function () {
  var getCwd = null;
  try { var gc = Module.findExportByName("kernel32.dll", "GetCurrentDirectoryW"); if (gc) getCwd = new NativeFunction(gc, "uint32", ["uint32", "pointer"]); } catch (e) {}

  function cwd() {
    if (!getCwd) return "";
    var b = Memory.alloc(2 * 1024); var n = getCwd(1024, b);
    return n ? b.readUtf16String(n) : "";
  }
  // Absolute, backslash, lower-case, no \\?\ prefix, "." and ".." resolved.
  function full(p) {
    if (!p) return "";
    p = String(p).replace(/\//g, "\\");
    if (p.indexOf("\\\\?\\") === 0) p = p.slice(4);
    if (!/^[A-Za-z]:\\/.test(p) && p.indexOf("\\\\") !== 0) p = cwd() + "\\" + p;
    var parts = p.split("\\"), out = [];
    for (var i = 0; i < parts.length; i++) {
      var s = parts[i];
      if (s === "" && i > 0) continue;
      if (s === ".") continue;
      if (s === "..") { if (out.length > 1) out.pop(); continue; }
      out.push(s);
    }
    return out.join("\\").toLowerCase();
  }
  var DIR = full(PAKS_DIR);
  var BY_PATH = {};
  VFILES.forEach(function (v) { v.real16 = Memory.allocUtf16String(v.real); BY_PATH[DIR + "\\" + v.name.toLowerCase()] = v; });

  function vfileFor(p16) {
    if (p16.isNull()) return null;
    var s; try { s = p16.readUtf16String(); } catch (e) { return null; }
    return BY_PATH[full(s)] || null;
  }
  // KernelBase first: kernel32 stubs and API-set imports (api-ms-win-core-file-*) all end there.
  function find(name) { try { return Module.findExportByName("kernelbase.dll", name) || Module.findExportByName("kernel32.dll", name); } catch (e) { return null; } }
  var hooked = [], redirects = 0, listed = 0;

  // ---- path redirection ----
  ["CreateFileW", "CreateFile2", "GetFileAttributesW", "GetFileAttributesExW"].forEach(function (n) {
    var p = find(n); if (!p) return;
    Interceptor.attach(p, { onEnter: function (args) {
      var v = vfileFor(args[0]);
      if (v) { args[0] = v.real16; redirects++; }
    } });
    hooked.push(n);
  });

  // ---- directory listing: append virtual entries when enumerating the Paks folder ----
  function globToRe(g) { return new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i"); }
  var STATE = {};   // handle -> { pending: [vfile], data: ptr }
  function fill(data, v) {
    data.writeU32(0x80);                                   // FILE_ATTRIBUTE_NORMAL
    for (var o = 4; o < 28; o += 4) data.add(o).writeU32(0); // timestamps
    data.add(28).writeU32(Math.floor(v.size / 4294967296)); // nFileSizeHigh
    data.add(32).writeU32(v.size >>> 0);                    // nFileSizeLow
    data.add(36).writeU32(0); data.add(40).writeU32(0);
    data.add(44).writeUtf16String(v.name);                  // cFileName[260]
    data.add(564).writeU16(0);                              // cAlternateFileName
  }
  function onFirst(patIdx, dataIdx) {
    return {
      onEnter: function (args) { this.pat = args[patIdx]; this.data = args[dataIdx]; },
      onLeave: function (ret) {
        try {
          var pat = this.pat.readUtf16String();
          var slash = Math.max(pat.lastIndexOf("\\"), pat.lastIndexOf("/"));
          if (slash < 0 || full(pat.slice(0, slash)) !== DIR) return;
          var re = globToRe(pat.slice(slash + 1));
          var pending = VFILES.filter(function (v) { return re.test(v.name); });
          if (!pending.length) return;
          if (ret.equals(ptr(-1))) return;      // no real match: engine Paks folders always contain the game paks
          STATE[ret.toString()] = { pending: pending, data: this.data };
        } catch (e) {}
      }
    };
  }
  var ff = find("FindFirstFileW"); if (ff) { Interceptor.attach(ff, onFirst(0, 1)); hooked.push("FindFirstFileW"); }
  var ffx = find("FindFirstFileExW"); if (ffx) { Interceptor.attach(ffx, onFirst(0, 2)); hooked.push("FindFirstFileExW"); }
  var fn = find("FindNextFileW");
  if (fn) {
    Interceptor.attach(fn, {
      onEnter: function (args) { this.h = args[0].toString(); this.data = args[1]; },
      onLeave: function (ret) {
        var st = STATE[this.h];
        if (!st || !st.pending.length || ret.toInt32() !== 0) return;
        try { fill(this.data, st.pending.shift()); ret.replace(ptr(1)); this.lastError = 0; listed++; } catch (e) {}
      }
    });
    hooked.push("FindNextFileW");
  }
  var fc = find("FindClose");
  if (fc) { Interceptor.attach(fc, { onEnter: function (args) { delete STATE[args[0].toString()]; } }); hooked.push("FindClose"); }

  send({ type: "info", text: "[unreal-mount] " + VFILES.map(function (v) { return v.name; }).join(", ") + " -> " + PAKS_DIR + " | hooks: " + (hooked.join(", ") || "NONE") });
  setInterval(function () {
    if (redirects || listed) send({ type: "info", text: "[unreal-mount] listed " + listed + "x, opened/stat " + redirects + "x" });
    redirects = 0; listed = 0;
  }, 15000);
})();
