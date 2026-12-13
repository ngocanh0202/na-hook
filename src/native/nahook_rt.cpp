// na-hook native runtime (nahook_rt.dll)
// Loaded into the game process by nahook_launch.exe (RAM only: the game folder is
// never touched). Reads nahook.cfg + na-hook-translations.tsv from its own folder and:
//   * Unity (IL2CPP + Mono): translates UI text setters and OnEnable (prefab text)
//   * Lua: translates lua_tolstring results
//   * Unreal: shows translation paks inside Content/Paks (virtual mount)
// Untranslated strings seen at runtime are appended to untranslated.txt (same folder).
#define _CRT_SECURE_NO_WARNINGS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdio>
#include <cstdarg>
#include <cstring>
#include <cstdlib>
#include <cstdint>
#include <cwchar>
#include <cwctype>
#include <string>
#include <vector>
#include <map>
#include <deque>
#include <algorithm>
#include <unordered_map>
#include <unordered_set>
#include "MinHook.h"

// ---------------------------------------------------------------- state ----
static HMODULE g_self = nullptr;
static std::wstring g_dir;
static std::unordered_map<std::string, std::string> g_map;      // utf-8, read-only after load
static std::unordered_set<std::string> g_outputs;               // translated values (never "untranslated")
static bool g_log = true;
static SRWLOCK g_logLock = SRWLOCK_INIT;

#include "template_match.inc"

static void logf(const char* fmt, ...) {
  if (!g_log) return;
  AcquireSRWLockExclusive(&g_logLock);
  FILE* f = _wfopen((g_dir + L"\\nahook.log").c_str(), L"ab");
  if (f) {
    SYSTEMTIME t; GetLocalTime(&t);
    fprintf(f, "%02d:%02d:%02d ", t.wHour, t.wMinute, t.wSecond);
    va_list ap; va_start(ap, fmt); vfprintf(f, fmt, ap); va_end(ap);
    fputs("\r\n", f); fclose(f);
  }
  ReleaseSRWLockExclusive(&g_logLock);
}

static std::string toUtf8(const wchar_t* w, int n) {
  if (n <= 0) return std::string();
  int len = WideCharToMultiByte(CP_UTF8, 0, w, n, nullptr, 0, nullptr, nullptr);
  std::string s(len, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, n, &s[0], len, nullptr, nullptr);
  return s;
}
static std::wstring toWide(const std::string& s) {
  if (s.empty()) return std::wstring();
  int len = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  std::wstring w(len, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], len);
  return w;
}

// ------------------------------------------------------- translations ----
static std::string unescape(const std::string& s) {
  std::string r; r.reserve(s.size());
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '\\' && i + 1 < s.size()) { char c = s[++i]; r += (c == 'n') ? '\n' : (c == 't') ? '\t' : (c == 'r') ? '\r' : c; }
    else r += s[i];
  }
  return r;
}
static std::string readFile(const std::wstring& path) {
  std::string data;
  FILE* f = _wfopen(path.c_str(), L"rb");
  if (!f) return data;
  char buf[65536]; size_t n;
  while ((n = fread(buf, 1, sizeof buf, f)) > 0) data.append(buf, n);
  fclose(f);
  if (data.size() >= 3 && (unsigned char)data[0] == 0xEF && (unsigned char)data[1] == 0xBB && (unsigned char)data[2] == 0xBF) data.erase(0, 3);
  return data;
}
static std::vector<std::string> lines(const std::string& data) {
  std::vector<std::string> out; size_t pos = 0;
  while (pos < data.size()) {
    size_t eol = data.find('\n', pos); if (eol == std::string::npos) eol = data.size();
    std::string line = data.substr(pos, eol - pos); pos = eol + 1;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    out.push_back(line);
  }
  return out;
}
static size_t loadTranslations(const std::wstring& file) {
  for (const std::string& line : lines(readFile(file))) {
    size_t tab = line.find('\t');
    if (tab == std::string::npos || tab == 0 || tab + 1 >= line.size()) continue;
    std::string k = unescape(line.substr(0, tab)), v = unescape(line.substr(tab + 1));
    tplAdd(k, v);
    g_map[k] = v;
    g_outputs.insert(v);
  }
  tplFinalize();
  return g_map.size();
}

// Dynamic (template) results: keep the last DYN_MAX alive.
static SRWLOCK g_dynLock = SRWLOCK_INIT;
static std::unordered_set<std::string> g_dyn;
static std::deque<std::string> g_dynOrder;
static const size_t DYN_MAX = 20000;

static bool g_luaTemplates = true;
static bool g_il2cppUiThread = false;

