# Translation Guide for AI Agents (#30) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every project gets a `translation-guide.md` (characters, address pairs, style) that na-hook returns with every `translation_batch`, dialogue rows carry their speaker for RPG Maker MZ and Ren'Py, and the skill makes the agent ask instead of guessing gender.

**Architecture:** New module `src/core/translation-guide.js` owns the file (template, read, guarded write, batch view). `batchProjectTranslations` attaches the batch view, so MCP, `translate ai` and the editor all get it. A new MCP tool `translation_guide` reads/writes it. Extractors put `Speaker: <name>` into the existing `context` → `source_context` path.

**Tech Stack:** Node ≥16 CommonJS, node:assert tests in `test/*.js`, Python 3 for Ren'Py extraction.

**Spec:** `docs/superpowers/specs/2026-12-17-translation-guide-design.md`

## Global Constraints

- Guide path: `<project.root>/translation-guide.md`, UTF-8. Size limit 12 KiB = `12 * 1024` bytes.
- Never overwrite an existing guide when creating from the template.
- Speaker context format: exactly `Speaker: <name>`.
- Changing `source_context` never changes a row id, value or status, and never sets `needs_review`.
- MCP tool count becomes 50; README must say so.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Game data is never written; synthetic fixtures only.

## Review Focus

1. A hand-edited guide with a BOM or CRLF line endings: read returns it as-is (BOM stripped), hash stable across reads, write with that hash succeeds. → Task 1 test.
2. A guide hand-edited past 12 KiB: batch still works, returns the first 12 KiB cut on a UTF-8 character boundary with `truncated: true`. → Task 1 test.
3. Reopening an old project with `project_init {project_dir}` (no guide yet): guide is created, nothing else changes. → Task 2 test.
4. RPG Maker MZ `101` with an empty name after a named one: the following block has no speaker (no carry-over). → Task 4 test.
5. Ren'Py `say` whose `who` is a string literal (`"Eileen" "Hi"`) and one whose variable has no `define`: literal gives `Eileen`, undefined variable gives the variable name. → Task 5 test.

---

### Task 1: Guide module and template

**Files:**
- Create: `src/core/translation-guide.js`, `src/core/templates/translation-guide.md`
- Create: `test/translation-guide.js`
- Modify: `package.json` (add `node test/translation-guide.js` after `node test/project-translation.js` in `test`), `test/fixtures/module-surface.json` (regenerate)

**Interfaces:**
- Produces (all take a project from `readProject`):
  - `GUIDE_FILE = "translation-guide.md"`, `GUIDE_LIMIT = 12288`
  - `guideTemplate(): string`
  - `ensureGuide(project): { path, created: boolean }`
  - `readGuide(project): { path, exists, content, hash, bytes, limit_bytes }` — when missing: `exists:false`, `content` = template, `hash: null`
  - `writeGuide(project, { content, expected_hash }): { path, hash, bytes }` — throws `Error` with `.code = "GUIDE_CONFLICT"` and `.current = readGuide(project)` on hash mismatch (missing file matches only `expected_hash == null`); throws when `content` is not a string or exceeds `GUIDE_LIMIT` bytes
  - `guideForBatch(project): { path, hash, content, truncated? } | { path, missing: true, hint }`

- [ ] **Step 1: Write the failing tests** in `test/translation-guide.js` (temp dir + `initProject`, same pattern as `test/project-translation.js`):
  - `template has the required sections`: template contains `## Quy tắc chung`, `## Nhân vật`, `## Xưng hô`, `## Giọng văn`, `## Chờ người dùng xác nhận`, `## Ghi chú khác`, and the table headers `| Tên | Giới tính |` and `| Người nói | Người nghe | Gọi người nghe là | Tự xưng là |`.
  - `ensureGuide creates once and never overwrites`: first call `created:true`; write `"custom"` to the file; second call `created:false` and file still `"custom"`.
  - `readGuide on a missing file`: `exists:false`, `hash:null`, `content === guideTemplate()`.
  - `writeGuide guards with the hash`: write with `expected_hash:null` on missing file OK; second write with stale hash throws `code === "GUIDE_CONFLICT"` and `.current.content` is the first content; write with current hash OK.
  - `writeGuide rejects oversize`: `"a".repeat(12289)` throws `/12 KiB|12288/`; file unchanged.
  - `BOM and CRLF` (Review Focus 1): file bytes `﻿# A\r\nB\r\n` → `readGuide().content === "# A\r\nB\r\n"`; two reads give same hash; write with that hash succeeds.
  - `guideForBatch truncates on a character boundary` (Review Focus 2): write 13 000 bytes of `"ệ"` directly to the file; result `truncated:true`, `Buffer.byteLength(content) <= 12288`, content has no `�`.
  - `guideForBatch on a missing file`: `{ missing:true }` and `hint` matches `/translation_guide/`.

