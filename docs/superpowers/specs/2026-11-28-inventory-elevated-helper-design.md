# Game inventory and elevated Frida helper — design

Date: 2026-11-28
Status: proposed
Target branch: `feature/inventory-elevated-helper`

## Intent

Add two independent capabilities to na-hook without changing its offline/no-anti-cheat scope:

1. `game_inventory`: traverse a game tree once, preserve a complete file manifest, and return bounded, queryable summaries to an AI agent.
2. Elevated Frida helper: when the user explicitly requests elevation for an authorized offline game, keep OpenCode and the normal MCP server unelevated and isolate Frida operations in an on-demand elevated helper.

The implementation will be delivered in that order on one branch, with tests and documentation for each part.

## Goals

- Inventory records every reachable regular file below the selected root, including duplicate basenames and paths containing spaces or Unicode.
- Inventory responses are structured JSON, bounded before the MCP 200,000-character limit, and support filtering and stable pagination without rescanning.
- The complete manifest is written atomically outside the game folder and per-file/directory read errors are reported rather than silently disappearing.
- An MCP caller can explicitly select `elevated: true` for `frida_spawn` or `frida_attach`.
- Only the helper is elevated. The helper owns the real `FridaCtrl`; the ordinary process uses a compatible remote controller and continues to receive captures and untranslated strings.
- UAC cancellation, timeout, connection failure, and Frida Windows errors produce actionable errors without recommending that all of OpenCode be elevated.
- Existing non-elevated behavior remains the default and existing tests continue to pass.

## Non-goals and anti-goals

- No online games, anti-cheat bypass, protected-process bypass, UAC bypass, or silent elevation.
- No elevation merely because a scan, inventory, PE read, or static translation can run without it.
- No automatic UAC prompt on an ordinary failure. Elevation requires the explicit `elevated: true` argument.
- No permanently running Windows service, scheduled task, open remote Frida server, arbitrary shell execution, or arbitrary JavaScript evaluation in the helper.
- No requirement to run OpenCode, the primary MCP server, or a terminal as Administrator.
- No changes to game files. Inventory and helper configuration/log files stay in the na-hook work directory.
- This project does not rewrite the PE import parser or refactor all engine detection. Those are separate issues.
- The implementation cannot be considered Windows/UAC validated until the manual Windows scenarios below are run; Linux tests validate logic and transport, not actual elevation.

## Constraints and current architecture

- Node.js CommonJS, no new runtime dependency unless a demonstrated requirement cannot be met with built-ins.
- MCP uses newline-delimited JSON-RPC and currently captures command output as text.
- `App` owns one `FridaCtrl`; capture and translation tools access its state directly.
- `FridaCtrl` already provides spawn/attach/resume, capture hooks, export hooks, translation injection, Unreal mount, module listing, detach, and state arrays.
- Work files belong under `App.workDir`; `App._workOut()` refuses writes inside the game folder.
- Windows named pipes work with Node `net`. The default Windows named-pipe DACL is not a complete application authentication scheme, so the protocol also needs a per-session secret, a single-client rule, and strict command/target validation.
- PowerShell `Start-Process -Verb RunAs` provides a user-consented UAC launch. Its argument array is joined into one string, so arguments must be quoted deliberately rather than passed as a naïve array.
- Actual elevated helper support requires the same Windows user account through UAC. Supplying different Administrator credentials is not a supported v1 workflow.

## Approaches considered

### Inventory

**Chosen: one snapshot plus local queries.** A new inventory module traverses once, stores a full manifest, and answers filters/pages from memory. This preserves completeness without putting the whole tree into model context.

**Rejected: return every file in one MCP response.** This can exceed context and the MCP response cap, makes large games unusable, and produces truncated JSON.

**Rejected: document shell snippets for agents.** This repeats ad-hoc scanning, differs by shell/OS, loses consistent error handling, and is precisely the duplicated work the tool is intended to remove.

### Elevated helper

**Chosen: an on-demand Node helper over authenticated local IPC.** The helper uses the existing `FridaCtrl`; a remote subclass presents the same interface to `App`. This minimizes changes to the translation workflow and does not require a native build before use.

**Rejected: elevate the whole MCP server or OpenCode.** This violates the request and grants static file/AI-related operations unnecessary privileges.

