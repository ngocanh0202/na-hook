"use strict";
// The AI agents on this machine and their na-hook entry, for the desktop app. User-level configs only.
// Changes run in a worker: the agents' own CLIs are called synchronously and may take a while.

const setup = require("../cli/agent-setup");
const { AppError } = require("./errors");

const exists = file => { try { return require("node:fs").existsSync(file); } catch { return false; } };

function clientOf(id) {
  if (!setup.agentTable().some(agent => agent.id === id)) throw new AppError("BAD_REQUEST", "unknown agent: " + id);
  return setup.selectClients(id)[0];
}

function listAgents(ownCommand) {
  return setup.agentTable().map(agent => {
    const client = clientOf(agent.id), detected = agent.detect.some(exists);
    const now = detected ? setup.agentStatus(client, ownCommand) : { status: "none", command: [], env: {} };
    return { id: agent.id, name: agent.name, detected, status: now.status, path: client.configPath, command: now.command,
      env_names: Object.keys(now.env),   // values may be secrets
      snippet: client.type === "toml" ? setup.tomlSection(ownCommand) : JSON.stringify(setup.entryFor(client.type, ownCommand), null, 2) };
  });
}

function changed(result) {
  if (!result.ok) throw new AppError("AGENT_CONFIG", result.error, { path: result.path, snippet: result.snippet || null });
  return { id: result.id, path: result.path, how: result.how, backup: result.backup || null };
}

const tasks = {
  "agents.connect": ({ id, command }) => changed(setup.connectClient(clientOf(id), command)),
  "agents.disconnect": ({ id }) => changed(setup.disconnectClient(clientOf(id))),
};

function agentMethods() {
  // Stopping halfway would leave an agent without its entry: its CLI removes the old one before adding the new one.
  const whole = { finish: true };
  const own = ctx => ctx.state.mcpCommand || setup.defaultMcpCommand();
  return {
    "agents.list": (params, ctx) => listAgents(own(ctx)),
    "agents.connect": ({ id }, ctx) => { clientOf(id); return ctx.run("agents.connect", { id, command: own(ctx) }, whole).promise; },
    "agents.disconnect": ({ id }, ctx) => { clientOf(id); return ctx.run("agents.disconnect", { id }, whole).promise; },
    async "agents.check"({ id }, ctx) {
      const now = setup.agentStatus(clientOf(id), own(ctx));
      if (!now.command.length) throw new AppError("NOT_CONNECTED", "no na-hook command in the config of " + id);
      return require("./mcp-check").checkMcp(now.command, { env: now.env });
    },
  };
}

module.exports = { tasks, agentMethods, clientOf };
