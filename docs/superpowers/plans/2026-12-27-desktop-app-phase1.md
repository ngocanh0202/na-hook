# na-hook Studio, Phase 1 (Projects, packaging and AI connections) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Windows desktop app, run from a local build, that lists and creates translation projects, extracts game text, packages a translation into an installer for players, and connects, checks and disconnects the na-hook MCP server for the AI agents on the machine.

**Architecture:** A new `na-hook app-server` command speaks JSON lines over stdin/stdout and only dispatches; everything slow or blocking runs in a forked worker process. A .NET MAUI Blazor Hybrid app starts that server as a child process through a UI-free C# library that also holds the screen logic. The app never reads or writes project files or agent config files itself.

**Tech Stack:** Node (existing, no new npm dependency), .NET 10 / MAUI Blazor Hybrid (`maui-blazor` template), xUnit.

**Spec:** `docs/superpowers/specs/2026-12-27-desktop-app-design.md` (sections 4 to 8, 9.2, 10, 12). Not in this phase: the "Bản dịch" screen and in-memory rows (phase 2); installer, updates, WebView2 install (phase 3).

## Global Constraints

- Windows x64 only for the app. New Node code must still pass on Linux with Node 20 and 22 (CI matrix) and load on Node 16.
- The bundled Node must be 24 or later LTS (`node:sqlite`, used by NIKKE extraction, is missing in Node 20).
- User-facing text is Vietnamese and lives in `app/src/NaHook.Studio.Core/Strings.resx`. Error `code` values are stable; the original `message` is shown only under "Chi tiết".
- Never write inside a game folder. Never delete project files or `.na-hook.lock`.
- In agent configs only the `na-hook` entry may change; copy the file to `<file>.na-hook.bak` first, also when the agent's own CLI makes the change.
- AES keys are never logged, stored or put in the worker's command line. Logs never contain translations or agent config content.
- Tests use a temporary home (`HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`) and an empty `PATH` where an agent CLI could be found, so real configs are never touched.
- Work on branch `feat/desktop-app`. After adding a `src` module or changing exports run `node test/structure.js --write-surface` and commit `test/fixtures/module-surface.json`. Add each new Node test to `scripts.test` in `package.json`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Project folder chosen inside the game folder: refused, and **no empty folder is left behind** (`projectInit` creates the folder before it checks). Task 2.
2. Two games with the same folder name: the second must not open the first one's project; the app asks for another location. Task 2.
3. Vietnamese letters, spaces and `&` in paths, through the protocol, the worker and agent configs. Tasks 1, 4.
4. An existing `na-hook` entry written by hand, with TOML single quotes or an `env` table: read correctly, never reported as "not connected". Task 4.
5. A config whose command never answers or prints garbage: the check ends within 15 seconds and leaves no process behind. Task 5.

## File Structure

| File | Responsibility |
|---|---|
| `src/app/server.js` | Protocol loop, method table, change polling |
| `src/app/worker.js` | Forked process: runs one named task, returns its result |
| `src/app/worker-client.js` | Start, observe and cancel a worker |
| `src/app/projects.js` | Inspect a game folder, create a project, extract text |
| `src/games/nikke/nikke-folder.js` | Find and validate a NIKKE installation from any folder inside it |
| `src/app/packaging.js` | Build the player installer and summarise the result |
| `src/app/mcp-check.js` | Start a configured MCP command and complete the handshake |
| `src/core/unity-python.js` | Private Python environment for Unity |
| `src/cli/agent-setup.js` | Add: read entry, status, disconnect; back up before the CLI route |
| `app/runtime/mcp.js` | Fixed MCP entry point that agents point to |
| `app/build.ps1` | Assemble `app/dist/{app,runtime}` |
| `app/src/NaHook.Studio.Core/` | `net10.0` library: client, models, view models, strings |
| `app/src/NaHook.Studio/` | MAUI shell and Razor pages |
| `app/tests/NaHook.Studio.Core.Tests/` | xUnit tests |

---

### Task 1: Protocol server and worker

**Files:**
- Create: `src/app/server.js`, `src/app/worker.js`, `src/app/worker-client.js`
- Modify: `src/cli/cli.js` (`main`: `app-server`; do not list it in `--help`)
- Test: `test/app-server.js`

