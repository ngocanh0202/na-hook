"use strict";
// MCP (Model Context Protocol) stdio server for na-hook.
// Zero extra dependencies: raw JSON-RPC 2.0 over newline-delimited stdin/stdout.
// Usage:
//   na-hook mcp                    # subcommand
//   node bin/na-hook-mcp.js        # direct
// Env:
//   NA_HOOK_DIR      default game directory (game file paths resolve against it)
//   NA_HOOK_WORKDIR  where translations/dumps/builds go (default ~/.na-hook/games/<game>);
//                    relative translation/output paths resolve against it. na-hook never writes into the game folder.
const readline = require("readline");
const path = require("path");
// NOTE: App from ./cli is required lazily inside runMcpServer()
// (cli.js requires this module for `na-hook mcp` -> circular dependency).
const { isFridaOk } = require("../runtime/frida-ctrl");

const SERVER_INFO = { name: "na-hook", version: require("../../package.json").version };
const SUPPORTED_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18"];
const BATCH_PROTOCOL = "2025-03-26";
const STRUCTURED_PROTOCOL = "2025-06-18";

// Run an App command while capturing its console output as a string.
function captureText(fn){
  const lines = [];
  const oLog = console.log, oErr = console.error, oWarn = console.warn;
  const push = (...a) => lines.push(a.map(x => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  console.log = push; console.error = push; console.warn = push;
  return Promise.resolve()
    .then(fn)
    .then(value => ({ text: lines.join("\n") || "(no output)", value, ok: true }),
            // keep everything the command printed before failing (e.g. rejected entries),
            // then the error message; a stack trace only for unexpected (non-Error) failures
            (e) => ({ text: (lines.length ? lines.join("\n") + "\n" : "") + "ERROR: " + ((e && e.message) || String(e)), error: e, ok: false }))
    .finally(() => { console.log = oLog; console.error = oErr; console.warn = oWarn; });
}

const MAX_TOOL_TEXT_BYTES = 200000;
const PROCESS_RESULT_SCHEMA = {
  type: "object",
  properties: {
    operation: { type: "string" },
    phase: { type: "string" },
    code: { type: "string" },
    message: { type: "string" },
    hint: { type: "string" },
  },
};
const INVENTORY_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    total: { type: "integer" },
    count: { type: "integer" },
    next_offset: { type: "integer" },
    files: { type: "array", items: { type: "object" } },
  },
  required: ["total", "count", "next_offset", "files"],
};
const OUTPUT_SCHEMAS = {
  translation_machine: {
    type: "object",
    properties: {
      scanned: { type: "integer" }, saved: { type: "integer" },
      drafts: { type: "array", items: { type: "object" } },
      errors: { type: "array", items: { type: "object" } },
    },
    required: ["scanned", "saved", "drafts", "errors"],
  },
  project_status: {
    type: "object",
    properties: { project_root: { type: "string" }, game_root: { type: "string" } },
    required: ["project_root", "game_root"],
  },
  game_profile: {
    type: "object",
    properties: { engines: { type: "array", items: { type: "string" } } },
    required: ["engines"],
  },
  game_inventory: INVENTORY_OUTPUT_SCHEMA,
  project_refresh: INVENTORY_OUTPUT_SCHEMA,
  pe_info: {
    type: "object",
    properties: {
      file: { type: "string" },
      header: { type: "object" },
      imports: { type: "object" },
      exports: { type: "object" },
    },
    required: ["file", "header", "imports", "exports"],
  },
  project_extract: { type: "object" },
  project_update: { type: "object" },
  patch_preflight: { type: "object" },
  release_prepare: { type: "object" },
  project_list: { type: "object", properties: { projects: { type: "array", items: { type: "object" } } }, required: ["projects"] },
  project_init: {
    type: "object",
    properties: { created: { type: "boolean" }, project_root: { type: "string" }, game_root: { type: "string" } },
    required: ["created", "project_root", "game_root"],
  },
  translation_editor: { type: "object" },
  translation_review_export: {
    type: "object",
    properties: { html_path: { type: "string" }, entries: { type: "integer" } },
    required: ["html_path", "entries"],
  },
  translation_import: { type: "object" },
  project_import_captures: { type: "object" },
  frida_attach: PROCESS_RESULT_SCHEMA,
  frida_spawn: PROCESS_RESULT_SCHEMA,
};

function boundedToolText(text) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= MAX_TOOL_TEXT_BYTES) return text;
  const suffix = "\n[Output truncated at the byte limit. Narrow the request for more.]";
  let end = MAX_TOOL_TEXT_BYTES - Buffer.byteLength(suffix, "utf8");
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + suffix;
}

function toolResult(name, result, protocolVersion) {
  let text = result.text;
  let data = result.data;
  let ok = result.ok;
  if (data !== undefined) {
    const json = JSON.stringify(data);
    text = text || json;
    if (Buffer.byteLength(json, "utf8") > MAX_TOOL_TEXT_BYTES) {
      text = "ERROR: Structured output exceeds the byte limit. Narrow the request or inspect the saved result in the project.";
      data = undefined;
      ok = false;
    }
  } else if (result.error && result.error.diagnostic) {
    const diagnostic = result.error.diagnostic;
    const detail = JSON.stringify(diagnostic);
    if (Buffer.byteLength(detail, "utf8") <= MAX_TOOL_TEXT_BYTES) {
      data = diagnostic;
      text = boundedToolText(text) + "\n" + detail;
      if (Buffer.byteLength(text, "utf8") > MAX_TOOL_TEXT_BYTES) text = detail;
    }
  }
  const response = { content: [{ type: "text", text: boundedToolText(text) }], isError: !ok };
  if (protocolVersion === STRUCTURED_PROTOCOL && OUTPUT_SCHEMAS[name] && data !== undefined) {
    response.structuredContent = data;
  }
  return response;
}

const T = (name, description, properties, required) =>
  ({ name, description, inputSchema: { type: "object", properties, required: required || [] } });

const HOOK_TARGETS = ["unity", "lua", "unity_mono", "unreal", "godot", "generic", "tag_detect", "auto"];
const q = (v) => String(v == null ? "" : v);

