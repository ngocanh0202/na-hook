"use strict";

const reverse1999 = require("./reverse1999");
const { resolveWithin } = require("../../core/project");

function buildPatch(project, bySource, write) {
  const loginRows = bySource.get(reverse1999.LOGIN_SOURCE);
  const locales = [...bySource].filter(([source]) => reverse1999.isLocaleSource(source));
  if (!loginRows?.length && !locales.length) return null;
  const report = { engine: "Reverse:1999", applied: 0, stale: [], files: [],
    note: "Reverse:1999 payloads require a compatible adapter; verify translated text in game before release." };
  if (loginRows?.length) {
    const source = resolveWithin(project.game_root, reverse1999.LOGIN_SOURCE);
    const { applied, stale, payload } = reverse1999.buildLoginSidecar(source, loginRows);
    report.applied += applied;
    report.stale.push(...stale.map(locator => reverse1999.LOGIN_SOURCE + locator));
    if (applied) report.files.push(write(reverse1999.LOGIN_SIDECAR, payload));
  }
  const tables = [];
  for (const [source, rows] of locales) {
    const input = resolveWithin(project.game_root, source);
    const original = new Map(reverse1999.readLanguageEntries(input).map(row => [row.locator, row.value]));
    const entries = Object.create(null);
    for (const { locator, key, value } of rows) {
      if (original.get(locator) !== key) {
        report.stale.push(source + locator);
        continue;
      }
      entries[locator.slice(1)] = value;
    }
    const count = Object.keys(entries).length;
    if (count) tables.push({ source, entries });
    report.applied += count;
  }
  if (tables.length) {
    report.files.push(write(reverse1999.LOCALE_PAYLOAD, JSON.stringify({ schema_version: 1, tables })));
  }
  return report;
}

function validateRelease(patch, verified) {
  const loginSidecar = reverse1999.LOGIN_SIDECAR.toLowerCase();
  if (patch.some(item => item.path.toLowerCase() === reverse1999.LOCALE_PAYLOAD)) {
    throw new Error("Reverse:1999 story payload requires an adapter that supports and verifies this format before packaging");
  }
  if (!verified && patch.some(item => item.path.replace(/\\/g, "/").toLowerCase() === loginSidecar)) {
    throw new Error("Reverse:1999 login sidecar requires a verified compatible adapter before packaging");
  }
}

module.exports = {
  id: "reverse1999",
  matchesSource: reverse1999.languageTableName,
  extract: reverse1999.readLanguageEntries,
  buildPatch,
  validateRelease,
};
