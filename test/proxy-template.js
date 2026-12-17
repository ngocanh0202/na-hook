"use strict";
// Proxy DLL template: forwarders from the real System32 DLL, recipe, quiet runtime defaults,
// evidence recording and the release path (verify -> manifest with DLL + TSV).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { initProject, writeJsonAtomic } = require("../src/core/project");
const { makePeImage } = require("./fixtures/pe-images");

if (process.platform !== "win32") {
  console.log("Skipped proxy template checks (Windows system DLLs required)");
  process.exit(0);
}
const { createProxyTemplate, writeEvidence } = require("../src/release/proxy-template");
const { verifyProxy, getVerifiedProxy } = require("../src/release/release");
const { prepareRelease } = require("../src/release/package-release");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "na-hook-proxy-template-"));
try {
  const game = path.join(root, "game");
  const dir = path.join(root, "project");
  for (const target of [game, dir]) fs.mkdirSync(target);
  fs.writeFileSync(path.join(game, "Game.exe"), makePeImage(64));
  const project = initProject(dir, game, { exe: "Game.exe" });

  assert.throws(() => createProxyTemplate(project, { dll: "kernel32" }), /KnownDLL/);
  assert.throws(() => createProxyTemplate(project, { dll: "../evil" }), /plain DLL name/);
  const made = createProxyTemplate(project, {});
  assert.equal(made.dll, "version.dll");
  assert.equal(made.bits, 64);
  assert.ok(made.forwarded >= 15, "every version.dll export is forwarded");
  const adapter = path.join(dir, "adapter");
  for (const file of ["nahook_rt.cpp", "nahook_proxy.cpp", "template_match.inc", "ui_translation_lookup.inc", "exports.inc", "nahook.cfg", "recipe.json", "minhook/include/MinHook.h", "minhook/src/hook.c"]) {
    assert.ok(fs.existsSync(path.join(adapter, file)), file);
  }
  const exportsInc = fs.readFileSync(path.join(adapter, "exports.inc"), "utf8");
  const systemRoot = (process.env.SystemRoot || "C:\\Windows").replace(/\\/g, "\\\\");
  assert.match(exportsInc, new RegExp('#pragma comment\\(linker, "/export:GetFileVersionInfoW=' + systemRoot.replace(/\\/g, "\\\\") + '\\\\\\\\System32\\\\\\\\version\\.GetFileVersionInfoW,@\\d+"\\)'));
  const recipe = JSON.parse(fs.readFileSync(path.join(adapter, "recipe.json"), "utf8"));
  assert.deepEqual({ source: recipe.source, output: recipe.output, runtime: recipe.runtime, bits: recipe.bits },
    { source: "adapter/nahook_proxy.cpp", output: "adapter/version.dll", runtime: "native", bits: 64 });
  assert.equal(recipe.extra_sources.length, 5);
  assert.deepEqual(recipe.include, ["adapter/minhook/include"]);
  const rt = fs.readFileSync(path.join(adapter, "nahook_rt.cpp"), "utf8");
  assert.match(rt, /#ifdef NAHOOK_PROXY[\s\S]*g_log = g_cfg\["log"\] == "1";[\s\S]*g_reportMisses = g_cfg\["untranslated"\] == "1";/);
  assert.match(fs.readFileSync(path.join(adapter, "nahook_proxy.cpp"), "utf8"), /#define NAHOOK_PROXY 1\s+#include "nahook_rt.cpp"\s+#include "exports.inc"/);

  fs.writeFileSync(path.join(adapter, "nahook.cfg"), "hooks=unity\r\nlog=1\r\n");
  createProxyTemplate(project, {});
  assert.equal(fs.readFileSync(path.join(adapter, "nahook.cfg"), "utf8"), "hooks=unity\r\nlog=1\r\n", "user config survives a refresh");

  // Stand-in for the compiled proxy (cl.exe output): a native 64-bit DLL image.
  const dll = makePeImage(64);
  dll.writeUInt16LE(dll.readUInt16LE(0x84 + 18) | 0x2000, 0x84 + 18);
  fs.writeFileSync(path.join(adapter, "version.dll"), dll);
  assert.throws(() => writeEvidence(project, "adapter/version.dll", "  "), /observed/);
  const evidence = writeEvidence(project, "adapter/version.dll", "Bắt đầu trò chơi");
  assert.equal(evidence.runtime, "native");
  assert.equal(evidence.destination, "version.dll");
  assert.equal(evidence.fingerprint.executable.path, "Game.exe");
  const verified = verifyProxy(project, "adapter/version.dll");
  assert.equal(verified.destination, "version.dll");
  writeJsonAtomic(path.join(dir, project.outputs.translations), { strings: [{ key: "Start Game", value: "Bắt đầu trò chơi" }] });
  const release = prepareRelease(project, getVerifiedProxy(project, "adapter/version.dll"));
  assert.deepEqual(release.manifest.files.map(file => file.path), ["version.dll", "na-hook-translations.tsv"]);
  assert.equal(release.manifest.proxy.runtime, "native");
  assert.deepEqual(fs.readdirSync(game), ["Game.exe"]);
  console.log("Proxy template: System32 forwarders, recipe, quiet proxy runtime, evidence, verification and release manifest passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
