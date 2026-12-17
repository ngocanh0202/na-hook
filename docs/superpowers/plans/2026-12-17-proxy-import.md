# Proxy Translation Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One MCP tool `proxy_import` that finds translation files an installed proxy left in the game folder, previews them, and imports them into the project without overwriting or approving anything (#32).

**Architecture:** Pure parsers and the game-folder scan live in a new `src/translation/proxy-import.js`. The project write is a new `importPairs` in `src/core/project-translation.js` (one locked full read/write, like `mergeCaptures`). The MCP tool and CLI call `proxyImport(project, opts)` from the new module.

**Tech Stack:** Node ≥16 CommonJS, `node:assert` test scripts.

**Spec:** docs/superpowers/specs/2026-12-17-proxy-import-design.md

## Global Constraints

- Never write inside `project.game_root`; read only. `file` must resolve inside the game root.
- Never overwrite an existing different translation; never set a review state on imported rows.
- Placeholder validation as `translation_apply` (`validate(..., {strictTags: true})`).
- Result lists capped at 20 entries each with `<name>_total` counts; scan capped at 50 candidates.
- Files over 64 MiB are skipped (scan) or refused (import).
- Without `apply: true` nothing is written.

## Review Focus

1. A UTF-8 BOM or CRLF line endings in any text format: keys must not carry `﻿` or a trailing `\r`.
2. The same key appearing twice in one file with different values: the first wins, the rest counted as `duplicates`.
3. An XUnity line whose key contains an escaped `\=`: the split must use the first unescaped `=`.
4. `file` given as `../outside.txt` or an absolute path outside the game: refused.
5. `apply: true` on a file with zero usable pairs: no write, no revision bump.

---

### Task 1: Parsers, format detection, Vietnamese side, scan

**Files:**
- Create: `src/translation/proxy-import.js`
- Create: `test/proxy-import.js` (add `node test/proxy-import.js` after `node test/review.js` in package.json `test`)

**Interfaces:**
- Produces:
  - `parsePairs(text: string, format: string) -> { pairs: [{key, value}], skipped: number, duplicates: number }`. Formats: `nahook_tsv`, `nahook_untranslated` (value `""`), `xunity`, `tsv`, `csv`, `json`. Strips BOM, splits `\r?\n`, drops empty keys, first value wins.
  - `detectFormat(fileName: string, text: string) -> string|null` per the spec table (`_Substitutions.txt`, `_Preprocessors.txt`, `_Postprocessors.txt` → null; `.txt`/`.tsv` → `tsv` when ≥60% of non-empty lines hold exactly one TAB, else `xunity` when ≥60% hold an unescaped `=`, else null).
  - `vietnameseSide(pairs) -> "key"|"value"|"none"` (share >5% of ≥3 non-empty texts match the Vietnamese letter class copied from `games/nikke/nikke.js`; value checked first).
  - `scanGame(gameRoot: string) -> { candidates: [{file, format, pairs, sample:[{key,value}], vietnamese_side, next?}], truncated: boolean }`. Depth 4, skips `node_modules`, `.git`, `StreamingAssets`, files >64 MiB; keeps a file only when `detectFormat` is non-null and (its folder holds a `.dll` or a path segment is `Translation`, or its name is `na-hook-translations.tsv`/`untranslated.txt`). `file` is relative with `/`. Sample of 3, each side clipped to 120 chars.

- [ ] **Step 1: Write the failing tests** in `test/proxy-import.js`:

