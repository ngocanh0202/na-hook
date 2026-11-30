# Data Model — Quy trình Việt hóa game theo project

## Project Việt hóa

- Manifest `na-hook.project.json` ở gốc project gồm `schema_version`, `project_id`, `game_root`, `selected_exe` và đường dẫn tương đối của các đầu ra.
- `game_root` là đường dẫn Windows đã xác thực. `selected_exe` tương đối theo game. Nếu gốc game đổi, kiểm tra lại căn cứ nhận diện trước khi gắn project. Project và game phải ở hai cây thư mục tách rời sau khi phân giải đường dẫn thật, kể cả junction.
- Vòng đời: chưa khởi tạo → đã gắn game → đã khảo sát → sẵn sàng cho cập nhật. Hai game trùng tên thư mục có `project_id` và danh tính đích riêng. Manifest cũ tiếp tục đọc được trong phiên bản tương thích hoặc nhận lỗi rõ ràng.

## Hồ sơ và danh mục

- `profile.json` lưu `schema_version`, `project_id`, `selected_exe`, `exe_candidates`, `architecture`, `engine`, `runtime_signals`, `fingerprint`, `generated_at` và `warnings`.
- Một dấu hiệu gồm `kind`, `source`, `detail` và mức bằng chứng. Scripting backend Unity và các runtime bổ sung được lưu riêng. Không xác định được thì ghi `null` hoặc `unknown` theo hợp đồng.
- Danh mục `inventory.json` dùng cấu trúc snapshot hiện hữu, thêm liên kết project và fingerprint. Giữ `scan_id`, đường dẫn tương đối, loại, kích cỡ, mtime và thông tin nguồn cần xác minh.
- Trạng thái đọc: `fresh`, `reused`, `partial`, `stale`. Lý do thay đổi nằm trong `refresh_reason`. Khi refresh hỏng, lưu snapshot hoàn chỉnh trước đó và báo tình trạng. Ghi vào cùng ổ đĩa bằng tệp tạm rồi thay thế nguyên tử.
- Fingerprint gồm PE đã chọn và các điểm kiểm tra của nguồn đã biết. Dùng metadata để lọc nhanh, kiểm tra thêm khi nó thay đổi. Tệp release dùng hash nội dung. Danh mục là snapshot tại thời điểm xác thực. Với thay đổi chưa xác định được phạm vi, tạo lần quét đầy đủ có lý do.

## Dữ liệu PE và chẩn đoán

- PE gồm phần header, kiến trúc, bảng imports theo DLL và các symbol tên hoặc ordinal, danh sách exports, cùng trạng thái `parsed`, `empty`, `partial` hoặc `unavailable` cho từng bảng.
- Chẩn đoán gồm `operation`, `phase`, `target`, `code`, `os_code` tùy chọn, `message`, `hint` và `evidence`. Trường đích giữ đường dẫn hoặc tên được nhập và PID đã phân giải nếu có. Mã số hệ điều hành cần căn cứ tường minh từ trường hoặc thông báo nguồn.

## Mục dịch

- Giữ `translations.json`, `metadata`, `glossary`, và các trường `key`, `value`, `tags`, `source_fn` đã có. Thêm `id`, `source_ref`, `source_text_hash`, `status` và revision khi có dữ liệu thích hợp. `key` giữ nguyên văn để caller cũ đọc được. `id` bền dựa trên định danh nguồn, hoặc dùng nhận diện nguyên văn trong dữ liệu cũ.
- Vòng đời: `untranslated` → `translated` → `needs_review` khi nguyên văn của cùng ID đổi → `translated` sau xác nhận. Bản cũ cần xem lại được giữ để tham chiếu và được loại khỏi đầu ra phát hành cho mục đó.
- Merge giữ bản dịch khi cả danh tính và nguyên văn khớp. Nguồn bỏ đi chỉ được đánh dấu mất khi lần trích xuất xác nhận đã bao phủ nguồn đó.
- Mỗi cập nhật có ID và revision hoặc giá trị phiên bản đã đọc. Editor, MCP và trích xuất dùng chung thao tác kiểm tra rồi ghi nguyên tử theo project. Hai bản cập nhật chồng nhau được trả lỗi xung đột theo mục. Dữ liệu từ chối giữ phiên bản đã lưu.

## Skill và bằng chứng tương thích

- `skills/<game-slug>/SKILL.md` ghi ID game, phiên đã thử, đường dẫn tương đối tới hồ sơ và nguồn, những bước đã kiểm chứng, cách xác minh và nhánh xử lý DLC. Mỗi lần xuất hoặc cập nhật skill ghi phiên bản tương thích và kết quả trích xuất được dùng làm căn cứ.
- Hồ sơ proxy lưu DLL theo đường dẫn project, `origin` là `build` hoặc `reuse`, kiến trúc, runtime, fingerprint phiên bản game, SHA-256, và kết quả chạy thử. Khi fingerprint game hoặc DLL đổi, trạng thái trở về cần xác minh.

## Bản phát hành và nhật ký cài đặt

- Manifest nhúng trong `.exe` chứa `release_id`, fingerprint game, metadata DLL và danh sách tệp đích tương đối với hash SHA-256. Các đường dẫn phải nằm trong gốc game thật, kể cả khi có symlink hoặc junction.
- Nhật ký ở `%LOCALAPPDATA%/na-hook/installs/<installation_id>` dùng khóa theo gốc game đã chuẩn hóa. Mỗi bản ghi nêu đường dẫn, hash dự kiến và trạng thái trước và sau thao tác. Tệp đích có trước ngoài phạm vi quản lý tạo xung đột và dừng bước chuẩn bị.
- Vòng đời: `prepared` → `applying` → `installed` → `removing` → `removed`. Lỗi sau khi chuẩn bị dẫn đến `rollback_pending` nếu hoàn tác cần thêm thao tác. Lần chạy lại tiếp tục theo nhật ký. Khi tệp đã cài bị sửa bên ngoài, giữ tệp và báo xung đột để người chơi xử lý.
