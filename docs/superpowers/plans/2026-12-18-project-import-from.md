# project_import_from Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move translations, reviews, glossary, guide and NIKKE backups from an old project into the current one, and say when the old folder can be deleted.

**Architecture:** A new `src/core/project-import.js` reads the old store with `readTranslations`, plans every change in memory, and (with `apply`) writes the current store once under `withProjectLock`, migrating it to multipart first when the old one was multipart. NIKKE backups are copied as whole folders after hash checks. The MCP tool and CLI call `importFromProject`.

**Tech Stack:** Node ≥16 CommonJS, `node:assert` test scripts.

**Spec:** docs/superpowers/specs/2026-12-18-project-import-from-design.md

## Global Constraints

- Never write into the old project or the game folder; never overwrite a different current value; never approve a row the old project did not approve; review never copied for rows matched by text.
- Values validated with `validate(..., {strictTags: true})`; failures → `rejected`.
- Result lists capped at 20 with `*_total`.
- Without `apply: true` nothing is written (no store, guide, glossary or backup changes).
- `old_project_deletable` true only when `rejected_total`, `conflicts_total`, `glossary_conflicts` and `backups_skipped` are all empty/zero and every valid old backup exists in the current project (after apply, or would after apply).

## Review Focus

1. Old store is multipart with thousands of rows: rows read across parts, new store multipart, only live parts written.
2. `from` is the current project root, a subfolder of it, or a missing path: clear error.
3. Same old id appears in the current project twice (legacy duplicates): no crash; treat as matched rows.
4. Old backup folder with a wrong `sha256` file: skipped and listed, not copied; deletable false.
5. Preview then apply: identical counts; second apply copies nothing new.

---

### Task 1: Rows, glossary, guide, store format

**Files:**
- Create: `src/core/project-import.js`, `test/project-import.js` (add `node test/project-import.js` after `node test/proxy-import.js` in package.json `test`)
- Modify: `test/fixtures/module-surface.json` (via `node test/structure.js --write-surface`)