```js
const { parsePairs, detectFormat, vietnameseSide, scanGame } = require("../src/translation/proxy-import");
// nahook_tsv: escapes and BOM/CRLF
assert.deepEqual(parsePairs("﻿Hello\\nWorld\tXin chào\\nThế giới\r\nA\\tB\tC\\\\D\r\n", "nahook_tsv").pairs,
  [{ key: "Hello\nWorld", value: "Xin chào\nThế giới" }, { key: "A\tB", value: "C\\D" }]);
// untranslated.txt keys only
assert.deepEqual(parsePairs("Start\\nGame\nQuit\n", "nahook_untranslated").pairs, [{ key: "Start\nGame", value: "" }, { key: "Quit", value: "" }]);
// xunity: escaped =, comments, directives, regex lines skipped, duplicates
const x = parsePairs("// c\n#set level 1\na\\=b=x\\=y\nr:\"^Hi (.+)$\"=Chào $1\nsr:\"x\"=y\nHi=Chào\nHi=Khác\n", "xunity");
assert.deepEqual(x.pairs, [{ key: "a=b", value: "x=y" }, { key: "Hi", value: "Chào" }]);
assert.equal(x.skipped, 2); assert.equal(x.duplicates, 1);
// csv with and without header; json object and array
assert.deepEqual(parsePairs("key,value\nHi,Chào\n", "csv").pairs, [{ key: "Hi", value: "Chào" }]);
assert.deepEqual(parsePairs("Hi,Chào\n", "csv").pairs, [{ key: "Hi", value: "Chào" }]);
assert.deepEqual(parsePairs('{"Hi":"Chào"}', "json").pairs, [{ key: "Hi", value: "Chào" }]);
assert.deepEqual(parsePairs('[["Hi","Chào"],{"key":"Yes","value":"Có"}]', "json").pairs, [{ key: "Hi", value: "Chào" }, { key: "Yes", value: "Có" }]);
// detection
assert.equal(detectFormat("na-hook-translations.tsv", ""), "nahook_tsv");
assert.equal(detectFormat("untranslated.txt", ""), "nahook_untranslated");
assert.equal(detectFormat("_AutoGeneratedTranslations.txt", "a=b\nc=d\n"), "xunity");
assert.equal(detectFormat("_Substitutions.txt", "a=b\n"), null);
assert.equal(detectFormat("t.txt", "a\tb\nc\td\n"), "tsv");
assert.equal(detectFormat("readme.txt", "just prose\nmore prose\n"), null);
// vietnamese side
assert.equal(vietnameseSide([{key:"Hi",value:"Chào"},{key:"Yes",value:"Có"},{key:"No",value:"Không được"}]), "value");
assert.equal(vietnameseSide([{key:"Chào",value:"Hi"},{key:"Có",value:"Yes"},{key:"Không được",value:"No"}]), "key");
// scan: temp game with a DLL + TSV, an XUnity Translation folder, an unrelated .txt
```

The scan test builds `tmp/game/winhttp.dll`, `tmp/game/na-hook-translations.tsv`, `tmp/game/untranslated.txt`, `tmp/game/BepInEx/Translation/vi/Text/_AutoGeneratedTranslations.txt` (3 `key=value` lines with Vietnamese values), `tmp/game/notes/readme.txt` (prose), and asserts the candidate `file`s are exactly those three (sorted), the XUnity one has `format: "xunity"`, `pairs: 3`, `vietnamese_side: "value"`, and the `untranslated.txt` one has a `next` mentioning `proxy_import`.

- [ ] **Step 2: Run** `node test/proxy-import.js`. Expected: FAIL, `Cannot find module '../src/translation/proxy-import'`.
- [ ] **Step 3: Implement** the four functions in `src/translation/proxy-import.js`. CSV reuses `parseCsv` from `../core/review` (header used when its first row has `key`/`source`/`original` and `value`/`translation`/`vi`, else columns 0 and 1).
- [ ] **Step 4: Run** `node test/proxy-import.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: parse and scan proxy translation files (#32)`.

### Task 2: `importPairs` into the project

**Files:**
- Modify: `src/core/project-translation.js` (new function, exported)
- Test: `test/proxy-import.js`

**Interfaces:**
- Consumes: pairs from Task 1.
- Produces: `importPairs(project, pairs, { apply = false, importedFrom, keysOnly = false, file } = {}) -> { filled, unchanged, added, conflicts, conflicts_total, rejected, rejected_total, held, applied: boolean, revision, translations_path }`.
  - Lists hold `{id, key, current?, imported?, errors?}` (key clipped to 120).
  - `keysOnly` (untranslated.txt): only `added` (new untranslated runtime rows); existing keys counted as `unchanged`.
  - Every row with the key is considered: untranslated → filled (sets `value`, `status: "translated"`, `imported_from`, deletes `machine_provider`); same value → unchanged; different value → conflict; `source_missing` → held. Placeholder failure → rejected, none of that key's rows change.
  - Unknown key → new row shaped like `mergeCaptures` (`id: digest("runtime\0"+key)`, `origin: "runtime"`, `source_fn: "proxy"`) plus `value`, `status: "translated"`, `imported_from`.
  - Writes (under `withProjectLock`, revision +1) only when `apply` and something was filled or added.

