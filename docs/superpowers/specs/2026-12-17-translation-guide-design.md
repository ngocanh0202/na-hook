# Hướng dẫn dịch cho AI theo từng dự án (#30)

## Vì sao

Người dùng dịch game bằng AI agent và gặp lỗi xưng hô: nhân vật nữ mà bản dịch vẫn để "anh". Nguyên nhân:

- Agent không biết ai đang nói. Tên người nói của RPG Maker MZ được trích thành một dòng riêng; Ren'Py có `who` nhưng extractor bỏ đi. Dòng thoại không mang tên người nói.
- Không có chỗ lưu giới tính, quan hệ, cặp xưng hô. Glossary chỉ là từ ↔ từ.
- Mỗi lô, mỗi phiên agent đoán lại từ đầu, nên không nhất quán.

Mục tiêu của issue #30: một file hướng dẫn (người dùng gọi là "agent.md") để thống nhất xưng hô, ngữ pháp, từ vựng; và kiểm tra lại khả năng dịch AI.

## Mục tiêu

1. Mỗi dự án có một file hướng dẫn dịch đọc và sửa tay được: quy tắc chung tiếng Việt, bảng nhân vật, cặp xưng hô, giọng văn.
2. Agent **không thể bỏ qua** file đó: na-hook trả nội dung file trong mọi lô `translation_batch`.
3. Dòng thoại mang tên người nói ở những engine biết người nói (RPG Maker MZ, Ren'Py).
4. Agent không đoán giới tính/quan hệ: hỏi người dùng, ghi vào file, rồi mới dịch thoại của nhân vật đó.
5. Kiểm chứng bằng thử nghiệm agent trước/sau trên một đoạn thoại mẫu có nhân vật nữ.

## Không làm (lần này)

- Bảng nhân vật dạng dữ liệu có cấu trúc, lọc nhân vật theo lô, tự động bắt lỗi xưng hô (phương án C; làm sau nếu file quá dài).
- Hiển thị/sửa file hướng dẫn trong trang sửa bản dịch (thuộc #26).
- Người nói cho RPG Maker MV (MV không có ô tên; tên thường nằm trong dòng đầu hoặc ảnh mặt, quá đa dạng), NIKKE, Reverse:1999, Unity, Unreal.
- Dịch máy Argos: không đọc được hướng dẫn. Bản nháp Argos vẫn được AI rà lại qua `translation_batch {only:"machine_drafts"}`, lúc đó có hướng dẫn.

## Không được xảy ra

- Agent tự đoán giới tính rồi dịch hàng loạt thoại của nhân vật đó.
- Lô dịch phình to tới mức vượt giới hạn phản hồi hoặc làm agent bỏ sót hàng.
- Dự án cũ (không có file hướng dẫn) bị lỗi hoặc bị đánh dấu "nguồn đã đổi" chỉ vì thêm tên người nói.

## Phương án đã cân nhắc

- **A. Chỉ file + skill nhắc đọc.** Rẻ nhất, nhưng agent hay quên sau nhiều lô/phiên — đúng lỗi đang gặp.
- **B. File + na-hook đưa vào mỗi lô + tên người nói + quy trình hỏi người dùng.** *Người dùng chọn.* Giải quyết cả thiếu thông tin lẫn quên, độ phức tạp vừa.
- **C. B + bảng nhân vật có cấu trúc, lọc theo lô, cảnh báo tự động.** Tốn ít token hơn nhưng phức tạp, cảnh báo dễ sai vì tiếng Anh không cho biết người nghe.

## Thiết kế

### 1. File `translation-guide.md` trong thư mục dự án

- Đường dẫn: `<project_dir>/translation-guide.md`, UTF-8.
- `project init` (CLI và `project_init` MCP) tạo file từ mẫu nếu chưa có; không ghi đè file có sẵn.
- Mẫu nằm trong gói: `src/core/templates/translation-guide.md` (tiếng Việt), gồm:
  - **Quy tắc chung**: xưng hô theo tuổi, quan hệ, mức thân mật và giữ cố định cho từng cặp nhân vật, chỉ đổi khi quan hệ đổi trong truyện; không dịch sát cấu trúc tiếng Anh; lời dẫn ngôi thứ ba; giữ tên riêng (trừ khi bảng ghi khác); nhãn UI ngắn; giữ placeholder/tag; câu cảm thán, từ đệm tự nhiên.
  - **Nhân vật**: bảng `Tên | Giới tính | Tuổi/vai trò | Tính cách, giọng nói | Ghi chú`.
  - **Xưng hô**: bảng `Người nói | Người nghe | Gọi người nghe là | Tự xưng là | Ghi chú`.
  - **Giọng văn của game**, **Chờ người dùng xác nhận** và **Ghi chú khác**: để trống cho người dùng/agent điền.
- Người dùng sửa bằng bất kỳ trình soạn thảo nào.

### 2. Đọc và ghi qua MCP: tool mới `translation_guide`

- Chỉ chạy trong project.
- `translation_guide {}` → `{ path, exists, content, hash, bytes, limit_bytes }`. Không có file → `exists:false`, `content` là mẫu, kèm gợi ý ghi lại để tạo file.
- `translation_guide { content, expected_hash }` → ghi đè cả file. `expected_hash` phải khớp hash hiện tại (file chưa tồn tại: hash của chuỗi rỗng hoặc `null`, builder chọn và ghi trong mô tả tool); không khớp → lỗi xung đột kèm nội dung hiện tại, không ghi.
- Lý do có tool riêng: một số client MCP không ghi file được (cùng lý do `translation_apply` tồn tại).
- Nội dung vượt `limit_bytes` (12 KiB) → từ chối ghi, báo cần rút gọn.
- Tổng số tool MCP thành 50: cập nhật README (bảng tool, "49 tools"), danh sách tool trong test, fixture bề mặt module nếu đổi.

### 3. `translation_batch` trả kèm hướng dẫn

- Trong project, mọi phản hồi `translation_batch` (và đầu ra `na-hook translate ai`, vốn là cùng lô) có thêm trường:
  `guide: { path, hash, content }` khi file tồn tại; `guide: { path, missing: true, hint }` khi chưa có (dự án cũ) — hint bảo gọi `translation_guide` để tạo.
- File lớn hơn 12 KiB (người dùng sửa tay): trả 12 KiB đầu, `truncated: true` và cảnh báo rút gọn. Ngân sách 160 000 byte của lô multipart phải tính cả `guide`.
- Ngoài project (chế độ `translations.json` rời) giữ nguyên như cũ.

### 4. Tên người nói trong dòng thoại

- Dùng sẵn trường `source_context` (extractor trả `context` dạng chuỗi; `mergeSources` lưu vào `source_context`; `translation_batch` đã trả trường này). Định dạng: `Speaker: <tên>`.
- **RPG Maker MZ**: lệnh 101 có tên ở tham số 4 → gắn `context` cho khối 401 ngay sau nó (cùng danh sách lệnh). Dòng tên người nói vẫn được trích như cũ. Tên dạng `\N[n]` được tra tên diễn viên `n` trong `Actors.json` (*quyết định của người viết*: `Speaker: \N[1]` không giúp gì cho agent); mã điều khiển khác giữ nguyên.
- **Ren'Py** (`.rpy` và `.rpyc`): lấy `who` của câu `say`. Nếu `who` là biến đã khai báo `define <biến> = Character("<Tên>"…)` trong game thì dùng tên hiển thị, ngược lại dùng nguyên `who` (biến hoặc chuỗi). Không có `who` (lời dẫn) → không gắn. Cần thêm trường người nói vào đầu ra Python (`{source, locator, text, kind, …}`) và để `src/engines/renpy.js` chuyển nó thành `context`.
- **Giới hạn Ren'Py (ghi trong skill, không sửa)**: bản vá Ren'Py dịch theo câu gốc, nên hai nhân vật nói cùng một câu tiếng Anh sẽ dùng chung một bản dịch. Agent chọn cách dịch hợp cho mọi người nói câu đó (thường là câu ngắn như "Thank you."). Đổi bản vá sang khóa theo người nói nằm ngoài phạm vi (*quyết định của người viết*).
- **Dự án cũ trích xuất lại**: thêm/đổi `source_context` không được đổi id, không xóa bản dịch, không đặt `needs_review` (câu gốc không đổi). Extractor là nguồn đúng của ngữ cảnh: trích lại mà dòng không còn `context` thì xóa `source_context` cũ (*quyết định của người viết*: tránh giữ tên người nói sai từ phiên bản trước).

### 5. Skill

`game-translation-workflow`, bước 4, thêm mục "Hướng dẫn dịch" (giữ ngắn):

- Trước lô thoại đầu tiên: đọc `guide` trong lô. Nếu bảng nhân vật trống mà có thoại, gom tên người nói (`source_context`, dòng tên người nói, ngữ cảnh) và điền bảng.
- Giới tính hoặc quan hệ chưa rõ từ nội dung game: **hỏi người dùng một lần**, liệt kê tất cả nhân vật chưa rõ. Không đoán. Trong lúc chờ, ghi tên các nhân vật đó vào mục "Chờ người dùng xác nhận" của file hướng dẫn, dịch UI, hệ thống, mô tả và thoại của nhân vật đã rõ; bỏ qua thoại có `source_context` là nhân vật đang chờ bằng cơ chế `next_offset` sẵn có (skill đã có quy tắc "dòng hoãn lấp trang đầu thì dùng next_offset"). Khi người dùng trả lời: cập nhật bảng, xóa khỏi mục chờ, dịch tiếp từ offset 0. Không thêm bộ lọc hay cờ dữ liệu mới (*quyết định của người viết*: ghi theo nhân vật thay vì theo id là đủ, vì hoãn luôn theo nhân vật).
- Ren'Py: nhắc giới hạn dịch theo câu gốc ở phần 4.
- Ghi bảng nhân vật, cặp xưng hô vào file qua `translation_guide`; cập nhật khi gặp nhân vật mới hoặc quan hệ đổi.
- Mỗi lô: tuân theo `guide`; xưng hô theo bảng; người nói lấy từ `source_context`.
- Mô tả `translation_batch` trong MCP và câu `instructions` của server nhắc trường `guide`.
- Skill `game-translation-review-release`: khi người duyệt sửa xưng hô, cập nhật file hướng dẫn để các lô sau theo.
- Mục "Keep state" vẫn trỏ tới `docs/game-translation-agent-template.md` (sổ ghi chép điều tra) — không gộp.

### 6. Kiểm chứng

- Test đơn vị (JS): tạo mẫu khi `project init` và không ghi đè; `translation_guide` đọc/ghi/xung đột/vượt giới hạn/ngoài project; `translation_batch` có `guide` (có, thiếu, cắt ngắn, multipart trong ngân sách); RPG Maker MZ gắn `Speaker:`; trích xuất lại dự án cũ không đặt `needs_review`; MCP liệt kê tool mới.
- Test Python Ren'Py: `who` → tên hiển thị qua `define … Character(…)`, `who` không khai báo, lời dẫn không có người nói; cả `.rpy` và `.rpyc` nếu fixture có.
- `test/agent-setup.js`: skill nhắc `translation_guide`, hỏi thay vì đoán.
- **Thử nghiệm agent** (theo writing-skills): đoạn thoại mẫu tổng hợp (không dùng dữ liệu game) có nhân vật nữ nói với nhân vật chính, tên người nói trong `source_context`. Chạy agent với skill cũ (mốc) và skill mới; đếm: có hỏi giới tính/quan hệ hoặc dùng bảng, xưng hô có đúng và nhất quán. Kết quả mốc và sau báo cho người dùng — đây là phần "check lại khả năng dịch AI" của issue. Cách chạy (*quyết định của người viết*): subagent model sonnet, 3 lần mỗi bên, hai kịch bản (giới tính đã có trong bảng; giới tính chưa rõ). Đạt khi skill mới cho xưng hô đúng ở kịch bản 1 và hỏi thay vì đoán ở kịch bản 2 trong cả 3 lần; không đạt thì sửa câu chữ skill và chạy lại một vòng, vẫn không đạt thì báo người dùng kèm kết quả.

## Để builder quyết

- Hàm hash (dùng `digest` có sẵn), cách biểu diễn `expected_hash` khi file chưa có.
- Vị trí code đọc/ghi guide (module mới trong `src/core/` hay trong `project-translation.js`).
- Cách parse `define … Character("…")` an toàn (chỉ đọc chuỗi literal, không chạy code game).
- Câu chữ cụ thể của mẫu `translation-guide.md`, miễn đủ các mục ở phần 1.
