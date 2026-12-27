---
name: game-reverse1999
description: Use when the game is Reverse:1999 PC Global (reverse1999.exe, reverse1999_Data) and you extract its language tables, order UI and story translations, or test and release them through the version.dll proxy and TSV route with na-hook.
---

# Reverse:1999 (PC Global) with na-hook

**Status: on hold.** This route is kept but not being developed or checked against new game versions (last verified: PC Global 3.9.1). Tell the user this first and go on only if they still want it.

The general translate loop and review rules are in **game-translation-workflow** and **game-translation-review-release**.

## Extract

- For the main English locale table, call `project_extract` with `source: "reverse1999_Data/StreamingAssets/PersistentRoot/configs/language/json_language_en.json.dat"`. If needed, call it again with `json_language_server_en.json.dat` in the same directory. The reader was verified against PC Global 3.9.1 and uses Node.js only. Use `Windows/configs/language` under `StreamingAssets` if the files are there.
- These tables contain a mix of dialogue, UI and other text. Rows keep their original `language_<id>` in `source_ref.locator`. The locale tables do not provide story order. Chapter and dialogue references live in separate `datacfg_*.dat` tables, such as `json_episode`, `json_chapter_map_element_dialog` and `json_hero_story_plot`.
- Extract `reverse1999_Data/StreamingAssets/EN_Language.json` separately for login/account text. This file is base64-encoded JSON and uses the regular JSON source route.

## Translate

For Reverse:1999, process UI first, then story in part → chapter → episode order wherever the extracted data establishes that order. Follow the Extract section above. Track translation and testing by chapter. Use one combined runtime release for a game copy, since the installer writes shared DLL and TSV paths.

1. Translate verified UI first. Start with the login/account JSON. Use `json_language_prefab` and `json_language_coder` references to identify other UI candidates and check their context before grouping them.
2. For story, join `language_<id>` references from `json_chapter` and `json_episode` to the English locale table. Keep chapter and episode IDs with their text. Use verified chapter/episode relationships and in-game order. Follow scene/dialogue links only where the source establishes them. The numeric language IDs alone do not establish chapter membership or dialogue order.
3. Keep main story, event story and character story separate when the data identifies them. Track unlinked dialogue separately with its original ID and source. Mention gaps in the chapter report and continue translating the known rows.
4. Keep one project translation store so a shared language ID retains its translation across chapters. Record UI and chapter batches in the project progress notes. If the user requests separate deliverables, export per-section translation files or reports that retain IDs. The verified runtime reads one TSV and looks up original text, so report duplicate English strings with conflicting Vietnamese values before packaging. Chapter grouping does not create separate installable patches.

Follow the Test and release section below for the verified Unity/Lua proxy and TSV workflow. The login sidecar and locale JSON are development outputs.

## Test and release

- Keep the original `EN_Language.json` and `json_language_*.json.dat` files. On PC Global 3.9.1, replacing the original login table failed to change the tested intro label. Replacing the main locale tables caused the startup locale loader to receive empty data.
- Extract and translate by source ID. For translated login rows, `patch_build` generates `reverse1999_Data/StreamingAssets/EN_Language_vi.json` as base64 JSON. It preserves untouched entries and checks the original value before substituting a translation.
- For translated locale rows, `patch_build` generates `na-hook-reverse1999-locales.json` with translations keyed by source table and `language_<id>`. The file is a development payload. Packaging requires a verified adapter that supports this format.
- The verified PC Global 3.9.1 intro workflow uses the na-hook `version.dll` proxy and `na-hook-translations.tsv`. The Unity IL2CPP and Lua runtime hooks were active when a human observed `Start` rendered as `Vào game`. Redirecting the login JSON opened the sidecar but did not change the intro.
- Use a clean release project for this runtime route. Build `proxy_template {dll: "version"}` and `proxy_build`, then export the selected translations as `proxy_tsv`. Test the DLL and TSV alone on a full game copy with the original tables. Record the observed text with `proxy_evidence` and `proxy_verify`. Run `release_package {proxy: ...}` and check install and rollback. Keep development payloads from `patch_build` out of that release.
- Verify more UI and story lines individually, including font coverage and duplicate source strings with different translations. The intro test covers four exact runtime keys. The locale JSON, Unity bundles and font integration still require separate runtime support and tests.

## Edit translations

Open the editor with `translation_editor` and give the user the URL. If the agent restarts, the user can reopen it with `na-hook translate edit --project <project_dir>`.
