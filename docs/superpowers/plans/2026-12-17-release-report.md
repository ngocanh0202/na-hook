# Release Report Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every apply-like MCP tool tells the agent, per source file, which rows did not ship and why (with row ids), leaves out bad rows instead of failing, and says how to undo what it did.

**Architecture:** One new module `src/release/release-rows.js` decides, for a list of translation rows, which ship and why the others are held (one reason per row), builds the bounded per-source report, and holds the rollback texts per route. `patch_build`, `release_package`'s proxy payload, `translate_inject` and `native_build` all call it. `TranslateModule.validate` gains per-row errors so one bad row can be dropped without dropping the file.

**Tech Stack:** Node ≥16 CommonJS, `node:assert` test scripts in `test/*.js` chained in `package.json` `test`.

**Spec:** `docs/superpowers/specs/2026-12-17-release-report-design.md`

## Global Constraints

- Release rule: ship every row that has a translation; a row that cannot ship keeps the game's original text. `changes_requested`, `needs_review`, `source_missing` never ship. `require_approved` default stays `false`.
- A build must never fail where it succeeds today, except when nothing is left to package. File-level validation errors (empty key, duplicate id/key) still abort as today.
- No output may claim or imply the text renders correctly in game.
- Bounded output: at most 50 sources in `by_source`, at most 20 ids per reason per source; the proxy/inject/native `invalid` lists at most 20 ids.
- No new dependency, no new MCP tool; MCP tool count stays 50.
- Files are CRLF on disk: edit with the Edit tool (not Python/sed replacements).
- After changing exports run `node test/structure.js --write-surface`, then `node test/structure.js`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A game with thousands of invalid or stale rows: `by_source` stays ≤ 50 entries × ≤ 20 ids each, totals still exact (Task 1 test).
2. A row that is both `changes_requested` and has a placeholder error is reported once, as `changes_requested` (validation only runs on rows that would otherwise ship) (Task 1 test).
3. A duplicate key among shipping rows still aborts `patch_build` with "translation validation failed" (Task 2 test).
4. An id from the report fetched with `translation_batch {id}` returns that same row, including legacy rows without `id` (Task 2 test).
5. `translate_inject` on a plain non-project file (no `source_ref`, no `review`) behaves as today except that a row with a placeholder error is left out and reported instead of refusing the file (Task 4 test).

---

### Task 1: Per-row validation and the release-rows module

**Files:**
- Modify: `src/core/translate.js` (`validate`, ~line 183)
- Create: `src/release/release-rows.js`
- Create: `test/release-rows.js`; add `node test/release-rows.js` to `package.json` `test` right after `node test/translate.js`
- Modify: `test/fixtures/module-surface.json` (regenerated)

**Interfaces:**
- Produces:
  - `validate(map, opts)` result gains `row_errors: { [index: number]: string[] }` — placeholder/tag errors of that entry (exactly the messages also pushed to `errors`). `errors`, `warnings`, `stats`, `valid` unchanged.
  - `REASONS = ["invalid","stale","unmatched","changes_requested","needs_review","source_missing","not_approved"]`
  - `selectRows(rows, { requireApproved = false, strictTags = true }) -> { ship: row[], held: [{ row, reason, error? }], untranslated: row[] }`. Reason per row, first match wins: `source_missing` (row.source_missing) → `needs_review` (row.status === "needs_review") → untranslated (no value) → `changes_requested` → `not_approved` (requireApproved and review.state !== "approved") → `invalid` (has `row_errors` from validating the remaining candidates; `error` = first message). Throws `Error("translation validation failed: " + fileErrors.slice(0,20).join(" | "))` when validation of the candidates has errors that are not in `row_errors` (empty key, duplicates).
  - `sourceReport({ shipped: [{source,id}], held: [{source,id,reason,error?}], untranslated: [{source}] }) -> { by_source, sources_clean }`. `by_source` lists only sources with at least one held entry, sorted by held count desc then source name, capped at 50; each `{ source, applied, untranslated, <reason>: { count, ids } }` with `ids` ≤ 20 (for `invalid`, `ids` items are `{ id, error }`); `applied` = shipped count for that source; `untranslated` is a number. `sources_clean` = number of distinct sources with shipped or untranslated rows and nothing held.
  - `ROLLBACK = { patch, inject, native }` — strings:
    - `patch`: "na-hook never writes into the game folder. The installer backs up every file it replaces; 'Gỡ cài đặt' restores and verifies them. To discard this build, rebuild or delete release/patch."
    - `inject`: "In memory only: frida_stop (or restarting the game) removes the injected text. No file was changed."
    - `native`: "The game folder is untouched: stop using play.bat and delete the generated native/<bits>bit folder to undo."
  - `capIds(list, max = 20) -> { count, ids }` helper (exported for Tasks 3–4).