**Rejected: expose an elevated Frida/TCP server.** A general privileged remote interface is broader than required and increases authentication and network exposure.

**Rejected: static-file translation only.** It remains the preferred route where supported, but cannot replace runtime capture/injection for supported offline games that need it.

## Part 1 — `game_inventory`

### Public MCP API

Add one tool:

```text
game_inventory({
  dir?, refresh?, offset?, limit?, kind?, extension?, name_contains?,
  min_size?, sort?
})
```

- `dir`: game root; defaults to the current game directory. Relative paths resolve against the current game directory.
- `refresh`: rescan even when a snapshot for the resolved root is cached. Default `false`.
- `offset`: zero-based offset after filtering and sorting. Default `0`, non-negative integer.
- `limit`: requested page size. Default `100`, maximum `500`; the response may return fewer items to remain within the response byte budget.
- `kind`, `extension`, `name_contains`, `min_size`: optional filters. Extension matching is case-insensitive and accepts `pak` or `.pak`.
- `sort`: `size_desc` (default), `path`, `name`, or `mtime_desc`. Relative path is the deterministic tie-breaker.

A successful response contains:

- `schema_version`, `scan_id`, `root`, scan timestamps/duration, and `cached` status.
- `summary`: regular file count, symlink count, directory count, total regular-file bytes, counts/bytes by kind, and bounded extension statistics.
- `highlights`: bounded lists of executables, archives, localization files, fonts, and largest files, each with a total matching count.
- `filters`, `total` (matching entries), `offset`, `count`, `next_offset`, and `truncated` response metadata.
- `files`: the current page.
- `errors`: a bounded preview plus the total error count.
- `manifest_file`: absolute path of the full manifest outside the game folder.

The manifest contains the complete file entries, directory list, extension statistics, and errors, not only the bounded response previews.

### File entry model

Each regular file entry contains:

- `name`: basename.
- `path`: root-relative path using `/` separators.
- `extension`: lowercase extension, including the dot, or an empty string.
- `kind`: `executable`, `library`, `archive`, `localization`, `script`, `config`, `font`, `media`, `data`, or `other`.
- `size_bytes`: exact `lstat` size.
- `mtime`: ISO timestamp.
- `depth`: number of parent directories below the root.

Symlinks/junctions are represented as `kind: "symlink"` entries and are not followed by default. Directories are recorded separately in the full manifest. No content hash, archive decryption, or full-file content parsing is performed during the default scan.

The kind mapping is heuristic and extension-based. It must not claim that an archive is readable or that a DLL belongs to a particular engine.

### Traversal, cache, and writes

- Validate that the root exists and is a directory.
- Traverse asynchronously with a small bounded worker pool so a large tree does not block the MCP event loop with one synchronous recursive walk.
- Use `lstat`; do not recurse through symlinked directories. Record unreadable entries and continue.
- Sort the snapshot deterministically before saving/querying.
- Cache one current snapshot per `App`. Reuse it only when the normalized root matches and `refresh` is not set. Directory mtimes are not treated as proof that a recursive tree is unchanged.
- Save via temporary file plus rename to `<workDir>/inventory.json`. A new scan of a different root uses that root's normal na-hook work directory.
- Keep response JSON below a conservative byte budget by reducing the returned page and extension/error previews as needed. Never rely on the MCP server's final string slice to produce valid JSON.

`game_profile` and low-level engine detection are not rewritten in this project. They may adopt the snapshot in a later change; the inventory API itself never rescans for filters or pagination.

### CLI

Add `/inventory [path] [--refresh]`, which prints a compact human summary and the manifest path. MCP is the structured query interface; the CLI does not dump the whole manifest.

## Part 2 — elevated Frida helper

### Public behavior

Add optional `elevated` boolean properties to `frida_spawn` and `frida_attach`. Default is `false`.

