"use strict";
// MCP (Model Context Protocol) stdio server for na-hook.
// Zero extra dependencies: raw JSON-RPC 2.0 over newline-delimited stdin/stdout.
// Usage:
//   na-hook mcp                    # subcommand
//   node bin/na-hook-mcp.js        # direct
// Env:
//   NA_HOOK_DIR  default game directory (paths in tool args resolve against it)
const readline = require("readline");
const path = require("path");
// NOTE: App from ./cli is required lazily inside runMcpServer()
// (cli.js requires this module for `na-hook mcp` -> circular dependency).
const { isFridaOk } = require("./frida-ctrl");

const SERVER_INFO = { name: "na-hook", version: require("../package.json").version };
const SUPPORTED_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18"];

// Run an App command while capturing its console output as a string.
function captureText(fn){
  const lines = [];
  const oLog = console.log, oErr = console.error, oWarn = console.warn;
  const push = (...a) => lines.push(a.map(x => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  console.log = push; console.error = push; console.warn = push;
  return Promise.resolve()
    .then(fn)
    .then(() => ({ text: lines.join("\n") || "(no output)", ok: true }),
            // keep everything the command printed before failing (e.g. rejected entries),
            // then the error message; a stack trace only for unexpected (non-Error) failures
            (e) => ({ text: (lines.length ? lines.join("\n") + "\n" : "") + "ERROR: " + ((e && e.message) || String(e)), ok: false }))
    .finally(() => { console.log = oLog; console.error = oErr; console.warn = oWarn; });
}

const T = (name, description, properties, required) =>
  ({ name, description, inputSchema: { type: "object", properties, required: required || [] } });

const HOOK_TARGETS = ["lua", "unity_mono", "unreal", "godot", "generic", "tag_detect", "auto"];
const q = (v) => String(v == null ? "" : v);

const TOOLS = [
  // ---- static analysis ----
  T("game_profile",
    "Scan a game directory and produce a full profile: engine (Unity/Unreal/Godot/Electron), IL2CPP vs Mono, runtimes (Lua/.NET/V8), architecture, main exe, lua_*/mono* import functions, largest data files, plus suggested next steps. ALWAYS start here for a new game, and double-check main_exe (it is a size heuristic).",
    { dir: { type: "string", description: "Game directory (default: server's current game dir)" } }),
  T("scan", "Quick engine/runtime/arch detection for a game directory.", { dir: { type: "string" } }),
  T("list_files", "List files under the game dir sorted by size (to find data files).",
    { subdir: { type: "string", description: "Subdirectory of the game dir (optional)" } }),
  T("pe_info", "PE header info + import table of an exe/dll; highlights lua_* and mono* functions.",
    { file: { type: "string", description: "Path to exe/dll (absolute or relative to game dir)" } }, ["file"]),
  T("extract_strings", "Extract ASCII/UTF16 strings from any file (data files, GameAssembly.dll ...).",
    { file: { type: "string" }, minlen: { type: "number", description: "Minimum string length (default 4)" } }, ["file"]),

  // ---- Frida session ----
  T("frida_attach", "Attach Frida to a running process by name or PID.",
    { target: { type: "string", description: "Process name or PID" } }, ["target"]),
  T("frida_spawn", "Launch a game with Frida injected. The process starts PAUSED: call load_hook next, then frida_resume.",
    { exe: { type: "string", description: "Path to the game exe" }, args: { type: "array", items: { type: "string" }, description: "Extra launch args" } }, ["exe"]),
  T("frida_resume", "Resume a spawned (paused) process. Call AFTER load_hook / hook_exports.", {}),
  T("list_modules", "List loaded modules of the attached process.", {}),
  T("load_hook",
    "Load a capture hook script (replaces the previous capture hook, keeps any injected translations running). auto picks by engine detection. Reliable today: lua, unity_mono (non-IL2CPP). unreal/godot/generic are best-effort.",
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
    { out_file: { type: "string", description: "Output path (absolute or relative to game dir)" } }, ["out_file"]),

  // ---- translation files ----
  T("export_translations",
    "Create/extend the translation file. format=json (default for .json): merges NEW strings from source into out_file and keeps every existing value, so it is safe to call repeatedly. csv/po: for translators/spreadsheets. proxy_tsv: the file the DLL proxy reads (needs source=<translations.json>). Entries look like {key, value:'', tags, source_fn}; fill `value`, keep every tag/placeholder from `key`.",
    { out_file: { type: "string", description: "e.g. translations.json (relative to game dir or absolute)" },
      source: { type: "string", description: "captures (default) | untranslated | path to a translations.json" },
      format: { type: "string", enum: ["json", "csv", "po", "proxy_tsv"], description: "default: from file extension (.json/.csv/.po/.tsv)" },
      language: { type: "string", description: "Target language code stored in metadata, e.g. vi" } }, ["out_file"]),
  T("validate_translations",
    "Validate a translations.json: placeholder mismatches ({0}, %s ...) are ERRORS (they can crash the game), markup tags/newlines and length blow-ups are warnings; also reports progress. Run after every translation batch and before translate_inject.",
    { translation_file: { type: "string" } }, ["translation_file"]),
  T("translation_batch",
    "Get the next batch of entries to translate as JSON: index, key, current value, required tags, source_fn, context (previous/next string), matching glossary terms and hints. Use with translation_apply; works even when your client cannot write files.",
    { translation_file: { type: "string" },
      limit: { type: "number", description: "Entries per batch (default 50, max 500)" },
      offset: { type: "number", description: "Skip this many matching entries (default 0)" },
      only: { type: "string", enum: ["untranslated", "flagged", "all"], description: "untranslated (default), flagged = entries with validation errors/warnings, all" } }, ["translation_file"]),
  T("translation_apply",
    "Write translations into translations.json: entries [{key (or index), value}]. Each entry is validated; entries breaking placeholders are REJECTED (not written) and reported so you can resend them. Optional glossary [{term, translation, note}] is merged and then checked on every entry (warnings).",
    { translation_file: { type: "string" },
      entries: { type: "array", items: { type: "object", properties: { key: { type: "string" }, index: { type: "number" }, value: { type: "string" } }, required: ["value"] } },
      glossary: { type: "array", items: { type: "object", properties: { term: { type: "string" }, translation: { type: "string" }, note: { type: "string" } }, required: ["term", "translation"] } } }, ["translation_file"]),
  T("translate_get_info", "Alias of validate_translations (kept for compatibility).",
    { translation_file: { type: "string" } }, ["translation_file"]),
  T("translate_inject",
    "Validate then inject translations into the attached game (Frida, in memory). Can be called again after editing the file to reload. Capture hooks keep running; untranslated strings are collected (get_captures source=untranslated).",
    { translation_file: { type: "string", description: "Path to translations.json (absolute or relative to game dir)" },
      encoding: { type: "string", enum: ["utf8", "utf16"], description: "Kept for compatibility; each hooked API already uses its own encoding" } }, ["translation_file"]),
  T("translate_list_hooks", "List the capture hook scripts available for load_hook.", {}),

  T("font_check",
    "Check .ttf/.otf/.ttc fonts in the game folder for the 134 Vietnamese letters. Missing glyphs = text shows boxes in game. Run before injecting; report problems and the advice to the user.",
    { dir: { type: "string", description: "Folder to scan (default game dir)" } }),

  // ---- DLL proxy (persistent, no Frida while playing) ----
  T("dll_proxy_scan",
    "Find DLLs in the game folder that a translation proxy can wrap (they export lua_tolstring / luaL_checklstring / mono_string_new*). Empty result = the API is linked statically; use Frida instead.",
    { dir: { type: "string", description: "Folder to scan (default game dir)" } }),
  T("dll_proxy_generate",
    "Generate a ready-to-build proxy project for one game DLL: <name>_proxy.cpp, <name>.def (forwards every other export), build.bat (MSVC or MinGW), install.bat/uninstall.bat, README.txt and na-hook-translations.tsv. The human runs build.bat then install.bat (renames the original DLL to <name>_orig.dll; reversible).",
    { original_dll: { type: "string", description: "Game DLL to proxy, e.g. lua51.dll or MonoBleedingEdge/EmbedRuntime/mono-2.0-bdwgc.dll" },
      functions: { type: "array", items: { type: "string" }, description: "Functions to intercept (default: all supported ones the DLL exports)" },
      translation_file: { type: "string", description: "translations.json to bundle as na-hook-translations.tsv" },
      out_dir: { type: "string", description: "Output folder (default <dll folder>/na-hook-proxy)" } }, ["original_dll"]),
];

async function handleTool(app, name, args){
  args = args || {};
  const fs = require("fs");
  const need = (k) => { if (args[k] == null || args[k] === "") throw new Error("missing required argument: " + k); return args[k]; };
  switch(name){
    case "game_profile": return captureText(() => app.cmd_profile(args.dir ? app._resolve(args.dir) : ""));
    case "scan":         return captureText(() => app.cmd_scan(args.dir ? app._resolve(args.dir) : ""));
    case "list_files":   return captureText(() => app.cmd_files(args.subdir || ""));
    case "pe_info":      return captureText(() => app.cmd_pe(app._resolve(need("file"))));
    case "extract_strings":
      return captureText(() => {
        const p = app._resolve(need("file"));
        if (!fs.existsSync(p)) throw new Error("no file: " + p);
        const pe = require("./pe");
        const minlen = Number(args.minlen) > 0 ? Number(args.minlen) : 4;
        const strs = pe.fileStrings(p, minlen);
        console.log(strs.length + " strings in " + path.basename(p) + " (minlen=" + minlen + ")");
        for (const s of strs.slice(0, 500)) console.log("  " + s.slice(0, 160));
        if (strs.length > 500) console.log("  ... (" + (strs.length - 500) + " more)");
      });
    case "frida_attach": return captureText(() => app.cmd_attach(q(need("target"))));
    case "frida_spawn":  return captureText(async () => {
      const exe = app._resolve(need("exe"));
      if (!fs.existsSync(exe)) throw new Error("no file: " + exe);
      const pid = await app.fc.spawn(exe, args.args || []);
      console.log("spawned (paused) " + path.basename(exe) + " (pid " + pid + ")");
      console.log("next: load_hook (or hook_exports), then frida_resume");
    });
    case "frida_resume": return captureText(() => app.cmd_resume());
    case "list_modules": return captureText(() => app.cmd_modules());
    case "load_hook":    return captureText(() => app.cmd_hook(q(need("target"))));
    case "hook_exports": return captureText(() => app.cmd_hook_exports(
      [String(need("names")).replace(/\s+/g, ""), args.arg != null ? "--arg " + args.arg : "", args.enc ? "--enc " + args.enc : ""]
        .filter(Boolean).join(" ")));
    case "get_captures": return captureText(() => (args.source === "untranslated")
      ? app.cmd_untranslated(args.limit ? String(args.limit) : "")
      : app.cmd_log(args.limit ? String(args.limit) : ""));
    case "search_captures": return captureText(() => app.cmd_search(q(need("pattern"))));
    case "dump_captures":  return captureText(() => app.cmd_dump(app._resolve(need("out_file"))));
    case "export_translations": return captureText(() => {
      const src = args.source || "captures";
      return app.exportTranslations({ out: app._resolve(need("out_file")),
        from: (src === "captures" || src === "untranslated") ? src : app._resolve(src),
        format: args.format || null, lang: args.language || "" });
    });
    case "validate_translations":
    case "translate_get_info": return captureText(() => app.cmd_validate(app._resolve(need("translation_file"))));
    case "translation_batch": return captureText(() => app.translationBatch({ file: need("translation_file"),
      offset: Number(args.offset) || 0, limit: Number(args.limit) || 50, only: args.only || "untranslated" }));
    case "translation_apply": return captureText(() => {
      if (!Array.isArray(args.entries) && !Array.isArray(args.glossary)) throw new Error("give entries and/or glossary");
      return app.translationApply({ file: need("translation_file"), entries: args.entries || [], glossary: args.glossary || null });
    });
    case "translate_inject": return captureText(() => app.injectFile(app._resolve(need("translation_file")), args.encoding || "utf8"));
    case "translate_list_hooks": return captureText(() => {
      const hooks = app.fc.availableHooks();
      console.log(hooks.length + " capture hooks (load_hook): " + hooks.join(", ") + ", auto");
      console.log("translation injection: translate_inject (uses inject_text.js internally)");
    });
    case "font_check": return captureText(() => app.cmd_fonts(args.dir ? app._resolve(args.dir) : ""));
    case "dll_proxy_scan": return captureText(() => app.cmd_proxy_scan(args.dir ? app._resolve(args.dir) : ""));
    case "dll_proxy_generate": return captureText(() => {
      const { DllProxyGenerator } = require("./dll-proxy-gen");
      const r = new DllProxyGenerator().generate({
        originalDll: app._resolve(need("original_dll")),
        functions: Array.isArray(args.functions) ? args.functions : null,
        translationFile: args.translation_file ? app._resolve(args.translation_file) : null,
        outDir: args.out_dir ? app._resolve(args.out_dir) : null });
      console.log(JSON.stringify(r, null, 2));
      console.log("next (human, on Windows): run build.bat in " + r.outDir + ", then install.bat; check na-hook-proxy.log in the game folder after launching.");
    });
    default: throw new Error("unknown tool: " + name);
  }
}

function runMcpServer(){
  const { App }=require("./cli"); // lazy: both modules fully loaded by now
  const app = new App(process.env.NA_HOOK_DIR || null);
  const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const respond = (id, result) => send({ jsonrpc: "2.0", id, result });
  const rpcError = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

  async function onMessage(msg){
    if(!msg || typeof msg.method !== "string") return;
    switch(msg.method){
      case "initialize": {
        const req = (msg.params && msg.params.protocolVersion) || "";
        const pv = SUPPORTED_PROTOCOLS.includes(req) ? req : "2025-06-18";
        respond(msg.id, {
          protocolVersion: pv,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: "na-hook: translate offline Windows games. Workflow: 1) game_profile. 2) frida_spawn (or frida_attach) -> load_hook -> frida_resume; ask the HUMAN to play through menus/dialogue, then get_captures. 3) export_translations out_file=translations.json (merges, never loses values). 4) Loop: translation_batch -> translate (keep every tag/placeholder of `key`, follow the glossary, add new names/terms via translation_apply glossary) -> translation_apply (resend rejected entries). Then validate_translations. Run font_check: missing Vietnamese glyphs = boxes in game. 5) translate_inject; ask the human to check in-game; get_captures source=untranslated -> export_translations source=untranslated -> translate -> translate_inject again. 6) Optional persistent install without Frida: dll_proxy_scan -> dll_proxy_generate (human builds + installs). Fonts without Vietnamese glyphs show boxes: report it, na-hook cannot fix fonts. Never use on games with anti-cheat. Frida status: " + (isFridaOk() ? "ok" : "NOT INSTALLED (static + translation-file + DLL proxy tools still work)") + ".",
        });
        return;
      }
      case "notifications/initialized": return; // notification, no response
      case "ping": respond(msg.id, {}); return;
      case "tools/list": respond(msg.id, { tools: TOOLS }); return;
      case "tools/call": {
        const name = msg.params && msg.params.name;
        try{
          const r = await handleTool(app, name, msg.params && msg.params.arguments);
          respond(msg.id, { content: [{ type: "text", text: r.text.slice(0, 200000) }], isError: !r.ok });
        }catch(e){
          respond(msg.id, { content: [{ type: "text", text: String((e && e.stack) || e) }], isError: true });
        }
        return;
      }
      default:
        if(msg.id != null) rpcError(msg.id, -32601, "Method not found: " + msg.method);
    }
  }

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line) => {
    line = line.trim();
    if(!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch(e){ rpcError(null, -32700, "Parse error"); return; }
    onMessage(msg).catch((e) => {
      if(msg && msg.id != null) rpcError(msg.id, -32603, String((e && e.message) || e));
    });
  });
  rl.on("close", async () => {
    try { await app.fc.stop(); } catch(e){}
    process.exit(0);
  });
}

module.exports = { runMcpServer, TOOLS, captureText };
