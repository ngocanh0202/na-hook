# Xuất phụ đề cho ScreenTrans: kế hoạch

**Goal:** `na-hook subs export`, MCP `subs_export` và app desktop xuất file `screentrans-subtitles` version 1.

**Architecture:** `src/release/subs-text.js` làm sạch chữ (hàm thuần), `src/release/subs-export.js` chọn dòng, tìm tên và version game, ghi file. CLI, MCP và `src/app/subs.js` chỉ gọi `exportSubs`.

**Spec:** [2026-12-28-screentrans-subs-design.md](../specs/2026-12-28-screentrans-subs-design.md)

## Review Focus

- `[Stop.]`, `<Quest>` là chữ thật: giữ nguyên.
- Exe Unity ghi version Unity: không được dùng làm version game.
- `--out` trỏ vào `translations.json` hoặc thư mục game: từ chối.
- Dự án chưa duyệt dòng nào mà dùng `--approved-only`: báo lỗi rõ, không ghi file rỗng.
- RPG Maker `\n[1]` là tên nhân vật, không phải xuống dòng.

## Tasks

- [x] **1. Làm sạch chữ.** `cleanText(text, engine)`, `paragraphs(text)` trong `src/release/subs-text.js`. Test: `test/subs-export.js` (BBCode, rich text, `\n`, `\t`, placeholder, Ren'Py, RPG Maker).
- [x] **2. Xuất file.** `exportSubs(project, { out, approvedOnly, title, gameVersion })` và `gameInfo(project)` trong `src/release/subs-export.js`. Test: định dạng, không BOM, multipart, trùng `en`, dòng bị giữ, lệch đoạn, version Unity, đường dẫn bị từ chối.
- [x] **3. CLI và MCP.** `na-hook subs export [--project] [--out] [--approved-only] [--title] [--game-version]`; tool `subs_export {out_file, approved_only, title, game_version}`. Test: chạy CLI thật, `test/mcp-release.js`.
- [x] **4. Phần chạy nền của app.** `subs.options` và job `subs` trong `src/app/subs.js`; mã lỗi `NOTHING_TO_EXPORT`. Test: `test/app-subs.js`.
- [x] **5. Giao diện app.** `SubsViewModel`, `SubsDialog.razor`, kết quả trong `JobPanel`, chữ trong `Strings.resx`. Test: `JobsViewModelTests`, dựng app.
- [x] **6. Tài liệu.** README, skill phát hành, danh sách module; `npm test`, `dotnet test`, xuất thử dự án NIKKE thật vào thư mục tạm.
