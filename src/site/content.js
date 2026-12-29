"use strict";
// The words on the website. config.js belongs to the project's owner; na-hook reads it as JSON and never runs it.
const fs = require("node:fs");
const { writeFileAtomic } = require("../core/project");
const { gameInfo } = require("../release/subs-export");

const PREFIX = "window.CAU_HINH = ";
const NOTE = "// Nội dung trang web, sửa thoải mái (giữ đúng dạng JSON). Đổi tên, màu hay mô tả xong thì chạy lại: na-hook site build\n" +
  "// repo, linkTai: để trống thì trang tự tìm bản tải mới nhất trên GitHub.\n";
const DEFAULT_COLOR = "#b42318";

function defaults(project) {
  const info = gameInfo(project), ten = info.title;
  const base = {
    ten,
    moTa: "Bản dịch tiếng Việt do người hâm mộ làm cho " + ten + ": xem phần nào đã dịch, phần nào chưa, và tải bản cài.",
    gioiThieu: "Bản dịch do người hâm mộ làm cho " + ten + ". Phần chưa dịch vẫn hiện chữ gốc của game.",
    mau: DEFAULT_COLOR, nen: "#1b1718", anh: {},
    canhBao: [{ noiDung: "Chỉ tải file cài từ trang này. Bộ cài sao lưu file gốc trước khi thay, nên gỡ ra được." }],
    buocCai: [
      { ten: "Thoát game", noiDung: "Đóng game trước khi cài." },
      { ten: "Mở file vừa tải", noiDung: "Đây là bộ cài bản dịch, không phải file chạy game." },
      { ten: "Chọn thư mục game", noiDung: "Chọn thư mục có file chạy của game rồi bấm “Cài đặt Việt hóa”." },
      { ten: "Vào game như mọi khi", noiDung: "Mở game bằng lối tắt hoặc trình khởi chạy bạn vẫn dùng." },
    ],
    hoiDap: [
      { hoi: "Bản dịch đã hoàn chỉnh chưa?", dap: "Xem phần tiến độ ở trên. Bản dịch có thể còn câu sai hoặc chữ tràn khung." },
      { hoi: "Gỡ ra thế nào?", dap: "Mở lại file cài, chọn đúng thư mục game rồi bấm “Gỡ cài đặt”. File gốc của game được trả lại." },
      { hoi: "Vì sao bộ cài báo sai phiên bản game?", dap: "Bản dịch chỉ khớp với một phiên bản game. Hãy chờ bản cài mới cho phiên bản của bạn." },
    ],
    chuSoHuu: "nhà phát triển hay nhà phát hành game", lienHe: "", repo: "", linkTai: "",
  };
  return info.title === "NIKKE" ? { ...base, ...require("../games/nikke/nikke-site").text } : base;
}

function readConfig(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""), at = text.indexOf("window.CAU_HINH");
  let data = null, why = "window.CAU_HINH was not found";
  if (at >= 0) {
    try { data = JSON.parse(text.slice(text.indexOf("=", at) + 1).trim().replace(/;$/, "")); why = "it needs a JSON object"; }
    catch (error) { why = error.message; }
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || typeof data.ten !== "string" || !data.ten.trim()) throw new Error("website/config.js cannot be read, nothing was changed: " + (data && typeof data === "object" ? "\"ten\" is missing" : why));
  for (const key of ["buocCai", "canhBao", "hoiDap"]) if (data[key] != null && !Array.isArray(data[key])) throw new Error("website/config.js: \"" + key + "\" must be a list");
  for (const name of Object.values(data.anh || {})) if (!/^[\w-][\w.-]*\.(webp|jpe?g|png|ico)$/i.test(name)) throw new Error("website/config.js: not a picture name: " + name);
  return data;
}

const writeConfig = (file, data) => writeFileAtomic(file, NOTE + PREFIX + JSON.stringify(data, null, 2) + "\n");

const luminance = rgb => { const [r, g, b] = rgb.map(value => (value /= 255) <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const hex = rgb => "#" + rgb.map(value => Math.round(value).toString(16).padStart(2, "0")).join("");
/** { accent, deep, bright }: white text is readable on the first two, bright is readable on the dark page (WCAG AA). */
function colors(color) {
  let rgb = (/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color || "") || /^#(..)(..)(..)$/.exec(DEFAULT_COLOR)).slice(1).map(part => parseInt(part, 16));
  while (1.05 / (luminance(rgb.map(Math.round)) + 0.05) < 4.5) rgb = rgb.map(value => value * 0.96);
  let light = rgb;
  while ((luminance(light.map(Math.round)) + 0.05) / (luminance([20, 16, 18]) + 0.05) < 6) light = light.map(value => value + (255 - value) * 0.05);
  return { accent: hex(rgb), deep: hex(rgb.map(value => value * 0.76)), bright: hex(light) };
}

module.exports = { defaults, readConfig, writeConfig, colors };
