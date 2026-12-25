"use strict";

// `na-hook ui`: full-screen project list. Plain ANSI + readline, no dependencies.
const path = require("node:path");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const registry = require("../core/project-registry");

const POLL_MS = 2000;
const BAR = 10;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const ZERO = /[\p{Mn}\p{Me}\u200b-\u200f\ufe00-\ufe0f]/u;

// Names, paths and error text come from disk: never let them send terminal sequences.
const clean = text => String(text).normalize("NFC").replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ");
const charWidth = ch => ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
const width = text => [...text].reduce((sum, ch) => sum + charWidth(ch), 0);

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
const pad = (text, size) => text + " ".repeat(Math.max(0, size - width(text)));
const number = value => String(value).replace(/\B(?=(\d{3})+$)/g, ".");

function percent({ translated, total }) {
  return total ? Math.floor(translated / total * 100) : 0;   // 100% only when nothing is left
}

function reason(error) {
  if (error.code === "PROJECT_MISSING") return "không thấy project trong thư mục này";
  if (/^game root is not a directory/.test(error.message)) return "không thấy thư mục game";
  return "không đọc được: " + error.message;
}

function openTarget(target) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const command = windows ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    // Explorer splits unquoted arguments at commas, so always quote.
    const child = spawn(command, [windows ? '"' + target + '"' : target], { detached: true, stdio: "ignore", windowsVerbatimArguments: windows });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

function visibleItems(state) {
  const query = state.query.normalize("NFC").toLowerCase();
  return query ? state.items.filter(item => item.root.normalize("NFC").toLowerCase().includes(query)) : state.items;
}

/** The screen as an array of at most `rows` lines, each at most `cols` wide. */
function render(state, { cols = 80, rows = 24, color = true } = {}) {
  const paint = (code, text) => color && text ? "\x1b[" + code + "m" + text + "\x1b[0m" : text;
  const line = Math.max(1, cols - 1);   // the last column can wrap on some terminals
  const items = visibleItems(state);
  const selected = items.find(item => item.root === state.selected);
  const rule = paint("2", "─".repeat(line));
  const title = fit(" na-hook · " + state.items.length + " project", line);
  const search = state.mode === "search" || state.query ? "Tìm: " + fitEnd(clean(state.query), 24) + (state.mode === "search" ? "_" : "") : "";
  const gap = line - width(title) - width(search);
  const out = [paint("1", title) + (search && gap > 0 ? " ".repeat(gap) + paint("36", search) : ""), rule];

  const footer = [rule];
  if (state.mode === "add") {
    footer.push(fit(" Dán đường dẫn thư mục project (hoặc thư mục chứa nhiều project):", line),
      " " + paint("36", fitEnd(clean(state.input), line - 3)) + "_",
      paint("2", fit(" Enter thêm · Esc hủy", line)));
  } else {
    if (selected) {
      footer.push(" " + fitEnd(clean(selected.root), line - 1));
      const p = selected.progress;
      footer.push(fit(p ? " Chưa dịch " + number(p.untranslated) + " · Cần xem lại " + number(p.needs_review) + " · Đã duyệt " + number(p.approved)
        : selected.error ? " " + clean(selected.error) : " Đang đọc tiến độ…", line));
    }
    footer.push(paint("2", fit(state.mode === "search" ? " Gõ để lọc · ↑↓ chọn · Enter xong · Esc bỏ lọc"
      : " ↑↓ chọn · Enter mở thư mục · E sửa bản dịch · A thêm", line)));
    if (state.mode !== "search") footer.push(paint("2", fit(" D bỏ khỏi danh sách · / tìm · Q thoát", line)));
  }
  if (state.message) footer.push(paint("33", fit(" " + clean(state.message), line)));

  const room = Math.max(1, rows - out.length - footer.length);
  if (!items.length) {
    out.push(paint("2", fit(state.items.length ? " Không có project nào khớp." : " Chưa có project nào. Nhấn A để thêm thư mục project.", line)));
  } else {
    const at = Math.max(0, items.indexOf(selected));
    const first = Math.max(0, Math.min(at - Math.floor(room / 2), items.length - room));
    const names = items.map(item => clean(path.basename(item.root) || item.root));
    const nameWidth = Math.max(8, Math.min(Math.max(...names.map(width)), line - 42));
    for (let i = first; i < Math.min(items.length, first + room); i++) {
      const item = items[i], p = item.progress;
      const active = item === selected;
      const head = (active ? " ❯ " : "   ") + pad(fit(names[i], nameWidth), nameWidth) + "  ";
      const left = line - width(head);
      let tail, tone;
      if (item.error) { tail = "⚠ " + clean(item.error); tone = "33"; }
      else if (!p) { tail = "đang đọc…"; tone = "2"; }
      else if (!p.total) { tail = "chưa có câu nào"; tone = "2"; }
      else {
        const filled = Math.floor(percent(p) / 100 * BAR);
        tail = "█".repeat(filled) + "░".repeat(BAR - filled) + " " + String(percent(p)).padStart(3) + "%  " + number(p.translated) + "/" + number(p.total);
        tone = percent(p) === 100 ? "32" : "36";
      }
      out.push(paint(active ? "1" : "0", fit(head, line)) + paint(tone, fit(tail, left)));
    }
  }
  return out.concat(footer).slice(0, rows);
}