**Interfaces:**
- Produces: `importFromProject(project, from: string, { apply = false } = {}) -> result` (spec's Result shape; NIKKE fields present as `backups_copied: 0, backups_skipped: []` until Task 2) and `readSource(project, from) -> { data, root|null, game_root|null }` (folder with `na-hook.project.json` → its `outputs.translations`; `.json` file → that file; refuses the current project root or anything inside it, and a missing path).

- [ ] **Step 1: Write the failing tests** in `test/project-import.js`. Two projects (`initProject`) on one temp game; old store rows:
  - `a` key "Hello" = "Xin chào", review approved → current `a` "Hello" empty ⇒ copied, review kept.
  - `b` key "Yes" = "Có" → current `b` "Yes" = "Có" no review ⇒ unchanged.
  - `c` key "No" = "Không" → current `c` "No" = "Chẳng" ⇒ conflict.
  - `d` key "Old text" = "Chữ cũ" → current `d` key "New text" empty ⇒ needs_review, `previous_translation` "Chữ cũ", value "".
  - legacy row (no id) key "Menu" = "Thực đơn", review approved → current `m` key "Menu" empty ⇒ copied_by_text, no review.
  - `e` key "{0} gold" = "vàng" → current `e` empty ⇒ rejected.
  - `f` key "Only old" = "Chỉ cũ" (source_ref set) → absent ⇒ added (same id, source_ref kept).
  - `g` runtime row "Captured" empty → absent ⇒ added; `h` extracted row "Untranslated" empty → absent ⇒ not added.
  - glossary old `[{term:"Nikke",translation:"Nikke"},{term:"Ark",translation:"Ark"}]`, current `[{term:"Ark",translation:"Thánh địa"}]` ⇒ `glossary_added 1`, `glossary_conflicts` has Ark.
  - old has `translation-guide.md` "# Old guide", current has none ⇒ `guide: "copied"`.
  - Assertions: preview counts `{copied:1, unchanged:1, conflicts_total:1, needs_review:1, copied_by_text:1, rejected_total:1, added:2}`, `applied false`, store/guide unchanged on disk; apply: same counts, `applied true`, revision +1, file contents as above, guide file content "# Old guide"; apply again: `copied 0, added 0, applied false`; `old_project_deletable false` with `keep_reasons` mentioning conflicts and rejected.
  - Multipart: old store migrated with `migrateStore(oldProject, file, readTranslations, 512)` (forces many parts); current plain ⇒ after apply current `readEntry(file).format === "na-hook-multipart"`, rows readable.
  - `readSource` errors: `from = current.root` → `/current project/`; `from = path.join(current.root, "x")` → `/current project/`; missing path → `/not found/`; a bare translations `.json` path works.
- [ ] **Step 2: Run** `node test/project-import.js`. Expected: FAIL `Cannot find module '../src/core/project-import'`.
- [ ] **Step 3: Implement** in `src/core/project-import.js`; guide via `translation-guide.js` (`readGuide`, template compare with `guideTemplate()`); store write with `multipartStore.writeStore` after `migrateStore(project, file, readTranslations, oldCap)` when old is multipart and current is not.
- [ ] **Step 4: Run** `node test/project-import.js && node test/structure.js --write-surface && node test/structure.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: import translations from an old project (project_import_from core)`.

### Task 2: NIKKE backups and the delete verdict

**Files:**
- Modify: `src/core/project-import.js`, `test/project-import.js`

**Interfaces:**
- Consumes: Task 1.
- Produces: result fields `backups_copied`, `backups_skipped[] {hash, reason}`, `old_project_deletable`, `keep_reasons[]`, `warnings[]` (different `game_root`).

- [ ] **Step 1: Write the failing tests**: old project `story/nikke-backups/<sha of "cat-1">/catalog.ndb` ("cat-1") + `sha256` file (good); `<sha of "cat-2">/` with a wrong `sha256` (bad). Preview: `backups_copied 1` (would), nothing on disk; apply: good folder copied byte-identical, bad listed in `backups_skipped` with reason `/sha256/`, `old_project_deletable false`, `keep_reasons` mentions the backup. With a clean old project (no conflicts, no bad backup): `old_project_deletable true` in preview and after apply. Old project bound to another game folder → `warnings` mentions `game folder`.
- [ ] **Step 2: Run** `node test/project-import.js`. Expected: FAIL on `backups_copied`.
- [ ] **Step 3: Implement**: digest `catalog.ndb` (sha256 hex) and compare to the trimmed `sha256` file; the backup folder name is the hash of the patched catalog, so only the inner check applies. Copy with `fs.cpSync(src, dst, {recursive: true})` into a temp sibling then rename, skip folders already present.
- [ ] **Step 4: Run** `node test/project-import.js && node test/nikke.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: project_import_from copies NIKKE backups and says when the old project can go`.

### Task 3: MCP tool, CLI, docs

**Files:**
- Modify: `src/mcp/mcp-server.js`, `src/cli/cli.js`, `README.md`, `src/skills/game-translation-workflow/SKILL.md`, `src/skills/game-nikke/SKILL.md`, `test/mcp-release.js`, `test/translation-guide.js`, `test/agent-setup.js`

**Interfaces:**
- Consumes: `importFromProject`.
- MCP `project_import_from` props `from` (string, required), `apply` (boolean). CLI `na-hook project import-from <old> [--project DIR] [--apply]` (route before the generic `projectCommand`).

- [ ] **Step 1: Write the failing tests**: mcp-release lists `project_import_from`, `from` required, `apply.type === "boolean"`; translation-guide README `#### Tools (56)` and the row; agent-setup: workflow skill mentions `project_import_from` and `old_project_deletable`, NIKKE skill mentions `project_import_from` before `nikke_extract`.
- [ ] **Step 2: Run** those three tests. Expected: FAIL.
- [ ] **Step 3: Implement** tool + handler (`app.requireProject()`), one sentence in server instructions, CLI, README count 55→56 (three places) + row + a short "Nâng cấp project từ bản cũ" paragraph, skill steps per spec Surface.
- [ ] **Step 4: Run** `npm test`. Expected: exit 0.
- [ ] **Step 5: Commit** `feat: project_import_from MCP tool, CLI and upgrade docs`.
