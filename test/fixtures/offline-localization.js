"use strict";

const path = require("node:path");
const { spawnSync } = require("node:child_process");

function compileOfflineApp(destination, { icon } = {}) {
  const framework = process.arch === "ia32" ? "Framework" : "Framework64";
  const compiler = path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", framework, "v4.0.30319", "csc.exe");
  const source = path.join(__dirname, "offline-localization-app.cs");
  const args = ["/nologo", "/platform:x64", "/out:" + destination];
  if (icon) args.push("/win32icon:" + icon);
  const result = spawnSync(compiler, [...args, source], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(result.error?.message || result.stdout + result.stderr);
  return destination;
}

module.exports = { compileOfflineApp };