static const std::string* lookup(const std::string& key, bool templates = true) {
  if (key.empty() || g_map.empty()) return nullptr;
  auto it = g_map.find(key);
  if (it != g_map.end()) return &it->second;
  if (!templates || g_tpls.empty()) return nullptr;
  std::string out;
  if (!tplTranslate(key, out)) return nullptr;
  AcquireSRWLockExclusive(&g_dynLock);
  auto ins = g_dyn.insert(out);
  if (ins.second) {
    g_dynOrder.push_back(out);
    if (g_dynOrder.size() > DYN_MAX) { g_dyn.erase(g_dynOrder.front()); g_dynOrder.pop_front(); }
  }
  const std::string* r = &*ins.first;
  ReleaseSRWLockExclusive(&g_dynLock);
  return r;
}

// Untranslated strings -> untranslated.txt (unique, escaped like the TSV).
static SRWLOCK g_missLock = SRWLOCK_INIT;
static std::unordered_set<std::string> g_missed;
static bool hasLetter(const std::string& s) {
  for (unsigned char c : s) if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c >= 0xC3) return true;
  return false;
}
static bool g_reportMisses = true;
static void reportMiss(const std::string& s) {
  if (!g_reportMisses || !hasLetter(s) || g_outputs.count(s)) return;
  AcquireSRWLockExclusive(&g_missLock);
  bool fresh = g_missed.size() < 100000 && g_missed.insert(s).second;
  if (fresh) {
    std::string e;
    for (char c : s) { if (c == '\\') e += "\\\\"; else if (c == '\n') e += "\\n"; else if (c == '\r') e += "\\r"; else if (c == '\t') e += "\\t"; else e += c; }
    FILE* f = _wfopen((g_dir + L"\\untranslated.txt").c_str(), L"ab");
    if (f) { fwrite(e.data(), 1, e.size(), f); fputs("\n", f); fclose(f); }
  }
  ReleaseSRWLockExclusive(&g_missLock);
}

// ---------------------------------------------------------------- Lua ----
typedef const char* (*t_tolstring)(void*, int, size_t*);
static t_tolstring o_tolstring = nullptr;
static const char* d_tolstring(void* L, int idx, size_t* len) {
  size_t n = 0;
  const char* s = o_tolstring(L, idx, &n);
  if (len) *len = n;
  if (!s || !n) return s;
  std::string key(s, n);
  const std::string* t = lookup(key, g_luaTemplates);
  if (!t) { reportMiss(key); return s; }
  if (len) *len = t->size();
  return t->c_str();
}
static bool installLua() {
  static const wchar_t* mods[] = { L"lua51.dll", L"lua5.1.dll", L"lua52.dll", L"lua53.dll", L"lua54.dll", L"luajit.dll", L"lua.dll", L"xlua.dll", L"tolua.dll", L"slua.dll", nullptr };
  FARPROC p = nullptr; const wchar_t* from = L"(exe)";
  for (int i = 0; mods[i] && !p; i++) { HMODULE h = GetModuleHandleW(mods[i]); if (h) { p = GetProcAddress(h, "lua_tolstring"); from = mods[i]; } }
  if (!p) { p = GetProcAddress(GetModuleHandleW(nullptr), "lua_tolstring"); from = L"(exe)"; }
  if (!p) return false;
  if (MH_CreateHook((LPVOID)p, (LPVOID)&d_tolstring, (LPVOID*)&o_tolstring) != MH_OK || MH_EnableHook((LPVOID)p) != MH_OK) { logf("lua: hook failed"); return true; }
  logf("lua: lua_tolstring hooked in %s", toUtf8(from, (int)wcslen(from)).c_str());
  return true;
}

// -------------------------------------------------------------- Unity ----
struct UnityApi {
  bool il2cpp = false;
  void* (*domain)() = nullptr;
  void* (*attach)(void*) = nullptr;
  void* (*currentThread)() = nullptr;
  void** (*assemblies)(void*, size_t*) = nullptr;           // il2cpp
  void* (*asmImage)(void*) = nullptr;                       // il2cpp
  const char* (*imageName)(void*) = nullptr;                // il2cpp
  void* (*imageLoaded)(const char*) = nullptr;              // mono
  void* (*cls)(void*, const char*, const char*) = nullptr;
  void* (*method)(void*, const char*, int) = nullptr;
  void* (*compile)(void*) = nullptr;                        // mono
  void* (*paramType)(void*, uint32_t) = nullptr;            // il2cpp
  char* (*typeName)(void*) = nullptr;                       // il2cpp
  void* (*newStrIl)(const wchar_t*, int) = nullptr;
  void* (*newStrMono)(void*, const wchar_t*, int) = nullptr;
  wchar_t* (*chars)(void*) = nullptr;
  int (*length)(void*) = nullptr;
  uint32_t (*gcNew)(void*, int) = nullptr;
  void* (*invoke)(void*, void*, void**, void**) = nullptr;
} U;

