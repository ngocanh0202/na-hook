"use strict";

// Drawing for `na-hook ui`: a cell canvas, and the screen with its clickable zones.
const path = require("node:path");

const T = { bg: 0x0a0a0a, panel: 0x141414, element: 0x1e1e1e, hover: 0x2d2d2d, faint: 0x484848, muted: 0x808080, text: 0xeeeeee,
  primary: 0xfab283, blue: 0x5c9cf5, green: 0x7fd88f, yellow: 0xe5c07b };
const BAR = 12;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const ZERO = /[\p{Mn}\p{Me}\u200b-\u200f\ufe00-\ufe0f]/u;
const LOGO = [["█▀▀▄ ▄▀▀█     ", "█  █ █▄▄█ ▀▀  ", "▀  ▀ ▀  ▀     "], ["█  █ █▀▀█ █▀▀█ █ ▄▀", "█▀▀█ █  █ █  █ █▀▄ ", "▀  ▀ ▀▀▀▀ ▀▀▀▀ ▀  ▀"]];

// Names, paths and error text come from disk: never let them send terminal sequences.
const clean = text => String(text).normalize("NFC").replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ");
const charWidth = ch => ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
const width = text => [...text].reduce((sum, ch) => sum + charWidth(ch), 0);
const number = value => String(value).replace(/\B(?=(\d{3})+$)/g, ".");

function fit(text, max) {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  let out = "", used = 0;
  for (const ch of text) {
    if (used + charWidth(ch) > max - 1) break;
    out += ch;
    used += charWidth(ch);
  }
  return out + "…";
}
/** Keep the end of the text: what is being typed, or the last folders of a path. */
function fitEnd(text, max) {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  const chars = [...text];
  while (chars.length && width(chars.join("")) > max - 1) chars.shift();
  return "…" + chars.join("");
}

class Canvas {
  constructor(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.cells = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: " ", fg: T.text, bg: T.bg, bold: false })));
  }

  fill(x, y, w, h, bg) {
    for (let r = Math.max(0, y); r < Math.min(this.rows, y + h); r++) {
      for (let c = Math.max(0, x); c < Math.min(this.cols, x + w); c++) this.cells[r][c] = { ch: " ", fg: T.text, bg, bold: false };
    }
  }

  /** Write one line, clipped to the canvas. Returns the column after it. */
  put(x, y, text, { fg = T.text, bg, bold = false } = {}) {
    const row = this.cells[y];
    if (!row) return x;
    for (const ch of text) {
      const size = charWidth(ch);
      if (!size) { if (row[x - 1]) row[x - 1].ch += ch; continue; }
      if (x < 0 || x + size > this.cols) break;
      row[x] = { ch, fg, bg: bg ?? row[x].bg, bold };
      if (size === 2) row[x + 1] = { ...row[x], ch: "" };
      x += size;
    }
    return x;
  }

  dim() {
    const half = color => (color >> 1) & 0x7f7f7f;
    for (const row of this.cells) for (const cell of row) { cell.fg = half(cell.fg); cell.bg = half(cell.bg); }
  }

  lines(depth) {
    return this.cells.map(row => {
      let out = "", style = "";
      for (const cell of row) {
        const next = sgr(cell, depth);
        if (next !== style) { out += next || "\x1b[0m"; style = next; }
        out += cell.ch;
      }
      return out;
    });
  }
}

function sgr({ fg, bg, bold }, depth) {
  if (depth < 8) return bg === T.primary ? "\x1b[0;7m" : bold ? "\x1b[0;1m" : "";
  const code = value => {
    const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255];
    if (depth >= 24) return "2;" + r + ";" + g + ";" + b;
    if (Math.max(r, g, b) - Math.min(r, g, b) < 12) return "5;" + (r < 4 ? 16 : Math.min(255, 232 + Math.round((r - 8) / 10)));
    return "5;" + (16 + 36 * Math.round(r / 51) + 6 * Math.round(g / 51) + Math.round(b / 51));
  };
  return "\x1b[0;" + (bold ? "1;" : "") + "38;" + code(fg) + ";48;" + code(bg) + "m";
}

function percent({ translated, total }) {
  return total ? Math.floor(translated / total * 100) : 0;   // 100% only when nothing is left
}

function visibleItems(state) {
  const query = state.query.normalize("NFC").toLowerCase();
  return query ? state.items.filter(item => item.root.normalize("NFC").toLowerCase().includes(query)) : state.items;
}

const COMMANDS = [
  { id: "open", label: "Mở thư mục", short: "Mở", key: "enter", project: true },
  { id: "edit", label: "Sửa bản dịch", short: "Sửa", key: "e", project: true },
  { id: "hide", label: "Bỏ khỏi danh sách", short: "Bỏ", key: "d", project: true },
  { id: "add", label: "Thêm project", short: "Thêm", key: "a" },
  { id: "search", label: "Tìm project", key: "/", menu: true },
  { id: "quit", label: "Thoát", key: "q", menu: true },
];
const commandsFor = state => COMMANDS.filter(command => !command.project || state.selected);

