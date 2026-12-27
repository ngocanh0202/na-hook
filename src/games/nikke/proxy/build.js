"use strict";
// Maintainer tool: rebuild the bundled sqlite3.dll proxy. Players use the committed sqlite3.dll.
//   node src/games/nikke/proxy/build.js [--exports <the game's own sqlite3.dll>]
// Compiler: Zig (python -m pip install ziglang) through NA_HOOK_PYTHON, or MinGW-w64 on PATH.
// --exports rewrites the .def file from the game's library: same names and ordinals, everything
// but the three open functions forwarded to sqlite3_orig.dll.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { peExports } = require("./pe-exports");

const OWN = new Set(["sqlite3_open", "sqlite3_open16", "sqlite3_open_v2"]);
const file = name => path.join(__dirname, name);

function defFile(entries) {
  return "LIBRARY sqlite3\nEXPORTS\n" + entries.map(({ name, ordinal }) =>
    "  " + name + (OWN.has(name) ? "" : "=sqlite3_orig." + name) + " @" + ordinal).join("\n") + "\n";
}

function main(argv) {
  const at = argv.indexOf("--exports");
  if (at >= 0) fs.writeFileSync(file("nikke_sqlite_proxy.def"), defFile(peExports(fs.readFileSync(argv[at + 1]))));
  const args = ["-O2", "-Wall", "-Wextra", "-shared", "-s", "-o", file("sqlite3.dll"), file("nikke_sqlite_proxy.c"), file("nikke_sqlite_proxy.def")];
  const python = process.env.NA_HOOK_PYTHON || "python";
  const attempts = [[python, ["-m", "ziglang", "cc", "-target", "x86_64-windows-gnu", ...args]], ["x86_64-w64-mingw32-gcc", args]];
  for (const [command, options] of attempts) {
    const result = spawnSync(command, options, { encoding: "utf8" });
    if (result.status === 0) {
      fs.rmSync(file("nikke_sqlite_proxy.lib"), { force: true });
      return console.log("built " + file("sqlite3.dll"));
    }
    console.error(command + ": " + (result.error?.message || result.stderr.trim()));
  }
  process.exitCode = 1;
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { defFile };
