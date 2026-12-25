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
| Unity (Mono or IL2CPP) | 1) StreamingAssets / loose `*.json` localization → `project_extract {source: "<Game>_Data/StreamingAssets/.../file.json"}`. 2) Assets: `project_extract` (no source) or `project_extract {source: "<Game>_Data/resources.assets"}` — UnityPy reads TextAsset, MonoBehaviour (I2 Localization `I2Languages`, custom dialogue tables). Needs Python + `pip install UnityPy TypeTreeGeneratorAPI` (the second package rebuilds the type trees that release builds strip); if missing, ask the user to install it and retry. 3) If the result still says MonoBehaviours have no type tree, it is incomplete: report it, then try the `.bundle` / `sharedassets*.assets` files one by one. |
| Unreal (UE4 / UE5) | `project_extract` (no source; `culture` = language the game shows, default `en`). Needs `repak`. Encrypted paks: ask the user for the AES key (`0x…`, 64 hex digits) — they may know it from the game's modding community — and pass `aes_key` (or set `NA_HOOK_AES_KEY`). Never guess or brute-force keys. |
| Plain data (any engine) | A `*.json` file with the strings → `project_extract {source: "<relative path>"}`. CSV/PO/XML: tell the user, and convert it to JSON inside the project only if they agree. |
| Godot | Not extracted by na-hook yet. Explain: GDRE Tools (gdsdecomp) unpacks the `.pck` into a folder *outside the game*; look for `*.csv` / `*.po` / `*.translation`; then a JSON source can be extracted. |
| Kirikiri (`.xp3`), RPG Maker XP/VX/Ace (`Game.rgss*a`) | External unpackers (GARbro / KrkrExtract, RGSS decrypter) into a folder outside the game, then translate the scripts with the user's tool of choice. Explain the steps; do not run unknown downloaded tools yourself. |
| Lua / native / unknown | `game_inventory {min_size: 100000, sort: "size"}` → `extract_strings {file}` on the big data files and on `.lua` / `.luac` / `.txt` / `.dat`. Readable sentences = a plain text table: if it is JSON, `project_extract {source}`; otherwise show the user where the text is. Only unreadable/encrypted data with no known format counts as "offline exhausted". |

## Game-specific skills

- NIKKE PC → load skill **game-nikke**.
- Reverse:1999 PC Global → load skill **game-reverse1999**.

## Reading the result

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
