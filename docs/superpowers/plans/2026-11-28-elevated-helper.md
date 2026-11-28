# Elevated Frida Helper Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an explicit UAC-mediated on-demand Frida helper while keeping OpenCode/MCP unelevated.

**Architecture:** The normal process runs the broker over local named pipe/IPC and delegates operations to a controller. The elevated process runs an implementation of the same `FridaCtrl` interface; the normal side uses a remote subclass. Elevation is launched only for explicit `elevated:true` requests.

**Tech Stack:** Node.js 16-compatible CommonJS, `net` IPC, existing `FridaCtrl`, `frida`, PowerShell `Start-Process -Verb RunAs`; no new dependency.

**Spec:** `docs/superpowers/specs/2026-11-28-inventory-elevated-helper-design.md`

## Global Constraints

- Elevation defaults to `false`; only explicit elevated MCP/REPL selection may launch the helper.
- No silent elevation, UAC bypass, online-game/anti-cheat bypass, Windows service, scheduled task, or open privileged Frida server.
- Helper must not accept arbitrary code, scripts, eval input, executable path, or file path operations beyond the fixed allowlist.
- Helper must use the existing Frida injection API with validated translation data and hook names.
- MCP/OpenCode process remains non-elevated.
- UAC remains a user consent surface; cancellation must not leave helper/session/config residue.
- One target session is active at a time; failed start must not leave stale remote session state.
- Helper and broker errors must explain `740`, `1223`, timeout, auth, frame, and cleanup failures.

## Review Focus

- A malicious or malformed first frame must not reach Frida or controller state before token/version validation and single-client acceptance.
- The operation allowlist and initial-target lock must prevent changing executables or running arbitrary code.
- Frame size and translation-map size limits must fail before unbounded buffering or parser state growth.
- UAC cancellation and broker disconnect must clean up safely without losing retained capture state needed before a later session start.
- Remote state must not diverge from the real `FridaCtrl`; captures, misses, events, tags, injected state, and detach notifications must use the same handler logic.

---

### Task 1: Frida error diagnostics and injectable translation injection

**Files:**
- Modify: `src/frida-ctrl.js`
- Create: `test/elevated.js`

**Interfaces:**
- Consumes: existing `FridaCtrl` spawn/attach/inject internals and `buildInjectScript`.
- Produces: `describeFridaError(error, context)` and `FridaCtrl.injectData(mapData, encoding, filePath?)`.
- Context: operation name, target name/PID/exe.
- Existing methods `injectFromMap(filePath, encoding)` and `injectData(...)` must keep prior behavior.

- [ ] **Step 1: Write failing error and injectData tests**

Test Windows error mapping for `740` and decimal `5`: 740 must report elevation required and offer `elevated:true`; 5 must report access denied with likely causes and must not state elevated status as fact. Test generic errors keep concise message.

Test `injectData()` against a fake `FridaCtrl` session: valid map/encoding returns the existing usable count; empty values are excluded; script is loaded into the inject slot; controller records injection encoding; file path is optional and never required; missing `strings[]` rejects before script load.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `node test/elevated.js`
Expected: FAIL on missing exports/method.

- [ ] **Step 3: Implement error mapping and injectData**

Add pure `describeFridaError`, export it, and wrap Frida startup/detach operation errors through it where behavior is straightforward. Add `injectData()` and delegate `injectFromMap()` to it.

Run focused tests; expected: the new error/injectData assertions PASS while unrelated existing tests remain unchanged.

- [ ] **Step 4: Run relevant regression tests**

Run `node test/inject.js` and `node test/workflow.js`.

Expected: existing injection behavior, fake sessions, and MCP injection tests PASS.

- [ ] **Step 5: Commit Frida diagnostics and injectData**

```bash
git add src/frida-ctrl.js test/elevated.js
git commit -m "fix: improve Frida access error diagnostics and add inject data"
```

### Task 2: Local helper protocol and operation allowlist

**Files:**
- Create: `src/elevated-protocol.js`
- Create: `src/elevated-helper.js`
- Create: `bin/na-hook-helper.js`
- Create: `test/elevated.js`

**Interfaces:**
- Produces: `ElevatedHelper`, `ELEVATED_PROTOCOL_VERSION`, `ELEVATED_FRAME_LIMIT_BYTES`, and helpers for encoding/parsing frames.
- Consumes: `describeFridaError`.
- `ElevatedHelper` accepts `{ controller, net }`; starts a net server waiting for one authenticated client; `dispatch(request)` validates then calls controller.

- [ ] **Step 1: Write failing helper protocol and validation tests**

