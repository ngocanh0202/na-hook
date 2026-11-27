---
name: game-translation-workflow
description: "Use when translating a Windows game with na-hook. Covers the full 6-step pipeline: profile game -> capture strings with Frida hooks -> detect engine tags -> translate with tag preservation -> inject at runtime -> verify. Also covers DLL Proxy generation for persistent injection without Frida."
---

# Game Translation Workflow Skill

## Overview

This skill teaches the **na-hook 6-step game translation workflow** for Windows games (offline/single-player only). It combines static analysis, dynamic Frida hooking, tag-aware translation, and runtime injection — plus an optional DLL Proxy path for persistent injection without Frida.

## When to Use

- You have a Windows game to translate to Vietnamese (or other language)
- Game is offline/single-player (anti-cheat will block/ban Frida/DLL injection)
- You want a repeatable pipeline: detect → capture → translate → inject → verify
- You need to preserve engine formatting tags (Unity `$C$`, Unreal `#`, Godot `%`, HTML-like, printf placeholders)

## Core Principle

**Never modify game files on disk.** All operations happen in RAM (Frida) or via proxy DLL (native intercept). The original game binaries remain untouched.

---

## The 6-Step Pipeline

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    GAME TRANSLATION WORKFLOW (6 STEPS)                  │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                         │
│  1. PROFILE          2. CAPTURE           3. DETECT TAGS               │
│  ───────────         ─────────            ───────────                  │
│  na-hook profile     /spawn + /hook       /hook tag_detect             │
│  --json              /resume              (or run tag analysis)        │
│  → engine info       → play game          → tag report per string      │
│  → runtime/arch      → /log + /dump       → classify by engine         │
│                                                                         │
│  4. TRANSLATE        5. INJECT            6. VERIFY                    │
│  ───────────         ─────────            ───────                      │
│  Edit translations.json                 /inject translations.json      │
│  AI translates,                          utf8/utf16                    │
│  preserve tags                           → play game                   │
│  → validated JSON                         → text is translated         │
│                                                                         │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Step 1: Profile Game (Static Analysis)

**Goal**: Identify engine, runtime, architecture, main exe, import table, large data files.

```bash
# CLI one-shot (no Frida needed, safe for any game)
na-hook profile "C:\Games\YourGame" --json > profile.json

# Or in REPL
na-hook "C:\Games\YourGame"
fg> /profile --json
```

**Output (profile.json) contains**:
```json
{
  "tool": "na-hook",
  "dir": "C:\\Games\\YourGame",
  "engines": ["Unity"],           // or Unreal, Godot, Electron, Lua
  "il2cpp": false,                // true = IL2CPP, false = Mono
  "runtimes": ["Lua", ".NET/Mono"],
  "arch": "64",
  "main_exe": "Game.exe",
  "exe_bits": 64,
  "imports": {
    "total": 142,
    "lua": ["lua_tolstring", "lua_tostring", ...],
    "mono": ["mono_string_new", ...]
  },
  "data_files": [
    {"file": "Data/data.unity3d", "size_kb": 524288},
    {"file": "Data/Managed/Assembly-CSharp.dll", "size_kb": 2048}
  ],
  "advice": [
    "Lua runtime detected -> /spawn Game.exe, then /hook lua, then /resume...",
    "Unity Mono detected -> /spawn Game.exe, /hook unity_mono, /resume."
  ]
}
```

**If no engine detected**: Fallback to `/files` → `/pe <exe>` → `/strings <file>` → `/hook_exports`.

---

## Step 2: Capture Strings (Dynamic Frida)

**Goal**: Run game with Frida, hook string functions, play through content, dump captured text.

### Choose the right hook:

| Engine / Runtime | Hook Command | Target Functions |
|------------------|--------------|------------------|
| Lua (R1999, Genshin, HSR) | `/hook lua` | `lua_tolstring`, `lua_tostring`, `luaL_checklstring` |
| Unity Mono | `/hook unity_mono` | `mono_string_new`, `mono_string_new_len` |
| Unreal C++ | `/hook unreal` | `FString::ToWide`, `FString::ToAnsi` |
| Godot (GDNative) | `/hook godot` | `godot_print`, `godot_push_error` |
| Unknown / Custom | `/hook generic` | Auto-detects `*string*`, `*localiz*` exports |
| Specific exports | `/hook_exports fn1,fn2 --arg 1 --enc utf16` | Any exported function |

### Full capture session:

