---
name: game-nikke
description: "Use when the game is GODDESS OF VICTORY: NIKKE on PC (nikke.exe, nikke_Data) and you extract, translate, apply or restore its locale tables with na-hook (na-hook nikke extract/import/check/apply/restore)."
---

# GODDESS OF VICTORY: NIKKE (PC) with na-hook

Use the downloaded locale workflow below and `na-hook nikke --help`. Follow the test section below for catalog checks and rollback. Track UI, lobby and story coverage separately. The general translate loop and review rules are in **game-translation-workflow** and **game-translation-review-release**.

## Extract

- Use the directory containing `nikke.exe` and `nikke_Data` as the game root. Run the default Unity extraction for assets and check the result's `nikke_locale_cache` field. The downloader stores candidate `.lsc` files at `<install-root>/Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus/raw`. na-hook counts files with the `NKDB` header separately from Unity assets. An explicit loose NKDB `.lsc` source reports the unsupported format.
- Use Node 22.13+ with node:sqlite. Run `na-hook nikke extract <project>` from an unmodified install and preserve the clean export. Extracting again after applying Vietnamese can replace English source text. Run `na-hook nikke import <project> Locale_System` for UI. Substitute `Locale_MainScenario` for campaign, `Locale_SubScenario` for subplots or `Locale_Character` for character lines. Import one downloaded table at a time. Only nonempty English text is imported. Use translation_batch and translation_apply. Keep table keys distinct even when labels repeat, and preserve tags, variables and line breaks.
- The extract command uses the offline NKDB reader at `src/py/extract_story.py` or the NIKKE project's copy under `extractors/`. It needs Python 3.11+ with SQLite deserialize support and PyCryptodome. Run `python src/py/extract_story.py --game <game-root> --out <project>/story/locale.sqlite3 --report <project>/story/coverage.json` with an existing output directory. It resolves logical locale files through `saus/catalog.ndb` and exports the text tables with their original keys. The NIKKE project importer accepts locale table names so translation can proceed in batches.
- Reconcile `nikke_Data/StreamingAssets/sd.bin#CampaignStageTable.json` dialogue IDs to locale scenes. Verify `d_main_01_01_s`, which has 35 keys in the tested installation. Some Chapter 26 stage IDs use zero-padded numbers while their locale keys omit the zero. Match those aliases while retaining the original key such as `Locale_MainScenario:d_main_26_1_s_1`. Track field talk separately from the stage-dialogue total.
- Prioritize player-facing UI from verified sources. `DefaultKeySettings.json` contains Unity input-action identifiers and bindings. Leave those rows, diagnostic templates and font data out of the translation batch.

## Test and release (local)

- Run `na-hook nikke check <project> Locale_System` or substitute the exact downloaded locale table. Report verified and changed counts separately. Temporary NKDB rebuilds check the source text, tokens, unchanged rows and both catalogs.
- For a requested local installation close NIKKE and its launcher, keep other mod managers idle and run `na-hook nikke apply <project> Locale_System`. Preserve `story/nikke-backups`. Never overwrite an installed LSC with a loose copy.
- Select English in game. Verify accents, clipping, dynamic values and story separately. Record only screens actually observed. For missing text or revisions, close both processes and run `na-hook nikke restore <project>` once per applied table, newest first. Stop on an unknown catalog after an update.
- For the separate local UI snapshot workflow, run `na-hook package --game nikke` from the project only when `story/UI-vi/catalog.before` and `story/UI-vi/package` match this build. This experimental EXE uses the prepared snapshot, not editor rows. Select the parent containing NIKKE and Unity. Uninstall with the same EXE. Do not mix its rollback with `nikke restore` or reuse an older catalog after game updates.
- This CLI flow is local. Keep game resources and project backups out of toolkit releases.

## Edit translations

Open the editor with `translation_editor` and give the user the URL. If the agent restarts, the user can reopen it with `na-hook translate edit --project <project_dir>`.
