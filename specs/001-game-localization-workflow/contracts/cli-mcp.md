# Contract — CLI và MCP

## Chọn project và game

CLI project lấy project từ thư mục hiện tại có `na-hook.project.json`. MCP có thể được cấu hình với `NA_HOOK_WORKDIR` trỏ vào project hoặc khởi chạy từ project. Khi cả hai trỏ tới project khác nhau, trả lỗi kèm hai vị trí để người dùng xác nhận. `NA_HOOK_DIR` và tham số `dir` vẫn dùng cho luồng cũ, hoặc làm đầu vào xác nhận trong project đã gắn game. Nếu khác game đã gắn, yêu cầu chọn hoặc gắn lại có chủ đích. Hai giá trị đường dẫn là các đối số có kiểu, truyền nguyên vẹn qua cả hai giao diện. Chế độ cũ vẫn hỗ trợ `na-hook run <dir>` và các biến môi trường hiện hành.

| CLI | MCP tương ứng | Kết quả |
| --- | --- | --- |
| `na-hook project init --game <dir> [--exe <relative-path>]` | Tạo qua CLI, sau đó cấu hình MCP vào project | Xác thực gốc, in thư mục game và project, tạo manifest khi chưa có. |
| `na-hook project status [--json]` | `project_status({})` | Vị trí đã chọn, tình trạng hồ sơ, danh mục, dịch, skill, proxy. |
| `na-hook profile [dir] [--exe <relative-path>] --json` | `game_profile({dir?, exe?})` | Hồ sơ có `selected_exe`, `exe_candidates`, PE architecture, engine, dấu hiệu runtime, cảnh báo và trạng thái nguồn. |
| `na-hook inventory [--offset N] [--limit N] [--ext EXT] [--refresh]` | `game_inventory({dir?, offset?, limit?, extension?, refresh?, ...})` | Snapshot và trang tệp trong giới hạn hiện có. |
| `na-hook project refresh [--source <relative-path> ...]` | `project_refresh({sources?: string[]})` | Xác minh lại theo phạm vi, trả tình trạng `fresh/reused/partial/stale` và lý do nếu mở rộng. |
| `na-hook extract [--source <relative-path>]` | `project_extract({source?})`; giữ các tool theo engine hiện có | Số mục mới, giữ lại và cần xem lại, revision và vị trí editor được tạo. |
| `na-hook run <dir>`, sau đó `/pe "<file>"` | `pe_info({file})` | Header, kiến trúc, imports theo module, exports, trạng thái mỗi phần. |
| `na-hook translate edit` | `translation_batch`, `translation_apply`, `validate_translations` | Editor và agent chia sẻ một bộ dữ liệu. Xem [hợp đồng editor](editor-release.md). |

Lệnh project xác thực đường dẫn trước khi khám phá. Giữ thông báo đọc được cho người dùng. Đầu ra CLI `--json` gồm một tài liệu JSON hoàn chỉnh. Lỗi nhập liệu đưa ra thông báo cụ thể và exit status khác 0.

## Hồ sơ, giới hạn và phân trang

- `selected_exe` gồm đường dẫn, căn cứ chọn và kiến trúc đọc từ chính tệp đó. Khi ứng viên gần nhau hoặc header không đủ, kết quả yêu cầu xác nhận. `exe` phải là tệp PE đã định vị trong thư mục game.
- `game_inventory` giữ `offset`, `limit`, `next_offset`, `total` và `manifest_file` tương thích. Giữ giới hạn query hiện hữu, cắt preview theo byte UTF-8 trước khi serialize. `next_offset` bằng `offset + số mục trả về` khi còn dữ liệu. Nếu chỉ một mục vượt ngân sách, trả lỗi giới hạn rõ ràng cùng locator để truy vấn hẹp hơn.
- Các kết quả có cấu trúc được tạo một lần và cô lập theo ID yêu cầu. Giữ câu trả lời `content` tương thích. Với MCP 2025-06-18, trả thêm `structuredContent` cho tool đã khai báo schema. Máy chủ tiếp nhận các yêu cầu riêng gửi liên tiếp ở mọi phiên đang hỗ trợ. Theo 2025-03-26, tiếp nhận JSON-RPC array và trả các kết quả đúng ID. Phiên 2025-06-18 dùng thông điệp riêng. Giới hạn được kiểm trước khi đưa kết quả vào phong bì giao thức. [MCP tháng 3](https://modelcontextprotocol.io/specification/2025-03-26/basic#batching), [MCP tháng 6](https://modelcontextprotocol.io/specification/2025-06-18/changelog).

## Chẩn đoán tiến trình Windows đã được phép

Giữ tên tool và tham số `frida_attach`, `frida_spawn` hiện có. Đối với PID, không phân tích lại dưới dạng mã lỗi. Windows chấp nhận tên tiến trình chính xác hoặc tên chỉ khác hoa thường/đuôi `.exe`. Nếu có nhiều ứng viên, trả danh sách có giới hạn và yêu cầu PID rõ ràng. Giữ thông tin phân giải tách khỏi lỗi xảy ra sau đó.

| `code` | Kết quả |
| --- | --- |
| `PROCESS_NOT_FOUND`, `PROCESS_AMBIGUOUS`, `LOOKUP_DENIED` | Phân biệt kết quả tra cứu. Gợi ý xác nhận PID hoặc quyền truy cập hiện tại. |
| `ELEVATION_REQUIRED` | Chỉ ra tệp đích, bước bị từ chối và mã `740` khi được cung cấp. |
| `ACCESS_DENIED` | Giữ mã `5` và bước thao tác. Quyền hoặc nguyên nhân khác được ghi ở mức xác nhận hay nghi vấn theo bằng chứng. |
| `RUNTIME_REFUSED`, `PROCESS_EXITED` | Phân biệt kết quả đã quan sát. Khi nguồn lỗi gộp cả hai khả năng, nói rõ kết quả chưa phân định. Gợi ý route trích xuất tĩnh đã được hỗ trợ hoặc dừng. |

Lỗi MCP khai báo `isError` cho tool và giữ `operation`, `phase`, đích, mã gốc nếu có và gợi ý. Luồng quyền hiện có chỉ được dùng khi người dùng đã chọn rõ ràng. Mô phỏng lỗi trong bộ hồi quy.
