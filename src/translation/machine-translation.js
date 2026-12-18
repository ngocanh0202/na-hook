"use strict";

const { TAG_RE_SRC, TranslateModule } = require("../core/translate");
const { batchProjectTranslations, applyProjectTranslations } = require("../core/project-translation");

const token = new RegExp([
  String.raw`\[\[[^\]\r\n]+\]\]|\{[^{}\r\n]+\}|<[^<>\r\n]+>`,
  TAG_RE_SRC,
  String.raw`https?://[^\s<>]+|[\w.+-]+@[\w.-]+|@[\w]+|\b[\w.-]+_[\w.-]+\b|\d+(?:[.,:]\d+)*(?:[.)](?=\s))?|[\r\n\t]+`,
].join("|"), "g");

// Tags, placeholders, ids, numbers and line breaks become markers the model must keep.
function protect(key) {
  const tokens = [];
  const text = key.replace(token, match => { tokens.push(match); return "⟦" + tokens.length + "⟧"; });
  return { text, tokens };
}

// null when a marker is missing, repeated or unknown.
function restore(value, tokens) {
  const seen = new Map();
  for (const m of value.matchAll(/⟦(\d+)⟧/g)) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
  if (seen.size !== tokens.length) return null;
  for (let i = 1; i <= tokens.length; i++) if (seen.get(String(i)) !== 1) return null;
  return value.replace(/⟦(\d+)⟧/g, (_, n) => tokens[Number(n) - 1]);
}

function skipReason(row) {
  if (row.status !== "untranslated" || row.value || row.source_missing || row.review) return "not_new";
  const key = row.key.trim();
  if (/\p{Script=Cyrillic}/u.test(key)) return "cyrillic";
  if (!/[A-Za-z]{2}/.test(key)) return "no_text";
  if (/^(?:[\w.-]+[\\/])+[\w.-]+$|^[\w.-]+\.(?:json|dll|wav|png|asset|prefab|exe)$/i.test(key) ||
      /^[A-Z0-9_.:/\\ -]+$/.test(key)) return "technical_or_uppercase";
  return null;
}

async function page(project, options, translate, expectedRevision) {
  const { save, ...filters } = options;
  const batch = batchProjectTranslations(project, { ...filters, only: "untranslated" });
  if (expectedRevision != null && batch.revision !== expectedRevision) throw new Error("Project changed between batches");
  const requests = new Map(), pending = [], skipped = {}, errors = [], drafts = [];
  const skip = reason => { skipped[reason] = (skipped[reason] || 0) + 1; };
  for (const row of batch.items) {
    const reason = skipReason(row);
    if (reason) { skip(reason); continue; }
    const { text, tokens } = protect(row.key);
    if (!/[A-Za-z]{2}/.test(text.replace(/⟦\d+⟧/g, " "))) { skip("protected_only"); continue; }
    const terms = row.glossary.filter(g => g.translation.trim()).map(g => ({ term: g.term, translation: g.translation }));
    const id = JSON.stringify([text, terms]);
    if (!requests.has(id)) requests.set(id, { index: requests.size, request: { text, terms } });
    pending.push({ row, text, tokens, index: requests.get(id).index });
  }
  const list = [...requests.values()].map(r => r.request);
  const results = list.length ? await translate(list) : [];
  if (!Array.isArray(results) || results.length !== list.length) throw new Error("Invalid Hy-MT response");
  const validator = new TranslateModule();
  for (const { row, text, tokens, index } of pending) {
    const result = results[index] || {};
    if (result.error || typeof result.value !== "string" || !result.value.trim()) {
      errors.push({ id: row.id, error: result.error || "Empty model output" });
      continue;
    }
    const value = restore(result.value, tokens);
    if (value == null) { errors.push({ id: row.id, error: "Protected tokens changed" }); continue; }
    if (text.length > 35 && result.value.length < text.length * 0.45) {
      errors.push({ id: row.id, error: "Possible truncated translation, review with AI" });
      continue;
    }
    if (value === row.key) { skip("unchanged"); continue; }
    const sorted = text => JSON.stringify((text.match(token) || []).sort());
    if (sorted(value) !== sorted(row.key)) {
      errors.push({ id: row.id, error: "Protected tokens changed" });
      continue;
    }
    const check = validator.validate({ strings: [{ key: row.key, value }], glossary: row.glossary }, { strictTags: true });
    if (!check.valid) { errors.push({ id: row.id, error: check.errors }); continue; }
    drafts.push({ id: row.id, key: row.key, value, warnings: check.warnings });
  }
  const report = { mode: "machine", provider: "hy-mt", revision: batch.revision, scanned: batch.items.length,
    skipped, errors, drafts, saved: 0, next_offset: batch.next_offset };
  if (save && drafts.length) {
    report.write = applyProjectTranslations(project, {
      revision: batch.revision,
      entries: drafts.map(({ id, key, value }) => ({ id, expected_key: key, expected_value: "", value })),
    }, { machineDraft: true });
    report.saved = report.write.applied;
    report.next_offset = report.write.conflicts.length ? null :
      batch.next_offset == null ? null : batch.next_offset - report.saved;
  }
  return report;
}

