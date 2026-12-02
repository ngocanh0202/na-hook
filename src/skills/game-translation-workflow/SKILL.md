---
name: game-translation-workflow
description: "Use when translating an offline Windows game with the na-hook MCP tools: profile the game, capture text with Frida, build and validate translations.json, inject at runtime, iterate on untranslated strings, and apply via Frida or the native launcher (no file is ever written into the game folder); Unity and Unreal (UE4/UE5) supported."
---

# Game Translation Workflow (na-hook MCP)

Host-agnostic: this workflow applies to ANY agent that drives the na-hook MCP tools (or runs the CLI) — OpenCode, Codex, Claude Code, Gemini CLI, Cursor, ... The workflow itself is defined in terms of na-hook MCP tool names, not host APIs.

Only for offline / single-player games. Never on games with anti-cheat (EAC, BattlEye, Vanguard...).
Every tool returns `isError: true` on failure: stop, read the message, fix the cause; do not continue as if it worked.

## 0. Decide the route first

Call `game_profile` and read engines, `il2cpp`, runtimes, imports, `main_exe` and `exe_candidates`. If the notes say the main exe is ambiguous, ask the user which exe starts the game.

`game_profile` also returns `routes` (recommended route per engine with tools and steps) and `fonts`. Follow `routes` when it says `files` or `external_tool`: explain the steps to the user instead of forcing Frida.

| Profile says | Route |
|---|---|
| Lua runtime / `lua_*` imports or a Lua DLL | Frida: `load_hook lua`. Without Frida: `native_build` |
| Unity (Mono or IL2CPP) | Frida: `load_hook unity` (UI text setters + OnEnable for prefab text). Inject works the same way. Nothing is written to the game folder |
| Unreal (UE4/UE5) | `.locres` pipeline (section 5): unreal_extract / import / build / mount |
| Godot | Hooks are experimental. Prefer the `.translation` / CSV files in the `.pck` |
| Unknown | `pe_info` on the exe, `list_files` + `extract_strings` on big data files, then `hook_exports` |

### Full file map (when you need the whole tree)

When you need the complete set of game files (orientation, data-file selection, verifying the scan):

1. Call `game_inventory {dir?}` → returns **bounded JSON** over the cached full-file snapshot: `files` (page), `summary`, `highlights`, `errors`, `total`, `offset`, `count`, `next_offset`, `truncated`, `manifest_file`.
2. Page with `offset`/`limit`; filter with `kind` / `extension` / `name_contains` / `min_size`; sort with `sort`. The snapshot is cached — filters/paging never rescan.
3. Call `refresh: true` only when the game files actually changed on disk.

`game_inventory` is the file-map tool; it does not change `game_profile` results (engine detection stays independent).

## 1. Capture (needs the human)

0. Elevation is OFF by default. Only if the user EXPLICITLY asks for it (and the game is offline, no anti-cheat): `frida_spawn`/`frida_attach` accept `elevated: true` (REPL: `--elevated`). Explain first: a Windows UAC prompt appears, only the helper is elevated, it is locked to that one target and exits with the session. An ordinary start failing with error `740`/`0x2E4` means "retry with elevated:true after user approval"; `1223` = the user declined UAC (stop and ask, do not retry silently). Never suggest running the MCP host (the agent client / the na-hook MCP server) as Administrator — any host (OpenCode, Codex, Claude Code, ...) stays unelevated; elevation only happens through the explicit `elevated: true` path.
1. `frida_spawn {exe}` (or `frida_attach` if already running)
2. `load_hook {target}` (`auto` picks by profile; `tag_detect` = capture + tag classification)
3. `frida_resume`
4. Ask the user to play through menus, dialogue, item/skill descriptions, settings. You cannot play.
5. `get_captures {limit: 100}`; if empty: wrong hook / static linking; go back to step 0 fallbacks.

## 2. Build the translation file

`export_translations {out_file: "translations.json", language: "vi"}`

- Merges: new strings are appended, existing `value`s are never overwritten. Safe to repeat.
- Entry: `{ "key": "Score: %d", "value": "", "tags": ["%d"], "source_fn": "lua_tolstring" }`