template <class T> static bool getp(HMODULE h, const char* n, T& out) { out = (T)(void*)GetProcAddress(h, n); return out != nullptr; }

static bool resolveUnity() {
  HMODULE h = GetModuleHandleW(L"GameAssembly.dll");
  if (h && GetProcAddress(h, "il2cpp_domain_get")) {
    U.il2cpp = true;
    getp(h, "il2cpp_domain_get", U.domain); getp(h, "il2cpp_thread_attach", U.attach);
    getp(h, "il2cpp_thread_current", U.currentThread);
    getp(h, "il2cpp_domain_get_assemblies", U.assemblies); getp(h, "il2cpp_assembly_get_image", U.asmImage);
    getp(h, "il2cpp_image_get_name", U.imageName); getp(h, "il2cpp_class_from_name", U.cls);
    getp(h, "il2cpp_class_get_method_from_name", U.method); getp(h, "il2cpp_method_get_param", U.paramType);
    getp(h, "il2cpp_type_get_name", U.typeName); getp(h, "il2cpp_string_new_utf16", U.newStrIl);
    getp(h, "il2cpp_string_chars", U.chars); getp(h, "il2cpp_string_length", U.length);
    getp(h, "il2cpp_gchandle_new", U.gcNew); getp(h, "il2cpp_runtime_invoke", U.invoke);
    return U.domain && U.assemblies && U.asmImage && U.imageName && U.cls && U.method && U.newStrIl && U.chars && U.length;
  }
  static const wchar_t* monos[] = { L"mono-2.0-bdwgc.dll", L"mono-2.0-sgen.dll", L"mono.dll", nullptr };
  for (int i = 0; monos[i]; i++) {
    h = GetModuleHandleW(monos[i]);
    if (!h || !GetProcAddress(h, "mono_get_root_domain")) continue;
    U.il2cpp = false;
    getp(h, "mono_get_root_domain", U.domain); getp(h, "mono_thread_attach", U.attach);
    getp(h, "mono_image_loaded", U.imageLoaded); getp(h, "mono_class_from_name", U.cls);
    getp(h, "mono_class_get_method_from_name", U.method); getp(h, "mono_compile_method", U.compile);
    getp(h, "mono_string_new_utf16", U.newStrMono); getp(h, "mono_string_chars", U.chars);
    getp(h, "mono_string_length", U.length); getp(h, "mono_gchandle_new", U.gcNew);
    getp(h, "mono_runtime_invoke", U.invoke);
    return U.domain && U.imageLoaded && U.cls && U.method && U.compile && U.newStrMono && U.chars && U.length;
  }
  return false;
}

static thread_local bool t_busy = false;
static SRWLOCK g_strLock = SRWLOCK_INIT;
static std::unordered_map<std::string, void*> g_strCache;   // pinned managed strings

static std::string readManaged(void* s) {
  if (!s) return std::string();
  int n = U.length(s);
  if (n <= 0 || n > 100000) return std::string();
  return toUtf8(U.chars(s), n);
}
static void* newManaged(const std::string& utf8) {
  AcquireSRWLockShared(&g_strLock);
  auto it = g_strCache.find(utf8);
  void* hit = it == g_strCache.end() ? nullptr : it->second;
  ReleaseSRWLockShared(&g_strLock);
  if (hit) return hit;
  std::wstring w = toWide(utf8);
  void* obj = U.il2cpp ? U.newStrIl(w.c_str(), (int)w.size()) : U.newStrMono(U.domain(), w.c_str(), (int)w.size());
  if (obj && U.gcNew) {
    U.gcNew(obj, 1);
    AcquireSRWLockExclusive(&g_strLock); g_strCache[utf8] = obj; ReleaseSRWLockExclusive(&g_strLock);
  }
  return obj;
}
// Managed string -> translated managed string (or nullptr).
static void* translateManaged(void* str) {
  if (!str || t_busy) return nullptr;
  if (g_il2cppUiThread && U.il2cpp && !U.currentThread()) return nullptr;
  std::string s = readManaged(str);
  if (s.empty() || g_outputs.count(s)) return nullptr;
  const std::string* t = lookup(s);
  std::string wrapped;
  static const std::string open = "<nobr>", close = "</nobr>";
  if (!t && s.size() > open.size() + close.size() &&
      s.compare(0, open.size(), open) == 0 &&
      s.compare(s.size() - close.size(), close.size(), close) == 0) {
    std::string inner = s.substr(open.size(), s.size() - open.size() - close.size());
    if (const std::string* translated = lookup(inner, false)) {
      wrapped = open + *translated + close;
      t = &wrapped;
    }
  }
  if (!t) { reportMiss(s); return nullptr; }
  if (*t == s) return nullptr;
  return newManaged(*t);
}

