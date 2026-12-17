"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");
const { TAG_RE_SRC, TranslateModule } = require("../core/translate");
const { batchProjectTranslations, applyProjectTranslations } = require("../core/project-translation");

const token = new RegExp([
  String.raw`\[\[[^\]\r\n]+\]\]|\{[^{}\r\n]+\}|<[^<>\r\n]+>`,
  TAG_RE_SRC,
  String.raw`https?://[^\s<>]+|[\w.+-]+@[\w.-]+|@[\w]+|\b[\w.-]+_[\w.-]+\b|\d+(?:[.,:]\d+)*(?:[.)](?=\s))?|[\r\n\t]+`,
].join("|"), "g");

// One model per run. Request one page at a time to bound memory.
function argosWorker() {
  const python = process.env.NA_HOOK_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const child = spawn(python, ["-I", "-X", "utf8", path.join(__dirname, "..", "py", "argos_vi.py")], { windowsHide: true });
  const lines = require("node:readline").createInterface({ input: child.stdout });
  let stderr = "", failure, pending;
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-1200); });
  function fail(err) {
    failure = failure || err;
    if (pending) pending.reject(failure);
    pending = null;
  }
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("close", code => fail(new Error(stderr.trim() || "Argos stopped: " + code)));
  lines.on("line", line => {
    if (!pending) return fail(new Error("Unexpected Argos output"));
    try { pending.resolve(JSON.parse(line)); }
    catch (err) { fail(err); }
    pending = null;
  });
  return {
    translate(texts) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        pending = { resolve, reject };
        child.stdin.write(JSON.stringify(texts) + "\n");
      });
    },
    close() { child.stdin.end(); },
  };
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
  const fragments = new Map(), pending = [], skipped = {}, errors = [], drafts = [];
  const skip = reason => { skipped[reason] = (skipped[reason] || 0) + 1; };
  for (const row of batch.items) {
    const reason = skipReason(row);
    if (reason) { skip(reason); continue; }
    const parts = [];
    function fragment(text) {
      const core = text.trim();
      if (!/[A-Za-z]{2}/.test(core)) { parts.push(text); return; }
      if (!fragments.has(core)) fragments.set(core, fragments.size);
      const start = text.indexOf(core);
      parts.push(text.slice(0,start), fragments.get(core), text.slice(start + core.length));
    }
    const terms = new Map(row.glossary.filter(g => g.translation.trim())
      .map(g => [g.term.toLowerCase(), g.translation]));
    const names = [...terms.keys()].sort((a,b) => b.length - a.length)
      .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const glossary = names.length ? new RegExp("(?<![a-z0-9_])(?:" + names.join("|") + ")(?![a-z0-9_])", "gi") : null;
    function add(text) {
      if (!glossary) return fragment(text);
      let pos = 0;
      for (const hit of text.matchAll(glossary)) {
        fragment(text.slice(pos, hit.index));
        parts.push(terms.get(hit[0].toLowerCase()));
        pos = hit.index + hit[0].length;
      }
      fragment(text.slice(pos));
    }
    let start = 0;
    for (const match of row.key.matchAll(token)) {
      add(row.key.slice(start, match.index));
      parts.push(match[0]);
      start = match.index + match[0].length;
    }
    add(row.key.slice(start));
    if (parts.some(Number.isInteger) || parts.join("") !== row.key) pending.push({ row, parts });
    else skip("protected_only");
  }
  const fragmentsById = [...fragments.keys()];
  const results = fragments.size ? await translate(fragmentsById) : [];
  if (!Array.isArray(results) || results.length !== fragments.size) throw new Error("Invalid Argos response");
  const validator = new TranslateModule();
  for (const { row, parts } of pending) {
    const failed = parts.filter(Number.isInteger).map(i => results[i] || {})
      .find(r => r.error || typeof r.value !== "string" || !r.value.trim());
    if (failed) {
      errors.push({ id: row.id, error: failed?.error || "Empty model output" });
      continue;
    }
    const value = parts.map(p => Number.isInteger(p) ? results[p].value : p).join("");
    if (parts.some(i => Number.isInteger(i) && fragmentsById[i].length > 35 &&
        results[i].value.length < fragmentsById[i].length * 0.45)) {
      errors.push({ id: row.id, error: "Possible truncated translation, review with AI" });
      continue;
    }
    if (value === row.key) { skip("unchanged"); continue; }
    if (JSON.stringify(value.match(token)) !== JSON.stringify(row.key.match(token))) {
      errors.push({ id: row.id, error: "Protected tokens changed" });
      continue;
    }
    const check = validator.validate({ strings: [{ key: row.key, value }], glossary: row.glossary }, { strictTags: true });
    if (!check.valid) { errors.push({ id: row.id, error: check.errors }); continue; }
    drafts.push({ id: row.id, key: row.key, value, warnings: check.warnings });
  }
  const report = { mode: "machine", provider: "argos-en-vi", revision: batch.revision, scanned: batch.items.length,
    skipped, errors, drafts, saved: 0, next_offset: batch.next_offset };
  if (save && drafts.length) {
    report.write = applyProjectTranslations(project, {
      revision: batch.revision,
      entries: drafts.map(({ id, key, value }) => ({ id, expected_key: key, expected_value: "", value })),
    }, { argosDraft: true });
    report.saved = report.write.applied;
    report.next_offset = report.write.conflicts.length ? null :
      batch.next_offset == null ? null : batch.next_offset - report.saved;
  }
  return report;
}

async function machine(project, options = {}, provider) {
  const { all = false, ...filters } = options;
  if (typeof all !== "boolean") throw new Error("all must be boolean");
  let worker;
  const translate = provider || (texts => (worker ||= argosWorker()).translate(texts));
  try {
    if (!all) return await page(project, filters, translate);
    const summary = { mode:"machine", provider:"argos-en-vi", all:true, batches:0,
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
    } while (summary.next_offset != null);
    summary.samples_only = true;
    return summary;
  } finally { worker?.close(); }
}

function hasFailures(report) {
  return Boolean(report.stopped || report.error_count || report.rejected_count || report.conflict_count ||
    report.errors?.length || report.write?.rejected.length || report.write?.conflicts.length);
}

module.exports = { machine, hasFailures };