- Ordinary calls continue to use the local `FridaCtrl`.
- An explicit elevated call creates and connects the helper, then swaps `App.fc` to a remote controller for that session.
- Subsequent capture, translation, resume, mount, module, and detach calls use the remote controller transparently.
- Only one target session may be active per `App`, regardless of elevation. Any spawn/attach request while a local or remote target is active is rejected; na-hook never kills or swaps an active target implicitly. The caller must stop/detach it first.
- Starting a second elevated target after the previous session has ended creates a new helper. An ordinary spawn/attach after an elevated session has ended switches back to a fresh local controller; it does not silently elevate the local controller.
- An ordinary spawn error `740`/`0x2E4` is explained as `ERROR_ELEVATION_REQUIRED` and suggests retrying with `elevated: true`. Error `5` is described as access denied with several possible causes, not as proof of elevation or anti-cheat.
- UAC denial (`1223`) is reported distinctly from timeout and helper connection failure.

Add equivalent `--elevated` support to REPL `/spawn` and `/attach`, using the existing quote-aware argument splitter so quoted executable paths remain intact.

### Processes and launch

```text
OpenCode (normal)
  -> na-hook MCP/App (normal)
     -> ElevatedFridaCtrl + local IPC server (normal)
        -> UAC-launched Node helper (elevated)
           -> real FridaCtrl
              -> authorized offline game
```

- The normal process creates a cryptographically random pipe name and 256-bit session token before launch.
- A session config is created in the work directory with restrictive file mode where supported. It contains the pipe name, token, package version, allowed initial target, game root, work directory, and sanitized log path. It is deleted after connection or failed startup.
- Windows launch uses `powershell.exe -NoProfile -NonInteractive -EncodedCommand ...`. The encoded command invokes `Start-Process -Verb RunAs` on the current Node executable with the absolute helper entrypoint and only the config path as data.
- Paths are single-quote escaped for PowerShell and Windows arguments are quoted explicitly. No target path or translation content is interpolated into PowerShell source.
- The UAC prompt remains visible; the helper console may be hidden. No code attempts to suppress or bypass the prompt.
- Startup has a bounded wait and cleans up local resources on failure. A late helper whose server has disappeared exits without attaching/spawning.
- The helper exits when the broker closes. Cleanup follows existing `FridaCtrl.stop()` semantics for spawned games and detaches where appropriate.
- The helper may write a sanitized diagnostic log at the configured work-directory path. Tokens and translation contents are never logged.

### IPC and authentication

- Transport is Node `net` IPC: a random `\\.\pipe\...` path on Windows and a Unix socket only for non-Windows automated tests.
- Only one client is accepted. The first helper message must contain the protocol version, package version, and session token before any operation is accepted.
- Wrong token/version, extra clients, malformed frames, oversized frames, unknown operations, and invalid parameter shapes are rejected.
- The token is compared using a timing-safe comparison after validating equal lengths.
- Newline-delimited JSON frames contain request/response messages and asynchronous events. Frame and translation-map limits are enforced before parsing.
- The random pipe and token reduce accidental or cross-user access; they are not advertised as protection against malware already running as the same user. Same-user processes are outside the stated security boundary. The UAC consent and strict elevated-side allowlist remain the primary controls.

### Elevated-side command policy

The helper accepts a fixed operation set only:

- Initial `spawn` or `attach`, exactly matching the target recorded in the launch config.
- `resume`, `detach`, `stop`, `modules`, `loadHook`, `hookExports`, `injectData`, `mountUnreal`, and `stopInject` with validated parameters.
- No `eval`, arbitrary script source, arbitrary file read/write, arbitrary executable launch, or ability to switch to a different target.

The initial target is fixed when the UAC launch is requested. For spawn, its executable and argument list are fixed. For attach, its original PID/name is fixed.

Hook names must resolve to na-hook's packaged hook list. Export-hook encoding and argument index are validated. Translation data is read by the normal process from inside the work directory and sent as data; the elevated helper does not accept a translation file path. The helper validates the translation schema before calling the existing injection builder.

For Unreal mount, the normal and elevated sides both validate that:

- the engine Paks directory is below the approved game root;
- each real patch file is below the approved work directory;
- virtual names are plain basenames without traversal.

The helper constructs only the standard na-hook mount script from those validated inputs.

### Remote controller

`ElevatedFridaCtrl` extends or faithfully mirrors `FridaCtrl` so existing `App` code can keep using:

- state fields (`session`, `pid`, `_spawned`, `captures`, `misses`, `events`, `tags`, `injected`);
- spawn/attach/resume/stop/detach;
- load/export hooks and translation injection;
- Unreal mount, modules, `waitDetached`, and available-hook listing.

