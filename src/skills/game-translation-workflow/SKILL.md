---
name: game-translation-workflow
description: "Use when the user asks to translate / localize / Việt hóa / dịch a Windows game with na-hook, or to continue a translation (\"dịch tiếp NIKKE\"), with or without a game folder path (\"dùng na-hook dịch game tại D:\\Games\\X\"). Entry point of the na-hook skills: sets up the project, extracts text OFFLINE from the game files first (Frida only as a last resort with the user's consent), runs the translate loop, human review, and builds the Vietnamese patch/installer. Works with any agent that has the na-hook MCP tools or CLI."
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

## See or edit translations at any time

When the user asks to see, edit, review or open the translation page (for example "xem bản dịch", "sửa bản dịch", "mở trang review"), at any step and even mid-batch:

1. Call `translation_editor` and give the URL.
2. In the same message, give the command that reopens the page without you, with the real project path: `na-hook translate edit --project <project_dir>`. The page runs inside your MCP server and stops when you or the session restart; that command keeps it running in the user's own terminal until Ctrl+C.
3. Hold `translation_apply` until the user says to continue, then fetch a fresh batch from offset 0.

## Game-specific skills

- NIKKE PC → load skill **game-nikke**.
- Reverse:1999 PC Global → load skill **game-reverse1999**.

## Steps

0. **Project.** `project_status`. If it says "project required", look for an existing project before asking anything: `project_list`. The game is listed → `project_init {project_dir}`, read its `AGENTS.md` (hand-over notes), tell the user the progress in one line and go on at step 4; do not ask for the game folder or repeat setup and risk warnings. Several match → ask which one. None matches → `project_init {game_dir: "<path the user gave>"}` (optional `project_dir`, `exe`); ask for the path only now. An entry under `on_other_computers` (`project_dir: "remote:<id>"`) stays on another computer: `project_init` returns its guide instead of an AGENTS.md, only the translate loop and `translation_editor` work from here, and everything else is done on that computer. Tell the user the project path and that `NA_HOOK_WORKDIR=<project>` reopens it later. Never write into the game folder; na-hook refuses anyway.
0b. **Upgrading a project made by an older na-hook** (or moving work into a new project): load skill **project-upgrade**. In short: `project_init` in a NEW folder for the same game, then `project_import_from {from: "<old project folder>"}` to preview and `{from, apply: true}` to copy translations, reviews, glossary, translation guide and NIKKE backups. Report conflicts and rejected rows, then extract again (step 2). Tell the user the old folder can be deleted only when `old_project_deletable` is true; otherwise list `keep_reasons`.
1. **Discover** (skill **game-discovery**): `game_profile` → engine, `main_exe`, `routes`, `fonts`. Ask the user only when the main exe is ambiguous. `game_inventory {kind/extension/name_contains, limit}` for the file map.
2. **Extract text offline** (skill **game-text-extraction**): `project_extract` with the source/keys the engine needs. Report `added`, `files`, `errors`, `translations_path`.
2b. **Game already has a Vietnamese proxy patch** (a DLL proxy or plugin someone installed): `proxy_import {}` lists translation files in the game folder. Pick one (pass `swap: true` when `vietnamese_side` is `key`), preview with `proxy_import {file}`, then `proxy_import {file, apply: true}`. Report `filled`, `added`, `conflicts`, `rejected`. Import `untranslated.txt` too when listed. Then review imported rows with `translation_batch {only: "unreviewed"}` and translate the rest with `only: "untranslated"`. Translations embedded inside a DLL cannot be read: say so.
3. **Only if step 2 is exhausted and the user agrees:** runtime capture (skill **game-runtime-capture**).
4. **Translate all extracted player-visible text by default.** A request to Việt hóa the game authorizes the full translation loop. Start translating as soon as extraction yields rows. Keep working after the first sample, progress update or successful batch. Honor an explicit scope such as UI only.
   - Choose the translation method from the user's request. For story, humor, names and short UI labels default to the current AI agent. Use translation_batch with context and glossary and save through translation_apply. `na-hook translate ai --project <dir> --limit 50` only exports a work batch for the agent.
   - Offline machine translation uses Hy-MT on a local server. Run `translation_machine {check: true}` first. If it reports no server, tell the user what `mt_setup {}` plans to install and download, ask the user, and only after they agree call `mt_setup {confirm: true}`; follow the background job with `mt_setup {}` until done, then check again. If the plan is manual, show the user its instructions. For offline English to Vietnamese via MCP, preview with `translation_machine {limit: 50}` and save requested drafts with `translation_machine {limit: 50, save: true}`. For a full machine pass use `translation_machine {all:true, save:true}` or `na-hook translate machine --project <dir> --all --save`. With all enabled, limit sets page size only. Use source/query to keep the requested scope. Report scanned, translated, saved, skipped and error counts from the summary, not the length of the samples. If stopped, check conflicts and reload before resuming. Use `translation_batch {only: "machine_drafts"}` to fetch saved drafts for AI revision. Pass id, expected_value and batch revision to translation_apply. For CLI, preview `na-hook translate machine --project <dir> --limit 50` using the local Hy-MT server. Add `--save` to write requested drafts. Follow next_offset with --offset, reload on conflicts and report partial failures. Keep machine_provider drafts unapproved. Use `na-hook translate ai --project <dir> --drafts` to fetch unreviewed machine drafts, then use translation_apply with their current expected_value. Review broken sentences, names, punctuation, glossary matches, UI length and uppercase labels with the agent. Never silently substitute a machine pass for a requested AI translation. Neither mode installs into the game.
   - **AGENTS.md.** The project folder has an `AGENTS.md` with the translation rules and a hand-over section. Read it first; before stopping, update `## Tiến độ và bàn giao` (what is done, what is a draft, open questions, next step). Missing or old: `na-hook project agents`.
   - **Translation guide.** Every project batch has `guide`: the project's `translation-guide.md` (characters, address pairs, style). A row's speaker is in `source_context` (`Speaker: <name>`). Before translating dialogue:
     - If the guide's character or address tables lack a speaker or the person they talk to, fill them from the game text. Never guess a character's gender or relationship: if the text does not state it, ask the user once, listing every unclear character and what you need (gender, who they talk to, how they relate).
     - While you wait, write those characters under `## Chờ người dùng xác nhận` and keep translating UI, system text, narration and lines between known characters. Skip rows that involve a waiting character, using `next_offset`. Do not fill them with neutral pronouns.
     - Save guide changes with `translation_guide {content, expected_hash}`, using the hash from the batch `guide` or your last read. A batch guide marked `truncated` has no hash: read the full guide with `translation_guide` before editing it. On `GUIDE_CONFLICT`, merge your edits into the current guide and retry. A batch whose `guide.missing` is true: create the guide from `translation_guide` first.
     - Use the address pair from the guide for each line: who speaks (`source_context`), who listens (context), what the speaker calls the listener and themselves. Add new characters and changed relationships to the guide as soon as you meet them.
     - Ren'Py patches replace text by source line: two speakers saying the same English line share one translation. Pick wording that fits both.
   - Work in units of 50 with `translation_batch {only: "untranslated", limit: 50, offset: 0}`. Use the guide, glossary, source path and neighboring entries for context. Translate player-visible text into Vietnamese. Keep placeholders, markup and required line breaks. Keep UI labels short. Leave technical data and genuinely ambiguous rows unchanged and record their IDs and reasons.
   - Save each batch with `translation_apply` using the revision returned by the batch and entries containing `id`, `value` and `expected_value`. Fix validation rejections and retry those rows. For a conflict, reread the current row, preserve edits already made and apply only against the fresh revision.
   - Fetch from offset 0 after each successful write because the untranslated list shrinks. If deferred rows fill earlier pages, use `next_offset` to reach other rows and reset to 0 after the next write. Continue until a full pass finds no actionable rows. Keep existing translations and use the saved project to resume after interruptions.
   - Report cumulative saved, rejected and deferred counts during long runs. Finish with `validate_translations {translation_file: "translations.json"}` and `font_check`. Report remaining rows with reasons and distinguish translation coverage from in-game display.