- [ ] **Step 2: Run** `node test/translation-guide.js` — Expected: FAIL, `Cannot find module '../src/core/translation-guide'`.

- [ ] **Step 3: Implement** the module and the Vietnamese template. Hash with the `digest` used in `project-translation.js` (sha256 hex of the content string). Writes use `writeFileAtomic` from `project.js` under `withProjectLock(project.root, …)`. Template content: the sections and rules listed in spec §1 (general Vietnamese address rules, keep each pair fixed until the story changes the relationship, avoid English sentence structure, third-person narration, keep names, short UI labels, keep placeholders/tags), with the two tables empty.

- [ ] **Step 4: Run** `node test/translation-guide.js` — Expected: all pass. Then `node test/structure.js --write-surface && node test/structure.js` — Expected: `0 failed` (npm pack check sees the new template).

- [ ] **Step 5: Commit** `feat: per-project translation guide store (#30)`.

### Task 2: Create the guide on project init

**Files:**
- Modify: `src/cli/cli.js` (MCP `projectInit` method near line 215; `projectCommand` init near line 1293)
- Test: `test/translation-guide.js`

**Interfaces:**
- Consumes: `ensureGuide(project)` from Task 1.
- Produces: `project_init` result gains `translation_guide: <path>`; CLI `project init` prints `Translation guide: <path>`.

- [ ] **Step 1: Write the failing tests**:
  - `project_init creates the guide`: `new App().projectInit({ game, dir })` on a new dir → `result.translation_guide` exists on disk.
  - `project_init on an old project adds the guide only` (Review Focus 3): `initProject` directly (no guide), then `projectInit({ dir })` → guide exists; `na-hook.project.json` bytes unchanged.
  - `CLI project init creates the guide`: spawn `bin/na-hook.js project init --game <dir> --no-skills` with `cwd` = new project dir, `timeout: 15000` → guide exists, stdout matches `/Translation guide:/`.

- [ ] **Step 2: Run** — Expected: FAIL on missing `translation_guide`.
- [ ] **Step 3: Implement**: call `ensureGuide(project)` after the project is created or reopened in `projectInit`, and after `initProject` in `projectCommand` (independent of `--no-skills`).
- [ ] **Step 4: Run** `node test/translation-guide.js && node test/project.js` — Expected: pass.
- [ ] **Step 5: Commit** `feat: project init creates the translation guide (#30)`.

### Task 3: Batch carries the guide; `translation_guide` MCP tool

**Files:**
- Modify: `src/core/project-translation.js` (`batchProjectTranslations`), `src/cli/cli.js` (new `App.translationGuide`), `src/mcp/mcp-server.js` (tool definition, dispatch, `translation_batch` description, server `instructions`), `README.md` (tool row, "49" → "50" in both places)
- Test: `test/translation-guide.js`, `test/mcp-release.js`

**Interfaces:**
- Consumes: `guideForBatch`, `readGuide`, `writeGuide`.
- Produces:
  - Every project batch response has `guide` (from `guideForBatch`). Multipart byte-budget search measures responses that include `guide`.
  - `App.translationGuide({ content, expected_hash })`: no `content` → `readGuide`; with `content` → `writeGuide`; outside a project → `requireProject()` error. Logs JSON like `translationApply`.
  - MCP `translation_guide { content?: string, expected_hash?: string|null }`; conflict returns `isError` with the current guide in the text.

