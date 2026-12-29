---
name: game-nikke
description: "Use when the game is GODDESS OF VICTORY: NIKKE on PC (nikke.exe, nikke_Data) and you extract, translate, apply or restore its locale tables with na-hook (nikke_extract / nikke_import / nikke_apply / nikke_restore, or na-hook nikke ...)."
---

# GODDESS OF VICTORY: NIKKE (PC) with na-hook

Use the MCP tools below (project mode). The CLI does the same: `na-hook nikke extract <project>`, `na-hook nikke import|check <project> --all` (or table names), `na-hook nikke apply <project> --all --accept-ban-risk`, `na-hook nikke restore <project>`. Track UI, lobby and story coverage separately. The general translate loop and review rules are in **game-translation-workflow** and **game-translation-review-release**.

Requirements: Node 22.13+ (node:sqlite), Python 3.11+ with PyCryptodome. When a tool says Python is missing, ask the user, then run `na-hook nikke setup` once: it makes a private environment in `~/.na-hook/python`.

## Continue an existing project

"Dịch tiếp NIKKE" means the project already exists: `project_status`, or `project_list` when the session has none, then `project_init {project_dir}`, read `AGENTS.md` in it and continue with `translation_batch`. Do not ask for the game folder, Python or the ban risk to translate: only extracting needs Python, and only `nikke_apply {apply: true}` needs the accepted risk. The subtitle export (`subs_export`) needs neither.

## Upgrade from an older project

Old project made by an earlier na-hook: create a new project for the same game, then `project_import_from {from: "<old project>"}` (preview) and `{..., apply: true}` BEFORE `nikke_extract`. It copies the translations and `story/nikke-backups`; without those backups a catalog patch installed by na-hook 0.11.19 or older cannot be undone. Then `nikke_extract` (if it refuses because the game is patched, `nikke_restore` from the new project first), `nikke_import`, check, apply. The old folder may be deleted only when `old_project_deletable` is true.

## Extract and import

- Game root = the directory containing `nikke.exe` and `nikke_Data`. The downloaded locale tables live in `<install-root>/Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus` (`catalog.ndb` + `raw/`). The default Unity extraction reports them in `nikke_locale_cache`.
- `nikke_extract {}` reads every downloaded English table into `<project>/story/locale.sqlite3` and records the catalog hash. It refuses while the game still has the catalog patch of na-hook 0.11.19 or older: `nikke_restore` first, or let the game Repair. The current install method does not change these tables, so extracting while it is installed is fine. If it lists `vietnamese_tables`, that extract came from a patched game; do not import those tables.
- `nikke_import {}` (or `{tables: ["Locale_System", ...]}`) merges the tables in one write. Only non-empty English rows are imported. It refuses a `locale.sqlite3` extracted from a patched catalog or with Vietnamese in the English column. A `warning` that the game changed since extraction means: run `nikke_extract` again first.
- Tables: `Locale_System` (UI), `Locale_MainScenario` (campaign), `Locale_SubScenario` (subplots), `Locale_Character` (character lines), and the others the extract lists.
- Translate with `translation_batch` / `translation_apply`. Keep table keys distinct even when labels repeat; preserve tags, variables (`{0}`, `%s`, `@name`) and line breaks.
- NIKKE rows carry no speaker (`source_context` only names the language). Work out who speaks from the whole scene: `translation_batch {locator: "Locale_MainScenario:d_main_30_01_s_*", only: "all", limit: 200}` returns the part before the battle in game order, `..._e_*` the part after it (a trailing `*` is a prefix; one prefix for both lists `_e_` first). Never bulk-fill dialogue from a dictionary or from an identical English line elsewhere.
- Reconcile `nikke_Data/StreamingAssets/sd.bin#CampaignStageTable.json` dialogue IDs to locale scenes. Verify `d_main_01_01_s` (35 keys in the tested installation). Some Chapter 26 stage IDs are zero-padded while their locale keys are not; keep the original key such as `Locale_MainScenario:d_main_26_1_s_1`. Track field talk separately from stage dialogue.
- Leave `DefaultKeySettings.json` (input bindings), diagnostic templates and font data out of translation.

## Check and apply

