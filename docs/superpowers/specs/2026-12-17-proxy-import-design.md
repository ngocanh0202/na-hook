# Import translations from an installed proxy (#32)

## Intent

A game already runs a Vietnamese patch delivered as a DLL proxy. The user wants to pull those
translations into a na-hook project and keep translating what is missing, instead of starting
over. As with the rest of na-hook, an AI agent drives it over MCP; the human reviews.

Two kinds of proxy are in scope:

1. **na-hook's own proxy.** It reads `na-hook-translations.tsv` next to the DLL
   (`key<TAB>value`, `\\ \t \n \r` escaped) and writes `untranslated.txt` (one escaped key per line).
2. **Another team's proxy or plugin that keeps its translations in text files** next to the
   game: XUnity.AutoTranslator style `key=value` files, generic `key<TAB>value`, CSV or JSON.

## Goals

- Find candidate translation files in the game folder and show the agent enough (format, line
  count, sample pairs, which side looks Vietnamese) to pick the right file and direction.
- Preview an import, then write it on request: fill untranslated rows, add texts the project does
  not have yet as runtime rows, report everything else.
- Feed `untranslated.txt` into the project so "what is still missing" becomes untranslated rows.

## Non-goals / anti-goals

- No reverse engineering of translations embedded, compressed or encrypted inside a DLL.
  That is per-game work and gets its own issue.
- Never overwrite a translation already in the project silently. Never approve imported rows:
  approval stays with the human.
- Never write into the game folder (read only).

## Approaches considered

- **A. Extend `translation_import` with more formats.** Smallest change, but that tool matches by
  id/key one-to-one, rejects ambiguous keys and drops texts the project lacks, which is exactly the
  proxy case (runtime keys, the same text in many rows). Rejected.
- **B. One new MCP tool `proxy_import`, check by default (chosen).** No `file`: list candidates.
  With `file`: preview. With `apply: true`: write. Same check-then-apply shape as `nikke_apply`.
- **C. Two tools (scan + import).** Same behaviour as B, one more tool for the agent to learn.

## Design

### Formats (`src/core/proxy-import.js`, pure functions, no I/O besides reading the file)

| format | detection | parsing |
|---|---|---|
| `nahook_tsv` | file name `na-hook-translations.tsv` | split on first unescaped TAB, unescape `\\ \t \n \r` |
| `nahook_untranslated` | file name `untranslated.txt` | one escaped key per line (same unescape) |
| `xunity` | `key=value` lines; split on first `=` not preceded by `\` | unescape `\= \n \r \t \\`; skip `//` comments, `#set`/`#unset`, and `r:`/`sr:` regex lines (counted as skipped); skip `_Substitutions/_Preprocessors/_Postprocessors.txt` |
| `tsv` | other `.tsv`/`.txt` where most lines hold one TAB | first TAB splits; no unescape |
| `csv` | `.csv` | reuse the CSV reader in `review.js`; columns `key,value` (header optional; else first two columns) |
| `json` | `.json` object of string → string, or array of `{key,value}` / `[key,value]` | as is |

`format` may be forced by the caller. `swap: true` reverses key and value.

### Scan

`proxy_import {}` walks `project.game_root` (depth 4, skips files over 64 MiB and folders named
`node_modules`, `.git`, `*_Data/StreamingAssets`), keeping files whose name or content matches a
format above and that sit next to a `.dll` or under a `Translation` folder. For each: path relative
to the game root, format, pair count, 3 sample pairs (clipped), and `vietnamese_side`:
`key`, `value` or `none` (share of entries with Vietnamese-only letters, reusing the NIKKE helper's
idea). A value-side Vietnamese file is the normal case; a key-side one suggests `swap: true`.
`untranslated.txt` files are listed with a `next` pointing at the import below.
Capped at 50 candidates.

### Import (`proxy_import {file, format?, swap?, apply?}`)

`file` is relative to the game root (or absolute inside it). Pairs with an empty key or value are
skipped. Matching is by exact source text against every project row with that key:

- row untranslated → fill (counts `filled`); every row sharing the key is filled, matching how the
  proxy behaves at runtime.
- row has the same value → `unchanged`.
- row has a different value → `conflicts` (id, current, imported); never overwritten.
- `source_missing` rows → `held`.
- value breaks placeholders (strict validation, as `translation_apply`) → `rejected`.
- key not in the project → added as a runtime row (same shape as `mergeCaptures`, `origin: "runtime"`)
  with the value (counts `added`).

Imported rows get `imported_from: "<format>:<relative path>"` and no review state.
`untranslated.txt` adds keys only (through `mergeCaptures`).
Without `apply`, nothing is written and the result is the same report with `would_*` counts.
With `apply`, one locked write (project lock, revision bump). Lists in the result are capped at 20
with `*_total` counts. A `next` line says: review imported rows with
`translation_batch {only: "unreviewed"}`, then continue with `only: "untranslated"`.

### Surface

- MCP: `proxy_import` (project only). CLI: `na-hook proxy-import <project> [file] [--format f] [--swap] [--apply]`.
- Skill `game-translation-workflow`: a short "Game already has a proxy patch" step.
- README tool count and row.

## Left to the builder

Exact scan heuristics thresholds (share of TAB lines, Vietnamese ratio), CLI flag parsing style,
where the shared unescape helper lives.