class ProjectUi {
  constructor({ input = process.stdin, output = process.stdout, store = registry, open = openTarget, edit } = {}) {
    Object.assign(this, { input, output, store, open, edit });
    this.state = { items: [], selected: null, mode: "list", query: "", input: "", message: "" };
    this.editors = new Map();
  }

  /** Reload the list, keeping loaded progress and the selection. */
  refreshList(index = 0) {
    let roots;
    try { roots = this.store.listProjects(); this.listError = ""; }
    catch (error) {
      if (this.listError !== error.message) this.state.message = this.listError = error.message;
      return;
    }
    const old = new Map(this.state.items.map(item => [item.root, item]));
    this.state.items = roots.map(root => old.get(root) || { root, progress: null, error: null, stamp: null, next: 0 });
    this.keepSelection(index);
  }

  keepSelection(index = 0) {
    const items = visibleItems(this.state);
    if (!items.some(item => item.root === this.state.selected)) {
      this.state.selected = items[Math.min(index, items.length - 1)]?.root ?? null;
    }
  }

  /** Read at most one changed project, so keys stay responsive between files. Returns whether one was read. */
  updateProgress(now = Date.now()) {
    for (const item of this.state.items) {
      if (item.next > now) continue;
      item.next = now + POLL_MS;
      const stamp = this.store.progressStamp(item.root);
      if (stamp === item.stamp) continue;
      item.stamp = stamp;
      const started = Date.now();
      try { item.progress = this.store.projectProgress(item.root); item.error = null; }
      catch (error) { item.progress = null; item.error = reason(error); }
      item.next = now + Math.max(POLL_MS, (Date.now() - started) * 10);
      return true;
    }
    return false;
  }

  draw() {
    if (!this.running) return;
    const lines = render(this.state, { cols: this.output.columns || 80, rows: this.output.rows || 24, color: !process.env.NO_COLOR });
    const frame = "\x1b[H" + lines.map(line => line + "\x1b[K").join("\r\n") + "\x1b[J";
    if (frame !== this.frame) this.output.write(this.frame = frame);
  }

  move(step) {
    const items = visibleItems(this.state);
    if (!items.length) return;
    const at = items.findIndex(item => item.root === this.state.selected);
    this.state.selected = items[Math.max(0, Math.min(items.length - 1, at + step))].root;
  }

