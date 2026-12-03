---
name: game-runtime-capture
description: Use ONLY after offline extraction with na-hook failed and the user agreed, or when the user explicitly asks for Frida — capturing game text at runtime (frida_spawn / load_hook / get_captures), testing translations in the running game (translate_inject), or playing without Frida (native_build).
---

# Runtime capture and in-game testing (Frida)

Precondition — check before the first Frida call:
- capturing text: `project_extract` was tried and the **game-text-extraction** checklist is exhausted, and the user agreed to the runtime route; or the user asked for Frida themselves.
- testing translations (`translate_inject`): allowed any time after translations exist.

Online games / anti-cheat (EAC, BattlEye, Vanguard…): warn that Frida, the native runtime and proxy DLLs may be detected and the account banned; continue only if the user accepts.

## Capture (needs the human)

0. Elevation is OFF by default. Only when the user EXPLICITLY asks: `frida_spawn`/`frida_attach` accept `elevated: true` (a UAC prompt appears; only the helper is elevated, locked to that target, exits with the session). Error `740`/`0x2E4` on a normal start = retry with `elevated: true` after the user approves; `1223` = the user declined UAC: stop and ask. Never suggest running the agent or the MCP server as Administrator.
1. `frida_spawn {exe}` (or `frida_attach` when the game is already running).
2. `load_hook {target}` — `auto` picks by profile; `unity` (UI text setters + OnEnable), `lua`, `tag_detect` (capture + tag classification); unknown engines: `pe_info` then `hook_exports`.
3. `frida_resume`.
4. Ask the user to play through menus, dialogue, item/skill descriptions, settings. You cannot play.
5. `get_captures {limit: 100}`. Empty = wrong hook or statically linked text: go back to `pe_info` / `hook_exports`.
6. `project_import_captures` (source `captures`). Outside a project: `export_translations {out_file: "translations.json", language: "vi"}`. Merges; never overwrites existing values.

Then translate with the loop in **game-translation-workflow** (step 4).

## Test in game and iterate

0. `font_check`: fonts without Vietnamese letters show boxes; tell the user before testing.
1. `translate_inject {translation_file}` (validates first; refuses on errors).
2. The user checks in game. Boxes → `translate_inject {translation_file, font: "Segoe UI"}` (opt-in, RAM-only; UGUI labels change typeface, TMP gets a fallback; `font_tmp: false` skips TMP). Cut-off text → shorten.
3. `get_captures {source: "untranslated"}` → `project_import_captures {source: "untranslated"}` → translate → `translate_inject` again (reloads in place).

Keys with placeholders are templates: `"Score: %d"` → `"Điểm: %d"` also translates `Score: 120` at runtime. Many variants of one sentence = add ONE template key.

## Unreal without a project

`unreal_extract` (AES key from the user) → `unreal_import {culture}` → translate → `unreal_build {culture}` → `frida_spawn` → `unreal_mount` (before resume) → `frida_resume`, or `native_build`.

## Play without Frida

`native_build` generates a launcher + runtime DLL project in the work dir (Unity, Lua, Unreal mount, templates). The user runs `build.bat` once, then `play.bat`. Re-run after translation changes. Missing strings land in `native/64bit/untranslated.txt` → `project_import_captures {source: "native/64bit/untranslated.txt"}`.

Never ask the user to copy files into the game folder; na-hook refuses to write there.
