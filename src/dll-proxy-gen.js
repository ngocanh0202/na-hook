"use strict";
// DLL proxy generator (no Frida at play time).
//
// How it works ("DLL proxying"):
//   1. The game loads e.g. lua51.dll from its folder.
//   2. We rename the real file to lua51_orig.dll and drop our proxy in as lua51.dll.
//   3. The proxy exports *every* symbol of the original. Most are plain forwarders
//      (lua51.dll!lua_pushnumber -> lua51_orig.dll!lua_pushnumber, resolved by the
//      Windows loader, zero overhead). Only functions with a known signature are
//      implemented by us: they call the original and swap text using a
//      translation table (na-hook-translations.tsv next to the DLL).
//
// Limits: only calls that cross the DLL boundary are intercepted (calls *inside*
// the original DLL are not); the game must load the library as a separate DLL
// (statically linked Lua has nothing to proxy).

const fs = require("fs");
const path = require("path");
const pe = require("./pe");
const { TranslateModule } = require("./translate");

const TSV_NAME = "na-hook-translations.tsv";
// C++ template matcher shared with tests (kept in sync with src/template-match.js).
const MATCHER_CPP_PATH = path.join(__dirname, "proxy-template-match.cpp");
const LOG_NAME = "na-hook-proxy.log";

// Functions we know how to intercept safely (all __cdecl on x86).
const SUPPORTED = {
  lua_tolstring: {
    typedef: "const char* (*)(void* L, int idx, size_t* len)",
    body: (o) => `extern "C" const char* proxy_lua_tolstring(void* L, int idx, size_t* len) {
  ensureInit();
  size_t n = 0;
  const char* s = ${o}(L, idx, &n);
  if (len) *len = n;
  const std::string* t = lookup(s, n);
  if (!t) return s;
  if (len) *len = t->size();
  return t->c_str();   // stored in g_map, valid for the process lifetime
}`,
  },
  luaL_checklstring: {
    typedef: "const char* (*)(void* L, int arg, size_t* len)",
    body: (o) => `extern "C" const char* proxy_luaL_checklstring(void* L, int arg, size_t* len) {
  ensureInit();
  size_t n = 0;
  const char* s = ${o}(L, arg, &n);
  if (len) *len = n;
  const std::string* t = lookup(s, n);
  if (!t) return s;
  if (len) *len = t->size();
  return t->c_str();
}`,
  },
  mono_string_new: {
    typedef: "void* (*)(void* domain, const char* text)",
    body: (o) => `extern "C" void* proxy_mono_string_new(void* domain, const char* text) {
  ensureInit();
  const std::string* t = text ? lookup(text, strlen(text)) : nullptr;
  return ${o}(domain, t ? t->c_str() : text);
}`,
  },
  mono_string_new_len: {
    typedef: "void* (*)(void* domain, const char* text, unsigned int len)",
    body: (o) => `extern "C" void* proxy_mono_string_new_len(void* domain, const char* text, unsigned int len) {
  ensureInit();
  const std::string* t = lookup(text, len);
  if (t) return ${o}(domain, t->c_str(), (unsigned int)t->size());
  return ${o}(domain, text, len);
}`,
  },
  mono_string_new_wrapper: {
    typedef: "void* (*)(const char* text)",
    body: (o) => `extern "C" void* proxy_mono_string_new_wrapper(const char* text) {
  ensureInit();
  const std::string* t = text ? lookup(text, strlen(text)) : nullptr;
  return ${o}(t ? t->c_str() : text);
}`,
  },
};

function cIdent(s) { return String(s).replace(/[^A-Za-z0-9_]/g, "_"); }
function wlit(s) { return "L\"" + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + "\""; }

class DllProxyGenerator {
  constructor() {}

  /** Which of `exports` (names) we can intercept. */
  supportedIn(exportNames) { return Object.keys(SUPPORTED).filter((f) => exportNames.includes(f)); }