**Interfaces:**
- Produces:
  - `runAppServer({ input, output, methods }) -> Promise<void>`; resolves when `input` ends. `methods: { [name]: (params, ctx) => result|Promise }`, `ctx = { emit(event, data), state }`.
  - `class AppError extends Error { constructor(code, message, details) }`
  - `runTask(name, payload, { onLog }) -> { promise, cancel() }` (`worker-client.js`), and `TASKS: { [name]: async (payload, { log }) => result }` (`worker.js`).
  - Wire: request `{id, method, params}`; response `{id, result}` or `{id, error:{code,message,details}}`; event `{event, data}`.
  - Codes: `BAD_REQUEST`, `UNKNOWN_METHOD`, `WORKER_FAILED`, `CANCELLED`, `INTERNAL`, and `PROJECT_LOCKED` for messages starting `project write is locked`.
  - `hello({mcpCommand: string[]}) -> {protocol: 1, version}`; keeps `mcpCommand` in `ctx.state`.

- [ ] **Step 1: Write the failing tests** in `test/app-server.js`, using the `test(name, fn)` style of `test/agent-setup.js`:
  - `hello returns protocol 1 and the package version`
  - `replies carry their request id when a slow call finishes after a fast one`
  - `console.log inside a method never reaches stdout`: a method that logs `"noise"`; every stdout line parses as JSON and `noise` is on stderr
  - `a bad line answers BAD_REQUEST and the server keeps going`
  - `unknown method answers UNKNOWN_METHOD`
  - `a thrown error becomes INTERNAL with its message and no stack`
  - `text with Vietnamese and & survives a round trip through a worker`: `"D:\\Trò chơi & bạn\\Đường"`
  - `cancel kills the worker and its child process`: test-only task that spawns a sleeping Node child and logs its pid; after `cancel()` the promise rejects with `CANCELLED` and `process.kill(pid, 0)` throws within 5 s
  - `closing stdin ends the real command`: spawn `bin/na-hook.js app-server`, end stdin, exit code 0 within 5 s
- [ ] **Step 2: Run** `node test/app-server.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Worker: `child_process.fork` with `silent: true`; the payload goes over IPC, never argv; the result comes back over IPC; stdout and stderr lines go to `onLog`. Exiting without a result means `WORKER_FAILED` with the last 2,000 characters of stderr in `details`. Cancel: `taskkill /PID <pid> /T /F` on Windows, process-group kill elsewhere, only for the pid it started. Test tasks load from the file named in `NA_HOOK_APP_TEST_TASKS`. The server redirects `console.log/info/warn` to stderr before loading anything else, and removes `NA_HOOK_WORKDIR` and `NA_HOOK_DIR` from its environment so an inherited binding cannot select a project. When stdin ends, cancel running workers and exit.
- [ ] **Step 4: Run** `node test/app-server.js` and `node test/structure.js`. Expected: both pass.
- [ ] **Step 5: Commit** `feat: app-server protocol and worker for the desktop app`

### Task 2: Project methods

**Files:**
- Create: `src/app/projects.js`, `src/games/nikke/nikke-folder.js`
- Modify: `src/app/server.js`, `src/app/worker.js`, `src/core/project.js`
- Test: `test/app-projects.js`, `test/nikke-folder.js`

**Interfaces:**
- Consumes: Task 1; `project-registry.js` as is; `App#projectInit({game, dir})` from `cli.js`.
- Produces:
  - `inspectGame(gameDir) -> { game_dir, name, engine, support, missing: string[], note, default_dir, exe, exe_candidates: string[] }`. `engine`: `"rpgmaker"|"renpy"|"nikke"|"unity"|"unreal"|"other"`; `support`: `"auto"|"agent"`; `missing` from `"python"|"python-311"|"nikke-packages"|"unity-packages"|"repak"`; `note`: `null|"unreal-may-need-aes"`.
  - `createProject({ gameDir, dir, exe }) -> { root }`; `exe` is relative to the game folder. `inspectGame().exe` is null when `detect()` marks the choice as `requires_confirmation`.
  - Methods: `projects.list() -> [{root, name, game_root, error}]`; `projects.add({dir}) -> {added}`; `projects.hide({root})`; `projects.progress({root}) -> {total, translated, untranslated, needs_review, approved}`; `projects.inspect({gameDir})`; `projects.create({gameDir, dir, exe})`; `editor.open({root}) -> {url}`
  - `findNikke(dir) -> string|null` (`nikke-folder.js`): the `NIKKE\game` folder for `dir` itself, a child (`game`, `NIKKE\game`) or up to four parents
  - `checkNikke(gameRoot) -> [{id, ok, code}]`, in the order `"files"|"layout"|"catalog"|"text"`; `code` when not ok: `NIKKE_NOT_FOUND|NIKKE_LAYOUT|NIKKE_CATALOG_MISSING|NIKKE_CATALOG_DENIED|NIKKE_NO_TEXT`. A check after a failed one it depends on is `{ok: null, code: null}`.
  - `inspectGame` returns the corrected `game_dir` and `checks` (empty for other games)
  - `relinkGame(root, gameDir)` in `core/project.js`: under the project lock, changes only `game_root` in the manifest; works when the old game folder is gone
  - `projects.setGame({root, gameDir, confirmed?}) -> {root, game_root}`; codes `GAME_MISMATCH`, `CONFIRM_GAME` (details: detected engine)
  - Event `project.changed {root}`
  - Codes: `PROJECT_IN_GAME`, `PROJECT_EXISTS`, `PROJECT_MISSING`, `GAME_MISSING`

