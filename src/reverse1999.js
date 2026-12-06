"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createDecipheriv } = require("node:crypto");
const { TextDecoder } = require("node:util");

function languageTableName(filename) {
  return /^json_(language_(?:server_)?[a-z]{2})\.json\.dat$/i.exec(path.basename(filename))?.[1].toLowerCase();
}

function readLanguageEntries(filename) {
  const tableName = languageTableName(filename);
  const payloadOffset = 48;
  const size = fs.statSync(filename).size;
  if (size > 64 * 1024 * 1024) throw new Error("Reverse:1999 language table exceeds the 64 MiB extraction limit");
  const bytes = fs.readFileSync(filename);
  const payload = bytes.subarray(payloadOffset);
  if (!payload.length || payload.length % 16) throw new Error("invalid Reverse:1999 language table payload size");

  // Reverse:1999 text asset format documented by hax0r31337/re1999-tools (text-assets.py).
  let table;
  try {
    const decipher = createDecipheriv("aes-256-cbc", Buffer.from("@_#*&Reverse2806                "), Buffer.from("!_#@2022_Skyfly)"));
    const plaintext = Buffer.concat([decipher.update(payload), decipher.final()]);
    table = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch (error) {
    throw new Error("could not decode Reverse:1999 language table " + path.basename(filename), { cause: error });
  }
  if (!tableName || !Array.isArray(table) || table.length !== 2 || table[0] !== tableName || !Array.isArray(table[1])) {
    throw new Error("invalid Reverse:1999 language table structure");
  }
  const seen = new Set();
  const entries = [];
  for (const row of table[1]) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" ||
      !/^language_\d+$/.test(row[0]) || typeof row[1] !== "string" || seen.has(row[0])) {
      throw new Error("invalid or duplicate entry in Reverse:1999 language table");
    }
    const [id, value] = row;
    seen.add(id);
    if (value.trim()) entries.push({ locator: "/" + id, value });
  }
  return entries;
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

module.exports = { languageTableName, readLanguageEntries, LOGIN_SOURCE, LOGIN_SIDECAR, buildLoginSidecar, LOCALE_PAYLOAD, isLocaleSource };
