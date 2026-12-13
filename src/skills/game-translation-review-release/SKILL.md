---
name: game-translation-review-release
description: Use when a na-hook game translation needs human review (translation editor, review HTML file, CSV/PO for translators, translation_import) or a release for players (patch_build, proxy DLL, release_package installer).
---

# Human review and release (na-hook)

Before packaging, use `patch_preflight` to choose a route and see unresolved checks. Prefer a supported file patch for offline games. For an online game, record official localization/mod support or documented proxy permission in the project's `release-policy.json`. Select a DLL only when explicitly requested and its compatibility has been verified for the current build. Record actual game-copy observations for dialogue, menus, Vietnamese glyphs, and uninstall before calling a file patch verified. See `docs/project-maintenance.md` in the na-hook repository.

## NIKKE PC local tests

- Run `na-hook nikke check <project> Locale_System` or substitute the exact downloaded locale table. Report verified and changed counts separately. Temporary NKDB rebuilds check the source text, tokens, unchanged rows and both catalogs.
- For a requested local installation close NIKKE and its launcher, keep other mod managers idle and run `na-hook nikke apply <project> Locale_System`. Preserve `story/nikke-backups`. Never overwrite an installed LSC with a loose copy.
- Select English in game. Verify accents, clipping, dynamic values and story separately. Record only screens actually observed. For missing text or revisions, close both processes and run `na-hook nikke restore <project>` once per applied table, newest first. Stop on an unknown catalog after an update.
- For the separate local UI snapshot workflow, run `na-hook package --game nikke` from the project only when `story/UI-vi/catalog.before` and `story/UI-vi/package` match this build. This experimental EXE uses the prepared snapshot, not editor rows. Select the parent containing NIKKE and Unity. Uninstall with the same EXE. Do not mix its rollback with `nikke restore` or reuse an older catalog after game updates.
- This CLI flow is local. Keep game resources and project backups out of toolkit releases.

## Review — the agent translates, a human decides

Never approve or request changes yourself, and never claim the user approved something they did not.

- User on this machine: `translation_editor` → give them the URL. They filter, search, edit, press **Duyệt** (approve) or **Cần sửa** (request changes, with a note).
- Reviewer elsewhere without na-hook: `translation_review_export {only: "unreviewed"}` → give the user `html_path` to send. The reviewer presses **Tải file kết quả** and sends back a `.json` → `translation_import {file}`.
- Translator in a spreadsheet or Poedit: `export_translations {out_file: "tr.csv", source: "translations.json"}` (or `.po`) → they fill `value` (CSV also has `review`, `note`) → `translation_import {file}`.
- Report `translation_import` results: `rejected` (placeholder broken), `conflicts` (source or value changed since export; nothing overwritten), `fuzzy_skipped`, `unknown`.
- Then `translation_batch {only: "changes_requested"}` → read `review.note` → fix → `translation_apply`. A new value sends the row back to "waiting for review".

## Release for players (project mode, Windows)

### Reverse:1999 PC Global

- Keep the original `EN_Language.json` and `json_language_*.json.dat` files. On PC Global 3.9.1, replacing the original login table failed to change the tested intro label. Replacing the main locale tables caused the startup locale loader to receive empty data.
- Extract and translate by source ID. For translated login rows, `patch_build` generates `reverse1999_Data/StreamingAssets/EN_Language_vi.json` as base64 JSON. It preserves untouched entries and checks the original value before substituting a translation.
- For translated locale rows, `patch_build` generates `na-hook-reverse1999-locales.json` with translations keyed by source table and `language_<id>`. The file is a development payload. Packaging requires a verified adapter that supports this format.
- The verified PC Global 3.9.1 intro workflow uses the na-hook `version.dll` proxy and `na-hook-translations.tsv`. The Unity IL2CPP and Lua runtime hooks were active when a human observed `Start` rendered as `Vào game`. Redirecting the login JSON opened the sidecar but did not change the intro.
- Use a clean release project for this runtime route. Build `proxy_template {dll: "version"}` and `proxy_build`, then export the selected translations as `proxy_tsv`. Test the DLL and TSV alone on a full game copy with the original tables. Record the observed text with `proxy_evidence` and `proxy_verify`. Run `release_package {proxy: ...}` and check install and rollback. Keep development payloads from `patch_build` out of that release.
- Verify more UI and story lines individually, including font coverage and duplicate source strings with different translations. The intro test covers four exact runtime keys. The locale JSON, Unity bundles and font integration still require separate runtime support and tests.

### Other supported games

For offline file patches, call `release_prepare {package_installer: true}` after translation and review. It builds the patch, checks preflight and returns the installer path on Windows if packaging is ready. Use `release_prepare {}` to inspect the result before packaging. If it reports `status: "blocked"`, address the preflight checks. Test the installer on a game copy and record the actual observations with `patch_preflight`.

File-based patches use the RPG Maker MV/MZ, Ren'Py or Unreal builders. Unity extraction produces translation rows. For an offline Unity release, supply rebuilt game files in `release/patch-extra`.
1. `patch_build` → `release/patch` (translated files mirroring the game folder). Rows with "changes requested" are always left out; `require_approved: true` ships only approved rows — ask the user which they want. Read the report:
   - `stale`: the game changed since extraction → `project_extract` again.
   - `long_messages`: RPG Maker messages longer than 4 lines.
   - `review`: approved / pending / changes_requested counts.
   - `game_fonts.advice`: fonts lack Vietnamese letters → ask the user for a .ttf/.otf with Vietnamese, put it in the project, `patch_build {font}`.
2. `release_package` → `release/na-hook-<id>.exe`.

Runtime-translated engines (Unity UI text, Lua): `proxy_template` (default version.dll) → `proxy_build {recipe: "adapter/recipe.json"}` (Visual Studio C++) → ask the HUMAN to copy the game to a scratch folder, put the DLL + `na-hook-translations.tsv` next to the exe, play and tell you a translated line they saw → `proxy_evidence {file, observed}` with THEIR words → `proxy_verify {file}` → `release_package {proxy: "adapter/<dll>"}`.

Both kinds can ship together. Give the user `installer_path` and explain it correctly: it is an **installer for the translation, not a launcher**. Players run it once, choose (or type) the game folder path and press **Cài đặt Việt hóa**; it copies the patch / proxy DLL into the game folder and exits. They then play by launching the game's own exe (or Steam / their usual shortcut) as before. **Gỡ cài đặt** (run the installer again, same folder) restores every original file. The installer refuses a different game version (exe hash). Never describe it as "run this to play"; `play.bat` (native_build) and `na-hook play` are only for testing on the translator's machine.

After a verified release, `skill export` (CLI `na-hook skill export`) writes a per-game skill into `<project>/skills/` so a later session can resume with the known route.
