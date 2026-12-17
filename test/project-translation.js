"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createCipheriv } = require("node:crypto");
const { initProject, withProjectLock } = require("../src/core/project");
const { batchProjectTranslations, applyProjectTranslations, mergeJsonSource } = require("../src/core/project-translation");

const temp = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, "na-hook-project-translation-"));
try {
  const game = path.join(root, "Game Files");
  const output = path.join(root, "Localization Project");
  fs.mkdirSync(game);
  fs.mkdirSync(output);
  const project = initProject(output, game);
  const file = path.join(output, project.outputs.translations);
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  const source = path.join(game, "ui.json");
  const encodedSource = path.join(game, "EN_Language.json");
  const encodedDestination = path.join(output, "encoded.json");
  fs.writeFileSync(encodedSource, Buffer.from(JSON.stringify({ 101: "Café" }), "utf8").toString("base64"));
  assert.equal(mergeJsonSource(project, encodedSource, encodedDestination).added, 1);
  const [encodedRow] = JSON.parse(fs.readFileSync(encodedDestination, "utf8")).strings;
  assert.equal(encodedRow.key, "Café");
  assert.equal(encodedRow.source_ref.locator, "/101");
  const loginSource = "reverse1999_Data/StreamingAssets/EN_Language.json";
  const loginFile = path.join(game, loginSource);
  fs.mkdirSync(path.dirname(loginFile), { recursive: true });
  const originalLogin = Buffer.from(JSON.stringify({ 801: "Start ", 107: "Confirm" })).toString("base64");
  fs.writeFileSync(loginFile, originalLogin);
  mergeJsonSource(project, loginFile, file);
  const login = read();
  login.strings.find(row => row.source_ref?.locator === "/801").value = "Bắt đầu ";
  fs.writeFileSync(file, JSON.stringify(login));
  const { buildPatch } = require("../src/release/patch-build");
  const { prepareRelease } = require("../src/release/package-release");
  const patch = buildPatch(project);
  const sidecar = path.join(patch.patch_dir, loginSource.replace(".json", "_vi.json"));
  assert.deepEqual(JSON.parse(Buffer.from(fs.readFileSync(sidecar, "utf8"), "base64")), { 801: "Bắt đầu ", 107: "Confirm" });
  assert.equal(fs.readFileSync(loginFile, "utf8"), originalLogin);
  assert.throws(() => prepareRelease(project), /verified.*adapter/i);
  fs.unlinkSync(file);
  const language = "reverse1999_Data/StreamingAssets/PersistentRoot/configs/language/json_language_en.json.dat";
  const languagePath = path.join(game, language);
  fs.mkdirSync(path.dirname(languagePath), { recursive: true });
  function writeLanguage(rows) {
    const cipher = createCipheriv("aes-256-cbc", Buffer.from("@_#*&Reverse2806                "), Buffer.from("!_#@2022_Skyfly)"));
    fs.writeFileSync(languagePath, Buffer.concat([
      Buffer.alloc(48), cipher.update(JSON.stringify(["language_en", rows])), cipher.final(),
    ]));
  }
  const extractLanguage = () => JSON.parse(execFileSync(process.execPath, [
    path.resolve(__dirname, "../bin/na-hook.js"), "extract", "--source", language,
  ], { encoding: "utf8", env: { ...process.env, NA_HOOK_WORKDIR: output } }));
  writeLanguage([["language_100001", "A line of dialogue."], ["language_100002", ""], ["language_100003", "Next line."]]);
  assert.equal(extractLanguage().added, 2);
  const firstExtract = read().strings;
  assert.equal(firstExtract[0].source_ref.locator, "/language_100001");
  writeLanguage([["language_100003", "Next line."], ["language_100001", "A line of dialogue."]]);
  assert.equal(extractLanguage().retained, 2);
  assert.deepEqual(read().strings.map(row => row.id), firstExtract.map(row => row.id));
  const story = read();
  const storyRow = story.strings.find(row => row.source_ref.locator === "/language_100001");
  storyRow.value = "Một câu thoại.";
  fs.writeFileSync(file, JSON.stringify(story));
  const storyPatch = buildPatch(project);
  const storyPayload = JSON.parse(fs.readFileSync(path.join(storyPatch.patch_dir, "na-hook-reverse1999-locales.json"), "utf8"));
  assert.deepEqual(storyPayload.tables, [{ source: language, entries: { language_100001: "Một câu thoại." } }]);
  assert.throws(() => prepareRelease(project), /story payload.*adapter/i);
  fs.writeFileSync(file, JSON.stringify({
    metadata: { language: "vi" },
    glossary: [{ term: "Start", translation: "Bắt đầu" }],
    strings: [
      { key: "Start", value: "", source_fn: "legacy" },
      { id: "greeting", key: "<b>Hello {0}</b>", value: "<b>Xin chào {0}</b>" },
    ],
  }));

  const initial = batchProjectTranslations(project, { only: "all", offset: 0, limit: 1 });
  assert.equal(initial.revision, 0);
  assert.equal(initial.next_offset, 1);
  assert.equal(initial.items[0].key, "Start");
  const startId = initial.items[0].id;
  assert.ok(startId);
  assert.equal(batchProjectTranslations(project, { only: "all" }).items[0].id, startId);

  const editor = applyProjectTranslations(project, {
    revision: initial.revision,
    entries: [{ id: startId, value: "Bắt đầu", expected_value: "" }],
  });
  assert.equal(editor.applied, 1);
  assert.equal(editor.revision, 1);
  const agent = batchProjectTranslations(project, { only: "all" });
  assert.equal(agent.items[0].value, "Bắt đầu");
  assert.equal(agent.items[0].status, "translated");

  const mixed = applyProjectTranslations(project, {
    revision: initial.revision,
    entries: [
      { id: startId, value: "Ghi đè", expected_value: "" },
      { id: "greeting", value: "<b>Chào {0}</b>", expected_value: "<b>Xin chào {0}</b>" },
    ],
  });
  assert.equal(mixed.applied, 1);
  assert.equal(mixed.conflicts.length, 1);
  assert.equal(mixed.conflicts[0].id, startId);
  assert.equal(mixed.conflicts[0].value, "Bắt đầu");
  assert.equal(read().strings[1].value, "<b>Chào {0}</b>");

  const bad = applyProjectTranslations(project, {
    revision: mixed.revision,
    entries: [
      { id: "greeting", value: "<b>Thiếu chỗ giữ</b>" },
      { id: "greeting", value: "Thiếu định dạng {0}" },
      { id: "missing", key: "Start", value: "Bản sai" },
      { id: 0, key: "Start", value: "Bản sai" },
    ],
  });
  assert.equal(bad.applied, 0);
  assert.equal(bad.rejected.length, 4);
  assert.ok(bad.rejected[0].errors.some(error => error.includes("{0}")));
  assert.ok(bad.rejected[1].errors.some(error => error.includes("<b>")));
  assert.equal(bad.revision, mixed.revision);
  assert.equal(read().strings[0].value, "Bắt đầu");
  assert.equal(read().strings[1].value, "<b>Chào {0}</b>");

  const legacy = applyProjectTranslations(project, {
    entries: [{ key: "Start", value: "Bắt đầu thôi" }, { index: 1, value: "<b>Xin chào {0}</b>" }],
  });
  assert.equal(legacy.applied, 2);
  assert.equal(read().glossary[0].translation, "Bắt đầu");
  assert.equal(read().metadata.language, "vi");
  assert.equal(read().strings[0].source_fn, "legacy");
  assert.throws(() => withProjectLock(project.root, () => applyProjectTranslations(project, {
    entries: [{ key: "Start", value: "Busy" }],
  })), /locked/i);

  fs.writeFileSync(source, JSON.stringify({ window: "Open", start: "Start" }));
  mergeJsonSource(project, source, file);
  const before = batchProjectTranslations(project, { only: "all" });
  assert.equal(before.items.find(item => item.key === "Start").value, "Bắt đầu thôi");
  const original = before.items.find(item => item.key === "Open");
  assert.equal(original.value, "");
  fs.writeFileSync(source, JSON.stringify({ window: "Close", start: "Start" }));
  mergeJsonSource(project, source, file);
  const staleSource = applyProjectTranslations(project, {
    revision: before.revision,
    entries: [{ id: original.id, expected_value: "", value: "Mở" }],
  });
  assert.equal(staleSource.conflicts.length, 1);
  const flagged = batchProjectTranslations(project, { only: "flagged" });
  assert.ok(flagged.items.some(item => item.id === original.id && item.key === "Close" && item.status === "needs_review"));

  // speaker context changes never touch the translation
  const { mergeSourceEntries } = require("../src/core/project-translation");
  const talk = "talk.json";
  mergeSourceEntries(project, talk, [{ locator: "a", value: "Hi.", context: "Speaker: A" }]);
  const talkRow = () => read().strings.find(row => row.source_ref?.path === talk);
  const talkId = talkRow().id;
  applyProjectTranslations(project, { entries: [{ id: talkId, expected_value: "", value: "Chào." }], revision: batchProjectTranslations(project, { id: talkId }).revision });
  mergeSourceEntries(project, talk, [{ locator: "a", value: "Hi.", context: "Speaker: B" }]);
  assert.deepEqual([talkRow().id, talkRow().value, talkRow().status, talkRow().source_context], [talkId, "Chào.", "translated", "Speaker: B"]);
  mergeSourceEntries(project, talk, [{ locator: "a", value: "Hi." }]);
  assert.equal(talkRow().source_context, undefined, "a speaker that disappeared is cleared");
  assert.deepEqual([talkRow().value, talkRow().status], ["Chào.", "translated"]);

  assert.throws(() => batchProjectTranslations(project, { file: source }), /outside/i);
  assert.throws(() => applyProjectTranslations(project, { file: source }), /outside/i);
  console.log("Project translations: stable IDs, legacy edits, per-row conflicts, strict tags, and source revisions passed.");
} finally {
  const resolved = fs.realpathSync(root);
  assert.equal(path.dirname(resolved), temp);
  assert.match(path.basename(resolved), /^na-hook-project-translation-/);
  fs.rmSync(resolved, { recursive: true });
}
