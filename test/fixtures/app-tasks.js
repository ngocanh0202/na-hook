"use strict";
// Extra worker tasks for test/app-server.js (loaded through NA_HOOK_APP_TEST_TASKS).
const { spawn } = require("node:child_process");
module.exports = {
  echo: payload => payload,
  crash: () => { console.error("boom detail"); process.exit(3); },
  sleep: async (payload, { log }) => {
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    log("child " + child.pid);
    await new Promise(() => {});
  },
};
