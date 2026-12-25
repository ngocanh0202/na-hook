# Project updates, translation storage, and release preflight

## Refresh localization after a game update

Create `update-en.json` in the project with `{"sources":["Data/ui.json"],"directories":["Data/Locale"]}`. A directory discovers JSON files recursively. To use the approved project extractor instead, use `{"extractor":"project"}` and declare its inputs and script dependencies in `extractor.json`. Each locale has its own configuration and extraction baseline. Only use a project extractor in an apply run after approving its configuration.

Run `na-hook project update --locale en` to preview, then add `--apply` to merge. The MCP equivalent is `project_update` with `locale` and optional `apply`. The first apply establishes a baseline. Later runs hash the scoped files, so an update can be detected even when the EXE and root directory have identical timestamps. A failed or partial source keeps its previous rows and baseline. Confirmed removals retain their history. Use the editor's update filter or `translation_batch {only:"update_delta"}` to review changes from the latest successful apply.

## Split a large translation store

Run `na-hook translate store migrate` in the project. The existing translation path becomes a manifest and immutable parts live alongside it. Use `na-hook translate store export --out portable.json` for a standalone JSON copy. Keep the manifest and its part directory together when copying a project. Old content-addressed parts are retained so concurrent readers can finish with their original snapshot.

Search with `translation_batch`. Filter by `source`, `locator`, or exact `id`. Continue with `next_cursor` and the same filters. A cursor from a prior revision is rejected. The editor and packaging read the same store. Use `project_status` for part sizes and status counts, and `validate_translations` to check the whole store.

## Choose a release route and verify the patch

Use `patch_preflight` (CLI `na-hook patch preflight`) for route guidance, staged file additions and replacements, and expected original hashes. If the game is online, set `"online":true` in the project’s `release-policy.json`. Record the official localization or mod path as `official_path` when one exists. For an explicitly selected DLL proxy, set `"proxy_allowed":true` and record the publisher policy or permission as `evidence`. Supply the verified proxy path to preflight. Its compatibility evidence must still match the current game build. Keep deployment unselected while online policy or game compatibility is unknown.

Use MCP `release_prepare {package_installer:true}` to build, run preflight and package the offline installer. Omit `package_installer` to stage and inspect the patch only. The individual tools `patch_build`, `patch_preflight` and `release_package` remain available. Unity releases replace the asset files that hold translated text (`src/py/unity_write.py`, needs UnityPy); fonts are not changed. Test changes on a game copy. For RPG Maker, check dialogue and menus from replaced JSON files. For Ren'Py, select the language and check dialogue and menus. For Unreal, check the staged Pak mounts and the translated locale is selected. Verify Vietnamese glyphs and uninstall. For additions, verify the owned files are removed. For replacements, verify the originals match byte-for-byte.

To record the verification, provide `patch_preflight {observed:{dialogue:"…",menus:"…",vietnamese_glyphs:"…",uninstall:"…"}}` or save those fields in a project JSON file and pass `na-hook patch preflight --evidence <file>`. Changes to the EXE, originals, or staged payloads invalidate the observations. Packaging can produce an installer for a smoke test. Check the preflight report before treating it as verified.


When you run `na-hook package` from a terminal and untranslated rows remain, the CLI asks once whether to continue. Enter `y` to create a `na-hook-test-*.exe` for a game copy, or press Enter to cancel. The runtime table contains only usable translated rows. For an offline test installer, an explicitly selected proxy DLL can be included before its in-game verification if it matches the executable architecture. Automated packaging still uses the verified release path.

For native Lua adapters that expose technical strings through the same Lua conversion API, set `lua_templates=0` in the project's staged `nahook.cfg` to restrict Lua to exact translation matches. For example, a duration template must not rewrite a Lua module name. Verify startup and translated text with that configuration on a game copy.

For a Unity IL2CPP proxy test that must leave Lua calls alone, put `hooks=unity` and `il2cpp_ui_thread=1` in the staged `nahook.cfg`. This mode waits for a managed invocation on a registered IL2CPP thread before setting up UI and text-rendering hooks. Verify game startup, input, and displayed translations with this exact configuration.
