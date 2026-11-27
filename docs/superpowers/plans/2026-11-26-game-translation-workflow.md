> **HISTORICAL (superseded by v0.4.0).** This is the original implementation plan, kept for reference.
> Several parts were redesigned: the DLL proxy (now a forwarding proxy with real signatures),
> `inject_text.js` (flat map, cached allocations, template matching), the CLI/MCP commands
> (`/export`, `/validate`, `export_translations`, `validate_translations`, `dll_proxy_scan`).
> For current behaviour read `README.md` and `.opencode/skills/game-translation-workflow/SKILL.md`.

# Game Translation Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend na-hook with a complete 6-step game translation workflow using Frida: environment prep → hook target identification → log capture → translation with tag preservation → runtime injection → stability testing.

**Architecture:** Add 4 new modules (translate.js, tag_detect.js hook, inject_text.js hook, dll-proxy-gen.js) and extend 3 existing files (frida-ctrl.js, cli.js, mcp-server.js). The translation workflow uses a central JSON format for translation pairs that preserves all engine tags, placeholders, and escape sequences. Runtime injection works via Frida hooks on display functions or via DLL proxy generation.

**Tech Stack:** Node.js (existing), Frida JS hooks (existing pattern), JSON/CSV/PO formats, C++ DLL template (minimal)

**Spec:** This plan implements the 6-step translation workflow approved in brainstorming session.

## Global Constraints

- Must follow existing project patterns: `"use strict"`, CommonJS modules, same naming conventions (`camelCase` functions, PascalCase classes), color helpers from cli.js
- All new Frida hooks must use `send({type:'string', fn, text})` and `send({type:'info', text})` message format consistent with existing hooks
- Must not modify any game files on disk — all operations are in-memory or write to user-specified output paths
- Frida hooks must handle memory safety: null checks, length validation, try/catch around all Interceptor.attach callbacks
- MCP tools must use the same T() factory and follow the existing 15-tool pattern
- CLI commands must use `/` prefix, match existing help format, and support positional + flag arguments

## Review Focus

1. **Tag preservation** — translation pairs with `{0}`, `%s`, `\n`, color tags like `[color=red]` must remain byte-identical in key but not in value
2. **Buffer overflow on injection** — injected Vietnamese strings may be longer than originals; inject_text.js must allocate new memory, not overwrite in-place
3. **Encoding mismatch** — game may use UTF-16LE internally but JSON is UTF-8; inject_text.js must convert correctly per engine type
4. **DLL proxy symbol resolution** — generated DLL must resolve original function addresses via GetModuleHandle + GetProcAddress before intercepting
5. **MCP tool argument validation** — file paths must be resolved relative to game dir, missing files must return clear errors

---

### Task 1: Translation I/O Module (`src/translate.js`)

**Files:**
- Create: `src/translate.js`

**Interfaces:**
- Produces: `TranslateModule` class with methods:
  - `createMap(gameDir) → { path, map }` — creates empty translation JSON file
  - `loadMap(path) → { key, value }[]` — loads existing translation JSON
  - `exportJSON(captures, outputPath) → void` — exports captured strings to JSON with tag detection
  - `exportCSV(captures, outputPath) → void` — exports to CSV (for spreadsheet workflow)
  - `exportPO(captures, outputPath, lang, project) → void` — exports to gettext PO format
  - `importJSON(path) → { key, value }[]` — loads translation file for injection
  - `validate(map) → { valid: boolean, errors: string[], warnings: string[] }` — validates translation pairs
  - `preserveTags(sourceText) → { text: string, tags: string[] }` — extracts engine tags from source

**Steps:**

- [ ] **Step 1: Write the module skeleton with createMap and loadMap**