5. **Human review** (skill **game-translation-review-release**): `translation_editor` URL plus `na-hook translate edit --project <project_dir>`, or `translation_review_export` file. Never approve on the user's behalf.
6. **Release** (same skill): use `release_prepare {package_installer: true}` for supported offline file patches on Windows. Read `build.by_source`: for each listed row id (`invalid`, `changes_requested`, `stale`, …) fetch it with `translation_batch {id}`, fix it with `translation_apply`, and build again; untranslated rows ship as the original text. Review its preflight report, then test the installer on a game copy and record observations with `patch_preflight`. Unity text extracted from asset files is written back the same way; text captured only at runtime needs the review-and-release skill's verified proxy workflow. Give the user `installer_path` once packaged.

## Online games / anti-cheat

EAC, BattlEye, Vanguard, … : warn first that Frida, the native runtime and proxy DLLs may be detected and the account banned. File routes (`project_extract` → `patch_build` → `release_package`) never touch the game process — prefer them.

## Keep state

Copy `docs/game-translation-agent-template.md` (from the na-hook repo) to `<project>/docs/<game>-translation-agent.md` and update it after each step: route chosen and why, what extraction attempts failed, glossary, progress, open issues.

## Report and fix na-hook issues

1. **Log locally.** After diagnostics and retries, record unsupported formats, tool failures, and workflow gaps that block progress or require a workaround. Create `<project>/issuses/issue.md` on the first issue. Give each problem its own heading with the date, affected step, na-hook version, tool or command, expected and actual behavior, checks tried, impact, and workaround. Update the existing entry when the same issue recurs. Continue unaffected translation work.
2. **Report upstream.** When the user has requested upstream reporting for the run or enabled it as a standing preference, search open and closed issues in [ngocanh0202/na-hook](https://github.com/ngocanh0202/na-hook/issues). Reuse the matching issue and add a comment only when you have new evidence. Otherwise, create an issue with a minimal reproduction, version, expected and actual behavior, impact, and any workaround. Use an authenticated GitHub capability, then save the issue URL in the local entry. Publish only na-hook defects or actionable gaps. Keep game assets, translations, local paths, credentials, and decoder inputs private. Use synthetic example data wherever possible. If publication is unavailable, retain the local report and record the blocker.
3. **Review and fix.** Reproduce the failure, trace it through the relevant code and tests, and identify the root cause. When a na-hook checkout is available, make the smallest source fix on a separate branch or worktree, preserving unrelated work. Add a regression check that fails before the fix where feasible. Review your own diff for existing callers, data compatibility, and unintended effects. Run the regression check and relevant tests, then retry the failed translation step against the fixed checkout if the test can be run safely. For a project-specific configuration error, fix the project configuration and retry. Translation review decisions still belong to the human reviewer.
4. **Record the result.** Update the local entry with the root cause, fix, test results, and next action so the run can resume. If you have authorization to report upstream, add the verified fix details to the linked issue when they are new. Keep upstream code changes local until the user authorizes publishing them. Leave the issue open while a fix is pending or unverified. Close it only after the fix reaches upstream and the user has authorized closure.

## Do not

- Start with Frida, or suggest Frida before offline extraction was tried (see the rule above).
- Call tools that are not in the tool list; invent AES keys, observed in-game text or user approvals.
- Copy files into the game folder or ask the user to.
