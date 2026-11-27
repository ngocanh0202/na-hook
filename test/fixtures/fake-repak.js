// Minimal stand-in for repak used by test/unreal.js (orchestration only).
// "pak" = JSON { version, files: { "Project/Content/...": base64 } }.
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
const cmd = a[0];
if (cmd === "info") { const p = JSON.parse(fs.readFileSync(a[1], "utf8")); console.log("mount point: ../../../\nversion: " + p.version); process.exit(0); }
if (cmd === "unpack") {
  const p = JSON.parse(fs.readFileSync(a[1], "utf8")), out = a[a.indexOf("-o") + 1];
  for (const [rel, b64] of Object.entries(p.files)) {
    if (!/^[^/]+\/Content\/Localization\//.test(rel)) continue;
    const f = path.join(out, ...rel.split("/")); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(b64, "base64"));
  }
  process.exit(0);
}
if (cmd === "pack") {
  const dir = a[1], out = a[2], version = a[a.indexOf("--version") + 1], files = {};
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files[path.relative(dir, f).split(path.sep).join("/")] = fs.readFileSync(f).toString("base64"); } })(dir);
  fs.writeFileSync(out, JSON.stringify({ version, files })); process.exit(0);
}
console.error("fake-repak: unsupported " + a.join(" ")); process.exit(2);