The helper forwards Frida script messages incrementally. The remote controller applies them through the existing message handler, avoiding a full-captures snapshot after every string. Operation responses refresh session-level state. Detach notifications resolve `waitDetached()` and preserve existing capture/miss behavior.

### Session end and retained state

These are implementation decisions made after the independent builder review:

- `stop` and `detach` end the target session and then close the broker/helper. They are idempotent during shutdown.
- Unexpected target detach/process exit flushes the final detached event and closes the helper; na-hook does not leave an idle elevated process running.
- After any of these endings, `App.fc` remains the disconnected remote controller temporarily so `get_captures`, search, export, events, and untranslated-string inspection still work. There is no hidden swap back to a previous local controller.
- The next spawn/attach explicitly starts a new session and replaces that retained controller. The user/agent should export any retained data it still needs before starting another target, matching the normal session-oriented workflow.
- MCP shutdown calls `stop()` on the current controller and is safe whether the helper is active, already disconnected, or never existed.

### Helper entrypoint and testability

- Add an internal helper entrypoint under `bin/` and implementation modules under `src/`.
- Production launch always uses the UAC launcher on Windows; there is no public environment variable that pretends a normal process is elevated.
- Launcher, platform, IPC path, and controller creation are dependency-injectable in module tests.
- Tests can connect the real broker/protocol to an in-process helper with a fake controller. This tests the transport and remote API without elevation or a real game.

## Error handling

Return structured contextual text through the existing MCP `isError` convention, including where available:

- operation (`spawn`, `attach`, `connect`, `load_hook`, etc.);
- target;
- decimal and hexadecimal Windows error;
- concise explanation and next action.

Do not claim that `OpenProcessToken` denial proves elevation. Do not use `net session` as the elevation test. Do not suggest anti-cheat bypass. Static manifest inspection may be added later as a diagnostic, but is not required for this implementation.

## Files expected to change

- New: `src/inventory.js`, `test/inventory.js`.
- New: elevated broker/remote controller, protocol/helper implementation, internal helper entrypoint, and `test/elevated.js` (exact module split is a builder decision).
- Update: `src/cli.js`, `src/mcp-server.js`, `src/frida-ctrl.js`, `README.md`, `.opencode/skills/game-translation-workflow/SKILL.md`, `package.json` test script, and `THIRD-PARTY.md` only if dependencies change.
- New: this design and the implementation plan.

No changes are needed in the native C++ launcher for this feature.

## Verification

### Automated

Run each new test file during red/green development, then the complete suite:

```text
node test/inventory.js
node test/elevated.js
npm test
node --check on every new/changed JavaScript file
```

Inventory cases:

- spaces/Unicode, duplicate basenames, empty directories, exact sizes, extension/kind summaries;
- deterministic sorting/filtering/paging, cache versus refresh, root changes;
- no symlink recursion where the platform permits creating symlinks;
- unreadable/invalid inputs and valid bounded JSON;
- manifest outside and zero writes inside the game folder;
- MCP schema and end-to-end tool call.

Helper cases:

- explicit elevation only, normal path unchanged;
- launch command quoting and UAC cancellation/timeout mapping;
- token/version authentication, one client, malformed/oversized/unknown operations;
- initial-target lock and no arbitrary eval/script/file path;
- spawn/attach/load hook/export hook/inject/mount/resume/detach against a fake controller;
- incremental captures/misses/events and `waitDetached()`;
- cleanup on broker disconnect and MCP shutdown;
- `740` and `5` diagnostics.

### Manual Windows release checklist (not available in the Linux environment)

1. Standard spawn/attach to an ordinary offline test process still works without a UAC prompt.
2. `elevated: true` to an authorized offline executable marked `requireAdministrator`; approve UAC, load hook, inject, resume, collect captures, and detach.
3. Deny UAC and verify error `1223`, no leftover helper/config/pipe, and a responsive normal MCP server.
4. Verify quoted game paths and same-account UAC; verify different credential behavior fails clearly.
5. Close OpenCode/MCP during a session and verify helper cleanup.
6. Confirm no game-folder changes and no elevated OpenCode process.

## Delivery

Commit the approved design/plan and the two tested implementations on `feature/inventory-elevated-helper`, push that branch to `origin`, and report the commit/branch plus any remaining manual Windows validation. Do not merge or push `main`.