typedef void (*t_set)(void*, void*, void*);
typedef void (*t_en)(void*, void*);
static const int SLOTS = 8;
static t_set o_set[SLOTS];
static t_en o_en[SLOTS];
static void* g_getM[SLOTS];
static void* g_setM[SLOTS];

template <int I> static void d_set(void* self, void* str, void* mi) {
  void* rep = translateManaged(str);
  o_set[I](self, rep ? rep : str, mi);
}
template <int I> static void d_en(void* self, void* mi) {
  o_en[I](self, mi);
  if (!self || t_busy || !U.invoke) return;
  void* exc = nullptr;
  void* cur = U.invoke(g_getM[I], self, nullptr, &exc);
  if (exc || !cur) return;
  void* rep = translateManaged(cur);
  if (!rep) return;
  void* params[1] = { rep };
  t_busy = true; exc = nullptr;
  U.invoke(g_setM[I], self, params, &exc);
  t_busy = false;
}
static t_set D_SET[SLOTS] = { d_set<0>, d_set<1>, d_set<2>, d_set<3>, d_set<4>, d_set<5>, d_set<6>, d_set<7> };
static t_en D_EN[SLOTS] = { d_en<0>, d_en<1>, d_en<2>, d_en<3>, d_en<4>, d_en<5>, d_en<6>, d_en<7> };
static int g_nSet = 0, g_nEn = 0;

static void* methodAddr(void* m) { return U.il2cpp ? *(void**)m : U.compile(m); }
static bool stringParam(void* m) {
  if (!U.il2cpp || !U.paramType || !U.typeName) return true;
  void* t = U.paramType(m, 0);
  if (!t) return true;
  char* n = U.typeName(t);
  return n && strcmp(n, "System.String") == 0;
}

struct SetTarget { const char *asmName, *ns, *cls; };
struct EnTarget { const char *asmName, *ns, *cls, *ownerNs, *ownerCls; };
static const SetTarget SETS[] = {
  { "UnityEngine.UI", "UnityEngine.UI", "Text" }, { "Unity.TextMeshPro", "TMPro", "TMP_Text" },
  { "UnityEngine.TextRenderingModule", "UnityEngine", "TextMesh" }, { "UnityEngine", "UnityEngine", "TextMesh" },
  { "UnityEngine.UIElementsModule", "UnityEngine.UIElements", "TextElement" },
  { "UnityEngine.IMGUIModule", "UnityEngine", "GUIContent" }, { "UnityEngine", "UnityEngine", "GUIContent" } };
static const EnTarget ENS[] = {
  { "UnityEngine.UI", "UnityEngine.UI", "Text", "UnityEngine.UI", "Text" },
  { "Unity.TextMeshPro", "TMPro", "TextMeshProUGUI", "TMPro", "TMP_Text" },
  { "Unity.TextMeshPro", "TMPro", "TextMeshPro", "TMPro", "TMP_Text" } };

static std::map<std::string, void*> images() {
  std::map<std::string, void*> out;
  if (U.il2cpp) {
    size_t n = 0; void** arr = U.assemblies(U.domain(), &n);
    for (size_t i = 0; arr && i < n; i++) {
      void* img = U.asmImage(arr[i]); if (!img) continue;
      std::string name = U.imageName(img) ? U.imageName(img) : "";
      if (name.size() > 4 && name.compare(name.size() - 4, 4, ".dll") == 0) name.resize(name.size() - 4);
      out[name] = img;
    }
  }
  return out;
}
static void* image(std::map<std::string, void*>& imgs, const char* n) {
  if (U.il2cpp) { auto it = imgs.find(n); return it == imgs.end() ? nullptr : it->second; }
  return U.imageLoaded(n);
}