- [ ] **Step 1: Write the failing tests:**
  - `each engine is recognised`: use `test/fixtures/game-layouts.js` where it has the layout, small temporary folders otherwise; NIKKE (`nikke.exe` + `nikke_Data`) is `"nikke"`, not `"unity"`; Reverse:1999 (`reverse1999.exe`) is `{engine:"other", support:"agent"}`
  - `missing tools are listed and nothing is installed`: empty `PATH`, no `NA_HOOK_PYTHON`; Ren'Py `["python"]`, Unreal `["repak"]`, RPG Maker `[]`
  - `a project inside the game folder is refused and leaves nothing behind`: `PROJECT_IN_GAME`; recursive listing of the game folder is identical before and after. Also the game inside the project folder, and different letter case on Windows
  - `a second game with the same folder name gets PROJECT_EXISTS`: first manifest unchanged
  - `the suggested folder is free`: `default_dir` becomes `<name>-2` when `<name>` holds a project for another game
  - `a created project has AGENTS.md, skills and translation-guide.md`; for a NIKKE folder the guide is the NIKKE template
  - `list keeps a broken project and says why`: deleted game folder gives `error: "GAME_MISSING"`
  - `progress is read once until the files change`: count worker starts across two calls, then again after a write
  - `a write by another process emits project.changed`: within 5 s
  - `two likely executables give exe null and both candidates`, and the one passed to create is stored as `selected_exe`
  - in `test/nikke-folder.js`, with a temporary installation: `finds NIKKE from the install root, NIKKE, game, nikke_Data, Launcher and the saus folder`; `an unrelated folder and a drive root give null`; `picks no neighbour when only a parent of two installations is chosen`
  - `each check fails with its own code`: no `nikke_Data`; `nikke.exe` outside `NIKKE\game`; no catalog; catalog open throwing `EACCES` (injected reader); `.lsc` files without the NKDB header
  - `create refuses NIKKE_NOT_FOUND and NIKKE_LAYOUT, but accepts a missing catalog or missing text`
  - `setGame changes only game_root`: translations byte-identical, other manifest fields equal, also with the old folder deleted
  - `setGame refuses another game`: a NIKKE project (rows with `source_fn: "nikke-nkdb"`) pointed at an RPG Maker folder, and a project whose `selected_exe` is absent, give `GAME_MISMATCH`; without `selected_exe` it gives `CONFIRM_GAME` until `confirmed: true`
  - `setGame refuses a folder inside or around the project`
  - `hide leaves every file in place`
- [ ] **Step 2: Run** `node test/app-projects.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check folder separation against real paths (nearest existing parent for a folder that does not exist yet) **before** calling `projectInit`. Engine order: NIKKE (`isNikke`), Reverse:1999, RPG Maker, Ren'Py, then `detect()` for Unity and Unreal. `inspect`, `create` and `progress` run in the worker; cache progress by `progressStamp`. Poll stamps of listed projects every 2 seconds. `checkNikke` only opens files for reading and stops at the first valid `.lsc`; it reuses `cachePaths` and `hasNkdbHeader`. `editor.open` reuses one `startEditor` per project and closes them when the server ends.
- [ ] **Step 4: Run in parallel** `node test/app-projects.js`, `node test/nikke-folder.js`, `node test/nikke.js`, `node test/project.js`, `node test/project-ui.js` and `node test/structure.js`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: project methods for the desktop app`

### Task 3: Extraction jobs and Unity's Python environment

**Files:**
- Create: `src/core/unity-python.js`
- Modify: `src/app/projects.js`, `src/app/server.js`, `src/app/worker.js`, `src/core/fonts.js` (`findPython`), `src/cli/cli.js` (`unityExtract`)
- Test: `test/app-jobs.js`, `test/unity-python.js`