  async key(text, key = {}) {
    const state = this.state;
    if (key.ctrl && key.name === "c") return this.stop();
    const step = { up: -1, down: 1, pageup: -10, pagedown: 10, home: -Infinity, end: Infinity }[key.name];
    if (step && state.mode !== "add") { this.move(step); return this.draw(); }
    const enter = key.name === "return" || key.name === "enter";
    if (state.mode !== "list") {
      const field = state.mode === "search" ? "query" : "input";
      if (key.name === "escape") { state[field] = ""; state.mode = "list"; }
      else if (enter) {
        const add = state.mode === "add";
        state.mode = "list";
        if (add) this.add(state.input);
        state.input = "";
      }
      else if (key.name === "backspace") state[field] = [...state[field]].slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") state[field] = "";
      else if (text && !key.ctrl && !key.meta && !/\p{Cc}/u.test(text)) state[field] += text;
      this.keepSelection();
      return this.draw();
    }
    state.message = "";
    const root = state.selected;
    const action = enter ? "enter" : text === "/" ? "/" : key.ctrl || key.meta ? "" : key.name;
    if (action === "q") return this.stop();
    if (action === "escape") { state.query = ""; this.keepSelection(); }
    else if (action === "/") state.mode = "search";
    else if (action === "a") { state.mode = "add"; state.input = ""; }
    else if (root && action === "d") this.hide(root);
    else if (root && action === "enter") await this.attempt(async () => {
      await this.open(root);
      state.message = "Đã mở " + root;
    });
    else if (root && action === "e") await this.attempt(() => this.startEditor(root));
    this.draw();
  }

  async attempt(action) {
    try { await action(); }
    catch (error) { this.state.message = "Lỗi: " + error.message; }
  }

  add(value) {
    const dir = value.trim().replace(/^(["'])(.*)\1$/, "$2");
    if (!dir) return;
    try {
      const added = this.store.addProjects(path.resolve(dir));
      this.state.message = added.length ? "Đã thêm " + added.length + " project."
        : "Không thấy na-hook.project.json trong " + dir + " hoặc thư mục con trực tiếp.";
      if (added.length) { this.state.query = ""; this.state.selected = added[0]; }
      this.refreshList();
    } catch (error) { this.state.message = "Lỗi: " + error.message; }
  }

  hide(root) {
    const index = visibleItems(this.state).findIndex(item => item.root === root);
    try {
      this.store.hideProject(root);
      this.refreshList(index);
      this.state.message = "Đã bỏ khỏi danh sách, file vẫn còn: " + root;
    } catch (error) { this.state.message = "Lỗi: " + error.message; }
  }

  async startEditor(root) {
    if (!this.editors.has(root)) {
      const starting = Promise.resolve(this.edit(root));
      this.editors.set(root, starting);
      starting.catch(() => this.editors.delete(root));
    }
    const { url } = await this.editors.get(root);
    this.state.message = "Trình sửa: " + url + " (dừng khi thoát na-hook ui)";
    this.draw();
    await this.open(url);
  }

  run() {
    return new Promise(resolve => {
      const onKey = (text, key) => { this.key(text, key); };
      const onResize = () => { this.frame = null; this.draw(); };
      const restore = () => {
        if (this.input.setRawMode) this.input.setRawMode(false);
        this.output.write("\x1b[?25h\x1b[?1049l");
      };
      this.running = true;
      this.stop = () => {
        if (!this.running) return;
        this.running = false;
        clearTimeout(this.timer);
        this.input.removeListener("keypress", onKey);
        this.output.removeListener("resize", onResize);
        process.removeListener("exit", restore);
        this.input.pause();
        restore();
        resolve();
      };
      process.once("exit", restore);   // a crash must not leave the terminal in raw mode
      readline.emitKeypressEvents(this.input);
      if (this.input.setRawMode) this.input.setRawMode(true);
      this.input.on("keypress", onKey);
      this.output.on("resize", onResize);
      this.input.resume();
      this.output.write("\x1b[?1049h\x1b[?25l");
      const tick = () => {
        this.refreshList();
        const read = this.updateProgress();
        this.draw();
        if (this.running) this.timer = setTimeout(tick, read ? 10 : 500);
      };
      this.refreshList();
      this.draw();
      this.timer = setTimeout(tick, 10);
    });
  }

  stop() { this.running = false; }
}

module.exports = { ProjectUi, render };
