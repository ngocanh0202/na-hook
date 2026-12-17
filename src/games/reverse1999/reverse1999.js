"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createDecipheriv, createCipheriv } = require("node:crypto");
const { TextDecoder } = require("node:util");

function languageTableName(filename) {
  return /^json_(language_(?:server_)?[a-z]{2})\.json\.dat$/i.exec(path.basename(filename))?.[1].toLowerCase();
}

function readLanguageEntries(filename) {
  const tableName = languageTableName(filename);

  const size = fs.statSync(filename).size;
  if (size > 64 * 1024 * 1024) throw new Error("Reverse:1999 language table exceeds the 64 MiB extraction limit");
  const bytes = fs.readFileSync(filename);
  return decodeLanguage(bytes, tableName)[1].filter(row => row[1].trim())
    .map(([id, value]) => ({ locator: "/" + id, value }));
}

function decodeLanguage(bytes, tableName) {
  const payload = bytes.subarray(48);
  if (!payload.length || payload.length % 16) throw new Error("invalid Reverse:1999 language table payload size");

  // Reverse:1999 text asset format documented by hax0r31337/re1999-tools (text-assets.py).
  let table;
  try {
    const decipher = createDecipheriv("aes-256-cbc", Buffer.from("@_#*&Reverse2806                "), Buffer.from("!_#@2022_Skyfly)"));
    const plaintext = Buffer.concat([decipher.update(payload), decipher.final()]);
    table = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch (error) {
    throw new Error("could not decode Reverse:1999 language table " + tableName, { cause: error });
  }
  if (!tableName || !Array.isArray(table) || table.length !== 2 || table[0] !== tableName || !Array.isArray(table[1])) {
    throw new Error("invalid Reverse:1999 language table structure");
  }
  const seen = new Set();

  for (const row of table[1]) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" ||
      !/^language_\d+$/.test(row[0]) || typeof row[1] !== "string" || seen.has(row[0])) {
      throw new Error("invalid or duplicate entry in Reverse:1999 language table");
    }
    seen.add(row[0]);
  }
  return table;
}

function patchLanguage(bytes, name, rows) {
  const table = decodeLanguage(bytes, name);
  const edits = new Map(rows.map(row => [row.locator, row]));
  let applied = 0;
  for (const row of table[1]) {
    const edit = edits.get("/" + row[0]);
    if (edit && edit.key === row[1] && edit.value !== row[1]) {
      row[1] = edit.value;
      applied++;
    }
  }
  if (!applied) return { data: bytes, applied };
  const cipher = createCipheriv("aes-256-cbc", Buffer.from("@_#*&Reverse2806                "), Buffer.from("!_#@2022_Skyfly)"));
  const json = JSON.stringify(table);
  const data = Buffer.concat([bytes.subarray(0, 48), cipher.update(json), cipher.final()]);
  if (JSON.stringify(decodeLanguage(data, name)) !== json) throw new Error("Language round trip failed");
  return { data, applied };
}

const LOGIN_SOURCE = "reverse1999_Data/StreamingAssets/EN_Language.json";
const LOGIN_SIDECAR = "reverse1999_Data/StreamingAssets/EN_Language_vi.json";
const LOCALE_PAYLOAD = "na-hook-reverse1999-locales.json";
const LOCALE_SOURCE = /^reverse1999_Data\/StreamingAssets\/(?:Windows|PersistentRoot)\/configs\/language\//i;

function isLocaleSource(source) {
  return LOCALE_SOURCE.test(source) && Boolean(languageTableName(source));
}

function buildLoginSidecar(filename, rows) {
  const source = fs.readFileSync(filename, "utf8");
  const data = JSON.parse(Buffer.from(source, "base64").toString("utf8").replace(/^\uFEFF/, ""));
  if (!data || Array.isArray(data) || typeof data !== "object") throw new Error("invalid Reverse:1999 login language table");
  let applied = 0;
  const stale = [];
  for (const { locator, key, value } of rows) {
    const id = /^\/(\d+)$/.exec(locator)?.[1];
    if (!id || !Object.prototype.hasOwnProperty.call(data, id) || data[id] !== key) {
      stale.push(locator);
      continue;
    }
    data[id] = value;
    applied++;
  }
  return { applied, stale, payload: Buffer.from(JSON.stringify(data), "utf8").toString("base64") };
}

module.exports = { decodeLanguage, patchLanguage, languageTableName, readLanguageEntries, LOGIN_SOURCE, LOGIN_SIDECAR, buildLoginSidecar, LOCALE_PAYLOAD, isLocaleSource };
