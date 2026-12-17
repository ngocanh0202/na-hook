# NIKKE Batch Apply Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The agent extracts, imports, checks, applies and restores NIKKE locale tables over MCP; many tables apply in one catalog switch; bad rows and bad tables are left out and reported; extraction/import refuse patched or Vietnamese source text.

**Architecture:** `src/py/nikke_patch.py` gains a batch protocol (`{tables: {Locale_X: rows}}` on stdin) that rebuilds each table, then the asset index and catalog once, with one backup and one switch. `src/games/nikke/nikke.js` gains project-level functions (`importTables`, `applyTables`, `restoreCatalog`, `extractLocale`, `catalogState`) used by both the CLI and four new MCP tools.

**Tech Stack:** Node ≥22.13 (`node:sqlite`) CommonJS, Python 3.11+ with PyCryptodome, `node:assert` / `unittest`.

**Spec:** `docs/superpowers/specs/2026-12-17-nikke-batch-apply-design.md`

## Global Constraints

- `apply` is never the default: `nikke_apply` checks unless `apply: true`.
- Never write while NIKKE or its launcher runs (existing `closed()`); never leave a partly switched catalog.
- Rows that cannot ship keep the original text; per-reason id lists ≤ 20 (`capIds` from `src/release/release-rows.js`).
- No output claims the text renders in game; results carry `in_game_verified: false` and `rollback`.
- MCP tool count goes from 50 to 54 (README "50" → "54" in all three places).
- Files are CRLF on disk: use the Edit tool for edits.
- After export changes: `node test/structure.js --write-surface && node test/structure.js`.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A batch where one table's resource is missing and another is fine: the good table is applied, the bad one reported `failed`, one backup, one restore returns the original catalog (Task 1 test).
2. NIKKE running or the catalog changing during the operation aborts everything, catalog unchanged (Task 1 test).
3. A client timeout during apply: `story/nikke-last-apply.json` holds the result and `nikke_apply {}` reports `catalog_patched` (Task 2 test).
4. Re-import after a game update: a key gone from the table becomes `source_missing` and is not sent to Python (Task 2 test).
5. A `locale.sqlite3` extracted from a patched catalog, or with Vietnamese in `en`, is refused by import (Task 2 test).

---

### Task 1: Python batch protocol

**Files:**
- Modify: `src/py/nikke_patch.py` (`prepare`, `run`, `__main__`)
- Modify: `test/nikke_patch.py`
- Create: `test/nikke-python.js` (runs `test/nikke_patch.py`; prints `Skipped NIKKE Python checks (Python 3.11+ with PyCryptodome required)` and exits 0 when `python -c "import Crypto, sys; assert sys.version_info >= (3, 11)"` fails); add `node test/nikke-python.js` to `package.json` `test` right after `node test/nikke.js`.

**Interfaces:**
- Produces:
  - stdin for `check` / `apply`: `{"tables": {"Locale_X": [[locale_key, english, value], ...], ...}}`; argv `nikke_patch.py <check|apply|restore> <game> <backups>` (no table argument any more).
  - `run(action, game, backups, tables=None) -> dict`:
    - check/apply: `{"tables": [{"table", "status", "verified", "changes", "held": {"invalid": [locale_key], "stale": [locale_key]}, "error"?}], "changes": int, "installed": bool, "catalog_sha256": hex-after, "in_game_verified": False}`.
    - `status`: `"ready"` (has changes), `"unchanged"` (all rows already applied), `"nothing_to_apply"` (every row held), `"failed"` (table-level: invalid name, resource missing/changed, rebuild or row check failed; `error` = message).
    - Row rules: tokens differ → `invalid`; current `en` is neither english nor value → `stale`; both are left out, the table continues. Duplicate locale key or empty value → table `failed`.
    - Shared steps once: asset index rebuild with every ready table, catalog rebuild, one backup folder `backups/<sha256(new catalog)>` with `catalog.ndb` + `sha256`, copy raw files, one `switch`. Errors in these steps (or `closed()`, catalog changed, backup conflict) raise → nothing installed.
    - restore: unchanged (`{"restored": True}`).
  - Progress: one line per table on stderr (`table <name>: <status> <changes>`).

- [ ] **Step 1: Write the failing tests** in `test/nikke_patch.py` (update `invoke` to pass `{"Locale_System": rows}`; add a second table `Locale_Other(Key, en, ko)` with row `("X","Hello","")` to the fixture catalog and asset index):
  - `test_batch_one_switch`: apply both tables in one call → both `status == "ready"`, exactly one folder under `backups`, both patched texts read back from the catalog; one `restore` → catalog digest equals the original; a second `restore` raises.
  - `test_bad_rows_left_out`: rows `[["A","Buy {0}","Mua"], ["B","Buy {0}","Mua {0} nữa"]]` → `held.invalid == ["A"]`, B applied, A keeps `"Buy {0}"`; row `["A","Old","Cũ"]` → `held.stale == ["A"]` and status `nothing_to_apply`.
  - `test_table_failure_keeps_others`: tables `{"Locale_Missing": [["K","x","y"]], "Locale_System": [edit]}` → Missing `failed` with an `error`, System applied, `installed` true.
  - `test_shared_failure_aborts`: `closed` raising → `ValueError`, catalog unchanged, no backup folder.
  - Keep `test_rejections` for a duplicate key (now table `failed`, nothing installed) and adapt the others to the held behaviour.

