---
name: game-translation-workflow
description: "Use when the user asks to translate / localize / Việt hóa / dịch a Windows game with na-hook, usually giving a game folder path (\"dùng na-hook dịch game tại D:\\Games\\X\"). Entry point of the na-hook skills: sets up the project, extracts text OFFLINE from the game files first (Frida only as a last resort with the user's consent), runs the translate loop, human review, and builds the Vietnamese patch/installer. Works with any agent that has the na-hook MCP tools or CLI."
---

# Translate a game with na-hook (entry point)

Host-agnostic: the steps use na-hook MCP tool names; every tool has a CLI equivalent (`na-hook --help`). If no `na-hook` MCP tools are available, load the **na-hook-setup** skill first.

Every tool returns `isError: true` on failure: stop, read the message, fix the cause. Never continue as if it worked.

## The one rule: offline first, Frida last

Reading the game files is complete, repeatable, needs no human playing, and never touches the game process. Frida only sees text that a human happens to show on screen, may trip anti-cheat, and needs someone to play.

**Do NOT call `frida_spawn`, `frida_attach`, `load_hook`, `translate_inject`, `native_build` or `hook_exports` until ALL of these are true:**

1. `project_extract` was tried for this game (with the right `source` / `aes_key`) and failed or returned no player-visible text, AND
2. the **game-text-extraction** skill's checklist for the detected engine was worked through (data files, archives, keys, external unpackers), AND
3. you told the user what was tried, why it did not work, and they agreed to the runtime route.

Exceptions: the user explicitly asks for Frida / runtime capture, or `project_extract` already succeeded and you only want to *test* the translation in the running game (that is `translate_inject`, see **game-runtime-capture**).

If you notice yourself reaching for Frida "because the engine is Unity/Lua", stop: Unity assets (TextAsset, MonoBehaviour, I2 Localization, StreamingAssets JSON/CSV) are extracted offline too.

## Steps

0. **Project.** `project_status`. If it says "project required": `project_init {game_dir: "<path the user gave>"}` (optional `project_dir`, `exe`). Tell the user the project path and that `NA_HOOK_WORKDIR=<project>` reopens it later. Never write into the game folder; na-hook refuses anyway.
1. **Discover** (skill **game-discovery**): `game_profile` → engine, `main_exe`, `routes`, `fonts`. Ask the user only when the main exe is ambiguous. `game_inventory {kind/extension/name_contains, limit}` for the file map.
2. **Extract text offline** (skill **game-text-extraction**): `project_extract` with the source/keys the engine needs. Report `added`, `files`, `errors`, `translations_path`.
3. **Only if step 2 is exhausted and the user agrees:** runtime capture (skill **game-runtime-capture**).
4. **Translate loop** until `translation_batch` returns no items:
   - `translation_batch {limit: 50}` → items with context, required tags, glossary hits.
   - Translate. Keep every token of `key` exactly (`{0}` `%s` `%d` `\n` `[color=..]` `<b>` `\C[2]` `{w=0.5}` `[player]` …). Leave `value` empty when unsure. Keep UI labels short.
   - `translation_apply {entries, glossary, revision}`; resend only rejected entries.
   - Every few batches: `translation_batch {only: "flagged"}`. At the end: `validate_translations`, `font_check`.
5. **Human review** (skill **game-translation-review-release**): `translation_editor` URL or `translation_review_export` file. Never approve on the user's behalf.
6. **Release** (same skill): use `patch_build` then `release_package` for supported file-based patches. For Unity, supply prepared files in `release/patch-extra` or follow the review-and-release skill's verified proxy workflow. Give the user `installer_path` once packaged.

## Online games / anti-cheat

EAC, BattlEye, Vanguard, … : warn first that Frida, the native runtime and proxy DLLs may be detected and the account banned. File routes (`project_extract` → `patch_build` → `release_package`) never touch the game process — prefer them.

## Keep state

Copy `docs/game-translation-agent-template.md` (from the na-hook repo) to `<project>/docs/<game>-translation-agent.md` and update it after each step: route chosen and why, what extraction attempts failed, glossary, progress, open issues.

## Do not

- Start with Frida, or suggest Frida before offline extraction was tried (see the rule above).
- Call tools that are not in the tool list; invent AES keys, observed in-game text or user approvals.
- Copy files into the game folder or ask the user to.
