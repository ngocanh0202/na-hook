# NIKKE: batch apply over MCP, update-safe (#27, #28)

## Intent

NIKKE (PC) is translated by an AI agent through MCP, but its locale route is CLI-only and
applies one table per command: 30 tables took about 1 h 15 min (#27), and restoring takes
30 runs, newest first. After a game update (#28) every table has to be re-applied, and
running `nikke extract` while the catalog still holds the Vietnamese patch would read
Vietnamese as the English source. This change makes the whole NIKKE cycle — extract,
import, check, apply, restore — callable by the agent, applies many tables in one
operation, and makes the post-update path safe and documented.

## Current behaviour (for the builder)

- `src/games/nikke/nikke.js` `run([action, project, table])`: `import` merges one table
  from `story/locale.sqlite3` into the translation store; `check`/`apply` pipe
  `editsFor(rows, table)` → `[[locale_key, english, vietnamese]]` to
  `src/py/nikke_patch.py`.
- `nikke_patch.py` `run(action, game, backups, table, rows)`: `prepare` rebuilds the
  table's `.lsc` (NKDB), then `asset-catalog.cat`, then `catalog.ndb`; `apply` copies the
  new raw files into `saus/raw`, backs up the old catalog to
  `backups/<sha256 of the NEW catalog>/catalog.ndb` (+ `sha256` file holding the old
  catalog's hash) and switches the catalog. `restore` looks up
  `backups/<sha256 of the CURRENT catalog>`. Any bad row (`Token mismatch`, `Stale
  source`) raises and fails the whole table.
- Tests: `test/nikke.js` (JS selection/import), `test/nikke_patch.py` (synthetic NKDB
  integration, needs Python 3.11+ and PyCryptodome; not in `npm test` today).

## Decisions

1. **One catalog switch for many tables.** `nikke_patch.py` takes a set of tables with
   their rows. For each table it rebuilds the `.lsc`; then it rebuilds `asset-catalog.cat`
   once with all changed tables and `catalog.ndb` once, writes one backup and switches
   once. One `restore` undoes the whole batch. A single table is the batch of one (the
   existing CLI form keeps working).
2. **Bad rows are left out, not fatal** (rule from #26: what cannot ship keeps the
   original text). Per row: tokens differ → `invalid`; the game's current English is
   neither the row's source nor its translation → `stale`. They are reported per table
   with ids (the project row id, mapped from the locale key on the JS side, ≤ 20 per
   reason) and the table is applied without them. Rows the project holds back
   (`needs_review`, `changes_requested`, `source_missing`, untranslated) are counted per
   table too.
3. **Table-level failure leaves the table out, the rest still applies.** A table that is
   not in the catalog, whose resource is missing/changed, or that ends up with no rows to
   write is reported `status: "failed"` / `"nothing_to_apply"` with the reason; the other
   tables are applied. Failures that concern the shared files (`catalog.ndb`,
   `asset-catalog.cat`, NIKKE running, catalog changed during the operation, backup
   conflict) abort everything; nothing is installed.
4. **MCP tools** (project mode; the agent never needs the CLI):
   - `nikke_extract {}` — runs the existing extractor; refuses when the current catalog is
     one na-hook produced (decision 6).
   - `nikke_import {tables?}` — import one or many tables; default: every
     `Locale_*` table present in `story/locale.sqlite3` with English rows. Per-table
     added / retained / needs_review counts.
   - `nikke_apply {tables?, apply?}` — default `apply: false` = check only (nothing
     written). Default tables: every table imported into the project. Returns per table
     `{table, status, verified, changes, held: {<reason>: {count, ids}}}`, totals,
     `installed`, `in_game_verified: false`, `rollback`.
   - `nikke_restore {}` — undo the last apply. When the current catalog has no matching
     backup (typically after a game update) it refuses and says the game update already
     replaced the patched catalog.
   Long runs print one progress line per table on stderr.
5. **CLI:** `na-hook nikke import|check|apply <project> <Locale_Table...|--all>`.
   `extract` and `restore` unchanged in form.
6. **Update guard.** na-hook knows every catalog it produced: each backup folder is named
   after the sha256 of the catalog it installed. `nikke_extract` refuses when the current
   catalog's sha256 names a backup folder ("the game still has the Vietnamese patch:
   nikke_restore first, or extract from an unmodified install").
7. **Skill `game-nikke`:** MCP tools first (CLI as fallback); a "After a game update"
   section: check what the game shows (English back = patch replaced) → `nikke_extract`
   → `nikke_import` (unchanged rows keep their translation, changed rows become
   `needs_review`, new rows are untranslated) → translate → `nikke_apply` check → with the
   user's go-ahead `nikke_apply {apply:true}` → the user verifies in game. Restore order
   becomes "one `nikke_restore` per apply, newest first". A successful apply does not
   prove the text renders.
8. **Tests:** the Python integration test covers two tables in one switch, a bad row left
   out, a table-level failure leaving the other table applied, one restore undoing the
   batch, and the extract guard. It runs from `npm test` through a JS wrapper that skips
   with a message when Python 3.11+ or PyCryptodome is missing (the same pattern as the
   Ren'Py tests).

## Calls made after the builder check (author's calls)

9. **Long runs and client timeouts.** The Python step runs asynchronously (not
   `spawnSync`) so the MCP server stays responsive. Each apply writes its result to
   `story/nikke-last-apply.json` before returning. If the agent's client times out, the
   operation still finishes (it is one atomic switch); a later `nikke_apply {}` check call
   reports `catalog_patched: true/false` and the last apply's result, so the agent can see
   what happened instead of applying again. `tables` lets the agent split very large runs.
10. **Re-import is complete per table.** `nikke_import` merges each table with
    `complete: true` for that table's source, so rows whose key disappeared from the game
    become `source_missing` (held, counted) instead of reappearing as `stale` on every run.
11. **Import checks where `locale.sqlite3` came from.** `nikke_extract` records the
    sha256 of the catalog it read (in `story/coverage.json`, field `catalog_sha256`).
    `nikke_import` refuses when that hash names a backup folder (extracted from a patched
    catalog). When the recorded hash differs from the current, unpatched catalog, or is
    absent (older extracts), import proceeds with a warning: "the game changed since
    extraction: run nikke_extract".
12. **Second guard that does not depend on backups.** Backups are per project, so a
    second project or deleted backups would miss a patched catalog. `nikke_extract` and
    `nikke_import` also refuse when the English text of a table looks Vietnamese
    (letters only Vietnamese uses — ă â đ ê ô ơ ư and tone-marked vowels — in more than 5%
    of rows). Cost if wrong: a table with many Vietnamese names in its English text would
    be refused; the message says so and the user can extract from a clean install.

## Non-goals

- The experimental NIKKE UI-snapshot installer (`na-hook package --game nikke`).
- Measuring the real speed-up: no game in CI; the design removes 29 of 30 catalog
  rebuilds, backups and switches and 29 reads of the translation store.
- Observing what a real NIKKE update does: the skill tells the human what to check; the
  code guards the dangerous case.

## Anti-goals

- Never leave the game with a partly switched catalog or a catalog that references files
  that are not in `saus/raw`.
- Never write while NIKKE or its launcher runs (existing `closed()` check).
- `apply` must never be the default: the agent checks first and applies on the user's
  request.
- No tool output may claim the text renders in game.

## Approaches considered

1. **One switch per batch (chosen).** Fast, atomic, one restore. Cost: if one shared step
   fails, nothing is applied (but nothing is half-applied either).
2. Sequential tables in one process. Resumable per table, but keeps 30 rebuilds, 30
   backups, 30 restores.

## Left to the builder

- How the JS side passes many tables to Python (one JSON on stdin is fine) and how
  progress is printed.
- Exact field names beyond those above; MCP description wording.
