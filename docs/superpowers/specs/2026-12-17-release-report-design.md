# Release report for the AI agent (#26)

## Intent

na-hook is driven by an AI agent through MCP: the agent translates, builds the patch,
reads the result and fixes what went wrong; the human installs and plays. Issue #26 asks
for a safe review → apply workflow. Most of it already exists (#16 stale detection, #22
preflight + hashes, #23 untranslated prompt, installer backup/uninstall, review states).
What is missing is that **the agent cannot see, from the tool it just called, which rows
did not ship, why, in which file, and how to undo what it did.** This change adds that to
the results of the existing tools.

## Release rule (user's decision)

A release ships every row that has a translation; a row without one keeps the original
text. Rows marked "Cần sửa" (changes_requested), `needs_review` and `source_missing` stay
out, as today (`isReleasable`). `require_approved` keeps its default (false).

## Goals

1. `patch_build` (and `release_prepare`, which embeds it) returns a per-source report:
   for each source file with something not applied, counts and row ids of what was left out
   and why.
2. A row whose placeholders/tags fail strict validation no longer aborts the whole build:
   it is left out (the game keeps the original text for it) and reported as `invalid` with
   its id and first error. The same applies to the proxy TSV built by `release_package`.
3. Stale rows are reported per source with ids (RPG Maker and Reverse:1999 already detect
   them). Unreal reports rows whose source text matches no `.locres` entry as `unmatched`.
   Ren'Py cannot check at build time: its per-source entry says so and points to
   `project_update`.
4. Every apply-like tool result carries a `rollback` text for its route:
   - `patch_build` / `release_prepare` / `release_package`: na-hook never writes the game
     folder; the installer backs up replaced files and "Gỡ cài đặt" restores and verifies
     them; to discard a build, rebuild or delete `release/patch`.
   - `translate_inject`: in-memory only; `frida_stop` or restarting the game undoes it.
   - `native_build`: the game folder is untouched; stop using `play.bat` and delete the
     generated `native/<bits>bit` folder.
5. `translate_inject` and `native_build` leave out the same rows as `patch_build`
   (changes_requested, needs_review, source_missing) when the file carries those fields,
   and report how many were left out. Plain translation files without review fields
   behave as today.
6. Skills: `game-translation-review-release` gets a route table (engine → route → what is
   written where → rollback → what the human must check in game) and states plainly that
   a successful build/apply/inject does not prove the text renders in game; only the
   human's observations recorded with `patch_preflight` count. `game-translation-workflow`
   says: after `patch_build`, read the per-source report, fix `invalid` and
   `changes_requested` rows with `translation_batch {id}` / `translation_apply`, rebuild.
   The skill notes that approval belongs to the human, including via `translation_import`.

## Report shape (fixed parts)

- `build.by_source`: an array, only sources with at least one row not applied, sorted by
  number of problem rows (most first), capped at 50 sources; `build.sources_clean` counts
  the rest. Each entry: `source`, `applied`, and for each reason present
  (`invalid`, `stale`, `unmatched`, `changes_requested`, `needs_review`, `source_missing`,
  `not_approved`)
  `{count, ids}` with at most 20 ids; `untranslated` is a count only (it ships as original
  text by rule).
- `invalid` ids come with the first validation error each.
- `build.counts` keeps its current keys and adds `invalid` and `unmatched`.
- `build.next`: one line telling the agent to fetch the listed ids with
  `translation_batch {id}` (or `{source, only}`) and fix them, then rebuild.
- `patch_preflight` keeps blocking on stale rows; `invalid` does not block (those rows ship
  as original text, like untranslated ones).

## Calls made after the builder check (author's calls)

1. **Unreal `unmatched` does not block `patch_preflight`.** It gets its own count
   (`counts.unmatched`), separate from `stale`. Blocking would make packaging fail where it
   succeeds today (anti-goal). The report and skill tell the agent to re-extract.
2. **`require_approved: true` adds the reason `not_approved`** (translated, no approval),
   with count and ids, so a source is never "clean" while its rows were held back.
3. **`release_package` with a proxy** reports dropped rows as a flat
   `invalid: {count, ids}` (≤20 ids, each with its first error) in its result. If every row
   is invalid, the existing "no reviewed translations to package" error stays: that is the
   accepted "nothing left to package" case.
4. **Same rule on every route:** `translate_inject` and `native_build` also leave out
   rows that fail validation (instead of `translate_inject` refusing the whole file),
   and report them like the other routes. `native_build` starts validating. The
   user's rule (a row that cannot ship keeps the original text) applies everywhere.
5. **Only per-entry errors become `invalid`:** placeholder/tag mismatches of one row.
   File-level errors (empty key, duplicate id/key) still abort as today. Validation
   needs a per-row result (row → errors) instead of only the joined `Entry i "…"` strings.

## Non-goals

- The browser editor (filters by source, speaker column, machine-draft badge): a later issue
  following #31.
- NIKKE `nikke apply` (CLI only today): handled with #27/#28.
- Blocking an agent from approving through `translation_import`: approval does not decide
  what ships, so it is only documented.
- A new MCP tool (`release_report`): rejected, agents skip extra steps.
- Changing `require_approved`'s default.

## Anti-goals

- A build must never fail where it succeeds today (except nothing at all left to package).
- No tool output may claim or imply the translation renders correctly in game.
- Output must stay bounded: a game with thousands of bad rows must not produce a
  multi-megabyte result.

## Approaches considered

1. **Extend the existing tool results (chosen by the user).** The report arrives where the
   agent already is; cost: longer results, bounded by the caps above.
2. New `release_report` tool. Old tools unchanged, but the agent must remember an extra
   call; the #30 experiment showed agents skip such steps.

## Left to the builder

- Exact field names inside each entry beyond those fixed above; where the per-row
  validation lives (`approvedBySource` today); how `translate_inject` filters
  (temporary filtered file or in-memory map); exact rollback wording.
