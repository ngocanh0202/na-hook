# Replace Argos with Hy-MT on a local server (#33)

## Intent

Offline machine drafts come from Argos (a Python OpenNMT worker). Their quality is too low to
help much. Replace Argos completely with Tencent's Hy-MT 1.8B translation model, small enough
for a GTX 1650 Ti with 4 GB VRAM. An AI agent still drives everything over MCP
(`translation_machine`), and machine output stays an unreviewed draft the agent then edits.

## Goals

- `translation_machine` translates with Hy-MT through a local OpenAI-compatible server the user
  runs: `llama serve` / llama-server, Ollama or LM Studio.
- Whole lines go to the model (an LLM needs the sentence), with tags and placeholders protected
  and glossary terms passed as terminology.
- A check mode that tells the user and the agent whether the server works and how fast it is,
  so the 4 GB GPU question is answered on the user's own machine.
- Argos is removed: worker, provider name, docs.
- A setup command (`na-hook mt setup`, MCP `mt_setup`) that installs Ollama and the Hy-MT model
  for the user, only after the user agrees, so nobody has to install a server by hand.

## Non-goals / anti-goals

- na-hook does not ship or build llama.cpp binaries and does not pick CUDA builds; it installs
  Ollama through winget (Windows) and lets Ollama handle the GPU. It never uninstalls anything.
- Nothing is installed or downloaded without the user's yes (interactive prompt, `--yes`, or MCP
  `confirm: true` after the agent asked). `NA_HOOK_NO_AUTOINSTALL` turns installing off entirely.
- No cloud APIs; nothing leaves the machine. The URL must be loopback.
- Machine drafts are never approved and never replace an existing translation.
- Never silently substitute machine output for a requested AI translation (rule kept).

## Approaches considered

- **A. Local OpenAI-compatible server (chosen).** No Python dependency; works on NVIDIA, Intel or
  CPU; testable with a fake HTTP server. The user starts the server once.
- **B. Python worker with llama-cpp-python.** CUDA builds on Windows are hard to install. Rejected.
- **C. na-hook downloads and runs llama-server.** Large surface (binaries, versions, CUDA).
  Rejected. The user asked for an installer, so A gets a setup command that installs Ollama
  instead (Ollama is one winget package, runs in the background at login and picks the GPU).

## Design

### Model and server

