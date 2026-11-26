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
            (e) => ({ text: String((e && e.stack) || e), ok: false }))
    .finally(() => { console.log = oLog; console.error = oErr; console.warn = oWarn; });
}

const T = (name, description, properties, required) =>
  ({ name, description, inputSchema: { type: "object", properties, required: required || [] } });

const TOOLS = [
  T("game_profile",
    "Scan a game directory and produce a full profile: engine (Unity/Unreal/Godot/Electron), IL2CPP vs Mono, runtimes (Lua/.NET/V8), architecture, main exe, lua_*/mono* import functions, largest data files, plus suggested next na-hook commands. ALWAYS start here for a new game.",
    { dir: { type: "string", description: "Game directory (default: server's current game dir)" } }),
  T("scan",
    "Quick engine/runtime/arch detection for a game directory.",
    { dir: { type: "string" } }),
  T("list_files",
    "List files under the game dir sorted by size (to find data files).",
    { subdir: { type: "string", description: "Subdirectory of the game dir (optional)" } }),
  T("pe_info",
    "PE header info + import table of an exe/dll; highlights lua_* and mono* functions.",
    { file: { type: "string", description: "Path to exe/dll (absolute or relative to game dir)" } }, ["file"]),
  T("extract_strings",
    "Extract ASCII/UTF16 strings from any file (use on data files / GameAssembly.dll etc.).",
    { file: { type: "string" }, minlen: { type: "number", description: "Minimum string length (default 4)" } }, ["file"]),
  T("frida_attach",
    "Attach Frida to a running process by name or PID.",
    { target: { type: "string", description: "Process name or PID" } }, ["target"]),
  T("frida_spawn",
    "Launch a game with Frida injected (process starts PAUSED, ready for hooks).",
    { exe: { type: "string", description: "Path to the game exe" }, args: { type: "array", items: { type: "string" }, description: "Extra launch args" } }, ["exe"]),
  T("frida_resume",
    "Resume a spawned (paused) process. Call AFTER load_hook / hook_exports.", {}),
  T("list_modules",
    "List loaded modules of the attached process.", {}),
  T("load_hook",
    "Load a built-in hook script: lua | unity_mono | generic | auto (auto picks by engine detection).",
    { target: { type: "string", enum: ["lua", "unity_mono", "generic", "auto"] } }),
  T("hook_exports",
    "Hook arbitrary exported functions by name to capture their string arguments.",
    { names: { type: "string", description: "Comma-separated export names, e.g. 'lua_tolstring,lua_tostring'" },
      arg: { type: "number", description: "Which argument index holds the string (default 1)" },
      enc: { type: "string", enum: ["ansi", "utf16"], description: "String encoding (default ansi)" } }, ["names"]),
  T("get_captures",
    "Show captured strings (the last N). Call after the game has run with a hook loaded.",
    { limit: { type: "number", description: "How many to show (default 50)" } }),
  T("search_captures",
    "Search captured strings by regex or substring.",
    { pattern: { type: "string" } }, ["pattern"]),
  T("dump_captures",
    "Export all captures as TSV (fn<TAB>text) to a file on disk.",
    { out_file: { type: "string", description: "Output path (absolute or relative to game dir)" } }, ["out_file"]),
  T("translate_get_info",
    "Read a translation JSON file and return summary info without injecting. Use before injection to verify the file.",
    { translation_file: { type: "string", description: "Path to translation JSON file (absolute or relative to game dir)" } }, ["translation_file"]),
  T("translate_inject",
    "Inject translations into a running Frida session using inject_text.js hook. The game must be attached and resumed first.",
    { translation_file: { type: "string", description: "Path to translation JSON file" }, encoding: { type: "string", enum: ["utf8", "utf16"], description: "String encoding mode (default utf8)" } }),
  T("dll_proxy_generate",
    "Generate C++ DLL proxy source code for intercepting game function calls and redirecting strings through a translation map.",
    { functions: { type: "array", items: { type: "string" }, description: "List of function names to create proxies for" }, translation_file: { type: "string", description: "Path to translation JSON file (embedded in proxy)" } }),
  T("dll_proxy_save",
    "Save generated C++ DLL proxy source to a file and optionally create build scripts.",
    { cpp_source: { type: "string", description: "C++ source code to save" }, output_path: { type: "string", description: "Output .cpp file path" }, create_build_script: { type: "boolean", description: "Create build.bat/build.sh scripts (default false)" } }, ["cpp_source", "output_path"]),
  T("translate_list_hooks",
    "List all available Frida hooks including translation-related ones. Use to discover which hooks are available for your game.",
    {}),
];

