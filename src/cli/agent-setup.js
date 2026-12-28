"use strict";
// Wire na-hook into AI agents: the MCP server entry (mcp-config) and the
// bundled skills (skills install). Never destroys a user's config: files that
// are not plain JSON are left untouched and a snippet is printed instead, and
// every write keeps a .na-hook.bak copy of the previous file.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SERVER = "na-hook";
const SKILLS_DIR = path.join(__dirname, "..", "skills");

const exists = p => { try { return fs.existsSync(p); } catch (e) { return false; } };

/**
 * Every agent na-hook knows. `user` = user-scope config file, `project(dir)` =
 * project-scope file (null when the agent has none), `type` = entry format.
 */
function agentTable(home = os.homedir(), env = process.env, platform = process.platform) {
  const appData = env.APPDATA || path.join(home, "AppData", "Roaming");
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const ocDir = path.join(home, ".config", "opencode");
  const claudeDesktopDirs = platform === "win32"
    ? [path.join(appData, "Claude"), ...msixClaudeDirs(localAppData)]
    : [platform === "darwin" ? path.join(home, "Library", "Application Support", "Claude") : path.join(home, ".config", "Claude")];
  const vscodeUser = platform === "win32" ? path.join(appData, "Code", "User")
    : platform === "darwin" ? path.join(home, "Library", "Application Support", "Code", "User") : path.join(home, ".config", "Code", "User");
  return [
    { id: "claude-code", name: "Claude Code", type: "mcpServers", cli: "claude",
      detect: [path.join(home, ".claude.json"), path.join(home, ".claude")],
      user: path.join(home, ".claude.json"), project: dir => path.join(dir, ".mcp.json"),
      skills: { user: path.join(home, ".claude", "skills"), project: dir => path.join(dir, ".claude", "skills") } },
    { id: "claude-desktop", name: "Claude Desktop", type: "mcpServers",
      detect: claudeDesktopDirs, user: path.join(claudeDesktopDirs.find(exists) || claudeDesktopDirs[0], "claude_desktop_config.json"), project: null },
    { id: "codex", name: "Codex", type: "toml", cli: "codex",
      detect: [path.join(home, ".codex")], user: path.join(home, ".codex", "config.toml"), project: dir => path.join(dir, ".codex", "config.toml"),
      skills: { user: path.join(home, ".codex", "skills"), project: dir => path.join(dir, ".agents", "skills") } },
    { id: "vscode", name: "VS Code (Copilot)", type: "servers",
      detect: [vscodeUser], user: path.join(vscodeUser, "mcp.json"), project: dir => path.join(dir, ".vscode", "mcp.json") },
    { id: "cursor", name: "Cursor", type: "mcpServers",
      detect: [path.join(home, ".cursor")], user: path.join(home, ".cursor", "mcp.json"), project: dir => path.join(dir, ".cursor", "mcp.json") },
    { id: "opencode", name: "opencode", type: "opencode",
      detect: [ocDir, path.join(home, ".opencode")],
      user: [path.join(ocDir, "opencode.json"), path.join(ocDir, "opencode.jsonc"), path.join(home, ".opencode", "opencode.json")].find(exists) || path.join(ocDir, "opencode.json"),
      project: dir => path.join(dir, "opencode.json"),
      skills: { user: path.join(ocDir, "skills"), project: dir => path.join(dir, ".agents", "skills") } },
    { id: "gemini", name: "Gemini CLI", type: "mcpServers",
      detect: [path.join(home, ".gemini")], user: path.join(home, ".gemini", "settings.json"), project: dir => path.join(dir, ".gemini", "settings.json"),
      skills: { user: path.join(home, ".gemini", "skills"), project: dir => path.join(dir, ".agents", "skills") } },
    { id: "windsurf", name: "Windsurf", type: "mcpServers",
      detect: [path.join(home, ".codeium", "windsurf")], user: path.join(home, ".codeium", "windsurf", "mcp_config.json"), project: null },
  ];
}

