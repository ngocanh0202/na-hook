"use strict";
// DLL Proxy Generator for na-hook game translation workflow.
// Generates C++ DLL source code that intercepts game string functions
// and replaces them with translated strings at runtime (no Frida needed).

const fs = require("fs");
const path = require("path");

class DllProxyGenerator {
  constructor() {}

  /**
   * Generate C++ source for a DLL proxy.
   * @param {string[]} functions - Array of function names to intercept
   * @param {string} translationJsonPath - Path to the translation JSON file
   * @returns {string} C++ source code
   */
  generate(functions, translationJsonPath) {
    const lines = [];
    lines.push("// na-hook DLL Proxy — Auto-generated");
    lines.push("// ============================================");
    lines.push("// This DLL intercepts game string functions and replaces them with translations.");
    lines.push("// Place the compiled .dll next to the game executable.");
    lines.push("//");
    lines.push("// BUILD INSTRUCTIONS:");
    lines.push('//   MSVC (Visual Studio):');
    lines.push("//     cl /LD /Fe:" + this._safeName(functions) + " " + path.basename(__filename));
    lines.push("//   MinGW:");
    lines.push("//     g++ -shared -o " + this._safeName(functions) + ".dll " + path.basename(__filename) + " -lstdc++");
    lines.push("//   Or open in Visual Studio: File > New > Project > Visual C++ > Windows Desktop > DLL");
    lines.push("//");
    lines.push("// USAGE:");
    lines.push("//   1. Place translations.json next to the game exe (or adjust path below)");
    lines.push("//   2. Drop this .dll next to the game exe");
    lines.push("//   3. Launch the game — strings will be replaced automatically");
    lines.push("// ============================================");
    lines.push("");
    lines.push("#include <windows.h>");
    lines.push("#include <string>");
    lines.push("#include <map>");
    lines.push("#include <fstream>");
    lines.push("#include <sstream>");
    lines.push("#include <algorithm>");
    lines.push("#include <vector>");
    lines.push("");
    lines.push("using namespace std;");
    lines.push("");
    lines.push("// Translation map: original text -> translated text");
    lines.push("static map<wstring, wstring> g_translationMap;");
    lines.push("static bool g_loaded = false;");
    lines.push("");

    // Function pointer declarations
    for (const fn of functions) {
      lines.push("static decltype(&" + fn + ") g_orig_" + this._safeFn(fn) + " = nullptr;");
    }
    lines.push("");
    lines.push("// ---- Minimal JSON parser (no external deps) ----");
    lines.push("");

    // JSON parser
    lines.push("static string trim(const string& s) {");
    lines.push('  size_t start = s.find_first_not_of(" \\t\\r\\n");');
    lines.push("  if (start == string::npos) return \"\";");
    lines.push('  size_t end = s.find_last_not_of(" \\t\\r\\n");');
    lines.push("  return s.substr(start, end - start + 1);");
    lines.push("}");
    lines.push("");

    // unescapeJsonString
    lines.push("static wstring unescapeJsonString(const string& s) {");
    lines.push("  wstring result;");
    lines.push("  for (size_t i = 0; i < s.size(); i++) {");
    lines.push("    if (s[i] == '\\\\' && i + 1 < s.size()) {");
    lines.push("      i++; // skip backslash");
    lines.push("      switch (s[i]) {");
    lines.push('        case \'"\': result += L\'"\' ; break;');
    lines.push("        case '\\\\': result += L'\\\\'; break;");
    lines.push("        case 'n': result += L'\\n'; break;");
    lines.push("        case 'r': result += L'\\r'; break;");
    lines.push("        case 't': result += L'\\t'; break;");
    lines.push("        default: result += s[i]; break;");
    lines.push("      }");
    lines.push("    } else {");
    lines.push("      result += (wchar_t)s[i];");
    lines.push("    }");
    lines.push("  }");
    lines.push("  return result;");
    lines.push("}");
    lines.push("");

    // loadTranslations
    lines.push("static bool loadTranslations(const string& filepath) {");
    lines.push("  ifstream file(filepath);");
    lines.push("  if (!file.is_open()) return false;");
    lines.push("  string content((istreambuf_iterator<char>(file)), istreambuf_iterator<char>());");
    lines.push("  file.close();");
    lines.push("");
    lines.push("  // Find all \"key\": \"value\" pairs inside strings[] array");
    lines.push("  size_t pos = 0;");
    lines.push("  while (pos < content.size()) {");
    lines.push('    size_t keyStart = content.find(\'"\', pos);');
    lines.push("    if (keyStart == string::npos) break;");
    lines.push('    size_t keyEnd = content.find(\'"\', keyStart + 1);');
    lines.push("    if (keyEnd == string::npos) break;");
    lines.push("    string keyStr = content.substr(keyStart + 1, keyEnd - keyStart - 1);");
    lines.push('    size_t valStart = content.find(\'"\', keyEnd + 1);');
    lines.push("    if (valStart == string::npos) break;");
    lines.push('    size_t valEnd = content.find(\'"\', valStart + 1);');
    lines.push("    if (valEnd == string::npos) break;");
    lines.push("    string valStr = content.substr(valStart + 1, valEnd - valStart - 1);");
    lines.push("");
    lines.push("    if (!keyStr.empty() && !valStr.empty()) {");
    lines.push("      g_translationMap[unescapeJsonString(keyStr)] = unescapeJsonString(valStr);");
    lines.push("    }");
    lines.push("    pos = valEnd + 1;");
    lines.push("  }");
    lines.push("");
    lines.push("  return !g_translationMap.empty();");
    lines.push("}");
    lines.push("");

    // String conversion helpers
    lines.push("// ---- String conversion helpers ----");
    lines.push("");
    lines.push("static wstring utf8ToWide(const string& utf8) {");
    lines.push('  if (utf8.empty()) return L"";');
    lines.push("  int len = MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), -1, nullptr, 0);");
    lines.push('  if (len <= 1) return L"";');
    lines.push("  wstring wide(len, L'\\0');");
    lines.push("  MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), -1, &wide[0], len);");
    lines.push("  return wide.substr(0, wide.size() - 1); // remove trailing null");
    lines.push("}");
    lines.push("");
    lines.push("static string wideToUtf8(const wstring& wide) {");
    lines.push('  if (wide.empty()) return "";');
    lines.push("  int len = WideCharToMultiByte(CP_UTF8, 0, wide.c_str(), -1, nullptr, 0, nullptr, nullptr);");
    lines.push('  if (len <= 1) return "";');
    lines.push("  string utf8(len, '\\0');");
    lines.push("  WideCharToMultiByte(CP_UTF8, 0, wide.c_str(), -1, &utf8[0], len, nullptr, nullptr);");
    lines.push("  return utf8.substr(0, utf8.size() - 1);");
    lines.push("}");
    lines.push("");

    // Proxy functions
    lines.push("// ---- Proxy functions ----");
    lines.push("");
    const proxies = functions.map((fn) => this._generateProxy(fn)).join("\n\n");
    lines.push(proxies);
    lines.push("");

    // DllMain
    lines.push("// ---- DLL Entry Point ----");
    lines.push("");
    lines.push("BOOL WINAPI DllMain(HMODULE hModule, DWORD reason, LPVOID) {");
    lines.push("  if (reason == DLL_PROCESS_ATTACH) {");
    lines.push("    DisableThreadLibraryCalls(hModule);");
    lines.push("");

    // Function resolution lines - use $ as literal in C++
    for (const fn of functions) {
      const safe = this._safeFn(fn);
      lines.push('    g_orig_' + safe + ' = (decltype(&' + fn + '))GetProcAddress(GetModuleHandle(nullptr), "' + fn + '");');
    }
    lines.push("");

    // Load translations
    lines.push("    char exePath[MAX_PATH];");
    lines.push("    GetModuleFileNameA(hModule, exePath, MAX_PATH);");
    lines.push("    string exeDir = string(exePath);");
    lines.push("    size_t slashPos = exeDir.rfind(\'\\\\\');");
    lines.push("    if (slashPos != string::npos) exeDir = exeDir.substr(0, slashPos);");
    lines.push('    string translationPath = exeDir + "/" + "' + translationJsonPath + '";');
    lines.push("    loadTranslations(translationPath);");
    lines.push("  }");
    lines.push("  return TRUE;");
    lines.push("}");

    return lines.join("\n");
  }

