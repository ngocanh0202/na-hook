# Quickstart — Nghiệm thu quy trình Việt hóa

## Chuẩn bị

Dùng Windows, Node theo `package.json`, trình duyệt và ứng dụng offline thử do dự án kiểm soát. Bộ cài WinForms và adapter managed thử dùng trình biên dịch C# của .NET Framework trên Windows. Recipe adapter C++ cần MSVC. Chuẩn bị gốc game thử và project độc lập, đều có dấu cách. Các ca Unreal/Unity dùng bố cục mô phỏng và PE mẫu. [CLI/MCP](contracts/cli-mcp.md) · [Editor và phát hành](contracts/editor-release.md).

## 1. Đặt đường dẫn và chạy hồi quy của ba issue

Từ gốc repo:

```powershell
node test/workflow.js
node test/inventory.js
node test/translate.js
node test/smoke.js
```

Trong checkout tại thời điểm lập kế hoạch, ba lệnh đầu đạt lần lượt 82, 125 và 38 ca. Smoke có một ca import thiếu `pe-library`. Bộ hồi quy đích dùng fixture PE32/PE32+ với tên DLL và symbol đã biết, thư mục import lệch đầu section, tệp cắt ngắn và môi trường thiếu thư viện tùy chọn. Xem trạng thái và nguồn trong [research.md](research.md).

Với fixture Unreal, đặt một client Shipping Win64 trong cây thư mục và một trình gỡ x86 ở gốc. Với fixture Unity, dùng app mang tên game, crash handler, IL2CPP, CEF và tín hiệu hỗ trợ Lua độc lập với HybridCLR. Kiểm tra hồ sơ cả CLI và MCP, kể cả thư mục có dấu cách hoặc tên chứa `--json`. `selected_exe` phải chỉ tới đúng client và `pe_info` trả đúng tên import/export. Gửi đồng thời bốn yêu cầu MCP, trong đó có một yêu cầu lỗi, rồi đối chiếu ID và dữ liệu. Lặp bài kiểm tra theo phiên bản giao thức. Mô phỏng ca tên tiến trình trùng, PID 5 bị thiếu, mã 740, mã 5 và từ chối runtime trên ứng dụng thử. Kiểm tra SC-005.

## 2. Khởi tạo và xác minh danh mục qua phiên

```powershell
Set-Location -LiteralPath 'C:/Fixtures/Project Viet Hoa'
na-hook project init --game 'C:/Fixtures/Game Offline'
na-hook project status --json
na-hook profile --json
na-hook inventory --limit 10
na-hook inventory --limit 10 --offset 10
```

Dùng đúng `next_offset` khi trang đầu trả về ít hơn 10 mục. Trỏ MCP của OpenCode hoặc Codex vào project qua `NA_HOOK_WORKDIR`, đóng phiên cũ và khởi chạy lại. Gọi `project_status` và `game_inventory` với một bộ lọc theo phần mở rộng. Cả ba truy vấn dùng cùng `scan_id` khi snapshot còn hợp lệ, đầu ra trong giới hạn và hồ sơ chọn cùng EXE. Thử sai gốc và hai game trùng tên thư mục. Kiểm tra SC-001.

## 3. Trích xuất, dịch và dùng lại skill

```powershell
na-hook extract
na-hook translate edit
na-hook proxy verify --file '<duong-dan-DLL-da-thu>'
na-hook skill export
```

Trong editor, dịch một mục có dấu tiếng Việt. Từ MCP, đọc mục đó và ghi mục khác qua `translation_apply`, rồi tải lại editor. Thử làm mất `{0}` hoặc gửi dữ liệu từ revision cũ. Chỉ mục lỗi hoặc xung đột bị từ chối và giao diện chỉ rõ cách xử lý. Kiểm tra SC-003.

Trong fixture DLC, thêm một nguồn và thay đổi một nguồn đã biết. Mở phiên agent mới, nạp đường dẫn skill đã sinh và chạy:

```powershell
na-hook project refresh --source '<nguon-moi>' --source '<nguon-da-doi>'
na-hook extract --source '<nguon-moi>'
na-hook extract --source '<nguon-da-doi>'
```

So sánh với lần khám phá từ đầu trên cùng bản fixture và cùng agent. Đo từ khi bắt đầu lập hồ sơ đến khi xác định đủ nguồn cần trích xuất. Ghi thời gian và tổng byte UTF-8 agent nhận ở bước khám phá. Dùng trung vị ba lần cho mỗi luồng. Kiểm tra giảm ít nhất 30% ở cả hai số đo, giữ mọi bản dịch còn khớp và đánh dấu mục đổi nguyên văn. Thử snapshot hỏng để kiểm tra lý do quét đầy đủ. Kiểm tra SC-002.

## 4. Đóng gói, cài và gỡ

```powershell
na-hook proxy build --recipe '<cau-hinh-build-cua-fixture>'
na-hook proxy verify --file '<duong-dan-DLL-da-thu>'
na-hook package --proxy '<duong-dan-DLL-da-thu>'
```

Lặp lại với DLL có sẵn phù hợp để đánh giá đường tái sử dụng. Ghi danh sách và SHA-256 file trong fixture. Mở bộ cài, kiểm tra icon, chọn đúng gốc game rồi bấm **Cài đặt Việt hóa**. Chạy ứng dụng thử và xác nhận chuỗi dịch. Đóng ứng dụng, bấm **Gỡ cài đặt** và so lại danh sách và SHA-256 của game. Thử thêm đường dẫn sai, phiên bản sai, tệp trùng tên đã có và gián đoạn sau chuẩn bị. Kiểm tra SC-004.

`npm test` chạy các ca tự động. Trên Windows có thể chạy riêng `node test/packaged-release.js` để xác nhận icon, luồng cài/gỡ và bản dịch với DLL mới và DLL tái sử dụng. Dùng `node test/project-refresh.js --benchmark` để đo thời gian và dung lượng UTF-8 cho ca DLC.