- [ ] **Step 2: Run** `cd test && python -X utf8 nikke_patch.py` — Expected: FAIL (`run()` signature / missing `tables` key).

- [ ] **Step 3: Implement** the interfaces above; `test/nikke-python.js` and the `package.json` entry.

- [ ] **Step 4: Run** `node test/nikke-python.js` — Expected: the unittest output ends `OK`, exit 0.

- [ ] **Step 5: Commit**
```bash
git add src/py/nikke_patch.py test/nikke_patch.py test/nikke-python.js package.json
git commit -m "feat: NIKKE batch apply in one catalog switch, bad rows left out (#27)"
```

### Task 2: Project-level NIKKE functions and CLI

**Files:**
- Modify: `src/games/nikke/nikke.js`
- Modify: `src/release/release-rows.js` (`ROLLBACK.nikke`)
- Test: `test/nikke.js`

**Interfaces:**
- Consumes: Task 1 protocol; `capIds`, `ROLLBACK` from release-rows; `mergeSources`, `readTranslations`, `rowId`.
- Produces (all take a project from `readProject`):
  - `ROLLBACK.nikke`: "Close NIKKE and its launcher, then nikke_restore: one restore per apply, newest first. After a game update the patched catalog is already replaced and restore refuses."
  - `cachePaths(project) -> {cache, raw, catalog}` — same derivation as Python (`game_root/../../Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus`).
  - `catalogState(project) -> {catalog_sha256, patched}` — `patched` = a folder named by the catalog's sha256 exists in `story/nikke-backups`.
  - `looksVietnamese(texts) -> boolean` — true when ≥ 3 rows and > 5% of non-empty rows contain one of `ăắằẳẵặơớờởỡợưứừửữựđảạẻẹẽỉịỏọủụỷỵỹẫậẩầấềếểễệồốổỗộ` (case-insensitive).
  - `extractLocale(project, { runPython })` — refuses with "the game still has the Vietnamese patch: nikke_restore first, or extract from an unmodified install" when `catalogState().patched`; runs `extract_story.py` as today; then adds `catalog_sha256` to `story/coverage.json` and returns `{ ...coverage summary, catalog_sha256, vietnamese_tables: [names] }` (the Vietnamese check runs on the finished `locale.sqlite3`; spec decision 12 says extract refuses — the file is already written by then, so extract reports and import refuses: same protection, no half-written refusal).
  - `importTables(project, { tables })` — default: every distinct `table_name` with `source` `download/<table>.lsc` and non-empty `en` in `story/locale.sqlite3`. Refuses when `coverage.json`'s `catalog_sha256` names a backup folder, or when a table `looksVietnamese` (error names the table). One `mergeSources(project, sources, filename, { adapter: "nikke-nkdb", complete: true })` call for all tables. Returns `{ tables: [{table, added, retained, needs_review, missing}], warning? }`; `warning` = "the game changed since extraction: run nikke_extract" when `catalog_sha256` is absent or differs from the current unpatched catalog.
  - `editsFor(rows, table) -> { edits, held }` — `held`: counts per reason for the project rows of that table not sent (`needs_review`, `changes_requested`, `source_missing`, `untranslated`). No longer throws when empty.
  - `async applyTables(project, { tables, apply = false, runPython })` — default tables: every `nikke-locale/download/<table>.lsc` source in the store. Sends the Task 1 JSON, maps `held.invalid/stale` locale keys back to row ids (`rowId`), returns `{ tables: [{table, status, verified, changes, held: {<reason>: {count, ids}}, error?}], changes, installed, catalog_patched, in_game_verified: false, rollback: ROLLBACK.nikke }`. With `apply: true` writes the result plus a timestamp to `story/nikke-last-apply.json` (atomic). Without `apply`, also returns `last_apply` from that file when present.
  - `async restoreCatalog(project, { runPython })` — runs restore; maps "No matching backup" to "the current catalog was not produced by na-hook (a game update replaces it): nothing to restore".
  - `runPython(script, args, input) -> Promise<{status, stdout, stderr}>` default implementation spawns `NA_HOOK_PYTHON || PYTHON || python/python3` with `-X utf8` asynchronously, streams stderr through.
  - CLI `run(argv)`: `import|check|apply <project> <Locale_X...|--all>`; `extract|restore <project>`; prints JSON results; returns a promise of the exit code.

