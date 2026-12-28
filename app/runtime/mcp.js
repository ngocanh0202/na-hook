"use strict";
// The fixed MCP entry point that AI agents are configured with. It starts the na-hook version named in
// current.json, so an app update never has to touch an agent's config.
const fs = require("fs");
const path = require("path");

let version;
try { version = JSON.parse(fs.readFileSync(path.join(__dirname, "current.json"), "utf8").replace(/^\uFEFF/, "")).version; } catch { /* reported below */ }
const entry = typeof version === "string" && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)
  ? path.join(__dirname, "versions", version, "bin", "na-hook-mcp.js") : null;
if (!entry || !fs.existsSync(entry)) {
  console.error("na-hook: the app's runtime is damaged (" + path.join(__dirname, "current.json") + "). Reinstall na-hook Studio.");
  process.exit(1);
}
require(entry);