  /**
   * Generate a complete proxy project.
   * @param {object} o
   *   originalDll      path to the game's real DLL (e.g. ...\lua51.dll)  [required]
   *   functions        names to intercept (default: every supported one it exports)
   *   translationFile  translations.json -> written as na-hook-translations.tsv
   *   outDir           output folder (default: <dll dir>/na-hook-proxy)
   * @returns summary { outDir, dllName, origName, bits, intercepted, forwarded, noname, files, warnings }
   */
  generate(o) {
    if (!o || !o.originalDll) throw new Error("originalDll is required (path to the game DLL to proxy, e.g. lua51.dll)");
    const dllPath = path.resolve(o.originalDll);
    if (!fs.existsSync(dllPath)) throw new Error("DLL not found: " + dllPath);
    const ex = pe.getExports(dllPath);
    if (!ex.exports.length) throw new Error("no named exports in " + path.basename(dllPath) + " — nothing to proxy");
    const names = ex.exports.map((e) => e.name);
    const warnings = [];

    let fns = Array.isArray(o.functions) && o.functions.length ? o.functions.slice() : this.supportedIn(names);
    for (const f of fns) {
      if (!SUPPORTED[f]) throw new Error("unsupported function '" + f + "' (signature unknown). Supported: " + Object.keys(SUPPORTED).join(", "));
      if (!names.includes(f)) throw new Error("'" + f + "' is not exported by " + path.basename(dllPath));
    }
    if (!fns.length) throw new Error(path.basename(dllPath) + " exports none of the supported functions (" + Object.keys(SUPPORTED).join(", ") + ")");

    const dllName = path.basename(dllPath);                 // lua51.dll
    const base = dllName.replace(/\.dll$/i, "");            // lua51
    const origBase = cIdent(base) + "_orig";                // lua51_orig (identifier-safe for .def forwarders)
    const origName = origBase + ".dll";
    const outDir = path.resolve(o.outDir || path.join(path.dirname(dllPath), "na-hook-proxy"));
    fs.mkdirSync(outDir, { recursive: true });

    const files = {};
    files[base + "_proxy.cpp"] = this._cpp({ fns, origName, dllName });
    files[base + ".def"] = this._def({ ex, fns, base, origBase, warnings });
    files["build.bat"] = this._buildBat({ base, bits: ex.bits });
    files["install.bat"] = this._installBat({ dllName, origName, gameDir: path.dirname(dllPath) });
    files["uninstall.bat"] = this._uninstallBat({ dllName, origName, gameDir: path.dirname(dllPath) });
    files["README.txt"] = this._readme({ dllName, origName, fns, bits: ex.bits });

    let tsvCount = null;
    if (o.translationFile) {
      const t = new TranslateModule();
      const entries = t.readFile(path.resolve(o.translationFile)).strings;
      tsvCount = t.exportProxyTSV(entries, path.join(outDir, TSV_NAME));
    } else warnings.push("no translation file given: create " + TSV_NAME + " later with export_translations (format proxy_tsv)");

    for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(outDir, n), c.replace(/\r?\n/g, "\r\n"), "utf8");
    if (ex.dll && ex.dll.toLowerCase() !== dllName.toLowerCase()) warnings.push("export table names the DLL '" + ex.dll + "' (file is " + dllName + ")");

