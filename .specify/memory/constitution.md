<!--
Sync Impact Report
- Phiên bản trước → sau: Mẫu chưa có phiên bản → 1.0.0 (ban hành lần đầu).
- Nguyên tắc mới: CLI và MCP; khám phá có giới hạn; project và skill theo game;
  dữ liệu dịch dùng chung; đóng gói và cài đặt có thể hoàn tác.
- Mục bổ sung: Phạm vi và ranh giới dữ liệu; Quy trình và tiêu chí kiểm tra.
- Mục sửa hoặc bỏ: Không có nguyên tắc hay mục đã ban hành trước đó.
- TODO còn lại: Không có.
-->

# na-hook Constitution

## Core Principles

### I. Dùng thủ công qua CLI và ưu tiên AI agent qua MCP

Các thao tác cốt lõi để nhận diện game, truy vấn danh mục tệp và trích xuất dữ liệu PHẢI
dùng được qua CLI cho người dùng và qua MCP cho AI agent như OpenCode hoặc Codex. Kết quả
từ hai giao diện PHẢI nhất quán với cùng dữ liệu đầu vào. MCP PHẢI trả dữ liệu có cấu trúc
để agent có thể lọc kết quả và gọi bước tiếp theo.

### II. Khám phá có giới hạn để giảm thời gian và token

Luồng khám phá PHẢI ưu tiên hồ sơ game và danh mục tệp đã lưu để nhận diện engine, runtime
và kiến trúc. Công cụ PHẢI trả tóm tắt có giới hạn, cho phép lọc và phân trang khi truy vấn
danh mục. Khi dữ liệu chưa đủ hoặc đã thay đổi, luồng PHẢI xác minh các đường dẫn, tệp và
metadata liên quan trước khi mở rộng phạm vi. Quét lại toàn bộ chỉ được dùng khi cần tạo,
làm mới hoặc khôi phục danh mục mà kiểm tra theo phạm vi chưa đủ để cập nhật.

### III. Mỗi game có project và skill tái sử dụng

Người dùng PHẢI có thể chạy na-hook từ thư mục project Việt hóa và chỉ định thư mục cài game.
Skill chung PHẢI hướng dẫn agent khám phá game mới. Sau khi xác minh được cách trích xuất và
chuẩn bị được DLL proxy tương thích qua build hoặc tái sử dụng, quy trình PHẢI tạo bộ skill
riêng ngay trong project. Bộ skill PHẢI ghi lại thông tin nhận diện game, vị trí dữ liệu,
các bước trích xuất đã chạy thành công, điều kiện tương thích của DLL proxy và cách kiểm tra
kết quả. Với bản cập nhật hoặc DLC, agent PHẢI bắt đầu từ skill riêng nếu có, xác minh dữ liệu
đã thay đổi và tái sử dụng các bước còn phù hợp.

### IV. Dùng chung dữ liệu cho người dịch và AI agent

Sau khi trích xuất, project PHẢI có giao diện dịch HTML/JavaScript để người dùng xem chuỗi
gốc và chỉnh sửa bản dịch. Giao diện và công cụ cho agent PHẢI dùng chung dữ liệu dịch, giữ
định danh chuỗi, placeholder và thẻ định dạng cần thiết khi nhập hoặc xuất. Mỗi lần trích
xuất thêm PHẢI giữ lại bản dịch đã có của các chuỗi có định danh và nội dung gốc còn khớp.
Luồng đóng gói PHẢI kiểm tra dữ liệu dịch trước khi tạo bản phát hành.

### V. Đóng gói theo game và cho phép hoàn tác cài đặt

Bản Việt hóa dùng DLL proxy PHẢI xác minh DLL phù hợp với kiến trúc, runtime và phiên bản
game trước khi đóng gói, dù DLL được build cho project hay tái sử dụng. Bộ cài Windows `.exe`
PHẢI có icon của game, ô chọn đường dẫn cài game và hai thao tác **Cài đặt Việt hóa** và
**Gỡ cài đặt**. Bộ cài PHẢI kiểm tra đường dẫn trước khi thay đổi dữ liệu. Thao tác gỡ PHẢI
hoàn tác các thay đổi của bộ cài và bảo toàn tệp game cùng dữ liệu Việt hóa của project.

## Phạm vi và ranh giới dữ liệu

na-hook phục vụ Việt hóa game Windows chơi đơn hoặc offline. Thư mục cài game là nguồn
chỉ đọc trong các bước khám phá, trích xuất, dịch và build. Danh mục, dữ liệu dịch, skill
riêng và tệp build PHẢI được lưu trong project Việt hóa hoặc đường dẫn đầu ra do người dùng
chỉ định. Mọi thay đổi đối với thư mục game PHẢI thuộc thao tác cài hoặc gỡ do người dùng
chủ động thực hiện.

## Quy trình và tiêu chí kiểm tra

1. Với game mới, dùng skill chung để lập hồ sơ, truy vấn danh mục tệp và xác minh cách
   trích xuất. Ghi lại quy trình đã kiểm chứng vào skill riêng khi có DLL proxy tương thích.
2. Cập nhật dữ liệu dịch qua giao diện HTML/JavaScript hoặc qua công cụ cho agent. Kiểm tra
   dữ liệu, xác minh DLL proxy và thử luồng cài, gỡ trước khi phát hành bộ cài.
3. Với bản cập nhật hoặc DLC, chạy lại từ skill riêng, kiểm tra các nguồn thay đổi và xác
   minh rằng lần trích xuất bổ sung giữ được bản dịch còn khớp. Với thay đổi ảnh hưởng đến
   khám phá, PHẢI kiểm tra cả lần chạy đầu và lần chạy lại để xác nhận kết quả hữu ích vẫn
   được trả về trong phạm vi giới hạn và có thể tái sử dụng danh mục còn hợp lệ.

## Governance

Hiến chương là căn cứ để soạn đặc tả, lập kế hoạch và duyệt thay đổi của na-hook. Mỗi lần
duyệt PHẢI đối chiếu các nguyên tắc liên quan và ghi rõ cách kiểm chứng. Nếu cần ngoại lệ,
kế hoạch PHẢI ghi rõ lý do, phạm vi và được người duy trì dự án phê duyệt trước khi áp dụng.

Mọi sửa đổi hiến chương PHẢI ghi rõ lý do, ảnh hưởng và cách chuyển đổi quy trình nếu cần,
đồng thời được người duy trì dự án phê duyệt. Tăng MAJOR khi bỏ hoặc định nghĩa lại quy tắc
theo cách không tương thích, MINOR khi thêm hoặc mở rộng đáng kể quy tắc, PATCH khi chỉnh
câu chữ mà không đổi nghĩa. Giữ nguyên ngày ban hành đầu tiên và cập nhật ngày sửa đổi.

**Version**: 1.0.0 | **Ratified**: 2026-11-29 | **Last Amended**: 2026-11-29