## 3. Translate (your job)

Loop until `translation_batch` returns no items:
1. `translation_batch {translation_file, limit: 50}`: items with context (previous/next string), required tags, glossary hits and hints.
2. Translate them. New character names / places / skills: add them to the glossary in the same call.
3. `translation_apply {translation_file, entries: [{key, value}], glossary: [{term, translation, note}]}`. Rejected entries (placeholder mismatch) are NOT written: fix and resend only those.
4. Every few batches: `translation_batch {only: "flagged"}` to review warnings (glossary not followed, dropped tags, too long).

Rules:
- Edit only `value`; never change `key`.
- Keep every token of `key` exactly, same count: `{0}` `{0:N0}` `{name}` `%s` `%d` `%.2f` `%1$s` `%%` `\n` `[color=...]` `[/color]` `[b]` `<color=...>` `</size>` `<br/>` `</>`.
- Keep a glossary (character names, places, skills, pronoun choices) in the per-game agent doc and apply it consistently.
- Keys with placeholders are templates: `"Score: %d"` -> `"Điểm: %d"` also translates `Score: 120` at runtime (Frida inject and native runtime). When untranslated captures show many variants of one sentence with different numbers/names, add ONE template key instead of every variant.
- Keep UI labels short (buttons, tabs): a value much longer than the key overflows.
- Leave `value` empty when unsure (it is simply not injected); do not invent.
- After each batch: `validate_translations {translation_file}`. Errors (placeholder mismatch, duplicate key) must be fixed; warnings must be reviewed.

## 4. Inject and iterate

0. `font_check`: if fonts lack Vietnamese letters, tell the user before testing (boxes in game) and relay the advice.
1. `translate_inject {translation_file}` (validates first; refuses on errors)
2. Ask the user to check in game. Report: boxes instead of letters = font lacks Vietnamese glyphs: re-run `translate_inject {translation_file, font: "Segoe UI"}` (opt-in; UGUI labels containing diacritics get that OS typeface, TextMeshPro gets a global fallback; `font_tmp: false` skips TMP). RAM-only, Windows, games na-hook can inject into only; not applied by `native_build`. Tell the user UGUI labels change typeface; a Vietnamese-capable font close to the original looks best. Cut-off text = shorten.
3. `get_captures {source: "untranslated"}` lists strings shown since injection that have no translation.
4. `export_translations {out_file: "translations.json", source: "untranslated"}`, translate, validate, `translate_inject` again (reloads in place; capture hook keeps running).

## 5. Unreal (UE4 / UE5)

1. `unreal_extract` (needs repak; ask the user for the AES key if the paks are encrypted). It reports the cultures found.
2. `unreal_import {culture: "en"}` (the language the game currently shows).
3. Translate with the batch loop of step 3.
4. `unreal_build {culture: "en"}` -> patch pak in the work dir.
5. `frida_spawn` -> `unreal_mount` -> `frida_resume` (mount BEFORE resume), or `native_build`.

## 6. Unity before playing (optional)

`unity_extract` reads TextAsset / MonoBehaviour text with UnityPy (needs Python + `pip install UnityPy`) and merges it into translations.json, so you can translate before the user plays. Runtime hooks then apply the same file.

## 7. Play without Frida

`native_build` generates a launcher + runtime DLL project in the work dir (Unity, Lua, Unreal mount, templates). The user runs `build.bat` once, then `play.bat`. Re-run `native_build` after translation changes. Strings missing at runtime go to `untranslated.txt`: `export_translations {source: "<work dir>/native/64bit/untranslated.txt"}`.

**Never** ask the user to copy files into the game folder; na-hook refuses to write there.

## Keep state

Copy `docs/game-translation-agent-template.md` to `docs/<game>-translation-agent.md` and update it after each step (route chosen, hook, glossary, progress from `validate_translations`, open issues) so a later session can resume.

## Do not

- Call tools or commands that are not in the tool list.
- Translate without the user having played the relevant content (nothing to capture).
- Inject a file that fails validation.
- Use on online games.