  /** Generate a single proxy function for an intercepted name. */
  _generateProxy(fnName) {
    const safeFn = this._safeFn(fnName);
    const lines = [];
    lines.push("// Proxy for: " + fnName);
    lines.push('extern "C" __declspec(dllexport) char* ' + fnName + '(char* input) {');
    lines.push("  if (!input || !g_loaded) {");
    lines.push("    return g_orig_" + safeFn + "(input);");
    lines.push("  }");
    lines.push("");
    lines.push("  // Convert input to wide string for lookup");
    lines.push("  wstring key = utf8ToWide(string(input));");
    lines.push("");
    lines.push("  // Check translation map");
    lines.push("  auto it = g_translationMap.find(key);");
    lines.push("  if (it != g_translationMap.end()) {");
    lines.push("    // Found translation — allocate new buffer (NEVER overwrite in-place)");
    lines.push("    string translated = wideToUtf8(it->second);");
    lines.push("    char* result = new char[translated.size() + 1];");
    lines.push("    strcpy_s(result, translated.size() + 1, translated.c_str());");
    lines.push("    return result;");
    lines.push("  }");
    lines.push("");
    lines.push("  // No translation — call original");
    lines.push("  return g_orig_" + safeFn + "(input);");
    lines.push("}");
    return lines.join("\n");
  }

