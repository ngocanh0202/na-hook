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
4. **Translate all extracted player-visible text by default.** A request to Việt hóa the game authorizes the full translation loop. Start translating as soon as extraction yields rows. Keep working after the first sample, progress update or successful batch. Honor an explicit scope such as UI only.
   - For Reverse:1999, process UI first, then story in part → chapter → episode order wherever the extracted data establishes that order. Follow the Reverse:1999 section in `game-text-extraction`. Track translation and testing by chapter. Use one combined runtime release for a game copy, since the installer writes shared DLL and TSV paths.
   - Work in units of 50 with `translation_batch {only: "untranslated", limit: 50, offset: 0}`. Use the glossary, source path and neighboring entries for context. Translate player-visible text into Vietnamese. Keep placeholders, markup and required line breaks. Keep UI labels short. Leave technical data and genuinely ambiguous rows unchanged and record their IDs and reasons.
   - Save each batch with `translation_apply` using the revision returned by the batch and entries containing `id`, `value` and `expected_value`. Fix validation rejections and retry those rows. For a conflict, reread the current row, preserve edits already made and apply only against the fresh revision.
   - Fetch from offset 0 after each successful write because the untranslated list shrinks. If deferred rows fill earlier pages, use `next_offset` to reach other rows and reset to 0 after the next write. Continue until a full pass finds no actionable rows. Keep existing translations and use the saved project to resume after interruptions.
   - Report cumulative saved, rejected and deferred counts during long runs. Finish with `validate_translations {translation_file: "translations.json"}` and `font_check`. Report remaining rows with reasons and distinguish translation coverage from in-game display. For Reverse:1999, follow the verified Unity/Lua proxy and TSV route in the release skill when testing translated UI.
5. **Human review** (skill **game-translation-review-release**): `translation_editor` URL or `translation_review_export` file. Never approve on the user's behalf.
6. **Release** (same skill): use `patch_build` then `release_package` for supported file-based patches. For Unity, supply prepared files in `release/patch-extra` or follow the review-and-release skill's verified proxy workflow. Give the user `installer_path` once packaged.

## Online games / anti-cheat

EAC, BattlEye, Vanguard, … : warn first that Frida, the native runtime and proxy DLLs may be detected and the account banned. File routes (`project_extract` → `patch_build` → `release_package`) never touch the game process — prefer them.

## Keep state

Copy `docs/game-translation-agent-template.md` (from the na-hook repo) to `<project>/docs/<game>-translation-agent.md` and update it after each step: route chosen and why, what extraction attempts failed, glossary, progress, open issues.

## Log unresolved na-hook problems

After applicable diagnostics and retries, record unsupported formats, tool failures, or workflow gaps that block work or require a workaround. On the first problem create `<project>/issuses/issue.md` and its parent directory. Give each problem its own heading. Include the date, affected step, na-hook version if known, tool or command, expected and actual behavior, checks attempted, impact, and any workaround. Omit credentials and private game content.

Update the existing entry when the same problem recurs. Continue unaffected translation work. Keep the log in the project for the user to review. The user decides which issues to file on GitHub and files them separately.

## Do not

- Start with Frida, or suggest Frida before offline extraction was tried (see the rule above).
- Call tools that are not in the tool list; invent AES keys, observed in-game text or user approvals.
- Copy files into the game folder or ask the user to.
