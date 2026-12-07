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

## When offline extraction is exhausted

Only after every row of the engine's checklist failed: tell the user, in one short message, (1) what you tried and the errors, (2) that the runtime route needs Frida, someone to play through the content, and may trip anti-cheat. Continue with **game-runtime-capture** only if they agree. Unity and Lua games often still have runtime-only text (UI built in code); offer runtime capture as a *supplement* after extraction, not a replacement.

CLI equivalents: `na-hook extract [--source <relative-path>] [--aes-key 0x...] [--culture en]`, `na-hook inventory --ext .json`.
