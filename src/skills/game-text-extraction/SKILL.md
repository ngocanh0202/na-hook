---
name: game-text-extraction
description: Use when getting translatable text out of a game's files with na-hook — project_extract per engine, unpacking archives, encrypted Unreal paks (AES key), Unity assets, RPG Maker, Ren'Py, plain JSON/CSV — and deciding whether offline extraction is exhausted before any Frida/runtime capture.
---

# Extract game text offline (before any Frida)

Goal: fill `<project>/translations.json` from the game files with `project_extract`. Everything here is read-only on the game folder; unpacked or decrypted copies go into the project folder, never the game folder.

Run the checklist for the engine `game_profile` reported. Record each attempt (command, result, error) — you will need it if you later ask the user about Frida.

## Per engine

| Engine | Do this |
|---|---|
| RPG Maker MV / MZ | `project_extract` (no source). Reads `data/*.json` (`www/data` on MV): messages, choices, speaker names, database, System terms. Encrypted *images/audio* (`.rpgmvp`, `.png_`) do not matter: the text JSON is plain. |
| Ren'Py | `project_extract` (no source). Reads `.rpyc`, `.rpa` archives and `.rpy` offline; needs Python 3 (`python`/`py` on PATH). If it says Python is missing, ask the user to install Python 3, then retry. |
| Unity (Mono or IL2CPP) | 1) StreamingAssets / loose `*.json` localization → `project_extract {source: "<Game>_Data/StreamingAssets/.../file.json"}`. 2) Assets: `project_extract` (no source) or `project_extract {source: "<Game>_Data/resources.assets"}` — UnityPy reads TextAsset, MonoBehaviour (I2 Localization `I2Languages`, custom dialogue tables). Needs Python + `pip install UnityPy`; if missing, ask the user to install it and retry. 3) IL2CPP games whose MonoBehaviours have no type tree: the result says incomplete; report it, then try the `.bundle` / `sharedassets*.assets` files one by one. |
| Unreal (UE4 / UE5) | `project_extract` (no source; `culture` = language the game shows, default `en`). Needs `repak`. Encrypted paks: ask the user for the AES key (`0x…`, 64 hex digits) — they may know it from the game's modding community — and pass `aes_key` (or set `NA_HOOK_AES_KEY`). Never guess or brute-force keys. |
| Plain data (any engine) | A `*.json` file with the strings → `project_extract {source: "<relative path>"}`. CSV/PO/XML: tell the user, and convert it to JSON inside the project only if they agree. |
| Godot | Not extracted by na-hook yet. Explain: GDRE Tools (gdsdecomp) unpacks the `.pck` into a folder *outside the game*; look for `*.csv` / `*.po` / `*.translation`; then a JSON source can be extracted. |
| Kirikiri (`.xp3`), RPG Maker XP/VX/Ace (`Game.rgss*a`) | External unpackers (GARbro / KrkrExtract, RGSS decrypter) into a folder outside the game, then translate the scripts with the user's tool of choice. Explain the steps; do not run unknown downloaded tools yourself. |
| Lua / native / unknown | `game_inventory {min_size: 100000, sort: "size"}` → `extract_strings {file}` on the big data files and on `.lua` / `.luac` / `.txt` / `.dat`. Readable sentences = a plain text table: if it is JSON, `project_extract {source}`; otherwise show the user where the text is. Only unreadable/encrypted data with no known format counts as "offline exhausted". |

## GODDESS OF VICTORY: NIKKE (PC)