const TOOLS = [
  // ---- static analysis ----
  T("project_list",
    "List the na-hook projects on this computer: project_dir, game, translation progress, last change. CALL THIS FIRST when the user asks to translate a game or to continue a translation (\"dịch tiếp NIKKE\", \"continue translating X\") and the session has no project, BEFORE asking for a game folder: the project usually exists already. One match: open it with project_init {project_dir} and go on. Several matches: ask which one. No match: ask for the game folder.", {}),
  T("project_init",
    "Create a na-hook project for a game (or reopen an existing one: pass its project_dir, no game_dir needed) and bind this session to it. With only game_dir, a game that already has a project gets that project back. Project mode is required by project_extract, translation_editor, patch_build, proxy_* and release_package. The project folder holds every file na-hook writes; it must be outside the game folder. It also gets AGENTS.md (translation rules and hand-over notes for any AI: read it before translating, update its hand-over section before stopping), CLAUDE.md, a translation guide and the skills; files the user wrote are kept. Call project_status or project_list first: when a project for the game exists, do not create another.",
    { game_dir: { type: "string", description: "Game folder (absolute). Required to create a project" },
      project_dir: { type: "string", description: "Project folder, or remote:<id> from project_list for a project of another computer (default: NA_HOOK_WORKDIR, else the game's existing project, else ~/.na-hook/projects/<game folder name>). Created if missing" },
      exe: { type: "string", description: "Main executable relative to the game folder (when game_profile says it is ambiguous)" } }),
  T("project_status", "Show the configured project, bound game, and available outputs. Fails with 'project required' when the session has no project, naming the existing projects: open one with project_init {project_dir}.", {}),
  T("project_update", "Preview changed localization sources or extract and merge the update for a configured locale.", {
    locale: { type: "string" }, apply: { type: "boolean" },
  }),
  T("project_refresh", "Refresh the project inventory for known changed sources. Omit sources to refresh the full game.", {
    sources: { type: "array", items: { type: "string" }, maxItems: 100, description: "Changed paths relative to the bound game" },
  }),
  T("game_profile",
    "Scan a game directory and produce a full profile: engine (Unity/Unreal/Godot/Electron), IL2CPP vs Mono, runtimes (Lua/.NET/V8), architecture, main exe, lua_*/mono* import functions, largest data files, plus suggested next steps. ALWAYS start here for a new game, and double-check main_exe (it is a size heuristic).",
    {
      dir: { type: "string", description: "Game directory (default: the bound or current game)" },
      exe: { type: "string", description: "Explicit target executable within the game directory" },
    }),
  T("project_extract", "Extract supported static localization data into the configured project: RPG Maker MV/MZ data/*.json (player-visible text only), Ren'Py scripts (.rpyc/.rpa/.rpy, needs Python 3), Unity assets (UnityPy; TypeTreeGeneratorAPI also reads MonoBehaviour text of builds without type trees), Unreal .locres from paks (repak), bundled game adapters (see the game-text-extraction skill for explicit source paths), or one JSON file.", {
    source: { type: "string", description: "Optional source path relative to the bound game" },
    project_extractor: { type: "string", enum: ["check", "run"], description: "Explicit opt-in for the approved project-local extractor.json. Check dependencies or run and import; use without source, aes_key or culture." },
    aes_key: { type: "string", description: "Unreal: AES key of encrypted paks (0x...)" },
    culture: { type: "string", description: "Unreal: source culture of the .locres (default en)" },
  }),
  T("scan", "Quick engine/runtime/arch detection for a game directory.", { dir: { type: "string" } }),
  T("list_files", "List files under the game dir sorted by size (to find data files).",
    { subdir: { type: "string", description: "Subdirectory of the game dir (optional)" } }),
  T("pe_info", "PE header info + import table of an exe/dll; highlights lua_* and mono* functions.",
    { file: { type: "string", description: "Path to exe/dll (absolute or relative to game dir)" } }, ["file"]),
  T("extract_strings", "Extract ASCII/UTF16 strings from any file (data files, GameAssembly.dll ...).",
    { file: { type: "string" }, minlen: { type: "number", description: "Minimum string length (default 4)" } }, ["file"]),
  T("game_inventory",
    "Game file inventory: scan a game directory ONCE into a full file manifest (written outside the game folder) and return BOUNDED JSON (files + summary + highlights + errors + paging metadata). Use it whenever you need the full file map of a game. The snapshot is cached per game root; filters (kind/extension/name_contains/min_size) and paging (offset/limit) run on the cached snapshot without rescanning. refresh=true only when the game files changed on disk.",
    { dir: { type: "string", description: "Game directory (default: server's current game dir); relative paths resolve against it" },
      refresh: { type: "boolean", description: "Rescan even when a snapshot for the resolved root is cached (default false)" },
      offset: { type: "number", description: "Zero-based offset after filtering and sorting (default 0, non-negative integer)" },
      limit: { type: "number", description: "Requested page size (default 100, max 500); the response may return fewer items to stay within the response byte budget" },
      kind: { type: "string", description: "Filter by kind (executable|library|archive|localization|script|config|font|media|data|other), case-insensitive" },
      extension: { type: "string", description: "Filter by extension, dot optional, case-insensitive (e.g. pak or .pak)" },
      name_contains: { type: "string", description: "Case-insensitive substring filter on the file name" },
      min_size: { type: "number", description: "Inclusive minimum size filter in bytes" },
      sort: { type: "string", enum: ["size_desc", "path", "name", "mtime_desc"], description: "Sort order (default size_desc); relative path is the deterministic tie-breaker" } }),

  // ---- Frida session ----
  T("frida_attach", "Attach Frida to a running process by name or PID. Default is the ordinary local session; elevated:true (only when the USER explicitly asks) starts the UAC-elevated helper locked to this target.",
    { target: { type: "string", description: "Process name or PID" },
      elevated: { type: "boolean", description: "Explicit UAC elevation for this target (Windows; a UAC prompt is shown; default false)" } }, ["target"]),
  T("frida_spawn", "Launch a game with Frida injected. The process starts PAUSED: call load_hook next, then frida_resume. elevated:true (explicit user request only) uses the UAC-elevated helper locked to this exe.",
    { exe: { type: "string", description: "Path to the game exe" }, args: { type: "array", items: { type: "string" }, description: "Extra launch args" },
      elevated: { type: "boolean", description: "Explicit UAC elevation for this target (Windows; a UAC prompt is shown; default false)" } }, ["exe"]),
  T("frida_resume", "Resume a spawned (paused) process. Call AFTER load_hook / hook_exports.", {}),
  T("frida_stop", "End the current target session: kills a spawned game (detaches otherwise) and closes the elevated helper. Captures/misses stay queryable. Required before starting a different target.", {}),
  T("frida_detach", "Detach from the target WITHOUT killing the game and close the elevated helper. Captures/misses stay queryable. Required before starting a different target.", {}),
  T("list_modules", "List loaded modules of the attached process.", {}),
  T("load_hook",
    "Load a capture hook script (replaces the previous capture hook, keeps any injected translations running). auto picks by engine detection. unity = UI text setters (Text, TMP_Text, TextMesh, TextElement, GUIContent) for IL2CPP and Mono; lua = Lua C API. unity_mono (mono_string_new only), unreal, godot, generic are fallbacks.",
    { target: { type: "string", enum: HOOK_TARGETS } }, ["target"]),
  T("hook_exports", "Capture hook for arbitrary exported functions: logs the string argument at index `arg`.",
    { names: { type: "string", description: "Comma-separated export names, e.g. 'lua_tolstring,lua_tostring'" },
      arg: { type: "number", description: "Which argument index holds the string (default 1)" },
      enc: { type: "string", enum: ["ansi", "utf16"], description: "String encoding (default ansi: read as UTF-8, fine for ASCII; accented code-page text will be garbled; use utf16 for *W functions)" } }, ["names"]),

  // ---- captured text ----
  T("get_captures",
    "Show the last N captured strings. The human must play the game (menus, dialogue, items) for strings to appear. source=untranslated lists strings seen while translations are injected that have no translation yet.",
    { limit: { type: "number", description: "How many to show (default 50)" },
      source: { type: "string", enum: ["captures", "untranslated"], description: "default captures" } }),
  T("search_captures", "Search captured strings by regex or substring.", { pattern: { type: "string" } }, ["pattern"]),
  T("dump_captures", "Export raw captures as TSV (fn<TAB>text). For translation work prefer export_translations.",
    { out_file: { type: "string", description: "Output path (absolute, or relative to the na-hook work dir; never inside the game folder)" } }, ["out_file"]),

  // ---- translation files ----
  T("export_translations",
    "Create/extend the translation file. format=json (default for .json): merges NEW strings from source into out_file and keeps every existing value, so it is safe to call repeatedly. csv/po: for translators/spreadsheets. proxy_tsv: the table format of the native runtime (needs source=<translations.json>). source may also be the native runtime's untranslated.txt. Entries look like {key, value:'', tags, source_fn}; fill `value`, keep every tag/placeholder from `key`.",
    { out_file: { type: "string", description: "e.g. translations.json (relative to the na-hook work dir ~/.na-hook/games/<game>, or absolute outside the game folder)" },
      source: { type: "string", description: "captures (default) | untranslated | path to a translations.json" },
      format: { type: "string", enum: ["json", "csv", "po", "proxy_tsv"], description: "default: from file extension (.json/.csv/.po/.tsv)" },
      language: { type: "string", description: "Target language code stored in metadata, e.g. vi" } }, ["out_file"]),
  T("validate_translations",
    "Validate a translations.json: placeholder mismatches ({0}, %s ...) are ERRORS (they can crash the game), markup tags/newlines and length blow-ups are warnings; also reports progress. Run after every translation batch and before translate_inject.",
    { translation_file: { type: "string" } }, ["translation_file"]),
  T("translation_machine",
    "Project only. Preview offline English to Vietnamese drafts from Hy-MT, run by a local server on this machine (Ollama, LM Studio or llama.cpp), for untranslated entries. Run check:true first; if no server is found, ask the user, then mt_setup. Set all=true to scan all matching entries, with limit as page size (default 50 here) and only samples in the summary; over MCP it stops after about 90 s with stopped_for_time:true and next_offset: call again with offset=next_offset until next_offset is null. Otherwise limit caps a single batch. Set save=true to write valid drafts without approving them. Review skipped, errors and write.conflicts even after a partial save. Use translation_batch only=machine_drafts for AI editing.",
    { all: { type: "boolean", default: false }, save: { type: "boolean", default: false }, limit: { type: "integer", minimum: 1, maximum: 500, description: "Default 50, or 500 per page with all=true" },
      offset: { type: "integer", minimum: 0 }, source: { type: "string" }, query: { type: "string" },
      check: { type: "boolean", description: "Only test the Hy-MT server: translate 3 samples, report speed and advice, write nothing. Use alone." } }),
  T("mt_setup",
    "Install the offline Hy-MT translator used by translation_machine: Ollama via winget and the model (about 1.4 GB). Call without confirm to see the plan (state ready|setup|manual, exact commands) and the status of any setup job. ASK THE USER FIRST, naming what will be installed and downloaded; only then call confirm:true. The job runs in the background: call mt_setup {} again to follow it (job.state running|done|failed, job.log_tail), then translation_machine {check:true}.",
    { confirm: { type: "boolean", default: false, description: "Start the install. Only after the user agreed." },
      model: { type: "string", description: "Ollama or hf.co model name. Default hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M" } }),
  T("translation_batch",
    "Get the next batch of entries to translate as JSON: index, key, current value, required tags, source_fn, context (previous/next string), matching glossary terms and hints. Project batches include guide: the project's translation-guide.md (characters, address pairs, style); follow it and update it with translation_guide. Use with translation_apply; works even when your client cannot write files.",
    { translation_file: { type: "string" },
      limit: { type: "number", description: "Entries per batch (default 50, max 500)" },
      offset: { type: "number", description: "Skip this many matching entries (default 0)" },
      only: { type: "string", enum: ["untranslated", "flagged", "needs_review", "unreviewed", "machine_drafts", "changes_requested", "approved", "all", "update_delta"],
        description: "machine_drafts = unreviewed machine drafts (project only) | update_delta = source changes from latest applied project update | untranslated (default) | flagged = validation errors/warnings, or the source changed / disappeared | needs_review = source text changed since it was translated (value reset; see previous_translation) | unreviewed = translated, no human decision yet | changes_requested = a reviewer asked for changes (read review.note, fix, resend) | approved | all" },
      query: { type: "string", description: "Case-insensitive substring filter over key and value" },
      source: { type: "string" }, locator: { type: "string", description: "Exact source_ref.locator, or a prefix ending in * for a whole scene or table part (project only), e.g. Locale_MainScenario:d_main_30_01_s_*" }, id: { type: "string" }, cursor: { type: "string" } }),
  T("translation_apply",
    "Write translations into translations.json: entries [{key (or index), value}] (project mode: [{id, value}] + the batch revision). Each entry is validated; entries breaking placeholders are REJECTED (not written) and reported so you can resend them. Optional glossary [{term, translation, note}] is merged and then checked on every entry (warnings). Changing a value clears its earlier review decision. Review decisions (approve / request changes) belong to the human: translation_editor or translation_review_export + translation_import.",
    { translation_file: { type: "string" }, revision: { type: "integer" },
      entries: { type: "array", items: { type: "object", properties: { id: { type: "string" }, key: { type: "string" }, index: { type: "number" }, value: { type: "string" }, expected_value: { type: "string" }, expected_source_text_hash: { type: "string" } }, required: ["value"] } },
      glossary: { type: "array", items: { type: "object", properties: { term: { type: "string" }, translation: { type: "string" }, note: { type: "string" } }, required: ["term", "translation"] } } }),
  T("translation_guide",
    "Project only. Read the project's translation-guide.md (characters with gender and role, address pairs: who calls whom what and what they call themselves, style, characters waiting for the user's answer), or replace it. Without content: returns {path, exists, content, hash}; a missing guide returns the template with hash null. With content: replaces the whole file; expected_hash must be the hash from your last read (omit it when the guide did not exist), otherwise GUIDE_CONFLICT with the current guide: merge your edits into it and retry. Limit 12 KiB. Every project translation_batch includes this guide.",
    { content: { type: "string", description: "Full new Markdown content (omit to read)" },
      expected_hash: { type: "string", description: "hash from the last read; omit when the guide did not exist" } }),
  T("translation_editor",
    "Project mode: start (or reuse) the local review editor and return its URL (http://127.0.0.1:<port>/, this machine only). Give the URL to the HUMAN: they can filter (untranslated, waiting for review, changes requested...), search, edit, and Approve / Request changes with a note. Their decisions are saved in the project translations; patch_build / release_package leave out 'changes requested' rows (and everything unapproved with require_approved). stop:true closes it. The editor stops when the MCP server exits.",
    { stop: { type: "boolean", description: "Close the running editor" } }),
  T("translation_review_export",
    "Write ONE standalone .html file (editor UI + entries embedded, no server, works offline) for a reviewer who does not run na-hook. They open it in a browser, edit / approve / request changes, press 'Tải file kết quả' and send back a .json; import it with translation_import. Default output: <work dir>/review/na-hook-review-<date>.html.",
    { out_file: { type: "string", description: "Output .html (relative to the work dir / project)" },
      only: { type: "string", enum: ["all", "untranslated", "unreviewed", "changes_requested", "approved", "needs_review", "flagged"], description: "Which entries to include (default all)" },
      query: { type: "string", description: "Only entries whose key or value contains this text" },
      source: { type: "string", description: "Only entries from this game-relative source" },
      translation_file: { type: "string", description: "Outside a project: the translations.json to review" } }),
  T("translation_import",
    "Import human work back: a review result .json (from translation_review_export), or a CSV / PO file filled in by a translator (export_translations format=csv|po source=<translation file>; columns key,value[,id,review,note]; msgctxt = id in PO). Values are validated like translation_apply; empty values never clear a translation; fuzzy PO entries are skipped; rows whose source text changed since export come back as conflicts. Report rejected / conflicts to the user.",
    { file: { type: "string", description: "The .json / .csv / .po file (absolute, or relative to the work dir)" },
      translation_file: { type: "string", description: "Outside a project: the translations.json to update" } }, ["file"]),
  T("project_import_captures",
    "Project mode: add strings seen at runtime to the project translations (with ids, so they can be reviewed and shipped in the proxy release). source: captures (default) = everything the capture hook logged, untranslated = shown while injecting but missing a translation, or a path to the native runtime's untranslated.txt. Texts already in the project are skipped. Same as export_translations out_file=translations.json in project mode.",
    { source: { type: "string", description: "captures (default) | untranslated | path to untranslated.txt" } }),
  T("translate_get_info", "Alias of validate_translations (kept for compatibility).",
    { translation_file: { type: "string" } }, ["translation_file"]),
  T("translate_inject",
    "Validate then inject translations into the attached game (Frida, in memory). Can be called again after editing the file to reload. Capture hooks keep running; untranslated strings are collected (get_captures source=untranslated). Rows with broken placeholders or marked 'changes requested' / needs_review / source_missing are left out (the game keeps the original text) and listed; the output also says how to undo. Injection working does not show every screen renders correctly.",
    { translation_file: { type: "string", description: "Path to translations.json (absolute or relative to the na-hook work dir)" },
      encoding: { type: "string", enum: ["utf8", "utf16"], description: "Kept for compatibility; each hooked API already uses its own encoding" },
      font: { type: "string", description: "Opt-in Vietnamese font override: OS font name (e.g. \"Segoe UI\"). Omit = off." },
      font_tmp: { type: "boolean", description: "With font: apply to TextMeshPro assets temporarily (default true)" } }, ["translation_file"]),
  T("translate_list_hooks", "List the capture hook scripts available for load_hook.", {}),

  T("font_check",
    "Check fonts for the 134 Vietnamese letters: loose .ttf/.otf/.ttc files AND fonts packed in Unity assets (embedded TTFs, TextMeshPro font assets; needs Python + UnityPy). Dynamic OS fonts and bitmap fonts are reported as cannot-verify-offline. Missing glyphs = text shows boxes in game. If a font lacks glyphs, the `font` option of translate_inject (CLI --font) overrides it at runtime. Run before injecting; report problems and the advice to the user.",
    { dir: { type: "string", description: "Folder to scan (default game dir)" }, refresh: { type: "boolean", description: "Rescan packed fonts instead of using the cached result" } }),

  T("unity_extract",
    "Unity: read text straight from the asset files with UnityPy (TextAsset JSON/CSV/TSV/lines, MonoBehaviour fields when type trees exist) and merge it into translations.json, so the AI can translate BEFORE anyone plays. In a project, patch_build / release_prepare write the translations into copies of those asset files; runtime hooks (load_hook unity / translate_inject / native_build) can apply them too. Needs Python 3 + pip install UnityPy TypeTreeGeneratorAPI.",
    { path: { type: "string", description: "Game dir, *_Data dir or one asset file (default: game dir)" }, translation_file: { type: "string" } }),

  // ---- Unreal Engine (UE4 / UE5) ----
  T("unreal_extract",
    "Unreal: unpack every Content/Localization .locres from the game's .pak files into the na-hook work dir (needs repak: https://github.com/trumank/repak). Reports the cultures found. Encrypted paks need aes_key.",
    { aes_key: { type: "string", description: "Game AES-256 key (hex 0x... or base64) if the paks are encrypted" } }),
  T("unreal_import",
    "Unreal: add the texts of one culture's .locres (usually the game's current language, e.g. en) to translations.json (merge). Then translate with translation_batch / translation_apply.",
    { culture: { type: "string", description: "Source culture folder, default en" }, translation_file: { type: "string", description: "default translations.json (work dir)" } }),
  T("unreal_build",
    "Unreal: write translated copies of that culture's .locres and pack them into zz_na-hook_P.pak in the work dir (exact + template matches). The game keeps its language setting; the patch overrides that culture's text.",
    { culture: { type: "string", description: "Culture to override, default en" }, translation_file: { type: "string" } }),
  T("unreal_mount",
    "Unreal: make the engine see the patch pak inside its Paks folder (RAM only, nothing copied). Must run after frida_spawn and BEFORE frida_resume, because paks are mounted at startup.",
    { pak: { type: "string", description: "Patch pak (default: work dir unreal/zz_na-hook_P.pak)" } }),

  // ---- native runtime: play without Frida, nothing added to the game folder ----
  T("native_build",
    "Generate (or refresh) the native runtime project in the work dir: nahook_launch.exe starts the game suspended and loads nahook_rt.dll (MinHook) from the work dir, so the user can play translated without Frida and without any file in the game folder. Covers Unity UI text (IL2CPP/Mono), Lua, and the Unreal patch pak (virtual mount). The human runs build.bat once (Visual Studio C++ or MinGW-w64), then play.bat. Call again after translation changes to refresh the translation table. Rows left out (same rule as patch_build) are returned in left_out; rollback says how to undo.",
    { exe: { type: "string", description: "Game exe (default: detected main exe)" },
      translation_file: { type: "string", description: "default translations.json (work dir)" } }),

  // ---- release: one installer .exe for players (project mode) ----
  T("patch_preflight", "Check offline patch paths and original hashes. Provide observations from a game-copy test to mark this exact patch and build verified.", {
    proxy: { type: "string" },
    observed: { type: "object", properties: { dialogue: {type:"string"}, menus: {type:"string"}, vietnamese_glyphs: {type:"string"}, uninstall: {type:"string"} } },
  }),
  T("patch_build",
    "Rebuild <project>/release/patch from reviewed project translations: RPG Maker translated data JSON (+ font swap), Ren'Py game/zz_na_hook_vi.rpy (+ font map), Unreal ~mods/zz_na-hook_P.pak, Unity copies of the asset files with TextAsset / MonoBehaviour text replaced (needs UnityPy; ids and technical fields are kept, see unmatched_reasons and skipped_files; fonts are not changed). Files placed by hand in release/patch-extra are added. Reports stale rows (source changed), long RPG Maker messages and game fonts lacking Vietnamese letters. A row with broken placeholders/tags is left out (the game keeps its original text) instead of failing the build. by_source lists, per source file, the row ids held back and why (invalid, stale, unmatched, changes_requested, needs_review, source_missing, not_approved): fetch them with translation_batch {id}, fix, rebuild (see next). rollback says how to undo. A successful build does not show the text renders in game.",
    { font: { type: "string", description: "Project-relative .ttf/.otf/.woff font with Vietnamese letters to bundle (checked: all 134 letters required)" },
      require_approved: { type: "boolean", description: "Only ship rows a human approved (default false: every translation except 'changes requested' ones)" } }),
  T("proxy_template",
    "Create <project>/adapter: the na-hook runtime as a proxy DLL (version.dll by default, or the first of winmm/winhttp/dinput8/... the game imports) that forwards every export to the real System32 DLL. For engines translated at runtime (Unity UI text, Lua) in an installer release. Next: proxy_build.",
    { dll: { type: "string", description: "DLL name to proxy, e.g. version, winmm, winhttp, dinput8 (KnownDLLs refused)" } }),
  T("proxy_build",
    "Compile an adapter from a project recipe (adapter/recipe.json from proxy_template). Native adapters need Visual Studio C++ (found through vswhere); managed ones use the .NET Framework csc.exe.",
    { recipe: { type: "string", description: "Project-relative recipe JSON" } }, ["recipe"]),
  T("proxy_evidence",
    "Record that the HUMAN tested the built DLL in a copy of the game and saw translated text. Only call after the user confirms what they saw; never invent it.",
    { file: { type: "string", description: "Project-relative DLL" }, observed: { type: "string", description: "Translated text the user saw in game" } }, ["file", "observed"]),
  T("proxy_verify",
    "Check the DLL against its compatibility evidence and the current game fingerprint, and select it for packaging.",
    { file: { type: "string", description: "Project-relative DLL" } }, ["file"]),
  T("release_prepare",
    "Offline file-patch workflow after translation: rebuild the patch, run preflight and optionally produce a Windows installer with package_installer:true. Returns build (with by_source, next and rollback, as patch_build), preflight and installer_path (when generated). Use the installer on a game copy, then report actual observations via patch_preflight. The tool stages files in the project.",
    { font: { type: "string", description: "Project-relative font file" },
      icon: { type: "string", description: "Project-relative .ico when the game exe has no icon" },
      require_approved: { type: "boolean", description: "Only include rows a human approved" },
      package_installer: { type: "boolean", description: "Create the Windows installer if preflight has no packaging blockers (default false)" } }),
  T("release_package",
    "Build the player installer: release/na-hook-<id>.exe with the game's icon, a folder picker and 'Cài đặt Việt hóa' / 'Gỡ cài đặt' buttons. Ships release/patch files (replaced game files are backed up and restored on uninstall) and, with proxy, the verified DLL + translation table (rows with broken placeholders are left out and listed in invalid). Returns rollback: how to undo. In a NIKKE project it packs the translated tables instead (no arguments). Windows only.",
    { proxy: { type: "string", description: "Project-relative verified DLL (omit for a patch-only release)" },
      icon: { type: "string", description: "Project-relative .ico when the game exe has no icon" },
      require_approved: { type: "boolean", description: "Proxy table: only rows a human approved (default false)" } }),
  T("subs_export",
    "Project mode: export the translations as a subtitle file for ScreenTrans (a screen OCR translator that draws the Vietnamese text over the game). For games that cannot be patched, or to preview a translation; the game folder is not touched. Markup and control codes are removed, placeholders kept. Writes release/<game title>.screentrans.json by default. Returns the file, entry count, held rows by reason, several_translations (one English text with different translations: one was chosen), paragraph_mismatch and warnings. When the game version is unknown, ask the user for it and export again with game_version.",
    { out_file: { type: "string", description: "Project-relative .json file (default: release/<game title>.screentrans.json)" },
      approved_only: { type: "boolean", description: "Only rows a human approved (default false)" },
      title: { type: "string", description: "Game name shown in ScreenTrans (default: read from the game)" },
      game_version: { type: "string", description: "Game version the translation matches (default: read from the game when certain)" } }),
  T("site_build",
    "Project mode: create or update <project>/website, a static Vietnamese page for players: progress per part of the game, download, how to install, questions. Nothing is sent anywhere. The first build fills in the text and uses a cover and icon found in the game. Afterwards edit website/config.js for this game (JSON: name, intro, colour, warnings, install steps, questions; it is never overwritten) and call again. website.groups.json in the project regroups the progress. Template files the user changed are kept and listed in kept. Returns index (open it to look), slots (places for pictures), images, notes.",
    { adopt: { type: "boolean", description: "Take over a website folder na-hook did not make: backed up to website-backup-<date>/ first. Ask the user" },
      images: { type: "object", additionalProperties: { type: "string" }, description: "Place -> project-relative picture, for example {\"bia\":\"website-images/title.png\"}. Places: bia (cover), canh-bao (warning), bieu-tuong (icon) or a progress section id" } }),
  T("site_images",
    "Project mode: look for a cover and an icon in the game's files and copy the candidates to <project>/website-images. The game is only read and pictures it encrypts are left alone. Look at them, then choose with site_build images.",
    {}),
  T("site_publish",
    "Project mode: put the website on GitHub Pages and the newest installer from release/ on GitHub Releases, with the git and gh already signed in on this computer. Without confirm nothing is sent: it rebuilds the page and returns a preview and a code. ALWAYS show the whole preview to the user and wait for a clear yes; never pass confirm on your own. Then call again with the same options and confirm. The code stops working when anything changed. Uploading a large installer can take many minutes: if the call times out, run it again, finished steps are skipped.",
    { confirm: { type: "string", description: "Code from the preview the user agreed to" },
      repo: { type: "string", description: "Repository name (default: the one used before, else <game>-viet-hoa)" },
      version: { type: "string", description: "Version of the translation, like 0.2.0 (default: next after the last release)" },
      installer: { type: "string", description: "Project-relative .exe (default: newest in release/ that is not a test build)" },
      no_installer: { type: "boolean", description: "Only the website" },
      use_existing: { type: "boolean", description: "Allow a repository this project did not publish. Ask the user" } }),
  T("site_unpublish",
    "Project mode: take the published website and installers down: turn off GitHub Pages and make the repository private. Nothing is deleted. Without confirm it only returns a preview and a code: show it to the user and wait for a clear yes.",
    { confirm: { type: "string", description: "Code from the preview the user agreed to" } }),
  T("nikke_extract",
    "NIKKE PC (project mode): read the downloaded English locale tables from the installed cache into <project>/story/locale.sqlite3 (needs Python 3.11+ with PyCryptodome). Refuses while the game still has a Vietnamese patch from na-hook. Returns coverage, the catalog hash and vietnamese_tables (tables whose English column looks Vietnamese; import refuses them). Next: nikke_import.",
    {}),
  T("nikke_import",
    "NIKKE PC: merge downloaded locale tables from story/locale.sqlite3 into the project translations (default: every table). Unchanged rows keep their translation, changed rows become needs_review, new rows are untranslated, rows gone from the game become source_missing. Refuses a locale.sqlite3 extracted from a patched catalog; warns when the game changed since extraction.",
    { tables: { type: "array", items: { type: "string" }, description: "Locale_* table names (default: all)" } }),
  T("nikke_apply",
    "NIKKE PC: CHECK by default (nothing written): builds a translated copy of every selected table in a temporary folder and reports per table status, verified rows, changes and held row ids (invalid tokens, stale source, needs_review, changes_requested, source_missing, untranslated; fetch them with translation_batch {id}). apply:true installs the copies behind a sqlite3.dll proxy; the game's signed files stay untouched. Only when the user asks, with NIKKE and its launcher closed, and after the user accepted the account risk you explained (accept_ban_risk:true): the game has anti-cheat. Applying again replaces the tables, no restore needed. A failed table is left out, the others apply. Also returns proxy (installed, tables, last_run: tables the game opened at its last start), catalog_patched (patch of na-hook 0.11.19 or older: nikke_restore first), last_apply (in_progress / error / result) and rollback. in_game_verified means the game opened a translated table; the user still checks how the text looks.",
    { tables: { type: "array", items: { type: "string" }, description: "Locale_* table names (default: every imported table)" },
      apply: { type: "boolean", description: "Install (default false = check only)" },
      accept_ban_risk: { type: "boolean", description: "Required with apply:true: the user knows the account may be banned" } }),
  T("nikke_restore",
    "NIKKE PC: remove the translation (close NIKKE and its launcher first): puts the game's own sqlite3.dll back and deletes the translated tables. Also undoes a catalog patch of na-hook 0.11.19 or older, one per call, newest first.",
    {}),
  T("proxy_import",
    "Project only. Continue from a Vietnamese patch already installed as a DLL proxy or plugin. Without file: list translation files in the game folder (na-hook-translations.tsv, untranslated.txt, XUnity.AutoTranslator key=value, TSV/CSV/JSON next to a DLL or in a Translation folder) with format, pair count, samples and vietnamese_side (key means pass swap:true). With file: PREVIEW by default (nothing written); apply:true fills untranslated rows with the same source text, adds texts the project lacks as runtime rows, and reports conflicts (existing different translations are never overwritten), rejected (broken placeholders) and held (source_missing). untranslated.txt adds its texts as untranslated rows. Imported rows stay unreviewed: the human approves. Translations embedded inside a DLL cannot be read. Never writes into the game folder.",
    { file: { type: "string", description: "Path relative to the game folder, from the candidate list" },
      format: { type: "string", enum: ["nahook_tsv", "nahook_untranslated", "xunity", "tsv", "csv", "json"], description: "Force the format when detection fails" },
      swap: { type: "boolean", description: "The file has Vietnamese on the left: swap the columns" },
      apply: { type: "boolean", description: "Write into the project (default false = preview)" } }),
  T("project_import_from",
    "Project only. Upgrade from an older na-hook or move work between projects: bring everything an OLD project holds into the current one. Copies translations and review decisions (matched by row id, then by source text), glossary terms, translation-guide.md and NIKKE backups (story/nikke-backups, the only way to undo a patch installed from the old project). Never overwrites a different translation (conflicts), never approves a row the old project did not approve, never writes to the old project. Rows whose source text changed become needs_review with previous_translation. PREVIEW by default; apply:true writes. Returns old_project_deletable and keep_reasons: tell the user the old folder can be deleted only when it is true. Then run project_extract (NIKKE: nikke_extract, nikke_import) to reconcile with the game.",
    { from: { type: "string", description: "The old project folder (with na-hook.project.json) or its translations .json" },
      apply: { type: "boolean", description: "Write into the current project (default false = preview)" } }, ["from"]),
];

