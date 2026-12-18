---
name: project-upgrade
description: "Use when the user wants to upgrade a na-hook project made by an older version, move translations from an old project into a new one, or delete an old project folder (\"project cũ\", \"nâng cấp project\", \"chuyển bản dịch sang project mới\", project_import_from)."
---

# Upgrade a project or move its translations

An upgrade is: a NEW project for the same game, then `project_import_from` from the old one, then extract again. The old project is never modified. The old folder is deleted only by the user, and only when the tool says it is safe.

## Steps

1. `project_status`. If the session is bound to the old project, note its path (the `from`).
2. `project_init {game_dir: <same game>, project_dir: <new folder>}` (a new folder, never the old one). Tell the user the new path and `NA_HOOK_WORKDIR=<new path>`.
3. `project_import_from {from: "<old project folder>"}`: preview. Report the counts (copied, added, needs_review, conflicts, rejected, glossary, guide, backups).
4. `project_import_from {from, apply: true}`: the user asked for the move, so apply. Report the same counts and `keep_reasons`.
5. Extract again so the rows match the current game:
   - Most games: `project_extract` (same source/keys as before).
   - NIKKE: `nikke_extract`, then `nikke_import`. If `nikke_extract` refuses because the game is patched, STOP and ask the user: undoing the patch writes into the game. Only when they agree, close NIKKE and its launcher first, then `nikke_restore` (from the new project; the backups were copied), then extract and import. Re-installing the Vietnamese patch (`nikke_apply {apply: true}`) is a separate request: check with `nikke_apply {}` and ask; never re-apply on your own.
6. Read `keep_reasons` (table below), fix what you can, ask the user for the rest, then run step 3 again to refresh the verdict.
7. Tell the user the result. If `old_project_deletable` is true, say the old folder can be deleted and let them do it: never delete the old project folder yourself, even when the user asked for it up front and the flag is true; ask once more, naming the exact folder, and delete only on that explicit answer.

## keep_reasons

| reason | what it means | what to do |
|---|---|---|
| preview only | nothing written yet | run with `apply: true` |
| conflict(s) | the old project holds a different translation for a row the new one already translated | show both values (`conflicts`), the user picks; the conflict is settled once the current row has a review decision (approve or request changes in `translation_editor`). Do not approve for the user |
| rejected value(s) | old values with broken placeholders, not copied | translate those rows in the new project (`translation_batch {id}` + `translation_apply`). They then count as conflicts until the user reviews them |
| review decision(s) not copied | approvals on rows matched by text or holding another value | the user reviews those rows in `translation_editor` |
| glossary term(s) differ | `glossary_conflicts` | ask which translation to keep; update with `translation_apply` glossary |
| translation-guide.md differs | both projects have their own guide | read the old guide at `guide_differs.old_path`, merge what the current one lacks with `translation_guide` |
| NIKKE backup(s) could not be copied | damaged or half-written backup in the old project | keep the old folder; a patch installed from it may only be undoable from there |

## Rules

- Never write into the old project or the game folder as part of the move. Game writes (`nikke_restore`, `nikke_apply {apply: true}`, installers) need the user's own request, with the game and launcher closed.
- Never approve rows on the user's behalf; review decisions belong to the human.
- Do not judge deletability yourself: only `old_project_deletable: true` from a fresh `project_import_from` counts.
- Never delete the old folder with a shell command on your own. A patch installed from it may only be undoable with its `story/nikke-backups`.
