"use strict";
// Inventory scanner / manifest / query engine tests. Run: node test/inventory.js
const fs = require("fs"), os = require("os"), path = require("path");
const fsp = fs.promises;
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; console.log("  ok   " + msg); } else { fail++; console.log("  FAIL " + msg); } }
async function throwsAsync(fn) { try { await fn(); return null; } catch (e) { return e; } }

const inventory = require("../src/core/inventory");

// ---------------- temp corpus: root + nested dir with spaces and Vietnamese chars ----------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), "nahook inv "));
const game = path.join(root, "Phòng Thí Nghiệm");
fs.mkdirSync(game);
const nested = path.join(game, "Thư Mục");
fs.mkdirSync(nested);
const W = (n) => Buffer.alloc(n, 65);
fs.writeFileSync(path.join(game, "Game.EXE"), W(1234));
fs.writeFileSync(path.join(game, "engine.dll"), W(5678));
fs.writeFileSync(path.join(game, "a.pak"), W(99));
fs.writeFileSync(path.join(game, "Game.locres"), W(42));
fs.writeFileSync(path.join(game, "font.TTF"), W(2048));
fs.writeFileSync(path.join(game, "settings.json"), W(12));
fs.writeFileSync(path.join(game, "image.png"), W(4096));
fs.writeFileSync(path.join(game, "noextension"), W(7));
fs.writeFileSync(path.join(game, "readme.txt"), W(33));
fs.writeFileSync(path.join(nested, "readme.txt"), W(44));
fs.writeFileSync(path.join(game, "zero"), Buffer.alloc(0));

const EXPECTED_PATHS = ["Game.EXE","Game.locres","Thư Mục/readme.txt","a.pak","engine.dll","font.TTF","image.png","noextension","readme.txt","settings.json","zero"];
const EXPECTED_FILES = 11;
const EXPECTED_BYTES = 13293; // 1234+5678+99+42+2048+12+4096+7+33+44+0

function synthFile(name, rel, size_bytes, extra) {
  const e = (() => { const i = String(rel).lastIndexOf("."); return i > 0 ? String(rel).slice(i).toLowerCase() : ""; })();
  return Object.assign({ name, path: rel, extension: e, kind: "other", size_bytes: size_bytes || 0, mtime: (extra && extra.mtime) || new Date(2026, 0, 1, 0, 0, 0).toISOString(), depth: (extra && extra.depth) || 0 }, extra || {});
}
function synthManifest(files) {
  return { schema_version: 1, scan_id: "scan_synth", root: "/tmp/synth", started_at: new Date().toISOString(), completed_at: new Date().toISOString(), duration_ms: 1, summary: { files: files.length, symlinks: 0, directories: 0, total_bytes: 0, kinds: {}, extensions: {} }, directories: [], files, errors: [] };
}