- [ ] **Step 1: Write the failing tests**:
  - `batch includes the guide`: project with guide → `batchProjectTranslations(project, {}).guide.hash === readGuide(project).hash`.
  - `batch on an old project reports the missing guide`: no guide → `guide.missing === true`.
  - `translate ai prints the guide`: spawn `bin/na-hook.js translate ai --project <dir> --limit 1` (timeout 15000) → parsed JSON has `guide`.
  - In `test/mcp-release.js`: tool listing includes `translation_guide`; `tool("translation_guide")` returns `exists`; write with returned `hash` succeeds; write with stale hash is an error whose text includes `GUIDE_CONFLICT`.
  - `README lists 50 tools`: in `test/translation-guide.js`, README contains `#### Tools (50)` and `` `translation_guide` {``.

- [ ] **Step 2: Run** — Expected: FAIL (`guide` undefined; unknown tool).
- [ ] **Step 3: Implement**. `translation_batch` description adds: "Project batches include guide: the project's translation-guide.md (characters, address pairs, style). Follow it; update it with translation_guide." Server `instructions` step 3 adds the same in one sentence. README: add the `translation_guide` row to "Dịch, sửa và duyệt", change `Tools (49)` and `stdio, 49 tools` and the structure-tree `49 tools` to 50, mention the guide in Bước 4 of Bắt đầu nhanh in one sentence.
- [ ] **Step 4: Run** `node test/translation-guide.js && node test/mcp-release.js && node test/project-translation.js && node test/machine-translation.js && node test/project-editor.js` — Expected: pass.
- [ ] **Step 5: Commit** `feat: translation batches carry the guide; translation_guide tool (#30)`.

### Task 4: Speaker for RPG Maker MZ; clear stale context

**Files:**
- Modify: `src/engines/rpgmaker.js` (`listEntries`, `fileEntries`, `extract`), `src/core/project-translation.js` (`mergeSources`)
- Test: `test/rpgmaker.js`, `test/project-translation.js`

**Interfaces:**
- Produces: `fileEntries(name, json, actors = [])` — `actors[n]` is actor `n`'s name; 401/405 blocks after a 101 with a non-empty param 4 get `context: "Speaker: <name>"`; `\N[n]` (case-insensitive) inside the name is replaced by `actors[n]` when known. `extract` reads `Actors.json` once and passes names.
- `mergeSources`: retained/replaced rows get `source_context` set from `context`, or deleted when the entry has none.

- [ ] **Step 1: Write the failing tests**:
  - In `test/rpgmaker.js`, using its existing fixture (101 with `"Old man"` at line 34, 101 with no name at line 38): the block after `"Old man"` has `source_context === "Speaker: Old man"`; the block after the unnamed 101 has no `source_context` (Review Focus 4). Add a 101 with `"\\N[1]"` and assert `"Speaker: Harold"` (actor 1 in the fixture).
  - In `test/project-translation.js`: `context change keeps the translation` — merge entry `{value:"Hi", locator:"a", context:"Speaker: A"}`, translate it, merge again with `context:"Speaker: B"` → same id, value kept, status `translated`, `source_context === "Speaker: B"`; merge again without context → `source_context` absent, status still `translated`.
- [ ] **Step 2: Run** — Expected: FAIL (no `source_context`; stale context kept).
- [ ] **Step 3: Implement**. Track the current speaker inside `listEntries`: set on 101, cleared on any 101 without a name; attach to the next 401/405 block only.
- [ ] **Step 4: Run** `node test/rpgmaker.js && node test/project-translation.js && node test/store-update.js` — Expected: pass.
- [ ] **Step 5: Commit** `feat: RPG Maker MZ dialogue rows carry the speaker (#30)`.

### Task 5: Speaker for Ren'Py

**Files:**
- Modify: `src/py/renpy_extract.py` (`Collector.add` gains `speaker=None`; `Say` nodes and `.rpy` say lines pass it; collect `define <var> = Character("<Name>"` from `.rpy` text and `Define` nodes' code source), `src/engines/renpy.js` (`toSources` maps `speaker` → `context: "Speaker: " + speaker`), `test/fixtures/renpy_fixture.py`
- Test: `test/renpy.js`

**Interfaces:**
- Produces: Python output rows may have `"speaker": "<name>"`; only `say` rows. Name resolution after all files are read: variable with a define → display name; variable without → variable name; string literal who → literal text.

- [ ] **Step 1: Write the failing tests**: fixture adds a `Define(varname="e", code=PyCode(source='Character("Eileen", color="#c8ffc8")'))` node in the compiled script and, in the plain `.rpy`, a line `define m = Character("Mai")`, a line `m "Plain script line."` (replacing the existing narration-free line keeps keys unchanged), a line `"Lan" "Literal speaker line."` and a line `x "Unknown var line."`. In `test/renpy.js` assert after extraction:
  - `Hello, [player]!` → `source_context === "Speaker: Eileen"`
  - `It is {b}late{/b}.` (who=None) → no `source_context`
  - `Plain script line.` → `"Speaker: Mai"`; `Literal speaker line.` → `"Speaker: Lan"`; `Unknown var line.` → `"Speaker: x"` (Review Focus 5)
  - Update the existing sorted-keys assertion for the two new lines.
- [ ] **Step 2: Run** `node test/renpy.js` — Expected: FAIL (no `source_context`).
- [ ] **Step 3: Implement**. Parse `Character(` names with a regex over the literal source only (`Character\(\s*(?:_\()?\s*"((?:[^"\\]|\\.)*)"`); never evaluate code. Resolve speakers in `extract()` after all entries are collected.
- [ ] **Step 4: Run** `node test/renpy.js` — Expected: pass (skips cleanly if Python is unavailable, as today).
- [ ] **Step 5: Commit** `feat: Ren'Py dialogue rows carry the speaker (#30)`.

### Task 6: Skills, and the agent before/after check

**Files:**
- Modify: `src/skills/game-translation-workflow/SKILL.md` (step 4: new bullet group "Translation guide"), `src/skills/game-translation-review-release/SKILL.md` (one bullet: reviewer's address fixes go into the guide)
- Test: `test/agent-setup.js`

**Interfaces:**
- Consumes: batch `guide`, `source_context`, `translation_guide` tool.

- [ ] **Step 1: Baseline (RED), before editing skills.** Build a synthetic scenario in the scratchpad: a `translation_batch` response JSON (8 dialogue rows; `source_context` `Speaker: Mira` / `Speaker: Hero`; Mira is a young woman talking to Hero, the guide's character table lists Mira as female, older-brother relationship → Mira calls Hero "anh", calls herself "em"). Scenario 2: same rows, guide tables empty. Dispatch 3 sonnet subagents per scenario with the current workflow skill text and the batch, asking for the `translation_apply` entries. Record: pronouns used for Mira's lines; whether scenario 2 asks about gender/relationship or guesses.
- [ ] **Step 2: Write the failing test** in `test/agent-setup.js`, `the workflow skill uses the translation guide`: workflow SKILL.md mentions `translation_guide`, `guide`, `source_context`, `Chờ người dùng xác nhận`, and contains a sentence matching `/do not guess|never guess/i` about gender; review skill mentions `translation_guide`. Run `node test/agent-setup.js` — Expected: FAIL.
- [ ] **Step 3: Edit the skills** per spec §5: read `guide` before the first dialogue batch; fill the character table from speakers; ask the user once about every unclear gender/relationship and do not guess; record waiting characters under `Chờ người dùng xác nhận`, translate everything else, skip their rows via `next_offset`; save the guide with `translation_guide` (`expected_hash` from the last read; reread on conflict); follow address pairs per `source_context`; Ren'Py same-text limit. Keep it short.
- [ ] **Step 4: Run** `node test/agent-setup.js` — Expected: pass.
- [ ] **Step 5: GREEN.** Rerun Step 1's scenarios with the new skill (3 runs each). Pass = scenario 1 uses "em"/"anh" correctly in all 3; scenario 2 asks instead of guessing in all 3. If not, tighten the wording once and rerun; record results either way in the ledger for the handover.
- [ ] **Step 6: Run** `npm test` — Expected: exit 0. **Commit** `feat: workflow skill builds and follows the translation guide (#30)`.