Use a fake controller implementing the needed state transitions and a fake/actual local net server via injected `net`.

Test accepted handshake fields and version/token. Test wrong token, wrong version, unknown op, and malformed frame rejection. Test frame size limit (e.g. 128 MiB) without unbounded buffering; oversized frames close the client and return an error. Test unknown operations cannot invoke controller methods.

- [ ] **Step 2: Run helper protocol tests and verify RED**

Run: `node test/elevated.js`
Expected: FAIL due to missing module/export.

- [ ] **Step 3: Implement frame parser, token validation, and helper**

Implement newline-delimited frames, strict JSON object checks, token comparison, 128 MiB limit, single-client server, request state/error responses, and controller dispatch. Implement `bin/na-hook-helper.js` as an internal non-interactive helper entrypoint that reads a JSON config and runs the elevated helper.

Run helper tests; expected: protocol assertions PASS.

- [ ] **Step 4: Add failing UAC/cancellation command tests**

Test the launcher command builder for `Start-Process -Verb RunAs` on Windows and fail clearly on non-Windows. Assert `powershell` executable selection, encoded-command use, helper absolute path, and no interpolation of target/tracking data into PowerShell source. Test UAC denial error mapping as distinct from startup timeout.

- [ ] **Step 5: Implement UAC launcher and cancellation diagnostics**

Implement testable launcher metadata/function. Implement process startup through injected platform abstraction with timeout/cancellation cleanup. Implement denial/timeout diagnostics. Run tests; expected: all Task 2 assertions PASS.

- [ ] **Step 6: Commit helper protocol, allowlist, and launcher**

```bash
git add src/elevated-protocol.js src/elevated-helper.js bin/na-hook-helper.js test/elevated.js
git commit -m "feat: add authenticated elevated helper protocol"
```

### Task 3: Remote controller, broker, and session lifecycle

**Files:**
- Create: `src/elevated-ctrl.js`
- Create: `test/elevated.js`

**Interfaces:**
- Produces: `ElevatedFridaCtrl`.
- Consumes: real `FridaCtrl`, `FridaCtrl.injectData`, and the helper protocol from Task 2.
- `ElevatedFridaCtrl` methods: `attach`, `spawn`, `resume`, `detach`, `stop`, `injectFromMap`, `injectData`, `mountUnreal`, `modules`, `availableHooks`, `waitDetached`.
- Internal: session start/dispatch helpers and state reconciliation.

- [ ] **Step 1: Write failing remote controller tests**

Use a fake controller that extends `FridaCtrl`, sets fake sessions, and records operations.

Test `elevated:true` start for attach and spawn reaches helper with the expected initial target lock. Test `resume`, `detach`, `stop`, modules, hooks, injection, and mount requests. Test that an invalid operation/target is rejected before controller execution. Test state changes and `waitDetached()` behavior.

- [ ] **Step 2: Run remote controller tests and verify RED**

Run: `node test/elevated.js`
Expected: FAIL due to missing class.

- [ ] **Step 3: Implement broker-backed remote controller**

Implement the remote class, including operation dispatch through helper, local state updates after successful responses, retained captures after detach/stop, cleanup on broker disconnect, and idempotency during shutdown.

Run tests; expected: remote controller assertions PASS.

- [ ] **Step 4: Test session cleanup and retained-state behavior**

Test helper disconnect: retained controller/capture state remains queryable; helper closes. Test detached finalization. Test stop closes without losing current state before finalization. Test active-session rejection policy is exposed through controller state.

Run tests; expected: lifecycle assertions PASS.

- [ ] **Step 5: Commit remote controller and session lifecycle**

```bash
git add src/elevated-ctrl.js test/elevated.js
git commit -m "feat: add remote elevated Frida controller"
```

### Task 4: MCP/CLI orchestration, docs, and final delivery

**Files:**
- Modify: `src/cli.js`
- Modify: `src/mcp-server.js`
- Modify: `src/autocomplete.js`
- Modify: `README.md`
- Modify: `.opencode/skills/game-translation-workflow/SKILL.md`
- Modify: `package.json`
- Modify: `test/elevated.js`
- Modify: `test/workflow.js`
- Modify: `test/smoke.js`

**Interfaces:**
- Produces: `App` methods for elevated spawn/attach integration and MCP optional arguments.
- Consumes: Tasks 1–3 public interfaces.

- [ ] **Step 1: Write failing orchestration tests**

Test default local controller. Test `attachTarget(target,{elevated})`/`spawnGame(exe,args,{elevated})` switch controllers only through explicit elevation. Test active remote/local sessions reject new starts. Test when a current controller is disconnected, an elevated start may create a fresh helper and an ordinary start may create a fresh local controller. Test errors from elevated start include user-safe next steps.