- [ ] **Step 1: Write the failing tests** in `test/release-rows.js`:
  - `validate` on `[{key:"Score: {0}", value:"Điểm"}, {key:"A", value:"B"}]` with `strictTags:true` → `row_errors[0]` has one message containing `{0}`; `row_errors[1]` undefined.
  - `selectRows` on rows covering each reason (one row each: source_missing, needs_review with empty value, untranslated, changes_requested with a broken placeholder, not_approved under `requireApproved:true`, invalid `{0}` missing, a good row) → `ship` = only the good row; `held` reasons exactly `["source_missing","needs_review","changes_requested","not_approved","invalid"]`; the changes_requested row is NOT also `invalid`; `untranslated.length === 1`; the invalid entry's `error` matches `/\{0\}/`.
  - `selectRows` with two shipping rows sharing a key → throws `/translation validation failed: .*duplicate/`.
  - `sourceReport` with 60 sources × 30 invalid rows each → `by_source.length === 50`, every `invalid.count === 30`, `invalid.ids.length === 20`, and `sources_clean === 0`; with one clean source added → `sources_clean === 1` and that source absent from `by_source`.
  - `ROLLBACK.patch` matches `/Gỡ cài đặt/`; none of the three texts matches `/render|hiển thị đúng|verified/i`.

- [ ] **Step 2: Run** `node test/release-rows.js` — Expected: FAIL (`Cannot find module '../src/release/release-rows'`).

- [ ] **Step 3: Implement** `row_errors` in `validate` (record the tag message under the entry index wherever it is pushed to `errors`), then `src/release/release-rows.js` with the interfaces above. `selectRows` validates only the candidate rows (after the review/status filters) in one `validate` call and maps `row_errors` indexes back to rows.

- [ ] **Step 4: Run** `node test/release-rows.js && node test/translate.js` — Expected: PASS. Then `node test/structure.js --write-surface && node test/structure.js` — Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/core/translate.js src/release/release-rows.js test/release-rows.js package.json test/fixtures/module-surface.json
git commit -m "feat: per-row release selection and per-source report (#26)"
```

### Task 2: patch_build reports per source and leaves out invalid rows

**Files:**
- Modify: `src/release/patch-build.js` (`approvedBySource`, `buildRenpy`, `buildUnreal`, `buildPatch`)
- Modify: `src/mcp/mcp-server.js` (`patch_build`, `release_prepare` descriptions: mention `by_source`, `next`, `rollback`)
- Test: `test/rpgmaker.js`, `test/unreal-release.js`, `test/mcp-release.js`

**Interfaces:**
- Consumes: `selectRows`, `sourceReport`, `ROLLBACK.patch` (Task 1); `rowId` from project-translation.
- Produces:
  - `releaseRows(project, { requireApproved }) -> { bySource: Map(path -> [{ id, locator, key, value }]), held, untranslated }` (rows without `source_ref.path` are ignored as today). `approvedBySource(project, opts)` keeps its signature and returns `releaseRows(...).bySource` (game-installer.js keeps working).
  - `buildUnreal` report gains `unmatched: [id]` — ids of `Content/Paks` rows whose key was never looked up by the `translate` callback.
  - `buildRenpy` report gains `stale_check: "not available at build time: run project_update to detect changed source text"`.
  - `buildPatch` result gains `by_source`, `sources_clean`, `next`, `rollback` (= `ROLLBACK.patch`); `counts` becomes `{ applied, stale, unmatched, invalid, skipped }` with `skipped = max(0, eligible - applied - stale - unmatched)`. Stale strings (`source + locator`, as RPG Maker and Reverse:1999 report them) are mapped to ids through the `bySource` rows; they and `unmatched` ids join `held` with those reasons for `sourceReport`. `next` (only when something is held): "Fetch the listed ids with translation_batch {id} (or {source, only}), fix them with translation_apply, then run patch_build again. Untranslated rows ship as the original text." `release/patch.json` `counts` gets the same keys.
  - `patch_preflight` unchanged: blocks on `counts.stale` only.

- [ ] **Step 1: Write the failing tests.**
  - `test/rpgmaker.js`, after the first successful build: give the "Potion" row a value with an extra placeholder (`"Thuốc %1"`), rebuild → does not throw; `built.counts.invalid === 1`; the `www/data/Items.json` entry of `by_source` has `invalid.ids[0].id` equal to that row's `rowId` and an `error`; the patched Items.json keeps `"Potion"`; `rollback` matches `/Gỡ cài đặt/`; `next` matches `/translation_batch/`.
  - Same file, in the stale case: the Map001 `by_source` entry has `stale.ids` containing the "Old man" row id, and `batchProjectTranslations(project, { id, only: "all" }).items[0].key === "Old man"` (use the batch function the MCP tool uses).
  - Same file: two shipping rows with the same id (duplicate a row object in translations.json) → `patchBuild` rejects `/translation validation failed/`; restore the file afterwards.
  - `test/unreal-release.js`: add a translated row whose key `"Removed text"` matches no `.locres` entry (copy an existing row object, new `id`, new `key`) → `built.counts.unmatched === 1`, `by_source` entry for `Content/Paks` has `unmatched.ids` with that id; the pak is still built.
  - `test/mcp-release.js`: `prepared.build.by_source` is an array, `prepared.build.rollback` matches `/Gỡ cài đặt/`; the existing stale-blocked case still blocks.

- [ ] **Step 2: Run** `node test/rpgmaker.js; node test/unreal-release.js; node test/mcp-release.js` — Expected: FAIL (rpgmaker: the build throws `translation validation failed` on the Potion row).

- [ ] **Step 3: Implement** the interfaces above in `patch-build.js`; update the two MCP descriptions.

- [ ] **Step 4: Run** `node test/rpgmaker.js && node test/unreal-release.js && node test/mcp-release.js && node test/renpy.js && node test/game-installer.js && node test/packaged-release.js` — Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/release/patch-build.js src/mcp/mcp-server.js test/rpgmaker.js test/unreal-release.js test/mcp-release.js
git commit -m "feat: patch_build reports held rows per source and skips invalid ones (#26)"
```

