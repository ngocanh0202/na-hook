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

/** Replace (or append) the [mcp_servers.na-hook] table of a Codex config.toml. */
function mergeToml(raw, cmdParts) {
  const section = tomlSection(cmdParts);
  const lines = raw.split(/\r?\n/);
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:${SERVER}|"${SERVER}")\\s*\\]\\s*$`);
  const start = lines.findIndex(l => header.test(l));
  if (start < 0) {
    const body = raw.replace(/\s*$/, "");
    return { ok: true, text: (body ? body + "\n\n" : "") + section, existed: false };
  }
  let end = start + 1;
  // the table ends at the next header that is not one of its own sub-tables (e.g. [mcp_servers.na-hook.env])
  while (end < lines.length && !(/^\s*\[/.test(lines[end]) && !new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:${SERVER}|"${SERVER}")\\.`).test(lines[end]))) end++;
  const out = lines.slice(0, start).concat(section.replace(/\n$/, "").split("\n"), lines[end] !== undefined ? [""] : [], lines.slice(end));
  return { ok: true, text: out.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "") + "\n", existed: true };
}

function quoteForShell(arg) {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : '"' + String(arg).replace(/"/g, '\\"') + '"';
}

/** Ask the agent's own CLI to register the server (safe while the agent runs). */
function viaAgentCli(client, cmdParts, scope) {
  if (!client.cli || scope !== "user") return null;
  const run = args => spawnSync(process.platform === "win32" ? [client.cli, ...args].map(quoteForShell).join(" ") : client.cli,
    process.platform === "win32" ? [] : args, { shell: process.platform === "win32", encoding: "utf8", timeout: 60000, windowsHide: true });
  const probe = run(["--version"]);
  if (probe.error || probe.status !== 0) return null;
  if (client.id === "claude-code") {
    run(["mcp", "remove", SERVER, "--scope", "user"]);
    const r = run(["mcp", "add", "--scope", "user", SERVER, "--", ...cmdParts]);
    return { ok: r.status === 0, how: "claude mcp add --scope user", output: (r.stdout || "") + (r.stderr || "") };
  }
  if (client.id === "codex") {
    run(["mcp", "remove", SERVER]);
    const r = run(["mcp", "add", SERVER, "--", ...cmdParts]);
    return { ok: r.status === 0, how: "codex mcp add", output: (r.stdout || "") + (r.stderr || "") };
  }
  return null;
}

/**
 * Configure one client. Returns {id, ok, path, how, existed?, error?, snippet?}.
 * dryRun only reports what would change.
 */
function configureClient(client, cmdParts, { scope = "user", dryRun = false, useCli = true } = {}) {
  if (!dryRun && useCli) {
    const r = viaAgentCli(client, cmdParts, scope);
    if (r && r.ok) return { id: client.id, name: client.name, ok: true, path: client.configPath, how: r.how };
  }
  let text = "";
  try { text = exists(client.configPath) ? fs.readFileSync(client.configPath, "utf8") : ""; }
  catch (e) { return { id: client.id, name: client.name, ok: false, path: client.configPath, error: "cannot read: " + e.message }; }
  const r = client.format === "jsonc" && text.trim()
    ? { ok: false, error: client.configPath + " is JSONC (may contain comments). Not modified.", snippet: mergeMcpConfig("", client, cmdParts).text }
    : mergeMcpConfig(text, client, cmdParts);
  if (!r.ok) return { id: client.id, name: client.name, ok: false, path: client.configPath, error: r.error, snippet: r.snippet };
  if (!dryRun) {
    fs.mkdirSync(path.dirname(client.configPath), { recursive: true });
    if (text) fs.writeFileSync(client.configPath + ".na-hook.bak", text, "utf8");
    fs.writeFileSync(client.configPath, r.text, "utf8");
  }
  return { id: client.id, name: client.name, ok: true, path: client.configPath, how: dryRun ? "dry-run" : "file", existed: r.existed,
    backup: text && !dryRun ? client.configPath + ".na-hook.bak" : null };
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

module.exports = { agentTable, detectMcpClients, callingAgent, defaultMcpCommand, normalizeMcpCommand, mergeMcpConfig, configureClient,
  selectClients, bundledSkills, installSkills, skillRoots, SKILLS_DIR, SKILL_TARGETS, tomlSection };
