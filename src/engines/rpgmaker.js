"use strict";
// RPG Maker MV / MZ: extract every player-visible string from the data/*.json files
// and write translated copies into the project's release patch (mirrors the game folder).
//
// Locators are JSON pointers into the data file. Consecutive "Show Text" (401) or
// "Show Scrolling Text" (405) lines are one message: "<pointer to first>#401x<count>",
// translated as one text joined with "\n" and written back as however many lines it has.
const fs = require("node:fs");
const path = require("node:path");

const MESSAGE_LINES = 4;
const DB_FIELDS = {
  "Actors.json": ["name", "nickname", "profile"],
  "Classes.json": ["name"],
  "Skills.json": ["name", "description", "message1", "message2"],
  "Items.json": ["name", "description"],
  "Weapons.json": ["name", "description"],
  "Armors.json": ["name", "description"],
  "Enemies.json": ["name"],
  "States.json": ["name", "message1", "message2", "message3", "message4"],
};
const SYSTEM_ARRAYS = ["elements", "skillTypes", "weaponTypes", "armorTypes", "equipTypes"];

const esc = part => String(part).replace(/~/g, "~0").replace(/\//g, "~1");
const unesc = part => part.replace(/~1/g, "/").replace(/~0/g, "~");
const pointer = parts => parts.map(part => "/" + esc(part)).join("");

/** Locate the RPG Maker data folder: { kind: "MV"|"MZ", data, fonts, css } (game-relative, "/"). */
function detect(gameRoot) {
  for (const base of ["www", ""]) {
    const data = base ? base + "/data" : "data";
    if (!fs.existsSync(path.join(gameRoot, data, "System.json"))) continue;
    const js = path.join(gameRoot, base, "js");
    const kind = fs.existsSync(path.join(js, "rmmz_core.js")) ? "MZ" : "MV";
    const fonts = base ? base + "/fonts" : "fonts";
    return { kind, data, fonts, css: fonts + "/gamefont.css" };
  }
  return null;
}

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, "utf8").replace(/^﻿/, ""));
}

function isText(value) { return typeof value === "string" && value.trim() !== ""; }

/** Speaker name with \N[n] replaced by actor n's name when known. */
function speakerName(name, actors) {
  return name.trim().replace(/\\N\[(\d+)\]/gi, (code, n) => (isText(actors[Number(n)]) ? actors[Number(n)] : code));
}

/** Strings of one event command list. A Show Text name (101 parameter 4) becomes "Speaker: <name>" context of its text block. */
function listEntries(list, base, out, actors = []) {
  if (!Array.isArray(list)) return;
  let speaker = null;
  for (let i = 0; i < list.length; i++) {
    const command = list[i];
    if (!command || !Array.isArray(command.parameters)) continue;
    const at = base.concat(["list", i, "parameters"]);
    const params = command.parameters;
    switch (command.code) {
      case 101: // Show Text header; MZ stores the speaker name in parameter 4
        if (isText(params[4])) out.push({ locator: pointer(at.concat([4])), value: params[4] });
        speaker = isText(params[4]) ? speakerName(params[4], actors) : null;
        break;
      case 401:
      case 405: {
        let n = 0;
        while (i + n < list.length && list[i + n]?.code === command.code) n++;
        const lines = list.slice(i, i + n).map(item => String(item.parameters?.[0] ?? ""));
        const text = lines.join("\n");
        const context = command.code === 401 && speaker ? { context: "Speaker: " + speaker } : {};
        if (text.trim()) out.push({ locator: pointer(base.concat(["list", i])) + "#" + command.code + "x" + n, value: text, ...context });
        if (command.code === 401) speaker = null;
        i += n - 1;
        break;
      }
      case 102: // Show Choices
        (params[0] || []).forEach((choice, index) => { if (isText(choice)) out.push({ locator: pointer(at.concat([0, index])), value: choice }); });
        break;
      case 402: // When [choice]
        if (isText(params[1])) out.push({ locator: pointer(at.concat([1])), value: params[1] });
        break;
      case 320: case 324: case 325: // Change Name / Nickname / Profile
        if (isText(params[1])) out.push({ locator: pointer(at.concat([1])), value: params[1] });
        break;
    }
  }
}