**Interfaces:**
- Consumes: Tasks 1 and 2; `extractLocale`, `importTables` (`nikke.js`); `setupPython` (`nikke-python.js`); `App#projectExtract({aesKey})`.
- Produces:
  - `unityPython({env, home, run}) -> string[]|null` and `setupUnityPython({env, home, run}) -> {status:"ready"|"installed", python}`; environment folder `~/.na-hook/python-unity`
  - `jobs.start({kind:"extract", root, aesKey?} | {kind:"setup-python", target:"nikke"|"unity"}) -> {job}`; `jobs.cancel({job})`
  - Events: `job.progress {job, step, line}` with `step` in `"read"|"merge"|"install"`; `job.done {job, status:"ok"|"failed"|"cancelled", result?, error?}`
  - Extract result: `{added, retained, needs_review, complete, errors: string[]}`
  - Codes: `JOB_RUNNING`; `NIKKE_PATCHED` when the game still has the Vietnamese patch. This can only be known during extraction: `catalogState().patched` relies on backups inside the project, so a new project learns it from the "Vietnamese text in its English column" refusal of `importTables`.

- [ ] **Step 1: Write the failing tests:**
  - `RPG Maker text is extracted and counts are returned`; running it again gives `added: 0` and keeps an existing translation
  - `a second job for the same project gets JOB_RUNNING`; a job for another project starts
  - `cancelling leaves translations.json byte-identical and the project writable`: after the cancel, `applyProjectTranslations` succeeds
  - `the AES key appears in no log, event or error`: Unreal through `test/fixtures/fake-repak.js`, key `0x` + 64 × `A`, one succeeding and one failing run
  - `NIKKE runs extractLocale, then importTables`: stub both; assert order and that `applyTables` and `restoreGame` are never called
  - `both NIKKE refusals (patched catalog, Vietnamese in the English column) give NIKKE_PATCHED`
  - `NIKKE is checked again before extraction`: a removed catalog fails the job with `NIKKE_CATALOG_MISSING` and starts no Python
  - `the game folder is unchanged after extraction`: hash of every file before and after
  - `unityPython order`: `NA_HOOK_PYTHON`, then the private environment, then the system Python
  - `setupUnityPython never touches ~/.na-hook/python or the system Python`: fake `run`; every install targets `python-unity`
