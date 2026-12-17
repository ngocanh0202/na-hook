# Agent mở trang sửa ổn định + skill riêng từng game (issue #31)

## Mục đích

Người dùng muốn tự sửa bản dịch trên trang editor. Hiện agent "lúc mở lúc không", vì bộ skill không có quy tắc rõ ràng. Ngoài ra, phần riêng của NIKKE và Reverse:1999 đang chen vào các skill dùng chung, nên agent dịch game khác cũng phải đọc chúng.

## Nguyên nhân (đã kiểm tra trong code và skill)

1. `game-translation-workflow`: review chỉ là bước 5, nằm sau vòng dịch dài có lệnh "tiếp tục cho tới khi hết". Skill không có quy tắc "người dùng muốn xem/sửa thì mở editor ngay".
2. Mô tả của `game-translation-review-release` thiên về phát hành, không có từ khoá tiếng Việt ("sửa bản dịch", "mở trang review"…), nên agent có khi không nạp skill này.
3. Server editor của MCP `translation_editor` chạy trong tiến trình MCP của agent, nên chết khi agent khởi động lại. Skill không dặn agent báo người dùng lệnh dự phòng.
4. Lệnh dự phòng `na-hook translate edit` chỉ chạy khi `cd` vào thư mục game hoặc có `NA_HOOK_WORKDIR`. Chạy sai chỗ thì in stack trace.

## Mục tiêu / Không làm

- **Mục tiêu:** khi người dùng muốn xem hoặc sửa bản dịch, ở bất kỳ bước nào, agent mở editor ngay và đưa URL kèm lệnh dự phòng. Lệnh CLI tự mở được editor cho một project chỉ định. NIKKE và Reverse:1999 có skill riêng. Skill chung chỉ còn một dòng trỏ tới skill riêng.
- **Không làm:** đổi giao diện hay tính năng trang editor (thuộc #26). Không làm nút AI dịch hay HY-MT (#33). Không viết quy tắc xưng hô/thuật ngữ (#30). Không đổi nội dung kỹ thuật của các quy trình NIKKE và Reverse:1999, chỉ chuyển chỗ.

## Cách tiếp cận (đã chọn A)

| | Cách | Đánh đổi |
|---|---|---|
| **A** | `src/skills/game-nikke/`, `src/skills/game-reverse1999/` | **Không sửa code cài skill. `skills install` và plugin Claude tự nhận.** |
| B | `src/games/<game>/SKILL.md` | Gần code hơn, nhưng phải sửa `agent-setup` và `plugin.json` để quét thêm thư mục. |
| C | Giữ chung, gom vào cuối mỗi skill | Agent game khác vẫn đọc phần NIKKE. Không đạt mục tiêu. |

## Thiết kế

### Skill

- **`game-translation-workflow`:** thêm mục ngắn "Xem/sửa bản dịch bất cứ lúc nào" ngay sau "The one rule". Khi người dùng muốn xem, sửa hay duyệt bản dịch (kể cả giữa vòng dịch), agent làm như sau:
  - gọi `translation_editor` và đưa URL;
  - báo rằng trang sẽ tắt khi agent khởi động lại, và đưa lệnh tự mở: `na-hook translate edit --project <project_dir>`;
  - tạm dừng vòng dịch cho tới khi người dùng bảo tiếp, để không ghi đè lúc họ đang sửa (`translation_apply` có kiểm tra revision, nhưng tránh được xung đột vẫn hơn).

  Thêm phần "Game-specific skills": game là NIKKE PC thì nạp `game-nikke`, game là Reverse:1999 PC Global thì nạp `game-reverse1999`. Bỏ các đoạn NIKKE/Reverse:1999 trong bước 4.
- **`game-translation-review-release`:** mô tả thêm từ khoá "sửa bản dịch, xem bản dịch, duyệt, mở trang review/editor". Mục Review ghi lệnh dự phòng CLI. Chuyển phần "NIKKE PC local tests" và "Reverse:1999 PC Global" sang skill riêng, để lại một dòng trỏ tới.
- **`game-text-extraction`:** chuyển "GODDESS OF VICTORY: NIKKE (PC)", "Reverse:1999 (PC Global)" và "Order and group Reverse:1999 translations" sang skill riêng, để lại một dòng trỏ tới. Giữ nguyên Morimens.
- **Mới `game-nikke/SKILL.md`** và **`game-reverse1999/SKILL.md`:** frontmatter `name` + `description` (gồm tên game và tên exe để agent nhận ra, ví dụ `nikke.exe`, `reverse1999.exe`). Thân skill là nội dung chuyển sang **nguyên văn**, chia theo Trích xuất / Dịch / Thử & phát hành, kèm lệnh mở editor.

### CLI `na-hook translate edit`

- Nhận `--project <dir>`. `<dir>` là thư mục project (chứa project manifest) hoặc thư mục game, phân giải giống `NA_HOOK_WORKDIR` / `startDir` hiện có.
- Không tìm thấy project thì in một dòng lỗi dễ hiểu (không stack trace), gợi ý `--project <dir>` hoặc `na-hook project init --game <dir>`, và thoát với mã 1.
- Sau URL in thêm dòng "Ctrl+C để dừng". Hành vi server giữ nguyên.
- Cập nhật dòng `--help` và README.

## Kiểm tra

- **Test CLI:**
  - `translate edit --project <project tạm>` in URL, và gọi được `GET /` trên URL đó;
  - chạy ngoài project thì thoát mã 1, stderr không chứa `    at ` (stack trace).
- **Test skill** (thêm vào `test/agent-setup.js`, vốn đã kiểm tra skill đi kèm):
  - `bundledSkills()` có `game-nikke` và `game-reverse1999`, mỗi skill có `name` và `description`;
  - skill chung không còn đoạn tiêu đề NIKKE/Reverse:1999 nhưng có dòng trỏ tới skill riêng;
  - `game-translation-workflow` nhắc `translation_editor` và `translate edit --project`.
- `node test/structure.js` (gói npm tự có skill mới) và toàn bộ `npm test`.

## Để người làm tự quyết

- Câu chữ của quy tắc mới, miễn đủ các ý trên. Viết theo skill `superpowers:writing-skills`.
- Cách chia mục bên trong skill riêng từng game.
