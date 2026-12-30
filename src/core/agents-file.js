"use strict";
// AGENTS.md (Codex, opencode, Gemini CLI...) and CLAUDE.md (Claude Code, which reads that name) of a project:
// how any AI translates here and where the previous one stopped. na-hook owns the text between the two
// markers and refreshes it; everything outside them, above all the hand-over notes, is never touched.
const fs = require("node:fs");
const path = require("node:path");
const { resolveWithin, withProjectLock, writeFileAtomic } = require("./project");

const AGENTS_FILE = "AGENTS.md";
const CLAUDE_FILE = "CLAUDE.md";
const START = "<!-- na-hook:start (na-hook tự cập nhật phần này; ghi chú riêng viết bên ngoài) -->";
const END = "<!-- na-hook:end -->";
const BLOCK = /<!-- na-hook:start[^\n]*-->[\s\S]*?<!-- na-hook:end -->/;
const HANDOVER = `## Tiến độ và bàn giao

- Cập nhật lần cuối: (ngày, AI nào)
- Đã dịch:
- Bản nháp cần sửa lại:
- Đang vướng, cần người dùng trả lời:
- Bước kế tiếp:
`;

const template = name => fs.readFileSync(path.join(__dirname, "templates", name), "utf8").replace(/\r\n/g, "\n").trim();

/** The managed block; game: "nikke" adds that game's section. */
function agentsBlock(game) {
  return [START, template("agents.md"), ...(game === "nikke" ? [template("agents-nikke.md")] : []), END].join("\n\n");
}

const read = file => { try { return fs.readFileSync(file, "utf8"); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };

/** Create or refresh both files. A file the user wrote without the markers is left alone ("kept"). */
function ensureAgents(project, { game } = {}) {
  const agents = resolveWithin(project.root, AGENTS_FILE), claude = resolveWithin(project.root, CLAUDE_FILE);
  return withProjectLock(project.root, () => {
    const block = agentsBlock(game), current = read(agents);
    let status = "kept";
    if (current === null) { writeFileAtomic(agents, block + "\n\n" + HANDOVER); status = "created"; }
    else if (BLOCK.test(current)) {
      const eol = current.includes("\r\n") ? "\r\n" : "\n";
      const next = current.replace(BLOCK, () => block.replace(/\n/g, eol));
      status = next === current ? "unchanged" : "updated";
      if (next !== current) writeFileAtomic(agents, next);
    }
    const hasClaude = read(claude) !== null;
    if (!hasClaude) writeFileAtomic(claude, "@" + AGENTS_FILE + "\n");
    return { path: agents, status, claude: { path: claude, status: hasClaude ? "kept" : "created" } };
  });
}

/** The whole file, or null when the project has none. */
const readAgents = project => read(resolveWithin(project.root, AGENTS_FILE))?.replace(/^\uFEFF/, "") ?? null;

module.exports = { AGENTS_FILE, CLAUDE_FILE, agentsBlock, ensureAgents, readAgents };