static std::unordered_set<std::string> g_hookedKeys;
// Returns number of newly hooked targets.
static int setupUnity() {
  void* dom = U.domain();
  if (!dom) return -1;
  if (g_il2cppUiThread && U.il2cpp) {
    if (!U.currentThread || !U.currentThread()) return -1;
  } else if (U.attach) U.attach(dom);
  std::map<std::string, void*> imgs = images();
  if (U.il2cpp && imgs.empty()) return -1;
  int added = 0;
  for (const SetTarget& t : SETS) {
    std::string key = std::string(t.ns) + "." + t.cls + "::set_text";
    if (g_hookedKeys.count(key) || g_nSet >= SLOTS) continue;
    void* img = image(imgs, t.asmName); if (!img) continue;
    void* c = U.cls(img, t.ns, t.cls); if (!c) continue;
    void* m = U.method(c, "set_text", 1); if (!m || !stringParam(m)) continue;
    void* addr = methodAddr(m); if (!addr) continue;
    int i = g_nSet;
    if (MH_CreateHook(addr, (LPVOID)D_SET[i], (LPVOID*)&o_set[i]) != MH_OK || MH_EnableHook(addr) != MH_OK) { logf("unity: hook failed %s", key.c_str()); g_hookedKeys.insert(key); continue; }
    g_nSet++; g_hookedKeys.insert(key); added++;
    logf("unity: hooked %s", key.c_str());
  }
  if (U.invoke) for (const EnTarget& t : ENS) {
    std::string key = std::string(t.ns) + "." + t.cls + "::OnEnable";
    if (g_hookedKeys.count(key) || g_nEn >= SLOTS) continue;
    void* img = image(imgs, t.asmName); if (!img) continue;
    void* comp = U.cls(img, t.ns, t.cls); void* owner = U.cls(img, t.ownerNs, t.ownerCls);
    if (!comp || !owner) continue;
    void* en = U.method(comp, "OnEnable", 0); void* g = U.method(owner, "get_text", 0); void* s = U.method(owner, "set_text", 1);
    if (!en || !g || !s || !stringParam(s)) continue;
    void* addr = methodAddr(en); if (!addr) continue;
    int i = g_nEn; g_getM[i] = g; g_setM[i] = s;
    if (MH_CreateHook(addr, (LPVOID)D_EN[i], (LPVOID*)&o_en[i]) != MH_OK || MH_EnableHook(addr) != MH_OK) { logf("unity: hook failed %s", key.c_str()); g_hookedKeys.insert(key); continue; }
    g_nEn++; g_hookedKeys.insert(key); added++;
    logf("unity: hooked %s", key.c_str());
  }
  return added;
}

// Resolve exports on the worker, but inspect managed metadata only after an
// invocation has returned on a thread already registered with IL2CPP.
static decltype(U.invoke) o_runtimeInvoke = nullptr;
static SRWLOCK g_uiSetupLock = SRWLOCK_INIT;
static ULONGLONG g_nextUiSetup = 0;
static unsigned g_uiSetupAttempts = 0;

static void* d_runtimeInvoke(void* method, void* self, void** args, void** error) {
  void* result = o_runtimeInvoke(method, self, args, error);
  if (!TryAcquireSRWLockExclusive(&g_uiSetupLock)) return result;
  const ULONGLONG now = GetTickCount64();
  if (g_uiSetupAttempts < 60 && now >= g_nextUiSetup && U.currentThread()) {
    g_nextUiSetup = now + 500;
    if (g_uiSetupAttempts++ == 0) logf("unity: starting UI hooks on a registered IL2CPP thread");
    setupUnity();
    if (g_nSet + g_nEn >= 8) g_uiSetupAttempts = 60;
  }
  ReleaseSRWLockExclusive(&g_uiSetupLock);
  return result;
}

static void armIl2cppUiSetup() {
  if (!U.invoke || !U.currentThread) {
    logf("unity: missing IL2CPP invoke or current-thread export; UI hooks unavailable");
    return;
  }
  void* target = reinterpret_cast<void*>(U.invoke);
  if (MH_CreateHook(target, reinterpret_cast<void*>(&d_runtimeInvoke),
                    reinterpret_cast<void**>(&o_runtimeInvoke)) != MH_OK ||
      MH_EnableHook(target) != MH_OK) {
    logf("unity: could not enable IL2CPP UI setup hook");
  }
}

// ------------------------------------------------- Unreal virtual mount ----
struct VFile { std::wstring name, nameLower, real, virtLower; };
static std::wstring g_paksLower;
static std::vector<VFile> g_vfiles;

static std::wstring lower(std::wstring s) { for (auto& c : s) c = (wchar_t)towlower(c); return s; }
static std::wstring fullLower(const wchar_t* p) {
  if (!p || !*p) return std::wstring();
  wchar_t buf[4096];
  DWORD n = GetFullPathNameW(p, 4096, buf, nullptr);
  std::wstring s = (n && n < 4096) ? std::wstring(buf, n) : std::wstring(p);
  for (auto& c : s) if (c == L'/') c = L'\\';
  if (s.compare(0, 4, L"\\\\?\\") == 0) s = s.substr(4);
  while (s.size() > 3 && s.back() == L'\\') s.pop_back();
  return lower(s);
}
static const VFile* vfileFor(const wchar_t* p) {
  if (g_vfiles.empty() || !p) return nullptr;
  std::wstring f = fullLower(p);
  for (const VFile& v : g_vfiles) if (f == v.virtLower) return &v;
  return nullptr;
}
static bool wildMatch(const wchar_t* pat, const wchar_t* s) {   // case-insensitive * ?
  if (!*pat) return !*s;
  if (*pat == L'*') { for (;; s++) { if (wildMatch(pat + 1, s)) return true; if (!*s) return false; } }
  if (!*s) return false;
  if (*pat != L'?' && towlower(*pat) != towlower(*s)) return false;
  return wildMatch(pat + 1, s + 1);
}

