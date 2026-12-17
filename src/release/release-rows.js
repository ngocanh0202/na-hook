"use strict";
// Which translation rows ship in a release (patch, proxy TSV, injection, native runtime),
// why the others are held back, and the bounded per-source report the agent reads to fix
// them. Rule: a row that cannot ship keeps the game's original text; it never fails the build.
const { TranslateModule } = require("../core/translate");

const REASONS = ["invalid", "stale", "unmatched", "changes_requested", "needs_review", "source_missing", "not_approved"];
const MAX_SOURCES = 50;
const MAX_IDS = 20;

const ROLLBACK = {
  patch: "na-hook never writes into the game folder. The installer backs up every file it replaces; 'Gỡ cài đặt' restores and verifies them. To discard this build, rebuild or delete release/patch.",
  inject: "In memory only: frida_stop (or restarting the game) removes the injected text. No file was changed.",
  native: "The game folder is untouched: stop using play.bat and delete the generated native/<bits>bit folder to undo.",
  nikke: "Close NIKKE and its launcher, then nikke_restore: one restore per apply, newest first. After a game update the patched catalog is already replaced and restore refuses.",
};

/** {count, ids} with at most max ids. */
function capIds(list, max = MAX_IDS) {
  return { count: list.length, ids: list.slice(0, max) };
}

function heldReason(row, requireApproved) {
  if (row.source_missing) return "source_missing";
  if (row.status === "needs_review") return "needs_review";
  if (!row.value) return null;
  const state = row.review?.state;
  if (state === "changes_requested") return "changes_requested";
  if (requireApproved && state !== "approved") return "not_approved";
  return "";
}

/**
 * Split rows into ship / held / untranslated. One reason per held row; placeholder
 * checks run only on rows that would otherwise ship. File-level errors (empty key,
 * duplicate id/key) still throw.
 */
function selectRows(rows, { requireApproved = false, strictTags = true } = {}) {
  const held = [], untranslated = [], candidates = [];
  for (const row of rows) {
    const reason = heldReason(row, requireApproved);
    if (reason === null) untranslated.push(row);
    else if (reason) held.push({ row, reason });
    else candidates.push(row);
  }
  const check = new TranslateModule().validate(candidates, { strictTags });
  const rowMessages = new Set(Object.values(check.row_errors).flat());
  const fileErrors = check.errors.filter(message => !rowMessages.has(message));
  if (fileErrors.length) throw new Error("translation validation failed: " + fileErrors.slice(0, 20).join(" | "));
  const ship = [];
  candidates.forEach((row, index) => {
    const errors = check.row_errors[index];
    if (errors) held.push({ row, reason: "invalid", error: errors[0] });
    else ship.push(row);
  });
  const order = new Map(rows.map((row, index) => [row, index]));
  held.sort((a, b) => order.get(a.row) - order.get(b.row));
  return { ship, held, untranslated };
}

/**
 * Per-source report: only sources with held rows, most held first, capped.
 * shipped: [{source,id}], held: [{source,id,reason,error?}], untranslated: [{source}].
 */
function sourceReport({ shipped = [], held = [], untranslated = [] }) {
  const sources = new Map();
  const entry = source => {
    if (!sources.has(source)) sources.set(source, { applied: 0, untranslated: 0, held: 0, reasons: {} });
    return sources.get(source);
  };
  for (const item of shipped) entry(item.source).applied++;
  for (const item of untranslated) entry(item.source).untranslated++;
  for (const item of held) {
    const info = entry(item.source);
    info.held++;
    (info.reasons[item.reason] = info.reasons[item.reason] || []).push(item.reason === "invalid" ? { id: item.id, error: item.error } : item.id);
  }
  const problems = [...sources].filter(([, info]) => info.held)
    .sort(([a, x], [b, y]) => y.held - x.held || (a < b ? -1 : a > b ? 1 : 0));
  const by_source = problems.slice(0, MAX_SOURCES).map(([source, info]) => {
    const out = { source, applied: info.applied, untranslated: info.untranslated };
    for (const reason of REASONS) if (info.reasons[reason]) out[reason] = capIds(info.reasons[reason]);
    return out;
  });
  return { by_source, sources_clean: sources.size - problems.length };
}

module.exports = { REASONS, ROLLBACK, MAX_IDS, selectRows, sourceReport, capIds };