- [ ] **Step 2: Run** both tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Follow `setupPython` for creating the environment (uv when present, else `venv` + `pip`). Install UnityPy and TypeTreeGeneratorAPI at exact versions: take the current releases, run `test/unity-extract.js` and `test/unity-write.js` against them, then write those versions into the constant. Without Python, fail with the python.org address, as NIKKE's setup does.
- [ ] **Step 4: Run in parallel** `node test/app-jobs.js`, `node test/unity-python.js`, `node test/unity-extract.js`, `node test/unity-write.js`, `node test/fonts.js`, `node test/nikke-python.js`, `node test/structure.js`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: text extraction jobs and a private Python for Unity`

### Task 4: Agent status, connect and disconnect

**Files:**
- Modify: `src/cli/agent-setup.js`, `src/app/server.js`, `src/app/worker.js`
- Test: `test/agent-setup.js` (extend), `test/app-agents.js`

**Interfaces:**
- Consumes: `clientFor`, `configureClient`, `viaAgentCli`; `ctx.state.mcpCommand`.
- Produces:
  - `readMcpEntry(text, client) -> {state:"none"} | {state:"found", command: string[], env: object} | {state:"unreadable", error}`
  - `agentStatus(client, ownCommand) -> "none"|"connected"|"other"|"broken"|"unreadable"`
  - `removeMcpConfig(text, client) -> {ok:true, text, existed} | {ok:false, error}`
  - `disconnectClient(client, {useCli}) -> {id, ok, path, how, backup, error?}`
  - Methods: `agents.list() -> [{id, name, detected, status, path, command, env_names, snippet}]`; `agents.connect({id})`; `agents.disconnect({id})`

- [ ] **Step 1: Write the failing tests:**
  - `reads na-hook from every format`: `mcpServers`, `servers`, `opencode`, TOML
  - `reads hand-written TOML`: `command = 'C:\Program Files\nodejs\node.exe'`, `args = ['C:\a b\na-hook-mcp.js']`, an array over several lines, trailing comments, `[mcp_servers."na-hook"]`, and `[mcp_servers.na-hook.env]`
  - `TOML that is present but not understood is "unreadable", never "none"`
  - `status`: own command, also with other letter case and slashes on Windows, is `connected`; npm install is `other`; missing absolute script or program is `broken`; JSONC with comments is `unreadable` and has a `snippet`
  - `disconnect removes only na-hook`: JSON deep-equals the original minus that key; TOML keeps every other line unchanged and also drops `[mcp_servers.na-hook.env]`
  - `disconnect without an entry does not write the file`
  - `connect then disconnect gives back the original settings` for all four formats
  - `the CLI route backs up first`: fake `claude` on `PATH` that rewrites the file; `.na-hook.bak` equals the original bytes
  - `a CLI that reports success without changing the entry is reported as failed`
  - `paths with Vietnamese letters, spaces and & are written and read back equal`
  - `list never returns env values`: only names
- [ ] **Step 2: Run** `node test/agent-setup.js` and `node test/app-agents.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Connect and disconnect run in the worker, because agent CLIs are called synchronously with a 60 s limit. Reread the config after every change and derive `ok` from what is there. When the CLI route fails, use the file route. Write only the user-level config. `other` is only replaced through an explicit `agents.connect`.
- [ ] **Step 4: Run** `node test/agent-setup.js`, `node test/app-agents.js`, `node test/workflow.js` and `node test/structure.js`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: read, connect and disconnect na-hook in agent configs`

### Task 5: Connection check

**Files:**
- Create: `src/app/mcp-check.js`
- Modify: `src/app/server.js`
- Test: `test/mcp-check.js`

**Interfaces:**
- Consumes: `readMcpEntry` (Task 4).
- Produces: `checkMcp(command: string[], {env, timeoutMs = 15000}) -> {ok:true, version, tools: number} | {ok:false, code, detail}`; `code`: `NOT_FOUND|TIMEOUT|EXITED|BAD_REPLY`. Method `agents.check({id})` runs the command **from the config**, with its `env`.

- [ ] **Step 1: Write the failing tests:**
  - `the real server answers`: `ok`, `version` equals `package.json`, `tools > 0`
  - `silent process gives TIMEOUT and is gone afterwards`: `timeoutMs: 500`, including a child it started
  - `garbage gives BAD_REPLY`, `exit 1 gives EXITED with stderr`, `missing program gives NOT_FOUND`
  - `the default limit is 15000`
- [ ] **Step 2: Run** `node test/mcp-check.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `initialize`, `notifications/initialized`, `tools/list` as JSON lines, then stop the process tree it started. On Windows retry `ENOENT` once through `cmd /c`, for `.cmd` shims such as `npx`. Limit `detail` to 2,000 characters.
- [ ] **Step 4: Run** `node test/mcp-check.js` and `node test/structure.js`. Expected: pass.
- [ ] **Step 5: Commit** `feat: check that a configured MCP command starts`

### Task 6: Package a translation

**Files:**
- Create: `src/app/packaging.js`
- Modify: `src/app/server.js`, `src/app/worker.js`, `src/app/projects.js`
- Test: `test/app-packaging.js`

**Interfaces:**
- Consumes: Task 3's jobs; `App#patchBuild({requireApproved})`; `patchPreflight`, `packageRelease` (`package-release.js`); `packageGame` (`nikke.js`); `RISK` (`nikke-proxy.js`); `selectProjectExecutable`.
- Produces:
  - `jobs.start({kind:"package", root, requireApproved?, exe?, riskAccepted?}) -> {job}`, steps `"build"|"package"`
  - Result: `{installer_path, size_bytes, sha256, shipped, untranslated, held: {[reason]: number}, warnings: string[], note}`
  - `package.options({root}) -> {supported, reason, approved_only, risk, exe, exe_candidates}`; `reason`: `null|"engine"|"no-translations"`; `risk` is the NIKKE text or null
  - Codes: `RISK_NOT_ACCEPTED`, `PACKAGE_BLOCKED` (blockers in `details`), `GAME_FILES_PATCHED`, `EXE_REQUIRED`, `NOTHING_TO_PACKAGE`

- [ ] **Step 1: Write the failing tests:**
  - `RPG Maker project gives an installer` (Windows only, as in `test/installer.js`): file exists in `release/`, `sha256` matches its bytes, `shipped` is 1, `untranslated` is 1
  - `requireApproved ships only approved rows` and counts the others under `not_approved`
  - `a second package keeps the first file`
  - `the game folder is unchanged after packaging`: hash of every file
  - `a patch copied into the game gives GAME_FILES_PATCHED`
  - `NIKKE is checked again before packaging`: a moved game fails with its check code
  - `an online game is refused with PACKAGE_BLOCKED`: `release-policy.json` with `{"online": true}`; no file is created
  - `NIKKE without riskAccepted is refused before any work`; with it, only `packageGame` is called (stub), never `applyTables`
  - `options`: NIKKE has `approved_only: false` and a non-empty `risk`; Reverse:1999 and unknown engines give `reason: "engine"`
  - `no selected executable gives EXE_REQUIRED`; passing `exe` stores it and continues
  - `cancelling leaves translations.json unchanged and no new installer in release/`