### Task 3: release_package proxy payload leaves out invalid rows

**Files:**
- Modify: `src/release/package-release.js` (`proxyPayloads`, `prepareRelease`, `packageRelease`, exports)
- Modify: `src/mcp/mcp-server.js` (`release_package` and `release_prepare` packaged results)
- Test: `test/release-rows.js`

**Interfaces:**
- Consumes: `selectRows`, `capIds`, `ROLLBACK.patch` (Task 1).
- Produces:
  - `proxyPayloads(project, verified, opts) -> { payloads: [{path,data}], invalid: { count, ids: [{id, error}] } }` (exported). Uses `selectRows(rows, { requireApproved, strictTags: !testTranslations })`; the "conflicting translations for the same runtime key" and "no reviewed translations to package" errors stay.
  - `prepareRelease` returns `{ manifest, payloads, invalid }`; `packageRelease` result gains `invalid` (absent when no proxy) and `rollback: ROLLBACK.patch`.
  - MCP `release_package` result adds `invalid` (when present) and `rollback`; `release_prepare` `packaged` result adds `rollback` (the build part already has it).

- [ ] **Step 1: Write the failing test** in `test/release-rows.js`: a temp project (`initProject`) with a fake DLL file `adapter/version.dll` and `verified = { file: "adapter/version.dll", sha256: <its sha256>, destination: "version.dll" }`, translations `[{id:"a",key:"Hi {0}",value:"Chào"}, {id:"b",key:"Bye",value:"Tạm biệt"}]` → `proxyPayloads` returns 2 payloads, the TSV has only the "Bye" line, `invalid.count === 1`, `invalid.ids[0].id === "a"`. With only row `a` → throws `/no reviewed translations/`.

- [ ] **Step 2: Run** `node test/release-rows.js` — Expected: FAIL (`proxyPayloads is not a function` or throws `translation validation failed`).

- [ ] **Step 3: Implement** the interfaces above.