```javascript
// src/translate.js
"use strict";
const fs = require("fs");
const path = require("path");

class TranslateModule {
  constructor() {}

  /** Create an empty translation map file. Returns { path, map }. */
  createMap(gameDir) { ... }

  /** Load a translation map from JSON. Returns [{ key, value }, ...]. */
  loadMap(jsonPath) { ... }

  /** Export captured strings to JSON translation map. */
  exportJSON(captures, outputPath) { ... }

  /** Export captured strings to CSV. */
  exportCSV(captures, outputPath) { ... }

  /** Export captured strings to gettext PO format. */
  exportPO(captures, outputPath, lang, project) { ... }

  /** Load translation pairs from a JSON file for injection. */
  importJSON(jsonPath) { ... }

  /** Validate translation map: check tag balance, empty values, etc. */
  validate(map) { ... }

  /** Extract engine tags/placeholders from source text. */
  preserveTags(sourceText) { ... }
}

module.exports = { TranslateModule };
```

- [ ] **Step 2: Implement `createMap` and `loadMap`**

`createMap(gameDir)`: Creates a JSON file named `translations.json` in `gameDir`. Content:
```json
{
  "metadata": {
    "tool": "na-hook",
    "created": "<ISO timestamp>",
    "language": "",
    "format_version": "1.0"
  },
  "strings": []
}
```
Returns `{ path: absolutePath, map: loadedObject }`.

`loadMap(jsonPath)`: Reads JSON file, validates structure has `strings` array, returns flattened `[{ key, value }]` from `strings[]`. Throws if file missing or malformed.

- [ ] **Step 3: Implement `exportJSON`, `exportCSV`, `exportPO`**

`exportJSON(captures, outputPath)`: Takes captures array `[[timestamp, fnName, text], ...]`. Deduplicates by text. For each unique string, calls `preserveTags(text)` to extract tags. Writes JSON with format:
```json
{
  "metadata": { ... },
  "strings": [
    { "key": "original text", "value": "", "tags": ["{0}", "%s"], "source_fn": "lua_tolstring" }
  ]
}
```

`exportCSV(captures, outputPath)`: Same dedup logic. CSV columns: `original,text_with_tags,source_function`. Use proper CSV escaping (quote fields containing commas).

`exportPO(captures, outputPath, lang, project)`: Standard gettext PO format. Each string becomes a msgid/msgpair entry. Include `Language: vi\n` and `X-Generator: na-hook` headers.

- [ ] **Step 4: Implement `importJSON`, `validate`, `preserveTags`**

`preserveTags(sourceText)`: Returns `{ text: cleaned, tags: [...] }`. Patterns to detect:
  - Placeholders: `{0}`, `{1}`, `%s`, `%d`, `%0.2f` (printf-style)
  - Control sequences: `\n`, `\r`, `\t`
  - Engine tags: `[color=...]`, `[font=...]`, `<br>`, `<size=...>` (common in Unity/Godot/Unreal UI)
  - Escape sequences: `\\`, `\"`

`importJSON(jsonPath)`: Loads translation JSON, returns `[{ key, value }]` pairs where `value` is non-empty (only translated strings).

`validate(map)`: Returns `{ valid, errors, warnings }`. Checks:
  - Each entry has non-empty `key` and `value`
  - Tags in `value` match tags in corresponding `key` (tag balance check)
  - No duplicate keys
  - Values don't contain unescaped control characters
  - Warnings: values significantly longer than keys (potential UI overflow), empty tags array

- [ ] **Step 5: Verify with smoke test**

Run: `node -e "const {TranslateModule} = require('./src/translate.js'); const t = new TranslateModule(); console.log(typeof t.createMap, typeof t.validate, typeof t.preserveTags);"`
Expected: `"function function function"` (no crash)

- [ ] **Step 6: Commit**

```bash
git add src/translate.js
git commit -m "feat: add translation I/O module with JSON/CSV/PO export, tag preservation, and validation"
```

---

### Task 2: Tag Detection Hook (`src/hooks/tag_detect.js`)

**Files:**
- Create: `src/hooks/tag_detect.js`

**Interfaces:**
- Consumes: Frida runtime (Process, Module, Interceptor) — same as existing hooks
- Produces: Frida script that detects and reports UI formatting tags in displayed text

