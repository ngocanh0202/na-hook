"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { resolveWithin } = require("../core/project");

function executable(pid) {
  if (process.platform !== "win32") return fs.readlinkSync("/proc/" + pid + "/exe");
  const shell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  return execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Process -Id " + pid + ").Path"],
    { encoding: "utf8", windowsHide: true, timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
}

// Bind to an existing session only. Missing identity (including elevated proxies) means OCR only.
function createLiveHook(app, lookup = executable) {
  const { project, fc } = app;
  const { session, pid } = fc;
  const capture = fc.scripts?.capture;
  const blocked = value => /nikke|reverse1999/i.test(String(value).replace(/[^a-z0-9]/gi, ""));
  if (!session || !capture || !fc.scripts.inject || !fc.injected || !project?.selected_exe ||
      !Number.isSafeInteger(pid) || pid <= 0 || !Array.isArray(fc.liveEvents) ||
      blocked(project.game_root) || blocked(project.selected_exe) || blocked(fc.target_name)) return null;
  const file = resolveWithin(project.root, project.outputs.translations);
  const exe = resolveWithin(project.game_root, project.selected_exe);
  function verify(checkPath) {
    if (app.project !== project || app.fc !== fc || fc.session !== session || session.isDetached ||
        fc.pid !== pid || fc.scripts.capture !== capture || capture.isDestroyed ||
        !fc.injected?.file || path.relative(file, fc.injected.file) !== "")
      throw Error("Phiên Hook đã thay đổi.");
    if (checkPath) {
      const actual = lookup(pid);
      if (!actual || !path.isAbsolute(actual) || blocked(actual) || path.relative(exe, actual) !== "" ||
          blocked(fs.realpathSync(actual))) throw Error("Không xác minh được game.");
    }
  }
  try { verify(true); } catch { return null; }
  let queue = Promise.resolve();
  return {
    events(after = 0) {
      verify(false);
      return { events: fc.liveEvents.filter(item => item.id > after) };
    },
    reload() {
      const next = queue.then(async () => {
        verify(true);
        const { enc, font } = fc.injected;
        await app.injectFile(file, enc, font);
        verify(false);
      });
      queue = next.catch(() => {});
      return next;
    },
  };
}
module.exports = { createLiveHook };