/** Claude Desktop from the Microsoft Store keeps its config inside the package folder. */
function msixClaudeDirs(localAppData) {
  const pkgs = path.join(localAppData, "Packages");
  let names = [];
  try { names = fs.readdirSync(pkgs).filter(n => /^Claude_/i.test(n)); } catch (e) { /* no store apps */ }
  return names.map(n => path.join(pkgs, n, "LocalCache", "Roaming", "Claude"));
}

/** Agents installed on this machine, as {id, name, configPath, type, format}. */
function detectMcpClients(home = os.homedir(), env = process.env, platform = process.platform) {
  return agentTable(home, env, platform).filter(a => a.detect.some(exists)).map(a => clientFor(a, a.user));
}

function clientFor(agent, configPath) {
  const format = agent.type === "toml" ? "toml" : /\.jsonc$/.test(configPath) ? "jsonc" : "json";
  return { id: agent.id, name: agent.name, configPath, type: agent.type, format, cli: agent.cli || null };
}

/** The agent this command is running inside, when it says so through its environment. */
function callingAgent(env = process.env) {
  if (env.CLAUDECODE === "1" || env.CLAUDE_CODE_ENTRYPOINT) return "claude-code";
  if (Object.keys(env).some(k => /^CODEX_(SANDBOX|THREAD_ID|MANAGED_BY)/.test(k))) return "codex";
  if (env.OPENCODE === "1" || env.OPENCODE_BIN_PATH) return "opencode";
  if (env.GEMINI_CLI === "1") return "gemini";
  if (env.CURSOR_TRACE_ID || env.CURSOR_AGENT) return "cursor";
  return null;
}

/** Command that starts the MCP server, as [command, ...args]. */
function defaultMcpCommand(dir = __dirname, platform = process.platform, execPath = process.execPath) {
  const bin = path.resolve(dir, "..", "..", "bin", "na-hook-mcp.js");
  // A temporary npx folder disappears: register npx itself (cmd /c on Windows, npx is a .cmd shim).
  if (/[\\/]_npx[\\/]/.test(dir)) return platform === "win32" ? ["cmd", "/c", "npx", "-y", "na-hook", "mcp"] : ["npx", "-y", "na-hook", "mcp"];
  return [execPath, bin];
}

function normalizeMcpCommand(parts) {
  const last = parts[parts.length - 1] || "";
  return (/na-hook-mcp(\.js)?$/i.test(last) || last === "mcp") ? parts : parts.concat("mcp");
}

function entryFor(type, cmdParts) {
  if (type === "opencode") return { mcp: { [SERVER]: { type: "local", command: cmdParts, enabled: true } } };
  if (type === "servers") return { servers: { [SERVER]: { type: "stdio", command: cmdParts[0], args: cmdParts.slice(1) } } };
  return { mcpServers: { [SERVER]: { command: cmdParts[0], args: cmdParts.slice(1) } } };
}

const tomlString = s => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
function tomlSection(cmdParts) {
  return `[mcp_servers.${SERVER}]\ncommand = ${tomlString(cmdParts[0])}\nargs = [${cmdParts.slice(1).map(tomlString).join(", ")}]\n`;
}

/**
 * Merge the na-hook server into a client's config text.
 * Returns { ok:true, text, existed } or { ok:false, error, snippet }.
 */
function mergeMcpConfig(existingText, client, cmdParts) {
  const raw = String(existingText || "").replace(/^﻿/, "");
  if (client.type === "toml") return mergeToml(raw, cmdParts);
  const entry = entryFor(client.type, cmdParts);
  const snippet = JSON.stringify(entry, null, 2);
  let existing = {};
  if (raw.trim()) {
    try { existing = JSON.parse(raw); }
    catch (e) { return { ok: false, error: "cannot parse " + client.configPath + " as plain JSON (" + e.message + "); it may contain comments. Not modified.", snippet }; }
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) return { ok: false, error: client.configPath + " is not a JSON object. Not modified.", snippet };
  }
  const key = Object.keys(entry)[0];
  const merged = Object.assign({}, existing);
  merged[key] = Object.assign({}, (existing[key] && typeof existing[key] === "object") ? existing[key] : {}, entry[key]);
  return { ok: true, text: JSON.stringify(merged, null, 2) + "\n", existed: !!(existing[key] && existing[key][SERVER]) };
}