(async () => {
  // ================= Step 1: scanner + classification =================
  const m = await inventory.scanInventory(game);
  ok(m.schema_version === 1, "scan: schema_version is 1");
  ok(typeof m.scan_id === "string" && m.scan_id.length > 0, "scan: random scan_id");
  ok(m.root === game, "scan: root is the resolved absolute path");
  ok(!isNaN(Date.parse(m.started_at)) && !isNaN(Date.parse(m.completed_at)), "scan: ISO timestamps");
  ok(typeof m.duration_ms === "number" && m.duration_ms >= 0, "scan: duration_ms");
  ok(JSON.stringify(m.files.map((f) => f.path)) === JSON.stringify(EXPECTED_PATHS), "scan: exact relative paths + deterministic ordering");
  ok(m.files.length === EXPECTED_FILES, "scan: total regular-file count is " + EXPECTED_FILES);
  ok(m.summary.files === EXPECTED_FILES, "scan: summary file count");
  ok(m.summary.total_bytes === EXPECTED_BYTES, "scan: exact total regular-file bytes");
  ok(m.summary.directories === 1, "scan: directory count");
  ok(JSON.stringify(m.directories) === JSON.stringify(["Thư Mục"]), "scan: directory recorded");
  ok(m.files.find((f) => f.path === "Game.EXE").extension === ".exe", "scan: uppercase extension lowercased to dot+lowercase");
  ok(m.files.find((f) => f.path === "font.TTF").extension === ".ttf", "scan: font.TTF lowercased to .ttf");
  ok(m.files.find((f) => f.path === "Game.locres").extension === ".locres", "scan: Game.locres keeps lowercase extension");
  ok(m.files.find((f) => f.path === "noextension").extension === "", "scan: extensionless file -> empty extension");
  ok(m.files.find((f) => f.path === "Game.EXE").kind === "executable", "scan: .exe -> executable");
  ok(m.files.find((f) => f.path === "engine.dll").kind === "library", "scan: .dll -> library");
  ok(m.files.find((f) => f.path === "a.pak").kind === "archive", "scan: .pak -> archive");
  ok(m.files.find((f) => f.path === "Game.locres").kind === "localization", "scan: .locres -> localization");
  ok(m.files.find((f) => f.path === "font.TTF").kind === "font", "scan: .ttf -> font");
  ok(m.files.find((f) => f.path === "settings.json").kind === "config", "scan: .json -> config");
  ok(m.files.find((f) => f.path === "image.png").kind === "media", "scan: .png -> media");
  ok(m.files.find((f) => f.path === "noextension").kind === "other", "scan: extensionless -> other");
  ok(m.files.find((f) => f.path === "zero").kind === "other", "scan: zero-byte file counted, kind other");
  ok(m.files.find((f) => f.path === "readme.txt").kind === "other", "scan: .txt is unmapped -> other");
  const reads = m.files.filter((f) => f.name === "readme.txt");
  ok(reads.length === 2, "scan: duplicate readme.txt basenames preserved in different directories");
  ok(reads.map((r) => r.path).sort().join("|") === "Thư Mục/readme.txt|readme.txt", "scan: duplicates keep distinct relative paths");
  ok(m.files.find((f) => f.path === "Thư Mục/readme.txt").depth === 1, "scan: depth counts parents below the root");
  ok(m.files.find((f) => f.path === "Game.EXE").depth === 0, "scan: root-level file depth is 0");
  ok(fs.readdirSync(game).length === 11, "scan: no files created inside the game tree");

  // ================= invalid root must reject clearly =================
  {
    const e = await throwsAsync(() => inventory.scanInventory(path.join(root, "missing root")));
    ok(e instanceof Error && /not a directory/.test(e.message), "scan: invalid root rejects with a clear error");
  }

  // ================= symlink root must be rejected (lstat, no following) =================
  {
    const rootLink = path.join(root, "Root Link");
    let linkedRoot = false;
    try { fs.symlinkSync(root, rootLink); linkedRoot = true; } catch (e) { /* platform denied */ }
    if (linkedRoot) {
      const eRoot = await throwsAsync(() => inventory.scanInventory(rootLink));
      ok(eRoot instanceof Error && /not a directory/.test(eRoot.message), "scan: symlink root is rejected (lstat must land on a real directory)");
    } else ok(true, "scan: symlink root skipped (platform denied creation)");
  }

  // ================= deep directory chain (iterative, no recursion) =================
  {
    const deepRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nahook deep "));
    const deepDir = path.join(deepRoot, "Deep");
    fs.mkdirSync(deepDir);
    let cur = deepDir;
    for (let i = 0; i < 200; i++) { cur = path.join(cur, "d" + i); fs.mkdirSync(cur); }
    fs.writeFileSync(path.join(cur, "deepfile"), Buffer.from("deep"));
    const mDeep = await inventory.scanInventory(deepDir);
    const deepEntry = mDeep.files.find((f) => f.name === "deepfile");
    ok(!!deepEntry && deepEntry.depth === 200, "scan: deep chain (200 levels) completed iteratively, depth correct");
    fs.rmSync(deepRoot, { recursive: true, force: true });
  }

  // ================= bounded concurrency: max simultaneous lstat never exceeds worker count =================
  {
    const origLstat = fsp.lstat;
    let active = 0, maxActive = 0;
    fsp.lstat = async function (...args) { active++; maxActive = Math.max(maxActive, active); try { return await origLstat.apply(fsp, args); } finally { active--; } };
    try {
      const mc = await inventory.scanInventory(game, { concurrency: 2 });
      ok(maxActive <= 2, "scan: max simultaneous lstat (" + maxActive + ") never exceeds concurrency 2");
      ok(mc.files.length > 0, "scan: bounded concurrency scan works");
    } finally { fsp.lstat = origLstat; }
    const md8 = await inventory.scanInventory(game, { concurrency: 8 });
    ok(md8.files.length > 0, "scan: default/bounded concurrency scan works");
  }

  // ================= symlink handling =================
  {
    const extDir = fs.mkdtempSync(path.join(os.tmpdir(), "nahook ext "));
    fs.writeFileSync(path.join(extDir, "marker.txt"), "hello");
    const linkGame = path.join(root, "Link Game");
    fs.mkdirSync(linkGame);
    fs.writeFileSync(path.join(linkGame, "Game.exe"), W(10));
    let linked = true;
    try { fs.symlinkSync(extDir, path.join(linkGame, "Game")); } catch (e) { linked = false; }
    if (linked) {
      const mLink = await inventory.scanInventory(linkGame);
      ok(!mLink.files.some((f) => f.path === "Game/marker.txt"), "scan: symlink target contents are not scanned");
      const linkEntry = mLink.files.find((f) => f.path === "Game");
      ok(!!linkEntry && linkEntry.kind === "symlink", "scan: symlink recorded as kind symlink");
      ok(mLink.summary.symlinks === 1, "scan: symlink counted in summary");
    } else ok(true, "scan: symlink skipped (platform denied creation)");
  }

  // ================= symlink entries contribute to summaries, not regular-file byte totals =================
  {
    const symDir = fs.mkdtempSync(path.join(os.tmpdir(), "nahook sym2 "));
    try {
      fs.writeFileSync(path.join(symDir, "real.dat"), W(77));
      const alias = path.join(symDir, "alias.dat");
      let linkedFile = false;
      try { fs.symlinkSync(path.join(symDir, "real.dat"), alias); linkedFile = true; } catch (e) { /* platform denied */ }
      if (linkedFile) {
        const mSym2 = await inventory.scanInventory(symDir);
        const linkSize = fs.lstatSync(alias).size;
        ok(mSym2.summary.symlinks === 1, "scan: file symlink counted in summary.symlinks");
        ok(mSym2.summary.files === 1, "scan: summary.files keeps regular-file semantics (symlink excluded from regular count)");
        ok(linkSize > 0 && mSym2.summary.total_bytes === 77, "scan: summary.total_bytes counts regular files only");
        ok(mSym2.summary.kinds && mSym2.summary.kinds.symlink && mSym2.summary.kinds.symlink.count === 1, "scan: symlink contributes to kind summary");
        ok(mSym2.summary.kinds && mSym2.summary.kinds.data && mSym2.summary.kinds.data.count === 1, "scan: regular file kind summary intact");
        ok(mSym2.summary.extensions && mSym2.summary.extensions[".dat"] && mSym2.summary.extensions[".dat"].count === 2, "scan: symlink contributes to extension summary");
        ok(mSym2.files.some((f) => f.path === "alias.dat" && f.kind === "symlink"), "scan: file symlink entry kept with kind symlink");
      } else ok(true, "scan: file symlink skipped (platform denied creation)");
    } finally { fs.rmSync(symDir, { recursive: true, force: true }); }
  }

  // ================= per-entry errors are recorded, scan continues =================
  let mErr = null;
  {
    const badDir = path.join(game, "Thư Mục");
    const origReaddir = fsp.readdir;
    let stubbed = false;
    try {
      fsp.readdir = async function (p, opts) {
        if (String(p) === badDir) { const e = new Error("ENOENT: no such file or directory"); e.code = "ENOENT"; throw e; }
        return origReaddir.call(fsp, p, opts);
      };
      stubbed = true;
      mErr = await inventory.scanInventory(game);
      ok(mErr.errors && mErr.errors.length === 1, "scan: readdir error recorded as error, not thrown");
      ok(mErr.errors && mErr.errors[0] && mErr.errors[0].path === "Thư Mục", "scan: error record keeps relative path");
      ok(mErr.files.length === 10, "scan: scan continues after per-entry error");
    } finally { if (stubbed) fsp.readdir = origReaddir; }
  }

  // ================= writeInventory: atomic, complete, parseable =================
  {
    const work = path.join(root, "work dir");
    fs.mkdirSync(work);
    const outFile = path.join(work, "inventory.json");
    const written = await inventory.writeInventory(m, outFile);
    ok(written.manifest_file === outFile, "write: manifest written with manifest_file set");
    const parsed = JSON.parse(fs.readFileSync(outFile, "utf8"));
    ok(parsed.scan_id === m.scan_id && parsed.files.length === EXPECTED_FILES, "write: complete manifest written, parseable JSON");
    ok(fs.readdirSync(work).filter((f) => f.indexOf("inventory.json.tmp") === 0).length === 0, "write: no temporary file left behind");
  }

  // ================= query engine =================
  {
    // kind filter, case-insensitive
    let q = await inventory.queryInventory(m, { kind: "EXECUTABLE" });
    ok(q.total === 1 && q.count === 1 && q.files[0].path === "Game.EXE", "query: kind filter is case-insensitive");
    q = await inventory.queryInventory(m, { kind: "Executable" });
    ok(q.total === 1, "query: kind filter matches kind name");

    // extension with/without dot, case-insensitive
    q = await inventory.queryInventory(m, { extension: "pak" });
    ok(q.total === 1 && q.files[0].path === "a.pak", "query: extension without dot matches");
    q = await inventory.queryInventory(m, { extension: ".PAK" });
    ok(q.total === 1 && q.files[0].path === "a.pak", "query: extension with dot + uppercase matches");
    q = await inventory.queryInventory(m, { extension: ".PNG" });
    ok(q.total === 1 && q.files[0].path === "image.png", "query: extension case-insensitive");

    // name_contains: case-insensitive substring
    q = await inventory.queryInventory(m, { name_contains: "readme" });
    ok(q.total === 2, "query: name_contains substring finds duplicates");
    q = await inventory.queryInventory(m, { name_contains: "README" });
    ok(q.total === 2, "query: name_contains is case-insensitive");

    // min_size inclusive
    q = await inventory.queryInventory(m, { min_size: 4096 });
    ok(q.total === 2, "query: min_size inclusive (4096 + 5678)");
    ok(q.files.some((f) => f.path === "image.png"), "query: min_size includes exactly-sized file");

    // default sort + totals
    q = await inventory.queryInventory(m);
    ok(q.total === EXPECTED_FILES && q.count === EXPECTED_FILES, "query: default query over full manifest");
    ok(q.files[0].path === "engine.dll", "query: default sort is size_desc (largest first)");

    // sort by path
    q = await inventory.queryInventory(m, { sort: "path" });
    ok(JSON.stringify(q.files.map((f) => f.path)) === JSON.stringify(EXPECTED_PATHS), "query: sort path is deterministic");

    // sort by name with relative-path tie-break
    q = await inventory.queryInventory(m, { sort: "name" });
    const readmes = q.files.filter((f) => f.name === "readme.txt");
    ok(readmes[0].path === "Thư Mục/readme.txt", "query: sort name breaks ties by relative path");

    // sort by mtime_desc with relative-path tie-break
    {
      const fm = synthFile("b.txt", "b.txt", 5, { mtime: "2026-01-02T00:00:00.000Z" });
      const fa = synthFile("a.txt", "a.txt", 5, { mtime: "2026-01-02T00:00:00.000Z" });
      const newer = synthFile("c.txt", "c.txt", 5, { mtime: "2026-06-01T00:00:00.000Z" });
      const mq = synthManifest([fm, fa, newer]);
      const qr = await inventory.queryInventory(mq, { sort: "mtime_desc" });
      ok(qr.files[0].path === "c.txt" && qr.files[1].path === "a.txt" && qr.files[2].path === "b.txt", "query: mtime_desc sorts by mtime, ties by path");
    }

    // paging: three pages, no skipping / overlap
    {
      const files7 = [
        synthFile("f1.txt", "f1.txt", 7, { kind: "config" }),
        synthFile("f2.txt", "d1/f2.txt", 8, { kind: "data" }),
        synthFile("f3.txt", "d2/f3.txt", 9, { kind: "config" }),
        synthFile("f4.txt", "f4.txt", 10, { kind: "data" }),
        synthFile("f5.txt", "d3/f5.txt", 11, { kind: "config" }),
        synthFile("f6.txt", "f6.txt", 12, { kind: "data" }),
        synthFile("f7.txt", "d4/f7.txt", 13, { kind: "config" }),
      ];
      const man7 = synthManifest(files7);
      const p1 = await inventory.queryInventory(man7, { limit: 3 });
      ok(p1.total === 7 && p1.count === 3 && p1.next_offset === 3, "query: page 1 -> total/count/next_offset");
      const p2 = await inventory.queryInventory(man7, { offset: 3, limit: 3 });
      ok(p2.count === 3 && p2.next_offset === 6, "query: page 2 continues without skipping");
      const p3 = await inventory.queryInventory(man7, { offset: 6, limit: 3 });
      ok(p3.count === 1 && p3.next_offset === 7, "query: page 3 returns the remainder");
      ok(p3.files[0].path === "f1.txt", "query: pages do not overlap or skip entries");
    }

    // option validation
    ok((await throwsAsync(() => inventory.queryInventory(synthManifest([]), { offset: -1 }))) instanceof Error, "query: negative offset rejected");
    ok((await throwsAsync(() => inventory.queryInventory(synthManifest([]), { offset: 1.5 }))) instanceof Error, "query: fractional offset rejected");
    ok((await throwsAsync(() => inventory.queryInventory(synthManifest([]), { limit: 0 }))) instanceof Error, "query: limit 0 rejected");
    ok((await throwsAsync(() => inventory.queryInventory(synthManifest([]), { limit: 501 }))) instanceof Error, "query: limit 501 rejected");
    ok(!(await throwsAsync(() => inventory.queryInventory(synthManifest([]), { limit: 500 }))), "query: limit 500 accepted");
    ok(!(await throwsAsync(() => inventory.queryInventory(synthManifest([]), { limit: 1 }))), "query: limit 1 accepted");
    ok(!(await throwsAsync(() => inventory.queryInventory(synthManifest([]), { offset: 0 }))), "query: offset 0 accepted");
    ok((await throwsAsync(() => inventory.queryInventory(synthManifest([]), { sort: "bogus" }))) instanceof Error, "query: unknown sort rejected");

    // highlights
    {
      const qh = await inventory.queryInventory(m);
      ok(qh.highlights && qh.highlights.executables && qh.highlights.executables.total === 1, "query: highlights executables total");
      ok(qh.highlights && qh.highlights.archives && qh.highlights.archives.total === 1, "query: highlights archives total");
      ok(qh.highlights && qh.highlights.localization && qh.highlights.localization.total === 1, "query: highlights localization total");
      ok(qh.highlights && qh.highlights.fonts && qh.highlights.fonts.total === 1, "query: highlights fonts total");
      ok(qh.highlights && Array.isArray(qh.highlights.largest.files) && qh.highlights.largest.files.length > 0, "query: highlights largest files");
      ok(qh.highlights.largest.files[0].path === "engine.dll", "query: largest highlight is the biggest file");
      ok(qh.highlights.largest.files.length <= 10, "query: largest highlight bounded to 10");
      ok(qh.highlights.largest.total === EXPECTED_FILES, "query: largest highlight total equals the filtered match count (" + EXPECTED_FILES + ")");
      ok(qh.highlights.largest.files.length === 10, "query: largest highlight keeps top 10 files while total counts all matches");
    }

    // largest over a filtered set larger than the top-10 bound: total = full match count, files = top 10
    {
      const many = [];
      for (let i = 0; i < 12; i++) { many.push(synthFile("big" + i + ".dat", "d" + i + "/big" + i + ".dat", 100 + i, { kind: "data" })); }
      const qm = await inventory.queryInventory(synthManifest(many), { limit: 500 });
      ok(qm.highlights.largest.total === 12, "query: largest highlight total equals filtered match count beyond top-10 bound");
      ok(qm.highlights.largest.files.length === 10, "query: largest highlight files keeps top 10 while total counts all matches");
    }

    // error + extension previews do not change the full manifest
    {
      const qe = await inventory.queryInventory(mErr, { limit: 10 });
      ok(qe.errors && qe.errors.total === 1 && qe.errors.preview && qe.errors.preview.length === 1, "query: errors preview bounded with total");
      ok(mErr.errors && mErr.errors.length === 1, "query: full manifest errors stay intact");
      ok(qe.summary && qe.summary.extensions && typeof qe.summary.extensions === "object", "query: summary extensions preview present");
    }

    // byte budget: long names, small budget, valid JSON within budget, at least one file when one fits
    {
      const longEntries = [];
      for (let i = 0; i < 5; i++) {
        const nm = "VeryLongFileNameForTestingPurposes_2026_" + i + ".dat";
        longEntries.push(synthFile(nm, "L1/L2/L3/L4/L5/" + nm, 1000 + i, { kind: "data", depth: 5 }));
      }
      const longManifest = synthManifest(longEntries);
      const qb = await inventory.queryInventory(longManifest, { limit: 500, maxBytes: 2000 });
      const qtext = JSON.stringify(qb);
      ok(Buffer.byteLength(qtext, "utf8") <= 2000, "query: response JSON within byte budget (" + Buffer.byteLength(qtext, "utf8") + " <= 2000)");
      ok(qb.files.length >= 1, "query: at least one file returned when one fits");
      ok(qb.next_offset === qb.offset + qb.count, "query: next_offset = offset + returned count");
    }

    // byte budget: oversized previews must also shrink so paging can continue
    {
      const long = "x".repeat(600);
      const kinds = ["executable", "archive", "localization", "font"];
      const heavyFiles = [];
      for (let i = 0; i < 40; i++) heavyFiles.push(synthFile(long + i + ".dat", long + i + ".dat", 100 + i, { kind: kinds[i % kinds.length] }));
      const heavyManifest = synthManifest(heavyFiles);
      heavyManifest.root = "/tmp/" + long;
      heavyManifest.summary.extensions = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ["." + i + long, { count: 1, bytes: 1 }]));
      heavyManifest.errors = Array.from({ length: 10 }, (_, i) => ({ path: long + i, error: long }));
      const qHeavy = inventory.queryInventory(heavyManifest, { limit: 500, maxBytes: 4000 });
      const heavyText = JSON.stringify(qHeavy);
      ok(Buffer.byteLength(heavyText, "utf8") <= 4000, "query: large previews are trimmed to the byte budget (" + Buffer.byteLength(heavyText, "utf8") + " <= 4000)");
      ok(qHeavy.files.length >= 1 && qHeavy.next_offset === qHeavy.offset + qHeavy.count, "query: preview trimming preserves forward pagination");
      ok(qHeavy.highlights.largest.total === 40 && qHeavy.errors.total === 10, "query: preview trimming preserves full-match totals");
    }
  }

  // ================= Task 2: App cache + work dir + compact CLI output =================
  {
    process.env.NA_HOOK_WORKDIR = path.join(root, "work dir");
    const workDir2 = path.join(root, "work dir");
    const { App } = require("../src/cli/cli");
    const app = new App(game);
    const realLog = console.log;
    let captured = "";
    let scans = 0;
    const origScan = inventory.scanInventory;
    inventory.scanInventory = async function (...a) { scans++; return origScan.apply(null, a); };

    try {
      // first call: scan + cache, manifest written outside the game folder
      const r1 = await app.gameInventory({ dir: game, limit: 1 });
      ok(r1.cached === false, "app: first gameInventory scans (cached false)");
      ok(scans === 1, "app: first gameInventory call scanned once");
      ok(r1.count === 1 && r1.files.length === 1, "app: default page returns the requested limit");
      ok(r1.next_offset === 1, "app: next_offset = offset + returned count");
      ok(typeof r1.manifest_file === "string" && path.isAbsolute(r1.manifest_file), "app: manifest_file is absolute");
      ok(r1.manifest_file.indexOf(path.join(workDir2, "inventory.json")) === 0, "app: manifest is written to the work dir, outside the game");
      ok(fs.existsSync(r1.manifest_file), "app: manifest file exists on disk");
      ok(fs.readdirSync(game).length === 11, "app: inventory never writes into the game tree");

      // filtered second call: cache hit, no new scan
      const r2 = await app.gameInventory({ dir: game, limit: 1, kind: "executable" });
      ok(r2.cached === true, "app: filtered second call reuses the cached snapshot (cached true)");
      ok(scans === 1, "app: second call did NOT scan (scan counter still 1)");
      ok(r2.files.length === 1 && r2.files[0].path === "Game.EXE", "app: cached query filters the snapshot without rescanning");
      app.gameDir = path.join(root, "transient game");
      const r2b = await app.gameInventory({ dir: game, limit: 1, kind: "executable" });
      ok(r2b.cached === true, "app: cached query reuses the snapshot after the game dir changed");
      ok(app.gameDir === game, "app: cache hit sets the resolved root into gameDir (cache + gameDir consistent)");

      // cached data stays unchanged after a local change; refresh rescans
      fs.writeFileSync(path.join(nested, "readme.txt"), Buffer.alloc(44));
      const r3 = await app.gameInventory({ dir: game });
      ok(r3.cached === true, "app: default-options call after a local change is still cached");
      ok(r3.files.find((f) => f.path === "Game.EXE").size_bytes === 1234, "app: cached snapshot data unchanged after local edit");
      const r4 = await app.gameInventory({ dir: game, refresh: true });
      ok(r4.cached === false && r4.scan_id !== r3.scan_id, "app: refresh:true rescans and gets a new scan_id");
      ok(scans === 2, "app: refresh performed the rescan");

      // invalid pagination rejects and does not replace the valid cached snapshot
      const cacheBefore = app.inventoryCache;
      const e2 = await throwsAsync(() => app.gameInventory({ dir: game, limit: 0 }));
      ok(e2 instanceof Error && /invalid limit/.test(e2.message), "app: invalid pagination rejects with a useful argument error");
      ok(app.inventoryCache === cacheBefore, "app: invalid pagination does not replace the cached snapshot");

      // invalid root rejects and restores the prior game dir + cache
      const e1 = await throwsAsync(() => app.gameInventory({ dir: path.join(root, "missing root"), limit: 10 }));
      ok(e1 instanceof Error && /not a directory/.test(e1.message), "app: invalid root rejects with a clear error");
      ok(app.inventoryCache === cacheBefore, "app: failed scan keeps the previous valid cached snapshot");

      // compact CLI output via /inventory
      captured = "";
      console.log = (...a) => { captured += a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ") + "\n"; };
      try { await app.cmd_inventory(""); } finally { console.log = realLog; }
      ok(/inventory\.json/.test(captured), "cli: /inventory prints the manifest path");
      ok(/files/.test(captured) && /bytes/.test(captured), "cli: /inventory prints file/byte counts");
      ok(/errors/.test(captured), "cli: /inventory prints error count");

      // long-name / response-budget through the App
      const longDir = fs.mkdtempSync(path.join(os.tmpdir(), "nahook inv2 "));
      fs.writeFileSync(path.join(longDir, "VeryLongFileNameForTestingPurposes_2026_abcdefghij0123456789.dat"), Buffer.alloc(1000, 66));
      const app2 = new App(longDir);
      const rb = await app2.gameInventory({ dir: longDir, limit: 500, maxBytes: 2000 });
      ok(Buffer.byteLength(JSON.stringify(rb), "utf8") <= 2000, "app: gameInventory response stays within the byte budget");
      ok(rb.files.length >= 1, "app: gameInventory returns at least one file when one fits");
      ok(rb.next_offset === rb.offset + rb.count, "app: gameInventory next_offset = offset + returned count");
      fs.rmSync(longDir, { recursive: true, force: true });

      // second game root -> its own work dir, not the first game's
      const game2 = path.join(root, "Second Game");
      fs.mkdirSync(game2);
      fs.writeFileSync(path.join(game2, "Game.exe"), W(77));
      const prevWorkEnv = process.env.NA_HOOK_WORKDIR;
      process.env.NA_HOOK_WORKDIR = path.join(root, "work dir two");
      const r5 = await app.gameInventory({ dir: game2, limit: 5 });
      ok(r5.cached === false, "app: second game root scans (new cache key)");
      ok(r5.manifest_file === path.join(root, "work dir two", "inventory.json"), "app: second game manifest goes to its own work dir, not the first game's");
      ok(r5.files.length === 1 && r5.files[0].path === "Game.exe", "app: second game manifest holds the second game's files");
      process.env.NA_HOOK_WORKDIR = prevWorkEnv;
      fs.rmSync(game2, { recursive: true, force: true });
    } finally {
      inventory.scanInventory = origScan;
      console.log = realLog;
    }
  }

  // A persisted project snapshot is usable after the caller's process exits.
  {
    const projectDir = path.join(root, "persisted project");
    fs.mkdirSync(projectDir);
    const project = require("../src/core/project").initProject(projectDir, game);
    const fingerprint = { executable: { path: "Game.EXE", size: 1234 }, revision: 1 };
    ok(typeof inventory.projectInventory === "function", "project inventory exposes a persistent query");
    if (inventory.projectInventory) {
      const first = await inventory.projectInventory(project, fingerprint, { limit: 1 });
      const child = require("node:child_process").spawnSync(process.execPath, ["-e", `
        const inv = require(${JSON.stringify(require.resolve("../src/core/inventory"))});
        inv.projectInventory(${JSON.stringify(project)}, ${JSON.stringify(fingerprint)},
          { offset: 1, name_contains: "readme", maxBytes: 2000 })
          .then(page => process.stdout.write(JSON.stringify(page))).catch(err => { throw err; });
      `], { encoding: "utf8" });
      ok(child.status === 0, "snapshot is readable in a new process");
      const second = JSON.parse(child.stdout);
      ok(first.scan_id === second.scan_id && second.inventory_state === "reused", "new process reuses the original inventory");
      ok(second.files.length === 1 && Buffer.byteLength(child.stdout) <= 2000, "persisted Unicode page fits the byte budget");
      const changed = await inventory.projectInventory(project, { ...fingerprint, revision: 2 });
      ok(changed.scan_id !== first.scan_id && changed.refresh_reason === "fingerprint_changed", "changed fingerprint refreshes the snapshot");
      const data = JSON.parse(fs.readFileSync(first.manifest_file, "utf8"));
      fs.writeFileSync(first.manifest_file, JSON.stringify({ ...data, project_id: "different" }));
      const rebound = await inventory.projectInventory(project, { ...fingerprint, revision: 2 });
      ok(rebound.scan_id !== changed.scan_id && rebound.refresh_reason === "project_mismatch", "snapshot for another project is replaced");
      fs.writeFileSync(first.manifest_file, "{");
      const rebuilt = await inventory.projectInventory(project, { ...fingerprint, revision: 2 });
      ok(rebuilt.scan_id !== rebound.scan_id && rebuilt.refresh_reason === "invalid_snapshot", "corrupt snapshot is safely rebuilt");
    }
  }

  // Review fix: previews shrink before the page empties; paging must always advance.
  {
    const longPath = (i) => "segment/".repeat(700) + "file-" + i + ".dat"; // ~6.3 KB per path
    const manifest = {
      schema_version: 1, scan_id: "s", root: "/tmp/x", started_at: null, completed_at: null, duration_ms: 1,
      summary: { files: 20, symlinks: 0, directories: 1, total_bytes: 2000, extensions: { ".dat": { count: 20, bytes: 2000 } } },
      errors: Array.from({ length: 5 }, (_, i) => ({ path: longPath(i), error: "EACCES" })),
      files: Array.from({ length: 20 }, (_, i) => ({ name: "file-" + i + ".dat", path: longPath(i), extension: ".dat", kind: "data", size_bytes: 100, mtime: null, depth: 1 })),
      manifest_file: "/tmp/x/inventory.json",
    };
    // Tight budget: the full previews alone exceed it, so previews must shrink BEFORE the page empties.
    const r = inventory.queryInventory(manifest, { limit: 20, maxBytes: 20000 });
    const bytes = Buffer.byteLength(JSON.stringify(r), "utf8");
    ok(bytes <= 20000, "inventory: long-path previews shrink to fit the byte budget (" + bytes + " bytes)");
    ok(r.files.length >= 1, "inventory: at least one file is returned so paging advances");
    ok(r.next_offset > r.offset, "inventory: next_offset advances even under extreme preview pressure");
    const r2 = inventory.queryInventory(manifest, { limit: 20, maxBytes: 20000, offset: r.next_offset });
    ok(r2.offset === r.next_offset && r2.files.length >= 1, "inventory: the following page continues after the trimmed page");
    const rDefault = inventory.queryInventory(manifest, { limit: 20 });
    ok(Buffer.byteLength(JSON.stringify(rDefault), "utf8") <= inventory.DEFAULT_MAX_BYTES && rDefault.files.length >= 1, "inventory: default budget also fits and advances");
  }

  fs.rmSync(root, { recursive: true, force: true });
  console.log("\n" + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("  FAIL " + (e.stack || e)); process.exit(1); });
