"use strict";
// A temporary https address from Cloudflare (`cloudflared tunnel --url`): no account, a new address every time.

const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { RemoteError } = require("./errors");

const DOWNLOAD_PAGE = "https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/";
const WINGET = ["winget", "install", "--id", "Cloudflare.cloudflared", "-e", "--accept-source-agreements", "--accept-package-agreements", "--disable-interactivity"];
const START_TIMEOUT = 30000;
const PUBLISH_TIMEOUT = 120000;
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };

/** The program, or null. A fresh install is not in this process's PATH yet, so its usual folders are looked at too. */
function findCloudflared(env = process.env, platform = process.platform) {
  const name = platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const dirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  if (platform === "win32") {
    for (const base of [env["ProgramFiles(x86)"], env.ProgramFiles]) if (base) dirs.push(path.join(base, "cloudflared"));
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
  }
  return dirs.map(dir => path.join(dir, name)).find(isFile) || null;
}

function canInstall() {
  if (process.platform !== "win32") return false;
  const check = spawnSync("winget", ["--version"], { windowsHide: true, timeout: 15000 });
  return !check.error && check.status === 0;
}

/** Only after the user agreed. May show a Windows prompt. */
function installCloudflared({ command = WINGET, find = findCloudflared } = {}) {
  return new Promise((resolve, reject) => {
    let tail = "";
    const failed = detail => reject(new RemoteError("TUNNEL_INSTALL", detail));
    const child = spawn(command[0], command.slice(1), { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { tail = (tail + text).slice(-400); });
    child.on("error", error => failed(error.message));
    child.on("close", status => { const file = find(); if (file) resolve(file); else failed("winget " + status + ": " + tail.replace(/\s+/g, " ").trim()); });
  });
}

/** Whether the name of a new tunnel exists yet. Asked over HTTPS: a "no" from the usual resolver would stay in this computer's cache. */
function isPublished(hostname) {
  return new Promise(resolve => {
    const req = https.get("https://cloudflare-dns.com/dns-query?type=A&name=" + encodeURIComponent(hostname), { headers: { Accept: "application/dns-json", "User-Agent": "na-hook" }, timeout: 5000 }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", part => { text += part; }).on("end", () => { try { resolve(JSON.parse(text).Answer?.length > 0); } catch { resolve(false); } }).on("error", () => resolve(false));
    });
    req.on("timeout", () => req.destroy()).on("error", () => resolve(false));
  });
}

/** -> { address, ended: Promise (it stopped by itself), close() } */
async function startTunnel(port, { command, timeout = START_TIMEOUT, publishTimeout = PUBLISH_TIMEOUT, published = isPublished, configDir = path.join(os.homedir(), ".cloudflared") } = {}) {
  // cloudflared refuses a temporary address when it finds a configuration of the user's own.
  const config = ["config.yml", "config.yaml"].map(name => path.join(configDir, name)).find(isFile);
  if (config) throw new RemoteError("TUNNEL_CONFIG", config);
  const [file, ...first] = command || [findCloudflared()];
  if (!file) throw new RemoteError("TUNNEL_MISSING");
  const child = spawn(file, [...first, "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + port], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const stop = () => { child.kill(); };
  process.once("exit", stop);
  let gone;
  const ended = new Promise(resolve => { gone = resolve; });
  child.on("close", () => { process.removeListener("exit", stop); gone(); });
  const address = await new Promise((resolve, reject) => {
    let output = "", found = null;
    const fail = detail => { clearTimeout(timer); stop(); reject(new RemoteError("TUNNEL_FAILED", detail)); };
    const last = () => output.trim().split("\n").pop().trim().slice(0, 300);
    const timer = setTimeout(() => fail(last() || "timeout"), timeout);
    child.on("error", error => fail(error.message));
    child.on("close", () => fail(last()));
    child.stderr.setEncoding("utf8").on("data", text => {
      output = (output + text).slice(-20000);
      // api.trycloudflare.com only appears in error messages. The address works once a connection is registered.
      found ||= output.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0];
      if (found && /Registered tunnel connection/.test(output)) { clearTimeout(timer); resolve(found); }
    });
  });
  // Cloudflare may take minutes to publish the name, or fail to (cloudflared issue 1835). A code with a dead address helps nobody.
  let running = true;
  ended.then(() => { running = false; });
  for (const end = Date.now() + publishTimeout; !await published(new URL(address).hostname);) {
    if (!running) throw new RemoteError("TUNNEL_FAILED", "cloudflared stopped");
    if (Date.now() >= end) { stop(); await ended; throw new RemoteError("TUNNEL_NOT_PUBLISHED"); }
    await new Promise(resolve => setTimeout(resolve, Math.min(3000, publishTimeout / 4)));
  }
  return { address, ended, close: () => { stop(); return ended; } };
}

module.exports = { DOWNLOAD_PAGE, findCloudflared, canInstall, installCloudflared, startTunnel };
