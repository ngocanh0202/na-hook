# Issue #3 — na-hook: Reverse 1999 (Unity IL2CPP + Lua/HybridCLR) — fix plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the actionable defects from GitHub issue #3 (wrong engine/runtime/main-exe detection, empty `game_profile`, merged parallel outputs, `pe_info` TypeError, Frida injection refused) in the na-hook codebase.

**Architecture:** Minimal, targeted fixes inside existing modules (`src/pe.js`, `src/mcp-server.js`, `src/detect.js`, `src/frida-ctrl.js`) + regression tests in the existing plain-JS test suite (`test/*.js`).

**Tech Stack:** Node.js (>=16 declared; runtime here 24), pe-library `^2` (ESM-only, real API `NtExecutable`/`Format.ImageDirectoryEntry`), Frida 16, plain script tests (no framework).

## Issue → verified status at HEAD (2026-11-29)

| # | Sub-issue | Status | Evidence |
|---|---|---|---|
| 1 | `game_profile` no output | **ACTIVE** (concurrency) | Repro: concurrent batch → some calls return "(no output)", outputs crossed |
| 2 | False "Electron" detection (CEF `zf_cef.dll`/ffmpeg/libegl) | **Likely already fixed** at HEAD (`Electron: ["electron.exe","app.asar"]`) | Needs regression test to pin |
| 3 | IL2CPP + Lua misdetected as Mono | **Partially fixed** (IL2CPP layout-based at HEAD) — **Lua/HybridCLR detection OPEN** | `detect` layout IL2CPP OK at HEAD; no HybridCLR/tolua runtime detection |
| 4 | Wrong main exe (`UnityCrashHandler64.exe`) | **FIXED at HEAD** (`rankExes` + tests) | `test/workflow.js` passes this case |
| 5 | `pe_info` → `PE.parseFile is not a function` | **ACTIVE (confirmed)** | `require("pe-library")` v2 → `NtExecutable`, no `parseFile` |
| 6 | Parallel tool calls share one output buffer | **ACTIVE (confirmed)** | MCP batch repro: outputs crossed / "(no output)" |
| 7 | Frida injection refused → actionable reason | **PARTIAL** | `describeFridaError` exists; injection-refusal hints missing |

## Global Constraints

- na-hook never writes into the game folder (zero-file policy) — keep.
- MCP server: newline-delimited JSON-RPC over stdio — keep protocol shape, only serialize execution.
- pe-library optional dependency; graceful error when missing.
- Keep fixes minimal; no "while we're here" refactors.

## Review Focus

Failure modes implied by the spec but not directly covered by the new tests:
- `game_profile`/`cmd_profile` on dirs with spaces + `--json` path handling (covered by existing tests, re-verify).
- `getImports` error contract: returns `[names, err]`; `names === null` means "unavailable" (cli prints `imports : unavailable (…)`).

## Tasks

### Task 0: Regression-pin already-fixed detections (Electron false positive, main exe ranking, IL2CPP layout)

**Files:** Modify `test/workflow.js` (detect section).

- [ ] **Step 1: Write the failing/pinning test** — dir containing Unity + CEF plugin DLL (`zf_cef.dll` / `ffmpeg.dll`) → engines must NOT include `Electron`; Unity IL2CPP layout → `il2cpp === true`; Unity exe beats bigger crash handler → `main_exe` correct.
- [ ] **Step 2: Verify GREEN** (these should already pass at HEAD — pin them so they stay green).
- [ ] **Step 3: Commit** (test-only).

### Task 1: Serialize MCP tool calls — fix empty `game_profile` + parallel output mixing

**Files:** Modify `src/mcp-server.js` (handler dispatch), Test: `test/smoke.js` or new assertions in `test/workflow.js` MCP section.

- [ ] **Step 1: Write the failing test**
  - RED: send 2+ concurrent `tools/call` (e.g. `pe_info` twice + `list_files`) without awaiting between writes; assert each response contains only its own output (no "(no output)", no crossing).
- [ ] **Step 2: Verify RED** — repro script shows crossed outputs / "(no output)".
- [ ] **Step 3: Implement** — serialize tool execution through a promise chain inside `runMcpServer`.
- [ ] **Step 4: Verify GREEN** — repro clean; suite passes.
- [ ] **Step 5: Commit**

### Task 2: Fix `pe.getImports` for pe-library v2 — fix `PE.parseFile is not a function`

**Files:** Modify `src/pe.js` (`getImports`), Test: `test/smoke.js` (pe section) — run against `test/fixtures/lua51.dll`.

- [ ] **Step 1: Write the failing test** — `pe.getImports(lua51.dll fixture)` resolves with names array (e.g. contains lua fns), not error.
- [ ] **Step 2: Verify RED** — currently `TypeError: PE.parseFile is not a function`.
- [ ] **Step 3: Implement** — `PE.NtExecutable.from(buf)`, `getSectionByEntry(PE.Format.ImageDirectoryEntry.Import)`, parse `IMAGE_IMPORT_DESCRIPTOR` (16 bytes; Name=RVA @+12), resolve RVA→module name via sections.
- [ ] **Step 4: Verify GREEN** — names resolved; `cmd_pe` prints real import counts.
- [ ] **Step 5: Commit**

### Task 3: Close Lua/HybridCLR runtime detection gap

**Files:** Modify `src/detect.js` (runtime signatures), Test: extend `test/workflow.js` detect section.

- [ ] **Step 1: Write the failing test** — dir with `ToLuaAttribute.dll` / `HybridCLR.Runtime.dll` + `il2cpp_data` + `GameAssembly.dll` → engines `[Unity]`, `il2cpp=true`, runtimes includes `Lua`.
- [ ] **Step 2: Verify RED** — currently runtimes `(none detected)`.
- [ ] **Step 3: Implement** — add HybridCLR/tolua Lua signatures to runtime detection.
- [ ] **Step 4: Verify GREEN**.
- [ ] **Step 5: Commit**

### Task 4: Actionable Frida injection-refusal error

**Files:** Modify `src/frida-ctrl.js` (`describeFridaError`), Test: unit-ish via existing patterns in `test/elevated.js`/`test/inject.js` or direct require.

- [ ] **Step 1: Write failing test** — `describeFridaError(new Error("Process with pid 17836 either refused to load frida-agent, or terminated during injection"), {operation:"attach",target:"17836"})` → error message actionable (mentions refused/terminated + next steps), keeps `elevated` flag semantics.
- [ ] **Step 2: Verify RED** — message lacks actionable hint.
- [ ] **Step 3: Implement** — enrich message/hint for refused/terminated injection cases.
- [ ] **Step 4: Verify GREEN**.
- [ ] **Step 5: Commit**

### Task 5: Full verification

- [ ] Run `node test/smoke.js && node test/workflow.js` (+ relevant suites) — all green.

---

**Self-review notes:** Tasks 2 & 6 share root cause "wrong assumption about library/API or shared mutable state" — keep them independent per task boundaries. Spec coverage: sub-issues 1,2,3,4,5,6,7 all map to tasks above (2,3,4 partially).

Plan file: `docs/superpowers/plans/2026-11-29-issue-3-na-hook-fixes.md`
