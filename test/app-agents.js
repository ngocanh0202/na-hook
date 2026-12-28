"use strict";
// Reading, connecting and disconnecting na-hook in agent configs (temporary home, no real agent CLI).
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { makeHome, put, client: connect } = require("./fixtures/app-home");
const { temp, home, clean } = makeHome("na-hook-app-agents-");
const setup = require("../src/cli/agent-setup");

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log("ok - " + name); }
const PATH = process.env.PATH;
const toml = { type: "toml", configPath: "c.toml" }, json = type => ({ type, configPath: "c.json" });
const read = (text, client) => setup.readMcpEntry(text, client);
const node = put(path.join(temp, "Trò chơi & bạn", "node.exe")), script = put(path.join(temp, "Trò chơi & bạn", "mcp.js"));
const own = [node, script];
const clientFor = id => setup.selectClients(id)[0];

(async () => {
  process.env.PATH = path.join(temp, "empty");
  await test("reads na-hook from every format", () => {
    const found = command => ({ state: "found", command, env: {}, disabled: false });
    assert.deepEqual(read('{"mcpServers":{"na-hook":{"command":"n","args":["a"]}}}', json("mcpServers")), found(["n", "a"]));
    assert.deepEqual(read('{"servers":{"na-hook":{"type":"stdio","command":"n"}}}', json("servers")), found(["n"]));
    assert.deepEqual(read('\uFEFF{"mcp":{"na-hook":{"type":"local","command":["n","a"],"environment":{"K":"v"}}}}', json("opencode")), { ...found(["n", "a"]), env: { K: "v" } });
    assert.deepEqual(read('[mcp_servers.na-hook]\ncommand = "C:\\\\n.exe"\nargs = ["\\u0110"]\n', toml), found(["C:\\n.exe", "Đ"]));
    for (const [text, type] of [["", "mcpServers"], ["{}", "servers"], ['{"mcp":{}}', "opencode"], ["[mcp_servers.other]\ncommand='x'", "toml"], ["# na-hook = 1", "toml"]]) assert.deepEqual(read(text, json(type)), { state: "none" }, text);
    assert.equal(read('{"mcpServers":{"na-hook":{"command":"n","disabled":true}}}', json("mcpServers")).disabled, true);
  });

  await test("reads hand-written TOML", () => {
    const text = ["model = \"m\"", "[mcp_servers.\"na-hook\"] # mine", "command = 'C:\\Program Files\\nodejs\\node.exe' # node", "args = [", "  'C:\\a b\\na-hook-mcp.js', # script", "  \"--x\",", "]",
      "startup_timeout_sec = 20", "", "[mcp_servers.other]", "command = 'o'", "", "[mcp_servers.\"na-hook\".env]", "NA_HOOK_WORKDIR = 'D:\\P'", "", "[tail]", "a = 1", ""].join("\r\n");
    assert.deepEqual(read(text, toml), { state: "found", command: ["C:\\Program Files\\nodejs\\node.exe", "C:\\a b\\na-hook-mcp.js", "--x"], env: { NA_HOOK_WORKDIR: "D:\\P" }, disabled: false });
  });

  await test("TOML that is present but not understood is unreadable, never none, and is not edited", () => {
    for (const text of ["[mcp_servers]\nna-hook = { command = 'x' }", "mcp_servers.na-hook.command = 'x'", "mcp_servers = { na-hook = { command = 'x' } }"]) {
      assert.equal(read(text, toml).state, "unreadable", text);
      assert.equal(setup.mergeMcpConfig(text, toml, own).ok, false, text);
      assert.equal(setup.removeMcpConfig(text, toml).ok, false, text);
    }
    for (const body of ["command = '''x'''", "command = { a = 1 }", "args = [1, 2]"]) assert.equal(read("[mcp_servers.na-hook]\n" + body, toml).state, "unreadable", body);
    assert.equal(read("{ // note\n}", json("mcpServers")).state, "unreadable");
  });

  const cursor = clientFor("cursor"), codex = clientFor("codex"), opencode = clientFor("opencode"), vscode = clientFor("vscode"), claude = clientFor("claude-code");
  await test("status", () => {
    const status = command => { put(cursor.configPath, JSON.stringify({ mcpServers: { "na-hook": { command: command[0], args: command.slice(1) } } })); return setup.agentStatus(cursor, own).status; };
    assert.equal(status(own), "connected");
    if (process.platform === "win32") assert.equal(status(own.map(part => part.toUpperCase().replace(/\\/g, "/"))), "connected");
    assert.equal(status([node, put(path.join(temp, "npm", "na-hook-mcp.js"))]), "other");
    assert.equal(status(["npx", "-y", "na-hook", "mcp"]), "other");
    assert.equal(status([node, path.join(temp, "gone.js")]), "broken");
    assert.equal(status([path.join(temp, "gone.exe"), script]), "broken");
    fs.rmSync(cursor.configPath);
    assert.equal(setup.agentStatus(cursor, own).status, "none");
  });

  const JSON_BASE = { theme: "tối", nested: { a: [1, 2] } };
  const TOML_BASE = "model = \"m\" # keep\r\n\r\n[mcp_servers.other]\r\ncommand = 'o'\r\n\r\n# about the tail\r\n[tail]\r\na = 1\r\n";
  await test("connect then disconnect gives back the original settings", () => {
    for (const [client, key] of [[cursor, "mcpServers"], [vscode, "servers"], [opencode, "mcp"]]) {
      const base = { ...JSON_BASE, [key]: { other: { command: "o" } } };
      put(client.configPath, JSON.stringify(base));
      const made = setup.connectClient(client, own);
      assert.deepEqual([made.ok, setup.agentStatus(client, own).status], [true, "connected"], client.id);
      assert.deepEqual(setup.readMcpEntry(fs.readFileSync(client.configPath, "utf8"), client).command, own);
      assert.equal(fs.readFileSync(made.backup, "utf8"), JSON.stringify(base));
      assert.equal(setup.disconnectClient(client).ok, true);
      assert.deepEqual(JSON.parse(fs.readFileSync(client.configPath, "utf8")), base);
    }
    put(codex.configPath, TOML_BASE);
    assert.equal(setup.connectClient(codex, own).ok, true);
    assert.equal(setup.agentStatus(codex, own).status, "connected");
    assert.equal(setup.disconnectClient(codex).how, "file");
    assert.equal(fs.readFileSync(codex.configPath, "utf8"), TOML_BASE);
  });

  await test("disconnect removes only na-hook, with its env table and not the comment after it", () => {
    const mine = "[mcp_servers.na-hook]\ncommand = 'x'\nargs = [\n  'y',\n]\n\n", env = "[mcp_servers.na-hook.env]\nA = 'b'\n\n";
    const base = "[mcp_servers.other]\ncommand = 'o'\n\n# about the tail\n[tail]\na = 1\n";
    assert.equal(setup.removeMcpConfig(mine + env + base, toml).text, base);
    assert.equal(setup.removeMcpConfig(base + "\n" + mine + env, toml).text, base);
    const middle = base.replace("# about", mine + "# about").replace("[tail]", "[tail]") + "\n" + env;
    assert.equal(setup.removeMcpConfig(middle, toml).text, base);
    assert.equal(setup.mergeMcpConfig(middle, toml, own).text.match(/na-hook\]/g).length, 1);
    assert.match(setup.mergeMcpConfig(middle, toml, own).text, /# about the tail\n\[tail\]/);
  });

  await test("text inside multi-line strings is never a table, and stays as it is", () => {
    for (const eol of ["\n", "\r\n"]) for (const quote of ['"""', "'''"]) {
      const base = ["model = \"a # b\"", "", "", "", "note = " + quote + "one", "", "", "", "[mcp_servers.na-hook]", "command = 'text'", "two" + quote + " # end", "[tail]", "a = 1", ""].join(eol);
      assert.equal(read(base, toml).state, "none");
      assert.equal(setup.removeMcpConfig(base, toml).existed, false);
      const made = setup.mergeMcpConfig(base, toml, own).text;
      assert.ok(made.startsWith(base));
      assert.deepEqual(read(made, toml).command, own);
      assert.equal(setup.removeMcpConfig(made, toml).text, base);
      const again = setup.mergeMcpConfig(made, toml, ["other"]).text;
      assert.deepEqual([read(again, toml).command, again.startsWith(base), setup.removeMcpConfig(again, toml).text], [["other"], true, base]);
    }
  });

  await test("a quoted table name is ours; an inline list of servers is not extended", () => {
    const quoted = "[\"mcp_servers\".\"na-hook\"]\ncommand = 'x'\n";
    assert.deepEqual(read(quoted, toml).command, ["x"]);
    assert.equal(setup.mergeMcpConfig(quoted, toml, own).text.match(/na-hook"?\]/g).length, 1);
    for (const text of ["mcp_servers = {}", "mcp_servers = { other = { command = 'o' } }", "\"mcp_servers\" = {}"]) {
      assert.equal(read(text, toml).state, "unreadable", text);
      assert.equal(setup.mergeMcpConfig(text, toml, own).ok, false, text);
    }
  });

  await test("disconnect without an entry does not write the file", () => {
    put(cursor.configPath, '{"mcpServers":{}}');
    const at = fs.statSync(cursor.configPath).mtimeMs;
    assert.equal(setup.disconnectClient(cursor).how, "none");
    assert.equal(fs.statSync(cursor.configPath).mtimeMs, at);
    fs.rmSync(cursor.configPath, { force: true });
    assert.equal(setup.disconnectClient(cursor).ok, true);
    assert.ok(!fs.existsSync(cursor.configPath));
  });

  /** A `claude` on PATH: node script that edits ~/.claude.json, or only says it did. */
  function fakeClaude(body) {
    const bin = path.join(temp, "bin");
    put(path.join(bin, "claude.js"), "const fs=require('fs'),f=" + JSON.stringify(claude.configPath) + ",a=process.argv.slice(2);if(a[0]==='--version')process.exit(0);" + body);
    if (process.platform === "win32") put(path.join(bin, "claude.cmd"), "@\"" + process.execPath + "\" \"" + path.join(bin, "claude.js") + "\" %*\r\n");
    else { put(path.join(bin, "claude"), "#!/bin/sh\nexec \"" + process.execPath + "\" \"" + path.join(bin, "claude.js") + "\" \"$@\"\n"); fs.chmodSync(path.join(bin, "claude"), 0o755); }
    process.env.PATH = bin + path.delimiter + PATH;
  }
  const EDIT = "const d=JSON.parse(fs.readFileSync(f,'utf8'));d.mcpServers||={};if(a[1]==='remove')delete d.mcpServers['na-hook'];else{const c=a.slice(a.indexOf('--')+1);d.mcpServers['na-hook']={type:'stdio',command:c[0],args:c.slice(1)};}fs.writeFileSync(f,JSON.stringify(d));";

  await test("the agent's own CLI is used, with a backup first and difficult paths intact", () => {
    fakeClaude(EDIT);
    const text = '{ "projects": {}, "mcpServers": {"keep": {"command": "k"}} }';
    put(claude.configPath, text);
    const made = setup.connectClient(claude, own);
    assert.deepEqual([made.ok, made.how], [true, "claude mcp add --scope user"], JSON.stringify(made));
    assert.equal(fs.readFileSync(made.backup, "utf8"), text);
    const gone = setup.disconnectClient(claude);
    assert.deepEqual([gone.ok, gone.how], [true, "claude mcp remove --scope user"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(claude.configPath, "utf8")), JSON.parse(text));
  });

  await test("a CLI that says yes and changes nothing is not believed", () => {
    fakeClaude("process.exit(0)");
    put(claude.configPath, "{}");
    const made = setup.connectClient(claude, own);
    assert.deepEqual([made.ok, made.how, setup.agentStatus(claude, own).status], [true, "file", "connected"]);
    assert.deepEqual([setup.disconnectClient(claude).how, setup.agentStatus(claude, own).status], ["file", "none"]);
    process.env.PATH = path.join(temp, "empty");
  });

  await test("what others write while the agent's CLI runs is kept, and the backup is from before all of it", () => {
    const text = JSON.stringify({ mcpServers: { "na-hook": { command: "npx", env: { TOKEN: "mine" } } } });
    const remove = "const d=JSON.parse(fs.readFileSync(f,'utf8'));if(a[1]==='remove'){delete d.mcpServers['na-hook'];d.added='meanwhile';fs.writeFileSync(f,JSON.stringify(d));process.exit(0)}";
    for (const [name, end] of [["add fails", "process.exit(1)"], ["add only says yes", "process.exit(0)"]]) {
      fakeClaude(remove + end);
      put(claude.configPath, text);
      const made = setup.connectClient(claude, own);
      assert.deepEqual([made.ok, made.how, setup.agentStatus(claude, own).status], [true, "file", "connected"], name);
      assert.equal(JSON.parse(fs.readFileSync(claude.configPath, "utf8")).added, "meanwhile", name);
      assert.equal(fs.readFileSync(made.backup, "utf8"), text, name);
    }
  });

  await test("closing the app while an agent is being connected lets that finish", async () => {
    const started = path.join(temp, "adding");
    fakeClaude("if(a[1]==='add'){fs.writeFileSync(" + JSON.stringify(started) + ",'');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500)}" + EDIT);
    put(claude.configPath, JSON.stringify({ mcpServers: { "na-hook": { command: "npx" } } }));
    const app = connect();
    await app.call("hello", { mcpCommand: own });
    app.call("agents.connect", { id: "claude-code" }).catch(() => {});
    for (let i = 0; !fs.existsSync(started); i++) { assert.ok(i < 400, "claude mcp add started"); await new Promise(resolve => setTimeout(resolve, 25)); }
    assert.equal(setup.agentStatus(claude, own).status, "none", "the old entry is gone by now");
    await app.end();
    assert.equal(setup.agentStatus(claude, own).status, "connected");
    process.env.PATH = path.join(temp, "empty");
  });

  if (process.platform !== "win32") await test("a linked, private config stays linked and private", () => {
    const target = put(path.join(temp, "dotfiles", "mcp.json"), "{}");
    fs.chmodSync(target, 0o600);
    fs.rmSync(cursor.configPath, { force: true });
    fs.symlinkSync(target, cursor.configPath);
    assert.equal(setup.connectClient(cursor, own).ok, true);
    assert.ok(fs.lstatSync(cursor.configPath).isSymbolicLink());
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(target, "utf8"), /na-hook/);
    fs.rmSync(cursor.configPath);
  });

  await test("the server lists eight agents, hides env values, and connects on request only", async () => {
    fs.mkdirSync(path.dirname(cursor.configPath), { recursive: true });
    put(cursor.configPath, JSON.stringify({ mcpServers: { "na-hook": { command: "npx", args: ["na-hook"], env: { TOKEN: "s3cret" } } } }));
    put(opencode.configPath, "{ // mine\n}");
    const app = connect();
    try {
      await app.call("hello", { mcpCommand: own });
      const list = await app.call("agents.list"), of = id => list.find(item => item.id === id);
      assert.equal(list.length, 8);
      assert.deepEqual([of("cursor").status, of("cursor").env_names], ["other", ["TOKEN"]]);
      assert.ok(!JSON.stringify(list).includes("s3cret"));
      assert.deepEqual([of("windsurf").detected, of("windsurf").status], [false, "none"]);
      assert.equal(of("opencode").status, "unreadable");
      assert.deepEqual(JSON.parse(of("opencode").snippet).mcp["na-hook"].command, own);
      await assert.rejects(app.call("agents.connect", { id: "opencode" }), error => error.code === "AGENT_CONFIG" && Boolean(error.details.path));
      await assert.rejects(app.call("agents.connect", { id: "all" }), { code: "BAD_REQUEST" });
      assert.equal((await app.call("agents.connect", { id: "cursor" })).how, "file");
      assert.equal((await app.call("agents.list")).find(item => item.id === "cursor").status, "connected");
      await app.call("agents.disconnect", { id: "cursor" });
      assert.equal((await app.call("agents.list")).find(item => item.id === "cursor").status, "none");
    } finally { await app.end(); }
  });
  console.log(passed + " app agent tests passed");
  void home;
})().then(clean, error => { console.error(error); clean(); process.exit(1); });