async function handleTool(app, name, args){
  args = args || {};
  switch(name){
    case "game_profile": return captureText(() => app.cmd_profile(args.dir || ""));
    case "scan":         return captureText(() => app.cmd_scan(args.dir || ""));
    case "list_files":   return captureText(() => app.cmd_files(args.subdir || ""));
    case "pe_info":      return captureText(() => app.cmd_pe(args.file));
    case "extract_strings":
      return captureText(() => app.cmd_strings((args.file || "") + " " + (args.minlen || 4)));
    case "frida_attach": return captureText(async () => {
      const pid = await app.fc.attach(args.target);
      console.log("attached to " + args.target + " (pid " + pid + ")");
    });
    case "frida_spawn":  return captureText(async () => {
      const exe = app._resolve(args.exe);
      const pid = await app.fc.spawn(exe, args.args || []);
      console.log("spawned (paused) " + path.basename(exe) + " (pid " + pid + ")");
      console.log("next: load_hook / hook_exports, then frida_resume");
    });
    case "frida_resume": return captureText(async () => {
      await app.fc.resume(); console.log("resumed");
    });
    case "list_modules": return captureText(() => app.cmd_modules());
    case "load_hook":    return captureText(() => app.cmd_hook(args.target || "auto"));
    case "hook_exports": return captureText(() => app.cmd_hook_exports(
      [args.names, args.arg != null ? "--arg " + args.arg : "", args.enc ? "--enc " + args.enc : ""]
        .filter(Boolean).join(" ")));
    case "get_captures": return captureText(() => app.cmd_log(args.limit ? String(args.limit) : ""));
    case "search_captures": return captureText(() => app.cmd_search(args.pattern));
    case "dump_captures":  return captureText(() => app.cmd_dump(args.out_file));
    case "translate_get_info": return captureText(() => {
      const p = app._resolve(args.translation_file);
      if (!require("fs").existsSync(p)) throw new Error("file not found: " + args.translation_file);
      const data = JSON.parse(require("fs").readFileSync(p, "utf8"));
      const count = data.strings ? data.strings.length : 0;
      console.log("translation file: " + path.basename(args.translation_file));
      console.log(count + " entries loaded");
    });
    case "translate_inject": return captureText(async () => {
      const enc = args.encoding || "utf8";
      await app.fc.injectFromMap(args.translation_file, enc);
    });
    case "dll_proxy_generate": return captureText(() => {
      const { DllProxyGenerator } = require("./dll-proxy-gen");
      const gen = new DllProxyGenerator();
      const cppSource = gen.generate(args.functions || [], args.translation_file || "");
      console.log("generated C++ source: " + cppSource.length + " bytes");
    });
    case "dll_proxy_save": return captureText(() => {
      const { DllProxyGenerator } = require("./dll-proxy-gen");
      const gen = new DllProxyGenerator();
      gen.save(args.cpp_source, args.output_path);
      console.log("saved: " + args.output_path);
      if (args.create_build_script) {
        const buildScript = gen.generateBuildScript(path.dirname(args.output_path), args.output_path);
        const buildPath = args.output_path.replace(/\.cpp$/, ".bat");
        require("fs").writeFileSync(buildPath, buildScript, "utf8");
        console.log("build script: " + buildPath);
      }
    });
    case "translate_list_hooks": return captureText(() => {
      const hooks = app.fc.availableHooks ? app.fc.availableHooks() : [];
      console.log(hooks.length + " hooks available:");
      for (const h of hooks) console.log("  " + h);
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
          instructions: "na-hook: Frida-based game text extraction. Workflow: 1) game_profile on the game dir, 2) follow its advice (frida_spawn or frida_attach), 3) load_hook/hook_exports, 4) frida_resume, let the game run, 5) get_captures/search_captures/dump_captures. Frida status: " + (isFridaOk() ? "ok" : "NOT INSTALLED (static tools still work)") + ".",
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