- [ ] **Step 2: Run** `node test/app-packaging.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the same order as MCP `release_prepare`: build, preflight, stop on `packaging_blockers`, then `packageRelease(project, null, {requireApproved})`. NIKKE goes through `packageGame`. Check `riskAccepted` in the server as well as in the app. Font warnings from the build report go to `warnings`. Add no option that skips a blocker.
- [ ] **Step 4: Run in parallel** `node test/app-packaging.js`, `node test/release.js`, `node test/game-installer.js`, `node test/mcp-release.js`, `node test/structure.js`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: package a translation from the desktop app`

### Task 7: Runtime folder

**Files:**
- Create: `app/runtime/mcp.js`, `app/build.ps1`, `app/.gitignore`
- Modify: `.github/workflows/release.yml` (exclude `app/*` from `na-hook.zip`)
- Test: `test/app-runtime.js`

**Interfaces:**
- Produces: `runtime/{node/node.exe, mcp.js, current.json, versions/<version>/{bin,src,node_modules,package.json}}`; `current.json` is `{"version":"<x.y.z>"}`. `build.ps1 -Out <dir> [-RuntimeOnly]`, default `app/dist`. MCP command: `[runtime/node/node.exe, runtime/mcp.js]`.

- [ ] **Step 1: Write the failing tests:** `mcp.js runs the version named in current.json` and follows a change on the next start (two fake versions); `a damaged or missing current.json exits 1 with one line on stderr and nothing on stdout`; `a version such as ../x is refused`.
- [ ] **Step 2: Run** `node test/app-runtime.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** `build.ps1` downloads Node win-x64 from nodejs.org at an exact pinned LTS version (24 or later), verifies it against a SHA-256 written in the script, and caches it under `app/.cache`. It copies `bin`, `src` and `package.json`, installs with `npm ci --omit=dev` inside the version folder, and writes `current.json` last. It refuses to replace an `-Out` folder it did not create (marker file `.na-hook-dist`).
- [ ] **Step 4: Run** `node test/app-runtime.js`, then `pwsh app/build.ps1 -RuntimeOnly`, then `checkMcp` on the built command. Expected: `ok: true`.
- [ ] **Step 5: Commit** `feat: runtime folder with a fixed MCP entry point`

### Task 8: C# client

**Files:**
- Create: `app/NaHookStudio.slnx`, `app/src/NaHook.Studio.Core/{NaHook.Studio.Core.csproj,NaHookClient.cs,NaHookProcess.cs,Models.cs,NaHookException.cs}`
- Test: `app/tests/NaHook.Studio.Core.Tests/{NaHookClientTests.cs,NaHookProcessTests.cs}`

**Interfaces:**
- Consumes: the wire format (Task 1), the runtime layout (Task 7).
- Produces:
  - `interface INaHook { Task<T> CallAsync<T>(string method, object? args = null, CancellationToken ct = default); event Action<string, JsonElement>? Event; event Action<ServerState>? StateChanged; }`
  - `enum ServerState { Starting, Ready, Restarting, Failed }`
  - `NaHookClient(TextReader input, TextWriter output) : INaHook`
  - `NaHookProcess(string runtimeDir) : INaHook, IAsyncDisposable` with `StartAsync()`, `RetryAsync()`
  - `NaHookException { string Code; string? Details; }`
  - Records for every result in Tasks 2 to 6, snake_case JSON.

- [ ] **Step 1: Write the failing tests:** `Replies_out_of_order_reach_their_callers`; `Error_reply_becomes_NaHookException_with_code`; `Vietnamese_text_round_trips`; `Pending_calls_fail_with_SERVER_STOPPED_when_the_stream_ends`; `A_stopped_server_restarts_once_then_reports_Failed`; `Pending_calls_are_not_sent_again_after_a_restart`; `A_different_protocol_number_gives_Failed_with_PROTOCOL_MISMATCH`; and one integration test against the real `bin/na-hook.js app-server` with a temporary home: `hello`, then `projects.list` returns an empty list.
- [ ] **Step 2: Run** `dotnet test app/tests/NaHook.Studio.Core.Tests`. Expected: FAIL.
- [ ] **Step 3: Implement.** UTF-8 without BOM on both streams, no console window, working directory `runtimeDir`. Dispose closes stdin, waits 5 s, then ends only its own process. "Once" resets after 60 seconds of running. stderr goes to `%LOCALAPPDATA%\na-hook-studio\logs`, one file per day, files older than 7 days removed at start.
- [ ] **Step 4: Run** the same command. Expected: all pass.
- [ ] **Step 5: Commit** `feat: C# client for the app-server`