- [ ] **Step 4: Run** `node test/release-rows.js && node test/packaged-release.js && node test/release.js && node test/mcp-release.js && node test/structure.js --write-surface && node test/structure.js` — Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/release/package-release.js src/mcp/mcp-server.js test/release-rows.js test/fixtures/module-surface.json
git commit -m "feat: release_package drops invalid proxy rows and returns rollback (#26)"
```

### Task 4: translate_inject and native_build use the same rule

**Files:**
- Modify: `src/cli/cli.js` (`injectFile` ~line 800, `nativeBuild` ~line 994)
- Modify: `src/runtime/native-gen.js` (`generate`: accept `o.strings`)
- Modify: `src/mcp/mcp-server.js` (`translate_inject`, `native_build` descriptions: rows held back are reported; rollback)
- Test: `test/workflow.js`

**Interfaces:**
- Consumes: `selectRows`, `capIds`, `ROLLBACK.inject`, `ROLLBACK.native` (Task 1).
- Produces:
  - `injectFile(file, encMode, font)`: reads the file, `selectRows(data.strings, { strictTags: false })` (non-strict, as today), injects `{ ...data, strings: ship }` via `this.fc.injectData(map, encMode, p, font)`. File-level errors still throw (message keeps `validation error`). Prints, after the existing "injected N" line: `left out K: <reason> n, …` when K > 0, up to 20 `  - <id or key>: <reason>[: error]` lines, then `rollback: ` + `ROLLBACK.inject`. Returns `{ injected, left_out: { count, by_reason: {reason: n}, ids } }`.
  - `generate(o)`: when `o.strings` is an array, export those rows instead of reading `o.translationFile`.
  - `nativeBuild`: when the translation file exists, `selectRows(strings, { strictTags: false })`, passes `strings: ship` to `generate`; result gains `left_out` (same shape) and `rollback: ROLLBACK.native`; prints both.

- [ ] **Step 1: Write the failing tests** in `test/workflow.js`:
  - Replace the "inject: refuses a file that fails validation" check: with the extra-placeholder value in place, `injectFile` resolves; the injected script map does not contain `"Score: %d"` (assert on the inject script text or `app.fc.injected.count` being one less than the translated rows), the printed output matches `/left out 1: invalid 1/` and `/frida_stop/`. (Keep the existing validate-throws check for `cmd_validate`.)
  - A file with a duplicate key → `injectFile` still rejects `/validation error/`.
  - Native: set `review: { state: "changes_requested", note: "x" }` on one translated row before `nativeBuild` → `nr.translations === 2`, `nr.left_out.by_reason.changes_requested === 1`, `nr.rollback` matches `/play\.bat/`.

- [ ] **Step 2: Run** `node test/workflow.js` — Expected: FAIL (inject still refuses the file).

- [ ] **Step 3: Implement** the interfaces above; adjust the sequence in workflow.js so later checks (that expect 3 native pairs) still hold, clearing the review afterwards.

- [ ] **Step 4: Run** `node test/workflow.js && node test/inject.js && node test/elevated.js && node test/native-cpp.js` — Expected: PASS.

- [ ] **Step 5: Commit**
```bash
git add src/cli/cli.js src/runtime/native-gen.js src/mcp/mcp-server.js test/workflow.js
git commit -m "feat: inject and native leave out held rows and print rollback (#26)"
```

### Task 5: Skills, README and the agent-facing checks

**Files:**
- Modify: `src/skills/game-translation-review-release/SKILL.md`, `src/skills/game-translation-workflow/SKILL.md`
- Modify: `README.md` (patch_build / release_prepare / translate_inject rows: mention the per-source report and rollback)
- Test: `test/agent-setup.js`

**Interfaces:**
- Consumes: field names from Tasks 2–4 (`by_source`, `next`, `rollback`, `left_out`, `invalid`).

- [ ] **Step 1: Write the failing tests** in `test/agent-setup.js` (same style as the #30 check):
  - review-release skill contains a route table with rows for RPG Maker, Ren'Py, Unreal, runtime inject, native, NIKKE and Reverse:1999 (assert each name appears inside one markdown table) and a rollback column;
  - it contains the sentence pattern `/does not prove .*render/i` (or the Vietnamese equivalent used in the skill; pick one wording and assert it) and mentions `patch_preflight` observations as the only proof;
  - it states approval is the human's, including through `translation_import`;
  - workflow skill: after `patch_build`, read `by_source`, fix `invalid` / `changes_requested` with `translation_batch {id}`, rebuild.

- [ ] **Step 2: Run** `node test/agent-setup.js` — Expected: FAIL.

- [ ] **Step 3: Write** the skill text and README rows. Route table columns: engine/route · what is written where · rollback · what the human checks in game. NIKKE row points to its own skill (restore, newest first).

- [ ] **Step 4: Run** `npm test` — Expected: exit 0.

- [ ] **Step 5: Commit**
```bash
git add src/skills README.md test/agent-setup.js
git commit -m "docs: route table, rollback and render caveat in the release skills (#26)"
```