```bash
na-hook "C:\Games\YourGame"
fg> /spawn Game.exe          # or /attach Game.exe if already running
fg> /hook lua                # or unity_mono, unreal, godot, generic, auto
fg> /resume
    # --- PLAY GAME: go through dialogues, menus, item descriptions ---
fg> /log 100                 # review recent captures
fg> /search keyword          # find specific strings
fg> /dump captured.tsv       # export TSV: function<TAB>text
```

**Output (captured.tsv)**:
```
lua_tolstring	The clock has stopped.
lua_tolstring	Timekeeper, we must go.
lua_tolstring	Score: %d points
```

---

## Step 3: Detect Engine Tags

**Goal**: Identify formatting tags in captured strings so translations preserve them.

```bash
fg> /hook tag_detect
    # Plays through game again, or re-analyzes existing captures
fg> /log 50
```

**Tag patterns detected**:
- **Placeholders**: `{0}`, `{1}`, `%s`, `%d`, `%0.2f`
- **Escapes**: `\n`, `\r`, `\t`
- **Unity rich text**: `$C$...$C$`, `$S$...$S$`
- **Unreal**: `#...#`, `##...##`
- **Godot**: `%...%`, `%%...%%`
- **HTML-like**: `<br>`, `<size=24>`, `</size>`, `<color=red>`
- **BBCode-style**: `[color=red]`, `[/color]`, `[font=Arial]`

**Output**: Each string tagged with its engine-specific markers.

---

## Step 4: Translate with Tag Preservation

**Goal**: Create `translations.json` with translations that keep all tags intact.

### Export captures to translation template:

```bash
# In REPL after captures:
fg> /dump translations.json    # exports JSON with tags preserved
```

**Or use TranslateModule directly** (Node.js):
```javascript
const { TranslateModule } = require('./src/translate');
const t = new TranslateModule();
t.exportJSON(captures, 'translations.json');
```

### translations.json format:

```json
{
  "metadata": {
    "tool": "na-hook",
    "created": "2026-11-27T10:00:00.000Z",
    "language": "vi",
    "format_version": "1.0"
  },
  "strings": [
    { "key": "The clock has stopped.", "value": "Đồng hồ đã dừng lại.", "tags": [], "source_fn": "lua_tolstring" },
    { "key": "$C$Timekeeper, we must go.$C$", "value": "$C$Người giữ thời gian, chúng ta phải đi.$C$", "tags": ["$C$"], "source_fn": "lua_tolstring" },
    { "key": "Score: %d points", "value": "Điểm: %d", "tags": ["%d"], "source_fn": "lua_tolstring" },
    { "key": "[color=red]Warning[/color]", "value": "[color=red]Cảnh báo[/color]", "tags": ["[color=red]", "[/color]"], "source_fn": "lua_tolstring" }
  ]
}
```

### Validation before inject:

```bash
fg> /validate translations.json
# Or: node -e "const {TranslateModule}=require('./src/translate'); const t=new TranslateModule(); console.log(JSON.stringify(t.validate(t.importJSON('translations.json')),null,2))"
```

**Validation checks**:
- ✅ Non-empty key and value
- ✅ Tag balance: every tag in key exists in value
- ✅ No duplicate keys
- ⚠️ Warning: value > 3x key length (UI overflow risk)

---

## Step 5: Inject at Runtime

### Option A: Frida Injection (temporary, per-session)

```bash
fg> /inject translations.json utf8
    # or: /translate translations.json (default utf8)
    # encoding: utf8 | utf16 (match game's internal string encoding)
```

**How it works**: `inject_text.js` hook replaces strings at display layer:
- Lua: intercepts `lua_tolstring` return value
- Unity Mono: intercepts `mono_string_new` argument
- Unreal: intercepts `FString::ToWide` return value
- Generic: intercepts `DrawTextA`, `TextOutA`, `ExtTextOutA`

### Option B: DLL Proxy (persistent, no Frida needed)

```bash
# Generate C++ DLL proxy source
fg> /dll-proxy translations.cpp lua_tolstring,lua_tostring

# Or via MCP (AI agent):
# dll_proxy_generate { functions: ["lua_tolstring", "lua_tostring"], translation_file: "translations.json" }
# dll_proxy_save { cpp_source: "...", output_path: "proxy.cpp", create_build_script: true }
```