### Task 9: Screen logic

**Files:**
- Create: `app/src/NaHook.Studio.Core/{ProjectsViewModel.cs,CreateProjectViewModel.cs,JobsViewModel.cs,AgentsViewModel.cs,ErrorText.cs,AgentPrompt.cs,Strings.resx}`
- Test: `app/tests/NaHook.Studio.Core.Tests/*ViewModelTests.cs`

**Interfaces:**
- Consumes: `INaHook`; tests use a fake that records calls.
- Produces:
  - Every view model: `event Action? Changed`, `Task LoadAsync()`.
  - `ProjectsViewModel`: `Items`, `Query`, `AddAsync(dir)`, `HideAsync(root)`, `SetGameAsync(root, gameDir, confirmed)`, `OpenEditorAsync(root) -> Uri`
  - `CreateProjectViewModel`: `InspectAsync(gameDir)`, `Step` (`PickGame|Review|Creating|Created`), `Dir`, `Missing`, `Exe`, `ExeCandidates`, `Checks`, `CanCreate`, `CanExtract`, `CreateAsync()`
  - `JobsViewModel`: `StartExtractAsync(root, aesKey?)`, `SetupPythonAsync(target)`, `StartPackageAsync(root, requireApproved, exe?, riskAccepted)`, `CancelAsync(job)`, `For(root)`, `AnyRunning`
  - `AgentsViewModel`: `Items`, `ConnectAsync(id)`, `DisconnectAsync(id)`, `CheckAsync(id)`
  - `ErrorText.For(code) -> string`; `AgentPrompt.For(root) -> string`

Exact copy for `AgentPrompt.For(root)`:

```
Dùng na-hook để dịch project tại "{root}". Trước tiên gọi project_init với project_dir là đường dẫn đó, rồi đọc AGENTS.md và translation-guide.md trong project trước khi dịch.
```

- [ ] **Step 1: Write the failing tests:**
  - `Progress_loads_one_project_at_a_time_and_a_failure_marks_only_that_row`
  - `Project_changed_event_reloads_only_that_project`
  - `Percent_rounds_down_so_99_9_is_not_100`: 999 of 1000 gives 99
  - `Missing_tools_block_extraction_but_not_creation`
  - `Aes_key_is_cleared_after_the_job_starts`
  - `Create_waits_for_an_executable_when_several_are_likely`
  - `Nikke_checks_decide_CanCreate_and_CanExtract`: failed files or layout blocks both; failed catalog or text blocks only extraction
  - `Checking_again_uses_the_folder_the_user_chose`
  - `Packaging_NIKKE_needs_the_risk_box_and_has_no_approved_only_option`
  - `Packaging_is_disabled_with_a_reason_for_unsupported_engines_and_empty_translations`
  - `Every_error_code_has_Vietnamese_text`: all codes from Tasks 1 to 8; an unknown code gives `"Có lỗi xảy ra."`
  - `Every_agent_status_has_its_own_action`: none → Kết nối; connected → Kiểm tra, Ngắt; other → Chuyển sang app; broken → Kết nối lại; unreadable → Xem cách làm
  - `Check_success_text_claims_only_what_was_checked`: `"na-hook khởi động được, có {n} công cụ."`
  - `Agent_prompt_quotes_the_path`
- [ ] **Step 2: Run** `dotnet test app/tests/NaHook.Studio.Core.Tests`. Expected: FAIL.
- [ ] **Step 3: Implement** the view models and `Strings.resx`.
- [ ] **Step 4: Run** the same command. Expected: all pass.
- [ ] **Step 5: Commit** `feat: screen logic for projects and AI connections`

### Task 10: MAUI app

**Files:**
- Create: `app/src/NaHook.Studio/` from `dotnet new maui-blazor --empty -n NaHook.Studio`; `Components/Pages/{Projects,CreateProject,Agents,Settings}.razor`, `Components/{ConfirmDialog,ErrorNote,JobPanel}.razor`, `Services/{FolderPicker,CloseGuard}.cs`
- Modify: `app/NaHookStudio.slnx`, `app/build.ps1`