typedef HANDLE (WINAPI *t_CreateFileW)(LPCWSTR, DWORD, DWORD, LPSECURITY_ATTRIBUTES, DWORD, DWORD, HANDLE);
typedef DWORD (WINAPI *t_GetFileAttributesW)(LPCWSTR);
typedef BOOL (WINAPI *t_GetFileAttributesExW)(LPCWSTR, GET_FILEEX_INFO_LEVELS, LPVOID);
typedef HANDLE (WINAPI *t_FindFirstFileW)(LPCWSTR, LPWIN32_FIND_DATAW);
typedef HANDLE (WINAPI *t_FindFirstFileExW)(LPCWSTR, FINDEX_INFO_LEVELS, LPVOID, FINDEX_SEARCH_OPS, LPVOID, DWORD);
typedef BOOL (WINAPI *t_FindNextFileW)(HANDLE, LPWIN32_FIND_DATAW);
typedef BOOL (WINAPI *t_FindClose)(HANDLE);
static t_CreateFileW o_CreateFileW; static t_GetFileAttributesW o_GetFileAttributesW; static t_GetFileAttributesExW o_GetFileAttributesExW;
static t_FindFirstFileW o_FindFirstFileW; static t_FindFirstFileExW o_FindFirstFileExW; static t_FindNextFileW o_FindNextFileW; static t_FindClose o_FindClose;
static std::wstring g_reverseLoginSource;
static std::wstring g_reverseLoginSidecar;

static SRWLOCK g_findLock = SRWLOCK_INIT;
static std::map<HANDLE, std::vector<const VFile*>> g_find;

static HANDLE WINAPI d_CreateFileW(LPCWSTR p, DWORD a, DWORD s, LPSECURITY_ATTRIBUTES sa, DWORD c, DWORD f, HANDLE t) {
  const DWORD writeAccess = GENERIC_WRITE | GENERIC_ALL | DELETE | WRITE_DAC | WRITE_OWNER |
    FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA | FILE_WRITE_ATTRIBUTES;
  if (p && !g_reverseLoginSource.empty() && c == OPEN_EXISTING && !(a & writeAccess) &&
      !(f & FILE_FLAG_DELETE_ON_CLOSE) && fullLower(p) == g_reverseLoginSource) {
    HANDLE handle = o_CreateFileW(g_reverseLoginSidecar.c_str(), a, s, sa, c, f, t);
    if (handle != INVALID_HANDLE_VALUE) {
      logf("reverse1999-login: opened translated login table");
      return handle;
    }
    logf("reverse1999-login: translated table open failed (%lu); using original", GetLastError());
  }
  const VFile* v = vfileFor(p);
  return o_CreateFileW(v ? v->real.c_str() : p, a, s, sa, c, f, t);
}
static DWORD WINAPI d_GetFileAttributesW(LPCWSTR p) { const VFile* v = vfileFor(p); return o_GetFileAttributesW(v ? v->real.c_str() : p); }
static BOOL WINAPI d_GetFileAttributesExW(LPCWSTR p, GET_FILEEX_INFO_LEVELS l, LPVOID d) { const VFile* v = vfileFor(p); return o_GetFileAttributesExW(v ? v->real.c_str() : p, l, d); }