/** [{locator, value, context?}] for one data file (name like "Map001.json"); actors[n] = actor n's name. */
function fileEntries(name, json, actors = []) {
  const out = [];
  if (DB_FIELDS[name]) {
    json.forEach((record, index) => {
      if (!record) return;
      for (const field of DB_FIELDS[name]) if (isText(record[field])) out.push({ locator: pointer([index, field]), value: record[field] });
    });
  } else if (name === "System.json") {
    for (const field of ["gameTitle", "currencyUnit"]) if (isText(json[field])) out.push({ locator: pointer([field]), value: json[field] });
    for (const field of SYSTEM_ARRAYS) (json[field] || []).forEach((value, index) => { if (isText(value)) out.push({ locator: pointer([field, index]), value }); });
    const terms = json.terms || {};
    for (const group of ["basic", "commands", "params"]) (terms[group] || []).forEach((value, index) => { if (isText(value)) out.push({ locator: pointer(["terms", group, index]), value }); });
    for (const [key, value] of Object.entries(terms.messages || {})) if (isText(value)) out.push({ locator: pointer(["terms", "messages", key]), value });
  } else if (name === "CommonEvents.json") {
    json.forEach((event, index) => { if (event) listEntries(event.list, [index], out, actors); });
  } else if (name === "Troops.json") {
    json.forEach((troop, index) => { (troop?.pages || []).forEach((page, p) => listEntries(page.list, [index, "pages", p], out, actors)); });
  } else if (/^Map\d+\.json$/.test(name)) {
    if (isText(json.displayName)) out.push({ locator: pointer(["displayName"]), value: json.displayName });
    (json.events || []).forEach((event, index) => {
      (event?.pages || []).forEach((page, p) => listEntries(page.list, ["events", index, "pages", p], out, actors));
    });
  }
  return out;
}

function dataFiles(gameRoot, info) {
  const dir = path.join(gameRoot, info.data);
  return fs.readdirSync(dir).filter(name => DB_FIELDS[name] || /^(System|CommonEvents|Troops)\.json$|^Map\d+\.json$/.test(name)).sort();
}

/** [{source, entries}] for every translatable data file of the game. */
function extract(gameRoot) {
  const info = detect(gameRoot);
  if (!info) throw new Error("no RPG Maker MV/MZ data folder (www/data or data with System.json) found");
  let actors = [];
  try { actors = readJson(path.join(gameRoot, info.data, "Actors.json")).map(actor => actor?.name); } catch { /* no actor names: \N[n] stays as written */ }
  return {
    info,
    sources: dataFiles(gameRoot, info).map(name => {
      const source = info.data + "/" + name;
      return { source, entries: fileEntries(name, readJson(path.join(gameRoot, info.data, name)), actors) };
    }),
  };
}

function resolvePointer(root, locator) {
  const parts = locator.split("/").slice(1).map(unesc);
  let parent = null, key = null, node = root;
  for (const part of parts) {
    if (node == null || typeof node !== "object") return null;
    parent = node;
    key = Array.isArray(node) ? Number(part) : part;
    node = node[key];
  }
  return { parent, key, node };
}

/**
 * Apply translations to one parsed data file.
 * rows: [{locator, key (source text), value}]. Returns { applied, stale: [locator], long: [locator] }.
 */
function applyRows(json, rows) {
  const result = { applied: 0, stale: [], long: [] };
  const messages = [], fields = [];
  for (const row of rows) (row.locator.includes("#") ? messages : fields).push(row);
  for (const row of fields) {
    const target = resolvePointer(json, row.locator);
    if (!target || target.node !== row.key) { result.stale.push(row.locator); continue; }
    target.parent[target.key] = row.value;
    result.applied++;
  }
  // Message blocks change the length of their list: apply bottom-up per list.
  const parsed = messages.map(row => {
    const [where, spec] = row.locator.split("#");
    const match = /^(401|405)x(\d+)$/.exec(spec || "");
    const index = Number(where.slice(where.lastIndexOf("/") + 1));
    return { row, list: where.slice(0, where.lastIndexOf("/")), index, code: match && Number(match[1]), count: match && Number(match[2]) };
  }).sort((a, b) => a.list === b.list ? b.index - a.index : a.list < b.list ? -1 : 1);
  for (const item of parsed) {
    const target = item.code && resolvePointer(json, item.list);
    const list = target?.node;
    const block = Array.isArray(list) ? list.slice(item.index, item.index + item.count) : [];
    if (block.length !== item.count || block.some(cmd => cmd?.code !== item.code) ||
        list[item.index + item.count]?.code === item.code ||
        block.map(cmd => String(cmd.parameters?.[0] ?? "")).join("\n") !== item.row.key) {
      result.stale.push(item.row.locator);
      continue;
    }
    const lines = item.row.value.split(/\r?\n/);
    if (item.code === 401 && lines.length > MESSAGE_LINES) result.long.push(item.row.locator);
    const indent = block[0].indent ?? 0;
    list.splice(item.index, item.count, ...lines.map(line => ({ code: item.code, indent, parameters: [line] })));
    result.applied++;
  }
  return result;
}

/** CSS for MV's www/fonts/gamefont.css pointing GameFont at the given file name. */
function fontCss(original, fontName) {
  const url = 'url("' + fontName.replace(/"/g, "") + '")';
  if (original && /src\s*:\s*url\([^)]*\)/i.test(original)) return original.replace(/src\s*:\s*url\([^)]*\)/i, "src: " + url);
  return "@font-face {\n    font-family: GameFont;\n    src: " + url + ";\n}\n";
}

module.exports = { detect, extract, fileEntries, applyRows, fontCss, MESSAGE_LINES };
