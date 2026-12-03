#!/usr/bin/env node
"use strict";
// MCP entry used by the Claude Code plugin. The plugin folder is a plain copy
// of the repository without node_modules, so prefer a real na-hook install
// (which has Frida) and fall back to this copy (static, file and release
// tools still work without Frida).
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const own = path.join(__dirname, "na-hook-mcp.js");
const win = process.platform === "win32";

function globalInstall() {
  const r = spawnSync(win ? "npm.cmd root -g" : "npm", win ? [] : ["root", "-g"], { encoding: "utf8", shell: win, timeout: 15000, windowsHide: true });
  const root = (r.stdout || "").trim();
  const bin = root && path.join(root, "na-hook", "bin", "na-hook-mcp.js");
  return bin && fs.existsSync(bin) ? bin : null;
}

function hasFrida(bin) {
  try { require.resolve("frida", { paths: [path.dirname(bin)] }); return true; } catch (e) { return false; }
}

const pinned = process.env.NA_HOOK_MCP_BIN;
if (pinned && fs.existsSync(pinned)) require(pinned);
else if (hasFrida(own)) require(own);                         // dev checkout with node_modules
else {
  const installed = globalInstall();
  if (installed) require(installed);
  else if (process.env.NA_HOOK_PLUGIN_NO_NPX === "1") require(own);
  else {
    // npx downloads na-hook (with Frida) once and caches it.
    const child = spawn(win ? "npx.cmd -y na-hook mcp" : "npx", win ? [] : ["-y", "na-hook", "mcp"],
      { stdio: "inherit", shell: win, windowsHide: true });
    let started = false;
    const timer = setTimeout(() => { started = true; }, 5000);
    child.on("error", () => { clearTimeout(timer); require(own); });
    child.on("exit", code => {
      clearTimeout(timer);
      if (!started && code) { process.stderr.write("na-hook: npx failed, using the plugin copy (no Frida)\n"); require(own); }
      else process.exit(code || 0);
    });
  }
}