- Use the directory containing `nikke.exe` and `nikke_Data` as the game root. Run the default Unity extraction for assets and check the result's `nikke_locale_cache` field. The downloader stores candidate `.lsc` files at `<install-root>/Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus/raw`. na-hook counts files with the `NKDB` header separately from Unity assets. An explicit loose NKDB `.lsc` source reports the unsupported format.
- Use Node 22.13+ with node:sqlite. Run `na-hook nikke extract <project>` from an unmodified install and preserve the clean export. Extracting again after applying Vietnamese can replace English source text. Run `na-hook nikke import <project> Locale_System` for UI. Substitute `Locale_MainScenario` for campaign, `Locale_SubScenario` for subplots or `Locale_Character` for character lines. Import one downloaded table at a time. Only nonempty English text is imported. Use translation_batch and translation_apply. Keep table keys distinct even when labels repeat, and preserve tags, variables and line breaks.
- The extract command uses the offline NKDB reader at `src/py/extract_story.py` or the NIKKE project's copy under `extractors/`. It needs Python 3.11+ with SQLite deserialize support and PyCryptodome. Run `python src/py/extract_story.py --game <game-root> --out <project>/story/locale.sqlite3 --report <project>/story/coverage.json` with an existing output directory. It resolves logical locale files through `saus/catalog.ndb` and exports the text tables with their original keys. The NIKKE project importer accepts locale table names so translation can proceed in batches.
- Reconcile `nikke_Data/StreamingAssets/sd.bin#CampaignStageTable.json` dialogue IDs to locale scenes. Verify `d_main_01_01_s`, which has 35 keys in the tested installation. Some Chapter 26 stage IDs use zero-padded numbers while their locale keys omit the zero. Match those aliases while retaining the original key such as `Locale_MainScenario:d_main_26_1_s_1`. Track field talk separately from the stage-dialogue total.
- Prioritize player-facing UI from verified sources. `DefaultKeySettings.json` contains Unity input-action identifiers and bindings. Leave those rows, diagnostic templates and font data out of the translation batch.

## Reverse:1999 (PC Global)

- For the main English locale table, call `project_extract` with `source: "reverse1999_Data/StreamingAssets/PersistentRoot/configs/language/json_language_en.json.dat"`. If needed, call it again with `json_language_server_en.json.dat` in the same directory. The reader was verified against PC Global 3.9.1 and uses Node.js only. Use `Windows/configs/language` under `StreamingAssets` if the files are there.
- These tables contain a mix of dialogue, UI and other text. Rows keep their original `language_<id>` in `source_ref.locator`. The locale tables do not provide story order. Chapter and dialogue references live in separate `datacfg_*.dat` tables, such as `json_episode`, `json_chapter_map_element_dialog` and `json_hero_story_plot`.
- Extract `reverse1999_Data/StreamingAssets/EN_Language.json` separately for login/account text. This file is base64-encoded JSON and uses the regular JSON source route.

## Reading the result

### Order and group Reverse:1999 translations

1. Translate verified UI first. Start with the login/account JSON. Use `json_language_prefab` and `json_language_coder` references to identify other UI candidates and check their context before grouping them.
2. For story, join `language_<id>` references from `json_chapter` and `json_episode` to the English locale table. Keep chapter and episode IDs with their text. Use verified chapter/episode relationships and in-game order. Follow scene/dialogue links only where the source establishes them. The numeric language IDs alone do not establish chapter membership or dialogue order.
3. Keep main story, event story and character story separate when the data identifies them. Track unlinked dialogue separately with its original ID and source. Mention gaps in the chapter report and continue translating the known rows.
4. Keep one project translation store so a shared language ID retains its translation across chapters. Record UI and chapter batches in the project progress notes. If the user requests separate deliverables, export per-section translation files or reports that retain IDs. The verified runtime reads one TSV and looks up original text, so report duplicate English strings with conflicting Vietnamese values before packaging. Chapter grouping does not create separate installable patches.

For Reverse:1999, follow `game-translation-review-release` for the verified Unity/Lua proxy and TSV workflow. The login sidecar and locale JSON are development outputs.

- `added` > 0 → continue with the translate loop (skill **game-translation-workflow**, step 4).
- `errors` / `complete: false` → report them; try the next candidate source before giving up.
- `unsupported extraction source` → the source type is not supported: try another candidate from discovery.