- `nikke_apply {}` only CHECKS (nothing written): every table is rebuilt in a temporary folder and verified. Read the result per table:
  - `status`: `ready` (will change), `unchanged`, `nothing_to_apply`, `failed` (with `error`; the other tables are unaffected).
  - `held`: row ids left out, by reason — `invalid` (tokens differ), `stale` (the game's English changed), `needs_review`, `changes_requested`, `source_missing`, `untranslated`. Fetch them with `translation_batch {id}`, fix, check again. Those rows keep the original English in game.
- How it installs: NIKKE signs its catalog and tables and refuses edited ones. `apply` leaves them alone and replaces the game's `sqlite3.dll` with a na-hook proxy that opens the translated copy of a table (`nikke_Data/Plugins/x86_64/na-hook-vi/<hash>.db`) and forwards everything else to the original, kept as `sqlite3_orig.dll`.
- **Ban risk.** NIKKE is an online game with anti-cheat (ACE); replacing a game DLL may break its terms and get the account banned. na-hook does not hide it. Tell the user this in plain words and suggest a spare account first. Call `nikke_apply {apply: true, accept_ban_risk: true}` only when the user asks to install after hearing that, with NIKKE and its launcher closed. Never set `accept_ban_risk` on your own.
- Revised translations: apply again; no restore is needed in between.
- While `catalog_patched` is true (a patch by na-hook 0.11.19 or older), `nikke_apply` does not check and `apply: true` is refused: `nikke_restore` first, repeat until it is false.
- If the call times out, do not apply again blindly: `nikke_apply {}` returns `proxy` and `last_apply` (from `story/nikke-last-apply.json`: `in_progress`, an `error`, or the finished result).
- A successful apply does not prove the text renders. Ask the user to select English in game and start it once, then `nikke_apply {}`: `proxy.last_run` says how many translated tables the game opened or failed to open (from `%LOCALAPPDATA%\na-hook\nikke-proxy.log`). The user still checks accents, clipping, dynamic values and story; record only screens they actually saw.

## Restore

`nikke_restore {}` with NIKKE and its launcher closed puts the game's own `sqlite3.dll` back and removes the translated tables, all at once. If a catalog patch of na-hook 0.11.19 or older is present it is undone too, one per call, newest first. If the original library is missing, the user repairs the game with its launcher.

- Check, apply and restore normally do not need Administrator. If a NIKKE tool says it `cannot read the NIKKE catalog` (EPERM), an apply or restore run as Administrator by na-hook 0.11.11 or older left `catalog.ndb` readable by administrators only. Tell the user; with NIKKE and its launcher closed, they reset the folder permissions with the `icacls ... /reset /T /C` command the error prints. Then check again from the normal session. Do not ask them to keep running na-hook as Administrator.

## After a game update

1. Ask the user what the game shows. English back, fully or in part, means those tables changed: a translated copy is only used for the exact table it was built from. Nothing is broken.
2. `nikke_extract {}` — reads the new English.
3. `nikke_import {}` — unchanged rows keep their translation; rows whose English changed become `needs_review` (value reset, `previous_translation` kept); new rows are untranslated; rows removed from the game become `source_missing` and are never sent.
4. Translate: `translation_batch {only: "needs_review"}`, then `{only: "untranslated"}`.
5. `nikke_apply {}` to check, then install as above when the user asks; the user verifies in game. If it says the game has another sqlite3.dll than the proxy was built for, na-hook itself needs an update.

## Installer EXE for other players (experimental)

One command: `release_package {}` or `na-hook nikke package <project>` writes `release/NIKKE-Viet-hoa-<date>.exe`. It packs the project's translated rows with the proxy and the game's original library; report `translated` and the `held` rows per table, and that untranslated rows stay English. It installs only on the same game data version, asks the player to accept the ban risk, and uninstalls with the same EXE. A newer EXE replaces an older translation by itself (only versions packaged before this feature must be removed with their own EXE first). Select the parent folder containing NIKKE and Unity. Use either the EXE or `nikke_apply` on one install, not both. The EXE contains game data; keep it out of toolkit releases.

## Edit translations

Open the editor with `translation_editor` and give the user the URL. If the agent restarts, the user can reopen it with `na-hook translate edit --project <project_dir>`.