**Steps:**

- [ ] **Step 1: Write the tag detection hook script**

Create `src/hooks/tag_detect.js` following the pattern of existing hooks (lua.js, unity_mono.js). The script should:
  1. Hook the same functions as an appropriate base hook (auto-detect engine from exports)
  2. For each captured string, analyze and report tag patterns found
  3. Send `send({type:'tags', text, tags: [...]})` for strings containing tags
  4. Also send a summary: `send({type:'info', text: "tag analysis complete: X strings with tags"})`

Tag patterns to detect (regex list):
```javascript
var tagPatterns = [
  { name: "placeholder_int", re: /\{[0-9]+\}/g },
  { name: "placeholder_printf", re: /%[0-9$.]*[diufFescxX]/g },
  { name: "newline", re: /\\n/g },
  { name: "color_tag", re: /\[color=[^\]]*\]/g },
  { name: "font_tag", re: /\[font=[^\]]*\]/g },
  { name: "html_br", re: /<br\s*\/?>/gi },
  { name: "html_size", re: /<size\s*=\s*["'][^"']*["']/gi },
  { name: "escape_seq", re: /\\[nrt\\"']/g }
];
```

- [ ] **Step 2: Write engine auto-detection within the hook**

Like existing hooks, use `Module.findExportByName` to detect which functions exist. If Lua exports found → hook `lua_tolstring`. If Mono → hook `mono_string_new`. If Unreal FString → hook relevant FString constructor. Report what was found.

- [ ] **Step 3: Verify with smoke test**

Run: `node -e "const fs = require('fs'); const script = fs.readFileSync('./src/hooks/tag_detect.js', 'utf8'); console.log('hook length:', script.length, 'bytes');"`
Expected: non-zero byte count, no syntax errors

- [ ] **Step 4: Commit**

```bash
git add src/hooks/tag_detect.js
git commit -m "feat: add tag detection hook for identifying UI formatting patterns in game text"
```

---

### Task 3: Text Injection Hook (`src/hooks/inject_text.js`)

**Files:**
- Create: `src/hooks/inject_text.js`

**Interfaces:**
- Consumes: Frida runtime, translation map (passed via `send` from JS host)
- Produces: Frida script that replaces strings at display layer using a preloaded translation map

**Steps:**

- [ ] **Step 1: Write the injection hook framework**

Create `src/hooks/inject_text.js`. The script must:
  1. Accept a translation map via Frida's `rpc` API or `send` from host
  2. Build an in-memory lookup: `{ "original text": "translated text" }`
  3. Hook the display function based on detected engine
  4. On each call, check if the input string is in the map; if yes, replace with translated version allocated via `Memory.alloc()` + `Memory.writeUtf8String()` (or `writeUtf16String`)

Key design decisions:
  - **NEVER** overwrite in-place — always allocate new memory and return pointer to new buffer
  - Support both UTF-8 and UTF-16 modes (controlled by host)
  - Preserve all tags, placeholders, escape sequences in translated strings
  - Use `Interceptor.attach` with try/catch on every callback

```javascript
// Pseudocode structure for inject_text.js
var TRANSLATION_MAP = {}; // populated from host
var ENC_MODE = "utf8";    // or "utf16"
var count = 0;

function buildMap(jsonStr) {
  // Parse JSON, build lookup
}

function findAndReplace(fnName, mode) {
  var p = Module.findExportByName(null, fnName);
  if (!p) return false;
  Interceptor.attach(p, {
    onEnter: function(args) { ... },
    onLeave: function(retval) { ... }
  });
  return true;
}

// Auto-detect engine and hook appropriate functions
```

- [ ] **Step 2: Implement UTF-8 mode (most common)**

For UTF-8 strings, the hook reads the input pointer, looks up in map, allocates new memory with `Memory.alloc(translated.length + 1)`, writes via `Memory.writeUtf8String(newPtr, translated)`, and returns new pointer.

