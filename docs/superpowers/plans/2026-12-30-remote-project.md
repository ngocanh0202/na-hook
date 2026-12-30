# Remote Project Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** na-hook on another computer translates a project that stays on this one, over Wi-Fi, Cloudflare or ngrok.

**Architecture:** The host runs one small HTTP server per shared project. Every body is sealed with AES-256-GCM under a key from the connection code; a fixed table of operations calls the existing core functions. The client side offers the same operations to the browser editor, the MCP server and the desktop app.

**Tech Stack:** Node >= 16 built-ins only; .NET 10 MAUI Blazor; optional cloudflared.

**Spec:** docs/superpowers/specs/2026-12-30-remote-project-design.md

## Global Constraints

- No new npm dependency. Requests are at most 1 MiB. Write lock is retried for 5 seconds.
- "Connected" = seen in the last 6 minutes. Automatic progress at most every 5 minutes.
- `cloudflared` gets 30 seconds to start and is installed only after the user agrees.
- No path of the host leaves the host; no path is accepted from a client.
- A write is never sent again when its reply was lost.
- Keys and codes never reach a log.

## Review Focus

- Wi-Fi drops after a write was sent: say it is unknown whether it was saved; do not resend.
- The host restarts sharing with the same code: an open editor on the client continues.
- A new code for a project already in the list: update the entry, do not add a second.
- The computer has several network adapters: every address is tried.
- The app is killed while sharing: the server and cloudflared stop too.

## Tasks

- [x] **1. Transport** — `src/remote/code.js` (`encodeCode`, `decodeCode`), `src/remote/wire.js` (`deriveKey`, `seal`, `open`, frames), `src/remote/errors.js` (`RemoteError(code, message)`), `src/remote/server.js` (`startShare(project, {id, secret, port, host, onClients}) -> {port, close}`), `src/remote/operations.js` (`runOperation(project, name, params, {who})`), `src/remote/client.js` (`new RemoteClient(remote).call(op, params)`). `applyProjectTranslations` gains the internal option `onChange`. Test: `test/remote.js` covers tampering, replay, swapped replies, wrong key, unknown operation and parameter, paths, size, lock, lost reply, restart, concurrent edits, edit log.
- [x] **2. Stores, tunnel, CLI** — `src/remote/store.js` (`shares.json`, `remotes.json`), `src/remote/tunnel.js` (`findCloudflared`, `startTunnel`, `installCloudflared`), `src/remote/share.js` (`shareProject(project, {mode, address})`), `src/cli/remote-commands.js`. Test: `test/remote-share.js` with a fake cloudflared.
- [x] **3. Editor and MCP** — `startEditor(project, {backend})`; `src/remote/project.js` (`openRemote(id)`, `startRemoteEditor`), `src/remote/mcp.js` (`remoteTool(app, name, args)`). Test: `test/remote-mcp.js`.
- [x] **4. Desktop app** — `src/app/remote.js`; `ShareViewModel`, `RemotesViewModel`, `ShareDialog.razor`, `AddRemoteDialog.razor`, project page, `CloseGuard`. Test: `test/app-remote.js`, `ShareViewModelTests.cs`, `RemotesViewModelTests.cs`.
- [x] **5. Docs and release** — README, skills, MCP instructions; full test run; app build; push; tag v0.20.0.