static void rememberFind(HANDLE h, LPCWSTR pattern) {
  if (h == INVALID_HANDLE_VALUE || !pattern || g_vfiles.empty()) return;
  std::wstring pat(pattern);
  size_t slash = pat.find_last_of(L"\\/");
  if (slash == std::wstring::npos) return;
  if (fullLower(pat.substr(0, slash).c_str()) != g_paksLower) return;
  std::wstring spec = pat.substr(slash + 1);
  std::vector<const VFile*> pending;
  for (const VFile& v : g_vfiles) if (wildMatch(spec.c_str(), v.name.c_str())) pending.push_back(&v);
  if (pending.empty()) return;
  AcquireSRWLockExclusive(&g_findLock); g_find[h] = pending; ReleaseSRWLockExclusive(&g_findLock);
}
static HANDLE WINAPI d_FindFirstFileW(LPCWSTR p, LPWIN32_FIND_DATAW d) { HANDLE h = o_FindFirstFileW(p, d); rememberFind(h, p); return h; }
static HANDLE WINAPI d_FindFirstFileExW(LPCWSTR p, FINDEX_INFO_LEVELS l, LPVOID d, FINDEX_SEARCH_OPS op, LPVOID f, DWORD fl) {
  HANDLE h = o_FindFirstFileExW(p, l, d, op, f, fl); rememberFind(h, p); return h;
}
static BOOL WINAPI d_FindNextFileW(HANDLE h, LPWIN32_FIND_DATAW d) {
  BOOL r = o_FindNextFileW(h, d);
  if (r || GetLastError() != ERROR_NO_MORE_FILES) return r;
  const VFile* v = nullptr;
  AcquireSRWLockExclusive(&g_findLock);
  auto it = g_find.find(h);
  if (it != g_find.end() && !it->second.empty()) { v = it->second.front(); it->second.erase(it->second.begin()); }
  ReleaseSRWLockExclusive(&g_findLock);
  if (!v) { SetLastError(ERROR_NO_MORE_FILES); return FALSE; }
  WIN32_FILE_ATTRIBUTE_DATA fa;
  if (!o_GetFileAttributesExW(v->real.c_str(), GetFileExInfoStandard, &fa)) { SetLastError(ERROR_NO_MORE_FILES); return FALSE; }
  ZeroMemory(d, sizeof *d);
  d->dwFileAttributes = fa.dwFileAttributes; d->ftCreationTime = fa.ftCreationTime;
  d->ftLastAccessTime = fa.ftLastAccessTime; d->ftLastWriteTime = fa.ftLastWriteTime;
  d->nFileSizeHigh = fa.nFileSizeHigh; d->nFileSizeLow = fa.nFileSizeLow;
  wcsncpy(d->cFileName, v->name.c_str(), MAX_PATH - 1);
  SetLastError(ERROR_SUCCESS);
  return TRUE;
}
static BOOL WINAPI d_FindClose(HANDLE h) {
  AcquireSRWLockExclusive(&g_findLock); g_find.erase(h); ReleaseSRWLockExclusive(&g_findLock);
  return o_FindClose(h);
}

template <class T> static bool hookApi(const char* fn, LPVOID detour, T* orig) {
  // KernelBase first (every caller ends there), kernel32 as fallback.
  if (MH_CreateHookApi(L"kernelbase", fn, detour, (LPVOID*)orig) == MH_OK) return true;
  return MH_CreateHookApi(L"kernel32", fn, detour, (LPVOID*)orig) == MH_OK;
}
static void installMount() {
  if (g_vfiles.empty()) return;
  int ok = 0;
  ok += hookApi("CreateFileW", (LPVOID)&d_CreateFileW, &o_CreateFileW);
  ok += hookApi("GetFileAttributesW", (LPVOID)&d_GetFileAttributesW, &o_GetFileAttributesW);
  ok += hookApi("GetFileAttributesExW", (LPVOID)&d_GetFileAttributesExW, &o_GetFileAttributesExW);
  ok += hookApi("FindFirstFileW", (LPVOID)&d_FindFirstFileW, &o_FindFirstFileW);
  ok += hookApi("FindFirstFileExW", (LPVOID)&d_FindFirstFileExW, &o_FindFirstFileExW);
  ok += hookApi("FindNextFileW", (LPVOID)&d_FindNextFileW, &o_FindNextFileW);
  ok += hookApi("FindClose", (LPVOID)&d_FindClose, &o_FindClose);
  MH_EnableHook(MH_ALL_HOOKS);
  logf("unreal: virtual mount of %u pak(s), %d/7 file API hooks", (unsigned)g_vfiles.size(), ok);
}

// ------------------------------------------------------------- config ----
static std::map<std::string, std::string> g_cfg;
static void loadConfig() {
  for (const std::string& line : lines(readFile(g_dir + L"\\nahook.cfg"))) {
    if (line.empty() || line[0] == '#') continue;
    size_t eq = line.find('=');
    if (eq == std::string::npos) continue;
    g_cfg[line.substr(0, eq)] = line.substr(eq + 1);
  }
  g_luaTemplates = g_cfg["lua_templates"] != "0";
  g_il2cppUiThread = g_cfg["il2cpp_ui_thread"] == "1";
#ifdef NAHOOK_PROXY
  // Proxy build lives in the game folder: write nothing there unless nahook.cfg asks for it.
  g_log = g_cfg["log"] == "1";
  g_reportMisses = g_cfg["untranslated"] == "1";
#else
  g_log = g_cfg["log"] != "0";
#endif
  if (!g_cfg["unreal_paks_dir"].empty() && !g_cfg["unreal_pak"].empty()) {
    g_paksLower = fullLower(toWide(g_cfg["unreal_paks_dir"]).c_str());
    VFile v; v.real = toWide(g_cfg["unreal_pak"]);
    size_t s = v.real.find_last_of(L"\\/");
    v.name = s == std::wstring::npos ? v.real : v.real.substr(s + 1);
    v.nameLower = lower(v.name);
    v.virtLower = g_paksLower + L"\\" + v.nameLower;
    g_vfiles.push_back(v);
  }
}
static bool want(const char* feature) {
  std::string h = g_cfg["hooks"];
  return h.empty() || h.find(feature) != std::string::npos;
}

