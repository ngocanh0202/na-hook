# Game Inventory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a complete-once game file inventory with a persistent manifest and bounded, cached MCP queries.

**Architecture:** A focused `src/inventory.js` module asynchronously scans a root into a deterministic manifest and provides pure filter/page/query functions. `App` owns one cached snapshot and exposes it through MCP plus a compact REPL summary.

**Tech Stack:** Node.js CommonJS, `fs.promises`, existing MCP/CLI test patterns; no new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-inventory-elevated-helper-design.md`

## Global Constraints

- Full manifest and all temporary files stay outside the game folder through `App._workOut()`.
- No symlink/junction recursion, content hashing, archive decryption, or full-file content parsing.
- Filtering and pagination never rescan; only a root change or `refresh: true` scans again.
- Return valid bounded JSON; never depend on the MCP 200,000-character slice for correctness.
- Keep existing CommonJS style and Node.js API compatibility; add no runtime dependency.
- Do not refactor engine detection or the PE import parser in this plan.

## Review Focus

- Very deep/wide trees must not overflow the call stack or launch unbounded filesystem operations; Task 1 tests an iterative deep tree and bounded concurrency.
- Long names and large result sets must still produce valid bounded JSON with a correct continuation offset; Task 1 tests a small explicit byte budget.
- Broken symlinks, unreadable entries, and non-regular files must not abort or trigger content reads; Task 1 tests symlink behavior where supported and per-entry errors.
- Case, Unicode, duplicate basenames, extensionless files, and zero-byte files must remain distinct and countable; Task 1 covers this corpus.
- Root changes and refresh must not write a manifest using the previous game's work directory; Task 2 tests both transitions.

---

### Task 1: Inventory scanner, manifest, and query engine

**Files:**
- Create: `src/inventory.js`
- Create: `test/inventory.js`

**Interfaces:**
- Produces: `scanInventory(root, options?) -> Promise<manifest>`, `writeInventory(manifest, outFile) -> Promise<manifest>`, and `queryInventory(manifest, options?) -> response`.
- `options` for scanning: `{ concurrency?: number }`, default `8`.
- `options` for queries: `{ offset=0, limit=100, kind?, extension?, name_contains?, min_size?, sort="size_desc", maxBytes=160000 }`.
- Manifest: `{ schema_version:1, scan_id, root, started_at, completed_at, duration_ms, summary, directories, files, errors }`.
- File: `{ name, path, extension, kind, size_bytes, mtime, depth }`; symlinks use `kind:"symlink"`.
- Consumes: only Node built-ins.

- [ ] **Step 1: Write failing scanner and classification tests**

Create a temporary corpus whose root and nested directory contain spaces and Vietnamese characters. Include duplicate `readme.txt` basenames in different directories, `Game.EXE`, `engine.dll`, `a.pak`, `Game.locres`, `font.TTF`, `settings.json`, `image.png`, an extensionless file, and a zero-byte file.

Assert exact relative paths, total regular-file count and bytes, lowercase extensions, expected kinds for those extensions, duplicate preservation, directory recording, and deterministic path ordering. Assert the scanner creates no files in the game tree.

- [ ] **Step 2: Run scanner tests and verify RED**

Run: `node test/inventory.js`
Expected: FAIL because `../src/inventory` does not exist.

- [ ] **Step 3: Implement asynchronous scanning and the file model**

Implement `scanInventory()` with an iterative directory queue and at most `concurrency` workers. Use `fs.promises.readdir(..., {withFileTypes:true})` and `lstat`; never recursively call the directory walker. Record per-path `readdir`/`lstat` errors and continue. Do not follow symlinks. Generate a random `scan_id`, ISO timestamps, full extension/kind summaries, and exact byte counts.

Use extension-based kinds from the spec; at minimum pin `.exe -> executable`, `.dll -> library`, `.pak -> archive`, `.locres -> localization`, `.json -> config`, `.ttf/.otf/.ttc -> font`, common image/audio/video extensions -> `media`, and unknown/extensionless regular files -> `other` unless explicitly mapped to `data`.

- [ ] **Step 4: Run scanner tests and verify GREEN**

Run: `node test/inventory.js`
Expected: scanner/classification assertions PASS; later query tests may still be absent.

- [ ] **Step 5: Add failing traversal, error, and atomic-write tests**

Add a deep directory chain that would be unsafe for recursive JavaScript traversal and assert completion. Record the maximum simultaneously active `lstat` operations through an injectable filesystem facade or test instrumentation and assert it never exceeds the configured worker count.

Where supported, create a symlink to an external directory containing a marker file and assert the marker is not scanned. Skip only symlink creation when the platform denies it. Test a disappearing/unreadable entry through a filesystem stub and assert an error record rather than a rejected whole scan.

Assert `writeInventory()` writes the complete manifest with `manifest_file` set, uses temporary-file-plus-rename, leaves no temporary file, and produces parseable JSON.

- [ ] **Step 6: Implement only the behavior needed by Step 5**

Add bounded concurrency, deterministic error records, symlink handling, and atomic UTF-8 JSON writing. Do not catch an invalid root as a per-entry success: root-not-directory must reject clearly.

Run `node test/inventory.js`; expected: all current tests PASS.

- [ ] **Step 7: Add failing query, cache-independent paging, and byte-budget tests**

Cover every public option:

- case-insensitive `kind`, extension with/without dot, substring name, and inclusive minimum size;
- `size_desc`, `path`, `name`, and `mtime_desc`, with relative-path tie-breaking;
- non-negative integer `offset`, integer `limit` from 1 through 500, and invalid values rejected;
- `total`, `count`, and `next_offset` across three pages without rescanning or skipping entries;
- bounded highlights for executables, archives, localization, fonts, and largest files, including total match counts;
- bounded error and extension previews without changing full manifest data.

Call `queryInventory(manifest, {limit:500, maxBytes:smallTestBudget})` on long-name entries. Assert valid JSON no larger than the budget, at least one file when one fits, and `next_offset = offset + returned count` so the next call continues correctly.

- [ ] **Step 8: Implement the pure query engine**

Implement validation, filtering, stable sorting, bounded summaries/highlights, and byte-budget trimming. Reduce page/previews deterministically; do not stringify-and-slice JSON. Mark response truncation separately from the full manifest's completeness.

Run `node test/inventory.js`; expected: all inventory unit tests PASS.

- [ ] **Step 9: Commit the inventory core**

```bash
git add src/inventory.js test/inventory.js
git commit -m "feat: add game inventory scanner and query engine"
```

### Task 2: App, MCP, CLI, and workflow integration

**Files:**
- Modify: `src/cli.js` (`App` constructor/static commands/dispatch/help)
- Modify: `src/mcp-server.js` (tool schema, dispatch, workflow instructions)
- Modify: `src/autocomplete.js`
- Modify: `test/inventory.js`
- Modify: `test/workflow.js`
- Modify: `test/smoke.js`
- Modify: `package.json` test script
- Modify: `README.md`
- Modify: `.opencode/skills/game-translation-workflow/SKILL.md`

**Interfaces:**
- Consumes: Task 1 `scanInventory`, `writeInventory`, and `queryInventory` signatures.
- Produces: `App.gameInventory(options?) -> Promise<response>` and `App.cmd_inventory(arg) -> Promise<void>`.
- MCP tool: `game_inventory` with the exact public arguments in the spec.

- [ ] **Step 1: Write failing App cache/work-directory tests**

Use separate game and work roots containing spaces. Call `gameInventory({dir:game, limit:1})`; assert a manifest at `<work>/inventory.json`, no game-tree changes, `cached:false`, then `cached:true` on a filtered query. Instrument `scanInventory` or use a scan counter to prove the second call does not scan.

Change one file and call with default options: cached data must remain unchanged. Call `refresh:true`: `scan_id` and data must change. Switch to a second game root and assert its manifest goes to that game's work directory, not the first game's. Invalid roots and invalid pagination must reject without replacing a valid cached snapshot.

- [ ] **Step 2: Implement App ownership and compact CLI output**

Add `this.inventoryCache` and `gameInventory()`. Resolve/validate the root before changing `gameDir`; restore the prior game directory and cache on failed scans. Use `_workOut("inventory.json")` for the selected game. Cache `{rootKey, manifest}` with Windows case normalization only on Windows.

Add `/inventory [path] [--refresh]`, parsing with `splitArgs()`/`pathArg()` so quoted paths work. Print file/byte/error counts, manifest path, and a short largest-file preview. Add help and `/inventory --refresh` completion.

Run `node test/inventory.js`; expected: App tests PASS.

- [ ] **Step 3: Write failing MCP/schema/end-to-end tests**

In `test/workflow.js`, assert `game_inventory` is listed and its schema exposes `dir`, `refresh`, `offset`, `limit`, `kind`, `extension`, `name_contains`, `min_size`, and `sort`. Call it for the existing game directory with spaces, parse the entire returned text as JSON, and assert `files`, `summary`, `next_offset`, and an absolute `manifest_file` outside the game. Follow the next page and verify no overlap.

Add an invalid call and assert `isError:true` with a useful argument error. Add a long-path/response-budget case in `test/inventory.js` if end-to-end fixture size would be excessive.

- [ ] **Step 4: Implement MCP registration and dispatch**

Return `JSON.stringify(await app.gameInventory(args), null, 2)` through `captureText()`. Update server instructions to use inventory for a full file map and to page/filter the cached snapshot instead of writing ad-hoc directory scanners.

Run `node test/inventory.js && node test/workflow.js`; expected: both PASS.

- [ ] **Step 5: Update public workflow documentation and test registration**

Document exact MCP arguments, response paging/cache semantics, manifest location, symlink behavior, and `/inventory`. Update the game-translation workflow skill so agents use `game_inventory` when they need a full tree and use `refresh:true` only when files changed. Do not claim engine detection itself reuses the snapshot.

Add `node test/inventory.js` to `npm test`. Update the MCP tool count in README from 28 to 29 and add `/inventory` autocomplete smoke coverage.

- [ ] **Step 6: Run focused and full verification**

Run:

```bash
node test/inventory.js
node test/workflow.js
npm test
node --check src/inventory.js
node --check src/cli.js
node --check src/mcp-server.js
```

Expected: all tests PASS, zero syntax errors, no skipped assertion introduced by this plan.

- [ ] **Step 7: Inspect the diff and commit integration**

Run `git diff --check` and inspect that no dependency/lockfile or unrelated source changed. Then:

```bash
git add src/cli.js src/mcp-server.js src/autocomplete.js test/inventory.js test/workflow.js test/smoke.js package.json README.md .opencode/skills/game-translation-workflow/SKILL.md
git commit -m "feat: expose cached game inventory through MCP"
```