Default model **Hy-MT3-1.8B** (Q4_K_M, 1.35 GB; released 2026-11-24; no custom llama.cpp kernel
note, unlike Hy-MT2 which needs PR #22836). Any Hy-MT works; the model name is configurable.
Example: `llama serve -hf tencent/Hy-MT3-1.8B-GGUF:Q4_K_M`,
`ollama run hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M`, or LM Studio.

Configuration (env, also readable by the MCP server):
- `NA_HOOK_MT_URL`: base URL of the OpenAI-compatible API, e.g. `http://127.0.0.1:8080/v1`.
  Unset: probe `127.0.0.1` ports 8080 (llama.cpp), 1234 (LM Studio), 11434 (Ollama `/v1`) with
  `GET /v1/models`; the first server, in that order, that lists a Hy-MT model wins (so LM Studio
  running without Hy-MT does not hide Ollama with it). Non-loopback hosts are refused.
- `NA_HOOK_MT_MODEL`: model id sent in requests. Unset: the first id from `/v1/models` whose
  name contains `hy-mt` (case-insensitive); none anywhere → error naming the ids found and
  pointing to `mt setup`.
- Errors are actionable: no server → how to start one (the three commands); no Hy-MT model →
  which ids were found and how to set `NA_HOOK_MT_MODEL`.

### Request per row

`POST {url}/chat/completions`, one user message (Hy-MT has no system prompt), parameters from the
model card: `temperature 0.7, top_p 0.6, top_k 20, repetition_penalty 1.05`, `max_tokens`
bounded by the source length (e.g. `min(1024, 64 + 4 × source chars)`), `stream: false`.
Timeout per request 120 s. One request at a time (a 4 GB GPU gains nothing from parallel
requests); identical source texts in a page are translated once.

Prompt (Hy-MT card templates, English prompt, target "Vietnamese"):
- Protected tokens (the existing `token` regex: tags, `{0}`, `%1$s`, `[[name]]`, `\C[2]`, URLs,
  ids, numbers, line breaks) are replaced by markers `⟦1⟧, ⟦2⟧…` in order.
- Glossary hits for the row (existing `row.glossary` with translations) → terminology prefix:
  "Reference the following translations:" + one "`term` translates to `translation`" line each.
- Body: the delimiter template ("Please accurately translate the following text into Vietnamese.
  You must retain the exact same number of delimiters in the translation. Strictly do not omit,
  escape, or translate these symbols, and pay close attention to their placement.") when the row
  has markers, otherwise the default template ("Translate the following text into Vietnamese.
  Note that you should only output the translated result without any additional explanation:").
- Source text after a blank line.

Response: `choices[0].message.content`, trimmed; a surrounding pair of quotes or code fences the
source did not have is stripped. Markers must appear exactly once each (order may change);
otherwise the row is an error "Protected tokens changed" and nothing is saved for it. Markers are
then replaced by the original tokens.

### Checks kept from today

Skip rules (`skipReason`), empty output, the truncation heuristic (output much shorter than a long
source), unchanged output, strict `validate` (placeholders, glossary warnings), batch revision and
conflict handling, `save` writing unapproved drafts with `expected_value: ""`, `all` paging and
sampled summary, `hasFailures` exit codes. Glossary misses stay warnings, as now.

### Provider name and drafts filter

Saved drafts get `machine_provider: "hy-mt"` (the model id goes into the report, not the row).
`only: "machine_drafts"` matches any non-empty `machine_provider`, so existing `argos-en-vi`
drafts still reach the agent for editing. `applyProjectTranslations` option `argosDraft` is
renamed `machineDraft` (internal).

### Check mode

`translation_machine {check: true}` (CLI `na-hook translate machine --check`): resolves the
server and model, translates 3 built-in sample lines (one with a tag and a placeholder), and
returns `{ url, model, ok, samples: [{source, value, ms}], tokens_per_second?, advice }`.
Nothing is written. The skill tells the agent to run it first and to show the user the advice
when it fails.

### Setup (`na-hook mt setup`, MCP `mt_setup`)

Default model for setup: `hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M` (its Ollama id contains
`hy-mt`, so resolution finds it). Option `model` takes another Ollama/HF name (validated against
`^[\w.:/-]+$`, passed as an argument, never through a shell).

Plan (read-only, always first):
- A server already lists a Hy-MT model → `state: "ready"`, no steps.
- Ollama found (`ollama` on PATH, or `%LOCALAPPDATA%\Programs\Ollama\ollama.exe`) → steps
  `start` (only when port 11434 does not answer: `ollama serve` detached, wait up to 30 s) and
  `pull` (`ollama pull <model>`, about 1.4 GB).
- Ollama missing, Windows with winget → steps `install`
  (`winget install --id Ollama.Ollama -e --silent --accept-source-agreements
  --accept-package-agreements`), `start`, `pull`.
- Otherwise → `state: "manual"` with instructions (Ollama download page, the `ollama pull`
  command, LM Studio as an alternative). Nothing is run.
- The plan lists each step's exact command and the download size so the agent can tell the user.

Run: steps in order, each a child process without shell; then the check mode. Any failure stops
and reports the step, exit code and the tail of its output, plus the manual instructions.

Consent and long downloads:
- CLI: `na-hook mt setup` prints the plan and asks `[y/N]` on a terminal; without a terminal it
  needs `--yes`; `--status` only reports. The CLI runs in the foreground and shows progress.
- MCP: `mt_setup {}` returns the plan plus the status of any running or finished job;
  `mt_setup {confirm: true}` starts the job in a detached background process (a pull can outlast
  a tool call timeout) and returns at once; the agent calls `mt_setup {}` again to follow it.
  The tool description says to ask the user first, naming what gets installed and downloaded.
  A second `confirm` while a job runs does not start another.
- Job state lives in `~/.na-hook/mt-setup.json` (`{state: running|done|failed, step, started,
  finished, pid, error?, check?}`) and output in `~/.na-hook/mt-setup.log` (tail returned).
  A `running` state whose pid is gone reads as failed ("setup stopped").
- `NA_HOOK_NO_AUTOINSTALL` set → `confirm`/`--yes` refuse with the manual instructions.

### Removed

`src/py/argos_vi.py`, `argosWorker`, Argos wording in the MCP description, CLI help, README and
the workflow skill. `NA_HOOK_PYTHON` stays (other tools use it).

### Surface

- MCP `translation_machine`: description rewritten for Hy-MT; new `check` boolean; other options
  unchanged. New MCP tool `mt_setup {confirm?, model?}` (57 tools).
- CLI: `na-hook translate machine --check`, `na-hook mt setup [--yes] [--status] [--model NAME]`.
- README: a "Dịch máy offline bằng Hy-MT" section replacing the Argos one: `mt setup` first,
  then the manual ways (Ollama, LM Studio, llama.cpp), env vars, `--check`, what a GTX 1650 Ti can expect (to be filled from the user's
  check run).
- Workflow skill: machine pass wording; run `check` first; if no server, ask the user before
  `mt_setup {confirm: true}` and follow it with `mt_setup {}`.

## Left to the builder

HTTP client details (node:http, keep-alive), exact quote/fence stripping, probe timeouts, where
the client lives (new `src/translation/hy-mt.js`, setup in `src/translation/mt-setup.js`), test
fake server shape, how tests stub winget/ollama (injected exec), progress output format.