**Interfaces:**
- Consumes: the view models from Task 9.
- Produces: `app/dist/app/NaHookStudio.exe`, which finds its runtime at `../runtime`, or at `NA_HOOK_STUDIO_RUNTIME` when set.

- [ ] **Step 1: Create the project.** Keep only `net10.0-windows10.0.19041.0`; delete the other platforms and the sample font and image. Set `WindowsPackageType=None`, `RuntimeIdentifier=win-x64`, `SelfContained=true`, `AssemblyName=NaHookStudio`, title `na-hook Studio`. Set `WEBVIEW2_USER_DATA_FOLDER` to `%LOCALAPPDATA%\na-hook-studio\webview` before the first window. Developer tools only in Debug.
  Run: `dotnet build app/NaHookStudio.slnx`. Expected: 0 errors.
- [ ] **Step 2: Projects and create pages**, following the sketch in spec section 6. Menu: Mở thư mục, Lấy lại chữ từ game, Đóng gói bản dịch, Đổi thư mục game, Mở trang sửa trên trình duyệt, Bỏ khỏi danh sách; "Giao cho AI" copies `AgentPrompt`. "Mở bản dịch" opens the browser editor in this phase. Hide says `"Chỉ bỏ khỏi danh sách. File trong thư mục project vẫn còn."` Missing tools: python.org and the repak releases page open in the browser; Python packages install only after a dialog lists the packages and the folder; "Kiểm tra lại" repeats the inspection.
  The game folder box accepts a typed path as well as the picker, and shows the found path and the check list of spec section 6.5; the same component serves create and Đổi thư mục game.
  Packaging dialog and result follow spec section 6.4. The result always ends with `"Hãy cài thử trên một bản sao của game trước khi gửi cho người khác."`
- [ ] **Step 3: Agents page**, following spec section 8. Before connecting, a dialog shows the file to be changed; when replacing an entry with `env_names`, it lists the names and says they will be lost. After connect or disconnect: `"Khởi động lại {tên AI} để nhận thay đổi."` Fixed note: `"Claude Code có thể đã nhận na-hook qua plugin. App chưa kiểm tra được trường hợp này."`
- [ ] **Step 4: Shell.** Navigation: Project, Kết nối AI, Cài đặt (version, open log folder). "Bản dịch" does not appear until phase 2. Light and dark follow Windows. Server failure shows a banner with "Thử lại". `CloseGuard` asks before closing while `AnyRunning`. Every action works from the keyboard and every control has a label.
- [ ] **Step 5: Build and run** `pwsh app/build.ps1`, then start `app/dist/app/NaHookStudio.exe` with `USERPROFILE`, `HOME`, `APPDATA` and `LOCALAPPDATA` pointing at a temporary home that contains empty `.cursor` and `.codex` folders and `PATH` without `claude` and `codex`. Check with screenshots, in light and dark:
  - create a project from an RPG Maker sample folder, extract, see progress, translate one row in the browser editor, package, and see the result with its SHA-256
  - project path `Trò chơi & bạn` works, and "Giao cho AI" copies the right path
  - connect, check and disconnect Cursor and Codex; the files end as they began
  - close during a running job asks first; after closing, no process started by the app remains
  - end the app-server process once: the app recovers; twice: the banner appears
- [ ] **Step 6: Commit** `feat: na-hook Studio desktop app with projects and AI connections`

### Task 11: CI and documentation

**Files:**
- Modify: `.github/workflows/ci.yml`, `README.md`
- Create: `app/README.md`

- [ ] **Step 1: Add a `windows-latest` CI job** `desktop-app`: `dotnet workload install maui-windows`, `dotnet test app/tests/NaHook.Studio.Core.Tests`, `dotnet build app/src/NaHook.Studio`. The existing jobs stay as they are.
- [ ] **Step 2: Document.** `app/README.md`: prerequisites, build and run, folder layout, protocol summary. `README.md`: one short paragraph saying the app is in development and is not yet released.
- [ ] **Step 3: Run the whole suite** in independent parallel groups (`npm test` runs the same files one after another), with `chcp.com 65001` for `test/installer.js`, plus `dotnet test`. Expected: everything passes. Report any failure with its output, and compare it with `main` before calling it old.
- [ ] **Step 4: Read-only check on this machine** with the user's agreement: open the app with the real home, confirm that the NIKKE project shows 603,602 rows, that choosing `D:\Nikke` finds `D:\Nikke\NIKKE\game` with four passed checks (inspect only, create nothing), and that Codex shows "Đang dùng bản na-hook khác" without its config changing. Do not press connect.
- [ ] **Step 5: Commit** `ci: build the desktop app` and `docs: describe the desktop app`