- [ ] **Step 1: Write the failing tests** in `test/nikke.js` (node:sqlite section; build a synthetic project + `story/locale.sqlite3` as today, plus a fake cache folder with a `catalog.ndb` file of known bytes; inject `runPython` fakes):
  - `editsFor` returns `{edits, held}`; the existing selection expectations hold on `edits`; `held.needs_review === 1`, `held.changes_requested === 1`.
  - `importTables` with two tables imports both in one call; re-import after deleting key `OK2` from `locale.sqlite3` → that row has `source_missing: true` and `editsFor` reports it in `held.source_missing`.
  - `importTables` refuses a table whose `en` rows are Vietnamese (`"Xác nhận"`, `"Hủy bỏ"`, `"Đồng ý"`) with an error naming the table.
  - `catalogState` → `patched: false`; after creating `story/nikke-backups/<sha256 of catalog>` → `patched: true`; `extractLocale` then rejects `/Vietnamese patch/` without calling `runPython`; `importTables` rejects when `coverage.json` holds that hash.
  - `applyTables` with a fake `runPython` returning `{tables:[{table:"Locale_System",status:"ready",verified:1,changes:1,held:{invalid:["OK2"],stale:[]}}],changes:1,installed:true}` and `apply:true` → result `held.invalid.ids[0] === rowId(<OK2 row>)`, `rollback` matches `/nikke_restore/`, `story/nikke-last-apply.json` exists; a following check call returns `last_apply.changes === 1`; the stdin JSON the fake received has `tables.Locale_System` with the translated rows only.
  - `run(["apply", ".", "../bad"])` still rejects with the usage text.

- [ ] **Step 2: Run** `node test/nikke.js` — Expected: FAIL (`editsFor` returns an array / `importTables` not exported).

- [ ] **Step 3: Implement** the interfaces above.

- [ ] **Step 4: Run** `node test/nikke.js && node test/nikke-python.js && node test/structure.js --write-surface && node test/structure.js` — Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/games/nikke/nikke.js src/release/release-rows.js test/nikke.js test/fixtures/module-surface.json
git commit -m "feat: NIKKE import/apply/restore for many tables with update guards (#27, #28)"
```

### Task 3: MCP tools

**Files:**
- Modify: `src/mcp/mcp-server.js` (tool definitions, dispatch, server instructions: mention NIKKE tools)
- Modify: `README.md` (tool rows for the four tools; "50" → "54" in three places)
- Test: `test/mcp-release.js`, `test/translation-guide.js` (its README tool-count check)

**Interfaces:**
- Consumes: Task 2 functions.
- Produces: `nikke_extract {}`, `nikke_import {tables?: string[]}`, `nikke_apply {tables?: string[], apply?: boolean}`, `nikke_restore {}` — project mode only (`app.requireProject()`); each returns `{ ok: true, data }` with the Task 2 result. Descriptions: `nikke_apply` says it checks by default, `apply:true` installs only on the user's request with NIKKE closed, results list held row ids, and a successful apply does not show the text renders; `nikke_restore` says one restore per apply, newest first.

- [ ] **Step 1: Write the failing tests:** `test/mcp-release.js` asserts the four names are listed and `nikke_apply`'s schema has `apply` of type boolean and `tables` of type array; calling `nikke_apply` on the RPG Maker fixture project returns `isError` with a message about NIKKE (not a crash). `test/translation-guide.js` README check expects `Tools (54)`.

- [ ] **Step 2: Run** `node test/mcp-release.js` — Expected: FAIL (tool not listed).

- [ ] **Step 3: Implement** the tools and README rows.

- [ ] **Step 4: Run** `node test/mcp-release.js && node test/mcp-contract.js && node test/translation-guide.js` — Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/mcp/mcp-server.js README.md test/mcp-release.js test/translation-guide.js
git commit -m "feat: nikke_extract/import/apply/restore MCP tools (#27, #28)"
```

### Task 4: game-nikke skill

**Files:**
- Modify: `src/skills/game-nikke/SKILL.md`, `src/skills/game-translation-review-release/SKILL.md` (NIKKE route row: rollback via `nikke_restore`)
- Test: `test/agent-setup.js`

- [ ] **Step 1: Write the failing test** in `test/agent-setup.js`: game-nikke mentions `nikke_extract`, `nikke_import`, `nikke_apply`, `nikke_restore`; has a section heading matching `/after a game update/i` whose text mentions `needs_review`, `source_missing` and `nikke_extract`; states `apply: true` only on the user's request; keeps "newest first".

- [ ] **Step 2: Run** `node test/agent-setup.js` — Expected: FAIL.

- [ ] **Step 3: Write** the skill text: MCP tools first, CLI (`--all`) as fallback; check before apply; read per-table `held` ids and fix with `translation_batch {id}`; "After a game update" steps from the spec (decision 7); the extract/import refusals and what to do; apply success ≠ rendered.

- [ ] **Step 4: Run** `npm test` — Expected: exit 0.

- [ ] **Step 5: Commit**
```bash
git add src/skills test/agent-setup.js
git commit -m "docs: game-nikke skill uses the MCP tools and covers game updates (#27, #28)"
```