static void installReverseLogin() {
  wchar_t executable[32768];
  DWORD n = GetModuleFileNameW(nullptr, executable, ARRAYSIZE(executable));
  if (!n || n >= ARRAYSIZE(executable)) return;
  const std::wstring exe(executable, n);
  const size_t split = exe.find_last_of(L"\\/");
  if (split == std::wstring::npos || lower(exe.substr(split + 1)) != L"reverse1999.exe") return;
  const std::wstring stream = exe.substr(0, split) + L"\\reverse1999_Data\\StreamingAssets\\";
  g_reverseLoginSidecar = stream + L"EN_Language_vi.json";
  const DWORD attributes = GetFileAttributesW(g_reverseLoginSidecar.c_str());
  if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY)) return;
  g_reverseLoginSource = fullLower((stream + L"EN_Language.json").c_str());
  if (!hookApi("CreateFileW", (LPVOID)&d_CreateFileW, &o_CreateFileW)) {
    g_reverseLoginSource.clear();
    logf("reverse1999-login: could not create file hook");
    return;
  }
  const MH_STATUS status = MH_EnableHook(MH_ALL_HOOKS);
  logf("reverse1999-login: file hook enable status %d", static_cast<int>(status));
}

// ------------------------------------------------------------- worker ----
static DWORD WINAPI worker(LPVOID) {
  bool luaDone = !want("lua"), unityDone = !want("unity"), unityResolved = false;
  int unityTries = 0;
  for (int i = 0; i < 600 && !(luaDone && unityDone); i++) {      // ~5 minutes
    if (!luaDone) luaDone = installLua() || i > 240;
    if (!unityDone) {
      if (!unityResolved) unityResolved = resolveUnity();
      if (unityResolved && U.il2cpp && g_il2cppUiThread) {
        armIl2cppUiSetup();
        unityDone = true;
      } else if (unityResolved) {
        int r = setupUnity();
        if (r >= 0) unityTries++;
        if (g_nSet + g_nEn >= 8 || unityTries > 60) unityDone = true;
      } else if (i > 240) unityDone = true;
    }
    Sleep(500);
  }
  if (unityResolved && U.il2cpp && g_il2cppUiThread)
    logf("worker done: IL2CPP UI setup deferred to the game thread");
  else
    logf("worker done: unity %s (%d setters, %d OnEnable), lua %s", unityResolved ? (U.il2cpp ? "il2cpp" : "mono") : "not found", g_nSet, g_nEn, o_tolstring ? "hooked" : "not found");
  return 0;
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID) {
  if (reason != DLL_PROCESS_ATTACH) return TRUE;
  g_self = h;
  DisableThreadLibraryCalls(h);
  wchar_t p[MAX_PATH * 4];
  DWORD n = GetModuleFileNameW(h, p, (DWORD)(sizeof p / sizeof p[0]));
  std::wstring self(p, n);
  size_t slash = self.find_last_of(L"\\/");
  g_dir = slash == std::wstring::npos ? L"." : self.substr(0, slash);
  loadConfig();
  std::wstring tsv = g_cfg["translations"].empty() ? g_dir + L"\\na-hook-translations.tsv" : toWide(g_cfg["translations"]);
  size_t count = loadTranslations(tsv);
  logf("na-hook runtime loaded: %u translations (%u templates)", (unsigned)count, (unsigned)g_tpls.size());
  if (MH_Initialize() != MH_OK) { logf("MH_Initialize failed"); return TRUE; }
  // File hooks must exist before the game's main thread runs (paks mount at startup):
  // the launcher keeps the process suspended until this DllMain returns.
  if (want("unreal")) installMount();
  if (g_cfg["hooks"] == "reverse1999-login") installReverseLogin();
  HANDLE t = CreateThread(nullptr, 0, worker, nullptr, 0, nullptr);
  if (t) CloseHandle(t);
  return TRUE;
}
