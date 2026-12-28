// A repak that never finishes: says it started, then waits to be stopped.
require("fs").writeFileSync(process.env.NA_HOOK_TEST_MARK, String(process.pid));
setInterval(() => {}, 1000);
