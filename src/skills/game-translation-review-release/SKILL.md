---
name: game-translation-review-release
description: Use when a na-hook game translation needs human review or editing (translation editor, "sửa bản dịch", "xem bản dịch", "duyệt", "mở trang review/editor", review HTML file, CSV/PO for translators, translation_import) or a release for players (patch_build, proxy DLL, release_package installer).
---

# Human review and release (na-hook)

Before packaging, use `patch_preflight` to choose a route and see unresolved checks. Prefer a supported file patch for offline games. For an online game, record official localization/mod support or documented proxy permission in the project's `release-policy.json`. Select a DLL only when explicitly requested and its compatibility has been verified for the current build. Record actual game-copy observations for dialogue, menus, Vietnamese glyphs, and uninstall before calling a file patch verified. See `docs/project-maintenance.md` in the na-hook repository.

## Game-specific skills

- NIKKE PC → load skill **game-nikke**.
- Reverse:1999 PC Global → load skill **game-reverse1999**.

## Review — the agent translates, a human decides

Never approve or request changes yourself, and never claim the user approved something they did not. Approval is the human's decision on every path, including `translation_import`: never write a CSV/JSON with `review` filled in yourself and import it.

- User on this machine: `translation_editor` → give them the URL, plus `na-hook translate edit --project <project_dir>` to reopen it themselves after an agent restart. They filter, search, edit, press **Duyệt** (approve) or **Cần sửa** (request changes, with a note).
- Reviewer elsewhere without na-hook: `translation_review_export {only: "unreviewed"}` → give the user `html_path` to send. The reviewer presses **Tải file kết quả** and sends back a `.json` → `translation_import {file}`.
- Translator in a spreadsheet or Poedit: `export_translations {out_file: "tr.csv", source: "translations.json"}` (or `.po`) → they fill `value` (CSV also has `review`, `note`) → `translation_import {file}`.
- Report `translation_import` results: `rejected` (placeholder broken), `conflicts` (source or value changed since export; nothing overwritten), `fuzzy_skipped`, `unknown`.
- Then `translation_batch {only: "changes_requested"}` → read `review.note` → fix → `translation_apply`. A new value sends the row back to "waiting for review".
- When a review corrects how characters address each other, or a character's gender or role, record it in the project guide with `translation_guide` and fix the other rows of that pair, so later batches follow it.

## Release for players (project mode, Windows)

### Routes and rollback

Every route ships the rows that have a translation; the others keep the game's original text. Rows with broken placeholders, "changes requested", `needs_review` or `source_missing` are left out and listed (`by_source` for patches, `invalid` for proxy tables, `left_out` for runtime routes). Each tool also returns `rollback`; pass it on to the user.

| Route | What is written, where | Rollback | What the human checks in game |
|---|---|---|---|
| RPG Maker MV/MZ file patch (`patch_build` → installer) | Translated data JSON (+ font) in `release/patch`; the installer replaces game files after backing them up | Installer → **Gỡ cài đặt** (restores and verifies the backups) | Dialogue, choices, menus, Vietnamese letters, uninstall |
| Ren'Py file patch | `game/zz_na_hook_vi.rpy` (+ font) added by the installer; the game compiles `.rpyc` | **Gỡ cài đặt** removes the added and generated files | Language selection, dialogue, menus |
| Unreal pak | `~mods/zz_na-hook_P.pak` added by the installer | **Gỡ cài đặt** removes the pak | The pak mounts, locale, dialogue, menus |
| Proxy DLL (`release_package {proxy}`) | DLL + `na-hook-translations.tsv` next to the exe, via the installer | **Gỡ cài đặt** | Translated UI text, startup, uninstall |
| Runtime test `translate_inject` | Nothing on disk; text in game memory | `frida_stop` or restart the game | The screens being tested |
| `native_build` | `native/<bits>bit` in the work dir; game folder untouched | Stop using `play.bat`, delete that folder | The screens being tested |
| NIKKE | `sqlite3.dll` proxy + translated tables in the game folder (`nikke_apply {apply: true, accept_ban_risk: true}`; account ban risk, user must accept) | `nikke_restore` — see skill **game-nikke** | Story text, UI after a game update |
| Reverse:1999 | Adapter payloads via the installer | **Gỡ cài đặt**; see skill **game-reverse1999** | Login screen, story text |

