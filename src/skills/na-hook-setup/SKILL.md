---
name: na-hook-setup
description: Use when the na-hook MCP tools are missing or broken in the agent, or the user asks to install / configure na-hook (MCP server, skills) for Claude Code, Codex, Claude Desktop, VS Code, Cursor, opencode, Gemini CLI or Windsurf.
---

# Install and configure na-hook for an agent

na-hook ships a CLI (`na-hook`) and an MCP server (`na-hook mcp`). Node.js 16+ is required; Windows for Frida/injection.

## 1. Get the CLI

- Installed: `na-hook --version` prints the version.
- Otherwise: `npm install -g na-hook` (or run every command below as `npx -y na-hook ...`).
- Update: compare `npm view na-hook version` with `na-hook --version`; `npm i -g na-hook@latest` (ask the user to close agents that run the na-hook MCP server first, otherwise Windows may report EBUSY/EPERM), then `na-hook skills install --global` and `na-hook skills install <project dir>` to refresh the copied skills. The MCP config does not need to change.

## 2. Register the MCP server — non-interactive, agent-friendly

```
na-hook mcp-config --list --json                 # agents found on this machine + the server command
na-hook mcp-config --agent <id>                  # one agent; ids: claude-code, claude-desktop, codex, vscode, cursor, opencode, gemini, windsurf
na-hook mcp-config --agent all                   # every detected agent
na-hook mcp-config --project <dir> --agent <id>  # project-level config (.mcp.json, .vscode/mcp.json, .cursor/mcp.json, .codex/config.toml, ...)
na-hook mcp-config --agent <id> --dry-run --json # show what would change
na-hook mcp-config --agent <id> --print          # only print the snippet
```

Inside Claude Code / Codex / opencode / Gemini CLI / Cursor the calling agent is detected from the environment, so `na-hook mcp-config` alone configures that agent. Claude Code and Codex are registered through their own CLIs (`claude mcp add --scope user`, `codex mcp add`) when available, so the change is safe while they run. Other agents' JSON/TOML files are merged, with a `.na-hook.bak` backup; files with comments are never rewritten (a snippet is printed instead).

Exit code 2 with `"no --agent given"` means: pick one of the listed ids and rerun with `--agent`.

After registering, the user must restart the agent (or open a new session) to load the server. Tell them so.

## 3. Install the skills

```
na-hook skills install --global          # ~/.claude/skills, ~/.agents/skills, ~/.codex/skills
na-hook skills install <project dir>     # <dir>/.claude/skills and <dir>/.agents/skills
na-hook setup --agent <id|all>           # MCP config + global skills in one step
na-hook setup --project <dir>            # project-level MCP config + project skills
```

`na-hook project init --game <dir>` and the MCP `project_init` tool also install the skills into the project folder (`--no-skills` to skip). Claude Code users can instead install the plugin: `/plugin marketplace add ngocanh0202/na-hook` then `/plugin install na-hook@na-hook`.

## 4. Check

`na-hook mcp-config --list` shows the agent; in the agent, the tool `project_status` exists. If the MCP server does not start, run the printed command by hand (`node <path>/na-hook-mcp.js`): it must wait on stdin without errors.