For `lua_tolstring` mode: onEnter reads current string, onLeave replaces retval pointer.
For `mono_string_new` mode: onEnter replaces a[1] with new pointer (Mono handles GC).
For generic display functions: replace the string argument pointer.

- [ ] **Step 3: Implement UTF-16 mode**

Same logic but use `readUtf16String`, `writeUtf16String`, and account for 2-byte characters. The allocated size = `(length + 1) * 2`.

- [ ] **Step 4: Write smoke test**

Run: `node -e "const fs = require('fs'); const script = fs.readFileSync('./src/hooks/inject_text.js', 'utf8'); console.log('hook length:', script.length, 'bytes');"
Expected: non-zero byte count, no syntax errors

- [ ] **Step 5: Commit**

```bash
git add src/hooks/inject_text.js
git commit -m "feat: add text injection hook for runtime string replacement with translation map"
```

---

### Task 4: DLL Proxy Generator (`src/dll-proxy-gen.js`)

**Files:**
- Create: `src/dll-proxy-gen.js`

**Interfaces:**
- Consumes: Translation map (JSON path), list of function names to intercept, target platform info
- Produces: C++ source code for a DLL proxy that can be compiled and placed next to the game exe

**Steps:**

- [ ] **Step 1: Write the DLL generator**

```javascript
class DllProxyGenerator {
  /** Generate C++ source for a DLL proxy. Returns string (C++ code). */
  generate(functions, translationJsonPath) { ... }

  /** Write the generated C++ to a file. */
  save(cppSource, outputPath) { ... }

  /** Generate a minimal project file (vcxproj or Makefile) for building. */
  generateProject(outputDir) { ... }
}
```

`generate(functions, translationJsonPath)`: Produces C++ code that:
  1. Loads the game's main module via `LoadLibrary`
  2. Resolves original function addresses using `GetProcAddress`
  3. Defines proxy functions that intercept calls, load translation JSON at startup, perform string replacement, then call original
  4. Uses `DetourAttach`-like pattern or simple function pointer swap

C++ template structure:
```cpp
#include <windows.h>
#include <string>
#include <map>
#include <fstream>
#include <nlohmann/json.hpp> // or manual JSON parse

static std::map<std::string, std::string> translation_map;
static void* original_func = nullptr;

// Load JSON at DLL startup
BOOL WINAPI DllMain(HMODULE hModule, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) {
    // Read translation JSON, build map
    // Resolve original function via GetProcAddress
  }
  return TRUE;
}

// Proxy function
extern "C" __declspec(dllexport) char* OriginalFunction(char* input) {
  std::string key(input);
  auto it = translation_map.find(key);
  if (it != translation_map.end()) {
    // Return new allocated string
  }
  return ((char*(*)(char*))original_func)(input);
}
```

- [ ] **Step 2: Implement JSON parsing in the generated C++**

Since nlohmann/json is a heavy dependency, use a minimal manual JSON parser for the translation format (just extract `key` and `value` from simple `{ "key": "...", "value": "..." }` entries). Or generate code that uses Windows `JsonParse` if available. Simpler: embed a tiny key-value extractor.

- [ ] **Step 3: Implement `save` and `generateProject`**

`save(cppSource, outputPath)`: Writes C++ to file with `.cpp` extension.

`generateProject(outputDir)`: Generates a minimal Visual Studio project file (`.vcxproj`) or a simple batch build script for Windows. Include instructions as comments at top of the C++ file.

- [ ] **Step 4: Write smoke test**

Run: `node -e "const {DllProxyGenerator} = require('./src/dll-proxy-gen.js'); const g = new DllProxyGenerator(); const cpp = g.generate(['lua_tolstring'], 'translations.json'); console.log('generated', cpp.length, 'bytes of C++');"
Expected: non-empty C++ source code

- [ ] **Step 5: Commit**

```bash
git add src/dll-proxy-gen.js
git commit -m "feat: add DLL proxy generator for persistent text injection without Frida"
```

---