## Project-local extractor for unsupported formats

Identify the missing localization file and verify a small sample of readable text before importing. When a format needs multiple steps (for example, opening a bundle and decoding a table), keep the extractor, its dependencies, and intermediate files in the project. Open game inputs in read-only mode.

Create `<project>/extractor.json`. Ask the user to approve the executable, arguments, preflight, and script before running either mode. Review changes to those inputs before rerunning. The program runs with your account permissions, so use trusted code. Ordinary extraction does not execute this configuration.

```json
{
  "executable": ".venv/Scripts/python.exe",
  "args": ["extractors/locale.py"],
  "preflight_args": ["extractors/locale.py", "--check"],
  "dependencies": ["extractors/locale.py"],
  "inputs": ["Data/locale.dat"]
}
```

- `executable` can be a PATH command, an absolute executable path, or a project-relative executable path. Use a project-local virtual environment (as shown for Windows) when packages are required. The preflight should verify required imports or decoders and exit nonzero with a message naming any missing dependency. `dependencies` optionally lists project-relative files that must exist before preflight.
- The process runs from the project directory without a shell. `NA_HOOK_EXTRACTOR_INPUTS` contains the absolute paths of the declared game files as a JSON array in configuration order. Keep progress on stderr. On success, stdout must contain one UTF-8 JSON document, up to 64 MiB.

```json
{
  "sources": [
    {
      "source": "Data/locale.dat",
      "entries": [{ "locator": "menu.start", "value": "Start", "context": "Main menu" }]
    }
  ],
  "diagnostics": []
}
```

Use game-relative source paths with forward slashes and stable, unique locators per source. Equal text at different locators represents separate rows. Each diagnostic has a `stage`, a declared `source`, and a `message`. For a partially readable source, emit its readable rows and a diagnostic, then exit zero. A source with a diagnostic or missing from the output cannot mark prior rows as removed. A source listed with no entries and no diagnostic is treated as fully read when other sources yield rows. An entirely empty run reports `status: "empty"` and preserves the store. A fatal error exits nonzero and imports nothing.

Run `na-hook extract --project-extractor --check` followed by `na-hook extract --project-extractor`, or use `project_extract {project_extractor: "check"}` then `project_extract {project_extractor: "run"}`. Check the imported sample in `translation_batch`. Record the exact rerun command, the configured inputs, and any unreadable sources or records in the project notes.


## Morimens (offline)

The bundled `src/py/morimens_extract.py` recognizes Windows Morimens localization bundles. List installed locales with `python morimens_extract.py --list <game-directory>`. Use the project-local extractor configuration above, and declare the selected bundle as an input, for example `_game_data_/DownLoad/text_en.ab`. The project's Python environment needs UnityPy. Configure the script with `--key-file <project key file>` and `--streams <project JSON file>`. Add the same arguments and `--check` to `preflight_args`. The key file holds 16 bytes or 32 hexadecimal digits, and the streams file maps byte lengths to hexadecimal decoding streams of those lengths. Supply only decoding resources you are authorized to use and keep them in the project. Add both files to `dependencies` so changes are included in the update fingerprint.

The extractor reports readable and unresolved counts per TextAsset; those sources are partial. Locators use the table name and logical record key without the content-dependent checksum. Ambiguous identities are reported for review. Add more locale bundles to the configuration only when their decoding inputs are available. Prefer separate translation projects when translating the same game into different target languages.

## When offline extraction is exhausted

Only after every row of the engine's checklist failed: tell the user, in one short message, (1) what you tried and the errors, (2) that the runtime route needs Frida, someone to play through the content, and may trip anti-cheat. Continue with **game-runtime-capture** only if they agree. Unity and Lua games often still have runtime-only text (UI built in code); offer runtime capture as a *supplement* after extraction, not a replacement.

CLI equivalents: `na-hook extract [--source <relative-path>] [--aes-key 0x...] [--culture en]`, `na-hook inventory --ext .json`.
