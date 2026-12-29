"use strict";
// MCP end to end for a file-based engine: RPG Maker MV game -> project_extract ->
// translation_apply -> patch_build -> release_package (installer .exe), over stdio JSON-RPC.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { makePeImage } = require("./fixtures/pe-images");
const { initProject } = require("../src/core/project");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-mcp-release-"));
const game = path.join(root, "RPG Game");
const work = path.join(root, "Project");
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
write(path.join(game, "Game.exe"), makePeImage(64));
write(path.join(game, "www", "js", "rpg_core.js"), "//");
write(path.join(game, "www", "data", "System.json"), JSON.stringify({ gameTitle: "Hero Quest", terms: { commands: ["Fight"] } }));
write(path.join(game, "www", "data", "Map001.json"), JSON.stringify({ displayName: "", events: [null, { pages: [{ list: [
  { code: 401, indent: 0, parameters: ["Hello there."] }, { code: 0, indent: 0, parameters: [] }] }] }] }));
fs.mkdirSync(work);
initProject(work, game, { exe: "Game.exe" });

async function main() {
  const child = spawn(process.execPath, [path.resolve(__dirname, "../bin/na-hook.js"), "mcp"], {
    env: { ...process.env, NA_HOOK_DIR: game, NA_HOOK_WORKDIR: work, NA_HOOK_MT_URL: "http://127.0.0.1:1/v1" }, stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  lines.on("line", line => { const reply = JSON.parse(line); pending.get(reply.id)?.(reply); });
  let next = 0;
  const call = (method, params, timeout = 10000) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error("no MCP reply to " + method)), timeout);
    pending.set(id, reply => { clearTimeout(timer); pending.delete(id); resolve(reply); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tool = async (name, args, timeout) => {
    const reply = await call("tools/call", { name, arguments: args || {} }, timeout);
    const result = reply.result;
    assert.equal(result.isError, false, name + ": " + result.content[0].text);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  try {
    await call("initialize", { protocolVersion: "2025-06-18" });
    const listing = (await call("tools/list", {})).result.tools.map(item => item.name);
    for (const name of ["release_prepare", "patch_preflight", "patch_build", "proxy_template", "proxy_build", "proxy_evidence", "proxy_verify", "release_package", "subs_export", "site_build", "site_images", "site_publish", "site_unpublish"]) assert.ok(listing.includes(name), name);
    const init = (await call("initialize", { protocolVersion: "2025-06-18" })).result;
    assert.match(init.instructions, /\d\) Installer for players/);
    assert.match(init.instructions, /project_init/);
    assert.match(init.instructions, /translation_editor/);

    const extracted = await tool("project_extract", {});
    assert.equal(extracted.engine, "RPG Maker MV");
    assert.ok(listing.includes("translation_guide"));
    for (const name of ["nikke_extract", "nikke_import", "nikke_apply", "nikke_restore"]) assert.ok(listing.includes(name), name);
    const nikkeSchema = (await call("tools/list", {})).result.tools.find(item => item.name === "nikke_apply").inputSchema;
    assert.equal(nikkeSchema.properties.apply.type, "boolean");
    assert.equal(nikkeSchema.properties.accept_ban_risk.type, "boolean");
    assert.equal(nikkeSchema.properties.tables.type, "array");
    const notNikke = await call("tools/call", { name: "nikke_apply", arguments: {} });
    assert.equal(notNikke.result.isError, true);
    assert.match(notNikke.result.content[0].text, /NIKKE/);
    assert.ok(listing.includes("proxy_import"));
    const proxySchema = (await call("tools/list", {})).result.tools.find(item => item.name === "proxy_import").inputSchema;
    assert.equal(proxySchema.properties.apply.type, "boolean");
    assert.ok(proxySchema.properties.format.enum.includes("xunity"));
    const importSchema = (await call("tools/list", {})).result.tools.find(item => item.name === "project_import_from").inputSchema;
    assert.deepEqual(importSchema.required, ["from"]);
    assert.equal(importSchema.properties.apply.type, "boolean");
    assert.match(init.instructions, /translation_guide/);
    const guideSchema = (await call("tools/list", {})).result.tools.find(item => item.name === "translation_guide").inputSchema;
    assert.equal(guideSchema.properties.expected_hash.type, "string", "plain string type for strict clients");
    const missingGuide = await tool("translation_guide");
    assert.equal(missingGuide.exists, false);
    const savedGuide = await tool("translation_guide", { content: "# Guide\n" });
    assert.equal((await tool("translation_guide")).hash, savedGuide.hash);
    const staleGuide = await call("tools/call", { name: "translation_guide", arguments: { content: "# Other\n", expected_hash: missingGuide.hash } });
    assert.equal(staleGuide.result.isError, true);
    assert.match(staleGuide.result.content[0].text, /GUIDE_CONFLICT/);
    assert.match(staleGuide.result.content[0].text, /# Guide/);
    assert.ok(listing.includes("translation_machine"));
    const invalid = await call("tools/call", {name:"translation_machine",arguments:{save:"false"}});
    assert.equal(invalid.result.isError, true);
    const preview = await tool("translation_machine", {query:"no-matching-row-117"});
    assert.equal(preview.saved,0);
    assert.equal(preview.scanned,0);
    const full = await tool("translation_machine", {all:true, query:"no-matching-row-117"});
    assert.equal(full.all,true);
    assert.equal(full.scanned,0);
    const invalidAll = await call("tools/call", {name:"translation_machine",arguments:{all:"true"}});
    assert.equal(invalidAll.result.isError,true);
    const checked = (await call("tools/call", {name:"translation_machine",arguments:{check:true}}, 20000)).result;
    assert.equal(checked.isError, true);
    const checkData = JSON.parse(checked.content[0].text);
    assert.equal(checkData.mode, "check");
    assert.equal(checkData.ok, false);
    assert.match(checkData.advice, /mt setup/);
    const badCheck = await call("tools/call", {name:"translation_machine",arguments:{check:"yes"}});
    assert.match(badCheck.result.content[0].text, /check must be boolean/);
    const mixedCheck = await call("tools/call", {name:"translation_machine",arguments:{check:true,save:true}});
    assert.match(mixedCheck.result.content[0].text, /check cannot be combined/);
    const drafts = await tool("translation_batch",{only:"machine_drafts"});
    assert.equal(drafts.items.length,0);
    const batch = await tool("translation_batch", { limit: 50 });
    const items = batch.items || batch.data?.items;
    const vi = { "Hello there.": "Xin chào.", "Hero Quest": "Hành trình", "Fight": "Chiến đấu" };
    const entries = items.map(item => ({ id: item.id, value: vi[item.key] })).filter(entry => entry.value);
    assert.equal(entries.length, 3);
    await tool("translation_apply", { entries, revision: batch.revision });

    const subs = await tool("subs_export", { game_version: "1.0" });
    assert.equal(subs.file, path.join(fs.realpathSync(work), "release", "Hero Quest.screentrans.json"));
    assert.deepEqual([subs.entries, subs.game], [3, { title: "Hero Quest", exe: "game.exe", version: "1.0" }]);
    const outside = await call("tools/call", { name: "subs_export", arguments: { out_file: "../x.json" } });
    assert.equal(outside.result.isError, true);

    const prepared = await tool("release_prepare", {});
    assert.equal(prepared.status, "ready");
    assert.equal(prepared.installer_path, undefined);
    const built = prepared.build;
    assert.deepEqual(built.engines[0].files.sort(), ["www/data/Map001.json", "www/data/System.json"]);
    const preflight = prepared.preflight;
    assert.equal(preflight.route, "file-patch");
    assert.equal(preflight.verified, false);
    assert.ok(preflight.files.every(item => item.operation === "replace" && item.original_sha256));
    assert.equal(preflight.counts.applied, 3);
    assert.ok(Array.isArray(built.by_source));
    assert.match(built.rollback, /Gỡ cài đặt/);
    const patched = JSON.parse(fs.readFileSync(path.join(built.patch_dir, "www/data/System.json"), "utf8"));
    assert.equal(patched.gameTitle, "Hành trình");
    if (process.platform === "win32") {
      const icon = Buffer.alloc(70);   // 1x1 32-bit icon: the fixture exe has none embedded
      icon.writeUInt16LE(1, 2); icon.writeUInt16LE(1, 4); icon[6] = icon[7] = 1; icon.writeUInt16LE(1, 10); icon.writeUInt16LE(32, 12);
      icon.writeUInt32LE(48, 14); icon.writeUInt32LE(22, 18); icon.writeUInt32LE(40, 22); icon.writeUInt32LE(1, 26); icon.writeUInt32LE(2, 30);
      icon.writeUInt16LE(1, 34); icon.writeUInt16LE(32, 36); icon.writeUInt32LE(4, 42); icon.writeUInt32LE(0xff36712a, 62);
      fs.writeFileSync(path.join(work, "game.ico"), icon);
      const pkg = await tool("release_prepare", { icon: "game.ico", package_installer: true }, 120000);
      assert.equal(pkg.status, "packaged");
      assert.equal(pkg.preflight.verified, false);
      assert.ok(fs.existsSync(pkg.installer_path), "installer written");
      assert.deepEqual(pkg.summary.replaced.sort(), ["www/data/Map001.json", "www/data/System.json"]);
    }
    const original = path.join(game, "www", "data", "System.json");
    fs.writeFileSync(original, JSON.stringify({ gameTitle: "Different title", terms: { commands: ["Fight"] } }));
    const blocked = await tool("release_prepare", { package_installer: true });
    assert.equal(blocked.status, "blocked");
    assert.match(blocked.preflight.packaging_blockers.join(" "), /stale/);
    assert.equal(blocked.installer_path, undefined);
    assert.deepEqual(fs.readdirSync(game).sort(), ["Game.exe", "www"], "nothing is written into the game");
    console.log("MCP release flow: tools listed, workflow instructions, RPG Maker extract, translation, patch_build and release_package passed");
  } finally {
    child.stdin.end();
    await new Promise(resolve => child.once("close", resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => fs.rmSync(root, { recursive: true, force: true }));