const OWN = `(?:${SERVER}|"${SERVER}"|'${SERVER}')`, SERVERS = "(?:mcp_servers|\"mcp_servers\"|'mcp_servers')";
const OWN_TABLE = new RegExp(`^\\s*\\[\\s*${SERVERS}\\s*\\.\\s*${OWN}\\s*\\]\\s*(#.*)?$`);
const OWN_PART = new RegExp(`^\\s*\\[\\s*${SERVERS}\\s*\\.\\s*${OWN}\\s*\\.`);
// The same entry written without its own [table], or a whole list of servers on one line, which TOML
// does not let a [table] extend: valid, but na-hook does not edit it.
const OWN_INLINE = new RegExp(`^\\s*(?:${SERVERS}\\s*\\.\\s*)?${OWN}\\s*[.=]|^\\s*${SERVERS}\\s*=`);

/** The lines, with those that begin inside a multi-line string replaced: they are text, not tables or keys. */
function tomlLines(raw) {
  let open = null;
  return raw.split(/\r?\n/).map(line => {
    const inside = open !== null;
    for (let at = 0; at < line.length;) {
      if (open) {
        if (open === '"""' && line[at] === "\\") at += 2;
        else if (line.startsWith(open, at)) { at += 3; while (line[at] === open[0]) at++; open = null; }
        else at++;
      } else if (line[at] === "#") break;
      else if (line.startsWith('"""', at) || line.startsWith("'''", at)) { open = line.slice(at, at + 3); at += 3; }
      else if (line[at] === '"' || line[at] === "'") {
        const quote = line[at++];
        while (at < line.length && line[at] !== quote) at += quote === '"' && line[at] === "\\" ? 2 : 1;
        at++;
      } else at++;
    }
    return inside ? "text" : line;
  });
}

