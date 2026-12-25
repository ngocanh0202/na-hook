"use strict";

// `na-hook ui`: full-screen project list with mouse and keyboard. No dependencies.
const path = require("node:path");
const readline = require("node:readline");
const { PassThrough } = require("node:stream");
const { StringDecoder } = require("node:string_decoder");
const { spawn } = require("node:child_process");
const registry = require("../core/project-registry");
const { render, hit, visibleItems, commandsFor } = require("./tui-screen");
const { version } = require("../../package.json");

const POLL_MS = 2000;
const DOUBLE_CLICK_MS = 500;
const ENTER_SCREEN = "\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1003h\x1b[?1006h";   // alternate screen, no cursor, mouse with SGR coordinates
const LEAVE_SCREEN = "\x1b[?1006l\x1b[?1003l\x1b[?1000l\x1b[?25h\x1b[?1049l";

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

/**
 * Older Node versions on Windows open the console without VT input, so mouse events never arrive.
 * Turn it on from a helper that shares this console. If that fails, the keyboard still works.
 */
function enableWindowsMouse() {
  const script = "$k=Add-Type -PassThru -Name K -Namespace NaHook -MemberDefinition '"
    + '[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]public static extern IntPtr CreateFile(string n,uint a,uint s,IntPtr p,uint c,uint f,IntPtr t);'
    + '[DllImport("kernel32.dll")]public static extern bool GetConsoleMode(IntPtr h,out uint m);'
    + "[DllImport(\"kernel32.dll\")]public static extern bool SetConsoleMode(IntPtr h,uint m);'\n"
    + "$h=$k::CreateFile('CONIN$',3221225472,3,[IntPtr]::Zero,3,0,[IntPtr]::Zero);$m=0\n"
    + "if($k::GetConsoleMode($h,[ref]$m)){[void]$k::SetConsoleMode($h,$m -bor 512)}";
  const helper = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { stdio: "ignore" });
  helper.on("error", () => {});
  return helper;
}

/** Split terminal input into mouse events and text for readline. */
function inputParser({ onMouse, onText, onEscape }) {
  const decoder = new StringDecoder("utf8");
  let held = "", timer;
  const push = data => {
    clearTimeout(timer);
    const text = (held + decoder.write(data)).replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_, code, x, y, end) => {
      onMouse({ code: Number(code), x: x - 1, y: y - 1, down: end === "M" });
      return "";
    });
    // A sequence can be split between reads; a lone ESC is the Esc key.
    held = /\x1b(\[(<[\d;]*)?)?$/.exec(text)?.[0] || "";
    if (text.length > held.length) onText(text.slice(0, text.length - held.length));
    if (held) timer = setTimeout(() => {
      const rest = held;
      held = "";
      if (rest === "\x1b") onEscape(); else if (!rest.includes("<")) onText(rest);
    }, 40);
  };
  return { push, stop: () => clearTimeout(timer) };
}

class ProjectUi {
  constructor({ input = process.stdin, output = process.stdout, store = registry, open = openTarget, edit } = {}) {
    Object.assign(this, { input, output, store, open, edit });
    this.state = { items: [], selected: null, mode: "list", query: "", input: "", message: "", menu: 0, top: 0, hover: null };
    this.zones = [];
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
    const depth = this.output.getColorDepth ? this.output.getColorDepth() : 24;
    const { lines, zones } = render(this.state, { cols: this.output.columns || 80, rows: this.output.rows || 24, depth, version });
    this.zones = zones;
    const old = this.lines || [];
    const changed = lines.map((line, i) => line === old[i] ? "" : "\x1b[" + (i + 1) + ";1H" + line + "\x1b[K").join("");
    this.lines = lines;
    if (changed) this.output.write(changed);
  }

  move(step) {
    const items = visibleItems(this.state);
    if (!items.length) return;
    const at = items.findIndex(item => item.root === this.state.selected);
    this.state.selected = items[Math.max(0, Math.min(items.length - 1, at + step))].root;
  }

  /** Run a command by its id: shared by keys, buttons and the command list. */
  async command(id) {
    const state = this.state, root = state.selected;
    state.message = "";
    state.mode = "list";
    if (id === "quit") return this.stop();
    if (id === "search") state.mode = "search";
    else if (id === "menu") { state.mode = "menu"; state.menu = 0; }
    else if (id === "add") { state.mode = "add"; state.input = ""; }
    else if (id === "confirm") this.add(state.input);
    else if (root && id === "hide") this.hide(root);
    else if (root && id === "open") await this.attempt(async () => {
      await this.open(root);
      state.message = "Đã mở " + root;
    });
    else if (root && id === "edit") await this.attempt(() => this.startEditor(root));
    this.draw();
  }