A successful `patch_build`, `release_package`, `translate_inject` or `native_build` does not prove the text renders in game (fonts, line breaks, screens nobody opened). The human's game-copy observations recorded with `patch_preflight` are the only proof; record only what the user tells you they saw.

### Supported games

For offline file patches, call `release_prepare {package_installer: true}` after translation and review. It builds the patch, checks preflight and returns the installer path on Windows if packaging is ready. Use `release_prepare {}` to inspect the result before packaging. If it reports `status: "blocked"`, address the preflight checks. Test the installer on a game copy and record the actual observations with `patch_preflight`.

File-based patches use the RPG Maker MV/MZ, Ren'Py, Unreal or Unity builders. The Unity builder writes copies of the asset files with TextAsset (JSON, CSV/TSV, lines) and readable MonoBehaviour text replaced; it needs `pip install UnityPy TypeTreeGeneratorAPI`. Do not write a script for one game first: build, then read the report. Files it cannot rebuild go in `release/patch-extra`.
1. `patch_build` → `release/patch` (translated files mirroring the game folder). Rows with "changes requested" are always left out; `require_approved: true` ships only approved rows — ask the user which they want. Read the report:
   - `by_source`: per source file, the row ids held back and why (`invalid`, `stale`, `unmatched`, `changes_requested`, `needs_review`, `source_missing`, `not_approved`). Fetch them with `translation_batch {id}`, fix, rebuild (see `next`). Untranslated rows ship as the original text.
   - `stale` / `unmatched` (Unreal): the game changed since extraction → `project_extract` again. Ren'Py cannot check this at build time (`stale_check`): run `project_update`.
   - Unity: `unmatched_reasons` (`identifier` / `technical_field` = kept on purpose because the game may look it up; `not found` = game changed, extract again), `skipped_files` with the reason, `places` (one text can be in several places). Fonts are not changed: run `font_check`.
   - `long_messages`: RPG Maker messages longer than 4 lines.
   - `review`: approved / pending / changes_requested counts.
   - `game_fonts.advice`: fonts lack Vietnamese letters → ask the user for a .ttf/.otf with Vietnamese, put it in the project, `patch_build {font}`.
2. `release_package` → `release/na-hook-<id>.exe`.

Text that is not in the game's files (Unity UI built in code, Lua): `proxy_template` (default version.dll) → `proxy_build {recipe: "adapter/recipe.json"}` (Visual Studio C++) → ask the HUMAN to copy the game to a scratch folder, put the DLL + `na-hook-translations.tsv` next to the exe, play and tell you a translated line they saw → `proxy_evidence {file, observed}` with THEIR words → `proxy_verify {file}` → `release_package {proxy: "adapter/<dll>"}`.

Both kinds can ship together. Give the user `installer_path` and explain it correctly: it is an **installer for the translation, not a launcher**. Players run it once, choose (or type) the game folder path and press **Cài đặt Việt hóa**; it copies the patch / proxy DLL into the game folder and exits. They then play by launching the game's own exe (or Steam / their usual shortcut) as before. **Gỡ cài đặt** (run the installer again, same folder) restores every original file. To update, players run the new installer over the old translation: it removes the old one, then installs (only versions packaged before this feature must be removed with their own installer first). The installer refuses a different game version (exe hash). Never describe it as "run this to play"; `play.bat` (native_build) and `na-hook play` are only for testing on the translator's machine.

**Subtitles for ScreenTrans** (screen OCR translator): when the game cannot or should not be patched (online, anti-cheat), or the user wants to preview the translation on screen, `subs_export` writes `release/<game title>.screentrans.json`. It never touches the game. Report `entries`, `held` and `warnings`; if the game version is unknown, ask the user and export again with `game_version`.

**Website for players**: when the user asks for a page or to put the translation on GitHub, `site_build` makes `website/` (progress, download, install steps). Then rewrite `website/config.js` for this game: intro, accent colour, install steps, questions, owner of the game; add an account-ban warning for online games. Look at the cover it picked (`site_images` lists others), run `site_build` again and give the user `index` to open. `site_publish` without `confirm` returns a preview: show ALL of it, wait for a clear yes about that preview, then call it again with the same options and `confirm`. Asking for a website is not yet a yes to publishing, and you never confirm on the user's behalf. Large uploads can outlive the call: run the same two steps again. `site_unpublish` takes it down, also in two steps.

After a verified release, `skill export` (CLI `na-hook skill export`) writes a per-game skill into `<project>/skills/` so a later session can resume with the known route.