- [ ] **Step 1: Write the failing tests**: a project (`initProject` on a temp game, translations written with `writeStore` or by `mergeSources`) holding rows: `Hello` ×2 untranslated, `Yes` = "Có", `No` = "Không", `Gone` source_missing, `{0} gold` untranslated. Pairs: Hello→Xin chào, Yes→Có, No→Không bao giờ, Gone→Mất, `{0} gold`→"vàng" (missing `{0}`), `New line`→Dòng mới.
  - Preview (`apply` false): `filled 2, unchanged 1, added 1, conflicts_total 1, rejected_total 1, held 1, applied false`, file revision unchanged.
  - Apply: same counts, `applied true`, revision +1; both Hello rows hold "Xin chào" with `imported_from` and no `review`; `No` still "Không"; `New line` row has `origin: "runtime"`.
  - Apply again: `filled 0, added 0, unchanged 3`, `applied false`, revision unchanged.
  - `keysOnly` with `[{key:"Brand new",value:""},{key:"Yes",value:""}]`: `added 1, unchanged 1`; new row untranslated.
- [ ] **Step 2: Run** `node test/proxy-import.js`. Expected: FAIL, `importPairs is not a function`.
- [ ] **Step 3: Implement** `importPairs`.
- [ ] **Step 4: Run** `node test/proxy-import.js && node test/project-translation.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: import proxy pairs into the project without overwriting (#32)`.

### Task 3: `proxyImport`, MCP tool, CLI, docs

**Files:**
- Modify: `src/translation/proxy-import.js` (add `proxyImport`), `src/mcp/mcp-server.js`, `src/cli/cli.js`, `README.md`, `src/skills/game-translation-workflow/SKILL.md`, `test/mcp-release.js`, `test/translation-guide.js`, `test/fixtures/module-surface.json` (via `node test/structure.js --write-surface`)
- Test: `test/proxy-import.js`, `test/mcp-release.js`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `proxyImport(project, { file, format, swap = false, apply = false }) -> scan result` when no `file`, else `{ file, format, pairs, skipped, duplicates, vietnamese_side, swapped, ...importPairs result, next }`. Refuses a file outside the game root (`resolveWithin`) and >64 MiB; unknown format without `format` → error naming the accepted formats. `nahook_untranslated` → `keysOnly`. `importedFrom = format + ":" + relative path`. `next`: preview → "Run again with apply:true to write."; applied → "Review imported rows with translation_batch {only: \"unreviewed\"}, then continue with only: \"untranslated\"."
- MCP tool `proxy_import` (project only), props `file` (string), `format` (enum of the six), `swap` (boolean), `apply` (boolean). Description states: lists candidates without file, previews by default, never overwrites or approves, does not read translations embedded in a DLL.
- CLI: `na-hook proxy-import <project> [file] [--format F] [--swap] [--apply]` prints the JSON result.

- [ ] **Step 1: Write the failing tests**:
  - `test/proxy-import.js`: `proxyImport(project, {})` returns the scan; `{file: "na-hook-translations.tsv"}` previews (`applied false`); `{file: "../x.txt"}` rejects `/outside|game/`; `{file:"untranslated.txt", apply:true}` adds keys; a key-side Vietnamese file with `swap: true` fills rows.
  - `test/mcp-release.js`: `proxy_import` listed; schema has `apply.type === "boolean"` and a `format.enum` containing `xunity`.
  - `test/translation-guide.js`: README `#### Tools (55)` and mentions `proxy_import`.
- [ ] **Step 2: Run** `node test/proxy-import.js; node test/mcp-release.js; node test/translation-guide.js`. Expected: FAIL (missing export, tool absent, README count 54).
- [ ] **Step 3: Implement** `proxyImport`, the MCP tool and handler, the CLI command and its help line; README tool count 54→55 (three places) plus a `proxy_import` row; workflow skill gets a short step "Game already has a proxy Việt hóa: `proxy_import {}` → pick file (swap if `vietnamese_side` is key) → preview → `apply:true` → review unreviewed, then translate untranslated. Translations embedded in a DLL are not readable."; regenerate the module surface.
- [ ] **Step 4: Run** `npm test`. Expected: exit 0.
- [ ] **Step 5: Commit** `feat: proxy_import MCP tool and CLI (#32)`.
