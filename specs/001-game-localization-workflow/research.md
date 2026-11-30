# Research — Quy trình Việt hóa game theo project

## 1. Hợp nhất ba báo cáo và kiểm tra checkout hiện tại

**Quyết định** — Dùng hai cấu trúc tệp Unreal và Unity để bao phủ ba issue. Chạy hồi quy trên mã hiện tại trước khi sửa từng phần. Chạy thử động trên ứng dụng offline do dự án kiểm soát và mô phỏng các lỗi hệ điều hành.

**Lý do** — #1 và #2 trùng sáu nhóm triệu chứng trên cùng game Unreal (đường dẫn, EXE/kiến trúc, PE, tra cứu tên, mã 740 và mã 5). #3 thêm hồ sơ rỗng, trộn phản hồi, CEF bị nhận nhầm là Electron, IL2CPP/tolua/HybridCLR và lỗi runtime từ chối nạp. Các issue báo trên bản npm `0.3.4`. Checkout hiện tại khai báo `0.6.0`, nên trạng thái trên từng game vẫn cần xác minh riêng. [Issue #1](https://github.com/ngocanh0202/na-hook/issues/1), [issue #2](https://github.com/ngocanh0202/na-hook/issues/2), [issue #3](https://github.com/ngocanh0202/na-hook/issues/3).

**Phương án đã cân nhắc** — Ba nhánh sửa độc lập sẽ lặp bộ thử và có thể làm lệch hợp đồng CLI/MCP. Các ca cùng hành vi được dùng chung.

Kết quả đọc mã và chạy kiểm tra ngày 2026-11-29:

Baseline triển khai xác nhận lại 82/82 workflow, 125/125 inventory và 38/38 translate. Smoke đạt 23/24 trên Node 24.14.0. Checkout chưa có `node_modules`, nên ca đọc import gặp `pe-library` tùy chọn chưa cài.

| Khu vực | Bằng chứng tại checkout | Phần thiết kế còn cần |
| --- | --- | --- |
| Đường dẫn và chọn tệp chạy | `test/workflow.js` đạt 82/82, gồm đường dẫn có khoảng trắng qua MCP, Unreal Shipping, Unity có crash handler, IL2CPP, CEF và tolua | Giữ kiểm tra hiện có. Tách đường dẫn khỏi cờ định dạng, kiểm tra tên chứa `--json`, cho phép xác nhận EXE. |
| Nhận diện runtime | `src/detect.js` đã có dấu hiệu IL2CPP và DLL tolua/HybridCLR | Đọc dấu hiệu bổ sung có giới hạn từ layout hoặc manifest. Tách HybridCLR khỏi căn cứ Lua. Giữ trạng thái chưa xác định trong `src/routes.js`. |
| PE | `src/pe.js` đã gọi API v2. `test/smoke.js` đạt 23/24 vì checkout thiếu `pe-library`. Ca đọc PE trực tiếp trả thông báo thiếu dependency. Mã duyệt import hiện dùng bước 16 byte và bắt đầu tại đầu section | Thêm fixture với import cụ thể, thư mục import lệch đầu section và dữ liệu cắt ngắn. Duy trì thông tin PE một phần. |
| MCP | Hồi quy bốn yêu cầu đồng thời qua stdio đã qua. Máy chủ vẫn bỏ qua JSON-RPC array và cắt một số phản hồi dưới dạng text | Giữ tách kết quả theo ID, giới hạn ở mức dữ liệu trước khi serialize và đáp ứng theo phiên bản giao thức đã đàm phán. |
| Danh mục | `test/inventory.js` đạt 125/125 cho snapshot hiện tại. `App.gameInventory` vẫn ưu tiên cache trong tiến trình và chưa đọc lại manifest từ đĩa | Thêm xác thực và tái sử dụng manifest qua phiên mới cùng cập nhật theo phạm vi. |
| Chỉnh sửa | `test/translate.js` đạt 38/38 cho các thao tác dịch hiện tại | Dùng lại kiểm tra chuỗi và bổ sung hợp đồng sửa theo ID và revision. |
| Chẩn đoán Windows | `describeFridaError` có gợi ý quyền và lỗi từ chối. Ca mô phỏng PID `5` bị nhận nhầm là mã lỗi `5` | Chỉ nhận mã hệ điều hành khi có ngữ cảnh mã lỗi. Phân biệt tra cứu và thao tác, đích thiếu hoặc trùng, từ chối và thoát. |

## 2. Hồ sơ, parser PE và chẩn đoán

**Quyết định** — Gom truy vấn hồ sơ thành kết quả có kiểu dùng chung cho CLI/MCP. Mở rộng bộ đọc PE nội bộ hiện có để đọc import có kiểm tra giới hạn trên Node 16+. Giữ hỗ trợ thư viện PE đã cài và giữ hình dạng trả về của hàm cũ khi còn caller. Ghi riêng tên module, tên hàm hoặc ordinal nhập, tên hàm xuất và tình trạng mỗi bảng.