// budgetMs (MCP): stop paging once it is spent and hand back next_offset, so a call returns in time.
async function machine(project, options = {}, provider, { budgetMs } = {}) {
  const startedAt = Date.now();
  const { all = false, ...filters } = options;
  if (typeof all !== "boolean") throw new Error("all must be boolean");
  const translate = provider || require("./hy-mt").provider();
  {
    if (!all) return await page(project, filters, translate);
    const summary = { mode:"machine", provider:"hy-mt", all:true, batches:0,
      scanned:0, translated:0, saved:0, skipped:{}, errors:[], drafts:[], error_count:0,
      rejected_count:0, conflict_count:0, next_offset:filters.offset ?? 0 };
    let sampleBytes = 0;
    function sample(list, items) {
      for (const item of items) {
        if (list.length >= 10) break;
        const size = Buffer.byteLength(JSON.stringify(item));
        if (sampleBytes + size > 60000) continue;
        sampleBytes += size;
        list.push(item);
      }
    }
    do {
      let part;
      try {
        part = await page(project, { ...filters, limit:filters.limit ?? 500, offset:summary.next_offset },
          translate, summary.revision);
      } catch (error) {
        if (!summary.batches) throw error;
        summary.error_count++;
        summary.errors.push({error:error.message.slice(0,1000)});
        summary.stopped = true;
        break;
      }
      summary.batches++;
      summary.scanned += part.scanned;
      summary.translated += part.drafts.length;
      summary.saved += part.saved;
      summary.error_count += part.errors.length;
      summary.rejected_count += part.write?.rejected.length || 0;
      summary.conflict_count += part.write?.conflicts.length || 0;
      summary.revision = part.write?.revision ?? part.revision;
      for (const [key,n] of Object.entries(part.skipped)) summary.skipped[key] = (summary.skipped[key] || 0) + n;
      sample(summary.errors, [...part.errors, ...(part.write?.rejected || []), ...(part.write?.conflicts || [])]);
      sample(summary.drafts, part.drafts);
      // Saving removes rows from the untranslated set. Advance past deferred rows only.
      summary.next_offset = part.next_offset;
      if (summary.conflict_count || summary.revision !== part.revision + Number(part.saved > 0)) {
        summary.stopped = true;
        summary.next_offset = null;
        break;
      }
      if (budgetMs != null && summary.next_offset != null && Date.now() - startedAt >= budgetMs) {
        summary.stopped_for_time = true;
        break;
      }
    } while (summary.next_offset != null);
    summary.samples_only = true;
    return summary;
  }
}

const CHECK_SAMPLES = [
  "Start game",
  "<b>Start</b> the game with {0} coins",
  "The merchant closes his shop when night falls, so come back tomorrow morning.",
];
const SETUP_ADVICE = "Run na-hook mt setup, or mt_setup over MCP, after asking the user.";

// Translate a few fixed samples to show whether the server works and how fast. Writes nothing.
async function check({ server } = {}) {
  const hy = require("./hy-mt");
  const base = { mode: "check", saved: 0, drafts: [] };
  try { server = server || await hy.resolveServer(); }
  catch (err) {
    return { ...base, url: null, model: null, ok: false, samples: [], scanned: 0,
      errors: [{ error: err.message }], advice: err.message + " " + SETUP_ADVICE };
  }
  const samples = [], errors = [];
  let tokens = 0, seconds = 0, usage = true;
  for (const source of CHECK_SAMPLES) {
    const { text, tokens: kept } = protect(source);
    const started = process.hrtime.bigint();
    const elapsed = () => Number(process.hrtime.bigint() - started) / 1e6;
    try {
      const result = await hy.translateDetailed(server, { text, terms: [] });
      const exact = elapsed(), ms = Math.round(exact);
      const value = restore(result.value, kept);
      if (Number.isFinite(result.usage?.completion_tokens)) { tokens += result.usage.completion_tokens; seconds += exact / 1000; }
      else usage = false;
      if (value == null) {
        samples.push({ source, value: result.value, ms, error: "Protected tokens changed" });
        errors.push({ source, error: "Protected tokens changed" });
      } else samples.push({ source, value, ms });
    } catch (err) {
      samples.push({ source, error: err.message, ms: Math.round(elapsed()) });
      errors.push({ source, error: err.message });
    }
  }
  const ok = errors.length === 0;
  const report = { ...base, url: server.url, model: server.model, ok, samples, scanned: samples.length, errors };
  if (usage && seconds > 0) report.tokens_per_second = Math.round(tokens / seconds * 10) / 10;
  const slowest = Math.max(...samples.map(x => x.ms));
  report.advice = ok
    ? "Hy-MT works at " + server.url + " with " + server.model + "; the slowest sample took " + (slowest / 1000).toFixed(1) + " s" +
      (report.tokens_per_second ? " (" + report.tokens_per_second + " tokens/s)" : "") + ". Machine drafts still need review."
    : "The server answered but " + errors.length + " of " + samples.length + " samples failed (" + errors[0].error +
      "). Try another Hy-MT build or quantization (for example Q8_0), or update the server.";
  return report;
}

function hasFailures(report) {
  return Boolean(report.stopped || report.error_count || report.rejected_count || report.conflict_count ||
    report.errors?.length || report.write?.rejected.length || report.write?.conflicts.length);
}

module.exports = { machine, check, hasFailures, protect, restore };