- [ ] **Step 2: Implement App controller selection and CLI flags**

Implement strict one-session policy and explicit controller transitions. Add REPL flag parsing for `--elevated` without breaking split arguments. Add methods used by existing commands.

Run tests; expected: orchestration assertions PASS.

- [ ] **Step 3: Wire MCP and update public instructions**

Add `elevated` boolean optional properties and descriptions to `frida_spawn` and `frida_attach`; pass them through the existing tool args. Update error diagnostics to use new messages.

Run focused MCP tests; expected: all pass.

- [ ] **Step 4: Update docs and final test checks**

Update README with MCP arguments, normal behavior, UAC workflow, manual Windows checklist, and anti-cheat/non-goals. Update workflow skill with explicit approval step for `elevated:true`. Add helper bin entry to package only if needed by current publishing pattern; otherwise keep internal. Add tests to package test script only if new test files are integrated in the standard command (they are not currently standalone in the existing suite; avoid modifying the root command unless adding a runner).

Run `node test/elevated.js`, full relevant tests, syntax checks, `git diff --check`.

- [ ] **Step 5: Final commit**

Commit the orchestration/docs/integration changes and push only when all checks are green.

```bash
git add src/cli.js src/mcp-server.js src/autocomplete.js README.md .opencode/skills/game-translation-workflow/SKILL.md package.json test/elevated.js test/workflow.js test/smoke.js
git commit -m "feat: wire elevated frida helper into workflow"
```

## Execution status

The design has been committed at `84751e0`. User approval was given by requesting the design commit and branch push before implementation.

- Task 1 (Frida diagnostics + injectData): complete (`907f2c4`).
- Task 2 (protocol + helper + UAC launcher): complete (`8f49e5b`), hardened in `a15ed58`
  (spawn/attach target allowlist fail-closed, client disconnect cleanup, distinct UAC/timeout errors).
- Task 3 (remote controller `ElevatedFridaCtrl` + broker lifecycle): complete (`7b83081`) —
  real-socket integration tests with an in-process helper, incremental capture/miss/event forwarding,
  detach notifications, retained state after session end, UAC denial/timeout/bad-token handling,
  mount path policy enforced on BOTH sides.
- Task 4 (MCP/CLI orchestration + docs): complete — `App.attachTarget`/`spawnGame` with explicit
  `{elevated}`, one-target-session policy, `/attach` and `/spawn --elevated` (quote-aware),
  MCP `elevated` boolean + instructions, README (UAC section + manual Windows checklist) and
  workflow skill approval step.
- Test status: `node test/elevated.js` 171/171, `npm test` 370/370.
  `test/elevated.js` stays a standalone runner (per Task 4 step 4: the root test command is not
  modified for a file that is not part of the standard suite).
- Remaining: the manual Windows/UAC release checklist in the design (cannot run on Linux).

## Review pass (fresh reviewer on 26dc3a5..1a70bc0)

Verdict "With fixes": 4 Critical + 8 Important, all corrected in one TDD pass on `fix/elevated-review`:
fresh-work-dir config creation + per-session config names; Windows `CommandLineToArgvW` quoting for
`Start-Process -ArgumentList`; initial-operation lock (kind + exact args + single use, atomic claim,
serialized per-connection dispatch); initial-Frida-failure cleanup on both sides plus spawn/attach
PID rollback; atomic App controller transitions with a start-in-progress guard; startup deadline
covering the handshake and a helper first-connection watchdog; PowerShell-side UAC denial mapping
(`NativeErrorCode` 1223); translation-map size limits on both sides; `StringDecoder` for split
multibyte frames; remote reset ordering parity and `injected` cleared on disconnect; `/stop`,
`/detach`, `frida_stop`, `frida_detach` exposed; inventory previews shrink before the page empties
so paging always advances. `node test/elevated.js` now also runs as its own CI step.
Follow-up review confirmed all four Critical findings fixed and found two remaining Important gaps.
A second RED→GREEN pass bounds the initial Frida operation with `startupTimeoutMs` (including guard
and broker cleanup), validates entry-count limits before flattening, and sanitizes IPC/controller
payloads to `{strings:[{key,value}]}` so metadata and per-entry extras cannot bypass map limits or
create oversized frames. `node test/elevated.js` covers these regressions.
Deferred minors: the handshake `pkg` field is type-checked but not enforced against an expected
package version; malformed `hookExports` input can clear broker capture state before helper-side
parameter rejection. Live Windows/UAC validation remains on the manual checklist.
