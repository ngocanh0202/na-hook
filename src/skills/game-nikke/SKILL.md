---
name: game-nikke
description: "Use when the game is GODDESS OF VICTORY: NIKKE on PC (nikke.exe, nikke_Data) and you extract, translate, apply or restore its locale tables with na-hook (nikke_extract / nikke_import / nikke_apply / nikke_restore, or na-hook nikke ...)."
---

# GODDESS OF VICTORY: NIKKE (PC) with na-hook

Use the MCP tools below (project mode). The CLI does the same: `na-hook nikke extract <project>`, `na-hook nikke import|check <project> --all` (or table names), `na-hook nikke apply <project> --all`, `na-hook nikke restore <project>`. Track UI, lobby and story coverage separately. The general translate loop and review rules are in **game-translation-workflow** and **game-translation-review-release**.

Requirements: Node 22.13+ (node:sqlite), Python 3.11+ with PyCryptodome.

## Upgrade from an older project

Old project made by an earlier na-hook: create a new project for the same game, then `project_import_from {from: "<old project>"}` (preview) and `{..., apply: true}` BEFORE `nikke_extract`. It copies the translations and `story/nikke-backups`; without those backups a patch installed from the old project cannot be undone. Then `nikke_extract` (if it refuses because the game is patched, `nikke_restore` from the new project first), `nikke_import`, check, apply. The old folder may be deleted only when `old_project_deletable` is true.

## Extract and import

- Game root = the directory containing `nikke.exe` and `nikke_Data`. The downloaded locale tables live in `<install-root>/Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus` (`catalog.ndb` + `raw/`). The default Unity extraction reports them in `nikke_locale_cache`.
- `nikke_extract {}` reads every downloaded English table into `<project>/story/locale.sqlite3` and records the catalog hash. It refuses while the game still has na-hook's Vietnamese patch: `nikke_restore` first, or use an unmodified install. If it lists `vietnamese_tables`, that extract came from a patched game; do not import those tables.
- `nikke_import {}` (or `{tables: ["Locale_System", ...]}`) merges the tables in one write. Only non-empty English rows are imported. It refuses a `locale.sqlite3` extracted from a patched catalog or with Vietnamese in the English column. A `warning` that the game changed since extraction means: run `nikke_extract` again first.
- Tables: `Locale_System` (UI), `Locale_MainScenario` (campaign), `Locale_SubScenario` (subplots), `Locale_Character` (character lines), and the others the extract lists.
- Translate with `translation_batch` / `translation_apply`. Keep table keys distinct even when labels repeat; preserve tags, variables (`{0}`, `%s`, `@name`) and line breaks.
- Reconcile `nikke_Data/StreamingAssets/sd.bin#CampaignStageTable.json` dialogue IDs to locale scenes. Verify `d_main_01_01_s` (35 keys in the tested installation). Some Chapter 26 stage IDs are zero-padded while their locale keys are not; keep the original key such as `Locale_MainScenario:d_main_26_1_s_1`. Track field talk separately from stage dialogue.
- Leave `DefaultKeySettings.json` (input bindings), diagnostic templates and font data out of translation.

## Check and apply

- `nikke_apply {}` only CHECKS (nothing written): every table is rebuilt in a temporary folder and verified. Read the result per table:
  - `status`: `ready` (will change), `unchanged`, `nothing_to_apply`, `failed` (with `error`; the other tables are unaffected).
  - `held`: row ids left out, by reason — `invalid` (tokens differ), `stale` (the game's English changed), `needs_review`, `changes_requested`, `source_missing`, `untranslated`. Fetch them with `translation_batch {id}`, fix, check again. Those rows keep the original English in game.
- Call `nikke_apply {apply: true}` only when the user asks, after they close NIKKE and its launcher (and keep other mod managers idle). All selected tables are installed in one catalog switch with one backup in `story/nikke-backups`. Preserve that folder.
- To install revised translations on a game na-hook already patched, `nikke_restore` first (repeat until `catalog_patched` is false), then check and apply every table again. While `catalog_patched` is true, `nikke_apply` does not check and `apply: true` is refused.
- If the call times out, do not apply again blindly: `nikke_apply {}` returns `catalog_patched` and `last_apply` (from `story/nikke-last-apply.json`: `in_progress`, an `error`, or the finished result).
- A successful apply does not prove the text renders. Ask the user to select English in game and check accents, clipping, dynamic values and story; record only screens they actually saw.

## Restore

`nikke_restore {}` with NIKKE and its launcher closed undoes the last apply: one restore per apply, newest first (a batch apply is one restore). It refuses when the installed catalog was not produced by na-hook — after a game update the patched catalog is already replaced.

- Check, apply and restore do not need Administrator. If a NIKKE tool says it `cannot read the NIKKE catalog` (EPERM), an earlier apply or restore was run as Administrator by na-hook 0.11.11 or older and left `catalog.ndb` readable by administrators only. Tell the user; with NIKKE and its launcher closed, they either run `na-hook nikke restore <project>` once from an Administrator terminal with the updated na-hook, or reset the folder permissions with the `icacls ... /reset /T /C` command the error prints. Then check again from the normal session. Do not ask them to keep running na-hook as Administrator.

## After a game update

1. Ask the user what the game shows. English back means the update replaced the patched catalog (the Vietnamese is gone, nothing is broken). `nikke_restore` will refuse; that is expected.
2. `nikke_extract {}` — reads the new English. If it refuses because the patch is still installed, run `nikke_restore` first.
3. `nikke_import {}` — unchanged rows keep their translation; rows whose English changed become `needs_review` (value reset, `previous_translation` kept); new rows are untranslated; rows removed from the game become `source_missing` and are never sent.
4. Translate: `translation_batch {only: "needs_review"}`, then `{only: "untranslated"}`.
5. `nikke_apply {}` to check, then `nikke_apply {apply: true}` when the user asks; the user verifies in game.

## Local UI snapshot installer (experimental)

`na-hook package --game nikke` from the project only when `story/UI-vi/catalog.before` and `story/UI-vi/package` match this build. It uses the prepared snapshot, not editor rows. Select the parent containing NIKKE and Unity; uninstall with the same EXE. Do not mix its rollback with `nikke_restore` or reuse an older catalog after game updates. Keep game resources and project backups out of toolkit releases.

## Edit translations

Open the editor with `translation_editor` and give the user the URL. If the agent restarts, the user can reopen it with `na-hook translate edit --project <project_dir>`.