### Task 5: Extend FridaCtrl with Injection Support (`src/frida-ctrl.js`)

**Files:**
- Modify: `src/frida-ctrl.js`

**Interfaces:**
- Consumes: Existing FridaCtrl class, translation map from translate.js
- Produces: New method `injectFromMap(mapPath, enc)` on FridaCtrl

**Steps:**

- [ ] **Step 1: Add `injectFromMap` method to FridaCtrl**

```javascript
async injectFromMap(mapPath, enc = "utf8") {
  // 1. Load translation JSON using fs.readFileSync
  // 2. Read inject_text.js hook template
  // 3. Embed the map into the script (as a JSON string)
  // 4. Call _loadJs with the modified script
}
```

Implementation: Read `mapPath` as JSON, read `src/hooks/inject_text.js`, replace a placeholder `__TRANSLATION_MAP__` with the actual map JSON, set encoding mode via `__ENC_MODE__`, then call `_loadJs`.

- [ ] **Step 2: Add `_onMessage` handler for injection results**

Extend existing `_onMessage` to also handle `type:'injected'` messages from inject_text.js hook (success count, error count).

- [ ] **Step 3: Verify method exists and loads correctly**

Run: `node -e "const {FridaCtrl} = require('./src/frida-ctrl.js'); const fc = new FridaCtrl(); console.log(typeof fc.injectFromMap);"
Expected: `"function"` (no crash, even without Frida attached)

- [ ] **Step 4: Commit**

```bash
git add src/frida-ctrl.js
git commit -m "feat: add injectFromMap() to FridaCtrl for runtime translation injection"
```

---

### Task 6: Extend CLI with Translation Commands (`src/cli.js`)

**Files:**
- Modify: `src/cli.js`

**Interfaces:**
- Consumes: TranslateModule, DllProxyGenerator (new modules), FridaCtrl.injectFromMap (new method)
- Produces: New CLI commands `/translate`, /inject, /validate`, and updated help text

**Steps:**

- [ ] **Step 1: Add module imports at top of cli.js**

```javascript
const translate = require("./translate");
const dllGen = require("./dll-proxy-gen");
```

- [ ] **Step 2: Update HELP string with new commands**

Add to the HELP constant (after existing commands, before `/help`):
```
  /translate export <out.json>        Export captured strings to translation map
  /translate import <in.json>         Load translation file for injection
  /inject [enc=utf8]                  Inject translations via Frida hook
  /validate <map.json>                Validate translation pairs
  /dll-proxy <out.cpp>                Generate DLL proxy C++ source
```

- [ ] **Step 3: Implement `cmd_translate`, `cmd_inject`, `cmd_validate`, `cmd_dll_proxy`**

`cmd_translate(arg)`: Parse subcommand (`export`/`import`). For export: call `translate.exportJSON(this.fc.captures, resolvedPath)`. For import: call `translate.loadMap(resolvedPath)` and store in app instance.

`cmd_inject(arg)`: Parse encoding flag. Call `this.fc.injectFromMap(mapPath, enc)`. Report success/error events.

`cmd_validate(arg)`: Load map file, call `translate.validate(map)`, print results with color-coded errors/warnings.

`cmd_dll_proxy(arg)`: Parse output path, generate DLL proxy C++ using `dllGen.generate(functions, mapPath)`, save to file.

- [ ] **Step 4: Register new commands in dispatch()**

Add entries to the H object in `dispatch()`:
```javascript
translate: a => this.cmd_translate(a),
inject: a => this.cmd_inject(a),
validate: a => this.cmd_validate(a),
dll_proxy: a => this.cmd_dll_proxy(a),
```

- [ ] **Step 5: Verify CLI loads without errors**

Run: `node bin/na-hook.js --help` (or `node -e "const {main} = require('./src/cli.js'); main(['--help']);"`)
Expected: help text includes new commands, no errors

- [ ] **Step 6: Commit**

```bash
git add src/cli.js
git commit -m "feat: add /translate, /inject, /validate, /dll-proxy CLI commands"
```