    return { outDir, dllName, origName, bits: ex.bits, intercepted: fns,
             forwarded: names.length - fns.length, noname: ex.noname.length,
             translations: tsvCount, files: Object.keys(files).concat(tsvCount != null ? [TSV_NAME] : []), warnings };
  }

  _cpp({ fns, origName, dllName }) {
    const decl = fns.map((f) => `typedef ${SUPPORTED[f].typedef.replace("(*)", "(*t_" + f + ")")};\nstatic t_${f} o_${f} = nullptr;`).join("\n");
    const resolve = fns.map((f) => `    o_${f} = (t_${f})(void*)GetProcAddress(g_orig, "${f}");\n    if (!o_${f}) logf("missing export in original: ${f}");`).join("\n");
    const bodies = fns.map((f) => SUPPORTED[f].body("o_" + f)).join("\n\n");
    return `// na-hook DLL proxy for ${dllName} — generated, do not edit by hand.
// Forwards every export to ${origName}; intercepts: ${fns.join(", ")}.
// Translations: ${TSV_NAME} (UTF-8, key<TAB>value per line) next to this DLL.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <cstdarg>
#include <cstring>
#include <cstdlib>
#include <string>
#include <vector>
#include <map>
#include <deque>
#include <algorithm>
#include <unordered_map>
#include <unordered_set>

static HMODULE g_self = nullptr;
static HMODULE g_orig = nullptr;
static INIT_ONCE g_once = INIT_ONCE_STATIC_INIT;
static std::unordered_map<std::string, std::string> g_map;   // read-only after init
static std::wstring g_dir;

${decl}

${fs.readFileSync(MATCHER_CPP_PATH, "utf8").replace(/\r\n/g, "\n")}

// Results of template matches are unbounded ("Diem: 1", "Diem: 2", ...): keep
// the most recent DYN_MAX strings alive (pointers handed to the game must stay valid).
static SRWLOCK g_dynLock = SRWLOCK_INIT;
static std::unordered_set<std::string> g_dyn;
static std::deque<std::string> g_dynOrder;
static const size_t DYN_MAX = 20000;

static void logf(const char* fmt, ...) {
  FILE* f = _wfopen((g_dir + L"\\\\${LOG_NAME}").c_str(), L"ab");
  if (!f) return;
  va_list ap; va_start(ap, fmt); vfprintf(f, fmt, ap); va_end(ap);
  fputs("\\r\\n", f); fclose(f);
}

static std::string unescape(const std::string& s) {
  std::string r; r.reserve(s.size());
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '\\\\' && i + 1 < s.size()) {
      char c = s[++i];
      r += (c == 'n') ? '\\n' : (c == 't') ? '\\t' : (c == 'r') ? '\\r' : c;
    } else r += s[i];
  }
  return r;
}

static size_t loadTranslations(const std::wstring& file) {
  FILE* f = _wfopen(file.c_str(), L"rb");
  if (!f) return 0;
  std::string data; char buf[65536]; size_t n;
  while ((n = fread(buf, 1, sizeof buf, f)) > 0) data.append(buf, n);
  fclose(f);
  if (data.size() >= 3 && (unsigned char)data[0] == 0xEF && (unsigned char)data[1] == 0xBB && (unsigned char)data[2] == 0xBF) data.erase(0, 3);
  size_t pos = 0;
  while (pos < data.size()) {
    size_t eol = data.find('\\n', pos); if (eol == std::string::npos) eol = data.size();
    std::string line = data.substr(pos, eol - pos); pos = eol + 1;
    if (!line.empty() && line.back() == '\\r') line.pop_back();
    size_t tab = line.find('\\t');
    if (tab == std::string::npos || tab == 0 || tab + 1 >= line.size()) continue;
    std::string k = unescape(line.substr(0, tab)), v = unescape(line.substr(tab + 1));
    tplAdd(k, v);
    g_map[k] = v;
  }
  tplFinalize();
  return g_map.size();
}

static BOOL CALLBACK initOnce(PINIT_ONCE, PVOID, PVOID*) {
  wchar_t p[MAX_PATH * 4];
  DWORD len = GetModuleFileNameW(g_self, p, (DWORD)(sizeof p / sizeof p[0]));
  std::wstring self(p, len);
  size_t slash = self.find_last_of(L"\\\\/");
  g_dir = (slash == std::wstring::npos) ? L"." : self.substr(0, slash);
  g_orig = LoadLibraryW((g_dir + ${wlit("\\" + origName)}).c_str());
  if (!g_orig) { logf("FATAL: cannot load ${origName} (error %lu)", GetLastError()); return TRUE; }
${resolve}
  size_t count = loadTranslations(g_dir + ${wlit("\\" + TSV_NAME)});
  logf("na-hook proxy ready: %u translations (%u templates), intercepting ${fns.join(", ")}", (unsigned)count, (unsigned)g_tpls.size());
  return TRUE;
}

// Lazy init on first intercepted call (never LoadLibrary inside DllMain).
static void ensureInit() { InitOnceExecuteOnce(&g_once, initOnce, nullptr, nullptr); }

static const std::string* lookup(const char* s, size_t n) {
  if (!s || !n || g_map.empty()) return nullptr;
  std::string key(s, n);
  auto it = g_map.find(key);
  if (it != g_map.end()) return &it->second;
  if (g_tpls.empty()) return nullptr;
  std::string out;
  if (!tplTranslate(key, out)) return nullptr;
  AcquireSRWLockExclusive(&g_dynLock);
  auto ins = g_dyn.insert(out);
  if (ins.second) {
    g_dynOrder.push_back(out);
    if (g_dynOrder.size() > DYN_MAX) { g_dyn.erase(g_dynOrder.front()); g_dynOrder.pop_front(); }
  }
  const std::string* r = &*ins.first;   // node-based set: address stays valid until evicted
  ReleaseSRWLockExclusive(&g_dynLock);
  return r;
}

${bodies}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) { g_self = h; DisableThreadLibraryCalls(h); }
  return TRUE;
}
`;
  }

  _def({ ex, fns, base, origBase, warnings }) {
    const L = [`LIBRARY "${base}"`, "EXPORTS"];
    for (const e of ex.exports) {
      if (!/^[A-Za-z_?@$][A-Za-z0-9_?@$]*$/.test(e.name)) { warnings.push("skipped export with unusual name: " + e.name); continue; }
      const target = fns.includes(e.name) ? "proxy_" + e.name : origBase + "." + e.name;
      L.push(`  ${e.name}=${target} @${e.ordinal}`);
    }
    for (const ord of ex.noname) L.push(`  __na_hook_ord${ord}=${origBase}.#${ord} @${ord} NONAME`);
    if (ex.noname.length) warnings.push(ex.noname.length + " ordinal-only export(s) forwarded by ordinal (MSVC syntax; MinGW may not support it)");
    return L.join("\n") + "\n";
  }

  _buildBat({ base, bits }) {
    const arch = bits === 32 ? "x86" : "x64";
    const mingw = bits === 32 ? "i686-w64-mingw32-g++" : "x86_64-w64-mingw32-g++";
    return `@echo off
setlocal
cd /d "%~dp0"
REM Builds ${base}.dll (${arch}) — MUST match the game's architecture.
set "VSWHERE=%ProgramFiles(x86)%\\Microsoft Visual Studio\\Installer\\vswhere.exe"
if exist "%VSWHERE%" (
  for /f "usebackq delims=" %%i in (\`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath\`) do set "VSDIR=%%i"
)
if defined VSDIR (
  call "%VSDIR%\\VC\\Auxiliary\\Build\\vcvarsall.bat" ${arch} >nul || goto mingw
  cl /nologo /LD /O2 /EHsc /utf-8 /MT ${base}_proxy.cpp /link /DEF:${base}.def /OUT:${base}.dll || goto fail
  goto ok
)
:mingw
where ${mingw} >nul 2>nul && (set "GXX=${mingw}") || (where g++ >nul 2>nul && set "GXX=g++")
if not defined GXX (echo Neither MSVC nor MinGW found. Install "Desktop development with C++" or MinGW-w64.& goto fail)
%GXX% -shared -O2 -static -o ${base}.dll ${base}_proxy.cpp ${base}.def || goto fail
:ok
echo Built ${base}.dll. Next: run install.bat
exit /b 0
:fail
echo Build FAILED.
exit /b 1
`;
  }

  _installBat({ dllName, origName, gameDir }) {
    return `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "GAME=${gameDir}"
if not exist "%~dp0${dllName}" (echo Build first: build.bat& exit /b 1)
if not exist "%GAME%\\${origName}" (
  if not exist "%GAME%\\${dllName}" (echo Not found: %GAME%\\${dllName}& exit /b 1)
  ren "%GAME%\\${dllName}" "${origName}" || exit /b 1
  echo Renamed original -> ${origName}
)
copy /y "%~dp0${dllName}" "%GAME%\\${dllName}" >nul || exit /b 1
if exist "%~dp0${TSV_NAME}" copy /y "%~dp0${TSV_NAME}" "%GAME%\\${TSV_NAME}" >nul
echo Installed. Start the game normally; see %GAME%\\${LOG_NAME} for status.
`;
  }

  _uninstallBat({ dllName, origName, gameDir }) {
    return `@echo off
chcp 65001 >nul
setlocal
set "GAME=${gameDir}"
if not exist "%GAME%\\${origName}" (echo Nothing to uninstall.& exit /b 0)
del /f "%GAME%\\${dllName}" || exit /b 1
ren "%GAME%\\${origName}" "${dllName}" || exit /b 1
del /f "%GAME%\\${TSV_NAME}" "%GAME%\\${LOG_NAME}" 2>nul
echo Restored original ${dllName}.
`;
  }

  _readme({ dllName, origName, fns, bits }) {
    return `na-hook DLL proxy for ${dllName} (${bits || "?"}-bit)

1. build.bat      -> builds ${dllName} (MSVC or MinGW-w64, ${bits === 32 ? "x86" : "x64"})
2. install.bat    -> renames the game's ${dllName} to ${origName}, copies the proxy + ${TSV_NAME}
3. Start the game normally. Check ${LOG_NAME} in the game folder.
4. uninstall.bat  -> restores the original DLL.

Intercepted: ${fns.join(", ")}. Everything else is forwarded to ${origName}.
Keys with placeholders ("Score: %d") also translate dynamic text ("Score: 120").
Update translations: re-export ${TSV_NAME} (na-hook export_translations, format proxy_tsv) and copy it next to ${dllName}.
Note: this changes files in the game folder (reversible with uninstall.bat). A game update or
"verify files" will restore the original DLL. Never use on games with anti-cheat.
`;
  }
}

/** Find DLLs under `root` that export functions the proxy can intercept. */
function scanProxyCandidates(root, maxDepth = 4) {
  const out = [];
  (function walk(dp, d) {
    let es; try { es = fs.readdirSync(dp, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of es) {
      const full = path.join(dp, ent.name);
      if (ent.isDirectory()) { if (d < maxDepth && ent.name !== "na-hook-proxy") walk(full, d + 1); continue; }
      if (!/\.dll$/i.test(ent.name) || /_orig\.dll$/i.test(ent.name)) continue;
      try {
        const ex = pe.getExports(full);
        const sup = Object.keys(SUPPORTED).filter((f) => ex.exports.some((e) => e.name === f));
        if (sup.length) out.push({ dll: path.relative(root, full), bits: ex.bits, exports: ex.exports.length, supported: sup });
      } catch (e) { /* not a PE / no exports */ }
    }
  })(root, 0);
  return out;
}

module.exports = { DllProxyGenerator, SUPPORTED, TSV_NAME, LOG_NAME, MATCHER_CPP_PATH, scanProxyCandidates };
