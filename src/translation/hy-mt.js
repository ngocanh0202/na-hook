"use strict";

// Client for Tencent Hy-MT served by a local OpenAI-compatible server
// (Ollama, LM Studio, llama.cpp). Loopback only: nothing leaves the machine.
const http = require("node:http");

const DEFAULT_PORTS = [8080, 1234, 11434];
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const START_HINT = "Run na-hook mt setup (MCP: mt_setup, after asking the user) to install Ollama and Hy-MT, " +
  "or start a server yourself: ollama run hf.co/tencent/Hy-MT3-1.8B-GGUF:Q4_K_M, the LM Studio local server with Hy-MT loaded, " +
  "or llama serve -hf tencent/Hy-MT3-1.8B-GGUF:Q4_K_M. Set NA_HOOK_MT_URL when it listens on another port.";
const SAMPLING = { temperature: 0.7, top_p: 0.6, top_k: 20, repetition_penalty: 1.05, stream: false };
const DEFAULT_TEMPLATE = "Translate the following text into Vietnamese. Note that you should only output the translated result without any additional explanation:";
const DELIMITER_TEMPLATE = "Please accurately translate the following text into Vietnamese. You must retain the exact same number of delimiters in the translation. Strictly do not omit, escape, or translate these symbols, and pay close attention to their placement.";

function baseUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("NA_HOOK_MT_URL is not a valid URL: " + raw); }
  if (url.protocol !== "http:") throw new Error("NA_HOOK_MT_URL must use http:// on this machine: " + raw);
  if (!LOOPBACK.has(url.hostname)) throw new Error("NA_HOOK_MT_URL must point to this machine (127.0.0.1, localhost or ::1): " + raw);
  let pathname = url.pathname.replace(/\/+$/, "");
  if (!pathname) pathname = "/v1";
  return url.origin + pathname;
}

function request(method, url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(url, { method, headers: data ? { "content-type": "application/json", "content-length": data.length } : {} }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error("Hy-MT request timed out after " + timeoutMs / 1000 + " s (" + url + ")"), { code: "ETIMEDOUT" })));
    req.on("error", reject);
    req.end(data);
  });
}

async function listModels(url, timeoutMs) {
  const res = await request("GET", url + "/models", null, timeoutMs);
  if (res.status >= 400) throw new Error("HTTP " + res.status);
  let json;
  try { json = JSON.parse(res.text); } catch { throw new Error("reply is not JSON"); }
  const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : null;
  if (!list) throw new Error("reply has no model list");
  return list.map(m => typeof m === "string" ? m : m?.id || m?.name).filter(id => typeof id === "string");
}

async function resolveServer({ url, model, ports = DEFAULT_PORTS, timeoutMs = 1500 } = {}) {
  url = url || process.env.NA_HOOK_MT_URL || null;
  model = model || process.env.NA_HOOK_MT_MODEL || null;
  const candidates = url ? [baseUrl(url)] : ports.map(port => "http://127.0.0.1:" + port + "/v1");
  const answered = [], failures = [];
  for (const candidate of candidates) {
    let models;
    try { models = await listModels(candidate, timeoutMs); }
    catch (err) { failures.push(candidate + ": " + err.message); continue; }
    answered.push({ url: candidate, models });
    const pick = model ? models.find(id => id === model) || (url ? model : null) : models.find(id => /hy-mt/i.test(id));
    if (pick) return { url: candidate, model: pick, models };
  }
  if (!answered.length) {
    throw new Error("No Hy-MT server found " + (url ? "at " + candidates[0] : "on 127.0.0.1 ports " + ports.join(", ")) +
      " (" + failures.join("; ") + "). " + START_HINT);
  }
  const found = answered.map(a => a.url + ": " + (a.models.join(", ") || "no models")).join("; ");
  throw new Error((model ? "Model " + model + " not found" : "No Hy-MT model loaded") + "; models found: " + found +
    ". Load a Hy-MT model (na-hook mt setup does it with Ollama), or set NA_HOOK_MT_MODEL to the model id to use.");
}

function buildPrompt({ text, terms = [], markers = false }) {
  const parts = [];
  const usable = (terms || []).filter(t => t && t.term && t.translation && String(t.translation).trim());
  if (usable.length) parts.push("Reference the following translations:\n" + usable.map(t => t.term + " translates to " + t.translation).join("\n"));
  parts.push(markers ? DELIMITER_TEMPLATE : DEFAULT_TEMPLATE);
  parts.push(text);
  return parts.join("\n\n");
}

const QUOTES = [["\"", "\""], ["'", "'"], ["“", "”"], ["「", "」"], ["«", "»"]];
function cleanOutput(value, source) {
  let out = String(value ?? "").trim();
  const src = String(source ?? "").trim();
  const fence = /^```[\w-]*\r?\n([\s\S]*?)\r?\n?```$/.exec(out);
  if (fence && !src.startsWith("```")) out = fence[1].trim();
  const label = /^(?:translation|translated text|vietnamese|bản dịch)\s*:\s*/i;
  if (label.test(out) && !label.test(src)) out = out.replace(label, "").trim();
  for (const [open, close] of QUOTES) {
    const inner = out.slice(open.length, -close.length);
    if (out.length >= 2 && out.startsWith(open) && out.endsWith(close) && !src.includes(open) && !inner.includes(open) && !inner.includes(close)) {
      out = out.slice(open.length, -close.length).trim();
      break;
    }
  }
  return out;
}

async function translateDetailed(server, { text, terms = [] }, { timeoutMs = 120000 } = {}) {
  const markers = /⟦\d+⟧/.test(text);
  const body = { model: server.model, messages: [{ role: "user", content: buildPrompt({ text, terms, markers }) }],
    ...SAMPLING, max_tokens: Math.min(1024, 64 + 4 * text.length) };
  const url = server.url + "/chat/completions";
  const res = await request("POST", url, body, timeoutMs);
  if (res.status >= 400) throw new Error("Hy-MT server returned HTTP " + res.status + " at " + url + ": " + res.text.slice(0, 200));
  let json;
  try { json = JSON.parse(res.text); } catch { throw new Error("Hy-MT server reply is not JSON (" + url + "): " + res.text.slice(0, 120)); }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("Hy-MT server returned no translation (" + url + ")");
  return { value: cleanOutput(content, text), usage: json.usage || null };
}

async function translateText(server, req, options) {
  return (await translateDetailed(server, req, options)).value;
}

// translate(requests: [{text, terms}]) -> [{value} | {error}], one request at a time.
// A dead or hung server aborts the whole batch at once instead of costing a timeout per row.
const CONNECTION_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EHOSTUNREACH"]);
function provider(server, { timeoutMs } = {}) {
  let resolving = server ? Promise.resolve(server) : null;
  return async function translate(requests) {
    resolving ||= resolveServer();
    let target;
    try { target = await resolving; }
    catch (err) { resolving = null; throw err; }
    const results = [];
    for (const req of requests) {
      try { results.push({ value: await translateText(target, req, timeoutMs ? { timeoutMs } : undefined) }); }
      catch (err) {
        if (CONNECTION_ERRORS.has(err.code)) throw new Error("Hy-MT server stopped answering at " + target.url + ": " + err.message + ". Restart it, then run again (translation_machine {check:true} to test).");
        results.push({ error: err.message });
      }
    }
    return results;
  };
}

module.exports = { DEFAULT_PORTS, START_HINT, listModels, resolveServer, buildPrompt, cleanOutput, translateDetailed, translateText, provider };