---

### Task 7: Extend MCP Server with Translation Tools (`src/mcp-server.js`)

**Files:**
- Modify: `src/mcp-server.js`

**Interfaces:**
- Consumes: All new modules (translate, dllGen), FridaCtrl.injectFromMap
- Produces: 5 new MCP tools added to TOOLS array and handleTool switch

**Steps:**

- [ ] **Step 1: Add imports at top of mcp-server.js**

```javascript
const translate = require("./translate");
const dllGen = require("./dll-proxy-gen");
```

- [ ] **Step 2: Add new tool definitions to TOOLS array**

Add after existing tools (before the closing `]`):
```javascript
T("export_translations",
  "Export captured strings to a translation map JSON file for editing. Preserves tags and placeholders.",
  { out_file: { type: "string", description: "Output path for translation JSON" } }, ["out_file"]),

T("import_translations",
  "Load a translation JSON file into memory, preparing for injection.",
  { in_file: { type: "string", description: "Path to translation JSON" } }, ["in_file"]),

T("inject_translations",
  "Inject loaded translations into the running game via Frida hook. Replaces strings at display layer.",
  { enc: { type: "string", enum: ["utf8", "utf16"], description: "String encoding in game (default utf8)" } }),

T("validate_translations",
  "Validate translation pairs: check tag balance, empty values, duplicate keys. Returns errors and warnings.",
  { map_file: { type: "string", description: "Path to translation JSON to validate" } }, ["map_file"]),

T("generate_dll_proxy",
  "Generate C++ DLL proxy source for persistent text injection (no Frida needed at runtime). Place compiled DLL next to game exe.",
  { out_file: { type: "string", description: "Output .cpp file path" } }, ["out_file"]),
```

- [ ] **Step 3: Add handler cases in handleTool()**

```javascript
case "export_translations": return captureText(() => app.cmd_translate("export " + args.out_file));
case "import_translations": return captureText(() => app.cmd_translate("import " + args.in_file));
case "inject_translations": return captureText(async () => {
  const enc = args.enc || "utf8";
  await app.fc.injectFromMap(app._resolve(args.map_path || path.join(app.gameDir, "translations.json")), enc);
  console.log("injection complete. check /events for results.");
});
case "validate_translations": return captureText(() => app.cmd_validate(args.map_file));
case "generate_dll_proxy": return captureText(() => app.cmd_dll_proxy(args.out_file));
```

- [ ] **Step 4: Update server instructions in initialize handler**

Update the `instructions` string to include the new translation workflow steps after capture.

- [ ] **Step 5: Verify MCP server loads**

Run: `node -e "const mcp = require('./src/mcp-server.js'); console.log('TOOLS count:', mcp.TOOLS.length);"
Expected: `"TOOLS count: 20"` (15 existing + 5 new)

- [ ] **Step 6: Commit**

```bash
git add src/mcp-server.js
git commit -m "feat: add 5 MCP tools for translation workflow (export, import, inject, validate, dll-proxy)"
```

---

## Summary of Changes

| File | Action | Responsibility |
|------|--------|----------------|
| `src/translate.js` | **Create** | Translation I/O: JSON/CSV/PO export/import, tag preservation, validation |
| `src/hooks/tag_detect.js` | **Create** | Frida hook: detect and report UI formatting tags in game text |
| `src/hooks/inject_text.js` | **Create** | Frida hook: replace strings at display layer using translation map |
| `src/dll-proxy-gen.js` | **Create** | Generate C++ DLL proxy for persistent injection without Frida |
| `src/frida-ctrl.js` | **Modify** | Add `injectFromMap()` method |
| `src/cli.js` | **Modify** | Add `/translate`, `/inject`, `/validate`, `/dll-proxy` commands |
| `src/mcp-server.js` | **Modify** | Add 5 new MCP tools for the translation workflow |

Total: 4 new files, 3 modified files. ~600 lines of new code across all files.
