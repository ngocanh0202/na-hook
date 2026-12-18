# Move translations from an old project (project_import_from)

## Intent

Old projects still open with the current na-hook, but the user wants a clean way onto the new
version: create a fresh project with the current na-hook, then bring over everything the old
project holds that cannot be re-extracted. After that the old project folder can be deleted.
An AI agent drives it over MCP; the human decides when to delete the old folder.

NIKKE needs extra care: its old project holds `story/nikke-backups`, the only way to undo a
patch installed from that project, and its translation store is multipart (`translations.json`
plus many files in `translations.json.parts/`; edits add part files and never remove old ones,
which is why the folder grows).

## Goals

- One MCP tool `project_import_from {from, apply?}` that copies, from an old project folder (or a
  bare `translations.json`) into the current project:
  - translations and review decisions,
  - glossary terms,
  - `translation-guide.md`,
  - NIKKE backups (`story/nikke-backups/<hash>/`).
- Preview by default; write only with `apply: true`.
- A clear answer to "can I delete the old folder now?" in the result.

## Non-goals / anti-goals

- No in-place upgrade tool (approach B, rejected).
- Never overwrite a translation the current project already has; never approve anything that was
  not approved in the old project.
- Never write into the old project or the game folder.
- Not copied: `release/` (rebuild with patch_build / release_package), `story/locale.sqlite3`,
  `coverage.json`, `nikke-last-apply.json` (re-created by nikke_extract / nikke_apply), `review/`,
  `skills/`, `editor/`, inventory and profile (re-created by the tools).

## Approaches considered

- **A. Import tool; upgrade = new project + import (chosen).** One code path serves both needs.
- **B. A + in-place `project_upgrade`.** Needs an upgrade rule for every future change, and some
  gaps (rows with no source) still need re-extraction. Rejected.
- **C. Only `project_upgrade`.** Does not move translations into a new project. Rejected.

## Design

### Source

`from` is a folder with `na-hook.project.json` (its `outputs.translations` decides the store,
plain or multipart, read with `readTranslations`), or a path to a translations `.json` file.
Refused: the current project itself. If the old project is bound to a different game folder the
result carries a warning (the game may have moved; ids still match when the files are the same).

### Rows

Row identity is `rowId(row)` (stable: source file + locator for extracted rows, text for runtime
rows). For each old row that has a value or a review decision:

| current project | result |
|---|---|
| same id, same key, empty value | copy `value`, `status`, `review`, `machine_provider`, `imported_from` → `copied` |
| same id, same key, same value | copy the review if current has none → `unchanged` (or `copied` when the review was added) |
| same id, same key, different value | `conflicts` (never overwritten) |
| same id, different key (source text changed) | current row becomes `needs_review`, `previous_translation` = old value, value empty → `needs_review` |
| no id match, rows with the same key exist | fill the empty ones (no review copied: the context may differ) → `copied_by_text`; others as above |
| nothing matches | append the old row as is (keeps id, source_ref, origin) → `added` |

Old rows without a value or review are appended only when nothing matches and they are runtime
rows (`origin: "runtime"`; captures cannot be re-extracted). Extracted untranslated rows come back
with project_extract / nikke_import. Values are validated like translation_apply (strict tags);
a failing value → `rejected`. Appended rows from sources the current project has extracted since
are reconciled by the next project_extract / project_update / nikke_import (existing ids are
kept; changed text becomes needs_review; missing sources become source_missing).

### Glossary and guide

Glossary terms missing in the current project are added; a term with a different translation is
listed in `glossary_conflicts`. `translation-guide.md` is copied when the current project has none
or still has the untouched template; otherwise `guide: "kept"` with both hashes.

### NIKKE backups

Each `story/nikke-backups/<hash>/` of the old project whose `catalog.ndb` digest matches its
`sha256` file is copied when missing in the current project (`backups_copied`); a damaged one is
listed in `backups_skipped`. The NIKKE patch guard (`catalogState().patched`) then recognises a
catalog the old project installed, so nikke_extract refuses it and nikke_restore works from the
new project.

### Store format

When the old store is multipart and the current one is not, the current store is migrated to
multipart (same cap as the old store) before the write. Rows are written once, so the new parts
folder holds only live parts.

### Result

`{from, copied, copied_by_text, unchanged, needs_review, added, conflicts[], conflicts_total,
rejected[], rejected_total, glossary_added, glossary_conflicts[], guide, backups_copied,
backups_skipped[], warnings[], applied, revision, old_project_deletable, keep_reasons[], next}`.
Lists capped at 20 with totals. `old_project_deletable` is true only when nothing was rejected
or in conflict, every old backup is present in the current project, and (for a preview) the
same holds after apply; `keep_reasons` says what would be lost otherwise. Without `apply` the
same counts are returned and nothing is written; one locked write with `apply`.

### Surface

- MCP `project_import_from {from, apply?}`; CLI `na-hook project import-from <old> [--project DIR] [--apply]`.
- Workflow skill + README: "Upgrade a project from an older na-hook: project_init (new folder) →
  project_import_from {from: old} → apply → project_extract (NIKKE: nikke_extract, nikke_import)
  → check, then delete the old folder only when old_project_deletable is true."
- NIKKE skill: run project_import_from before nikke_extract; if the game is patched, nikke_restore
  from the new project first.

## Left to the builder

Exact field list copied per row beyond those named, CLI flag parsing, where the helper lives.
