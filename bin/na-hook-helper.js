#!/usr/bin/env node
"use strict";
// Internal, non-interactive elevated helper entrypoint (UAC-launched by bin via
// Start-Process -Verb RunAs). Reads a JSON config (token, pipe, version, ...) and runs the
// elevated helper: net server -> one authenticated client -> controller dispatch.
const fs = require("fs");
const net = require("net");
const { ElevatedHelper } = require("../src/runtime/elevated-helper");
const { FridaCtrl } = require("../src/runtime/frida-ctrl");

async function run(configPath) {
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const controller = new FridaCtrl();
  const helper = new ElevatedHelper({
    controller,
    net,
    token: config.token,
    version: config.version,
    pipe: config.pipe,
    frameLimit: config.frameLimit,
    allowed: config.allowed,
    gameRoot: config.gameRoot,
    workDir: config.workDir,
    initial: config.initial,
    connectionTimeoutMs: config.connectionTimeoutMs,
  });
  const server = await helper.start();
  // Block until the helper tears down: the server closes when the accepted client disconnects.
  await new Promise((resolve) => {
    const onClose = () => { server.removeListener("close", onClose); resolve(); };
    server.once("close", onClose);
  });
  try { if (typeof controller.stop === "function") await controller.stop(); } catch (e) {}
  process.exit(0);
}

function main() {
  const configPath = process.argv[2];
  if (!configPath) {
    console.error(JSON.stringify({ error: { code: "MISSING_CONFIG", message: "na-hook-helper: a JSON config path is required" } }));
    process.exit(2);
  }
  return run(configPath).catch((e) => {
    console.error(JSON.stringify({ error: { code: "HELPER_FAILED", message: String((e && e.message) || e) } }));
    process.exit(1);
  });
}

if (require.main === module) main();
module.exports = { run };