**Lý do** — Kiến trúc phải lấy từ PE đã chọn. Tên DLL nhập và tên hàm nhập có ý nghĩa khác nhau. Import directory dùng bản ghi 20 byte và trỏ theo RVA, nên fixture có bảng lệch đầu section phải cho kết quả đúng. Mã `0x2E4` là `740`, yêu cầu quyền cao hơn. Mã `0x5` là `5`, truy cập bị từ chối. Chi tiết tiến trình chỉ được báo là xác nhận khi có bằng chứng. [Định dạng PE](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format#import-directory-table), [mã Windows 740](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--500-999-), [mã Windows 5](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--0-499-).

**Phương án đã cân nhắc** — Yêu cầu `pe-library` v2 cho mọi lần đọc sẽ tạo thêm phụ thuộc vào môi trường. Gán quyền cao hơn chỉ từ mã `5` sẽ cho chẩn đoán sai khi hệ điều hành cung cấp ít thông tin. Duy trì quyền đang được cấp và dùng bộ thử mô phỏng cho lỗi.

## 3. Ngữ cảnh project, danh mục và MCP

**Quyết định** — Dùng manifest project phiên bản hóa, gắn hồ sơ và danh mục với danh tính tệp chạy và đường dẫn game thực. Tái sử dụng `queryInventory` và định dạng hiện có, ghi manifest nguyên tử. Khi biết các nguồn thay đổi, cập nhật phạm vi đó. Dùng mã lý do cho lần quét đầy đủ khi danh mục thiếu, hỏng hoặc phạm vi thay đổi chưa xác định được.

**Lý do** — Snapshot bền qua phiên giúp tiết kiệm công cụ và token mà vẫn phân biệt snapshot cũ với dữ liệu đã làm mới. MCP giới hạn kích thước kết quả theo byte UTF-8 trước serialize. Duy trì phản hồi text tương thích và cung cấp dữ liệu có cấu trúc khi phiên bản đàm phán hỗ trợ. Bản 2025-03-26 nhận batch JSON-RPC. Bản 2025-06-18 bỏ batch và hỗ trợ đầu ra có cấu trúc. [MCP 2025-03-26](https://modelcontextprotocol.io/specification/2025-03-26/basic#batching), [thay đổi MCP 2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/changelog).

**Phương án đã cân nhắc** — Quét lại ở mọi phiên làm mất lợi thế skill riêng. Một dịch vụ giám sát nền hoặc cơ sở dữ liệu riêng tăng yêu cầu cài đặt cho project một người dùng. Quen thuộc với luồng hiện tại, chạy cập nhật theo yêu cầu là đủ.

## 4. Dữ liệu dịch và skill

**Quyết định** — Giữ `translations.json`, tái sử dụng `TranslateModule` cho agent và editor HTML/JavaScript. Editor chạy với máy chủ Node cục bộ mở theo yêu cầu. Mỗi ghi dùng khóa project và kiểm tra revision hoặc giá trị gốc của mục. Skill là `SKILL.md` trong project, kèm đường dẫn tương đối tới hồ sơ, nguồn, bằng chứng, lệnh được hỗ trợ và khâu kiểm tra. Chỉ xuất skill đã xác minh khi có cả lần trích xuất hữu ích lẫn bằng chứng kiểm thử DLL.

**Lý do** — Luồng browser và MCP dùng chung một bộ dữ liệu, kiểm tra và đối chiếu bản dịch. Bản cũ vẫn dùng được với `key` gốc, còn nguồn có ID bền cho phép đánh dấu chính xác khi nguyên văn thay đổi.

**Phương án đã cân nhắc** — Trình duyệt mở HTML độc lập có thể dùng nhập/xuất thủ công, nhưng cần đồng bộ tay với bản MCP. Dịch vụ từ xa tạo thêm bước đưa dữ liệu ra ngoài project.

## 5. Proxy, đóng gói và hoàn tác

**Quyết định** — Dùng build adapter đã được kiểm chứng cho ứng dụng offline tương thích, hoặc xác minh DLL có sẵn theo phiên bản, kiến trúc, runtime, hash và kiểm thử. Tái sử dụng hỗ trợ build Windows hiện có. Dùng giao diện native C++/Win32 và tài nguyên Windows để đóng gói một `.exe` với icon game. Bộ cài dùng danh sách tệp theo manifest, kiểm tra xung đột trước khi ghi và lưu nhật ký hoàn tác cục bộ ngoài thư mục game.

**Lý do** — Luồng hiện tại trong `src/native-gen.js` tạo dự án launcher/runtime. Đầu ra đó có thể chia sẻ hạ tầng compile, nhưng bằng chứng tương thích của một DLL cụ thể vẫn phụ thuộc ứng dụng và phiên bản đã thử. Quyền ghi, xung đột tên và thao tác gián đoạn cần kết quả có thể khôi phục.

**Phương án đã cân nhắc** — Một launcher chung thiếu giao diện cài/gỡ theo game. Cài chồng tệp có sẵn tạo rủi ro mất tệp game và bản sửa của người dùng. Khi tệp đích thuộc phần mềm khác, bộ cài dừng trước khi ghi.