async function handleTool(app, name, args){
  args = args || {};
  const fs = require("fs");
  const need = (k) => { if (args[k] == null || args[k] === "") throw new Error("missing required argument: " + k); return args[k]; };
  const remote = await require("../remote/mcp").remoteTool(app, name, args);
  if (remote) return remote;
  switch(name){
    case "project_list": {
      const projects = require("../core/project-registry").describeProjects();
      const elsewhere = require("../remote/mcp").remoteProjects();
      return { ok: true, data: { current: app.remote ? app.remote.dir : app.project ? app.project.root : null, projects, ...(elsewhere.length ? { on_other_computers: elsewhere } : {}),
        next: projects.length || elsewhere.length ? "Continue a listed game with project_init {project_dir}, then read its AGENTS.md and go on with translation_batch. Ask the user only when several match or none does."
          : "No project yet: ask the user for the game folder, then project_init {game_dir}." } };
    }
    case "project_init": {
      const result = await captureText(() => app.projectInit({ game: args.game_dir, dir: args.project_dir, exe: args.exe }));
      return result.ok ? { ok: true, data: result.value } : result;
    }
    case "project_status": return { ok: true, data: await app.projectStatus() };
    case "project_update": return { ok: true, data: require("../core/project-update").updateProject(app.requireProject(), args) };
    case "project_refresh": return { ok: true, data: await app.projectRefresh({ sources: args.sources }) };
    case "game_profile": {
      const result = await captureText(() => app.cmd_profile({ dir: args.dir, exe: args.exe }));
      if (result.ok) result.data = result.value;
      return result;
    }
    case "project_extract": {
      const result = await captureText(() => app.projectExtract({ source: args.source, aesKey: args.aes_key, culture: args.culture, projectExtractor: args.project_extractor }));
      return result.ok ? { ok: true, data: result.value } : result;
    }
    case "patch_preflight": return { ok: true, data: require("../release/package-release").patchPreflight(app.requireProject(), { proxy: args.proxy, observed: args.observed }) };
    case "patch_build": return { ok: true, data: await app.patchBuild({ font: args.font, requireApproved: args.require_approved === true }) };
    case "translation_editor": {
      const { startEditor } = require("../editor/server");
      if (args.stop) {
        const running = app.editor;
        app.editor = null;
        if (running) await running.close();
        return { ok: true, data: { stopped: Boolean(running) } };
      }
      const project = app.requireProject();
      if (app.editor && app.editor.project_root !== project.root) { await app.editor.close(); app.editor = null; }
      app.editor ||= await startEditor(project);
      return { ok: true, data: { url: app.editor.url, project_root: project.root,
        next: "Give this URL to the user to open in a browser on this machine. Afterwards: translation_batch only=changes_requested to fix what the reviewer flagged." } };
    }
    case "translation_review_export": {
      const result = await captureText(() => app.exportReview({ out: args.out_file, only: args.only || "all", query: args.query, source: args.source,
        translationFile: args.translation_file || (app.project ? undefined : need("translation_file")) }));
      return result.ok ? { ok: true, data: result.value } : result;
    }
    case "translation_import": {
      const result = await captureText(() => app.importTranslations({ file: need("file"),
        translationFile: args.translation_file || (app.project ? undefined : need("translation_file")) }));
      return result.ok ? { ok: true, data: result.value } : result;
    }
    case "project_import_captures": {
      const result = await captureText(() => app.importCaptures({ from: args.source || "captures" }));
      return result.ok ? { ok: true, data: result.value } : result;
    }
    case "proxy_template": return { ok: true, data: require("../release/proxy-template").createProxyTemplate(app.requireProject(), { dll: args.dll }) };
    case "proxy_build": return { ok: true, data: await require("../runtime/native-gen").buildProxy(app.requireProject(), need("recipe")) };
    case "proxy_evidence": return { ok: true, data: require("../release/proxy-template").writeEvidence(app.requireProject(), need("file"), need("observed")) };
    case "proxy_verify": return { ok: true, data: require("../release/release").verifyProxy(app.requireProject(), need("file")) };
    case "release_prepare": {
      const project = app.requireProject();
      const { patchPreflight, packageRelease } = require("../release/package-release");
      const requireApproved = args.require_approved === true;
      const build = await app.patchBuild({ font: args.font, requireApproved });
      const preflight = patchPreflight(project);
      if (preflight.packaging_blockers.length) {
        return { ok: true, data: { status: "blocked", build, preflight } };
      }
      if (args.package_installer !== true) {
        return { ok: true, data: { status: "ready", build, preflight } };
      }
      const installer = packageRelease(project, null, { icon: args.icon, requireApproved });
      return { ok: true, data: {
        status: "packaged", build, preflight, installer_path: installer.installer_path,
        release_id: installer.release_id, summary: installer.summary, rollback: installer.rollback,
        next: "Install on a game copy, check dialogue, menus, Vietnamese glyphs and uninstall, then record observations with patch_preflight.",
      } };
    }
    case "release_package": {
      const { packageRelease } = require("../release/package-release");
      const nikke = require("../games/nikke/nikke");
      if (!args.proxy && nikke.isNikke(app.requireProject())) {
        if (args.require_approved === true || args.icon) throw new Error("require_approved and icon are not supported for NIKKE");
        return { ok: true, data: await nikke.packageGame(app.requireProject()) };
      }
      const result = packageRelease(app.requireProject(), args.proxy || null, { icon: args.icon || undefined, requireApproved: args.require_approved === true });
      return { ok: true, data: { installer_path: result.installer_path, release_id: result.release_id, summary: result.summary, files: result.manifest.files.length,
        ...(result.invalid ? { invalid: result.invalid } : {}), rollback: result.rollback } };
    }
    case "subs_export": {
      const project = app.requireProject();
      return { ok: true, data: require("../release/subs-export").exportSubs(project, {
        out: args.out_file ? require("../core/project").resolveWithin(project.root, args.out_file) : undefined,
        approvedOnly: args.approved_only === true, title: args.title, gameVersion: args.game_version,
      }) };
    }
    case "site_build": return { ok: true, data: require("../site/build").buildSite(app.requireProject(), { adopt: args.adopt === true, images: args.images || {} }) };
    case "site_images": return { ok: true, data: require("../site/images").findImages(app.requireProject()) };
    case "site_publish": {
      const { planPublish, publish } = require("../site/publish");
      const options = { repo: args.repo, version: args.version, installer: args.installer, noInstaller: args.no_installer === true, useExisting: args.use_existing === true };
      if (args.confirm) return { ok: true, data: await publish(app.requireProject(), { ...options, confirm: args.confirm }) };
      const { code, preview, index, notes, nothing_to_do, repo, url } = await planPublish(app.requireProject(), options);
      return { ok: true, data: { published: false, code, preview, index, notes, nothing_to_do, repo, url, next: nothing_to_do ? "Nothing to publish." : "Show the preview to the user. Only after their clear yes call site_publish with the same options and confirm." } };
    }
    case "site_unpublish": {
      const { planUnpublish, unpublish } = require("../site/publish");
      if (args.confirm) return { ok: true, data: await unpublish(app.requireProject(), { confirm: args.confirm }) };
      const { code, preview, nothing_to_do, repo } = await planUnpublish(app.requireProject());
      return { ok: true, data: { down: false, code, preview, nothing_to_do, repo } };
    }
    case "nikke_extract": return { ok: true, data: await require("../games/nikke/nikke").extractLocale(app.requireProject()) };
    case "nikke_import":  return { ok: true, data: require("../games/nikke/nikke").importTables(app.requireProject(), { tables: args.tables }) };
    case "nikke_apply":   return { ok: true, data: await require("../games/nikke/nikke").applyTables(app.requireProject(), { tables: args.tables, apply: args.apply === true, acceptRisk: args.accept_ban_risk === true }) };
    case "nikke_restore": return { ok: true, data: await require("../games/nikke/nikke").restoreGame(app.requireProject()) };
    case "project_import_from": return { ok: true, data: require("../core/project-import").importFromProject(app.requireProject(), need("from"), { apply: args.apply === true }) };
    case "proxy_import":  return { ok: true, data: require("../translation/proxy-import").proxyImport(app.requireProject(), { file: args.file, format: args.format, swap: args.swap === true, apply: args.apply === true }) };
    case "scan":         return captureText(() => app.cmd_scan(args.dir ? app._resolve(args.dir) : ""));
    case "list_files":   return captureText(() => app.cmd_files(args.subdir || ""));
    case "pe_info":      return { ok: true, data: await app.peDetails(need("file")) };
    case "extract_strings":
      return captureText(() => {
        const p = app._resolve(need("file"));
        if (!fs.existsSync(p)) throw new Error("no file: " + p);
        const pe = require("../core/pe");
        const minlen = Number(args.minlen) > 0 ? Number(args.minlen) : 4;
        const strs = pe.fileStrings(p, minlen);
        console.log(strs.length + " strings in " + path.basename(p) + " (minlen=" + minlen + ")");
        for (const s of strs.slice(0, 500)) console.log("  " + s.slice(0, 160));
        if (strs.length > 500) console.log("  ... (" + (strs.length - 500) + " more)");
      });
    case "game_inventory": return {
      ok: true,
      data: await app.gameInventory({
        dir: args.dir, refresh: args.refresh, offset: args.offset, limit: args.limit,
        kind: args.kind, extension: args.extension, name_contains: args.name_contains,
        min_size: args.min_size, sort: args.sort,
      }),
    };
    case "frida_attach": {
      const target = q(need("target"));
      const result = await captureText(() => app.attachTarget(target, { elevated: args.elevated === true }));
      if (result.ok) result.data = { operation: "attach", target, pid: result.value };
      return result;
    }
    case "frida_spawn": {
      const exe = app._resolve(need("exe"));
      const result = await captureText(async () => {
        if (!fs.existsSync(exe)) throw new Error("no file: " + exe);
        const pid = await app.spawnGame(exe, args.args || [], { elevated: args.elevated === true });
        console.log("next: load_hook (or hook_exports), then frida_resume");
        return pid;
      });
      if (result.ok) result.data = { operation: "spawn", target: exe, pid: result.value };
      return result;
    }
    case "frida_resume": return captureText(() => app.cmd_resume());
    case "frida_stop":   return captureText(() => app.cmd_stop());
    case "frida_detach": return captureText(() => app.cmd_detach());
    case "list_modules": return captureText(() => app.cmd_modules());
    case "load_hook":    return captureText(() => app.cmd_hook(q(need("target"))));
    case "hook_exports": return captureText(() => app.cmd_hook_exports(
      [String(need("names")).replace(/\s+/g, ""), args.arg != null ? "--arg " + args.arg : "", args.enc ? "--enc " + args.enc : ""]
        .filter(Boolean).join(" ")));
    case "get_captures": return captureText(() => (args.source === "untranslated")
      ? app.cmd_untranslated(args.limit ? String(args.limit) : "")
      : app.cmd_log(args.limit ? String(args.limit) : ""));
    case "search_captures": return captureText(() => app.cmd_search(q(need("pattern"))));
    case "dump_captures":  return captureText(() => app.cmd_dump(need("out_file")));
    case "export_translations": return captureText(() => {
      const src = args.source || "captures";
      return app.exportTranslations({ out: need("out_file"),
        from: src,
        format: args.format || null, lang: args.language || "" });
    });
    case "validate_translations":
    case "translate_get_info": return captureText(() => app.cmd_validate(app._work(need("translation_file"))));
    case "translation_machine": {
      if (args.check !== undefined) {
        if (typeof args.check !== "boolean") throw new Error("check must be boolean");
        if (Object.keys(args).length > 1) throw new Error("check cannot be combined with other options");
        if (args.check) {
          const data = await require("../translation/machine-translation").check();
          return { data, ok: data.ok };
        }
        delete args.check;
      }
      for (const key of Object.keys(args)) {
        if (!["save","all","limit","offset","source","query"].includes(key)) throw new Error("Unsupported translation_machine option: " + key);
      }
      if (args.save !== undefined && typeof args.save !== "boolean") throw new Error("save must be boolean");
      const { machine, hasFailures } = require("../translation/machine-translation");
      // An MCP call must return before the client's timeout: all=true pages for about 90 s, then hands back next_offset.
      const budget = args.all ? { budgetMs: 90000 } : {};
      const data = await machine(app.requireProject(), args.all && args.limit === undefined ? { ...args, limit: 50 } : args, undefined, budget);
      return { data, ok: !hasFailures(data) };
    }
    case "mt_setup": {
      for (const key of Object.keys(args)) if (!["confirm", "model"].includes(key)) throw new Error("Unsupported mt_setup option: " + key);
      if (args.confirm !== undefined && typeof args.confirm !== "boolean") throw new Error("confirm must be boolean");
      const setup = require("../translation/mt-setup");
      const model = args.model ?? setup.DEFAULT_MODEL;
      const job = setup.readStatus();
      const follow = "Call mt_setup {} to follow the job; when job.state is done, run translation_machine {check:true}.";
      if (args.confirm && job?.state === "running") return { ok: true, data: { started: false, job, next: follow } };
      const plan = await setup.planSetup({ model });
      if (!args.confirm || plan.state !== "setup") {
        return { ok: true, data: { ...(args.confirm ? { started: false } : {}), plan, job,
          next: plan.state === "ready" ? "Hy-MT is ready: translation_machine {check:true}." :
            plan.state === "manual" ? "Automatic install is not available here. Show the user plan.manual." :
            "Tell the user what plan.steps install and download (" + plan.download + "). Only after they agree: mt_setup {confirm:true}." } };
      }
      if (!setup.consentAllowed()) throw new Error("Installing is turned off (NA_HOOK_NO_AUTOINSTALL is set). " + plan.manual);
      const child = require("node:child_process").spawn(process.execPath,
        [path.resolve(__dirname, "../../bin/na-hook.js"), "mt", "setup", "--yes", "--job", "--model", model],
        { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", () => {});
      setup.writeStatus(undefined, { state: "running", pid: child.pid, model, step: "starting", started: new Date().toISOString() });
      child.unref();
      return { ok: true, data: { started: true, plan, job: setup.readStatus(), next: follow } };
    }
    case "translation_batch":
      if (args.only === "machine_drafts") app.requireProject();
      return captureText(() => app.translationBatch({ file: app.project ? args.translation_file : need("translation_file"),
      offset: Number(args.offset) || 0, limit: Number(args.limit) || 50, only: args.only || "untranslated", query: args.query || undefined, source: args.source, locator: args.locator, id: args.id, cursor: args.cursor }));
    case "translation_guide":
      if (args.content !== undefined && typeof args.content !== "string") throw new Error("content must be a string");
      return captureText(() => app.translationGuide({ content: args.content, expected_hash: args.expected_hash ?? null }));
    case "translation_apply": return captureText(() => {
      if (!Array.isArray(args.entries) && !Array.isArray(args.glossary)) throw new Error("give entries and/or glossary");
      if ((args.entries || []).some(entry => entry && entry.review !== undefined)) throw new Error("review decisions come from the human: use translation_editor or translation_review_export + translation_import");
      return app.translationApply({ file: app.project ? args.translation_file : need("translation_file"), entries: args.entries || [], glossary: args.glossary || null, revision: args.revision });
    });
    case "translate_inject": return captureText(() => app.injectFile(need("translation_file"), args.encoding || "utf8", args.font ? { name: args.font, tmp: args.font_tmp !== false } : null));
    case "translate_list_hooks": return captureText(() => {
      const hooks = app.fc.availableHooks();
      console.log(hooks.length + " capture hooks (load_hook): " + hooks.join(", ") + ", auto");
      console.log("translation injection: translate_inject (uses inject_text.js internally)");
    });
    case "unity_extract": return captureText(() => app.unityExtract({ source: args.path || null, file: args.translation_file || "translations.json" }));
    case "unreal_extract": return captureText(() => app.unrealExtract({ aesKey: args.aes_key || null }));
    case "unreal_import": return captureText(() => app.unrealImport({ culture: args.culture || "en", file: args.translation_file || "translations.json" }));
    case "unreal_build": return captureText(() => app.unrealBuild({ culture: args.culture || "en", file: args.translation_file || "translations.json" }));
    case "unreal_mount": return captureText(() => app.unrealMount({ pak: args.pak || null }));
    case "font_check": return captureText(() => app.cmd_fonts((args.dir ? app._resolve(args.dir) : "") + (args.refresh ? " --refresh" : "")));
    case "native_build": return captureText(() => app.nativeBuild({ exe: args.exe || null, file: args.translation_file || "translations.json" }));
    default: throw new Error("unknown tool: " + name);
  }
}

function runMcpServer(){
  const { App }=require("../cli/cli"); // lazy: both modules fully loaded by now
  let app;
  const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const respond = (id, result) => ({ jsonrpc: "2.0", id, result });
  const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  let protocolVersion = STRUCTURED_PROTOCOL;

  // Serialize tool execution: captureText swaps global console.log/error/warn per
  // call, so overlapping async tool calls would mix/lost each other's output.
  // MCP clients may batch several tools/call in one message stream; run them one at a time.
  let toolChain = Promise.resolve();
  const runTool = (name, args) => {
    const p = toolChain.then(() => {
      // A binding error is a tool failure. Keep initialization alive so the
      // client can receive both conflicting paths on the wire.
      app ||= new App(process.env.NA_HOOK_DIR || null);
      return handleTool(app, name, args);
    });
    toolChain = p.then(() => {}, () => {}); // keep the chain alive even if a call rejects
    return p;
  };

  async function onMessage(msg){
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return rpcError(null, -32600, "Invalid request");
    }
    if (msg.id == null) return;
    switch(msg.method){
      case "initialize": {
        const req = (msg.params && msg.params.protocolVersion) || "";
        protocolVersion = SUPPORTED_PROTOCOLS.includes(req) ? req : STRUCTURED_PROTOCOL;
        return respond(msg.id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: "na-hook: translate offline Windows games. When the user names a game to translate or to continue, first look for its project: project_status, and when the session has none, project_list. If the game is listed, do not ask for the game folder or for setup: open it with project_init {project_dir}, read its AGENTS.md, tell the user the progress in one line and continue translating. Ask for the folder only when no project matches. A project_dir like remote:<id> is a project of another computer: project_init returns its guide, and only translating works from here. For requested English to Vietnamese machine translation, use translation_machine (preview by default, save=true writes drafts, all=true processes all matching rows). Offline machine translation needs a Hy-MT server: translation_machine {check:true}; if none, ask the user, then mt_setup {confirm:true} and follow it with mt_setup {}. Use translation_batch only=machine_drafts for AI editing with translation_apply. Workflow: 0) project_status; if it says project required, open the existing project with project_init {project_dir}, or for a new game project_init {game_dir}: the project holds translations, reviews and the release. 1) game_profile (or game_inventory {dir?} when you need the full file map: bounded JSON + cached snapshot, page with offset/limit and filter with kind/extension/name_contains/min_size/sort; refresh=true only when files changed). 2) Get the text OFFLINE FIRST: project_extract reads the game files (RPG Maker MV/MZ data, Ren'Py .rpyc/.rpa, Unity assets/StreamingAssets JSON incl. IL2CPP games, Unreal paks with aes_key from the user, any JSON source=<relative path>); for unknown engines look for data files with game_inventory + extract_strings. Do NOT start Frida because the engine is Unity or Lua. Only when offline extraction was tried and found no text, tell the user what failed and ask before the runtime route: frida_spawn (or frida_attach) -> load_hook -> frida_resume; ask the HUMAN to play through menus/dialogue, then get_captures -> project_import_captures (outside a project: export_translations out_file=translations.json; merges, never loses values). Exception: the user explicitly asks for Frida. 3) Translate loop: translation_batch -> translate (follow the batch guide = translation-guide.md: characters and address pairs, speaker in source_context; never guess a character's gender, ask the user and record it with translation_guide; keep every tag/placeholder of `key`, follow the glossary, add new names/terms via translation_apply glossary) -> translation_apply with the batch revision (resend rejected entries). Then validate_translations. Run font_check: missing Vietnamese glyphs = boxes in game. 4) Human review: translation_editor (URL for the user on this machine) or translation_review_export (one .html file for a reviewer elsewhere; they send back a .json -> translation_import). Translators working in a spreadsheet: export_translations format=csv|po source=translations.json, then translation_import. After a review: translation_batch only=changes_requested, fix per review.note, translation_apply. Never approve on the user's behalf. 5) Runtime test: translate_inject; ask the human to check in-game; get_captures source=untranslated -> project_import_captures source=untranslated -> translate -> translate_inject again. Play without Frida: native_build (human runs build.bat once, then play.bat). Unreal without a project: unreal_extract -> unreal_import -> translate -> unreal_build -> unreal_mount (Frida, before frida_resume) or native_build. 6) Installer for players (project mode): for offline file patches, use release_prepare {package_installer:true}, then test on a game copy and record observations via patch_preflight. To build separately, use patch_build (font: a .ttf with Vietnamese letters when the report says game fonts lack them; require_approved:true ships only human-approved rows; 'changes requested' rows are always left out); for runtime-translated engines (Unity, Lua) also proxy_template -> proxy_build -> ask the HUMAN to test the DLL + na-hook-translations.tsv in a COPY of the game -> proxy_evidence (their observed text) -> proxy_verify; then release_package (proxy optional). Give the user installer_path: it is an installer, not a launcher: players run it once, pick the game folder and press Cài đặt Việt hóa, then start the game from its own exe as usual; Gỡ cài đặt restores every original file. Nothing is ever written into the game folder; all files live in the work dir. Fonts without Vietnamese glyphs show boxes: report it, then retry translate_inject with font:\"Segoe UI\" (opt-in, RAM-only, Windows, injectable games only). Online games / games with anti-cheat (EAC, BattlEye, Vanguard...): warn the user first that Frida injection, the native runtime and proxy DLLs may be detected and the account banned; continue only if the user accepts. File routes (patch_build + release_package) never touch the game process. Elevation: only when the USER explicitly asks, frida_spawn/frida_attach accept elevated:true — a Windows UAC prompt appears, the elevated helper is locked to that one target and exits with the session, and OpenCode/the MCP server stay unelevated; error 740 on an ordinary start means retry with elevated:true after user approval, 1223 means the user declined UAC. NIKKE PC: nikke_extract -> nikke_import -> translate -> nikke_apply (check) -> nikke_apply {apply:true} only when the user asks; undo with nikke_restore. Game already has a Vietnamese proxy patch: proxy_import (list, preview, apply:true) then review and translate what is missing. Upgrading a project made by an older na-hook: project_init in a new folder, project_import_from {from: old project} (preview, then apply:true), then extract again; the old folder may be deleted only when old_project_deletable is true. Frida status: " + (isFridaOk() ? "ok" : "NOT INSTALLED (static + translation-file + DLL proxy tools still work)") + ".",
        });
      }
      case "notifications/initialized": return; // notification, no response
      case "ping": return respond(msg.id, {});
      case "tools/list": {
        const tools = TOOLS.map(tool => {
          const outputSchema = OUTPUT_SCHEMAS[tool.name];
          return protocolVersion === STRUCTURED_PROTOCOL && outputSchema ? { ...tool, outputSchema } : tool;
        });
        return respond(msg.id, { tools });
      }
      case "tools/call": {
        const name = msg.params && msg.params.name;
        const requestProtocol = protocolVersion;
        try{
          const r = await runTool(name, msg.params && msg.params.arguments);
          return respond(msg.id, toolResult(name, r, requestProtocol));
        }catch(e){
          return respond(msg.id, toolResult(name, {
            text: "ERROR: " + String((e && e.message) || e),
            error: e,
            ok: false,
          }, requestProtocol));
        }
      }
      default:
        return rpcError(msg.id, -32601, "Method not found: " + msg.method);
    }
  }

  async function handleMessage(msg) {
    try {
      return await onMessage(msg);
    } catch (e) {
      return rpcError(msg && msg.id != null ? msg.id : null, -32603, String((e && e.message) || e));
    }
  }

  async function handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      send(rpcError(null, -32700, "Parse error"));
      return;
    }
    if (Array.isArray(msg)) {
      if (protocolVersion !== BATCH_PROTOCOL || !msg.length) {
        send(rpcError(null, -32600, "Batch requires MCP " + BATCH_PROTOCOL + " and at least one message"));
        return;
      }
      const replies = (await Promise.all(msg.map(handleMessage))).filter(Boolean);
      if (replies.length) send(replies);
      return;
    }
    const reply = await handleMessage(msg);
    if (reply) send(reply);
  }

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  const pendingReplies = new Set();
  rl.on("line", (line) => {
    line = line.trim();
    if (!line) return;
    const reply = handleLine(line);
    pendingReplies.add(reply);
    reply.finally(() => pendingReplies.delete(reply));
  });
  rl.on("close", async () => {
    await Promise.allSettled(pendingReplies);
    await new Promise(resolve => process.stdout.write("", resolve));
    try { await app?.editor?.close(); } catch(e){}
    try { await app?.fc.stop(); } catch(e){}
    process.exit(0);
  });
}

module.exports = { runMcpServer, TOOLS, captureText };
