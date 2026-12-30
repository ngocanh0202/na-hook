"use strict";
// na-hook share | na-hook remote: a project that stays on one computer and is translated from another.

const path = require("node:path");
const store = require("../remote/store");

const SHARE_USAGE = "na-hook share [--project <dir>] [--cloudflare | --address <https://...>] | na-hook share --new-code [--project <dir>]";
const REMOTE_USAGE = "na-hook remote add <code> [--name <your name>] | remote list | remote open <id> | remote remove <id>";

const untilStopped = extra => Promise.race([extra, new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); })]);

async function shareCommand(opts, project) {
  if (opts.positional.length || (opts.cloudflare && opts.address)) throw new Error("usage: " + SHARE_USAGE);
  if (opts["new-code"]) {
    await require("../remote/share").renewCode(project);
    console.log("Đã đổi mã. Người có mã cũ không vào được nữa. Chạy lại na-hook share để lấy mã mới (nếu đang chia sẻ thì tắt rồi bật lại).");
    return 0;
  }
  const tunnel = require("../remote/tunnel"), mode = opts.cloudflare ? "cloudflare" : opts.address ? "address" : "wifi";
  if (mode === "cloudflare" && !tunnel.findCloudflared()) {
    console.error("Máy này chưa có cloudflared. Cài: winget install --id Cloudflare.cloudflared -e   hoặc tải tại " + tunnel.DOWNLOAD_PAGE);
    return 1;
  }
  const { shareProject } = require("../remote/share");
  const share = await shareProject(project, { mode, address: opts.address, onClients: names => console.log(names.length ? "Đang kết nối: " + names.join(", ") : "Không còn máy nào kết nối.") });
  console.log("Đang chia sẻ " + path.basename(project.root) + ". Mã kết nối:\n\n" + share.code + "\n");
  console.log("Ai có mã này đều sửa được bản dịch. Máy kia: na-hook remote add <mã>, hoặc na-hook Studio > Thêm từ máy khác.");
  if (mode === "wifi") console.log("Nếu Windows hỏi về tường lửa, hãy cho phép ở mạng riêng (Private).");
  if (mode === "address") console.log("Đường hầm của bạn phải trỏ tới cổng " + share.port + ", ví dụ: ngrok http " + share.port);
  console.log("Ctrl+C để ngừng chia sẻ.");
  const lost = await untilStopped(share.ended.then(() => true));
  await share.close();
  if (lost === true) { console.error("Cloudflare đã ngắt. Chạy lại để có mã mới."); return 1; }
  console.log("Đã ngừng chia sẻ.");
  return 0;
}

async function remoteCommand(action, opts) {
  const [target, ...more] = opts.positional;
  if (more.length || (action === "list" ? target : !target)) throw new Error("usage: " + REMOTE_USAGE);
  if (action === "list") {
    console.log(JSON.stringify({ remotes: store.listRemotes().map(({ id, name, game, machine, who }) => ({ id, name, game, on_computer: machine, your_name: who })) }, null, 2));
    return 0;
  }
  if (action === "add") {
    const remote = await store.addRemote(target, opts.name);
    console.log("Đã thêm " + remote.name + " (máy " + remote.machine + "). Mở để dịch: na-hook remote open " + remote.id);
    return 0;
  }
  if (action === "remove") { store.remoteOf(target); store.removeRemote(target); console.log("Đã bỏ khỏi danh sách."); return 0; }
  if (action === "open") {
    const { openRemote, startRemoteEditor } = require("../remote/project"), remote = openRemote(target);
    await remote.client.connect();
    const editor = await startRemoteEditor(remote);
    console.log(editor.url + "\nCtrl+C để dừng trình sửa.");
    await untilStopped(new Promise(() => {}));
    await editor.close();
    return 0;
  }
  throw new Error("usage: " + REMOTE_USAGE);
}

module.exports = { SHARE_USAGE, REMOTE_USAGE, shareCommand, remoteCommand };