  /** Save generated C++ source to file. */
  save(cppSource, outputPath) {
    fs.writeFileSync(outputPath, cppSource, "utf8");
  }

  /** Generate a minimal MSVC build batch script. */
  generateBuildScript(outputDir, functionName) {
    const dllName = this._safeName(functionName);
    const lines = [];
    lines.push("@echo off");
    lines.push("REM na-hook DLL Proxy Build Script");
    lines.push("REM ==============================");
    lines.push("REM This script compiles the DLL proxy using MSVC (cl.exe).");
    lines.push('REM Requires Visual Studio Build Tools or full Visual Studio.');
    lines.push("");
    lines.push("set DLL_NAME=" + dllName);
    lines.push("set SOURCE=%~dp0%DLL_NAME%.cpp");
    lines.push("");
    lines.push('call "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat" 2>nul || goto fallback');
    lines.push("");
    lines.push("echo Building " + dllName + ".dll...");
    lines.push('cl /LD /O2 /Fe:%DLL_NAME%.dll %SOURCE%');
    lines.push("if errorlevel 1 (");
    lines.push("    echo Build failed. Check errors above.");
    lines.push("    pause");
    lines.push("    exit /b 1");
    lines.push(")");
    lines.push("");
    lines.push('echo Build successful! Copy %DLL_NAME%.dll next to the game exe.');
    lines.push("pause");
    lines.push("exit /b 0");
    lines.push("");
    lines.push(":fallback");
    lines.push("echo MSVC not found. Try MinGW:");
    lines.push('echo   g++ -shared -O2 -o %DLL_NAME%.dll %SOURCE% -lstdc++');
    lines.push("pause");
    return lines.join("\n");
  }

  // ---- Internal helpers ----

  _safeName(names) {
    const arr = Array.isArray(names) ? names : [names];
    return arr.map((n) => n.replace(/[^a-zA-Z0-9_]/g, "_")).join("_");
  }

  _safeFn(fnName) {
    return fnName.replace(/[^a-zA-Z0-9_]/g, "_");
  }
}

module.exports = { DllProxyGenerator };