  async key(text, key = {}) {
    const state = this.state;
    if (key.ctrl && key.name === "c") return this.stop();
    if (key.ctrl && key.name === "p") return this.command("menu");
    const step = { up: -1, down: 1, pageup: -10, pagedown: 10, home: -Infinity, end: Infinity }[key.name];
    const enter = key.name === "return" || key.name === "enter";
    const plain = key.ctrl || key.meta ? "" : key.name;
    if (state.mode === "menu") {
      const commands = commandsFor(state);
      if (plain === "escape") state.mode = "list";
      else if (enter) return this.command(commands[state.menu].id);
      else if (step) state.menu = Math.max(0, Math.min(commands.length - 1, state.menu + step));
      return this.draw();
    }
    if (step && state.mode !== "add") { this.move(step); return this.draw(); }
    if (state.mode !== "list") {
      const field = state.mode === "search" ? "query" : "input";
      if (plain === "escape") { state[field] = ""; state.mode = "list"; }
      else if (enter) {
        if (state.mode === "add") return this.command("confirm");
        state.mode = "list";
      }
      else if (key.name === "backspace") state[field] = [...state[field]].slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") state[field] = "";
      else if (text && !key.ctrl && !key.meta && !/\p{Cc}/u.test(text)) state[field] += text;
      this.keepSelection();
      return this.draw();
    }
    if (plain === "escape") { state.query = ""; state.message = ""; this.keepSelection(); return this.draw(); }
    const id = enter ? "open" : text === "/" ? "search" : { q: "quit", a: "add", d: "hide", e: "edit" }[plain];
    if (id) return this.command(id);
  }

  async mouse({ code, x, y, down }) {
    const state = this.state;
    const zone = hit(this.zones, x, y);
    if (code & 64) {
      if (state.mode === "list" || state.mode === "search") this.move(code & 1 ? 1 : -1);
      return this.draw();
    }
    if (code & 32) {
      if (zone?.id === state.hover?.id && zone?.arg === state.hover?.arg) return;
      state.hover = zone && { id: zone.id, arg: zone.arg };
      if (zone?.id === "command") state.menu = zone.arg;
      return this.draw();
    }
    const button = code & 3;
    if (!down || !zone || button === 1) return;
    if (button === 2) {   // right click: commands for that project
      if (zone.id !== "row") return;
      state.selected = zone.arg;
      return this.command("menu");
    }
    if (zone.id === "dialog") return;
    if (zone.id === "close") { state.mode = "list"; state.input = ""; return this.draw(); }
    if (zone.id === "command") return this.command(commandsFor(state)[zone.arg].id);
    if (zone.id !== "row") return this.command(zone.id);
    const now = Date.now(), again = this.click?.root === zone.arg && now - this.click.at < DOUBLE_CLICK_MS;
    this.click = again ? null : { root: zone.arg, at: now };
    state.selected = zone.arg;
    state.mode = "list";
    if (again) return this.command("open");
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
      const onKey = (text, key) => { if (this.running) this.key(text, key); };
      const keys = new PassThrough();
      const parser = inputParser({
        onMouse: event => { if (this.running) this.mouse(event); },
        onText: text => keys.write(text),
        onEscape: () => onKey("", { name: "escape" }),
      });
      let helper;
      const onResize = () => { this.lines = null; this.draw(); };
      const restore = () => {
        if (helper) helper.kill();
        this.output.write(LEAVE_SCREEN);
        if (this.input.setRawMode) this.input.setRawMode(false);
      };
      this.running = true;
      this.stop = () => {
        if (!this.running) return;
        this.running = false;
        clearTimeout(this.timer);
        parser.stop();
        this.input.removeListener("data", parser.push);
        this.output.removeListener("resize", onResize);
        process.removeListener("exit", restore);
        this.input.pause();
        restore();
        resolve();
      };
      process.once("exit", restore);   // a crash must not leave the terminal in raw mode
      readline.emitKeypressEvents(keys);
      keys.on("keypress", onKey);
      if (this.input.setRawMode) this.input.setRawMode(true);
      this.input.on("data", parser.push);
      this.output.on("resize", onResize);
      this.input.resume();
      this.output.write(ENTER_SCREEN);
      if (process.platform === "win32" && this.input.isTTY && parseInt(process.versions.node, 10) < 24) helper = enableWindowsMouse();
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

module.exports = { ProjectUi, inputParser };
