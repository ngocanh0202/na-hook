"use strict";
// Run by the uninstaller: take na-hook out of the agents that point at this app, and only those.
//   disconnect.js --count   exit code = 10 + how many agents point here (1 is Node's own code for a crash)
//   disconnect.js           exit code = how many could not be changed
const fs = require("fs");
const path = require("path");

const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, "current.json"), "utf8").replace(/^\uFEFF/, ""));
const setup = require(path.join(__dirname, "versions", version, "src", "cli", "agent-setup.js"));
const own = [process.execPath, path.join(__dirname, "mcp.js")];
const mine = setup.selectClients("all").filter(client => setup.pointsTo(client, own));
if (process.argv.includes("--count")) process.exitCode = 10 + mine.length;
else process.exitCode = mine.filter(client => { try { return !setup.disconnectClient(client).ok; } catch { return true; } }).length;
