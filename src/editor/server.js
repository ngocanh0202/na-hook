"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { resolveWithin } = require("../core/project");
const { batchProjectTranslations, applyProjectTranslations } = require("../core/project-translation");

const OCR_ASSETS = {
  "/ocr/tesseract.min.js": "tesseract.js/dist/tesseract.min.js",
  "/ocr/worker.min.js": "tesseract.js/dist/worker.min.js",
  "/ocr/tesseract-core-lstm.wasm.js": "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "/ocr/vie.traineddata.gz": "@tesseract.js-data/vie/4.0.0_best_int/vie.traineddata.gz",
  "/ocr/eng.traineddata.gz": "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
};
const ASSETS = { "/ocr.js": ["ocr.js", "text/javascript; charset=utf-8"], "/live.js": ["live.js", "text/javascript; charset=utf-8"], "/": ["index.html", "text/html; charset=utf-8"], "/editor.js": ["editor.js", "text/javascript; charset=utf-8"] };

function materializeEditor(project) {
  const folder = resolveWithin(project.root, project.outputs.editor);
  fs.mkdirSync(folder, { recursive: true });
  // Keep the project copy in step with the installed na-hook (older projects get the new UI).
  for (const [basename] of Object.values(ASSETS)) {
    const target = resolveWithin(project.root, path.join(folder, basename));
    const source = fs.readFileSync(path.join(__dirname, basename));
    let current = null;
    try { current = fs.readFileSync(target); }
    catch (err) { if (err.code !== "ENOENT") throw err; }
    if (!current || !current.equals(source)) fs.writeFileSync(target, source);
  }
  return resolveWithin(project.root, path.join(folder, "index.html"));
}

async function jsonBody(req) {
  const chunks = [];
  let length = 0;
  for await (const part of req) {
    length += part.length;
    if (length > 1024 * 1024) throw new Error("editor update exceeds 1 MiB");
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** backend: where rows are read and saved; a project of another computer brings its own. */
const localBackend = project => ({ batch: query => batchProjectTranslations(project, query), apply: edit => applyProjectTranslations(project, edit) });

async function startEditor(project, { liveHook, backend = localBackend(project) } = {}) {
  const token = randomBytes(24).toString("hex");
  materializeEditor(project);
  const folder = resolveWithin(project.root, project.outputs.editor);
  let origin;
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; worker-src 'self'; media-src 'self' blob:; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    try {
      if (!origin || req.headers.host !== new URL(origin).host) return send(403, { error: "invalid editor host" });
      const route = new URL(req.url, origin);
      if (route.origin !== origin) return send(403, { error: "invalid editor origin" });
      if (req.method === "GET" && Object.hasOwnProperty.call(OCR_ASSETS, route.pathname)) {
        if (route.pathname === "/ocr/worker.min.js") {
          res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
        }
        const file = require.resolve(OCR_ASSETS[route.pathname]);
        res.writeHead(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" : "application/octet-stream" });
        return fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
      }
      const asset = Object.hasOwnProperty.call(ASSETS, route.pathname) && ASSETS[route.pathname];
      if (req.method === "GET" && asset) {
        const [name, type] = asset;
        let body = fs.readFileSync(resolveWithin(project.root, path.join(folder, name)), "utf8");
        if (name === "index.html") body = body.replace("{{NA_HOOK_SESSION_TOKEN}}", token)
          .replace("<!-- live scripts -->", '<script src="/live.js" defer></script><script src="/ocr/tesseract.min.js" defer></script><script src="/ocr.js" defer></script>')
          .replace('id="live-sources"', liveHook ? 'id="live-sources" data-hook' : 'id="live-sources"')
          .replace("<!-- live game -->", /nikke/i.test(project.game_root + "/" + project.selected_exe) ? "NIKKE" : "");
        res.writeHead(200, { "Content-Type": type });
        return res.end(body);
      }
      const live = route.pathname === "/live/search";
      const events = liveHook && route.pathname === "/live/events";
      if (!events && !live && route.pathname !== "/translations") return send(404, { error: "editor route not found" });
      if (!events && req.method === "GET") {
        const query = { only: route.searchParams.get("only") || undefined, query: route.searchParams.get("q") || undefined };
        for (const key of ["offset", "limit"]) {
          if (route.searchParams.has(key)) query[key] = Number(route.searchParams.get(key));
        }
        if (live) Object.assign(query, { only: "all", live: true });
        return send(200, await backend.batch(query));
      }
      if (live || req.method !== (events ? "POST" : "PATCH")) return send(405, { error: "method not allowed" });
      if (req.headers.origin !== origin || req.headers["x-na-hook-token"] !== token ||
          !String(req.headers["content-type"] || "").startsWith("application/json")) {
        return send(403, { error: "editor session token or origin is invalid" });
      }
      const payload = await jsonBody(req);
      if (events) return send(200, liveHook.events(payload.after));
      const result = await backend.apply({ entries: payload.entries, revision: payload.revision });
      if (liveHook && payload.hook === true && result.applied && !result.conflicts.length && !result.rejected.length) {
        try { await liveHook.reload(); result.reloaded = true; }
        catch { result.reloaded = false; }
      }
      return send(200, result);
    } catch (error) {
      if (!res.headersSent) return send(400, { error: error.message });
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  origin = "http://127.0.0.1:" + server.address().port;
  return { url: origin + "/", token, project_root: project.root, close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

module.exports = { materializeEditor, startEditor };
