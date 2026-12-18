"use strict";
// mcp-config / skills install / setup: agent detection, config formats, skill copies.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const setup = require("../src/cli/agent-setup");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-agent-setup-"));
const cli = path.join(__dirname, "..", "bin", "na-hook.js");
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok - " + name); };
const run = (args, opts = {}) => spawnSync(process.execPath, [cli, ...args], {
  encoding: "utf8", input: "", cwd: opts.cwd || root,
  env: { ...process.env, HOME: opts.home || root, USERPROFILE: opts.home || root, APPDATA: path.join(opts.home || root, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(opts.home || root, "AppData", "Local"), CLAUDECODE: "", CLAUDE_CODE_ENTRYPOINT: "", PATH: opts.path ?? process.env.PATH, ...(opts.env || {}) },
});

try {
  const cmd = ["C:\\Program Files\\nodejs\\node.exe", "C:\\a b\\na-hook-mcp.js"];

  test("detects every agent folder, incl. Claude Desktop from the Microsoft Store", () => {
    const home = path.join(root, "home1");
    for (const dir of [".claude", ".codex", ".cursor", ".gemini", ".codeium/windsurf", ".config/opencode", "AppData/Roaming/Code/User",
      "AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude"]) fs.mkdirSync(path.join(home, dir), { recursive: true });
    const env = { APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local") };
    const found = setup.detectMcpClients(home, env, "win32");
    assert.deepEqual(found.map(c => c.id), ["claude-code", "claude-desktop", "codex", "vscode", "cursor", "opencode", "gemini", "windsurf"]);
    assert.match(found.find(c => c.id === "claude-desktop").configPath, /Packages[\\/]Claude_pzs8sxrjxfjjc[\\/]LocalCache[\\/]Roaming[\\/]Claude[\\/]claude_desktop_config\.json$/);
    assert.equal(found.find(c => c.id === "codex").format, "toml");
  });

  test("VS Code uses the servers key with type stdio", () => {
    const r = setup.mergeMcpConfig('{"servers":{"x":{"command":"y"}}}', { type: "servers", configPath: "mcp.json" }, cmd);
    const j = JSON.parse(r.text);
    assert.equal(j.servers.x.command, "y");
    assert.deepEqual(j.servers["na-hook"], { type: "stdio", command: cmd[0], args: [cmd[1]] });
  });

  test("Codex TOML: appends, then replaces in place, keeps other servers", () => {
    const base = '[mcp_servers.other]\ncommand = "x"\n\n[profile]\nmodel = "m"\n';
    const first = setup.mergeMcpConfig(base, { type: "toml", configPath: "c.toml" }, cmd);
    assert.ok(first.ok && !first.existed);
    assert.match(first.text, /\[mcp_servers\.na-hook\]\ncommand = "C:\\\\Program Files\\\\nodejs\\\\node\.exe"\nargs = \["C:\\\\a b\\\\na-hook-mcp\.js"\]/);
    const second = setup.mergeMcpConfig(first.text.replace("[mcp_servers.na-hook]", "[mcp_servers.na-hook]\nenabled = false"), { type: "toml", configPath: "c.toml" }, ["node", "new.js"]);
    assert.ok(second.existed);
    assert.equal(second.text.match(/\[mcp_servers\.na-hook\]/g).length, 1);
    assert.ok(!/enabled = false/.test(second.text) && /args = \["new\.js"\]/.test(second.text));
    assert.match(second.text, /\[mcp_servers\.other\]\ncommand = "x"/);
    assert.match(second.text, /\[profile\]\nmodel = "m"/);
  });

  test("npx from a temporary folder is registered through cmd /c on Windows", () => {
    assert.deepEqual(setup.defaultMcpCommand(path.join("C:", "x", "_npx", "1", "node_modules", "na-hook", "src"), "win32"), ["cmd", "/c", "npx", "-y", "na-hook", "mcp"]);
    assert.deepEqual(setup.defaultMcpCommand("/home/u/.npm/_npx/1/node_modules/na-hook/src", "linux"), ["npx", "-y", "na-hook", "mcp"]);
  });

  test("the default MCP command points at the bundled bin/na-hook-mcp.js", () => {
    const [cmd, bin] = setup.defaultMcpCommand(undefined, "linux", "node");
    assert.equal(cmd, "node");
    assert.equal(bin, path.join(__dirname, "..", "bin", "na-hook-mcp.js"));
    assert.ok(fs.existsSync(bin), bin + " exists");
  });

  test("the calling agent is recognised from its environment", () => {
    assert.equal(setup.callingAgent({ CLAUDECODE: "1" }), "claude-code");
    assert.equal(setup.callingAgent({ CODEX_SANDBOX: "seatbelt" }), "codex");
    assert.equal(setup.callingAgent({}), null);
  });

  test("CLI without a terminal or --agent explains instead of hanging (exit 2, JSON hint)", () => {
    const home = path.join(root, "home2");
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const r = run(["mcp-config", "--json"], { home });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    const hint = JSON.parse(r.stdout);
    assert.deepEqual(hint.detected, ["cursor"]);
    assert.match(hint.usage, /--agent <cursor\|all>/);
  });

  test("CLI --agent writes the config with a backup; --dry-run writes nothing", () => {
    const home = path.join(root, "home3");
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const file = path.join(home, ".cursor", "mcp.json");
    fs.writeFileSync(file, '{"mcpServers":{"keep":{"command":"k"}}}');
    const dry = run(["mcp-config", "--agent", "cursor", "--dry-run", "--json"], { home });
    assert.equal(dry.status, 0, dry.stderr);
    assert.ok(!JSON.parse(fs.readFileSync(file, "utf8")).mcpServers["na-hook"]);
    const r = run(["mcp-config", "--agent", "cursor", "--json", "--cmd", "node", "C:\\x y\\na-hook-mcp.js"], { home });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(j.mcpServers.keep.command, "k");
    assert.deepEqual(j.mcpServers["na-hook"], { command: "node", args: ["C:\\x y\\na-hook-mcp.js"] });
    assert.ok(fs.existsSync(file + ".na-hook.bak"));
  });

  test("CLI --project writes project-level files for every agent that has one", () => {
    const proj = path.join(root, "proj");
    fs.mkdirSync(proj);
    const r = run(["mcp-config", "--project", proj, "--agent", "all", "--no-cli", "--json"], { home: path.join(root, "home4") });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(JSON.parse(fs.readFileSync(path.join(proj, ".mcp.json"), "utf8")).mcpServers["na-hook"]);
    assert.ok(JSON.parse(fs.readFileSync(path.join(proj, ".vscode", "mcp.json"), "utf8")).servers["na-hook"]);
    assert.ok(JSON.parse(fs.readFileSync(path.join(proj, "opencode.json"), "utf8")).mcp["na-hook"]);
    assert.match(fs.readFileSync(path.join(proj, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.na-hook\]/);
    const bad = run(["mcp-config", "--project", proj, "--agent", "windsurf"], { home: path.join(root, "home4") });
    assert.equal(bad.status, 1);
  });

  test("skills install copies every bundled skill (offline-first workflow included)", () => {
    const skills = setup.bundledSkills();
    for (const name of ["game-translation-workflow", "game-text-extraction", "game-discovery", "game-runtime-capture", "game-translation-review-release", "na-hook-setup", "game-nikke", "game-reverse1999", "project-upgrade"]) {
      assert.ok(skills.includes(name), name);
    }
    const dir = path.join(root, "skills-proj");
    const r = run(["skills", "install", dir, "--json"]);
    assert.equal(r.status, 0, r.stderr);
    for (const sub of [".claude", ".agents"]) {
      for (const name of skills) assert.ok(fs.existsSync(path.join(dir, sub, "skills", name, "SKILL.md")), sub + "/" + name);
    }
    const g = run(["skills", "install", "--global", "--target", "claude", "--json"], { home: path.join(root, "home5") });
    assert.equal(g.status, 0, g.stderr);
    assert.ok(fs.existsSync(path.join(root, "home5", ".claude", "skills", "game-text-extraction", "SKILL.md")));
  });

  test("every skill has front matter with a name matching its folder and a description", () => {
    for (const name of setup.bundledSkills()) {
      const text = fs.readFileSync(path.join(setup.SKILLS_DIR, name, "SKILL.md"), "utf8");
      const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      assert.ok(fm, name);
      assert.match(fm[1], new RegExp("^name: " + name + "$", "m"));
      assert.match(fm[1], /^description: .{40,}/m);
      // An unquoted YAML value may not contain ": " (the skill would fail to load).
      const description = /^description: (.*)$/m.exec(fm[1])[1];
      if (!/^["']/.test(description)) assert.doesNotMatch(description, /: /, name + ": quote a description that contains ': '");
    }
    const entry = fs.readFileSync(path.join(setup.SKILLS_DIR, "game-translation-workflow", "SKILL.md"), "utf8");
    assert.match(entry, /offline first, Frida last/i);
  });

  test("game-specific content lives in per-game skills", () => {
    const read = name => fs.readFileSync(path.join(setup.SKILLS_DIR, name, "SKILL.md"), "utf8");
    for (const name of ["game-text-extraction", "game-translation-review-release", "game-translation-workflow"]) {
      const text = read(name);
      assert.doesNotMatch(text, /^#+ .*(NIKKE|Reverse:1999)/m, name + " has no game-specific section");
      assert.match(text, /game-nikke|game-reverse1999/, name + " points at the per-game skills");
    }
    const nikke = read("game-nikke");
    assert.match(nikke, /na-hook nikke apply/);
    assert.match(nikke, /nikke restore/);
    assert.match(nikke, /project_import_from[\s\S]*nikke_extract/, "NIKKE upgrade imports the old project before extracting");
    assert.match(read("game-translation-workflow"), /project_import_from[\s\S]*old_project_deletable/, "workflow explains the project upgrade");
    assert.match(read("game-translation-workflow"), /translation_machine \{check:\s*true\}[\s\S]*ask the user[\s\S]*mt_setup \{confirm:\s*true\}[\s\S]*mt_setup \{\}/i, "workflow checks Hy-MT and asks before mt_setup");
    for (const name of fs.readdirSync(setup.SKILLS_DIR)) assert.ok(!/argos/i.test(read(name)), name + " no longer mentions Argos");
    const upgrade = read("project-upgrade");
    assert.match(upgrade, /^---\r?\nname: project-upgrade\r?\ndescription: "Use when/);
    for (const text of ["project_import_from", "old_project_deletable", "keep_reasons", "nikke_restore", "close NIKKE", "never delete"])
      assert.ok(upgrade.includes(text), "project-upgrade mentions " + text);
    assert.match(read("game-translation-workflow"), /project-upgrade/, "workflow points at project-upgrade");
    assert.match(nikke, /cannot read the NIKKE catalog[\s\S]*Administrator/, "explains the #35 permission error and its recovery");
    const r1999 = read("game-reverse1999");
    assert.match(r1999, /json_language_en/);
    assert.match(r1999, /EN_Language\.json/);
  });

  test("the entry skill opens the editor on request and points at per-game skills", () => {
    const read = name => fs.readFileSync(path.join(setup.SKILLS_DIR, name, "SKILL.md"), "utf8");
    const entry = read("game-translation-workflow");
    const section = entry.indexOf("## See or edit translations at any time");
    assert.ok(section > 0, "editor section present");
    assert.ok(section < entry.indexOf("## Steps"), "editor section comes before the steps");
    for (const text of ["translation_editor", "translate edit --project", "game-nikke", "game-reverse1999"]) assert.ok(entry.includes(text), text);
    const review = read("game-translation-review-release");
    assert.match(/^description: (.*)$/m.exec(review)[1], /sửa bản dịch/);
    assert.match(review, /translate edit --project/);
  });

  test("the workflow skill builds and follows the translation guide", () => {
    const read = name => fs.readFileSync(path.join(setup.SKILLS_DIR, name, "SKILL.md"), "utf8");
    const entry = read("game-translation-workflow");
    for (const text of ["translation_guide", "guide", "source_context", "Chờ người dùng xác nhận", "expected_hash"]) assert.ok(entry.includes(text), text);
    assert.match(entry, /(do not|never) guess[^.\n]*gender|gender[^.\n]*(do not|never) guess/i);
    assert.match(read("game-translation-review-release"), /translation_guide/);
  });

  test("the release skills give a route table, rollback and the render caveat", () => {
    const read = name => fs.readFileSync(path.join(setup.SKILLS_DIR, name, "SKILL.md"), "utf8");
    const review = read("game-translation-review-release");
    const table = review.split(/\r?\n/).filter(line => line.startsWith("|"));
    assert.match(table[0], /rollback/i, "route table has a rollback column");
    for (const route of ["RPG Maker", "Ren'Py", "Unreal", "translate_inject", "native_build", "NIKKE", "Reverse:1999"])
      assert.ok(table.some(line => line.includes(route)), "route table row: " + route);
    assert.match(review, /does not prove[^.\n]*render/i);
    assert.match(review, /patch_preflight[^.\n]*only proof|only proof[^.\n]*patch_preflight/i);
    assert.match(review, /translation_import[^.\n]*(human|user)|(human|user)[^.\n]*translation_import/i);
    const entry = read("game-translation-workflow");
    assert.match(entry, /by_source/);
    assert.match(entry, /translation_batch \{id\}/);
  });

  test("the NIKKE skill uses the MCP tools and covers game updates", () => {
    const skill = fs.readFileSync(path.join(setup.SKILLS_DIR, "game-nikke", "SKILL.md"), "utf8");
    for (const name of ["nikke_extract", "nikke_import", "nikke_apply", "nikke_restore"]) assert.ok(skill.includes(name), name);
    const update = /^## .*after a game update.*$/im.exec(skill);
    assert.ok(update, "after-update section");
    const section = skill.slice(update.index, skill.indexOf("\n## ", update.index + 3) >>> 0 || undefined);
    for (const text of ["needs_review", "source_missing", "nikke_extract"]) assert.ok(section.includes(text), text);
    assert.match(skill, /apply: ?true[^.\n]*(only when|only if|when the user asks)/i);
    assert.match(skill, /newest first/);
    assert.match(fs.readFileSync(path.join(setup.SKILLS_DIR, "game-translation-review-release", "SKILL.md"), "utf8"), /\| NIKKE[^\n]*nikke_restore/);
  });

  test("project init installs the skills into the project folder", () => {
    const game = path.join(root, "game"), proj = path.join(root, "proj-init");
    fs.mkdirSync(game); fs.mkdirSync(proj);
    fs.writeFileSync(path.join(game, "Game.exe"), "MZ");
    const r = run(["project", "init", "--game", game], { cwd: proj });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(proj, ".claude", "skills", "game-translation-workflow", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(proj, ".agents", "skills", "game-text-extraction", "SKILL.md")));
  });

  test("Claude Code plugin manifest points at the bundled skills and matches the package version", () => {
    const pluginDir = path.join(__dirname, "..", ".claude-plugin");
    const plugin = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8"));
    const market = JSON.parse(fs.readFileSync(path.join(pluginDir, "marketplace.json"), "utf8"));
    assert.equal(plugin.version, require("../package.json").version);
    assert.equal(market.plugins[0].name, plugin.name);
    for (const dir of plugin.skills) assert.ok(fs.existsSync(path.join(__dirname, "..", dir)));
    assert.match(plugin.mcpServers["na-hook"].args[0], /na-hook-plugin-mcp\.js$/);
  });

  console.log(`\n${passed} passed`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