/**
 * Draw the state. Returns the lines (at most `rows`, each narrower than `cols`) and the
 * clickable zones, topmost last. Also keeps state.top so the selection stays visible.
 */
function render(state, { cols = 80, rows = 24, depth = 24, version = "" } = {}) {
  const canvas = new Canvas(Math.max(1, cols - 1), Math.max(1, rows));   // the last column can wrap on some terminals
  let zones = [];
  const hovered = (id, arg) => state.hover?.id === id && state.hover.arg === arg;
  const zone = (x, y, w, h, id, arg) => { zones.push({ x, y, w, h, id, arg }); return hovered(id, arg); };
  const roomy = rows >= 18;
  const w = Math.min(canvas.cols - (cols >= 60 ? 4 : 0), 96), x = Math.floor((canvas.cols - w) / 2);
  const items = visibleItems(state);
  const selected = items.find(item => item.root === state.selected);

  const logo = rows >= 26 && cols >= 50 ? 5 : 0, searchH = roomy ? 3 : 1, panelH = roomy ? 6 : 3, gap = roomy ? 1 : 0;
  const free = rows - 1 - gap - logo - searchH - gap - gap - panelH - gap;
  const room = Math.max(1, Math.min(free, Math.max(3, state.items.length)));
  let y = gap + (logo ? Math.floor(Math.max(0, free - room) / 3) : 0);

  if (logo) {
    const left = Math.floor((canvas.cols - width(LOGO[0][0] + LOGO[1][0])) / 2);
    for (let i = 0; i < 3; i++) canvas.put(canvas.put(left, y + i, LOGO[0][i], { fg: T.muted }), y + i, LOGO[1][i], { bold: true });
    y += logo;
  }

  /** A panel with the coloured edge on its left. */
  const panel = (top, height, edge, bg) => {
    canvas.fill(x, top, w, height, bg);
    for (let i = 0; i < height; i++) canvas.put(x, top + i, "┃", { fg: edge, bg: T.bg });
  };
  const right = (end, line, text, style) => canvas.put(end - width(text), line, text, style);

  // Search box
  const searching = state.mode === "search";
  panel(y, searchH, searching ? T.primary : T.faint, zone(x, y, w, searchH, "search") ? T.hover : T.element);
  const at = y + Math.floor(searchH / 2);
  const count = state.query ? items.length + "/" + state.items.length + " project" : state.items.length + " project";
  const field = w - 6 - width(count);
  if (searching || state.query) {
    const end = canvas.put(x + 3, at, fitEnd(clean(state.query), field - 1));
    if (searching) canvas.put(end, at, "█", { fg: T.primary });
  } else canvas.put(x + 3, at, fit("Tìm project…", field), { fg: T.muted });
  right(x + w - 2, at, count, { fg: T.muted });
  y += searchH + gap;

  // Projects
  const index = Math.max(0, items.indexOf(selected));
  state.top = Math.max(0, Math.min(state.top || 0, items.length - room, index));
  if (index >= state.top + room) state.top = index - room + 1;
  if (!items.length) {
    canvas.put(x + 3, y, fit(state.items.length ? "Không có project nào khớp." : "Chưa có project nào. Bấm “Thêm project” để bắt đầu.", w - 4), { fg: T.muted });
  }
  items.slice(state.top, state.top + room).forEach((item, i) => {
    const line = y + i, p = item.progress, active = item === selected;
    const over = zone(x, line, w, 1, "row", item.root);
    canvas.fill(x, line, w, 1, active ? T.primary : over ? T.element : T.bg);
    const tone = color => active ? T.bg : color;
    let tail, color;
    if (item.error) { tail = "⚠ " + clean(item.error); color = T.yellow; }
    else if (!p) { tail = "đang đọc…"; color = T.muted; }
    else if (!p.total) { tail = "chưa có câu nào"; color = T.muted; }
    else {
      const filled = Math.floor(percent(p) / 100 * BAR);
      const amount = number(p.translated) + "/" + number(p.total);
      tail = String(percent(p)).padStart(3) + "%";
      if (w >= 36) tail = "█".repeat(filled) + "░".repeat(BAR - filled) + " " + tail;
      if (w >= 60) tail += " " + amount.padStart(16);
      color = percent(p) === 100 ? T.green : T.blue;
    }
    tail = fit(tail, Math.floor(w * 0.6));
    canvas.put(x + 1, line, active ? "❯" : " ", { fg: tone(T.text) });
    canvas.put(x + 3, line, fit(clean(path.basename(item.root) || item.root), w - 6 - width(tail)), { fg: tone(T.text), bold: active });
    right(x + w - 1, line, tail, { fg: tone(color) });
  });
  y += room + gap;

  // Selected project and buttons
  const p = selected?.progress;
  panel(y, panelH, selected?.error ? T.yellow : p?.total && percent(p) === 100 ? T.green : T.blue, T.panel);
  const top = y + (roomy ? 1 : 0);
  if (selected) {
    canvas.put(x + 3, top, fitEnd(clean(selected.root), w - 5));
    canvas.put(x + 3, top + 1, fit(p ? "Chưa dịch " + number(p.untranslated) + " · Cần xem lại " + number(p.needs_review) + " · Đã duyệt " + number(p.approved)
      : selected.error ? clean(selected.error) : "Đang đọc tiến độ…", w - 5), { fg: T.muted });
  } else canvas.put(x + 3, top, fit("Thêm thư mục project, hoặc thư mục chứa nhiều project.", w - 5), { fg: T.muted });
  const buttons = commandsFor({ selected }).filter(command => !command.menu);
  const styles = [b => " " + b.label + "  " + b.key + " ", b => " " + b.label + " ", b => " " + b.short + " ", b => b.short];
  const caption = styles.find(style => buttons.reduce((sum, b) => sum + width(style(b)) + 1, 0) <= w - 3) || styles[3];
  let bx = x + 3;
  for (const button of buttons) {
    const text = caption(button), over = zone(bx, y + panelH - (roomy ? 2 : 1), width(text), 1, button.id);
    bx = canvas.put(bx, y + panelH - (roomy ? 2 : 1), text, over ? { fg: T.bg, bg: T.primary } : { bg: T.hover }) + 1;
  }

  // Footer
  const last = rows - 1;
  let end = canvas.cols - 1;
  for (const [id, text] of [["quit", cols < 40 ? "Thoát" : "Thoát q"], ["menu", cols < 40 ? "Lệnh" : "Lệnh ctrl+p"]]) {
    end -= width(text);
    canvas.put(end, last, text, { fg: zone(end, last, width(text), 1, id) ? T.primary : T.muted });
    end -= 2;
  }
  canvas.put(1, last, fit(state.message ? clean(state.message) : version && "na-hook " + version, end - 1), { fg: state.message ? T.yellow : T.faint });

  if (state.mode === "add" || state.mode === "menu") {
    canvas.dim();
    zones = [];
    zone(0, 0, canvas.cols, rows, "close");
    const commands = commandsFor(state);
    const dw = Math.min(canvas.cols, state.mode === "add" ? 72 : 52), dh = Math.min(rows, state.mode === "add" ? 9 : commands.length + 4);
    const dx = Math.floor((canvas.cols - dw) / 2), dy = Math.max(0, Math.floor((rows - dh) / 3));
    canvas.fill(dx, dy, dw, dh, T.panel);
    zone(dx, dy, dw, dh, "dialog");
    const tight = dh < (state.mode === "add" ? 9 : commands.length + 4) ? 0 : 1;
    let line = dy + tight;
    canvas.put(dx + 3, line, state.mode === "add" ? "Thêm project" : "Lệnh", { bold: true });
    canvas.put(dx + dw - 6, line, "esc", { fg: zone(dx + dw - 7, line, 5, 1, "close", "esc") ? T.primary : T.muted });
    line += 1 + tight;
    if (state.mode === "menu") {
      commands.forEach((command, i) => {
        const active = i === state.menu;
        zone(dx + 1, line + i, dw - 2, 1, "command", i);
        if (active) canvas.fill(dx + 1, line + i, dw - 2, 1, T.primary);
        canvas.put(dx + 3, line + i, command.label, { fg: active ? T.bg : T.text, bold: active });
        right(dx + dw - 3, line + i, command.key, { fg: active ? T.bg : T.muted });
      });
    } else {
      canvas.put(dx + 3, line, fit("Dán (Ctrl+V) đường dẫn project, hoặc thư mục chứa nhiều project", dw - 6), { fg: T.muted });
      line += 1 + tight;
      canvas.fill(dx + 3, line, dw - 6, 1, T.element);
      canvas.put(canvas.put(dx + 4, line, fitEnd(clean(state.input), dw - 9)), line, "█", { fg: T.primary });
      line += 1 + tight;
      let px = dx + 3;
      for (const [id, text] of [["confirm", " Thêm  enter "], ["close", " Hủy  esc "]]) {
        const over = zone(px, line, width(text), 1, id, "button");
        px = canvas.put(px, line, text, over || id === "confirm" ? { fg: T.bg, bg: over ? T.text : T.primary } : { bg: T.hover }) + 1;
      }
    }
  }
  return { lines: canvas.lines(depth), zones };
}

/** The topmost zone under a cell. */
function hit(zones, x, y) {
  for (let i = zones.length - 1; i >= 0; i--) {
    const z = zones[i];
    if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) return z;
  }
  return null;
}

module.exports = { render, hit, visibleItems, commandsFor };
