# Contract — Editor, skill và bản phát hành

## Editor HTML/JavaScript

Sau lần trích xuất thành công, project có template HTML/JavaScript và `translations.json`. `na-hook translate edit` mở hoặc in địa chỉ loopback với port được cấp. Server chỉ phục vụ editor và dữ liệu của project. Giới hạn mọi đường dẫn theo gốc project thật. Kiểm tra origin và token phiên của editor trước thao tác ghi.

| Tương tác | Dữ liệu và kết quả |
| --- | --- |
| `GET /translations?offset=N&limit=N&only=...` | Trang mục dịch, `id`, nguyên văn, bản dịch, thẻ và trạng thái, kèm revision. |
| `PATCH /translations` | Nhận `entries[{id,value,expected_value}]` và revision đã đọc. Trả danh sách áp dụng, từ chối và xung đột theo từng mục. |
| MCP `translation_batch` và `translation_apply` | Giữ caller cũ theo key hoặc index. Contract project mới dùng ID và thông tin bản đã đọc, cùng nghiệp vụ áp dụng của editor. |

Người dịch xem nguyên văn, chỉnh sửa bản dịch và đọc lỗi ngay tại mục. Lưu hợp lệ hiện ở phiên agent tiếp theo. Lỗi biến giữ chỗ hoặc thẻ bắt buộc giữ bản hợp lệ trước đó. Xung đột cho phép đọc lại dòng hiện hành rồi chọn nội dung cần lưu.

## Xuất skill và bản phát hành

| Lệnh dự kiến | Điều kiện và đầu ra |
| --- | --- |
| `na-hook proxy build --recipe <project-file>` | Build theo cấu hình đã biết của dự án offline được hỗ trợ. Lưu DLL và báo cáo build trong project. |
| `na-hook proxy verify --file <dll>` | Kiểm tra game, kiến trúc, runtime, phiên bản, hash và bằng chứng chạy thử của đúng DLL. Xác minh thất bại khi thiếu bằng chứng hoặc fingerprint sai. |
| `na-hook skill export` | Yêu cầu đã trích xuất thành công và có báo cáo tương thích. Ghi `skills/<game-slug>/SKILL.md` trong project, in vị trí để người dùng nạp vào agent. |
| `na-hook package --proxy <dll>` | Xác thực dữ liệu dịch, báo cáo tương thích hiện hành và icon game. Tạo một `.exe` trong đầu ra project hoặc ghi lỗi cụ thể. |

Luồng proxy dùng project và adapter đã được kiểm chứng. Việc mở game để kiểm thử là thao tác riêng trong hướng dẫn nghiệm thu, do người dùng khởi chạy. Công cụ đóng gói chỉ ghi đầu ra trong project.

## Giao diện người chơi

Bộ cài có icon game, ô chọn thư mục cài game, nút **Cài đặt Việt hóa** và **Gỡ cài đặt**, cùng vùng trạng thái. Mỗi lần thao tác xác nhận thư mục thực, phiên bản, quyền ghi và tính toàn vẹn theo manifest.

- Cài: kiểm tra toàn bộ danh sách đích và xung đột trước, ghi nhật ký chuẩn bị, sau đó áp dụng đúng tệp của bản phát hành. Lần cài lặp cùng phiên bản báo đã cài khi dữ liệu khớp.
- Gỡ: đọc nhật ký của đích đã chọn, chỉ hoàn tác tệp thuộc lần cài. Tệp có trước được bảo toàn. Tệp cài đã thay đổi bên ngoài được báo xung đột và giữ lại.
- Gián đoạn: lần mở lại hiển thị trạng thái cần hoàn tác và tiếp tục từ nhật ký. Khi từ chối trước bước ghi, nội dung thư mục game giữ nguyên.