**Build the DLL** (Windows):
```cmd
# MSVC (Visual Studio)
cl /LD /O2 /Fe:proxy.dll proxy.cpp

# MinGW
g++ -shared -O2 -o proxy.dll proxy.cpp -lstdc++
```

**Deploy**: Place `proxy.dll` + `translations.json` next to `Game.exe`. Launch game normally — strings replaced automatically.

---

## Step 6: Verify & Iterate

1. **Play game** → confirm Vietnamese text appears, tags render correctly
2. **Check for issues**:
   - Missing translations → add to `translations.json`, re-inject
   - Tag corruption → validate tag balance, fix translation
   - UI overflow → shorten translation or adjust UI (out of scope)
   - Crashes → check encoding (utf8 vs utf16), hook stability
3. **Export final deliverables**:
   - `translations.json` (for Frida injection)
   - `translations.csv` (for spreadsheet collaboration)
   - `translations.po` (for Crowdin/Weblate/POEditor)
   - `proxy.dll` + `translations.json` (for DLL Proxy distribution)

---

## Common Engine-Specific Notes

### Unity IL2CPP
- **Frida hooks DON'T WORK** (no `mono_*` exports)
- Use **AssetRipper** to dump asset bundles → translate `.txt`/`.json` assets → repack
- na-hook only used for `/profile` to confirm IL2CPP

### Anti-Cheat Games
- **EAC, BattlEye, Vanguard** → inject will be blocked/ban account
- **Only use on offline/single-player games**

### Encoding Issues
- Game uses UTF-16 internally → use `/inject translations.json utf16`
- Game uses ANSI/CP1252 → use `/hook_exports ... --enc ansi`
- Test both if unsure

---

## MCP Server Integration (AI Agent Workflow)

Start MCP server:
```bash
na-hook mcp
```

Configure in Claude Code / opencode / Hermes:
```json
{ "mcpServers": { "na-hook": { "command": "na-hook", "args": ["mcp"] } } }
```

**AI agent conversation flow**:
1. *"Profile game at D:\Games\X"* → calls `game_profile`
2. *"Follow the advice to capture strings"* → `frida_spawn` → `load_hook` → `frida_resume`
3. *"Get captures and export to translation file"* → `get_captures` → `dump_captures`
4. *"Translate and inject"* → AI translates → `translate_inject`

---

## Quick Reference: CLI Commands

| Phase | Command | Purpose |
|-------|---------|---------|
| **Profile** | `na-hook profile "dir" --json` | Full static analysis (no Frida) |
| | `/profile [path] [--json]` | In REPL |
| **Capture** | `/spawn <exe> [args]` | Launch with Frida (paused) |
| | `/attach <name\|pid>` | Attach to running process |
| | `/hook <lua\|unity_mono\|unreal\|godot\|generic\|auto>` | Load hook script |
| | `/hook_exports <names> [--arg N] [--enc ansi\|utf16]` | Hook arbitrary exports |
| | `/resume` | Resume paused process |
| | `/log [n]` | View last N captures |
| | `/dump <file.tsv\|.json\|.csv\|.po>` | Export captures |
| **Tags** | `/hook tag_detect` | Detect engine formatting tags |
| **Translate** | `/inject <file.json> [utf8\|utf16]` | Inject translations via Frida |
| | `/translate <file.json>` | Alias for inject (utf8 default) |
| | `/validate <file.json>` | Validate translation pairs |
| **DLL Proxy** | `/dll-proxy <out.cpp> <fn1,fn2,...>` | Generate C++ DLL proxy source |
| **MCP Tools** | `game_profile`, `frida_spawn`, `load_hook`, `frida_resume`, `get_captures`, `dump_captures`, `translate_inject`, `dll_proxy_generate`, `dll_proxy_save`, `translate_list_hooks` | AI agent control |

---

## Anti-Patterns to Avoid

| ❌ Don't | ✅ Do |
|----------|-------|
| Modify game `.exe`/`.dll` on disk | Use Frida (RAM) or DLL Proxy (side-by-side) |
| Translate without tag detection | Run `/hook tag_detect` first |
| Skip validation | Always `/validate` before inject |
| Use Frida on online games | Only offline/single-player |
| Assume UTF-8 encoding | Test both `utf8` and `utf16` |
| Overwrite strings in-place (C++) | Allocate new memory, return new pointer |

---

## Related Skills

- **systematic-debugging** — when injection fails or game crashes
- **test-driven-development** — when adding new hook scripts for unsupported engines
- **writing-plans** — when planning translation for a new game with unknown engine