/** Line ranges [start, end) of the na-hook tables. Comments before the next table belong to that table. */
function ownTables(lines) {
  const spans = [];
  for (let i = 0; i < lines.length; i++) {
    const main = OWN_TABLE.test(lines[i]);
    if (!main && !OWN_PART.test(lines[i])) continue;
    let next = i + 1;
    while (next < lines.length && !/^\s*\[/.test(lines[next])) next++;
    let end = next;
    while (end > i + 1 && /^\s*(#.*)?$/.test(lines[end - 1])) end--;
    spans.push({ start: i, end, main });
    i = next - 1;
  }
  return spans;
}

/** Take the spans out of the text, putting `section` where the first one was. Every other line stays as it is. */
function cutTables(raw, spans, section = null) {
  const lines = raw.split("\n"), out = [];
  const blank = line => line === undefined || !line.trim();
  for (let i = 0; i < lines.length;) {
    const span = spans.find(item => item.start === i);
    if (!span) { out.push(lines[i++]); continue; }
    i = span.end;
    if (section && span === spans[0]) { out.push(...section); if (i >= lines.length) out.push(""); }
    // The blank lines around a removed table would add up.
    else if (blank(out.at(-1))) {
      while (i < lines.length && blank(lines[i])) i++;
      if (i >= lines.length && out.length) out[out.length - 1] = "";   // now the end of the file
    }
  }
  return out.join("\n");
}

/** Replace (or append) the [mcp_servers.na-hook] table of a Codex config.toml. */
function mergeToml(raw, cmdParts) {
  const snippet = tomlSection(cmdParts), lines = tomlLines(raw), spans = ownTables(lines), eol = /\r\n/.test(raw) ? "\r\n" : "\n";
  if (spans.length) return { ok: true, text: cutTables(raw, spans, snippet.trimEnd().split("\n").map(line => line + eol.slice(0, -1))), existed: true };
  if (lines.some(line => OWN_INLINE.test(line))) return { ok: false, error: "the MCP servers in this config.toml are written inline. Not modified.", snippet };
  const head = !raw.trim() ? "" : raw + (raw.endsWith("\n") ? "" : eol) + (/\n[ \t]*\r?\n$/.test(raw) ? "" : eol);
  return { ok: true, text: head + snippet.replace(/\n/g, eol), existed: false };
}

/** Read `key = value` pairs whose values are strings, string lists or bare words; throws on anything else. */
function parseTomlValues(text) {
  let at = 0;
  const out = {};
  const fail = () => { throw new Error("cannot read this TOML value"); };
  const blank = () => { for (;;) { const m = /^(?:\s+|#[^\n]*)/.exec(text.slice(at)); if (!m) return; at += m[0].length; } };
  const string = () => {
    const rest = text.slice(at), m = /^'([^'\n]*)'/.exec(rest) || /^"((?:[^"\\\n]|\\.)*)"/.exec(rest);
    if (!m || /^("""|''')/.test(rest)) fail();
    at += m[0].length;
    return rest[0] === "'" ? m[1] : JSON.parse(m[0].replace(/\\U([0-9a-fA-F]{8})/g, (all, hex) => JSON.stringify(String.fromCodePoint(parseInt(hex, 16))).slice(1, -1)));
  };
  for (blank(); at < text.length; blank()) {
    const bare = /^[\w-]+/.exec(text.slice(at));
    const key = bare ? (at += bare[0].length, bare[0]) : string();
    const eq = /^[ \t]*=[ \t]*/.exec(text.slice(at));
    if (!eq) fail();
    at += eq[0].length;
    if (text[at] === "[") {
      const list = [];
      at++;
      for (blank(); text[at] !== "]"; blank()) {
        if (at >= text.length) fail();
        list.push(string());
        blank();
        if (text[at] === ",") at++; else if (text[at] !== "]") fail();
      }
      at++;
      out[key] = list;
    } else if (/["']/.test(text[at])) out[key] = string();
    else {
      const word = /^[^\s#{}[\],"']+/.exec(text.slice(at));
      if (!word) fail();
      at += word[0].length;
      out[key] = word[0] === "true" ? true : word[0] === "false" ? false : word[0];
    }
    if (!/^[ \t]*(#[^\n]*)?(\n|$)/.test(text.slice(at))) fail();
  }
  return out;
}

const strings = value => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === "string")) : {};

/** The na-hook entry of a config text: {state:"none"} | {state:"found", command, env, disabled} | {state:"unreadable", error}. */
function readMcpEntry(text, client) {
  const raw = String(text || "").replace(/^\uFEFF/, ""), unreadable = error => ({ state: "unreadable", error });
  if (client.type === "toml") {
    const lines = raw.split(/\r?\n/), known = tomlLines(raw), spans = ownTables(known), main = spans.find(span => span.main);
    if (!spans.length) return known.some(line => OWN_INLINE.test(line)) ? unreadable("the MCP servers are written inline") : { state: "none" };
    if (!main) return unreadable("the na-hook table has no command");
    try {
      const values = parseTomlValues(lines.slice(main.start + 1, main.end).join("\n"));
      const envTable = spans.find(span => /\.\s*env\s*\]/.test(lines[span.start]));
      const env = envTable ? parseTomlValues(lines.slice(envTable.start + 1, envTable.end).join("\n")) : {};
      return { state: "found", command: typeof values.command === "string" ? [values.command, ...(Array.isArray(values.args) ? values.args : [])] : [], env: strings(env), disabled: values.enabled === false };
    } catch (error) { return unreadable(error.message); }
  }
  if (!raw.trim()) return { state: "none" };
  let data;
  try { data = JSON.parse(raw); } catch (error) { return unreadable(error.message); }
  if (!data || typeof data !== "object" || Array.isArray(data)) return unreadable("not a JSON object");
  const entry = data[Object.keys(entryFor(client.type, [""]))[0]]?.[SERVER];
  if (entry === undefined) return { state: "none" };
  if (!entry || typeof entry !== "object") return unreadable("the na-hook entry is not an object");
  const parts = Array.isArray(entry.command) ? entry.command : typeof entry.command === "string" ? [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])] : [];
  if (parts.some(part => typeof part !== "string")) return unreadable("the na-hook command is not text");
  return { state: "found", command: parts, env: strings(entry.environment || entry.env), disabled: entry.enabled === false || entry.disabled === true };
}

const comparable = part => process.platform === "win32" ? part.replace(/\//g, "\\").toLowerCase() : part;
const sameCommand = (a, b) => a.length === b.length && a.every((part, i) => comparable(part) === comparable(b[i]));
const readConfig = client => exists(client.configPath) ? fs.readFileSync(client.configPath, "utf8") : "";

/** How the agent is set up now: { status, command, env }. ownCommand is the command the caller would register. */
function agentStatus(client, ownCommand) {
  let entry;
  try { entry = readMcpEntry(readConfig(client), client); } catch (error) { entry = { state: "unreadable", error: error.message }; }
  if (entry.state !== "found") return { status: entry.state, command: [], env: {}, ...(entry.error ? { error: entry.error } : {}) };
  const missing = entry.command.slice(0, 2).some(part => path.isAbsolute(part) && !exists(part));
  const status = missing || !entry.command.length ? "broken" : entry.disabled ? "disabled" : sameCommand(entry.command, ownCommand) ? "connected" : "other";
  return { status, command: entry.command, env: entry.env };
}

/** Whether the agent's entry runs exactly this command, also when it is switched off or its program is gone. */
const pointsTo = (client, command) => { const now = agentStatus(client, command); return now.command.length > 0 && sameCommand(now.command, command); };

/** Take the na-hook entry out of a config text; everything else stays. */
function removeMcpConfig(text, client) {
  const raw = String(text || "").replace(/^\uFEFF/, ""), entry = readMcpEntry(raw, client);
  if (client.type === "toml") {
    const spans = ownTables(tomlLines(raw));
    if (!spans.length) return entry.state === "none" ? { ok: true, text, existed: false } : { ok: false, error: entry.error };
    return { ok: true, existed: true, text: cutTables(raw, spans) };
  }
  if (entry.state === "none") return { ok: true, text, existed: false };
  let data;
  try { data = JSON.parse(raw); } catch (error) { return { ok: false, error: entry.error }; }
  const key = Object.keys(entryFor(client.type, [""]))[0];
  if (!data?.[key]) return { ok: false, error: entry.error };
  delete data[key][SERVER];
  return { ok: true, existed: true, text: JSON.stringify(data, null, 2) + "\n" };
}

function quoteForShell(arg) {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : '"' + String(arg).replace(/"/g, '\\"') + '"';
}

/** Ask the agent's own CLI to register the server (safe while the agent runs). */
function viaAgentCli(client, cmdParts, scope, { remove = false } = {}) {
  if (!client.cli || scope !== "user") return null;
  const run = args => spawnSync(process.platform === "win32" ? [client.cli, ...args].map(quoteForShell).join(" ") : client.cli,
    process.platform === "win32" ? [] : args, { shell: process.platform === "win32", encoding: "utf8", timeout: 60000, windowsHide: true });
  const probe = run(["--version"]);
  if (probe.error || probe.status !== 0) return null;
  if (client.id === "claude-code") {
    const gone = run(["mcp", "remove", SERVER, "--scope", "user"]);
    if (remove) return { ok: gone.status === 0, how: "claude mcp remove --scope user" };
    const r = run(["mcp", "add", "--scope", "user", SERVER, "--", ...cmdParts]);
    return { ok: r.status === 0, how: "claude mcp add --scope user", output: (r.stdout || "") + (r.stderr || "") };
  }
  if (client.id === "codex") {
    const gone = run(["mcp", "remove", SERVER]);
    if (remove) return { ok: gone.status === 0, how: "codex mcp remove" };
    const r = run(["mcp", "add", SERVER, "--", ...cmdParts]);
    return { ok: r.status === 0, how: "codex mcp add", output: (r.stdout || "") + (r.stderr || "") };
  }
  return null;
}

/** Replace a config in one step, so that a program stopped halfway never leaves half a file. Keeps links and access rights. */
function writeConfig(file, text) {
  let target = file, mode;
  try { target = fs.realpathSync(file); mode = fs.statSync(target).mode & 0o777; } catch (e) { /* a new file */ }
  const temporary = target + "." + process.pid + ".na-hook.tmp";
  try {
    fs.writeFileSync(temporary, text, { encoding: "utf8", mode });
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
    fs.writeFileSync(target, text, "utf8");   // Windows does not replace a file that another program holds open
  }
}

/** Copy the config next to itself before it changes. Returns the copy's path, or null for an empty config. */
function backupConfig(client, text) {
  if (!text) return null;
  fs.writeFileSync(client.configPath + ".na-hook.bak", text, "utf8");
  return client.configPath + ".na-hook.bak";
}

/**
 * Configure one client. Returns {id, ok, path, how, existed?, error?, snippet?}.
 * dryRun only reports what would change. backup: a copy already made for this change; it is not written again.
 */
function configureClient(client, cmdParts, { scope = "user", dryRun = false, useCli = true, backup = null } = {}) {
  let text = "";
  try { text = readConfig(client); }
  catch (e) { return { id: client.id, name: client.name, ok: false, path: client.configPath, error: "cannot read: " + e.message }; }
  if (!dryRun && useCli && client.cli) {
    backup = backup || backupConfig(client, text);
    const r = viaAgentCli(client, cmdParts, scope);
    if (r && r.ok) return { id: client.id, name: client.name, ok: true, path: client.configPath, how: r.how, backup };
    // The CLI, or the agent itself, may have changed the file meanwhile.
    try { text = readConfig(client); }
    catch (e) { return { id: client.id, name: client.name, ok: false, path: client.configPath, error: "cannot read: " + e.message, backup }; }
  }
  const r = client.format === "jsonc" && text.trim()
    ? { ok: false, error: client.configPath + " is JSONC (may contain comments). Not modified.", snippet: mergeMcpConfig("", client, cmdParts).text }
    : mergeMcpConfig(text, client, cmdParts);
  if (!r.ok) return { id: client.id, name: client.name, ok: false, path: client.configPath, error: r.error, snippet: r.snippet };
  if (!dryRun) {
    fs.mkdirSync(path.dirname(client.configPath), { recursive: true });
    backup = backup || backupConfig(client, text);
    writeConfig(client.configPath, r.text);
  }
  return { id: client.id, name: client.name, ok: true, path: client.configPath, how: dryRun ? "dry-run" : "file", existed: r.existed, backup };
}

/** configureClient, then read the config again: ok only when the agent really has this command. */
function connectClient(client, cmdParts, { useCli = true } = {}) {
  let result = configureClient(client, cmdParts, { useCli });
  const connected = () => agentStatus(client, cmdParts).status === "connected";
  // An agent's CLI may say yes and write elsewhere, or nothing: write the file ourselves.
  if (result.ok && result.how !== "file" && !connected()) result = configureClient(client, cmdParts, { useCli: false, backup: result.backup });
  return result.ok && !connected() ? { ...result, ok: false, error: "the entry is not in " + client.configPath } : result;
}

/** Remove na-hook from one client. Returns {id, name, ok, path, how, backup?, error?}. */
function disconnectClient(client, { useCli = true } = {}) {
  const base = { id: client.id, name: client.name, path: client.configPath };
  let text;
  try { text = readConfig(client); } catch (e) { return { ...base, ok: false, error: "cannot read: " + e.message }; }
  const removed = removeMcpConfig(text, client);
  if (!removed.ok) return { ...base, ok: false, error: removed.error };
  if (!removed.existed) return { ...base, ok: true, how: "none", backup: null };
  const backup = backupConfig(client, text);
  if (useCli && client.cli) {
    const r = viaAgentCli(client, [], "user", { remove: true });
    if (r?.ok && readMcpEntry(readConfig(client), client).state === "none") return { ...base, ok: true, how: r.how, backup };
  }
  // The CLI may have rewritten the file: start again from what is there now.
  const now = removeMcpConfig(readConfig(client), client);
  if (!now.ok) return { ...base, ok: false, error: now.error, backup };
  if (now.existed) writeConfig(client.configPath, now.text);
  return { ...base, ok: true, how: "file", backup };
}

/** Resolve the clients to configure for `--agent` (id, comma list or "all") and an optional project dir. */
function selectClients(agentArg, { projectDir = null, home, env, platform } = {}) {
  const table = agentTable(home, env, platform);
  const ids = String(agentArg || "").split(",").map(s => s.trim()).filter(Boolean);
  const known = table.map(a => a.id);
  const unknown = ids.filter(id => id !== "all" && !known.includes(id));
  if (unknown.length) throw new Error("unknown agent: " + unknown.join(", ") + " (known: " + known.join(", ") + ", all)");
  let agents;
  if (projectDir) {
    agents = ids.includes("all") || !ids.length ? table.filter(a => a.project) : table.filter(a => ids.includes(a.id));
    const noProject = agents.filter(a => !a.project);
    if (noProject.length) throw new Error(noProject.map(a => a.id).join(", ") + " has no project-level MCP config; omit --project");
    return agents.map(a => clientFor(a, a.project(projectDir)));
  }
  agents = ids.includes("all") ? table.filter(a => a.detect.some(exists)) : table.filter(a => ids.includes(a.id));
  return agents.map(a => clientFor(a, a.user));
}

// ---- skills ------------------------------------------------------------

function bundledSkills() {
  return fs.readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter(e => e.isDirectory() && exists(path.join(SKILLS_DIR, e.name, "SKILL.md"))).map(e => e.name).sort();
}

const SKILL_TARGETS = ["claude", "agents"];

/** Skill folders for a target set: claude -> .claude/skills, agents -> .agents/skills (Codex, opencode, Gemini CLI, ...). */
function skillRoots({ dir = null, global = false, targets = SKILL_TARGETS, home = os.homedir() } = {}) {
  const bad = targets.filter(t => !SKILL_TARGETS.includes(t));
  if (bad.length) throw new Error("unknown skill target: " + bad.join(", ") + " (known: " + SKILL_TARGETS.join(", ") + ")");
  if (global) {
    return targets.flatMap(t => t === "claude" ? [path.join(home, ".claude", "skills")]
      : [path.join(home, ".agents", "skills"), path.join(home, ".codex", "skills")]);
  }
  const base = path.resolve(dir || process.cwd());
  return targets.map(t => path.join(base, t === "claude" ? ".claude" : ".agents", "skills"));
}

/** Copy the bundled skills into each root (overwrites only na-hook's own skill folders). */
function installSkills({ dir = null, global = false, targets = SKILL_TARGETS, home, dryRun = false } = {}) {
  const roots = skillRoots({ dir, global, targets, home });
  const skills = bundledSkills();
  for (const root of roots) {
    for (const name of skills) {
      const from = path.join(SKILLS_DIR, name), to = path.join(root, name);
      if (dryRun) continue;
      fs.mkdirSync(to, { recursive: true });
      for (const file of fs.readdirSync(from)) {
        const src = path.join(from, file);
        if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(to, file));
      }
    }
  }
  return { skills, roots };
}

module.exports = { readMcpEntry, agentStatus, pointsTo, removeMcpConfig, connectClient, disconnectClient, entryFor, agentTable, detectMcpClients, callingAgent, defaultMcpCommand, normalizeMcpCommand, mergeMcpConfig, configureClient,
  selectClients, bundledSkills, installSkills, skillRoots, SKILLS_DIR, SKILL_TARGETS, tomlSection };
